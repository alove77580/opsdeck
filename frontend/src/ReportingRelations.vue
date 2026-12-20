<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 汇报关系：每个用户最多一个全局直属上级；保存时校验项目覆盖与全局兜底共同形成的有效链不存在循环。
import './project.css'
import { computed, onMounted, ref } from 'vue'
import { api, putJSON } from './api'
import { can } from './authorization'
import type { UserOption } from './projects'

const emit = defineEmits<{ notify: [message: string, error?: boolean] }>()
type Relation = { userId: string; userName: string; managerId: string; managerName: string }
const users = ref<UserOption[]>([])
const relations = ref<Relation[]>([])
const draft = ref<Record<string, string>>({})
const query = ref('')
const error = ref('')
const saving = ref('')
async function load() {
  error.value = ''
  try {
    const [u, r] = await Promise.all([api<UserOption[]>('/api/user-options'), api<Relation[]>('/api/reporting-relations')])
    users.value = u; relations.value = r
    draft.value = Object.fromEntries(u.map(x => [x.id, r.find(rel => rel.userId === x.id)?.managerId || '']))
  } catch (e) { error.value = (e as Error).message }
}
onMounted(load)
const rows = computed(() => users.value.filter(u => (u.name + (u.username || '')).toLowerCase().includes(query.value.toLowerCase())))
const current = (id: string) => relations.value.find(r => r.userId === id)?.managerId || ''
async function save(userId: string) {
  saving.value = userId
  try {
    const result = await putJSON<{ warnings: string[] }>('/api/reporting-relations', { userId, managerId: draft.value[userId] })
    emit('notify', result.warnings.length ? `已保存。${result.warnings.join('；')}` : '汇报关系已保存（只影响新工作项，历史待办请在项目中显式移交）', !!result.warnings.length)
    await load()
  } catch (e) { emit('notify', (e as Error).message, true); await load() }
  finally { saving.value = '' }
}
</script>

<template>
  <div class="section-heading"><div><h2>汇报关系</h2><p>汇报关系决定下级范围、通知上级和审批链，不授予系统管理权限；项目内上级在项目成员中配置并优先生效。</p></div></div>
  <div class="pj-toolbar"><input v-model.trim="query" class="search" placeholder="搜索成员" aria-label="搜索成员" /></div>
  <p v-if="error" class="pj-error" role="alert">{{ error }}</p>
  <div class="panel table-wrap"><table><thead><tr><th>成员</th><th>全局直属上级</th><th>操作</th></tr></thead><tbody>
    <tr v-for="u in rows" :key="u.id"><td>{{ u.name }}<small>{{ u.username }}</small></td>
      <td><select v-model="draft[u.id]" :disabled="!can('system.relations.manage')"><option value="">无</option><option v-for="m in users.filter(m => m.id !== u.id)" :key="m.id" :value="m.id">{{ m.name }}</option></select></td>
      <td><button v-if="can('system.relations.manage')" class="text-button" :disabled="draft[u.id] === current(u.id) || saving === u.id" @click="save(u.id)">{{ saving === u.id ? '保存中…' : '保存' }}</button></td></tr>
  </tbody></table></div>
</template>
