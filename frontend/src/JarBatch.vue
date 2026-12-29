<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-23。
import Pagination from './Pagination.vue'
import ReleaseSchedulePicker from './ReleaseSchedulePicker.vue'
import { usePagination } from './usePagination'
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { post, uploadArtifact } from './api'
import { flightRequest } from './releaseFlight'
import DirectoryMounts from './DirectoryMounts.vue'
import Icon from './Icon.vue'
import { cancelJarReuse, chooseJarReuse } from './jarReuse'
import type { Artifact, Container, Discovery, Server, Task } from './types'
const props = defineProps<{ server: Server; discovery?: Discovery | null; containers: Container[]; canWrite: boolean; admin: boolean; stale: boolean }>()
const emit = defineEmits<{ task: [id: string] }>()
type Choice = { artifactId: string; uploadDir: string; externalUpload: boolean; ready: boolean }
type Upload = { key: number; file: File; progress: number; artifact?: Artifact; error: string }
const selected = ref<string[]>([])
const choices = reactive<Record<string, Choice>>({})
const uploads = ref<Upload[]>([])
const uploading = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const dragDepth = ref(0)
const submitting = ref(false)
const confirmed = ref(false)
const scheduledFor = ref('')
const error = ref('')
const created = ref<Task[]>([])
let nextKey = 0
const locked = computed(() => uploading.value || submitting.value || props.stale || props.server.readOnly || !props.canWrite)
const selectableContainers = computed(() => props.containers.filter(c => c.deployable && c.state === 'running'))
const targets = computed(() => selectableContainers.value.filter(c => selected.value.includes(c.id)))
const artifacts = computed(() => uploads.value.flatMap(u => u.artifact ? [u.artifact] : []))
const ready = computed(() => targets.value.length > 0 && targets.value.every(c => {
  const choice = choices[c.id]
  const artifact = artifacts.value.find(a => a.id === choice?.artifactId)
  return artifact && choice?.ready && (!artifact.uploadDirs?.length || choice.externalUpload || choice.uploadDir.trim())
}))
function changeArtifact(c: Container) {
  const choice = choices[c.id]!
  const artifact = artifacts.value.find(a => a.id === choice.artifactId)
  choice.uploadDir = artifact?.uploadDirs?.length === 1 ? artifact.uploadDirs[0]! : ''
  choice.externalUpload = true; confirmed.value = false
}
// 只自动绑定唯一的服务名匹配，存在多个版本时必须由用户核对选择。
function matchFiles() {
  for (const c of targets.value) {
    const choice = choices[c.id] ||= { artifactId: '', uploadDir: '', externalUpload: true, ready: false }
    if (choice.artifactId) continue
    const matches = artifacts.value.filter(a => {
      const stem = a.name.replace(/\.jar$/i, '').toLowerCase()
      return [c.name, c.service].filter(Boolean).some(name => {
        const n = name.toLowerCase()
        return stem === n || (stem.startsWith(n + '-') && /^\d/.test(stem.slice(n.length + 1)))
      })
    })
    if (matches.length === 1) { choice.artifactId = matches[0]!.id; changeArtifact(c) }
  }
}
watch(selected, () => { confirmed.value = false; created.value = []; matchFiles() }, { deep: true, flush: 'sync' })
watch(choices, () => { confirmed.value = false }, { deep: true })
watch(() => props.containers, () => { selected.value = []; confirmed.value = false })
async function uploadFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || []); input.value = ''
  await receiveFiles(files)
}
function dragEnter(event: DragEvent) {
  if (!locked.value && event.dataTransfer?.types.includes('Files')) dragDepth.value++
}
function dragOver(event: DragEvent) {
  if (event.dataTransfer) event.dataTransfer.dropEffect = locked.value ? 'none' : 'copy'
}
function dropFiles(event: DragEvent) {
  dragDepth.value = 0
  void receiveFiles(Array.from(event.dataTransfer?.files || []))
}
// 点击选择与拖拽共用校验和上传队列，避免两种入口行为不一致。
async function receiveFiles(files: File[]) {
  dragDepth.value = 0
  if (locked.value || !files.length) return
  error.value = ''; confirmed.value = false; created.value = []
  if (files.some(f => !/\.jar$/i.test(f.name))) { error.value = '请选择 JAR 文件'; return }
  const rows = files.map(file => reactive<Upload>({ key: ++nextKey, file, progress: 0, error: '' }))
  uploads.value.push(...rows); uploading.value = true
  try {
    // 最多同时上传两个文件，单个失败保留其他文件的上传结果。
    let index = 0
    async function worker() {
      while (index < rows.length) {
        const row = rows[index++]!
        try { row.artifact = await uploadArtifact<Artifact>(row.file, value => { row.progress = value }) }
        catch (e) { row.error = (e as Error).message }
      }
    }
    await Promise.all([worker(), worker()]); matchFiles()
  } finally { uploading.value = false }
}
async function run() {
  if (locked.value || !ready.value || !confirmed.value || created.value.length) return
  submitting.value = true; error.value = ''
  try {
    const items = targets.value.map(c => ({ target: c.name, expectedContainerId: c.id, artifactId: choices[c.id]!.artifactId, uploadDir: choices[c.id]!.uploadDir, externalUpload: choices[c.id]!.externalUpload }))
    const reuse = await chooseJarReuse(props.server.id, items)
    if (reuse === null) return
    const result = await flightRequest('jar', '批量发布 ' + items.length + ' 个容器', () => post<Task[]>(`/api/servers/${props.server.id}/jar-batch-release`, {
      scheduledFor: scheduledFor.value || undefined, confirmed: confirmed.value,
      items: items.map(item => ({ ...item, reuseTaskId: reuse[item.target] || '' })),
    }))
    created.value = result; confirmed.value = false
    if (result[0]) emit('task', result[0].id)
  } catch (e) { error.value = (e as Error).message }
  finally { submitting.value = false }
}
onUnmounted(() => { cancelJarReuse(props.server.id) })
const containerPagination = usePagination(selectableContainers, () => props.server.id)
const uploadPagination = usePagination(uploads, () => props.server.id)
// 配置组件跨页保留挂载，不能因翻页清空持久目录映射或改变已确认的就绪状态。
const targetPagination = usePagination(targets, () => props.server.id)
const resultPagination = usePagination(created, () => props.server.id)
</script>

<template>
  <section class="panel batch-panel">
    <div class="section-heading"><div><h3>批量发布 JAR</h3><p>勾选容器，上传多个 JAR，核对对应关系后一次发布。</p></div><span class="badge neutral">已选 {{ selected.length }} 个容器</span></div>
    <div class="batch-services"><label v-for="c in containerPagination.items" :key="c.id" :class="{ selected: selected.includes(c.id) }"><input v-model="selected" type="checkbox" :value="c.id" :disabled="locked || (!selected.includes(c.id) && selected.length >= 50)" /><span>{{ c.name }}<small><span class="running-dot"></span>运行中</small></span><Icon v-if="selected.includes(c.id)" name="check" :size="16" /></label></div>
    <Pagination v-model:page="containerPagination.page" v-model:page-size="containerPagination.pageSize" :total="containerPagination.total" label="可选容器" />
    <p v-if="!selectableContainers.length" class="muted">暂无可发布的运行中容器，请先发现资源并确认部署资料完整。</p>
    <div :class="['batch-upload', { dragging: dragDepth > 0, disabled: locked }]" :aria-busy="uploading" @dragenter.prevent.stop="dragEnter" @dragover.prevent.stop="dragOver" @dragleave.prevent.stop="dragDepth = Math.max(0, dragDepth - 1)" @drop.prevent.stop="dropFiles">
      <span class="upload-symbol"><Icon name="upload" :size="20" /></span>
      <div class="upload-copy"><strong>{{ uploading ? '正在上传 JAR 文件…' : dragDepth > 0 ? '松开鼠标，上传这些 JAR' : '将多个 JAR 文件拖到这里' }}</strong><span>或点击选择文件，支持一次多选、分次添加</span><small>仅支持 .jar · 上传后自动匹配同名服务，可手动调整</small></div>
      <button type="button" class="secondary upload-select" :disabled="locked" @click="fileInput?.click()"><Icon name="plus" :size="16" />选择 JAR 文件</button>
      <input ref="fileInput" class="batch-file-input" type="file" accept=".jar" multiple :disabled="locked" aria-label="选择多个 JAR 文件" @change="uploadFiles" />
    </div>
    <div v-if="uploads.length" class="upload-list"><div v-for="u in uploadPagination.items" :key="u.key" :class="['upload-item', { failed: u.error }]">
      <span class="file-symbol"><Icon :name="u.artifact ? 'check' : 'package'" :size="20" /></span><div class="file-copy"><strong>{{ u.file.name }}</strong><span :class="{ 'inline-error': u.error }">{{ u.error || (u.artifact ? '已上传并校验' : u.progress === 100 ? '正在校验…' : `上传中 ${u.progress}%`) }}</span><progress v-if="!u.artifact && !u.error" :value="u.progress" max="100" :aria-label="`${u.file.name} 上传进度`" /></div><span class="file-type">JAR</span>
    </div></div>
    <Pagination v-model:page="uploadPagination.page" v-model:page-size="uploadPagination.pageSize" :total="uploadPagination.total" label="JAR 上传结果" v-if="uploads.length" />
    <article v-for="c in targets" :key="c.id" v-show="targetPagination.items.some(item => item.id === c.id)" class="batch-target">
      <div class="target-heading"><strong>{{ c.name }}</strong><code>{{ c.jarPath }}</code></div>
      <label>对应 JAR<select v-model="choices[c.id]!.artifactId" :disabled="locked" @change="changeArtifact(c)"><option value="">请选择此容器要发布的 JAR</option><option v-for="a in artifacts" :key="a.id" :value="a.id">{{ a.name }} · #{{ a.id.slice(0, 8) }}</option></select></label>
      <details><summary>上传目录与持久化配置{{ choices[c.id]?.ready ? '（已就绪）' : '（请核对）' }}</summary>
        <label class="batch-check"><input v-model="choices[c.id]!.externalUpload" type="checkbox" :disabled="locked" />已确认使用对象存储或不需要本地上传目录</label>
        <label v-if="!choices[c.id]!.externalUpload">运行时上传目录<input v-model.trim="choices[c.id]!.uploadDir" :disabled="locked" placeholder="无本地上传需求可留空" /></label>
        <p v-if="artifacts.find(a => a.id === choices[c.id]!.artifactId)?.uploadDirs?.length" class="muted">JAR 配置候选：{{ artifacts.find(a => a.id === choices[c.id]!.artifactId)?.uploadDirs?.join('、') }}。请核对运行时实际目录。</p>
        <DirectoryMounts :server-id="server.id" :container="c" :admin="admin" :upload-dir="choices[c.id]!.externalUpload ? '' : choices[c.id]!.uploadDir" :busy="locked" @ready="value => choices[c.id]!.ready = value" />
      </details>
    </article>
    <Pagination v-model:page="targetPagination.page" v-model:page-size="targetPagination.pageSize" :total="targetPagination.total" label="发布配置" v-if="targets.length" />
    <p v-if="targets.length && !ready" class="muted">请为每个容器选择 JAR，并核对上传目录与持久化配置。</p>
    <p class="muted">不同服务并发发布，当前{{ server.jarConcurrency ? '手动上限 ' + server.jarConcurrency : '自动推荐 ' + (discovery?.recommendedJarConcurrency || 1) }} 个；自动模式提交前会重新检测资源。同一容器或 JAR 文件禁止重复提交；单项失败仅恢复该服务，其他任务继续。更新可能短暂中断服务。</p>
    <ReleaseSchedulePicker v-model="scheduledFor" :disabled="locked" /><label class="batch-check"><input v-model="confirmed" type="checkbox" :disabled="locked || !ready" />确认在 {{ server.name }} 发布以上 {{ selected.length }} 个容器及对应 JAR</label>
    <button class="primary" :disabled="locked || !ready || !confirmed || !!created.length" @click="run">{{ submitting ? '正在创建发布任务…' : uploading ? '正在上传 JAR…' : scheduledFor ? '创建定时发布' : '一键发布所选容器' }}</button>
    <p v-if="stale" class="inline-error">资源尚未更新成功，请先重新发现资源。</p><p v-if="error" class="warning" role="alert">{{ error }}</p>
    <div v-if="created.length" class="batch-result"><p>已创建 {{ created.length }} 个发布任务，可在发布记录中查看全部进度。</p><button v-for="task in resultPagination.items" :key="task.id" class="secondary" @click="emit('task', task.id)">{{ task.targetName }} · 查看任务</button><Pagination v-model:page="resultPagination.page" v-model:page-size="resultPagination.pageSize" :total="resultPagination.total" label="批量任务" /></div>
  </section>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：深蓝色值改为令牌，去掉内阴影与大圆角。 */
.batch-panel { padding: 16px; margin-bottom: 16px; }
.batch-panel .section-heading h3 { margin: 0; font-size: 14px; }
.batch-services { display: grid; grid-template-columns: repeat(auto-fill, minmax(208px, 1fr)); gap: 8px; margin: 16px 0; }
.batch-services label { display: flex; align-items: center; gap: 8px; min-width: 0; border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 12px; cursor: pointer; transition: border-color 120ms, background-color 120ms; }
.batch-services label.selected { border-color: var(--accent); background: var(--accent-soft); }
.batch-services label > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.batch-services label > svg { color: var(--accent); flex-shrink: 0; }
.batch-services small { display: flex; align-items: center; gap: 6px; color: var(--text-3); margin-top: 2px; font-size: 12px; }
.running-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }
.batch-services input, .batch-check input { width: auto; accent-color: var(--accent); }
.batch-upload { display: flex; align-items: center; gap: 16px; position: relative; padding: 16px; background: var(--surface-2); border: 1px dashed var(--border-strong); border-radius: var(--radius-lg); transition: border-color 120ms, background-color 120ms; }
.batch-upload.dragging { border-color: var(--accent); background: var(--accent-soft); }
.batch-upload.disabled { opacity: .65; }
.upload-symbol { display: grid; place-items: center; flex-shrink: 0; color: var(--text-3); }
.upload-copy { display: grid; flex: 1; gap: 4px; min-width: 0; }
.upload-copy strong { font-size: 13px; font-weight: 500; color: var(--text-1); }
.upload-copy > span { font-size: 12px; color: var(--text-2); }
.upload-copy small { font-size: 12px; color: var(--text-3); line-height: 1.6; }
.upload-select { flex-shrink: 0; }
.batch-file-input { display: none; }
.upload-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 8px; margin-top: 12px; }
.upload-item { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius); }
.upload-item.failed { border-color: var(--err); background: var(--err-bg); }
.file-symbol { color: var(--text-3); flex-shrink: 0; }
.file-copy { display: grid; flex: 1; min-width: 0; gap: 4px; }
.file-copy strong { font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.file-copy > span { font-size: 12px; color: var(--text-3); }
.file-copy > .inline-error { color: var(--err); }
.file-type { font-size: 12px; color: var(--text-3); }
.file-copy progress { width: 100%; height: 4px; accent-color: var(--accent); }
@media (hover: hover) and (pointer: fine) {
  .batch-services label:has(input:not(:disabled)):hover { border-color: var(--border-strong); }
  .batch-services label.selected:hover { border-color: var(--accent); }
  .batch-upload:not(.disabled):hover { border-color: var(--text-4); }
}
.batch-services label:focus-within, .batch-upload:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 640px) {
  .batch-services { grid-template-columns: 1fr; }
  .batch-upload { flex-wrap: wrap; padding: 12px; gap: 12px; }
  .upload-copy { flex-basis: calc(100% - 36px); }
  .upload-select { width: 100%; justify-content: center; }
}
.batch-target { border-top: 1px solid var(--border); padding-top: 16px; margin-top: 16px; }
.target-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; overflow-wrap: anywhere; }
.batch-target label { display: grid; gap: 4px; font-size: 12px; color: var(--text-2); }
.batch-target details { margin: 12px 0; }
.batch-target summary { cursor: pointer; margin-bottom: 12px; font-size: 12px; color: var(--text-2); }
.batch-check, .batch-target .batch-check { display: flex; align-items: center; gap: 8px; margin: 16px 0; font-size: 13px; color: var(--text-1); }
.batch-result button { margin: 0 8px 8px 0; }
select { width: 100%; }
</style>
