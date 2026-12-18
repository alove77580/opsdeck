<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-10。
import type { AIRecord } from './ai'
defineProps<{ record: AIRecord; pending: boolean }>()
defineEmits<{ stop: [id: string]; inspect: [id: string] }>()
</script>
<template>
  <div v-if="pending || record.agentSteps?.length || record.agentTaskId || record.agentChanges?.length" class="agent-trace">
    <details v-if="record.agentSteps?.length" :open="pending">
      <summary>执行过程 · {{ record.agentSteps.length }} 步</summary>
      <ol><li v-for="step in record.agentSteps" :key="step.id" :class="step.status"><span>{{ step.status === 'running' ? (pending ? '进行中' : '已中断') : step.status === 'succeeded' ? '完成' : '失败' }}</span><div><strong>{{ step.title }}</strong><small v-if="step.summary">{{ step.summary }}</small></div></li></ol>
    </details>
    <ul v-if="record.agentChanges?.length" class="agent-changes"><li v-for="(change, index) in record.agentChanges" :key="index">{{ change.status === 'applied' ? '已修改源码' : '待核对源码修改' }}：{{ change.path }}<small>原版本 {{ change.before.slice(0, 10) }} → {{ change.after.slice(0, 10) }} · 已保存原文快照</small></li></ul>
    <div class="agent-actions"><button v-if="pending" type="button" :disabled="record.agentStopped" @click="$emit('stop', record.id)">{{ record.agentStopped ? '正在停止…' : '停止智能体' }}</button><button v-if="record.agentTaskId" type="button" @click="$emit('inspect', record.agentTaskId)">查看发布任务</button></div>
    <small v-if="pending && record.agentTaskId">停止智能体不会取消已经受理的发布。</small>
  </div>
</template>
<style scoped>
.agent-trace{margin:8px 0;padding:8px 10px;border:1px solid var(--border);border-radius:var(--radius);font-size:12px;background:var(--surface-2);color:var(--text-2);overflow-wrap:anywhere}summary{cursor:pointer}ol{list-style:none;padding:0;margin:10px 0;display:grid;gap:8px}li{display:flex;gap:8px;align-items:flex-start}li>span{flex-shrink:0;color:var(--text-3)}li.failed>span{color:var(--err)}li.running>span{color:var(--accent)}strong{font-weight:500}small{display:block;color:var(--text-3);line-height:1.6}.agent-actions{display:flex;gap:8px;flex-wrap:wrap}.agent-actions button{font-size:12px;min-height:28px;padding:3px 8px;background:var(--surface);color:var(--text-1);border:1px solid var(--border);border-radius:var(--radius)}.agent-changes{padding:0;list-style:none}.agent-changes li{display:block;margin:6px 0}
</style>
