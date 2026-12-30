import type { PeerInfo, PresenceStatus } from './onlineClient'
import { LOUNGE_GAME_KEY } from './chatPresets'

export const PRESENCE_STORAGE_KEY = 'ide_arcade_presence_v1'
export const MAX_GAME_KEY_CHARS = 48
export const MAX_STATUS_NOTE_CHARS = 12
export const BLUR_AWAY_DELAY_MS = 20_000
export const IDLE_AWAY_DELAY_MS = 5 * 60_000

export type ManualActivity = '' | 'lfg' | 'coding' | 'meeting' | 'lunch' | 'dnd'
export type PresenceTag = '' | 'lfg' | 'coding' | 'meeting' | 'lunch' | 'dnd' | 'away' | 'bg' | 'solo'
export type PresenceTone =
  | 'idle'
  | 'lfg'
  | 'coding'
  | 'solo'
  | 'lounge'
  | 'in_room'
  | 'bg'
  | 'away'
  | 'in_game'
  | 'dnd'
  | 'stealth'

export interface PresenceOption {
  key: ManualActivity
  label: string
  hint: string
  wireStatus: 'idle' | 'dnd'
  tone: PresenceTone
  blocksInvite: boolean
}

export const MANUAL_PRESENCE_OPTIONS: readonly PresenceOption[] = [
  { key: '', label: '空闲', hint: '可接收局域网邀请', wireStatus: 'idle', tone: 'idle', blocksInvite: false },
  { key: 'lfg', label: '求组队', hint: '置顶高亮，欢迎拉局', wireStatus: 'idle', tone: 'lfg', blocksInvite: false },
  { key: 'coding', label: '搬砖中', hint: '低调办公，仍可约局', wireStatus: 'idle', tone: 'coding', blocksInvite: false },
  { key: 'meeting', label: '开会中', hint: '自动勿扰，暂不弹邀请', wireStatus: 'dnd', tone: 'dnd', blocksInvite: true },
  { key: 'lunch', label: '干饭中', hint: '自动勿扰，暂不弹邀请', wireStatus: 'dnd', tone: 'dnd', blocksInvite: true },
  { key: 'dnd', label: '勿扰', hint: '暂不弹出邀请卡片', wireStatus: 'dnd', tone: 'dnd', blocksInvite: true }
]

export const PRESENCE_BY_KEY: Record<ManualActivity, PresenceOption> = MANUAL_PRESENCE_OPTIONS.reduce(
  (acc, item) => {
    acc[item.key] = item
    return acc
  },
  {} as Record<ManualActivity, PresenceOption>
)

const VALID_MANUAL_ACTIVITIES = new Set<string>(['', 'lfg', 'coding', 'meeting', 'lunch', 'dnd'])
const VALID_TAGS = new Set<string>(['', 'lfg', 'coding', 'meeting', 'lunch', 'dnd', 'away', 'bg', 'solo'])

// 去除控制字符、零宽字符、双向覆盖符与编码分隔符 (~ / :)，防止破坏 gameKey 轻编码。
const CONTROL_AND_ZW_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
const DELIM_RE = /[~:]/g
const MULTI_SPACE_RE = /\s+/g

export function codePointLength(str: string): number {
  return [...str].length
}

export function sliceCodePoints(str: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  return [...str].slice(0, maxChars).join('')
}

export function sanitizeStatusNote(raw: unknown, maxChars = MAX_STATUS_NOTE_CHARS): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(CONTROL_AND_ZW_RE, ' ')
    .replace(DELIM_RE, ' ')
    .replace(MULTI_SPACE_RE, ' ')
    .trim()
  return sliceCodePoints(cleaned, maxChars)
}

export function normalizeManualActivity(raw: unknown): ManualActivity {
  if (typeof raw === 'string' && VALID_MANUAL_ACTIVITIES.has(raw)) {
    return raw as ManualActivity
  }
  return ''
}

export interface DecodedGamePresence {
  gameKey: string
  tag: PresenceTag
  note: string
}

/**
 * 将基础 gameKey、细分状态标签与短签名轻量编码到现有 48 字符 gameKey 字段中，
 * 无需修改桌面端 Rust 宿主协议。旧版插件仅在副标题看到原始后缀，不影响邀请与对局。
 */
export function encodePresenceGameKey(baseGameKey: string, tag: PresenceTag = '', rawNote = ''): string {
  const safeBase = sliceCodePoints(
    String(baseGameKey || '')
      .replace(CONTROL_AND_ZW_RE, '')
      .replace(DELIM_RE, '')
      .trim(),
    24
  )
  const safeTag: PresenceTag = VALID_TAGS.has(tag) ? tag : ''
  const safeNote = sanitizeStatusNote(rawNote, MAX_STATUS_NOTE_CHARS)
  if (!safeTag && !safeNote) return safeBase
  const prefix = safeTag ? `${safeBase}~${safeTag}` : `${safeBase}~`
  if (!safeNote) return sliceCodePoints(prefix, MAX_GAME_KEY_CHARS)
  const remaining = MAX_GAME_KEY_CHARS - codePointLength(prefix) - 1
  if (remaining <= 0) return sliceCodePoints(prefix, MAX_GAME_KEY_CHARS)
  const trimmedNote = sliceCodePoints(safeNote, remaining).trim()
  return trimmedNote ? `${prefix}:${trimmedNote}` : sliceCodePoints(prefix, MAX_GAME_KEY_CHARS)
}

export function decodePresenceGameKey(raw: string | null | undefined): DecodedGamePresence {
  if (typeof raw !== 'string' || !raw) {
    return { gameKey: '', tag: '', note: '' }
  }
  const tildeIdx = raw.indexOf('~')
  if (tildeIdx < 0) {
    return { gameKey: raw, tag: '', note: '' }
  }
  const gameKey = raw.slice(0, tildeIdx)
  const rest = raw.slice(tildeIdx + 1)
  const colonIdx = rest.indexOf(':')
  const rawTag = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest
  const rawNote = colonIdx >= 0 ? rest.slice(colonIdx + 1) : ''
  if (!VALID_TAGS.has(rawTag)) {
    return { gameKey: raw, tag: '', note: '' }
  }
  return {
    gameKey,
    tag: rawTag as PresenceTag,
    note: sanitizeStatusNote(rawNote, MAX_STATUS_NOTE_CHARS)
  }
}

export interface ResolvedPeerPresence {
  label: string
  tone: PresenceTone
  gameKey: string
  note: string
  sortRank: number
  /** 非空时表示对方当前不可接受邀请，并作为禁用按钮文案。 */
  inviteBlock: string | null
}

/**
 * 统一解析同网段玩家展示状态、排序权重与不可邀请原因。
 * 注意：按用户要求，stealth 状态保留「伪装中」文案。
 */
export function resolvePeerPresence(peer: Pick<PeerInfo, 'status' | 'gameKey' | 'roomId'>): ResolvedPeerPresence {
  const { gameKey, tag, note } = decodePresenceGameKey(peer.gameKey)
  const status: PresenceStatus = peer.status

  if (status === 'in_game') {
    return { label: '游戏中', tone: 'in_game', gameKey, note, sortRank: 4, inviteBlock: '游戏中' }
  }
  if (status === 'stealth') {
    return { label: '伪装中', tone: 'stealth', gameKey, note, sortRank: 5, inviteBlock: '忙碌' }
  }
  if (status === 'dnd') {
    if (tag === 'meeting') {
      return { label: '开会中', tone: 'dnd', gameKey, note, sortRank: 6, inviteBlock: '开会中' }
    }
    if (tag === 'lunch') {
      return { label: '干饭中', tone: 'dnd', gameKey, note, sortRank: 6, inviteBlock: '干饭中' }
    }
    return { label: '勿扰', tone: 'dnd', gameKey, note, sortRank: 6, inviteBlock: '勿扰中' }
  }
  if (peer.roomId) {
    if (gameKey === LOUNGE_GAME_KEY) {
      return { label: '研讨室中', tone: 'lounge', gameKey, note, sortRank: 3, inviteBlock: '在研讨室' }
    }
    return { label: '房间等待', tone: 'in_room', gameKey, note, sortRank: 3, inviteBlock: '房间中' }
  }
  if (tag === 'bg') {
    return { label: '后台常驻', tone: 'bg', gameKey, note, sortRank: 2, inviteBlock: null }
  }
  if (tag === 'away') {
    return { label: '暂离', tone: 'away', gameKey, note, sortRank: 3, inviteBlock: null }
  }
  if (tag === 'lfg') {
    return { label: '求组队', tone: 'lfg', gameKey, note, sortRank: 0, inviteBlock: null }
  }
  if (tag === 'coding') {
    return { label: '搬砖中', tone: 'coding', gameKey, note, sortRank: 2, inviteBlock: null }
  }
  if (tag === 'solo') {
    return { label: '单机中', tone: 'solo', gameKey, note, sortRank: 2, inviteBlock: null }
  }
  return { label: '空闲', tone: 'idle', gameKey, note, sortRank: 1, inviteBlock: null }
}

export interface StoredPresencePrefs {
  manualActivity: ManualActivity
  statusNote: string
}

export function loadPresencePrefs(storageKey = PRESENCE_STORAGE_KEY): StoredPresencePrefs {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return { manualActivity: '', statusNote: '' }
    const parsed = JSON.parse(raw) as Partial<StoredPresencePrefs>
    return {
      manualActivity: normalizeManualActivity(parsed?.manualActivity),
      statusNote: sanitizeStatusNote(parsed?.statusNote)
    }
  } catch {
    return { manualActivity: '', statusNote: '' }
  }
}

export function savePresencePrefs(prefs: StoredPresencePrefs, storageKey = PRESENCE_STORAGE_KEY): void {
  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        manualActivity: normalizeManualActivity(prefs.manualActivity),
        statusNote: sanitizeStatusNote(prefs.statusNote)
      })
    )
  } catch {
    /* ignore storage quota error */
  }
}
