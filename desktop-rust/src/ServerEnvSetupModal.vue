<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-27。
// 服务器运行环境探测结果、推荐安装引导与白名单执行弹窗。
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import { api, post } from './api'
import { bytes } from './format'
import type { EnvRecommendation, EnvRecommendationsResponse, Server, Task } from './types'

const props = defineProps<{
  open: boolean
  server: Server | null
  busy?: boolean
}>()

const emit = defineEmits<{
  close: []
  started: [task: Task]
  notify: [message: string, isError?: boolean]
}>()

const loading = ref(false)
const submitting = ref(false)
const error = ref('')
const data = ref<EnvRecommendationsResponse | null>(null)
const selectedIds = ref<string[]>([])
const selectedMirror = ref<'aliyun' | 'tuna' | 'official'>('official')
const confirmed = ref(false)
const dontAutoPrompt = ref(false)
const copiedId = ref('')

const dismissKey = (id: string) => `autoship-env-dismiss-${id}`

function readDismissed(id: string) {
  try {
    return localStorage.getItem(dismissKey(id)) === '1'
  } catch {
    return false
  }
}

function writeDismissed(id: string, value: boolean) {
  try {
    if (value) localStorage.setItem(dismissKey(id), '1')
    else localStorage.removeItem(dismissKey(id))
  } catch {
    // 忽略本地存储不可用。
  }
}

const env = computed(() => data.value?.environment)
const installableItems = computed(() => (data.value?.items || []).filter(item => item.canInstall))
const hasDockerAction = computed(() => selectedIds.value.some(id => id === 'docker' || id === 'compose'))
const selectedItems = computed(() => (data.value?.items || []).filter(item => selectedIds.value.includes(item.id)))
const canSubmit = computed(() => !loading.value && !submitting.value && !props.busy && selectedIds.value.length > 0 && confirmed.value)

function mirrorLabel(id?: string) {
  if (id === 'aliyun') return '阿里云镜像源'
  if (id === 'tuna') return '清华镜像源'
  return '官方源'
}

function regionBadge(region?: string) {
  if (region === 'cn') return { label: '国内网络', cls: 'green' }
  if (region === 'global') return { label: '国际网络', cls: 'purple' }
  return { label: '待确认网络', cls: 'neutral' }
}

function dockerStatusText(status?: string, version?: string) {
  if (status === 'ready') return version ? `已就绪 (${version})` : '已就绪'
  if (status === 'stopped') return '已安装但未启动'
  if (status === 'no_permission') return '已安装但无访问权限'
  return '未安装'
}

function severityBadge(item: EnvRecommendation) {
  if (item.panelManaged) return { label: '面板托管', cls: 'neutral' }
  if (item.status === 'no_permission') return { label: '需修复权限', cls: 'warn' }
  if (item.status === 'stopped') return { label: '待启动', cls: 'warn' }
  if (item.severity === 'recommended') return { label: '推荐', cls: 'green' }
  return { label: '可选', cls: 'neutral' }
}

function displayedManualCommand(item: EnvRecommendation) {
  const raw = item.manualCommand || ''
  if (!raw || item.id !== 'docker') return raw
  // 根据用户当前切换的镜像源即时更新 Docker 参考命令中的仓库地址。
  const baseMap: Record<string, string> = {
    aliyun: 'https://mirrors.aliyun.com/docker-ce/linux',
    tuna: 'https://mirrors.tuna.tsinghua.edu.cn/docker-ce/linux',
    official: 'https://download.docker.com/linux',
  }
  const nextBase = baseMap[selectedMirror.value] || baseMap.official
  return raw
    .replaceAll('https://mirrors.aliyun.com/docker-ce/linux', nextBase)
    .replaceAll('https://mirrors.tuna.tsinghua.edu.cn/docker-ce/linux', nextBase)
    .replaceAll('https://download.docker.com/linux', nextBase)
}

function toggleItem(item: EnvRecommendation) {
  if (!item.canInstall) return
  if (selectedIds.value.includes(item.id)) {
    selectedIds.value = selectedIds.value.filter(id => id !== item.id)
    return
  }
  // 同一互斥组（如 Nginx 与 OpenResty）只保留当前选中项。
  let next = [...selectedIds.value]
  if (item.mutexGroup && data.value) {
    const groupIds = new Set(data.value.items.filter(other => other.mutexGroup === item.mutexGroup).map(other => other.id))
    next = next.filter(id => !groupIds.has(id))
  }
  next.push(item.id)
  selectedIds.value = next
}

async function copyCommand(item: EnvRecommendation) {
  const text = displayedManualCommand(item)
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedId.value = item.id
    emit('notify', `已复制「${item.title}」的参考命令`)
    setTimeout(() => { if (copiedId.value === item.id) copiedId.value = '' }, 1800)
  } catch {
    emit('notify', '复制失败，请手动选中命令复制', true)
  }
}

function formatEnvError(e: unknown) {
  const err = e as { status?: number; message?: string }
  const message = err?.message || '操作失败'
  if (err?.status === 404 || message === '接口不存在') {
    return '当前连接的服务端版本过旧，不支持运行环境检查与推荐安装。请先将服务端升级至 v0.2.90 或更高版本；若已开启本机直连加速，请升级桌面端至最新版本后再试。'
  }
  return message
}

async function load() {
  if (!props.server) return
  const id = props.server.id
  loading.value = true
  error.value = ''
  data.value = null
  confirmed.value = false
  selectedIds.value = []
  dontAutoPrompt.value = readDismissed(id)
  try {
    const res = await api<EnvRecommendationsResponse>(`/api/servers/${encodeURIComponent(id)}/environment/recommendations`)
    if (props.server?.id !== id) return
    data.value = res
    const rec = res.recommendedMirror
    selectedMirror.value = rec === 'aliyun' || rec === 'tuna' || rec === 'official' ? rec : 'official'
    // 默认预选关键推荐项（排除可选 Web 服务和不可执行项）。
    selectedIds.value = res.items.filter(item => item.canInstall && item.severity !== 'optional').map(item => item.id)
  } catch (e) {
    if (props.server?.id === id) error.value = formatEnvError(e)
  } finally {
    if (props.server?.id === id) loading.value = false
  }
}

function handleClose() {
  if (props.server) writeDismissed(props.server.id, dontAutoPrompt.value)
  emit('close')
}

async function submitInstall() {
  if (!props.server || !canSubmit.value) return
  const id = props.server.id
  submitting.value = true
  error.value = ''
  try {
    const task = await post<Task>(`/api/servers/${encodeURIComponent(id)}/environment/install`, {
      actions: selectedIds.value,
      mirror: selectedMirror.value,
      confirmed: true,
    })
    writeDismissed(id, dontAutoPrompt.value)
    emit('notify', '已提交运行环境配置任务，完成后将自动刷新资源状态')
    emit('started', task)
  } catch (e) {
    error.value = formatEnvError(e)
  } finally {
    submitting.value = false
  }
}

watch(() => [props.open, props.server?.id], ([isOpen]) => {
  if (isOpen && props.server) void load()
})

watch(dontAutoPrompt, value => {
  if (props.server) writeDismissed(props.server.id, value)
})
</script>

<template>
  <SpringModal :open="open" :locked="submitting" @close="handleClose">
    <div class="modal large env-setup-modal">
      <div class="modal-heading">
        <div>
          <h2>服务器运行环境检查与推荐安装</h2>
          <p class="env-modal-sub">{{ server?.name || '当前服务器' }}<template v-if="server"> · <code>{{ server.username }}@{{ server.host }}:{{ server.port }}</code></template><span v-if="server?.production" class="badge production-badge">生产环境</span></p>
        </div>
        <button type="button" class="icon-button" aria-label="关闭" :disabled="submitting" @click="handleClose"><Icon name="close" /></button>
      </div>

      <div v-if="loading" class="env-loading">
        <span class="spinner" />
        <span>正在整理环境探测结果与安装建议…</span>
      </div>
      <div v-else-if="error" class="warning env-error">{{ error }}</div>
      <template v-else-if="data && env">
        <section class="env-summary-grid" aria-label="当前探测环境概况">
          <div class="env-stat"><span>系统与架构</span><strong>{{ env.os }} · {{ env.arch }}</strong></div>
          <div class="env-stat"><span>包管理器 / 面板</span><strong>{{ env.packageManager || '未识别' }} · {{ (env.panels || []).join(' / ') || '原生 Linux' }}</strong></div>
          <div class="env-stat"><span>SSH 账号权限</span><strong>{{ env.isRoot ? (env.user && env.user !== 'root' ? `${env.user} · root` : 'root') : `${env.user || '—'} · ${env.canSudo ? '免密 sudo' : '无免密 sudo'}` }}</strong></div>
          <div class="env-stat"><span>Docker 状态</span><strong>{{ dockerStatusText(env.dockerStatus || (env.dockerAvailable ? 'ready' : 'missing'), env.dockerVersion) }}</strong></div>
          <div class="env-stat"><span>Docker Compose</span><strong>{{ env.composeAvailable ? 'v2 已就绪' : '未就绪' }}</strong></div>
          <div class="env-stat"><span>可用空间 / 端口</span><strong>{{ env.diskRootFree ? bytes(env.diskRootFree) : '未知' }} · 80:{{ env.port80InUse ? '占' : '空' }} / 443:{{ env.port443InUse ? '占' : '空' }}</strong></div>
        </section>

        <section v-if="hasDockerAction || data.items.some(i => i.id === 'docker' || i.id === 'compose')" class="env-mirror-box">
          <div class="env-mirror-head">
            <div>
              <strong>安装镜像源</strong>
              <span :class="['badge', regionBadge(data.region).cls]">{{ regionBadge(data.region).label }}</span>
              <span class="muted">默认推荐：{{ mirrorLabel(data.recommendedMirror) }}</span>
            </div>
          </div>
          <p v-if="data.regionReason" class="env-mirror-reason">{{ data.regionReason }}</p>
          <div class="env-mirror-options" role="radiogroup" aria-label="选择软件镜像源">
            <button
              v-for="opt in data.availableMirrors"
              :key="opt.id"
              type="button"
              role="radio"
              :aria-checked="selectedMirror === opt.id"
              :class="['env-mirror-chip', { active: selectedMirror === opt.id }]"
              @click="selectedMirror = opt.id as 'aliyun' | 'tuna' | 'official'"
            >
              <strong>{{ opt.label }}<span v-if="opt.id === data.recommendedMirror" class="env-rec-tag">推荐</span></strong>
              <small>{{ opt.description }}</small>
            </button>
          </div>
        </section>

        <div v-if="!data.items.length" class="env-all-ready">
          <Icon name="check" :size="22" />
          <div>
            <strong>核心运行环境已就绪</strong>
            <p class="muted">Docker、Compose 与 Web 服务均已满足日常发布需求，无需额外安装。</p>
          </div>
        </div>

        <section v-else class="env-item-list" aria-label="推荐安装或修复项">
          <article
            v-for="item in data.items"
            :key="item.id"
            :class="['env-item', { selected: selectedIds.includes(item.id), disabled: !item.canInstall }]"
          >
            <div class="env-item-head">
              <label class="env-item-check">
                <input
                  type="checkbox"
                  :checked="selectedIds.includes(item.id)"
                  :disabled="!item.canInstall || submitting"
                  @change="toggleItem(item)"
                />
                <span>
                  <strong>{{ item.title }}</strong>
                  <span :class="['badge', severityBadge(item).cls]">{{ severityBadge(item).label }}</span>
                </span>
              </label>
              <button
                v-if="item.manualCommand"
                type="button"
                class="text-button env-copy-btn"
                @click="copyCommand(item)"
              >{{ copiedId === item.id ? '已复制' : '复制命令' }}</button>
            </div>
            <p class="env-item-summary">{{ item.summary }}</p>
            <p class="env-item-impact muted">{{ item.impact }}</p>
            <p v-if="item.warning" class="env-item-warning">{{ item.warning }}</p>
            <p v-if="!item.canInstall && item.installBlockedReason" class="env-item-blocked">{{ item.installBlockedReason }}</p>
            <details v-if="item.manualCommand" class="env-item-cmd">
              <summary>查看手动执行命令</summary>
              <code>{{ displayedManualCommand(item) }}</code>
            </details>
          </article>
        </section>

        <div v-if="installableItems.length" class="env-confirm-area">
          <label class="checkbox">
            <input v-model="confirmed" type="checkbox" :disabled="submitting || !selectedItems.length" />
            <span>我已核对选中操作（{{ selectedItems.length ? selectedItems.map(i => i.title).join('、') : '暂未选择' }}），确认仅执行上述白名单步骤，不覆盖已有站点配置，不执行全项目重启。</span>
          </label>
        </div>
      </template>
      <div v-else class="env-loading"><span>尚未获取该服务器的环境探测结果，请先执行一次资源发现。</span></div>

      <div class="modal-footer env-modal-footer">
        <label class="checkbox env-dismiss-check">
          <input v-model="dontAutoPrompt" type="checkbox" :disabled="submitting" />
          <span>本台服务器不再自动弹出</span>
        </label>
        <div class="env-footer-actions">
          <button type="button" class="secondary" :disabled="submitting" @click="handleClose">暂不安装</button>
          <button
            v-if="installableItems.length"
            type="button"
            class="primary"
            :disabled="!canSubmit"
            @click="submitInstall"
          >{{ submitting ? '提交中…' : `执行选中项（${selectedIds.length}）` }}</button>
        </div>
      </div>
    </div>
  </SpringModal>
</template>

<style scoped>
.env-setup-modal{max-width:780px}
.env-modal-sub{margin:4px 0 0;font-size:12px;color:var(--text-3);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.env-loading{display:flex;align-items:center;gap:10px;padding:24px 0;color:var(--text-2);font-size:13px}
.env-error{margin:12px 0}
.env-summary-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:14px 0}
.env-stat{background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:9px 11px;display:flex;flex-direction:column;gap:4px;min-width:0}
.env-stat span{font-size:11px;color:var(--text-3)}
.env-stat strong{font-size:12px;font-weight:600;color:var(--text-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.env-mirror-box{border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--surface-2);margin-bottom:14px}
.env-mirror-head>div{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px}
.env-mirror-reason{font-size:11.5px;color:var(--text-2);margin:6px 0 10px;line-height:1.5}
.env-mirror-options{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.env-mirror-chip{border:1px solid var(--border);background:var(--surface);border-radius:8px;padding:9px 10px;text-align:left;display:flex;flex-direction:column;gap:4px;cursor:pointer;transition:border-color .16s ease,background-color .16s ease}
.env-mirror-chip:hover{border-color:var(--border-strong)}
.env-mirror-chip.active{border-color:var(--text-1);background:color-mix(in srgb,var(--surface-2) 60%,var(--surface))}
.env-mirror-chip strong{font-size:12.5px;display:flex;align-items:center;gap:6px;color:var(--text-1)}
.env-mirror-chip small{font-size:11px;color:var(--text-3);line-height:1.4}
.env-rec-tag{font-size:10px;font-weight:500;padding:0 5px;border-radius:4px;background:var(--ok-bg);color:var(--ok)}
.env-all-ready{display:flex;align-items:center;gap:12px;padding:18px;border:1px solid var(--border);border-radius:10px;background:var(--ok-bg);color:var(--ok);margin:14px 0}
.env-all-ready p{margin:3px 0 0;font-size:12px;color:var(--text-2)}
.env-item-list{display:flex;flex-direction:column;gap:10px;margin-bottom:14px}
.env-item{border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:var(--surface);transition:border-color .16s ease}
.env-item.selected{border-color:var(--text-1)}
.env-item.disabled{background:var(--surface-2)}
.env-item-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.env-item-check{display:flex;align-items:center;gap:8px;cursor:pointer;margin:0}
.env-item-check>span{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px}
.env-item-summary{margin:6px 0 0;font-size:12.5px;color:var(--text-1);line-height:1.5}
.env-item-impact{margin:3px 0 0;font-size:11.5px;line-height:1.45}
.env-item-warning{margin:6px 0 0;font-size:11.5px;color:var(--warn);background:var(--warn-bg);padding:6px 9px;border-radius:6px;line-height:1.45}
.env-item-blocked{margin:6px 0 0;font-size:11.5px;color:var(--text-2);background:var(--surface-2);padding:5px 8px;border-radius:6px}
.env-item-cmd{margin-top:8px}
.env-item-cmd summary{font-size:11.5px;color:var(--text-2);cursor:pointer}
.env-item-cmd code{display:block;margin-top:6px;padding:8px 10px;border-radius:6px;background:var(--surface-2);border:1px solid var(--border);font-size:11px;line-height:1.5;word-break:break-all;white-space:pre-wrap;user-select:all}
.env-copy-btn{font-size:12px;flex-shrink:0}
.env-confirm-area{padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);font-size:12px;line-height:1.5}
.env-modal-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.env-dismiss-check{font-size:12px;color:var(--text-2);margin:0}
.env-footer-actions{display:flex;align-items:center;gap:8px}
@media(max-width:720px){.env-summary-grid,.env-mirror-options{grid-template-columns:1fr}}
</style>
