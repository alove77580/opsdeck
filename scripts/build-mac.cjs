// 作者：Lethe；创建日期：2026-12-10。
'use strict';
// Mac 本地入口复用 Rust 通用构建器，不再调用 Electron 打包链。
const fs = require('node:fs');
const path = require('node:path');
const { buildRustDesktop } = require('./build-rust-desktop.cjs');
const { includeMacDesktop, ensureSigningKey, describeReleaseFile } = require('./release-tools.cjs');
const { createMacBundle } = require('./mac-bundle.cjs');
const root = path.resolve(__dirname, '..');
async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help')) { console.log('node scripts/build-mac.cjs [--signed] [--force] [--bundle]'); return; }
  if (process.platform !== 'darwin') throw Error('必须在 macOS 上构建。');
  for (const arg of args) if (!['--signed', '--force', '--bundle'].includes(arg)) throw Error(`未知参数：${arg}`);
  if (args.has('--bundle')) ensureSigningKey(root);
  buildRustDesktop({ signed: args.has('--signed') });
  if (!args.has('--bundle')) return;
  const staging = fs.mkdtempSync(path.join(root, '.local/mac-bundle-'));
  try {
    if (!await includeMacDesktop(staging, root)) throw Error('Mac 构建产物不完整。');
    fs.writeFileSync(path.join(staging, 'bundle.json'), JSON.stringify({ mode: 'desktop', architecture: 'amd64', deploymentLayout: 'mounted-v1' }));
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    const archive = path.join(root, 'dist/autoship-desktop-mac.tar.gz');
    createMacBundle(staging, `${archive}.tmp`);
    fs.renameSync(`${archive}.tmp`, archive);
    fs.writeFileSync(path.join(root, '.local/mac-bundle.json'), JSON.stringify({ runtime: 'rust-tauri', signed: args.has('--signed'), installMode: 'manual', sha512: describeReleaseFile(archive).sha512 }, null, 2) + '\n');
    console.log(archive);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
