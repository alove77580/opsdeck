<script setup lang="ts">
import { computed, watch } from 'vue'
import { GAMES_MANIFEST } from './games'
import {
  cloudState,
  refreshCloudLeaderboard,
  type CloudLeaderboardEntry,
  type CloudLeaderboardMetric
} from './cloudSync'

const isCloud = computed(() => cloudState.mode === 'cloud')
const metricOptions: Array<{ value: CloudLeaderboardMetric; label: string }> = [
  { value: 'balance', label: '云豆' },
  { value: 'wins', label: '胜场' },
  { value: 'winRate', label: '胜率' },
  { value: 'bestScore', label: '最高分' }
]

const entries = computed(() => cloudState.leaderboard)

function onRefresh(): void {
  void refreshCloudLeaderboard(cloudState.leaderboardGame, cloudState.leaderboardMetric)
}

function onMetricChange(metric: CloudLeaderboardMetric): void {
  if (cloudState.leaderboardMetric === metric) return
  void refreshCloudLeaderboard(cloudState.leaderboardGame, metric)
}

function onGameChange(e: Event): void {
  const game = (e.target as HTMLSelectElement).value
  void refreshCloudLeaderboard(game, cloudState.leaderboardMetric)
}

function primaryValue(row: CloudLeaderboardEntry): string {
  switch (cloudState.leaderboardMetric) {
    case 'wins': return `${row.wins} 胜`
    case 'winRate': return `${row.winRate}%`
    case 'bestScore': return `${row.bestScore}`
    case 'balance':
    default:
      return `${row.balance} 豆`
  }
}

function rankBadge(rank: number): string {
  if (rank === 1) return '1'
  if (rank === 2) return '2'
  if (rank === 3) return '3'
  return String(rank)
}

watch(
  () => cloudState.mode,
  (mode) => {
    if (mode === 'cloud' && cloudState.leaderboard.length === 0) {
      void refreshCloudLeaderboard(cloudState.leaderboardGame, cloudState.leaderboardMetric)
    }
  }
)
</script>

<template>
  <div class="clb-panel">
    <div v-if="!isCloud" class="clb-empty-card">
      <strong>同服务器真实排行榜</strong>
      <p>登录飞牛账号并连接云端后，可查看同服务器全部账号的云豆、胜场、胜率与最高分排名。</p>
    </div>

    <template v-else>
      <div class="clb-controls">
        <select :value="cloudState.leaderboardGame" class="ide-input clb-select" @change="onGameChange">
          <option value="all">全部游戏</option>
          <option v-for="g in GAMES_MANIFEST" :key="g.key" :value="g.key">
            {{ g.short }}
          </option>
        </select>
        <button
          type="button"
          class="ide-btn mini-btn"
          :disabled="cloudState.leaderboardLoading"
          @click="onRefresh"
        >
          {{ cloudState.leaderboardLoading ? '刷新中' : '刷新' }}
        </button>
      </div>

      <div class="clb-metrics" role="tablist" aria-label="排序维度">
        <button
          v-for="m in metricOptions"
          :key="m.value"
          type="button"
          role="tab"
          class="clb-metric-btn"
          :class="{ active: cloudState.leaderboardMetric === m.value }"
          :aria-selected="cloudState.leaderboardMetric === m.value"
          @click="onMetricChange(m.value)"
        >
          {{ m.label }}
        </button>
      </div>

      <div v-if="cloudState.leaderboardError" class="clb-error">{{ cloudState.leaderboardError }}</div>

      <div v-if="cloudState.leaderboardLoading && entries.length === 0" class="clb-loading">
        正在加载排行榜…
      </div>

      <div v-else-if="entries.length === 0" class="clb-empty-card">
        <p>暂无排行数据，完成一局游戏后自动上榜。</p>
      </div>

      <ul v-else class="clb-list">
        <li
          v-for="row in entries"
          :key="row.userId"
          class="clb-row"
          :class="{ 'is-self': row.isSelf, [`is-top-${row.rank}`]: row.rank <= 3 }"
        >
          <span class="clb-rank" :class="{ [`medal-${row.rank}`]: row.rank <= 3 }">
            {{ rankBadge(row.rank) }}
          </span>
          <div class="clb-info">
            <div class="clb-name-line">
              <strong class="clb-name">{{ row.displayName }}</strong>
              <span v-if="row.isSelf" class="clb-self-tag">我</span>
            </div>
            <small class="clb-sub">
              {{ row.wins }}胜 {{ row.losses }}负 · 胜率 {{ row.winRate }}% · 最高 {{ row.bestScore }}
            </small>
          </div>
          <span class="clb-score">{{ primaryValue(row) }}</span>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.clb-panel {
  --clb-bg: rgba(148, 163, 184, 0.08);
  --clb-border: rgba(148, 163, 184, 0.2);
  --clb-self-bg: rgba(14, 99, 156, 0.16);
  --clb-self-border: rgba(56, 189, 248, 0.42);
  --clb-accent: #0e639c;
  --clb-score: #fbbf24;

  display: flex;
  flex-direction: column;
  gap: 8px;
}

.clb-controls {
  display: flex;
  gap: 6px;
  align-items: center;
}

.clb-select {
  flex: 1;
  min-width: 0;
}

.clb-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}

.clb-metric-btn {
  height: 24px;
  border-radius: 4px;
  border: 1px solid var(--clb-border);
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.clb-metric-btn.active {
  background: var(--clb-accent);
  border-color: var(--clb-accent);
  color: #fff;
  font-weight: 600;
}

.clb-error {
  padding: 6px 8px;
  border-radius: 4px;
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
  font-size: 11.5px;
}

.clb-loading,
.clb-empty-card {
  padding: 12px 10px;
  border-radius: 6px;
  border: 1px dashed var(--clb-border);
  background: var(--clb-bg);
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.5;
  text-align: center;
}

.clb-empty-card strong {
  display: block;
  color: var(--text-main);
  margin-bottom: 4px;
  font-size: 12px;
}

.clb-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.clb-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 6px;
  border: 1px solid var(--clb-border);
  background: var(--clb-bg);
  min-width: 0;
}

.clb-row.is-self {
  background: var(--clb-self-bg);
  border-color: var(--clb-self-border);
}

.clb-rank {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.2);
  color: var(--text-main);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.clb-rank.medal-1 { background: #eab308; color: #1e1e1e; }
.clb-rank.medal-2 { background: #cbd5e1; color: #1e1e1e; }
.clb-rank.medal-3 { background: #d97706; color: #fff; }

.clb-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.clb-name-line {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.clb-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clb-self-tag {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--clb-accent);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}

.clb-sub {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clb-score {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--clb-score);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>

<style>
body[data-theme="design"] .clb-panel,
body[data-theme="jsdesign"] .clb-panel {
  --clb-bg: #f8fafc;
  --clb-border: #e2e8f0;
  --clb-self-bg: #eff6ff;
  --clb-self-border: #93c5fd;
  --clb-accent: #0d99ff;
  --clb-score: #b45309;
}

body[data-theme="jsdesign"] .clb-panel {
  --clb-accent: #3370ff;
}

body[data-theme="design"] .clb-error,
body[data-theme="jsdesign"] .clb-error {
  color: #991b1b;
}
</style>
