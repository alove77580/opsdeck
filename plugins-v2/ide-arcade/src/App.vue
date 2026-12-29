<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import PluginWindowChrome from '../../shared/PluginWindowChrome.vue'
import { GAMES_BY_KEY, GAMES_MANIFEST, type MatchOutcome, type ThemeKey } from './games'
import { generateGameInitData, loadGameScript, type LegacyGameInstance } from './gameLoader'
import {
  clearLocalStats,
  loadLocalStats,
  recordLocalMatch,
  type LocalStatsStore
} from './storageBridge'
import { STEALTH_JAVA_CODE, STEALTH_TS_CODE, THEME_BRAND } from './themes'

const THEME_KEY = 'ide_arcade_theme_v1'
const NICK_KEY = 'ide_arcade_nickname_v1'

type GameMode = 'ai' | 'local' | 'solo'
type SideTab = 'explorer' | 'stats' | 'info'

interface LogEntry {
  id: number
  ts: string
  msg: string
  level: 'info' | 'ok' | 'warn' | 'err'
}

interface ToastItem {
  id: number
  text: string
  variant: 'ok' | 'warn' | 'info'
  leaving?: boolean
}

function readInitialTheme(): ThemeKey {
  try {
    const raw = window.localStorage.getItem(THEME_KEY) as ThemeKey | null
    if (raw && raw in THEME_BRAND) return raw
  } catch { /* ignore */ }
  return 'vscode'
}

function readInitialNick(): string {
  try {
    const raw = window.localStorage.getItem(NICK_KEY)
    if (raw && raw.trim()) return raw.trim().slice(0, 16)
  } catch { /* ignore */ }
  const generated = `dev_${Math.floor(100 + Math.random() * 900)}`
  try {
    window.localStorage.setItem(NICK_KEY, generated)
  } catch { /* ignore */ }
  return generated
}

const currentTheme = ref<ThemeKey>(readInitialTheme())
const currentGameKey = ref<string>('gomoku')
const currentMode = ref<GameMode>('ai')
const stealthMode = ref(false)
const activeSide = ref<SideTab>('explorer')
const nickname = ref<string>(readInitialNick())
const statusBanner = ref<string>('就绪')
const extraBtnLabel = ref<string | null>(null)
const logs = ref<LogEntry[]>([])
const toasts = ref<ToastItem[]>([])
const statsStore = ref<LocalStatsStore>(loadLocalStats())
const selectedStatsGame = ref<string>('all')

const stageRef = ref<HTMLDivElement | null>(null)
const editorTabsRef = ref<HTMLDivElement | null>(null)
const terminalLogRef = ref<HTMLDivElement | null>(null)

let activeInstance: LegacyGameInstance | null = null
let extraBtnHandler: (() => void) | null = null
let mountSeq = 0
let logId = 1
let toastId = 1

const brand = computed(() => THEME_BRAND[currentTheme.value])
const currentMeta = computed(() => GAMES_BY_KEY[currentGameKey.value] || GAMES_MANIFEST[0])
const isSoloOnly = computed(() => Boolean(currentMeta.value.soloOnly))
const isDesignTheme = computed(() => currentTheme.value === 'design' || currentTheme.value === 'jsdesign')

const modeBadgeText = computed(() => {
  if (currentMeta.value.standaloneWindow) return 'MODE: 3D WINDOW'
  if (currentMode.value === 'solo') return 'MODE: SOLO'
  if (currentMode.value === 'local') return 'MODE: 2P LOCAL'
  return 'MODE: AI'
})

const sidebarTitle = computed(() => {
  if (activeSide.value === 'stats') return 'LOCAL STATS & HISTORY'
  if (activeSide.value === 'info') return 'GUIDE & SHORTCUTS'
  return brand.value.sidebarTitle
})

const crumbText = computed(() => {
  return brand.value.crumbPrefix + (brand.value.files[currentGameKey.value] || currentMeta.value.themeFiles.vscode)
})

const titlebarFileText = computed(() => {
  if (stealthMode.value) return `${brand.value.project} — ${brand.value.stealthTab}`
  return `${brand.value.project} — ${brand.value.files[currentGameKey.value] || currentMeta.value.themeFiles.vscode}`
})

const stealthCode = computed(() => (currentTheme.value === 'idea' ? STEALTH_JAVA_CODE : STEALTH_TS_CODE))

const filteredStatsSummary = computed(() => {
  if (selectedStatsGame.value === 'all') {
    const entries = Object.entries(statsStore.value.byGame)
    const totals = entries.reduce(
      (acc, [, s]) => {
        acc.wins += s.wins
        acc.losses += s.losses
        acc.draws += s.draws
        if (s.bestScore > acc.bestScore) acc.bestScore = s.bestScore
        return acc
      },
      { wins: 0, losses: 0, draws: 0, bestScore: 0 }
    )
    return { ...totals, gamesPlayed: entries.length }
  }
  const s = statsStore.value.byGame[selectedStatsGame.value]
  return s
    ? { wins: s.wins, losses: s.losses, draws: s.draws, bestScore: s.bestScore, gamesPlayed: 1 }
    : { wins: 0, losses: 0, draws: 0, bestScore: 0, gamesPlayed: 0 }
})

const filteredRecent = computed(() => {
  const list = statsStore.value.recent
  if (selectedStatsGame.value === 'all') return list.slice(0, 20)
  return list.filter((item) => item.game === selectedStatsGame.value).slice(0, 20)
})

function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function outcomeLabel(o: MatchOutcome): string {
  return o === 'win' ? '胜' : o === 'loss' ? '负' : '平'
}

function addLog(msg: string, level: LogEntry['level'] = 'info'): void {
  const d = new Date()
  const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
  logs.value.push({ id: logId++, ts, msg, level })
  if (logs.value.length > 80) logs.value.splice(0, logs.value.length - 80)
  void nextTick(() => {
    const el = terminalLogRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function showToast(text: string, variant: ToastItem['variant'] = 'ok'): void {
  const id = toastId++
  toasts.value.push({ id, text, variant })
  window.setTimeout(() => {
    const target = toasts.value.find((t) => t.id === id)
    if (target) target.leaving = true
    window.setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id)
    }, 260)
  }, 3000)
}

function syncBodyFlags(): void {
  document.body.dataset.theme = currentTheme.value
  document.body.classList.toggle('stealth-mode', stealthMode.value)
  document.body.classList.toggle('solo-only-game', isSoloOnly.value)
}

function applyTheme(theme: ThemeKey): void {
  currentTheme.value = theme in THEME_BRAND ? theme : 'vscode'
  try {
    window.localStorage.setItem(THEME_KEY, currentTheme.value)
  } catch { /* ignore */ }
  syncBodyFlags()
  try {
    activeInstance?.onThemeChange?.(currentTheme.value)
  } catch { /* ignore */ }
}

function toggleStealth(force?: boolean): void {
  stealthMode.value = typeof force === 'boolean' ? force : !stealthMode.value
  syncBodyFlags()
}

function setExtraButton(label: string | null, handler?: () => void): void {
  extraBtnLabel.value = label
  extraBtnHandler = label && handler ? handler : null
}

function triggerExtraButton(): void {
  extraBtnHandler?.()
}

function reportResult(outcome: MatchOutcome, score = 0): void {
  const meta = currentMeta.value
  statsStore.value = recordLocalMatch(meta.key, meta.short, outcome, score)
  const label = outcome === 'win' ? '胜利' : outcome === 'loss' ? '失利' : '平局'
  const scorePart = score > 0 ? `（得分 ${score}）` : ''
  showToast(`已记录：${meta.short} ${label}${scorePart}`, outcome === 'loss' ? 'info' : 'ok')
  addLog(`stats.save -> ${meta.key} ${outcome}${scorePart}`, 'ok')
}

function handleClearStats(): void {
  statsStore.value = clearLocalStats()
  showToast('已清空本地战绩记录', 'warn')
  addLog('stats.clear -> 本地战绩已清空', 'warn')
}

function saveNickname(): void {
  const clean = nickname.value.trim().slice(0, 16)
  nickname.value = clean || `dev_${Math.floor(100 + Math.random() * 900)}`
  try {
    window.localStorage.setItem(NICK_KEY, nickname.value)
  } catch { /* ignore */ }
  addLog(`profile.nick -> ${nickname.value}`, 'info')
}

async function mountGame(gameKey: string): Promise<void> {
  const seq = ++mountSeq
  if (activeInstance?.destroy) {
    try {
      activeInstance.destroy()
    } catch { /* ignore */ }
    activeInstance = null
  }

  const meta = GAMES_BY_KEY[gameKey]
  if (!meta) return
  currentGameKey.value = gameKey

  if (meta.soloOnly) {
    currentMode.value = 'solo'
  } else if (currentMode.value === 'solo') {
    currentMode.value = 'ai'
  }
  syncBodyFlags()
  setExtraButton(null)

  const stage = stageRef.value
  if (!stage) return
  stage.innerHTML = `<div class="lobby-empty" style="padding:36px;">正在按需加载 ${meta.title}...</div>`

  try {
    await loadGameScript(gameKey)
    if (seq !== mountSeq) return

    const initData = generateGameInitData(gameKey)
    stage.innerHTML = ''
    const factory = window.Games?.[meta.factoryName]
    if (typeof factory !== 'function') {
      throw new Error(`游戏工厂函数缺失: ${meta.factoryName}`)
    }

    const ctx = {
      container: stage,
      mode: currentMode.value,
      role: 'host',
      myRole: 'host',
      myName: nickname.value,
      seat: 0,
      hostName: nickname.value,
      guestName: 'Player 2',
      guest2Name: null,
      guest3Name: null,
      players: [],
      roomCode: null,
      opponentJoined: true,
      initData,
      setStatus: (text: string) => { statusBanner.value = text },
      setExtraButton,
      log: (text: string, level = 'info') => {
        const normalized: LogEntry['level'] =
          level === 'ok' || level === 'warn' || level === 'err' ? level : 'info'
        addLog(text, normalized)
      },
      sendAction: async () => false,
      reportResult,
      isStealth: () => stealthMode.value
    }

    activeInstance = factory(ctx) as LegacyGameInstance
    syncBodyFlags()
    addLog(`module.load -> ${meta.script} (${meta.title}) [${currentMode.value}]`, 'ok')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (stageRef.value) {
      stageRef.value.innerHTML = `<div class="lobby-empty" style="padding:36px;color:#f87171;">加载失败: ${message}</div>`
    }
    addLog(`module.error -> ${gameKey}: ${message}`, 'err')
  }
}

function selectGame(gameKey: string): void {
  if (gameKey === currentGameKey.value && !stealthMode.value) return
  stealthMode.value = false
  void mountGame(gameKey)
}

function selectMode(mode: 'ai' | 'local'): void {
  if (isSoloOnly.value) return
  currentMode.value = mode
  void mountGame(currentGameKey.value)
}

function handleUndo(): void {
  try {
    activeInstance?.undo?.()
  } catch { /* ignore */ }
}

function handleRestart(): void {
  void mountGame(currentGameKey.value)
}

function onTabsWheel(e: WheelEvent): void {
  const el = editorTabsRef.value
  if (el && Math.abs(e.deltaY) > 0) {
    e.preventDefault()
    el.scrollLeft += e.deltaY
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape') {
    e.preventDefault()
    toggleStealth()
    return
  }
  if (e.code === 'Tab') {
    const tag = document.activeElement?.tagName
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      e.preventDefault()
    }
  }
}

function onThemeSelect(e: Event): void {
  applyTheme((e.target as HTMLSelectElement).value as ThemeKey)
}

onMounted(() => {
  syncBodyFlags()
  window.addEventListener('keydown', onKeydown)
  addLog('arcade.boot -> 本地静态模式已就绪（共 19 款游戏）', 'ok')
  void mountGame('gomoku')
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (activeInstance?.destroy) {
    try {
      activeInstance.destroy()
    } catch { /* ignore */ }
    activeInstance = null
  }
})
</script>

<template>
  <div class="plugin-arcade-shell">
    <PluginWindowChrome
      plugin-id="cn.opsdeck.ide-arcade"
      window-id="main"
      title="云舵 · 摸鱼游戏中心"
      subtitle="19 款本地经典游戏 · Esc 一键伪装"
      icon="grid"
    />

    <div class="arcade-root">
      <div class="vscode-app">
        <!-- 顶部 IDE / 设计稿伪装栏 -->
        <header class="titlebar">
          <div class="titlebar-left only-vscode">
            <span class="vscode-icon">❖</span>
            <nav class="menu-bar">
              <span>File</span><span>Edit</span><span>Selection</span><span>View</span>
              <span>Go</span><span>Run</span><span>Terminal</span><span>Help</span>
            </nav>
          </div>

          <div class="titlebar-left only-idea">
            <span class="ij-badge">IJ</span>
            <span class="ij-widget">backend-core ▾</span>
            <span class="ij-widget">⎇ main ▾</span>
          </div>

          <div class="titlebar-left only-design">
            <span class="figma-logo" title="Figma">◈</span>
            <div class="figma-tools">
              <span class="fig-tool active" title="Move (V)">↖</span>
              <span class="fig-tool" title="Frame (F)">#</span>
              <span class="fig-tool" title="Rectangle (R)">□</span>
              <span class="fig-tool" title="Pen (P)">✒</span>
              <span class="fig-tool" title="Text (T)">T</span>
              <span class="fig-tool" title="Hand (H)">✋</span>
              <span class="fig-tool" title="Comment (C)">💬</span>
            </div>
          </div>

          <div class="titlebar-left only-jsdesign">
            <span class="jsd-logo" title="即时设计">即</span>
            <div class="jsd-tools">
              <span class="jsd-tool active" title="选择 (V)">↖</span>
              <span class="jsd-tool" title="画板 (A)">❏</span>
              <span class="jsd-tool" title="矩形 (R)">□</span>
              <span class="jsd-tool" title="钢笔 (P)">✒</span>
              <span class="jsd-tool" title="文本 (T)">T</span>
              <span class="jsd-tool" title="资源库">❖</span>
            </div>
          </div>

          <div class="titlebar-center">
            <div class="command-search" title="按 Esc 一键切换纯工作内容伪装" @click="toggleStealth()">
              <span class="only-vscode">⌕</span>
              <span>{{ titlebarFileText }}</span>
            </div>
          </div>

          <div class="titlebar-right">
            <div class="ij-run-group only-idea">
              <span class="ij-config-pill">SpringBootApp ▾</span>
              <span class="ij-run-btn" title="Run">▶</span>
              <span class="ij-debug-btn" title="Debug">🐞</span>
              <span class="ij-tool-icon" title="Build Project">🔨</span>
            </div>
            <div class="figma-right-group only-design">
              <span class="figma-avatar">D</span>
              <span class="figma-share-btn">Share</span>
              <span class="figma-zoom">100% ▾</span>
            </div>
            <div class="jsd-right-group only-jsdesign">
              <span class="jsd-avatar">设</span>
              <span class="jsd-share-btn">分享协作</span>
              <span class="jsd-play-btn" title="演示原型">▶</span>
              <span class="jsd-zoom">100% ▾</span>
            </div>
            <select
              id="theme-select"
              class="theme-select"
              :value="currentTheme"
              title="切换工作台伪装风格"
              @change="onThemeSelect"
            >
              <option value="vscode">Theme: VS Code</option>
              <option value="idea">Theme: IntelliJ IDEA</option>
              <option value="design">Theme: Figma</option>
              <option value="jsdesign">Theme: 即时设计</option>
            </select>
            <button type="button" id="btn-stealth-toggle" class="win-pill" @click="toggleStealth()">
              Esc: 伪装
            </button>
          </div>
        </header>

        <!-- 工作区主体 -->
        <div class="workbench">
          <aside class="activity-bar">
            <button
              type="button"
              class="act-item"
              :class="{ active: activeSide === 'explorer' }"
              title="游戏列表"
              @click="activeSide = 'explorer'"
            >
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 4h6l2 2h8v14H4z"/></svg>
            </button>
            <button
              type="button"
              class="act-item"
              :class="{ active: activeSide === 'stats' }"
              title="本地战绩与最高分"
              @click="activeSide = 'stats'"
            >
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3"/></svg>
            </button>
            <button
              type="button"
              class="act-item"
              :class="{ active: activeSide === 'info' }"
              title="说明与快捷键"
              @click="activeSide = 'info'"
            >
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>
            </button>
          </aside>

          <aside class="sidebar">
            <div class="sidebar-header">{{ sidebarTitle }}</div>

            <!-- 视图 1：19 款游戏 + 本地模式 -->
            <div class="side-view" :class="{ active: activeSide === 'explorer' }">
              <div class="tree-section game-only-section">
                <div class="tree-section-title">{{ brand.treeLabel }}</div>
                <ul class="file-tree" id="game-file-tree">
                  <li
                    v-for="g in GAMES_MANIFEST"
                    :key="g.key"
                    :class="{ active: currentGameKey === g.key }"
                    :data-game="g.key"
                    @click="selectGame(g.key)"
                  >
                    <span class="file-icon">{{ brand.icon }}</span>
                    <span class="file-name">{{ brand.files[g.key] }}</span>
                    <span class="file-cn">{{ g.standaloneWindow ? '3D ' : '' }}{{ g.short }}</span>
                  </li>
                </ul>
              </div>

              <!-- 伪装模式专用文件树 -->
              <div class="tree-section stealth-only-section hidden" id="stealth-tree-section">
                <div class="tree-section-title">{{ brand.stealthTreeLabel }}</div>
                <ul class="file-tree">
                  <li
                    v-for="(file, idx) in brand.stealthFiles"
                    :key="file"
                    :class="{ active: idx === 0 }"
                  >
                    <span class="file-icon">{{ brand.icon }}</span>
                    <span class="file-name">{{ file }}</span>
                  </li>
                </ul>
              </div>

              <div class="tree-section game-only-section" id="mode-sidebar-section">
                <div class="tree-section-title">{{ brand.modeLabel }}</div>
                <div class="mode-box">
                  <button
                    type="button"
                    class="mode-btn"
                    :class="{ active: currentMode === 'ai' }"
                    @click="selectMode('ai')"
                  >
                    🤖 单机打 AI
                  </button>
                  <button
                    type="button"
                    class="mode-btn"
                    :class="{ active: currentMode === 'local' }"
                    @click="selectMode('local')"
                  >
                    👥 本地双人同屏
                  </button>
                </div>
              </div>

              <div class="tree-section game-only-section">
                <div class="tree-section-title">▾ PROFILE (本地档案)</div>
                <div class="room-panel">
                  <div class="nick-row">
                    <span class="nick-label">{{ brand.nickLabel }}</span>
                    <input
                      v-model="nickname"
                      type="text"
                      class="ide-input nick-input"
                      maxlength="16"
                      placeholder="输入花名"
                      @change="saveNickname"
                    />
                  </div>
                  <div class="room-status">离线本地模式 · 数据保存在宿主插件存储</div>
                </div>
              </div>
            </div>

            <!-- 视图 2：本地战绩与最高分 -->
            <div class="side-view" :class="{ active: activeSide === 'stats' }">
              <div class="lb-panel">
                <div class="lb-controls">
                  <select v-model="selectedStatsGame" class="ide-input">
                    <option value="all">全部游戏</option>
                    <option v-for="g in GAMES_MANIFEST" :key="g.key" :value="g.key">
                      {{ g.short }} ({{ g.title }})
                    </option>
                  </select>
                  <button type="button" class="ide-btn" @click="handleClearStats">清空</button>
                </div>

                <div class="lb-section-title">战绩汇总（本地持久化）</div>
                <div class="my-stats-box">
                  <div class="stats-row"><span>胜 / 平 / 负</span><strong>{{ filteredStatsSummary.wins }} / {{ filteredStatsSummary.draws }} / {{ filteredStatsSummary.losses }}</strong></div>
                  <div class="stats-row"><span>最高得分</span><strong>{{ filteredStatsSummary.bestScore }}</strong></div>
                  <div class="stats-row"><span>已游玩款数</span><strong>{{ filteredStatsSummary.gamesPlayed }}</strong></div>
                </div>

                <div class="lb-section-title" style="margin-top:12px;">最近对局记录</div>
                <div class="lb-list">
                  <div v-if="!filteredRecent.length" class="lobby-empty">暂无记录，游玩或下方手动记一局</div>
                  <div v-for="item in filteredRecent" :key="item.id" class="stats-row">
                    <span>
                      <strong>{{ item.title }}</strong>
                      <small style="opacity:.65;margin-left:6px;">{{ formatTime(item.playedAt) }}</small>
                    </span>
                    <span class="stats-badge" :class="`stats-${item.outcome}`">
                      {{ outcomeLabel(item.outcome) }}{{ item.score > 0 ? ` · ${item.score}` : '' }}
                    </span>
                  </div>
                </div>

                <div class="lb-quick-report">
                  <div class="lb-section-title">快速记录当前游戏：{{ currentMeta.short }}</div>
                  <div class="lb-report-btns">
                    <button type="button" class="ide-btn ide-btn-primary" @click="reportResult('win', 0)">记一胜</button>
                    <button type="button" class="ide-btn" @click="reportResult('draw', 0)">记平局</button>
                    <button type="button" class="ide-btn" @click="reportResult('loss', 0)">记一负</button>
                  </div>
                </div>
              </div>
            </div>

            <!-- 视图 3：插件说明 -->
            <div class="side-view" :class="{ active: activeSide === 'info' }">
              <div class="guide-doc">
                <h4>// 云舵纯静态插件 (v2)</h4>
                <p>内置 <strong>19 款</strong>经典休闲与棋牌游戏，全部本地运行，不依赖外部服务器、不发起联网请求。</p>
                <h4>// CS 枪击 (3A)</h4>
                <p>受插件安全策略（禁止 iframe）限制，选中 <code>cs_shooter</code> 后通过启动器打开独立 <strong>CS 3D 窗口</strong>，内置画质、静音、全屏与重载控制栏。</p>
                <h4>// 数据与快捷键</h4>
                <p>最高分、玩法偏好、伪装主题与战绩自动通过 <code>opsdeckPlugin.storage</code> 持久化。</p>
                <p>按 <code>Esc</code> 一键切换当前皮肤对应的纯工作画面（TypeScript / Java Spring / Figma 设计规范画板）。</p>
                <p>提示：原版 WebSocket 联机大厅与在线排行榜需独立后端，当前纯静态插件版仅提供单机 AI 与本地双人同屏。</p>
              </div>
            </div>
          </aside>

          <!-- 主编辑区 + 底部终端 -->
          <div class="editor-column">
            <div ref="editorTabsRef" class="editor-tabs" id="editor-tabs" @wheel="onTabsWheel">
              <div
                v-for="g in GAMES_MANIFEST"
                :key="g.key"
                class="editor-tab game-tab"
                :class="{ active: currentGameKey === g.key }"
                :data-game="g.key"
                @click="selectGame(g.key)"
              >
                <span class="file-icon">{{ brand.icon }}</span>
                <span class="tab-name">{{ brand.files[g.key] }}</span>
              </div>
              <div class="editor-tab stealth-tab active hidden" id="stealth-active-tab">
                <span class="file-icon">{{ brand.icon }}</span>
                <span>{{ brand.stealthTab }}</span>
              </div>
              <div class="tab-spacer"></div>
              <div class="tab-mode-badge" id="tab-mode-badge">{{ modeBadgeText }}</div>
            </div>

            <!-- 游戏舞台 -->
            <main v-show="!stealthMode" class="editor-surface" id="game-editor-view">
              <div class="breadcrumbs-bar">
                <span>{{ crumbText }}</span>
                <div class="game-toolbar">
                  <span class="status-banner">{{ statusBanner }}</span>
                  <button
                    v-if="extraBtnLabel"
                    type="button"
                    class="ide-btn"
                    @click="triggerExtraButton"
                  >
                    {{ extraBtnLabel }}
                  </button>
                  <button
                    type="button"
                    class="ide-btn"
                    :disabled="Boolean(currentMeta.standaloneWindow)"
                    @click="handleUndo"
                  >
                    ↩ 悔棋
                  </button>
                  <button type="button" class="ide-btn ide-btn-primary" @click="handleRestart">
                    ↺ 重开本局
                  </button>
                </div>
              </div>
              <div ref="stageRef" class="stage-container" id="stage-container"></div>
            </main>

            <!-- Esc 伪装工作视图 -->
            <main v-show="stealthMode" class="stealth-code-view" id="stealth-code-view">
              <div class="breadcrumbs-bar">
                <span>{{ brand.stealthCrumb }}</span>
              </div>
              <pre v-show="!isDesignTheme" class="pure-code-block">{{ stealthCode }}</pre>
              <div v-show="isDesignTheme" class="figma-stealth-canvas">
                <div class="fig-canvas-row">
                  <div class="fig-artboard fig-mobile-frame">
                    <div class="fig-artboard-label">
                      {{ currentTheme === 'jsdesign' ? '❏ 移动端 / 首页工作台 — 375 × 812' : '# iOS / Home Dashboard — 375 × 812' }}
                    </div>
                    <div class="mock-phone">
                      <div class="mock-statusbar"><span>9:41</span><span>5G · 100%</span></div>
                      <div class="mock-app-header">
                        <div>
                          <div class="mock-sub">Good Afternoon</div>
                          <div class="mock-h2">Workspace Overview</div>
                        </div>
                        <span class="mock-avatar">UI</span>
                      </div>
                      <div class="mock-hero-card">
                        <div class="mock-hero-label">Monthly Active Revenue</div>
                        <div class="mock-hero-num">¥ 128,450.00</div>
                        <div class="mock-hero-badge">▲ +18.4% vs last month</div>
                      </div>
                      <div class="mock-quick-grid">
                        <div class="mock-q-item"><span class="mock-q-dot" style="background:#e5f3ff;color:#0d99ff;">⚡</span><small>Analytics</small></div>
                        <div class="mock-q-item"><span class="mock-q-dot" style="background:#e8ffea;color:#00b42a;">◈</span><small>Assets</small></div>
                        <div class="mock-q-item"><span class="mock-q-dot" style="background:#fff7e8;color:#ff7d00;">★</span><small>Campaign</small></div>
                        <div class="mock-q-item"><span class="mock-q-dot" style="background:#f5e8ff;color:#722ed1;">❖</span><small>Members</small></div>
                      </div>
                      <div class="mock-list-title">Recent Deliverables</div>
                      <div class="mock-list-item"><span>Checkout Flow v3.2</span><span class="mock-pill green">Approved</span></div>
                      <div class="mock-list-item"><span>Onboarding Cards</span><span class="mock-pill blue">In Review</span></div>
                      <div class="mock-list-item"><span>Dark Mode Tokens</span><span class="mock-pill gray">Draft</span></div>
                    </div>
                  </div>
                  <div class="fig-artboard fig-web-frame">
                    <div class="fig-artboard-label"># Web / Analytics SaaS — 1280 × 800</div>
                    <div class="mock-web">
                      <div class="mock-kpi-row">
                        <div class="mock-kpi"><span>Daily Active Users</span><strong>48,290</strong><em class="up">+14.2%</em></div>
                        <div class="mock-kpi"><span>Conversion Rate</span><strong>6.84%</strong><em class="up">+1.1%</em></div>
                        <div class="mock-kpi"><span>Avg. Session</span><strong>4m 32s</strong><em class="flat">0.0%</em></div>
                      </div>
                      <div class="mock-chart-box">
                        <div class="mock-chart-head">
                          <strong>Traffic &amp; Funnel Trend (Q4)</strong>
                          <span>Last 30 Days ▾</span>
                        </div>
                        <svg viewBox="0 0 420 120" width="100%" height="120" class="mock-svg-chart">
                          <defs>
                            <linearGradient id="figAreaGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stop-color="#0d99ff" stop-opacity="0.28"/>
                              <stop offset="100%" stop-color="#0d99ff" stop-opacity="0"/>
                            </linearGradient>
                          </defs>
                          <line x1="0" y1="30" x2="420" y2="30" stroke="#eee" stroke-dasharray="3"/>
                          <line x1="0" y1="65" x2="420" y2="65" stroke="#eee" stroke-dasharray="3"/>
                          <line x1="0" y1="100" x2="420" y2="100" stroke="#eee"/>
                          <path d="M0,96 L60,82 L120,88 L180,58 L240,64 L300,36 L360,42 L420,18 L420,110 L0,110 Z" fill="url(#figAreaGrad)"/>
                          <polyline fill="none" stroke="#0d99ff" stroke-width="2.5" points="0,96 60,82 120,88 180,58 240,64 300,36 360,42 420,18"/>
                          <circle cx="180" cy="58" r="3.5" fill="#0d99ff"/>
                          <circle cx="300" cy="36" r="3.5" fill="#0d99ff"/>
                          <circle cx="420" cy="18" r="4" fill="#0d99ff" stroke="#fff" stroke-width="1.5"/>
                        </svg>
                      </div>
                      <div class="fig-spec-card">
                        <h4>Design System · Color Tokens &amp; Components</h4>
                        <div class="fig-swatches">
                          <div class="fig-swatch"><span style="background:#0d99ff;"></span><small>Primary #0D99FF</small></div>
                          <div class="fig-swatch"><span style="background:#14ae5c;"></span><small>Success #14AE5C</small></div>
                          <div class="fig-swatch"><span style="background:#ffcd29;"></span><small>Warn #FFCD29</small></div>
                          <div class="fig-swatch"><span style="background:#f24822;"></span><small>Danger #F24822</small></div>
                          <div class="fig-swatch"><span style="background:#1e1e1e;"></span><small>Ink #1E1E1E</small></div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </main>

            <!-- 底部终端 -->
            <section class="terminal-panel">
              <div class="terminal-tabs">
                <span class="term-tab active">{{ brand.term1 }}</span>
                <span class="term-tab">{{ brand.term2 }}</span>
                <span class="term-tab only-idea">SERVICES</span>
                <span class="term-right" id="term-conn-info">local · 19 games ready</span>
              </div>
              <div ref="terminalLogRef" class="terminal-body" id="terminal-log">
                <div v-for="entry in logs" :key="entry.id" :class="`log-${entry.level}`">
                  [{{ entry.ts }}] {{ entry.msg }}
                </div>
              </div>
              <div class="terminal-body hidden" id="stealth-terminal-log">
                <div v-for="line in brand.stealthLogs" :key="line" class="log-ok">{{ line }}</div>
              </div>
            </section>
          </div>

          <!-- Figma / 即时设计右侧属性面板 -->
          <aside class="design-inspector" aria-label="Design Properties">
            <div class="insp-tabs">
              <span class="active">Design</span>
              <span>Prototype</span>
              <span>Inspect</span>
            </div>
            <div class="insp-sec">
              <div class="insp-title">Frame</div>
              <div class="insp-grid-2">
                <div class="insp-field"><span>X</span><strong>120</strong></div>
                <div class="insp-field"><span>Y</span><strong>84</strong></div>
                <div class="insp-field"><span>W</span><strong>1240</strong></div>
                <div class="insp-field"><span>H</span><strong>780</strong></div>
              </div>
            </div>
            <div class="insp-sec">
              <div class="insp-title">Auto Layout</div>
              <div class="insp-row"><span>Direction</span><strong>Vertical ↓</strong></div>
              <div class="insp-row"><span>Gap</span><strong>16 px</strong></div>
              <div class="insp-row"><span>Padding</span><strong>24 px</strong></div>
            </div>
            <div class="insp-sec">
              <div class="insp-title">Fill</div>
              <div class="insp-color-row"><i style="background:#ffffff;border:1px solid #ccc;"></i><span>FFFFFF</span><small>100%</small></div>
            </div>
          </aside>
        </div>

        <!-- 底部状态栏 -->
        <footer class="statusbar" id="statusbar">
          <div class="status-left">
            <span>⎇ main*</span>
            <span>{{ stealthMode ? brand.stealthTab : (brand.files[currentGameKey] || currentMeta.themeFiles.vscode) }}</span>
            <span id="status-room-badge">{{ currentMeta.standaloneWindow ? 'Local 3D Window' : currentMode === 'local' ? 'Local 2P' : currentMode === 'solo' ? 'Solo' : 'Local AI' }}</span>
          </div>
          <div class="status-right">
            <span>Local v2</span>
            <span>UTF-8</span>
            <span>{{ brand.lang }}</span>
            <span class="only-idea">512 / 2048M</span>
            <span class="status-clickable" id="status-stealth-btn" @click="toggleStealth()">Clean View (Esc)</span>
          </div>
        </footer>
      </div>

      <div class="arcade-toast-root" aria-live="polite">
        <div
          v-for="t in toasts"
          :key="t.id"
          class="arcade-toast"
          :class="[`toast-${t.variant}`, { 'toast-out': t.leaving }]"
        >
          {{ t.text }}
        </div>
      </div>
    </div>
  </div>
</template>
