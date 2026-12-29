<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-20。
import { computed, onMounted, ref } from 'vue'
import { api, post } from './api'
import { useSerialPoll } from './useSerialPoll'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'

type UpdateStatus = {
  currentVersion: string; arch: string; supported: boolean; reason: string
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'applying' | 'error'
  latest?: { version: string; releaseNotes: string }; downloaded: number; total: number; error?: string; lastChecked: string
}
const status = ref<UpdateStatus>()
const details = ref(false)
const dismissed = ref(false)
const submitting = ref(false)
const message = ref('')
const restartStarted = ref(0)
let targetVersion = ''
const throttleKey = 'opsdeck-private-update-check'
const active = computed(() => ['checking', 'downloading', 'applying'].includes(status.value?.state || ''))
const progress = computed(() => Math.min(100, Math.floor((status.value?.downloaded || 0) * 100 / (status.value?.total || 1))))
const visible = computed(() => !dismissed.value && status.value && ['available', 'downloading', 'ready', 'applying', 'error'].includes(status.value.state))
const title = computed(() => {
  const s = status.value
  if (s?.state === 'applying') return '正在更新并重启…'
  if (s?.state === 'downloading') return `正在下载更新 · ${progress.value}%`
  if (s?.state === 'ready') return `v${s.latest?.version} 已就绪，重启后生效`
  if (s?.state === 'checking') return '正在检查更新…'
  if (s?.state === 'error') return '软件更新需要处理'
  return s?.latest ? `发现新版本 v${s.latest.version}` : '软件更新'
})
const summary = computed(() => message.value || status.value?.error || (status.value?.state === 'applying' ? '服务就绪后将自动刷新，请稍候。' : status.value?.latest?.releaseNotes || '检查私有部署版的新版本。'))

async function load(signal?: AbortSignal) {
  if (restartStarted.value) {
    if (Date.now() - restartStarted.value > 180_000) {
      restartStarted.value = 0
      message.value = '等待重启超时，请检查容器运行状态与日志，再刷新页面核对版本。'
      return
    }
    // 健康检查与版本确认都成功后再刷新，回滚时展示后端提供的失败原因。
    const health = await api<{ status: string; version: string }>('/healthz', { signal, timeoutMs: 5000 })
    if (health.status !== 'ok') return
    const actual = await api<UpdateStatus>('/api/system/update/status', { signal, timeoutMs: 5000 })
    if (actual.currentVersion === targetVersion && actual.state !== 'applying') { window.location.reload(); return }
    if (actual.state === 'error') { status.value = actual; restartStarted.value = 0 }
    return
  }
  status.value = await api<UpdateStatus>('/api/system/update/status', { signal })
  if (status.value.state === 'applying') {
    targetVersion = status.value.latest?.version || status.value.currentVersion
    restartStarted.value = Date.now()
  }
}
useSerialPoll(load, () => active.value || restartStarted.value ? 1500 : 30_000)

async function act(action: 'check' | 'download' | 'apply') {
  if (submitting.value || active.value) return
  submitting.value = true; message.value = ''; dismissed.value = false
  try {
    const result = await post<UpdateStatus>(`/api/system/update/${action}`, {})
    status.value = result
    if (action === 'check') { try { localStorage.setItem(throttleKey, String(Date.now())) } catch { /* 存储不可用时仅本次会话检查。 */ } }
    if (action === 'apply') { targetVersion = result.latest?.version || ''; restartStarted.value = Date.now() }
  } catch (error) { message.value = error instanceof Error ? error.message : '更新操作失败，请重试' }
  finally { submitting.value = false }
}
function openDetails() { dismissed.value = false; details.value = true; void load().catch(() => { message.value = '更新状态读取失败，请稍后重试' }) }
defineExpose({ openDetails })
onMounted(async () => {
  try {
    await load()
    let checked = 0
    try { checked = Number(localStorage.getItem(throttleKey) || 0) } catch { /* 浏览器禁用存储时仍允许检查。 */ }
    if (status.value?.supported && ['idle', 'error', 'available'].includes(status.value.state) && Date.now() - checked > 4 * 60 * 60 * 1000) await act('check')
  } catch { /* 静默检查失败不打断业务操作。 */ }
})
</script>

<template>
  <section v-if="visible" class="server-update-banner" :class="{ 'is-error': status?.state === 'error' }" role="status" aria-live="polite">
    <Icon name="refresh" :size="16" />
    <div class="server-update-copy"><strong>{{ title }}</strong><p>{{ summary }}</p><progress v-if="status?.state === 'downloading'" :value="progress" max="100" :aria-label="`下载进度 ${progress}%`" /></div>
    <div class="server-update-actions">
      <button type="button" class="secondary" @click="details = true">详情</button>
      <button v-if="status?.state === 'available'" type="button" class="primary" :disabled="submitting" @click="act('download')">下载更新</button>
      <button v-if="status?.state === 'ready'" type="button" class="primary" :disabled="submitting" @click="act('apply')">立即重启</button>
      <button v-if="!active" type="button" class="icon-button" aria-label="稍后提醒" title="稍后提醒" @click="dismissed = true"><Icon name="close" :size="16" /></button>
    </div>
  </section>
  <SpringModal :open="details" :locked="submitting" @close="details = false">
    <section class="modal server-update-modal">
      <div class="modal-heading"><h2>私有部署软件更新</h2><button class="icon-button" type="button" aria-label="关闭更新详情" @click="details = false"><Icon name="close" /></button></div>
      <p class="muted">当前版本 v{{ status?.currentVersion || '—' }} · {{ status?.arch || '—' }}</p>
      <p v-if="!status?.supported" class="warning">{{ status?.reason || '正在读取部署状态…' }}</p>
      <template v-else><h3>{{ title }}</h3><p v-if="status?.state === 'idle'">当前已是最新版本。</p><p v-if="status?.state === 'ready'" class="muted">重启期间网页会短暂断开，更新完成后自动刷新。</p></template>
      <p v-if="message || status?.error" class="inline-error" role="alert">{{ message || status?.error }}</p>
      <pre v-if="status?.latest?.releaseNotes" class="server-update-notes">{{ status.latest.releaseNotes }}</pre>
      <progress v-if="status?.state === 'downloading'" :value="progress" max="100" :aria-label="`下载进度 ${progress}%`" />
      <div class="modal-footer server-update-actions">
        <button type="button" class="secondary" :disabled="submitting" @click="details = false">关闭</button>
        <button v-if="status?.supported && !['ready', 'applying', 'downloading'].includes(status.state)" class="secondary" type="button" :disabled="submitting || active" @click="act('check')">{{ status?.state === 'checking' ? '正在检查…' : '检查更新' }}</button>
        <button v-if="status?.state === 'available'" class="primary" type="button" :disabled="submitting" @click="act('download')">下载更新</button>
        <button v-if="status?.state === 'ready'" class="primary" type="button" :disabled="submitting" @click="act('apply')">立即重启</button>
      </div>
    </section>
  </SpringModal>
</template>

<style scoped>
.server-update-banner{display:flex;align-items:center;gap:12px;padding:10px 24px;background:var(--accent-soft);border-bottom:1px solid var(--border);color:var(--text-1);flex-shrink:0}
.server-update-banner>svg{flex-shrink:0;color:var(--accent)}
.server-update-banner.is-error{background:var(--err-bg)}
.server-update-banner.is-error>svg{color:var(--err)}
.server-update-copy{min-width:0;flex:1;font-size:13px}
.server-update-copy p{margin:3px 0 0;color:var(--text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.server-update-banner.is-error .server-update-copy p{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.server-update-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-shrink:0}
.server-update-actions button{display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;margin:0}
.server-update-actions .icon-button{width:var(--control-h);height:var(--control-h);flex-shrink:0}
.server-update-modal{width:min(560px,calc(100vw - 32px))}
.server-update-notes{white-space:pre-wrap;overflow-wrap:anywhere;max-height:40vh;overflow:auto;font:inherit;line-height:1.7;color:var(--text-2);background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);padding:12px;margin:0}
progress{display:block;width:100%;height:6px;margin-top:8px;border:0;border-radius:999px;overflow:hidden;background:var(--surface-3);accent-color:var(--accent)}
progress::-webkit-progress-bar{background:var(--surface-3);border-radius:999px}
progress::-webkit-progress-value{background:var(--accent);border-radius:999px}
@media(max-width:900px){.server-update-banner{padding:10px 16px}}
@media(max-width:600px){.server-update-banner{flex-wrap:wrap;padding:10px 12px;gap:8px}.server-update-copy{flex:1 1 0;min-width:0}.server-update-actions{width:100%;flex-wrap:wrap}.server-update-copy strong{overflow-wrap:anywhere}}
</style>
