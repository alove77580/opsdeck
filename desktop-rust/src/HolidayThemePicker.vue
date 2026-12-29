<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-26。
// 节日主题画廊选择器：展示默认皮肤与全部首批中国/国际节日缩略卡片，支持分类筛选与实时切换。
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import {
  HOLIDAY_REGISTRY,
  getNextHolidayOccurrence,
  type HolidayCategory,
  type HolidayDefinition,
} from './holidayRegistry'

const props = defineProps<{
  activeMode: 'auto' | 'manual' | 'off'
  selectedId: string
  activeHolidayId: string
  now?: Date
}>()

const emit = defineEmits<{
  select: [id: string] // 'auto' | 'default' | holiday.id
}>()

const filter = ref<'all' | HolidayCategory>('all')

const filteredHolidays = computed(() => {
  if (filter.value === 'all') return HOLIDAY_REGISTRY
  return HOLIDAY_REGISTRY.filter(item => item.category === filter.value)
})

function statusTag(def: HolidayDefinition): { text: string; tone: 'active' | 'soon' | 'normal' } {
  const occ = getNextHolidayOccurrence(def, props.now ?? new Date())
  if (!occ) return { text: def.dateLabel, tone: 'normal' }
  const nowMs = (props.now ?? new Date()).getTime()
  if (nowMs >= occ.startMs && nowMs <= occ.endMs) {
    if (occ.daysUntil > 0) return { text: `${occ.daysUntil} 天后`, tone: 'active' }
    if (occ.daysUntil === 0) return { text: '今日', tone: 'active' }
    return { text: '进行中', tone: 'active' }
  }
  if (occ.daysUntil > 0 && occ.daysUntil <= 15) {
    return { text: `${occ.daysUntil} 天后`, tone: 'soon' }
  }
  return { text: def.category === 'cn' ? '中国节日' : '国际节日', tone: 'normal' }
}

function isSelected(id: string): boolean {
  if (id === 'default') return props.activeMode === 'off'
  return props.activeMode === 'manual' && props.selectedId === id
}

function isAutoHighlight(id: string): boolean {
  return props.activeMode === 'auto' && props.activeHolidayId === id
}
</script>

<template>
  <div class="htp-wrap">
    <div class="htp-toolbar" role="tablist" aria-label="节日分类筛选">
      <button
        type="button"
        role="tab"
        class="htp-filter-btn"
        :class="{ active: filter === 'all' }"
        :aria-selected="filter === 'all'"
        @click="filter = 'all'"
      >全部 ({{ HOLIDAY_REGISTRY.length + 1 }})</button>
      <button
        type="button"
        role="tab"
        class="htp-filter-btn"
        :class="{ active: filter === 'cn' }"
        :aria-selected="filter === 'cn'"
        @click="filter = 'cn'"
      >中国节日 ({{ HOLIDAY_REGISTRY.filter(h => h.category === 'cn').length }})</button>
      <button
        type="button"
        role="tab"
        class="htp-filter-btn"
        :class="{ active: filter === 'intl' }"
        :aria-selected="filter === 'intl'"
        @click="filter = 'intl'"
      >国际节日 ({{ HOLIDAY_REGISTRY.filter(h => h.category === 'intl').length }})</button>
    </div>

    <div class="htp-grid" role="radiogroup" aria-label="节日主题列表">
      <!-- 默认皮肤卡片（仅“全部”视图显示） -->
      <button
        v-if="filter === 'all'"
        type="button"
        role="radio"
        class="htp-card"
        :class="{ active: isSelected('default') }"
        :aria-checked="isSelected('default')"
        @click="emit('select', 'default')"
      >
        <div class="htp-swatch" aria-hidden="true">
          <div class="htp-half htp-light" style="background: #f5f7fb;">
            <span class="htp-mini-bar" style="background: #ffffff; border-color: rgba(15,23,42,.12);"></span>
            <span class="htp-mini-line" style="background: #3d6fe0;"></span>
            <span class="htp-mini-line short" style="background: rgba(15,23,42,.18);"></span>
          </div>
          <div class="htp-half htp-dark" style="background: #1a1d24;">
            <span class="htp-mini-bar" style="background: rgba(255,255,255,.10); border-color: rgba(255,255,255,.12);"></span>
            <span class="htp-mini-line" style="background: #8fb3ff;"></span>
            <span class="htp-mini-line short" style="background: rgba(255,255,255,.2);"></span>
          </div>
          <span class="htp-icon-chip is-neutral">
            <Icon name="compass" :size="13" />
          </span>
          <span v-if="isSelected('default')" class="htp-check"><Icon name="check" :size="10" /></span>
        </div>
        <div class="htp-meta">
          <div class="htp-title-row">
            <strong>默认外观</strong>
            <em class="htp-tag">始终</em>
          </div>
          <small>克制中性 · 跟随浅/深色</small>
        </div>
      </button>

      <!-- 各节日主题卡片 -->
      <button
        v-for="item in filteredHolidays"
        :key="item.id"
        type="button"
        role="radio"
        class="htp-card"
        :class="{ active: isSelected(item.id), 'is-auto-live': isAutoHighlight(item.id) }"
        :aria-checked="isSelected(item.id)"
        @click="emit('select', item.id)"
      >
        <div class="htp-swatch" aria-hidden="true">
          <div class="htp-half htp-light" :style="{ background: item.preview.lightBg }">
            <span class="htp-mini-bar" :style="{ background: item.preview.lightBar, borderColor: 'rgba(15,23,42,.12)' }"></span>
            <span class="htp-mini-line" :style="{ background: item.preview.lightAccent }"></span>
            <span class="htp-mini-line short" :style="{ background: item.preview.lightSecondary }"></span>
          </div>
          <div class="htp-half htp-dark" :style="{ background: item.preview.darkBg }">
            <span class="htp-mini-bar" :style="{ background: item.preview.darkBar, borderColor: 'rgba(255,255,255,.12)' }"></span>
            <span class="htp-mini-line" :style="{ background: item.preview.darkAccent }"></span>
            <span class="htp-mini-line short" :style="{ background: item.preview.darkSecondary }"></span>
          </div>
          <span class="htp-icon-chip">
            <img :src="item.assets.badge" alt="" draggable="false">
          </span>
          <span v-if="isSelected(item.id) || isAutoHighlight(item.id)" class="htp-check">
            <Icon name="check" :size="10" />
          </span>
        </div>
        <div class="htp-meta">
          <div class="htp-title-row">
            <strong>{{ item.name }}</strong>
            <em class="htp-tag" :class="`is-${statusTag(item).tone}`">{{ isAutoHighlight(item.id) ? '自动中' : statusTag(item).text }}</em>
          </div>
          <small>{{ item.themeLabel }} · {{ item.dateLabel }}</small>
        </div>
      </button>
    </div>
  </div>
</template>

<style scoped>
.htp-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
}
.htp-toolbar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  width: fit-content;
  border-radius: 9px;
  border: 1px solid var(--border, rgba(15, 23, 42, 0.1));
  background: var(--surface-2, rgba(15, 23, 42, 0.04));
}
.htp-filter-btn {
  height: 26px;
  padding: 0 11px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--glass-muted, #64748b);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.htp-filter-btn:hover {
  color: var(--glass-ink);
}
.htp-filter-btn.active {
  background: var(--glass-card, #ffffff);
  color: var(--glass-ink);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.htp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(146px, 1fr));
  gap: 10px;
  width: 100%;
}
.htp-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 7px;
  border-radius: 12px;
  border: 1.5px solid var(--border, rgba(15, 23, 42, 0.12));
  background: var(--surface-2, rgba(255, 255, 255, 0.04));
  color: var(--glass-ink);
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, transform 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}
.htp-card:hover {
  border-color: var(--border-strong, rgba(15, 23, 42, 0.28));
  transform: translateY(-1px);
}
.htp-card.active,
.htp-card.is-auto-live {
  border-color: var(--glass-accent);
  box-shadow: 0 0 0 2px var(--glass-accent-ring);
}
.htp-swatch {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid rgba(15, 23, 42, 0.1);
}
:global(:root[data-rust-theme=dark] .htp-swatch) {
  border-color: rgba(255, 255, 255, 0.12);
}
.htp-half {
  position: absolute;
  inset: 0;
  padding: 7px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.htp-dark {
  clip-path: inset(0 0 0 50%);
}
.htp-mini-bar {
  display: block;
  height: 10px;
  border-radius: 3px;
  border: 1px solid transparent;
}
.htp-mini-line {
  display: block;
  height: 4px;
  width: 72%;
  border-radius: 99px;
}
.htp-mini-line.short {
  width: 48%;
  opacity: 0.78;
}
.htp-icon-chip {
  position: absolute;
  left: 6px;
  bottom: 6px;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.16);
}
.htp-icon-chip.is-neutral {
  color: #334155;
}
.htp-icon-chip img {
  width: 19px;
  height: 17px;
  display: block;
}
.htp-check {
  position: absolute;
  right: 6px;
  bottom: 6px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--glass-accent);
  color: var(--accent-text, #ffffff);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.24);
}
.htp-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 0 2px 2px;
}
.htp-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.htp-title-row strong {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.htp-tag {
  font-style: normal;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 99px;
  white-space: nowrap;
  background: var(--surface-3, rgba(15, 23, 42, 0.08));
  color: var(--glass-muted);
}
.htp-tag.is-active {
  background: var(--accent-soft, rgba(38, 94, 66, 0.14));
  color: var(--accent);
}
.htp-tag.is-soon {
  background: var(--warn-bg, rgba(214, 146, 28, 0.16));
  color: var(--warn, #a66308);
}
.htp-meta small {
  font-size: 11px;
  color: var(--glass-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
