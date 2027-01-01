// 作者：Lethe；创建日期：2026-12-11。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { compareVersion } = require('./update-security.cjs');
const LIMIT = 32 * 1024 * 1024;
const ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/;
const PERMISSIONS = ['windows', 'storage', 'http', 'session', 'secrets', 'tray', 'notifications', 'background', 'localSystem', 'lan', 'packs', 'cloud'];
function safePath(value) {
  if (typeof value !== 'string' || value.length > 200 || !/^[a-zA-Z0-9_.\-/]+$/.test(value) || value.split('/').some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) throw Error('插件文件路径无效');
  return value;
}
function manifest(value) {
  if (value?.apiVersion !== 2 || value.entry !== undefined) throw Error('静态插件不支持可执行入口');
  if (!Array.isArray(value.files) || !value.files.length) throw Error('静态插件必须声明打包白名单');
  if (value.permissions?.some(p => !PERMISSIONS.includes(p))) throw Error('静态插件声明了尚不支持的权限');
  if (value.httpOrigins !== undefined && (!Array.isArray(value.httpOrigins) || value.httpOrigins.length > 20 || value.httpOrigins.some(origin => {
    try { const url = new URL(origin); return url.origin !== origin || !['http:', 'https:'].includes(url.protocol) || url.username || url.password; } catch { return true; }
  }))) throw Error('插件网络来源声明无效');
  if (!ID.test(value.id) || value.id.length > 100 || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80 || typeof value.description !== 'string' || value.description.length > 2000 || typeof value.author !== 'string') throw Error('插件清单无效');
  compareVersion(value.version, '0.0.0');
  if (compareVersion(value.engines?.min, value.engines?.maxExclusive) >= 0) throw Error('插件兼容区间无效');
  if (!Array.isArray(value.platforms) || !Array.isArray(value.architectures) || !Array.isArray(value.permissions) || new Set(value.permissions).size !== value.permissions.length || value.dataVersion !== 1) throw Error('插件兼容性或权限声明无效');
  if (value.files.length > 40) throw Error('插件打包白名单过长');
  value.files.forEach(safePath);
  const contributions = value.contributes || {};
  if (Object.keys(contributions).some(key => !['windows', 'commands', 'settings'].includes(key)) || contributions.commands?.length) throw Error('静态插件不支持此贡献类型');
  const windows = contributions.windows;
  if (!Array.isArray(windows) || windows.length > 16 || new Set(windows.map(w => w.id)).size !== windows.length || !value.permissions.includes('windows')) throw Error('插件窗口声明无效');
  for (const w of windows) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(w.id) || typeof w.title !== 'string' || !w.page.endsWith('.html') || ['width', 'height'].some(key => !Number.isFinite(w[key]) || w[key] < (key === 'height' ? 32 : 200) || w[key] > 4000)) throw Error('插件窗口声明无效');
    if (w.popup !== undefined && typeof w.popup !== 'boolean') throw Error('插件弹窗声明无效');
    safePath(w.page);
  }
  if (!windows.length) throw Error('插件必须声明窗口');
  if (value.lanNativeBackground !== undefined && (typeof value.lanNativeBackground !== 'boolean' || (value.lanNativeBackground && !value.permissions.includes('lan')))) throw Error('原生局域网后台声明无效');
  if (value.background !== undefined) { safePath(value.background); if (!value.background.endsWith('.html') || !value.permissions.includes('background')) throw Error('后台入口无效'); }
  if (contributions.settings && !windows.some(w => w.id === contributions.settings)) throw Error('设置窗口不存在');
  if (value.sessionPaths && (!Array.isArray(value.sessionPaths) || value.sessionPaths.length > 20 || value.sessionPaths.some(p => !p.startsWith('/api/') || p.includes('..') || /[\\?#%]/.test(p) || p.slice(0,-1).includes('*')))) throw Error('宿主会话路径无效');
  return value;
}

function sign(payload, privateKey) {
  const raw = Buffer.from(JSON.stringify(payload));
  return { payload: raw.toString('base64'), signature: crypto.sign(null, raw, privateKey).toString('base64') };
}
function verify(envelope, publicKey) {
  if (typeof envelope?.payload !== 'string' || envelope.payload.length > 4 * 1024 * 1024 || typeof envelope.signature !== 'string') throw Error('插件签名清单无效');
  const raw = Buffer.from(envelope.payload, 'base64');
  if (!crypto.verify(null, raw, publicKey, Buffer.from(envelope.signature, 'base64'))) throw Error('插件签名验证失败');
  return JSON.parse(raw);
}
function sha256(raw) { return crypto.createHash('sha256').update(raw).digest('hex'); }
function crc32(raw) {
  let crc = 0xffffffff;
  for (const byte of raw) { crc ^= byte; for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
// 统一使用无压缩 ZIP，避免安装依赖系统解压程序，并严格限制包大小和文件类型。
function pack(directory) {
  const entries = [];
  function walk(relative) {
    if (relative && relative.split('/').some(name => /^\.env(?:\.|$)|^(?:node_modules|\.git|\.local)$|\.(?:pem|key|pfx|p12)$/i.test(name))) throw Error('插件打包范围包含依赖目录或敏感文件');
    const full = path.join(directory, relative), stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw Error('插件包不允许包含链接');
    if (stat.isDirectory()) { for (const name of fs.readdirSync(full).sort()) walk(relative ? `${relative}/${name}` : name); }
    else if (stat.isFile()) {
      const raw = fs.readFileSync(full);
      // 统一文本换行，保证 Windows 检出与其他系统构建出的插件摘要一致。
      const content = /\.(?:cjs|mjs|js|json|css|html|svg|txt|ts|map)$/i.test(relative) ? Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n')) : raw;
      entries.push([safePath(relative), content]);
    }
    else throw Error('插件包包含特殊文件');
  }
  const value = manifest(JSON.parse(fs.readFileSync(path.join(directory, 'plugin.json'), 'utf8')));
  const selected = [...new Set(['plugin.json', ...(value.files || [value.entry.split('/')[0], ...(value.contributes?.windows || []).map(w => w.page.split('/')[0]), ...(fs.existsSync(path.join(directory, 'assets')) ? ['assets'] : [])])])].sort();
  for (const relative of selected) if (!selected.some(other => relative.startsWith(`${other}/`))) walk(safePath(relative));
  if (entries.length > 512) throw Error('插件文件过多');
  const locals = [], central = []; let offset = 0;
  for (const [name, raw] of entries) {
    const filename = Buffer.from(name), local = Buffer.alloc(30), index = Buffer.alloc(46), crc = crc32(raw);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(raw.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(filename.length, 26);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(20, 4); index.writeUInt16LE(20, 6); index.writeUInt32LE(crc, 16); index.writeUInt32LE(raw.length, 20); index.writeUInt32LE(raw.length, 24); index.writeUInt16LE(filename.length, 28); index.writeUInt32LE(offset, 42);
    locals.push(local, filename, raw); central.push(index, filename); offset += local.length + filename.length + raw.length;
  }
  const end = Buffer.alloc(22), cd = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  const result = Buffer.concat([...locals, cd, end]);
  if (result.length > LIMIT) throw Error('插件包超过 32 MB');
  return result;
}
function unpack(raw) {
  if (!Buffer.isBuffer(raw) || raw.length > LIMIT || raw.length < 22) throw Error('插件包大小无效');
  const end = raw.length - 22;
  if (raw.readUInt32LE(end) !== 0x06054b50 || raw.readUInt16LE(end + 4) || raw.readUInt16LE(end + 6) || raw.readUInt16LE(end + 20)) throw Error('插件 ZIP 格式无效');
  const count = raw.readUInt16LE(end + 10), start = raw.readUInt32LE(end + 16);
  if (count > 512 || count !== raw.readUInt16LE(end + 8) || start + raw.readUInt32LE(end + 12) !== end) throw Error('插件 ZIP 索引无效');
  let cursor = start, offset = 0; const files = new Map(), names = new Set();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || raw.readUInt32LE(cursor) !== 0x02014b50) throw Error('插件 ZIP 文件索引无效');
    const size = raw.readUInt32LE(cursor + 24), length = raw.readUInt16LE(cursor + 28), next = cursor + 46 + length;
    if (next > end || raw.readUInt16LE(cursor + 8) || raw.readUInt16LE(cursor + 10) || raw.readUInt32LE(cursor + 20) !== size || raw.readUInt16LE(cursor + 30) || raw.readUInt16LE(cursor + 32) || raw.readUInt32LE(cursor + 38) || raw.readUInt32LE(cursor + 42) !== offset) throw Error('插件 ZIP 文件属性不受支持');
    const name = safePath(raw.subarray(cursor + 46, next).toString('utf8')), key = name.toLowerCase();
    if (names.has(key) || offset + 30 + length + size > start || raw.readUInt32LE(offset) !== 0x04034b50 || raw.readUInt16LE(offset + 6) || raw.readUInt16LE(offset + 8) || raw.readUInt16LE(offset + 26) !== length || raw.readUInt16LE(offset + 28) || raw.readUInt32LE(offset + 18) !== size || raw.readUInt32LE(offset + 22) !== size || raw.subarray(offset + 30, offset + 30 + length).toString('utf8') !== name) throw Error('插件 ZIP 内容无效或重名');
    const data = raw.subarray(offset + 30 + length, offset + 30 + length + size), crc = crc32(data);
    if (crc !== raw.readUInt32LE(cursor + 16) || crc !== raw.readUInt32LE(offset + 14)) throw Error('插件文件校验失败');
    names.add(key); files.set(name, data); offset += 30 + length + size; cursor = next;
  }
  if (cursor !== end || offset !== start || !files.has('plugin.json')) throw Error('插件包不完整');
  for (const name of files.keys()) for (const other of files.keys()) if (other.toLowerCase().startsWith(`${name.toLowerCase()}/`)) throw Error('插件文件与目录冲突');
  const value = manifest(JSON.parse(files.get('plugin.json')));
  if ((value.contributes?.windows || []).some(w => !files.has(w.page)) || value.background && !files.has(value.background)) throw Error('插件入口文件缺失');
  return { manifest: value, files };
}
function noLinks(root) {
  let stat;
  try { stat = fs.lstatSync(root); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (stat.isSymbolicLink()) throw Error('插件目录不允许包含链接');
  if (stat.isDirectory()) for (const name of fs.readdirSync(root)) noLinks(path.join(root, name));
}
function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}
module.exports = { LIMIT, ID, PERMISSIONS, safePath, manifest, sign, verify, sha256, pack, unpack, noLinks, writeJSON, compareVersion };
