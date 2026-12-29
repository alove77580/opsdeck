<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-10。
import { computed, onUnmounted, ref, watch } from 'vue'
import { api, post } from './api'
import { emptyAgentPermissions, type AgentPermissions, type AgentReleaseGrant } from './assistantAgent'

const props = defineProps<{ modelValue: AgentPermissions; disabled: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: AgentPermissions] }>()
type Server = { id: string; name: string; production: boolean; readOnly: boolean }
type Artifact = { id: string; name: string; kind: 'site' | 'jar'; uploadDirs?: string[] }
type Site = { id: string; name: string; valid: boolean; realPath: string; shared: string[] }
type Container = { id: string; name: string; deployable: boolean; state: string }
const servers = ref<Server[]>([]), artifacts = ref<Artifact[]>([])
const discovery = ref<{ sites: Site[]; containers: Container[] } | null>(null)
const capabilities = ref({ codeAvailable: false, codeReason: '正在读取代码工具状态' })
const enabled = ref(false), codeWrite = ref(false), serverId = ref(''), artifactId = ref(''), target = ref('')
const sharedConfirmed = ref(false), uploadDir = ref(''), externalUpload = ref(false)
const loading = ref(false), discovering = ref(false), error = ref(''), expanded = ref(false)
let generation = 0, disposed = false
const artifact = computed(() => artifacts.value.find(item => item.id === artifactId.value))
const server = computed(() => servers.value.find(item => item.id === serverId.value))
const site = computed(() => discovery.value?.sites.find(item => item.id === target.value && item.valid))
const container = computed(() => discovery.value?.containers.find(item => item.name === target.value && item.deployable && item.state === 'running'))
const shared = computed(() => artifact.value?.kind === 'site' && (site.value?.shared.length || 0) > 1)
const grant = computed<AgentReleaseGrant | null>(() => {
  if (!enabled.value || !server.value || server.value.readOnly || !artifact.value || discovering.value) return null
  const base = { serverId: serverId.value, artifactId: artifactId.value, kind: artifact.value.kind, target: target.value }
  if (artifact.value.kind === 'site' && site.value && (!shared.value || sharedConfirmed.value)) return { ...base, expectedRealPath: site.value.realPath, expectedShared: site.value.shared, sharedConfirmed: sharedConfirmed.value }
  if (artifact.value.kind === 'jar' && container.value && (!artifact.value.uploadDirs?.length || uploadDir.value.trim() || externalUpload.value)) return { ...base, expectedContainerId: container.value.id, uploadDir: uploadDir.value.trim(), externalUpload: externalUpload.value }
  return null
})
watch([grant, codeWrite, enabled], () => emit('update:modelValue', { releaseGrant: grant.value, allowCodeWrite: codeWrite.value, ready: !enabled.value || !!grant.value }))
// 会话发送或切换后撤回本轮授权，不沿用上一轮的写入权限。
watch(() => props.modelValue, value => {
  if (!value.releaseGrant && !value.allowCodeWrite && value.ready && (enabled.value || codeWrite.value)) {
    enabled.value = false; codeWrite.value = false; expanded.value = false
  }
})
async function load() {
  if (!expanded.value || loading.value) return
  loading.value = true; error.value = ''
  try {
    const [s, a, c] = await Promise.all([api<Server[]>('/api/servers'), api<Artifact[]>('/api/artifacts'), api<typeof capabilities.value>('/api/ai/agent-capabilities')])
    if (!disposed) { servers.value = s; artifacts.value = a; capabilities.value = c }
  } catch (cause) { if (!disposed) error.value = (cause as Error).message }
  finally { if (!disposed) loading.value = false }
}
async function discover() {
  const token = ++generation
  discovery.value = null; target.value = ''; sharedConfirmed.value = false; error.value = ''
  if (!serverId.value) { discovering.value = false; return }
  discovering.value = true
  try {
    const value = await post<{ sites: Site[]; containers: Container[] }>(`/api/servers/${encodeURIComponent(serverId.value)}/discover`, {})
    if (!disposed && token === generation) discovery.value = value
  } catch (cause) { if (!disposed && token === generation) error.value = (cause as Error).message }
  finally { if (!disposed && token === generation) discovering.value = false }
}
function resetTarget() { target.value = ''; uploadDir.value = ''; externalUpload.value = false; sharedConfirmed.value = false }
function clear() { enabled.value = false; codeWrite.value = false; emit('update:modelValue', emptyAgentPermissions()) }
onUnmounted(() => { disposed = true; generation++ })
</script>

<template>
  <details class="agent-controls" :open="expanded" @toggle="expanded = ($event.target as HTMLDetailsElement).open; void load()">
    <summary>本轮操作权限 <span>{{ enabled || codeWrite ? '已授权操作' : '默认只读查询' }}</span></summary>
    <div class="agent-controls-body">
      <p>读取状态无需授权。下面的写入权限仅随本条消息发送，用完即撤回。</p>
      <label class="agent-check"><input v-model="enabled" type="checkbox" :disabled="disabled || loading" />允许发布选定安装包</label>
      <fieldset v-if="enabled" :disabled="disabled || loading">
        <label>服务器<select v-model="serverId" @change="discover"><option value="">选择服务器</option><option v-for="item in servers" :key="item.id" :value="item.id" :disabled="item.readOnly">{{ item.name }}{{ item.production ? ' · 生产' : '' }}{{ item.readOnly ? ' · 只读' : '' }}</option></select></label>
        <label>安装包<select v-model="artifactId" @change="resetTarget"><option value="">选择已上传的安装包</option><option v-for="item in artifacts" :key="item.id" :value="item.id">{{ item.name }} · {{ item.kind === 'site' ? '前端' : '后端' }}</option></select></label>
        <label>单个发布目标<select v-model="target" :disabled="!discovery || !artifact || discovering" @change="sharedConfirmed = false"><option value="">{{ discovering ? '正在发现目标…' : '选择网站或容器' }}</option><template v-if="artifact?.kind === 'site'"><option v-for="item in discovery?.sites.filter(item => item.valid)" :key="item.id" :value="item.id">{{ item.name }} · {{ item.realPath }}</option></template><template v-else><option v-for="item in discovery?.containers.filter(item => item.deployable && item.state === 'running')" :key="item.id" :value="item.name">{{ item.name }}</option></template></select></label>
        <label v-if="shared" class="agent-check"><input v-model="sharedConfirmed" type="checkbox" />确认共用目录影响：{{ site?.shared.join('、') }}</label>
        <template v-if="artifact?.kind === 'jar'"><label>运行时上传目录<input v-model="uploadDir" placeholder="按项目实际配置填写，例如 /data/uploads" /></label><label class="agent-check"><input v-model="externalUpload" type="checkbox" />上传文件使用外部存储</label></template>
        <p v-if="server?.production" class="agent-warning">这是生产服务器。发送本条消息即授权发布到上方选定目标。</p>
        <p v-if="grant">发布将沿用平台的路径校验、备份和单服务执行流程。</p>
      </fieldset>
      <label class="agent-check" :title="capabilities.codeReason"><input v-model="codeWrite" type="checkbox" :disabled="disabled || !capabilities.codeAvailable" />允许修改当前容器内 OpsDeck 项目源码</label>
      <small v-if="!capabilities.codeAvailable">{{ capabilities.codeReason }}</small>
      <p v-if="error" class="agent-warning" role="alert">{{ error }} <button type="button" @click="load">重新加载</button></p>
      <button v-if="enabled || codeWrite" type="button" :disabled="disabled" @click="clear">撤回本轮授权</button>
    </div>
  </details>
</template>

<style scoped>
.agent-controls{border:1px solid var(--border);border-radius:var(--radius);margin-bottom:8px;font-size:12px;max-height:240px;overflow:auto;background:var(--surface)}
summary{cursor:pointer;padding:8px 10px;color:var(--text-1)}summary span{color:var(--text-3);margin-left:8px}
.agent-controls-body{padding:0 10px 10px;display:grid;gap:8px;color:var(--text-2)}p{margin:0;line-height:1.6}small{color:var(--text-3);overflow-wrap:anywhere}
fieldset{border:0;padding:0;margin:0;display:grid;gap:8px;min-width:0}label{display:grid;gap:4px;min-width:0}select,input:not([type=checkbox]){width:100%;min-width:0;font-size:12px}.agent-check{display:flex;align-items:flex-start;gap:6px;line-height:1.6}.agent-check input{flex-shrink:0;margin-top:3px}.agent-warning{color:var(--warn)}button{font-size:12px;justify-self:start;background:var(--surface-2);color:var(--text-1);padding:4px 8px;border:1px solid var(--border);border-radius:var(--radius)}
</style>
