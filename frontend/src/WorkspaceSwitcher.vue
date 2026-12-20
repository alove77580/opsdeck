<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-20。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { api, getActiveWorkspaceId, post, setActiveWorkspaceId } from './api'
import Icon from './Icon.vue'

export type WorkspaceItem = {
  id: string
  name: string
  type: string
  memberCount?: number
  role?: string
  myRole?: string
}
const props = defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ changed: [workspace: WorkspaceItem] }>()
const personal: WorkspaceItem = { id: '', name: '个人空间', type: 'personal' }
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const nameInput = ref<HTMLInputElement | null>(null)
const items = ref<WorkspaceItem[]>([])
const activeId = ref(getActiveWorkspaceId())
const active = computed(() => items.value.find(item => item.id === activeId.value) || items.value.find(item => item.type === 'personal') || personal)
const personalSpace = computed(() => items.value.find(item => item.type === 'personal') || personal)
const organizations = computed(() => items.value.filter(item => item.type !== 'personal'))
const open = ref(false)
const available = ref(false)
const loading = ref(true)
const creating = ref(false)
const createOpen = ref(false)
const name = ref('')
const error = ref('')
const rejected = new Set<string>()
const controller = new AbortController()
let listGeneration = 0

function roleLabel(item: WorkspaceItem) {
  const role = item.myRole || item.role || 'member'
  return ({ owner: '所有者', admin: '管理员', ops: '运维', developer: '开发者', member: '成员', viewer: '只读成员' } as Record<string, string>)[role] || role
}
function select(item: WorkspaceItem, force = false) {
  if (!force && (props.disabled || creating.value)) return
  const changed = getActiveWorkspaceId() !== item.id || activeId.value !== item.id
  setActiveWorkspaceId(item.id)
  activeId.value = item.id
  open.value = false; createOpen.value = false; error.value = ''
  if (changed || force) emit('changed', item)
}
async function load() {
  const generation = ++listGeneration
  loading.value = true; error.value = ''
  try {
    const result = await api<WorkspaceItem[] | { workspaces?: WorkspaceItem[]; items?: WorkspaceItem[] }>('/api/workspaces', { signal: controller.signal })
    if (generation !== listGeneration || controller.signal.aborted) return
    const list = Array.isArray(result) ? result : result?.workspaces || result?.items || []
    items.value = list.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && !rejected.has(item.id))
    available.value = items.value.length > 0
    const stored = getActiveWorkspaceId()
    if (stored && !items.value.some(item => item.id === stored)) select(personalSpace.value, true)
    else activeId.value = stored
  } catch (cause) {
    if (generation !== listGeneration || controller.signal.aborted) return
    if ((cause as { status?: number }).status === 404) {
      items.value = []; available.value = false
      if (getActiveWorkspaceId()) select(personal, true)
    } else error.value = (cause as Error).message
  } finally { if (generation === listGeneration) loading.value = false }
}
async function showCreate() {
  createOpen.value = true; error.value = ''
  await nextTick(); nameInput.value?.focus()
}
async function create() {
  if (!name.value.trim() || creating.value || props.disabled) return
  creating.value = true; error.value = ''
  try {
    const result = await post<WorkspaceItem | { workspace: WorkspaceItem }>('/api/workspaces', { name: name.value.trim() })
    if (controller.signal.aborted) return
    const item = { role: 'owner', memberCount: 1, ...('workspace' in result ? result.workspace : result) }
    if (!item?.id || !item.name) throw new Error('组织已提交创建，请刷新工作区列表确认结果')
    items.value = [...items.value.filter(value => value.id !== item.id), item]
    name.value = ''; select(item, true)
  } catch (cause) { if (!controller.signal.aborted) error.value = (cause as Error).message }
  finally { creating.value = false }
}
function dismiss(event: Event) {
  if (!open.value || creating.value) return
  if (event instanceof KeyboardEvent) {
    if (event.key !== 'Escape') return
    open.value = false; trigger.value?.focus()
  } else if (!root.value?.contains(event.target as Node)) open.value = false
}
function recover(event: Event) {
  const id = (event as CustomEvent<{ id: string }>).detail?.id
  if (id) rejected.add(id)
  items.value = items.value.filter(item => !rejected.has(item.id))
  select(personalSpace.value, true)
  void load()
}
onMounted(() => {
  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('keydown', dismiss)
  window.addEventListener('opsdeck-workspace-invalid', recover)
  void load()
})
onUnmounted(() => {
  controller.abort(); listGeneration++
  document.removeEventListener('pointerdown', dismiss)
  document.removeEventListener('keydown', dismiss)
  window.removeEventListener('opsdeck-workspace-invalid', recover)
})
</script>

<template>
  <div ref="root" class="workspace-switcher">
    <button ref="trigger" type="button" class="space-trigger" :disabled="disabled || loading || (!available && !error)" :aria-expanded="open" :title="`当前工作空间：${active.name}`" @click="open = !open">
      <Icon :name="active.type === 'personal' ? 'user' : 'topology'" :size="15" />
      <span>{{ active.name }}</span><Icon v-if="available || error" name="chevron-down" :size="13" />
    </button>
    <div v-if="open" class="space-dropdown" aria-label="工作空间切换" :aria-busy="loading || creating">
      <p class="space-heading">工作空间</p>
      <button type="button" class="space-item" :class="{ selected: active.type === 'personal' }" :disabled="disabled || creating" :aria-pressed="active.type === 'personal'" @click="select(personalSpace)">
        <Icon name="user" :size="17" /><span class="space-name">{{ personalSpace.name }}</span><span class="space-tag">个人</span><Icon v-if="active.type === 'personal'" name="check" :size="15" />
      </button>
      <p v-if="organizations.length" class="space-heading">我的组织</p>
      <div class="space-organizations">
        <button v-for="item in organizations" :key="item.id" type="button" class="space-item" :class="{ selected: activeId === item.id }" :disabled="disabled || creating" :aria-pressed="activeId === item.id" @click="select(item)">
          <Icon name="topology" :size="17" /><span class="space-name">{{ item.name }}<small>{{ item.memberCount ?? 0 }} 位成员</small></span><span class="space-tag">{{ roleLabel(item) }}</span><Icon v-if="activeId === item.id" name="check" :size="15" />
        </button>
      </div>
      <div v-if="available" class="space-footer">
        <button v-if="!createOpen" type="button" class="space-action" :disabled="disabled || creating" @click="showCreate"><Icon name="plus" :size="15" />创建组织</button>
        <form v-else class="space-create" @submit.prevent="create">
          <label for="workspace-organization-name">组织名称</label>
          <input id="workspace-organization-name" ref="nameInput" v-model="name" required maxlength="80" autocomplete="organization" placeholder="输入组织名称" :disabled="creating || disabled" />
          <div><button type="button" class="secondary" :disabled="creating" @click="createOpen = false">取消</button><button type="submit" class="primary" :disabled="creating || disabled || !name.trim()">{{ creating ? '正在创建…' : '创建并切换' }}</button></div>
        </form>
        <a href="/console" class="space-action">管理组织与邀请 <span aria-hidden="true">↗</span></a>
      </div>
      <div v-if="error" class="space-error"><p role="alert">{{ error }}</p><button v-if="!createOpen" type="button" class="space-action" :disabled="loading" @click="load">重新读取</button></div>
    </div>
  </div>
</template>

<style scoped>
.workspace-switcher { position: relative; flex-shrink: 0; color: var(--text-1); }
.space-trigger { display: flex; align-items: center; gap: 7px; max-width: 175px; min-height: 32px; padding: 5px 9px; border: 1px solid var(--border); border-radius: 8px; color: inherit; background: var(--surface); font-size: 12px; }
.space-trigger > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.space-trigger:disabled { opacity: .8; cursor: default; }
.space-dropdown { position: absolute; top: calc(100% + 8px); left: 0; z-index: 100; width: min(304px, calc(100vw - 28px)); padding: 8px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); box-shadow: 0 16px 48px rgb(0 0 0 / .2); }
.space-heading { margin: 5px 9px 7px; color: var(--text-3); font-size: 11px; }
.space-item { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 42px; padding: 9px; border: 0; border-radius: 7px; background: transparent; color: inherit; text-align: left; font-size: 13px; }
.space-item:hover, .space-action:hover { background: var(--surface-2); }
.space-item.selected { background: var(--accent-soft, var(--surface-2)); color: var(--accent); }
.space-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.space-name small { display: block; margin-top: 3px; color: var(--text-3); font-size: 11px; }
.space-tag { flex-shrink: 0; padding: 2px 6px; border: 1px solid var(--border); border-radius: 5px; color: var(--text-3); font-size: 10px; }
.space-organizations { max-height: 260px; overflow-y: auto; }
.space-footer { margin-top: 7px; padding-top: 7px; border-top: 1px solid var(--border); }
.space-action { display: flex; align-items: center; gap: 7px; width: 100%; padding: 9px; border: 0; border-radius: 7px; background: transparent; color: var(--text-1); text-align: left; text-decoration: none; font-size: 12px; }
.space-action > span { margin-left: auto; color: var(--text-3); }
.space-create { display: grid; gap: 9px; padding: 9px; font-size: 12px; }
.space-create label { color: var(--text-3); }
.space-create input { width: 100%; min-width: 0; box-sizing: border-box; }
.space-create > div { display: flex; justify-content: flex-end; gap: 7px; }
.space-error { padding: 0 9px; font-size: 12px; overflow-wrap: anywhere; }
.space-error p { color: var(--danger, #c44545); }
.space-trigger:focus-visible, .space-item:focus-visible, .space-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 900px) { .space-trigger { max-width: 125px; } }
@media (max-width: 640px) {
  .space-dropdown {
    position: fixed;
    top: 56px;
    left: 12px;
    right: 12px;
    width: auto;
  }
}
</style>
