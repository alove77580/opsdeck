// 作者：Lethe；创建日期：2026-12-18。
// 本地与 GitHub 共用 Rust 桌面构建入口，安装包包含同架构的 Go 本机引擎。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const desktop = path.join(root, 'desktop-rust');

function run(command, args, cwd = root, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${command} 执行失败，退出码：${result.status}`);
}

function npm(args, env = process.env) {
  if (process.platform === 'win32') {
    // 参数仅来自固定构建命令，不接受外部命令文本。
    run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm.cmd ${args.join(' ')}`], desktop, env);
  } else run('npm', args, desktop, env);
}

function buildRustDesktop({ signed = false } = {}) {
  if (!['win32', 'darwin'].includes(process.platform)) throw Error('请在 Windows 或 macOS 上构建安装包。');
  if (process.platform === 'win32' && process.arch !== 'x64') throw Error('当前 Windows 安装包仅支持 x64 构建机。');
  if (signed && process.platform === 'darwin' && !process.env.APPLE_SIGNING_IDENTITY) {
    throw Error('正式 Mac 签名需要 APPLE_SIGNING_IDENTITY 与系统钥匙串中的对应证书。');
  }
  const mac = process.platform === 'darwin';
  const platform = mac ? 'mac-universal' : 'windows-x64';
  const work = path.join(root, '.local', `rust-build-${platform}`);
  fs.mkdirSync(work, { recursive: true });
  const lock = path.join(work, 'build.lock');
  const handle = fs.openSync(lock, 'wx');
  try {
    const version = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8')).version;
    const configVersion = JSON.parse(fs.readFileSync(path.join(desktop, 'src-tauri/tauri.conf.json'), 'utf8')).version;
    if (version !== configVersion) throw Error('桌面 package.json 与 Tauri 版本不一致。');
    const engine = path.join(work, mac ? 'autoship-engine' : 'autoship-engine.exe');
    const buildEngine = (arch, output) => run('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', output, './cmd/autoship'], root,
      { ...process.env, GOOS: mac ? 'darwin' : 'windows', GOARCH: arch, CGO_ENABLED: '0' });
    if (mac) {
      run('xcode-select', ['-p']);
      buildEngine('amd64', path.join(work, 'engine-amd64'));
      buildEngine('arm64', path.join(work, 'engine-arm64'));
      run('lipo', ['-create', path.join(work, 'engine-amd64'), path.join(work, 'engine-arm64'), '-output', engine]);
      run('codesign', ['--force', '--sign', signed ? process.env.APPLE_SIGNING_IDENTITY : '-', engine]);
      run('rustup', ['target', 'add', 'aarch64-apple-darwin', 'x86_64-apple-darwin']);
    } else buildEngine('amd64', engine);

    const config = { bundle: { resources: { [engine]: path.basename(engine) } } };
    if (mac) config.bundle.macOS = { signingIdentity: signed ? process.env.APPLE_SIGNING_IDENTITY : '-', minimumSystemVersion: '11.0' };
    const configFile = path.join(work, 'tauri-build.json');
    fs.writeFileSync(configFile, JSON.stringify(config));
    npm(['ci', '--no-audit', '--no-fund']);
    // 配置文件路径可能含空格，Windows 使用本机 Node 直接启动项目内的 Tauri CLI。
    const cli = path.join(desktop, 'node_modules/@tauri-apps/cli/tauri.js');
    const args = [cli, 'build', '--ci', '--config', configFile, '--bundles', mac ? 'app,dmg' : 'nsis'];
    if (mac) args.push('--target', 'universal-apple-darwin');
    const buildEnv = { ...process.env };
    // 构建位置由此入口管理，避免外部目标目录使安装包收集路径失配。
    delete buildEnv.CARGO_TARGET_DIR;
    run(process.execPath, args, desktop, buildEnv);

    const bundleRoot = path.join(desktop, 'src-tauri/target', mac ? 'universal-apple-darwin/release/bundle' : 'release/bundle');
    const output = path.join(root, '.local', mac ? 'desktop-macos' : 'desktop-windows');
    const staging = fs.mkdtempSync(path.join(root, '.local', `rust-output-${platform}-`));
    try {
      const bundleDir = path.join(bundleRoot, mac ? 'dmg' : 'nsis');
      const extension = mac ? '.dmg' : '.exe';
      const candidates = fs.readdirSync(bundleDir).filter(name => name.endsWith(extension) && name.includes(`_${version}_`));
      if (candidates.length !== 1) throw Error('安装包数量不唯一，请检查目标目录内的旧构建物。');
      const artifactName = `OpsDeck-${version}-${mac ? 'mac-universal.dmg' : 'win-x64.exe'}`;
      fs.copyFileSync(path.join(bundleDir, candidates[0]), path.join(staging, artifactName));
      if (mac) {
        const apps = fs.readdirSync(path.join(bundleRoot, 'macos')).filter(name => name.endsWith('.app'));
        if (apps.length !== 1) throw Error('Mac 应用包数量不唯一。');
        const appName = apps[0];
        const app = path.join(bundleRoot, 'macos', appName);
        for (const binary of ['MacOS/yunduo', 'Resources/autoship-engine']) {
          const probe = spawnSync('lipo', ['-archs', path.join(app, 'Contents', binary)], { encoding: 'utf8' });
          if (probe.status !== 0 || !probe.stdout.includes('x86_64') || !probe.stdout.includes('arm64')) throw Error(`Mac 通用架构校验失败：${binary}`);
        }
        run('codesign', ['--verify', '--deep', '--strict', app]);
        run('hdiutil', ['verify', path.join(staging, artifactName)]);
        const zip = `OpsDeck-${version}-mac-universal.zip`;
        run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, path.join(staging, zip)]);
        run('unzip', ['-tq', path.join(staging, zip)]);
        const file = name => {
          const content = fs.readFileSync(path.join(staging, name));
          return `  - url: ${name}\n    sha512: ${crypto.createHash('sha512').update(content).digest('base64')}\n    size: ${content.length}\n`;
        };
        // Rust Mac 暂不提供应用内静默更新，分发包统一标记为手动安装。
        fs.writeFileSync(path.join(staging, 'latest-mac.yml'), `version: ${version}\nfiles:\n${file(zip)}${file(artifactName)}opsdeckRuntime: rust-tauri\nopsdeckInstallMode: manual\n`);
      }
      const files = fs.readdirSync(staging);
      if (files.some(name => fs.statSync(path.join(staging, name)).size === 0)) throw Error('构建产物为空。');
      const backup = `${output}.previous`;
      // 只替换本入口固定输出目录，失败时保留此前完整产物。
      fs.rmSync(backup, { recursive: true, force: true });
      if (fs.existsSync(output)) fs.renameSync(output, backup);
      try { fs.renameSync(staging, output); }
      catch (error) { if (fs.existsSync(backup)) fs.renameSync(backup, output); throw error; }
      fs.rmSync(backup, { recursive: true, force: true });
      console.log(`Rust 桌面安装包：${output}`);
      return output;
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  } finally { fs.closeSync(handle); fs.rmSync(lock, { force: true }); }
}

module.exports = { buildRustDesktop };
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => arg !== '--signed')) throw Error('仅支持 --signed 参数。');
    buildRustDesktop({ signed: args.includes('--signed') });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
