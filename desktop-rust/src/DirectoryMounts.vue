<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-15。
import { computed, ref, watch } from 'vue'
import { api, post } from './api'
import type { Container, DirectoryMount } from './types'

const props = defineProps<{ serverId: string; container: Container; admin: boolean; uploadDir: string; busy: boolean }>()
const emit = defineEmits<{ ready: [value: boolean] }>()
const mounts = ref<DirectoryMount[]>([])
const saved = ref('[]')
const loading = ref(true)
const saving = ref(false)
const loaded = ref(false)
const error = ref('')
const note = ref('')
let generation = 0
const dirty = computed(() => JSON.stringify(mounts.value) !== saved.value)
const coverage = computed(() => {
  if (!props.uploadDir) return true
  const all = [...(props.container.mounts || []), ...mounts.value.map(m => ({ ...m, type: 'bind' }))]
  const covered = all.filter(m => props.uploadDir === m.target || props.uploadDir.startsWith(m.target.replace(/\/$/, '') + '/')).sort((a, b) => b.target.length - a.target.length)
  return !!covered[0] && !covered[0].readOnly && ['bind', 'volume'].includes(covered[0].type)
})
watch([loaded, dirty, loading, saving, coverage], () => emit('ready', loaded.value && !dirty.value && !loading.value && !saving.value && coverage.value), { immediate: true })
watch(() => `${props.serverId}/${props.container.name}`, async () => {
  const request = ++generation
  loading.value = true; loaded.value = false; error.value = ''; mounts.value = []
  try {
    const result = await api<DirectoryMount[]>(`/api/servers/${props.serverId}/directory-mounts?container=${encodeURIComponent(props.container.name)}`)
    if (request !== generation) return
    mounts.value = result; saved.value = JSON.stringify(result); loaded.value = true
  } catch (e) { if (request === generation) error.value = (e as Error).message }
  finally { if (request === generation) loading.value = false }
}, { immediate: true })
function add(suggested = false) {
  const directory = suggested ? props.uploadDir : ''
  mounts.value.push({ source: directory, target: directory, readOnly: false, initialize: false })
}
async function save() {
  if (saving.value) return
  saving.value = true; error.value = ''; note.value = ''
  try {
    const result = await post<DirectoryMount[]>(`/api/servers/${props.serverId}/directory-mounts`, { container: props.container.name, mounts: mounts.value })
    mounts.value = result; saved.value = JSON.stringify(result); note.value = '已保存，下一次发布生效。保存配置不会操作服务器。'
  } catch (e) { error.value = (e as Error).message }
  finally { saving.value = false }
}
</script>

<template>
  <section class="directory-mounts">
    <div class="mount-heading"><h3>持久目录映射</h3><span v-if="loading" class="muted">读取配置中…</span></div>
    <p class="muted">为当前服务保存映射，发布及回滚保留目录数据。删除配置行不会自动移除容器已有挂载。</p>
    <p v-if="error" class="mount-error" role="alert">{{ error }}</p><p v-if="note" class="mount-note" role="status">{{ note }}</p>
    <div v-if="container.mounts?.length" class="existing-mounts"><strong>容器当前挂载</strong><p v-for="m in container.mounts" :key="m.target"><code>{{ m.source }}</code> → <code>{{ m.target }}</code> · {{ m.readOnly ? '只读' : '可写' }} · {{ m.type }}</p></div>
    <div v-for="(mount, i) in mounts" :key="i" class="mount-row">
      <label>宿主目录<input v-model.trim="mount.source" placeholder="/opt/upFiles" :disabled="!admin || busy || saving" /></label>
      <label>容器目录<input v-model.trim="mount.target" placeholder="/opt/upFiles" :disabled="!admin || busy || saving" /></label>
      <div class="mount-options"><label class="checkbox"><input v-model="mount.readOnly" type="checkbox" :disabled="!admin || busy || saving" @change="mount.initialize = false" /><span>只读</span></label><label class="checkbox"><input v-model="mount.initialize" type="checkbox" :disabled="!admin || mount.readOnly || busy || saving" /><span>允许创建宿主目录并自动修复权限</span></label><button v-if="admin" type="button" class="text-button mount-error" :disabled="busy || saving" @click="mounts.splice(i, 1)">删除配置行</button></div>
    </div>
    <p v-if="!coverage" class="mount-error">上传目录 {{ uploadDir }} 尚未配置可写的持久挂载，请补充映射并保存。</p>
    <div v-if="admin" class="mount-actions"><button type="button" class="secondary" :disabled="!loaded || busy || saving" @click="add()">添加映射</button><button v-if="uploadDir && !coverage" type="button" class="secondary" :disabled="!loaded || busy || saving" @click="add(true)">填入上传目录</button><button type="button" class="secondary" :disabled="!loaded || !dirty || busy || saving" @click="save">{{ saving ? '保存中…' : '保存目录映射' }}</button></div>
    <p v-if="dirty" class="muted">目录映射尚未保存，保存后才能发布。</p>
    <p v-if="!admin && !coverage" class="muted">请由管理员为该服务补充目录映射。</p>
    <p class="muted">勾选后，发布时会创建缺失目录，并按需修复目录本身的属主和写入权限。首次新增映射时，平台会在镜像构建成功后停止当前服务，自动备份并迁移容器内原有文件，校验通过后再启动新版本；原文件和备份保留。宿主已有文件不会被覆盖，同名但内容不同会中止发布并恢复原服务。新增文件仅允许容器运行用户读写，已有文件权限保持不变。</p>
  </section>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：颜色与圆角改用令牌。 */
.directory-mounts { border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 16px; margin: 16px 0; }
.mount-heading, .mount-actions, .mount-options { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.mount-heading h3 { margin: 0; font-size: 13px; }
.directory-mounts p { margin: 8px 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.mount-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 16px 0; padding-top: 12px; border-top: 1px solid var(--border); }
.mount-options { grid-column: 1 / -1; }
.mount-options label { margin: 0; }
.mount-error { color: var(--err); }
.mount-note { color: var(--ok); }
.existing-mounts { background: var(--surface-2); padding: 12px; border-radius: var(--radius); }
.existing-mounts strong { font-size: 12px; font-weight: 500; }
@media (max-width: 600px) { .mount-row { grid-template-columns: 1fr; } }
</style>
