<script setup lang="ts">
import AnchoredPopover from './AnchoredPopover.vue'
import { time } from './format'
// 作者：Lethe；创建日期：2026-10-28。
import { claimNotice, taskPresenter, notificationKey, presentation } from './notificationPresentation'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { post } from './api'
import Icon from './Icon.vue'
import {
  clearNotices,
  DESKTOP_INBOX_OPEN_EVENT,
  dismissNoticeByKey,
  emitDesktopUnreadSync,
  notify,
  type NoticeTone,
} from './noticeCenter'
import { triggerEdgeAura } from './uiEffects'
import type { MyNotification, User } from './types'
const props = defineProps<{ user: User; items: MyNotification[]; loaded: boolean; assistantOpen: boolean }>()
const emit = defineEmits<{ openTask: [id: string]; 'open-ai': [id: string]; 'open-work': [id: string]; 'open-project': [id: string]; changed: [items: MyNotification[]]; notify: [message: string, error: boolean] }>()
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const heading = ref<HTMLElement | null>(null)
const open = ref(false)
const activePopupKeys = new Set<string>()
const soundEnabled = ref(true)
const desktopSound = typeof window !== 'undefined' && !!window.opsdeckNotification
let audio: AudioContext | undefined
let disposed = false
const soundKey = `autoship-notification-sound:${props.user.id}`
try { soundEnabled.value = localStorage.getItem(soundKey) !== 'off' } catch { /* 禁用存储时使用本次页面的提示音设置。 */ }
function toggleSound() {
  soundEnabled.value = !soundEnabled.value
  try { localStorage.setItem(soundKey, soundEnabled.value ? 'on' : 'off') } catch { /* 偏好保存失败不影响本次开关。 */ }
  if (soundEnabled.value) { unlockSound(); playSound() }
}
function unlockSound() {
  if (!soundEnabled.value) return
  try { audio ||= new AudioContext(); if (audio.state === 'suspended') void audio.resume().catch(() => {}) } catch { /* 浏览器不支持音频时保留视觉通知。 */ }
}
async function playSound() {
  if (!soundEnabled.value) return
  // 桌面音色由主进程统一选择，网页端和旧版客户端保留原有音效。
  if (window.opsdeckNotification) {
    try { if (await window.opsdeckNotification.playSound()) return }
    catch { return /* 桌面通信失败时保持静音，避免错误回退到固定音效。 */ }
  }
  if (!soundEnabled.value || !audio || audio.state !== 'running') return
  const start = audio.currentTime
  for (const [offset, frequency] of [[0, 784], [.15, 1046]]) {
    const tone = audio.createOscillator(), gain = audio.createGain()
    tone.type = 'sine'; tone.frequency.value = frequency!
    gain.gain.setValueAtTime(0, start + offset!)
    gain.gain.linearRampToValueAtTime(.07, start + offset! + .015)
    gain.gain.exponentialRampToValueAtTime(.001, start + offset! + .26)
    tone.connect(gain); gain.connect(audio.destination)
    tone.start(start + offset!); tone.stop(start + offset! + .28)
    tone.onended = () => { tone.disconnect(); gain.disconnect() }
  }
}
function popupDedupeKey(key: string) {
  return `inbox:${key}`
}
function dismissPopup(key: string) {
  activePopupKeys.delete(key)
  dismissNoticeByKey(popupDedupeKey(key))
}
function noticeToneFor(item: MyNotification): NoticeTone {
  if (item.source === 'ai') return 'aurora'
  const mapped = tone(item)
  if (mapped === 'failure') return 'error'
  if (mapped === 'neutral') return 'info'
  return mapped
}
async function markItemRead(item: MyNotification) {
  if (working.value) return
  if (!item.read) await update('read', [item.key])
  dismissPopup(item.key)
}
async function showPopups(items: MyNotification[]) {
  const account = props.user.id
  const accepted: MyNotification[] = []
  const ordered = [...items].sort((a, b) => Number(['failed', 'partial', 'expired', 'interrupted', 'rolled_back'].includes(b.status)) - Number(['failed', 'partial', 'expired', 'interrupted', 'rolled_back'].includes(a.status)))
  for (const item of ordered) {
    if (item.source === 'task' && item.taskId && taskPresenter(item.taskId) === 'inline') {
      await claimNotice(notificationKey(item))
      continue
    }
    if (item.source === 'ai' && item.recordId && presentation.chatOpen && presentation.recordIds.includes(item.recordId)) { await claimNotice(notificationKey(item)); continue }
    if (await claimNotice(notificationKey(item))) accepted.push(item)
  }
  if (!accepted.length || disposed || presentation.account !== account) return
  for (const key of [...activePopupKeys]) dismissPopup(key)
  const first = accepted[0]!
  const sourceTitle = first.source === 'ai' ? '小柚有新回答' : first.source === 'project' ? '项目进度通知' : '收到新的任务结果'
  const summary = accepted.length > 1
    ? `共 ${accepted.length} 条新结果 · ${first.summary || first.context || ''}，其余可在通知中心查看。`
    : (first.summary || first.context || '')
  activePopupKeys.add(first.key)
  const toneForItem = noticeToneFor(first)
  notify.inbox({
    dedupeKey: popupDedupeKey(first.key),
    tone: toneForItem,
    icon: notificationIcon(first),
    eyebrow: `${sourceTitle} · ${statusLabel(first)}`,
    title: first.title,
    body: summary,
    hint: '点击查看详情并已读 · 关闭将保持未读',
    duration: 6500,
    onClick: () => view(first),
    actions: [
      { label: '标为已读', kind: 'ghost', run: () => markItemRead(first) },
      { label: '查看详情', kind: 'primary', run: () => view(first) },
    ],
  })
  triggerEdgeAura(toneForItem === 'error' ? 'error' : toneForItem === 'success' ? 'success' : toneForItem === 'warning' ? 'warning' : 'aurora')
  void playSound()
}

const working = ref(false)
const labels: Record<string, string> = { succeeded: '成功', partial: '部分成功', expired: '已失效', failed: '失败', rolled_back: '失败，已自动恢复', interrupted: '中断，待核对', cancelled: '取消发布', restored: '已恢复旧版', answered: 'AI 已回答' }
// 项目事件编码只参与内部判断，通知列表与新消息浮层统一展示业务含义。
const projectLabels: Record<string, string> = {
  'work.assigned': '工作分配', 'work.transferred': '工作转交', 'work.completed': '已完成', 'work.blocked': '工作阻塞',
  'work.acceptance.submitted': '待验收', 'work.acceptance.returned': '验收退回', 'work.acceptance.approved': '验收通过',
  'deadline.requested': '待审批', 'deadline.decided': '改期结果', 'deadline.override': '例外改期', 'approval.transferred': '审批移交',
  'reminder.advance': '临期提醒', 'reminder.immediate': '临期提醒', 'reminder.day_of': '今日到期', 'reminder.due': '已到期', 'reminder.overdue': '已逾期',
  'progress.adjusted': '进度调整', 'progress.reversed': '进度冲回', 'project.full': '进度达标', 'approver.invalid': '审批人失效', 'delivery.failed': '通知发送异常',
}
function statusLabel(item: MyNotification) {
  if (item.restricted) return '访问受限'
  return item.source === 'project' ? projectLabels[item.status] || '项目通知' : labels[item.status] || '结果通知'
}
function tone(item: MyNotification): 'info' | 'success' | 'warning' | 'failure' | 'neutral' {
  if (item.restricted) return 'neutral'
  if (item.source === 'project') {
    if (['work.completed', 'work.acceptance.approved', 'project.full'].includes(item.status)) return 'success'
    if (['work.blocked', 'reminder.overdue', 'approver.invalid', 'delivery.failed'].includes(item.status)) return 'failure'
    if (['work.acceptance.submitted', 'work.acceptance.returned', 'deadline.requested', 'deadline.override', 'progress.reversed'].includes(item.status) || item.status.startsWith('reminder.')) return 'warning'
    return 'info'
  }
  if (['succeeded', 'restored', 'answered'].includes(item.status)) return 'success'
  if (['failed', 'partial', 'expired', 'interrupted', 'rolled_back'].includes(item.status)) return 'failure'
  return 'neutral'
}
function notificationIcon(item: MyNotification) {
  if (item.source === 'ai') return 'sparkles'
  if (tone(item) === 'success') return 'check'
  if (item.source === 'project') return item.status.startsWith('reminder.') ? 'bell' : 'grid'
  return 'history'
}
const results = computed(() => props.items)
const visibleCount = ref(20)
const visibleItems = computed(() => results.value.slice(0, visibleCount.value))
const unread = computed(() => results.value.filter(item => !item.read).length)
async function update(action: 'read' | 'clear', keys?: string[]) {
  if (working.value) return false
  working.value = true
  try {
    const next = await post<MyNotification[]>('/api/my-notifications', { action, keys })
    emit('changed', next)
    emitDesktopUnreadSync(next.filter(item => !item.read).length, next.map(item => item.key), false, { userId: props.user.id })
    if (action === 'clear' || !keys?.length) {
      activePopupKeys.clear()
      clearNotices('inbox')
    } else {
      for (const key of keys) dismissPopup(key)
    }
    return true
  }
  catch (error) { emit('notify', (error as Error).message, true); return false }
  finally { working.value = false }
}
function clearAll() {
  if (!results.value.length || !confirm('清空当前账号所有通知？发布、AI 和项目记录会保留，后台任务继续执行，之后产生的新结果仍会通知。')) return
  void update('clear')
}
async function view(item: MyNotification) {
  if (working.value) return
  if (!item.read && !await update('read', [item.key])) return
  dismissPopup(item.key)
  open.value = false
  if (item.restricted) return
  if (item.source === 'ai' && item.recordId) emit('open-ai', item.recordId)
  // 项目通知：详情仍按当前权限校验，已撤权的通知不再提供跳转。
  else if (item.source === 'project') { if (item.workId) emit('open-work', item.workId); else if (item.projectId) emit('open-project', item.projectId) }
  else if (item.taskId) emit('openTask', item.taskId)
}
async function toggle() { open.value = !open.value; if (open.value) { await nextTick(); heading.value?.focus() } }
async function openFromDesktop() {
  open.value = true
  await nextTick()
  heading.value?.focus()
}
function escape(event: KeyboardEvent) { if (open.value && event.key === 'Escape') { event.stopPropagation(); open.value = false; trigger.value?.focus() } }
function outside(event: PointerEvent) { if (event.target instanceof Node && !root.value?.contains(event.target)) open.value = false }
function focusOut(event: FocusEvent) { if (event.relatedTarget instanceof Node && !root.value?.contains(event.relatedTarget)) open.value = false }
function loadMore(event: Event) {
  const list = event.currentTarget as HTMLElement
  if (list.scrollHeight - list.scrollTop - list.clientHeight < 48 && visibleCount.value < results.value.length) visibleCount.value = Math.min(results.value.length, visibleCount.value + 20)
}
// 初次登录只展示历史结果，已读和清空不重复弹提醒；之后新完成的任务仍正常通知。
let previous: Set<string> | undefined
watch(() => props.assistantOpen, value => {
  if (value) {
    activePopupKeys.clear()
    clearNotices('inbox')
  }
})
watch(() => [props.loaded, props.items] as const, ([loaded, items]) => {
  if (!loaded) { previous = undefined; return }
  const unreadCount = items.filter(item => !item.read).length
  const keys = items.map(item => item.key)
  const added = previous ? items.filter(item => !item.read && !previous!.has(item.key)) : []
  const first = added[0]
  emitDesktopUnreadSync(unreadCount, keys, false, {
    userId: props.user.id,
    fresh: added.length > 0,
    title: first?.title,
    body: added.length > 1
      ? `收到 ${added.length} 条新消息，请打开云舵查看。`
      : (first?.summary || first?.context || undefined),
  })
  if (added.length) showPopups(added)
  previous = new Set([...(previous || []), ...keys])
  for (const key of [...activePopupKeys]) {
    if (!items.some(item => item.key === key && !item.read)) dismissPopup(key)
  }
}, { immediate: true })
const companionSound = () => { void playSound() }
onMounted(() => { window.addEventListener('opsdeck:notice-sound', companionSound); window.addEventListener(DESKTOP_INBOX_OPEN_EVENT, openFromDesktop); document.addEventListener('pointerdown', outside); document.addEventListener('pointerdown', unlockSound); document.addEventListener('keydown', unlockSound) })
onUnmounted(() => { disposed = true; window.removeEventListener('opsdeck:notice-sound', companionSound); window.removeEventListener(DESKTOP_INBOX_OPEN_EVENT, openFromDesktop); document.removeEventListener('pointerdown', outside); document.removeEventListener('pointerdown', unlockSound); document.removeEventListener('keydown', unlockSound); activePopupKeys.clear(); clearNotices('inbox'); void audio?.close().catch(() => {}) })
</script>
<template>
  <div ref="root" class="release-inbox" @keydown="escape" @focusout="focusOut">
    <button ref="trigger" type="button" class="inbox-trigger" :class="{ active: open }" :aria-label="`我的通知${unread ? '，' + unread + ' 条未读' : ''}`" title="我的通知" :aria-expanded="open" :aria-controls="`inbox-${user.id}`" @click="toggle"><Icon name="bell" :size="18" /><span v-if="unread" class="inbox-count" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span></button>
    <AnchoredPopover :anchor="trigger">
    <section v-if="open" :id="`inbox-${user.id}`" class="inbox-panel glass-dropdown-surface" :aria-labelledby="`inbox-title-${user.id}`">
      <header class="inbox-heading"><div><h2 :id="`inbox-title-${user.id}`" ref="heading" tabindex="-1">我的通知</h2><p>发布、AI 与项目消息 · {{ unread }} 条未读</p></div><div class="inbox-actions"><button v-if="!desktopSound" type="button" class="text-button" :aria-pressed="soundEnabled" :title="soundEnabled ? '关闭通知提示音' : '开启通知提示音'" @click="toggleSound"><Icon name="volume" :size="13" />{{ soundEnabled ? '提示音已开' : '提示音已关' }}</button><button type="button" class="text-button" :disabled="working || !unread" @click="update('read')">全部已读</button><button type="button" class="text-button" :disabled="working || !results.length" @click="clearAll">清空通知</button></div></header>
      <div v-if="!results.length" class="inbox-empty"><Icon name="bell" :size="20" /><strong>{{ loaded ? '暂无通知' : '正在读取通知…' }}</strong><p>发布结果、AI 回复和项目提醒会显示在这里。</p></div>
      <ul v-else class="inbox-list" @scroll.passive="loadMore"><li v-for="item in visibleItems" :key="item.key"><button type="button" class="inbox-item" data-liquid-surface="none" :disabled="working" :class="{ unread: !item.read }" @click="view(item)"><span class="inbox-result" :class="`notice-${tone(item)}`"><Icon :name="notificationIcon(item)" :size="14" /></span><span class="inbox-copy"><span class="inbox-item-heading"><strong>{{ item.title }}</strong><span :class="['badge', `notice-${tone(item)}`]">{{ statusLabel(item) }}</span></span><span class="inbox-meta">{{ item.source === 'ai' ? 'AI 询问' : item.source === 'project' ? '项目进度' : '操作结果' }}<template v-if="item.source !== 'project' && item.context"> · {{ item.context }}</template><template v-if="item.actorName"> · {{ item.actorName }}</template></span><span class="inbox-reason" :title="item.summary">{{ item.summary }}</span><time>{{ time(item.created) }}</time></span><span v-if="!item.read" class="inbox-dot" aria-label="未读"></span></button></li><li v-if="visibleCount < results.length" class="inbox-load-more">继续滚动加载更多</li></ul>
      <footer class="inbox-footer">清空通知仅移除消息，业务记录仍保留</footer>
    </section>
    </AnchoredPopover>
  </div>
</template>
<style scoped>
/* 顶栏铃铛（在顶栏内由 opsdeck.css 覆盖为外壳配色） */
.release-inbox{position:relative;flex-shrink:0}
.inbox-trigger{position:relative;display:flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border-radius:var(--radius);background:transparent;color:var(--text-3)}
.inbox-trigger.active{background:var(--surface-2);color:var(--text-1)}
.inbox-count{position:absolute;top:-2px;right:-4px;min-width:16px;height:16px;padding:0 4px;display:flex;align-items:center;justify-content:center;border-radius:8px;background:var(--err);color:var(--err-text);font-size:12px;line-height:1;font-variant-numeric:tabular-nums}

/* 通知下拉面板 */
.inbox-panel{position:absolute;right:0;top:calc(100% + 8px);width:400px;max-width:calc(100vw - 32px);max-height:calc(100dvh - 120px);display:flex;flex-direction:column;background:var(--surface);color:var(--text-1);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop);z-index:45;overflow:hidden;text-align:left}
.inbox-panel .inbox-list{min-height:0;flex:1}
.inbox-heading,.inbox-footer,.inbox-pagination{flex-shrink:0}
.inbox-heading{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border)}
.inbox-heading h2{font-size:14px;margin:0 0 2px}
.inbox-heading h2:focus{outline:none}
.inbox-heading p{font-size:12px;color:var(--text-3);margin:0}
.inbox-actions{display:flex;flex-direction:column;align-items:flex-end;gap:2px;flex-shrink:0}
.inbox-actions .text-button{display:inline-flex;align-items:center;justify-content:flex-end;gap:4px;flex-shrink:0;font-size:12px}
.inbox-list{margin:0;padding:0;list-style:none;max-height:min(480px,60vh);overflow-y:auto;overscroll-behavior:contain}
.inbox-list li+li{border-top:1px solid var(--border)}
.inbox-item{display:flex;align-items:flex-start;gap:12px;width:100%;background:var(--surface);text-align:left;padding:12px 16px;color:var(--text-1)}
.inbox-item.unread{background:var(--accent-soft)}
.inbox-result{display:flex;align-items:center;justify-content:center;flex-shrink:0;width:24px;height:24px;border-radius:50%;background:var(--surface-2);color:var(--text-3)}
/* 消息类型使用统一颜色，待处理与提醒不再误显示为失败。 */
.notice-success{color:var(--ok);background:var(--ok-bg)}
.notice-failure{color:var(--err);background:var(--err-bg)}
.notice-warning{color:var(--warn);background:var(--warn-bg)}
.notice-info{color:var(--info);background:var(--info-bg)}
.notice-neutral{color:var(--text-3);background:var(--surface-2)}
.notification-popup-icon{background:transparent}

.inbox-copy{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.inbox-item-heading{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.inbox-item-heading>.badge{flex-shrink:0;font-size:11px;line-height:1.5;padding:2px 6px}
.inbox-item-heading strong{font-size:13px;overflow-wrap:anywhere;font-weight:500}
.inbox-meta,.inbox-copy time{font-size:12px;color:var(--text-3);overflow-wrap:anywhere}
.inbox-reason{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:12px;line-height:1.6;color:var(--text-2);white-space:pre-wrap;overflow-wrap:anywhere}
.inbox-dot{width:6px;height:6px;border-radius:50%;background:var(--accent);flex-shrink:0;margin-top:8px}
.inbox-empty{padding:32px 16px;text-align:center;color:var(--text-3)}
.inbox-empty svg{display:block;margin:0 auto 8px;color:var(--text-4)}
.inbox-empty strong{font-size:13px;font-weight:500;color:var(--text-2)}
.inbox-empty p{font-size:12px;margin:4px 0 0}
.inbox-load-more{padding:12px;text-align:center;font-size:12px;color:var(--text-3)}
.inbox-footer{padding:8px 16px;text-align:center;font-size:12px;color:var(--text-3);border-top:1px solid var(--border)}
@media(hover:hover) and (pointer:fine){.inbox-trigger:hover{background:var(--surface-2);color:var(--text-1)}.inbox-item:hover{background:var(--surface-2)}}
@media(max-width:600px){.inbox-panel{position:fixed;top:56px;right:12px;max-width:calc(100vw - 24px);width:400px}.inbox-list{max-height:calc(100dvh - 200px)}}
</style>
