<script setup lang="ts">
import { computed } from 'vue'
import { bootCloudSync, cloudState, enterOfflineDegraded } from './cloudSync'

const props = defineProps<{
  stealth: boolean
}>()

const visible = computed(() => !props.stealth && cloudState.gateState !== 'ready')
const isError = computed(() => cloudState.gateState === 'error')
const userLabel = computed(() => cloudState.user?.displayName || cloudState.user?.username || '')
const userInitial = computed(() => (userLabel.value ? userLabel.value.slice(0, 1).toUpperCase() : '云'))
const originHost = computed(() => {
  if (!cloudState.serverOrigin) return ''
  try {
    return new URL(cloudState.serverOrigin).host
  } catch {
    return cloudState.serverOrigin
  }
})

function handleRetry(): void {
  void bootCloudSync()
}

function handleOffline(): void {
  enterOfflineDegraded()
}
</script>

<template>
  <div v-if="visible" class="cloud-gate-overlay" role="dialog" aria-modal="true" aria-label="云端同步状态">
    <div class="cloud-gate-card">
      <div class="cloud-gate-head">
        <div class="cloud-gate-icon" :class="{ 'is-error': isError }">
          <span v-if="!isError" class="cloud-gate-spinner" aria-hidden="true"></span>
          <span v-else aria-hidden="true">!</span>
        </div>
        <div class="cloud-gate-title-group">
          <h2>{{ isError ? '云端同步未完成' : '正在同步云端存档' }}</h2>
          <p>{{ isError ? '请重试连接，或暂以只读离线模式进入（不上传覆盖云端）。' : '首次进入或切换账号时，需完成同步后才可开局，避免覆盖旧存档。' }}</p>
        </div>
      </div>

      <div v-if="cloudState.user || originHost" class="cloud-gate-account">
        <span class="cloud-gate-avatar">{{ userInitial }}</span>
        <div class="cloud-gate-account-meta">
          <strong>{{ userLabel || '飞牛账号' }}</strong>
          <small v-if="originHost">{{ originHost }}</small>
        </div>
      </div>

      <ul class="cloud-gate-steps">
        <li
          v-for="step in cloudState.gateSteps"
          :key="step.id"
          class="cloud-gate-step"
          :class="`is-${step.status}`"
        >
          <span class="cloud-step-mark" aria-hidden="true">
            <template v-if="step.status === 'done'">✓</template>
            <template v-else-if="step.status === 'error'">✕</template>
            <span v-else-if="step.status === 'active'" class="cloud-step-dot-spin"></span>
            <template v-else>·</template>
          </span>
          <span class="cloud-step-label">{{ step.label }}</span>
          <span v-if="step.detail" class="cloud-step-detail">{{ step.detail }}</span>
        </li>
      </ul>

      <div v-if="isError && cloudState.gateError" class="cloud-gate-error" role="alert">
        {{ cloudState.gateError }}
      </div>

      <div v-if="isError" class="cloud-gate-actions">
        <button type="button" class="cloud-gate-btn is-primary" @click="handleRetry">重试同步</button>
        <button type="button" class="cloud-gate-btn" @click="handleOffline">
          暂以本地离线模式进入（不上传云端）
        </button>
      </div>
      <div v-else class="cloud-gate-foot">
        <span>按 Esc 仍可随时一键切换伪装工作画面</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cloud-gate-overlay {
  --cg-backdrop: rgba(18, 19, 22, 0.88);
  --cg-card: #252526;
  --cg-border: #3c3c3c;
  --cg-text: #e6e6e6;
  --cg-muted: #9a9da3;
  --cg-accent: #0e639c;
  --cg-accent-hover: #1177bb;
  --cg-ok: #4ade80;
  --cg-err: #f87171;
  --cg-err-bg: rgba(239, 68, 68, 0.14);
  --cg-err-border: rgba(239, 68, 68, 0.4);
  --cg-chip: #1e1e1e;

  position: absolute;
  inset: 0;
  z-index: 900;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--cg-backdrop);
  backdrop-filter: blur(8px);
  pointer-events: auto;
  font-family: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

.cloud-gate-card {
  width: min(440px, 100%);
  background: var(--cg-card);
  border: 1px solid var(--cg-border);
  border-radius: 10px;
  padding: 22px 24px;
  color: var(--cg-text);
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.42);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.cloud-gate-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.cloud-gate-icon {
  width: 36px;
  height: 36px;
  border-radius: 9px;
  background: rgba(14, 99, 156, 0.18);
  border: 1px solid rgba(56, 189, 248, 0.35);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: #60a5fa;
  font-weight: 700;
  font-size: 16px;
}

.cloud-gate-icon.is-error {
  background: var(--cg-err-bg);
  border-color: var(--cg-err-border);
  color: var(--cg-err);
}

.cloud-gate-spinner {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2.5px solid rgba(96, 165, 250, 0.25);
  border-top-color: #60a5fa;
  animation: cg-spin 0.8s linear infinite;
}

@keyframes cg-spin {
  to { transform: rotate(360deg); }
}

.cloud-gate-title-group h2 {
  font-size: 15px;
  font-weight: 650;
  line-height: 1.3;
  margin-bottom: 4px;
}

.cloud-gate-title-group p {
  font-size: 12px;
  line-height: 1.45;
  color: var(--cg-muted);
}

.cloud-gate-account {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 7px;
  background: var(--cg-chip);
  border: 1px solid var(--cg-border);
}

.cloud-gate-avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--cg-accent);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cloud-gate-account-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.cloud-gate-account-meta strong {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-gate-account-meta small {
  font-size: 11px;
  color: var(--cg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-gate-steps {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 7px;
  background: var(--cg-chip);
  border: 1px solid var(--cg-border);
}

.cloud-gate-step {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--cg-muted);
}

.cloud-gate-step.is-active {
  color: var(--cg-text);
  font-weight: 600;
}

.cloud-gate-step.is-done {
  color: var(--cg-text);
}

.cloud-gate-step.is-error {
  color: var(--cg-err);
  font-weight: 600;
}

.cloud-step-mark {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 700;
}

.cloud-gate-step.is-done .cloud-step-mark {
  color: var(--cg-ok);
}

.cloud-step-dot-spin {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid rgba(96, 165, 250, 0.25);
  border-top-color: #60a5fa;
  animation: cg-spin 0.7s linear infinite;
}

.cloud-step-label {
  flex: 1;
}

.cloud-step-detail {
  font-size: 11px;
  color: var(--cg-muted);
  white-space: nowrap;
}

.cloud-gate-error {
  padding: 9px 11px;
  border-radius: 6px;
  border: 1px solid var(--cg-err-border);
  background: var(--cg-err-bg);
  color: var(--cg-err);
  font-size: 12px;
  line-height: 1.45;
  word-break: break-word;
}

.cloud-gate-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cloud-gate-btn {
  height: 34px;
  border-radius: 6px;
  border: 1px solid var(--cg-border);
  background: var(--cg-chip);
  color: var(--cg-text);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.cloud-gate-btn:hover {
  border-color: #64748b;
}

.cloud-gate-btn.is-primary {
  background: var(--cg-accent);
  border-color: var(--cg-accent);
  color: #fff;
  font-weight: 600;
}

.cloud-gate-btn.is-primary:hover {
  background: var(--cg-accent-hover);
}

.cloud-gate-foot {
  font-size: 11px;
  color: var(--cg-muted);
  text-align: center;
}
</style>

<style>
body[data-theme="idea"] .cloud-gate-overlay {
  --cg-card: #26282e;
  --cg-border: #393b40;
  --cg-chip: #1e1f22;
  --cg-accent: #3574f0;
  --cg-accent-hover: #4682f5;
  --cg-text: #dfe1e5;
  --cg-muted: #8c919b;
}

body[data-theme="design"] .cloud-gate-overlay,
body[data-theme="jsdesign"] .cloud-gate-overlay {
  --cg-backdrop: rgba(241, 245, 249, 0.86);
  --cg-card: #ffffff;
  --cg-border: #e2e8f0;
  --cg-chip: #f8fafc;
  --cg-text: #1e293b;
  --cg-muted: #64748b;
  --cg-accent: #0d99ff;
  --cg-accent-hover: #0b85df;
  --cg-ok: #15803d;
  --cg-err: #b91c1c;
  --cg-err-bg: #fef2f2;
  --cg-err-border: #fecaca;
}

body[data-theme="jsdesign"] .cloud-gate-overlay {
  --cg-accent: #3370ff;
  --cg-accent-hover: #245ce0;
}
</style>
