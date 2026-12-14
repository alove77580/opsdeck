<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-15。2026-11-04 按重设计方案统一样式。
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import { api, post } from './api'
import { canOptimizeTrainingScript, optimizeTrainingScript } from './trainingScript'
import type { Server, Task } from './types'
type Binding = { id: string; name: string; path: string }
type Source = { content: string; revision: string; exists: boolean; path: string }
const props = defineProps<{ server: Server; canWrite: boolean }>()
const emit = defineEmits<{ task: [id: string] }>()
const base = '/api/servers/' + props.server.id + '/scripts'
const scripts = ref<Binding[]>([])
const selected = ref<Binding>()
const name = ref('')
const path = ref('')
const content = ref('')
const original = ref('')
const revision = ref('')
const exists = ref(false)
const message = ref('')
const error = ref(false)
const busy = ref(false)
const bindingOpen = ref(false)
const search = ref('')
const tab = ref<'source' | 'run'>('source')
const fileInput = ref<HTMLInputElement | null>(null)
const dragDepth = ref(0)
const importing = ref(false)
const importedFile = ref<{ name: string; size: number }>()
const pendingImport = ref<{ name: string; size: number; content: string }>()
const filteredScripts = computed(() => scripts.value.filter(item => (item.name + item.path).toLowerCase().includes(search.value.toLowerCase())))
const lineCount = computed(() => content.value.split('\n').length)
const profile = ref('microservices')
const action = ref('start')
const targets = ref('')
const args = ref('')
const timeout = ref(1800)
const confirmed = ref(false)
const buildParallel = ref(2)
const optimizable = computed(() => canOptimizeTrainingScript(content.value))
function optimize() { try { content.value = optimizeTrainingScript(content.value, buildParallel.value); confirmed.value = false; message.value = '已生成优化草稿，请审阅后备份并保存；原脚本的配置保持在当前内容中'; error.value = false } catch (e) { message.value = (e as Error).message; error.value = true } }
const dirty = computed(() => content.value !== original.value)
const writable = computed(() => props.canWrite && !props.server.readOnly)
const lines = (value: string) => value.split(/\r?\n/).map(x => x.trim()).filter(Boolean)
const runArgs = computed(() => profile.value === 'microservices' ? [action.value, ...lines(targets.value)] : lines(args.value))
async function perform(fn: () => Promise<void>) { if (busy.value) return; busy.value = true; message.value = ''; error.value = false; try { await fn() } catch (e) { message.value = (e as Error).message; error.value = true } finally { busy.value = false } }
async function load() { scripts.value = await api<Binding[]>(base) }
async function select(binding: Binding) { await perform(async () => { const result = await post<Source>(base + '/' + binding.id + '/read'); selected.value = binding; importedFile.value = undefined; tab.value = 'source'; revision.value = result.revision; exists.value = result.exists; original.value = result.content; content.value = result.exists ? result.content : '#!/usr/bin/env bash\nset -Eeuo pipefail\n\n'; profile.value = result.content.includes('start_all() {') && result.content.includes('resolve_jar_targets') ? 'microservices' : 'custom'; confirmed.value = false }) }
async function bind() { await perform(async () => { const result = await post<Binding>(base, { name: name.value, path: path.value }); await load(); name.value = ''; path.value = ''; bindingOpen.value = false; message.value = '路径已绑定，可选择后读取或创建脚本'; selected.value = undefined; revision.value = ''; content.value = ''; original.value = ''; exists.value = false; scripts.value = [result, ...scripts.value.filter(x => x.id !== result.id)] }) }
async function save() { if (!selected.value) return; await perform(async () => { const result = await post<{ revision: string; backup: string }>(base + '/' + selected.value!.id + '/content', { content: content.value, revision: revision.value }); content.value = content.value.replace(/\r\n/g, '\n'); revision.value = result.revision; original.value = content.value; exists.value = true; confirmed.value = false; message.value = result.backup ? '脚本已保存，旧内容备份：' + result.backup : '脚本已创建并通过 Bash 语法检查' }) }
async function unbind() { if (!selected.value) return; await perform(async () => { await api(base + '/' + selected.value!.id, { method: 'DELETE' }); selected.value = undefined; revision.value = ''; await load(); message.value = '已解除绑定，服务器文件保留' }) }
async function run() { if (!selected.value) return; await perform(async () => { const task = await post<Task>(base + '/' + selected.value!.id + '/run', { args: runArgs.value, revision: revision.value, timeout: timeout.value, confirmed: confirmed.value }); confirmed.value = false; message.value = '执行任务已创建'; emit('task', task.id) }) }
// 文件只导入本地编辑草稿，仍需显式保存才能写入服务器。
function applyImport(file: { name: string; size: number; content: string }) {
  content.value = file.content
  importedFile.value = { name: file.name, size: file.size }
  pendingImport.value = undefined
  confirmed.value = false
  tab.value = 'source'
  error.value = false
  message.value = '已导入本地草稿，请核对后保存'
}
async function receiveFiles(files: FileList | null) {
  dragDepth.value = 0
  if (!writable.value || busy.value || importing.value || pendingImport.value || !selected.value || !files?.length) return
  importing.value = true
  message.value = ''
  try {
    if (files.length !== 1) throw new Error('每次只能导入一个 .sh 脚本')
    const file = files[0]!
    if (!/\.sh$/i.test(file.name)) throw new Error('仅支持 .sh 脚本文件')
    if (file.size > 65536) throw new Error('脚本不能超过 64 KiB')
    if (!file.size) throw new Error('脚本文件为空，请选择有内容的脚本')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
    catch { throw new Error('脚本不是有效的 UTF-8 文本，请转换编码后重试') }
    if (text.includes('\0')) throw new Error('文件包含二进制内容，无法作为脚本导入')
    const draft = { name: file.name, size: file.size, content: text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') }
    // 读取成功后再确认替换，取消时保留原草稿。
    if (dirty.value) pendingImport.value = draft
    else applyImport(draft)
  } catch (e) { message.value = (e as Error).message; error.value = true }
  finally { importing.value = false; if (fileInput.value) fileInput.value.value = '' }
}
function dragEnter(event: DragEvent) {
  if (writable.value && !busy.value && !importing.value && event.dataTransfer?.types.includes('Files')) dragDepth.value++
}
function beforeUnload(event: BeforeUnloadEvent) { if (dirty.value) event.preventDefault() }
function moveTab(event: KeyboardEvent, value: 'source' | 'run') {
  tab.value = value
  const tabs = (event.currentTarget as HTMLElement).parentElement
  ;(tabs?.querySelector(value === 'source' ? '#script-source-tab' : '#script-run-tab') as HTMLElement)?.focus()
}
// 内容和执行条件变动后，原来的人工确认立即失效。
watch([content, profile, action, targets, args, timeout], () => { confirmed.value = false }, { flush: 'sync' })
onMounted(() => { window.addEventListener('beforeunload', beforeUnload); void perform(load) })
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
</script>
<template>
  <section class="scripts-workspace">
    <div class="section-heading scripts-heading"><div><h2>远程脚本</h2></div><button class="primary" :disabled="busy || importing || dirty || !writable" @click="bindingOpen = true"><Icon name="plus" :size="16" />绑定脚本</button></div>
    <div v-if="message" :class="['script-feedback', { error }]" :role="error ? 'alert' : 'status'"><Icon :name="error ? 'shield' : 'check'" :size="18" /><span>{{ message }}</span></div>
    <div class="script-layout panel">
      <aside class="script-list"><div class="script-list-heading"><strong>脚本库</strong><span class="badge neutral">{{ scripts.length }}</span></div><input v-model="search" class="script-search" aria-label="搜索脚本" placeholder="搜索名称或路径" /><div class="script-items"><button v-for="script in filteredScripts" :key="script.id" class="script-item" :class="{ chosen: selected?.id === script.id }" :aria-pressed="selected?.id === script.id" :disabled="busy || importing || dirty || !!pendingImport" @click="select(script)"><Icon name="terminal" :size="18" /><span><strong>{{ script.name }}</strong><small>{{ script.path }}</small></span></button></div><p v-if="!filteredScripts.length" class="script-list-empty">{{ scripts.length ? '没有匹配的脚本' : '尚未绑定脚本' }}</p><p class="script-list-note"><Icon name="server" :size="15" />{{ server.name }}<span>{{ writable ? '可编辑与执行' : '只读模式' }}</span></p></aside>
      <div v-if="selected" class="script-editor">
        <div class="script-editor-heading"><div><div class="script-title"><h3>{{ selected.name }}</h3><span class="badge" :class="dirty ? 'interrupted' : 'neutral'">{{ dirty ? '未保存' : exists ? '已同步' : '待创建' }}</span></div><code>{{ selected.path }}</code></div><button class="text-button" :disabled="busy || importing || dirty || !writable" @click="unbind">解除绑定</button></div>
        <div class="script-tabs" role="tablist" aria-label="脚本工作区"><button id="script-source-tab" role="tab" :aria-selected="tab === 'source'" aria-controls="script-source-panel" :tabindex="tab === 'source' ? 0 : -1" :class="{ active: tab === 'source' }" @click="tab = 'source'" @keydown.right.prevent="moveTab($event, 'run')" @keydown.left.prevent="moveTab($event, 'run')">脚本内容</button><button id="script-run-tab" role="tab" :aria-selected="tab === 'run'" aria-controls="script-run-panel" :tabindex="tab === 'run' ? 0 : -1" :class="{ active: tab === 'run' }" @click="tab = 'run'" @keydown.left.prevent="moveTab($event, 'source')" @keydown.right.prevent="moveTab($event, 'source')">执行设置</button></div>
        <div v-show="tab === 'source'" id="script-source-panel" role="tabpanel" aria-labelledby="script-source-tab">
          <div v-if="writable" class="script-dropzone" :class="{ dragging: dragDepth > 0, disabled: busy || importing }" @dragenter.prevent="dragEnter" @dragover.prevent @dragleave.prevent="dragDepth = Math.max(0, dragDepth - 1)" @drop.prevent="receiveFiles($event.dataTransfer?.files || null)"><span class="script-drop-icon"><Icon name="upload" :size="20" /></span><div><strong>{{ importing ? '正在读取脚本…' : dragDepth ? '松开以导入脚本' : '拖拽 .sh 脚本到这里' }}</strong><p>{{ importedFile ? importedFile.name + ' · ' + importedFile.size + ' B' + (dirty ? ' · 已导入草稿' : ' · 与服务器内容一致') : 'UTF-8 文本，最大 64 KiB；导入后需手动保存' }}</p></div><button type="button" class="secondary" :disabled="busy || importing" @click="fileInput?.click()">选择文件</button><input ref="fileInput" class="upload-input" type="file" accept=".sh" aria-label="导入本机脚本" :disabled="busy || importing" @change="receiveFiles(($event.target as HTMLInputElement).files)" /></div>
          <div v-if="optimizable && writable" class="training-optimize"><div><strong>培训脚本优化</strong><p>生成先并行构建、再统一更新的草稿，审阅保存后生效。</p></div><label>并行数<input v-model.number="buildParallel" type="number" min="1" max="8" /></label><button class="secondary" :disabled="busy || importing" @click="optimize">生成优化草稿</button></div>
          <div class="script-code"><div class="script-code-bar"><span><Icon name="terminal" :size="15" />Bash</span><span>{{ lineCount }} 行 · UTF-8</span></div><textarea v-model="content" class="script-source" spellcheck="false" :readonly="!writable || busy || importing" aria-label="脚本内容"></textarea></div>
          <div class="script-savebar"><span><Icon name="shield" :size="16" />保存前校验语法，覆盖前备份旧版</span><div><button class="secondary" :disabled="busy || importing" @click="select(selected)">{{ dirty ? '放弃修改并重读' : '重新读取' }}</button><button class="primary" :disabled="busy || importing || !writable || !dirty" @click="save">{{ busy ? '处理中…' : exists ? '备份并保存' : '创建脚本' }}</button></div></div>
        </div>
        <div v-show="tab === 'run'" id="script-run-panel" class="script-run" role="tabpanel" aria-labelledby="script-run-tab"><h3>配置本次执行</h3><p>运行目录为脚本所在目录，执行结果记录到任务日志。</p><p v-if="dirty" class="warning">有未保存修改，请先回到脚本内容保存后再执行。</p><fieldset :disabled="busy || importing || !writable"><div class="run-options"><label>参数模式<select v-model="profile" @change="confirmed = false"><option value="microservices">培训微服务脚本</option><option value="custom">单体 / 自定义脚本</option></select></label><label>最长执行时间（秒）<input v-model.number="timeout" type="number" min="30" max="7200" /></label></div>
          <template v-if="profile === 'microservices'"><label>操作<select v-model="action" @change="confirmed = false"><option value="start">构建并更新 start</option><option value="restart">重新构建 restart</option><option value="status">查看状态 status</option><option value="stop">停止 stop</option><option value="logs">跟随日志 logs</option></select></label><label>服务名或 JAR 名（每行一个，可一次填写多个）<textarea v-model="targets" rows="4" placeholder="ruoyi-auth&#10;ruoyi-system" @input="confirmed = false"></textarea></label><p v-if="!lines(targets).length" class="warning">未填写目标会让培训脚本操作目录中的全部服务，请核对范围。</p></template>
          <label v-else>脚本参数（每行一个参数，无需添加引号）<textarea v-model="args" rows="4" placeholder="无参数执行请留空" @input="confirmed = false"></textarea></label>
          </fieldset><p>运行目录：脚本所在目录。参数独立传入，不拼接成 Shell 命令。跟随日志的脚本会一直运行到退出或超时；超时会终止本次进程组。</p>
          <p class="warning">自定义脚本可能停止或删除容器，工具仅备份脚本正文，容器与数据恢复由脚本负责。请先上传本次发布所需的 JAR / 构建资料。</p>
          <code class="argument-preview">{{ ['bash', selected.path, ...runArgs].map(x => JSON.stringify(x)).join(' ') }}</code>
          <label class="confirm-line"><input v-model="confirmed" type="checkbox" :disabled="busy || importing || !writable || dirty || !exists" />我已核对 {{ server.name }} 的脚本内容、参数及影响范围，确认执行</label><button class="primary" :disabled="busy || importing || !writable || dirty || !exists || !confirmed || !Number.isFinite(timeout) || timeout < 30 || timeout > 7200" @click="run">执行并查看日志</button>
        </div>
      </div>
      <div v-else class="empty script-welcome"><Icon name="terminal" :size="24" /><h3>{{ scripts.length ? '从左侧选择一个脚本' : '尚未绑定脚本' }}</h3><p>绑定服务器上的脚本路径后可读取、编辑和执行；文件不存在时可绑定新路径再导入本机脚本。</p><button v-if="writable" class="primary" :disabled="busy" @click="bindingOpen = true"><Icon name="plus" :size="16" />绑定脚本</button></div>
    </div>
    <SpringModal :open="bindingOpen" :locked="busy" @close="bindingOpen = false"><form class="modal" @submit.prevent="bind"><div class="modal-heading"><h2>绑定服务器脚本</h2><button type="button" class="icon-button" aria-label="关闭绑定窗口" :disabled="busy" @click="bindingOpen = false"><Icon name="close" /></button></div><p class="muted">当前服务器：{{ server.name }}。绑定仅保存路径，不会执行脚本。</p><label>脚本名称<input v-model.trim="name" placeholder="例如：培训微服务发布" required :disabled="busy" /></label><label>服务器脚本绝对路径<input v-model.trim="path" placeholder="/项目目录/auto.sh" pattern="/.*" required :disabled="busy" /><small>目录必须已存在；文件不存在时可在编辑区创建。</small></label><p v-if="error && message" class="inline-error" role="alert">{{ message }}</p><div class="modal-footer"><button type="button" class="secondary" :disabled="busy" @click="bindingOpen = false">取消</button><button class="primary" :disabled="busy || !writable || !name || !path.startsWith('/')">绑定路径</button></div></form></SpringModal>
    <SpringModal :open="!!pendingImport" @close="pendingImport = undefined"><div class="modal"><div class="modal-heading"><h2>替换未保存的草稿？</h2></div><p>导入 {{ pendingImport?.name }} 将替换当前未保存的内容，服务器文件不受影响。</p><div class="modal-footer"><button class="secondary" @click="pendingImport = undefined">保留当前草稿</button><button class="primary" @click="pendingImport && applyImport(pendingImport)">替换为导入内容</button></div></div></SpringModal>
  </section>
</template>
<style scoped>

/* 左侧脚本库 + 右侧编辑区；颜色、圆角全部引用全局令牌。 */
.script-layout{display:grid;grid-template-columns:232px minmax(0,1fr);overflow:hidden;min-height:600px}
.script-list{background:var(--surface-2);border-right:1px solid var(--border);padding:16px 12px;display:flex;flex-direction:column;gap:12px;min-width:0}
.script-list-heading{display:flex;align-items:center;justify-content:space-between;padding:0 4px;font-size:13px}
.script-search{width:100%;font-size:12px}
.script-items{display:flex;flex-direction:column;gap:4px}
.script-item{background:transparent;text-align:left;justify-content:flex-start;align-items:flex-start;padding:8px;border:1px solid transparent;border-radius:var(--radius);min-width:0;color:var(--text-2)}
.script-item>svg{flex-shrink:0;margin-top:2px}
.script-item>span{min-width:0}
.script-item strong{display:block;font-size:13px;font-weight:500;line-height:1.5}
.script-item small{display:block;font-family:var(--font-mono);font-size:12px;line-height:1.5;overflow-wrap:anywhere;color:var(--text-3);margin-top:2px}
.script-item.chosen{border-color:var(--border-strong);background:var(--accent-soft);color:var(--accent)}
.script-list-empty{padding:12px 4px;font-size:12px;color:var(--muted)}
.script-list-note{margin:auto 4px 0;padding-top:24px;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.script-list-note>svg{vertical-align:middle;margin-right:8px}
.script-list-note span{display:block;margin:4px 0 0 24px;font-size:12px}
.script-editor{min-width:0;padding:16px 20px}
.script-editor-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
.script-editor-heading>div{min-width:0}
.script-editor-heading code{display:block;margin-top:4px;color:var(--muted)}
.script-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.script-title h3{margin:0;font-size:14px;overflow-wrap:anywhere}
.script-tabs{display:flex;gap:20px;border-bottom:1px solid var(--border);margin:16px 0}
.script-tabs button{background:transparent;padding:0 0 8px;border-radius:0;border-bottom:2px solid transparent;margin-bottom:-1px;color:var(--text-3);font-size:13px}
.script-tabs button:hover{color:var(--text-1)}
.script-tabs button.active{border-color:var(--accent);color:var(--text-1);font-weight:500}
.script-dropzone{display:flex;align-items:center;gap:12px;border:1px dashed var(--border-strong);border-radius:var(--radius-lg);padding:12px 16px;margin-bottom:16px;background:var(--surface-2);transition:background-color 120ms,border-color 120ms}
.script-dropzone.dragging{border-color:var(--accent);background:var(--accent-soft)}
.script-drop-icon{display:grid;place-items:center;color:var(--text-3);flex-shrink:0}
.script-dropzone>div{min-width:0;flex:1}
.script-dropzone strong{font-size:13px;font-weight:500}
.script-dropzone p{margin:4px 0 0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.script-dropzone button{flex-shrink:0}
/* 代码区与外壳、终端同色系 */
.script-code{border:1px solid var(--shell-2);border-radius:var(--radius-lg);overflow:hidden;background:var(--shell)}
.script-code-bar{display:flex;align-items:center;justify-content:space-between;padding:8px 16px;border-bottom:1px solid var(--shell-border);color:var(--text-4);font-size:12px}
.script-code-bar span:first-child{display:flex;gap:8px;align-items:center}
.script-source{display:block;width:100%;min-height:420px;border:0;border-radius:0;padding:12px 16px;font-family:var(--font-mono);font-size:13px;line-height:1.7;tab-size:2;background:transparent;color:var(--shell-text);resize:vertical}
.script-source:focus{box-shadow:inset 0 0 0 2px var(--accent)}
.script-savebar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0 0}
.script-savebar>span{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.script-savebar>div{display:flex;gap:8px}
.script-feedback{display:flex;gap:8px;align-items:flex-start;padding:8px 12px;margin-bottom:12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--ok-bg);color:var(--ok);font-size:13px;overflow-wrap:anywhere}
.script-feedback svg{flex-shrink:0;margin-top:2px}
.script-feedback.error{background:var(--err-bg);color:var(--err);border-color:var(--err-bg)}
.script-welcome{min-height:560px;justify-content:center}
.script-run{max-width:800px}
.script-run>p:not(.warning){font-size:12px;color:var(--muted)}
.script-run fieldset{border:0;padding:0;margin:0}
.script-run label{display:flex;flex-direction:column;gap:4px;font-size:12px;margin:0 0 16px;color:var(--text-2)}
.run-options{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.script-run textarea{width:100%}
.argument-preview{display:block;padding:12px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);white-space:pre-wrap;overflow-wrap:anywhere;margin-bottom:16px}
.script-run .confirm-line{flex-direction:row;align-items:flex-start;gap:8px;font-size:13px;line-height:1.6}
.confirm-line input{margin-top:4px;accent-color:var(--accent)}
.training-optimize{display:flex;align-items:center;gap:12px;padding:12px 16px;background:var(--info-bg);border-radius:var(--radius);margin-bottom:16px;font-size:12px}
.training-optimize>div{flex:1}
.training-optimize p{margin:4px 0 0;font-size:12px;color:var(--muted)}
.training-optimize label{display:flex;align-items:center;gap:8px;white-space:nowrap}
.training-optimize input{width:64px}
@media(hover:hover) and (pointer:fine){.script-item:hover:not(:disabled):not(.chosen){background:var(--surface-3)}}
@media(max-width:1200px){
  .script-layout{grid-template-columns:200px minmax(0,1fr)}
  .script-savebar{flex-wrap:wrap}
  .script-savebar>div{margin-left:auto}
  .training-optimize{flex-wrap:wrap}
}
@media(max-width:900px){
  .script-layout{grid-template-columns:1fr}
  .script-list{border-right:0;border-bottom:1px solid var(--border)}
  .script-items{max-height:180px;overflow:auto}
  .script-list-note{padding-top:0}
  .script-list-note span{display:inline;margin-left:8px}
  .script-editor{padding:16px}
  .script-welcome{min-height:360px}
}
@media(max-width:600px){
  .script-editor{padding:12px}
  .script-dropzone{flex-wrap:wrap}
  .script-dropzone>div{flex-basis:calc(100% - 40px)}
  .script-dropzone button{margin-left:36px}
  .run-options{grid-template-columns:1fr;gap:0}
  .script-editor-heading{flex-wrap:wrap}
  .script-source{min-height:340px}
  .script-savebar>div{width:100%;flex-wrap:wrap}
  .script-savebar>div button{flex:1}
}
</style>
