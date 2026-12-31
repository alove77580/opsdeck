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
test('beta 子集插件发布自动沿用上一版测试包并阻止意外丢包', async () => {
  const crypto = require('node:crypto');
  const fmt = require('../scripts/plugin-format-v2.cjs');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'autoship-beta-carry-'));
  const origFetch = global.fetch;
  const origToken = process.env.GITHUB_TOKEN;
  try {
    fs.mkdirSync(path.join(sandbox, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(sandbox, '.local/plugin-signing'), { recursive: true });
    for (const file of ['publish-github-release.cjs', 'plugin-format-v2.cjs', 'theme-format-v2.cjs', 'plugin-tools-v2.cjs', 'update-security.cjs', 'desktop-release-notes.cjs']) {
      fs.copyFileSync(path.join(__dirname, '..', 'scripts', file), path.join(sandbox, 'scripts', file));
    }
    const pair = crypto.generateKeyPairSync('ed25519');
    const privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pubPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
    fs.writeFileSync(path.join(sandbox, '.local/plugin-signing/private.pem'), privPem);
    fs.writeFileSync(path.join(sandbox, 'scripts/plugin-public.pem'), pubPem);
    const writeStaticPlugin = (dirName, id, name) => {
      const dir = path.join(sandbox, 'plugins-v2', dirName);
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dist/index.html'), `<!doctype html><title>${name}</title>`);
      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({
        id, name, description: name, author: '测试', version: '1.0.0', apiVersion: 2, dataVersion: 1,
        engines: { min: '0.2.5', maxExclusive: '1.0.0' }, platforms: ['win32'], architectures: ['x64'],
        permissions: ['windows'], files: ['dist'],
        contributes: { windows: [{ id: 'main', title: name, page: 'dist/index.html', width: 400, height: 300, commands: [] }], commands: [] },
      }));
      return fmt.pack(dir);
    };
    writeStaticPlugin('new-one', 'cn.opsdeck.new-one', '新插件');
    const oldRaw = writeStaticPlugin('old-one', 'cn.opsdeck.old-one', '旧插件');
    const oldManifest = fmt.unpack(oldRaw).manifest;
    const oldRelease = { manifest: oldManifest, url: `plugins/${oldManifest.id}/versions/1.0.0/package.opsp`, size: oldRaw.length, sha256: fmt.sha256(oldRaw), revoked: false };
    const sign = payload => {
      const data = Buffer.from(JSON.stringify(payload));
      return { payload: data.toString('base64'), signature: crypto.sign(null, data, privPem).toString('base64') };
    };
    const oldCatalogBuf = Buffer.from(JSON.stringify(sign({ schemaVersion: 1, revision: 1000, channel: 'beta', publishedAt: '2026-12-01T00:00:00Z', plugins: [oldRelease] })));
    const oldRelBuf = Buffer.from(JSON.stringify(sign({ schemaVersion: 1, ...oldRelease })));
    const base = 'https://github.com/alove77580/opsdeck/releases/download/plugins-v1000-beta';
    const releaseObj = {
      tag_name: 'plugins-v1000-beta', draft: false, prerelease: true, published_at: '2026-12-01T00:00:00Z',
      assets: [
        { name: 'catalog-v2-beta.json', browser_download_url: `${base}/catalog-v2-beta.json` },
        { name: `${oldManifest.id}-1.0.0.opsp`, browser_download_url: `${base}/${oldManifest.id}-1.0.0.opsp` },
        { name: `${oldManifest.id}-1.0.0.release.json`, browser_download_url: `${base}/${oldManifest.id}-1.0.0.release.json` },
      ],
    };
    const assetMap = new Map([
      [`${base}/catalog-v2-beta.json`, oldCatalogBuf],
      [`${base}/${oldManifest.id}-1.0.0.opsp`, oldRaw],
      [`${base}/${oldManifest.id}-1.0.0.release.json`, oldRelBuf],
    ]);
    process.env.GITHUB_TOKEN = 'test-token';
    global.fetch = async url => {
      const href = String(url);
      if (href.startsWith('https://api.github.com/repos/alove77580/opsdeck/releases?')) return new Response(JSON.stringify([releaseObj]), { status: 200 });
      for (const [target, bytes] of assetMap) if (href === target || href === `https://gh-proxy.com/${target}`) return new Response(bytes, { status: 200 });
      throw new Error(`unexpected fetch: ${href}`);
    };
    const publisher = require(path.join(sandbox, 'scripts/publish-github-release.cjs'));
    const outDir = path.join(sandbox, '.local/out-beta');
    await publisher.preparePlugins(outDir, 'beta', 'new-one');
    const plan = JSON.parse(fs.readFileSync(path.join(outDir, 'release-plan.json'), 'utf8'));
    assert.equal(plan.onlyPlugins, undefined);
    assert.deepEqual(plan.selectedPlugins, ['cn.opsdeck.new-one']);
    const catalog = fmt.verify(JSON.parse(fs.readFileSync(path.join(outDir, 'catalog-v2-beta.json'), 'utf8')), pubPem);
    assert.deepEqual(catalog.plugins.map(item => item.manifest.id), ['cn.opsdeck.new-one', 'cn.opsdeck.old-one']);
    assert.equal(publisher.verifyPrepared(outDir, plan), true);
    assert.equal(fs.existsSync(path.join(outDir, 'cn.opsdeck.old-one-1.0.0.opsp')), true);

    const droppedDir = path.join(sandbox, '.local/out-dropped');
    fs.mkdirSync(droppedDir, { recursive: true });
    const newRaw = fmt.pack(path.join(sandbox, 'plugins-v2/new-one'));
    const newManifest = fmt.unpack(newRaw).manifest;
    const newRelease = { manifest: newManifest, url: `plugins/${newManifest.id}/versions/1.0.0/package.opsp`, size: newRaw.length, sha256: fmt.sha256(newRaw), revoked: false };
    fs.writeFileSync(path.join(droppedDir, 'cn.opsdeck.new-one-1.0.0.opsp'), newRaw);
    fs.writeFileSync(path.join(droppedDir, 'cn.opsdeck.new-one-1.0.0.release.json'), JSON.stringify(sign({ schemaVersion: 1, ...newRelease })));
    fs.writeFileSync(path.join(droppedDir, 'catalog-v2-beta.json'), JSON.stringify(sign({ schemaVersion: 1, revision: 2000, channel: 'beta', publishedAt: '2026-12-02T00:00:00Z', plugins: [newRelease] })));
    fs.writeFileSync(path.join(droppedDir, 'release-plan.json'), JSON.stringify({ kind: 'plugins', tag: 'plugins-v2000-beta', channel: 'beta', repository: 'alove77580/opsdeck', revision: 2000, onlyPlugins: ['cn.opsdeck.new-one'] }));
    await assert.rejects(() => publisher.publish(droppedDir), /撤回、降级或同版本替换冲突/);
  } finally {
    global.fetch = origFetch;
    if (origToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = origToken;
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
