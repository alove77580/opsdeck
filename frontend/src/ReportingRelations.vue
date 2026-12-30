<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 汇报关系：每个用户最多一个全局直属上级；列表纯展示，调整上级通过弹窗完成，并校验有效链不存在循环。
import './project.css'
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import Pagination from './Pagination.vue'
import SpringModal from './SpringModal.vue'
import { api, putJSON } from './api'
import { can } from './authorization'
import type { UserOption } from './projects'
import { usePagination } from './usePagination'

const emit = defineEmits<{ notify: [message: string, error?: boolean] }>()
type Relation = { userId: string; userName: string; managerId: string; managerName: string }
const users = ref<UserOption[]>([])
const relations = ref<Relation[]>([])
const query = ref('')
const statusFilter = ref<'all' | 'assigned' | 'unassigned'>('all')
const error = ref('')
const saving = ref(false)
const editOpen = ref(false)
const editTarget = ref<UserOption | null>(null)
const editManagerId = ref('')

async function load() {
  error.value = ''
  try {
    const [u, r] = await Promise.all([api<UserOption[]>('/api/user-options'), api<Relation[]>('/api/reporting-relations')])
    users.value = u; relations.value = r
  } catch (e) { error.value = (e as Error).message }
}
onMounted(load)
const current = (id: string) => relations.value.find(r => r.userId === id)?.managerId || ''
const currentName = (id: string) => relations.value.find(r => r.userId === id)?.managerName || users.value.find(u => u.id === current(id))?.name || ''
const rows = computed(() => {
  const q = query.value.toLowerCase()
  return users.value.filter(u => {
    if (q && !(u.name + (u.username || '') + currentName(u.id)).toLowerCase().includes(q)) return false
    const hasManager = Boolean(current(u.id))
    if (statusFilter.value === 'assigned' && !hasManager) return false
    if (statusFilter.value === 'unassigned' && hasManager) return false
    return true
  })
})
const hasFilter = computed(() => Boolean(query.value || statusFilter.value !== 'all'))
function resetFilters() { query.value = ''; statusFilter.value = 'all' }
const pagination = usePagination(rows, () => `${query.value}|${statusFilter.value}`)
const managerCandidates = computed(() => editTarget.value ? users.value.filter(m => m.id !== editTarget.value!.id) : [])

function openEditor(u: UserOption) {
  editTarget.value = u
  editManagerId.value = current(u.id)
  editOpen.value = true
}
async function save() {
  if (!editTarget.value || saving.value) return
  saving.value = true
  try {
    const result = await putJSON<{ warnings: string[] }>('/api/reporting-relations', { userId: editTarget.value.id, managerId: editManagerId.value })
    editOpen.value = false
    emit('notify', result.warnings.length ? `已保存。${result.warnings.join('；')}` : '汇报关系已保存（只影响新工作项，历史待办请在项目中显式移交）', !!result.warnings.length)
    await load()
  } catch (e) { emit('notify', (e as Error).message, true) }
  finally { saving.value = false }
}
</script>

<template>
  <div class="section-heading"><div><h2>汇报关系</h2><p>汇报关系决定下级范围、通知上级和审批链，不授予系统管理权限；项目内上级在项目成员中配置并优先生效。</p></div></div>
  <div class="pj-toolbar">
    <input v-model.trim="query" class="search" placeholder="搜索成员或上级" aria-label="搜索成员" />
    <select v-model="statusFilter" aria-label="筛选配置状态"><option value="all">全部成员</option><option value="assigned">已指定上级</option><option value="unassigned">未指定上级</option></select>
    <button v-if="hasFilter" type="button" class="secondary" @click="resetFilters">重置</button>
    <span class="muted">共 {{ rows.length }} / {{ users.length }} 人</span>
  </div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <div class="panel table-wrap"><table><thead><tr><th>成员</th><th>全局直属上级</th><th>操作</th></tr></thead><tbody>
    <tr v-for="u in pagination.items" :key="u.id">
      <td>{{ u.name }}<small>{{ u.username }}</small></td>
      <td><span v-if="current(u.id)">{{ currentName(u.id) }}</span><span v-else class="muted">未指定</span></td>
      <td><button v-if="can('system.relations.manage')" type="button" class="text-button" @click="openEditor(u)">调整上级</button><span v-else class="muted">—</span></td>
    </tr>
    <tr v-if="!rows.length"><td colspan="3" class="muted" style="text-align:center;padding:24px">{{ hasFilter ? '没有符合筛选条件的成员' : '暂无成员记录' }}</td></tr>
  </tbody></table></div>
  <Pagination v-if="pagination.total > 0" v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="汇报关系" />

  <SpringModal :open="editOpen" :locked="saving" @close="editOpen = false">
    <form v-if="editTarget" class="modal" @submit.prevent="save">
      <div class="modal-heading"><h2>调整直属上级 · {{ editTarget.name }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="editOpen = false"><Icon name="close" /></button></div>
      <p class="muted">成员账号：{{ editTarget.username }}。修改仅影响新工作项，历史待办请在项目中显式移交。</p>
      <label>全局直属上级
        <select v-model="editManagerId">
          <option value="">无（清空直属上级）</option>
          <option v-for="m in managerCandidates" :key="m.id" :value="m.id">{{ m.name }}{{ m.username ? `（${m.username}）` : '' }}</option>
        </select>
      </label>
      <div class="modal-footer"><button type="button" class="secondary" :disabled="saving" @click="editOpen = false">取消</button><button type="submit" class="primary" :disabled="saving || editManagerId === current(editTarget.id)">{{ saving ? '保存中…' : '保存' }}</button></div>
    </form>
  </SpringModal>
</template>
