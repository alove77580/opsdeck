// 作者：Lethe；创建日期：2026-12-11。
// 使用本机 NSIS 将 Rust 构建的 yunduo.exe 打包为可自动卸载旧版 Electron OpsDeck 的安装程序，
// 并按旧版 Windows 更新通道格式签名、校验，输出 dist/autoship-desktop-linux-amd64.tar.gz（仅更新 Windows，不触碰 Mac）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const rustDir = path.join(root, 'desktop-rust');
const tauriDir = path.join(rustDir, 'src-tauri');
const pkg = JSON.parse(fs.readFileSync(path.join(rustDir, 'package.json'), 'utf8'));
const version = pkg.version;
const channel = process.argv[2] === '--channel' ? process.argv[3] : 'stable';
if (!['stable', 'beta'].includes(channel) || (process.argv.length > 2 && (process.argv[2] !== '--channel' || process.argv.length !== 4))) throw new Error('请使用 --channel stable 或 --channel beta');
const pointer = channel === 'beta' ? 'release-beta.json' : 'release.json';

const { ensureSigningKey, windowsUpdateMetadata } = require('../../scripts/release-tools.cjs');
const { verifyManifest, matchUpdate } = require('../../scripts/update-security.cjs');

function findMakensis() {
  const candidates = [];
  const localApp = process.env.LOCALAPPDATA || '';
  if (process.env.NSIS_HOME) candidates.push(path.join(process.env.NSIS_HOME, 'makensis.exe'));
  if (localApp) candidates.push(path.join(localApp, 'tauri', 'NSIS', 'makensis.exe'));
  candidates.push('C:\\Program Files (x86)\\NSIS\\makensis.exe', 'C:\\Program Files\\NSIS\\makensis.exe');
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) throw new Error('未找到 makensis.exe，请安装 NSIS 或设置 NSIS_HOME');
  return found;
}

const exePath = path.join(tauriDir, 'target/release/yunduo.exe');
if (!fs.existsSync(exePath)) {
  throw new Error(`未找到 Release 可执行文件：${exePath}`);
}

const enginePath = path.join(tauriDir, 'target/release/autoship-engine.exe');
// 始终确保随包携带最新编译的本机 Go 引擎（autoship-engine.exe），与 yunduo.exe 同级安装。
console.log('编译桌面本机直连引擎 autoship-engine.exe…');
const goRes = spawnSync(
  'go',
  ['build', '-trimpath', '-ldflags=-s -w', '-o', enginePath, './cmd/autoship'],
  {
    cwd: root,
    env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' },
    stdio: 'inherit'
  }
);
if (goRes.status !== 0 || !fs.existsSync(enginePath)) {
  throw new Error('编译本机直连引擎 autoship-engine.exe 失败');
}

const nsisDir = path.join(tauriDir, 'target/release/bundle/nsis');
fs.mkdirSync(nsisDir, { recursive: true });
// 清理更早版本的旧安装包，只保留最新版
for (const old of fs.readdirSync(nsisDir)) {
  if (old.endsWith('.exe')) fs.rmSync(path.join(nsisDir, old), { force: true });
}

const filename = `OpsDeck-${version}-win-x64.exe`;
const installerOut = path.join(nsisDir, filename);
const makensis = findMakensis();
console.log(`使用 NSIS 打包安装程序：${makensis}`);

const nsisRes = spawnSync(
  makensis,
  [
    '/INPUTCHARSET',
    'UTF8',
    `/DAPP_VERSION=${version}`,
    `/DAPP_ENGINE_PATH=${enginePath}`,
    `/DOUT_FILE=${installerOut}`,
    path.join(tauriDir, 'yunduo-installer.nsi')
  ],
  { cwd: tauriDir, stdio: 'inherit' }
);
if (nsisRes.status !== 0 || !fs.existsSync(installerOut)) {
  throw new Error('NSIS 打包失败');
}

const privateFile = ensureSigningKey(root);
const publicKey = fs.readFileSync(path.join(root, 'scripts/update-public.pem'));
const { file: fileEntry, envelope, latestYml } = windowsUpdateMetadata(installerOut, version, privateFile, undefined, channel);
const { size } = fileEntry;

// 使用独立更新协议模块自检，确保签名清单与 Rust 客户端一致。
const verified = verifyManifest(envelope, publicKey, 'windows', 'x64');
matchUpdate({ version, files: [fileEntry] }, verified);

const staging = path.join(root, 'dist', `.rust-desktop-bundle-${process.pid}`);
const winRoot = path.join(staging, 'desktop-updates/windows/x64');
const verDir = path.join(winRoot, 'versions', version);
fs.mkdirSync(verDir, { recursive: true });

fs.copyFileSync(installerOut, path.join(verDir, filename));
fs.writeFileSync(path.join(verDir, 'latest.yml'), latestYml, 'utf8');
fs.writeFileSync(path.join(verDir, 'release.json'), JSON.stringify(envelope, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(winRoot, pointer), JSON.stringify(envelope, null, 2) + '\n', 'utf8');
fs.writeFileSync(
  path.join(staging, 'bundle.json'),
  JSON.stringify({ mode: 'desktop', architecture: 'amd64', desktopChannel: channel, deploymentLayout: 'mounted-v1' }, null, 2) + '\n',
  'utf8'
);

const archive = path.join(root, 'dist', 'autoship-desktop-linux-amd64.tar.gz');
const tempArchive = `${archive}.${process.pid}.tmp`;
const tarRes = spawnSync('tar.exe', ['-czf', tempArchive, '-C', staging, 'bundle.json', 'desktop-updates'], {
  stdio: 'inherit'
});
fs.rmSync(staging, { recursive: true, force: true });
if (tarRes.status !== 0) {
  fs.rmSync(tempArchive, { force: true });
  throw new Error('tar.exe 打包桌面更新包失败');
}
fs.renameSync(tempArchive, archive);

console.log(`Windows 无缝迁移更新包已生成并通过旧版签名校验：${archive}`);
console.log(`版本：${version}，安装包：${filename}，体积：${(size / 1024 / 1024).toFixed(2)} MB`);
