#!/usr/bin/env node
/**
 * 开心消消乐（Cocos Creator 3.8.6）离线资源包构建脚本（开源、跨平台、零额外 npm 依赖）。
 *
 * 版权与自托管边界说明：
 * - 本脚本仅作为离线构建工具提供，仓库内不包含任何受版权保护的游戏素材、音频、图片或构建产物。
 * - 使用者需自行准备合法的本地 Cocos Creator 3.8.6 工程与对应编辑器，并仅在符合当地法规与授权边界的前提下自托管使用。
 * - 脚本不包含任何私有服务器地址、凭据或硬编码代理配置。
 *
 * 输出格式：
 * - 无压缩 STORED ZIP（compression method == 0），与 scripts/build-pvz-pack.mjs 及 scripts/plugin-format-v2.cjs
 *   使用同一标准 ZIP32 结构与 IEEE CRC32 算法，无需系统 zip 工具，宿主端可直接按偏移校验解压。
 * - manifest.json（schemaVersion: 1），含 packId、version、entry、file、size、sha256、fileCount。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const DEFAULT_PACK_ID = 'xxl';
const DEFAULT_DESIGN_WIDTH = 640;
const DEFAULT_DESIGN_HEIGHT = 1136;
const TEXT_EXT_RE = /\.(?:cjs|mjs|js|json|css|html|svg|txt|ts|map)$/i;
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_OFFSET = 0xffffffff;
const MAX_PACK_SIZE = 1_073_741_824; // 与宿主 plugin_packs.rs 保持一致（1 GiB）
const MAX_PACK_FILES = 10_000;       // 与宿主 plugin_packs.rs 保持一致
const IO_CHUNK_BYTES = 1024 * 1024;
const RESERVED_WIN_NAME_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const VALID_PACK_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;

// 预生成 IEEE 802.3 CRC32 查找表（多项式 0xedb88320，与 plugin-format-v2.cjs / build-pvz-pack.mjs 一致）。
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
  node scripts/build-xxl-pack.mjs [选项]

说明：
  使用本地 Cocos Creator 3.8.6 将 kaixinxiaoxiaole 工程构建为 web-desktop，
  或直接对已有 web-desktop 导出目录执行 /packs/<packId>/ 子路径与严格 CSP 适配，
  最终打包为无压缩 STORED ZIP 与 manifest.json。
  若宿主 CSP 禁止 'unsafe-eval'，请在构建前将引擎 cc.config.json 中 SUPPORT_JIT 设为 false 并清理 %TEMP%/CocosCreator 引擎缓存。
  本脚本仅包含构建逻辑，不内置任何游戏版权素材、私有地址或代理配置。

选项：
  --source-dir <path>     本地 Cocos Creator 3.8.6 工程目录（构建时必填）
  --cocos-exe <path>      CocosCreator.exe 路径（未指定 --built-dir 时必填）
  --built-dir <path>      跳过 Cocos 构建，直接打包已导出的 web-desktop 目录
  --build-config <path>   自定义 Cocos 构建配置 JSON（覆盖默认 web-desktop 配置）
  --work-dir <path>       临时暂存与构建输出目录（默认：系统临时目录）
  --in-place              直接在 --source-dir 内调用 Cocos 构建（不复制暂存副本）
  --out-dir <path>        产物输出目录（默认：./xxl-pack-out）
  --version <ver>         指定版本号（默认按 git 提交哈希或日期生成 1.0.0-<tag>）
  --pack-id <id>          资源包标识（默认：${DEFAULT_PACK_ID}，需符合 ^[a-z][a-z0-9-]{0,39}$）
  --strict-csp            若 JS/MJS 扫描命中 new Function(/eval(/WebAssembly 则中止打包
  -h, --help              显示本帮助信息

示例：
  node scripts/build-xxl-pack.mjs --source-dir /path/to/kaixinxiaoxiaole --cocos-exe /path/to/CocosCreator.exe --out-dir ./xxl-pack-out
  node scripts/build-xxl-pack.mjs --built-dir /path/to/build/web-desktop --out-dir ./xxl-pack-out --version 1.0.0-local
  node scripts/build-xxl-pack.mjs --source-dir /path/to/kaixinxiaoxiaole --cocos-exe /path/to/CocosCreator.exe --strict-csp
`);
}

function sanitizeId(raw, label) {
  const value = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!value || value === '.' || value === '..') {
    throw new Error(`${label} 无效：${raw}`);
  }
  return value;
}

function sanitizePackId(raw) {
  const value = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!VALID_PACK_ID_RE.test(value)) {
    throw new Error(`pack-id 无效：${raw}（必须匹配 ^[a-z][a-z0-9-]{0,39}$）`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    sourceDir: '',
    cocosExe: '',
    builtDir: '',
    buildConfig: '',
    workDir: '',
    inPlace: false,
    outDir: path.resolve('xxl-pack-out'),
    version: '',
    packId: DEFAULT_PACK_ID,
    strictCsp: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[++i];
    };
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--source-dir') opts.sourceDir = path.resolve(next());
    else if (arg === '--cocos-exe') opts.cocosExe = path.resolve(next());
    else if (arg === '--built-dir') opts.builtDir = path.resolve(next());
    else if (arg === '--build-config') opts.buildConfig = path.resolve(next());
    else if (arg === '--work-dir') opts.workDir = path.resolve(next());
    else if (arg === '--in-place') opts.inPlace = true;
    else if (arg === '--out-dir') opts.outDir = path.resolve(next());
    else if (arg === '--version') opts.version = next();
    else if (arg === '--pack-id') opts.packId = next();
    else if (arg === '--strict-csp') opts.strictCsp = true;
    else throw new Error(`未知参数：${arg}（使用 --help 查看说明）`);
  }

  if (opts.help) return opts;
  opts.packId = sanitizePackId(opts.packId);
  if (opts.version) opts.version = sanitizeId(opts.version, 'version');

  if (!opts.builtDir) {
    if (!opts.sourceDir) throw new Error('必须提供 --source-dir（或使用 --built-dir 跳过构建）');
    if (!opts.cocosExe) throw new Error('未指定 --built-dir 时必须提供 --cocos-exe');
  }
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

function removeDirSafe(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function deriveVersion(baseDir, explicitVersion) {
  if (explicitVersion) return explicitVersion;
  if (baseDir && fs.existsSync(baseDir)) {
    const res = run('git', ['-C', baseDir, 'rev-parse', '--short=7', 'HEAD'], { capture: true, allowFail: true });
    if (res.status === 0) {
      const sha = (res.stdout || '').trim();
      if (sha) return sanitizeId(`1.0.0-${sha}`, 'version');
    }
  }
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return sanitizeId(`1.0.0-${dateTag}`, 'version');
}

function ensureDirExists(dirPath, label) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(`${label} 不存在或不是目录：${dirPath}`);
  }
}

function ensureFileExists(filePath, label) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`${label} 不存在或不是文件：${filePath}`);
  }
}

function shouldSkipCocosSourcePath(relPosix) {
  if (!relPosix) return false;
  const parts = relPosix.split('/');
  const top = parts[0];
  if (
    top === '.git' ||
    top === 'node_modules' ||
    top === 'openemoji' ||
    top === 'tests' ||
    top === 'test-results' ||
    top === 'docs' ||
    top === 'library' ||
    top === 'temp' ||
    top === 'local' ||
    top === 'build' ||
    top === 'profiles'
  ) {
    return true;
  }
  if (parts.some(p => p === '.git' || p === 'node_modules' || p === '.DS_Store' || p === 'Thumbs.db')) {
    return true;
  }
  return false;
}

function copyTree(srcDir, dstDir, skipFn) {
  removeDirSafe(dstDir);
  fs.mkdirSync(dstDir, { recursive: true });

  function walkCopy(rel) {
    const absSrc = rel ? path.join(srcDir, rel) : srcDir;
    const stat = fs.lstatSync(absSrc);
    if (stat.isSymbolicLink()) return;

    const relPosix = rel ? rel.split(path.sep).join('/') : '';
    if (skipFn && skipFn(relPosix)) return;

    const absDst = rel ? path.join(dstDir, rel) : dstDir;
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
}

function copyCocosStage(sourceDir, stageDir) {
  copyTree(sourceDir, stageDir, shouldSkipCocosSourcePath);
  ensureFileExists(path.join(stageDir, 'package.json'), '暂存工程 package.json');
  ensureDirExists(path.join(stageDir, 'assets'), '暂存工程 assets 目录');
}

function readMetaUuid(metaPath) {
  const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const uuid = typeof parsed?.uuid === 'string' ? parsed.uuid.trim() : '';
  if (!uuid) {
    throw new Error(`场景 meta 文件缺少有效 uuid：${metaPath}`);
  }
  return uuid;
}

function discoverScenes(projectDir) {
  const sceneDir = path.join(projectDir, 'assets', 'Scene');
  ensureDirExists(sceneDir, '场景目录 assets/Scene');

  const scenes = [];
  let loginUuid = '';

  const entries = fs.readdirSync(sceneDir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.scene')) continue;
    const metaPath = path.join(sceneDir, `${entry.name}.meta`);
    ensureFileExists(metaPath, `场景 meta 文件 (${entry.name}.meta)`);
    const uuid = readMetaUuid(metaPath);
    const url = `db://assets/Scene/${entry.name}`;
    scenes.push({ url, uuid });
    if (entry.name.toLowerCase() === 'login.scene') {
      loginUuid = uuid;
    }
  }

  if (scenes.length === 0) {
    throw new Error(`未在 ${sceneDir} 找到任何 .scene 场景文件`);
  }
  if (!loginUuid) {
    console.warn(`[warn] 未找到 assets/Scene/Login.scene.meta，回退使用首个场景：${scenes[0].url}`);
    loginUuid = scenes[0].uuid;
  }
  return { startScene: loginUuid, scenes };
}

function resolveCocosOutputDir(projectDir, cfg) {
  let rawBuildPath = typeof cfg.buildPath === 'string' ? cfg.buildPath.trim() : '';
  const outputName = typeof cfg.outputName === 'string' && cfg.outputName.trim() ? cfg.outputName.trim() : 'web-desktop';
  if (!rawBuildPath) rawBuildPath = 'build';
  if (rawBuildPath.startsWith('project://')) {
    rawBuildPath = rawBuildPath.slice('project://'.length);
  }
  const absBuildPath = path.isAbsolute(rawBuildPath)
    ? rawBuildPath
    : path.resolve(projectDir, rawBuildPath);
  return path.join(absBuildPath, outputName);
}

function createCocosBuildConfig(projectDir, buildDir, overrideConfigPath) {
  if (overrideConfigPath) {
    ensureFileExists(overrideConfigPath, '--build-config');
    const parsed = JSON.parse(fs.readFileSync(overrideConfigPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`--build-config 必须是 JSON 对象：${overrideConfigPath}`);
    }
    const cfg = { ...parsed };
    if (!cfg.buildPath) cfg.buildPath = buildDir;
    if (!cfg.outputName) cfg.outputName = 'web-desktop';
    return cfg;
  }

  const { startScene, scenes } = discoverScenes(projectDir);
  return {
    name: path.basename(projectDir) || 'kaixinxiaoxiaole',
    server: '',
    platform: 'web-desktop',
    buildPath: buildDir,
    outputName: 'web-desktop',
    debug: false,
    sourceMaps: false,
    md5Cache: false,
    skipCompressTexture: false,
    mainBundleCompressionType: 'merge_dep',
    mainBundleIsRemote: false,
    mergeStartScene: false,
    experimentalEraseModules: false,
    startSceneAssetBundle: false,
    startScene,
    scenes,
    nativeCodeBundleMode: 'asmjs',
    wasmCompressionMode: '',
    packages: {
      'web-desktop': {
        resolution: {
          designWidth: DEFAULT_DESIGN_WIDTH,
          designHeight: DEFAULT_DESIGN_HEIGHT,
        },
      },
    },
  };
}

function runCocosBuild(opts, projectDir, workDir) {
  ensureFileExists(opts.cocosExe, '--cocos-exe');
  const buildDir = path.join(workDir, 'cocos-build');
  fs.mkdirSync(buildDir, { recursive: true });

  const cfg = createCocosBuildConfig(projectDir, buildDir, opts.buildConfig);
  const cfgPath = path.join(workDir, 'cocos-build-config.json');
  writeJsonAtomic(cfgPath, cfg);

  const exportDir = resolveCocosOutputDir(projectDir, cfg);
  console.log(`[info] 正在调用 Cocos Creator 构建 web-desktop…`);
  console.log(`  工程目录: ${projectDir}`);
  console.log(`  配置文件: ${cfgPath}`);
  console.log(`  预期导出: ${exportDir}`);

  const res = run(opts.cocosExe, ['--project', projectDir, '--build', `configPath=${cfgPath}`], { allowFail: true });
  // Cocos Creator 3.x CLI 约定：36 表示构建成功，0 兼容部分包装器；32 参数错误，34 构建失败。
  if (res.status !== 0 && res.status !== 36) {
    let hint = '';
    if (res.status === 32) hint = '（Cocos CLI 32：构建参数无效）';
    else if (res.status === 34) hint = '（Cocos CLI 34：工程构建失败，请检查上方编辑器日志）';
    throw new Error(`Cocos Creator 构建失败，退出码 ${res.status}${hint}`);
  }

  ensureDirExists(exportDir, 'Cocos 导出目录');
  ensureFileExists(path.join(exportDir, 'index.html'), 'Cocos 导出入口 index.html');
  console.log(`[info] Cocos Creator 构建完成（退出码 ${res.status}）`);
  return exportDir;
}

function buildResponsiveCss() {
  return `/* OpsDeck 离线包适配：将 ${DEFAULT_DESIGN_WIDTH}x${DEFAULT_DESIGN_HEIGHT} 竖屏画布等比居中填满横屏/竖屏 iframe，无滚动条、无裁切 */
html,
body {
  width: 100%;
  height: 100%;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  background: #0f1115;
}

body {
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}

.header,
.footer {
  display: none !important;
}

#GameDiv {
  width: min(100vw, calc(100vh * ${DEFAULT_DESIGN_WIDTH} / ${DEFAULT_DESIGN_HEIGHT})) !important;
  height: min(100vh, calc(100vw * ${DEFAULT_DESIGN_HEIGHT} / ${DEFAULT_DESIGN_WIDTH})) !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  box-shadow: none !important;
  overflow: hidden !important;
  position: relative;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}

#Cocos3dGameContainer {
  width: 100% !important;
  height: 100% !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  position: relative;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}

#GameCanvas {
  display: block !important;
  width: 100% !important;
  height: 100% !important;
  max-width: 100% !important;
  max-height: 100% !important;
  object-fit: contain;
  outline: none;
}

#splash {
  max-width: 100% !important;
  max-height: 100% !important;
}
`;
}

function getRelativeRootPrefix(relDirPosix) {
  if (!relDirPosix || relDirPosix === '.') return './';
  const rel = path.posix.relative(relDirPosix, '');
  if (!rel) return './';
  return rel.endsWith('/') ? rel : `${rel}/`;
}

function allocateExternalFileName(absDir, prefix, ext, counterRef) {
  while (true) {
    counterRef.value += 1;
    const fileName = `${prefix}-${counterRef.value}.${ext}`;
    if (!fs.existsSync(path.join(absDir, fileName))) {
      return fileName;
    }
  }
}

function patchOpenTagAttributes(tag, rootPrefix, stats) {
  let out = tag;
  // 移除所有内联事件处理器（如 onclick / onload / oncontextmenu），满足 script-src 'self'。
  out = out.replace(/\s+(on[a-z]+)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, (_m, attrName) => {
    stats.removedHandlers += 1;
    stats.handlerNames.add(String(attrName).toLowerCase());
    return '';
  });
  // 将 HTML 根相对路径（排除协议相对 //）修正为相对资源包根目录的路径。
  out = out.replace(/(\s(?:href|src|poster|data)\s*=\s*)(["'])\/(?!\/)/gi, (_m, prefix, quote) => {
    stats.htmlRewrites += 1;
    return `${prefix}${quote}${rootPrefix}`;
  });
  return out;
}

function processHtmlFile(absPath, distDir, counterRef, stats) {
  const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
  const relDir = path.posix.dirname(relPosix);
  const absDir = path.dirname(absPath);
  const rootPrefix = getRelativeRootPrefix(relDir);
  const isEntryIndex = relPosix === 'index.html';

  const original = fs.readFileSync(absPath, 'utf8');
  let cursor = 0;
  let result = '';

  const tokenRe = /<!--[\s\S]*?-->|<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>|<style\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/style\s*>|<[a-zA-Z!/?](?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let match;
  while ((match = tokenRe.exec(original)) !== null) {
    result += original.slice(cursor, match.index);
    const full = match[0];

    if (full.startsWith('<!--')) {
      result += full;
    } else if (/^<script\b/i.test(full)) {
      const rawAttrs = match[1] || '';
      const body = match[2] || '';
      const cleanAttrs = patchOpenTagAttributes(rawAttrs, rootPrefix, stats);
      const hasSrc = /(?:^|\s)src\s*=/i.test(cleanAttrs);

      if (hasSrc) {
        result += `<script${cleanAttrs}>${body}</script>`;
      } else if (!body.trim()) {
        stats.removedEmptyScripts += 1;
      } else {
        const typeMatch = cleanAttrs.match(/(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
        const scriptType = (typeMatch ? (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? '') : '').trim().toLowerCase();
        const ext = /(?:importmap|json)/i.test(scriptType) ? 'json' : 'js';
        const fileName = allocateExternalFileName(absDir, 'opsdeck-inline', ext, counterRef);
        const normalizedBody = body.replace(/^\r?\n/, '').replace(/\r\n/g, '\n');
        fs.writeFileSync(path.join(absDir, fileName), normalizedBody.endsWith('\n') ? normalizedBody : `${normalizedBody}\n`, 'utf8');
        stats.externalizedScripts += 1;
        stats.extractedFiles.push(path.relative(distDir, path.join(absDir, fileName)).split(path.sep).join('/'));
        result += `<script${cleanAttrs} src="./${fileName}"></script>`;
      }
    } else if (/^<style\b/i.test(full)) {
      const rawAttrs = match[3] || '';
      const body = match[4] || '';
      const cleanAttrs = patchOpenTagAttributes(rawAttrs, rootPrefix, stats);
      const patchedBody = rewriteCssRootUrls(body, relDir, stats);
      result += `<style${cleanAttrs}>${patchedBody}</style>`;
    } else if (/^<[a-zA-Z]/.test(full)) {
      result += patchOpenTagAttributes(full, rootPrefix, stats);
    } else {
      result += full;
    }

    cursor = tokenRe.lastIndex;
  }
  result += original.slice(cursor);

  if (isEntryIndex) {
    const cssPath = path.join(distDir, 'opsdeck-fit.css');
    fs.writeFileSync(cssPath, buildResponsiveCss(), 'utf8');
    const linkTag = '<link rel="stylesheet" href="./opsdeck-fit.css">';
    if (!/href\s*=\s*["']\.\/opsdeck-fit\.css["']/i.test(result)) {
      if (/<\/head\s*>/i.test(result)) {
        result = result.replace(/<\/head\s*>/i, `  ${linkTag}\n</head>`);
      } else {
        result = `${linkTag}\n${result}`;
      }
    }
    stats.injectedFitCss = true;
  }

  if (result !== original) {
    fs.writeFileSync(absPath, result, 'utf8');
  }
}

function rewriteCssRootUrls(content, relDirPosix, stats) {
  const urlRe = /url\(\s*(?:"\/(?!\/)([^"]+)"|'\/(?!\/)([^']+)'|\/(?!\/)([^\s)'"]+))\s*\)/gi;
  return content.replace(urlRe, (_m, dqPath, sqPath, barePath) => {
    const rawTarget = dqPath ?? sqPath ?? barePath;
    const quote = dqPath !== undefined ? '"' : (sqPath !== undefined ? "'" : '');
    let relativeTarget = path.posix.relative(relDirPosix === '.' ? '' : relDirPosix, rawTarget);
    if (!relativeTarget.startsWith('.')) relativeTarget = `./${relativeTarget}`;
    stats.cssRewrites += 1;
    return `url(${quote}${relativeTarget}${quote})`;
  });
}

function verifyHtmlCspClean(distDir) {
  const violations = [];
  function walk(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!entry.isFile() || !/\.html?$/i.test(entry.name)) continue;
      const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
      const html = fs.readFileSync(absPath, 'utf8');
      const stripped = html.replace(/<!--[\s\S]*?-->/g, '');

      const scriptRe = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi;
      let match;
      while ((match = scriptRe.exec(stripped)) !== null) {
        const attrs = match[1] || '';
        const body = match[2] || '';
        if (!/(?:^|\s)src\s*=/i.test(attrs) && body.trim()) {
          violations.push(`${relPosix}: 仍存在未外置的内联 <script>`);
        }
      }

      const tagRe = /<[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g;
      while ((match = tagRe.exec(stripped)) !== null) {
        const tag = match[0];
        if (/\son[a-z]+\s*=/i.test(tag)) {
          violations.push(`${relPosix}: 仍存在内联事件处理器 (${tag.slice(0, 80)})`);
        }
      }
    }
  }
  walk(distDir);
  if (violations.length > 0) {
    throw new Error(`HTML 严格 CSP 复核失败：\n${violations.join('\n')}`);
  }
}

function scanJsCspPatterns(distDir, strictCsp) {
  const newFnRe = /\b(?:new\s+)?Function\s*\(/g;
  const evalRe = /(?<!\.)\beval\s*\(/g;
  const wasmRe = /\bWebAssembly\b/g;

  const hits = [];
  let totalNewFn = 0;
  let totalEval = 0;
  let totalWasm = 0;
  let jsFileCount = 0;

  function countMatches(text, regex) {
    regex.lastIndex = 0;
    const m = text.match(regex);
    return m ? m.length : 0;
  }

  function walk(absDir) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!entry.isFile() || !/\.(?:js|mjs)$/i.test(entry.name)) continue;
      jsFileCount += 1;
      const content = fs.readFileSync(absPath, 'utf8');
      const nf = countMatches(content, newFnRe);
      const ev = countMatches(content, evalRe);
      const wa = countMatches(content, wasmRe);
      if (nf > 0 || ev > 0 || wa > 0) {
        const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
        hits.push({ file: relPosix, newFunction: nf, eval: ev, webAssembly: wa });
        totalNewFn += nf;
        totalEval += ev;
        totalWasm += wa;
      }
    }
  }

  walk(distDir);
  console.log(`[info] JS/MJS CSP 扫描完成（共 ${jsFileCount} 个脚本文件）：new Function=${totalNewFn}，eval=${totalEval}，WebAssembly=${totalWasm}`);
  if (hits.length > 0) {
    for (const h of hits) {
      const parts = [];
      if (h.newFunction > 0) parts.push(`new Function=${h.newFunction}`);
      if (h.eval > 0) parts.push(`eval=${h.eval}`);
      if (h.webAssembly > 0) parts.push(`WebAssembly=${h.webAssembly}`);
      console.log(`  [csp-report] ${h.file}: ${parts.join(', ')}`);
    }
    if (strictCsp) {
      throw new Error(`--strict-csp 检查未通过：命中 new Function=${totalNewFn}，eval=${totalEval}，WebAssembly=${totalWasm}`);
    }
  }
}

function auditRemainingRootRelative(distDir) {
  const suspicious = [];
  const htmlAttrRe = /\b(?:href|src|poster|data)\s*=\s*["']\/(?!\/)[^"']*/gi;
  const cssUrlRe = /url\(\s*["']?\/(?!\/)[^)'"]*/gi;

  function walk(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!entry.isFile() || !/\.(?:html?|css)$/i.test(entry.name)) continue;
      const content = fs.readFileSync(absPath, 'utf8');
      const stripped = /\.html?$/i.test(entry.name) ? content.replace(/<!--[\s\S]*?-->/g, '') : content;
      const re = /\.css$/i.test(entry.name) ? cssUrlRe : htmlAttrRe;
      const matches = stripped.match(re);
      if (matches && matches.length > 0) {
        const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
        suspicious.push(`${relPosix}: ${[...new Set(matches)].join(', ')}`);
      }
    }
  }

  walk(distDir);
  if (suspicious.length > 0) {
    console.warn(`[warn] 以下 HTML/CSS 仍存在根相对引用，可能导致 /packs/<packId>/ 子路径 404：\n${suspicious.join('\n')}`);
  }
}

function patchBuiltDist(distDir, strictCsp) {
  const stats = {
    externalizedScripts: 0,
    removedEmptyScripts: 0,
    removedHandlers: 0,
    handlerNames: new Set(),
    htmlRewrites: 0,
    cssRewrites: 0,
    injectedFitCss: false,
    extractedFiles: [],
  };
  const counterRef = { value: 0 };

  function walk(absDir) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!entry.isFile()) continue;

      if (/\.html?$/i.test(entry.name)) {
        processHtmlFile(absPath, distDir, counterRef, stats);
      } else if (/\.css$/i.test(entry.name)) {
        const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
        const relDir = path.posix.dirname(relPosix);
        const original = fs.readFileSync(absPath, 'utf8');
        const patched = rewriteCssRootUrls(original, relDir, stats);
        if (patched !== original) {
          fs.writeFileSync(absPath, patched, 'utf8');
        }
      }
    }
  }

  walk(distDir);

  const handlerSummary = stats.handlerNames.size > 0
    ? `（${[...stats.handlerNames].sort().join(', ')}）`
    : '';
  console.log(
    `[info] 导出适配完成：外置内联脚本 ${stats.externalizedScripts} 个，` +
    `清理空脚本 ${stats.removedEmptyScripts} 个，` +
    `移除内联事件 ${stats.removedHandlers} 处${handlerSummary}，` +
    `HTML 路径修正 ${stats.htmlRewrites} 处，CSS url() 修正 ${stats.cssRewrites} 处，` +
    `注入 opsdeck-fit.css=${stats.injectedFitCss}`
  );
  if (stats.extractedFiles.length > 0) {
    console.log(`[info] 外置脚本清单：${stats.extractedFiles.join(', ')}`);
  }

  verifyHtmlCspClean(distDir);
  auditRemainingRootRelative(distDir);
  scanJsCspPatterns(distDir, strictCsp);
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
  if (relPosix.toLowerCase().endsWith('.map')) return true;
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
  if (files.length > MAX_PACK_FILES) {
    throw new Error(`文件数量超出宿主 plugin_packs.rs 上限（${MAX_PACK_FILES}）：${files.length}`);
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
    if (totalSize > MAX_PACK_SIZE) {
      throw new Error(`ZIP 总体积超过宿主 plugin_packs.rs 上限（${MAX_PACK_SIZE}）：${totalSize}`);
    }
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
  const workDir = opts.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'xxl-pack-build-'));
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  try {
    let rawExportDir = '';
    const version = deriveVersion(opts.sourceDir || opts.builtDir, opts.version);

    if (opts.builtDir) {
      ensureDirExists(opts.builtDir, '--built-dir');
      ensureFileExists(path.join(opts.builtDir, 'index.html'), '已有导出目录中的 index.html');
      console.log(`[info] 跳过 Cocos 构建，复用已有导出目录：${opts.builtDir}`);
      rawExportDir = opts.builtDir;
    } else {
      ensureDirExists(opts.sourceDir, '--source-dir');
      let projectDir = opts.sourceDir;
      if (opts.inPlace) {
        console.log(`[info] --in-place 模式：直接在源码目录执行 Cocos 构建：${projectDir}`);
      } else {
        projectDir = path.join(workDir, 'stage-project');
        console.log(`[info] 复制工程至暂存目录（保持原工程干净）：${projectDir}`);
        copyCocosStage(opts.sourceDir, projectDir);
      }
      rawExportDir = runCocosBuild(opts, projectDir, workDir);
    }

    const distDir = path.join(workDir, 'dist');
    console.log(`[info] 复制导出产物至暂存打包目录：${distDir}`);
    copyTree(rawExportDir, distDir, shouldSkipPackEntry);

    patchBuiltDist(distDir, opts.strictCsp);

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

    console.log('[ok] 构建完成：');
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
