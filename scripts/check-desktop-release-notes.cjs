// 作者：Lethe；创建日期：2026-12-21。
// 可重复运行的发布自检：使用临时仓库、临时签名密钥和模拟附件，不访问发布接口。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const notes = require('./desktop-release-notes.cjs');
const componentNotes = require('./component-release-notes.cjs');
const security = require('./update-security.cjs');
const { sign } = require('./publish-github-release.cjs');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opsdeck-release-check-'));
const keys = crypto.generateKeyPairSync('ed25519');
let checks = 0;
function check(name, action) { action(); checks++; console.log(`通过：${name}`); }
function git(args) {
  const result = spawnSync('git', args, { cwd: temp, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw Error(result.stderr || '临时仓库操作失败');
  return result.stdout.trim();
}
function commit(subject, body) { git(['-c', 'user.name=发布自检', '-c', 'user.email=release-check@example.test', 'commit', '--allow-empty', '-m', subject, ...(body ? ['-m', body] : [])]); }
const release = version => ({ version, date: '2026-12-21', summary: ['版本摘要'], items: [{ category: 'fix', title: '修复说明', description: '完整说明' }] });
const descriptor = (version, mac = false) => ({ url: `OpsDeck-${version}-${mac ? 'mac-universal.zip' : 'win-x64.exe'}`, size: 1, sha512: crypto.createHash('sha512').update('x').digest('base64') });
function payloadFor(content, mac = false) {
  const payload = { schemaVersion: 1, platform: mac ? 'mac' : 'windows', arch: mac ? 'universal' : 'x64', channel: 'stable',
    version: content.current.version, files: [descriptor(content.current.version, mac)], releaseNotes: content.releaseNotes, releases: content.releases };
  if (mac) { payload.installMode = 'manual'; payload.downloads = [{ ...descriptor(payload.version, true), url: `OpsDeck-${payload.version}-mac-universal.dmg` }]; }
  return payload;
}

async function main() {
  check('精修记录生成结构化、纯文本与 Markdown 三种结果', () => {
    const history = JSON.parse(fs.readFileSync(path.join(root, 'desktop-rust/src/desktop-releases.json')));
    const target37 = history.find(item => item.version === '0.2.37');
    assert.ok(target37);
    const content = notes.loadReleaseContent({ root, version: '0.2.37', git: () => { throw Error('精修命中后不应读取 Git'); } });
    assert.deepEqual(content.current, target37);
    assert.equal(content.releases.length, 12);
    assert.ok(content.releaseNotes.includes('主题与托盘显示更稳定'));
    assert.ok(content.releaseBody.includes('### 修复'));
    assert.ok(content.releaseBody.endsWith(notes.PLATFORM_NOTE));
    assert.ok(!content.releaseNotes.includes('"category"'));
    for (const ver of ['0.2.38', '0.2.39', '0.2.40']) {
      const entry = notes.loadReleaseContent({ root, version: ver, git: () => { throw Error(`${ver} 应命中精修记录`); } });
      assert.equal(entry.current.version, ver);
      assert.ok(!entry.releaseBody.includes('请在发布页面查看版本信息'));
    }
    const text = fs.readFileSync(path.join(root, 'desktop-rust/src/desktopReleases.ts'), 'utf8');
    assert.ok(text.includes("import releaseHistory from './desktop-releases.json'"));
  });
  check('服务端、飞牛 fpk 与中继精修记录优先命中', () => {
    for (const ver of ['0.2.77', '0.2.78', '0.2.79', '0.2.81', '0.2.82']) {
      const server = componentNotes.buildServerReleaseContent({
        root,
        version: ver,
        hasFnos: ['0.2.79', '0.2.81', '0.2.82'].includes(ver),
        git: () => { throw Error(`server ${ver} 精修命中后不应读取 Git`); },
      });
      assert.ok(!server.releaseBody.includes('未检测到服务端源码提交'));
      if (['0.2.79', '0.2.81', '0.2.82'].includes(ver)) {
        assert.ok(server.releaseBody.includes('### 飞牛 fnOS (.fpk)'));
        assert.ok(!server.releaseBody.includes('飞牛打包脚本与配置本次无独立变更'));
      }
    }
    const relay = componentNotes.buildRelayReleaseContent({
      root,
      publishedAt: '2026-12-21T09:00:00Z',
      git: () => 'ad6f986',
    });
    assert.ok(relay.releaseBody.includes('发布流程接入结构化更新日志'));
    assert.ok(!relay.releaseBody.includes('未检测到中继目录独立功能提交'));
  });
  check('旧历史完整迁移', () => {
    const before = spawnSync('git', ['show', 'HEAD:desktop-rust/src/desktopReleases.ts'], { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(before.status, 0);
    const match = before.stdout.match(/export const DESKTOP_RELEASE_HISTORY: DesktopReleaseNote\[\] = (\[[\s\S]*?\n\])/);
    if (match) {
      const original = JSON.parse(JSON.stringify(vm.runInNewContext(match[1])));
      const history = notes.loadReleaseContent({ root, version: '0.2.37' }).releases;
      for (const item of original) assert.deepEqual(history.find(entry => entry.version === item.version), item);
    }
  });
  check('真实 Git 区间、双通道标签、当前标签排除与分类过滤', () => {
    git(['init', '-q']); commit('feat: 基线功能'); git(['tag', 'desktop-v0.2.36']);
    commit('feat: 抢先版已有功能'); git(['tag', 'desktop-v0.2.37-beta']);
    commit('feat(desktop): 新增更新窗口'); commit('fix: 修复托盘空白'); commit('perf: 降低后台资源占用');
    commit('feat!: 调整连接协议', 'BREAKING CHANGE: 需要重新连接');
    commit('chore: 更新依赖', 'BREAKING CHANGE: 需要新系统');
    commit('新增浏览器授权'); commit('修复登录失败'); commit('性能优化'); commit('迁移提示');
    commit('docs: 更新文档'); commit('chore(desktop): 发布版本'); commit('wip'); git(['tag', 'desktop-v0.2.38']);
    const generated = notes.loadReleaseContent({ root: temp, version: '0.2.38' });
    assert.ok(generated.current.items.some(item => item.title === '新增更新窗口'));
    assert.ok(!generated.current.items.some(item => /基线功能|抢先版已有功能|更新文档|发布版本|wip/.test(item.title)));
    for (const category of ['feature', 'fix', 'performance', 'breaking', 'upgrade']) assert.ok(generated.current.items.some(item => item.category === category));
    assert.ok(generated.current.items.some(item => item.title === '更新依赖' && item.category === 'breaking'));
  });
  check('Git 不可用、无仓库和全部提交被过滤时安全降级', () => {
    for (const gitRead of [() => '', () => 'docs: 更新文档\x1f\x1e']) {
      const generated = notes.loadReleaseContent({ root: temp, version: '0.2.39', git: gitRead });
      assert.equal(generated.current.items.length, 1);
      assert.equal(generated.current.items[0].category, 'upgrade');
    }
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'opsdeck-no-git-'));
    const oldPath = process.env.PATH;
    try {
      const probe = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: empty, encoding: 'utf8', windowsHide: true });
      assert.notEqual(probe.status, 0);
      assert.equal(notes.loadReleaseContent({ root: empty, version: '0.2.39' }).current.items.length, 1);
      process.env.PATH = '';
      assert.equal(notes.loadReleaseContent({ root: empty, version: '0.2.39' }).current.items.length, 1);
    } finally { process.env.PATH = oldPath; fs.rmSync(empty, { recursive: true, force: true }); }
  });
  check('同版本抢先版可作为稳定版的上一标签', () => {
    git(['tag', 'desktop-v0.2.38-beta']); commit('fix: 修复抢先版反馈');
    const content = notes.loadReleaseContent({ root: temp, version: '0.2.38', channel: 'stable' });
    assert.equal(content.current.items.length, 1);
    assert.equal(content.current.items[0].title, '修复抢先版反馈');
  });
  check('Markdown 分类顺序、转义和纯文本长度上限', () => {
    const current = release('0.2.38');
    current.items = ['fix', 'feature', 'upgrade', 'breaking', 'performance'].map(category => ({ category, title: '[标题]*', description: '说明\n下一行' }));
    const body = notes.markdown(current);
    const positions = ['破坏性变更', '升级提示', '新功能', '性能', '修复'].map(label => body.indexOf(`### ${label}`));
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.ok(body.includes('\\[标题\\]\\*'));
    current.summary = ['文'.repeat(20000)]; assert.equal(notes.plainNotes(current).length, 12000);
  });
  check('完整清单体积裁剪、30 条上限与双方平台验签兼容', () => {
    const current = release('0.2.99');
    const content = { current, releaseNotes: notes.plainNotes(current), releases: [current, ...Array.from({ length: 40 }, (_, i) => ({ ...release(`0.2.${98 - i}`), summary: ['历史'.repeat(2000)] }))] };
    for (const mac of [false, true]) {
      const source = payloadFor(content, mac), fitted = notes.fitPayload(source);
      assert.ok(fitted.releases.length < 30 && fitted.releases.length > 1);
      assert.deepEqual(fitted.releases[0], current);
      assert.equal(source.releases.length, 41);
      assert.ok(notes.payloadBase64Length(fitted) < 65536);
      assert.deepEqual(security.verifyManifest(sign(fitted, keys.privateKey), keys.publicKey, fitted.platform, fitted.arch), fitted);
      assert.throws(() => security.verifyManifest(sign({ ...fitted, releases: Array(31).fill(current) }, keys.privateKey), keys.publicKey, fitted.platform, fitted.arch), /结构化更新日志格式无效/);
      assert.throws(() => security.verifyManifest(sign({ ...fitted, releases: [current], releaseNotes: 'x'.repeat(12001) }, keys.privateKey), keys.publicKey, fitted.platform, fitted.arch), /更新说明格式无效/);
      const boundary = { ...payloadFor({ current, releases: [current], releaseNotes: '' }, mac), padding: '' };
      boundary.padding = 'x'.repeat(49152 - Buffer.byteLength(JSON.stringify(boundary)));
      assert.equal(notes.payloadBase64Length(boundary), 65536);
      assert.throws(() => notes.fitPayload(boundary), /大小上限/);
    }
    const capped = notes.fitPayload(payloadFor({ current, releaseNotes: '', releases: Array.from({ length: 40 }, () => current) }));
    assert.equal(capped.releases.length, 30);
    const huge = { ...current, summary: ['中'.repeat(30000)], items: Array.from({ length: 40 }, () => ({ category: 'fix', title: '长标题', description: '中'.repeat(20000) })) };
    const fitted = notes.fitPayload(payloadFor({ current: huge, releases: [huge], releaseNotes: notes.plainNotes(huge) }));
    assert.equal(fitted.releases[0].version, current.version);
    assert.ok(notes.payloadBase64Length(fitted) < 65536);
    assert.ok(fitted.releaseNotes.length <= 12000);
  });

  // 将真实发布入口复制到隔离目录，完整走准备、验签和模拟发布流程。
  const sandbox = path.join(temp, '发布沙箱');
  for (const directory of ['scripts', 'desktop-rust/src', '.local', 'input']) fs.mkdirSync(path.join(sandbox, directory), { recursive: true });
  for (const name of ['publish-github-release.cjs', 'desktop-release-notes.cjs', 'update-security.cjs', 'plugin-format-v2.cjs']) fs.copyFileSync(path.join(root, 'scripts', name), path.join(sandbox, 'scripts', name));
  fs.copyFileSync(path.join(root, 'desktop-rust/src/desktop-releases.json'), path.join(sandbox, 'desktop-rust/src/desktop-releases.json'));
  fs.writeFileSync(path.join(sandbox, 'scripts/update-public.pem'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  fs.writeFileSync(path.join(sandbox, 'desktop-rust/package.json'), JSON.stringify({ version: '0.2.37' }));
  for (const suffix of ['win-x64.exe', 'mac-universal.zip', 'mac-universal.dmg']) fs.writeFileSync(path.join(sandbox, 'input', `OpsDeck-0.2.37-${suffix}`), '模拟附件');
  const savedEnv = { ...process.env }, savedFetch = global.fetch;
  try {
    delete process.env.GITHUB_REF_TYPE;
    process.env.OPSDECK_UPDATE_SIGNING_KEY = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
    process.env.GITHUB_RELEASE_REPO = 'example/opsdeck'; process.env.GITHUB_TOKEN = '本地模拟占位';
    const publisher = require(path.join(sandbox, 'scripts/publish-github-release.cjs'));
    const output = path.join(sandbox, '.local/prepared');
    check('真实 prepareDesktop 双平台清单与发布计划', () => {
      publisher.prepareDesktop(path.join(sandbox, 'input'), output);
      assert.ok(publisher.verifyPrepared(output));
      const plan = JSON.parse(fs.readFileSync(path.join(output, 'release-plan.json')));
      assert.ok(plan.releaseBody.includes('主题与托盘显示更稳定'));
      for (const platform of ['windows', 'mac']) {
        const envelope = JSON.parse(fs.readFileSync(path.join(output, `desktop-${platform}.json`)));
        const payload = security.verifyManifest(envelope, keys.publicKey, platform, platform === 'mac' ? 'universal' : 'x64');
        assert.equal(payload.releases[0].version, '0.2.37'); assert.ok(payload.releaseNotes.includes('修复日夜主题切换'));
        assert.ok(envelope.payload.length < 65536);
        console.log(`${platform} 精修清单 base64 长度：${envelope.payload.length}`);
      }
    });
    let postedBody, published = false;
    global.fetch = async (address, options = {}) => {
      const method = options.method || 'GET';
      if (address.endsWith('/releases/tags/desktop-v0.2.37')) return { status: 404 };
      if (address === 'https://api.github.com/repos/example/opsdeck/releases' && method === 'POST') {
        postedBody = JSON.parse(options.body);
        return { ok: true, status: 201, json: async () => ({ id: 1, upload_url: 'https://upload.example.test/assets{?name}' }) };
      }
      if (address.startsWith('https://upload.example.test/assets?name=') && method === 'POST') return { ok: true, status: 201, json: async () => ({ size: options.body.length, state: 'uploaded' }) };
      if (address.endsWith('/releases/1') && method === 'PATCH') { published = true; return { ok: true, status: 200, json: async () => ({}) }; }
      throw Error('自检拒绝未声明的网络请求');
    };
    const originalLog = console.log;
    try {
      console.log = (...args) => originalLog('模拟流程：', ...args);
      await publisher.publish(output);
    } finally { console.log = originalLog; }
    check('模拟 GitHub 发布使用动态正文', () => {
      assert.ok(published); assert.ok(postedBody.body.includes('主题与托盘显示更稳定'));
      assert.ok(postedBody.body.endsWith(notes.PLATFORM_NOTE)); assert.equal(postedBody.draft, true);
    });
    check('真实 prepareDesktop 未命中时生成基础结构化记录', () => {
      fs.writeFileSync(path.join(sandbox, 'desktop-rust/src/desktop-releases.json'), '[]');
      const fallback = path.join(sandbox, '.local/fallback');
      publisher.prepareDesktop(path.join(sandbox, 'input'), fallback, 'beta');
      assert.ok(publisher.verifyPrepared(fallback));
      const payload = JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(fallback, 'desktop-windows.json'))).payload, 'base64'));
      assert.equal(payload.releases[0].version, '0.2.37'); assert.equal(payload.channel, 'beta');
    });
  } finally {
    global.fetch = savedFetch;
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
  console.log(`桌面更新说明自检完成：${checks} 项通过。`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(temp, { recursive: true, force: true }));
