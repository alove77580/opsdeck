<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-30。
import { onMounted, onUnmounted, ref } from 'vue'
import { api, post } from './api'
import type { MemorySettings } from './memory'
type AccountSetting = { id: string; username: string; name: string; settings: MemorySettings }
const accounts = ref<AccountSetting[]>([])
const loading = ref(true)
const saving = ref('')
const error = ref('')
const message = ref('')
let disposed = false
onUnmounted(() => { disposed = true })
async function load() {
  loading.value = true; error.value = ''
  try { const result = await api<AccountSetting[]>('/api/ai/memory-settings'); if (!disposed) accounts.value = result }
  catch (cause) { if (!disposed) error.value = (cause as Error).message }
  finally { if (!disposed) loading.value = false }
}
onMounted(load)
async function change(account: AccountSetting, event: Event) {
  const input = event.target as HTMLInputElement
  const capture = input.checked
  input.checked = account.settings.capture
  if (loading.value || saving.value) return
  saving.value = account.id; error.value = ''; message.value = ''
  try {
    // 仅提交候选提取字段，避免覆盖目标账号刚调整的召回选项。
    const saved = await post<MemorySettings>('/api/ai/memory-settings', { actorId: account.id, capture })
    if (!disposed) { account.settings = saved; message.value = `已${capture ? '开启' : '关闭'}「${account.name || account.username}」的自动提取候选。` }
  } catch (cause) { if (!disposed) error.value = (cause as Error).message }
  finally { if (!disposed) saving.value = '' }
}
</script>
<template>
  <section class="panel capture-setting">
    <div class="capture-heading"><div><h3>账号记忆管理</h3><p>管理员按账号控制自动提取候选。新提取的内容仍需账号本人确认；关闭后保留已有记忆。</p></div><button class="secondary" :disabled="loading || !!saving" @click="load">刷新账号</button></div>
    <p v-if="loading" role="status">正在读取账号开关…</p>
    <div v-else class="capture-accounts">
      <label v-for="account in accounts" :key="account.id" class="capture-account">
        <span><strong>{{ account.name || account.username }}</strong><small>{{ account.username }}</small></span>
        <span class="capture-toggle"><small>{{ saving === account.id ? '保存中…' : '自动提取候选' }}</small><input type="checkbox" role="switch" class="ui-switch ui-switch-sm" :checked="account.settings.capture" :disabled="!!saving" @change="change(account, $event)" /></span>
      </label>
    </div>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p><p v-else-if="message" role="status">{{ message }}</p>
  </section>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：间距收紧，圆角与强调色改用设计令牌。 */
.capture-setting{padding:16px;margin:16px 0}
.capture-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.capture-heading button{flex-shrink:0}
.capture-setting h3{margin:0 0 4px;font-size:14px}
.capture-setting p{font-size:12px;color:var(--text-3);line-height:1.6;margin:0}
.capture-accounts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:8px;margin-top:12px}
.capture-account{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius);min-width:0;cursor:pointer}
.capture-account>span:first-child{min-width:0;overflow-wrap:anywhere}
.capture-account strong{display:block;font-size:13px;font-weight:500}
.capture-account small{display:block;margin-top:2px;font-size:12px;color:var(--text-3)}
.capture-toggle{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--text-2);flex-shrink:0}
.capture-setting>p[role]{margin-top:12px}
.capture-setting .inline-error{color:var(--err)}
</style>
