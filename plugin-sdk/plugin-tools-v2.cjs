// 作者：Lethe；创建日期：2026-12-11。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fmt = require('./plugin-format-v2.cjs');
const root = path.resolve(__dirname, '..');
function keys(project = root) {
  const privateFile = path.join(project, '.local/plugin-signing/private.pem'), publicFile = path.join(project, 'scripts/plugin-public.pem');
  fs.mkdirSync(path.dirname(privateFile), { recursive: true });
  if (!fs.existsSync(privateFile)) {
    if (fs.existsSync(publicFile)) throw Error('缺少插件签名私钥，请恢复备份，禁止更换客户端信任密钥');
    const pair = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(privateFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(publicFile, pair.publicKey.export({ type: 'spki', format: 'pem' }));
  }
  const privateKey = fs.readFileSync(privateFile), publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  if (!fs.existsSync(publicFile) || crypto.createPublicKey(fs.readFileSync(publicFile)).export({ type: 'spki', format: 'pem' }) !== publicKey) throw Error('插件签名公私钥不匹配');
  return { privateKey, publicKey };
}
function source(name) {
  if (!/^[a-z][a-z0-9.-]{0,99}$/.test(name)) throw Error('插件目录名无效');
  for (const base of ['plugins-v2']) { const directory = path.join(root, base, name); if (fs.existsSync(directory)) return directory; }
  throw Error('插件源码目录不存在');
}
function build(name) {
  const directory = source(name), packageFile = path.join(directory, 'package.json');
  if (fs.existsSync(packageFile)) {
    const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    if (pkg.scripts?.build) {
      const run = args => {
        const result = process.platform === 'win32'
          ? require('node:child_process').spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd ' + args.join(' ')], { cwd: directory, stdio: 'inherit', windowsHide: true })
          : require('node:child_process').spawnSync('npm', args, { cwd: directory, stdio: 'inherit' });
        if (result.status !== 0) throw Error('插件构建失败，未生成发布包');
      };
      if (!fs.existsSync(path.join(directory, 'package-lock.json'))) throw Error('带构建步骤的插件必须提供 package-lock.json');
      run(['ci', '--no-audit', '--no-fund']); run(['run', 'build']);
    }
  }
  const raw = fmt.pack(directory), result = fmt.unpack(raw);
  for (const [filename, content] of result.files) if (/\.(cjs|js)$/.test(filename)) {
    const checked = require('node:child_process').spawnSync(process.execPath, filename.endsWith('.js') ? ['--input-type=module', '--check'] : ['--check'], { input: content, encoding: 'utf8', windowsHide: true });
    if (checked.status !== 0) throw Error(`插件脚本语法检查失败：${filename}\n${checked.stderr}`);
  }
  return { raw, manifest: result.manifest };
}
function readTargetCatalog(file, channel) {
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (snapshot.apiVersion !== 2 || snapshot.channel !== channel || (snapshot.catalog !== null && typeof snapshot.catalog !== 'string')) throw Error('目标服务器的插件目录快照无效');
  if (snapshot.catalog === null) return { raw: undefined, catalog: null };
  const raw = Buffer.from(snapshot.catalog);
  if (raw.length > 4 * 1024 * 1024) throw Error('目标插件目录过大');
  const catalog = fmt.verify(JSON.parse(raw), fs.readFileSync(path.join(root, 'scripts/plugin-public.pem')));
  if (catalog.schemaVersion !== 1 || catalog.channel !== channel || !Array.isArray(catalog.plugins) || !Number.isSafeInteger(catalog.revision)) throw Error('目标插件目录格式或通道无效');
  const ids = new Set();
  for (const item of catalog.plugins) {
    const manifest = fmt.manifest(item.manifest);
    if (ids.has(manifest.id) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw Error('目标插件目录存在重复或无效条目');
    ids.add(manifest.id);
  }
  return { raw, catalog };
}
function inspectTarget(catalogFile, output, channel = 'stable') {
  const { catalog } = readTargetCatalog(catalogFile, channel), seen = new Set(), items = [];
  for (const base of ['plugins-v2']) {
    const parent = path.join(root, base);
    if (!fs.existsSync(parent)) continue;
    for (const entry of fs.readdirSync(parent, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = entry.name;
      if (!entry.isDirectory() || !/^[a-z][a-z0-9.-]{0,99}$/.test(name) || seen.has(name) || !fs.existsSync(path.join(parent, name, 'plugin.json'))) continue;
      seen.add(name);
      try {
        // 构建后比较真实发布包，避免将未重新编译的旧产物判断为一致。
        const pkg = build(name), old = catalog?.plugins.find(item => item.manifest.id === pkg.manifest.id);
        const comparison = old ? fmt.compareVersion(pkg.manifest.version, old.manifest.version) : 1;
        const status = !old ? 'new' : old.revoked ? 'revoked' : comparison < 0 ? 'behind' : comparison > 0 ? 'update' : fmt.sha256(pkg.raw) === old.sha256 ? 'same' : 'changed';
        const labels = { new: '目标服务器未发布', update: '本地有新版本', changed: '内容已变化，推送时自动递增补丁版本', same: '与服务器一致，跳过', behind: '本地版本落后，禁止降级', revoked: '服务器已撤回，需明确选择' };
        items.push({ directory: name, name: pkg.manifest.name, localVersion: pkg.manifest.version, remoteVersion: old?.manifest.version || '未发布', status, reason: labels[status], recommended: ['new', 'update', 'changed'].includes(status) });
      } catch (error) { items.push({ directory: name, name, status: 'error', reason: error.message, recommended: false }); }
    }
  }
  fmt.writeJSON(output, { channel, plugins: items });
}
async function prepare(name, output, channel = 'stable', origin, withdraw = false, catalogFile = '', autoVersion = false) {
  if (!['stable', 'beta'].includes(channel)) throw Error('发布通道必须为 stable 或 beta');
  const pair = keys(), catalogName = channel === 'stable' ? 'catalog-v2.json' : 'catalog-v2-beta.json';
  let pkg = withdraw ? { manifest: fmt.manifest(JSON.parse(fs.readFileSync(path.join(source(name), 'plugin.json'), 'utf8'))), raw: Buffer.alloc(0) } : build(name);
  if (!catalogFile && !origin) throw Error('请指定目标市场地址或通过一键推送脚本读取目标目录');
  const candidates = origin ? [origin] : [];
  let previousRaw, previous = null, connected = false;
  if (catalogFile) {
    const snapshot = readTargetCatalog(catalogFile, channel);
    previousRaw = snapshot.raw; previous = snapshot.catalog; connected = true;
  }
  for (const base of catalogFile ? [] : candidates) {
    try {
      const response = await fetch(`${base}/plugin-market/${catalogName}`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (response.status === 404) {
        const health = await fetch(`${base}/api/plugin-market`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
        if (!health.ok || !(await health.json()).apiVersions?.includes(2)) throw Error('目标后端尚未支持插件市场，请先部署后端');
        connected = true; break;
      }
      if (!response.ok) throw Error('无法获取已发布插件目录');
      const length = Number(response.headers.get('content-length')); if (length > 4 * 1024 * 1024) throw Error('市场目录过大');
      previousRaw = Buffer.from(await response.arrayBuffer()); if (previousRaw.length > 4 * 1024 * 1024) throw Error('市场目录过大');
      previous = fmt.verify(JSON.parse(previousRaw), pair.publicKey);
      if (previous.schemaVersion !== 1 || !Array.isArray(previous.plugins) || !Number.isSafeInteger(previous.revision)) throw Error('市场目录无效');
      connected = true; break;
    } catch (error) { if (origin) throw error; }
  }
  if (!connected) throw Error('无法可靠读取线上插件目录，已停止发布；请先部署支持插件市场的后端或指定可访问入口');
  const old = previous?.plugins.find(item => item.manifest.id === pkg.manifest.id);
  if (autoVersion && !withdraw && old?.manifest.version === pkg.manifest.version && old.sha256 !== fmt.sha256(pkg.raw)) {
    const file = path.join(source(name), 'plugin.json'), value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const parts = value.version.split('.').map(Number); parts[2]++;
    value.version = parts.join('.'); fmt.manifest(value);
    const packageFile = path.join(source(name), 'package.json');
    if (fs.existsSync(packageFile)) {
      const packageValue = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
      packageValue.version = value.version; fmt.writeJSON(packageFile, packageValue);
      const lockFile = path.join(source(name), 'package-lock.json');
      if (fs.existsSync(lockFile)) {
        const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        lock.version = value.version;
        if (lock.packages?.['']) lock.packages[''].version = value.version;
        fmt.writeJSON(lockFile, lock);
      }
    }
    fmt.writeJSON(file, value);
    pkg = build(name);
    console.log(`插件内容已变化，自动递增版本：${old.manifest.version} → ${value.version}`);
  }
  const { manifest } = pkg;
  let release = { manifest, url: `plugins/${manifest.id}/versions/${manifest.version}/package.opsp`, size: pkg.raw.length, sha256: fmt.sha256(pkg.raw), revoked: false };
  if (withdraw) {
    if (!old) throw Error('市场中没有此插件，不能撤回');
    release = { ...old, revoked: true };
  }
  if (!withdraw && old && fmt.compareVersion(manifest.version, old.manifest.version) < 0) throw Error('插件版本落后于市场，请先增加版本号');
  if (!withdraw && old?.manifest.version === manifest.version && old.sha256 !== release.sha256) throw Error('同一插件版本内容已变化，请增加 plugin.json 中的版本号');
  const entries = (previous?.plugins || []).filter(item => item.manifest.id !== manifest.id).concat(release).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  const unchanged = old && JSON.stringify(old) === JSON.stringify(release);
  const catalog = unchanged ? previous : { schemaVersion: 1, revision: Math.max(Date.now(), (previous?.revision || 0) + 1), channel, publishedAt: new Date().toISOString(), plugins: entries };
  fs.mkdirSync(output, { recursive: true });
  fmt.noLinks(output);
  const market = path.join(output, 'plugin-market'), versionDirectory = path.join(market, 'plugins', manifest.id, 'versions', manifest.version);
  fs.mkdirSync(market, { recursive: true });
  if (!withdraw) {
    fs.mkdirSync(versionDirectory, { recursive: true });
    fs.writeFileSync(path.join(versionDirectory, 'package.opsp'), pkg.raw);
    fmt.writeJSON(path.join(versionDirectory, 'release.json'), fmt.sign({ schemaVersion: 1, ...release, revoked: false }, pair.privateKey));
  }
  fs.writeFileSync(path.join(market, catalogName), unchanged ? previousRaw : JSON.stringify(fmt.sign(catalog, pair.privateKey), null, 2) + '\n');
  fs.writeFileSync(path.join(market, 'public-key.pem'), pair.publicKey);
  fmt.writeJSON(path.join(output, 'bundle.json'), { mode: 'plugins', deploymentLayout: 'mounted-v1', apiVersion: 2, channel, operation: withdraw ? 'withdraw' : 'publish', pluginId: release.manifest.id, version: release.manifest.version, parentSHA256: previousRaw ? fmt.sha256(previousRaw) : null });
  console.log(`插件发布包已生成：${manifest.name} ${manifest.version}，通道 ${channel}`);
}
function scaffold(name) {
  require('./static-plugin-scaffold.cjs')(name);
}
module.exports = { keys, source, build, prepare, scaffold, inspectTarget };
if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  Promise.resolve().then(async () => {
    if (command === 'keys') keys();
    else if (command === 'prepare' || command === 'withdraw') await prepare(args[0], args[1], args[2], args[3] === '-' ? undefined : args[3], command === 'withdraw', args[4] === '-' ? '' : args[4], args[5] === 'true');
    else if (command === 'inspect-target') inspectTarget(...args);
    else if (command === 'check') { const pkg = build(args[0]); console.log(`插件校验通过：${pkg.manifest.id} ${pkg.manifest.version}，${pkg.raw.length} 字节`); }
    else if (command === 'pack') { const pkg = build(args[0]); fs.writeFileSync(args[1], pkg.raw); }
    else if (command === 'create') scaffold(args[0]);
    else if (command === 'dev') {
      build(args[0]);
      const directory = source(args[0]);
      const packageFile = path.join(directory, 'package.json');
      if (!fs.existsSync(packageFile) || !JSON.parse(fs.readFileSync(packageFile, 'utf8')).scripts?.dev) throw Error('此插件没有开发预览命令，请在桌面客户端安装签名包验证');
      console.log('启动插件页面预览；存储和窗口能力需要在桌面客户端验证。');
      const child = process.platform === 'win32'
        ? require('node:child_process').spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd run dev'], { cwd: directory, stdio: 'inherit', windowsHide: true })
        : require('node:child_process').spawnSync('npm', ['run', 'dev'], { cwd: directory, stdio: 'inherit' });
      process.exitCode = child.status || 0;
    }
    else throw Error('使用 keys、create、check、pack 或 prepare 命令');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
