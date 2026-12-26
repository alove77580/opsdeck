<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 2026-12-23：统一为 WinShun 风格界面（站点可视化配置 / 路径代理 / HTTPS / 源码 / 备份恢复 / 日志探测）。
import { computed, onMounted, reactive, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import '../../shared/winshun.css'
import { invoke, lookupHostsIp, samePath } from './engine'

interface NginxRoute {
  path: string
  proxyPass: string
  root: string
  websocket: boolean
}

interface NginxSite {
  id: string
  file: string
  fileName: string
  enabled: boolean
  managed: boolean
  blockIndex: number
  domains: string
  bind: string
  port: number
  tls: boolean
  certificate: string
  key: string
  redirect: boolean
  root: string
  index: string
  routes: NginxRoute[]
}

const tab = ref<'form' | 'source' | 'history' | 'logs'>('form')
const busy = ref(false)
const error = ref('')
const warning = ref('')
const message = ref('')
const status = ref<any>(null)
const nginxDirInput = ref('')
const search = ref('')

// 站点可视化表单
const selectedSiteId = ref('')
const isNewSite = ref(true)
const syncHosts = ref(true)
const hostsIp = ref('127.0.0.1')
const hostsIpTouched = ref(false)
const applyAction = ref<'reload' | 'start' | 'save'>('reload')

function blankSite(): NginxSite {
  return {
    id: '',
    file: '',
    fileName: '',
    enabled: true,
    managed: true,
    blockIndex: 0,
    domains: '',
    bind: '127.0.0.1',
    port: 80,
    tls: false,
    certificate: '',
    key: '',
    redirect: false,
    root: '',
    index: 'index.html index.htm',
    routes: [{ path: '/', proxyPass: 'http://127.0.0.1:8080', root: '', websocket: true }]
  }
}

const form = reactive<NginxSite>(blankSite())

// 预览弹窗
const previewOpen = ref(false)
const previewData = ref<{ path: string; before: string; after: string } | null>(null)

// 源码 / 日志 / 探测 / 备份恢复
const activeConfPath = ref('')
const confContent = ref('')
const logContent = ref('')
const hostsContent = ref('')
const probeUrl = ref('http://127.0.0.1:80')
const probeRes = ref<any>(null)
const restoreTarget = ref('')

const sites = computed<NginxSite[]>(() => status.value?.sites || [])
const formReadOnly = computed(() => !isNewSite.value && !form.managed)
const filteredSites = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return sites.value
  return sites.value.filter(
    s => s.domains.toLowerCase().includes(q) || s.fileName.toLowerCase().includes(q) || String(s.port).includes(q)
  )
})

function hydrateSite(site: NginxSite) {
  isNewSite.value = false
  selectedSiteId.value = site.id
  Object.assign(form, {
    ...site,
    routes: (site.routes || []).map(r => ({ ...r }))
  })
  hostsIpTouched.value = false
  hostsIp.value = lookupHostsIp(hostsContent.value, site.domains) || '127.0.0.1'
}

function selectSite(site: NginxSite) {
  error.value = ''
  warning.value = ''
  message.value = ''
  hydrateSite(site)
  tab.value = 'form'
}

function startNewSite() {
  error.value = ''
  warning.value = ''
  message.value = ''
  isNewSite.value = true
  selectedSiteId.value = ''
  hostsIpTouched.value = false
  hostsIp.value = '127.0.0.1'
  Object.assign(form, blankSite())
  tab.value = 'form'
}

function duplicateSite() {
  error.value = ''
  warning.value = ''
  isNewSite.value = true
  selectedSiteId.value = ''
  form.id = ''
  form.file = ''
  form.fileName = ''
  form.managed = true
  form.domains = form.domains ? `${form.domains}.copy` : 'dev.example.test'
  hostsIpTouched.value = false
  hostsIp.value = '127.0.0.1'
  message.value = '已复制为新站点草稿，修改域名后点击「预览并应用」保存'
}

async function openSiteSource() {
  if (!form.file) return
  tab.value = 'source'
  await openConf(form.file)
}

function toggleTls() {
  form.tls = !form.tls
  if (form.tls && form.port === 80) form.port = 443
  else if (!form.tls && form.port === 443) form.port = 80
}

function addRoute() {
  form.routes.push({ path: '/api/', proxyPass: 'http://127.0.0.1:8080', root: '', websocket: false })
}

function removeRoute(idx: number) {
  form.routes.splice(idx, 1)
}

async function loadStatus() {
  error.value = ''
  try {
    const res = await invoke('status')
    status.value = res
    nginxDirInput.value = res.nginxDir || ''
    if (res.confFiles?.length && !activeConfPath.value) {
      activeConfPath.value = res.confFiles[0].path
      restoreTarget.value = res.confFiles[0].path
      await openConf(res.confFiles[0].path)
    }
    if (res.sites?.length && !selectedSiteId.value && isNewSite.value && !form.domains) {
      hydrateSite(res.sites[0])
    } else if (selectedSiteId.value) {
      const updated = (res.sites || []).find((s: NginxSite) => s.id === selectedSiteId.value)
      if (updated) hydrateSite(updated)
    }
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function saveDir() {
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    status.value = await invoke('set-dir', { nginxDir: nginxDirInput.value })
    message.value = '已连接本机 Nginx 目录并重新扫描站点'
    await loadStatus()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function control(action: string) {
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    const res = await invoke('control', { action })
    status.value = res
    message.value = res.output || '命令执行成功'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function previewSite() {
  if (formReadOnly.value) {
    warning.value = '主配置 nginx.conf 中的站点不支持从可视化表单直接保存，请前往「配置源码」修改或点击「复制站点」。'
    return
  }
  if (!form.domains.trim()) {
    error.value = '请先填写至少一个域名（server_name）'
    return
  }
  busy.value = true
  error.value = ''
  warning.value = ''
  try {
    const res = await invoke('save-site', {
      site: { ...form, routes: form.routes.map(r => ({ ...r })) },
      previewOnly: true
    })
    previewData.value = { path: res.path, before: res.before || '', after: res.after || '' }
    previewOpen.value = true
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function refreshHostsOnly() {
  try {
    const hosts = await invoke('read-hosts')
    hostsContent.value = hosts.content || ''
    if (!hostsIpTouched.value && !isNewSite.value && form.domains) {
      hostsIp.value = lookupHostsIp(hostsContent.value, form.domains) || '127.0.0.1'
    }
  } catch {
    // 忽略局部 hosts 读取刷新异常，避免覆盖保存结果提示。
  }
}

async function applySite() {
  if (formReadOnly.value) {
    previewOpen.value = false
    warning.value = '主配置 nginx.conf 中的站点不支持从可视化表单直接保存，请前往「配置源码」修改或点击「复制站点」。'
    return
  }
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    const res = await invoke('save-site', {
      site: { ...form, routes: form.routes.map(r => ({ ...r })) },
      previewOnly: false,
      applyAction: applyAction.value,
      syncHosts: syncHosts.value,
      hostsIp: hostsIp.value
    })
    previewOpen.value = false
    status.value = res
    message.value = res.output || '站点配置已应用'
    if (res.hostsResult) {
      if (!res.hostsResult.ok) {
        warning.value = `Nginx 配置已应用，但本机 hosts 未同步：${res.hostsResult.message}`
      }
      await refreshHostsOnly()
    }
    if (res.savedPath) {
      const list = (res.sites || []) as NginxSite[]
      const matched =
        list.find(s => samePath(s.file, res.savedPath) && s.blockIndex === res.savedBlockIndex) ||
        list.find(s => samePath(s.file, res.savedPath) && s.domains === res.savedDomains && s.port === res.savedPort) ||
        list.find(s => samePath(s.file, res.savedPath))
      if (matched) hydrateSite(matched)
    }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function toggleSite() {
  if (!form.file || !form.managed) return
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    const res = await invoke('toggle-site', { file: form.file })
    status.value = res
    message.value = res.output || '站点状态已切换'
    selectedSiteId.value = ''
    await loadStatus()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function deleteSite() {
  if (!form.file || !form.managed) return
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    const res = await invoke('delete-site', { file: form.file, domains: form.domains })
    status.value = res
    const msg = res.output || '站点已删除'
    const warnMsg = res.hostsResult && !res.hostsResult.ok
      ? `站点已删除，但本机 hosts 清理失败：${res.hostsResult.message}`
      : ''
    if (res.hostsResult) await refreshHostsOnly()
    startNewSite()
    message.value = msg
    warning.value = warnMsg
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function openConf(path: string) {
  activeConfPath.value = path
  try {
    const res = await invoke('read-conf', { path })
    confContent.value = res.content || ''
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function saveConf() {
  if (!activeConfPath.value) return
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    const res = await invoke('save-conf', { path: activeConfPath.value, content: confContent.value })
    status.value = res
    message.value = res.output || '配置源码已保存'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function restoreBackup(backupPath: string) {
  if (!restoreTarget.value) {
    error.value = '请先选择要恢复到的目标配置文件'
    return
  }
  busy.value = true
  error.value = ''
  warning.value = ''
  message.value = ''
  try {
    const res = await invoke('restore-backup', { backupPath, targetPath: restoreTarget.value })
    status.value = res
    message.value = res.output || '已从备份恢复'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function loadLogsAndHosts() {
  try {
    const [logs, hosts] = await Promise.all([invoke('read-logs'), invoke('read-hosts')])
    logContent.value = logs.content || ''
    hostsContent.value = hosts.content || ''
    if (!hostsIpTouched.value && !isNewSite.value && form.domains) {
      hostsIp.value = lookupHostsIp(hostsContent.value, form.domains) || '127.0.0.1'
    }
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function runProbe() {
  busy.value = true
  probeRes.value = null
  try {
    probeRes.value = await invoke('probe', { url: probeUrl.value })
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void loadStatus()
  void loadLogsAndHosts()
})
</script>

<template>
  <div class="ws-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.nginx-manager"
      window-id="main"
      title="本地 Nginx 管理器"
      :subtitle="status?.running ? `运行中 · PID ${(status.pids || []).join(', ')}` : '未运行 · 站点可视化配置与自动校验'"
      icon="globe"
    />

    <div class="ws-toolbar">
      <div class="ws-toolbar-left" style="flex:1;min-width:280px">
        <span class="ws-toolbar-label">Nginx 目录</span>
        <input
          v-model.trim="nginxDirInput"
          class="ws-input"
          style="flex:1;min-width:190px;max-width:340px"
          placeholder="例如 D:\nginx 或 C:\nginx（含 nginx.exe）"
        />
        <button type="button" class="ws-btn" :disabled="busy" @click="saveDir()">
          <Icon name="folder" :size="13" />
          <span>连接目录</span>
        </button>
        <button type="button" class="ws-btn" :disabled="busy" @click="loadStatus()">
          <Icon name="refresh" :size="13" />
          <span>刷新扫描</span>
        </button>
      </div>
      <div class="ws-toolbar-right">
        <span class="ws-tag" :class="status?.running ? 'ok' : ''">
          <span class="ws-dot" :class="{ ok: status?.running }"></span>
          <span>{{ status?.running ? '运行中' : '未运行' }}</span>
        </span>
        <button type="button" class="ws-btn" :disabled="busy" @click="control('start')">启动</button>
        <button type="button" class="ws-btn" :disabled="busy" @click="control('test')">校验 -t</button>
        <button type="button" class="ws-btn primary" :disabled="busy" @click="control('reload')">平滑重载</button>
        <button type="button" class="ws-btn" :disabled="busy" @click="control('restart')">重启</button>
        <button type="button" class="ws-btn danger" :disabled="busy" @click="control('stop')">停止</button>
      </div>
    </div>

    <main class="ws-body fixed">
      <section v-if="(status?.instances || []).length" class="ws-strip">
        <span class="ws-toolbar-label">已发现实例</span>
        <button
          v-for="inst in status.instances"
          :key="inst"
          type="button"
          class="ws-btn sm"
          @click="nginxDirInput = inst; saveDir()"
        >{{ inst }}</button>
      </section>

      <div v-if="error" class="ws-notice error" role="alert">{{ error }}</div>
      <div v-if="warning" class="ws-notice warn" role="alert">{{ warning }}</div>
      <div v-if="message" class="ws-notice ok" role="status">{{ message }}</div>

      <div class="ngx-layout">
        <!-- 左侧站点列表 -->
        <aside class="ws-card pad-sm ngx-side">
          <div class="ngx-side-head">
            <strong>站点列表（{{ sites.length }}）</strong>
            <button type="button" class="ws-btn primary sm" @click="startNewSite()">
              <Icon name="plus" :size="12" />
              <span>新增</span>
            </button>
          </div>
          <input v-model.trim="search" class="ws-input" placeholder="搜索域名、端口或文件名…" />
          <div class="ngx-site-list">
            <button
              v-for="s in filteredSites"
              :key="s.id"
              type="button"
              class="ws-list-item"
              :class="{ active: !isNewSite && selectedSiteId === s.id }"
              @click="selectSite(s)"
            >
              <div class="ngx-site-top">
                <strong class="ngx-site-domain">{{ s.domains }}</strong>
                <span class="ws-tag" :class="s.enabled ? (s.tls ? 'accent' : 'ok') : ''">
                  {{ s.enabled ? (s.tls ? 'HTTPS' : 'HTTP') : '已停用' }}
                </span>
              </div>
              <small class="ws-muted">{{ s.bind }}:{{ s.port }} · {{ s.routes.length }} 条路由 · {{ s.fileName }}</small>
            </button>
            <div v-if="!filteredSites.length" class="ws-empty ngx-empty">
              <small>暂无匹配站点<br>点击右上角「新增」创建</small>
            </div>
          </div>
        </aside>

        <!-- 右侧内容区 -->
        <section class="ws-card pad ngx-main">
          <div class="ngx-tabs-head">
            <div class="ws-seg sm" role="tablist" aria-label="Nginx 管理视图">
              <button type="button" role="tab" :class="{ active: tab === 'form' }" :aria-selected="tab === 'form'" @click="tab = 'form'">站点可视化配置</button>
              <button type="button" role="tab" :class="{ active: tab === 'source' }" :aria-selected="tab === 'source'" @click="tab = 'source'">配置源码</button>
              <button type="button" role="tab" :class="{ active: tab === 'history' }" :aria-selected="tab === 'history'" @click="tab = 'history'">备份与恢复 ({{ (status?.backups || []).length }})</button>
              <button type="button" role="tab" :class="{ active: tab === 'logs' }" :aria-selected="tab === 'logs'" @click="tab = 'logs'; loadLogsAndHosts()">错误日志与探测</button>
            </div>
            <span v-if="tab === 'form'" class="ws-tag" :class="formReadOnly ? 'warn' : ''">
              {{ isNewSite ? '新建独立站点（conf.d/*.conf）' : `${form.fileName} · ${form.managed ? '独立站点' : '主配置只读'}` }}
            </span>
          </div>

          <!-- Tab 1：可视化站点配置表单 -->
          <div v-if="tab === 'form'" class="ngx-tab-body">
            <div v-if="formReadOnly" class="ws-notice warn ngx-readonly-banner" role="status">
              <span>该站点位于主配置 nginx.conf 中，当前表单为只读，避免保存时重复生成 conf.d 配置。如需修改原配置请前往「配置源码」，如需迁移为独立站点可点击「复制站点」。</span>
              <button type="button" class="ws-btn sm" @click="openSiteSource()">打开 nginx.conf 源码</button>
            </div>
            <fieldset class="ngx-fieldset" :disabled="formReadOnly">
            <div class="ngx-listen-grid">
              <div class="ws-field">
                <label>域名（server_name，多个以空格分隔）</label>
                <input v-model.trim="form.domains" class="ws-input" placeholder="例如 dev.opsdeck.test localhost" />
              </div>
              <div class="ws-field">
                <label>监听地址</label>
                <input v-model.trim="form.bind" class="ws-input" placeholder="127.0.0.1 或 0.0.0.0" />
              </div>
              <div class="ws-field">
                <label>监听端口</label>
                <input v-model.number="form.port" class="ws-input" type="number" min="1" max="65535" />
              </div>
            </div>

            <!-- HTTPS 协议区块 -->
            <div class="ws-subpanel">
              <div class="ws-section-title">
                <span>访问协议（HTTPS / TLS）</span>
                <button type="button" role="switch" class="ws-switch" :class="{ checked: form.tls }" :aria-checked="form.tls" @click="toggleTls()">
                  <span class="ws-switch-track"><span class="ws-switch-knob"></span></span>
                  <span>启用 HTTPS</span>
                </button>
              </div>
              <div v-if="form.tls" class="ws-grid-2">
                <div class="ws-field">
                  <label>证书文件路径（ssl_certificate）</label>
                  <input v-model.trim="form.certificate" class="ws-input" placeholder="例如 D:/nginx/conf/certs/dev.crt" />
                </div>
                <div class="ws-field">
                  <label>私钥文件路径（ssl_certificate_key）</label>
                  <input v-model.trim="form.key" class="ws-input" placeholder="例如 D:/nginx/conf/certs/dev.key" />
                </div>
                <button type="button" role="switch" class="ws-switch" :class="{ checked: form.redirect }" :aria-checked="form.redirect" @click="form.redirect = !form.redirect">
                  <span class="ws-switch-track"><span class="ws-switch-knob"></span></span>
                  <span>HTTP (80) 自动 301 跳转 HTTPS</span>
                </button>
              </div>
            </div>

            <!-- 静态根目录 -->
            <div class="ws-grid-2">
              <div class="ws-field">
                <label>站点静态根目录（root，可选）</label>
                <input v-model.trim="form.root" class="ws-input" placeholder="例如 D:/www/dist（纯反向代理可留空）" />
              </div>
              <div class="ws-field">
                <label>默认首页（index）</label>
                <input v-model.trim="form.index" class="ws-input" placeholder="index.html index.htm" />
              </div>
            </div>

            <!-- 路径代理可视化列表 -->
            <div class="ws-subpanel">
              <div class="ws-section-title">
                <div>
                  <span>路径代理规则（Location 路由）</span>
                  <small>支持反向代理（自动补齐 Host / X-Forwarded-For / WebSocket 头）或静态目录映射</small>
                </div>
                <button type="button" class="ws-btn sm" @click="addRoute()">
                  <Icon name="plus" :size="12" />
                  <span>添加路径</span>
                </button>
              </div>
              <div v-for="(r, idx) in form.routes" :key="idx" class="ngx-route-row">
                <input v-model.trim="r.path" class="ws-input" placeholder="/ 或 /api/" title="匹配路径" />
                <input v-model.trim="r.proxyPass" class="ws-input" placeholder="proxy_pass 如 http://127.0.0.1:8080" title="反向代理地址" />
                <input v-model.trim="r.root" class="ws-input" placeholder="或静态目录 root（可选）" title="静态目录" />
                <button type="button" role="switch" class="ws-switch" :class="{ checked: r.websocket }" :aria-checked="r.websocket" title="开启 WebSocket 升级头" @click="r.websocket = !r.websocket">
                  <span class="ws-switch-track"><span class="ws-switch-knob"></span></span>
                  <span>WS</span>
                </button>
                <button type="button" class="ws-btn danger sm" @click="removeRoute(idx)">删</button>
              </div>
            </div>

            <!-- hosts 联动 -->
            <div class="ngx-hosts-row">
              <button type="button" role="switch" class="ws-switch" :class="{ checked: syncHosts }" :aria-checked="syncHosts" @click="syncHosts = !syncHosts">
                <span class="ws-switch-track"><span class="ws-switch-knob"></span></span>
                <span>保存时同步写入本机 hosts</span>
              </button>
              <div v-if="syncHosts" class="ngx-hosts-ip">
                <span class="ws-muted">指向 IP</span>
                <input v-model.trim="hostsIp" class="ws-input" style="width:128px" @input="hostsIpTouched = true" />
              </div>
            </div>
            </fieldset>

            <!-- 底部操作栏 -->
            <div class="ngx-form-foot">
              <div class="ngx-foot-left">
                <button v-if="!isNewSite" type="button" class="ws-btn" @click="duplicateSite()">复制站点</button>
                <button v-if="!isNewSite && form.managed" type="button" class="ws-btn" :disabled="busy" @click="toggleSite()">
                  {{ form.enabled ? '停用站点' : '启用站点' }}
                </button>
                <button v-if="!isNewSite && form.managed" type="button" class="ws-danger-link" :disabled="busy" @click="deleteSite()">删除站点</button>
              </div>
              <div class="ngx-foot-right">
                <select v-model="applyAction" class="ws-select" style="width:156px" aria-label="保存后操作" :disabled="formReadOnly">
                  <option value="reload">保存、校验并重载</option>
                  <option value="start">保存、校验并启动</option>
                  <option value="save">仅保存并校验</option>
                </select>
                <button type="button" class="ws-btn primary" :disabled="busy || formReadOnly" @click="previewSite()">预览并应用</button>
              </div>
            </div>
          </div>

          <!-- Tab 2：配置源码编辑 -->
          <div v-else-if="tab === 'source'" class="ngx-tab-body ngx-stretch">
            <div class="ngx-inline-bar">
              <select v-model="activeConfPath" class="ws-select" style="flex:1;min-width:220px" @change="openConf(activeConfPath)">
                <option v-for="f in (status?.confFiles || [])" :key="f.path" :value="f.path">
                  {{ f.name }}（{{ f.kind }}）
                </option>
              </select>
              <button type="button" class="ws-btn" @click="openConf(activeConfPath)">
                <Icon name="refresh" :size="13" />
                <span>重新读取</span>
              </button>
              <button type="button" class="ws-btn primary" :disabled="busy || !activeConfPath" @click="saveConf()">自动备份、校验并保存</button>
            </div>
            <textarea v-model="confContent" class="ws-textarea ngx-conf-area" spellcheck="false"></textarea>
          </div>

          <!-- Tab 3：备份与恢复 -->
          <div v-else-if="tab === 'history'" class="ngx-tab-body ngx-stretch">
            <div class="ngx-inline-bar">
              <span class="ws-toolbar-label">恢复到目标文件</span>
              <select v-model="restoreTarget" class="ws-select" style="flex:1;min-width:220px">
                <option v-for="f in (status?.confFiles || [])" :key="f.path" :value="f.path">{{ f.name }}</option>
              </select>
            </div>
            <div v-if="(status?.backups || []).length" class="ws-table-wrap ngx-table-fill">
              <table class="ws-table">
                <thead>
                  <tr><th>备份文件名</th><th style="width:120px">大小</th><th style="width:120px;text-align:right">操作</th></tr>
                </thead>
                <tbody>
                  <tr v-for="b in status.backups" :key="b.path">
                    <td class="ws-mono">{{ b.name }}</td>
                    <td>{{ b.size }} B</td>
                    <td style="text-align:right">
                      <button type="button" class="ws-btn sm" :disabled="busy" @click="restoreBackup(b.path)">恢复此备份</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="ws-empty" style="flex:1">
              <span class="ws-empty-icon"><Icon name="archive" :size="20" /></span>
              <strong>暂无备份记录</strong>
              <small>每次修改配置都会自动生成备份，方便一键回滚。</small>
            </div>
          </div>

          <!-- Tab 4：错误日志与探测 -->
          <div v-else class="ngx-tab-body ngx-stretch">
            <div class="ngx-inline-bar">
              <input v-model.trim="probeUrl" class="ws-input" style="flex:1;min-width:220px" placeholder="http://127.0.0.1:80" />
              <button type="button" class="ws-btn primary" :disabled="busy" @click="runProbe()">连通探测</button>
              <button type="button" class="ws-btn" @click="loadLogsAndHosts()">
                <Icon name="refresh" :size="13" />
                <span>刷新日志与 hosts</span>
              </button>
            </div>
            <div v-if="probeRes" class="ws-notice" :class="probeRes.ok ? 'ok' : 'error'">
              {{ probeRes.ok ? `连通正常 · HTTP ${probeRes.status} · ${probeRes.ms} ms` : `连接异常 · ${probeRes.error || ('HTTP ' + probeRes.status)}` }}
            </div>
            <div class="ws-grid-2 ngx-log-grid">
              <div class="ngx-log-col">
                <span class="ws-toolbar-label">最近 200 行 error.log</span>
                <pre class="ws-pre ngx-log-pre">{{ logContent || '（暂无错误日志）' }}</pre>
              </div>
              <div class="ngx-log-col">
                <span class="ws-toolbar-label">系统 hosts</span>
                <pre class="ws-pre ngx-log-pre">{{ hostsContent || '（未读取到 hosts）' }}</pre>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>

    <!-- 预览并应用弹窗 -->
    <div v-if="previewOpen && previewData" class="ws-modal-backdrop">
      <div class="ws-modal">
        <div class="ngx-modal-head">
          <div>
            <strong>预览站点配置变更</strong>
            <small class="ws-muted" style="display:block;margin-top:2px">目标文件：{{ previewData.path }}（应用前自动备份并执行 nginx -t，失败自动回滚）</small>
          </div>
          <button type="button" class="ws-btn sm" @click="previewOpen = false">关闭</button>
        </div>
        <div class="ws-grid-2 ngx-modal-grid">
          <div class="ngx-log-col">
            <span class="ws-toolbar-label">变更前</span>
            <pre class="ws-pre ngx-modal-pre">{{ previewData.before || '（新建文件）' }}</pre>
          </div>
          <div class="ngx-log-col">
            <span class="ws-toolbar-label" style="color:var(--ws-accent)">变更后（自动生成）</span>
            <pre class="ws-pre ngx-modal-pre">{{ previewData.after }}</pre>
          </div>
        </div>
        <div class="ngx-modal-foot">
          <button type="button" class="ws-btn" @click="previewOpen = false">取消</button>
          <button type="button" class="ws-btn primary" :disabled="busy" @click="applySite()">确认应用修改</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ngx-layout {
  display: grid;
  grid-template-columns: 256px minmax(0, 1fr);
  gap: 12px;
  flex: 1;
  min-height: 0;
}

@media (max-width: 900px) {
  .ngx-layout {
    grid-template-columns: 1fr;
    overflow: auto;
  }
}

.ngx-side {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow: hidden;
}

.ngx-side-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ngx-side-head strong {
  font-size: 13px;
  font-weight: 600;
}

.ngx-site-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ngx-site-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ngx-site-domain {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ngx-empty {
  padding: 24px 8px;
}

.ngx-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow: hidden;
}

.ngx-tabs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 11px;
  border-bottom: 1px solid var(--ws-border);
  flex-shrink: 0;
}

.ngx-tab-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-right: 2px;
}

.ngx-tab-body.ngx-stretch {
  overflow: hidden;
}

.ngx-listen-grid {
  display: grid;
  grid-template-columns: 2fr 1fr 110px;
  gap: 10px;
}

@media (max-width: 720px) {
  .ngx-listen-grid {
    grid-template-columns: 1fr;
  }
}

.ngx-route-row {
  display: grid;
  grid-template-columns: 124px 1fr 1fr auto auto;
  gap: 8px;
  align-items: center;
}

@media (max-width: 780px) {
  .ngx-route-row {
    grid-template-columns: 1fr 1fr;
  }
}

.ws-notice.warn {
  border-color: var(--ws-warn-border);
  background: var(--ws-warn-soft);
  color: var(--ws-warn);
}

.ngx-readonly-banner {
  align-items: center;
  flex-wrap: wrap;
}

.ngx-fieldset {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

.ngx-fieldset:disabled {
  opacity: 0.72;
}

.ngx-hosts-row {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.ngx-hosts-ip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.ngx-form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 12px;
  margin-top: 4px;
  border-top: 1px solid var(--ws-border);
}

.ngx-foot-left,
.ngx-foot-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ngx-inline-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.ngx-conf-area {
  flex: 1;
  min-height: 280px;
  width: 100%;
  resize: none;
}

.ngx-table-fill {
  flex: 1;
  min-height: 0;
}

.ngx-log-grid {
  flex: 1;
  min-height: 0;
}

.ngx-log-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
}

.ngx-log-pre {
  flex: 1;
  min-height: 180px;
}

.ngx-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.ngx-modal-head strong {
  font-size: 14.5px;
  font-weight: 600;
}

.ngx-modal-grid {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.ngx-modal-pre {
  max-height: 420px;
  min-height: 180px;
}

.ngx-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
