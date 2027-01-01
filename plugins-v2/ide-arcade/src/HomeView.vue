<script setup lang="ts">
// 摸鱼游戏中心首页（非伪装默认视图）：承载欢迎状态、签到/续玩/在线动态与 18 款游戏大厅。
import { computed, ref } from 'vue'
import {
  GAMES_BY_KEY,
  GAMES_MANIFEST,
  getOnlineGroupKey,
  getPlayerRangeLabel,
  isOnlineSupported,
  type GameManifestItem
} from './games'
import {
  SOLO_DAILY_CAP,
  canCheckInToday,
  getNextCheckInReward,
  todayKey,
  type EconomyState
} from './economy'
import { PACK_ID_BY_GAME_KEY, type OfflinePackId } from './packConfigs'
import type { ResolvedPeerPresence } from './presence'
import type { MatchRecordSummary, PeerInfo } from './onlineClient'
import type { LocalStatsStore } from './storageBridge'
import type { EconomyTab } from './economyPresentation'
import IdeIcons from './IdeIcons.vue'

type FilterKey = 'all' | 'duo' | 'multi' | 'solo' | 'pack'

interface OnlinePeerEntry {
  peer: PeerInfo
  presence: ResolvedPeerPresence
}

const props = defineProps<{
  nickname: string
  lanSupported: boolean
  lanRunning: boolean
  onlinePeers: OnlinePeerEntry[]
  onlinePeerCount: number
  economy: EconomyState
  nowTickMs: number
  hasOverdueLoan: boolean
  pendingLoanCount: number
  statsStore: LocalStatsStore
  lastGameKey: string | null
  packStatuses: Partial<Record<OfflinePackId, PackStatus | null>>
  packsSupported: boolean
  recoverableMatches: MatchRecordSummary[]
  resumeBusyRoomId: string | null
  roomBusy: boolean
}>()

const emit = defineEmits<{
  (event: 'select-game', gameKey: string): void
  (event: 'open-online'): void
  (event: 'create-lounge'): void
  (event: 'check-in'): void
  (event: 'open-economy', tab: EconomyTab): void
  (event: 'resume-match', rec: MatchRecordSummary): void
}>()

const activeFilter = ref<FilterKey>('all')
const searchQuery = ref('')

const GAME_BADGE: Record<string, { glyph: string; tone: string; genre: string }> = {
  gomoku: { glyph: '棋', tone: 'blue', genre: '经典对弈' },
  xiangqi: { glyph: '象', tone: 'red', genre: '棋盘博弈' },
  junqi: { glyph: '军', tone: 'amber', genre: '翻棋策略' },
  weiqi: { glyph: '围', tone: 'slate', genre: '九路棋局' },
  game2048: { glyph: '2K', tone: 'amber', genre: '数字益智' },
  doudizhu: { glyph: '斗', tone: 'red', genre: '三人牌局' },
  mahjong: { glyph: '麻', tone: 'green', genre: '四人国标' },
  match3: { glyph: '消', tone: 'violet', genre: '休闲消除' },
  drawguess: { glyph: '画', tone: 'teal', genre: '多人互动' },
  minesweeper: { glyph: '雷', tone: 'slate', genre: '逻辑排雷' },
  spider: { glyph: '牌', tone: 'blue', genre: '单人纸牌' },
  parkour: { glyph: '跑', tone: 'teal', genre: '敏捷躲避' },
  bomberman: { glyph: '泡', tone: 'blue', genre: '多人派对' },
  goldminer: { glyph: '矿', tone: 'amber', genre: '抓取闯关' },
  fireice: { glyph: '冰', tone: 'violet', genre: '双人协作' },
  tankbattle: { glyph: '坦', tone: 'green', genre: '合作守鹰' },
  pvz: { glyph: '植', tone: 'green', genre: '塔防策略' },
  slither: { glyph: '蛇', tone: 'teal', genre: '竞技吞噬' }
}

const canCheckIn = computed(() => canCheckInToday(props.economy, props.nowTickMs))
const nextCheckIn = computed(() => getNextCheckInReward(props.economy, props.nowTickMs))
const soloEarnedToday = computed(() =>
  props.economy.dailySoloDate === todayKey(props.nowTickMs) ? props.economy.dailySoloEarned : 0
)
const soloProgressPct = computed(() =>
  Math.min(100, Math.round((soloEarnedToday.value / SOLO_DAILY_CAP) * 100))
)

const lanSummaryText = computed(() => {
  if (!props.lanSupported) return '离线模式 · 仅单机与本地双人'
  if (!props.lanRunning) return '局域网服务启动中…'
  return props.onlinePeerCount > 0 ? `局域网已就绪 · ${props.onlinePeerCount} 位同事在线` : '局域网已就绪 · 暂无其他同事在线'
})

const continueMeta = computed<GameManifestItem | null>(() => {
  if (props.lastGameKey && GAMES_BY_KEY[props.lastGameKey]) {
    return GAMES_BY_KEY[props.lastGameKey]
  }
  const latest = props.statsStore.recent.find((r) => Boolean(GAMES_BY_KEY[r.game]))
  return latest ? GAMES_BY_KEY[latest.game] : null
})

const topPeers = computed(() => props.onlinePeers.slice(0, 3))

const latestRecoverable = computed(() => props.recoverableMatches[0] ?? null)

const packCount = computed(() =>
  GAMES_MANIFEST.filter((g) => Boolean(PACK_ID_BY_GAME_KEY[g.key])).length
)

const filterOptions = computed<Array<{ key: FilterKey; label: string; count: number }>>(() => [
  { key: 'all', label: '全部', count: GAMES_MANIFEST.length },
  { key: 'duo', label: '双人对战', count: GAMES_MANIFEST.filter((g) => getOnlineGroupKey(g.key) === 'duo').length },
  { key: 'multi', label: '多人局', count: GAMES_MANIFEST.filter((g) => getOnlineGroupKey(g.key) === 'multi').length },
  { key: 'solo', label: '纯单机', count: GAMES_MANIFEST.filter((g) => getOnlineGroupKey(g.key) === 'solo').length },
  { key: 'pack', label: '离线包', count: packCount.value }
])

const filteredGames = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return GAMES_MANIFEST.filter((g) => {
    if (activeFilter.value === 'pack' && !PACK_ID_BY_GAME_KEY[g.key]) return false
    if (
      (activeFilter.value === 'duo' || activeFilter.value === 'multi' || activeFilter.value === 'solo') &&
      getOnlineGroupKey(g.key) !== activeFilter.value
    ) {
      return false
    }
    if (!q) return true
    const genre = GAME_BADGE[g.key]?.genre ?? ''
    return (
      g.short.toLowerCase().includes(q) ||
      g.title.toLowerCase().includes(q) ||
      g.key.toLowerCase().includes(q) ||
      genre.toLowerCase().includes(q)
    )
  })
})

function gameBadge(key: string): { glyph: string; tone: string; genre: string } {
  return GAME_BADGE[key] ?? { glyph: '游', tone: 'blue', genre: '休闲游戏' }
}

function statsLineFor(key: string): string | null {
  const s = props.statsStore.byGame[key]
  if (!s) return null
  const total = s.wins + s.draws + s.losses
  if (total > 0) {
    return `${s.wins}胜${s.draws > 0 ? ` ${s.draws}平` : ''} ${s.losses}负`
  }
  if (s.bestScore > 0) return `最高 ${s.bestScore}`
  return null
}

function packBadgeFor(key: string): { text: string; tone: 'ready' | 'update' | 'missing' | 'busy' } | null {
  const pid = PACK_ID_BY_GAME_KEY[key]
  if (!pid || !props.packsSupported) return null
  const st = props.packStatuses[pid]
  if (!st) return { text: '离线包', tone: 'missing' }
  if (st.state === 'downloading' || st.state === 'verifying' || st.state === 'extracting') {
    return { text: '安装中', tone: 'busy' }
  }
  if (st.state === 'installed' || st.installedVersion) {
    if (st.availableVersion && st.availableVersion !== st.installedVersion) {
      return { text: '可更新', tone: 'update' }
    }
    return { text: st.installedVersion ? `v${st.installedVersion}` : '已安装', tone: 'ready' }
  }
  return { text: '未安装', tone: 'missing' }
}

function continueSubtitle(): string {
  const meta = continueMeta.value
  if (!meta) return '从下方选一款游戏开始，战绩会自动保存在本地'
  return statsLineFor(meta.key) ?? `${gameBadge(meta.key).genre} · ${getPlayerRangeLabel(meta.key)}`
}

function resetFilters(): void {
  activeFilter.value = 'all'
  searchQuery.value = ''
}

function pickRandomGame(): void {
  const list = GAMES_MANIFEST
  const item = list[Math.floor(Math.random() * list.length)]
  if (item) emit('select-game', item.key)
}

function formatCountdownMmSs(expiresAt: number, nowMs: number): string {
  const remainSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000))
  const m = Math.floor(remainSec / 60)
  const s = remainSec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
</script>

<template>
  <div class="home-view" data-testid="arcade-home-view">
    <div class="home-inner">
      <!-- 20 分钟内可恢复对局提醒 -->
      <div v-if="latestRecoverable" class="home-recover-bar">
        <div class="home-recover-info">
          <span class="home-recover-dot"></span>
          <strong>检测到可恢复对局：{{ latestRecoverable.gameTitle }} #{{ latestRecoverable.roomCode }}</strong>
          <small>
            {{ latestRecoverable.myRole === 'host' ? '房主' : '访客' }} · {{ latestRecoverable.actionCount }} 步 · 剩 {{ formatCountdownMmSs(latestRecoverable.reconnectExpiresAt, nowTickMs) }}
          </small>
        </div>
        <button
          type="button"
          class="home-btn home-btn-primary"
          :disabled="Boolean(resumeBusyRoomId)"
          @click="emit('resume-match', latestRecoverable)"
        >
          {{ resumeBusyRoomId === latestRecoverable.roomId ? '恢复中…' : (latestRecoverable.myRole === 'host' ? '恢复对局' : '重连对局') }}
        </button>
      </div>

      <!-- 顶部欢迎与快捷行动 -->
      <header class="home-hero">
        <div class="home-hero-main">
          <div class="home-hero-title-row">
            <h1>欢迎回来，{{ nickname || '玩家' }}</h1>
            <span class="home-lan-pill" :class="{ 'is-online': lanSupported && lanRunning }">
              <i class="home-lan-dot"></i>
              {{ lanSummaryText }}
            </span>
          </div>
          <p class="home-hero-sub">摸鱼游戏中心 · 选一款游戏开局，或按 <code>Esc</code> 随时切回工作视图</p>
        </div>
        <div class="home-hero-actions">
          <button
            v-if="lanSupported"
            type="button"
            class="home-btn"
            :disabled="roomBusy"
            @click="emit('create-lounge')"
          >
            开发研讨室
          </button>
          <button
            type="button"
            class="home-btn home-btn-primary"
            @click="emit('open-online')"
          >
            <IdeIcons name="globe" :size="14" />
            <span>局域网联机</span>
            <span v-if="lanSupported && onlinePeerCount > 0" class="home-btn-count">{{ onlinePeerCount }}</span>
          </button>
        </div>
      </header>

      <!-- 今日概览条（不重复展示云豆余额，余额统一由右上角胶囊承载） -->
      <section class="home-overview-grid" :class="{ 'is-two-col': !lanSupported }">
        <!-- 卡片 1：每日签到与提醒 -->
        <div class="home-ov-card" :class="{ 'is-alert': hasOverdueLoan }">
          <div class="home-ov-head">
            <span class="home-ov-label">{{ hasOverdueLoan ? '借款逾期提醒' : pendingLoanCount > 0 ? '借款待审批' : '每日签到' }}</span>
            <button
              type="button"
              class="home-link-btn"
              @click="emit('open-economy', hasOverdueLoan || pendingLoanCount > 0 ? 'loans' : 'overview')"
            >
              {{ hasOverdueLoan || pendingLoanCount > 0 ? '去处理' : '云豆中心' }} →
            </button>
          </div>
          <div class="home-ov-body">
            <template v-if="hasOverdueLoan">
              <strong>存在逾期借款，辅助兑换已暂停</strong>
              <small>余额在右上角查看，还款后自动恢复权益兑换</small>
            </template>
            <template v-else-if="pendingLoanCount > 0">
              <strong>有 {{ pendingLoanCount }} 条同事借款申请待审批</strong>
              <small>审批可设置还款周期与利率</small>
            </template>
            <template v-else-if="canCheckIn">
              <strong>第 {{ nextCheckIn.day }} 天可领 +{{ nextCheckIn.beans }} 云豆</strong>
              <small>{{ nextCheckIn.day === 7 ? '今天还加赠记牌器 24h 时长' : `今日单机奖励 ${soloEarnedToday}/${SOLO_DAILY_CAP}` }}</small>
            </template>
            <template v-else>
              <strong>已连续签到 {{ economy.checkInStreak }} 天</strong>
              <small>明日可领 +{{ nextCheckIn.beans }} 云豆 · 单机 {{ soloEarnedToday }}/{{ SOLO_DAILY_CAP }}</small>
            </template>
          </div>
          <div class="home-ov-foot">
            <div v-if="!hasOverdueLoan && pendingLoanCount === 0" class="home-mini-progress" :title="`今日单机奖励 ${soloEarnedToday}/${SOLO_DAILY_CAP}`">
              <span :style="{ width: `${soloProgressPct}%` }"></span>
            </div>
            <button
              v-if="hasOverdueLoan || pendingLoanCount > 0"
              type="button"
              class="home-btn home-btn-sm"
              @click="emit('open-economy', 'loans')"
            >
              前往借还记录
            </button>
            <button
              v-else-if="canCheckIn"
              type="button"
              class="home-btn home-btn-sm home-btn-accent"
              @click="emit('check-in')"
            >
              立即签到
            </button>
            <button
              v-else
              type="button"
              class="home-btn home-btn-sm"
              @click="emit('open-economy', 'helpers')"
            >
              兑换辅助
            </button>
          </div>
        </div>

        <!-- 卡片 2：继续游玩 -->
        <div class="home-ov-card">
          <div class="home-ov-head">
            <span class="home-ov-label">{{ continueMeta ? '继续上次' : '快速开局' }}</span>
            <span v-if="continueMeta" class="home-ov-tag">{{ getPlayerRangeLabel(continueMeta.key) }}</span>
          </div>
          <div class="home-ov-body">
            <div v-if="continueMeta" class="home-continue-row">
              <span class="home-game-glyph is-sm" :class="`tone-${gameBadge(continueMeta.key).tone}`">
                {{ gameBadge(continueMeta.key).glyph }}
              </span>
              <div class="home-continue-text">
                <strong>{{ continueMeta.short }}</strong>
                <small>{{ continueSubtitle() }}</small>
              </div>
            </div>
            <template v-else>
              <strong>还没有游玩记录</strong>
              <small>从下方选一款游戏开始，战绩会自动保存在本地</small>
            </template>
          </div>
          <div class="home-ov-foot home-ov-foot-end">
            <button
              v-if="continueMeta"
              type="button"
              class="home-btn home-btn-sm home-btn-primary"
              @click="emit('select-game', continueMeta.key)"
            >
              继续游玩
            </button>
            <button
              v-else
              type="button"
              class="home-btn home-btn-sm home-btn-primary"
              @click="pickRandomGame"
            >
              随机来一局
            </button>
          </div>
        </div>

        <!-- 卡片 3：在线同事动态 -->
        <div v-if="lanSupported" class="home-ov-card">
          <div class="home-ov-head">
            <span class="home-ov-label">在线同事</span>
            <button type="button" class="home-link-btn" @click="emit('open-online')">
              {{ onlinePeerCount > 0 ? `查看全部 (${onlinePeerCount})` : '手动探测' }} →
            </button>
          </div>
          <div class="home-ov-body">
            <ul v-if="topPeers.length" class="home-peer-mini-list">
              <li v-for="entry in topPeers" :key="entry.peer.peerId">
                <i class="peer-dot" :class="`peer-dot-${entry.presence.tone}`"></i>
                <span class="home-peer-nick">{{ entry.peer.nickname }}</span>
                <span class="home-peer-state" :class="`st-${entry.presence.tone}`">{{ entry.presence.label }}</span>
              </li>
            </ul>
            <template v-else>
              <strong>暂未发现同网段同事</strong>
              <small>企业网段隔离时，可在联机面板手动输入 IP 探测</small>
            </template>
          </div>
          <div class="home-ov-foot home-ov-foot-end">
            <button type="button" class="home-btn home-btn-sm" @click="emit('open-online')">
              去约局
            </button>
          </div>
        </div>
      </section>

      <!-- 全部游戏大厅 -->
      <section class="home-hall">
        <div class="home-hall-bar">
          <div class="home-filter-group" role="tablist" aria-label="游戏筛选">
            <button
              v-for="opt in filterOptions"
              :key="opt.key"
              type="button"
              role="tab"
              :aria-selected="activeFilter === opt.key"
              class="home-filter-pill"
              :class="{ active: activeFilter === opt.key }"
              @click="activeFilter = opt.key"
            >
              <span>{{ opt.label }}</span>
              <em>{{ opt.count }}</em>
            </button>
          </div>
          <div class="home-search-wrap">
            <IdeIcons name="search" :size="13" />
            <input
              v-model="searchQuery"
              type="text"
              class="home-search-input"
              placeholder="搜索游戏…"
              aria-label="搜索游戏"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="home-search-clear"
              aria-label="清空搜索"
              @click="searchQuery = ''"
            >
              <IdeIcons name="close" :size="11" />
            </button>
          </div>
        </div>

        <div v-if="filteredGames.length" class="home-games-grid">
          <button
            v-for="g in filteredGames"
            :key="g.key"
            type="button"
            class="home-game-card"
            :class="{ 'is-last': continueMeta?.key === g.key }"
            :data-home-game="g.key"
            @click="emit('select-game', g.key)"
          >
            <div class="home-game-top">
              <span class="home-game-glyph" :class="`tone-${gameBadge(g.key).tone}`">
                {{ gameBadge(g.key).glyph }}
              </span>
              <div class="home-game-heading">
                <div class="home-game-title-row">
                  <strong>{{ g.short }}</strong>
                  <span v-if="isOnlineSupported(g.key)" class="home-mode-tag is-lan">{{ getPlayerRangeLabel(g.key) }}</span>
                  <span v-else class="home-mode-tag">单人</span>
                </div>
                <span class="home-game-meta">
                  {{ statsLineFor(g.key) || gameBadge(g.key).genre }}
                </span>
              </div>
            </div>
            <div class="home-game-foot">
              <span
                v-if="packBadgeFor(g.key)"
                class="home-pack-tag"
                :class="`pack-${packBadgeFor(g.key)!.tone}`"
              >
                {{ packBadgeFor(g.key)!.text }}
              </span>
              <span v-else class="home-mode-hint">{{ isOnlineSupported(g.key) ? '支持局域网联机' : '内置直玩' }}</span>
              <span class="home-enter-hint">进入 →</span>
            </div>
          </button>
        </div>

        <div v-else class="home-empty">
          <p>没有匹配「{{ searchQuery }}」的游戏</p>
          <button type="button" class="home-btn home-btn-sm" @click="resetFilters">重置筛选</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.home-view {
  --hv-bg: #1e1e1e;
  --hv-surface: #252526;
  --hv-surface-hover: #2d2d30;
  --hv-border: #383838;
  --hv-border-hover: #4e5157;
  --hv-text: #e6e6e6;
  --hv-muted: #9a9da3;
  --hv-accent: #007acc;
  --hv-accent-hover: #1182cf;
  --hv-accent-soft: rgba(0, 122, 204, 0.16);
  --hv-accent-text: #6cb6ff;
  --hv-amber: #f59e0b;
  --hv-amber-soft: rgba(245, 158, 11, 0.15);
  --hv-amber-text: #fbbf24;
  --hv-green: #22c55e;
  --hv-green-soft: rgba(34, 197, 94, 0.15);
  --hv-green-text: #4ade80;
  --hv-danger: #ef4444;
  --hv-danger-soft: rgba(239, 68, 68, 0.14);
  --hv-danger-text: #f87171;
  --hv-input-bg: #1b1b1c;
  --hv-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  --hv-tone-blue: #60a5fa;
  --hv-tone-red: #f87171;
  --hv-tone-amber: #fbbf24;
  --hv-tone-green: #4ade80;
  --hv-tone-violet: #a78bfa;
  --hv-tone-teal: #2dd4bf;
  --hv-tone-slate: #cbd5e1;

  flex: 1;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--hv-bg);
  color: var(--hv-text);
  font-family: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  padding: 20px 24px 28px;
}

.home-inner {
  max-width: 1120px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.home-recover-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: var(--hv-amber-soft);
  color: var(--hv-text);
}

.home-recover-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12.5px;
  min-width: 0;
}

.home-recover-info small {
  color: var(--hv-muted);
  font-size: 11.5px;
}

.home-recover-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--hv-amber);
  flex-shrink: 0;
}

.home-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 2px 0 4px;
}

.home-hero-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.home-hero-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.home-hero-title-row h1 {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--hv-text);
}

.home-lan-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--hv-border);
  background: var(--hv-surface);
  color: var(--hv-muted);
  font-size: 11.5px;
  white-space: nowrap;
}

.home-lan-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--hv-muted);
}

.home-lan-pill.is-online {
  color: var(--hv-green-text);
  border-color: rgba(34, 197, 94, 0.35);
  background: var(--hv-green-soft);
}

.home-lan-pill.is-online .home-lan-dot {
  background: var(--hv-green);
}

.home-hero-sub {
  font-size: 12.5px;
  color: var(--hv-muted);
}

.home-hero-sub code {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--hv-border);
  background: var(--hv-surface);
  color: var(--hv-text);
  font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
  font-size: 11px;
}

.home-hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.home-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--hv-border);
  background: var(--hv-surface);
  color: var(--hv-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.home-btn:hover:not(:disabled) {
  background: var(--hv-surface-hover);
  border-color: var(--hv-border-hover);
}

.home-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.home-btn-sm {
  height: 26px;
  padding: 0 10px;
  font-size: 11.5px;
  border-radius: 5px;
}

.home-btn-primary {
  background: var(--hv-accent);
  border-color: var(--hv-accent);
  color: #ffffff;
}

.home-btn-primary:hover:not(:disabled) {
  background: var(--hv-accent-hover);
  border-color: var(--hv-accent-hover);
}

.home-btn-accent {
  background: var(--hv-amber-soft);
  border-color: rgba(245, 158, 11, 0.48);
  color: var(--hv-amber-text);
  font-weight: 600;
}

.home-btn-accent:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.24);
  border-color: rgba(245, 158, 11, 0.7);
}

.home-btn-count {
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 17px;
}

.home-link-btn {
  border: none;
  background: transparent;
  color: var(--hv-accent-text);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
  white-space: nowrap;
}

.home-link-btn:hover {
  text-decoration: underline;
}

/* 今日概览 3 格 */
.home-overview-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.home-overview-grid.is-two-col {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.home-ov-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 13px 15px;
  border-radius: 8px;
  border: 1px solid var(--hv-border);
  background: var(--hv-surface);
  box-shadow: var(--hv-shadow);
}

.home-ov-card.is-alert {
  border-color: rgba(239, 68, 68, 0.45);
  background: var(--hv-danger-soft);
}

.home-ov-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.home-ov-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--hv-muted);
}

.home-ov-card.is-alert .home-ov-label {
  color: var(--hv-danger-text);
}

.home-ov-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--hv-accent-soft);
  color: var(--hv-accent-text);
}

.home-ov-body {
  flex: 1;
  min-height: 40px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
}

.home-ov-body strong {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--hv-text);
  line-height: 1.3;
}

.home-ov-body small {
  font-size: 11.5px;
  color: var(--hv-muted);
  line-height: 1.35;
}

.home-ov-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.home-ov-foot-end {
  justify-content: flex-end;
}

.home-mini-progress {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.22);
  overflow: hidden;
}

.home-mini-progress span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--hv-amber);
}

.home-continue-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.home-continue-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.home-continue-text strong,
.home-continue-text small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-peer-mini-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.home-peer-mini-list li {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  min-width: 0;
}

.home-peer-nick {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-peer-state {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--hv-muted);
  white-space: nowrap;
}

/* 游戏大厅 */
.home-hall {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.home-hall-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.home-filter-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.home-filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--hv-border);
  background: var(--hv-surface);
  color: var(--hv-muted);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.home-filter-pill em {
  font-style: normal;
  font-size: 11px;
  opacity: 0.78;
}

.home-filter-pill:hover {
  color: var(--hv-text);
  border-color: var(--hv-border-hover);
}

.home-filter-pill.active {
  background: var(--hv-accent-soft);
  border-color: var(--hv-accent);
  color: var(--hv-accent-text);
  font-weight: 600;
}

.home-search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  width: 210px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--hv-border);
  background: var(--hv-input-bg);
  color: var(--hv-muted);
}

.home-search-wrap:focus-within {
  border-color: var(--hv-accent);
}

.home-search-input {
  flex: 1;
  min-width: 0;
  min-height: 0;
  border: none;
  outline: none;
  box-shadow: none;
  padding: 0;
  background: transparent;
  color: var(--hv-text);
  font-family: inherit;
  font-size: 12px;
}

.home-search-input:focus {
  border: none;
  box-shadow: none;
}

.home-search-clear {
  border: none;
  background: transparent;
  color: var(--hv-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 2px;
}

.home-games-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(238px, 1fr));
  gap: 10px;
}

.home-game-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 92px;
  padding: 12px 13px;
  border-radius: 8px;
  border: 1px solid var(--hv-border);
  background: var(--hv-surface);
  color: var(--hv-text);
  box-shadow: var(--hv-shadow);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, transform 140ms ease;
}

.home-game-card:hover {
  border-color: var(--hv-accent);
  background: var(--hv-surface-hover);
  transform: translateY(-1px);
}

.home-game-card:focus-visible {
  outline: 2px solid var(--hv-accent);
  outline-offset: 2px;
}

.home-game-card.is-last {
  border-color: rgba(53, 116, 240, 0.5);
}

.home-game-top {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.home-game-glyph {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 700;
  flex-shrink: 0;
  border: 1px solid transparent;
}

.home-game-glyph.is-sm {
  width: 32px;
  height: 32px;
  font-size: 13px;
  border-radius: 7px;
}

.home-game-glyph.tone-blue {
  background: rgba(59, 130, 246, 0.16);
  border-color: rgba(59, 130, 246, 0.28);
  color: var(--hv-tone-blue);
}
.home-game-glyph.tone-red {
  background: rgba(239, 68, 68, 0.15);
  border-color: rgba(239, 68, 68, 0.28);
  color: var(--hv-tone-red);
}
.home-game-glyph.tone-amber {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.3);
  color: var(--hv-tone-amber);
}
.home-game-glyph.tone-green {
  background: rgba(34, 197, 94, 0.15);
  border-color: rgba(34, 197, 94, 0.28);
  color: var(--hv-tone-green);
}
.home-game-glyph.tone-violet {
  background: rgba(139, 92, 246, 0.16);
  border-color: rgba(139, 92, 246, 0.3);
  color: var(--hv-tone-violet);
}
.home-game-glyph.tone-teal {
  background: rgba(20, 184, 166, 0.16);
  border-color: rgba(20, 184, 166, 0.3);
  color: var(--hv-tone-teal);
}
.home-game-glyph.tone-slate {
  background: rgba(148, 163, 184, 0.16);
  border-color: rgba(148, 163, 184, 0.28);
  color: var(--hv-tone-slate);
}

.home-game-heading {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.home-game-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.home-game-title-row strong {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--hv-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-mode-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.16);
  color: var(--hv-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.home-mode-tag.is-lan {
  background: var(--hv-accent-soft);
  color: var(--hv-accent-text);
}

.home-game-meta {
  font-size: 11.5px;
  color: var(--hv-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-game-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px dashed var(--hv-border);
  font-size: 11px;
}

.home-mode-hint {
  color: var(--hv-muted);
}

.home-pack-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
}

.home-pack-tag.pack-ready {
  background: var(--hv-green-soft);
  color: var(--hv-green-text);
}

.home-pack-tag.pack-update {
  background: var(--hv-amber-soft);
  color: var(--hv-amber-text);
}

.home-pack-tag.pack-busy {
  background: var(--hv-accent-soft);
  color: var(--hv-accent-text);
}

.home-pack-tag.pack-missing {
  background: rgba(148, 163, 184, 0.16);
  color: var(--hv-muted);
}

.home-enter-hint {
  color: var(--hv-muted);
  font-weight: 500;
  transition: color 140ms ease, transform 140ms ease;
}

.home-game-card:hover .home-enter-hint {
  color: var(--hv-accent-text);
  transform: translateX(2px);
}

.home-empty {
  padding: 36px 20px;
  border-radius: 8px;
  border: 1px dashed var(--hv-border);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--hv-muted);
  font-size: 13px;
}

@media (max-width: 900px) {
  .home-overview-grid,
  .home-overview-grid.is-two-col {
    grid-template-columns: 1fr;
  }
  .home-view {
    padding: 14px 14px 22px;
  }
}
</style>

<style>
body[data-theme="idea"] .home-view {
  --hv-bg: #1e1f22;
  --hv-surface: #26282e;
  --hv-surface-hover: #2d3038;
  --hv-border: #393b40;
  --hv-border-hover: #4e5360;
  --hv-text: #dfe1e5;
  --hv-muted: #8c919b;
  --hv-accent: #3574f0;
  --hv-accent-hover: #4682f5;
  --hv-accent-soft: rgba(53, 116, 240, 0.18);
  --hv-accent-text: #7faaff;
  --hv-input-bg: #1e1f22;
}

body[data-theme="design"] .home-view {
  --hv-bg: #f5f5f5;
  --hv-surface: #ffffff;
  --hv-surface-hover: #fafafa;
  --hv-border: #e5e5e5;
  --hv-border-hover: #c7c7c7;
  --hv-text: #1e1e1e;
  --hv-muted: #666666;
  --hv-accent: #0d99ff;
  --hv-accent-hover: #0b85df;
  --hv-accent-soft: #e5f3ff;
  --hv-accent-text: #0b7ad1;
  --hv-amber-soft: #fffbeb;
  --hv-amber-text: #b45309;
  --hv-green-soft: #ecfdf5;
  --hv-green-text: #047857;
  --hv-danger-soft: #fef2f2;
  --hv-danger-text: #b91c1c;
  --hv-input-bg: #ffffff;
  --hv-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  --hv-tone-blue: #1d4ed8;
  --hv-tone-red: #b91c1c;
  --hv-tone-amber: #b45309;
  --hv-tone-green: #047857;
  --hv-tone-violet: #6d28d9;
  --hv-tone-teal: #0f766e;
  --hv-tone-slate: #475569;
}

body[data-theme="jsdesign"] .home-view {
  --hv-bg: #f7f8fa;
  --hv-surface: #ffffff;
  --hv-surface-hover: #fafbfc;
  --hv-border: #e5e6eb;
  --hv-border-hover: #c9cdd4;
  --hv-text: #1d2129;
  --hv-muted: #4e5969;
  --hv-accent: #3370ff;
  --hv-accent-hover: #245ce0;
  --hv-accent-soft: #e8f3ff;
  --hv-accent-text: #3370ff;
  --hv-amber-soft: #fffbeb;
  --hv-amber-text: #b45309;
  --hv-green-soft: #ecfdf5;
  --hv-green-text: #047857;
  --hv-danger-soft: #fef2f2;
  --hv-danger-text: #b91c1c;
  --hv-input-bg: #f2f3f5;
  --hv-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  --hv-tone-blue: #1d4ed8;
  --hv-tone-red: #b91c1c;
  --hv-tone-amber: #b45309;
  --hv-tone-green: #047857;
  --hv-tone-violet: #6d28d9;
  --hv-tone-teal: #0f766e;
  --hv-tone-slate: #475569;
}
</style>
