<script setup lang="ts">
import { computed, ref } from 'vue'
import { cloudState } from './cloudSync'

const props = defineProps<{
  stealth: boolean
}>()

const busy = ref(false)
const actionError = ref('')

const prompt = computed(() => (!props.stealth ? cloudState.conflictPrompt : null))

function formatTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '未知时间'
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
}

async function chooseCloud(): Promise<void> {
  if (!prompt.value || busy.value) return
  busy.value = true
  actionError.value = ''
  try {
    await prompt.value.onUseCloud()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : '拉取云端存档失败'
  } finally {
    busy.value = false
  }
}

async function chooseLocal(): Promise<void> {
  if (!prompt.value || busy.value) return
  busy.value = true
  actionError.value = ''
  try {
    await prompt.value.onUseLocal()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : '覆盖云端存档失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="prompt" class="conflict-backdrop" role="dialog" aria-modal="true" aria-label="存档版本冲突">
    <div class="conflict-card">
      <h3>检测到云端存档冲突</h3>
      <p class="conflict-desc">
        <strong>「{{ prompt.label }}」</strong>在另一台设备或窗口已更新（云端版本 <code>v{{ prompt.currentRevision }}</code>，更新时间 {{ formatTime(prompt.currentUpdatedAt) }}）。
        请选择保留哪个版本：
      </p>
      <div v-if="actionError" class="conflict-err" role="alert">{{ actionError }}</div>
      <div class="conflict-actions">
        <button type="button" class="conflict-btn is-primary" :disabled="busy" @click="chooseCloud">
          {{ busy ? '处理中…' : '使用云端最新' }}
        </button>
        <button type="button" class="conflict-btn is-warn" :disabled="busy" @click="chooseLocal">
          {{ busy ? '处理中…' : '用本地覆盖云端' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.conflict-backdrop {
  --cf-card: #252526;
  --cf-border: #454545;
  --cf-text: #e6e6e6;
  --cf-muted: #9a9da3;
  --cf-accent: #0e639c;
  --cf-warn-bg: rgba(245, 158, 11, 0.14);
  --cf-warn-border: rgba(245, 158, 11, 0.45);
  --cf-warn-text: #fbbf24;

  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(12, 13, 16, 0.72);
  backdrop-filter: blur(4px);
  font-family: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.conflict-card {
  width: min(440px, 100%);
  padding: 20px 22px;
  border-radius: 9px;
  border: 1px solid var(--cf-border);
  background: var(--cf-card);
  color: var(--cf-text);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.42);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.conflict-card h3 {
  font-size: 15px;
  font-weight: 650;
}

.conflict-desc {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--cf-muted);
}

.conflict-desc strong {
  color: var(--cf-text);
}

.conflict-desc code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.18);
  color: var(--cf-text);
  font-size: 11.5px;
}

.conflict-err {
  padding: 8px 10px;
  border-radius: 5px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.4);
  color: #f87171;
  font-size: 12px;
}

.conflict-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  flex-wrap: wrap;
}

.conflict-btn {
  height: 32px;
  padding: 0 14px;
  border-radius: 6px;
  border: 1px solid var(--cf-border);
  background: transparent;
  color: var(--cf-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.conflict-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.conflict-btn.is-primary {
  background: var(--cf-accent);
  border-color: var(--cf-accent);
  color: #fff;
  font-weight: 600;
}

.conflict-btn.is-warn {
  background: var(--cf-warn-bg);
  border-color: var(--cf-warn-border);
  color: var(--cf-warn-text);
  font-weight: 600;
}
</style>

<style>
body[data-theme="design"] .conflict-backdrop,
body[data-theme="jsdesign"] .conflict-backdrop {
  --cf-card: #ffffff;
  --cf-border: #e2e8f0;
  --cf-text: #1e293b;
  --cf-muted: #64748b;
  --cf-accent: #0d99ff;
  --cf-warn-bg: #fffbeb;
  --cf-warn-border: #fcd34d;
  --cf-warn-text: #b45309;
  background: rgba(15, 23, 42, 0.36);
}

body[data-theme="jsdesign"] .conflict-backdrop {
  --cf-accent: #3370ff;
}
</style>
