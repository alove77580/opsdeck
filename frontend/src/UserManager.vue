<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 用户管理：账号维护、多角色分配、停用/启用与删除；角色通过专用接口分配，删除前需完成业务移交。
import './project.css'
import { computed, onMounted, reactive, ref } from 'vue'
import Icon from './Icon.vue'
import Pagination from './Pagination.vue'
import SpringModal from './SpringModal.vue'
import { api, post, putJSON } from './api'
import { can } from './authorization'
import type { RoleBrief } from './authorization'
import { usePagination } from './usePagination'

type Account = { id: string; username: string; name?: string; state: string; roles: RoleBrief[]; managerId?: string; legacyRole?: string; operation?: string }
type RoleRow = RoleBrief & { description: string; memberCount: number; systemKind: string; enabled: boolean }
const props = defineProps<{ currentUserId: string }>()
const emit = defineEmits<{ notify: [message: string, error?: boolean]; selfChanged: [] }>()
const users = ref<Account[]>([])
const roles = ref<RoleRow[]>([])
const query = ref('')
const stateFilter = ref('all')
const roleFilter = ref('all')
const error = ref('')
const working = ref(false)
const stateLabels: Record<string, string> = { active: '有效', disabled: '已停用', pending: '待修复（创建未完成）', deleting: '删除中', failed: '创建失败', unmigrated: '未迁移' }
async function load() {
  error.value = ''
  try {
    const tasks: Promise<unknown>[] = [api<Account[]>('/api/users').then(r => { users.value = r })]
    if (can('system.roles.view') || can('system.roles.assign')) tasks.push(api<RoleRow[]>('/api/roles').then(r => { roles.value = r }))
    await Promise.all(tasks)
  } catch (e) { error.value = (e as Error).message }
}
onMounted(load)
const filtered = computed(() => {
  const q = query.value.toLowerCase()
  return users.value.filter(u => {
    if (q && !(u.username + (u.name || '') + u.roles.map(r => r.name).join('')).toLowerCase().includes(q)) return false
    if (stateFilter.value !== 'all' && u.state !== stateFilter.value) return false
    if (roleFilter.value === '__none__' && u.roles.length > 0) return false
    if (roleFilter.value !== 'all' && roleFilter.value !== '__none__' && !u.roles.some(r => r.id === roleFilter.value)) return false
    return true
  })
})
const hasFilter = computed(() => Boolean(query.value || stateFilter.value !== 'all' || roleFilter.value !== 'all'))
function resetFilters() { query.value = ''; stateFilter.value = 'all'; roleFilter.value = 'all' }
const pagination = usePagination(filtered, () => `${query.value}|${stateFilter.value}|${roleFilter.value}`)
const canAssign = computed(() => can('system.roles.assign') || can('system.superadmin.assign'))

const editOpen = ref(false)
const form = reactive({ id: '', username: '', name: '', password: '', roleIds: [] as string[] })
function edit(u?: Account) {
  Object.assign(form, { id: u?.id || '', username: u?.username || '', name: u?.name || '', password: '', roleIds: [] })
  editOpen.value = true
}
async function save() {
  working.value = true
  try {
    if (form.id) {
      await api(`/api/users/${form.id}`, { method: 'PUT', body: JSON.stringify({ username: form.username, name: form.name, password: form.password }) })
      if (form.id === props.currentUserId && form.password) { emit('selfChanged'); return }
    } else await post('/api/users', { username: form.username, name: form.name, password: form.password, roleIds: form.roleIds })
    editOpen.value = false
    emit('notify', form.id ? '账号已更新' : '账号已创建')
    await load()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { working.value = false; form.password = '' }
}

const roleOpen = ref(false)
const roleTarget = ref<Account | null>(null)
const roleSelection = ref<string[]>([])
function editRoles(u: Account) { roleTarget.value = u; roleSelection.value = u.roles.map(r => r.id); roleOpen.value = true }
const removedRoles = computed(() => roleTarget.value?.roles.filter(r => !roleSelection.value.includes(r.id)) || [])
async function saveRoles() {
  if (!roleTarget.value) return
  working.value = true
  try {
    await putJSON(`/api/users/${roleTarget.value.id}/roles`, { roleIds: roleSelection.value })
    roleOpen.value = false
    emit('notify', '角色已更新，相关账号权限即时生效')
    if (roleTarget.value.id === props.currentUserId) emit('selfChanged')
    await load()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { working.value = false }
}
async function toggle(u: Account) {
  const disabling = u.state === 'active'
  if (!confirm(disabling ? `停用「${u.username}」？停用后立即撤销其全部会话，需先移交其负责的项目、工作项与审批。` : `启用「${u.username}」？`)) return
  try { await post(`/api/users/${u.id}/${disabling ? 'disable' : 'enable'}`); emit('notify', disabling ? '账号已停用' : '账号已启用'); await load() }
  catch (e) { emit('notify', (e as Error).message, true) }
}
async function remove(u: Account) {
  if (!confirm(`删除账号「${u.username}」？删除前需完成业务移交；历史记录保留姓名快照，会话立即失效。`)) return
  try { await api(`/api/users/${u.id}`, { method: 'DELETE' }); emit('notify', '账号已删除'); await load() }
  catch (e) { emit('notify', (e as Error).message, true) }
}
</script>

<template>
  <div class="section-heading"><div><h2>用户管理</h2><p>一个账号可拥有多个角色；能力与数据授权按每个角色分别生效，不会拼接成更大范围。</p></div><button v-if="can('system.users.manage')" class="primary" @click="edit()"><Icon name="plus" />创建账号</button></div>
  <div class="pj-toolbar user-head-tools">
    <input v-model.trim="query" class="search" placeholder="搜索用户名、姓名或角色" aria-label="搜索账号" />
    <select v-model="stateFilter" aria-label="筛选状态"><option value="all">全部状态</option><option value="active">有效</option><option value="disabled">已停用</option><option value="pending">待修复</option><option value="deleting">删除中</option><option value="failed">创建失败</option></select>
    <select v-model="roleFilter" aria-label="筛选角色"><option value="all">全部角色</option><option value="__none__">无角色</option><option v-for="r in roles" :key="r.id" :value="r.id">{{ r.name }}</option></select>
    <button v-if="hasFilter" type="button" class="secondary" @click="resetFilters">重置</button>
    <span class="muted">共 {{ filtered.length }} / {{ users.length }} 个账号</span>
  </div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <div class="panel table-wrap"><table><thead><tr><th>用户名 / 姓名</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>
    <tr v-for="u in pagination.items" :key="u.id"><td>{{ u.username }}<small>{{ u.name || '未填写姓名' }}<template v-if="u.legacyRole"> · 迁移自 {{ u.legacyRole }}</template></small></td>
      <td><span v-for="r in u.roles" :key="r.id" :class="['badge', r.systemKind === 'super' ? 'purple' : r.enabled ? 'neutral' : 'cancelled']" style="margin:0 4px 4px 0">{{ r.name }}{{ r.enabled ? '' : '（已停用）' }}</span><span v-if="!u.roles.length" class="inline-error">无角色（无业务权限）</span></td>
      <td><span :class="['badge', u.state === 'active' ? 'green' : 'cancelled']">{{ stateLabels[u.state] || u.state }}</span></td>
      <td><div class="user-actions"><button v-if="can('system.users.manage')" class="text-button" @click="edit(u)">编辑</button><button v-if="canAssign" class="text-button" @click="editRoles(u)">分配角色</button><button v-if="can('system.users.manage') && ['active','disabled'].includes(u.state) && u.id !== currentUserId" class="text-button" @click="toggle(u)">{{ u.state === 'active' ? '停用' : '启用' }}</button><button v-if="can('system.users.manage') && u.id !== currentUserId" class="text-button user-delete" @click="remove(u)">删除</button></div></td></tr>
    <tr v-if="!filtered.length"><td colspan="4" class="muted" style="text-align:center;padding:24px">{{ hasFilter ? '没有符合筛选条件的账号' : '暂无账号记录' }}</td></tr>
  </tbody></table></div>
  <Pagination v-if="pagination.total > 0" v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="用户" />

  <SpringModal :open="editOpen" :locked="working" @close="editOpen = false">
    <form class="modal" @submit.prevent="save">
      <div class="modal-heading"><h2>{{ form.id ? '编辑账号' : '创建账号' }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="editOpen = false"><Icon name="close" /></button></div>
      <label>用户名<input v-model="form.username" minlength="3" maxlength="40" pattern="[a-zA-Z0-9_-]+" required /></label>
      <label>姓名（可选）<input v-model.trim="form.name" maxlength="40" /></label>
      <label>{{ form.id ? '新密码（留空保留原密码）' : '初始密码（至少 12 位）' }}<input v-model="form.password" type="password" minlength="12" autocomplete="new-password" :required="!form.id" /></label>
      <fieldset v-if="!form.id && canAssign" class="user-role-scroll"><legend>角色（创建后可再调整）</legend><label v-for="r in roles.filter(r => r.enabled)" :key="r.id" class="checkbox"><input v-model="form.roleIds" type="checkbox" :value="r.id" /><span>{{ r.name }}<small class="muted"> {{ r.description }}</small></span></label></fieldset>
      <p v-if="!form.id && !form.roleIds.length" class="muted">未分配角色的账号可以登录，但没有任何业务权限。</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="editOpen = false">取消</button><button class="primary" :disabled="working">保存</button></div>
    </form>
  </SpringModal>
  <SpringModal :open="roleOpen" :locked="working" @close="roleOpen = false">
    <form v-if="roleTarget" class="modal" @submit.prevent="saveRoles">
      <div class="modal-heading"><h2>分配角色 · {{ roleTarget.username }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="roleOpen = false"><Icon name="close" /></button></div>
      <div class="user-role-scroll"><label v-for="r in roles" :key="r.id" class="checkbox"><input v-model="roleSelection" type="checkbox" :value="r.id" :disabled="!r.enabled && !roleSelection.includes(r.id)" /><span>{{ r.name }}<small class="muted"> {{ r.systemKind === 'super' ? '（需超级管理员分配权限）' : '' }}{{ r.enabled ? '' : '（已停用）' }} {{ r.description }}</small></span></label></div>
      <p v-if="removedRoles.length" class="pj-warning">将撤销：{{ removedRoles.map(r => r.name).join('、') }}。系统至少保留一名有效超级管理员，只能分配自己可管理范围内的角色。</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="roleOpen = false">取消</button><button class="primary" :disabled="working">保存</button></div>
    </form>
  </SpringModal>
</template>
<style scoped>
.user-head-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.user-role-scroll{display:grid;gap:8px;max-height:240px;overflow-y:auto;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface-2)}
</style>
