import eventSpecJson from '../audio-event-spec.json'
import {
  AUDIO_MANIFEST_FILE,
  BUILTIN_AUDIO_BASE,
  isAudioWindowInvite
} from './audioPackConfig.ts'
import { getInstalledAudioPackBase } from './audioPackClient.ts'
import {
  AUDIO_PREFS_STORAGE_KEY,
  DEFAULT_AUDIO_PREFS,
  type AudioEventSpecItem,
  type AudioFileEntry,
  type AudioManifest,
  type AudioManifestEntry,
  type AudioPrefs,
  type AudioPriority,
  type AudioSourceLayer,
  type AudioSpriteEntry,
  type AudioStatusSummary,
  type CustomImportResult,
  type GameAudioApi,
  type PlayVoiceOptions,
  type UiToneKind,
  type VoiceChainItem,
  type VoiceGender,
  type VoiceGenderPref,
  type XqComboMode
} from './audioTypes.ts'

const MUTED_STORAGE_KEY = 'ide_arcade_muted_v1'
const IDB_NAME = 'ide_arcade_custom_audio_v1'
const IDB_VERSION = 1
const IDB_STORE = 'clips'
const IDB_MANIFEST_KEY = '__manifest__'
const IDB_SPRITE_PREFIX = '__sprite__:'
const IDB_FILE_PREFIX = '__file__:'

const MAX_AUDIO_FILE_BYTES = 30 * 1024 * 1024
const MAX_ZIP_FILE_BYTES = 180 * 1024 * 1024
const MAX_DECODED_CACHE = 96
const BGM_DUCK_LEVEL = 0.3
const BGM_DUCK_RESTORE_DELAY_MS = 250
const DEFAULT_BGM_FADE_MS = 350

const LEGACY_BUILTIN_SFX_FALLBACK: Readonly<Record<string, string>> = {
  chessMove: 'sfx/chess_move.mp3',
  chessCapture: 'sfx/chess_capture.mp3'
}

const AUDIO_EXTENSIONS = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.webm'])
const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm'
}

type SynthFallbackFn = (
  name: string,
  ctx: AudioContext,
  destination: AudioNode,
  gainScale?: number
) => void

interface GameAudioInternal extends GameAudioApi {
  __synthFallback?: SynthFallbackFn
}

interface GameSfxSynthGlobal {
  playSynth?: SynthFallbackFn
}

interface IdbClipRecord {
  eventId: string
  data?: ArrayBuffer | ArrayBufferView
  blob?: Blob
  mime?: string
  updatedAt: number
}

interface IdbManifestRecord {
  eventId: string
  kind: 'manifest'
  manifest: AudioManifest
  updatedAt: number
}

type IdbStoredRecord = IdbClipRecord | IdbManifestRecord

interface ResolvedSource {
  layer: Exclude<AudioSourceLayer, 'synth'>
  resolvedId: string
  cacheKey: string
  kind: 'idb_key' | 'url'
  idbKey?: string
  url?: string
  entry?: AudioManifestEntry
  gain: number
  loop: boolean
  loopStart?: number
  loopEnd?: number
  spriteStart?: number
  spriteDuration?: number
}

interface ActiveVoiceState {
  token: number
  priority: AudioPriority
  channel: 'voice' | 'chatVoice'
  source: AudioBufferSourceNode | null
  gainNode: GainNode | null
  releaseDuck: () => void
}

interface QueuedVoiceState {
  eventId: string
  opts: PlayVoiceOptions
  priority: AudioPriority
  channel: 'voice' | 'chatVoice'
  epoch: number
}

interface ChainTimerEntry {
  timerId: number
  priority: AudioPriority
  token: object
}

const EVENT_SPEC_MAP = new Map<string, AudioEventSpecItem>()
const specEvents = (eventSpecJson as { events?: AudioEventSpecItem[] }).events
if (Array.isArray(specEvents)) {
  for (const item of specEvents) {
    if (item && typeof item.id === 'string') {
      EVENT_SPEC_MAP.set(item.id, item)
    }
  }
}

const CHAT_ALIAS_RE = /^(urge|smug|blame|vibe)_[1-4](?:_(m|f))?$/
const DDZ_CHAT_ALIAS_RE = /^ddz_[1-6](?:_(m|f))?$/
const XQ_CHAT_ALIAS_RE = /^xq_[1-4](?:_(m|f))?$/
const SAFE_EVENT_ID_RE = /^[a-z0-9_]{1,80}$/

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(1, value))
}

function readInitialMuted(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage?.getItem(MUTED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function readInitialPrefs(): AudioPrefs {
  const base: AudioPrefs = { ...DEFAULT_AUDIO_PREFS }
  if (typeof window === 'undefined') return base
  try {
    const raw = window.localStorage?.getItem(AUDIO_PREFS_STORAGE_KEY)
    if (!raw) return base
    const parsed = JSON.parse(raw) as Partial<AudioPrefs> | null
    if (!parsed || typeof parsed !== 'object') return base
    return sanitizePrefs(base, parsed)
  } catch {
    return base
  }
}

function sanitizePrefs(base: AudioPrefs, patch: Partial<AudioPrefs>): AudioPrefs {
  const next: AudioPrefs = { ...base }
  if (typeof patch.bgmEnabled === 'boolean') next.bgmEnabled = patch.bgmEnabled
  if (typeof patch.voiceEnabled === 'boolean') next.voiceEnabled = patch.voiceEnabled
  if (typeof patch.chatVoiceEnabled === 'boolean') next.chatVoiceEnabled = patch.chatVoiceEnabled
  if (typeof patch.selfChatVoice === 'boolean') next.selfChatVoice = patch.selfChatVoice
  if (typeof patch.sfxEnabled === 'boolean') next.sfxEnabled = patch.sfxEnabled
  if (patch.bgmVolume !== undefined) next.bgmVolume = clampUnit(patch.bgmVolume, base.bgmVolume)
  if (patch.voiceVolume !== undefined) next.voiceVolume = clampUnit(patch.voiceVolume, base.voiceVolume)
  if (patch.chatVoiceVolume !== undefined) {
    next.chatVoiceVolume = clampUnit(patch.chatVoiceVolume, base.chatVoiceVolume)
  }
  if (patch.sfxVolume !== undefined) next.sfxVolume = clampUnit(patch.sfxVolume, base.sfxVolume)
  if (patch.ddzVoiceGender === 'auto' || patch.ddzVoiceGender === 'm' || patch.ddzVoiceGender === 'f') {
    next.ddzVoiceGender = patch.ddzVoiceGender as VoiceGenderPref
  }
  if (patch.xqComboMode === 'chain' || patch.xqComboMode === 'check_only') {
    next.xqComboMode = patch.xqComboMode as XqComboMode
  }
  return next
}

function isSpriteEntry(entry: AudioManifestEntry): entry is AudioSpriteEntry {
  const s = entry as AudioSpriteEntry
  return (
    typeof s.sprite === 'string' &&
    typeof s.start === 'number' &&
    Number.isFinite(s.start) &&
    typeof s.duration === 'number' &&
    Number.isFinite(s.duration)
  )
}

function isFileEntry(entry: AudioManifestEntry): entry is AudioFileEntry {
  return typeof (entry as AudioFileEntry).file === 'string'
}

function isValidManifest(value: unknown): value is AudioManifest {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<AudioManifest>
  return (
    candidate.schemaVersion === 1 &&
    Boolean(candidate.events) &&
    typeof candidate.events === 'object' &&
    !Array.isArray(candidate.events)
  )
}

function normalizeRelPath(raw: string): string | null {
  if (typeof raw !== 'string') return null
  let p = raw.replace(/\\/g, '/').trim()
  while (p.startsWith('./')) {
    p = p.slice(2)
  }
  if (!p || p.startsWith('/') || p.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p)) {
    return null
  }
  const segments = p.split('/')
  const cleaned: string[] = []
  for (const seg of segments) {
    if (!seg || seg === '.') continue
    if (seg === '..') return null
    cleaned.push(seg)
  }
  if (cleaned.length === 0) return null
  return cleaned.join('/')
}

function buildAssetUrl(baseUrl: string, relPath: string, version: string | null): string | null {
  const safePath = normalizeRelPath(relPath)
  if (!safePath) return null
  const encodedPath = safePath.split('/').map(encodeURIComponent).join('/')
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const suffix = version ? `?v=${encodeURIComponent(version)}` : ''
  return `${cleanBase}/${encodedPath}${suffix}`
}

function getFileExtension(name: string): string {
  const lower = name.toLowerCase()
  const idx = lower.lastIndexOf('.')
  return idx >= 0 ? lower.slice(idx) : ''
}

function deriveEventIdFromFilename(fileName: string): string | null {
  const normalized = fileName.replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  const stemRaw = dot > 0 ? base.slice(0, dot) : base
  let stem = stemRaw.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (!stem) return null
  if (CHAT_ALIAS_RE.test(stem) || DDZ_CHAT_ALIAS_RE.test(stem) || XQ_CHAT_ALIAS_RE.test(stem)) {
    stem = `chat_${stem}`
  }
  if (!SAFE_EVENT_ID_RE.test(stem)) return null
  return stem
}

function normalizeChatEventId(quickId: string): string {
  const cleaned = quickId.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (!cleaned) return ''
  return cleaned.startsWith('chat_') ? cleaned : `chat_${cleaned}`
}

function isDirectCustomClipKey(key: string): boolean {
  return (
    key !== IDB_MANIFEST_KEY &&
    !key.startsWith(IDB_SPRITE_PREFIX) &&
    !key.startsWith(IDB_FILE_PREFIX)
  )
}

function isManifestRecord(record: unknown): record is IdbManifestRecord {
  if (!record || typeof record !== 'object') return false
  const rec = record as Partial<IdbManifestRecord>
  return rec.kind === 'manifest' && isValidManifest(rec.manifest)
}

function createEmptyManifest(): AudioManifest {
  return { schemaVersion: 1, sprites: {}, events: {} }
}

// ---------- IndexedDB 封装（失败时静默降级） ----------

function openCustomDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'eventId' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbGetRecord(key: string): Promise<IdbStoredRecord | null> {
  const db = await openCustomDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(key)
      req.onsuccess = () => resolve((req.result as IdbStoredRecord | undefined) ?? null)
      req.onerror = () => resolve(null)
      tx.oncomplete = () => db.close()
      tx.onerror = () => {
        db.close()
        resolve(null)
      }
    } catch {
      db.close()
      resolve(null)
    }
  })
}

async function idbGetAllKeys(): Promise<string[]> {
  const db = await openCustomDb()
  if (!db) return []
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const store = tx.objectStore(IDB_STORE)
      if (typeof store.getAllKeys === 'function') {
        const req = store.getAllKeys()
        req.onsuccess = () => {
          resolve(
            Array.isArray(req.result) ? req.result.filter((k): k is string => typeof k === 'string') : []
          )
        }
        req.onerror = () => resolve([])
      } else {
        const keys: string[] = []
        const cursorReq = store.openKeyCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (cursor) {
            if (typeof cursor.key === 'string') keys.push(cursor.key)
            cursor.continue()
          } else {
            resolve(keys)
          }
        }
        cursorReq.onerror = () => resolve([])
      }
      tx.oncomplete = () => db.close()
      tx.onerror = () => {
        db.close()
        resolve([])
      }
    } catch {
      db.close()
      resolve([])
    }
  })
}

async function idbPutRecords(records: IdbStoredRecord[], deleteKeys: string[] = []): Promise<void> {
  const db = await openCustomDb()
  if (!db) {
    throw new Error('当前环境不支持 IndexedDB 本地存储')
  }
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      const store = tx.objectStore(IDB_STORE)
      for (const k of deleteKeys) {
        store.delete(k)
      }
      for (const rec of records) {
        store.put(rec)
      }
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        const err = tx.error
        db.close()
        if (err && err.name === 'QuotaExceededError') {
          reject(new Error('本地存储空间不足，请清理旧音频或使用私有资源包'))
        } else {
          reject(err ?? new Error('写入本地音频存储失败'))
        }
      }
      tx.onabort = () => {
        const err = tx.error
        db.close()
        if (err && err.name === 'QuotaExceededError') {
          reject(new Error('本地存储空间不足，请清理旧音频或使用私有资源包'))
        } else {
          reject(err ?? new Error('本地音频存储事务中止'))
        }
      }
    } catch (err) {
      db.close()
      reject(err instanceof Error ? err : new Error('写入本地音频存储失败'))
    }
  })
}

async function idbClearAll(): Promise<void> {
  const db = await openCustomDb()
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).clear()
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      db.close()
      resolve()
    }
  })
}

// ---------- 纯 JS STORED ZIP (method 0) 解析器 ----------

interface ZipEntry {
  path: string
  data: ArrayBuffer
}

function readZipStoredEntries(zipBuffer: ArrayBuffer): {
  entries: ZipEntry[]
  errors: string[]
  skipped: string[]
} {
  const bytes = new Uint8Array(zipBuffer)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const errors: string[] = []
  const skipped: string[] = []
  const entries: ZipEntry[] = []

  if (bytes.byteLength < 22) {
    errors.push('ZIP 文件已损坏或过小')
    return { entries, errors, skipped }
  }

  // 从文件末尾回溯查找 EOCD 签名 0x06054b50
  const minOffset = Math.max(0, bytes.byteLength - 65557)
  let eocdOffset = -1
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    errors.push('无法识别 ZIP 目录结构，请使用 scripts/build-audio-pack.mjs 重新打包')
    return { entries, errors, skipped }
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)

  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    errors.push('暂不支持 ZIP64 大包，请改用自建私有资源包服务加载')
    return { entries, errors, skipped }
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    errors.push('ZIP 中央目录越界，文件可能不完整')
    return { entries, errors, skipped }
  }

  const decoder = new TextDecoder('utf-8')
  let ptr = cdOffset
  const cdEnd = cdOffset + cdSize
  let sawDeflated = false

  for (let idx = 0; idx < totalEntries && ptr + 46 <= cdEnd; idx++) {
    const sig = view.getUint32(ptr, true)
    if (sig !== 0x02014b50) {
      errors.push('ZIP 中央目录条目签名无效')
      break
    }
    const method = view.getUint16(ptr + 10, true)
    const compressedSize = view.getUint32(ptr + 20, true)
    const uncompressedSize = view.getUint32(ptr + 24, true)
    const nameLen = view.getUint16(ptr + 28, true)
    const extraLen = view.getUint16(ptr + 30, true)
    const commentLen = view.getUint16(ptr + 32, true)
    const localOffset = view.getUint32(ptr + 42, true)

    const nameStart = ptr + 46
    const nameEnd = nameStart + nameLen
    const nextPtr = nameEnd + extraLen + commentLen
    if (nextPtr > cdEnd) {
      errors.push('ZIP 文件名元数据越界')
      break
    }
    const rawName = decoder.decode(bytes.subarray(nameStart, nameEnd))
    ptr = nextPtr

    const slashName = rawName.replace(/\\/g, '/')
    if (
      !slashName ||
      slashName.endsWith('/') ||
      slashName.startsWith('__MACOSX/') ||
      slashName.endsWith('/.DS_Store') ||
      slashName === '.DS_Store'
    ) {
      continue
    }

    const safePath = normalizeRelPath(slashName)
    if (!safePath) {
      skipped.push(rawName)
      errors.push(`跳过不安全路径：${rawName}`)
      continue
    }

    if (method !== 0) {
      skipped.push(safePath)
      if (!sawDeflated) {
        sawDeflated = true
        errors.push('不支持压缩（Deflate）ZIP，请使用 scripts/build-audio-pack.mjs 生成无压缩（STORED）包')
      }
      continue
    }

    if (uncompressedSize !== compressedSize || compressedSize > MAX_AUDIO_FILE_BYTES) {
      skipped.push(safePath)
      errors.push(`跳过超大或尺寸异常文件：${safePath}`)
      continue
    }

    if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {
      skipped.push(safePath)
      errors.push(`本地文件头损坏：${safePath}`)
      continue
    }

    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      skipped.push(safePath)
      errors.push(`文件内容越界：${safePath}`)
      continue
    }

    entries.push({
      path: safePath,
      data: bytes.slice(dataStart, dataEnd).buffer
    })
  }

  return { entries, errors, skipped }
}

// ---------- 音频管理器核心状态 ----------

let initialized = false
let audioCtx: AudioContext | null = null
let masterGain: GainNode | null = null
let bgmBus: GainNode | null = null
let bgmDuckGain: GainNode | null = null
let voiceBus: GainNode | null = null
let chatVoiceBus: GainNode | null = null
let sfxBus: GainNode | null = null

let muted = readInitialMuted()
let stealth = false
let paused = false
let prefs: AudioPrefs = readInitialPrefs()

let currentBgmId: string | null = null
let activeBgmId: string | null = null
let activeBgmSource: AudioBufferSourceNode | null = null
let activeBgmGain: GainNode | null = null
let activeBgmFadeTimer: number | null = null

let activeDuckCount = 0
let duckRestoreTimer: number | null = null

let bgmEpoch = 0
let voiceEpoch = 0
let sfxEpoch = 0
let sourceRevision = 0
let nextVoiceToken = 1

let activeVoice: ActiveVoiceState | null = null
let queuedVoice: QueuedVoiceState | null = null
const activeChainTimers = new Set<ChainTimerEntry>()
const activeSources = new Set<AudioBufferSourceNode>()

// 3 个资源层缓存
let customClipKeys = new Set<string>()
let customFileKeys = new Set<string>()
let customSpriteKeys = new Set<string>()
let customManifest: AudioManifest = createEmptyManifest()
let customVersion = 0

let packInstalled = false
let packBaseUrl: string | null = null
let packVersion: string | null = null
let packManifest: AudioManifest | null = null

let builtinLoaded = false
let builtinManifest: AudioManifest | null = null

// 解码缓存（简易 LRU）与并发去重
const decodedCache = new Map<string, AudioBuffer>()
const inflightDecodes = new Map<string, Promise<AudioBuffer | null>>()

const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener()
    } catch {
      /* ignore listener errors */
    }
  }
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  )
}

function applyGainGraph(immediate = false): void {
  if (!audioCtx || !masterGain || !bgmBus || !bgmDuckGain || !voiceBus || !chatVoiceBus || !sfxBus) {
    return
  }
  const now = audioCtx.currentTime
  const masterTarget = muted || stealth ? 0 : 1
  masterGain.gain.cancelScheduledValues(now)
  masterGain.gain.setValueAtTime(masterTarget, now)

  const setBus = (bus: GainNode, target: number) => {
    bus.gain.cancelScheduledValues(now)
    if (immediate || muted || stealth || target === 0) {
      bus.gain.setValueAtTime(target, now)
    } else {
      bus.gain.setTargetAtTime(target, now, 0.025)
    }
  }

  setBus(bgmBus, prefs.bgmEnabled ? prefs.bgmVolume : 0)
  setBus(voiceBus, prefs.voiceEnabled ? prefs.voiceVolume : 0)
  setBus(chatVoiceBus, prefs.chatVoiceEnabled ? prefs.chatVoiceVolume : 0)
  setBus(sfxBus, prefs.sfxEnabled ? prefs.sfxVolume : 0)
}

function ensureContext(): AudioContext | null {
  const Ctor = getAudioContextCtor()
  if (!Ctor) return null
  if (!audioCtx || audioCtx.state === 'closed') {
    try {
      audioCtx = new Ctor()
      masterGain = audioCtx.createGain()
      bgmBus = audioCtx.createGain()
      bgmDuckGain = audioCtx.createGain()
      voiceBus = audioCtx.createGain()
      chatVoiceBus = audioCtx.createGain()
      sfxBus = audioCtx.createGain()

      bgmBus.connect(bgmDuckGain)
      bgmDuckGain.connect(masterGain)
      voiceBus.connect(masterGain)
      chatVoiceBus.connect(masterGain)
      sfxBus.connect(masterGain)
      masterGain.connect(audioCtx.destination)

      bgmDuckGain.gain.setValueAtTime(activeDuckCount > 0 ? BGM_DUCK_LEVEL : 1, audioCtx.currentTime)
      applyGainGraph(true)

      audioCtx.addEventListener?.('statechange', () => {
        emitChange()
        if (audioCtx?.state === 'running') {
          maybeResumeBgm()
        }
      })
    } catch {
      audioCtx = null
      return null
    }
  }
  return audioCtx
}

function acquireDuck(): () => void {
  activeDuckCount += 1
  if (duckRestoreTimer !== null) {
    clearTimeout(duckRestoreTimer)
    duckRestoreTimer = null
  }
  if (audioCtx && bgmDuckGain && !muted && !stealth) {
    const now = audioCtx.currentTime
    bgmDuckGain.gain.cancelScheduledValues(now)
    bgmDuckGain.gain.setTargetAtTime(BGM_DUCK_LEVEL, now, 0.04)
  }
  let released = false
  return () => {
    if (released) return
    released = true
    activeDuckCount = Math.max(0, activeDuckCount - 1)
    if (activeDuckCount === 0) {
      if (duckRestoreTimer !== null) {
        clearTimeout(duckRestoreTimer)
      }
      duckRestoreTimer = window.setTimeout(() => {
        duckRestoreTimer = null
        if (activeDuckCount === 0 && audioCtx && bgmDuckGain) {
          const now = audioCtx.currentTime
          bgmDuckGain.gain.cancelScheduledValues(now)
          bgmDuckGain.gain.setTargetAtTime(1, now, 0.12)
        }
      }, BGM_DUCK_RESTORE_DELAY_MS)
    }
  }
}

function cacheDecodedBuffer(key: string, buffer: AudioBuffer): void {
  if (decodedCache.has(key)) {
    decodedCache.delete(key)
  }
  decodedCache.set(key, buffer)
  while (decodedCache.size > MAX_DECODED_CACHE) {
    const oldest = decodedCache.keys().next().value
    if (oldest === undefined) break
    decodedCache.delete(oldest)
  }
}

function getCachedBuffer(key: string): AudioBuffer | null {
  const buf = decodedCache.get(key)
  if (!buf) return null
  decodedCache.delete(key)
  decodedCache.set(key, buf)
  return buf
}

function getEffectiveGender(explicit?: VoiceGender): VoiceGender | undefined {
  if (explicit === 'm' || explicit === 'f') return explicit
  if (prefs.ddzVoiceGender === 'm' || prefs.ddzVoiceGender === 'f') {
    return prefs.ddzVoiceGender
  }
  return undefined
}

function resolveFromManifest(
  layer: 'custom_idb' | 'pack' | 'builtin',
  manifest: AudioManifest | null,
  eventId: string,
  baseUrl: string | null,
  version: string | null
): ResolvedSource | null {
  if (!manifest || !manifest.events) return null
  const entry = manifest.events[eventId]
  if (!entry) return null

  const spec = EVENT_SPEC_MAP.get(eventId)
  const defaultLoop = spec?.loop ?? false
  const gain = typeof entry.gain === 'number' && Number.isFinite(entry.gain) ? Math.max(0, entry.gain) : 1

  if (isSpriteEntry(entry)) {
    if (layer === 'custom_idb') {
      const spriteKey = `${IDB_SPRITE_PREFIX}${entry.sprite}`
      if (!customSpriteKeys.has(spriteKey)) return null
      return {
        layer,
        resolvedId: eventId,
        cacheKey: `idb:${spriteKey}:v${customVersion}`,
        kind: 'idb_key',
        idbKey: spriteKey,
        entry,
        gain,
        loop: Boolean(entry.loop ?? defaultLoop),
        spriteStart: Math.max(0, entry.start),
        spriteDuration: Math.max(0.01, entry.duration)
      }
    }
    const spritePath = manifest.sprites?.[entry.sprite]
    if (!spritePath || !baseUrl) return null
    const url = buildAssetUrl(baseUrl, spritePath, version)
    if (!url) return null
    return {
      layer,
      resolvedId: eventId,
      cacheKey: `${layer}:${url}`,
      kind: 'url',
      url,
      entry,
      gain,
      loop: Boolean(entry.loop ?? defaultLoop),
      spriteStart: Math.max(0, entry.start),
      spriteDuration: Math.max(0.01, entry.duration)
    }
  }

  if (isFileEntry(entry)) {
    if (layer === 'custom_idb') {
      const safePath = normalizeRelPath(entry.file)
      const fileKey = safePath ? `${IDB_FILE_PREFIX}${safePath}` : entry.file
      if (!customFileKeys.has(fileKey)) return null
      return {
        layer,
        resolvedId: eventId,
        cacheKey: `idb:${fileKey}:v${customVersion}`,
        kind: 'idb_key',
        idbKey: fileKey,
        entry,
        gain,
        loop: Boolean(entry.loop ?? defaultLoop),
        loopStart: entry.loopStart,
        loopEnd: entry.loopEnd
      }
    }
    if (!baseUrl) return null
    const url = buildAssetUrl(baseUrl, entry.file, version)
    if (!url) return null
    return {
      layer,
      resolvedId: eventId,
      cacheKey: `${layer}:${url}`,
      kind: 'url',
      url,
      entry,
      gain,
      loop: Boolean(entry.loop ?? defaultLoop),
      loopStart: entry.loopStart,
      loopEnd: entry.loopEnd
    }
  }

  return null
}

function resolveInLayer(
  layer: 'custom_idb' | 'pack' | 'builtin',
  candidateId: string
): ResolvedSource | null {
  if (layer === 'custom_idb') {
    if (customClipKeys.has(candidateId)) {
      const spec = EVENT_SPEC_MAP.get(candidateId) ?? EVENT_SPEC_MAP.get(candidateId.replace(/_(m|f)$/, ''))
      return {
        layer: 'custom_idb',
        resolvedId: candidateId,
        cacheKey: `idb:${candidateId}:v${customVersion}`,
        kind: 'idb_key',
        idbKey: candidateId,
        gain: 1,
        loop: Boolean(spec?.loop ?? false)
      }
    }
    return resolveFromManifest('custom_idb', customManifest, candidateId, null, null)
  }

  if (layer === 'pack') {
    if (!packInstalled || !packBaseUrl || !packManifest) return null
    return resolveFromManifest('pack', packManifest, candidateId, packBaseUrl, packVersion)
  }

  if (builtinLoaded && builtinManifest) {
    const hit = resolveFromManifest('builtin', builtinManifest, candidateId, BUILTIN_AUDIO_BASE, null)
    if (hit) return hit
  }
  const legacyRel = LEGACY_BUILTIN_SFX_FALLBACK[candidateId]
  if (legacyRel) {
    const url = buildAssetUrl('./assets', legacyRel, null)
    if (url) {
      return {
        layer: 'builtin',
        resolvedId: candidateId,
        cacheKey: `builtin:${url}`,
        kind: 'url',
        url,
        gain: 0.42,
        loop: false
      }
    }
  }
  return null
}

function resolveEvent(eventId: string, explicitGender?: VoiceGender): ResolvedSource | null {
  if (!eventId) return null
  const gender = getEffectiveGender(explicitGender)
  const layers: readonly ('custom_idb' | 'pack' | 'builtin')[] = ['custom_idb', 'pack', 'builtin']

  const primaryCandidates = gender ? [`${eventId}_${gender}`, eventId] : [eventId]
  for (const layer of layers) {
    for (const candidate of primaryCandidates) {
      const hit = resolveInLayer(layer, candidate)
      if (hit) return hit
    }
  }

  // 自动性别模式下，若资源包仅提供 _m / _f 变体而无中性文件，仍可平滑播放
  if (!gender) {
    const fallbackCandidates = [`${eventId}_m`, `${eventId}_f`]
    for (const layer of layers) {
      for (const candidate of fallbackCandidates) {
        const hit = resolveInLayer(layer, candidate)
        if (hit) return hit
      }
    }
  }

  return null
}

async function decodeSourceBuffer(resolved: ResolvedSource): Promise<AudioBuffer | null> {
  const cached = getCachedBuffer(resolved.cacheKey)
  if (cached) return cached

  const existing = inflightDecodes.get(resolved.cacheKey)
  if (existing) return existing

  const ctx = ensureContext()
  if (!ctx) return null

  const promise = (async (): Promise<AudioBuffer | null> => {
    try {
      let rawBuffer: ArrayBuffer | null = null
      if (resolved.kind === 'idb_key' && resolved.idbKey) {
        const rec = await idbGetRecord(resolved.idbKey)
        if (!rec || isManifestRecord(rec)) return null
        if (rec.data instanceof ArrayBuffer) {
          rawBuffer = rec.data.slice(0)
        } else if (rec.blob && typeof rec.blob.arrayBuffer === 'function') {
          rawBuffer = await rec.blob.arrayBuffer()
        } else if (rec.data && ArrayBuffer.isView(rec.data)) {
          const view = rec.data
          const copied = new Uint8Array(view.byteLength)
          copied.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
          rawBuffer = copied.buffer
        }
      } else if (resolved.kind === 'url' && resolved.url && typeof fetch === 'function') {
        const resp = await fetch(resolved.url, { cache: 'default' })
        if (!resp.ok) return null
        rawBuffer = await resp.arrayBuffer()
      }
      if (!rawBuffer || rawBuffer.byteLength === 0) return null
      const decoded = await ctx.decodeAudioData(rawBuffer.slice(0))
      cacheDecodedBuffer(resolved.cacheKey, decoded)
      return decoded
    } catch {
      return null
    } finally {
      inflightDecodes.delete(resolved.cacheKey)
    }
  })()

  inflightDecodes.set(resolved.cacheKey, promise)
  return promise
}

function safeStopSource(src: AudioBufferSourceNode | null): void {
  if (!src) return
  activeSources.delete(src)
  try {
    src.onended = null
    src.stop()
  } catch {
    /* ignore already stopped */
  }
  try {
    src.disconnect()
  } catch {
    /* ignore */
  }
}

function startBufferNode(
  ctx: AudioContext,
  buffer: AudioBuffer,
  resolved: ResolvedSource,
  destination: AudioNode,
  gainMultiplier: number,
  loopOverride?: boolean
): { source: AudioBufferSourceNode; gainNode: GainNode } | null {
  if (buffer.duration <= 0) return null
  const source = ctx.createBufferSource()
  source.buffer = buffer
  const gainNode = ctx.createGain()
  const peak = Math.max(0, Math.min(2, resolved.gain * gainMultiplier))
  gainNode.gain.setValueAtTime(peak, ctx.currentTime)
  source.connect(gainNode)
  gainNode.connect(destination)
  activeSources.add(source)

  const shouldLoop = loopOverride ?? resolved.loop
  if (resolved.spriteStart !== undefined && resolved.spriteDuration !== undefined) {
    const start = Math.max(0, Math.min(Math.max(0, buffer.duration - 0.01), resolved.spriteStart))
    const maxDur = Math.max(0.01, buffer.duration - start)
    const dur = Math.min(maxDur, resolved.spriteDuration)
    if (shouldLoop) {
      source.loop = true
      source.loopStart = start
      source.loopEnd = start + dur
      source.start(ctx.currentTime, start)
    } else {
      source.start(ctx.currentTime, start, dur)
    }
  } else {
    if (shouldLoop) {
      source.loop = true
      if (typeof resolved.loopStart === 'number' && resolved.loopStart >= 0 && resolved.loopStart < buffer.duration) {
        source.loopStart = resolved.loopStart
      }
      if (
        typeof resolved.loopEnd === 'number' &&
        resolved.loopEnd > (source.loopStart || 0) &&
        resolved.loopEnd <= buffer.duration
      ) {
        source.loopEnd = resolved.loopEnd
      }
    }
    source.start(ctx.currentTime)
  }

  return { source, gainNode }
}

function clearChainTimers(minPriority?: AudioPriority, excludeToken?: object): void {
  for (const entry of Array.from(activeChainTimers)) {
    if (excludeToken && entry.token === excludeToken) continue
    if (minPriority === undefined || entry.priority >= minPriority) {
      clearTimeout(entry.timerId)
      activeChainTimers.delete(entry)
    }
  }
}

function stopActiveVoiceOnly(): void {
  const prev = activeVoice
  activeVoice = null
  if (!prev) return
  safeStopSource(prev.source)
  if (prev.gainNode) {
    try {
      prev.gainNode.disconnect()
    } catch {
      /* ignore */
    }
  }
  prev.releaseDuck()
}

function stopBgmNode(fadeMs: number): void {
  if (activeBgmFadeTimer !== null) {
    clearTimeout(activeBgmFadeTimer)
    activeBgmFadeTimer = null
  }
  const src = activeBgmSource
  const g = activeBgmGain
  activeBgmSource = null
  activeBgmGain = null
  activeBgmId = null
  if (!src) return

  if (!audioCtx || !g || fadeMs <= 0 || muted || stealth) {
    safeStopSource(src)
    if (g) {
      try {
        g.disconnect()
      } catch {
        /* ignore */
      }
    }
    return
  }

  const now = audioCtx.currentTime
  const fadeSec = fadeMs / 1000
  try {
    g.gain.cancelScheduledValues(now)
    g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now)
    g.gain.linearRampToValueAtTime(0.0001, now + fadeSec)
  } catch {
    safeStopSource(src)
    return
  }
  activeBgmFadeTimer = window.setTimeout(() => {
    activeBgmFadeTimer = null
    safeStopSource(src)
    try {
      g.disconnect()
    } catch {
      /* ignore */
    }
  }, fadeMs + 35)
}

function maybeResumeBgm(): void {
  if (muted || stealth || paused || !prefs.bgmEnabled || prefs.bgmVolume <= 0) return
  if (!currentBgmId) return
  if (activeBgmId === currentBgmId && activeBgmSource) return
  if (!audioCtx || audioCtx.state !== 'running') return
  startBgmInternal(currentBgmId, { fadeMs: DEFAULT_BGM_FADE_MS, restart: false })
}

function startBgmInternal(bgmId: string, opts?: { fadeMs?: number; restart?: boolean }): void {
  const fadeMs = Math.max(0, opts?.fadeMs ?? DEFAULT_BGM_FADE_MS)
  currentBgmId = bgmId
  emitChange()

  if (muted || stealth || paused || !prefs.bgmEnabled || prefs.bgmVolume <= 0) {
    stopBgmNode(0)
    return
  }

  if (activeBgmId === bgmId && activeBgmSource && !opts?.restart) {
    return
  }

  const resolved = resolveEvent(bgmId)
  if (!resolved) {
    stopBgmNode(fadeMs)
    return
  }

  const ctx = ensureContext()
  if (!ctx || !bgmBus) return
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => { /* ignore autoplay restriction */ })
    return
  }

  const myEpoch = ++bgmEpoch
  const mySourceRev = sourceRevision

  const playWithBuffer = (buffer: AudioBuffer) => {
    if (
      myEpoch !== bgmEpoch ||
      mySourceRev !== sourceRevision ||
      muted ||
      stealth ||
      paused ||
      !prefs.bgmEnabled ||
      prefs.bgmVolume <= 0 ||
      currentBgmId !== bgmId ||
      !audioCtx ||
      !bgmBus
    ) {
      return
    }
    if (audioCtx.state !== 'running') return

    stopBgmNode(fadeMs)
    const started = startBufferNode(audioCtx, buffer, resolved, bgmBus, 1, true)
    if (!started) return
    const { source, gainNode } = started
    const targetGain = Math.max(0.0001, Math.min(2, resolved.gain))
    const now = audioCtx.currentTime
    if (fadeMs > 0) {
      gainNode.gain.setValueAtTime(0.0001, now)
      gainNode.gain.linearRampToValueAtTime(targetGain, now + fadeMs / 1000)
    } else {
      gainNode.gain.setValueAtTime(targetGain, now)
    }

    activeBgmId = bgmId
    activeBgmSource = source
    activeBgmGain = gainNode
    source.onended = () => {
      activeSources.delete(source)
      if (activeBgmSource === source) {
        activeBgmSource = null
        activeBgmGain = null
        activeBgmId = null
      }
      try {
        gainNode.disconnect()
      } catch {
        /* ignore */
      }
    }
    emitChange()
  }

  const cached = getCachedBuffer(resolved.cacheKey)
  if (cached) {
    playWithBuffer(cached)
    return
  }

  void decodeSourceBuffer(resolved).then((buf) => {
    if (buf) playWithBuffer(buf)
  })
}

function drainQueuedVoice(): void {
  if (!queuedVoice) return
  if (muted || stealth || paused) {
    queuedVoice = null
    return
  }
  const next = queuedVoice
  queuedVoice = null
  if (next.epoch !== voiceEpoch) return
  beginVoicePlayback(next.eventId, next.opts, next.priority, next.channel)
}

function beginVoicePlayback(
  eventId: string,
  opts: PlayVoiceOptions,
  priority: AudioPriority,
  channel: 'voice' | 'chatVoice'
): boolean {
  const resolved = resolveEvent(eventId, opts.gender)
  if (!resolved) return false

  const ctx = ensureContext()
  const bus = channel === 'chatVoice' ? chatVoiceBus : voiceBus
  if (!ctx || !bus) return false
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => { /* ignore autoplay restriction */ })
  }

  const token = nextVoiceToken++
  const capturedEpoch = voiceEpoch
  const releaseDuck = acquireDuck()
  activeVoice = {
    token,
    priority,
    channel,
    source: null,
    gainNode: null,
    releaseDuck
  }

  const gainMult = typeof opts.gain === 'number' && Number.isFinite(opts.gain) ? Math.max(0, opts.gain) : 1

  const launch = (buffer: AudioBuffer) => {
    if (
      !activeVoice ||
      activeVoice.token !== token ||
      capturedEpoch !== voiceEpoch ||
      muted ||
      stealth ||
      paused ||
      !audioCtx
    ) {
      if (activeVoice?.token === token) {
        stopActiveVoiceOnly()
      } else {
        releaseDuck()
      }
      return
    }

    if (opts.isMuted?.() || opts.isStealth?.()) {
      stopActiveVoiceOnly()
      drainQueuedVoice()
      return
    }

    const started = startBufferNode(audioCtx, buffer, resolved, bus, gainMult, false)
    if (!started) {
      stopActiveVoiceOnly()
      drainQueuedVoice()
      return
    }
    const { source, gainNode } = started
    activeVoice.source = source
    activeVoice.gainNode = gainNode

    source.onended = () => {
      activeSources.delete(source)
      try {
        gainNode.disconnect()
      } catch {
        /* ignore */
      }
      if (activeVoice?.token === token) {
        activeVoice = null
        releaseDuck()
        drainQueuedVoice()
      } else {
        releaseDuck()
      }
    }
  }

  const cached = getCachedBuffer(resolved.cacheKey)
  if (cached) {
    launch(cached)
    return true
  }

  void decodeSourceBuffer(resolved).then((buf) => {
    if (!buf) {
      if (activeVoice?.token === token) {
        stopActiveVoiceOnly()
        drainQueuedVoice()
      } else {
        releaseDuck()
      }
      return
    }
    launch(buf)
  })

  return true
}

function invokeSynthFallback(name: string, gainScale?: number): void {
  const ctx = ensureContext()
  if (!ctx || !sfxBus) return
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => { /* ignore autoplay restriction */ })
  }
  const sfxSynth = (window as unknown as { GameSfxSynth?: GameSfxSynthGlobal }).GameSfxSynth
  const fn = sfxSynth?.playSynth ?? gameAudioInternal.__synthFallback
  if (typeof fn === 'function') {
    try {
      fn(name, ctx, sfxBus, gainScale)
    } catch {
      /* ignore synth error */
    }
  }
}

function scheduleTone(
  ctx: AudioContext,
  dest: AudioNode,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
  wave: OscillatorType = 'sine'
): void {
  const now = ctx.currentTime + startOffsetSec
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = wave
  osc.frequency.setValueAtTime(freq, now)
  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec)
  osc.connect(gain)
  gain.connect(dest)
  osc.start(now)
  osc.stop(now + durationSec + 0.02)
}

function stopAllInternal(): void {
  voiceEpoch += 1
  bgmEpoch += 1
  sfxEpoch += 1
  clearChainTimers()
  queuedVoice = null
  if (duckRestoreTimer !== null) {
    clearTimeout(duckRestoreTimer)
    duckRestoreTimer = null
  }
  if (activeBgmFadeTimer !== null) {
    clearTimeout(activeBgmFadeTimer)
    activeBgmFadeTimer = null
  }
  for (const src of Array.from(activeSources)) {
    safeStopSource(src)
  }
  activeSources.clear()
  if (activeBgmGain) {
    try {
      activeBgmGain.disconnect()
    } catch {
      /* ignore */
    }
    activeBgmGain = null
  }
  activeBgmSource = null
  activeBgmId = null
  if (activeVoice) {
    activeVoice.releaseDuck()
    activeVoice = null
  }
  activeDuckCount = 0
  if (audioCtx && bgmDuckGain) {
    bgmDuckGain.gain.cancelScheduledValues(audioCtx.currentTime)
    bgmDuckGain.gain.setValueAtTime(1, audioCtx.currentTime)
  }
}

async function fetchManifest(url: string): Promise<AudioManifest | null> {
  if (typeof fetch !== 'function') return null
  try {
    const resp = await fetch(url, { cache: 'no-cache' })
    if (!resp.ok) return null
    const contentType = (resp.headers.get('content-type') || '').toLowerCase()
    if (contentType.includes('text/html')) return null
    const json: unknown = await resp.json()
    return isValidManifest(json) ? json : null
  } catch {
    return null
  }
}

async function refreshCustomLayer(): Promise<void> {
  if (isAudioWindowInvite()) {
    customClipKeys = new Set()
    customFileKeys = new Set()
    customSpriteKeys = new Set()
    customManifest = createEmptyManifest()
    return
  }
  const keys = await idbGetAllKeys()
  const nextClips = new Set<string>()
  const nextFiles = new Set<string>()
  const nextSprites = new Set<string>()
  let nextManifest = createEmptyManifest()

  for (const k of keys) {
    if (k === IDB_MANIFEST_KEY) continue
    if (k.startsWith(IDB_SPRITE_PREFIX)) {
      nextSprites.add(k)
    } else if (k.startsWith(IDB_FILE_PREFIX)) {
      nextFiles.add(k)
    } else {
      nextClips.add(k)
    }
  }

  if (keys.includes(IDB_MANIFEST_KEY)) {
    const rec = await idbGetRecord(IDB_MANIFEST_KEY)
    if (rec && isManifestRecord(rec)) {
      nextManifest = rec.manifest
    }
  }

  customClipKeys = nextClips
  customFileKeys = nextFiles
  customSpriteKeys = nextSprites
  customManifest = nextManifest
  customVersion += 1
}

function getCustomEventIdList(): string[] {
  const ids = new Set<string>()
  for (const k of customClipKeys) {
    if (isDirectCustomClipKey(k)) ids.add(k)
  }
  if (customManifest?.events) {
    for (const id of Object.keys(customManifest.events)) {
      ids.add(id)
    }
  }
  return Array.from(ids).sort()
}

function getCustomCount(): number {
  return getCustomEventIdList().length
}

function getActiveSourceHint(): AudioSourceLayer {
  if (getCustomCount() > 0) return 'custom_idb'
  if (packInstalled && packManifest && Object.keys(packManifest.events).length > 0) return 'pack'
  if (builtinLoaded && builtinManifest && Object.keys(builtinManifest.events).length > 0) return 'builtin'
  return 'synth'
}

export function hasAudioSource(): boolean {
  return (
    getCustomCount() > 0 ||
    (packInstalled && Boolean(packManifest) && Object.keys(packManifest?.events ?? {}).length > 0) ||
    (builtinLoaded && Boolean(builtinManifest) && Object.keys(builtinManifest?.events ?? {}).length > 0)
  )
}

function stripCommonTopFolder(entries: ZipEntry[]): ZipEntry[] {
  if (entries.length === 0) return entries
  const firstParts = entries.map((e) => e.path.split('/'))
  if (firstParts.some((parts) => parts.length < 2)) return entries
  const top = firstParts[0][0]
  if (firstParts.every((parts) => parts[0] === top)) {
    return entries.map((e) => ({
      path: e.path.slice(top.length + 1),
      data: e.data
    }))
  }
  return entries
}

async function importZipEntries(
  zipBuffer: ArrayBuffer,
  result: CustomImportResult,
  records: IdbStoredRecord[],
  deleteKeys: string[],
  mergedManifest: AudioManifest
): Promise<{ touchedManifest: boolean }> {
  const parsedZip = readZipStoredEntries(zipBuffer)
  result.errors.push(...parsedZip.errors)
  result.skipped.push(...parsedZip.skipped)
  if (parsedZip.entries.length === 0) {
    return { touchedManifest: false }
  }

  const normalizedEntries = stripCommonTopFolder(parsedZip.entries)
  const byPath = new Map<string, ZipEntry>()
  for (const entry of normalizedEntries) {
    byPath.set(entry.path, entry)
  }

  const manifestEntry = byPath.get(AUDIO_MANIFEST_FILE)
  const now = Date.now()

  if (manifestEntry) {
    let parsedManifest: unknown
    try {
      const text = new TextDecoder('utf-8').decode(new Uint8Array(manifestEntry.data))
      parsedManifest = JSON.parse(text)
    } catch {
      result.errors.push('ZIP 内 audio_manifest.json 解析失败')
      return { touchedManifest: false }
    }
    if (!isValidManifest(parsedManifest)) {
      result.errors.push('ZIP 内 audio_manifest.json 格式无效（需 schemaVersion: 1 与 events）')
      return { touchedManifest: false }
    }

    const storedSprites = new Set<string>()
    const storedFiles = new Set<string>()

    if (parsedManifest.sprites && typeof parsedManifest.sprites === 'object') {
      mergedManifest.sprites = mergedManifest.sprites ?? {}
      for (const [spriteKey, spriteRelRaw] of Object.entries(parsedManifest.sprites)) {
        const safePath = normalizeRelPath(spriteRelRaw)
        const fileEntry = safePath ? byPath.get(safePath) : undefined
        if (!safePath || !fileEntry) {
          result.skipped.push(String(spriteRelRaw))
          continue
        }
        const ext = getFileExtension(safePath)
        const idbKey = `${IDB_SPRITE_PREFIX}${spriteKey}`
        records.push({
          eventId: idbKey,
          data: fileEntry.data,
          mime: MIME_BY_EXT[ext] || 'application/octet-stream',
          updatedAt: now
        })
        mergedManifest.sprites[spriteKey] = safePath
        storedSprites.add(spriteKey)
      }
    }

    for (const [eventId, rawEntry] of Object.entries(parsedManifest.events)) {
      if (!SAFE_EVENT_ID_RE.test(eventId)) {
        result.skipped.push(eventId)
        continue
      }
      if (isSpriteEntry(rawEntry)) {
        if (!storedSprites.has(rawEntry.sprite) && !mergedManifest.sprites?.[rawEntry.sprite]) {
          result.skipped.push(eventId)
          continue
        }
        mergedManifest.events[eventId] = { ...rawEntry }
        // 若此前存在同名直传文件覆盖，移除旧直传键使新 ZIP 生效
        deleteKeys.push(eventId)
        result.imported += 1
        continue
      }
      if (isFileEntry(rawEntry)) {
        const safePath = normalizeRelPath(rawEntry.file)
        const fileEntry = safePath ? byPath.get(safePath) : undefined
        if (!safePath || !fileEntry) {
          result.skipped.push(eventId)
          continue
        }
        const idbKey = `${IDB_FILE_PREFIX}${safePath}`
        if (!storedFiles.has(idbKey)) {
          const ext = getFileExtension(safePath)
          records.push({
            eventId: idbKey,
            data: fileEntry.data,
            mime: MIME_BY_EXT[ext] || 'application/octet-stream',
            updatedAt: now
          })
          storedFiles.add(idbKey)
        }
        mergedManifest.events[eventId] = { ...rawEntry, file: safePath }
        deleteKeys.push(eventId)
        result.imported += 1
      }
    }
    return { touchedManifest: true }
  }

  // 无 manifest 的纯音频 ZIP：按文件名映射 eventId
  for (const entry of normalizedEntries) {
    const ext = getFileExtension(entry.path)
    if (!AUDIO_EXTENSIONS.has(ext)) {
      result.skipped.push(entry.path)
      continue
    }
    const eventId = deriveEventIdFromFilename(entry.path)
    if (!eventId) {
      result.skipped.push(entry.path)
      continue
    }
    records.push({
      eventId,
      data: entry.data,
      mime: MIME_BY_EXT[ext] || 'application/octet-stream',
      updatedAt: now
    })
    result.imported += 1
  }
  return { touchedManifest: false }
}

const gameAudioInternal: GameAudioInternal = {
  unlock(): void {
    const ctx = ensureContext()
    if (!ctx) return
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          maybeResumeBgm()
          emitChange()
        })
        .catch(() => { /* ignore autoplay restriction */ })
    } else {
      maybeResumeBgm()
    }
    emitChange()
  },

  isMuted(): boolean {
    return muted
  },

  setMuted(nextMuted: boolean): void {
    const target = Boolean(nextMuted)
    muted = target
    try {
      window.localStorage?.setItem(MUTED_STORAGE_KEY, target ? '1' : '0')
    } catch {
      /* ignore storage errors */
    }
    if (target) {
      applyGainGraph(true)
      stopAllInternal()
    } else {
      applyGainGraph(true)
      maybeResumeBgm()
    }
    emitChange()
  },

  isStealth(): boolean {
    return stealth
  },

  setStealth(nextStealth: boolean): void {
    const target = Boolean(nextStealth)
    stealth = target
    if (target) {
      applyGainGraph(true)
      stopAllInternal()
    } else {
      applyGainGraph(true)
      maybeResumeBgm()
    }
    emitChange()
  },

  isPaused(): boolean {
    return paused
  },

  setPaused(nextPaused: boolean): void {
    const target = Boolean(nextPaused)
    if (paused === target) return
    paused = target
    if (target) {
      voiceEpoch += 1
      bgmEpoch += 1
      sfxEpoch += 1
      clearChainTimers()
      queuedVoice = null
      stopActiveVoiceOnly()
      stopBgmNode(0)
    } else {
      maybeResumeBgm()
    }
    emitChange()
  },

  stopAll(): void {
    stopAllInternal()
    emitChange()
  },

  setBgm(bgmId: string | null, opts?: { fadeMs?: number; restart?: boolean }): void {
    if (!bgmId) {
      gameAudioInternal.stopBgm(opts)
      return
    }
    startBgmInternal(bgmId, opts)
  },

  stopBgm(opts?: { fadeMs?: number }): void {
    currentBgmId = null
    bgmEpoch += 1
    stopBgmNode(Math.max(0, opts?.fadeMs ?? DEFAULT_BGM_FADE_MS))
    emitChange()
  },

  hasEvent(eventId: string, gender?: VoiceGender): boolean {
    return Boolean(resolveEvent(eventId, gender))
  },

  playSfx(
    name: string,
    opts?: { gain?: number; isMuted?: () => boolean; isStealth?: () => boolean }
  ): void {
    if (!name) return
    if (muted || stealth || paused) return
    if (opts?.isMuted?.() || opts?.isStealth?.()) return
    if (!prefs.sfxEnabled || prefs.sfxVolume <= 0) return

    const gainScale =
      typeof opts?.gain === 'number' && Number.isFinite(opts.gain) ? Math.max(0, opts.gain) : 1
    const resolved = resolveEvent(name)
    if (!resolved) {
      invokeSynthFallback(name, gainScale)
      return
    }

    const ctx = ensureContext()
    if (!ctx || !sfxBus) return
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => { /* ignore autoplay restriction */ })
    }

    const spec = EVENT_SPEC_MAP.get(name)
    const shouldDuck = spec?.priority === 0

    const playDecoded = (buffer: AudioBuffer) => {
      if (muted || stealth || paused || !audioCtx || !sfxBus) return
      if (opts?.isMuted?.() || opts?.isStealth?.()) return
      const releaseDuck = shouldDuck ? acquireDuck() : null
      const started = startBufferNode(audioCtx, buffer, resolved, sfxBus, gainScale, false)
      if (!started) {
        releaseDuck?.()
        return
      }
      const { source, gainNode } = started
      source.onended = () => {
        activeSources.delete(source)
        try {
          gainNode.disconnect()
        } catch {
          /* ignore */
        }
        releaseDuck?.()
      }
    }

    const cached = getCachedBuffer(resolved.cacheKey)
    if (cached) {
      playDecoded(cached)
      return
    }

    // 棋子高频短音效首帧先走合成避免延迟，同时后台解码供后续使用
    if (name === 'chessMove' || name === 'chessCapture') {
      invokeSynthFallback(name, gainScale)
      void decodeSourceBuffer(resolved)
      return
    }

    const capturedEpoch = sfxEpoch
    void decodeSourceBuffer(resolved).then((buf) => {
      if (capturedEpoch !== sfxEpoch || muted || stealth || paused) return
      if (opts?.isMuted?.() || opts?.isStealth?.()) return
      if (buf) {
        playDecoded(buf)
      } else {
        invokeSynthFallback(name, gainScale)
      }
    })
  },

  playVoice(eventId: string, opts: PlayVoiceOptions = {}): boolean {
    return playVoiceInternal(eventId, opts, undefined)
  },

  playVoiceChain(
    items: VoiceChainItem[],
    opts?: {
      channel?: 'voice' | 'chatVoice'
      isMuted?: () => boolean
      isStealth?: () => boolean
    }
  ): void {
    if (!Array.isArray(items) || items.length === 0) return
    if (muted || stealth || paused) return
    if (opts?.isMuted?.() || opts?.isStealth?.()) return

    const channel: 'voice' | 'chatVoice' = opts?.channel ?? 'voice'
    if (channel === 'chatVoice' && (!prefs.chatVoiceEnabled || prefs.chatVoiceVolume <= 0)) return
    if (channel === 'voice' && (!prefs.voiceEnabled || prefs.voiceVolume <= 0)) return

    let chainPriority: AudioPriority = 2
    for (const item of items) {
      const p = item.priority ?? EVENT_SPEC_MAP.get(item.eventId)?.priority ?? 1
      if (p < chainPriority) chainPriority = p
    }

    const chainToken = {}
    clearChainTimers(chainPriority, chainToken)
    if (chainPriority === 0) {
      voiceEpoch += 1
      queuedVoice = null
      stopActiveVoiceOnly()
    }
    const capturedEpoch = voiceEpoch

    for (const item of items) {
      if (!item || !item.eventId) continue
      const delay = Math.max(0, item.delayMs ?? 0)
      const itemPriority = item.priority ?? EVENT_SPEC_MAP.get(item.eventId)?.priority ?? 1
      const playOpts: PlayVoiceOptions = {
        channel,
        priority: itemPriority,
        gender: item.gender,
        gain: item.gain,
        isMuted: opts?.isMuted,
        isStealth: opts?.isStealth
      }
      if (delay === 0) {
        playVoiceInternal(item.eventId, playOpts, chainToken)
      } else {
        const entry: ChainTimerEntry = {
          priority: chainPriority,
          timerId: 0,
          token: chainToken
        }
        entry.timerId = window.setTimeout(() => {
          activeChainTimers.delete(entry)
          if (capturedEpoch !== voiceEpoch || muted || stealth || paused) return
          if (opts?.isMuted?.() || opts?.isStealth?.()) return
          playVoiceInternal(item.eventId, playOpts, chainToken)
        }, delay)
        activeChainTimers.add(entry)
      }
    }
  },

  stopVoice(): void {
    voiceEpoch += 1
    queuedVoice = null
    clearChainTimers()
    stopActiveVoiceOnly()
  },

  playChatVoice(
    quickId: string,
    opts?: { isSelf?: boolean; gender?: VoiceGender; gain?: number }
  ): boolean {
    const eventId = normalizeChatEventId(quickId)
    if (!eventId) return false
    // 静音/老板键/关闭聊天语音/关闭自己发声时返回 true，避免调用方回退播放提示音
    if (muted || stealth || paused) return true
    if (!prefs.chatVoiceEnabled || prefs.chatVoiceVolume <= 0) return true
    if (opts?.isSelf && !prefs.selfChatVoice) return true
    if (!resolveEvent(eventId, opts?.gender)) return false
    return gameAudioInternal.playVoice(eventId, {
      channel: 'chatVoice',
      priority: 2,
      gender: opts?.gender,
      gain: opts?.gain
    })
  },

  playUiTone(kind: UiToneKind, mutedOverride?: boolean): void {
    const silenced = mutedOverride !== undefined ? mutedOverride : muted
    if (silenced || stealth) return
    try {
      const ctx = ensureContext()
      if (!ctx || !masterGain || !sfxBus) return
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => { /* ignore */ })
      }
      const dest = kind === 'inviteReceived' || kind === 'inviteAccepted' ? masterGain : sfxBus
      switch (kind) {
        case 'inviteReceived':
          scheduleTone(ctx, dest, 587.33, 0, 0.17, 0.11, 'sine')
          scheduleTone(ctx, dest, 1174.66, 0, 0.12, 0.022, 'triangle')
          scheduleTone(ctx, dest, 880, 0.13, 0.23, 0.1, 'sine')
          scheduleTone(ctx, dest, 1760, 0.13, 0.16, 0.018, 'triangle')
          break
        case 'inviteAccepted':
          scheduleTone(ctx, dest, 523.25, 0, 0.14, 0.095, 'triangle')
          scheduleTone(ctx, dest, 659.25, 0.09, 0.16, 0.095, 'triangle')
          scheduleTone(ctx, dest, 783.99, 0.18, 0.2, 0.11, 'sine')
          break
        case 'chatPop':
          scheduleTone(ctx, dest, 783.99, 0, 0.085, 0.055, 'sine')
          break
        case 'taunt':
          scheduleTone(ctx, dest, 659.25, 0, 0.09, 0.065, 'triangle')
          scheduleTone(ctx, dest, 987.77, 0.07, 0.13, 0.06, 'sine')
          break
      }
    } catch {
      /* ignore audio errors */
    }
  },

  preload(ids?: string[]): void {
    if (isAudioWindowInvite()) return
    const list = Array.isArray(ids) && ids.length > 0 ? ids : ['chessMove', 'chessCapture', 'chessCheck']
    for (const id of list) {
      const resolved = resolveEvent(id)
      if (resolved) {
        void decodeSourceBuffer(resolved)
      }
    }
  },

  getPrefs(): AudioPrefs {
    return { ...prefs }
  },

  updatePrefs(patch: Partial<AudioPrefs>): AudioPrefs {
    prefs = sanitizePrefs(prefs, patch)
    try {
      window.localStorage?.setItem(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(prefs))
    } catch {
      /* ignore storage errors */
    }
    applyGainGraph(false)
    if (!prefs.bgmEnabled || prefs.bgmVolume <= 0) {
      stopBgmNode(120)
    } else if (currentBgmId && !muted && !stealth && !paused) {
      maybeResumeBgm()
    }
    emitChange()
    return { ...prefs }
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },

  getStatus(): AudioStatusSummary {
    const packEventCount = packInstalled && packManifest ? Object.keys(packManifest.events).length : 0
    const builtinEventCount = builtinLoaded && builtinManifest ? Object.keys(builtinManifest.events).length : 0
    return {
      unlocked: audioCtx?.state === 'running',
      muted,
      stealth,
      paused,
      currentBgmId,
      packInstalled,
      packVersion,
      packEventCount,
      builtinLoaded,
      builtinEventCount,
      customCount: getCustomCount(),
      activeSourceHint: getActiveSourceHint()
    }
  },

  async refreshSources(): Promise<void> {
    if (isAudioWindowInvite()) return

    const packBasePromise = getInstalledAudioPackBase()
    const builtinPromise = fetchManifest(`${BUILTIN_AUDIO_BASE}/${AUDIO_MANIFEST_FILE}`)
    const customPromise = refreshCustomLayer()

    const [packBase, nextBuiltin] = await Promise.all([packBasePromise, builtinPromise, customPromise])

    let nextPackManifest: AudioManifest | null = null
    let nextPackInstalled = false
    let nextPackBaseUrl: string | null = null
    let nextPackVersion: string | null = null

    if (packBase) {
      const url = buildAssetUrl(packBase.baseUrl, AUDIO_MANIFEST_FILE, packBase.version)
      if (url) {
        const fetched = await fetchManifest(url)
        if (fetched) {
          nextPackManifest = fetched
          nextPackInstalled = true
          nextPackBaseUrl = packBase.baseUrl
          nextPackVersion = packBase.version
        }
      }
    }

    packInstalled = nextPackInstalled
    packBaseUrl = nextPackBaseUrl
    packVersion = nextPackVersion
    packManifest = nextPackManifest

    builtinLoaded = Boolean(nextBuiltin)
    builtinManifest = nextBuiltin

    sourceRevision += 1
    decodedCache.clear()
    inflightDecodes.clear()

    if (currentBgmId && !muted && !stealth && !paused) {
      maybeResumeBgm()
    }
    emitChange()
  },

  async importCustomFiles(files: FileList | File[]): Promise<CustomImportResult> {
    const result: CustomImportResult = { imported: 0, skipped: [], errors: [] }
    if (isAudioWindowInvite()) {
      result.errors.push('当前窗口不支持导入自定义音频')
      return result
    }
    const list = Array.from(files || [])
    if (list.length === 0) return result

    const records: IdbStoredRecord[] = []
    const deleteKeys: string[] = []
    const mergedManifest: AudioManifest = {
      schemaVersion: 1,
      sprites: { ...(customManifest.sprites ?? {}) },
      events: { ...(customManifest.events ?? {}) }
    }
    let touchedManifest = false
    const now = Date.now()

    for (const file of list) {
      try {
        const ext = getFileExtension(file.name)
        if (ext === '.zip') {
          if (file.size > MAX_ZIP_FILE_BYTES) {
            result.skipped.push(file.name)
            result.errors.push(`ZIP 文件超过 180MB 上限：${file.name}`)
            continue
          }
          const zipBuffer = await file.arrayBuffer()
          const zipOutcome = await importZipEntries(zipBuffer, result, records, deleteKeys, mergedManifest)
          if (zipOutcome.touchedManifest) touchedManifest = true
          continue
        }

        if (!AUDIO_EXTENSIONS.has(ext)) {
          result.skipped.push(file.name)
          continue
        }
        if (file.size > MAX_AUDIO_FILE_BYTES) {
          result.skipped.push(file.name)
          result.errors.push(`文件超过 30MB 上限：${file.name}`)
          continue
        }
        const eventId = deriveEventIdFromFilename(file.name)
        if (!eventId) {
          result.skipped.push(file.name)
          result.errors.push(`无法识别事件名：${file.name}`)
          continue
        }
        const buf = await file.arrayBuffer()
        records.push({
          eventId,
          data: buf,
          mime: file.type || MIME_BY_EXT[ext] || 'application/octet-stream',
          updatedAt: now
        })
        result.imported += 1
      } catch (err) {
        result.skipped.push(file.name)
        result.errors.push(err instanceof Error ? `${file.name}: ${err.message}` : `读取失败：${file.name}`)
      }
    }

    if (touchedManifest) {
      records.push({
        eventId: IDB_MANIFEST_KEY,
        kind: 'manifest',
        manifest: mergedManifest,
        updatedAt: now
      })
    }

    if (records.length > 0 || deleteKeys.length > 0) {
      try {
        await idbPutRecords(records, deleteKeys)
      } catch (err) {
        result.imported = 0
        result.errors.push(err instanceof Error ? err.message : '写入 IndexedDB 失败')
        return result
      }
      await refreshCustomLayer()
      sourceRevision += 1
      decodedCache.clear()
      inflightDecodes.clear()
      if (currentBgmId && !muted && !stealth && !paused) {
        maybeResumeBgm()
      }
      emitChange()
    }

    return result
  },

  async clearCustomOverrides(): Promise<void> {
    if (isAudioWindowInvite()) return
    await idbClearAll()
    customClipKeys = new Set()
    customFileKeys = new Set()
    customSpriteKeys = new Set()
    customManifest = createEmptyManifest()
    customVersion += 1
    sourceRevision += 1
    decodedCache.clear()
    inflightDecodes.clear()
    if (currentBgmId && !muted && !stealth && !paused) {
      maybeResumeBgm()
    }
    emitChange()
  },

  async listCustomOverrideIds(): Promise<string[]> {
    if (isAudioWindowInvite()) return []
    await refreshCustomLayer()
    return getCustomEventIdList()
  },

  dispose(): void {
    stopAllInternal()
    decodedCache.clear()
    inflightDecodes.clear()
    listeners.clear()
    initialized = false
    if (audioCtx) {
      const ctx = audioCtx
      audioCtx = null
      masterGain = null
      bgmBus = null
      bgmDuckGain = null
      voiceBus = null
      chatVoiceBus = null
      sfxBus = null
      try {
        void ctx.close()
      } catch {
        /* ignore */
      }
    }
  }
}

export const gameAudio: GameAudioApi = gameAudioInternal

if (typeof window !== 'undefined') {
  window.GameAudio = gameAudio
}

function playVoiceInternal(
  eventId: string,
  opts: PlayVoiceOptions = {},
  fromChainToken?: object
): boolean {
  if (!eventId) return false
  const channel: 'voice' | 'chatVoice' = opts.channel ?? 'voice'
  const spec = EVENT_SPEC_MAP.get(eventId)
  const priority: AudioPriority = opts.priority ?? spec?.priority ?? (channel === 'chatVoice' ? 2 : 1)

  if (!resolveEvent(eventId, opts.gender)) return false
  if (muted || stealth || paused) return false
  if (opts.isMuted?.() || opts.isStealth?.()) return false
  if (channel === 'chatVoice') {
    if (!prefs.chatVoiceEnabled || prefs.chatVoiceVolume <= 0) return false
  } else {
    if (!prefs.voiceEnabled || prefs.voiceVolume <= 0) return false
  }

  if (priority === 0) {
    if (!fromChainToken) {
      voiceEpoch += 1
      clearChainTimers()
    }
    queuedVoice = null
    stopActiveVoiceOnly()
    return beginVoicePlayback(eventId, opts, 0, channel)
  }

  if (priority === 1) {
    if (activeVoice && activeVoice.priority === 0) {
      return true
    }
    if (activeVoice) {
      queuedVoice = null
      stopActiveVoiceOnly()
    }
    return beginVoicePlayback(eventId, opts, 1, channel)
  }

  // P2：不打断 P0/P1；若当前已有 P2，则最多排队 1 条（替换旧待播项）
  if (activeVoice) {
    queuedVoice = {
      eventId,
      opts,
      priority: 2,
      channel,
      epoch: voiceEpoch
    }
    return true
  }

  return beginVoicePlayback(eventId, opts, 2, channel)
}

export function initAudioManager(): GameAudioApi {
  if (typeof window !== 'undefined') {
    window.GameAudio = gameAudio
  }
  if (!initialized) {
    initialized = true
    if (!isAudioWindowInvite() && typeof document !== 'undefined') {
      void gameAudio.refreshSources()
    }
  }
  return gameAudio
}
