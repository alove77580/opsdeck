// 作者：Lethe；创建日期：2026-12-13。
// 公共应用内提醒中心：统一承载 Web 端与桌面端的操作反馈（toast）与富通知卡片（inbox），
// 并提供桌面端未读计数与托盘打开事件的跨组件同步桥接。
import { reactive } from 'vue'

export type NoticeTone = 'info' | 'success' | 'warning' | 'error' | 'aurora'
export type NoticeKind = 'toast' | 'inbox'

export interface NoticeAction {
  label: string
  kind?: 'primary' | 'ghost'
  dismissAfter?: boolean
  run: () => void | Promise<void>
}

export interface NoticeInput {
  id?: string
  dedupeKey?: string
  kind?: NoticeKind
  tone?: NoticeTone
  eyebrow?: string
  title: string
  body?: string
  hint?: string
  icon?: string
  duration?: number
  onClick?: () => void | Promise<void>
  actions?: NoticeAction[]
}

export interface NoticeItem {
  id: string
  dedupeKey?: string
  kind: NoticeKind
  tone: NoticeTone
  eyebrow?: string
  title: string
  body?: string
  hint?: string
  icon: string
  duration: number
  remaining: number
  paused: boolean
  startedAt: number
  progressKey: number
  onClick?: () => void | Promise<void>
  actions?: NoticeAction[]
}

export interface DesktopUnreadSyncDetail {
  unread: number
  keys?: string[]
  reset?: boolean
  userId?: string
  fresh?: boolean
  title?: string
  body?: string
}

export const DESKTOP_UNREAD_SYNC_EVENT = 'yunduo:unread-sync'
export const DESKTOP_INBOX_OPEN_EVENT = 'yunduo:inbox'

const MAX_VISIBLE_NOTICES = 4
const DEFAULT_DURATIONS: Record<NoticeTone, number> = {
  info: 4500,
  success: 4500,
  warning: 5500,
  error: 6800,
  aurora: 6500,
}

const DEFAULT_ICONS: Record<NoticeTone, string> = {
  info: 'bell',
  success: 'check',
  warning: 'shield',
  error: 'shield',
  aurora: 'sparkles',
}

const state = reactive<{ items: NoticeItem[] }>({ items: [] })
const timers = new Map<string, ReturnType<typeof setTimeout>>()
let seq = 0

function clearTimer(id: string) {
  const timer = timers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(id)
  }
}

function scheduleAutoDismiss(item: NoticeItem) {
  clearTimer(item.id)
  if (item.duration <= 0 || item.paused) return
  item.startedAt = Date.now()
  const delay = Math.max(120, item.remaining)
  timers.set(item.id, setTimeout(() => dismissNotice(item.id), delay))
}

export function useNoticeItems() {
  return state.items
}

export function pushNotice(input: NoticeInput): string {
  const tone: NoticeTone = input.tone || 'info'
  const kind: NoticeKind = input.kind || 'toast'
  const duration = input.duration ?? (kind === 'inbox' ? 6500 : DEFAULT_DURATIONS[tone])
  const icon = input.icon || DEFAULT_ICONS[tone]

  if (input.dedupeKey) {
    const existing = state.items.find(item => item.dedupeKey === input.dedupeKey)
    if (existing) {
      existing.kind = kind
      existing.tone = tone
      existing.eyebrow = input.eyebrow
      existing.title = input.title
      existing.body = input.body
      existing.hint = input.hint
      existing.icon = icon
      existing.duration = duration
      existing.remaining = duration
      existing.paused = false
      existing.progressKey += 1
      existing.onClick = input.onClick
      existing.actions = input.actions
      scheduleAutoDismiss(existing)
      return existing.id
    }
  }

  const id = input.id || `notice-${Date.now()}-${++seq}`
  const item: NoticeItem = {
    id,
    dedupeKey: input.dedupeKey,
    kind,
    tone,
    eyebrow: input.eyebrow,
    title: input.title,
    body: input.body,
    hint: input.hint,
    icon,
    duration,
    remaining: duration,
    paused: false,
    startedAt: Date.now(),
    progressKey: 1,
    onClick: input.onClick,
    actions: input.actions,
  }

  // 新提醒排在最上方，超出上限时优先淘汰最早的轻量提示。
  state.items.unshift(item)
  while (state.items.length > MAX_VISIBLE_NOTICES) {
    let removeIndex = -1
    for (let i = state.items.length - 1; i >= 0; i--) {
      if (state.items[i]!.kind === 'toast') {
        removeIndex = i
        break
      }
    }
    const target = state.items[removeIndex >= 0 ? removeIndex : state.items.length - 1]
    if (!target) break
    clearTimer(target.id)
    state.items.splice(state.items.indexOf(target), 1)
  }

  scheduleAutoDismiss(item)
  return id
}

export function dismissNotice(id: string) {
  clearTimer(id)
  const index = state.items.findIndex(item => item.id === id)
  if (index >= 0) state.items.splice(index, 1)
}

export function dismissNoticeByKey(dedupeKey: string) {
  const item = state.items.find(entry => entry.dedupeKey === dedupeKey)
  if (item) dismissNotice(item.id)
}

export function clearNotices(kind?: NoticeKind) {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i]!
    if (!kind || item.kind === kind) {
      clearTimer(item.id)
      state.items.splice(i, 1)
    }
  }
}

export function pauseNotice(id: string) {
  const item = state.items.find(entry => entry.id === id)
  if (!item || item.paused || item.duration <= 0) return
  clearTimer(id)
  const elapsed = Date.now() - item.startedAt
  item.remaining = Math.max(0, item.remaining - elapsed)
  item.paused = true
}

export function resumeNotice(id: string) {
  const item = state.items.find(entry => entry.id === id)
  if (!item || !item.paused || item.duration <= 0) return
  item.paused = false
  if (item.remaining <= 80) {
    dismissNotice(id)
    return
  }
  scheduleAutoDismiss(item)
}

export const notify = {
  push: pushNotice,
  dismiss: dismissNotice,
  dismissByKey: dismissNoticeByKey,
  clear: clearNotices,
  info(title: string, options: Partial<NoticeInput> = {}) {
    return pushNotice({ ...options, kind: 'toast', tone: 'info', title })
  },
  success(title: string, options: Partial<NoticeInput> = {}) {
    return pushNotice({ ...options, kind: 'toast', tone: 'success', title })
  },
  warning(title: string, options: Partial<NoticeInput> = {}) {
    return pushNotice({ ...options, kind: 'toast', tone: 'warning', title })
  },
  error(title: string, options: Partial<NoticeInput> = {}) {
    return pushNotice({ ...options, kind: 'toast', tone: 'error', title })
  },
  aurora(title: string, options: Partial<NoticeInput> = {}) {
    return pushNotice({ ...options, kind: 'toast', tone: 'aurora', title })
  },
  inbox(options: Omit<NoticeInput, 'kind'>) {
    return pushNotice({ ...options, kind: 'inbox' })
  },
}

// 向后兼容旧 toast(message, isError) 调用签名，避免业务页面大面积改造。
export function notifyToast(message: string, isError = false, options: Partial<NoticeInput> = {}) {
  if (!message) return ''
  return pushNotice({
    ...options,
    kind: 'toast',
    tone: isError ? 'error' : 'success',
    title: message,
    dedupeKey: options.dedupeKey ?? `toast:${isError ? 'err' : 'ok'}:${message}`,
  })
}

// 广播未读计数与已见标识，使桌面端托盘、角标与业务通知中心实时保持一致。
export function emitDesktopUnreadSync(
  unread: number,
  keys?: string[],
  reset = false,
  extra?: { userId?: string; fresh?: boolean; title?: string; body?: string },
) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<DesktopUnreadSyncDetail>(DESKTOP_UNREAD_SYNC_EVENT, {
    detail: { unread: Math.max(0, unread), keys, reset, ...extra },
  }))
}
