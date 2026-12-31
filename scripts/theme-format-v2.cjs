// 作者：Lethe；创建日期：2026-12-31。
// 纯静态主题扩展包格式校验、确定性无压缩打包与 Ed25519 验签工具（apiVersion: 1）。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { compareVersion } = require('./update-security.cjs');

const LIMIT = 16 * 1024 * 1024;
const MAX_FILES = 64;
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
const PLUGIN_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/;
const CATEGORIES = ['full-theme', 'palette', 'seasonal-fx'];
const RENDER_ENGINES = ['liquid-glass-v1', 'ui-effects-v2', 'page-reveal-v1', 'seasonal-fx-v2'];
const PERFORMANCE_TIERS = ['light', 'medium-gpu', 'high-gpu'];
const ALLOWED_EXT = /\.(?:css|json|svg|png|jpg|jpeg|webp|woff2)$/i;
const PREVIEW_EXT = /\.(?:svg|png|jpg|jpeg|webp)$/i;
const FORBIDDEN_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|html|htm|wasm|exe|dll|so|dylib|sh|ps1|bat|cmd|pem|key|pfx|p12)$/i;
const TEXT_EXT = /\.(?:css|json|svg)$/i;
const FORBIDDEN_FIELDS = ['entry', 'main', 'script', 'scripts', 'background', 'permissions', 'contributes', 'httpOrigins', 'sessionPaths', 'wasm', 'html'];

function safePath(value) {
  if (
    typeof value !== 'string' ||
    value.length > 200 ||
    !/^[a-zA-Z0-9_.\-/]+$/.test(value) ||
    value.split('/').some(part =>
      !part ||
      part === '.' ||
      part === '..' ||
      part.startsWith('.') ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part) ||
      /^(?:node_modules|\.git|\.local)$/i.test(part)
    )
  ) {
    throw Error(`主题文件路径无效：${value}`);
  }
  if (FORBIDDEN_EXT.test(value)) {
    throw Error(`纯静态主题包禁止包含可执行或敏感文件：${value}`);
  }
  return value;
}

function safeAssetPath(value) {
  safePath(value);
  if (value === 'theme.json') return value;
  if (!ALLOWED_EXT.test(value)) {
    throw Error(`主题文件类型不在白名单中：${value}`);
  }
  return value;
}

function previewAssetName(value) {
  const ext = path.posix.extname(value.preview).toLowerCase();
  return `${value.id}-${value.version}-preview${ext}`;
}

function manifest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('主题清单必须为 JSON 对象');
  }
  if (value.apiVersion !== 1) {
    throw Error('主题清单 apiVersion 必须为 1');
  }
  for (const field of FORBIDDEN_FIELDS) {
    if (value[field] !== undefined) {
      throw Error(`纯静态主题包不允许声明字段：${field}`);
    }
  }
  if (typeof value.id !== 'string' || value.id.length > 100 || !ID.test(value.id)) {
    throw Error('主题 id 格式无效');
  }
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80) {
    throw Error('主题 name 无效');
  }
  if (typeof value.author !== 'string' || !value.author.trim() || value.author.length > 80) {
    throw Error('主题 author 无效');
  }
  if (typeof value.description !== 'string' || value.description.length > 2000) {
    throw Error('主题 description 无效');
  }
  compareVersion(value.version, '0.0.0');
  if (!CATEGORIES.includes(value.category)) {
    throw Error('主题 category 无效');
  }
  if (!value.engines || typeof value.engines !== 'object' || compareVersion(value.engines.min, value.engines.maxExclusive) >= 0) {
    throw Error('主题 engines 兼容区间无效');
  }
  if (
    !Array.isArray(value.renderEngines) ||
    new Set(value.renderEngines).size !== value.renderEngines.length ||
    value.renderEngines.some(engine => !RENDER_ENGINES.includes(engine))
  ) {
    throw Error('主题 renderEngines 声明无效');
  }
  if (!PERFORMANCE_TIERS.includes(value.performanceTier)) {
    throw Error('主题 performanceTier 无效');
  }
  if (typeof value.requiresWindowTransparency !== 'boolean') {
    throw Error('主题 requiresWindowTransparency 必须为布尔值');
  }
  if (!Array.isArray(value.files) || !value.files.length) {
    throw Error('主题包必须声明非空 files 白名单');
  }
  if (value.files.length > MAX_FILES) {
    throw Error(`主题文件白名单超过上限（最多 ${MAX_FILES} 个）`);
  }
  const fileSet = new Set();
  for (const item of value.files) {
    safeAssetPath(item);
    if (item === 'theme.json') {
      throw Error('files 白名单无需包含 theme.json');
    }
    if (fileSet.has(item.toLowerCase())) {
      throw Error(`主题 files 白名单存在重复路径：${item}`);
    }
    fileSet.add(item.toLowerCase());
  }
  const declared = new Set(value.files);
  if (value.entryCss !== undefined) {
    safeAssetPath(value.entryCss);
    if (!value.entryCss.toLowerCase().endsWith('.css') || !declared.has(value.entryCss)) {
      throw Error('主题 entryCss 必须为 files 中已声明的 .css 文件');
    }
  }
  if (value.palettesFile !== undefined) {
    safeAssetPath(value.palettesFile);
    if (!value.palettesFile.toLowerCase().endsWith('.json') || !declared.has(value.palettesFile)) {
      throw Error('主题 palettesFile 必须为 files 中已声明的 .json 文件');
    }
  }
  if (value.holidayOverrides !== undefined) {
    safeAssetPath(value.holidayOverrides);
    if (!value.holidayOverrides.toLowerCase().endsWith('.json') || !declared.has(value.holidayOverrides)) {
      throw Error('主题 holidayOverrides 必须为 files 中已声明的 .json 文件');
    }
  }
  if (value.preview !== undefined) {
    safeAssetPath(value.preview);
    if (!PREVIEW_EXT.test(value.preview) || !declared.has(value.preview)) {
      throw Error('主题 preview 必须为 files 中已声明的图片/SVG 文件');
    }
  }
  if (value.pluginCss !== undefined) {
    if (!value.pluginCss || typeof value.pluginCss !== 'object' || Array.isArray(value.pluginCss)) {
      throw Error('主题 pluginCss 必须为映射对象');
    }
    const entries = Object.entries(value.pluginCss);
    if (entries.length > 20) {
      throw Error('主题 pluginCss 映射数量超过上限');
    }
    for (const [pluginId, cssPath] of entries) {
      if (!PLUGIN_ID.test(pluginId) || pluginId.length > 100) {
        throw Error(`主题 pluginCss 插件 ID 无效：${pluginId}`);
      }
      safeAssetPath(cssPath);
      if (!cssPath.toLowerCase().endsWith('.css') || !declared.has(cssPath)) {
        throw Error(`主题 pluginCss 样式必须为 files 中已声明的 .css 文件：${cssPath}`);
      }
    }
  }
  return value;
}

function validateStaticContent(name, data, value) {
  if (/\.json$/i.test(name)) {
    const parsed = JSON.parse(data.toString('utf8'));
    if (value && name === value.palettesFile) {
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.palettes) || !parsed.palettes.length) {
        throw Error(`主题色板文件格式无效：${name}`);
      }
      if (!Array.isArray(parsed.edgeStops) || !parsed.edgeStops.length) {
        throw Error(`主题色板缺少 edgeStops 定义：${name}`);
      }
    }
    if (value && name === value.holidayOverrides) {
      if (!parsed || typeof parsed !== 'object' || !parsed.holidays || typeof parsed.holidays !== 'object' || Array.isArray(parsed.holidays)) {
        throw Error(`主题节日文案覆写文件格式无效：${name}`);
      }
    }
  } else if (/\.svg$/i.test(name)) {
    const text = data.toString('utf8');
    if (/<script\b|<foreignObject\b|\bon[a-z]+\s*=|javascript:/i.test(text)) {
      throw Error(`主题 SVG 包含不安全的主动内容：${name}`);
    }
  } else if (/\.css$/i.test(name)) {
    const text = data.toString('utf8');
    if (/javascript:|expression\s*\(|behavior\s*:/i.test(text)) {
      throw Error(`主题 CSS 包含不安全表达式：${name}`);
    }
    if (/@import\s+(?:url\s*\(\s*)?['"]?https?:/i.test(text)) {
      throw Error(`纯静态主题 CSS 不允许远程 @import：${name}`);
    }
  }
}

function sign(payload, privateKey) {
  const raw = Buffer.from(JSON.stringify(payload));
  return { payload: raw.toString('base64'), signature: crypto.sign(null, raw, privateKey).toString('base64') };
}

function verify(envelope, publicKey) {
  if (typeof envelope?.payload !== 'string' || envelope.payload.length > 4 * 1024 * 1024 || typeof envelope.signature !== 'string') {
    throw Error('主题签名清单无效');
  }
  const raw = Buffer.from(envelope.payload, 'base64');
  if (!crypto.verify(null, raw, publicKey, Buffer.from(envelope.signature, 'base64'))) {
    throw Error('主题签名验证失败');
  }
  return JSON.parse(raw);
}

function sha256(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function crc32(raw) {
  let crc = 0xffffffff;
  for (const byte of raw) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function noLinks(root) {
  let stat;
  try {
    stat = fs.lstatSync(root);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) throw Error('主题目录不允许包含符号链接');
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(root)) noLinks(path.join(root, name));
  }
}

function scanDirectorySafety(directory, relative = '') {
  const full = relative ? path.join(directory, relative) : directory;
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink()) throw Error(`主题目录不允许包含符号链接：${relative || '.'}`);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(full).sort()) {
      const next = relative ? `${relative}/${name}` : name;
      safePath(next);
      scanDirectorySafety(directory, next);
    }
  } else if (stat.isFile()) {
    safeAssetPath(relative);
  } else {
    throw Error(`主题目录包含特殊文件：${relative}`);
  }
}

// 统一使用确定性无压缩 ZIP（method 0），文本文件统一 CRLF -> LF。
function pack(directory) {
  noLinks(directory);
  const manifestPath = path.join(directory, 'theme.json');
  const manifestStat = fs.lstatSync(manifestPath);
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
    throw Error('theme.json 必须为普通文件');
  }
  const value = manifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
  scanDirectorySafety(directory);

  const selected = [...new Set(['theme.json', ...value.files])].sort();
  if (selected.length > MAX_FILES) {
    throw Error(`主题包文件数量超过上限（最多 ${MAX_FILES} 个）`);
  }
  const entries = [];
  for (const relative of selected) {
    safeAssetPath(relative);
    const full = path.join(directory, relative);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw Error(`主题包不允许包含符号链接：${relative}`);
    if (!stat.isFile()) throw Error(`主题白名单路径必须为普通文件：${relative}`);
    const raw = fs.readFileSync(full);
    const content = TEXT_EXT.test(relative) ? Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : raw;
    validateStaticContent(relative, content, value);
    entries.push([relative, content]);
  }

  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const filename = Buffer.from(name);
    const local = Buffer.alloc(30);
    const index = Buffer.alloc(46);
    const crc = crc32(raw);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(filename.length, 26);

    index.writeUInt32LE(0x02014b50);
    index.writeUInt16LE(20, 4);
    index.writeUInt16LE(20, 6);
    index.writeUInt32LE(crc, 16);
    index.writeUInt32LE(raw.length, 20);
    index.writeUInt32LE(raw.length, 24);
    index.writeUInt16LE(filename.length, 28);
    index.writeUInt32LE(offset, 42);

    locals.push(local, filename, raw);
    central.push(index, filename);
    offset += local.length + filename.length + raw.length;
  }
  const end = Buffer.alloc(22);
  const cd = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  const result = Buffer.concat([...locals, cd, end]);
  if (result.length > LIMIT) throw Error('主题包超过 16 MB 上限');
  return result;
}

function unpack(raw) {
  if (!Buffer.isBuffer(raw) || raw.length > LIMIT || raw.length < 22) {
    throw Error('主题包大小无效');
  }
  const end = raw.length - 22;
  if (raw.readUInt32LE(end) !== 0x06054b50 || raw.readUInt16LE(end + 4) || raw.readUInt16LE(end + 6) || raw.readUInt16LE(end + 20)) {
    throw Error('主题 ZIP 格式无效');
  }
  const count = raw.readUInt16LE(end + 10);
  const start = raw.readUInt32LE(end + 16);
  if (count > MAX_FILES || count !== raw.readUInt16LE(end + 8) || start + raw.readUInt32LE(end + 12) !== end) {
    throw Error('主题 ZIP 索引无效');
  }
  let cursor = start;
  let offset = 0;
  const files = new Map();
  const names = new Set();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || raw.readUInt32LE(cursor) !== 0x02014b50) {
      throw Error('主题 ZIP 文件索引无效');
    }
    const size = raw.readUInt32LE(cursor + 24);
    const length = raw.readUInt16LE(cursor + 28);
    const next = cursor + 46 + length;
    if (
      next > end ||
      raw.readUInt16LE(cursor + 8) ||
      raw.readUInt16LE(cursor + 10) ||
      raw.readUInt32LE(cursor + 20) !== size ||
      raw.readUInt16LE(cursor + 30) ||
      raw.readUInt16LE(cursor + 32) ||
      raw.readUInt32LE(cursor + 38) ||
      raw.readUInt32LE(cursor + 42) !== offset
    ) {
      throw Error('主题 ZIP 文件属性不受支持');
    }
    const name = safeAssetPath(raw.subarray(cursor + 46, next).toString('utf8'));
    const key = name.toLowerCase();
    if (
      names.has(key) ||
      offset + 30 + length + size > start ||
      raw.readUInt32LE(offset) !== 0x04034b50 ||
      raw.readUInt16LE(offset + 6) ||
      raw.readUInt16LE(offset + 8) ||
      raw.readUInt16LE(offset + 26) !== length ||
      raw.readUInt16LE(offset + 28) ||
      raw.readUInt32LE(offset + 18) !== size ||
      raw.readUInt32LE(offset + 22) !== size ||
      raw.subarray(offset + 30, offset + 30 + length).toString('utf8') !== name
    ) {
      throw Error('主题 ZIP 内容无效或重名');
    }
    const data = raw.subarray(offset + 30 + length, offset + 30 + length + size);
    const crc = crc32(data);
    if (crc !== raw.readUInt32LE(cursor + 16) || crc !== raw.readUInt32LE(offset + 14)) {
      throw Error('主题文件校验失败');
    }
    names.add(key);
    files.set(name, data);
    offset += 30 + length + size;
    cursor = next;
  }
  if (cursor !== end || offset !== start || !files.has('theme.json')) {
    throw Error('主题包不完整');
  }
  for (const name of files.keys()) {
    for (const other of files.keys()) {
      if (other.toLowerCase().startsWith(`${name.toLowerCase()}/`)) {
        throw Error('主题文件与目录冲突');
      }
    }
  }
  const value = manifest(JSON.parse(files.get('theme.json').toString('utf8')));
  const expectedFiles = new Set(['theme.json', ...value.files]);
  for (const required of expectedFiles) {
    if (!files.has(required)) {
      throw Error(`主题包缺少声明文件：${required}`);
    }
  }
  for (const actual of files.keys()) {
    if (!expectedFiles.has(actual)) {
      throw Error(`主题包包含白名单外文件：${actual}`);
    }
    validateStaticContent(actual, files.get(actual), value);
  }
  return { manifest: value, files };
}

function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

module.exports = {
  LIMIT,
  MAX_FILES,
  ID,
  PLUGIN_ID,
  CATEGORIES,
  RENDER_ENGINES,
  PERFORMANCE_TIERS,
  safePath,
  safeAssetPath,
  previewAssetName,
  manifest,
  sign,
  verify,
  sha256,
  pack,
  unpack,
  noLinks,
  writeJSON,
  compareVersion,
};
