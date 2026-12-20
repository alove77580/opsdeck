// 作者：Lethe；创建日期：2026-11-10。
const fs = require('node:fs');
const { deployOrigins } = require('./deploy-target.cjs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}
function parts(value) {
  if (!/^\d+\.\d+\.\d+$/.test(value)) throw Error('软件版本必须为三段数字');
  const result = value.split('.').map(Number);
  if (result.some(n => !Number.isSafeInteger(n))) throw Error('软件版本超出范围');
  return result;
}
function compare(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}
function next(value) { const p = parts(value); p[2]++; return p.join('.'); }
function packageVersion(directory, version) {
  const filename = path.join(directory, 'package.json'), pkg = read(filename);
  pkg.version = version; write(filename, pkg);
  const lockFile = path.join(directory, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    const lock = read(lockFile); lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    write(lockFile, lock);
  }
}
function reserve(project = root, minimum = '0.0.0') {
  const filename = path.join(project, 'release/version.json');
  const previous = read(filename).version;
  const version = next(compare(previous, minimum) >= 0 ? previous : minimum);
  const value = { version, buildId: crypto.randomUUID(), builtAt: new Date().toISOString() };
  // 预留号允许构建失败后跳号，不能把构建成功当作已部署成功。
  write(filename, value);
  packageVersion(path.join(project, 'frontend'), version);
  return value;
}
function desktopFingerprint(project = root) {
  const directory = path.join(project, 'desktop-rust'), digest = crypto.createHash('sha256');
  function walk(relative, base = directory) {
    const file = path.join(base, relative);
    if (!fs.existsSync(file)) return;
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) {
        if (name !== '__pycache__') walk(path.join(relative, name), base);
      }
    } else { digest.update(path.relative(project, file).replaceAll('\\', '/')); digest.update(fs.readFileSync(file)); }
  }
  for (const name of ['src', 'scripts', 'src-tauri/src', 'src-tauri/sounds', 'src-tauri/icons', 'src-tauri/yunduo-installer.nsi', 'src-tauri/installer-hooks.nsh']) walk(name);
  // 本机引擎随桌面安装包发布，源码、内嵌资源、Go 依赖或打包逻辑变化均必须使旧缓存失效。
  for (const name of ['cmd/autoship', 'internal', 'go.mod', 'go.sum', 'scripts/release-tools.cjs', 'scripts/update-security.cjs', 'scripts/update-public.pem']) walk(name, project);
  for (const name of ['package.json', 'src-tauri/tauri.conf.json']) {
    const value = read(path.join(directory, name));
    delete value.version;
    digest.update(JSON.stringify(value));
  }
  return digest.digest('hex');
}
function desktopBuildEnvironment(source = process.env, platform = process.platform) {
  const env = { ...source }, delimiter = platform === 'win32' ? ';' : ':';
  // Windows 下普通展开对象区分大小写，必须沿用原有的 Path 键名，避免新建 PATH 覆盖系统 Path 导致找不到 npm.cmd / go。
  const pathKey = platform === 'win32'
    ? (Object.keys(env).find(key => key.toLowerCase() === 'path') || 'Path')
    : 'PATH';
  const prependPath = dir => {
    if (!dir || !fs.existsSync(dir)) return;
    const current = env[pathKey] || '';
    const entries = current.split(delimiter).filter(Boolean);
    const exists = entries.some(item => platform === 'win32' ? item.toLowerCase() === dir.toLowerCase() : item === dir);
    if (!exists) env[pathKey] = current ? `${dir}${delimiter}${current}` : dir;
  };
  if (env.CARGO_HOME) {
    prependPath(path.join(env.CARGO_HOME, 'bin'));
  } else {
    const names = platform === 'win32' ? ['cargo.exe', 'cargo.cmd', 'cargo'] : ['cargo'];
    const available = (env[pathKey] || '').split(delimiter).some(dir => names.some(name => fs.existsSync(path.join(dir, name))));
    // 仅兼容旧构建机；用户配置与系统工具优先，不覆盖既有环境。
    const legacy = 'D:\\Rust\\cargo';
    if (!available && platform === 'win32' && fs.existsSync(path.join(legacy, 'bin', 'cargo.exe'))) {
      env.CARGO_HOME = legacy;
      prependPath(path.join(legacy, 'bin'));
      const rustup = 'D:\\Rust\\rustup';
      if (!env.RUSTUP_HOME && fs.existsSync(rustup)) env.RUSTUP_HOME = rustup;
    }
  }
  return env;
}
function cargoBuildArgs(env = process.env) {
  const args = ['build', '--release'];
  if (/^(1|true)$/i.test(env.AUTOSHIP_CARGO_OFFLINE || '')) args.push('--offline');
  if (env.AUTOSHIP_CARGO_REGISTRY) {
    const registry = new URL(env.AUTOSHIP_CARGO_REGISTRY);
    if (registry.protocol !== 'https:' || registry.username || registry.password || registry.search || registry.hash) throw Error('Cargo 镜像必须是无凭据的 HTTPS 地址');
    const url = `sparse+${registry.href.replace(/\/?$/, '/')}`;
    args.push('--config', 'source.crates-io.replace-with="autoship-mirror"', '--config', `source.autoship-mirror.registry=${JSON.stringify(url)}`);
  }
  return args;
}
function ensureSigningKey(project = root) {
  const keyDir = path.join(project, '.local/desktop-signing');
  const privateFile = path.join(keyDir, 'private.pem');
  const publicFile = path.join(project, 'scripts/update-public.pem');
  fs.mkdirSync(keyDir, { recursive: true });
  if (!fs.existsSync(privateFile)) {
    if (fs.existsSync(publicFile)) throw Error('缺少与客户端公钥匹配的更新私钥，请恢复备份，不能自动更换信任密钥');
    const keys = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(privateFile, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(publicFile, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  }
  const publicKey = crypto.createPublicKey(fs.readFileSync(privateFile)).export({ type: 'spki', format: 'pem' });
  if (!fs.existsSync(publicFile) || fs.readFileSync(publicFile, 'utf8') !== publicKey) throw Error('桌面更新公私钥不匹配');
  return privateFile;
}
function signRelease(payload, privateFile) {
  const data = Buffer.from(JSON.stringify(payload));
  return { payload: data.toString('base64'), signature: crypto.sign(null, data, fs.readFileSync(privateFile)).toString('base64') };
}
// 固定缓冲区计算安装包摘要，Windows 与 Mac 发布入口共用。
function describeReleaseFile(filename, url = path.basename(filename)) {
  const handle = fs.openSync(filename, 'r');
  try {
    const hash = crypto.createHash('sha512'), buffer = Buffer.alloc(65536);
    let size = 0, count;
    while ((count = fs.readSync(handle, buffer, 0, buffer.length, null)) > 0) {
      size += count; hash.update(buffer.subarray(0, count));
    }
    return { url, size, sha512: hash.digest('base64') };
  } finally { fs.closeSync(handle); }
}
function windowsUpdateMetadata(installerPath, version, privateFile, releaseDate = new Date().toISOString(), channel = 'stable') {
  if (!['stable', 'beta'].includes(channel)) throw Error('桌面更新通道必须为 stable 或 beta');
  const file = describeReleaseFile(installerPath);
  const releaseUrl = 'https://github.com/alove77580/opsdeck';
  const releaseNotes = [
    '全新 Rust + Tauri 2 原生轻量内核，体积大幅缩减、启动更快、内存更低',
    '全新 Apple iOS 液态玻璃 + 磨砂质感双主题（默认深色液态玻璃），支持标题栏一键切换',
    '安装新版时自动彻底卸载旧版 Electron 客户端并清理旧快捷方式与更新缓存',
    '完整重构右键托盘、性能彩色内存占比条、本机存储 5 色分类统计与签名插件市场'
  ].join('\n');
  const payload = { schemaVersion: 1, platform: 'windows', arch: 'x64', channel, version, files: [file], publishedAt: releaseDate, releaseNotes, releaseUrl };
  const latestYml = `version: ${version}\nfiles:\n  - url: ${file.url}\n    sha512: ${file.sha512}\n    size: ${file.size}\npath: ${file.url}\nsha512: ${file.sha512}\nreleaseDate: '${releaseDate}'\n`;
  return { file, payload, latestYml, envelope: signRelease(payload, privateFile) };
}

function pruneOldVersions(releaseDir, keepVersion) {
  const versionsDir = path.join(releaseDir, 'versions');
  if (!keepVersion || !fs.existsSync(versionsDir)) return;
  for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keepVersion) continue;
    if (!/^\d+\.\d+\.\d+$/.test(entry.name)) continue;
    fs.rmSync(path.join(versionsDir, entry.name), { recursive: true, force: true });
  }
}
function syncRustVersion(rustDir, version) {
  packageVersion(rustDir, version);
  const tauriConfPath = path.join(rustDir, 'src-tauri/tauri.conf.json');
  const tauriConf = read(tauriConfPath);
  tauriConf.version = version;
  write(tauriConfPath, tauriConf);
  const cargoPath = path.join(rustDir, 'src-tauri/Cargo.toml');
  const cargoText = fs.readFileSync(cargoPath, 'utf8').replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`);
  fs.writeFileSync(cargoPath, cargoText, 'utf8');
}
async function buildDesktop(output, project = root, channel = 'stable') {
  if (!['stable', 'beta'].includes(channel)) throw Error('桌面更新通道必须为 stable 或 beta');
  const pointer = channel === 'beta' ? 'release-beta.json' : 'release.json';
  const rustDir = path.join(project, 'desktop-rust');
  const privateFile = ensureSigningKey(project);
  const fingerprint = desktopFingerprint(project);
  const receiptFile = path.join(project, `.local/desktop-rust-build${channel === 'beta' ? '-beta' : ''}.json`);
  const receipt = fs.existsSync(receiptFile) ? read(receiptFile) : null;
  const publicDir = path.join(project, '.local/desktop-release/windows/x64', channel === 'beta' ? 'beta' : '');
  const remoteVersions = [];
  for (const origin of deployOrigins()) for (const remotePointer of ['release.json', 'release-beta.json']) {
    try {
      const response = await fetch(`${origin}/desktop-updates/windows/x64/${remotePointer}`, { redirect: 'error', signal: AbortSignal.timeout(2500) });
      if (!response.ok) continue;
      const manifest = require('./update-security.cjs').verifyManifest(await response.json(), fs.readFileSync(path.join(project, 'scripts/update-public.pem')));
      remoteVersions.push(manifest.version);
    } catch { /* 忽略离线探测失败 */ }
  }
  const remoteAhead = remoteVersions.some(version => !receipt || compare(version, receipt.version) > 0);
  if (!receipt || receipt.fingerprint !== fingerprint || !verifyCached(publicDir, receipt, project, channel) || remoteAhead) {
    let baseline = read(path.join(rustDir, 'package.json')).version;
    for (const version of remoteVersions) if (compare(version, baseline) > 0) baseline = version;
    const version = next(baseline);
    syncRustVersion(rustDir, version);

    const env = desktopBuildEnvironment();
    const npmRes = process.platform === 'win32'
      ? spawnSync(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd run build'], { cwd: rustDir, env, stdio: 'inherit', windowsHide: true })
      : spawnSync('npm', ['run', 'build'], { cwd: rustDir, env, stdio: 'inherit' });
    if (npmRes.status !== 0) throw Error('云舵 Rust 前端构建失败');

    const enginePath = path.join(rustDir, 'src-tauri/target/release/autoship-engine.exe');
    fs.mkdirSync(path.dirname(enginePath), { recursive: true });
    const goRes = spawnSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', enginePath, './cmd/autoship'], {
      cwd: project,
      env: { ...env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' },
      stdio: 'inherit',
    });
    if (goRes.status !== 0 || !fs.existsSync(enginePath)) throw Error('云舵本机直连引擎编译失败');

    const cargoRes = spawnSync('cargo', cargoBuildArgs(env), { cwd: path.join(rustDir, 'src-tauri'), env, stdio: 'inherit' });
    if (cargoRes.status !== 0) throw Error('云舵 Rust 二进制编译失败');

    const packRes = spawnSync(process.execPath, [path.join(rustDir, 'scripts/pack-windows-update.cjs'), '--channel', channel], { cwd: project, env, stdio: 'inherit' });
    if (packRes.status !== 0) throw Error('云舵 Windows 安装包签名打包失败');

    const filename = `OpsDeck-${version}-win-x64.exe`;
    const installerPath = path.join(rustDir, 'src-tauri/target/release/bundle/nsis', filename);
    const { file, envelope, latestYml } = windowsUpdateMetadata(installerPath, version, privateFile, undefined, channel);
    const versionDir = path.join(publicDir, 'versions', version);
    fs.mkdirSync(versionDir, { recursive: true });
    fs.copyFileSync(installerPath, path.join(versionDir, filename));
    fs.writeFileSync(path.join(versionDir, 'latest.yml'), latestYml, 'utf8');
    write(path.join(versionDir, 'release.json'), envelope);
    write(path.join(publicDir, pointer), envelope);
    write(receiptFile, { fingerprint: desktopFingerprint(project), version, file });
    pruneOldVersions(publicDir, version);
  }
  const signed = read(path.join(publicDir, pointer));
  const payload = JSON.parse(Buffer.from(signed.payload, 'base64'));
  const destination = path.join(output, 'desktop-updates/windows/x64');
  fs.mkdirSync(destination, { recursive: true });
  fs.copyFileSync(path.join(publicDir, pointer), path.join(destination, pointer));
  fs.cpSync(path.join(publicDir, 'versions', payload.version), path.join(destination, 'versions', payload.version), { recursive: true });
  if (channel === 'stable') await includeMacDesktop(output, project, privateFile);
  console.log(`云舵 Rust 桌面更新包已纳入部署：${payload.version}，通道：${channel}`);
  return payload.version;
}
async function includeMacDesktop(output, project = root, privateFile = ensureSigningKey(project)) {
  // Mac 产物必须来自 macOS 构建机；Windows 部署脚本只校验、签名清单和纳入发布。
  const input = path.join(project, '.local/desktop-macos');
  const metadata = path.join(input, 'latest-mac.yml');
  if (!fs.existsSync(metadata)) return false;
  const content = fs.readFileSync(metadata, 'utf8');
  // 旧 Electron 构建缓存不能重新进入只支持 Rust 的发行包。
  if (!/^opsdeckRuntime:\s*rust-tauri\s*$/m.test(content)) {
    console.warn('Mac 缓存不是 Rust 安装包，本次跳过；请先运行 Rust Mac 构建入口。');
    return false;
  }
  const version = content.match(/^version:\s*['"]?(\d+\.\d+\.\d+)['"]?\s*$/m)?.[1];
  if (!version) throw Error('Mac 更新描述文件缺少有效版本');
  // Mac 为可选附带产物；文件未齐时不发布该平台，也不阻断已完成的 Windows 构建。
  const required = [`OpsDeck-${version}-mac-universal.zip`, `OpsDeck-${version}-mac-universal.dmg`];
  const missing = required.filter(name => {
    try { const info = fs.statSync(path.join(input, name)); return !info.isFile() || info.size === 0; }
    catch (error) { if (error.code === 'ENOENT') return true; throw error; }
  });
  if (missing.length) {
    console.warn(`Mac 产物尚未齐备：${missing.join('、')}。本次跳过 Mac 更新，保留服务器现有 Mac 版本，继续构建 Windows 部署包。`);
    return false;
  }
  async function describe(name) {
    const filename = path.join(input, name);
    if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) throw Error(`Mac 安装包不完整：${name}`);
    return describeReleaseFile(filename, name);
  }
  const files = [await describe(`OpsDeck-${version}-mac-universal.zip`)];
  const downloads = [await describe(`OpsDeck-${version}-mac-universal.dmg`)];
  const payload = { schemaVersion: 1, platform: 'mac', arch: 'universal', version, files, downloads,
    ...( /^opsdeckInstallMode:\s*manual\s*$/m.test(content) ? { installMode: 'manual' } : {}) };
  const cache = path.join(project, '.local/desktop-release/mac/universal');
  const versionDir = path.join(cache, 'versions', version);
  let envelope;
  if (fs.existsSync(versionDir)) {
    envelope = read(path.join(versionDir, 'release.json'));
    const existing = require('./update-security.cjs').verifyManifest(envelope, fs.readFileSync(path.join(project, 'scripts/update-public.pem')), 'mac', 'universal');
    if (JSON.stringify(existing) !== JSON.stringify(payload) || fs.readFileSync(path.join(versionDir, 'latest-mac.yml'), 'utf8') !== content) throw Error('同版本 Mac 产物已存在且内容不同，请先增加 Mac 版本');
  } else {
    fs.mkdirSync(versionDir, { recursive: true });
    for (const item of [...files, ...downloads]) fs.copyFileSync(path.join(input, item.url), path.join(versionDir, item.url));
    fs.copyFileSync(metadata, path.join(versionDir, 'latest-mac.yml'));
    envelope = signRelease(payload, privateFile);
    write(path.join(versionDir, 'release.json'), envelope);
  }
  write(path.join(cache, 'release.json'), envelope);
  pruneOldVersions(cache, version);
  const destination = path.join(output, 'desktop-updates/mac/universal');
  fs.mkdirSync(destination, { recursive: true });
  fs.copyFileSync(path.join(cache, 'release.json'), path.join(destination, 'release.json'));
  fs.cpSync(versionDir, path.join(destination, 'versions', version), { recursive: true });
  console.log(`Mac 桌面下载包已纳入部署：${version}`);
  return true;
}
function verifyCached(directory, receipt, project = root, channel = 'stable') {
  try {
    const signed = read(path.join(directory, channel === 'beta' ? 'release-beta.json' : 'release.json'));
    const payload = require('./update-security.cjs').verifyManifest(signed, fs.readFileSync(path.join(project, 'scripts/update-public.pem')));
    const file = describeReleaseFile(path.join(directory, 'versions', receipt.version, receipt.file.url));
    return (payload.channel || 'stable') === channel && payload.version === receipt.version && payload.files[0].sha512 === receipt.file.sha512 && file.size === payload.files[0].size && file.sha512 === receipt.file.sha512;
  } catch { return false; }
}
module.exports = { desktopBuildEnvironment, cargoBuildArgs, reserve, compare, next, desktopFingerprint, ensureSigningKey, signRelease, describeReleaseFile, windowsUpdateMetadata, pruneOldVersions, buildDesktop, includeMacDesktop };
if (require.main === module) (async () => {
  const [action, output, minimum] = process.argv.slice(2);
  if (action === 'reserve') write(output, reserve(root, minimum));
  else if (action === 'desktop') await buildDesktop(output, root, minimum || 'stable');
  else throw Error('不支持的构建命令');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
