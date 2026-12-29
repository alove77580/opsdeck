<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-13。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { importLocalArtifact, uploadArtifact } from './api'
import { desktopAction } from './desktopClient'
import type { Artifact } from './types'

const props = defineProps<{ kind?: 'site' | 'jar'; disabled?: boolean }>()
const emit = defineEmits<{ busy: [value: boolean]; uploaded: [artifact: Artifact] }>()
const input = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const localImporting = ref(false)
const progress = ref(0)
const error = ref('')
const filename = ref('')
const dragDepth = ref(0)
const accept = computed(() => props.kind === 'site' ? '.zip' : props.kind === 'jar' ? '.jar' : '.zip,.jar')
const kindLabel = computed(() => props.kind === 'site' ? 'ZIP' : props.kind === 'jar' ? 'JAR' : 'ZIP / JAR')
const readLocalDesktopMode = () =>
  document.documentElement.dataset.opsdeckLocalAccelerate === 'true' ||
  document.documentElement.dataset.opsdeckLocalMode === 'true'
const localDesktopMode = ref(readLocalDesktopMode())
let modeObserver: MutationObserver | null = null
onMounted(() => {
  localDesktopMode.value = readLocalDesktopMode()
  if (typeof MutationObserver !== 'undefined') {
    modeObserver = new MutationObserver(() => {
      localDesktopMode.value = readLocalDesktopMode()
    })
    modeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-opsdeck-local-accelerate', 'data-opsdeck-local-mode'],
    })
  }
})
onBeforeUnmount(() => {
  modeObserver?.disconnect()
  modeObserver = null
})

async function receive(files: FileList | null) {
  dragDepth.value = 0
  if (props.disabled || uploading.value || !files?.length) return
  error.value = ''
  if (files.length !== 1) { error.value = '每次请选择或拖入一个安装包'; return }
  const file = files[0]!
  const suffix = file.name.split('.').pop()?.toLowerCase()
  if ((props.kind === 'site' && suffix !== 'zip') || (props.kind === 'jar' && suffix !== 'jar') || !['zip', 'jar'].includes(suffix || '')) {
    error.value = `此处仅支持 ${kindLabel.value} 文件`; return
  }
  filename.value = file.name
  progress.value = 0
  localImporting.value = false
  uploading.value = true
  emit('busy', true)
  try {
    const artifact = await uploadArtifact<Artifact>(file, value => { progress.value = value })
    emit('uploaded', artifact)
  } catch (e) { error.value = (e as Error).message }
  finally { uploading.value = false; emit('busy', false); if (input.value) input.value.value = '' }
}

// 本机直连模式下优先通过系统文件选择器拿到本机绝对路径，直接免上传流式校验入库；若不可用则平滑回退到常规上传。
async function chooseFile() {
  if (props.disabled || uploading.value) return
  error.value = ''
  if (!localDesktopMode.value) {
    input.value?.click()
    return
  }
  let pickedPath = ''
  try {
    const picked = await desktopAction<{ path?: string | null }>('pick-file', {
      title: `选择 ${kindLabel.value} 安装包（本机直读免上传）`,
      kind: props.kind || '',
    })
    pickedPath = (picked?.path || '').trim()
    if (!pickedPath) return
  } catch {
    input.value?.click()
    return
  }
  const baseName = pickedPath.split(/[\\/]/).pop() || pickedPath
  const suffix = baseName.split('.').pop()?.toLowerCase()
  if ((props.kind === 'site' && suffix !== 'zip') || (props.kind === 'jar' && suffix !== 'jar') || !['zip', 'jar'].includes(suffix || '')) {
    error.value = `此处仅支持 ${kindLabel.value} 文件`
    return
  }
  filename.value = baseName
  progress.value = 100
  localImporting.value = true
  uploading.value = true
  emit('busy', true)
  try {
    const artifact = await importLocalArtifact<Artifact>(pickedPath, props.kind)
    emit('uploaded', artifact)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    uploading.value = false
    localImporting.value = false
    emit('busy', false)
  }
}

function enter(event: DragEvent) {
  if (props.disabled || uploading.value) return
  if (event.dataTransfer?.types.includes('Files')) dragDepth.value++
}
function drop(event: DragEvent) { void receive(event.dataTransfer?.files || null) }
function change(event: Event) { void receive((event.target as HTMLInputElement).files) }
</script>

<template>
  <div :class="['upload-box', { dragging: dragDepth > 0, disabled: disabled || uploading }]" @dragenter.prevent="enter" @dragover.prevent @dragleave.prevent="dragDepth = Math.max(0, dragDepth - 1)" @drop.prevent="drop">
    <Icon name="upload" :size="20" />
    <strong>{{ uploading ? (localImporting ? '本机直读免上传，正在校验安装包…' : (progress < 100 ? `正在上传 ${progress}%` : '上传完成，正在校验安装包…')) : `拖拽 ${kindLabel} 文件到这里` }}</strong>
    <span v-if="uploading" class="upload-filename">{{ filename }}</span>
    <span v-else>{{ localDesktopMode ? '本机直连加速已开启：支持免上传秒级直读导入，也可直接拖拽文件' : '或选择本机文件，校验通过后可用于发布' }}</span>
    <progress v-if="uploading && !localImporting" :value="progress" max="100" aria-label="安装包上传进度" />
    <button v-else-if="!uploading" type="button" class="secondary" :disabled="disabled" @click="chooseFile()">选择 {{ kindLabel }} 文件</button>
    <input ref="input" class="upload-input" type="file" :accept="accept" :disabled="disabled || uploading" :aria-label="`上传 ${kindLabel} 安装包`" @change="change" />
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
  </div>
</template>
