<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-12。
// 独立插件液态玻璃界面：本地 Nginx 可视化管理器（站点表单 / 路径代理 / HTTPS / 源码 / 备份恢复 / 日志探测）
import { computed, onMounted, reactive, ref } from 'vue'
import Icon from '../../shared/Icon.vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import { invoke } from './engine'
const host = (window as any).opsdeckPlugin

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
const message = ref('')
const status = ref<any>(null)
const nginxDirInput = ref('')
const search = ref('')

// 站点可视化表单
const selectedSiteId = ref('')
const isNewSite = ref(true)
const syncHosts = ref(true)
const hostsIp = ref('127.0.0.1')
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
}

function startNewSite() {
  isNewSite.value = true
  selectedSiteId.value = ''
  Object.assign(form, blankSite())
  tab.value = 'form'
}

function duplicateSite() {
  isNewSite.value = true
  selectedSiteId.value = ''
  form.id = ''
  form.file = ''
  form.fileName = ''
  form.managed = true
  form.domains = form.domains ? `${form.domains}.copy` : 'dev.example.test'
  message.value = '已复制为新站点草稿，修改域名后点击「预览并应用」保存'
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
  if (!form.domains.trim()) {
    error.value = '请先填写至少一个域名（server_name）'
    return
  }
  busy.value = true
  error.value = ''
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

async function applySite() {
  busy.value = true
  error.value = ''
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
    if (res.savedPath) {
      const matched = (res.sites || []).find((s: NginxSite) => s.file === res.savedPath)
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
  message.value = ''
  try {
    const res = await invoke('delete-site', { file: form.file, domains: form.domains })
    status.value = res
    message.value = res.output || '站点已删除'
    startNewSite()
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
  <div class="np-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.nginx-manager"
      window-id="main"
      title="本地 Nginx 管理器"
      :subtitle="status?.running ? `运行中 · PID ${(status.pids || []).join(', ')}` : '未运行 · 站点可视化配置与自动校验'"
      icon="globe"
    />

    <div class="np-subbar">
      <div class="np-subbar-left" style="flex:1;min-width:280px">
        <span style="font-size:12px;color:var(--glass-muted);font-weight:600;white-space:nowrap">Nginx 目录</span>
        <input v-model.trim="nginxDirInput" style="flex:1;min-width:200px;max-width:360px;height:32px" placeholder="例如 D:\nginx 或 C:\nginx（含 nginx.exe）" />
        <button class="desktop-secondary np-btn" style="height:32px !important" :disabled="busy" @click="saveDir()">连接目录</button>
        <button class="desktop-secondary np-btn" style="height:32px !important" :disabled="busy" @click="loadStatus()">刷新扫描</button>
      </div>
      <div class="np-subbar-right">
        <button class="desktop-secondary np-btn" style="height:32px !important" :disabled="busy" @click="control('start')">启动</button>
        <button class="desktop-secondary np-btn" style="height:32px !important" :disabled="busy" @click="control('test')">校验 -t</button>
        <button class="desktop-primary np-btn" style="height:32px !important" :disabled="busy" @click="control('reload')">平滑重载</button>
        <button class="desktop-secondary np-btn" style="height:32px !important" :disabled="busy" @click="control('restart')">重启</button>
        <button class="desktop-danger np-btn" style="height:32px !important" :disabled="busy" @click="control('stop')">停止</button>
      </div>
    </div>

    <main class="np-body" style="display:flex;flex-direction:column;gap:12px">
      <div v-if="(status?.instances || []).length" class="np-chip-bar" style="margin:0">
        <span class="np-chip-title">已发现实例：</span>
        <button
          v-for="inst in status.instances"
          :key="inst"
          class="desktop-secondary np-chip-btn"
          @click="nginxDirInput = inst; saveDir()"
        >{{ inst }}</button>
      </div>

      <p v-if="error" class="desktop-error" style="margin:0;white-space:pre-wrap">{{ error }}</p>
      <p v-if="message" class="settings-feedback" style="margin:0">{{ message }}</p>

      <!-- 主双栏工作区：左侧站点列表 + 右侧可视化表单/源码/备份/日志 -->
      <div style="display:grid;grid-template-columns:250px minmax(0,1fr);gap:14px;flex:1;min-height:0">
        <!-- 左侧站点列表 -->
        <aside class="np-glass-card" style="padding:12px;display:flex;flex-direction:column;gap:10px;min-height:0">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <strong style="font-size:13px">站点列表（{{ sites.length }}）</strong>
            <button class="desktop-primary np-btn" style="height:26px;padding:0 10px;font-size:12px" @click="startNewSite()">＋ 新增</button>
          </div>
          <input v-model.trim="search" placeholder="搜索域名、端口或文件名" />
          <div style="flex:1;overflow:auto;display:flex;flex-direction:column;gap:6px">
            <button
              v-for="s in filteredSites"
              :key="s.id"
              class="np-group-item"
              :class="{ active: !isNewSite && selectedSiteId === s.id }"
              style="flex-direction:column;align-items:stretch;gap:3px;padding:9px 10px"
              @click="hydrateSite(s); tab = 'form'"
            >
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <strong style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ s.domains }}</strong>
                <span class="np-pill" :data-tone="s.enabled ? 'normal' : 'unknown'" style="font-size:10px;padding:1px 6px">
                  {{ s.enabled ? (s.tls ? 'HTTPS' : 'HTTP') : '已停用' }}
                </span>
              </div>
              <small style="font-size:11px;color:var(--glass-muted)">
                {{ s.bind }}:{{ s.port }} · {{ s.routes.length }} 条路由 · {{ s.fileName }}
              </small>
            </button>
            <p v-if="!filteredSites.length" style="font-size:12px;color:var(--glass-muted);text-align:center;padding:24px 8px">
              暂无匹配站点，点击右上角「＋ 新增」创建站点
            </p>
          </div>
        </aside>

        <!-- 右侧内容区 -->
        <section class="np-glass-card" style="padding:14px 16px;display:flex;flex-direction:column;gap:12px;min-height:0;overflow:auto">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;border-bottom:1px solid var(--glass-line);padding-bottom:10px">
            <div class="plugin-seg-tabs">
              <button :aria-selected="tab === 'form'" @click="tab = 'form'">站点可视化配置</button>
              <button :aria-selected="tab === 'source'" @click="tab = 'source'">配置源码</button>
              <button :aria-selected="tab === 'history'" @click="tab = 'history'">备份与恢复 ({{ (status?.backups || []).length }})</button>
              <button :aria-selected="tab === 'logs'" @click="tab = 'logs'; loadLogsAndHosts()">错误日志与探测</button>
            </div>
            <span v-if="tab === 'form'" style="font-size:11.5px;color:var(--glass-muted)">
              {{ isNewSite ? '新建独立站点（conf.d/*.conf）' : `${form.fileName} · ${form.managed ? '独立站点' : '主配置只读派生'}` }}
            </span>
          </div>

          <!-- Tab 1：可视化站点配置表单 -->
          <div v-if="tab === 'form'" style="display:flex;flex-direction:column;gap:14px">
            <div style="display:grid;grid-template-columns:2fr 1fr 100px;gap:10px">
              <div class="np-field">
                <label>域名（server_name，多个以空格分隔）</label>
                <input v-model.trim="form.domains" placeholder="例如 dev.opsdeck.test localhost" />
              </div>
              <div class="np-field">
                <label>监听地址</label>
                <input v-model.trim="form.bind" placeholder="127.0.0.1 或 0.0.0.0" />
              </div>
              <div class="np-field">
                <label>监听端口</label>
                <input v-model.number="form.port" type="number" min="1" max="65535" />
              </div>
            </div>

            <!-- HTTPS 协议区块 -->
            <div style="padding:12px;border-radius:12px;background:var(--surface-2);border:1px solid var(--glass-line);display:flex;flex-direction:column;gap:10px">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <strong style="font-size:12.5px">访问协议（HTTPS / TLS）</strong>
                <label class="np-check-inline">
                  <input v-model="form.tls" type="checkbox" @change="if (form.tls && form.port === 80) form.port = 443; else if (!form.tls && form.port === 443) form.port = 80" />
                  <span>启用 HTTPS</span>
                </label>
              </div>
              <div v-if="form.tls" class="np-grid-2">
                <div class="np-field">
                  <label>证书文件路径（ssl_certificate）</label>
                  <input v-model.trim="form.certificate" placeholder="例如 D:/nginx/conf/certs/dev.crt" />
                </div>
                <div class="np-field">
                  <label>私钥文件路径（ssl_certificate_key）</label>
                  <input v-model.trim="form.key" placeholder="例如 D:/nginx/conf/certs/dev.key" />
                </div>
                <label class="np-check-inline">
                  <input v-model="form.redirect" type="checkbox" />
                  <span>HTTP (80) 自动 301 跳转 HTTPS</span>
                </label>
              </div>
            </div>

            <!-- 静态根目录 -->
            <div class="np-grid-2">
              <div class="np-field">
                <label>站点静态根目录（root，可选）</label>
                <input v-model.trim="form.root" placeholder="例如 D:/www/dist（纯反向代理可留空）" />
              </div>
              <div class="np-field">
                <label>默认首页（index）</label>
                <input v-model.trim="form.index" placeholder="index.html index.htm" />
              </div>
            </div>

            <!-- 路径代理可视化列表 -->
            <div style="padding:12px;border-radius:12px;background:var(--surface-2);border:1px solid var(--glass-line);display:flex;flex-direction:column;gap:10px">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <div>
                  <strong style="font-size:12.5px">路径代理规则（Location 路由）</strong>
                  <small style="display:block;font-size:11px;color:var(--glass-muted)">支持反向代理（自动补齐 Host / X-Forwarded-For / WebSocket 头）或静态目录映射</small>
                </div>
                <button class="desktop-secondary np-btn" style="height:26px;padding:0 10px;font-size:12px" @click="addRoute()">＋ 添加路径</button>
              </div>
              <div v-for="(r, idx) in form.routes" :key="idx" style="display:grid;grid-template-columns:130px 1fr 1fr auto auto;gap:8px;align-items:center">
                <input v-model.trim="r.path" placeholder="/ 或 /api/" title="匹配路径" />
                <input v-model.trim="r.proxyPass" placeholder="proxy_pass 如 http://127.0.0.1:8080" title="反向代理地址" />
                <input v-model.trim="r.root" placeholder="或静态目录 root（可选）" title="静态目录" />
                <label class="np-check-inline" title="开启 WebSocket 升级头">
                  <input v-model="r.websocket" type="checkbox" />
                  <span>WS</span>
                </label>
                <button class="desktop-danger np-btn" style="height:28px;padding:0 8px" @click="removeRoute(idx)">删</button>
              </div>
            </div>

            <!-- hosts 联动 -->
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
              <label class="np-check-inline">
                <input v-model="syncHosts" type="checkbox" />
                <span>保存时同步写入本机 hosts</span>
              </label>
              <div v-if="syncHosts" style="display:inline-flex;align-items:center;gap:6px">
                <span style="font-size:12px;color:var(--glass-muted)">指向 IP：</span>
                <input v-model.trim="hostsIp" style="width:120px" />
              </div>
            </div>

            <!-- 底部操作栏 -->
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;border-top:1px solid var(--glass-line);padding-top:12px">
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button v-if="!isNewSite" class="desktop-secondary np-btn" @click="duplicateSite()">复制站点</button>
                <button v-if="!isNewSite && form.managed" class="desktop-secondary np-btn" :disabled="busy" @click="toggleSite()">
                  {{ form.enabled ? '停用站点' : '启用站点' }}
                </button>
                <button v-if="!isNewSite && form.managed" class="desktop-danger np-btn" :disabled="busy" @click="deleteSite()">删除站点</button>
              </div>
              <div style="display:flex;gap:8px;align-items:center">
                <select v-model="applyAction" style="height:32px">
                  <option value="reload">保存、校验并重载</option>
                  <option value="start">保存、校验并启动</option>
                  <option value="save">仅保存并校验</option>
                </select>
                <button class="desktop-primary np-btn" :disabled="busy" @click="previewSite()">预览并应用</button>
              </div>
            </div>
          </div>

          <!-- Tab 2：配置源码编辑 -->
          <div v-else-if="tab === 'source'" style="display:flex;flex-direction:column;gap:10px;flex:1">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <select v-model="activeConfPath" style="flex:1;min-width:220px" @change="openConf(activeConfPath)">
                <option v-for="f in (status?.confFiles || [])" :key="f.path" :value="f.path">
                  {{ f.name }}（{{ f.kind }}）
                </option>
              </select>
              <button class="desktop-secondary np-btn" @click="openConf(activeConfPath)">重新读取</button>
              <button class="desktop-primary np-btn" :disabled="busy || !activeConfPath" @click="saveConf()">自动备份、校验并保存</button>
            </div>
            <textarea v-model="confContent" class="np-textarea" style="flex:1;min-height:400px" spellcheck="false" />
          </div>

          <!-- Tab 3：备份与恢复 -->
          <div v-else-if="tab === 'history'" style="display:flex;flex-direction:column;gap:10px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:12px;color:var(--glass-muted)">恢复到目标文件：</span>
              <select v-model="restoreTarget" style="flex:1;min-width:220px">
                <option v-for="f in (status?.confFiles || [])" :key="f.path" :value="f.path">{{ f.name }}</option>
              </select>
            </div>
            <div v-if="(status?.backups || []).length" class="np-table-wrap" style="max-height:420px">
              <table class="np-table">
                <thead>
                  <tr><th>备份文件名</th><th>大小</th><th>操作</th></tr>
                </thead>
                <tbody>
                  <tr v-for="b in status.backups" :key="b.path">
                    <td><code>{{ b.name }}</code></td>
                    <td>{{ b.size }} B</td>
                    <td>
                      <button class="desktop-secondary np-chip-btn" :disabled="busy" @click="restoreBackup(b.path)">恢复此备份</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-else style="font-size:12px;color:var(--glass-muted);text-align:center;padding:30px">暂无备份记录，每次修改配置都会自动生成备份。</p>
          </div>

          <!-- Tab 4：错误日志与探测 -->
          <div v-else style="display:flex;flex-direction:column;gap:12px">
            <div class="np-inline">
              <input v-model.trim="probeUrl" placeholder="http://127.0.0.1:80" />
              <button class="desktop-primary np-btn" :disabled="busy" @click="runProbe()">连通探测</button>
              <button class="desktop-secondary np-btn" @click="loadLogsAndHosts()">刷新日志与 hosts</button>
            </div>
            <p v-if="probeRes" class="settings-feedback" style="margin:0">
              {{ probeRes.ok ? `连通正常 · HTTP ${probeRes.status} · ${probeRes.ms} ms` : `连接异常 · ${probeRes.error || ('HTTP ' + probeRes.status)}` }}
            </p>
            <div class="np-grid-2">
              <div style="display:flex;flex-direction:column;gap:6px">
                <strong style="font-size:12px">最近 200 行 error.log</strong>
                <pre class="np-pre-box" style="max-height:360px">{{ logContent }}</pre>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px">
                <strong style="font-size:12px">系统 hosts</strong>
                <pre class="np-pre-box" style="max-height:360px">{{ hostsContent }}</pre>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>

    <!-- 预览并应用弹窗 -->
    <div v-if="previewOpen && previewData" style="position:fixed;inset:0;z-index:200;display:grid;place-items:center;background:rgb(0 0 0 / .45);backdrop-filter:blur(8px);padding:20px">
      <div class="np-glass-card" style="width:min(860px,94vw);max-height:86vh;display:flex;flex-direction:column;gap:12px;padding:18px;background:var(--desktop-popover)">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <div>
            <strong style="font-size:15px">预览站点配置变更</strong>
            <small style="display:block;font-size:11.5px;color:var(--glass-muted)">目标文件：{{ previewData.path }}（应用前自动备份并执行 nginx -t，失败自动回滚）</small>
          </div>
          <button class="desktop-secondary np-btn" @click="previewOpen = false">关闭</button>
        </div>
        <div class="np-grid-2" style="flex:1;min-height:0;overflow:auto">
          <div style="display:flex;flex-direction:column;gap:6px">
            <strong style="font-size:12px;color:var(--glass-muted)">变更前</strong>
            <pre class="np-pre-box" style="max-height:420px">{{ previewData.before || '（新建文件）' }}</pre>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">
            <strong style="font-size:12px;color:var(--glass-accent)">变更后（自动生成）</strong>
            <pre class="np-pre-box" style="max-height:420px">{{ previewData.after }}</pre>
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px">
          <button class="desktop-secondary np-btn" @click="previewOpen = false">取消</button>
          <button class="desktop-primary np-btn" :disabled="busy" @click="applySite()">确认应用修改</button>
        </div>
      </div>
    </div>
  </div>
</template>
