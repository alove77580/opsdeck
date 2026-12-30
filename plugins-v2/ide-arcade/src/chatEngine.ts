import { AI_REPLIES_BY_CATEGORY, type TauntCategoryKey } from './chatPresets'

export const CHAT_ACTION_TYPE = '__chat'
export const TEXT_COOLDOWN_MS = 2000
export const TAUNT_COOLDOWN_MS = 3000
export const WINDOW_MS = 10_000
export const WINDOW_MAX_COUNT = 3
export const DUP_BLOCK_MS = 5000
export const PLAYING_ROUND_QUOTA = 40
export const RECV_PEER_COOLDOWN_MS = 1500
export const MAX_CHAT_CHARS = 80
export const MAX_CHAT_UTF8_BYTES = 240
export const MAX_HISTORY_MESSAGES = 200
export const MAX_DANMAKU_ITEMS = 5
export const DANMAKU_DURATION_MS = 3500
export const MAX_CUSTOM_PHRASES = 8
export const MAX_CUSTOM_PHRASE_CHARS = 40
export const MAX_SEEN_MSG_IDS = 512

export type ChatKind = 'text' | 'taunt'

export interface ChatPayload {
  msgId: string
  kind: ChatKind
  text: string
  quickId?: string
  fromName?: string
  ts: number
}

export interface ChatMessage {
  msgId: string
  fromPeerId: string
  fromName: string
  fromSeat: number
  kind: ChatKind
  text: string
  quickId?: string
  ts: number
  self?: boolean
  ai?: boolean
  scope: 'room' | 'lounge' | 'solo'
}

export interface SendCheckResult {
  ok: boolean
  reason?: 'empty' | 'cooldown' | 'window' | 'duplicate' | 'quota'
  waitMs?: number
  message?: string
  text?: string
}

const CONTROL_AND_ZW_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
const MULTI_SPACE_RE = /\s+/g

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length
  }
  let bytes = 0
  for (const ch of str) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp <= 0x7f) bytes += 1
    else if (cp <= 0x7ff) bytes += 2
    else if (cp <= 0xffff) bytes += 3
    else bytes += 4
  }
  return bytes
}

export function sanitizeChatText(
  raw: unknown,
  maxChars = MAX_CHAT_CHARS,
  maxBytes = MAX_CHAT_UTF8_BYTES
): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.replace(CONTROL_AND_ZW_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim()
  if (!cleaned) return ''
  let out = ''
  let chars = 0
  let bytes = 0
  for (const ch of cleaned) {
    if (chars >= maxChars) break
    const nextBytes = utf8ByteLength(ch)
    if (bytes + nextBytes > maxBytes) break
    out += ch
    chars += 1
    bytes += nextBytes
  }
  return out.trim()
}

export function generateChatMsgId(prefix = 'cm'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function parseIncomingChatPayload(
  raw: unknown,
  fallbackName: string
): ChatPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const msgId = typeof obj.msgId === 'string' ? obj.msgId.trim() : ''
  if (!msgId || msgId.length > 64) return null
  const kind: ChatKind = obj.kind === 'taunt' ? 'taunt' : obj.kind === 'text' ? 'text' : 'text'
  const text = sanitizeChatText(obj.text, MAX_CHAT_CHARS, MAX_CHAT_UTF8_BYTES)
  if (!text) return null
  const rawQuickId = typeof obj.quickId === 'string' ? sanitizeChatText(obj.quickId, 32, 64) : ''
  const rawFromName = typeof obj.fromName === 'string' ? sanitizeChatText(obj.fromName, 16, 48) : ''
  const ts = typeof obj.ts === 'number' && Number.isFinite(obj.ts) ? obj.ts : Date.now()
  return {
    msgId,
    kind,
    text,
    ...(rawQuickId ? { quickId: rawQuickId } : {}),
    fromName: rawFromName || sanitizeChatText(fallbackName, 16, 48) || '玩家',
    ts
  }
}

export function pickAiReply(category: TauntCategoryKey | 'custom' | 'text', seed?: number): string {
  const list = AI_REPLIES_BY_CATEGORY[category] || AI_REPLIES_BY_CATEGORY.text
  if (!list.length) return '收到！'
  const idx =
    typeof seed === 'number' && Number.isFinite(seed)
      ? Math.abs(Math.floor(seed)) % list.length
      : Math.floor(Math.random() * list.length)
  return list[idx]
}

export function loadCustomPhrasesFromStorage(storageKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    for (const item of parsed) {
      const clean = sanitizeChatText(item, MAX_CUSTOM_PHRASE_CHARS, 120)
      if (clean && !out.includes(clean)) {
        out.push(clean)
        if (out.length >= MAX_CUSTOM_PHRASES) break
      }
    }
    return out
  } catch {
    return []
  }
}

export function saveCustomPhrasesToStorage(storageKey: string, phrases: string[]): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(phrases.slice(0, MAX_CUSTOM_PHRASES)))
  } catch {
    /* ignore storage error */
  }
}

export class ChatGuard {
  private lastTextSentAt = 0
  private lastTauntSentAt = 0
  private recentSentTimes: number[] = []
  private recentTexts: Array<{ text: string; at: number }> = []
  private roundSentCount = 0
  private recvLastByPeer = new Map<string, number>()
  private seenMsgIds = new Set<string>()
  private seenQueue: string[] = []

  checkSend(
    kind: ChatKind,
    rawText: string,
    options: { isPlayingRound: boolean; now?: number }
  ): SendCheckResult {
    const now = options.now ?? Date.now()
    const text = sanitizeChatText(rawText, MAX_CHAT_CHARS, MAX_CHAT_UTF8_BYTES)
    if (!text) {
      return { ok: false, reason: 'empty', message: '消息不能为空' }
    }
    if (options.isPlayingRound && this.roundSentCount >= PLAYING_ROUND_QUOTA) {
      return {
        ok: false,
        reason: 'quota',
        message: `本局发送已达上限（${PLAYING_ROUND_QUOTA} 条），返回大厅或开新局后恢复`
      }
    }

    const lastKindAt = kind === 'taunt' ? this.lastTauntSentAt : this.lastTextSentAt
    const minCooldown = kind === 'taunt' ? TAUNT_COOLDOWN_MS : TEXT_COOLDOWN_MS
    const elapsedKind = now - lastKindAt
    if (lastKindAt > 0 && elapsedKind < minCooldown) {
      const waitMs = minCooldown - elapsedKind
      return {
        ok: false,
        reason: 'cooldown',
        waitMs,
        message: `发送太快啦，请等待 ${Math.ceil(waitMs / 1000)} 秒`
      }
    }

    // 10 秒滑动窗口：普通与挑衅合计最多 3 条，防止交替卡冷却刷屏
    this.recentSentTimes = this.recentSentTimes.filter((t) => now - t < WINDOW_MS)
    if (this.recentSentTimes.length >= WINDOW_MAX_COUNT) {
      const waitMs = Math.max(200, WINDOW_MS - (now - this.recentSentTimes[0]))
      return {
        ok: false,
        reason: 'window',
        waitMs,
        message: `10 秒内最多发送 ${WINDOW_MAX_COUNT} 条，稍候 ${Math.ceil(waitMs / 1000)} 秒`
      }
    }

    if (kind === 'text') {
      this.recentTexts = this.recentTexts.filter((entry) => now - entry.at < DUP_BLOCK_MS)
      const dup = this.recentTexts.find((entry) => entry.text === text)
      if (dup) {
        const waitMs = DUP_BLOCK_MS - (now - dup.at)
        return {
          ok: false,
          reason: 'duplicate',
          waitMs,
          message: '刚刚发过相同内容啦'
        }
      }
    }

    return { ok: true, text }
  }

  commitSend(
    kind: ChatKind,
    text: string,
    msgId: string,
    options: { isPlayingRound: boolean; now?: number }
  ): void {
    const now = options.now ?? Date.now()
    if (kind === 'taunt') this.lastTauntSentAt = now
    else {
      this.lastTextSentAt = now
      this.recentTexts.push({ text, at: now })
      this.recentTexts = this.recentTexts.filter((entry) => now - entry.at < DUP_BLOCK_MS)
    }
    this.recentSentTimes.push(now)
    this.recentSentTimes = this.recentSentTimes.filter((t) => now - t < WINDOW_MS)
    if (options.isPlayingRound) {
      this.roundSentCount += 1
    }
    this.markSeen(msgId)
  }

  getTauntRemainingMs(now = Date.now()): number {
    if (this.lastTauntSentAt <= 0) return 0
    return Math.max(0, TAUNT_COOLDOWN_MS - (now - this.lastTauntSentAt))
  }

  getTextRemainingMs(now = Date.now()): number {
    if (this.lastTextSentAt <= 0) return 0
    return Math.max(0, TEXT_COOLDOWN_MS - (now - this.lastTextSentAt))
  }

  getRoundQuotaUsed(): number {
    return this.roundSentCount
  }

  acceptIncoming(peerId: string, msgId: string, now = Date.now()): boolean {
    if (!peerId || !msgId) return false
    if (this.seenMsgIds.has(msgId)) return false
    const last = this.recvLastByPeer.get(peerId) ?? 0
    if (last > 0 && now - last < RECV_PEER_COOLDOWN_MS) {
      this.markSeen(msgId)
      return false
    }
    this.markSeen(msgId)
    this.recvLastByPeer.set(peerId, now)
    if (this.recvLastByPeer.size > 64) {
      for (const [k, ts] of this.recvLastByPeer) {
        if (now - ts > 60_000) this.recvLastByPeer.delete(k)
      }
    }
    return true
  }

  markSeen(msgId: string): void {
    if (this.seenMsgIds.has(msgId)) return
    this.seenMsgIds.add(msgId)
    this.seenQueue.push(msgId)
    while (this.seenQueue.length > MAX_SEEN_MSG_IDS) {
      const oldest = this.seenQueue.shift()
      if (oldest) this.seenMsgIds.delete(oldest)
    }
  }

  resetRoundQuota(): void {
    this.roundSentCount = 0
  }

  resetAll(): void {
    this.lastTextSentAt = 0
    this.lastTauntSentAt = 0
    this.recentSentTimes = []
    this.recentTexts = []
    this.roundSentCount = 0
    this.recvLastByPeer.clear()
    this.seenMsgIds.clear()
    this.seenQueue = []
  }
}
