<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 角色权限：菜单树、操作权限、数据授权三个区域；勾选操作自动补齐必要查看能力并明确展示。菜单只能调整名称、顺序和显示。
import './project.css'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import Pagination from './Pagination.vue'
import SpringModal from './SpringModal.vue'
import { api, post, putJSON } from './api'
import { can, type MenuItem, type WorkspaceInfo } from './authorization'
import { usePagination } from './usePagination'

type Permission = { code: string; name: string; group: string; kind: 'page' | 'action'; scope: string; requires?: string[] }
type Scope = { resourceKind: string; selector: string; itemScope?: string; resourceId?: string }
type Role = { id: string; code: string; name: string; description: string; enabled: boolean; systemKind: string; permissions: string[]; scopes: Scope[]; memberCount: number; version: number; editable: boolean }
type RoutePerm = { pattern: string; perm: string; scope: string }
const emit = defineEmits<{ notify: [message: string, error?: boolean]; changed: [] }>()
const catalog = ref<Permission[]>([])
const menus = ref<MenuItem[]>([])
const workspaces = ref<WorkspaceInfo[]>([])
const routes = ref<RoutePerm[]>([])
const roles = ref<Role[]>([])
const selectedId = ref('')
const tab = ref<'roles' | 'menus' | 'routes'>('roles')
const working = ref(false)
const error = ref('')
const servers = ref<{ id: string; name: string }[]>([])
const databases = ref<{ id: string; name: string }[]>([])
const projects = ref<{ id: string; code: string; name: string }[]>([])
async function load() {
  error.value = ''
  try {
    const [c, r] = await Promise.all([api<{ permissions: Permission[]; menus: MenuItem[]; workspaces: WorkspaceInfo[]; routes: RoutePerm[] }>('/api/permission-catalog'), api<Role[]>('/api/roles')])
    catalog.value = c.permissions; menus.value = c.menus; workspaces.value = c.workspaces; routes.value = c.routes; roles.value = r
    if (!roles.value.some(x => x.id === selectedId.value)) selectedId.value = roles.value[0]?.id || ''
  } catch (e) { error.value = (e as Error).message }
  // 指定资源授权的候选，仅加载当前账号可见的资源，读取失败时仍可手工输入编号。
  api<{ id: string; name: string }[]>('/api/servers').then(v => { servers.value = v }).catch(() => undefined)
  api<{ id: string; name: string }[]>('/api/databases').then(v => { databases.value = v }).catch(() => undefined)
  api<{ items: { id: string; code: string; name: string }[] }>('/api/projects?pageSize=100').then(v => { projects.value = v.items }).catch(() => undefined)
}
onMounted(load)
const selected = computed(() => roles.value.find(r => r.id === selectedId.value))
const draft = reactive({ perms: new Set<string>(), scopes: [] as Scope[], name: '', description: '', enabled: true })
watch(selected, r => { if (r) { draft.perms = new Set(r.permissions); draft.scopes = r.scopes.map(s => ({ ...s })); draft.name = r.name; draft.description = r.description; draft.enabled = r.enabled } }, { immediate: true })
const groups = computed(() => {
  const out = new Map<string, Permission[]>()
  for (const p of catalog.value) out.set(p.group, [...(out.get(p.group) || []), p])
  return [...out.entries()]
})
// 预览将自动补齐的查看能力。
const autoAdded = computed(() => {
  const set = new Set(draft.perms)
  const added: string[] = []
  let changed = true
  while (changed) {
    changed = false
    for (const code of [...set]) for (const need of catalog.value.find(p => p.code === code)?.requires || []) if (!set.has(need)) { set.add(need); added.push(need); changed = true }
  }
  return added
})
const nameOf = (code: string) => catalog.value.find(p => p.code === code)?.name || code
function toggle(code: string, checked: boolean) { const next = new Set(draft.perms); if (checked) next.add(code); else next.delete(code); draft.perms = next }
const scopeKinds = computed(() => new Set(catalog.value.filter(p => draft.perms.has(p.code) && p.scope).map(p => p.scope)))
function addScope(kind: string) { draft.scopes.push({ resourceKind: kind, selector: kind === 'project' ? 'joined' : 'all', itemScope: kind === 'project' ? 'self' : '', resourceId: '' }) }
const resourcesOf = (kind: string) => kind === 'server' ? servers.value.map(s => ({ id: s.id, label: s.name })) : kind === 'database' ? databases.value.map(d => ({ id: d.id, label: d.name })) : projects.value.map(p => ({ id: p.id, label: `${p.code} · ${p.name}` }))
async function saveRole() {
  const r = selected.value
  if (!r) return
  if (r.enabled && !draft.enabled && r.memberCount && !confirm(`停用「${r.name}」将影响 ${r.memberCount} 个账号，他们会立即失去该角色的能力。确认？`)) return
  working.value = true
  try {
    await putJSON(`/api/roles/${r.id}`, { name: draft.name, description: draft.description, enabled: draft.enabled, expectedVersion: r.version })
    const fresh = await api<Role>(`/api/roles/${r.id}`)
    const scopes = draft.scopes.map(s => ({ resourceKind: s.resourceKind, selector: s.selector, itemScope: s.resourceKind === 'project' ? s.itemScope : '', resourceId: s.selector === 'specified' ? s.resourceId : '' }))
    const result = await putJSON<{ autoAdded: string[] }>(`/api/roles/${r.id}/permissions`, { permissions: [...draft.perms], scopes, expectedVersion: fresh.version })
    emit('notify', result.autoAdded.length ? `已保存，并自动补齐查看能力：${result.autoAdded.map(nameOf).join('、')}` : '角色已保存')
    emit('changed')
    await load()
  } catch (e) { emit('notify', (e as Error).message, true); await load() }
  finally { working.value = false }
}
const createOpen = ref(false)
const createForm = reactive({ code: '', name: '', description: '', copyFrom: '' })
async function createRole() {
  working.value = true
  try {
    const role = await post<Role>('/api/roles', createForm)
    createOpen.value = false
    selectedId.value = role.id
    emit('notify', '角色已创建；新建角色默认没有任何授权')
    await load()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { working.value = false }
}
function openCreate(copy = '') { Object.assign(createForm, { code: '', name: '', description: '', copyFrom: copy }); createOpen.value = true }
const menuDraft = ref<MenuItem[]>([])
watch(menus, list => { menuDraft.value = list.map(m => ({ ...m })) }, { immediate: true })
async function saveMenus() {
  working.value = true
  try { await putJSON('/api/menu-preferences', { items: menuDraft.value.map(m => ({ code: m.code, label: m.label, order: m.order, enabled: m.enabled })) }); emit('notify', '菜单配置已保存'); emit('changed'); await load() }
  catch (e) { emit('notify', (e as Error).message, true) }
  finally { working.value = false }
}
// 角色列表搜索与分组：系统保留、预置、旧角色兼容、自定义。
const roleQuery = ref('')
const roleSections = computed(() => {
  const q = roleQuery.value.trim().toLowerCase()
  const list = roles.value.filter(r => !q || (r.name + r.code + r.description).toLowerCase().includes(q))
  return ['super', 'builtin', 'legacy', 'custom'].map(kind => ({ kind, items: list.filter(r => r.systemKind === kind) })).filter(x => x.items.length)
})
// 右侧详情分为功能权限与数据授权两个页签，避免一屏堆叠全部内容。
const detailTab = ref<'perms' | 'scopes'>('perms')
const permQuery = ref('')
const onlySelected = ref(false)
const collapsed = ref(new Set<string>())
const visibleGroups = computed(() => {
  const q = permQuery.value.trim().toLowerCase()
  return groups.value.map(([group, items]) => ({
    group,
    all: items,
    items: items.filter(p => (!q || (p.name + p.code + group).toLowerCase().includes(q)) && (!onlySelected.value || draft.perms.has(p.code))),
    selected: items.filter(p => draft.perms.has(p.code)).length,
  })).filter(g => g.items.length)
})
function toggleGroup(items: Permission[], checked: boolean) { const next = new Set(draft.perms); for (const p of items) { if (checked) next.add(p.code); else next.delete(p.code) } draft.perms = next }
function toggleCollapse(group: string) { const next = new Set(collapsed.value); if (next.has(group)) next.delete(group); else next.add(group); collapsed.value = next }
const scopeTypes: Record<string, string> = { server: '服务器', database: '数据库', project: '项目' }
const groupScope = (items: Permission[]) => [...new Set(items.map(p => p.scope).filter(Boolean))].map(k => scopeTypes[k]).join('、')
// 未保存修改提示：与已保存的定义比较。
const dirty = computed(() => {
  const r = selected.value
  if (!r) return false
  const perms = [...draft.perms].sort().join(',') !== [...r.permissions].sort().join(',')
  const norm = (x: Scope[]) => JSON.stringify(x.map(s => [s.resourceKind, s.selector, s.itemScope || '', s.resourceId || '']).sort())
  return perms || norm(draft.scopes) !== norm(r.scopes) || draft.name !== r.name || draft.description !== r.description || draft.enabled !== r.enabled
})
function resetDraft() { const r = selected.value; if (r) { draft.perms = new Set(r.permissions); draft.scopes = r.scopes.map(x => ({ ...x })); draft.name = r.name; draft.description = r.description; draft.enabled = r.enabled } }
function selectRole(id: string) { if (dirty.value && !confirm('当前角色有未保存的修改，切换后将丢弃。确认切换？')) return; selectedId.value = id }
const scopeIcons: Record<string, string> = { project: 'grid', server: 'server', database: 'database' }
const kindLabels: Record<string, string> = { super: '系统保留', builtin: '预置', legacy: '旧角色兼容', custom: '自定义' }
const selectorLabels: Record<string, string> = { specified: '指定', joined: '参与的', owned: '负责的', all: '全部' }
const itemLabels: Record<string, string> = { self: '本人负责', self_and_subordinates: '本人及下级', all: '项目全部' }
const resourceLabels: Record<string, string> = { project: '项目', server: '服务器', database: '数据库连接' }
const routeQuery = ref('')
const routeScopeFilter = ref('all')
const filteredRoutes = computed(() => {
  const q = routeQuery.value.trim().toLowerCase()
  return routes.value.filter(r => {
    if (routeScopeFilter.value === 'none' && r.scope) return false
    if (routeScopeFilter.value !== 'all' && routeScopeFilter.value !== 'none' && r.scope !== routeScopeFilter.value) return false
    if (!q) return true
    return `${r.pattern} ${r.perm || ''} ${r.perm ? nameOf(r.perm) : ''}`.toLowerCase().includes(q)
  })
})
const hasRouteFilter = computed(() => Boolean(routeQuery.value.trim() || routeScopeFilter.value !== 'all'))
function resetRouteFilter() { routeQuery.value = ''; routeScopeFilter.value = 'all' }
const routePagination = usePagination(filteredRoutes, () => `${routeQuery.value}|${routeScopeFilter.value}`)
</script>

<template>
  <div class="section-heading"><div><h2>角色权限</h2><p>菜单由代码注册的能力目录生成；后端对每个接口按同一能力校验，前端隐藏不是授权依据。</p></div><button v-if="can('system.roles.manage')" class="primary" @click="openCreate()"><Icon name="plus" />新建角色</button></div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <div class="container-tabs" role="tablist"><button role="tab" :aria-selected="tab === 'roles'" @click="tab = 'roles'">角色与授权</button><button role="tab" :aria-selected="tab === 'menus'" @click="tab = 'menus'">菜单配置</button><button role="tab" :aria-selected="tab === 'routes'" @click="tab = 'routes'">接口权限映射</button></div>
  <div v-if="tab === 'roles'" class="rm-layout">
    <aside class="rm-sidebar">
      <input v-model.trim="roleQuery" class="rm-search" placeholder="搜索角色名称或编码" aria-label="搜索角色" />
      <div v-for="section in roleSections" :key="section.kind" class="rm-role-section">
        <p class="rm-section-label">{{ kindLabels[section.kind] }}</p>
        <button v-for="r in section.items" :key="r.id" type="button" class="rm-role" :class="{ active: r.id === selectedId, disabled: !r.enabled }" :aria-current="r.id === selectedId" @click="selectRole(r.id)">
          <span class="rm-role-icon" :class="r.systemKind"><Icon :name="r.systemKind === 'super' ? 'shield' : r.systemKind === 'legacy' ? 'history' : 'user'" :size="15" /></span>
          <span class="rm-role-text"><strong>{{ r.name }}</strong><small>{{ r.code }}</small></span>
          <span class="rm-role-meta"><span v-if="!r.enabled" class="rm-chip muted">已停用</span><span class="rm-count" :title="`${r.memberCount} 个账号`">{{ r.memberCount }}</span></span>
        </button>
      </div>
      <p v-if="!roleSections.length" class="muted rm-empty">没有匹配的角色</p>
    </aside>

    <section v-if="selected" class="rm-detail">
      <header class="rm-head">
        <div class="rm-head-main">
          <span class="rm-head-icon" :class="selected.systemKind"><Icon :name="selected.systemKind === 'super' ? 'shield' : 'user'" :size="20" /></span>
          <div>
            <h3>{{ selected.name }} <span class="rm-chip">{{ kindLabels[selected.systemKind] }}</span><span v-if="!selected.enabled" class="rm-chip warn">已停用</span></h3>
            <p><code>{{ selected.code }}</code> · {{ selected.memberCount }} 个账号使用 · 已授予 {{ selected.permissions.length }} 项能力、{{ selected.scopes.length }} 条数据授权</p>
          </div>
        </div>
        <button v-if="can('system.roles.manage') && selected.systemKind !== 'super'" type="button" class="secondary" @click="openCreate(selected.id)">复制为新角色</button>
      </header>

      <div v-if="selected.systemKind === 'super'" class="rm-notice"><Icon name="shield" :size="16" /><span>超级管理员为系统保留身份，拥有全部能力与资源，不能在此编辑；授予或撤销需要“超级管理员身份分配”权限。系统始终保留至少一名有效超级管理员。</span></div>
      <template v-else>
        <div v-if="!selected.editable" class="rm-notice"><Icon name="lock" :size="16" /><span>该角色超出您的授权上限或您没有角色维护权限，只能查看。</span></div>
        <fieldset class="rm-fieldset" :disabled="!selected.editable || working">
          <div class="rm-basic">
            <label class="rm-field"><span>角色名称</span><input v-model.trim="draft.name" maxlength="40" required /></label>
            <label class="rm-field grow"><span>说明</span><input v-model.trim="draft.description" maxlength="200" placeholder="一句话说明该角色的用途" /></label>
            <label class="rm-switch" :title="draft.enabled ? '已启用' : '已停用'"><input v-model="draft.enabled" type="checkbox" role="switch" /><span class="rm-switch-track"><span></span></span><span>{{ draft.enabled ? '启用' : '停用' }}</span></label>
          </div>

          <div class="rm-tabs" role="tablist">
            <button type="button" role="tab" :aria-selected="detailTab === 'perms'" @click="detailTab = 'perms'">功能权限<span class="rm-badge">{{ draft.perms.size }}</span></button>
            <button type="button" role="tab" :aria-selected="detailTab === 'scopes'" @click="detailTab = 'scopes'">数据授权<span class="rm-badge">{{ draft.scopes.length }}</span><span v-if="[...scopeKinds].some(k => !draft.scopes.some(s => s.resourceKind === k))" class="rm-dot" title="有能力缺少对应数据授权"></span></button>
          </div>

          <div v-if="detailTab === 'perms'" class="rm-pane">
            <div class="rm-toolbar">
              <input v-model.trim="permQuery" class="rm-search" placeholder="搜索能力名称或编码" aria-label="搜索能力" />
              <label class="ui-switch-label"><input v-model="onlySelected" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>只看已选</span></label>
              <span class="rm-legend"><span class="rm-tag page">页面</span>只授予查看 <span class="rm-tag action">操作</span>会自动补齐查看</span>
            </div>
            <div v-if="autoAdded.length" class="rm-notice info"><Icon name="sparkles" :size="16" /><span>保存时将自动补齐：{{ autoAdded.map(nameOf).join('、') }}</span></div>
            <div class="rm-groups">
              <section v-for="g in visibleGroups" :key="g.group" class="rm-group">
                <header>
                  <button type="button" class="rm-group-title" :aria-expanded="!collapsed.has(g.group)" @click="toggleCollapse(g.group)"><Icon name="chevron-down" :size="14" :class="{ turned: collapsed.has(g.group) }" />{{ g.group }}<small v-if="groupScope(g.all)">按{{ groupScope(g.all) }}授权生效</small></button>
                  <span class="rm-progress"><span :style="{ width: `${g.selected / g.all.length * 100}%` }"></span></span>
                  <span class="rm-group-count">{{ g.selected }}/{{ g.all.length }}</span>
                  <label class="rm-check"><input type="checkbox" :checked="g.selected === g.all.length" :indeterminate.prop="g.selected > 0 && g.selected < g.all.length" @change="toggleGroup(g.all, ($event.target as HTMLInputElement).checked)" />全选</label>
                </header>
                <div v-show="!collapsed.has(g.group)" class="rm-perms">
                  <label v-for="perm in g.items" :key="perm.code" class="rm-perm" :class="{ on: draft.perms.has(perm.code) }">
                    <input type="checkbox" :checked="draft.perms.has(perm.code)" @change="toggle(perm.code, ($event.target as HTMLInputElement).checked)" />
                    <span class="rm-perm-text"><span class="rm-perm-name"><span class="rm-tag" :class="perm.kind">{{ perm.kind === 'page' ? '页面' : '操作' }}</span>{{ perm.name }}</span><code>{{ perm.code }}</code></span>
                  </label>
                </div>
              </section>
              <p v-if="!visibleGroups.length" class="muted rm-empty">没有匹配的能力</p>
            </div>
          </div>

          <div v-else class="rm-pane">
            <p class="rm-hint">能力只在本角色的数据授权内生效；项目授权同时决定项目集合与项目内的工作项范围。</p>
            <div v-for="kind in [...scopeKinds].filter(k => !draft.scopes.some(s => s.resourceKind === k))" :key="kind" class="rm-notice warn"><Icon name="shield" :size="16" /><span>已选择{{ resourceLabels[kind] }}相关能力，但没有{{ resourceLabels[kind] }}数据授权，这些能力不会生效。</span></div>
            <div v-if="draft.scopes.length" class="rm-scopes">
              <div class="rm-scope rm-scope-head"><span>资源</span><span>范围</span><span>指定资源</span><span>工作项范围</span><span></span></div>
              <div v-for="(s, i) in draft.scopes" :key="i" class="rm-scope">
                <span class="rm-scope-kind"><Icon :name="scopeIcons[s.resourceKind]" :size="15" /><select v-model="s.resourceKind" aria-label="资源类型"><option v-for="(label, key) in resourceLabels" :key="key" :value="key">{{ label }}</option></select></span>
                <select v-model="s.selector" aria-label="范围"><option value="all">全部</option><option value="specified">指定</option><template v-if="s.resourceKind === 'project'"><option value="joined">参与的</option><option value="owned">负责的</option></template></select>
                <select v-if="s.selector === 'specified'" v-model="s.resourceId" aria-label="指定资源"><option value="" disabled>选择资源</option><option v-for="x in resourcesOf(s.resourceKind)" :key="x.id" :value="x.id">{{ x.label }}</option><option v-if="s.resourceId && !resourcesOf(s.resourceKind).some(x => x.id === s.resourceId)" :value="s.resourceId">{{ s.resourceId }}</option></select><span v-else class="rm-scope-text">{{ selectorLabels[s.selector] }}{{ resourceLabels[s.resourceKind] }}</span>
                <select v-if="s.resourceKind === 'project'" v-model="s.itemScope" aria-label="工作项范围"><option v-for="(label, key) in itemLabels" :key="key" :value="key">{{ label }}</option></select><span v-else class="rm-scope-text">—</span>
                <button type="button" class="icon-button" aria-label="删除该授权" title="删除" @click="draft.scopes.splice(i, 1)"><Icon name="trash" :size="15" /></button>
              </div>
            </div>
            <div v-else class="rm-empty-box">尚未添加数据授权，涉及服务器、数据库或项目的能力暂不生效。</div>
            <div class="rm-add"><button v-for="kind in ['project','server','database']" :key="kind" type="button" class="secondary" @click="addScope(kind)"><Icon name="plus" :size="14" />{{ resourceLabels[kind] }}授权</button></div>
          </div>
        </fieldset>
        <footer v-if="selected.editable" class="rm-savebar" :class="{ dirty }">
          <span>{{ dirty ? '有未保存的修改' : '已与保存的配置一致' }}</span>
          <button type="button" class="secondary" :disabled="!dirty || working" @click="resetDraft">撤销修改</button>
          <button type="button" class="primary" :disabled="!dirty || working" @click="saveRole">{{ working ? '保存中…' : '保存角色' }}</button>
        </footer>
      </template>
    </section>
  </div>
  <div v-else-if="tab === 'menus'" class="panel table-wrap">
    <table><thead><tr><th>工作区</th><th>菜单编码</th><th>显示名称</th><th>排序</th><th>显示</th><th>所需能力</th></tr></thead><tbody>
      <tr v-for="m in menuDraft" :key="m.code"><td>{{ workspaces.find(w => w.code === m.workspace)?.label }}</td><td><code>{{ m.code }}</code></td><td><input v-model.trim="m.label" maxlength="20" :disabled="!can('system.roles.manage')" /></td><td><input v-model.number="m.order" type="number" min="0" max="10000" style="width:80px" :disabled="!can('system.roles.manage')" /></td><td><input v-model="m.enabled" type="checkbox" role="switch" class="ui-switch ui-switch-sm" :disabled="!can('system.roles.manage') || m.code === 'roles'" /></td><td><code>{{ m.perm }}</code></td></tr>
    </tbody></table>
    <div class="modal-footer"><button v-if="can('system.roles.manage')" class="primary" :disabled="working" @click="saveMenus">保存菜单配置</button></div>
  </div>
  <template v-else>
    <div class="pj-toolbar">
      <input v-model.trim="routeQuery" class="search" placeholder="搜索接口路径、能力名称或编码" aria-label="搜索接口权限映射" />
      <select v-model="routeScopeFilter" aria-label="筛选校验范围"><option value="all">全部范围</option><option value="server">服务器授权</option><option value="database">数据库连接授权</option><option value="task">任务所属服务器授权</option><option value="none">无自动范围</option></select>
      <button v-if="hasRouteFilter" type="button" class="secondary" @click="resetRouteFilter">重置</button>
      <span class="muted">共 {{ filteredRoutes.length }} / {{ routes.length }} 条</span>
    </div>
    <div class="panel table-wrap"><table><thead><tr><th>接口</th><th>所需能力</th><th>自动校验范围</th></tr></thead><tbody>
      <tr v-for="r in routePagination.items" :key="r.pattern"><td><code>{{ r.pattern }}</code></td><td>{{ r.perm ? `${nameOf(r.perm)}（${r.perm}）` : '仅需登录（处理器内细分校验）' }}</td><td>{{ { server: '服务器授权', database: '数据库连接授权', task: '任务所属服务器授权' }[r.scope] || '—' }}</td></tr>
      <tr v-if="!filteredRoutes.length"><td colspan="3" class="muted" style="text-align:center;padding:24px">{{ hasRouteFilter ? '没有符合筛选条件的接口' : '暂无接口权限映射' }}</td></tr>
    </tbody></table></div>
    <Pagination v-if="routePagination.total > 0" v-model:page="routePagination.page" v-model:page-size="routePagination.pageSize" :total="routePagination.total" label="接口权限映射" />
  </template>

  <SpringModal :open="createOpen" :locked="working" @close="createOpen = false">
    <form class="modal" @submit.prevent="createRole">
      <div class="modal-heading"><h2>{{ createForm.copyFrom ? '复制角色' : '新建角色' }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="createOpen = false"><Icon name="close" /></button></div>
      <label>角色编码（创建后不可修改）<input v-model.trim="createForm.code" pattern="[a-z][a-z0-9_]{1,39}" required placeholder="小写字母开头，如 qa_lead" /></label>
      <label>名称<input v-model.trim="createForm.name" maxlength="40" required /></label>
      <label>说明<input v-model.trim="createForm.description" maxlength="200" /></label>
      <p class="muted">{{ createForm.copyFrom ? '将复制来源角色的能力与数据授权（不得超出您的授权上限）。' : '新建普通角色默认没有任何能力与数据授权。' }}</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="createOpen = false">取消</button><button class="primary" :disabled="working">创建</button></div>
    </form>
  </SpringModal>
</template>

<style scoped>
/* 作者：Lethe；创建日期：2026-11-09。角色权限页面布局：左侧角色导航、右侧详情分页签，底部固定保存栏。 */
.rm-layout{display:grid;grid-template-columns:280px minmax(0,1fr);gap:16px;align-items:start}
.rm-sidebar{position:sticky;top:12px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);padding:10px;display:flex;flex-direction:column;gap:2px;max-height:calc(100vh - 160px);overflow-y:auto}
.rm-search{width:100%;margin-bottom:6px}
.rm-section-label{margin:10px 6px 4px;font-size:11px;color:var(--text-4);letter-spacing:.04em}
.rm-role{display:flex;align-items:center;gap:10px;width:100%;height:auto;min-height:0;padding:8px;border:1px solid transparent;border-radius:var(--radius);background:transparent;text-align:left;justify-content:flex-start}
.rm-role:hover{background:var(--surface-2)}
.rm-role.active{background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 35%,transparent)}
.rm-role.disabled .rm-role-text{opacity:.6}
.rm-role-icon,.rm-head-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:8px;background:var(--surface-2);color:var(--text-3)}
.rm-role-icon.super,.rm-head-icon.super{background:var(--violet-bg);color:var(--violet)}
.rm-role-icon.builtin,.rm-head-icon.builtin{background:var(--info-bg);color:var(--info)}
.rm-role-icon.custom,.rm-head-icon.custom{background:var(--ok-bg);color:var(--ok)}
.rm-role-text{flex:1;min-width:0;display:flex;flex-direction:column}
.rm-role-text strong{font-size:13px;font-weight:500;color:var(--text-1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rm-role-text small{font-size:11px;color:var(--text-4);font-family:var(--font-mono,monospace)}
.rm-role-meta{display:flex;align-items:center;gap:4px}
.rm-count{min-width:22px;height:20px;padding:0 6px;border-radius:999px;background:var(--surface-2);color:var(--text-3);font-size:11px;display:inline-flex;align-items:center;justify-content:center}
.rm-detail{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);min-width:0}
.rm-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border)}
.rm-head-main{display:flex;align-items:center;gap:12px;min-width:0}
.rm-head-icon{width:40px;height:40px;border-radius:10px}
.rm-head h3{margin:0;font-size:16px;font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rm-head p{margin:4px 0 0;font-size:12px;color:var(--text-3)}
.rm-head code{font-size:12px;background:var(--surface-2);padding:1px 6px;border-radius:4px}
.rm-chip{display:inline-flex;align-items:center;font-size:11px;font-weight:400;padding:1px 8px;border-radius:999px;white-space:nowrap;flex-shrink:0;background:var(--surface-2);color:var(--text-3)}
.rm-chip.warn{background:var(--warn-bg);color:var(--warn)}
.rm-chip.muted{background:var(--surface-3)}
.rm-notice{display:flex;gap:8px;align-items:flex-start;margin:12px 20px 0;padding:10px 12px;border-radius:var(--radius);background:var(--surface-2);color:var(--text-2);font-size:12px;line-height:1.6}
.rm-notice svg{flex:none;margin-top:2px}
.rm-notice.info{background:var(--info-bg);color:var(--info);margin:0 0 12px}
.rm-notice.warn{background:var(--warn-bg);color:var(--warn);margin:0 0 12px}
.rm-fieldset{border:0;padding:0;margin:0;min-width:0}
.rm-basic{display:flex;align-items:flex-end;gap:12px;padding:16px 20px 4px;flex-wrap:wrap}
.rm-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--text-3);margin:0;width:220px}
.rm-field.grow{flex:1;min-width:240px}
.rm-field input{width:100%}
.rm-switch{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--text-2);height:var(--control-h);cursor:pointer;margin:0}
.rm-switch input{position:absolute;opacity:0;width:0;height:0}
.rm-switch-track{width:34px;height:20px;border-radius:999px;background:var(--surface-3);position:relative;transition:background .15s}
.rm-switch-track span{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgb(0 0 0 / .2);transition:transform .15s}
.rm-switch input:checked + .rm-switch-track{background:var(--accent)}
.rm-switch input:checked + .rm-switch-track span{transform:translateX(14px)}
.rm-switch input:focus-visible + .rm-switch-track{box-shadow:0 0 0 2px rgb(47 91 183 / .3)}
.rm-tabs{display:flex;gap:24px;padding:0 20px;margin-top:12px;border-bottom:1px solid var(--border)}
.rm-tabs button{position:relative;border:0;border-radius:0;background:none;padding:10px 0;min-height:0;height:auto;color:var(--text-3);font-size:13px;display:inline-flex;align-items:center;gap:6px;border-bottom:2px solid transparent;margin-bottom:-1px}
.rm-tabs button[aria-selected=true]{color:var(--text-1);font-weight:500;border-bottom-color:var(--accent)}
.rm-badge{font-size:11px;min-width:20px;padding:0 6px;border-radius:999px;white-space:nowrap;flex-shrink:0;background:var(--surface-2);color:var(--text-3);font-weight:400}
.rm-tabs button[aria-selected=true] .rm-badge{background:var(--accent-soft);color:var(--accent)}
.rm-dot{width:6px;height:6px;border-radius:50%;background:var(--warn)}
.rm-pane{padding:16px 20px}
.rm-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.rm-toolbar .rm-search{width:260px;margin:0}
.rm-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-2);margin:0;white-space:nowrap;cursor:pointer}
.rm-legend{margin-left:auto;font-size:12px;color:var(--text-4);display:inline-flex;align-items:center;gap:6px}
.rm-tag{display:inline-block;font-size:10px;line-height:16px;padding:0 5px;border-radius:3px;margin-right:6px;vertical-align:1px;font-weight:500;white-space:nowrap;flex-shrink:0}
.rm-tag.page{background:var(--info-bg);color:var(--info)}
.rm-tag.action{background:var(--violet-bg);color:var(--violet)}
.rm-legend .rm-tag{margin:0 0 0 6px}
.rm-groups{display:flex;flex-direction:column;gap:10px}
.rm-group{border:1px solid var(--border);border-radius:var(--radius-lg);overflow:hidden}
.rm-group>header{display:flex;align-items:center;gap:12px;padding:8px 12px;background:var(--surface-2)}
.rm-group-title{flex:1;display:inline-flex;align-items:center;gap:6px;border:0;background:none;padding:0;min-height:0;height:auto;font-size:13px;font-weight:600;color:var(--text-1);justify-content:flex-start}
.rm-group-title small{font-weight:400;font-size:11px;color:var(--text-4);margin-left:4px}
.rm-group-title svg{transition:transform .15s}
.rm-group-title svg.turned{transform:rotate(-90deg)}
.rm-progress{width:72px;height:4px;border-radius:999px;background:var(--surface-3);overflow:hidden}
.rm-progress span{display:block;height:100%;background:var(--accent)}
.rm-group-count{font-size:12px;color:var(--text-3);min-width:36px;text-align:right;font-variant-numeric:tabular-nums}
.rm-perms{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:2px;padding:6px}
.rm-perm{display:flex;align-items:flex-start;gap:8px;padding:7px 8px;border-radius:var(--radius);cursor:pointer;margin:0}
.rm-perm:hover{background:var(--surface-2)}
.rm-perm.on{background:color-mix(in srgb,var(--accent-soft) 70%,transparent)}
.rm-perm input{margin-top:3px;flex:none}
.rm-perm-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.rm-perm-name{font-size:13px;color:var(--text-1);line-height:1.5}
.rm-perm code{font-size:11px;color:var(--text-4);background:none;padding:0;word-break:break-all}
.rm-hint{margin:0 0 12px;font-size:12px;color:var(--text-3)}
.rm-scopes{border:1px solid var(--border);border-radius:var(--radius-lg);overflow:hidden}
.rm-scope{display:grid;grid-template-columns:150px 120px minmax(0,1fr) 140px 36px;gap:8px;align-items:center;padding:8px 12px;border-top:1px solid var(--border)}
.rm-scope-head{border-top:0;background:var(--surface-2);font-size:12px;color:var(--text-3);padding:6px 12px}
.rm-scope select{width:100%}
.rm-scope-kind{display:flex;align-items:center;gap:6px;color:var(--text-3)}
.rm-scope-text{font-size:12px;color:var(--text-3);padding-left:4px}
.rm-empty-box{padding:24px;text-align:center;font-size:12px;color:var(--text-3);border:1px dashed var(--border-strong);border-radius:var(--radius-lg)}
.rm-add{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}
.rm-add .secondary{display:inline-flex;align-items:center;gap:4px}
.rm-savebar{position:sticky;bottom:0;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid var(--border);background:var(--surface);box-shadow:0 -4px 12px rgb(0 0 0 / .04);border-radius:0 0 var(--radius-lg) var(--radius-lg)}
.rm-savebar>span{margin-right:auto;font-size:12px;color:var(--text-4)}
.rm-savebar.dirty>span{color:var(--warn);font-weight:500}
.rm-empty{padding:16px;text-align:center}
@media (max-width:1100px){.rm-layout{grid-template-columns:1fr}.rm-sidebar{position:static;max-height:none}.rm-scope{grid-template-columns:1fr 1fr}.rm-scope-head{display:none}.rm-legend{margin-left:0}}
</style>
