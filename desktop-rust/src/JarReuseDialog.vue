<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-28。
import { computed, ref, watch } from 'vue'
import SpringModal from './SpringModal.vue'
import { bytes } from './taskMetrics'
import { answerJarReuse, jarReusePrompt } from './jarReuse'

const matches = computed(() => jarReusePrompt.value?.matches || [])
const selected = ref<string[]>([])
watch(jarReusePrompt, value => { selected.value = value?.matches.map(item => item.target) || [] })
function submit() { answerJarReuse(Object.fromEntries(matches.value.filter(item => selected.value.includes(item.target)).map(item => [item.target, item.taskId]))) }
function time(value: string) { return new Date(value).toLocaleString('zh-CN', { hour12: false }) }
</script>

<template>
  <SpringModal :open="!!jarReusePrompt" @close="answerJarReuse(null)">
    <section class="modal large jar-reuse-dialog" role="dialog" aria-modal="true" aria-labelledby="jar-reuse-title">
      <div class="modal-heading"><h2 id="jar-reuse-title">远端已有相同的 JAR</h2><button type="button" class="icon-button" aria-label="取消发布" @click="answerJarReuse(null)">×</button></div>
      <p>已确认以下原任务目录仍存在，远端文件大小和 SHA-256 与本次选择一致。可复用远端包，避免重复传输。</p>
      <div class="table-wrap"><table><thead><tr><th>复用</th><th>容器 / 安装包</th><th>原任务与时间</th></tr></thead><tbody><tr v-for="item in matches" :key="item.target"><td><input v-model="selected" type="checkbox" :value="item.target" :aria-label="'复用 ' + item.target + ' 的远端包'" /></td><td><strong>{{ item.target }}</strong><small>{{ item.name }} · {{ bytes(item.size) }}</small><small :title="item.sha256">SHA-256：{{ item.sha256.slice(0, 16) }}…</small></td><td><code>{{ item.taskId.slice(0, 12) }}</code><small>{{ time(item.created) }}</small><small class="reuse-path">{{ item.backupPath }}</small></td></tr></tbody></table></div>
      <p class="muted">勾选项复用远端包；未勾选项重新覆盖传输。执行前会再次校验，来源失效则停止，不自动重新传输。本次发布仍独立备份当前版本，不直接沿用原任务的旧版本备份。</p>
      <div class="modal-footer"><button type="button" class="secondary" @click="answerJarReuse(null)">取消发布</button><button type="button" class="secondary" @click="answerJarReuse({})">全部重新传输</button><button type="button" class="primary" @click="submit">{{ selected.length ? '复用所选远端包并继续' : '重新传输并继续' }}</button></div>
    </section>
  </SpringModal>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式。 */
.jar-reuse-dialog>p{font-size:13px}
.jar-reuse-dialog small{display:block;margin-top:4px}
.reuse-path{max-width:272px;overflow-wrap:anywhere}
.jar-reuse-dialog td{vertical-align:top}
.jar-reuse-dialog .modal-footer{flex-wrap:wrap}
</style>
