#!/usr/bin/env node
// 作者：Lethe；创建日期：2027-01-01。
// 从固定版本源码生成坦克大战离线包；补丁与上游 MIT 许可一同交付。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const REF = '86c41c8c3c49cd27255bcf63167091d1061801fa'
const REPO = 'https://github.com/feichao93/battle-city.git'
const PACK = 'tank'

function run(exe, args, cwd) {
  const result = spawnSync(exe, args, { cwd, stdio: 'inherit', shell: false })
  if (result.error || result.status !== 0) throw new Error(`${exe} ${args.join(' ')} 执行失败：${result.error?.message || result.status}`)
}

function output(exe, args, cwd) {
  const result = spawnSync(exe, args, { cwd, encoding: 'utf8', shell: false })
  if (result.error || result.status !== 0) throw new Error(`${exe} ${args.join(' ')} 执行失败：${result.stderr || result.error?.message}`)
  return result.stdout.trim()
}

function pnpm(args, cwd) {
  if (process.platform === 'win32') run('cmd.exe', ['/d', '/s', '/c', `pnpm ${args.join(' ')}`], cwd)
  else run('pnpm', args, cwd)
}

function argsOf(argv) {
  const args = { source: '', out: path.resolve('tank-pack-out'), strict: false }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (key === '--source-dir') args.source = path.resolve(argv[++i] || '')
    else if (key === '--out-dir') args.out = path.resolve(argv[++i] || '')
    else if (key === '--strict-csp') args.strict = true
    else if (key === '--help' || key === '-h') {
      console.log('用法：node scripts/build-tank-pack.mjs [--source-dir 上游仓库] [--out-dir 输出目录] [--strict-csp]')
      process.exit(0)
    } else throw new Error(`未知参数：${key}`)
  }
  return args
}

function copySource(source, dest) {
  const head = output('git', ['rev-parse', 'HEAD'], source)
  if (head !== REF) throw new Error(`上游提交不匹配：期望 ${REF}，实际 ${head}`)
  run('git', ['clone', '--no-hardlinks', '--no-checkout', source, dest], ROOT)
  run('git', ['checkout', '-q', '--detach', REF], dest)
}

function getSource(opts, dir) {
  const dest = path.join(dir, 'source')
  if (opts.source) {
    copySource(opts.source, dest)
    return dest
  }
  fs.mkdirSync(dest)
  run('git', ['init', '-q'], dest)
  run('git', ['remote', 'add', 'origin', REPO], dest)
  run('git', ['fetch', '--depth', '1', 'origin', REF], dest)
  run('git', ['checkout', '-q', '--detach', 'FETCH_HEAD'], dest)
  if (output('git', ['rev-parse', 'HEAD'], dest) !== REF) throw new Error('上游提交校验失败')
  return dest
}

function replace(file, before, after) {
  const old = fs.readFileSync(file, 'utf8')
  if (!old.includes(before)) throw new Error(`源码锚点未找到：${file} / ${before}`)
  fs.writeFileSync(file, old.replace(before, after))
}

function prepareSource(source, strict) {
  for (const name of ['engine.patch', 'lan.patch']) {
    const patch = path.join(ROOT, 'tank-patches', name)
    if (!fs.existsSync(patch)) throw new Error(`缺少源码补丁：${patch}`)
    run('git', ['apply', '--check', patch], source)
    run('git', ['apply', patch], source)
  }

  for (const name of ['src/main.tsx', 'src/render/Renderer.ts']) {
    const target = path.join(source, name)
    const code = fs.readFileSync(target, 'utf8')
    if (!code.includes("import 'pixi.js/unsafe-eval'")) fs.writeFileSync(target, `import 'pixi.js/unsafe-eval'\n${code}`)
  }

  const audio = path.join(source, 'src/audio/AudioManager.ts')
  replace(audio, "'./sounds/*.ogg'", "'./sounds/*.mp3'")
  replace(audio, '/\\.ogg$/', '/\\.mp3$/')
  const sounds = path.join(source, 'src/audio/sounds')
  for (const name of fs.readdirSync(sounds).filter((file) => file.endsWith('.ogg'))) {
    const input = path.join(sounds, name)
    const target = path.join(sounds, name.replace(/\.ogg$/, '.mp3'))
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-codec:a', 'libmp3lame', '-q:a', '5', target], source)
    fs.unlinkSync(input)
  }

  const html = path.join(source, 'index.html')
  const original = fs.readFileSync(html, 'utf8')
  const withoutCorner = original.replace(/\s*<a\s+href="https:\/\/github\.com\/feichao93\/battle-city"[\s\S]*?<\/a>/, '')
  if (withoutCorner === original) throw new Error('上游 GitHub 角标锚点未找到')
  fs.writeFileSync(html, withoutCorner)

  // 严格模式扫描业务源码；PixiJS 的特性探测由 unsafe-eval 入口适配。
  if (strict) {
    const src = path.join(source, 'src')
    for (const file of listFiles(src)) {
      if (!/\.[jt]sx?$/.test(file)) continue
      const code = fs.readFileSync(file, 'utf8')
      if (/\beval\s*\(|\bnew\s+Function\s*\(|\bWebAssembly\b/.test(code)) throw new Error(`严格 CSP 检查失败：${file}`)
    }
  }
}

function listFiles(dir) {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(full))
    else if (entry.isFile()) files.push(full)
  }
  return files.sort()
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let i = 0; i < 8; i++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(data) {
  let value = 0xffffffff
  for (const byte of data) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function zipStored(dir, target) {
  const chunks = []
  const central = []
  let offset = 0
  const files = listFiles(dir)
  if (files.length > 10000) throw new Error('离线包文件数超过宿主限制')
  for (const file of files) {
    const name = path.relative(dir, file).replace(/\\/g, '/')
    if (name.includes('..') || name.startsWith('/')) throw new Error(`非法 ZIP 路径：${name}`)
    const nameBuffer = Buffer.from(name)
    const data = fs.readFileSync(file)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBuffer.length, 28)
    entry.writeUInt32LE(offset, 42)
    chunks.push(local, nameBuffer, data)
    central.push(entry, nameBuffer)
    offset += local.length + nameBuffer.length + data.length
  }
  const center = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(center.length, 12)
  end.writeUInt32LE(offset, 16)
  const zip = Buffer.concat([...chunks, center, end])
  if (zip.length > 1024 * 1024 * 1024) throw new Error('离线包超过宿主 1 GiB 限制')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, zip)
  return { size: zip.length, sha256: crypto.createHash('sha256').update(zip).digest('hex'), fileCount: files.length }
}

function main() {
  const opts = argsOf(process.argv.slice(2))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tank-pack-'))
  try {
    const source = getSource(opts, work)
    prepareSource(source, opts.strict)
    pnpm(['install', '--frozen-lockfile'], source)
    pnpm(['build'], source)
    const dist = path.join(source, 'dist')
    if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('构建缺少 index.html')
    fs.copyFileSync(path.join(source, 'LICENSE'), path.join(dist, 'LICENSE-battle-city.txt'))
    const contentHash = crypto.createHash('sha256')
    for (const file of listFiles(dist)) {
      contentHash.update(path.relative(dist, file).replace(/\\/g, '/'))
      contentHash.update(fs.readFileSync(file))
    }
    const version = `1.0.0-${REF.slice(0, 8)}-${contentHash.digest('hex').slice(0, 8)}`
    const name = `${PACK}-${version}.zip`
    fs.mkdirSync(opts.out, { recursive: true })
    const info = zipStored(dist, path.join(opts.out, name))
    const manifest = { schemaVersion: 1, packId: PACK, version, entry: 'index.html', file: name, ...info }
    fs.writeFileSync(path.join(opts.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`构建完成：${path.join(opts.out, name)} (${info.fileCount} 个文件)`)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

try { main() } catch (error) { console.error(error); process.exitCode = 1 }
