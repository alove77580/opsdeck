<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { bootCloudSync, cloudState, cloudSyncNow } from './cloudSync'

const props = defineProps<{
  stealth: boolean
}>()

const open = ref(false)
const syncingNow = ref(false)
const rootRef = ref<HTMLElement | null>(null)

const tone = computed(() => {
  if (cloudState.mode === 'offline_degraded') return 'offline'
  if (cloudState.mode === 'local') return 'local'
  if (cloudState.mode === 'initializing') return 'syncing'
  return cloudState.syncStatus
})

const shortLabel = computed(() => {
  if (cloudState.mode === 'local') return cloudState.supported ? '未登录' : '本地'
  if (cloudState.mode === 'offline_degraded') return '离线只读'
  const name = cloudState.user?.username || cloudState.user?.displayName || '云端'
  if (cloudState.syncStatus === 'syncing') return `${name} · 同步中`
  if (cloudState.syncStatus === 'conflict') return `${name} · 冲突`
  if (cloudState.syncStatus === 'pending') return `${name} · 待上传`
  if (cloudState.syncStatus === 'offline') return `${name} · 离线`
  return name
})

const statusText = computed(() => {
  if (cloudState.mode === 'local') {
    return cloudState.supported ? '未登录 · 本地模式' : '本地模式（宿主不支持云同步）'
  }
  if (cloudState.mode === 'offline_degraded') return '离线只读模式（不上传云端）'
  switch (cloudState.syncStatus) {
    case 'syncing': return '同步中…'
    case 'synced': return '已同步'
    case 'pending': return '待上传'
    case 'conflict': return '存在版本冲突'
    case 'offline': return '暂时离线'
    default: return '就绪'
  }
})

const lastSyncText = computed(() => {
  if (!cloudState.lastSyncedAt) return '尚未同步'
  return new Date(cloudState.lastSyncedAt).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
})

const originText = computed(() => {
  if (!cloudState.serverOrigin) return '未连接服务器'
  try {
    return new URL(cloudState.serverOrigin).host
  } catch {
    return cloudState.serverOrigin
  }
})

async function handleSyncClick(): Promise<void> {
  if (syncingNow.value) return
  syncingNow.value = true
  try {
    if (cloudState.mode === 'cloud') {
      await cloudSyncNow()
    } else {
      open.value = false
      await bootCloudSync()
    }
  } finally {
    syncingNow.value = false
  }
}

function onDocClick(e: MouseEvent): void {
  if (!open.value) return
  if (rootRef.value && !rootRef.value.contains(e.target as Node)) {
    open.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape' && open.value) {
    open.value = false
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocClick)
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocClick)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div v-if="!props.stealth" ref="rootRef" class="cloud-pill-wrap">
    <button
      type="button"
      class="cloud-sync-pill"
      :class="`tone-${tone}`"
      :title="`云同步状态：${statusText}`"
      @click="open = !open"
    >
      <span class="cloud-pill-dot" aria-hidden="true"></span>
      <span class="cloud-pill-label">{{ shortLabel }}</span>
    </button>

    <div v-if="open" class="cloud-pill-popover" role="dialog" aria-label="云同步详情">
      <div class="cloud-pop-row">
        <span class="cloud-pop-k">账号</span>
        <strong class="cloud-pop-v">
          {{ cloudState.user ? `${cloudState.user.displayName} (@${cloudState.user.username})` : '本地游客' }}
        </strong>
      </div>
      <div class="cloud-pop-row">
        <span class="cloud-pop-k">服务器</span>
        <span class="cloud-pop-v">{{ originText }}</span>
      </div>
      <div class="cloud-pop-row">
        <span class="cloud-pop-k">状态</span>
        <span class="cloud-pop-v" :class="`text-${tone}`">{{ statusText }}</span>
      </div>
      <div class="cloud-pop-row">
        <span class="cloud-pop-k">上次同步</span>
        <span class="cloud-pop-v">{{ lastSyncText }}</span>
      </div>
      <div v-if="cloudState.lastError" class="cloud-pop-err">{{ cloudState.lastError }}</div>
      <button
        v-if="cloudState.supported"
        type="button"
        class="cloud-pop-btn"
        :disabled="syncingNow"
        @click="handleSyncClick"
      >
        {{ syncingNow ? '同步中…' : (cloudState.mode === 'cloud' ? '立即同步' : '重新连接云端') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.cloud-pill-wrap {
  --cp-bg: rgba(148, 163, 184, 0.14);
  --cp-border: rgba(148, 163, 184, 0.28);
  --cp-text: #d4d4d4;
  --cp-muted: #9a9da3;
  --cp-pop: #252526;
  --cp-accent: #0e639c;

  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.cloud-sync-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--cp-border);
  background: var(--cp-bg);
  color: var(--cp-text);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  max-width: 150px;
}

.cloud-sync-pill:hover {
  border-color: rgba(96, 165, 250, 0.55);
}

.cloud-pill-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.cloud-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #94a3b8;
  flex-shrink: 0;
}

.cloud-sync-pill.tone-synced .cloud-pill-dot { background: #22c55e; }
.cloud-sync-pill.tone-syncing .cloud-pill-dot { background: #38bdf8; }
.cloud-sync-pill.tone-pending .cloud-pill-dot { background: #f59e0b; }
.cloud-sync-pill.tone-conflict .cloud-pill-dot { background: #ef4444; }
.cloud-sync-pill.tone-offline .cloud-pill-dot { background: #f97316; }

.cloud-pill-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 600;
  width: 248px;
  padding: 11px 12px;
  border-radius: 8px;
  border: 1px solid var(--cp-border);
  background: var(--cp-pop);
  color: var(--cp-text);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35);
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 11.5px;
}

.cloud-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cloud-pop-k {
  color: var(--cp-muted);
  flex-shrink: 0;
}

.cloud-pop-v {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
}

.cloud-pop-v.text-synced { color: #4ade80; }
.cloud-pop-v.text-syncing { color: #38bdf8; }
.cloud-pop-v.text-pending { color: #fbbf24; }
.cloud-pop-v.text-conflict { color: #f87171; }
.cloud-pop-v.text-offline { color: #fb923c; }

.cloud-pop-err {
  padding: 5px 7px;
  border-radius: 4px;
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}

.cloud-pop-btn {
  margin-top: 2px;
  height: 27px;
  border-radius: 5px;
  border: none;
  background: var(--cp-accent);
  color: #fff;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.cloud-pop-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>

<style>
body[data-theme="design"] .cloud-pill-wrap,
body[data-theme="jsdesign"] .cloud-pill-wrap {
  --cp-bg: #f1f5f9;
  --cp-border: #cbd5e1;
  --cp-text: #1e293b;
  --cp-muted: #64748b;
  --cp-pop: #ffffff;
  --cp-accent: #0d99ff;
}

body[data-theme="design"] .cloud-pop-v.text-synced,
body[data-theme="jsdesign"] .cloud-pop-v.text-synced { color: #15803d; }
body[data-theme="design"] .cloud-pop-v.text-pending,
body[data-theme="jsdesign"] .cloud-pop-v.text-pending { color: #b45309; }
body[data-theme="design"] .cloud-pop-v.text-conflict,
body[data-theme="jsdesign"] .cloud-pop-v.text-conflict { color: #b91c1c; }
body[data-theme="design"] .cloud-pop-v.text-offline,
body[data-theme="jsdesign"] .cloud-pop-v.text-offline { color: #c2410c; }
body[data-theme="design"] .cloud-pop-err,
body[data-theme="jsdesign"] .cloud-pop-err { color: #991b1b; }

body[data-theme="jsdesign"] .cloud-pill-wrap {
  --cp-accent: #3370ff;
}
</style>
