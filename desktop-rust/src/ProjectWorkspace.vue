<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 项目进度工作区：独立于服务器，不需要选择服务器；按地址哈希定位项目、页签与工作项详情。
import './project.css'
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { can } from './authorization'
import ProjectOverview from './ProjectOverview.vue'
import ProjectDetail from './ProjectDetail.vue'
import MyWork from './MyWork.vue'
import TeamWork from './TeamWork.vue'
import ApprovalCenter from './ApprovalCenter.vue'
import WorkItemDetail from './WorkItemDetail.vue'
import { api } from './api'
import type { Page, Project } from './projects'
const DocumentCenter = defineAsyncComponent(() => import('./DocumentCenter.vue'))

// path 为地址哈希分段：projects[/项目编号[/页签]]、my-work、team-work、approvals、work/工作项编号
const props = defineProps<{ path: string[]; userId: string }>()
const emit = defineEmits<{ route: [hash: string]; notify: [message: string, error?: boolean] }>()
// 详情弹窗只改变工作项地址，底层保留完整来源路径和组件实例，避免丢失项目页签、筛选及滚动位置。
const backgroundPath = ref<string[]>(['my-work'])
watch(() => props.path, path => { if (path[0] && path[0] !== 'work') backgroundPath.value = [...path] }, { immediate: true })
const page = computed(() => backgroundPath.value[0])
const projectId = computed(() => page.value === 'projects' ? backgroundPath.value[1] || '' : '')
const projectTab = computed(() => backgroundPath.value[2] || 'overview')
const workId = ref('')
const workOpen = ref(false)
watch(() => props.path, path => { if (path[0] === 'work' && path[1]) { workId.value = path[1]; workOpen.value = true } }, { immediate: true })
const refreshKey = ref(0)
const filterProject = ref('')
const projects = ref<Project[]>([])
onMounted(async () => { if (!can('project.view')) return; try { projects.value = (await api<Page<Project>>('/api/projects?pageSize=100')).items } catch { /* 项目筛选不可用时显示全部。 */ } })
function openWork(id: string) {
  workId.value = id
  workOpen.value = true
  emit('route', `work/${id}`)
}
function closeWork() {
  workOpen.value = false
  if (props.path[0] === 'work') emit('route', backgroundPath.value.join('/'))
}
</script>

<template>
  <div v-if="page !== 'documents'" class="pj-toolbar">
    <label class="pj-inline">项目筛选<select v-model="filterProject" aria-label="按项目筛选"><option value="">全部可见项目</option><option v-for="p in projects" :key="p.id" :value="p.id">{{ p.code }} · {{ p.name }}</option></select></label>
  </div>
  <ProjectDetail v-if="page === 'projects' && projectId" :key="projectId" :project-id="projectId" :tab="projectTab" :user-id="userId" :refresh-key="refreshKey" @tab="tab => emit('route', `projects/${projectId}/${tab}`)" @back="emit('route', 'projects')" @open-work="openWork" @notify="(m, e) => emit('notify', m, e)" />
  <ProjectOverview v-else-if="page === 'projects'" :filter-project-id="filterProject" @open="id => emit('route', `projects/${id}`)" @notify="(m, e) => emit('notify', m, e)" />
  <MyWork v-else-if="page === 'my-work'" :project-id="filterProject" :refresh-key="refreshKey" @open="openWork" @approvals="emit('route', 'approvals')" />
  <TeamWork v-else-if="page === 'team-work'" :project-id="filterProject" :refresh-key="refreshKey" />
  <ApprovalCenter v-else-if="page === 'approvals'" :refresh-key="refreshKey" @open="openWork" @notify="(m, e) => emit('notify', m, e)" @changed="refreshKey++" />
  <DocumentCenter v-else-if="page === 'documents'" :path="backgroundPath" @route="hash => emit('route', hash)" />
  <WorkItemDetail v-if="workId" :work-id="workId" :open="workOpen" :user-id="userId" @close="closeWork" @closed="workId = ''" @changed="refreshKey++" @notify="(m, e) => emit('notify', m, e)" />
</template>
