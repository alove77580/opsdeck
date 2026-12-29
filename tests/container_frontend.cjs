// 作者：Lethe；创建日期：2026-11-05。
// 使用模拟事件流和时钟验证断线恢复，不连接实际接口或服务器。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../frontend/node_modules/typescript')

function moduleFrom(name, globals = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../frontend/src/', name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, ...globals })
  return exports
}

function fixture() {
  let now = 0, nextID = 0, active = true, connected = false, ended = 0
  const timers = new Map(), sources = [], text = []
  class Source {
    constructor(url) { this.url = url; sources.push(this) }
    close() { this.closed = true }
    addEventListener(name, handler) { this[name] = handler }
    message(text) { this.onmessage({ data: JSON.stringify({ text }) }) }
  }
  const { createLogStream } = moduleFrom('logStream.ts', {
    EventSource: Source, Date: { now: () => now },
    setTimeout: (fn, delay) => { const id = ++nextID; timers.set(id, { fn, delay }); return id },
    clearTimeout: id => timers.delete(id),
  })
  const stream = createLogStream({ url: () => '/mock/logs', active: () => active, append: value => text.push(value), connected: value => { connected = value }, ended: () => ended++ })
  return {
    stream, sources, timers, text,
    setActive: value => { active = value },
    advance: ms => { now += ms },
    connected: () => connected, ended: () => ended,
    tick() { const [id, timer] = timers.entries().next().value; timers.delete(id); now += timer.delay; timer.fn() },
  }
}

test('服务端正常结束和网络断开均重连，原日志与新容器来源保留', () => {
  for (const event of ['end', 'onerror']) {
    const f = fixture()
    f.stream.start()
    const original = f.sources[0]
    original.onopen()
    assert.equal(f.connected(), true)
    original.message('旧容器日志')
    original[event]()
    assert.equal(original.closed, true)
    assert.equal(f.connected(), false)
    f.tick()
    assert.equal(f.sources.length, 2)
    f.sources[1].message('【日志来源】容器：application；编号：new-id')
    assert.match(f.text.join(''), /旧容器日志.*重连.*new-id/s)
  }
})

test('暂停取消计时器，旧连接迟到事件不能重新连接或覆盖日志', () => {
  const f = fixture()
  f.stream.start()
  const original = f.sources[0]
  original.onerror()
  f.stream.stop()
  assert.equal(f.timers.size, 0)
  original.message('迟到输出')
  original.end()
  assert.equal(f.timers.size, 0)
  assert.doesNotMatch(f.text.join(''), /迟到输出/)
})

test('切换账号、服务器或页面后不会建立旧环境连接', () => {
  const f = fixture()
  f.stream.start()
  f.sources[0].onerror()
  f.setActive(false)
  f.tick()
  assert.equal(f.sources.length, 1)
  assert.equal(f.timers.size, 0)
})

test('同一断线的 error 和 end 只能安排一次重连', () => {
  const f = fixture()
  f.stream.start()
  f.sources[0].onerror()
  f.sources[0].end()
  assert.equal(f.timers.size, 1)
})

test('不断打开又结束的连接最多自动重试八次', () => {
  const f = fixture()
  f.stream.start()
  for (let i = 0; i < 9; i++) {
    f.sources[i].onopen()
    f.sources[i].message('【日志来源】模拟容器')
    f.sources[i].end()
    if (i < 8) f.tick()
  }
  assert.equal(f.sources.length, 9)
  assert.equal(f.timers.size, 0)
  assert.equal(f.ended(), 1)
  assert.match(f.text.join(''), /自动重连已达上限/)
})

test('手动重新连接使上一个连接失效并重置重试次数', () => {
  const f = fixture()
  f.stream.start()
  const old = f.sources[0]
  old.onerror()
  f.stream.start()
  old.onopen()
  old.message('旧连接输出')
  assert.equal(f.timers.size, 0)
  assert.equal(f.connected(), false)
  assert.doesNotMatch(f.text.join(''), /旧连接输出/)
  f.sources[1].onerror()
  assert.match(f.text.at(-1), /（1\/8）/)
})

test('稳定接收日志后后续断线重新获得重试额度', () => {
  const f = fixture()
  f.stream.start()
  f.sources[0].onerror()
  f.tick()
  f.advance(30000)
  f.sources[1].message('持续输出')
  f.sources[1].end()
  assert.match(f.text.at(-1), /（1\/8）/)
})

const { containerTaskResult, taskProgress } = moduleFrom('taskProgress.ts')
function task(status, messages, targetName = '重启容器：application') {
  return { kind: 'container', targetName, status, events: messages.map(message => ({ message })) }
}
test('应用等待阶段不显示成功或百分之百', () => {
  const row = task('running', ['容器启动已验证：启动时间已更新', '应用启动中：等待 Docker 健康检查通过'])
  const result = taskProgress(row)
  assert.equal(result.successful, false)
  assert.equal(result.completed, 2)
  assert.match(result.title, /应用启动中/)
  assert.match(containerTaskResult(row).health, /尚未确认通过/)
})
test('无健康检查和历史成功记录均明确业务未验证', () => {
  for (const messages of [[], ['容器启动已验证：启动时间已更新', '未配置 Docker 健康检查：容器已启动，业务未验证']]) {
    assert.match(taskProgress(task('succeeded', messages)).title, /业务未验证/)
  }
})
test('通过就绪检查与停止操作分别显示真实结果', () => {
  const ready = task('succeeded', ['容器启动已验证：启动时间已更新', '应用就绪检查通过：Docker healthy'])
  assert.match(taskProgress(ready).title, /就绪检查通过/)
  const stopped = task('succeeded', ['容器停止已验证：当前状态 exited'], '停止容器：application')
  assert.equal(taskProgress(stopped).title, '容器已停止')
  assert.doesNotMatch(containerTaskResult(stopped).health, /应用/)
})

test('批量发布的复用检查剔除上传配置，严格匹配后端请求字段', async () => {
  const calls = []
  const { chooseJarReuse } = moduleFrom('jarReuse.ts', {
    require(name) {
      if (name === 'vue') return { shallowRef: value => ({ value }) }
      if (name === './api') return { post: async (url, body) => {
        calls.push({ url, body: JSON.parse(JSON.stringify(body)) })
        const allowed = ['artifactId', 'expectedContainerId', 'target']
        for (const item of body.items) assert.deepEqual(Object.keys(item).sort(), allowed)
        return { matches: [] }
      } }
      throw new Error('未预期的模块：' + name)
    },
  })
  const items = [
    { target: 'ruoyi-school', expectedContainerId: 'a'.repeat(64), artifactId: 'jar-school', uploadDir: '/opt/upFiles', externalUpload: false },
    { target: 'ruoyi-system', expectedContainerId: 'b'.repeat(64), artifactId: 'jar-system', uploadDir: '', externalUpload: true },
  ]
  const result = await chooseJarReuse('server/test', items)
  assert.equal(Object.keys(result).length, 0)
  assert.equal(calls[0].url, '/api/servers/server%2Ftest/jar-reuse-check')
  assert.deepEqual(calls[0].body.items, items.map(({ target, expectedContainerId, artifactId }) => ({ target, expectedContainerId, artifactId })))
  assert.equal(items[0].uploadDir, '/opt/upFiles')
})
