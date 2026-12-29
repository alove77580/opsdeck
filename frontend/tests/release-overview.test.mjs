// 作者：Lethe；创建日期：2026-11-16。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compile } from '@vue/compiler-dom'
import { parse } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { renderToString } from '@vue/server-renderer'

// 编译实际概览模板，防止构建通过但内容落入原生 template 后不可见。
const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
const start = source.indexOf('<template v-if="page === \'overview\'">')
const end = source.indexOf('<template v-else-if="page === \'servers\'">', start)
assert.ok(start >= 0 && end > start, '必须找到发布概览模板')
assert.match(source.slice(start, end), /<ReleaseOverview\b/, '概览必须挂载实际看板组件')
const component = readFileSync(new URL('../src/ReleaseOverview.vue', import.meta.url), 'utf8')
const { code } = compile(parse(component).descriptor.template.content, { mode: 'function', prefixIdentifiers: true })
const render = new Function('Vue', code)(Vue)

async function overview(overrides = {}) {
  const state = {
    server: { id: 'local', name: '测试环境' }, serverCount: 1, admin: true, canViewTasks: true,
    discovery: { at: '2026-12-04', sites: [{ valid: true }], containers: [{ state: 'running' }] },
    data: { total: 0, succeeded: 0, completed: 0, attentionCount: 0, attention: [], recent: [], days: [] },
    days: 7, selectedDate: '', period: '近 7 天', updated: '', loading: false, error: '', rate: '—', maximum: 1,
    runningContainers: 1, abnormalContainers: 0, invalidSites: 0, envTags: [], stale: false, discovering: false, now: 0,
    emit() {}, setRange() {}, refresh() {}, pickDate() {},
    statuses: { failed: '失败', succeeded: '成功' }, kinds: { site: '前端发布' },
    databaseFailed: () => false, statusText: task => task.status === 'failed' ? '失败' : '成功', attentionHint: () => '查看日志',
    time: value => value, taskDuration: () => '1 秒', taskExecutionDuration: () => '1 秒', duration: () => '1 秒', ...overrides,
  }
  return renderToString(Vue.createSSRApp({
    data: () => state, render, components: {
      Icon: { render: () => null },
      RollingNumber: { props: ['value'], render() { return Vue.h('span', String(this.value ?? '')) } },
    },
  }))
}

test('发布看板直接显示指标、趋势与任务空态，不落入不可见的原生模板', async () => {
  const html = await overview()
  assert.doesNotMatch(html, /<template\b/)
  assert.match(html, /data-tour="statistics"/)
  assert.match(html, /失败 \/ 待核对任务/)
  assert.match(html, /需要处理/)
  assert.match(html, /还没有发布记录/)
})

test('已有任务显示目标、操作人与失败状态', async () => {
  const task = { id: 'task', targetName: '示例网站', actorName: '测试用户', status: 'failed', created: '2026-11-16' }
  const html = await overview({ data: { total: 120, succeeded: 119, completed: 120, attentionCount: 1, attention: [task], recent: [task], days: [] } })
  assert.doesNotMatch(html, /<template\b/)
  assert.match(html, /示例网站/)
  assert.match(html, /测试用户/)
  assert.match(html, /badge failed/)
  assert.doesNotMatch(html, /还没有发布记录/)
})

test('尚未配置服务器时保留添加引导，切换页面后隐藏概览', async () => {
  const html = await overview({ serverCount: 0, server: undefined, discovery: null })
  assert.match(html, /还没有服务器/)
  assert.match(html, /添加服务器/)
  assert.match(html, /data-tour="statistics"/)
  assert.match(source, /<template v-if="page === 'overview'">[\s\S]*?<ReleaseOverview/)
})
