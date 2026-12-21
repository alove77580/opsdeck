// 作者：Lethe；创建日期：2026-12-12。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { desktopBuildEnvironment, cargoBuildArgs, pruneOldVersions } = require('../scripts/release-tools.cjs');
const { deployOrigins } = require('../scripts/deploy-target.cjs');
test('部署地址覆盖优先级与旧默认值兼容', () => {
  for (const [env, expected] of [
    [{}, ['http://10.0.0.10:18092', 'http://203.0.113.10:8888']],
    [{ AUTOSHIP_DEPLOY_HOST: 'deploy.example.test' }, ['http://deploy.example.test:18092']],
    [{ AUTOSHIP_DEPLOY_HOST: '::1', AUTOSHIP_DEPLOY_HTTP_PORT: '9000' }, ['http://[::1]:9000']],
    [{ AUTOSHIP_DEPLOY_ORIGIN: 'https://deploy.example.test/' }, ['https://deploy.example.test']],
    [{ AUTOSHIP_DEPLOY_ORIGINS: 'https://one.test/, https://two.test', AUTOSHIP_DEPLOY_ORIGIN: 'https://ignored.test' }, ['https://one.test', 'https://two.test']],
  ]) assert.deepEqual(deployOrigins(env), expected);
  for (const origin of ['file:///tmp', 'https://user:pass@example.test', 'https://example.test/path', 'https://example.test/?key=secret', 'https://example.test/#x']) {
    assert.throws(() => deployOrigins({ AUTOSHIP_DEPLOY_ORIGIN: origin }));
  }
  for (const port of ['0', '65536', 'abc']) assert.throws(() => deployOrigins({ AUTOSHIP_DEPLOY_HTTP_PORT: port }));
});
test('部署入口使用统一环境变量并保留显式参数覆盖', () => {
  for (const file of ['scripts/Deploy-FnOS.ps1', 'scripts/Publish-Plugin.ps1', 'scripts/deploy-mac.sh', 'scripts/deploy-plugins-mac.sh']) {
    const content = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const suffix of ['HOST', 'PORT', 'USER', 'DIR']) assert.ok(content.includes(`AUTOSHIP_DEPLOY_${suffix}`), `${file}: ${suffix}`);
  }
});
test('Rust 构建默认联网且保留用户环境，离线和镜像显式启用', () => {
  assert.deepEqual(cargoBuildArgs({}), ['build', '--release']);
  assert.ok(cargoBuildArgs({ AUTOSHIP_CARGO_OFFLINE: 'true' }).includes('--offline'));
  assert.ok(!cargoBuildArgs({ AUTOSHIP_CARGO_OFFLINE: 'false' }).includes('--offline'));
  assert.ok(cargoBuildArgs({ AUTOSHIP_CARGO_REGISTRY: 'https://example.com/index/' }).some(v => v.includes('sparse+https://example.com/index/')));
  assert.throws(() => cargoBuildArgs({ AUTOSHIP_CARGO_REGISTRY: 'http://example.com/' }));
  const env = desktopBuildEnvironment({ CARGO_HOME: '/custom/cargo', RUSTUP_HOME: '/custom/rustup', PATH: '/usr/bin' }, 'linux');
  assert.equal(env.CARGO_HOME, '/custom/cargo'); assert.equal(env.RUSTUP_HOME, '/custom/rustup'); assert.equal(env.PATH, '/usr/bin');
});
test('pruneOldVersions 仅清理旧版本目录并保留当前版本与非版本目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoship-prune-'));
  try {
    for (const name of ['0.1.46', '0.2.20', '0.2.21', 'notes']) {
      fs.mkdirSync(path.join(dir, 'versions', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'versions', name, 'file.bin'), name);
    }
    pruneOldVersions(dir, '0.2.21');
    assert.equal(fs.existsSync(path.join(dir, 'versions', '0.2.21')), true);
    assert.equal(fs.existsSync(path.join(dir, 'versions', 'notes')), true);
    assert.equal(fs.existsSync(path.join(dir, 'versions', '0.1.46')), false);
    assert.equal(fs.existsSync(path.join(dir, 'versions', '0.2.20')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('Mac 入口脚本保持 LF 与 UTF-8 无 BOM', () => {
  const optionalLocal = new Set(['一键推送Mac.command', '一键推送插件Mac.command', '一键构建Mac.command']);
  for (const name of ['一键推送Mac.command','一键推送插件Mac.command','一键构建Mac.command','scripts/deploy-mac.sh','scripts/deploy-plugins-mac.sh','scripts/mac-env.sh']) {
    const target = path.join(__dirname, '..', name);
    if (optionalLocal.has(name) && !fs.existsSync(target)) continue;
    const raw = fs.readFileSync(target);
    assert.equal(raw.includes(13), false, name);
    assert.notEqual(raw.subarray(0, 3).toString('hex'), 'efbbbf', name);
  }
});
