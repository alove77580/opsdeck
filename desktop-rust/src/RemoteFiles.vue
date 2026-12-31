<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'

// 作者：Lethe；创建日期：2026-10-15。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from './api'
import Icon from './Icon.vue'

interface Entry {
  name: string
  path: string
  directory: boolean
  symlink: boolean
  size: number
  modified: string
  mode: string
  uid: number
  gid: number
}
interface Listing { path: string; parent: string; entries: Entry[] }
interface UploadItem { name: string; status: 'waiting' | 'uploading' | 'succeeded' | 'failed' | 'skipped'; message: string }
type Action = 'copy' | 'move' | 'delete' | 'chmod' | 'mkdir' | 'rename'
type FormAction = 'delete' | 'chmod' | 'mkdir' | 'rename'
const props = defineProps<{ inline?: boolean; visible?: boolean; serverId: string; sessionId: string; cwd: string; connected: boolean; syncError?: string }>()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLElement | null>(null)
const formInput = ref<HTMLInputElement | null>(null)
const path = ref('')
const address = ref('')
const parent = ref('')
const entries = ref<Entry[]>([])
const selected = ref('')
const following = ref(true)
const loading = ref(false)
const saving = ref(false)
const loaded = ref(false)
const error = ref('')
const note = ref('')
const clipboard = ref<{ action: 'copy' | 'move'; entry: Entry } | null>(null)
const menu = ref<{ x: number; y: number } | null>(null)
const form = ref<{ action: FormAction; entry?: Entry; directory: string } | null>(null)
const value = ref('')
const minimized = ref(false)
const uploadInput = ref<HTMLInputElement | null>(null)
const uploadItems = ref<UploadItem[]>([])
const uploadDirectory = ref('')
const uploading = ref(false)
const uploadCancelled = ref(false)
const uploadSummary = computed(() => {
  const items = uploadItems.value
  return { total: items.length, completed: items.filter(item => !['waiting', 'uploading'].includes(item.status)).length, succeeded: items.filter(item => item.status === 'succeeded').length, failed: items.filter(item => item.status === 'failed').length, skipped: items.filter(item => item.status === 'skipped').length }
})
const editor = ref<{ path: string; directory: string; content: string; original: string; revision: string; fresh: boolean } | null>(null)
const editorName = ref('')
const dirty = computed(() => !!editor.value && (editor.value.fresh || editor.value.content !== editor.value.original))
let generation = 0
let reader: AbortController | undefined
let writer: AbortController | undefined
let disposed = false
const available = computed(() => props.connected && !!props.serverId && !!props.sessionId)
const busy = computed(() => loading.value || saving.value)
const usable = computed(() => available.value && loaded.value && !busy.value)
const current = computed(() => entries.value.find(entry => entry.path === selected.value))
const sortedEntries = computed(() => [...entries.value].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true })))
const formTitle = computed(() => ({ delete: '删除确认', chmod: '修改权限', mkdir: '新建目录', rename: '重命名' })[form.value?.action || 'mkdir'])
const endpoint = () => `/api/servers/${encodeURIComponent(props.serverId)}/files`
const join = (directory: string, name: string) => `${directory.replace(/\/+$/, '')}/${name}`

// 每次读取绑定当前会话和请求序号，切换连接或快速跳转时丢弃旧结果。
async function load(target: string) {
  if (!available.value || saving.value) return
  const request = ++generation
  reader?.abort()
  const controller = new AbortController()
  reader = controller
  loading.value = true; loaded.value = false; error.value = ''; menu.value = null
  selected.value = ''; entries.value = []
  try {
    const query = new URLSearchParams({ session: props.sessionId, path: target || '.' })
    const result = await api<Listing>(`${endpoint()}?${query}`, { signal: controller.signal })
    if (disposed || request !== generation) return
    path.value = result.path; address.value = result.path; parent.value = result.parent
    entries.value = result.entries; loaded.value = true
  } catch (e) {
    if (request === generation && !controller.signal.aborted) error.value = (e as Error).message
  } finally {
    if (request === generation) loading.value = false
  }
}
function navigate(target: string) {
  if (!available.value || busy.value || form.value || editor.value || !target.trim()) return
  following.value = false; note.value = ''; void load(target)
}
function returnToTerminal() {
  if (busy.value || form.value || editor.value) return
  following.value = true; note.value = ''; void load(props.cwd || '.')
}
function toggleFollow() {
  if (following.value) following.value = false
  else returnToTerminal()
}
function openMenu(event: MouseEvent | KeyboardEvent, entry?: Entry) {
  menu.value = null
  if (!usable.value || form.value || editor.value || !panel.value) return
  selected.value = entry?.path || ''
  const bounds = panel.value.getBoundingClientRect()
  const anchor = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const x = 'clientX' in event ? event.clientX : anchor.left + 16
  const y = 'clientY' in event ? event.clientY : anchor.bottom
  menu.value = { x: Math.max(8, Math.min(x - bounds.left, bounds.width - 166)), y: Math.max(8, Math.min(y - bounds.top, bounds.height - 290)) }
}
function putClipboard(action: 'copy' | 'move') {
  if (!usable.value || !current.value) return
  clipboard.value = { action, entry: { ...current.value } }; menu.value = null
  note.value = `已${action === 'copy' ? '复制' : '剪切'}“${current.value.name}”，请到目标目录粘贴。`
}
async function openForm(action: FormAction) {
  if (!usable.value || (action !== 'mkdir' && !current.value)) return
  menu.value = null; error.value = ''; note.value = ''
  form.value = { action, entry: current.value ? { ...current.value } : undefined, directory: path.value }
  value.value = action === 'rename' ? current.value!.name : action === 'chmod' ? (/^[0-7]{3,4}$/.test(String(current.value!.mode)) ? String(current.value!.mode) : '') : ''
  await nextTick(); formInput.value?.focus(); formInput.value?.select()
}
function cancelForm() {
  if (saving.value || !form.value) return
  form.value = null; error.value = ''
  if (following.value && available.value && props.cwd && props.cwd !== path.value) void load(props.cwd)
}
function nameIsValid(name: string) { return !!name && name !== '.' && name !== '..' && !/[\/\u0000-\u001f\u007f]/.test(name) }
function occupied(destination: string) { return entries.value.some(entry => entry.path === destination || join(path.value, entry.name) === destination) }

// 操作期间固定目录；跟随终端产生的新目录在操作结束后再读取。
async function mutate(action: Action, source?: string, destination?: string, mode?: string) {
  if (!usable.value) return
  if (destination && (destination === source || occupied(destination))) {
    error.value = '目标已存在，请使用其他名称或选择其他目录。'; return
  }
  const request = generation
  const directory = path.value
  const controller = new AbortController()
  writer = controller
  saving.value = true; error.value = ''; note.value = ''; menu.value = null
  try {
    await api<{}>(endpoint(), { method: 'POST', signal: controller.signal, body: JSON.stringify({ session: props.sessionId, action, source, destination, mode }) })
    if (disposed || request !== generation) return
    if (action === 'move') clipboard.value = null
    form.value = null
    note.value = ({ copy: '复制完成', move: '移动完成', delete: '删除完成', chmod: '权限已修改', mkdir: '目录已创建', rename: '重命名完成' })[action]
  } catch (e) {
    if (request === generation && !controller.signal.aborted) error.value = (e as Error).message
    return
  } finally {
    if (request === generation) saving.value = false
  }
  if (request === generation && !disposed) await load(following.value ? props.cwd || directory : directory)
}
function paste() {
  if (!clipboard.value || !usable.value) return
  menu.value = null
  const { action, entry } = clipboard.value
  const destination = join(path.value, entry.name)
  if (entry.directory && destination.startsWith(entry.path.replace(/\/+$/, '') + '/')) {
    error.value = '不能将目录粘贴到它自身的子目录中。'; menu.value = null; return
  }
  void mutate(action, entry.path, destination)
}
function submitForm() {
  const pending = form.value
  if (!pending || !usable.value) return
  if (pending.action === 'mkdir' || pending.action === 'rename') {
    if (!nameIsValid(value.value)) { error.value = '请输入有效名称，不能包含斜杠、控制字符或使用 .、..。'; return }
    void mutate(pending.action, pending.action === 'rename' ? pending.entry!.path : undefined, join(pending.directory, value.value))
  } else if (pending.action === 'chmod') {
    if (!/^[0-7]{3,4}$/.test(value.value)) { error.value = '权限需填写 3 或 4 位八进制数字，例如 755 或 0644。'; return }
    void mutate('chmod', pending.entry!.path, undefined, value.value)
  } else void mutate('delete', pending.entry!.path)
}
async function fileRequest(action: string, extra: Record<string, string | number | boolean>) {
  const controller = new AbortController()
  writer = controller
  return api<{ content: string; revision: string; backup?: string; uploadId: string; conflict?: boolean }>(endpoint(), { method: 'POST', signal: controller.signal, body: JSON.stringify({ session: props.sessionId, action, ...extra }) })
}
async function openEditor(entry?: Entry) {
  if (!usable.value || form.value || editor.value || entry?.directory) return
  menu.value = null; error.value = ''; note.value = ''
  if (!entry) {
    editorName.value = ''
    editor.value = { path: '', directory: path.value, content: '', original: '', revision: '', fresh: true }
    return
  }
  const request = generation
  saving.value = true
  try {
    const result = await fileRequest('read', { source: entry.path })
    if (disposed || request !== generation) return
    editorName.value = entry.name
    editor.value = { path: entry.path, directory: path.value, content: result.content, original: result.content, revision: result.revision, fresh: false }
  } catch (e) { if (request === generation) error.value = (e as Error).message }
  finally { if (request === generation) saving.value = false }
}
async function closeEditor() {
  if (saving.value || (dirty.value && !(await desktopConfirm('编辑内容尚未保存，确认放弃？')))) return
  editor.value = null; error.value = ''
  if (following.value && available.value && props.cwd !== path.value) void load(props.cwd || '.')
}
async function saveEditor() {
  const pending = editor.value
  if (!pending || !usable.value || !dirty.value) return
  if (pending.fresh && !nameIsValid(editorName.value)) { error.value = '请输入有效的文件名称。'; return }
  if (new TextEncoder().encode(pending.content).length > 1024 * 1024) { error.value = '文本内容不能超过 1 MiB。'; return }
  const destination = join(pending.directory, editorName.value)
  if (pending.fresh && occupied(destination)) { error.value = '同名文件或目录已存在，请更换名称。'; return }
  const request = generation
  saving.value = true; error.value = ''
  try {
    const result = await fileRequest(pending.fresh ? 'create' : 'write', { source: pending.path, destination: pending.fresh ? destination : '', content: pending.content, revision: pending.revision })
    if (disposed || request !== generation) return
    editor.value = null
    note.value = result.backup ? `保存完成，原文件备份：${result.backup}` : '文件已创建'
  } catch (e) { if (request === generation) error.value = (e as Error).message; return }
  finally { if (request === generation) saving.value = false }
  if (request === generation && !disposed) await load(following.value ? props.cwd || pending.directory : pending.directory)
}
async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length || !usable.value || editor.value || form.value) return
  if (files.reduce((total, file) => total + file.size, 0) > 50 * 1024 ** 3) { error.value = '本批次总大小不能超过 50 GiB，请分批上传。'; return }
  // 整批固定到选取文件时的目录；逐个上传，避免占满终端文件通道或一次读取所有文件。
  const directory = path.value
  const request = generation
  const uploadEndpoint = endpoint()
  const session = props.sessionId
  const seen = new Set<string>()
  let chunkSize = 4 * 1024 * 1024
  uploadDirectory.value = directory
  uploadItems.value = files.map(file => ({ name: file.name, status: 'waiting', message: '等待上传' }))
  uploading.value = true
  uploadCancelled.value = false
  saving.value = true; error.value = ''; note.value = ''
  menu.value = null
  try {
    for (let i = 0; i < files.length; i++) {
      if (disposed || request !== generation || !available.value) return
      if (uploadCancelled.value) {
        for (const pending of uploadItems.value.slice(i)) { pending.status = 'skipped'; pending.message = '已取消后续上传' }
        break
      }
      const file = files[i]!
      const item = uploadItems.value[i]!
      const destination = join(directory, file.name)
      const reason = !nameIsValid(file.name) ? '文件名无效' : seen.has(file.name) ? '本批次文件名重复' : ''
      if (reason) { item.status = 'skipped'; item.message = reason; continue }
      seen.add(file.name)
      item.status = 'uploading'; item.message = '正在读取文件…'
      let uploadId = ''
      try {
        let started = await fileRequest('upload-start', { destination, size: file.size })
        if (started.conflict) {
          item.message = '等待确认覆盖…'
          if (!(await desktopConfirm(`目标目录已存在同名文件：\n${destination}\n\n是否覆盖？覆盖前会保留原文件备份。选择取消将跳过此文件。`))) {
            item.status = 'skipped'; item.message = '已取消覆盖'; continue
          }
          if (disposed || request !== generation || !available.value) return
          if (uploadCancelled.value) throw new Error('已取消上传')
          started = await fileRequest('upload-start', { destination, size: file.size, overwrite: true, revision: started.revision })
        }
        uploadId = started.uploadId
        if (!uploadId) throw new Error('未取得有效的上传编号，请重试')
        for (let offset = 0; offset < file.size;) {
          if (disposed || request !== generation || !available.value) return
          if (uploadCancelled.value) throw new Error('已取消上传')
          // 仅保留当前分块，50 GiB 文件也不会整份进入浏览器内存。
          const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer())
          if (disposed || request !== generation || !available.value) return
          if (uploadCancelled.value) throw new Error('已取消上传')
          let binary = ''
          for (let cursor = 0; cursor < bytes.length; cursor += 32768) binary += String.fromCharCode(...bytes.subarray(cursor, cursor + 32768))
          try {
            await fileRequest('upload-chunk', { destination, uploadId, size: file.size, offset, content: btoa(binary) })
          } catch (e) {
            // 反向代理拒绝过大的请求时缩小分块，兼容默认 1 MiB 的入口限制。
            if ((e as Error & { status?: number }).status === 413 && chunkSize > 256 * 1024) {
              chunkSize /= 2
              item.message = '正在适配服务器上传限制…'
              continue
            }
            throw e
          }
          offset += bytes.length
          item.message = `已上传 ${(offset / file.size * 100).toFixed(1)}%`
        }
        if (disposed || request !== generation || !available.value) return
        if (uploadCancelled.value) throw new Error('已取消上传')
        item.message = '正在校验并保存…'
        const finished = await fileRequest('upload-finish', { destination, uploadId, size: file.size, offset: file.size })
        uploadId = ''
        if (disposed || request !== generation) return
        item.status = 'succeeded'; item.message = finished.backup ? `覆盖成功，原文件备份：${finished.backup}` : '上传成功'
      } catch (e) {
        if (disposed || request !== generation || !available.value) return
        item.status = 'failed'; item.message = (e as Error).message
        // 用户取消生产环境确认时停止整批，避免后续文件反复弹出确认窗口。
        if (uploadCancelled.value || writer?.signal.aborted || item.message === '已取消生产环境操作') {
          if (uploadCancelled.value) item.message = '已取消上传'
          for (const pending of uploadItems.value.slice(i + 1)) { pending.status = 'skipped'; pending.message = '已取消后续上传' }
          break
        }
      } finally {
        if (uploadId) await api(uploadEndpoint, { method: 'POST', body: JSON.stringify({ session, action: 'upload-abort', destination, uploadId, size: file.size }), signal: AbortSignal.timeout(15000) }).catch(() => {})
      }
    }
    const summary = uploadSummary.value
    note.value = `批量上传结束：成功 ${summary.succeeded}，失败 ${summary.failed}，跳过 ${summary.skipped}；目标目录：${directory}`
  } finally {
    if (request === generation) { saving.value = false; uploading.value = false }
  }
  if (request === generation && !disposed) await load(following.value ? props.cwd || directory : directory)
}
function escape() { menu.value = null; if (editor.value) closeEditor(); else cancelForm() }
async function close() { if (!saving.value && (!dirty.value || (await desktopConfirm('编辑内容尚未保存，确认关闭并放弃？')))) emit('close') }
function beforeUnload(event: BeforeUnloadEvent) { if (dirty.value || uploading.value) { event.preventDefault(); event.returnValue = '' } }
function formatSize(entry: Entry) {
  if (entry.directory) return '—'
  if (!Number.isFinite(entry.size)) return '—'
  if (entry.size < 1024) return `${entry.size} B`
  const unit = Math.min(Math.floor(Math.log(entry.size) / Math.log(1024)), 4)
  return `${(entry.size / 1024 ** unit).toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`
}
function formatDate(date: string) {
  if (!date) return '—'
  const parsed = new Date(date)
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleString('zh-CN', { hour12: false })
}
watch(() => [props.serverId, props.sessionId, props.connected] as const, () => {
  ++generation; reader?.abort(); writer?.abort()
  loading.value = false; saving.value = false; loaded.value = false
  uploading.value = false; uploadItems.value = []; uploadDirectory.value = ''
  path.value = ''; address.value = ''; parent.value = ''; entries.value = []; selected.value = ''
  clipboard.value = null; menu.value = null; form.value = null; editor.value = null; error.value = ''; note.value = ''; following.value = true
  if (available.value) void load(props.cwd || '.')
}, { immediate: true })
watch(() => props.cwd, cwd => {
  if (following.value && available.value && !saving.value && !form.value && !editor.value) void load(cwd || '.')
})
function dismissMenu(event: PointerEvent) {
  if (!panel.value?.contains(event.target as Node)) menu.value = null
}
onMounted(() => { document.addEventListener('pointerdown', dismissMenu); window.addEventListener('beforeunload', beforeUnload) })
onBeforeUnmount(() => { disposed = true; ++generation; reader?.abort(); writer?.abort(); document.removeEventListener('pointerdown', dismissMenu); window.removeEventListener('beforeunload', beforeUnload) })
</script>

<template>
  <Teleport to="body" :disabled="inline">
    <section v-show="visible !== false" ref="panel" class="remote-files" :data-desktop-upload-active="uploading" :data-desktop-unsaved="!!editor" :class="{ embedded: inline, minimized, editing: !!editor && !minimized }" aria-label="远程文件管理" @keydown.esc.stop="escape" @click="menu = null">
      <header class="files-heading">
        <div><Icon name="folder" :size="19" /><h2>远程文件</h2><span class="connection" :class="{ online: available }">{{ available ? '已连接' : '未连接' }}</span></div>
        <div v-if="!inline"><button type="button" class="icon-button" :aria-label="minimized ? '还原文件面板' : '缩小文件面板'" :title="minimized ? '还原' : '缩小'" :aria-expanded="!minimized" @click="minimized = !minimized; menu = null">{{ minimized ? '□' : '—' }}</button><button type="button" class="icon-button" aria-label="关闭文件面板" :disabled="saving" @click="close"><Icon name="close" :size="18" /></button></div>
      </header>
      <div v-show="!minimized" class="files-body" :inert="!!editor">
      <div class="files-toolbar">
        <button type="button" class="secondary" :disabled="!usable || !parent || parent === path || !!form" @click="navigate(parent)">上一级</button>
        <button type="button" class="secondary" :disabled="!available || busy || !!form" @click="load(path || cwd || '.')"><Icon name="refresh" :size="14" />刷新</button>
        <button type="button" class="secondary follow" :class="{ active: following }" :aria-pressed="following" :disabled="!available || busy || !!form" @click="toggleFollow">{{ following ? '跟随终端中' : '跟随终端' }}</button>
        <button type="button" class="text-button" :disabled="!available || busy || !!form" @click="returnToTerminal">回到终端目录</button>
      </div>
      <form class="files-address" @submit.prevent="navigate(address)">
        <label>路径
        <input v-model="address" aria-label="目录路径" placeholder="输入目录路径" autocomplete="off" spellcheck="false" :disabled="!available || busy || !!form" /></label>
        <button type="submit" class="secondary" :disabled="!available || busy || !!form || !address.trim()">前往</button>
      </form>
      <p v-if="syncError" class="files-sync" role="status">{{ syncError }}；仍可手动浏览目录。</p>
      <div class="files-actions">
        <input ref="uploadInput" type="file" multiple hidden aria-label="选择批量上传文件" @change="upload" />
        <button type="button" class="text-button" :disabled="!usable || !!form || !!editor" title="支持多选文件，每批总量最大 50 GiB，分块上传，同名文件覆盖前确认" @click="uploadInput?.click()">批量上传文件</button>
        <button type="button" class="text-button" :disabled="!usable || !!form || !!editor" @click="openEditor()">新增文件</button>
        <button type="button" class="text-button" :disabled="!usable || !current || current.directory || !!form || !!editor" @click="openEditor(current)">查看 / 编辑</button>
        <button type="button" class="text-button" :disabled="!usable || !!form" @click="openForm('mkdir')">新建目录</button>
        <button type="button" class="text-button" :disabled="!usable || !clipboard || !!form" @click="paste">粘贴</button>
        <button type="button" class="text-button" :disabled="!usable || !current || !!form" @click.stop="openMenu($event, current)">更多操作</button>
        <span>{{ loading ? '读取中…' : `${entries.length} 项` }}</span>
      </div>
      <section v-if="uploadItems.length" class="files-uploads" aria-label="批量上传结果" :aria-busy="uploading">
        <div class="files-upload-heading"><strong role="status">{{ uploading ? '上传中' : '上传结果' }} {{ uploadSummary.completed }} / {{ uploadSummary.total }}</strong><button v-if="uploading" type="button" class="text-button" :disabled="uploadCancelled" @click="uploadCancelled = true; writer?.abort()">{{ uploadCancelled ? '正在取消…' : '取消上传' }}</button><button v-else type="button" class="text-button" @click="uploadItems = []; uploadDirectory = ''">清除结果</button></div>
        <p :title="uploadDirectory">目标：{{ uploadDirectory }} · 每批最大 50 GiB · 分块上传，同名文件覆盖前确认</p>
        <ul><li v-for="(item, index) in uploadItems" :key="index" :class="item.status"><span :title="item.name">{{ item.name }}</span><span>{{ item.message }}</span></li></ul>
      </section>
      <div class="files-list" :aria-busy="busy" @contextmenu.prevent="openMenu($event)">
        <table v-if="available && entries.length">
          <thead><tr><th scope="col">名称</th><th scope="col">大小</th><th scope="col">修改时间</th><th scope="col">权限</th></tr></thead>
          <tbody>
            <tr v-for="entry in sortedEntries" :key="entry.path" :class="{ selected: selected === entry.path, cut: clipboard?.action === 'move' && clipboard.entry.path === entry.path }" :aria-selected="selected === entry.path" :tabindex="usable && !form ? 0 : -1"
              @click="usable && !form && (selected = entry.path)" @dblclick="entry.directory ? navigate(entry.path) : openEditor(entry)" @keydown.enter.prevent="entry.directory ? navigate(entry.path) : openEditor(entry)" @keydown.space.prevent="usable && !form && (selected = entry.path)" @keydown.shift.f10.prevent.stop="openMenu($event, entry)" @contextmenu.stop.prevent="openMenu($event, entry)">
              <td :title="entry.path"><span class="file-name"><Icon :name="entry.directory ? 'folder' : 'box'" :size="16" /><span>{{ entry.name }}</span><small v-if="entry.symlink" title="符号链接">↗</small></span></td>
              <td>{{ formatSize(entry) }}</td><td :title="entry.modified">{{ formatDate(entry.modified) }}</td><td :title="`属主 ${entry.uid} · 组 ${entry.gid}`">{{ entry.mode }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="files-empty">{{ !available ? '连接 SSH 后即可浏览文件' : loading ? '正在读取目录…' : loaded ? '此目录为空' : '目录未读取，请刷新重试' }}</p>
      </div>
      <footer class="files-footer" aria-live="polite">
        <p v-if="error" class="files-error" role="alert">{{ error }}</p>
        <p v-else-if="saving">{{ uploading ? `正在批量上传，已处理 ${uploadSummary.completed} / ${uploadSummary.total} 个文件…` : '正在处理，请稍候…' }}</p>
        <p v-else-if="note">{{ note }}</p>
        <p v-else>{{ following ? '自动跟随终端目录' : '独立浏览目录' }} · 双击打开目录或文本文件，右键管理文件</p>
        <span v-if="clipboard" class="clipboard" :title="clipboard.entry.path">待{{ clipboard.action === 'copy' ? '复制' : '移动' }}：{{ clipboard.entry.name }}<button type="button" class="text-button" :disabled="saving" @click="clipboard = null">清除</button></span>
      </footer>
      </div>
      <div v-if="menu && !minimized" class="files-menu" role="menu" aria-label="文件操作" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop @focusout.stop>
        <button role="menuitem" type="button" :disabled="!current || current.directory" @click="openEditor(current)">查看 / 编辑</button>
        <button role="menuitem" type="button" @click="openEditor()">新增文件</button>
        <button role="menuitem" type="button" :disabled="!current" @click="putClipboard('copy')">复制</button>
        <button role="menuitem" type="button" :disabled="!current" @click="putClipboard('move')">剪切</button>
        <button role="menuitem" type="button" :disabled="!clipboard" @click="paste">粘贴到当前目录</button>
        <button role="menuitem" type="button" :disabled="!current" @click="openForm('rename')">重命名</button>
        <button role="menuitem" type="button" @click="openForm('mkdir')">新建目录</button>
        <button role="menuitem" type="button" :disabled="!current" @click="openForm('chmod')">修改权限</button>
        <button role="menuitem" type="button" class="files-error" :disabled="!current" @click="openForm('delete')">删除</button>
      </div>
      <div v-if="form && !minimized" class="files-confirm-backdrop">
        <form class="files-confirm" role="dialog" aria-modal="true" :aria-label="formTitle" @submit.prevent="submitForm">
          <h3>{{ formTitle }}</h3>
          <p class="confirmation-path">{{ form.entry?.path || form.directory }}</p>
          <p v-if="form.action === 'delete'">确认删除“{{ form.entry?.name }}”{{ form.entry?.directory ? '及其全部内容' : '' }}？此操作无法撤销。</p>
          <template v-else>
            <label>{{ form.action === 'chmod' ? '权限数字' : form.action === 'mkdir' ? '目录名称' : '新名称' }}
            <input ref="formInput" v-model="value" :disabled="saving" :maxlength="form.action === 'chmod' ? 4 : undefined" :placeholder="form.action === 'chmod' ? '例如 755 或 0644' : '输入名称'" autocomplete="off" required /></label>
            <p class="form-hint">{{ form.action === 'chmod' ? '仅修改所选项目本身，不递归修改目录内容。' : '如目标名称已存在，操作将停止。' }}</p>
          </template>
          <p v-if="error" class="files-error" role="alert">{{ error }}</p>
          <div class="confirm-actions"><button type="button" class="secondary" :disabled="saving" @click="cancelForm">取消</button><button type="submit" class="primary" :class="{ danger: form.action === 'delete' }" :disabled="!usable">{{ saving ? '处理中…' : form.action === 'delete' ? '确认删除' : '确认' }}</button></div>
        </form>
      </div>
      <form v-if="editor && !minimized" class="files-editor" aria-label="文本文件编辑器" @submit.prevent="saveEditor">
        <div class="editor-heading"><h3>{{ editor.fresh ? '新增文件' : '查看 / 编辑' }}<span v-if="dirty"> · 未保存</span></h3><button type="button" class="text-button" :disabled="saving" @click="closeEditor">返回文件列表</button></div>
        <p class="confirmation-path">{{ editor.path || editor.directory }}</p>
        <label v-if="editor.fresh" class="editor-name">文件名称<input v-model="editorName" aria-label="文件名称" placeholder="例如 config.json" :disabled="saving" required /></label>
        <p class="form-hint">支持 1 MiB 以内的 UTF-8 文本；保存已有文件前会备份原文件。</p>
        <textarea v-model="editor.content" class="editor-content" aria-label="文件内容" spellcheck="false" :disabled="saving" />
        <p v-if="error" class="files-error" role="alert">{{ error }}</p>
        <div class="confirm-actions"><button type="button" class="secondary" :disabled="saving" @click="closeEditor">取消</button><button type="submit" class="primary" :disabled="!usable || !dirty">{{ saving ? '处理中…' : editor.fresh ? '创建文件' : '保存文件' }}</button></div>
      </form>
    </section>
  </Teleport>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：去掉深蓝阴影与写死色值，圆角、阴影只用设计令牌。 */
/* 面板：浮动窗口与内嵌两种形态，尺寸关系保持原样 */
.remote-files{position:fixed;right:24px;bottom:24px;z-index:90;display:flex;flex-direction:column;width:600px;height:500px;max-width:calc(100vw - 32px);max-height:calc(100dvh - 32px);background:var(--surface);color:var(--text-1);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop);overflow:hidden;font-size:12px}
.remote-files.embedded{position:relative;inset:auto;width:100%;height:100%;min-width:0;min-height:0;max-width:100%;max-height:none;box-shadow:none;z-index:auto}
.remote-files.minimized{width:300px;height:auto}
.remote-files.editing:not(.embedded){width:800px;height:640px}
.files-body{display:flex;flex-direction:column;flex:1;min-height:0}
.remote-files button,.remote-files input{font-size:12px}
.remote-files .secondary{min-height:var(--control-h-sm);padding:3px 10px}

/* 标题栏：固定 48px，文本编辑层的 top 与之对齐 */
.files-heading,.files-heading>div,.files-toolbar,.files-address,.files-actions,.confirm-actions{display:flex;align-items:center;gap:8px}
.files-heading{min-height:48px;padding:8px 12px 8px 16px;justify-content:space-between;border-bottom:1px solid var(--border);flex-shrink:0}
.files-heading svg{color:var(--text-3)}
.files-heading h2{margin:0;font-size:14px}
.connection{color:var(--text-3);font-size:12px;margin-left:4px}
.connection.online{color:var(--ok)}

/* 工具条、路径与操作 */
.files-toolbar{padding:8px 12px 0;flex-wrap:wrap}
.follow.active{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}
.files-address{padding:8px 12px 0}
.files-address label{display:flex;align-items:center;gap:8px;flex:1;min-width:0;color:var(--text-2)}
.files-address input{flex:1;width:0;min-height:var(--control-h-sm);padding:3px 8px;font-family:var(--font-mono)}
.files-actions{padding:8px 12px;flex-wrap:wrap}
.files-actions>span{margin-left:auto;color:var(--text-3);font-variant-numeric:tabular-nums}
.files-sync{margin:8px 12px 0;color:var(--warn);font-size:12px;line-height:1.5;overflow-wrap:anywhere;max-height:44px;overflow:auto}

/* 批量上传结果 */
.files-uploads{flex:0 1 auto;min-height:80px;max-height:180px;overflow:auto;margin:0 12px 8px;padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface-2)}
.files-upload-heading{display:flex;justify-content:space-between;align-items:center;gap:12px}
.files-upload-heading strong{font-size:12px;font-weight:600}
.files-uploads>p{margin:4px 0 8px;font-size:12px;color:var(--text-3);overflow-wrap:anywhere}
.files-uploads ul{list-style:none;padding:0;margin:0}
.files-uploads li{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:4px 0;font-size:12px}
.files-uploads li>span{min-width:0;overflow-wrap:anywhere}
.files-uploads li>span:first-child{flex:1}
.files-uploads li>span:last-child{flex:1;text-align:right;color:var(--text-3)}
.files-uploads .succeeded>span:last-child{color:var(--ok)}
.files-uploads .failed>span:last-child{color:var(--err)}
.files-uploads .skipped>span:last-child{color:var(--warn)}

/* 文件列表：紧凑表格 */
.files-list{flex:1;min-height:0;overflow:auto;border-top:1px solid var(--border)}
.files-list table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px}
.files-list th{position:sticky;top:0;z-index:1;background:var(--surface-2);color:var(--text-2);font-weight:500;height:32px}
.files-list th,.files-list td{padding:4px 10px;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid var(--border)}
.files-list td{height:32px;font-variant-numeric:tabular-nums}
.files-list th:first-child{width:39%}
.files-list th:nth-child(2){width:14%}
.files-list th:nth-child(3){width:32%}
.files-list th:nth-child(4){width:15%}
.files-list tbody tr{cursor:default}
.files-list tbody tr:hover td{background:var(--surface-2)}
.files-list tbody tr.selected td{background:var(--accent-soft)}
.files-list tbody tr:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.files-list .cut .file-name{opacity:.5}
.file-name{display:flex;align-items:center;gap:6px}
.file-name svg{flex-shrink:0;color:var(--text-3)}
.file-name>span{overflow:hidden;text-overflow:ellipsis}
.file-name small{flex-shrink:0}
.files-empty{padding:40px 12px;text-align:center;color:var(--text-3)}

/* 底部状态栏 */
.files-footer{padding:8px 12px;border-top:1px solid var(--border);color:var(--text-3);max-height:96px;overflow:auto;flex-shrink:0}
.files-footer p{margin:0;line-height:1.5;overflow-wrap:anywhere}
.files-error{color:var(--err)}
.clipboard{display:flex;align-items:center;gap:8px;overflow-wrap:anywhere}
.clipboard button{flex-shrink:0}

/* 右键菜单 */
.files-menu{position:absolute;z-index:3;width:154px;max-height:calc(100% - 16px);overflow:auto;padding:4px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-pop)}
.files-menu button{display:flex;justify-content:flex-start;text-align:left;width:100%;min-height:28px;padding:4px 10px;background:transparent;border-radius:var(--radius);color:var(--text-1);font-size:13px}
.files-menu button:hover:not(:disabled){background:var(--surface-2)}
.files-menu button.files-error{color:var(--err)}

/* 面板内确认框 */
.files-confirm-backdrop{position:absolute;inset:0;z-index:4;padding:16px;background: var(--dialog-scrim);display:flex;align-items:center;justify-content:center}
.files-confirm{width:100%;max-width:400px;max-height:100%;overflow:auto;padding:16px 20px;border-radius:var(--radius-lg);background:var(--surface);box-shadow:var(--shadow-modal)}
.files-confirm h3{margin-bottom:8px}
.files-confirm p{font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.files-confirm label{display:block;margin:8px 0 4px;color:var(--text-2)}
.files-confirm input{width:100%;margin-top:4px}
.confirmation-path{color:var(--text-3);font-family:var(--font-mono)}
.form-hint{color:var(--text-3);margin:8px 0}
.confirm-actions{justify-content:flex-end;margin-top:16px}
/* 删除确认按钮使用错误色，覆盖主按钮的强调色 */
.files-confirm .primary.danger{background:var(--err)}
.files-confirm .primary.danger:hover:not(:disabled){background:var(--err);filter:brightness(.92)}

/* 文本编辑层：覆盖在标题栏以下 */
.files-editor{position:absolute;inset:48px 0 0;z-index:5;display:flex;flex-direction:column;gap:8px;padding:16px;background:var(--surface);overflow:auto}
.editor-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}
.editor-heading h3{margin:0;font-size:14px}
.editor-heading h3 span{color:var(--warn);font-size:12px;font-weight:500}
.files-editor p{margin:0;overflow-wrap:anywhere}
.editor-name{display:flex;align-items:center;gap:12px}
.editor-name input{flex:1;min-width:0}
.editor-content{flex:1;min-height:120px;width:100%;resize:none;padding:12px;font:13px/1.6 var(--font-mono);tab-size:2;white-space:pre;overflow:auto;border:1px solid var(--border-strong);border-radius:var(--radius);color:inherit;background:var(--surface)}

@media (max-width:640px){
  .remote-files{right:8px;bottom:8px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 16px)}
  .remote-files.embedded{position:relative;inset:auto;width:100%;height:100%;min-width:0;min-height:0;max-width:100%;max-height:none;box-shadow:none;z-index:auto}
  .files-list th:nth-child(3),.files-list td:nth-child(3){display:none}
  .files-list th:first-child{width:58%}
  .files-list th:nth-child(2){width:22%}
  .files-list th:nth-child(4){width:20%}
  .files-heading{padding:8px 12px}
  .files-toolbar,.files-address{padding-left:8px;padding-right:8px}
}
</style>
