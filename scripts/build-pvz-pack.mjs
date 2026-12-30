#!/usr/bin/env node
/**
 * 植物大战僵尸 1（PVZ1）离线资源包构建脚本（开源、跨平台、零额外 npm 依赖）。
 *
 * 版权与自托管边界说明：
 * - 本脚本仅作为离线构建工具提供，仓库内不包含任何受版权保护的游戏素材、音频、图片或构建产物。
 * - 使用者需自行从上游公开仓库或本地合法副本构建，并仅在符合当地法规与授权边界的前提下自托管使用。
 * - 脚本不包含任何私有服务器地址、凭据或硬编码代理；如需代理，请通过标准 HTTP_PROXY / HTTPS_PROXY 环境变量传入。
 *
 * 输出格式：
 * - 无压缩 STORED ZIP（compression method == 0），与 scripts/plugin-format-v2.cjs 使用同一标准 ZIP32 结构与 IEEE CRC32 算法，
 *   无需系统 zip 工具，宿主端可直接按偏移校验解压。
 * - manifest.json（schemaVersion: 1），含 packId、version、entry、file、size、sha256、fileCount。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const DEFAULT_REPO = 'https://github.com/xyxiao001/pvz-web.git';
const DEFAULT_REF = 'main';
const DEFAULT_MIRROR = 'https://gh-proxy.com/';
const DEFAULT_PACK_ID = 'pvz1';
const TEXT_EXT_RE = /\.(?:cjs|mjs|js|json|css|html|svg|txt|ts|map)$/i;
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_OFFSET = 0xffffffff;
const IO_CHUNK_BYTES = 1024 * 1024;
const RESERVED_WIN_NAME_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

// 预生成 IEEE 802.3 CRC32 查找表（多项式 0xedb88320，与 plugin-format-v2.cjs 一致）。
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32Update(crc, buf, length = buf.length) {
  let c = crc >>> 0;
  for (let i = 0; i < length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function crc32Buffer(buf) {
  return (crc32Update(0xffffffff, buf, buf.length) ^ 0xffffffff) >>> 0;
}

function printHelp() {
  console.log(`用法：
  node scripts/build-pvz-pack.mjs [选项]

说明：
  从上游仓库（或本地已有克隆）仅构建 PVZ1 静态站点（排除 apps/pvz2/ 与 Service Worker），
  将相对路径修正为兼容 /packs/<packId>/ 子路径后，打包为无压缩 STORED ZIP 与 manifest.json。
  本脚本仅包含构建逻辑，不内置任何游戏版权素材或私有代理配置。

选项：
  --repo <url>          上游 Git 仓库地址（默认：${DEFAULT_REPO}）
  --ref <ref>           分支、标签或提交哈希（默认：${DEFAULT_REF}）
  --mirror <prefix>     GitHub 加速镜像前缀（默认：${DEFAULT_MIRROR}，失败自动回退直连）
  --no-mirror           禁用镜像，直接访问 --repo
  --source-dir <path>   使用本地已有的上游仓库副本（跳过克隆，且不会修改原目录）
  --work-dir <path>     临时克隆/暂存构建目录（默认：系统临时目录）
  --out-dir <path>      产物输出目录（默认：./pvz-pack-out）
  --version <ver>       指定版本号（默认按上游提交哈希生成 1.0.0-<shortSha>）
  --pack-id <id>        资源包标识（默认：${DEFAULT_PACK_ID}）
  -h, --help            显示本帮助信息

示例：
  node scripts/build-pvz-pack.mjs --out-dir ./out
  node scripts/build-pvz-pack.mjs --source-dir /path/to/pvz-web --work-dir /tmp/pvz-work --out-dir /tmp/pvz-out
  node scripts/build-pvz-pack.mjs --no-mirror --ref main --version 1.0.0-custom --out-dir ./out

代理说明：
  如需经由本地代理下载，请在执行命令前于当前进程设置 HTTP_PROXY / HTTPS_PROXY 环境变量。
`);
}

function sanitizeId(raw, label) {
  const value = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!value || value === '.' || value === '..') {
    throw new Error(`${label} 无效：${raw}`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    repo: DEFAULT_REPO,
    ref: DEFAULT_REF,
    mirror: DEFAULT_MIRROR,
    useMirror: true,
    sourceDir: '',
    workDir: '',
    outDir: path.resolve('pvz-pack-out'),
    version: '',
    packId: DEFAULT_PACK_ID,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[++i];
    };
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--repo') opts.repo = next();
    else if (arg === '--ref') opts.ref = next();
    else if (arg === '--mirror') {
      opts.mirror = next();
      opts.useMirror = Boolean(opts.mirror);
    } else if (arg === '--no-mirror') opts.useMirror = false;
    else if (arg === '--source-dir') opts.sourceDir = path.resolve(next());
    else if (arg === '--work-dir') opts.workDir = path.resolve(next());
    else if (arg === '--out-dir') opts.outDir = path.resolve(next());
    else if (arg === '--version') opts.version = next();
    else if (arg === '--pack-id') opts.packId = next();
    else throw new Error(`未知参数：${arg}（使用 --help 查看说明）`);
  }

  if (opts.help) return opts;
  opts.packId = sanitizeId(opts.packId, 'pack-id');
  if (opts.version) opts.version = sanitizeId(opts.version, 'version');
  if (!opts.sourceDir && !opts.repo) throw new Error('必须提供 --repo 或 --source-dir');
  return opts;
}

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    shell: false,
  });
  if (res.error) throw res.error;
  if (options.allowFail) return res;
  if (res.status !== 0) {
    const detail = options.capture ? `\n${(res.stderr || res.stdout || '').trim()}` : '';
    throw new Error(`命令执行失败 (${res.status}): ${cmd} ${args.join(' ')}${detail}`);
  }
  return res;
}

function runShellCommand(commandLine, options = {}) {
  if (process.platform === 'win32') {
    return run('cmd.exe', ['/d', '/s', '/c', commandLine], options);
  }
  return run('/bin/sh', ['-c', commandLine], options);
}

function removeDirSafe(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function normalizeMirrorPrefix(mirror) {
  const trimmed = String(mirror || '').trim();
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function isCommitSha(ref) {
  return /^[0-9a-f]{7,40}$/i.test(ref);
}

function clonePvz1Sparse(repoUrl, ref, destDir) {
  removeDirSafe(destDir);
  fs.mkdirSync(path.dirname(destDir), { recursive: true });

  const sparsePatterns = [
    '/*',
    '!/apps',
    '!/docs',
    '!/tests',
    '!/public',
    '/src',
    '/tools',
    '/public/manifest.webmanifest',
    '/public/icons',
    '!/public/icons/icon-master.png',
    '/public/assets/music',
    '/public/assets/runtime',
    '/public/assets/original/*.mp3',
    '!/public/assets/original/winmusic.mp3',
    '',
  ].join('\n');

  const commitMode = isCommitSha(ref);
  let partialOk = false;

  if (!commitMode) {
    const cloneRes = run('git', [
      'clone', '--depth', '1', '--branch', ref, '--filter=blob:none', '--sparse', repoUrl, destDir,
    ], { allowFail: true });
    partialOk = cloneRes.status === 0;
  } else {
    const initRes = run('git', ['clone', '--filter=blob:none', '--no-checkout', repoUrl, destDir], { allowFail: true });
    if (initRes.status === 0) {
      const fetchRes = run('git', ['-C', destDir, 'fetch', '--depth', '1', 'origin', ref], { allowFail: true });
      if (fetchRes.status === 0) {
        partialOk = true;
      }
    }
  }

  if (partialOk) {
    run('git', ['-C', destDir, 'sparse-checkout', 'init', '--no-cone']);
    fs.writeFileSync(path.join(destDir, '.git', 'info', 'sparse-checkout'), sparsePatterns, 'utf8');
    const checkoutArgs = commitMode ? ['-C', destDir, 'checkout', ref] : ['-C', destDir, 'checkout'];
    const coRes = run('git', checkoutArgs, { allowFail: true });
    if (coRes.status === 0) return;
    console.warn(`[warn] 稀疏检出失败（${repoUrl}），清理后尝试回退方案。`);
  }

  // 若镜像或服务器不支持 partial clone，回退为浅克隆。
  removeDirSafe(destDir);
  if (!commitMode) {
    run('git', ['clone', '--depth', '1', '--branch', ref, repoUrl, destDir]);
  } else {
    run('git', ['clone', '--no-checkout', repoUrl, destDir]);
    run('git', ['-C', destDir, 'fetch', '--depth', '1', 'origin', ref]);
    run('git', ['-C', destDir, 'checkout', ref]);
  }
}

function acquireSource(opts, workDir) {
  if (opts.sourceDir) {
    if (!fs.existsSync(opts.sourceDir) || !fs.statSync(opts.sourceDir).isDirectory()) {
      throw new Error(`--source-dir 不存在或不是目录：${opts.sourceDir}`);
    }
    console.log(`[info] 使用本地源码目录：${opts.sourceDir}`);
    return opts.sourceDir;
  }

  const cloneDir = path.join(workDir, 'upstream-src');
  const candidates = [];
  if (opts.useMirror) {
    const prefix = normalizeMirrorPrefix(opts.mirror);
    if (prefix) candidates.push(`${prefix}${opts.repo}`);
  }
  candidates.push(opts.repo);

  let lastErr = null;
  for (const url of candidates) {
    console.log(`[info] 正在拉取上游仓库（仅 PVZ1 稀疏路径）：${url} (${opts.ref})`);
    try {
      clonePvz1Sparse(url, opts.ref, cloneDir);
      return cloneDir;
    } catch (err) {
      lastErr = err;
      console.warn(`[warn] 拉取失败：${url} -> ${err.message}`);
      removeDirSafe(cloneDir);
    }
  }
  throw new Error(`无法拉取上游仓库：${lastErr ? lastErr.message : '未知错误'}`);
}

function deriveVersion(sourceDir, explicitVersion) {
  if (explicitVersion) return explicitVersion;
  const res = run('git', ['-C', sourceDir, 'rev-parse', '--short=7', 'HEAD'], { capture: true, allowFail: true });
  if (res.status === 0) {
    const sha = (res.stdout || '').trim();
    if (sha) return sanitizeId(`1.0.0-${sha}`, 'version');
  }
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return sanitizeId(`1.0.0-${dateTag}`, 'version');
}

function shouldSkipSourcePath(relPosix) {
  if (!relPosix) return false;
  const parts = relPosix.split('/');
  const top = parts[0];
  if (top === '.git' || top === 'node_modules' || top === 'dist' || top === 'apps' || top === 'docs' || top === 'tests') {
    return true;
  }
  if (top === 'pnpm-workspace.yaml') return true;
  if (parts.some(p => p === '.DS_Store' || p === 'Thumbs.db')) return true;
  if (relPosix === 'public/icons/icon-master.png') return true;
  if (relPosix === 'public/assets/hd' || relPosix.startsWith('public/assets/hd/')) return true;
  if (relPosix === 'public/assets/portraits' || relPosix.startsWith('public/assets/portraits/')) return true;
  if (relPosix === 'public/assets/original/winmusic.mp3') return true;
  if (relPosix.startsWith('public/assets/original/') && !relPosix.endsWith('.mp3')) return true;
  return false;
}

function copyPvz1Stage(sourceDir, stageDir) {
  removeDirSafe(stageDir);
  fs.mkdirSync(stageDir, { recursive: true });

  function walkCopy(rel) {
    const absSrc = rel ? path.join(sourceDir, rel) : sourceDir;
    const stat = fs.lstatSync(absSrc);
    if (stat.isSymbolicLink()) return;

    const relPosix = rel ? rel.split(path.sep).join('/') : '';
    if (shouldSkipSourcePath(relPosix)) return;

    const absDst = rel ? path.join(stageDir, rel) : stageDir;
    if (stat.isDirectory()) {
      fs.mkdirSync(absDst, { recursive: true });
      for (const name of fs.readdirSync(absSrc)) {
        walkCopy(rel ? path.join(rel, name) : name);
      }
    } else if (stat.isFile()) {
      fs.mkdirSync(path.dirname(absDst), { recursive: true });
      fs.copyFileSync(absSrc, absDst);
    }
  }

  walkCopy('');
  const pkgPath = path.join(stageDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`源码目录缺少 package.json：${sourceDir}`);
  }
}

function patchStageSources(stageDir) {
  // 1. 修正 vite.config.ts：强制 base: './' 并关闭 pwa() 插件（离线缓存由宿主磁盘管理）。
  const viteConfigPath = path.join(stageDir, 'vite.config.ts');
  if (!fs.existsSync(viteConfigPath)) {
    throw new Error('缺少 vite.config.ts，无法按 PVZ1 离线包规则构建');
  }
  const viteConfigContent = `import { defineConfig } from 'vite';
import { runtimePublicAssets } from './tools/build-public-assets';

export default defineConfig({
  base: './',
  plugins: [runtimePublicAssets()],
  preview: { proxy: {} },
  build: { target: 'es2022', copyPublicDir: false },
});
`;
  fs.writeFileSync(viteConfigPath, viteConfigContent, 'utf8');

  // 2. 修正 index.html：移除 webmanifest 声明，确保预加载与图标走相对路径。
  const indexPath = path.join(stageDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    let html = fs.readFileSync(indexPath, 'utf8');
    html = html.replace(/^[ \t]*<link[^>]*rel=["']manifest["'][^>]*>\r?\n?/gim, '');
    html = html.replace(/%BASE_URL%/g, './');
    html = html.replace(/((?:href|src)=["'])\/(assets|icons)\//gi, '$1./$2/');
    fs.writeFileSync(indexPath, html, 'utf8');
  }

  // 3. 禁用 Service Worker 注册与 PWA 在线更新面板，避免在 /packs/pvz1/ 下请求不存在的 sw.js。
  const pwaPath = path.join(stageDir, 'src', 'platform', 'pwa.ts');
  if (fs.existsSync(pwaPath)) {
    const pwaStub = `// 离线包构建补丁：资源离线缓存由宿主磁盘缓存负责，不再注册 Service Worker。
const dialog = document.createElement('dialog');
dialog.className = 'pwa-panel';
dialog.innerHTML = '<h2>离线资源已由宿主管理</h2><p>当前以离线资源包方式运行，无需浏览器 Service Worker 缓存。游戏存档仍保存在当前运行环境。</p><button id="pwa-close">返回</button>';
document.body.append(dialog);
dialog.querySelector<HTMLButtonElement>('#pwa-close')!.onclick = () => dialog.close();
dialog.addEventListener('keydown', event => event.stopPropagation());
document.addEventListener('fullscreenchange', () => {
  (document.fullscreenElement ?? document.body).append(dialog);
});

export async function registerPwa() {
  // 宿主提供离线文件服务，跳过 SW 注册。
}

export function showPwa() {
  dialog.showModal();
}
`;
    fs.writeFileSync(pwaPath, pwaStub, 'utf8');
  }

  // 4. 移除指向 /pvz2/ 的跳转入口，确保离线包仅包含 PVZ1；同时注入 pixi.js/unsafe-eval 以兼容宿主严格 CSP。
  const mainPath = path.join(stageDir, 'src', 'main.ts');
  if (fs.existsSync(mainPath)) {
    let main = fs.readFileSync(mainPath, 'utf8');
    const before = main;
    main = main.replace(/^[ \t]*<a[^>]*href=["']\/?pvz2\/?["'][^>]*>[\s\S]*?<\/a>\r?\n?/gim, '');
    main = main.replace(/<a[^>]*href=["']\/?pvz2\/?["'][^>]*>[\s\S]*?<\/a>/gi, '');
    if (main !== before) {
      console.log('[info] 已从 src/main.ts 移除 PVZ2 跳转链接');
    }
    if (!main.includes('pixi.js/unsafe-eval')) {
      main = `import 'pixi.js/unsafe-eval';\n${main}`;
      console.log('[info] 已在 src/main.ts 注入 pixi.js/unsafe-eval（兼容严格 CSP）');
    }
    fs.writeFileSync(mainPath, main, 'utf8');
  }
  const scenePath = path.join(stageDir, 'src', 'rendering', 'scene.ts');
  if (fs.existsSync(scenePath)) {
    const scene = fs.readFileSync(scenePath, 'utf8');
    if (!scene.includes('pixi.js/unsafe-eval')) {
      fs.writeFileSync(scenePath, `import 'pixi.js/unsafe-eval';\n${scene}`, 'utf8');
      console.log('[info] 已在 src/rendering/scene.ts 注入 pixi.js/unsafe-eval（兼容严格 CSP）');
    }
  }
}

function installDependencies(stageDir) {
  const env = {
    COREPACK_ENABLE_STRICT: '0',
    npm_config_manage_package_manager_versions: 'false',
    pnpm_config_manage_package_manager_versions: 'false',
  };

  const pnpmCheck = runShellCommand('pnpm --version', { allowFail: true, capture: true, cwd: stageDir, env });
  if (pnpmCheck.status === 0) {
    console.log(`[info] 使用 pnpm ${pnpmCheck.stdout.trim()} 安装构建依赖…`);
    const frozenRes = runShellCommand('pnpm install --frozen-lockfile', { allowFail: true, cwd: stageDir, env });
    if (frozenRes.status === 0) return;
    console.warn('[warn] pnpm --frozen-lockfile 失败，回退为 pnpm install --no-frozen-lockfile');
    runShellCommand('pnpm install --no-frozen-lockfile', { cwd: stageDir, env });
    return;
  }

  console.log('[info] 未检测到 pnpm，改用 npm install 安装构建依赖…');
  runShellCommand('npm install --no-audit --no-fund', { cwd: stageDir, env });
}

function buildPvz1(stageDir) {
  const tscBin = path.join(stageDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const viteBin = path.join(stageDir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(tscBin) || !fs.existsSync(viteBin)) {
    throw new Error('构建依赖缺失：未找到 typescript 或 vite');
  }
  console.log('[info] 执行 TypeScript 类型检查（tsc --noEmit）…');
  run(process.execPath, [tscBin, '--noEmit'], { cwd: stageDir });
  console.log('[info] 执行 PVZ1 Vite 生产构建…');
  run(process.execPath, [viteBin, 'build'], { cwd: stageDir });
}

function pruneReplacedClips(stageDir, distDir) {
  const clipsDir = path.join(distDir, 'assets', 'runtime', 'clips');
  const actorIndexPath = path.join(stageDir, 'src', 'rendering', 'actor-motion-index.json');
  const effectsPath = path.join(distDir, 'assets', 'runtime', 'effects.json');
  const animationsJsonPath = path.join(distDir, 'assets', 'runtime', 'animations.json');

  if (!fs.existsSync(clipsDir) || !fs.existsSync(actorIndexPath)) return;

  // 对齐上游 tools/build-pwa.ts 的离线过滤规则，并强制保留 effects.json 实际引用的贴图页。
  const nativeClips = new Set(Object.keys(JSON.parse(fs.readFileSync(actorIndexPath, 'utf8'))));
  const activePages = new Set();
  if (fs.existsSync(effectsPath)) {
    const effects = JSON.parse(fs.readFileSync(effectsPath, 'utf8'));
    for (const anim of Object.values(effects.animations || {})) {
      for (const page of anim.pages || []) activePages.add(String(page));
    }
  }
  const replacedPlantRe = /^(?:gargantuar-.+|peashooter|sunflower|threepeater|gatlingpea|twinsunflower|wintermelon|(?:cabbagepult|kernelpult|melonpult)(?:-attack)?)-\d+\.webp$/;

  let removedCount = 0;
  let removedBytes = 0;
  for (const name of fs.readdirSync(clipsDir)) {
    const relPage = `clips/${name}`;
    if (activePages.has(relPage)) continue;
    const stem = name.replace(/-\d+\.webp$/, '');
    if (nativeClips.has(stem) || replacedPlantRe.test(name)) {
      const target = path.join(clipsDir, name);
      const stat = fs.statSync(target);
      if (stat.isFile()) {
        fs.rmSync(target, { force: true });
        removedCount++;
        removedBytes += stat.size;
      }
    }
  }
  if (fs.existsSync(animationsJsonPath)) {
    const stat = fs.statSync(animationsJsonPath);
    fs.rmSync(animationsJsonPath, { force: true });
    removedCount++;
    removedBytes += stat.size;
  }
  if (removedCount > 0) {
    console.log(`[info] 已裁剪上游已替换的旧动画页：${removedCount} 个文件，节省 ${(removedBytes / 1048576).toFixed(2)} MiB`);
  }
}

function patchBuiltDist(stageDir, distDir) {
  // 清理多余的 SW、webmanifest 与 PVZ2 目录（若存在）。
  for (const extra of ['sw.js', 'manifest.webmanifest', 'pvz2', 'icons/icon-master.png']) {
    const target = path.join(distDir, extra);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      console.log(`[info] 已从 dist 移除：${extra}`);
    }
  }
  pruneReplacedClips(stageDir, distDir);

  let cssRewrites = 0;
  let htmlRewrites = 0;

  function walk(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!entry.isFile()) continue;

      const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
      const relDir = path.posix.dirname(relPosix);

      if (relPosix.endsWith('.css')) {
        const original = fs.readFileSync(absPath, 'utf8');
        // 把 root-relative 的 url('/assets/...') 或 url('/icons/...') 改写为相对当前 CSS 文件目录的路径。
        const patched = original.replace(/url\((['"]?)\/(assets|icons)\/([^)'"]+)\1\)/g, (_m, quote, rootFolder, rest) => {
          cssRewrites++;
          const target = `${rootFolder}/${rest}`;
          let relativeTarget = path.posix.relative(relDir === '.' ? '' : relDir, target);
          if (!relativeTarget.startsWith('.')) relativeTarget = `./${relativeTarget}`;
          return `url(${quote}${relativeTarget}${quote})`;
        });
        if (patched !== original) fs.writeFileSync(absPath, patched, 'utf8');
      } else if (relPosix.endsWith('.html')) {
        const original = fs.readFileSync(absPath, 'utf8');
        let patched = original.replace(/^[ \t]*<link[^>]*rel=["']manifest["'][^>]*>\r?\n?/gim, '');
        patched = patched.replace(/((?:href|src)=["'])\/(assets|icons)\//gi, (_m, prefix, folder) => {
          htmlRewrites++;
          return `${prefix}./${folder}/`;
        });
        if (patched !== original) fs.writeFileSync(absPath, patched, 'utf8');
      }
    }
  }

  walk(distDir);
  console.log(`[info] dist 路径修正完成：CSS url() ${cssRewrites} 处，HTML 属性 ${htmlRewrites} 处`);

  // 审计剩余可疑根相对引用，便于发包前及时发现遗漏。
  const suspicious = [];
  const suspiciousRe = /(?:url\(['"]?|href=['"]|src=['"]|fetch\(['"`])\/(?:assets|icons|pvz2|sw\.js|manifest\.webmanifest)/g;
  function audit(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        audit(absPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(?:html|css|js|mjs)$/i.test(entry.name)) continue;
      const content = fs.readFileSync(absPath, 'utf8');
      const matches = content.match(suspiciousRe);
      if (matches && matches.length > 0) {
        const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
        suspicious.push(`${relPosix}: ${[...new Set(matches)].join(', ')}`);
      }
    }
  }
  audit(distDir);
  if (suspicious.length > 0) {
    throw new Error(`dist 仍存在会导致子路径 404 的根相对引用：\n${suspicious.join('\n')}`);
  }
}

function validateSafeZipPath(relPosix) {
  if (!relPosix || relPosix.includes('\\') || relPosix.startsWith('/') || relPosix.endsWith('/')) {
    throw new Error(`ZIP 路径无效：${relPosix}`);
  }
  const parts = relPosix.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) || RESERVED_WIN_NAME_RE.test(part)) {
      throw new Error(`ZIP 路径段不安全：${relPosix}`);
    }
  }
  return relPosix;
}

function shouldSkipPackEntry(relPosix) {
  const parts = relPosix.split('/');
  if (parts.some(p => p === 'node_modules' || p === '.git' || p === '.DS_Store' || p === 'Thumbs.db')) return true;
  if (parts[0].toLowerCase() === 'pvz2') return true;
  if (relPosix === 'sw.js' || relPosix === 'manifest.webmanifest' || relPosix === 'icons/icon-master.png') return true;
  return false;
}

function collectDistFiles(distDir) {
  const files = [];
  function walk(rel) {
    const abs = rel ? path.join(distDir, rel) : distDir;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) {
      throw new Error(`打包目录不允许包含符号链接：${rel}`);
    }
    if (stat.isDirectory()) {
      const children = fs.readdirSync(abs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const name of children) {
        const nextRel = rel ? `${rel}/${name}` : name;
        if (shouldSkipPackEntry(nextRel)) continue;
        walk(nextRel);
      }
      return;
    }
    if (!stat.isFile()) {
      throw new Error(`打包目录包含特殊文件：${rel}`);
    }
    if (shouldSkipPackEntry(rel)) return;
    const safeRel = validateSafeZipPath(rel);
    files.push({ rel: safeRel, abs });
  }

  walk('');
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const seenLower = new Set();
  for (const item of files) {
    const lower = item.rel.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`存在大小写冲突的重复路径：${item.rel}`);
    }
    seenLower.add(lower);
  }
  const lowerSet = seenLower;
  for (const item of files) {
    const parts = item.rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/').toLowerCase();
      if (lowerSet.has(prefix)) {
        throw new Error(`存在文件与目录同名冲突：${item.rel}`);
      }
    }
  }
  if (!files.some(f => f.rel === 'index.html')) {
    throw new Error('dist 目录缺少入口文件 index.html');
  }
  if (files.length > ZIP32_MAX_ENTRIES) {
    throw new Error(`文件数量超出标准 ZIP32 上限（${ZIP32_MAX_ENTRIES}）：${files.length}`);
  }
  return files;
}

function writeAll(fd, buf, hash) {
  let pos = 0;
  while (pos < buf.length) {
    pos += fs.writeSync(fd, buf, pos, buf.length - pos);
  }
  if (hash) hash.update(buf);
}

function writeStoredZip(files, zipPath) {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  const tempPath = `${zipPath}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(tempPath, 'w');
  const sha = crypto.createHash('sha256');
  const centralParts = [];
  const ioBuf = Buffer.allocUnsafe(IO_CHUNK_BYTES);
  let offset = 0;

  try {
    for (const item of files) {
      const nameBuf = Buffer.from(item.rel, 'utf8');
      const isAscii = nameBuf.length === item.rel.length && [...nameBuf].every(b => b < 0x80);
      const flags = isAscii ? 0 : 0x0800;

      // 文本文件统一 LF 换行，保证跨平台构建结果一致；二进制资源流式计算 CRC32。
      let size = 0;
      let crc = 0;
      let textBuf = null;
      if (TEXT_EXT_RE.test(item.rel)) {
        const raw = fs.readFileSync(item.abs);
        const normalized = Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        textBuf = normalized;
        size = normalized.length;
        crc = crc32Buffer(normalized);
      } else {
        const stat = fs.statSync(item.abs);
        size = stat.size;
        if (size > ZIP32_MAX_OFFSET) {
          throw new Error(`单个文件超过 ZIP32 4GiB 上限：${item.rel}`);
        }
        const inFd = fs.openSync(item.abs, 'r');
        try {
          let running = 0xffffffff;
          while (true) {
            const read = fs.readSync(inFd, ioBuf, 0, IO_CHUNK_BYTES, null);
            if (read === 0) break;
            running = crc32Update(running, ioBuf, read);
          }
          crc = (running ^ 0xffffffff) >>> 0;
        } finally {
          fs.closeSync(inFd);
        }
      }

      if (offset + 30 + nameBuf.length + size > ZIP32_MAX_OFFSET) {
        throw new Error('ZIP 总体积超过标准 ZIP32 4GiB 上限');
      }

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(0, 8); // method == 0 (STORED)
      local.writeUInt16LE(0, 10);
      local.writeUInt16LE(0, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(size, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);

      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(flags, 8);
      cd.writeUInt16LE(0, 10); // method == 0 (STORED)
      cd.writeUInt16LE(0, 12);
      cd.writeUInt16LE(0, 14);
      cd.writeUInt32LE(crc, 16);
      cd.writeUInt32LE(size, 20);
      cd.writeUInt32LE(size, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);
      cd.writeUInt16LE(0, 32);
      cd.writeUInt16LE(0, 34);
      cd.writeUInt16LE(0, 36);
      cd.writeUInt32LE(0, 38);
      cd.writeUInt32LE(offset, 42);

      writeAll(fd, local, sha);
      writeAll(fd, nameBuf, sha);
      if (textBuf) {
        writeAll(fd, textBuf, sha);
      } else {
        const inFd = fs.openSync(item.abs, 'r');
        try {
          let remaining = size;
          while (remaining > 0) {
            const read = fs.readSync(inFd, ioBuf, 0, Math.min(IO_CHUNK_BYTES, remaining), null);
            if (read === 0) throw new Error(`读取文件提前结束：${item.rel}`);
            const slice = read === ioBuf.length ? ioBuf : ioBuf.subarray(0, read);
            writeAll(fd, slice, sha);
            remaining -= read;
          }
        } finally {
          fs.closeSync(inFd);
        }
      }

      centralParts.push(cd, nameBuf);
      offset += local.length + nameBuf.length + size;
    }

    const cdBuf = Buffer.concat(centralParts);
    if (offset + cdBuf.length + 22 > ZIP32_MAX_OFFSET) {
      throw new Error('ZIP 中央目录超过标准 ZIP32 4GiB 上限');
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    writeAll(fd, cdBuf, sha);
    writeAll(fd, eocd, sha);
    const totalSize = offset + cdBuf.length + eocd.length;
    fs.closeSync(fd);
    fs.renameSync(tempPath, zipPath);
    return { size: totalSize, sha256: sha.digest('hex'), fileCount: files.length };
  } catch (err) {
    try { fs.closeSync(fd); } catch {}
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

function readExact(fd, length, position) {
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const read = fs.readSync(fd, buf, total, length - total, position + total);
    if (read === 0) throw new Error(`ZIP 读取越界：offset=${position}, need=${length}`);
    total += read;
  }
  return buf;
}

function verifyStoredZip(zipPath, manifest) {
  const stat = fs.statSync(zipPath);
  if (stat.size !== manifest.size || stat.size < 22) {
    throw new Error(`ZIP 大小校验失败：期望 ${manifest.size}，实际 ${stat.size}`);
  }

  const fd = fs.openSync(zipPath, 'r');
  try {
    const eocdOffset = stat.size - 22;
    const eocd = readExact(fd, 22, eocdOffset);
    if (eocd.readUInt32LE(0) !== 0x06054b50 || eocd.readUInt16LE(4) !== 0 || eocd.readUInt16LE(6) !== 0 || eocd.readUInt16LE(20) !== 0) {
      throw new Error('ZIP EOCD 头校验失败');
    }
    const entriesDisk = eocd.readUInt16LE(8);
    const entriesTotal = eocd.readUInt16LE(10);
    const cdSize = eocd.readUInt32LE(12);
    const cdOffset = eocd.readUInt32LE(16);
    if (entriesDisk !== entriesTotal || entriesTotal !== manifest.fileCount || cdOffset + cdSize !== eocdOffset) {
      throw new Error('ZIP 中央目录索引校验失败');
    }

    const cdBuf = readExact(fd, cdSize, cdOffset);
    const ioBuf = Buffer.allocUnsafe(IO_CHUNK_BYTES);
    const names = new Set();
    let cdCursor = 0;
    let localOffset = 0;

    for (let i = 0; i < entriesTotal; i++) {
      if (cdCursor + 46 > cdBuf.length || cdBuf.readUInt32LE(cdCursor) !== 0x02014b50) {
        throw new Error(`ZIP 中央目录项 ${i} 签名无效`);
      }
      const flags = cdBuf.readUInt16LE(cdCursor + 8);
      const method = cdBuf.readUInt16LE(cdCursor + 10);
      const crc = cdBuf.readUInt32LE(cdCursor + 16);
      const compSize = cdBuf.readUInt32LE(cdCursor + 20);
      const uncompSize = cdBuf.readUInt32LE(cdCursor + 24);
      const nameLen = cdBuf.readUInt16LE(cdCursor + 28);
      const extraLen = cdBuf.readUInt16LE(cdCursor + 30);
      const commentLen = cdBuf.readUInt16LE(cdCursor + 32);
      const extAttr = cdBuf.readUInt32LE(cdCursor + 38);
      const entryOffset = cdBuf.readUInt32LE(cdCursor + 42);
      const nextCd = cdCursor + 46 + nameLen;
      if (nextCd > cdBuf.length || method !== 0 || compSize !== uncompSize || extraLen !== 0 || commentLen !== 0 || extAttr !== 0 || entryOffset !== localOffset) {
        throw new Error(`ZIP 中央目录项 ${i} 属性不受支持或偏移不一致`);
      }
      if (flags !== 0 && flags !== 0x0800) {
        throw new Error(`ZIP 中央目录项 ${i} 标志位无效：${flags}`);
      }
      const name = validateSafeZipPath(cdBuf.subarray(cdCursor + 46, nextCd).toString('utf8'));
      if (shouldSkipPackEntry(name)) {
        throw new Error(`ZIP 不应包含被排除文件：${name}`);
      }
      const lower = name.toLowerCase();
      if (names.has(lower)) throw new Error(`ZIP 存在重复文件：${name}`);
      names.add(lower);

      const local = readExact(fd, 30 + nameLen, localOffset);
      if (
        local.readUInt32LE(0) !== 0x04034b50 ||
        local.readUInt16LE(6) !== flags ||
        local.readUInt16LE(8) !== 0 ||
        local.readUInt32LE(14) !== crc ||
        local.readUInt32LE(18) !== uncompSize ||
        local.readUInt32LE(22) !== uncompSize ||
        local.readUInt16LE(26) !== nameLen ||
        local.readUInt16LE(28) !== 0 ||
        local.subarray(30, 30 + nameLen).toString('utf8') !== name
      ) {
        throw new Error(`ZIP 本地文件头与中央目录不一致：${name}`);
      }

      let remaining = uncompSize;
      let dataPos = localOffset + 30 + nameLen;
      let running = 0xffffffff;
      while (remaining > 0) {
        const read = fs.readSync(fd, ioBuf, 0, Math.min(IO_CHUNK_BYTES, remaining), dataPos);
        if (read === 0) throw new Error(`ZIP 内容提前结束：${name}`);
        running = crc32Update(running, ioBuf, read);
        dataPos += read;
        remaining -= read;
      }
      const actualCrc = (running ^ 0xffffffff) >>> 0;
      if (actualCrc !== crc) {
        throw new Error(`ZIP CRC32 校验失败：${name}`);
      }

      localOffset = dataPos;
      cdCursor = nextCd;
    }

    if (cdCursor !== cdBuf.length || localOffset !== cdOffset || !names.has(manifest.entry.toLowerCase())) {
      throw new Error('ZIP 结构不完整或缺少入口文件');
    }

    // 流式复核整个 ZIP 的 SHA-256。
    const sha = crypto.createHash('sha256');
    let pos = 0;
    while (pos < stat.size) {
      const read = fs.readSync(fd, ioBuf, 0, Math.min(IO_CHUNK_BYTES, stat.size - pos), pos);
      if (read === 0) break;
      sha.update(read === ioBuf.length ? ioBuf : ioBuf.subarray(0, read));
      pos += read;
    }
    const actualSha = sha.digest('hex');
    if (actualSha !== manifest.sha256) {
      throw new Error(`ZIP SHA-256 校验失败：期望 ${manifest.sha256}，实际 ${actualSha}`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tempPath, filePath);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const createdTempWork = !opts.workDir;
  const workDir = opts.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'pvz-pack-build-'));
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  try {
    const sourceDir = acquireSource(opts, workDir);
    const version = deriveVersion(sourceDir, opts.version);
    const stageDir = path.join(workDir, 'stage');
    console.log(`[info] 复制 PVZ1 源码至暂存构建目录：${stageDir}`);
    copyPvz1Stage(sourceDir, stageDir);
    patchStageSources(stageDir);
    installDependencies(stageDir);
    buildPvz1(stageDir);

    const distDir = path.join(stageDir, 'dist');
    if (!fs.existsSync(distDir)) {
      throw new Error(`构建完成后未找到输出目录：${distDir}`);
    }
    patchBuiltDist(stageDir, distDir);

    const files = collectDistFiles(distDir);
    const zipFileName = `${opts.packId}-${version}.zip`;
    const zipPath = path.join(opts.outDir, zipFileName);
    console.log(`[info] 正在打包 ${files.length} 个文件至无压缩 ZIP：${zipPath}`);
    const zipInfo = writeStoredZip(files, zipPath);

    const manifest = {
      schemaVersion: 1,
      packId: opts.packId,
      version,
      entry: 'index.html',
      file: zipFileName,
      size: zipInfo.size,
      sha256: zipInfo.sha256,
      fileCount: zipInfo.fileCount,
    };
    const manifestPath = path.join(opts.outDir, 'manifest.json');
    writeJsonAtomic(manifestPath, manifest);

    console.log('[info] 正在回读校验 ZIP 结构、method==0、CRC32 与 SHA-256…');
    verifyStoredZip(zipPath, manifest);

    console.log(`[ok] 构建完成：`);
    console.log(`  ZIP:      ${zipPath}`);
    console.log(`  Manifest: ${manifestPath}`);
    console.log(`  Version:  ${manifest.version}`);
    console.log(`  Files:    ${manifest.fileCount}`);
    console.log(`  Size:     ${manifest.size} bytes (${(manifest.size / 1048576).toFixed(2)} MiB)`);
    console.log(`  SHA-256:  ${manifest.sha256}`);
  } finally {
    if (createdTempWork) {
      removeDirSafe(workDir);
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
