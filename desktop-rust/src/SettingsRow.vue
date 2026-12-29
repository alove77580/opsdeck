<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-22。
// 单个设置行组件（参考 WinShun SettingRow.qml + SettingRowMarks.qml）。
import type { TextSegment } from './settingsCatalog'

defineProps<{
  itemId?: string
  title: string
  description?: string
  titleParts?: TextSegment[]
  descParts?: TextSegment[]
  sub?: boolean
  active?: boolean
  flashing?: boolean
  unlockedTitles?: string[]
  clickable?: boolean
}>()

const emit = defineEmits<{
  click: []
}>()
</script>

<template>
  <div
    class="ws-row"
    :class="{ sub, active, flashing, clickable }"
    :data-setting-id="itemId"
    @click="clickable ? emit('click') : undefined"
  >
    <span v-if="sub" class="ws-row-sub-bar" aria-hidden="true"></span>
    <span v-if="flashing" class="ws-row-flash" aria-hidden="true"></span>

    <div class="ws-row-main">
      <div class="ws-row-texts">
        <div class="ws-row-title">
          <template v-if="titleParts && titleParts.length">
            <template v-for="(seg, idx) in titleParts" :key="idx">
              <mark v-if="seg.matched" class="ws-hit">{{ seg.text }}</mark>
              <span v-else>{{ seg.text }}</span>
            </template>
          </template>
          <template v-else>{{ title }}</template>
        </div>
        <div v-if="description || (descParts && descParts.length)" class="ws-row-desc">
          <template v-if="descParts && descParts.length">
            <template v-for="(seg, idx) in descParts" :key="idx">
              <mark v-if="seg.matched" class="ws-hit">{{ seg.text }}</mark>
              <span v-else>{{ seg.text }}</span>
            </template>
          </template>
          <template v-else>{{ description }}</template>
        </div>
        <div v-if="unlockedTitles && unlockedTitles.length" class="ws-row-unlock">
          打开后可以设置：{{ unlockedTitles.join('、') }}
        </div>
      </div>

      <div v-if="$slots.default" class="ws-row-control">
        <slot />
      </div>
    </div>

    <div v-if="$slots.body" class="ws-row-body">
      <slot name="body" />
    </div>
  </div>
</template>

<style scoped>
.ws-row {
  position: relative;
  padding: 13px 18px;
  transition: background-color 120ms ease;
}
.ws-row.sub {
  padding: 11px 18px 11px 34px;
}
.ws-row + .ws-row::before {
  content: "";
  position: absolute;
  top: 0;
  left: 18px;
  right: 18px;
  height: 1px;
  background: var(--ws-row-sep, rgba(15, 23, 42, 0.07));
  pointer-events: none;
}
.ws-row.sub::before {
  left: 34px;
}
.ws-row.clickable {
  cursor: pointer;
}
.ws-row.active {
  background: var(--ws-row-active, rgba(0, 122, 255, 0.08));
}
.ws-row.clickable:hover {
  background: var(--ws-row-hover, rgba(15, 23, 42, 0.035));
}
.ws-row-sub-bar {
  position: absolute;
  left: 18px;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 2px;
  background: var(--ws-sub-bar, rgba(0, 122, 255, 0.36));
}
.ws-row-flash {
  position: absolute;
  inset: 3px;
  border-radius: 9px;
  background: var(--glass-accent);
  pointer-events: none;
  animation: wsRowFlash 1.4s ease-out forwards;
}
@keyframes wsRowFlash {
  0% { opacity: 0; }
  12% { opacity: 0.16; }
  38% { opacity: 0.04; }
  54% { opacity: 0.16; }
  100% { opacity: 0; }
}

.ws-row-main {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}
.ws-row-texts {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ws-row-title {
  font-size: 13px;
  font-weight: 550;
  color: var(--glass-ink);
  line-height: 1.4;
}
.ws-row-desc {
  font-size: 11.5px;
  color: var(--glass-muted);
  line-height: 1.5;
}
.ws-row-unlock {
  font-size: 11.5px;
  color: var(--glass-accent);
  margin-top: 2px;
}
.ws-hit {
  background: transparent;
  color: var(--glass-accent);
  font-weight: 650;
  padding: 0;
}
.ws-row-control {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ws-row-control :deep(select),
.ws-row-control :deep(input:not([type=checkbox]):not([type=time])) {
  height: 32px;
  min-width: 140px;
  max-width: 210px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid var(--ws-ctl-border, rgba(15, 23, 42, 0.14));
  background: var(--ws-ctl-bg, rgba(255, 255, 255, 0.72));
  color: var(--glass-ink);
  font-size: 12.5px;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.ws-row-control :deep(select:hover),
.ws-row-control :deep(input:not([type=checkbox]):not([type=time]):hover) {
  border-color: var(--ws-ctl-border-hover, rgba(15, 23, 42, 0.28));
}
.ws-row-control :deep(select:focus),
.ws-row-control :deep(input:not([type=checkbox]):not([type=time]):focus) {
  outline: none;
  border-color: var(--glass-accent);
  box-shadow: 0 0 0 2px var(--glass-accent-ring);
}
.ws-row-body {
  position: relative;
  z-index: 1;
  margin-top: 12px;
}

:global(:root[data-rust-theme=dark] .ws-row) {
  --ws-row-sep: rgba(255, 255, 255, 0.07);
  --ws-row-active: rgba(56, 161, 255, 0.14);
  --ws-row-hover: rgba(255, 255, 255, 0.045);
  --ws-sub-bar: rgba(96, 165, 250, 0.45);
  --ws-ctl-border: rgba(255, 255, 255, 0.14);
  --ws-ctl-bg: rgba(255, 255, 255, 0.065);
  --ws-ctl-border-hover: rgba(255, 255, 255, 0.28);
}
:global(:root[data-rust-glass=reduced] .ws-row-flash) {
  animation: none;
  opacity: 0.12;
}
</style>
