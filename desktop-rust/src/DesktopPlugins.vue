<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { desktopAction } from './desktopClient'

const props = defineProps<{
  native: boolean
  initialPluginId?: string
  initialChannel?: 'stable' | 'beta' | ''
}>()

const permissionLabels: Record<string, string> = {
  windows: '独立窗口',
  tray: '托盘展示',
  settings: '设置入口',
  secrets: '本机加密凭据',
  storage: '插件数据',
  http: '网络请求',
  notifications: '系统通知',
  audio: '插件提示音',
  confirm: '操作确认',
  localSystem: '本机文件与进程操作',
  background: '后台常驻',
  session: '宿主已登录会话（只读）'
}

interface PluginItem {
  id: string
  manifest: any
  installedManifest?: any
  installedVersion?: string | null
  installDir?: string | null
  enabled: boolean
  background: boolean
  backgroundRecommended?: boolean
  running: boolean
  error?: string
  compatible: boolean
  revoked: boolean
  updateAvailable: boolean
}

const center = ref<{
  busy: boolean
  marketError: string
  operation: { id: string; phase: string; downloaded: number; total: number } | null
  channel: string
  plugins: PluginItem[]
  nodeAvailable: boolean
}>({
  busy: false,
  marketError: '',
  operation: null,
  channel: 'stable',
  plugins: [],
  nodeAvailable: true
})

const tab = ref<'market' | 'installed'>('market')
const query = ref('')
const filter = ref<'all' | 'updates'>('all')
const pending = ref(false)
const statusText = ref('')
const detailItem = ref<PluginItem | null>(null)
const uninstallItem = ref<PluginItem | null>(null)
const clearDataOnUninstall = ref(false)

const installedCount = computed(() => center.value.plugins.filter(p => p.installedVersion).length)
const updatesCount = computed(() => center.value.plugins.filter(p => p.updateAvailable).length)

const visiblePlugins = computed(() => {
  const kw = query.value.trim().toLowerCase()
  return center.value.plugins.filter(item => {
    if (tab.value === 'installed' && !item.installedVersion) return false
    if (filter.value === 'updates' && !item.updateAvailable) return false
    if (!kw) return true
    const hay = `${item.manifest?.name || ''} ${item.manifest?.description || ''} ${item.id}`.toLowerCase()
    return hay.includes(kw)
  })
})

function statusLabel(item: PluginItem) {
  if (!item.installedVersion) return '未安装'
  if (!item.enabled) return '已停用'
  if (item.running) return item.background ? '后台常驻' : '运行中'
  if (item.error) return '运行异常'
  return '已启用 · 按需启动'
}

function statusTone(item: PluginItem) {
  if (!item.installedVersion) return 'idle'
  if (!item.enabled) return 'muted'
  if (item.error) return 'err'
  if (item.running) return 'ok'
  return 'info'
}

function primaryWindowId(item: PluginItem) {
  const mf = item.installedManifest || item.manifest
  const settingsId = mf?.contributes?.settings
  const list = mf?.contributes?.windows || []
  return list.find((w: any) => w.id !== settingsId)?.id || ''
}

function settingsWindowId(item: PluginItem) {
  const mf = item.installedManifest || item.manifest
  return mf?.contributes?.settings || ''
}

function loadPreviewFallback() {
  center.value = { busy: false, marketError: '', operation: null, channel: 'stable', nodeAvailable: true, plugins: [] }
  statusText.value = '请在云舵客户端连接签名插件市场'
}

let pluginStateSeq = 0
let channelReqSeq = 0
let requestedChannel: 'stable' | 'beta' | null = null
async function callPlugin(action: string, extra: Record<string, any> = {}) {
  if (!props.native) {
    loadPreviewFallback()
    return
  }
  const reqSeq = ++pluginStateSeq
  let chSeq = 0
  if (action === 'channel' && (extra.channel === 'stable' || extra.channel === 'beta')) {
    chSeq = ++channelReqSeq
    requestedChannel = extra.channel
  }
  pending.value = true
  statusText.value = ''
  try {
    const result = await desktopAction('plugins', { action, ...extra })
    // 只接受最新请求的状态回写，防止旧的 list/refresh/channel 响应覆盖当前通道与详情。
    if (reqSeq !== pluginStateSeq) return
    if (result?.plugins) {
      center.value = result
      if (detailItem.value) {
        const refreshed = center.value.plugins.find(p => p.id === detailItem.value!.id)
        if (refreshed) detailItem.value = refreshed
      }
    }
    if (action !== 'list') statusText.value = '操作已完成'
  } catch (err) {
    if (reqSeq !== pluginStateSeq) return
    statusText.value = (err as Error).message || '插件操作失败'
  } finally {
    if (chSeq > 0 && chSeq === channelReqSeq) requestedChannel = null
    if (reqSeq === pluginStateSeq) pending.value = false
  }
}

async function importLocalPlugin() {
  if (!props.native) {
    loadPreviewFallback()
    return
  }
  try {
    const picked = await desktopAction<{ path?: string | null }>('pick-file', {
      title: '选择云舵插件包（.opsp）',
      kind: 'opsp'
    })
    const path = picked?.path?.trim()
    if (!path) return
    const prevIds = new Set(center.value.plugins.filter(p => p.installedVersion).map(p => p.id))
    await callPlugin('install-local', { path })
    const newlyInstalled = center.value.plugins.find(p => p.installedVersion && !prevIds.has(p.id))
    if (newlyInstalled) {
      statusText.value = `已从本地包导入 ${newlyInstalled.manifest?.name || newlyInstalled.id} v${newlyInstalled.installedVersion}`
      tab.value = 'installed'
      detailItem.value = newlyInstalled
    }
  } catch (err) {
    statusText.value = (err as Error).message || '本地导入失败'
  }
}

async function installFromDetail(item: PluginItem) {
  await callPlugin('install', { id: item.id })
}

let openPluginSeq = 0
async function openPluginById(id: string, channel?: string) {
  const targetId = id.trim()
  if (!targetId) return
  const seq = ++openPluginSeq
  if (props.native) {
    const effectiveChannel = requestedChannel ?? center.value.channel
    if ((channel === 'stable' || channel === 'beta') && effectiveChannel !== channel) {
      await callPlugin('channel', { channel })
    } else if (!center.value.plugins.length) {
      await callPlugin('refresh')
    }
  }
  if (seq !== openPluginSeq) return
  const found = center.value.plugins.find(p => p.id === targetId)
  if (found) {
    tab.value = 'market'
    detailItem.value = found
  } else if (props.native) {
    await callPlugin('refresh')
    if (seq !== openPluginSeq) return
    const retry = center.value.plugins.find(p => p.id === targetId)
    if (retry) {
      tab.value = 'market'
      detailItem.value = retry
    } else {
      statusText.value = `未在当前通道找到插件：${targetId}`
    }
  }
}

function handleExternalOpenPlugin(event: Event) {
  const detail = (event as CustomEvent<{ id?: string; channel?: string }>).detail
  if (detail?.id) {
    // 立刻使更早的初始化/异步深链目标失效，同时清掉后端缓存避免重复弹出。
    if (props.native) void desktopAction('take-pending-market-plugin').catch(() => {})
    void openPluginById(detail.id, detail.channel)
  }
}

function askUninstall(item: PluginItem) {
  clearDataOnUninstall.value = false
  uninstallItem.value = item
}

async function confirmUninstall() {
  const item = uninstallItem.value
  uninstallItem.value = null
  if (!item) return
  await callPlugin('uninstall', { id: item.id, clearData: clearDataOnUninstall.value })
}

async function syncPlugins() {
  const initSeq = openPluginSeq
  await callPlugin('list')
  if (props.native && !center.value.plugins.length) {
    await callPlugin('refresh')
  }
  // 初始化期间若已收到新的实时深链事件，不再回退使用旧的 initialPluginId。
  if (initSeq !== openPluginSeq) return
  let targetId = props.initialPluginId || ''
  let targetChannel = props.initialChannel || ''
  if (props.native) {
    try {
      const pending = await desktopAction<{ target?: { id?: string; channel?: string } | null }>('take-pending-market-plugin')
      if (initSeq !== openPluginSeq) return
      if (pending?.target?.id) {
        targetId = pending.target.id
        targetChannel = pending.target.channel === 'stable' || pending.target.channel === 'beta' ? pending.target.channel : ''
      }
    } catch { /* 忽略非原生预览或旧状态 */ }
  }
  if (initSeq !== openPluginSeq) return
  if (targetId) {
    await openPluginById(targetId, targetChannel || undefined)
  }
}

watch(() => props.native, (ready) => {
  if (ready) void syncPlugins()
})

onMounted(() => {
  window.addEventListener('yunduo:open-plugin-detail', handleExternalOpenPlugin)
  void syncPlugins()
})

onUnmounted(() => {
  window.removeEventListener('yunduo:open-plugin-detail', handleExternalOpenPlugin)
})
</script>

<template>
  <div class="plugin-center">
    <div class="settings-section-heading first">
      <h3>插件市场</h3>
      <div style="display:flex;align-items:center;gap:8px">
        <button class="desktop-secondary" :disabled="pending || center.busy" @click="importLocalPlugin()">
          <Icon name="upload" :size="14" />
          <span>本地安装</span>
        </button>
        <button class="desktop-secondary" :disabled="pending || center.busy" @click="callPlugin('refresh')">
          <Icon name="refresh" :size="14" />
          <span>刷新市场</span>
        </button>
      </div>
    </div>
    <p class="settings-origin">独立插件通过签名市场安装和更新。已迁出的插件无需重新安装桌面主体；后台常驻按插件能力提供。</p>

    <div class="plugin-toolbar">
      <div class="plugin-seg-tabs" role="tablist" aria-label="插件视图">
        <button role="tab" :aria-selected="tab === 'market'" @click="tab = 'market'">市场</button>
        <button role="tab" :aria-selected="tab === 'installed'" @click="tab = 'installed'">
          已安装 <span class="plugin-tab-count">{{ installedCount }}</span>
        </button>
      </div>
      <div class="plugin-filters">
        <input v-model="query" type="search" placeholder="搜索插件名称或介绍…" aria-label="搜索插件">
        <select :value="center.channel" :disabled="pending || center.busy" aria-label="发布通道" @change="callPlugin('channel', { channel: ($event.target as HTMLSelectElement).value })">
          <option value="stable">稳定版</option>
          <option value="beta">测试版</option>
        </select>
        <select v-model="filter" aria-label="筛选插件">
          <option value="all">全部插件</option>
          <option value="updates">可更新{{ updatesCount ? ` (${updatesCount})` : '' }}</option>
        </select>
      </div>
    </div>

    <p v-if="center.marketError" class="settings-feedback" role="status">{{ center.marketError }}</p>
    <p v-if="statusText" class="settings-origin" style="margin:8px 0 0" role="status">{{ statusText }}</p>

    <div class="plugin-grid">
      <article v-for="item in visiblePlugins" :key="item.id" class="plugin-card">
        <div class="plugin-card-head">
          <span class="plugin-avatar">{{ (item.manifest?.name || item.id).trim().slice(0, 1) }}</span>
          <div class="plugin-card-title">
            <strong>{{ item.manifest?.name || item.id }}</strong>
            <small>{{ item.manifest?.author || '云舵官方' }} · {{ item.installedVersion ? `已安装 v${item.installedVersion}` : `v${item.manifest?.version || '—'}` }}</small>
          </div>
          <span class="plugin-status-pill" :data-tone="statusTone(item)">{{ statusLabel(item) }}</span>
        </div>

        <p class="plugin-desc">{{ item.manifest?.description || '暂无介绍' }}</p>

        <button v-if="item.installDir" type="button" class="plugin-install-path" :title="`点击打开目录：${item.installDir}`" @click="callPlugin('open-dir', { id: item.id })">
          <Icon name="folder" :size="13" />
          <span>{{ item.installDir }}</span>
        </button>

        <div v-if="item.updateAvailable" class="plugin-update-banner">
          可更新至 v{{ item.manifest?.version }}
        </div>
        <p v-if="center.operation?.id === item.id" class="settings-origin">
          {{ center.operation.phase }}{{ center.operation.total ? ` · ${Math.min(100, Math.round(center.operation.downloaded / center.operation.total * 100))}%` : '' }}
        </p>
        <p v-if="!item.compatible" class="plugin-err-text">此版本与当前系统或客户端不兼容。</p>
        <p v-if="item.revoked" class="plugin-err-text">市场版本已撤回，暂停下载安装。</p>
        <p v-if="item.error" class="plugin-err-text">{{ item.error }}</p>

        <label v-if="tab === 'installed' && item.installedVersion" class="plugin-bg-row">
          <span>
            <strong>允许后台常驻</strong>
            <small>{{ item.backgroundRecommended ? '此插件提供后台刷新与提醒，建议开启。' : '关闭后按需启动，节省内存占用。' }}</small>
          </span>
          <input
            type="checkbox"
            :checked="item.background"
            :disabled="pending || center.busy"
            @change="callPlugin('background', { id: item.id, background: ($event.target as HTMLInputElement).checked })"
          >
        </label>

        <div class="plugin-card-actions">
          <button
            v-if="!item.installedVersion || item.updateAvailable"
            class="desktop-primary plugin-btn-sm"
            :disabled="pending || center.busy || !item.compatible || item.revoked"
            @click="callPlugin('install', { id: item.id })"
          >
            {{ item.installedVersion ? '更新插件' : '下载安装' }}
          </button>
          <template v-if="item.installedVersion">
            <button
              v-if="item.enabled && primaryWindowId(item)"
              class="desktop-secondary plugin-btn-sm"
              :disabled="pending || center.busy"
              @click="callPlugin('open', { id: item.id, window: primaryWindowId(item) })"
            >
              打开
            </button>
            <button
              v-if="item.enabled && settingsWindowId(item)"
              class="desktop-secondary plugin-btn-sm"
              :disabled="pending || center.busy"
              @click="callPlugin('open', { id: item.id, window: settingsWindowId(item) })"
            >
              设置
            </button>
            <button
              class="desktop-secondary plugin-btn-sm"
              :disabled="pending || center.busy"
              @click="callPlugin(item.enabled ? 'disable' : 'enable', { id: item.id })"
            >
              {{ item.enabled ? '停用' : '启用' }}
            </button>
          </template>
          <button class="desktop-secondary plugin-btn-sm" @click="detailItem = item">详情与管理</button>
        </div>
      </article>

      <p v-if="!visiblePlugins.length" class="settings-origin" style="padding:18px 4px">
        {{ center.marketError ? '市场暂不可用，已安装插件仍可管理。' : '没有符合条件的插件。' }}
      </p>
    </div>

    <!-- 插件详情浮层 -->
    <div v-if="detailItem" class="desktop-confirm-overlay" @click.self="detailItem = null">
      <div class="desktop-confirm-panel" role="dialog" aria-modal="true">
        <span class="edition-label">插件详情</span>
        <h2>{{ detailItem.manifest?.name || detailItem.id }}</h2>
        <p>{{ detailItem.manifest?.description || '暂无介绍' }}</p>
        <dl class="about-meta-list" style="margin-bottom:18px">
          <div><dt>插件编号</dt><dd>{{ detailItem.id }}</dd></div>
          <div><dt>作者</dt><dd>{{ detailItem.manifest?.author || '云舵官方' }}</dd></div>
          <div><dt>市场版本</dt><dd>v{{ detailItem.manifest?.version || '—' }}</dd></div>
          <div v-if="detailItem.installedVersion"><dt>本机版本</dt><dd>v{{ detailItem.installedVersion }}</dd></div>
          <div v-if="detailItem.installDir"><dt>安装目录</dt><dd style="word-break:break-all">{{ detailItem.installDir }}</dd></div>
          <div><dt>请求能力</dt><dd>{{ (detailItem.manifest?.permissions || []).map((p: string) => permissionLabels[p] || p).join('、') || '无' }}</dd></div>
        </dl>
        <p v-if="detailItem.manifest?.releaseNotes" class="settings-origin" style="margin-bottom:18px">
          <strong>更新说明：</strong>{{ detailItem.manifest.releaseNotes }}
        </p>
        <footer>
          <button v-if="detailItem.installedVersion" class="desktop-secondary plugin-danger-btn" @click="const target = detailItem; detailItem = null; askUninstall(target)">卸载</button>
          <button v-if="detailItem.installDir" class="desktop-secondary" @click="callPlugin('open-dir', { id: detailItem.id })">打开插件目录</button>
          <button
            v-if="!detailItem.installedVersion || detailItem.updateAvailable"
            class="desktop-primary"
            :disabled="pending || center.busy || !detailItem.compatible || detailItem.revoked"
            @click="installFromDetail(detailItem)"
          >
            {{ detailItem.installedVersion ? '更新插件' : '下载安装' }}
          </button>
          <button :class="!detailItem.installedVersion || detailItem.updateAvailable ? 'desktop-secondary' : 'desktop-primary'" @click="detailItem = null">关闭</button>
        </footer>
      </div>
    </div>

    <!-- 卸载确认浮层 -->
    <div v-if="uninstallItem" class="desktop-confirm-overlay" @click.self="uninstallItem = null">
      <div class="desktop-confirm-panel" role="dialog" aria-modal="true">
        <span class="edition-label">卸载插件</span>
        <h2>卸载 {{ uninstallItem.manifest?.name || uninstallItem.id }}？</h2>
        <p>插件程序将被移除。保留配置后，重新安装可继续使用原有规则与数据。</p>
        <label class="storage-migrate-row" style="margin-bottom:20px">
          <input v-model="clearDataOnUninstall" type="checkbox">
          <span>同时清除本机配置与密钥数据</span>
        </label>
        <footer>
          <button class="desktop-secondary" @click="uninstallItem = null">取消</button>
          <button class="desktop-primary" @click="confirmUninstall()">确认卸载</button>
        </footer>
      </div>
    </div>
  </div>
</template>
