#!/usr/bin/env node
/**
 * 摸鱼游戏中心（ide-arcade）私有音频资源包打包脚本（开源、跨平台、零额外 npm 依赖）。
 *
 * 版权与开源边界说明：
 * - 本脚本仅作为本地打包工具提供，不包含任何受版权保护的音频素材、私有地址或凭据。
 * - 使用者可将自行合法准备/录制/合成的音频按 audio-event-spec.json 命名放入本地目录，
 *   通过本脚本生成与宿主 plugin_packs.rs 完全兼容的无压缩 STORED ZIP + manifest.json，
 *   既可用于自托管分发，也可直接导入插件本机 IndexedDB 覆盖层。
 *
 * 输出格式：
 * - 无压缩 STORED ZIP（compression method == 0），标准 ZIP32 结构与 IEEE CRC32，
 *   内含占位入口 index.html、audio_manifest.json 及打包音频文件。
 * - manifest.json（schemaVersion: 1），含 packId、version、entry、file、size、sha256、fileCount。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SPEC_PATH = path.resolve(SCRIPT_DIR, '../plugins-v2/ide-arcade/audio-event-spec.json');
const DEFAULT_PACK_ID = 'arcade-audio';
const AUDIO_EXT_PRIORITY = ['.mp3', '.wav', '.ogg', '.m4a'];
const AUDIO_EXT_SET = new Set(AUDIO_EXT_PRIORITY);
const TEXT_EXT_RE = /\.(?:cjs|mjs|js|json|css|html|svg|txt|ts|map)$/i;
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_OFFSET = 0xffffffff;
const MAX_PACK_SIZE = 1_073_741_824; // 与宿主 plugin_packs.rs 保持一致（1 GiB）
const MAX_PACK_FILES = 10_000;       // 与宿主 plugin_packs.rs 保持一致
const IO_CHUNK_BYTES = 1024 * 1024;
const RESERVED_WIN_NAME_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const VALID_PACK_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const VALID_VERSION_RE = /^[a-zA-Z0-9._-]{1,40}$/;

// 预生成 IEEE 802.3 CRC32 查找表（多项式 0xedb88320，与 build-xxl-pack.mjs 一致）。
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
  node scripts/build-audio-pack.mjs [选项]

说明：
  根据 plugins-v2/ide-arcade/audio-event-spec.json 将本地准备的音频目录打包为
  宿主 plugin_packs.rs 兼容的无压缩 STORED ZIP 与 manifest.json。
  音频文件支持命名：<eventId>.mp3/.wav/.ogg/.m4a，以及支持性别变体事件的
  <eventId>_m.*（男声）和 <eventId>_f.*（女声）。
  若 --source-dir 内已存在 audio_manifest.json，脚本会保留其 sprites 与自定义事件元数据并合并新扫描文件。

选项：
  --source-dir <path>   本地音频素材目录（未指定 --list-spec 时必填）
  --out-dir <path>      输出目录（默认：./arcade-audio-pack-out）
  --version <ver>       资源包版本号（默认：1.0.0-YYYYMMDD，仅允许字母数字及 . _ -，最长 40 位）
  --pack-id <id>        资源包标识（默认：${DEFAULT_PACK_ID}，需符合 ^[a-z][a-z0-9-]{0,39}$）
  --transcode           可选：调用本机 ffmpeg 按 audio-event-spec.json 推荐规格转码为单声道 MP3
                        （bgm: 44.1kHz 64k，voice/chatVoice: 24kHz 48k，sfx: 44.1kHz 96k；
                         sprite 文件保持原样复制以免破坏切片偏移）
  --list-spec           打印全部规范事件 ID、分类、性别变体支持与中文台词后退出
  -h, --help            显示本帮助信息

两种使用方式：
  方式 A（自托管在线资源包）：
    将 <out-dir>/ 下的 manifest.json 与 arcade-audio-<version>.zip 部署到任意静态服务的
    /plugin-packs/arcade-audio/ 目录（例如 https://your-host.example/plugin-packs/arcade-audio/），
    在桌面端资源包设置中填入该地址即可下载、校验并自动启用。

  方式 B（本机 IndexedDB 离线导入）：
    无需任何服务器，直接在摸鱼游戏中心「音频设置」中导入
    <out-dir>/arcade-audio-<version>.zip，即可覆盖内置兜底音频并在本机 IndexedDB 持久化生效。

示例：
  node scripts/build-audio-pack.mjs --list-spec
  node scripts/build-audio-pack.mjs --source-dir ./my-arcade-audio --out-dir ./arcade-audio-pack-out
  node scripts/build-audio-pack.mjs --source-dir ./my-arcade-audio --out-dir ./arcade-audio-pack-out --version 1.0.0-local --transcode
`);
}

function validatePackId(raw) {
  const value = String(raw || '').trim();
  if (!VALID_PACK_ID_RE.test(value)) {
    throw new Error(`pack-id 无效：${raw}（必须匹配 ^[a-z][a-z0-9-]{0,39}$）`);
  }
  return value;
}

function validatePackVersion(raw) {
  const value = String(raw || '').trim();
  if (
    !VALID_VERSION_RE.test(value) ||
    value === '.' ||
    value === '..' ||
    /[. ]$/.test(value) ||
    RESERVED_WIN_NAME_RE.test(value)
  ) {
    throw new Error(`version 无效：${raw}（仅允许 [a-zA-Z0-9._-]{1,40}，且不得为保留名或以点结尾）`);
  }
  return value;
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

function shouldSkipSourceEntry(relPosix) {
  const parts = relPosix.split('/');
  return parts.some(p => p === '.git' || p === 'node_modules' || p === '.DS_Store' || p === 'Thumbs.db');
}

function parseArgs(argv) {
  const opts = {
    sourceDir: '',
    outDir: path.resolve('arcade-audio-pack-out'),
    version: '',
    packId: DEFAULT_PACK_ID,
    transcode: false,
    listSpec: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[++i];
    };
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--list-spec') opts.listSpec = true;
    else if (arg === '--source-dir') opts.sourceDir = path.resolve(next());
    else if (arg === '--out-dir') opts.outDir = path.resolve(next());
    else if (arg === '--version') opts.version = next();
    else if (arg === '--pack-id') opts.packId = next();
    else if (arg === '--transcode') opts.transcode = true;
    else throw new Error(`未知参数：${arg}（使用 --help 查看说明）`);
  }

  if (opts.help || opts.listSpec) return opts;
  opts.packId = validatePackId(opts.packId);
  if (opts.version) opts.version = validatePackVersion(opts.version);
  if (!opts.sourceDir) {
    throw new Error('必须提供 --source-dir <path>（或使用 --list-spec / --help）');
  }
  return opts;
}

function loadSpec() {
  if (!fs.existsSync(DEFAULT_SPEC_PATH)) {
    throw new Error(`找不到音频事件规范文件：${DEFAULT_SPEC_PATH}`);
  }
  const spec = JSON.parse(fs.readFileSync(DEFAULT_SPEC_PATH, 'utf8'));
  if (!spec || spec.schemaVersion !== 1 || !Array.isArray(spec.events)) {
    throw new Error('audio-event-spec.json 格式无效');
  }
  return spec;
}

function printSpecList(spec) {
  const counts = new Map();
  let genderSupported = 0;
  for (const ev of spec.events) {
    counts.set(ev.category, (counts.get(ev.category) || 0) + 1);
    if (ev.supportsGender) genderSupported++;
  }

  console.log(`摸鱼游戏中心音频事件规范（schemaVersion=${spec.schemaVersion}, packId=${spec.packId}）`);
  console.log(
    `共 ${spec.events.length} 个基础事件` +
    `（${[...counts.entries()].map(([k, v]) => `${k}: ${v}`).join('，')}；` +
    `支持 _m/_f 性别变体：${genderSupported} 个）\n`
  );

  const fmt = spec.recommendedFormat || {};
  console.log('推荐格式：');
  for (const [key, val] of Object.entries(fmt)) {
    console.log(`  - ${key}: ${val.codec || 'mp3'} ${val.sampleRate}Hz ${val.channels}ch ${val.bitrate}${val.note ? `（${val.note}）` : ''}`);
  }

  console.log('\nID\tCATEGORY\tGAME\tGENDER\tLOOP\tSCRIPT');
  for (const ev of spec.events) {
    console.log(
      `${ev.id}\t${ev.category}\t${ev.game}\t${ev.supportsGender ? '_m/_f' : '-'}\t${ev.loop ? 'yes' : '-'}\t${ev.script}`
    );
  }
}

function deriveVersion(sourceDir, explicitVersion) {
  if (explicitVersion) return explicitVersion;
  if (sourceDir && fs.existsSync(sourceDir)) {
    const res = spawnSync('git', ['-C', sourceDir, 'rev-parse', '--short=7', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      shell: false,
    });
    if (res.status === 0) {
      const sha = (res.stdout || '').trim();
      if (sha && VALID_VERSION_RE.test(`1.0.0-${sha}`)) {
        return `1.0.0-${sha}`;
      }
    }
  }
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return validatePackVersion(`1.0.0-${dateTag}`);
}

function ensureFfmpegAvailable() {
  const res = spawnSync('ffmpeg', ['-version'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: false,
  });
  if (res.error || res.status !== 0) {
    throw new Error('已启用 --transcode，但未检测到可用的 ffmpeg（请安装 ffmpeg 或移除 --transcode 后原样打包）');
  }
}

function getTranscodeProfile(spec, category) {
  const fmtMap = spec.recommendedFormat || {};
  const defaults = {
    bgm: { sampleRate: 44100, channels: 1, bitrate: '64k' },
    voice: { sampleRate: 24000, channels: 1, bitrate: '48k' },
    sfx: { sampleRate: 44100, channels: 1, bitrate: '96k' },
  };
  const key = category === 'chatVoice' ? 'voice' : (defaults[category] ? category : 'sfx');
  const chosen = fmtMap[key] || defaults[key];
  return {
    sampleRate: Number(chosen.sampleRate) || defaults[key].sampleRate,
    channels: Number(chosen.channels) || defaults[key].channels,
    bitrate: String(chosen.bitrate || defaults[key].bitrate),
  };
}

function transcodeToMp3(srcAbs, dstAbs, profile) {
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-i', srcAbs,
    '-vn',
    '-map_metadata', '-1',
    '-ac', String(profile.channels),
    '-ar', String(profile.sampleRate),
    '-c:a', 'libmp3lame',
    '-b:a', profile.bitrate,
    dstAbs,
  ];
  const res = spawnSync('ffmpeg', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: false,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`ffmpeg 转码失败：${srcAbs}\n${(res.stderr || res.stdout || '').trim()}`);
  }
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function scanSourceFiles(sourceDir) {
  const found = [];

  function walk(rel) {
    const abs = rel ? path.join(sourceDir, rel) : sourceDir;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) {
      throw new Error(`源目录不允许包含符号链接：${rel || sourceDir}`);
    }
    if (stat.isDirectory()) {
      const children = fs.readdirSync(abs).sort(compareLex);
      for (const name of children) {
        const nextRel = rel ? `${rel}/${name}` : name;
        if (shouldSkipSourceEntry(nextRel)) continue;
        walk(nextRel);
      }
      return;
    }
    if (!stat.isFile()) {
      throw new Error(`源目录包含非普通文件：${rel}`);
    }
    if (shouldSkipSourceEntry(rel)) return;
    const safeRel = validateSafeZipPath(rel);
    found.push({ rel: safeRel, abs, size: stat.size });
  }

  walk('');
  return found;
}

function extRank(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const idx = AUDIO_EXT_PRIORITY.indexOf(ext);
  return idx === -1 ? 999 : idx;
}

function replaceExtWithMp3(relPosix) {
  const ext = path.posix.extname(relPosix);
  return `${relPosix.slice(0, relPosix.length - ext.length)}.mp3`;
}

function buildPlaceholderHtml(packId, version) {
  const safePackId = String(packId).replace(/[<>&"']/g, '');
  const safeVersion = String(version).replace(/[<>&"']/g, '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${safePackId}</title>
</head>
<body>
  <h1>${safePackId} (${safeVersion})</h1>
  <p>此文件仅用作宿主资源包规范所需的入口占位页，音频事件索引请读取同级 audio_manifest.json。</p>
</body>
</html>
`;
}

function validateManifestAudioPath(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`audio_manifest.json 中 ${label} 路径无效`);
  }
  const normalized = rawPath.trim().replace(/^\.\//, '');
  return validateSafeZipPath(normalized);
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
      if (((running ^ 0xffffffff) >>> 0) !== crc) {
        throw new Error(`ZIP CRC32 校验失败：${name}`);
      }

      localOffset = dataPos;
      cdCursor = nextCd;
    }

    if (
      cdCursor !== cdBuf.length ||
      localOffset !== cdOffset ||
      !names.has(manifest.entry.toLowerCase()) ||
      !names.has('audio_manifest.json')
    ) {
      throw new Error('ZIP 结构不完整或缺少入口文件 / audio_manifest.json');
    }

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

function collectPackFiles(stageDir) {
  const files = [];
  function walk(rel) {
    const abs = rel ? path.join(stageDir, rel) : stageDir;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) {
      throw new Error(`暂存目录不允许包含符号链接：${rel}`);
    }
    if (stat.isDirectory()) {
      const children = fs.readdirSync(abs).sort(compareLex);
      for (const name of children) {
        walk(rel ? `${rel}/${name}` : name);
      }
      return;
    }
    if (!stat.isFile()) {
      throw new Error(`暂存目录包含特殊文件：${rel}`);
    }
    const safeRel = validateSafeZipPath(rel);
    files.push({ rel: safeRel, abs });
  }
  walk('');
  files.sort((a, b) => compareLex(a.rel, b.rel));

  const seenLower = new Set();
  for (const item of files) {
    const lower = item.rel.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`存在大小写冲突的重复路径：${item.rel}`);
    }
    seenLower.add(lower);
  }
  for (const item of files) {
    const parts = item.rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/').toLowerCase();
      if (seenLower.has(prefix)) {
        throw new Error(`存在文件与目录同名冲突：${item.rel}`);
      }
    }
  }
  if (files.length > ZIP32_MAX_ENTRIES) {
    throw new Error(`文件数量超出标准 ZIP32 上限（${ZIP32_MAX_ENTRIES}）：${files.length}`);
  }
  if (files.length > MAX_PACK_FILES) {
    throw new Error(`文件数量超出宿主 plugin_packs.rs 上限（${MAX_PACK_FILES}）：${files.length}`);
  }
  return files;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const spec = loadSpec();
  if (opts.listSpec) {
    printSpecList(spec);
    return;
  }

  if (!fs.existsSync(opts.sourceDir) || !fs.statSync(opts.sourceDir).isDirectory()) {
    throw new Error(`--source-dir 不存在或不是目录：${opts.sourceDir}`);
  }
  if (opts.transcode) {
    ensureFfmpegAvailable();
  }

  const version = deriveVersion(opts.sourceDir, opts.version);
  const specById = new Map(spec.events.map(ev => [ev.id, ev]));
  const scanned = scanSourceFiles(opts.sourceDir);
  const scannedByLowerRel = new Map(scanned.map(f => [f.rel.toLowerCase(), f]));

  // 解析可选的现有 audio_manifest.json。
  let existingManifest = null;
  const existingManifestFile = scannedByLowerRel.get('audio_manifest.json');
  if (existingManifestFile) {
    const rawManifest = fs.readFileSync(existingManifestFile.abs, 'utf8').replace(/^\uFEFF/, '');
    existingManifest = JSON.parse(rawManifest);
    if (!existingManifest || typeof existingManifest !== 'object') {
      throw new Error('源目录中的 audio_manifest.json 不是有效 JSON 对象');
    }
    if (existingManifest.events && typeof existingManifest.events !== 'object') {
      throw new Error('源目录中的 audio_manifest.json events 字段无效');
    }
    if (existingManifest.sprites && typeof existingManifest.sprites !== 'object') {
      throw new Error('源目录中的 audio_manifest.json sprites 字段无效');
    }
  }

  const sprites = {};
  const spriteSrcMap = new Map(); // dstRel -> srcAbs
  if (existingManifest && existingManifest.sprites) {
    for (const [spriteId, rawSpritePath] of Object.entries(existingManifest.sprites)) {
      const safeRel = validateManifestAudioPath(rawSpritePath, `sprites.${spriteId}`);
      const src = scannedByLowerRel.get(safeRel.toLowerCase());
      if (!src) {
        throw new Error(`audio_manifest.json 引用的 sprite 文件不存在：${safeRel}`);
      }
      sprites[spriteId] = src.rel;
      spriteSrcMap.set(src.rel.toLowerCase(), src);
    }
  }

  // 根据 audio-event-spec.json 扫描 <eventId>.* 及 <eventId>_m.* / <eventId>_f.*。
  const matchedByKey = new Map(); // key -> { key, eventId, variant, specItem, src }
  const unmatchedAudioFiles = [];
  for (const file of scanned) {
    const ext = path.posix.extname(file.rel).toLowerCase();
    if (!AUDIO_EXT_SET.has(ext)) continue;
    if (spriteSrcMap.has(file.rel.toLowerCase())) continue;

    const stem = path.posix.basename(file.rel, path.posix.extname(file.rel));
    let eventId = '';
    let variant = 'base';
    if (specById.has(stem)) {
      eventId = stem;
    } else if (stem.endsWith('_m') || stem.endsWith('_f')) {
      const baseId = stem.slice(0, -2);
      const specItem = specById.get(baseId);
      if (specItem) {
        if (!specItem.supportsGender) {
          console.warn(`[warn] 事件 ${baseId} 规范未标记支持性别变体，仍将收录 ${stem}：${file.rel}`);
        }
        eventId = baseId;
        variant = stem.endsWith('_m') ? 'm' : 'f';
      }
    }

    if (!eventId) {
      unmatchedAudioFiles.push(file.rel);
      continue;
    }

    const key = variant === 'base' ? eventId : `${eventId}_${variant}`;
    const prev = matchedByKey.get(key);
    if (prev) {
      if (extRank(file.rel) < extRank(prev.src.rel)) {
        console.warn(`[warn] 事件 ${key} 存在多个音频文件，优先选用 ${file.rel}（忽略 ${prev.src.rel}）`);
        matchedByKey.set(key, { key, eventId, variant, specItem: specById.get(eventId), src: file });
      } else {
        console.warn(`[warn] 事件 ${key} 存在多个音频文件，保留 ${prev.src.rel}（忽略 ${file.rel}）`);
      }
    } else {
      matchedByKey.set(key, { key, eventId, variant, specItem: specById.get(eventId), src: file });
    }
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-audio-pack-'));
  fs.mkdirSync(opts.outDir, { recursive: true });

  try {
    const eventsOut = {};
    const copiedSrcByDstLower = new Map(); // dstRelLower -> { srcAbs, dstRel, category, isSprite }
    const stageFile = (srcAbs, dstRel, category, isSprite = false) => {
      const safeDst = validateSafeZipPath(dstRel);
      const lower = safeDst.toLowerCase();
      const existing = copiedSrcByDstLower.get(lower);
      if (existing) {
        if (existing.srcAbs !== srcAbs) {
          throw new Error(`目标路径冲突：${safeDst} 同时来自 ${existing.srcAbs} 与 ${srcAbs}`);
        }
        return existing.dstRel;
      }
      const dstAbs = path.join(stageDir, ...safeDst.split('/'));
      fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
      if (opts.transcode && !isSprite) {
        const profile = getTranscodeProfile(spec, category);
        transcodeToMp3(srcAbs, dstAbs, profile);
      } else {
        fs.copyFileSync(srcAbs, dstAbs);
      }
      copiedSrcByDstLower.set(lower, { srcAbs, dstRel: safeDst, category, isSprite });
      return safeDst;
    };

    // 1. 写入 sprites 文件（始终原样复制，避免 MP3 编码延迟破坏切片偏移）。
    if (spriteSrcMap.size > 0 && opts.transcode) {
      console.log(`[info] 检测到 ${spriteSrcMap.size} 个 sprite 音频文件，已跳过转码以保持切片偏移精确`);
    }
    for (const src of spriteSrcMap.values()) {
      stageFile(src.abs, src.rel, 'sfx', true);
    }

    // 2. 合并源目录已有 audio_manifest.json 中的 events。
    const extraManifestEvents = [];
    if (existingManifest && existingManifest.events) {
      for (const [key, entry] of Object.entries(existingManifest.events)) {
        if (!entry || typeof entry !== 'object') {
          throw new Error(`audio_manifest.json 中 events.${key} 不是对象`);
        }
        if (typeof entry.sprite === 'string') {
          if (!sprites[entry.sprite]) {
            throw new Error(`audio_manifest.json 中 events.${key} 引用了未知 sprite：${entry.sprite}`);
          }
          eventsOut[key] = { ...entry };
          if (!specById.has(key) && !specById.has(key.replace(/_(m|f)$/, ''))) {
            extraManifestEvents.push(key);
          }
          continue;
        }
        if (typeof entry.file === 'string') {
          const safeRel = validateManifestAudioPath(entry.file, `events.${key}.file`);
          const src = scannedByLowerRel.get(safeRel.toLowerCase());
          if (!src) {
            throw new Error(`audio_manifest.json 中 events.${key} 引用的文件不存在：${safeRel}`);
          }
          const baseSpec = specById.get(key) || specById.get(key.replace(/_(m|f)$/, ''));
          const category = baseSpec ? baseSpec.category : 'sfx';
          const outRel = opts.transcode ? replaceExtWithMp3(src.rel) : src.rel;
          const finalRel = stageFile(src.abs, outRel, category, false);
          const merged = { ...entry, file: finalRel };
          if (baseSpec && baseSpec.loop && merged.loop === undefined) {
            merged.loop = true;
          }
          eventsOut[key] = merged;
          if (!baseSpec) {
            extraManifestEvents.push(key);
          }
        } else {
          throw new Error(`audio_manifest.json 中 events.${key} 缺少 file 或 sprite 字段`);
        }
      }
    }

    // 3. 写入按规范匹配到的文件（保留已有 metadata，如 gain/loopStart/loopEnd）。
    const matchedSortedKeys = [...matchedByKey.keys()].sort(compareLex);
    for (const key of matchedSortedKeys) {
      const item = matchedByKey.get(key);
      const outRel = opts.transcode ? replaceExtWithMp3(item.src.rel) : item.src.rel;
      const finalRel = stageFile(item.src.abs, outRel, item.specItem.category, false);
      const prevMeta = (eventsOut[key] && typeof eventsOut[key] === 'object' && !eventsOut[key].sprite)
        ? eventsOut[key]
        : {};
      const entry = { ...prevMeta, file: finalRel };
      if (item.specItem.loop) {
        entry.loop = true;
      }
      eventsOut[key] = entry;
    }

    if (Object.keys(eventsOut).length === 0) {
      throw new Error('未匹配到任何有效音频事件（请检查文件名是否符合 audio-event-spec.json，或运行 --list-spec 查看命名）');
    }

    // 4. 对 events 与 sprites 键排序以保证产物确定性。
    const sortedSprites = {};
    for (const k of Object.keys(sprites).sort(compareLex)) {
      sortedSprites[k] = sprites[k];
    }
    const sortedEvents = {};
    for (const k of Object.keys(eventsOut).sort(compareLex)) {
      sortedEvents[k] = eventsOut[k];
    }

    const audioManifest = {
      schemaVersion: 1,
      packId: opts.packId,
      version,
      ...(Object.keys(sortedSprites).length > 0 ? { sprites: sortedSprites } : {}),
      events: sortedEvents,
    };

    fs.writeFileSync(
      path.join(stageDir, 'index.html'),
      buildPlaceholderHtml(opts.packId, version),
      'utf8'
    );
    fs.writeFileSync(
      path.join(stageDir, 'audio_manifest.json'),
      `${JSON.stringify(audioManifest, null, 2)}\n`,
      'utf8'
    );

    // 5. 收集、打包并回读校验无压缩 STORED ZIP。
    const files = collectPackFiles(stageDir);
    const zipFileName = `${opts.packId}-${version}.zip`;
    const zipPath = path.join(opts.outDir, zipFileName);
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

    verifyStoredZip(zipPath, manifest);

    // 6. 输出覆盖率汇总。
    let matchedBaseCount = 0;
    let matchedMaleCount = 0;
    let matchedFemaleCount = 0;
    let genderCapableCount = 0;
    const missingEvents = [];
    const byCategory = new Map();

    for (const ev of spec.events) {
      const cat = byCategory.get(ev.category) || { matched: 0, total: 0 };
      cat.total++;
      const hasBase = Object.prototype.hasOwnProperty.call(sortedEvents, ev.id);
      const hasM = Object.prototype.hasOwnProperty.call(sortedEvents, `${ev.id}_m`);
      const hasF = Object.prototype.hasOwnProperty.call(sortedEvents, `${ev.id}_f`);
      if (ev.supportsGender) genderCapableCount++;
      if (hasBase) matchedBaseCount++;
      if (hasM) matchedMaleCount++;
      if (hasF) matchedFemaleCount++;
      if (hasBase || hasM || hasF) {
        cat.matched++;
      } else {
        missingEvents.push(ev.id);
      }
      byCategory.set(ev.category, cat);
    }

    console.log('[ok] 音频资源包构建完成：');
    console.log(`  ZIP:      ${zipPath}`);
    console.log(`  Manifest: ${manifestPath}`);
    console.log(`  Pack ID:  ${manifest.packId}`);
    console.log(`  Version:  ${manifest.version}`);
    console.log(`  Files:    ${manifest.fileCount}（含 index.html 与 audio_manifest.json）`);
    console.log(`  Size:     ${manifest.size} bytes (${(manifest.size / 1024).toFixed(1)} KiB)`);
    console.log(`  SHA-256:  ${manifest.sha256}`);
    console.log('\n事件覆盖率：');
    console.log(`  基础事件匹配：${matchedBaseCount}/${spec.events.length}`);
    console.log(`  性别变体匹配：_m=${matchedMaleCount}/${genderCapableCount}，_f=${matchedFemaleCount}/${genderCapableCount}`);
    console.log(
      `  分类覆盖：    ${[...byCategory.entries()].map(([k, v]) => `${k} ${v.matched}/${v.total}`).join('，')}`
    );
    if (extraManifestEvents.length > 0) {
      console.log(`  额外自定义事件：${extraManifestEvents.length} 个（${extraManifestEvents.join(', ')}）`);
    }
    if (unmatchedAudioFiles.length > 0) {
      console.log(`  未匹配且未引用：${unmatchedAudioFiles.length} 个（已跳过：${unmatchedAudioFiles.slice(0, 12).join(', ')}${unmatchedAudioFiles.length > 12 ? ', ...' : ''}）`);
    }
    if (missingEvents.length > 0) {
      const preview = missingEvents.slice(0, 20).join(', ');
      console.log(`  未提供可选事件：${missingEvents.length} 个（${preview}${missingEvents.length > 20 ? `, ... 其余 ${missingEvents.length - 20} 个` : ''}）`);
    } else {
      console.log('  未提供可选事件：0 个（全量覆盖）');
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
