<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 工作项看板：按状态分列展示，状态变化通过详情中的专用操作完成，不支持拖拽绕过流程。
import { computed } from 'vue'
import WorkProjectTag from './WorkProjectTag.vue'
import { priorityLabels, shortTime, workStatusLabels, workStatusOrder, type WorkItem } from './projects'

const props = defineProps<{ items: WorkItem[] }>()
const emit = defineEmits<{ open: [id: string] }>()
const columns = computed(() => workStatusOrder.map(status => ({ status, items: props.items.filter(x => x.status === status) })))
</script>

<template>
  <div class="pj-board">
    <section v-for="col in columns" :key="col.status" class="pj-column" :aria-label="workStatusLabels[col.status]">
      <h4><span>{{ workStatusLabels[col.status] }}</span><span>{{ col.items.length }}</span></h4>
      <button v-for="x in col.items" :key="x.id" type="button" class="pj-board-card" @click="emit('open', x.id)">
        <WorkProjectTag :name="x.workProjectName" />
        <small>{{ x.key }} · {{ x.typeName }}</small>
        <strong>{{ x.title }}</strong>
        <span class="pj-inline"><span :class="['badge', x.priority]">{{ priorityLabels[x.priority] }}</span><span v-if="x.overdue" class="badge overdue">逾期</span></span>
        <small>{{ x.assigneeName }} · 截止 {{ shortTime(x.deadlineAt) }}</small>
      </button>
    </section>
  </div>
</template>
