<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import IdeIcons from './IdeIcons.vue'
import StealthCodeView from './StealthCodeView.vue'
import ChatOverlay from './ChatOverlay.vue'
import AudioControlPopover from './AudioControlPopover.vue'
import PackGameView from './PackGameView.vue'
import HomeView from './HomeView.vue'
import EconomyCenter from './EconomyCenter.vue'
import EconomyUndoConfirm from './EconomyUndoConfirm.vue'
import CloudGateOverlay from './CloudGateOverlay.vue'
import CloudConflictModal from './CloudConflictModal.vue'
import CloudSyncPill from './CloudSyncPill.vue'
import LeaderboardPanel from './LeaderboardPanel.vue'
import {
  bootCloudSync,
  classifyCloudError,
  cloudCheckIn,
  cloudCoopStage,
  cloudDecideLoan,
  cloudExtendLoan,
  cloudForgiveLoan,
  cloudMatchSettle,
  cloudMatchStart,
  cloudRedeemHelper,
  cloudRepayLoan,
  cloudRequestLoan,
  cloudState,
  cloudUndo,
  disposeCloudSync,
  refreshCloudDirectory,
  refreshCloudLeaderboard,
  refreshCloudLoans,
  refreshDdzCloudLeaderboard,
  registerSlotHydrateListener,
  type CloudBootstrapPayload
} from './cloudSync'
import { type EconomyTab, type LoanDecisionDraft } from './economyPresentation'
import { OFFLINE_PACKS, PACK_ID_BY_GAME_KEY, type OfflinePackId } from './packConfigs'
import {
  buildDdzEconomySnapshot,
  buildDdzLeaderboard,
  DDZ_DIFFICULTY_OPTIONS,
  DDZ_MODE_OPTIONS,
  getDdzDifficultyLabel,
  getDdzModeLabel,
  isDdzDifficulty,
  isDdzMode,
  loadDdzPrefs,
  saveDdzPrefs,
  type DdzControlState,
  type DdzDifficulty,
  type DdzInitPayload,
  type DdzLanIncomingItem,
  type DdzMode,
  type DdzOnlineConfig
} from './ddzBridge'
import {
  buildTankInitData,
  isTankPackMessage,
  loadTankPrefs,
  parseTankInitData,
  saveTankPrefs,
  tankInputMask,
  tankSeatCount,
  type TankPrefs
} from './tankBridge'
import {
  BOSS_STEALTH_ACTION_TYPE,
  BossStealthTracker,
  MAX_CONTROL_SEQ
} from './bossStealth'
import {
  FIGMA_DESIGN_MAP,
  FIGMA_LAYERS,
  FIGMA_PAGES,
  IDEA_FILES,
  IDEA_RUN_LOGS,
  IDEA_TREE,
  JSDESIGN_DESIGN_MAP,
  JSDESIGN_LAYERS,
  JSDESIGN_PAGES,
  VSCODE_FILES,
  VSCODE_TERM_LOGS,
  VSCODE_TREE,
  type StealthCodeFile,
  type StealthDesignLayer,
  type StealthLogLine,
  type StealthTreeNode
} from './stealthData'
import {
  CHAT_ACTION_TYPE,
  ChatGuard,
  DANMAKU_DURATION_MS,
  generateChatMsgId,
  loadCustomPhrasesFromStorage,
  MAX_CUSTOM_PHRASE_CHARS,
  MAX_CUSTOM_PHRASES,
  MAX_DANMAKU_ITEMS,
  MAX_HISTORY_MESSAGES,
  parseIncomingChatPayload,
  pickAiReply,
  sanitizeChatText,
  saveCustomPhrasesToStorage,
  type ChatKind,
  type ChatMessage,
  type ChatPayload
} from './chatEngine'
import {
  LOUNGE_GAME_KEY,
  LOUNGE_GAME_TITLE,
  LOUNGE_MAX_PLAYERS,
  TAUNTS_BY_ID,
  type TauntCategoryKey
} from './chatPresets'
import {
  GAMES_BY_KEY,
  GAMES_MANIFEST,
  getOnlineGroupLabel,
  getPlayerRangeLabel,
  isOnlineSupported,
  type MatchOutcome,
  type ThemeKey
} from './games'
import { generateGameInitData, loadGameScript, unloadOtherGames, type LegacyGameInstance } from './gameLoader'
import {
  inviteStatusLabel,
  isLanSupported,
  OnlineLanClient,
  parseHostPort,
  type EconomyLedgerSnapshot,
  type InviteStatus,
  type LoanRecord,
  type LoanRepayMode,
  type MatchRecordSummary,
  type OutgoingInvite,
  type PeerInfo,
  type PendingJoin,
  type PresenceStatus,
  type RoomSnapshot
} from './onlineClient'
import { sha256Hex, isNicknameCompliant, validateNickname } from './nicknameGuard'
import {
  HELPER_COSTS,
  applyLoanBalanceDelta,
  canCheckInToday,
  consumeHelperRoundPassIfNeeded,
  createEmptyEconomyState,
  getHelperStatus,
  grantCoopStageBeans,
  hasHelperFeature,
  hydrateEconomyFromCloud,
  loadEconomyState,
  performDailyCheckIn,
  purchaseBoardUndo,
  redeemHelper,
  recordCoopMatch,
  saveEconomyState,
  settleMatchBeans,
  type EconomyState,
  type HelperFeature,
  type RedeemPlan
} from './economy'
import {
  BLUR_AWAY_DELAY_MS,
  IDLE_AWAY_DELAY_MS,
  MANUAL_PRESENCE_OPTIONS,
  MAX_STATUS_NOTE_CHARS,
  PRESENCE_BY_KEY,
  encodePresenceGameKey,
  decodePresenceGameKey,
  loadPresencePrefs,
  resolvePeerPresence,
  sanitizeStatusNote,
  savePresencePrefs,
  type ManualActivity,
  type PresenceTag,
  type ResolvedPeerPresence
} from './presence'
import { gameAudio, initAudioManager } from './audioManager'
import { disposeAudio, playChatPopSound, playInviteAcceptedSound, playTauntSound, unlockAudio } from './sound'
import {
  clearLocalStats,
  loadLocalStats,
  recordLocalMatch,
  type LocalStatsStore
} from './storageBridge'
import { THEME_BRAND } from './themes'

const THEME_KEY = 'ide_arcade_theme_v1'
const NICK_KEY = 'ide_arcade_nickname_v1'
const MUTED_KEY = 'ide_arcade_muted_v1'
const LAST_GAME_KEY = 'ide_arcade_last_game_v1'
const CHAT_CUSTOM_KEY = 'ide_arcade_chat_custom_v1'
const CHAT_PREFS_KEY = 'ide_arcade_chat_prefs_v1'
const LOUNGE_QUICK_GAMES = ['gomoku', 'doudizhu', 'mahjong', 'bomberman', 'drawguess'] as const

type GameMode = 'ai' | 'local' | 'solo' | 'online'
type SideTab = 'explorer' | 'online' | 'stats' | 'info'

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

function readInitialMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_KEY) === '1'
  } catch {
    return false
  }
}

function readInitialLastGameKey(): string | null {
  try {
    const raw = window.localStorage.getItem(LAST_GAME_KEY)
    if (raw && raw in GAMES_BY_KEY) return raw
  } catch { /* ignore */ }
  return null
}

function readInitialChatPrefs(): { danmaku: boolean; logStyle: boolean } {
  try {
    const raw = window.localStorage.getItem(CHAT_PREFS_KEY)
    if (!raw) return { danmaku: true, logStyle: false }
    const parsed = JSON.parse(raw) as Partial<{ danmaku: boolean; logStyle: boolean }>
    return {
      danmaku: parsed.danmaku !== false,
      logStyle: Boolean(parsed.logStyle)
    }
  } catch {
    return { danmaku: true, logStyle: false }
  }
}

const onlineClient = new OnlineLanClient()
const bossTracker = new BossStealthTracker()

const currentTheme = ref<ThemeKey>(readInitialTheme())
const activeView = ref<'home' | 'game'>('home')
const lastPlayedGameKey = ref<string | null>(readInitialLastGameKey())
const currentGameKey = ref<string>(lastPlayedGameKey.value || 'gomoku')
const onlineCreateGameKey = ref<string>(
  GAMES_MANIFEST.find((g) => isOnlineSupported(g.key))?.key || 'gomoku'
)
const currentMode = ref<GameMode>('ai')
const personalStealth = ref(false)
const confirmedHostBossPaused = ref(false)
const optimisticBossPause = ref<boolean | null>(null)
const hostBossPaused = computed(() =>
  optimisticBossPause.value !== null ? optimisticBossPause.value : confirmedHostBossPaused.value
)
const guestDismissedHostStealth = ref(false)
const mountedGameSupportsPause = ref(false)
const stealthMode = computed(() =>
  personalStealth.value || (hostBossPaused.value && !guestDismissedHostStealth.value)
)
const activeSide = ref<SideTab>('explorer')

// 伪装模式多文件、树形展开与设计稿图层状态
function collectDefaultExpandedIds(nodes: StealthTreeNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.defaultExpanded) out.add(node.id)
    if (node.children?.length) collectDefaultExpandedIds(node.children, out)
  }
}
function collectAllBranchIds(nodes: StealthTreeNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.children?.length) {
      out.add(node.id)
      collectAllBranchIds(node.children, out)
    }
  }
}
function createInitialExpandedIds(): Set<string> {
  const out = new Set<string>()
  collectDefaultExpandedIds(IDEA_TREE, out)
  collectDefaultExpandedIds(VSCODE_TREE, out)
  collectDefaultExpandedIds(FIGMA_LAYERS, out)
  collectDefaultExpandedIds(JSDESIGN_LAYERS, out)
  return out
}

const expandedTreeIds = ref<Set<string>>(createInitialExpandedIds())
const activeIdeaFileId = ref<string>('VendorUserController')
const activeIdeaNodeId = ref<string>('cls-vendor-user')
const openIdeaTabs = ref<string[]>(['SysOssServiceImpl', 'VendorUserController'])
const activeVscodeFileId = ref<string>('RateLimiterService.ts')
const activeVscodeNodeId = ref<string>('ts-rate-limiter')
const openVscodeTabs = ref<string[]>(['RateLimiterService.ts', 'AuthMiddleware.ts', 'RedisPoolClient.ts'])
const activeFigmaPage = ref<string>(FIGMA_PAGES[3] || FIGMA_PAGES[0])
const activeFigmaLayerId = ref<string>('ios-home')
const activeJsDesignPage = ref<string>(JSDESIGN_PAGES[3] || JSDESIGN_PAGES[0])
const activeJsDesignLayerId = ref<string>('cn-mobile-home')
const nickname = ref<string>(readInitialNick())
const initialNickCheck = validateNickname(nickname.value)
const forceRenameOpen = ref<boolean>(!initialNickCheck.ok)
const renameDraft = ref<string>('')
const renameError = ref<string>(initialNickCheck.ok ? '' : (initialNickCheck.reason || '请设置合规的中文花名'))
const renameBusy = ref<boolean>(false)
const backendNickInvalidReason = ref<string>('')

const LOAN_APPLIED_KEY = 'ide_arcade_loan_applied_v1'
interface LoanAppliedMap {
  disbursed: Record<string, true>
  repaid: Record<string, number>
}
function loadLoanAppliedMap(): LoanAppliedMap {
  if (economy.value.loanApplied) return { disbursed: { ...economy.value.loanApplied.disbursed }, repaid: { ...economy.value.loanApplied.repaid } }
  try {
    const raw = window.localStorage.getItem(LOAN_APPLIED_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LoanAppliedMap>
      return {
        disbursed: parsed.disbursed && typeof parsed.disbursed === 'object' ? parsed.disbursed : {},
        repaid: parsed.repaid && typeof parsed.repaid === 'object' ? parsed.repaid : {}
      }
    }
  } catch { /* ignore */ }
  return { disbursed: {}, repaid: {} }
}

const economy = ref<EconomyState>(loadEconomyState())
const economyModalOpen = ref<boolean>(false)
const economyTab = ref<EconomyTab>('overview')
const unlockFeatureModal = ref<HelperFeature | null>(null)
const paidUndoRequest = ref<{ mount: number; gameKey: string } | null>(null)
let approvedPaidUndoMount = -1

const loanLedger = ref<EconomyLedgerSnapshot>({ balance: economy.value.balance, loans: [], overdueCount: 0, hasOverdue: false })
const loanLedgerState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const loanRequestTarget = ref<PeerInfo | null>(null)
const loanAmountDraft = ref<number>(200)
const loanNoteDraft = ref<string>('')
const loanBusy = ref<boolean>(false)
const decideModeDraft = ref<Record<string, LoanRepayMode>>({})
const decideDaysDraft = ref<Record<string, number>>({})
const decideRoundsDraft = ref<Record<string, number>>({})
const decideRateDraft = ref<Record<string, 0 | 5 | 10>>({})
const repayAmountDraft = ref<Record<string, number>>({})

const beanBalance = computed(() => economy.value.balance)
const isInDebt = computed(() => economy.value.balance < 0)
const canCheckIn = computed(() => canCheckInToday(economy.value, nowTickMs.value))

function isLoanOverdue(loan: LoanRecord, now = Date.now()): boolean {
  if (loan.status !== 'active') return false
  if (loan.repayMode === 'days' && typeof loan.repayDueAt === 'number' && loan.repayDueAt > 0 && now > loan.repayDueAt) {
    return true
  }
  if (loan.repayMode === 'rounds' && typeof loan.repayRounds === 'number' && loan.repayRounds > 0 && (loan.roundsElapsed ?? 0) >= loan.repayRounds) {
    return true
  }
  return false
}

const isCloudMode = computed(() => cloudState.mode === 'cloud')
const isOfflineDegraded = computed(() => cloudState.mode === 'offline_degraded')
const effectiveSelfId = computed(() => (isCloudMode.value && cloudState.user ? cloudState.user.id : selfPeerId.value))
const activeMatchIds = new Map<string, string>()
const statsTab = ref<'leaderboard' | 'mine'>('mine')

const overdueBorrowedLoans = computed(() =>
  loanLedger.value.loans.filter((l) => l.borrowerPeerId === effectiveSelfId.value && isLoanOverdue(l, nowTickMs.value))
)
const hasOverdueLoan = computed(() =>
  isCloudMode.value ? (cloudState.cloudHasOverdueLoan || overdueBorrowedLoans.value.length > 0) : overdueBorrowedLoans.value.length > 0
)
const pendingIncomingLoans = computed(() =>
  loanLedger.value.loans.filter((l) => l.status === 'pending' && l.lenderPeerId === effectiveSelfId.value)
)
const displayLoans = computed(() =>
  [...loanLedger.value.loans].sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
)
const statusBanner = ref<string>('就绪')
const extraBtnLabel = ref<string | null>(null)
const logs = ref<LogEntry[]>([])
const toasts = ref<ToastItem[]>([])
const statsStore = ref<LocalStatsStore>(loadLocalStats())
const selectedStatsGame = ref<string>('all')

// 局域网联机状态
const lanSupported = ref<boolean>(isLanSupported())
const lanWsConnected = ref<boolean>(false)
const lanRunning = ref<boolean>(false)
const selfPeerId = ref<string>('')
const peers = ref<PeerInfo[]>([])
const room = ref<RoomSnapshot | null>(null)
const initialPresencePrefs = loadPresencePrefs()
const manualActivity = ref<ManualActivity>(initialPresencePrefs.manualActivity)
const statusNote = ref<string>(initialPresencePrefs.statusNote)
const statusNoteDraft = ref<string>(initialPresencePrefs.statusNote)
const statusPickerOpen = ref<boolean>(false)
const awayReason = ref<null | 'hidden' | 'blur' | 'idle'>(null)
const soloGameActive = ref<boolean>(false)
const muted = ref<boolean>(readInitialMuted())
const backgroundEnabled = ref<boolean>(true)
const firewallHint = ref<boolean>(false)
const probeAddress = ref<string>('')
const probing = ref<boolean>(false)
const refreshingPeers = ref<boolean>(false)
const roomBusy = ref<boolean>(false)
const spectateBusy = ref<boolean>(false)
const resumeBusyRoomId = ref<string | null>(null)
const recoverableMatches = ref<MatchRecordSummary[]>([])
const matchRecords = ref<MatchRecordSummary[]>([])
const recordsOpen = ref<boolean>(false)
const nowTickMs = ref<number>(Date.now())
const confirmLeaveRoom = ref<boolean>(false)
const pendingSwitchGameKey = ref<string | null>(null)
const pendingSwitchMode = ref<'ai' | 'local' | null>(null)
const pendingSwitchHome = ref<boolean>(false)
const packsSupported = ref<boolean>(Boolean(window.opsdeckPlugin?.packs))
const packFallbackFlags = ref<Partial<Record<OfflinePackId, boolean>>>({})
const packStatuses = ref<Partial<Record<OfflinePackId, PackStatus | null>>>({})
const packDrawerOpen = ref(false)
const terminalExpanded = ref(false)
const packViewRef = ref<InstanceType<typeof PackGameView> | null>(null)
const activePackStatus = computed(() => (activePackId.value ? (packStatuses.value[activePackId.value] ?? null) : null))
const activePackConfig = computed(() => (activePackId.value ? OFFLINE_PACKS[activePackId.value] : null))
const activePackToolbarFolded = computed(() => {
  const s = activePackStatus.value
  if (!activePackId.value || !s || !s.entryUrl) return false
  const installed = s.state === 'installed' || Boolean(s.installedVersion)
  const busy = s.state === 'downloading' || s.state === 'verifying' || s.state === 'extracting'
  return installed && !busy && s.state !== 'error' && !packDrawerOpen.value
})
const activePackHasUpdate = computed(() => {
  const s = activePackStatus.value
  return Boolean(s?.availableVersion && s.availableVersion !== s.installedVersion)
})
const activePackManageTitle = computed(() => {
  const s = activePackStatus.value
  if (!s) return '资源管理'
  const parts: string[] = ['资源管理']
  if (s.installedVersion) parts.push(`v${s.installedVersion}`)
  if (s.installedBytes > 0) parts.push(`${(s.installedBytes / (1024 * 1024)).toFixed(2)} MB`)
  if (s.availableVersion && s.availableVersion !== s.installedVersion) {
    parts.push(`可用更新 v${s.availableVersion}`)
  }
  return parts.join(' · ')
})
const isHomeView = computed(() => activeView.value === 'home' && !room.value)
const onlineSupportedGames = computed(() => GAMES_MANIFEST.filter((g) => isOnlineSupported(g.key)))
const terminalToggleable = computed(() => !stealthMode.value && (isHomeView.value || usePackView.value))
const terminalCollapsed = computed(() => terminalToggleable.value && !terminalExpanded.value)
const ddzPrefs = ref(loadDdzPrefs())
const ddzIframeReady = ref(false)
const ddzPackInstalled = computed(() => {
  const s = packStatuses.value.ddz
  return Boolean(s && (s.state === 'installed' || Boolean(s.installedVersion)))
})
const ddzModeLabel = computed(() => getDdzModeLabel(ddzPrefs.value.mode))
const ddzDifficultyLabel = computed(() => getDdzDifficultyLabel(ddzPrefs.value.difficulty))
let reconnectCountdownTimer: number | null = null
let pendingDdzLanIncoming: DdzLanIncomingItem[] = []
const ddzProcessedMatchKeys = new Set<string>()
const ddzRoundFeatures = new Set<HelperFeature>()
const ddzRoundFeatureKeys = new Map<HelperFeature, string>()
let ddzLocalMatchId = crypto.randomUUID()
let ddzMountIsOnline = false
let ddzMountInitData: unknown = null
let ddzMountRoomSnapshot: RoomSnapshot | null = null
const tankPrefs = ref<TankPrefs>(loadTankPrefs())
const tankIframeReady = ref(false)
let tankMountIsOnline = false
let tankMountInitData: unknown = null
let tankMountRoomSnapshot: RoomSnapshot | null = null
let pendingTankFrame: Record<string, unknown> | null = null
const pendingTankInputs = new Map<number, Record<string, unknown>>()
let tankAwaitingKeyframe = false
let tankSoloMatchId = crypto.randomUUID()
const tankProcessedStageKeys = new Set<string>()
const tankProcessedMatchKeys = new Set<string>()
const tankPackInstalled = computed(() => {
  const status = packStatuses.value.tank
  return Boolean(status && (status.state === 'installed' || status.installedVersion))
})

const playedAcceptedInviteIds = new Set<string>()
const unsubscribers: Array<() => void> = []

const statusNoteInputRef = ref<HTMLInputElement | null>(null)
const stageRef = ref<HTMLDivElement | null>(null)
const editorTabsRef = ref<HTMLDivElement | null>(null)
const terminalLogRef = ref<HTMLDivElement | null>(null)
const chatOverlayRef = ref<InstanceType<typeof ChatOverlay> | null>(null)
const loungeChatRef = ref<InstanceType<typeof ChatOverlay> | null>(null)

// 通用聊天与快捷挑衅状态（方案 B：纯插件层实现，双端限流保护重放日志）
const initialChatPrefs = readInitialChatPrefs()
const chatGuard = new ChatGuard()
const chatMessages = ref<ChatMessage[]>([])
const danmakuItems = ref<Array<{ id: string; fromName: string; text: string; kind: ChatKind; self?: boolean; ai?: boolean }>>([])
const chatDrawerOpen = ref(false)
const chatTauntOpen = ref(false)
const chatDanmakuEnabled = ref(initialChatPrefs.danmaku)
const chatLogStyle = ref(initialChatPrefs.logStyle)
const chatUnreadCount = ref(0)
const chatCustomPhrases = ref<string[]>(loadCustomPhrasesFromStorage(CHAT_CUSTOM_KEY))
const chatTauntRemainMs = ref(0)
const chatTextRemainMs = ref(0)
const chatQuotaUsed = ref(0)

let chatSending = false
let recoveredReplayRoomId: string | null = null
let recoveredReplayRoundId: number | null = null
let recoveredRoomStatesLeft = 0
let suppressReplayChatUntilMs = 0
let inRecoveredReplay = false
let recoveredReplayMounted = false
let recoveredSentinelArrived = false
let recoveredPendingToastText: string | null = null
let recoveredFinishTimer: number | null = null
let hadLanWsConnected = false
let desiredBossPaused: boolean | null = null
let bossQueueEpoch = 0
let activeBossSubmitEpoch: number | null = null
let bossRetryCount = 0
let bossRetryTimer: number | null = null
const BOSS_RETRY_DELAYS_MS = [250, 600, 1200]
let hostClockOffsetMs: number | null = null
const STALE_CHAT_AGE_MS = 2500
const RECOVERED_SUPPRESS_FALLBACK_MS = 5000
let lastChatContextKey: string | null = null
let aiReplyTimer: number | null = null
let chatCooldownTimer: number | null = null
const danmakuTimers = new Map<string, number>()

let activeInstance: LegacyGameInstance | null = null
let activateCurrentHelper: ((feature: HelperFeature) => void) | null = null
let extraBtnHandler: (() => void) | null = null
let mountSeq = 0
let logId = 1
let toastId = 1
let blurAwayTimer: number | null = null
let idleAwayTimer: number | null = null
let lastIdleResetAt = 0
let lastSyncedStatus: PresenceStatus | null = null
let lastSyncedGameKey: string | null = null
let sentBgOnUnload = false
let leaveConfirmTimer: number | null = null
let prevSideBeforeStealth: SideTab = 'explorer'
let consumingPendingJoin = false
let pendingJoinHandledCount = 0
type OnlineMeta = { roomId: string; gameKey: string; role: 'host' | 'guest' | 'spectator'; seat: number; roundId: number }

let mountedOnlineMeta: OnlineMeta | null = null
let mountingOnlineMeta: OnlineMeta | null = null
let lastOnlineInitData: unknown = null
let mountingOnlineRoundId: number | null = null
let appliedActionSeq = 0
let blockedFailedActionSeq: number | null = null
let pendingReplayActions: Array<{ roundId: number; seq: number; payload: unknown; actionType: string }> = []
let roundAppliedActions: Array<{ roundId: number; seq: number; payload: unknown; actionType: string }> = []
let roundAppliedTruncated = false
let roundHasLocalAction = false
let joinEpoch = 0

function resetOnlineRoundTracking(): void {
  mountingOnlineRoundId = null
  mountingOnlineMeta = null
  appliedActionSeq = 0
  blockedFailedActionSeq = null
  pendingReplayActions = []
  roundAppliedActions = []
  roundAppliedTruncated = false
  roundHasLocalAction = false
}

function recordAppliedAction(roundId: number, seq: number, payload: unknown, actionType: string): void {
  if (roundAppliedActions.length >= 1024) {
    roundAppliedActions.shift()
    roundAppliedTruncated = true
  }
  roundAppliedActions.push({ roundId, seq, payload, actionType })
}

function shouldApplyIncomingRoomSnapshot(
  current: RoomSnapshot | null,
  incoming: RoomSnapshot,
  trustedAuthoritative = false
): boolean {
  if (!current || current.roomId !== incoming.roomId) return true
  const curRound = current.roundId ?? 0
  const nextRound = incoming.roundId ?? 0
  if (nextRound > curRound) return true
  if (nextRound < curRound) return false
  // 主动拉取或 state 推送属于可信权威快照，允许同局 playing -> lobby 正常结束状态。
  if (!trustedAuthoritative && current.phase === 'playing' && incoming.phase === 'lobby') return false
  return true
}

function normalizeRoomPerspective(raw: RoomSnapshot | null): RoomSnapshot | null {
  if (!raw) return null
  if (raw.myRole === 'spectator') return raw
  const myId = selfPeerId.value
  if (!myId || !Array.isArray(raw.members)) return raw
  const me = raw.members.find((m) => m && !m.isAi && m.peerId === myId)
  if (!me) return raw
  const correctedRole: 'host' | 'guest' =
    raw.hostPeerId && raw.hostPeerId !== myId
      ? 'guest'
      : raw.hostPeerId && raw.hostPeerId === myId
        ? 'host'
        : raw.myRole
  const correctedSeat = Number.isInteger(me.seat) ? me.seat : raw.mySeat
  if (correctedRole !== raw.myRole || correctedSeat !== raw.mySeat) {
    return { ...raw, myRole: correctedRole, mySeat: correctedSeat }
  }
  return raw
}

const brand = computed(() => THEME_BRAND[currentTheme.value])
const currentMeta = computed(() => GAMES_BY_KEY[currentGameKey.value] || GAMES_MANIFEST[0])
const isSoloOnly = computed(() => Boolean(currentMeta.value.soloOnly))
const currentOnlineSupported = computed(() => isOnlineSupported(currentGameKey.value))
const isDesignTheme = computed(() => currentTheme.value === 'design' || currentTheme.value === 'jsdesign')
const isHost = computed(() => room.value?.myRole === 'host')
const isSpectator = computed(() => room.value?.myRole === 'spectator')
const canSpectateAndRecords = computed(() => lanSupported.value && onlineClient.supportsSpectateAndRecords)
const roomSpectators = computed(() => room.value?.spectators ?? [])
const reconnectWait = computed(() => room.value?.pausedForReconnect ?? null)
const reconnectWaitCountdown = computed(() => formatCountdownMmSs(reconnectWait.value?.expiresAt ?? 0, nowTickMs.value))
const activeRecoverableMatches = computed(() =>
  recoverableMatches.value.filter(
    (r) => r.recoverable && (r.reconnectExpiresAt === 0 || r.reconnectExpiresAt > nowTickMs.value)
  )
)
const isLoungeRoom = computed(() => Boolean(room.value && room.value.gameKey === LOUNGE_GAME_KEY))
const currentGamePackId = computed<OfflinePackId | null>(() =>
  PACK_ID_BY_GAME_KEY[currentGameKey.value] ?? null
)
const activePackId = computed<OfflinePackId | null>(() => {
  const pid = currentGamePackId.value
  if (!pid || !packsSupported.value) return null
  const cfg = OFFLINE_PACKS[pid]
  if (room.value && !cfg.supportsOnline) return null
  if (cfg.allowFallbackClassic !== false && packFallbackFlags.value[pid]) return null
  return pid
})
const usePackView = computed(() => activePackId.value !== null)
const currentPackFallbackConfig = computed(() => {
  const pid = currentGamePackId.value
  if (!pid || !packsSupported.value || room.value) return null
  if (OFFLINE_PACKS[pid].allowFallbackClassic === false) return null
  if (!packFallbackFlags.value[pid]) return null
  return OFFLINE_PACKS[pid]
})
const isPlayingRoomRound = computed(() => Boolean(room.value && room.value.phase === 'playing' && !isLoungeRoom.value))
const effectivePaused = computed(() =>
  Boolean((!room.value && personalStealth.value) || (isPlayingRoomRound.value && hostBossPaused.value))
)
const canBossStealth = computed(() =>
  Boolean(isHost.value && isPlayingRoomRound.value && onlineClient.supported && mountedGameSupportsPause.value)
)
const showGuestPauseOverlay = computed(() =>
  Boolean(hostBossPaused.value && !stealthMode.value && isPlayingRoomRound.value)
)
const activeStealthFileId = computed(() => {
  if (currentTheme.value === 'idea') return activeIdeaFileId.value
  if (currentTheme.value === 'vscode') return activeVscodeFileId.value
  if (currentTheme.value === 'jsdesign') return activeJsDesignLayerId.value
  return activeFigmaLayerId.value
})
const activeStealthCodeFile = computed<StealthCodeFile | null>(() => {
  if (currentTheme.value === 'idea') return IDEA_FILES[activeIdeaFileId.value] ?? IDEA_FILES.VendorUserController ?? null
  if (currentTheme.value === 'vscode') return VSCODE_FILES[activeVscodeFileId.value] ?? VSCODE_FILES['RateLimiterService.ts'] ?? null
  return null
})
const activeStealthTabs = computed<Array<{ id: string; label: string; icon: string }>>(() => {
  if (currentTheme.value === 'idea') {
    return openIdeaTabs.value.map((id) => {
      const f = IDEA_FILES[id]
      return { id, label: f ? f.tabLabel : id, icon: f ? f.tabIcon : 'java-class' }
    })
  }
  if (currentTheme.value === 'vscode') {
    return openVscodeTabs.value.map((id) => {
      const f = VSCODE_FILES[id]
      return { id, label: f ? f.tabLabel : id, icon: f ? f.tabIcon : 'vsc-ts' }
    })
  }
  return []
})
const activeStealthLogs = computed<StealthLogLine[]>(() => {
  if (currentTheme.value === 'idea') return IDEA_RUN_LOGS
  if (currentTheme.value === 'vscode') return VSCODE_TERM_LOGS
  return []
})
const designPages = computed(() => (currentTheme.value === 'jsdesign' ? JSDESIGN_PAGES : FIGMA_PAGES))
const activeDesignPage = computed(() => (currentTheme.value === 'jsdesign' ? activeJsDesignPage.value : activeFigmaPage.value))
const activeDesignLayer = computed<StealthDesignLayer>(() => {
  if (currentTheme.value === 'jsdesign') {
    return JSDESIGN_DESIGN_MAP[activeJsDesignLayerId.value] ?? JSDESIGN_DESIGN_MAP['cn-mobile-home']
  }
  return FIGMA_DESIGN_MAP[activeFigmaLayerId.value] ?? FIGMA_DESIGN_MAP['ios-home']
})
interface FlattenedTreeRow {
  node: StealthTreeNode
  depth: number
  hasChildren: boolean
  isExpanded: boolean
}
const flattenedStealthTree = computed<FlattenedTreeRow[]>(() => {
  const roots =
    currentTheme.value === 'idea'
      ? IDEA_TREE
      : currentTheme.value === 'vscode'
        ? VSCODE_TREE
        : currentTheme.value === 'jsdesign'
          ? JSDESIGN_LAYERS
          : FIGMA_LAYERS
  const expanded = expandedTreeIds.value
  const out: FlattenedTreeRow[] = []
  const walk = (list: StealthTreeNode[], depth: number): void => {
    for (const node of list) {
      const hasChildren = Boolean(node.children?.length)
      const isExpanded = hasChildren && expanded.has(node.id)
      out.push({ node, depth, hasChildren, isExpanded })
      if (isExpanded && node.children) walk(node.children, depth + 1)
    }
  }
  walk(roots, 0)
  return out
})
const isRoomLobbyView = computed(() => currentMode.value === 'online' && Boolean(room.value && room.value.phase === 'lobby'))
const isRoomPlaying = computed(() => currentMode.value === 'online' && Boolean(room.value && room.value.phase === 'playing'))
const chatChannelLabel = computed(() => {
  if (isLoungeRoom.value && room.value) return `${LOUNGE_GAME_TITLE} #${room.value.roomCode}`
  if (room.value) return `房间 #${room.value.roomCode}`
  return '单机嘴炮'
})
const chatSoloHint = computed(() => (room.value ? '' : '当前未在房间内；发挑衅可触发 AI 回击'))
const chatTauntRemainSec = computed(() => Math.ceil(chatTauntRemainMs.value / 1000))
const sortedMembers = computed(() =>
  room.value ? [...room.value.members].sort((a, b) => a.seat - b.seat) : []
)
const currentPresenceOption = computed(() => PRESENCE_BY_KEY[manualActivity.value])
const selfDisplayTone = computed(() => {
  if (stealthMode.value) return 'stealth'
  if (room.value?.phase === 'playing') return 'in_game'
  if (room.value && room.value.gameKey === LOUNGE_GAME_KEY) return 'lounge'
  if (room.value) return 'in_room'
  if (currentPresenceOption.value.blocksInvite) return currentPresenceOption.value.tone
  if (awayReason.value !== null && (manualActivity.value === '' || (manualActivity.value === 'lfg' && awayReason.value === 'idle'))) {
    return 'away'
  }
  if (manualActivity.value === '' && soloGameActive.value && activeSide.value !== 'online') return 'solo'
  return currentPresenceOption.value.tone
})
const selfDisplayLabel = computed(() => {
  if (stealthMode.value) return '伪装中'
  if (isSpectator.value) return '观战中'
  if (room.value?.phase === 'playing') return '游戏中'
  if (room.value && room.value.gameKey === LOUNGE_GAME_KEY) return '研讨室中'
  if (room.value) return '房间等待'
  if (currentPresenceOption.value.blocksInvite) return currentPresenceOption.value.label
  if (awayReason.value !== null && (manualActivity.value === '' || (manualActivity.value === 'lfg' && awayReason.value === 'idle'))) {
    return '暂离'
  }
  if (manualActivity.value === '' && soloGameActive.value && activeSide.value !== 'online') return '单机中'
  return currentPresenceOption.value.label
})
const remotePeerEntries = computed(() =>
  peers.value
    .filter((p) => p.peerId !== selfPeerId.value)
    .map((peer) => ({ peer, presence: resolvePeerPresence(peer) }))
    .sort((a, b) => {
      if (a.presence.sortRank !== b.presence.sortRank) return a.presence.sortRank - b.presence.sortRank
      return a.peer.nickname.localeCompare(b.peer.nickname, 'zh-CN')
    })
)
const onlinePeerCount = computed(() => remotePeerEntries.value.length)
const roomFull = computed(() => Boolean(room.value && room.value.members.length >= room.value.maxPlayers))

const topBeanTitle = computed(() => {
  const parts = ['打开云豆中心（签到 / 权益 / 成就 / 借还 / 收支）']
  if (hasOverdueLoan.value) parts.push('存在逾期借款，点击前往还款')
  if (pendingIncomingLoans.value.length > 0) parts.push(`${pendingIncomingLoans.value.length} 条借款待审批`)
  if (canCheckIn.value) parts.push('今日可签到')
  return parts.join(' · ')
})

const modeBadgeText = computed(() => {
  if (isHomeView.value) return 'HOME'
  if (isLoungeRoom.value && room.value) return `MODE: ROOM · ${room.value.roomCode}`
  if (isSpectator.value && room.value) return `MODE: SPEC · ${room.value.roomCode}`
  if (currentMode.value === 'online') {
    if (room.value) return `MODE: LAN · ${room.value.roomCode}`
    return 'MODE: LAN'
  }
  if (currentMode.value === 'solo') return 'MODE: SOLO'
  if (currentMode.value === 'local') return 'MODE: 2P LOCAL'
  return 'MODE: AI'
})

const sidebarTitle = computed(() => {
  if (stealthMode.value) {
    if (currentTheme.value === 'idea') return '项目'
    if (currentTheme.value === 'vscode') return 'EXPLORER'
    if (currentTheme.value === 'jsdesign') return '页面 · 图层'
    return 'Pages · Layers'
  }
  if (activeSide.value === 'online') return 'LAN MULTIPLAYER · 局域网联机'
  if (activeSide.value === 'stats') return 'LOCAL STATS & HISTORY'
  if (activeSide.value === 'info') return 'GUIDE & SHORTCUTS'
  return brand.value.sidebarTitle
})

const crumbText = computed(() => {
  if (isHomeView.value) return `${brand.value.crumbPrefix}首页`
  if (isLoungeRoom.value) return `${brand.value.crumbPrefix}dev-room`
  return brand.value.crumbPrefix + (brand.value.files[currentGameKey.value] || currentMeta.value.themeFiles.vscode)
})

const windowTitleText = computed(() => brand.value.appName)

const windowSubtitleText = computed(() => (stealthMode.value ? brand.value.stealthTab : brand.value.project))

const titlebarFileText = computed(() => {
  if (stealthMode.value) {
    if (currentTheme.value === 'idea') return `git_train — ${activeStealthCodeFile.value?.tabLabel || brand.value.stealthTab}`
    if (currentTheme.value === 'vscode') return `${brand.value.project} — ${activeStealthCodeFile.value?.tabLabel || brand.value.stealthTab}`
    return brand.value.project
  }
  if (isHomeView.value) return `${brand.value.project} — 首页`
  if (isLoungeRoom.value) return `${brand.value.project} — dev-room`
  return `${brand.value.project} — ${brand.value.files[currentGameKey.value] || currentMeta.value.themeFiles.vscode}`
})

const stealthCrumbText = computed(() => {
  if (activeStealthCodeFile.value) return activeStealthCodeFile.value.breadcrumb.join(' › ')
  return brand.value.stealthCrumb
})

const canStartGame = computed(() => {
  if (!room.value || !isHost.value || room.value.phase !== 'lobby' || isLoungeRoom.value) return false
  return room.value.fillWithAi || room.value.members.length >= 2
})

const startDisabledHint = computed(() => {
  if (!room.value) return ''
  if (!isHost.value) return '仅房主可开始对局'
  if (!room.value.fillWithAi && room.value.members.length < 2) {
    return '至少需要 2 名玩家或开启 AI 补位'
  }
  return '开始对局'
})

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

function peerGameShort(gameKey: string | null): string {
  if (!gameKey) return ''
  const decoded = decodePresenceGameKey(gameKey)
  if (!decoded.gameKey) return ''
  if (decoded.gameKey === LOUNGE_GAME_KEY) return LOUNGE_GAME_TITLE
  return GAMES_BY_KEY[decoded.gameKey]?.short || decoded.gameKey
}

function addLog(msg: string, level: LogEntry['level'] = 'info'): void {
  const d = new Date()
  const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
  logs.value.push({ id: logId++, ts, msg, level })
  if (logs.value.length > 100) logs.value.splice(0, logs.value.length - 100)
  void nextTick(() => {
    const el = terminalLogRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function showToast(text: string, variant: ToastItem['variant'] = 'ok'): void {
  if (stealthMode.value) return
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

async function winOp(op: 'drag' | 'minimize' | 'maximize' | 'close'): Promise<void> {
  try {
    const api = (window as unknown as {
      opsdeckPlugin?: { window?: { control?: (action: string) => Promise<unknown> } }
    }).opsdeckPlugin
    await api?.window?.control?.(op)
  } catch {
    if (op === 'close') window.close()
  }
}

function onTitlebarPointerDown(e: PointerEvent): void {
  if (e.button !== 0) return
  const target = e.target as HTMLElement | null
  if (target?.closest('button, select, input, a, .command-search, .ij-config-pill, .ij-run-btn, .ij-debug-btn, .ij-action-btn, .win-controls-group')) {
    return
  }
  void winOp('drag')
}

function onTitlebarDblClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  if (target?.closest('button, select, input, a, .win-controls-group')) return
  if (stealthMode.value) {
    onStealthResumeDblClick()
    return
  }
  void winOp('maximize')
}

function toggleTreeNode(id: string): void {
  const next = new Set(expandedTreeIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedTreeIds.value = next
}

function currentStealthTreeRoots(): StealthTreeNode[] {
  if (currentTheme.value === 'idea') return IDEA_TREE
  if (currentTheme.value === 'vscode') return VSCODE_TREE
  if (currentTheme.value === 'jsdesign') return JSDESIGN_LAYERS
  return FIGMA_LAYERS
}

function expandAllStealthTree(): void {
  const next = new Set(expandedTreeIds.value)
  collectAllBranchIds(currentStealthTreeRoots(), next)
  expandedTreeIds.value = next
}

function collapseAllStealthTree(): void {
  const toRemove = new Set<string>()
  collectAllBranchIds(currentStealthTreeRoots(), toRemove)
  const next = new Set<string>()
  for (const id of expandedTreeIds.value) {
    if (!toRemove.has(id)) next.add(id)
  }
  expandedTreeIds.value = next
}

function findPrimaryNodeId(nodes: StealthTreeNode[], fileId: string): string | null {
  let fallback: string | null = null
  const walk = (list: StealthTreeNode[]): string | null => {
    for (const node of list) {
      if (node.fileId === fileId) {
        if (node.id === fileId || node.label === fileId) return node.id
        if (!fallback) fallback = node.id
      }
      if (node.children?.length) {
        const hit = walk(node.children)
        if (hit) return hit
      }
    }
    return null
  }
  return walk(nodes) ?? fallback
}

function selectStealthNode(node: StealthTreeNode): void {
  if (node.children?.length) {
    toggleTreeNode(node.id)
  }
  if (!node.fileId) return
  if (currentTheme.value === 'idea') {
    if (IDEA_FILES[node.fileId]) {
      activeIdeaFileId.value = node.fileId
      activeIdeaNodeId.value = node.id
      if (!openIdeaTabs.value.includes(node.fileId)) {
        openIdeaTabs.value = [...openIdeaTabs.value, node.fileId]
      }
    }
  } else if (currentTheme.value === 'vscode') {
    if (VSCODE_FILES[node.fileId]) {
      activeVscodeFileId.value = node.fileId
      activeVscodeNodeId.value = node.id
      if (!openVscodeTabs.value.includes(node.fileId)) {
        openVscodeTabs.value = [...openVscodeTabs.value, node.fileId]
      }
    }
  } else if (currentTheme.value === 'jsdesign') {
    if (JSDESIGN_DESIGN_MAP[node.fileId]) activeJsDesignLayerId.value = node.fileId
  } else if (FIGMA_DESIGN_MAP[node.fileId]) {
    activeFigmaLayerId.value = node.fileId
  }
}

function selectStealthTab(id: string): void {
  if (currentTheme.value === 'idea' && IDEA_FILES[id]) {
    activeIdeaFileId.value = id
    activeIdeaNodeId.value = findPrimaryNodeId(IDEA_TREE, id) ?? id
  } else if (currentTheme.value === 'vscode' && VSCODE_FILES[id]) {
    activeVscodeFileId.value = id
    activeVscodeNodeId.value = findPrimaryNodeId(VSCODE_TREE, id) ?? id
  }
}

function closeStealthTab(id: string): void {
  if (currentTheme.value === 'idea') {
    if (openIdeaTabs.value.length <= 1) return
    const next = openIdeaTabs.value.filter((item) => item !== id)
    openIdeaTabs.value = next
    if (activeIdeaFileId.value === id) {
      const targetId = next[next.length - 1]
      activeIdeaFileId.value = targetId
      activeIdeaNodeId.value = findPrimaryNodeId(IDEA_TREE, targetId) ?? targetId
    }
  } else if (currentTheme.value === 'vscode') {
    if (openVscodeTabs.value.length <= 1) return
    const next = openVscodeTabs.value.filter((item) => item !== id)
    openVscodeTabs.value = next
    if (activeVscodeFileId.value === id) {
      const targetId = next[next.length - 1]
      activeVscodeFileId.value = targetId
      activeVscodeNodeId.value = findPrimaryNodeId(VSCODE_TREE, targetId) ?? targetId
    }
  }
}

function selectDesignPage(page: string): void {
  if (currentTheme.value === 'jsdesign') activeJsDesignPage.value = page
  else activeFigmaPage.value = page
}

function onSelectDesignLayer(id: string): void {
  if (currentTheme.value === 'jsdesign' && JSDESIGN_DESIGN_MAP[id]) activeJsDesignLayerId.value = id
  else if (currentTheme.value === 'design' && FIGMA_DESIGN_MAP[id]) activeFigmaLayerId.value = id
}

function treeNodeIcon(kind: StealthTreeNode['kind']): string {
  switch (kind) {
    case 'module': return 'module-box'
    case 'package': return 'package-icon'
    case 'folder': return 'folder'
    case 'java-class': return 'java-class'
    case 'java-service': return 'java-service'
    case 'java-interface': return 'java-interface'
    case 'ts-file': return 'vsc-ts'
    case 'page': return 'layer-page'
    case 'frame': return 'layer-frame'
    case 'autolayout': return 'layer-autolayout'
    case 'component': return 'layer-component'
    case 'text': return 'layer-text'
    case 'vector': return 'layer-vector'
    default: return 'folder'
  }
}

function treeNodeIconClass(kind: StealthTreeNode['kind']): string {
  switch (kind) {
    case 'module': return 'is-module'
    case 'package': return 'is-pkg'
    case 'folder': return 'is-folder'
    case 'java-class': return 'is-class'
    case 'java-service': return 'is-service'
    case 'java-interface': return 'is-interface'
    case 'ts-file': return 'is-ts'
    case 'frame':
    case 'autolayout': return 'is-frame'
    case 'component': return 'is-component'
    case 'text': return 'is-text'
    default: return ''
  }
}

function isStealthNodeActive(node: StealthTreeNode): boolean {
  if (currentTheme.value === 'idea') return node.id === activeIdeaNodeId.value
  if (currentTheme.value === 'vscode') return node.id === activeVscodeNodeId.value
  if (currentTheme.value === 'jsdesign') return node.id === activeJsDesignLayerId.value
  return node.id === activeFigmaLayerId.value
}

function syncActiveGamePaused(): void {
  const shouldPause = inRecoveredReplay || effectivePaused.value
  gameAudio.setPaused(shouldPause)
  pushDdzControl()
  if (!activeInstance) return
  try {
    activeInstance.setPaused?.(shouldPause)
  } catch { /* ignore */ }
}

function syncDesiredGameBgm(): void {
  if (stealthMode.value || isHomeView.value || usePackView.value || isLoungeRoom.value || isRoomLobbyView.value) {
    gameAudio.stopBgm({ fadeMs: 250 })
    return
  }
  if (currentGameKey.value === 'xiangqi') {
    gameAudio.setBgm('xq_bgm')
  } else if (currentGameKey.value === 'mahjong') {
    gameAudio.setBgm('mj_bgm')
  } else {
    gameAudio.stopBgm({ fadeMs: 250 })
  }
}

watch(
  muted,
  (nextMuted) => {
    gameAudio.setMuted(nextMuted)
  },
  { immediate: true, flush: 'sync' }
)

watch(
  stealthMode,
  (nextStealth) => {
    gameAudio.setStealth(nextStealth)
  },
  { immediate: true, flush: 'sync' }
)

watch(
  effectivePaused,
  (nextPaused) => {
    gameAudio.setPaused(inRecoveredReplay || nextPaused)
  },
  { immediate: true, flush: 'sync' }
)

watch(
  [isHomeView, currentGameKey, usePackView, isLoungeRoom, isRoomLobbyView, () => room.value?.phase],
  () => {
    syncDesiredGameBgm()
  },
  { immediate: true }
)

function clearBossRetry(): void {
  if (bossRetryTimer !== null) {
    window.clearTimeout(bossRetryTimer)
    bossRetryTimer = null
  }
  desiredBossPaused = null
  bossRetryCount = 0
}

function hasPendingBossCommand(): boolean {
  return desiredBossPaused !== null || optimisticBossPause.value !== null || activeBossSubmitEpoch !== null
}

// 仅清空房主暂停控制元数据并推进队列代次，不触发 setPaused(false)，防止离房/结束异步窗口内恢复旧循环。
function clearBossMetadata(): void {
  bossQueueEpoch += 1
  clearBossRetry()
  bossTracker.reset()
  optimisticBossPause.value = null
  confirmedHostBossPaused.value = false
  guestDismissedHostStealth.value = false
}

function applyCommittedHostBossPaused(nextPaused: boolean, isExplicitNewCommand = false): void {
  const wasHostPaused = confirmedHostBossPaused.value
  confirmedHostBossPaused.value = nextPaused
  if (!nextPaused) {
    guestDismissedHostStealth.value = false
  } else if (isExplicitNewCommand || !wasHostPaused) {
    guestDismissedHostStealth.value = false
  }
  syncActiveGamePaused()
}

function reconcileBossControlFromRoom(r: RoomSnapshot | null, deferCommit = false, trustedAuthoritative = false): void {
  if (!r || r.phase !== 'playing' || r.gameKey === LOUNGE_GAME_KEY) return
  const roundId = r.roundId ?? 0
  bossTracker.bindRound(roundId)
  if (!r.bossControl) return
  const allowSameSeq = trustedAuthoritative && !hasPendingBossCommand()
  const result = bossTracker.reconcileSnapshot(r.bossControl, roundId, allowSameSeq)
  if (!result.accepted) return
  if (deferCommit || inRecoveredReplay) return
  // 若房主仍有待提交的相反目标，先保留乐观显示，待提交队列收敛后再对齐。
  if (desiredBossPaused !== null && desiredBossPaused !== result.paused) return
  if (optimisticBossPause.value !== null && optimisticBossPause.value === result.paused && activeBossSubmitEpoch === null) {
    optimisticBossPause.value = null
  }
  applyCommittedHostBossPaused(result.paused, false)
}

function abortRecoveredReplay(): void {
  clearRecoveredReplaySuppression()
  recoveredReplayRoomId = null
  recoveredReplayRoundId = null
  inRecoveredReplay = false
  recoveredReplayMounted = false
  recoveredSentinelArrived = false
  recoveredPendingToastText = null
  if (recoveredFinishTimer !== null) {
    window.clearTimeout(recoveredFinishTimer)
    recoveredFinishTimer = null
  }
}

function requestAuthoritativeResync(
  expectedRoomId: string | null,
  expectedRoundId: number,
  capturedEpoch: number
): void {
  if (!onlineClient.supported) return
  const fallbackGetState = (): void => {
    void onlineClient.getState().then((st) => {
      // 校验生命周期代次、房间号与回合号，避免迟到的重同步快照覆盖新房间或新回合。
      if (capturedEpoch !== joinEpoch) return
      if ((room.value?.roomId ?? null) !== expectedRoomId) return
      if (expectedRoomId && expectedRoundId > 0 && (room.value?.roundId ?? 0) !== expectedRoundId) return
      if (st.selfPeer?.peerId) selfPeerId.value = st.selfPeer.peerId
      if (Array.isArray(st.peers)) peers.value = st.peers
      if (st.room !== undefined) {
        const nextRoom = normalizeRoomPerspective(st.room)
        if (nextRoom && expectedRoomId && (nextRoom.roomId !== expectedRoomId || (nextRoom.roundId ?? 0) < expectedRoundId)) {
          return
        }
        applyAuthoritativeRoomSnapshot(nextRoom, { source: 'resync', trusted: true })
      }
    }).catch(() => { /* ignore */ })
  }
  if (!expectedRoomId || expectedRoundId <= 0) {
    fallbackGetState()
    return
  }
  void onlineClient.resyncRound(expectedRoomId, expectedRoundId).then((res) => {
    if (capturedEpoch !== joinEpoch) return
    if ((room.value?.roomId ?? null) !== expectedRoomId) return
    if ((room.value?.roundId ?? 0) !== expectedRoundId) return
    if (res?.ok) {
      addLog(`lan.resync.ok -> mode=${res.mode || 'unknown'} room=${expectedRoomId} round=${expectedRoundId}`, 'info')
      return
    }
    if (res?.reason === 'resync_failed') {
      // 宿主已广播并回到大厅，此处无需再回退覆盖。
      return
    }
    fallbackGetState()
  }).catch(() => {
    if (capturedEpoch !== joinEpoch) return
    fallbackGetState()
  })
}

function handleReplayFailure(reason: string, actionSeq: number, capturedMountSeq?: number): void {
  if (typeof capturedMountSeq === 'number' && capturedMountSeq !== mountSeq) return
  const capturedEpoch = joinEpoch
  const expectedRoomId = room.value?.roomId ?? null
  const expectedRoundId = room.value?.roundId ?? 0
  abortRecoveredReplay()
  destroyActiveGame(true)
  clearBossMetadata()
  lastOnlineInitData = null
  resetOnlineRoundTracking()
  statusBanner.value = room.value ? `房间 ${room.value.roomCode} · 历史动作回放失败，正在重新同步…` : '历史动作回放失败，正在重新同步…'
  addLog(`lan.action.replay.abort -> seq=${actionSeq}: ${reason}`, 'err')
  if (!stealthMode.value) {
    showToast('历史动作回放异常，正在重新同步对局', 'warn')
  }
  requestAuthoritativeResync(expectedRoomId, expectedRoundId, capturedEpoch)
}

function handleRecoveredReplayTimeout(): void {
  if (!inRecoveredReplay) return
  const capturedEpoch = joinEpoch
  const expectedRoomId = recoveredReplayRoomId ?? room.value?.roomId ?? null
  const expectedRoundId = recoveredReplayRoundId ?? room.value?.roundId ?? 0
  const wasMounted = recoveredReplayMounted
  const sawSentinel = recoveredSentinelArrived
  abortRecoveredReplay()
  destroyActiveGame(true)
  clearBossRetry()
  optimisticBossPause.value = null
  lastOnlineInitData = null
  resetOnlineRoundTracking()
  statusBanner.value = room.value ? `房间 ${room.value.roomCode} · 对局恢复超时，正在等待重同步…` : '对局恢复超时，正在等待重同步…'
  addLog(
    `lan.game.recover.timeout -> room=${expectedRoomId || '-'} round=${expectedRoundId} mounted=${wasMounted} sentinel=${sawSentinel}`,
    'warn'
  )
  if (!stealthMode.value) {
    showToast('对局恢复超时，正在重新同步…', 'warn')
  }
  requestAuthoritativeResync(expectedRoomId, expectedRoundId, capturedEpoch)
}

function finalizeRecoveredReplay(): void {
  // 严格校验挂载完成、尾哨兵到达、实例存在及恢复上下文一致，禁止绕过双条件提前收尾。
  if (
    !inRecoveredReplay ||
    !recoveredReplayMounted ||
    !recoveredSentinelArrived ||
    (!activeInstance && !(activePackId.value === 'ddz' && ddzIframeReady.value) &&
      !(activePackId.value === 'tank' && tankIframeReady.value)) ||
    !room.value ||
    room.value.phase !== 'playing' ||
    room.value.roomId !== recoveredReplayRoomId ||
    (room.value.roundId ?? 0) !== recoveredReplayRoundId ||
    mountedOnlineMeta?.roomId !== recoveredReplayRoomId ||
    mountedOnlineMeta?.roundId !== recoveredReplayRoundId
  ) {
    return
  }
  const toastText = recoveredPendingToastText
  clearRecoveredReplaySuppression()
  recoveredReplayRoomId = null
  recoveredReplayRoundId = null
  inRecoveredReplay = false
  recoveredReplayMounted = false
  recoveredSentinelArrived = false
  recoveredPendingToastText = null
  if (recoveredFinishTimer !== null) {
    window.clearTimeout(recoveredFinishTimer)
    recoveredFinishTimer = null
  }
  if (!isLoungeRoom.value) {
    const roundId = mountedOnlineMeta.roundId
    bossTracker.bindRound(roundId)
    if (room.value.bossControl) {
      bossTracker.reconcileSnapshot(room.value.bossControl, roundId, !hasPendingBossCommand())
    }
    applyCommittedHostBossPaused(bossTracker.isPaused, false)
  } else {
    syncActiveGamePaused()
  }
  if (activePackId.value === 'ddz' && ddzIframeReady.value) {
    postToDdzIframe({ type: 'ddz:replay-done' })
    pushDdzControl()
  }
  if (activePackId.value === 'tank' && tankIframeReady.value) requestTankKeyframe()
  syncBodyFlags()
  syncProfileStatus(true)
  if (toastText && !stealthMode.value && !hostBossPaused.value && !personalStealth.value) {
    showToast(toastText, 'ok')
  }
}

function applyAuthoritativeRoomSnapshot(
  nextRoom: RoomSnapshot | null,
  opts: { source: 'state' | 'reconnect' | 'boot' | 'room_state' | 'resync'; trusted?: boolean }
): boolean {
  const trusted = Boolean(opts.trusted)
  if (nextRoom && room.value && !shouldApplyIncomingRoomSnapshot(room.value, nextRoom, trusted)) {
    return false
  }
  const prevRoomId = room.value?.roomId ?? null
  const prevPhase = room.value?.phase
  const prevRoundId = room.value?.roundId ?? 0
  const roomChanged = (nextRoom?.roomId ?? null) !== prevRoomId

  if (roomChanged) {
    joinEpoch++
    abortRecoveredReplay()
    if (activeInstance !== null || mountingOnlineRoundId !== null) {
      destroyActiveGame(true)
    }
    clearBossMetadata()
    lastOnlineInitData = null
    resetOnlineRoundTracking()
  }

  let reachedRecoveredSentinel = false
  if (opts.source === 'room_state' && recoveredRoomStatesLeft > 0) {
    const matchesRecovered = Boolean(
      nextRoom &&
      nextRoom.roomId === recoveredReplayRoomId &&
      nextRoom.phase === 'playing' &&
      (nextRoom.roundId ?? 0) === recoveredReplayRoundId
    )
    if (!matchesRecovered) {
      abortRecoveredReplay()
    } else {
      recoveredRoomStatesLeft -= 1
      if (recoveredRoomStatesLeft <= 0) {
        clearRecoveredReplaySuppression()
        reachedRecoveredSentinel = true
      }
    }
  }

  room.value = nextRoom
  if (!nextRoom) {
    const wasLounge = currentGameKey.value === LOUNGE_GAME_KEY
    if (prevRoomId && currentMode.value === 'online') {
      returnToHomeState('当前不在房间内', false)
      return true
    }
    if (wasLounge) currentGameKey.value = lastPlayedGameKey.value || 'gomoku'
    return true
  }

  if (nextRoom.phase === 'lobby') {
    if (prevPhase === 'playing' || activeInstance !== null || mountingOnlineRoundId !== null || inRecoveredReplay) {
      abortRecoveredReplay()
      destroyActiveGame(true)
      clearBossMetadata()
      lastOnlineInitData = null
      resetOnlineRoundTracking()
      if (currentMode.value === 'online' || opts.source === 'state' || opts.source === 'reconnect' || opts.source === 'resync') {
        activeView.value = 'game'
        currentGameKey.value = nextRoom.gameKey
        statusBanner.value = `房间 ${nextRoom.roomCode} 等待开始`
      }
    } else if (currentMode.value === 'online') {
      activeView.value = 'game'
      currentGameKey.value = nextRoom.gameKey
    }
    return true
  }

  // playing 状态：跨回合或上下文偏离时先清理旧恢复态与旧实例，再对齐权威控制快照。
  const nextRoundId = nextRoom.roundId ?? 0
  if (inRecoveredReplay && opts.source !== 'room_state') {
    const matchesRecovered =
      nextRoom.roomId === recoveredReplayRoomId &&
      nextRoundId === recoveredReplayRoundId
    if (!matchesRecovered) {
      abortRecoveredReplay()
    }
  }
  if (!roomChanged && prevRoundId > 0 && nextRoundId !== prevRoundId) {
    abortRecoveredReplay()
    clearBossMetadata()
    lastOnlineInitData = null
    resetOnlineRoundTracking()
  }
  if (currentMode.value === 'online' || opts.source === 'room_state') {
    activeView.value = 'game'
    currentGameKey.value = nextRoom.gameKey
  }
  reconcileBossControlFromRoom(nextRoom, inRecoveredReplay, trusted)

  if (currentMode.value === 'online' && (opts.source === 'room_state' || opts.source === 'state' || opts.source === 'reconnect' || opts.source === 'resync')) {
    const activeMeta = mountedOnlineMeta ?? mountingOnlineMeta
    const sameRound = Boolean(
      activeMeta &&
      activeMeta.roomId === nextRoom.roomId &&
      activeMeta.gameKey === nextRoom.gameKey &&
      activeMeta.roundId === nextRoundId
    )
    if (sameRound && activeMeta) {
      if (opts.source === 'room_state' && (activeMeta.role !== nextRoom.myRole || activeMeta.seat !== nextRoom.mySeat)) {
        // 同局席位/角色变更：仅在尚无本机动作且远端历史完整时重建重放，避免丢失或乱序本机动作。
        if (lastOnlineInitData !== null && !roundAppliedTruncated && !roundHasLocalAction) {
          const replayList = [
            ...roundAppliedActions.filter((item) => item.roundId === 0 || nextRoundId === 0 || item.roundId === nextRoundId),
            ...pendingReplayActions.filter((item) => item.roundId === 0 || nextRoundId === 0 || item.roundId === nextRoundId)
          ]
          roundAppliedActions = []
          appliedActionSeq = 0
          pendingReplayActions = replayList
          addLog(
            `lan.room.sync -> 修正席位视角并重放 ${replayList.length} 条动作 role=${nextRoom.myRole}, seat=${nextRoom.mySeat}（原 ${activeMeta.role}/${activeMeta.seat}）`,
            'warn'
          )
          void mountGame(nextRoom.gameKey, {
            mode: 'online',
            roomSnapshot: nextRoom,
            initData: lastOnlineInitData
          })
        } else {
          destroyActiveGame(true)
          lastOnlineInitData = null
          resetOnlineRoundTracking()
          statusBanner.value = `房间 ${nextRoom.roomCode} · 正在等待房主同步当前对局…`
        }
      }
    } else if (opts.source === 'room_state' || activeMeta !== null) {
      const keptActions = nextRoundId > 0
        ? pendingReplayActions.filter((item) => item.roundId === nextRoundId)
        : []
      destroyActiveGame(true)
      lastOnlineInitData = null
      resetOnlineRoundTracking()
      pendingReplayActions = keptActions
      statusBanner.value = `房间 ${nextRoom.roomCode} · 正在等待房主同步当前对局…`
      addLog(`lan.room.sync -> 缺少局号 ${nextRoundId} 初始化数据，等待房主同步`, 'warn')
    }
  }

  if (reachedRecoveredSentinel && inRecoveredReplay) {
    recoveredSentinelArrived = true
    if (recoveredReplayMounted) {
      finalizeRecoveredReplay()
    }
  }
  return true
}

async function flushBossStealthQueue(queueEpoch: number): Promise<void> {
  if (queueEpoch !== bossQueueEpoch || activeBossSubmitEpoch === queueEpoch) return
  activeBossSubmitEpoch = queueEpoch
  try {
    while (queueEpoch === bossQueueEpoch && desiredBossPaused !== null) {
      if (!canBossStealth.value || !room.value) {
        clearBossRetry()
        optimisticBossPause.value = null
        syncActiveGamePaused()
        return
      }
      const target = desiredBossPaused
      const capturedRoomId = room.value.roomId
      const roundId = mountedOnlineMeta?.roundId ?? room.value.roundId ?? 0
      const payload = {
        roomId: capturedRoomId,
        paused: target,
        controlSeq: Math.min(MAX_CONTROL_SEQ, bossTracker.latestControlSeq + 1),
        roundId,
        ts: Date.now()
      }
      try {
        const res = await onlineClient.sendAction(BOSS_STEALTH_ACTION_TYPE, payload)
        if (queueEpoch !== bossQueueEpoch) return
        if (!room.value || room.value.roomId !== capturedRoomId || (room.value.roundId ?? 0) !== roundId || room.value.phase !== 'playing') {
          return
        }
        if (res?.ok) {
          // 优先采用新版宿主分配的权威控制快照；旧版 0.2.46 宿主则回退按本端 payload 对齐。
          const snapshotToApply = res.bossControl ?? payload
          bossTracker.reconcileSnapshot(snapshotToApply, roundId, true)
          addLog(`lan.boss_stealth -> broadcast paused=${target} seq=${snapshotToApply.controlSeq}`, 'info')
          if (desiredBossPaused === target) {
            desiredBossPaused = null
            bossRetryCount = 0
            optimisticBossPause.value = null
            applyCommittedHostBossPaused(snapshotToApply.paused, true)
            return
          }
          // 请求在途期间房主切换了新目标：先更新已确认状态，继续循环提交最新目标。
          confirmedHostBossPaused.value = snapshotToApply.paused
          continue
        }
        throw new Error('sendAction rejected')
      } catch (err) {
        if (queueEpoch !== bossQueueEpoch) return
        if (!room.value || room.value.roomId !== capturedRoomId || (room.value.roundId ?? 0) !== roundId || room.value.phase !== 'playing') {
          return
        }
        const msg = err instanceof Error ? err.message : String(err)
        if (bossRetryCount < BOSS_RETRY_DELAYS_MS.length) {
          const delay = BOSS_RETRY_DELAYS_MS[bossRetryCount++]
          addLog(`lan.boss_stealth.retry -> paused=${target} attempt=${bossRetryCount} in ${delay}ms (${msg})`, 'warn')
          bossRetryTimer = window.setTimeout(() => {
            bossRetryTimer = null
            if (queueEpoch === bossQueueEpoch) {
              void flushBossStealthQueue(queueEpoch)
            }
          }, delay)
          return
        }
        addLog(`lan.boss_stealth.err -> exhausted retries paused=${target}: ${msg}`, 'warn')
        desiredBossPaused = null
        bossRetryCount = 0
        if (target) {
          // 全员暂停失败后撤销乐观全员暂停态，但保留房主个人伪装保护避免意外暴露。
          optimisticBossPause.value = null
          confirmedHostBossPaused.value = bossTracker.isPaused
          personalStealth.value = true
          statusBanner.value = '全员暂停未同步成功，当前仅保留个人伪装'
          addLog('lan.boss_stealth.err -> 全员暂停未同步成功，已为您保留个人伪装保护', 'warn')
          syncActiveGamePaused()
        } else if (!stealthMode.value) {
          showToast('恢复指令发送失败，已保持暂停防止抢跑，请重试', 'warn')
        }
        return
      }
    }
  } finally {
    if (activeBossSubmitEpoch === queueEpoch) {
      activeBossSubmitEpoch = null
    }
  }
}

function toggleBossStealth(forcePaused?: boolean): void {
  if (!canBossStealth.value || !room.value) return
  const basePaused = desiredBossPaused !== null ? desiredBossPaused : hostBossPaused.value
  const nextPaused = typeof forcePaused === 'boolean' ? forcePaused : !basePaused
  desiredBossPaused = nextPaused
  bossRetryCount = 0
  if (bossRetryTimer !== null) {
    window.clearTimeout(bossRetryTimer)
    bossRetryTimer = null
  }
  // 暂停方向仅写入乐观状态确保零延迟防社死；恢复方向等待宿主确认 ok 后才解除，防止房主抢跑。
  if (nextPaused) {
    optimisticBossPause.value = true
    guestDismissedHostStealth.value = false
    syncActiveGamePaused()
  }
  const myEpoch = bossQueueEpoch
  if (activeBossSubmitEpoch !== myEpoch) {
    void flushBossStealthQueue(myEpoch)
  }
}

function handleIncomingBossStealth(data: { fromPeerId: string; roundId?: number; payload: unknown }): void {
  if (!room.value || room.value.phase !== 'playing' || isLoungeRoom.value) return
  const activeRoundId = mountedOnlineMeta?.roundId ?? mountingOnlineRoundId ?? room.value.roundId ?? 0
  const decision = bossTracker.acceptIncoming(
    data.fromPeerId,
    room.value.hostPeerId,
    data.payload,
    activeRoundId,
    data.roundId
  )
  if (!decision.accepted) return
  if (inRecoveredReplay) {
    addLog(`lan.boss_stealth -> replay paused=${decision.paused} seq=${decision.payload?.controlSeq ?? 0}`, 'info')
    return
  }
  applyCommittedHostBossPaused(decision.paused, true)
  addLog(`lan.boss_stealth -> recv paused=${decision.paused} seq=${decision.payload?.controlSeq ?? 0}`, 'info')
}

function onStealthResumeDblClick(): void {
  if (!stealthMode.value) return
  if (hostBossPaused.value && !guestDismissedHostStealth.value) {
    if (canBossStealth.value) {
      toggleBossStealth(false)
    } else if (personalStealth.value) {
      personalStealth.value = false
      syncActiveGamePaused()
    } else {
      guestDismissedHostStealth.value = true
      syncActiveGamePaused()
    }
    return
  }
  if (personalStealth.value) {
    personalStealth.value = false
    syncActiveGamePaused()
  }
}

function syncBodyFlags(): void {
  document.body.dataset.theme = currentTheme.value
  document.body.classList.toggle('stealth-mode', stealthMode.value)
  document.body.classList.toggle('solo-only-game', !isHomeView.value && isSoloOnly.value)
  document.body.classList.toggle('home-view-active', isHomeView.value && !stealthMode.value)
  document.title = `${windowTitleText.value} — ${windowSubtitleText.value}`
}

function computeEffectiveStatus(): PresenceStatus {
  if (stealthMode.value) return 'stealth'
  if (room.value?.phase === 'playing') return 'in_game'
  return PRESENCE_BY_KEY[manualActivity.value].wireStatus
}

function computeEffectiveTag(): PresenceTag {
  if (stealthMode.value || room.value) return ''
  const act = manualActivity.value
  if (act === 'meeting' || act === 'lunch') return act
  if (act === 'dnd') return ''
  if (act === 'coding') return 'coding'
  if (act === 'lfg') return awayReason.value === 'idle' ? 'away' : 'lfg'
  if (awayReason.value !== null) return 'away'
  if (soloGameActive.value && activeSide.value !== 'online') return 'solo'
  return ''
}

function computeEffectiveGameKey(): string {
  if (room.value) {
    if (room.value.phase === 'playing') return room.value.gameKey
    return encodePresenceGameKey(room.value.gameKey, '', statusNote.value)
  }
  if (isHomeView.value) {
    return encodePresenceGameKey('', computeEffectiveTag(), statusNote.value)
  }
  return encodePresenceGameKey(currentGameKey.value, computeEffectiveTag(), statusNote.value)
}

async function syncProfilePatch(patch: {
  nickname?: string
  status?: PresenceStatus
  gameKey?: string | null
  muted?: boolean
  theme?: string
}): Promise<void> {
  if (!onlineClient.supported) return
  try {
    const res = await onlineClient.setProfile(patch)
    if (res?.selfPeer?.peerId) selfPeerId.value = res.selfPeer.peerId
    if (typeof res?.muted === 'boolean') {
      muted.value = res.muted
      try {
        window.localStorage.setItem(MUTED_KEY, res.muted ? '1' : '0')
      } catch { /* ignore */ }
    }
  } catch {
    /* ignore transient profile sync error */
  }
}

function syncProfileStatus(force = false): void {
  const nextStatus = computeEffectiveStatus()
  const nextGameKey = computeEffectiveGameKey()
  if (!force && nextStatus === lastSyncedStatus && nextGameKey === lastSyncedGameKey) return
  lastSyncedStatus = nextStatus
  lastSyncedGameKey = nextGameKey
  void syncProfilePatch({
    status: nextStatus,
    gameKey: nextGameKey
  })
}

function clearBlurAwayTimer(): void {
  if (blurAwayTimer !== null) {
    window.clearTimeout(blurAwayTimer)
    blurAwayTimer = null
  }
}

function clearIdleAwayTimer(): void {
  if (idleAwayTimer !== null) {
    window.clearTimeout(idleAwayTimer)
    idleAwayTimer = null
  }
}

function resetIdleAwayTimer(): void {
  clearIdleAwayTimer()
  lastIdleResetAt = Date.now()
  idleAwayTimer = window.setTimeout(() => {
    idleAwayTimer = null
    if (stealthMode.value || room.value) return
    if (awayReason.value !== 'hidden' && awayReason.value !== 'idle') {
      awayReason.value = 'idle'
      syncProfileStatus()
    }
  }, IDLE_AWAY_DELAY_MS)
}

function onUserPresenceActivity(): void {
  if (awayReason.value === 'idle' || awayReason.value === 'blur') {
    awayReason.value = null
    syncProfileStatus()
  }
  const now = Date.now()
  if (now - lastIdleResetAt >= 5000 || idleAwayTimer === null) {
    resetIdleAwayTimer()
  }
}

function onVisibilityChange(): void {
  if (document.hidden) {
    clearBlurAwayTimer()
    clearIdleAwayTimer()
    if (awayReason.value !== 'hidden') {
      awayReason.value = 'hidden'
      syncProfileStatus()
    }
  } else {
    clearBlurAwayTimer()
    if (awayReason.value !== null) {
      awayReason.value = null
      syncProfileStatus()
    }
    resetIdleAwayTimer()
  }
}

function onWindowBlur(): void {
  clearBlurAwayTimer()
  if (document.hidden) return
  blurAwayTimer = window.setTimeout(() => {
    blurAwayTimer = null
    if (document.hidden || document.hasFocus()) return
    if (awayReason.value === null) {
      awayReason.value = 'blur'
      syncProfileStatus()
    }
  }, BLUR_AWAY_DELAY_MS)
}

function onWindowFocus(): void {
  clearBlurAwayTimer()
  if (awayReason.value !== null) {
    awayReason.value = null
    syncProfileStatus()
  }
  resetIdleAwayTimer()
  checkNicknameCompliance(false)
}

function reportBackgroundOnUnload(): void {
  if (sentBgOnUnload) return
  if (!onlineClient.supported || !backgroundEnabled.value || stealthMode.value || room.value) return
  if (computeEffectiveStatus() !== 'idle') return
  sentBgOnUnload = true
  const baseKey = isHomeView.value ? '' : currentGameKey.value
  const encoded = encodePresenceGameKey(baseKey, 'bg', statusNote.value)
  try {
    void onlineClient.setProfile({ status: 'idle', gameKey: encoded }).catch(() => { /* ignore */ })
  } catch { /* ignore */ }
}

function onPageShow(): void {
  if (sentBgOnUnload) {
    sentBgOnUnload = false
    syncProfileStatus(true)
  }
}

function markSoloActive(): void {
  if (room.value || stealthMode.value || isLoungeRoom.value || isHomeView.value) return
  if (!soloGameActive.value) {
    soloGameActive.value = true
    syncProfileStatus()
  }
}

function onStatusPopoverKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape' || e.key === 'Escape') return
  e.stopPropagation()
}

function applyTheme(theme: ThemeKey): void {
  currentTheme.value = theme in THEME_BRAND ? theme : 'vscode'
  try {
    window.localStorage.setItem(THEME_KEY, currentTheme.value)
  } catch { /* ignore */ }
  const rootEl = document.querySelector('.arcade-root') as HTMLElement | null
  if (rootEl) rootEl.scrollLeft = 0
  syncBodyFlags()
  try {
    activeInstance?.onThemeChange?.(currentTheme.value)
  } catch { /* ignore */ }
}

watch(
  stealthMode,
  (next, prev) => {
    if (next === prev) return
    if (next) {
      prevSideBeforeStealth = activeSide.value
      activeSide.value = 'explorer'
      statusPickerOpen.value = false
      statusNoteInputRef.value?.blur()
      chatDrawerOpen.value = false
      chatTauntOpen.value = false
      toasts.value = []
      clearDanmaku()
      clearAiReplyTimer()
      clearBlurAwayTimer()
      chatOverlayRef.value?.blurInputs()
      loungeChatRef.value?.blurInputs()
      syncBodyFlags()
      lastSyncedStatus = 'stealth'
      lastSyncedGameKey = null
      void syncProfilePatch({ status: 'stealth' })
    } else {
      activeSide.value = prevSideBeforeStealth
      awayReason.value = null
      resetIdleAwayTimer()
      syncBodyFlags()
      syncProfileStatus(true)
    }
  },
  { flush: 'sync' }
)

function toggleStealth(force?: boolean): void {
  if (force === true) {
    personalStealth.value = true
    syncActiveGamePaused()
    return
  }
  if (force === false) {
    personalStealth.value = false
    syncActiveGamePaused()
    return
  }
  if (stealthMode.value) {
    // 房主暂停期间按 Esc 只解除个人伪装与本轮全员伪装覆盖，仍保留 pause 蒙层防止抢跑。
    if (hostBossPaused.value && isPlayingRoomRound.value && !guestDismissedHostStealth.value) {
      guestDismissedHostStealth.value = true
    }
    personalStealth.value = false
  } else {
    personalStealth.value = true
  }
  syncActiveGamePaused()
}

// ================= 通用聊天、快捷挑衅与弹幕 =================
function persistChatPrefs(): void {
  try {
    window.localStorage.setItem(
      CHAT_PREFS_KEY,
      JSON.stringify({ danmaku: chatDanmakuEnabled.value, logStyle: chatLogStyle.value })
    )
  } catch { /* ignore */ }
}

function clearAiReplyTimer(): void {
  if (aiReplyTimer !== null) {
    window.clearTimeout(aiReplyTimer)
    aiReplyTimer = null
  }
}

function stopCooldownTicker(): void {
  if (chatCooldownTimer !== null) {
    window.clearInterval(chatCooldownTimer)
    chatCooldownTimer = null
  }
}

function refreshCooldownState(): void {
  const now = Date.now()
  const tRemain = chatGuard.getTauntRemainingMs(now)
  const xRemain = chatGuard.getTextRemainingMs(now)
  chatTauntRemainMs.value = tRemain
  chatTextRemainMs.value = xRemain
  chatQuotaUsed.value = chatGuard.getRoundQuotaUsed()
  if (tRemain <= 0 && xRemain <= 0) {
    stopCooldownTicker()
  }
}

function ensureCooldownTicker(): void {
  refreshCooldownState()
  if (chatCooldownTimer === null && (chatTauntRemainMs.value > 0 || chatTextRemainMs.value > 0)) {
    chatCooldownTimer = window.setInterval(refreshCooldownState, 250)
  }
}

function clearDanmaku(): void {
  for (const timer of danmakuTimers.values()) {
    window.clearTimeout(timer)
  }
  danmakuTimers.clear()
  danmakuItems.value = []
}

function pushDanmaku(msg: ChatMessage): void {
  if (!chatDanmakuEnabled.value || stealthMode.value || isLoungeRoom.value) return
  const id = `${msg.msgId}_${Math.random().toString(36).slice(2, 5)}`
  const next = [
    ...danmakuItems.value,
    { id, fromName: msg.fromName, text: msg.text, kind: msg.kind, self: msg.self, ai: msg.ai }
  ]
  while (next.length > MAX_DANMAKU_ITEMS) {
    const removed = next.shift()
    if (removed) {
      const oldTimer = danmakuTimers.get(removed.id)
      if (oldTimer !== undefined) {
        window.clearTimeout(oldTimer)
        danmakuTimers.delete(removed.id)
      }
    }
  }
  danmakuItems.value = next
  const timer = window.setTimeout(() => {
    danmakuTimers.delete(id)
    danmakuItems.value = danmakuItems.value.filter((item) => item.id !== id)
  }, DANMAKU_DURATION_MS)
  danmakuTimers.set(id, timer)
}

function appendChatMessage(msg: ChatMessage): void {
  const next = [...chatMessages.value, msg]
  if (next.length > MAX_HISTORY_MESSAGES) {
    next.splice(0, next.length - MAX_HISTORY_MESSAGES)
  }
  chatMessages.value = next
  if (chatLogStyle.value) {
    addLog(`chat.${msg.self ? 'me' : msg.fromName}: ${msg.text}`, msg.kind === 'taunt' ? 'warn' : 'info')
  }
  pushDanmaku(msg)
  if (!msg.self && !chatDrawerOpen.value && !isLoungeRoom.value) {
    chatUnreadCount.value = Math.min(99, chatUnreadCount.value + 1)
  }
  if (msg.kind === 'taunt' && msg.quickId && !muted.value && !stealthMode.value) {
    const voiced = gameAudio.playChatVoice(msg.quickId, { isSelf: Boolean(msg.self) })
    if (!msg.self && !voiced) {
      playTauntSound(false)
    }
  } else if (!msg.self && !muted.value && !stealthMode.value && (!chatDrawerOpen.value || msg.kind === 'taunt')) {
    if (msg.kind === 'taunt') playTauntSound(false)
    else playChatPopSound(false)
  }
}

function clearRecoveredReplaySuppression(): void {
  recoveredRoomStatesLeft = 0
  suppressReplayChatUntilMs = 0
}

function isSuppressingRecoveredReplay(now = Date.now()): boolean {
  if (recoveredRoomStatesLeft <= 0) return false
  if (now >= suppressReplayChatUntilMs) {
    clearRecoveredReplaySuppression()
    return false
  }
  return true
}

function syncChatRoomContext(nextContextKey: string): void {
  if (nextContextKey === lastChatContextKey) return
  lastChatContextKey = nextContextKey
  clearRecoveredReplaySuppression()
  hostClockOffsetMs = null
  clearAiReplyTimer()
  clearDanmaku()
  chatMessages.value = []
  chatUnreadCount.value = 0
  chatDrawerOpen.value = false
  chatTauntOpen.value = false
  chatGuard.resetAll()
  refreshCooldownState()
}

function updateHostClockOffset(hostTs: number | undefined, localNow = Date.now()): void {
  if (typeof hostTs !== 'number' || !Number.isFinite(hostTs)) return
  if (room.value?.myRole === 'host') {
    hostClockOffsetMs = 0
    return
  }
  const candidate = hostTs - localNow
  // 仅向更大的偏移单调校准：历史重放消息的 hostTs 更小，不会拉低真实时钟偏移。
  if (hostClockOffsetMs === null || candidate > hostClockOffsetMs) {
    hostClockOffsetMs = candidate
  }
}

function isStaleHostTimestamp(hostTs: number | undefined, localNow = Date.now()): boolean {
  if (typeof hostTs !== 'number' || !Number.isFinite(hostTs)) return false
  const offset = room.value?.myRole === 'host' ? 0 : hostClockOffsetMs
  if (offset === null) return false
  const estimatedAgeMs = (localNow + offset) - hostTs
  return estimatedAgeMs > STALE_CHAT_AGE_MS
}

function onChatToolbarKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape' || e.key === 'Escape') return
  e.stopPropagation()
}

function toggleChatDrawer(): void {
  unlockAudio()
  const next = !chatDrawerOpen.value
  chatDrawerOpen.value = next
  if (next) {
    chatTauntOpen.value = false
    chatUnreadCount.value = 0
  }
}

function toggleTauntPopover(): void {
  unlockAudio()
  const next = !chatTauntOpen.value
  chatTauntOpen.value = next
  if (next) {
    chatDrawerOpen.value = false
  }
}

function toggleChatDanmaku(): void {
  chatDanmakuEnabled.value = !chatDanmakuEnabled.value
  if (!chatDanmakuEnabled.value) clearDanmaku()
  persistChatPrefs()
  showToast(chatDanmakuEnabled.value ? '已开启顶部弹幕' : '已关闭顶部弹幕', 'info')
}

function toggleChatLogStyle(): void {
  chatLogStyle.value = !chatLogStyle.value
  persistChatPrefs()
  showToast(chatLogStyle.value ? '已切换为日志风（同步写入终端）' : '已切换为气泡风', 'info')
}

function handleAddCustomPhrase(raw: string): void {
  const clean = sanitizeChatText(raw, MAX_CUSTOM_PHRASE_CHARS, 120)
  if (!clean) return
  if (chatCustomPhrases.value.length >= MAX_CUSTOM_PHRASES) {
    showToast(`最多添加 ${MAX_CUSTOM_PHRASES} 条自定义语录`, 'warn')
    return
  }
  if (chatCustomPhrases.value.includes(clean)) {
    showToast('已存在相同语录', 'info')
    return
  }
  chatCustomPhrases.value = [...chatCustomPhrases.value, clean]
  saveCustomPhrasesToStorage(CHAT_CUSTOM_KEY, chatCustomPhrases.value)
  showToast('已保存自定义语录', 'ok')
}

function handleRemoveCustomPhrase(index: number): void {
  if (index < 0 || index >= chatCustomPhrases.value.length) return
  const next = [...chatCustomPhrases.value]
  next.splice(index, 1)
  chatCustomPhrases.value = next
  saveCustomPhrasesToStorage(CHAT_CUSTOM_KEY, next)
}

function scheduleSoloAiReply(category: TauntCategoryKey | 'custom' | 'text'): void {
  clearAiReplyTimer()
  const delay = 650 + Math.floor(Math.random() * 320)
  aiReplyTimer = window.setTimeout(() => {
    aiReplyTimer = null
    if (stealthMode.value || room.value) return
    const replyText = pickAiReply(category)
    appendChatMessage({
      msgId: generateChatMsgId('ai'),
      fromPeerId: '__local_ai__',
      fromName: 'AI 选手',
      fromSeat: -1,
      kind: 'taunt',
      text: replyText,
      ts: Date.now(),
      ai: true,
      scope: 'solo'
    })
  }, delay)
}

async function dispatchChat(
  kind: ChatKind,
  rawText: string,
  meta?: { quickId?: string; category?: TauntCategoryKey | 'custom' }
): Promise<void> {
  unlockAudio()
  if (chatSending) return
  const inRoom = Boolean(room.value && onlineClient.supported)
  const playingRound = isPlayingRoomRound.value
  const check = chatGuard.checkSend(kind, rawText, { isPlayingRound: playingRound })
  if (!check.ok || !check.text) {
    if (check.message) showToast(check.message, 'warn')
    ensureCooldownTicker()
    return
  }
  const msgId = generateChatMsgId(kind === 'taunt' ? 'tq' : 'cm')
  const now = Date.now()
  const payload: ChatPayload = {
    msgId,
    kind,
    text: check.text,
    ...(meta?.quickId ? { quickId: meta.quickId } : {}),
    fromName: sanitizeChatText(nickname.value, 16, 48) || '我',
    ts: now
  }

  if (inRoom && room.value) {
    const capturedRoomId = room.value.roomId
    const capturedSeat = room.value.mySeat
    const capturedScope: 'room' | 'lounge' = isLoungeRoom.value ? 'lounge' : 'room'
    chatSending = true
    try {
      const res = await onlineClient.sendAction(CHAT_ACTION_TYPE, payload)
      // 若发送期间已切房或离房，丢弃旧房间回显，防止污染新会话。
      if (!room.value || room.value.roomId !== capturedRoomId) return
      if (res?.throttled) {
        showToast('发送太快啦，请稍后再试', 'warn')
        return
      }
      chatGuard.commitSend(kind, check.text, msgId, { isPlayingRound: playingRound, now })
      ensureCooldownTicker()
      appendChatMessage({
        msgId,
        fromPeerId: selfPeerId.value || 'me',
        fromName: payload.fromName || '我',
        fromSeat: capturedSeat,
        kind,
        text: check.text,
        quickId: meta?.quickId,
        ts: now,
        self: true,
        scope: capturedScope
      })
    } catch (err) {
      if (room.value && room.value.roomId === capturedRoomId) {
        showToast(err instanceof Error ? err.message : '发送失败', 'warn')
      }
    } finally {
      chatSending = false
    }
    return
  }

  chatGuard.commitSend(kind, check.text, msgId, { isPlayingRound: false, now })
  ensureCooldownTicker()
  appendChatMessage({
    msgId,
    fromPeerId: 'me',
    fromName: payload.fromName || '我',
    fromSeat: 0,
    kind,
    text: check.text,
    quickId: meta?.quickId,
    ts: now,
    self: true,
    scope: 'solo'
  })
  if (kind === 'taunt' && !stealthMode.value) {
    const replyCat = meta?.category || (meta?.quickId ? TAUNTS_BY_ID[meta.quickId]?.category : undefined) || 'custom'
    scheduleSoloAiReply(replyCat)
  }
}

function handleSendChatText(text: string): void {
  void dispatchChat('text', text)
}

function handleSendChatTaunt(payload: { text: string; quickId?: string; category: TauntCategoryKey | 'custom' }): void {
  void dispatchChat('taunt', payload.text, { quickId: payload.quickId, category: payload.category })
}

function handleIncomingChatAction(data: { fromPeerId: string; fromSeat: number; payload: unknown; seq?: number; ts?: number }): void {
  if (selfPeerId.value && data.fromPeerId === selfPeerId.value) return
  const member = room.value?.members.find((m) => m.peerId === data.fromPeerId)
  const fallbackName = member?.nickname || `席位 ${data.fromSeat + 1}`
  const parsed = parseIncomingChatPayload(data.payload, fallbackName)
  if (!parsed) return
  const seq = data.seq ?? 0
  const now = Date.now()
  // 跨局 recovered 重放（访客端会先收到 game_start 本地附带的 room_state，再在补发结束收到宿主尾部哨兵 room_state）
  // 及同局离线补发（基于宿主时钟偏移判旧）均只标记已见，避免弹幕/提示音轰炸。
  if (seq > 0 && isSuppressingRecoveredReplay(now)) {
    chatGuard.markSeen(parsed.msgId)
    return
  }
  if (seq > 0 && isStaleHostTimestamp(data.ts, now)) {
    chatGuard.markSeen(parsed.msgId)
    return
  }
  if (seq > 0) {
    updateHostClockOffset(data.ts, now)
  }
  if (!chatGuard.acceptIncoming(data.fromPeerId, parsed.msgId, now)) return
  appendChatMessage({
    msgId: parsed.msgId,
    fromPeerId: data.fromPeerId,
    fromName: member?.nickname || parsed.fromName || fallbackName,
    fromSeat: data.fromSeat,
    kind: parsed.kind,
    text: parsed.text,
    quickId: parsed.quickId,
    ts: parsed.ts,
    scope: isLoungeRoom.value ? 'lounge' : 'room'
  })
}

watch(
  () => (room.value ? `room:${room.value.roomId}` : `solo:${currentGameKey.value}`),
  (nextKey) => {
    syncChatRoomContext(nextKey)
  },
  { flush: 'sync' }
)

watch(
  () => activeSide.value,
  () => {
    if (!stealthMode.value) syncProfileStatus()
  }
)

watch(
  () => room.value?.phase ?? null,
  (nextPhase, prevPhase) => {
    if (nextPhase !== prevPhase) {
      chatGuard.resetRoundQuota()
      refreshCooldownState()
    }
  }
)

function setExtraButton(label: string | null, handler?: () => void): void {
  extraBtnLabel.value = label
  extraBtnHandler = label && handler ? handler : null
}

function triggerExtraButton(): void {
  extraBtnHandler?.()
}

function formatCountdownMmSs(expiresAt: number, nowMs: number): string {
  if (!expiresAt || expiresAt <= nowMs) return '00:00'
  const totalSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000))
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

function matchPhaseLabel(rec: MatchRecordSummary): string {
  if (rec.phase === 'completed') return '已结束'
  if (rec.phase === 'aborted') return '已放弃'
  if (rec.reconnectExpiresAt > 0 && rec.reconnectExpiresAt <= nowTickMs.value) return '已过期'
  if (rec.phase === 'waiting_reconnect') return '待重连'
  if (rec.phase === 'playing') return '进行中'
  return rec.phase
}

function matchPhaseTone(rec: MatchRecordSummary): string {
  if (rec.phase === 'completed') return 'ok'
  if (rec.phase === 'aborted' || (rec.reconnectExpiresAt > 0 && rec.reconnectExpiresAt <= nowTickMs.value)) return 'muted'
  return 'warn'
}

function stopReconnectTicker(): void {
  if (reconnectCountdownTimer !== null) {
    window.clearInterval(reconnectCountdownTimer)
    reconnectCountdownTimer = null
  }
}

function ensureReconnectTicker(): void {
  const need = Boolean(reconnectWait.value) || activeRecoverableMatches.value.length > 0
  if (need) {
    nowTickMs.value = Date.now()
    if (reconnectCountdownTimer === null) {
      reconnectCountdownTimer = window.setInterval(() => {
        nowTickMs.value = Date.now()
        if (!reconnectWait.value && activeRecoverableMatches.value.length === 0) {
          stopReconnectTicker()
        }
      }, 1000)
    }
  } else {
    stopReconnectTicker()
  }
}

function checkNicknameCompliance(openToast = false): boolean {
  const res = validateNickname(nickname.value)
  if (!res.ok || backendNickInvalidReason.value) {
    forceRenameOpen.value = true
    renameError.value = backendNickInvalidReason.value || res.reason || '请设置合规的中文花名'
    if (openToast) {
      showToast(renameError.value, 'warn')
    }
    return false
  }
  return true
}

async function submitForceRename(): Promise<void> {
  if (renameBusy.value) return
  const check = validateNickname(renameDraft.value)
  if (!check.ok) {
    renameError.value = check.reason || '昵称不符合要求'
    return
  }
  const next = renameDraft.value.trim()
  renameBusy.value = true
  renameError.value = ''
  try {
    if (onlineClient.supported) {
      try {
        await onlineClient.setProfile({ nickname: next })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        renameError.value = msg || '宿主校验未通过，请更换其他昵称'
        return
      }
    }
    nickname.value = next
    backendNickInvalidReason.value = ''
    try {
      window.localStorage.setItem(NICK_KEY, next)
    } catch { /* ignore */ }
    forceRenameOpen.value = false
    renameDraft.value = ''
    renameError.value = ''
    addLog(`profile.nick -> ${next}`, 'ok')
    showToast(`花名已更新为「${next}」`, 'ok')
    syncProfileStatus(true)
  } finally {
    renameBusy.value = false
  }
}

let balanceSync = Promise.resolve()
function syncBalanceToLan(completedMatchId?: string): Promise<void> {
  if (!onlineClient.supported || !onlineClient.supportsLoans) return Promise.resolve()
  const balance = economy.value.balance
  balanceSync = balanceSync.catch(() => undefined).then(async () => {
    await onlineClient.syncEconomyBalance(balance, completedMatchId)
  })
  return balanceSync
}

function helperLabel(feature: HelperFeature): string {
  return feature === 'doudizhu_tracker' ? '斗地主记牌器' : '麻将听牌助手'
}

function persistLastGameKey(gameKey: string): void {
  if (!(gameKey in GAMES_BY_KEY)) return
  lastPlayedGameKey.value = gameKey
  try {
    window.localStorage.setItem(LAST_GAME_KEY, gameKey)
  } catch { /* ignore */ }
}

function openEconomyCenter(tab: EconomyTab = 'overview'): void {
  economyTab.value = tab
  unlockFeatureModal.value = null
  economyModalOpen.value = true
}

function openTopBeanCenter(): void {
  openEconomyCenter(hasOverdueLoan.value || pendingIncomingLoans.value.length > 0 ? 'loans' : 'overview')
}

function closeEconomyCenter(): void {
  economyModalOpen.value = false
  unlockFeatureModal.value = null
}

async function handleDailyCheckIn(): Promise<void> {
  unlockAudio()
  if (isCloudMode.value) {
    if (loanBusy.value) return
    loanBusy.value = true
    try {
      const res = await cloudCheckIn()
      if (!res.ok) {
        showToast(res.error || '今日已签到', 'info')
        return
      }
      if (res.economy) economy.value = res.economy
      const extra = res.grantedTracker ? ' + 记牌器 24 小时券' : ''
      showToast(`第 ${res.day} 天签到成功：+${res.beans} 云豆${extra}`, 'ok')
      addLog(`cloud.checkin -> day ${res.day} +${res.beans}${extra}`, 'ok')
      void refreshCloudLeaderboard()
      void refreshDdzCloudLeaderboard()
      try { activeInstance?.onEconomyChange?.() } catch { /* ignore */ }
      pushDdzEconomy()
    } catch (err) {
      showToast(classifyCloudError(err), 'warn')
    } finally {
      loanBusy.value = false
    }
    return
  }
  if (isOfflineDegraded.value) {
    showToast('当前处于离线只读模式，无法签到或上传云端', 'warn')
    return
  }
  const res = performDailyCheckIn(economy.value)
  if (!res.ok) {
    showToast(res.reason || '今日已签到', 'info')
    return
  }
  economy.value = res.state
  syncBalanceToLan()
  const extra = res.bonusTicket ? ' + 记牌器 24 小时券' : ''
  showToast(`第 ${res.streak} 天签到成功：+${res.reward} 云豆${extra}`, 'ok')
  addLog(`economy.checkin -> day ${res.streak} +${res.reward}${extra}`, 'ok')
  maybeAutoDeductRepay(res.reward, '签到')
  try {
    activeInstance?.onEconomyChange?.()
  } catch { /* ignore */ }
  pushDdzEconomy()
}

async function handleRedeemHelper(feature: HelperFeature, plan: RedeemPlan): Promise<void> {
  if (loanBusy.value) return
  unlockAudio()
  if (isCloudMode.value) {
    loanBusy.value = true
    try {
      const matchKey = feature === 'doudizhu_tracker' ? ddzRoundFeatureKeys.get(feature) : undefined
      const res = await cloudRedeemHelper({ feature, plan, matchKey })
      if (!res.ok) {
        showToast(res.error || '兑换失败', 'warn')
        return
      }
      if (res.economy) economy.value = res.economy
      const planName = plan === 'round' ? '单局体验' : plan === 'day' ? '24小时' : '7天'
      if (plan === 'round') activateCurrentHelper?.(feature)
      showToast(`已兑换${helperLabel(feature)}（${planName}）`, 'ok')
      addLog(`cloud.redeem -> ${feature}:${plan}`, 'ok')
      unlockFeatureModal.value = null
      try { activeInstance?.onEconomyChange?.() } catch { /* ignore */ }
      pushDdzEconomy()
    } catch (err) {
      showToast(classifyCloudError(err), 'warn')
    } finally {
      loanBusy.value = false
    }
    return
  }
  if (isOfflineDegraded.value) {
    showToast('当前处于离线只读模式，暂不可兑换辅助权益', 'warn')
    return
  }
  const res = redeemHelper(economy.value, feature, plan, hasOverdueLoan.value)
  if (!res.ok) {
    showToast(res.reason || '兑换失败', 'warn')
    return
  }
  economy.value = res.state
  syncBalanceToLan()
  const planName = plan === 'round' ? '单局体验' : plan === 'day' ? '24小时' : '7天'
  if (plan === 'round') activateCurrentHelper?.(feature)
  showToast(`已兑换${helperLabel(feature)}（${planName}）`, 'ok')
  addLog(`economy.redeem -> ${feature}:${plan}`, 'ok')
  unlockFeatureModal.value = null
  try {
    activeInstance?.onEconomyChange?.()
  } catch { /* ignore */ }
  pushDdzEconomy()
}

function handleToggleAutoDeduct(): void {
  if (isCloudMode.value || isOfflineDegraded.value) {
    economy.value = { ...economy.value, autoDeductRepay: !economy.value.autoDeductRepay }
    showToast(economy.value.autoDeductRepay ? '已开启本地提示：奖励自动还款偏好' : '已关闭自动还款偏好', 'info')
    return
  }
  const next: EconomyState = {
    ...economy.value,
    autoDeductRepay: !economy.value.autoDeductRepay
  }
  economy.value = saveEconomyState(next)
  showToast(economy.value.autoDeductRepay ? '已开启签到与胜利奖励的 50% 自动还款' : '已关闭自动还款', 'info')
}

function reconcileLoanBalances(ledger: EconomyLedgerSnapshot): void {
  if (!selfPeerId.value) return
  const applied = loadLoanAppliedMap()
  let nextEconomy = economy.value
  let changed = false
  let balanceChanged = false

  for (const loan of ledger.loans) {
    const isBorrower = loan.borrowerPeerId === selfPeerId.value
    const isLender = loan.lenderPeerId === selfPeerId.value
    if (!isBorrower && !isLender) continue

    if ((loan.status === 'active' || loan.status === 'repaid' || loan.status === 'forgiven') && applied.disbursed[loan.loanId] !== true) {
      applied.disbursed[loan.loanId] = true
      changed = true
      if (isBorrower) {
        nextEconomy = applyLoanBalanceDelta(nextEconomy, loan.principal, `借入云豆（${loan.lenderName}）`, Date.now(), false)
        balanceChanged = true
        showToast(`收到 ${loan.lenderName} 放贷 +${loan.principal} 云豆`, 'ok')
      } else if (isLender) {
        nextEconomy = applyLoanBalanceDelta(nextEconomy, -loan.principal, `借出云豆（${loan.borrowerName}）`, Date.now(), false)
        balanceChanged = true
      }
    }

    if (loan.status === 'active' || loan.status === 'repaid' || loan.status === 'forgiven') {
      const storedPaid = applied.repaid[loan.loanId]
      const prevPaid = Number.isSafeInteger(storedPaid) && storedPaid >= 0 ? storedPaid : 0
      const paidSoFar = Math.max(0, loan.paidTotal ?? (loan.status === 'forgiven' ? prevPaid : loan.totalDue - loan.remaining))
      if (paidSoFar > prevPaid) {
        const delta = paidSoFar - prevPaid
        applied.repaid[loan.loanId] = paidSoFar
        changed = true
        if (isBorrower) {
          const label = loan.status === 'repaid' && !isLoanOverdue({ ...loan, status: 'active' }) ? '按时归还借款' : '归还借款'
          nextEconomy = applyLoanBalanceDelta(nextEconomy, -delta, label, Date.now(), false)
          balanceChanged = true
        } else if (isLender) {
          nextEconomy = applyLoanBalanceDelta(nextEconomy, delta, `收到还款（${loan.borrowerName}）`, Date.now(), false)
          balanceChanged = true
          showToast(`收到 ${loan.borrowerName} 还款 +${delta} 云豆`, 'ok')
        }
      }
    }
  }

  if (changed) economy.value = saveEconomyState({ ...nextEconomy, loanApplied: applied })
  if (balanceChanged) {
    syncBalanceToLan()
    try {
      activeInstance?.onEconomyChange?.()
    } catch { /* ignore */ }
    pushDdzEconomy()
  }
}

let ledgerRefreshSeq = 0
async function refreshLoanLedger(): Promise<void> {
  if (isCloudMode.value) {
    const seq = ++ledgerRefreshSeq
    loanLedgerState.value = 'loading'
    try {
      const [res] = await Promise.all([refreshCloudLoans(), refreshCloudDirectory()])
      if (seq !== ledgerRefreshSeq) return
      loanLedger.value = {
        balance: economy.value.balance,
        loans: res.loans,
        overdueCount: res.loans.filter((l) => l.borrowerPeerId === effectiveSelfId.value && isLoanOverdue(l)).length,
        hasOverdue: res.hasOverdueLoan
      }
      loanLedgerState.value = 'ready'
    } catch {
      if (seq === ledgerRefreshSeq) loanLedgerState.value = 'error'
    }
    return
  }
  if (!onlineClient.supported || !onlineClient.supportsLoans || !lanWsConnected.value) {
    loanLedgerState.value = 'idle'
    return
  }
  const seq = ++ledgerRefreshSeq
  loanLedgerState.value = 'loading'
  try {
    const res = await onlineClient.getEconomyLedger()
    if (seq !== ledgerRefreshSeq) return
    if (!res.ok || !res.ledger) {
      loanLedgerState.value = 'error'
      return
    }
    loanLedger.value = res.ledger
    reconcileLoanBalances(res.ledger)
    loanLedgerState.value = 'ready'
    for (const l of res.ledger.loans) {
      if (l.status === 'pending' && l.lenderPeerId === selfPeerId.value) {
        if (!decideModeDraft.value[l.loanId]) decideModeDraft.value[l.loanId] = 'days'
        if (!decideDaysDraft.value[l.loanId]) decideDaysDraft.value[l.loanId] = 7
        if (!decideRoundsDraft.value[l.loanId]) decideRoundsDraft.value[l.loanId] = 10
        if (decideRateDraft.value[l.loanId] === undefined) decideRateDraft.value[l.loanId] = 0
      }
      if (l.status === 'active' && l.borrowerPeerId === selfPeerId.value) {
        if (!repayAmountDraft.value[l.loanId]) repayAmountDraft.value[l.loanId] = l.remaining
      }
    }
  } catch {
    if (seq === ledgerRefreshSeq) loanLedgerState.value = 'error'
  }
}

function handleCenterLoanDecision(loan: LoanRecord, decision: 'approve' | 'reject', draft: LoanDecisionDraft): void {
  decideModeDraft.value[loan.loanId] = draft.mode
  decideDaysDraft.value[loan.loanId] = draft.days
  decideRoundsDraft.value[loan.loanId] = draft.rounds
  decideRateDraft.value[loan.loanId] = draft.rate
  void handleDecideLoan(loan, decision)
}

function openLoanRequest(peer: PeerInfo): void {
  if (!checkNicknameCompliance(true)) return
  if (economy.value.balance >= 0) {
    showToast('仅云豆为负时可向局域网好友发起借款', 'info')
    return
  }
  if (hasOverdueLoan.value) {
    showToast('存在逾期未还借款，请先结清后再借', 'warn')
    return
  }
  loanRequestTarget.value = peer
  loanAmountDraft.value = Math.min(2000, Math.max(50, Math.abs(economy.value.balance)))
  loanNoteDraft.value = ''
}

async function submitLoanRequest(): Promise<void> {
  const target = loanRequestTarget.value
  if (!target || loanBusy.value) return
  if (!checkNicknameCompliance(true) || economy.value.balance >= 0 || hasOverdueLoan.value) return
  const amt = Math.trunc(Number(loanAmountDraft.value))
  if (!Number.isFinite(amt) || amt <= 0 || amt > 2000) {
    showToast('借款金额需在 1 ~ 2000 云豆之间', 'warn')
    return
  }
  loanBusy.value = true
  try {
    await syncBalanceToLan()
    const res = await onlineClient.requestLoan({
      lenderPeerId: target.peerId,
      lenderHost: target.ip,
      lenderPort: target.signalPort,
      amount: amt,
      note: loanNoteDraft.value.trim().slice(0, 60) || undefined
    })
    if (!res.ok) {
      showToast(res.error || '发送借款申请失败', 'warn')
      return
    }
    showToast(`已向 ${target.nickname} 发送 ${amt} 云豆借款申请`, 'ok')
    loanRequestTarget.value = null
    loanNoteDraft.value = ''
    await refreshLoanLedger()
  } finally {
    loanBusy.value = false
  }
}

async function handleRequestCloudLoan(lenderUserId: string, amount: number, note: string): Promise<void> {
  if (!isCloudMode.value || loanBusy.value) return
  loanBusy.value = true
  try {
    const res = await cloudRequestLoan({ lenderUserId, amount, note: note || undefined })
    if (res && res.ok === false) {
      showToast(res.error || '发送借款申请失败', 'warn')
      return
    }
    showToast(`已发送 ${amount} 云豆借款申请`, 'ok')
    await refreshLoanLedger()
  } catch (err) {
    showToast(classifyCloudError(err), 'warn')
  } finally {
    loanBusy.value = false
  }
}

async function handleDecideLoan(loan: LoanRecord, decision: 'approve' | 'reject'): Promise<void> {
  if (loanBusy.value) return
  if (decision === 'approve' && economy.value.balance < loan.principal) {
    showToast(`当前云豆不足以放贷 ${loan.principal} 云豆`, 'warn')
    return
  }
  const mode: LoanRepayMode = decideModeDraft.value[loan.loanId] || 'days'
  const days = Math.min(30, Math.max(1, Math.trunc(Number(decideDaysDraft.value[loan.loanId] || 7))))
  const rounds = Math.min(50, Math.max(3, Math.trunc(Number(decideRoundsDraft.value[loan.loanId] || 10))))
  const rate = (decideRateDraft.value[loan.loanId] ?? 0) as 0 | 5 | 10
  loanBusy.value = true
  try {
    if (isCloudMode.value) {
      const res = await cloudDecideLoan({
        loanId: loan.loanId,
        decision,
        amount: loan.principal,
        repayMode: mode,
        repayDays: mode === 'days' ? days : undefined,
        repayRounds: mode === 'rounds' ? rounds : undefined,
        interestRate: rate
      })
      if (res && res.ok === false) {
        showToast(res.error || '审批操作失败', 'warn')
        return
      }
      showToast(
        decision === 'approve'
          ? `已同意放贷 ${loan.principal} 云豆给 ${loan.borrowerName}`
          : `已拒绝 ${loan.borrowerName} 的借款申请`,
        decision === 'approve' ? 'ok' : 'info'
      )
      await Promise.all([refreshLoanLedger(), cloudSyncNowSafe()])
      return
    }
    await syncBalanceToLan()
    const res = await onlineClient.decideLoan({
      loanId: loan.loanId,
      decision,
      amount: loan.principal,
      repayMode: mode,
      repayDays: mode === 'days' ? days : undefined,
      repayRounds: mode === 'rounds' ? rounds : undefined,
      interestRate: rate
    })
    if (!res.ok) {
      showToast(res.error || '审批操作失败', 'warn')
      return
    }
    showToast(
      decision === 'approve'
        ? `已同意放贷 ${loan.principal} 云豆给 ${loan.borrowerName}${res.synced ? '' : '（待对方上线同步）'}`
        : `已拒绝 ${loan.borrowerName} 的借款申请`,
      decision === 'approve' ? 'ok' : 'info'
    )
    await refreshLoanLedger()
  } catch (err) {
    showToast(classifyCloudError(err), 'warn')
  } finally {
    loanBusy.value = false
  }
}

async function handleRepayLoan(loan: LoanRecord, amountOverride?: number, rewardContext?: { source: string; reward: number }): Promise<void> {
  if (loanBusy.value) return
  const rawAmt = amountOverride ?? Number(repayAmountDraft.value[loan.loanId] ?? loan.remaining)
  const amt = Math.min(loan.remaining, Math.max(1, Math.trunc(rawAmt)))
  if (!Number.isFinite(amt) || amt <= 0) {
    showToast('请输入有效的还款金额', 'warn')
    return
  }
  if (economy.value.balance < amt) {
    showToast(`当前云豆不足以还款 ${amt} 云豆`, 'warn')
    return
  }
  loanBusy.value = true
  try {
    if (isCloudMode.value) {
      const res = await cloudRepayLoan({ loanId: loan.loanId, amount: amt })
      if (res && res.ok === false) {
        showToast(res.error || '还款失败', 'warn')
        return
      }
      showToast(`已还款 ${amt} 云豆`, 'ok')
      await Promise.all([refreshLoanLedger(), cloudSyncNowSafe()])
      return
    }
    await syncBalanceToLan()
    const res = await onlineClient.repayLoan({ loanId: loan.loanId, amount: amt })
    if (!res.ok) {
      showToast(res.error || '还款失败', 'warn')
      return
    }
    const summary = rewardContext
      ? `${rewardContext.source}奖励 +${rewardContext.reward} · 自动还款 -${amt} · 该笔奖励净增 +${rewardContext.reward - amt} 云豆`
      : `已还款 ${amt} 云豆`
    showToast(`${summary}${res.synced ? '' : '（待对方上线同步）'}`, 'ok')
    await refreshLoanLedger()
  } catch (err) {
    showToast(classifyCloudError(err), 'warn')
  } finally {
    loanBusy.value = false
  }
}

async function handleForgiveLoan(loan: LoanRecord): Promise<void> {
  if (loanBusy.value) return
  loanBusy.value = true
  try {
    if (isCloudMode.value) {
      const res = await cloudForgiveLoan(loan.loanId)
      if (res && res.ok === false) {
        showToast(res.error || '免除失败', 'warn')
        return
      }
      showToast(`已免除 ${loan.borrowerName} 剩余 ${loan.remaining} 云豆债务`, 'info')
      await Promise.all([refreshLoanLedger(), cloudSyncNowSafe()])
      return
    }
    const res = await onlineClient.forgiveLoan(loan.loanId)
    if (!res.ok) {
      showToast(res.error || '免除失败', 'warn')
      return
    }
    showToast(`已免除 ${loan.borrowerName} 剩余 ${loan.remaining} 云豆债务`, 'info')
    await refreshLoanLedger()
  } catch (err) {
    showToast(classifyCloudError(err), 'warn')
  } finally {
    loanBusy.value = false
  }
}

async function handleExtendLoan(loan: LoanRecord): Promise<void> {
  if (loanBusy.value) return
  loanBusy.value = true
  try {
    if (isCloudMode.value) {
      const res = await cloudExtendLoan(
        loan.repayMode === 'rounds'
          ? { loanId: loan.loanId, extraRounds: 5 }
          : { loanId: loan.loanId, extraDays: 3 }
      )
      if (res && res.ok === false) {
        showToast(res.error || '展期失败', 'warn')
        return
      }
      showToast(loan.repayMode === 'rounds' ? '已为对方展期 +5 局' : '已为对方展期 +3 天', 'ok')
      await refreshLoanLedger()
      return
    }
    const res = await onlineClient.extendLoan(
      loan.repayMode === 'rounds'
        ? { loanId: loan.loanId, extraRounds: 5 }
        : { loanId: loan.loanId, extraDays: 3 }
    )
    if (!res.ok) {
      showToast(res.error || '展期失败', 'warn')
      return
    }
    showToast(loan.repayMode === 'rounds' ? '已为对方展期 +5 局' : '已为对方展期 +3 天', 'ok')
    await refreshLoanLedger()
  } catch (err) {
    showToast(classifyCloudError(err), 'warn')
  } finally {
    loanBusy.value = false
  }
}

async function cloudSyncNowSafe(): Promise<void> {
  const api = window.opsdeckPlugin?.cloud
  if (!api || !isCloudMode.value) return
  try {
    const bootData = await api.arcade('bootstrap')
    if (bootData?.wallet) {
      economy.value = hydrateEconomyFromCloud(bootData.wallet, bootData.history)
      try { activeInstance?.onEconomyChange?.() } catch { /* ignore */ }
      pushDdzEconomy()
    }
  } catch { /* non-fatal */ }
}

function maybeAutoDeductRepay(delta: number, source = '胜利'): void {
  if (!economy.value.autoDeductRepay || delta <= 0 || !onlineClient.supportsLoans) return
  const targetDebt = loanLedger.value.loans.find((l) => l.status === 'active' && l.borrowerPeerId === selfPeerId.value && l.remaining > 0)
  if (!targetDebt) return
  const autoAmt = Math.min(targetDebt.remaining, Math.floor(delta * 0.5))
  if (autoAmt > 0 && economy.value.balance >= autoAmt) {
    void handleRepayLoan(targetDebt, autoAmt, { source, reward: delta })
  }
}

async function startCloudMatchKey(
  key: string,
  payload: { gameKey: string; mode: string; difficulty?: string; roomRef?: string; feature?: string }
): Promise<string | null> {
  if (!isCloudMode.value) return null
  const matchId = await cloudMatchStart(payload)
  if (matchId) activeMatchIds.set(key, matchId)
  return matchId
}

async function ensureAndSettleCloudMatch(params: {
  key: string
  gameKey: string
  mode: string
  difficulty?: string
  roomRef?: string
  outcome: MatchOutcome
  score: number
  isLandlord?: boolean
  coop?: boolean
}) {
  let matchId = activeMatchIds.get(params.key) ?? null
  activeMatchIds.delete(params.key)
  if (!matchId) {
    matchId = await cloudMatchStart({
      gameKey: params.gameKey,
      mode: params.mode,
      difficulty: params.difficulty,
      roomRef: params.roomRef
    })
  }
  if (!matchId) throw new Error('未能创建云端对局记录')
  const res = await cloudMatchSettle({
    matchId,
    outcome: params.outcome,
    score: params.score,
    isLandlord: params.isLandlord,
    coop: params.coop
  })
  if (res.economy) economy.value = res.economy
  if (res.stats) statsStore.value = res.stats
  void refreshCloudLeaderboard()
  void refreshDdzCloudLeaderboard()
  return res
}

function reportResult(outcome: MatchOutcome, score = 0, settleBeans = true): void {
  if (isSpectator.value || inRecoveredReplay) return
  const meta = currentMeta.value
  if (!settleBeans) {
    if (isCloudMode.value) {
      const label = outcome === 'win' ? '胜利' : outcome === 'loss' ? '失利' : '平局'
      showToast(`已记录本地备注：${meta.short} ${label}（不计入云端榜与云豆）`, 'info')
      addLog(`note.local -> ${meta.key} ${outcome} (not synced)`, 'info')
      return
    }
    statsStore.value = recordLocalMatch(meta.key, meta.short, outcome, score)
    showToast('已保存手动战绩', 'info')
    return
  }
  if (isOfflineDegraded.value) {
    showToast('离线只读模式：本局结果仅临时展示，未同步至云端', 'info')
    return
  }
  const label = outcome === 'win' ? '胜利' : outcome === 'loss' ? '失利' : '平局'
  const scorePart = score > 0 ? `（得分 ${score}）` : ''
  if (isCloudMode.value) {
    const isOnline = currentMode.value === 'online' && Boolean(room.value)
    void ensureAndSettleCloudMatch({
      key: meta.key,
      gameKey: meta.key,
      mode: isOnline ? 'online' : 'solo',
      difficulty: 'standard',
      roomRef: isOnline && room.value ? `${room.value.roomId}:${room.value.roundId ?? 0}` : undefined,
      outcome,
      score
    })
      .then((res) => {
        const beanPart = res.delta > 0 ? ` · +${res.delta} 云豆` : res.delta < 0 ? ` · ${res.delta} 云豆` : ''
        showToast(`已记录：${meta.short} ${label}${scorePart}${beanPart}`, outcome === 'loss' ? 'info' : 'ok')
        addLog(`cloud.settle -> ${meta.key} ${outcome}${scorePart}${beanPart}`, 'ok')
        for (const ach of res.unlockedAchievements) {
          const title = typeof ach === 'string' ? ach : (ach?.title ?? '')
          const reward = typeof ach === 'object' && ach?.reward ? `+${ach.reward} 云豆` : ''
          if (title) showToast(`达成成就「${title}」${reward}`, 'ok')
        }
        for (const feat of res.newlyUnlockedFeatures) {
          showToast(`已永久解锁${helperLabel(feat)}！`, 'ok')
        }
        try { activeInstance?.onEconomyChange?.() } catch { /* ignore */ }
        pushDdzEconomy()
        pushDdzLeaderboard()
      })
      .catch((err) => {
        showToast(classifyCloudError(err), 'warn')
      })
    return
  }
  statsStore.value = recordLocalMatch(meta.key, meta.short, outcome, score)
  const settled = settleMatchBeans(economy.value, {
    gameKey: meta.key,
    outcome,
    isOnline: currentMode.value === 'online' && Boolean(room.value),
    score,
    difficulty: 'standard'
  })
  economy.value = settled.state
  syncBalanceToLan()
  const beanPart = settled.delta > 0 ? ` · +${settled.delta} 云豆` : settled.delta < 0 ? ` · ${settled.delta} 云豆` : ''
  showToast(`已记录：${meta.short} ${label}${scorePart}${beanPart}`, outcome === 'loss' ? 'info' : 'ok')
  addLog(`stats.save -> ${meta.key} ${outcome}${scorePart}${beanPart}`, 'ok')
  for (const ach of settled.unlockedAchievements) {
    showToast(`达成成就「${ach.title}」+${ach.reward} 云豆`, 'ok')
  }
  for (const feat of settled.newlyUnlockedFeatures) {
    showToast(`已永久解锁${helperLabel(feat)}！`, 'ok')
  }
  try {
    activeInstance?.onEconomyChange?.()
  } catch { /* ignore */ }
  pushDdzEconomy()
  maybeAutoDeductRepay(settled.delta)
}

function handleClearStats(): void {
  statsStore.value = clearLocalStats()
  showToast('已清空本地战绩记录', 'warn')
  addLog('stats.clear -> 本地战绩已清空', 'warn')
}

function saveNickname(): void {
  const res = validateNickname(nickname.value)
  if (!res.ok) {
    renameDraft.value = ''
    renameError.value = res.reason || '昵称不符合规范'
    forceRenameOpen.value = true
    showToast(renameError.value, 'warn')
    return
  }
  const clean = nickname.value.trim()
  nickname.value = clean
  backendNickInvalidReason.value = ''
  try {
    window.localStorage.setItem(NICK_KEY, clean)
  } catch { /* ignore */ }
  addLog(`profile.nick -> ${clean}`, 'info')
  void syncProfilePatch({ nickname: clean })
}

function resetDdzSessionState(clearQueue = true): void {
  ddzIframeReady.value = false
  ddzProcessedMatchKeys.clear()
  ddzRoundFeatures.clear()
  ddzRoundFeatureKeys.clear()
  ddzLocalMatchId = crypto.randomUUID()
  if (clearQueue) {
    pendingDdzLanIncoming = []
  }
}

function resetTankSessionState(): void {
  tankIframeReady.value = false
  tankAwaitingKeyframe = false
  pendingTankFrame = null
  pendingTankInputs.clear()
  tankSoloMatchId = crypto.randomUUID()
  tankProcessedStageKeys.clear()
  tankProcessedMatchKeys.clear()
}

function getDdzControlState(): DdzControlState {
  return {
    paused: effectivePaused.value,
    muted: muted.value,
    stealth: stealthMode.value,
    theme: currentTheme.value,
    hasOverdueLoan: hasOverdueLoan.value
  }
}

function buildCurrentDdzEconomySnapshot() {
  const snap = buildDdzEconomySnapshot(economy.value, hasOverdueLoan.value, Date.now())
  if (ddzRoundFeatures.has('doudizhu_tracker')) {
    snap.tracker.active = true
  }
  return snap
}

function buildCurrentDdzLeaderboard() {
  return buildDdzLeaderboard({
    selfPeerId: selfPeerId.value,
    selfName: nickname.value,
    statsStore: statsStore.value,
    economy: economy.value,
    room: room.value,
    peers: peers.value,
    cloudEntries: isCloudMode.value && cloudState.ddzLeaderboard.length > 0
      ? cloudState.ddzLeaderboard
      : undefined
  })
}

function postToDdzIframe(msg: Record<string, unknown>): boolean {
  if (activePackId.value !== 'ddz' || !packViewRef.value) return false
  return packViewRef.value.postToIframe({ packId: 'ddz', ...msg })
}

function pushDdzControl(): void {
  if (activePackId.value !== 'ddz' || !ddzIframeReady.value) return
  postToDdzIframe({ type: 'ddz:control', control: getDdzControlState() })
}

function pushDdzEconomy(): void {
  if (activePackId.value !== 'ddz' || !ddzIframeReady.value) return
  postToDdzIframe({ type: 'ddz:economy-update', economy: buildCurrentDdzEconomySnapshot() })
}

function pushDdzLeaderboard(): void {
  if (activePackId.value !== 'ddz' || !ddzIframeReady.value) return
  postToDdzIframe({ type: 'ddz:leaderboard', entries: buildCurrentDdzLeaderboard() })
}

async function refreshDdzPackStatus(): Promise<PackStatus | null> {
  const packsApi = window.opsdeckPlugin?.packs
  if (!packsApi) return null
  try {
    const next = await packsApi.status('ddz')
    packStatuses.value = { ...packStatuses.value, ddz: next }
    return next
  } catch {
    return packStatuses.value.ddz ?? null
  }
}

async function refreshTankPackStatus(): Promise<PackStatus | null> {
  const packsApi = window.opsdeckPlugin?.packs
  if (!packsApi) return null
  try {
    const next = await packsApi.status('tank')
    packStatuses.value = { ...packStatuses.value, tank: next }
    return next
  } catch {
    return packStatuses.value.tank ?? null
  }
}

async function refreshAllPackStatuses(): Promise<void> {
  const packsApi = window.opsdeckPlugin?.packs
  if (!packsApi?.list) return
  try {
    const res = await packsApi.list()
    if (!Array.isArray(res?.packs)) return
    const next: Partial<Record<OfflinePackId, PackStatus | null>> = { ...packStatuses.value }
    for (const item of res.packs) {
      if (item && (item.packId === 'pvz1' || item.packId === 'xxl' || item.packId === 'ddz' || item.packId === 'tank')) {
        next[item.packId] = item
      }
    }
    packStatuses.value = next
  } catch { /* ignore non-fatal pack probe errors */ }
}

function onTankBotsChange(e: Event): void {
  tankPrefs.value = saveTankPrefs({ soloBots: Number((e.target as HTMLSelectElement).value) })
  if (!room.value && activeView.value === 'game' && currentGameKey.value === 'tankbattle') {
    void mountGame('tankbattle', { mode: 'solo' })
  }
}

function onTankStageChange(e: Event): void {
  tankPrefs.value = saveTankPrefs({ startStage: Number((e.target as HTMLSelectElement).value) })
  if (!room.value && activeView.value === 'game' && currentGameKey.value === 'tankbattle') void mountGame('tankbattle', { mode: 'solo' })
}

function onTankFriendlyFireChange(e: Event): void {
  tankPrefs.value = saveTankPrefs({ friendlyFire: (e.target as HTMLInputElement).checked })
  if (!room.value && activeView.value === 'game' && currentGameKey.value === 'tankbattle') void mountGame('tankbattle', { mode: 'solo' })
}

function onDdzModeChange(e: Event): void {
  const raw = (e.target as HTMLSelectElement).value
  if (!isDdzMode(raw)) return
  ddzPrefs.value = saveDdzPrefs({ mode: raw })
}

function onDdzDifficultyChange(e: Event): void {
  const raw = (e.target as HTMLSelectElement).value
  if (!isDdzDifficulty(raw)) return
  ddzPrefs.value = saveDdzPrefs({ difficulty: raw })
}

function parseDdzOnlineConfig(initData: unknown, onlineRoom: RoomSnapshot): DdzOnlineConfig {
  const raw = initData && typeof initData === 'object' && !Array.isArray(initData)
    ? (initData as Record<string, unknown>)
    : {}
  const mode: DdzMode = isDdzMode(raw.mode) ? raw.mode : ddzPrefs.value.mode
  const difficulty: DdzDifficulty = isDdzDifficulty(raw.difficulty) ? raw.difficulty : ddzPrefs.value.difficulty
  const hostSeat = typeof raw.hostSeat === 'number' && Number.isInteger(raw.hostSeat) && raw.hostSeat >= 0
    ? raw.hostSeat
    : 0
  const seats = [...onlineRoom.members]
    .sort((a, b) => a.seat - b.seat)
    .map((m) => ({
      seat: m.seat,
      name: m.nickname,
      role: m.role,
      connected: m.connected !== false,
      isAi: Boolean(m.isAi),
      peerId: m.peerId
    }))
  return { mode, difficulty, hostSeat, seats }
}

function buildDdzInitPayload(): DdzInitPayload {
  const selfStats = statsStore.value.byGame.doudizhu
  const wins = selfStats?.wins ?? 0
  const losses = selfStats?.losses ?? 0
  const draws = selfStats?.draws ?? 0
  const stats = {
    gamesPlayed: wins + losses + draws,
    wins,
    losses,
    draws,
    bestScore: selfStats?.bestScore ?? 0,
    lastPlayedAt: selfStats?.lastPlayedAt ?? 0
  }
  const onlineRoom = ddzMountIsOnline
    ? normalizeRoomPerspective(room.value ?? ddzMountRoomSnapshot)
    : null
  if (onlineRoom) {
    const isSpec = onlineRoom.myRole === 'spectator'
    const initData = ddzMountInitData ?? lastOnlineInitData
    const onlineConfig = parseDdzOnlineConfig(initData, onlineRoom)
    return {
      packId: 'ddz',
      type: 'ddz:init',
      mode: 'online',
      myName: nickname.value,
      selfPeerId: selfPeerId.value,
      preferredMode: ddzPrefs.value.mode,
      preferredDifficulty: ddzPrefs.value.difficulty,
      roomId: onlineRoom.roomId,
      roomCode: onlineRoom.roomCode,
      roundId: onlineRoom.roundId ?? 0,
      myRole: onlineRoom.myRole,
      mySeat: onlineRoom.mySeat,
      players: onlineConfig.seats,
      isSpectator: isSpec,
      inRecoveredReplay,
      onlineConfig,
      initData,
      control: getDdzControlState(),
      economy: buildCurrentDdzEconomySnapshot(),
      stats,
      leaderboard: buildCurrentDdzLeaderboard()
    }
  }
  return {
    packId: 'ddz',
    type: 'ddz:init',
    mode: 'solo',
    myName: nickname.value,
    selfPeerId: selfPeerId.value,
    preferredMode: ddzPrefs.value.mode,
    preferredDifficulty: ddzPrefs.value.difficulty,
    roomId: null,
    roomCode: null,
    roundId: 0,
    myRole: 'host',
    mySeat: 0,
    players: [],
    isSpectator: false,
    inRecoveredReplay: false,
    onlineConfig: null,
    initData: null,
    control: getDdzControlState(),
    economy: buildCurrentDdzEconomySnapshot(),
    stats,
    leaderboard: buildCurrentDdzLeaderboard()
  }
}

function activateDdzRoundHelper(feature: HelperFeature): void {
  if (feature !== 'doudizhu_tracker') return
  const key = ddzRoundFeatureKeys.get(feature)
  if (!key || isSpectator.value || ddzRoundFeatures.has(feature)) return
  if (isCloudMode.value || isOfflineDegraded.value) {
    ddzRoundFeatures.add(feature)
    pushDdzEconomy()
    return
  }
  const status = getHelperStatus(economy.value, feature)
  if (status.permanent || status.expiresAt > Date.now() || status.roundPasses <= 0) return
  ddzRoundFeatures.add(feature)
  const next = consumeHelperRoundPassIfNeeded(economy.value, feature)
  economy.value = saveEconomyState({
    ...next,
    helperRoundSession: { ...next.helperRoundSession, [feature]: key }
  })
}

function flushDdzLanIncoming(targetRoundId: number): void {
  if (pendingDdzLanIncoming.length === 0) return
  const queued = pendingDdzLanIncoming
    .filter((item) => item.roundId === 0 || targetRoundId === 0 || item.roundId === targetRoundId)
    .sort((a, b) => a.seq - b.seq)
  pendingDdzLanIncoming = []
  for (const item of queued) {
    if (item.seq > 0 && item.seq <= appliedActionSeq) continue
    const sent = postToDdzIframe({
      type: 'ddz:lan-incoming',
      ...item
    })
    if (!sent) {
      if (pendingDdzLanIncoming.length < 512) {
        pendingDdzLanIncoming.push(item)
      }
      continue
    }
    if (item.seq > appliedActionSeq) appliedActionSeq = item.seq
    recordAppliedAction(item.roundId, item.seq, item.payload, item.actionType)
  }
}

function finalizeDdzReady(): void {
  if (activePackId.value !== 'ddz') return
  ddzIframeReady.value = true
  activateCurrentHelper = activateDdzRoundHelper

  const onlineRoom = ddzMountIsOnline
    ? normalizeRoomPerspective(room.value ?? ddzMountRoomSnapshot)
    : null
  const targetRoundId = onlineRoom?.roundId ?? 0
  if (onlineRoom) {
    ddzMountRoomSnapshot = onlineRoom
    mountedOnlineMeta = {
      roomId: onlineRoom.roomId,
      gameKey: onlineRoom.gameKey,
      role: onlineRoom.myRole,
      seat: onlineRoom.mySeat,
      roundId: targetRoundId
    }
    mountingOnlineRoundId = null
    mountingOnlineMeta = null
  }

  postToDdzIframe(buildDdzInitPayload() as unknown as Record<string, unknown>)

  if (onlineRoom) {
    flushDdzLanIncoming(targetRoundId)
    if (inRecoveredReplay) {
      recoveredReplayMounted = true
      if (recoveredSentinelArrived) {
        finalizeRecoveredReplay()
      }
    } else {
      syncActiveGamePaused()
    }
  } else {
    syncActiveGamePaused()
  }
}

function postToTankIframe(type: string, payload: Record<string, unknown>): boolean {
  if (activePackId.value !== 'tank' || !packViewRef.value) return false
  return packViewRef.value.postToIframe({ source: 'tank-host', type, payload })
}

function syncTankAutopilot(): void {
  const currentRoom = room.value
  if (!tankIframeReady.value || !tankMountIsOnline || !currentRoom || currentRoom.myRole !== 'host') return
  const config = parseTankInitData(tankMountInitData ?? lastOnlineInitData, currentRoom)
  for (let seat = 0; seat < config.seats; seat++) {
    const member = currentRoom.members.find((entry) => entry.seat === seat)
    const active = !member || Boolean(member.isAi) || member.connected === false ||
      (seat === currentRoom.mySeat && personalStealth.value)
    postToTankIframe('tank_event', { event: 'autopilot', seat, active })
  }
}

function requestTankKeyframe(): void {
  const currentRoom = room.value
  if (!tankIframeReady.value || !tankMountIsOnline || !currentRoom || currentRoom.myRole === 'host') return
  if (currentRoom.phase !== 'playing' || inRecoveredReplay) return
  tankAwaitingKeyframe = true
  void onlineClient.sendAction('tank_event', { event: 'sync_req' }).catch(() => undefined)
}

function settleTankEvent(payload: Record<string, unknown>): void {
  if (isSpectator.value || inRecoveredReplay) return
  const event = payload.event
  if (event !== 'stage_clear' && event !== 'game_over') return
  const currentRoom = tankMountIsOnline ? room.value : null
  const matchKey = currentRoom ? `${currentRoom.roomId}:${currentRoom.roundId ?? 0}` : tankSoloMatchId
  const stage = typeof payload.stage === 'number' && Number.isInteger(payload.stage)
    ? Math.max(1, Math.min(35, payload.stage))
    : 1
  if (event === 'stage_clear') {
    const key = `${matchKey}:${stage}`
    if (tankProcessedStageKeys.has(key)) return
    tankProcessedStageKeys.add(key)
    if (isCloudMode.value) {
      void cloudCoopStage(stage)
        .then((res) => {
          if (res.economy) economy.value = res.economy
          if (res.delta > 0) showToast(`第 ${stage} 关守鹰成功 · +${res.delta} 云豆`, 'ok')
        })
        .catch((err) => { showToast(classifyCloudError(err), 'warn') })
      return
    }
    if (isOfflineDegraded.value) return
    const settled = grantCoopStageBeans(economy.value, stage)
    economy.value = settled.state
    if (settled.delta > 0) {
      void syncBalanceToLan(matchKey)
      maybeAutoDeductRepay(settled.delta, '守鹰')
      showToast(`第 ${stage} 关守鹰成功 · +${settled.delta} 云豆`, 'ok')
    }
    return
  }
  if (tankProcessedMatchKeys.has(matchKey)) return
  tankProcessedMatchKeys.add(matchKey)
  const outcome = payload.cleared === true ? 'win' : 'loss'
  const score = Array.isArray(payload.scores)
    ? Number(payload.scores[currentRoom?.mySeat ?? 0]) || 0
    : 0
  if (isCloudMode.value) {
    void ensureAndSettleCloudMatch({
      key: `tankbattle:${matchKey}`,
      gameKey: 'tankbattle',
      mode: currentRoom ? 'online' : 'solo',
      roomRef: currentRoom ? `${currentRoom.roomId}:${currentRoom.roundId ?? 0}` : undefined,
      outcome,
      score: Math.max(0, Math.trunc(score)),
      coop: true
    })
      .then(() => {
        showToast(outcome === 'win' ? '坦克大战守鹰成功' : '坦克大战对局结束', outcome === 'win' ? 'ok' : 'info')
      })
      .catch((err) => { showToast(classifyCloudError(err), 'warn') })
    return
  }
  if (isOfflineDegraded.value) {
    showToast(outcome === 'win' ? '离线试玩：守鹰成功（未同步云端）' : '离线试玩：对局结束（未同步云端）', 'info')
    return
  }
  statsStore.value = recordLocalMatch('tankbattle', '坦克大战', outcome, Math.max(0, Math.trunc(score)))
  economy.value = recordCoopMatch(economy.value, outcome, Boolean(currentRoom))
  void syncBalanceToLan(matchKey)
  showToast(outcome === 'win' ? '坦克大战守鹰成功' : '坦克大战对局结束', outcome === 'win' ? 'ok' : 'info')
}

function finalizeTankReady(): void {
  if (activePackId.value !== 'tank') return
  tankIframeReady.value = true
  const currentRoom = tankMountIsOnline
    ? normalizeRoomPerspective(room.value ?? tankMountRoomSnapshot)
    : null
  if (currentRoom) {
    tankMountRoomSnapshot = currentRoom
    mountedOnlineMeta = {
      roomId: currentRoom.roomId,
      gameKey: currentRoom.gameKey,
      role: currentRoom.myRole,
      seat: currentRoom.mySeat,
      roundId: currentRoom.roundId ?? 0
    }
    mountingOnlineRoundId = null
    mountingOnlineMeta = null
  }
  const config = currentRoom
    ? parseTankInitData(tankMountInitData ?? lastOnlineInitData, currentRoom)
    : {
        engine: 'battle-city' as const,
        v: 1 as const,
        seats: 1 + tankPrefs.value.soloBots,
        mode: (tankPrefs.value.soloBots >= 2 ? 'wide' : 'classic') as 'classic' | 'wide',
        friendlyFire: tankPrefs.value.friendlyFire,
        startStage: tankPrefs.value.startStage
      }
  tankAwaitingKeyframe = Boolean(currentRoom && currentRoom.myRole !== 'host')
  postToTankIframe('init', {
    seat: currentRoom?.myRole === 'spectator' ? config.seats : (currentRoom?.mySeat ?? 0),
    seats: config.seats,
    host: !currentRoom || currentRoom.myRole === 'host',
    spectator: currentRoom?.myRole === 'spectator',
    bots: currentRoom
      ? Math.max(0, config.seats - currentRoom.members.filter((member) => !member.isAi).length)
      : tankPrefs.value.soloBots,
    mode: config.mode,
    friendlyFire: config.friendlyFire,
    startStage: config.startStage,
    members: currentRoom?.members ?? [],
    roomId: currentRoom?.roomId ?? null,
    roundId: currentRoom?.roundId ?? 0
  })
  if (pendingTankFrame?.keyframe === true && currentRoom?.myRole !== 'host') {
    postToTankIframe('frame', pendingTankFrame)
    tankAwaitingKeyframe = false
    pendingTankFrame = null
  }
  if (currentRoom?.myRole === 'host') {
    for (const input of pendingTankInputs.values()) postToTankIframe('input', input)
    pendingTankInputs.clear()
    syncTankAutopilot()
    postToTankIframe('tank_event', { event: 'sync_req' })
  }
  if (currentRoom && inRecoveredReplay) {
    recoveredReplayMounted = true
    if (recoveredSentinelArrived) finalizeRecoveredReplay()
  } else {
    syncActiveGamePaused()
    requestTankKeyframe()
  }
}

function handleTankPackMessage(msg: Record<string, unknown>): void {
  if (activePackId.value !== 'tank' || !isTankPackMessage(msg)) return
  if (msg.type === 'ready') {
    finalizeTankReady()
    return
  }
  if (msg.type === 'tank_event' && !tankMountIsOnline && msg.payload) {
    settleTankEvent(msg.payload)
    return
  }
  const currentRoom = room.value
  if (!tankIframeReady.value || !tankMountIsOnline || !currentRoom || currentRoom.phase !== 'playing') return
  const payload = msg.payload ?? {}
  if (msg.type === 'input') {
    if (currentRoom.myRole === 'spectator' || inRecoveredReplay) return
    const mask = tankInputMask(payload.mask)
    if (mask === null) return
    const seq = typeof payload.seq === 'number' && Number.isSafeInteger(payload.seq) ? payload.seq : 0
    if (currentRoom.myRole === 'host') {
      postToTankIframe('input', { seat: currentRoom.mySeat, mask, seq })
    } else {
      void onlineClient.sendAction('input', { mask, seq }).catch(() => undefined)
    }
    return
  }
  if (msg.type === 'frame') {
    if (currentRoom.myRole !== 'host' || inRecoveredReplay || !payload.frame) return
    void onlineClient.sendAction('frame', payload).catch(() => undefined)
    return
  }
  if (msg.type === 'tank_event') {
    const event = payload.event
    if (event === 'sync_req' && currentRoom.myRole !== 'host') {
      requestTankKeyframe()
      return
    }
    if (typeof event !== 'string' || !['sync_req', 'autopilot', 'pause', 'stage_clear', 'game_over'].includes(event)) return
    if ((event === 'stage_clear' || event === 'game_over' || event === 'pause') && currentRoom.myRole !== 'host') return
    settleTankEvent(payload)
    void onlineClient.sendAction('tank_event', payload).catch(() => undefined)
  }
}

function handleIncomingTankAction(data: {
  fromPeerId: string
  fromSeat: number
  actionType: string
  payload: unknown
  roundId?: number
  replayed?: boolean
}): void {
  const currentRoom = room.value
  if (currentGameKey.value !== 'tankbattle' || !currentRoom || currentRoom.phase !== 'playing') return
  if ((data.roundId ?? 0) > 0 && data.roundId !== currentRoom.roundId) return
  if (data.replayed || inRecoveredReplay || data.fromPeerId === selfPeerId.value) return
  const payload = data.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
  const item = payload as Record<string, unknown>
  if (data.actionType === 'input') {
    if (currentRoom.myRole !== 'host') return
    if (data.fromSeat < 0 || data.fromSeat >= 5) return
    const member = currentRoom.members.find((entry) => entry.seat === data.fromSeat)
    if (!member || member.peerId !== data.fromPeerId || member.isAi) return
    const mask = tankInputMask(item.mask)
    if (mask === null) return
    const input = {
      seat: data.fromSeat,
      mask,
      seq: typeof item.seq === 'number' && Number.isSafeInteger(item.seq) ? item.seq : 0
    }
    if (tankIframeReady.value) postToTankIframe('input', input)
    else pendingTankInputs.set(data.fromSeat, input)
    return
  }
  if (data.actionType === 'frame') {
    if (currentRoom.myRole === 'host' || data.fromPeerId !== currentRoom.hostPeerId || !item.frame) return
    if ((!tankIframeReady.value || tankAwaitingKeyframe) && item.keyframe !== true) return
    if (item.keyframe === true) tankAwaitingKeyframe = false
    if (tankIframeReady.value) postToTankIframe('frame', item)
    else if (item.keyframe === true || pendingTankFrame?.keyframe !== true) pendingTankFrame = item
    return
  }
  if (data.actionType !== 'tank_event' || typeof item.event !== 'string') return
  if (item.event === 'sync_req') {
    if (currentRoom.myRole === 'host' && data.fromPeerId !== currentRoom.hostPeerId) {
      postToTankIframe('tank_event', { event: 'sync_req', seat: data.fromSeat })
    }
  } else if (item.event === 'autopilot') {
    if (currentRoom.myRole !== 'host' || data.fromSeat < 0 || data.fromSeat >= 5) return
    const member = currentRoom.members.find((entry) => entry.seat === data.fromSeat)
    if (member?.peerId !== data.fromPeerId) return
    postToTankIframe('tank_event', { event: 'autopilot', seat: data.fromSeat, active: item.active === true })
  } else if (data.fromPeerId === currentRoom.hostPeerId) {
    settleTankEvent(item)
    postToTankIframe('tank_event', item)
  }
}

function handlePackCustomMessage(msg: Record<string, unknown>): void {
  if (msg.source === 'tank-pack') {
    handleTankPackMessage(msg)
    return
  }
  if (msg.packId !== 'ddz' || activePackId.value !== 'ddz') return
  const msgType = typeof msg.type === 'string' ? msg.type : ''
  switch (msgType) {
    case 'ddz:ready': {
      finalizeDdzReady()
      break
    }
    case 'ddz:pause-support': {
      mountedGameSupportsPause.value = Boolean(msg.supported)
      break
    }
    case 'ddz:match-start': {
      if (isSpectator.value) return
      const dealKey = typeof msg.dealKey === 'string' ? msg.dealKey : ''
      ddzLocalMatchId = crypto.randomUUID()
      const feature: HelperFeature = 'doudizhu_tracker'
      ddzRoundFeatures.delete(feature)
      const onlineRoom = ddzMountIsOnline ? (room.value ?? ddzMountRoomSnapshot) : null
      const roundId = onlineRoom?.roundId ?? 0
      const key = onlineRoom
        ? `${onlineRoom.roomId}:${roundId}:${sha256Hex(dealKey)}`
        : ddzLocalMatchId
      ddzRoundFeatureKeys.set(feature, key)
      if (isCloudMode.value) {
        if (!inRecoveredReplay) {
          void startCloudMatchKey('doudizhu', {
            gameKey: 'doudizhu',
            mode: onlineRoom ? 'online' : 'solo',
            difficulty: ddzPrefs.value.difficulty,
            roomRef: onlineRoom ? `${onlineRoom.roomId}:${roundId}` : undefined,
            feature: hasHelperFeature(economy.value, feature) ? feature : undefined
          })
        }
        pushDdzEconomy()
        break
      }
      if (economy.value.helperRoundSession?.[feature] === key) {
        ddzRoundFeatures.add(feature)
      } else if (!inRecoveredReplay && hasHelperFeature(economy.value, feature)) {
        const status = getHelperStatus(economy.value, feature)
        if (!status.permanent && status.expiresAt <= Date.now() && status.roundPasses > 0) {
          ddzRoundFeatures.add(feature)
        }
        const next = consumeHelperRoundPassIfNeeded(economy.value, feature)
        economy.value = ddzRoundFeatures.has(feature)
          ? saveEconomyState({
              ...next,
              helperRoundSession: { ...next.helperRoundSession, [feature]: key }
            })
          : next
      }
      pushDdzEconomy()
      break
    }
    case 'ddz:request-unlock-tracker': {
      if (!isSpectator.value && !stealthMode.value) {
        unlockFeatureModal.value = 'doudizhu_tracker'
      }
      break
    }
    case 'ddz:match-result': {
      if (isSpectator.value || inRecoveredReplay) return
      const onlineRoom = ddzMountIsOnline && room.value ? room.value : null
      const isOnline = Boolean(onlineRoom)
      const rawMatchKey = typeof msg.matchKey === 'string' ? msg.matchKey.trim() : ''
      const matchKey = rawMatchKey || (onlineRoom ? `${onlineRoom.roomId}:${onlineRoom.roundId ?? 0}` : ddzLocalMatchId)
      if (ddzProcessedMatchKeys.has(matchKey)) {
        const snap = buildCurrentDdzEconomySnapshot()
        postToDdzIframe({
          type: 'ddz:match-result-ack',
          matchKey,
          ok: true,
          duplicate: true,
          beanDelta: 0,
          balanceAfter: economy.value.balance,
          unlockedAchievements: [],
          newlyUnlockedFeatures: [],
          dailySoloRemaining: snap.dailySoloRemaining,
          role: msg.role === 'landlord' || msg.role === 'peasant' ? msg.role : 'peasant',
          isOnline
        })
        return
      }
      const outcome = msg.outcome
      if (outcome !== 'win' && outcome !== 'loss' && outcome !== 'draw') return
      ddzProcessedMatchKeys.add(matchKey)
      const rawScore = Number(msg.score)
      const score = Number.isFinite(rawScore) && rawScore > 0 ? Math.trunc(rawScore) : 0
      const rawDifficulty = msg.difficulty
      const difficulty: 'casual' | 'standard' | 'challenge' | 'master' =
        rawDifficulty === 'casual' || rawDifficulty === 'standard' || rawDifficulty === 'challenge' || rawDifficulty === 'master'
          ? rawDifficulty
          : 'standard'
      const role: 'landlord' | 'peasant' | undefined =
        msg.role === 'landlord' || msg.role === 'peasant' ? msg.role : undefined

      if (isCloudMode.value) {
        void ensureAndSettleCloudMatch({
          key: 'doudizhu',
          gameKey: 'doudizhu',
          mode: isOnline ? 'online' : 'solo',
          difficulty,
          roomRef: onlineRoom ? `${onlineRoom.roomId}:${onlineRoom.roundId ?? 0}` : undefined,
          outcome,
          score,
          isLandlord: role === 'landlord'
        })
          .then((res) => {
            const label = outcome === 'win' ? '胜利' : outcome === 'loss' ? '失利' : '平局'
            const scorePart = score > 0 ? `（得分 ${score}）` : ''
            const beanPart = res.delta > 0 ? ` · +${res.delta} 云豆` : res.delta < 0 ? ` · ${res.delta} 云豆` : ''
            showToast(`已记录：斗地主 ${label}${scorePart}${beanPart}`, outcome === 'loss' ? 'info' : 'ok')
            addLog(`cloud.settle -> doudizhu ${outcome}${scorePart}${beanPart}`, 'ok')
            for (const ach of res.unlockedAchievements) {
              const title = typeof ach === 'string' ? ach : (ach?.title ?? '')
              const reward = typeof ach === 'object' && ach?.reward ? `+${ach.reward} 云豆` : ''
              if (title) showToast(`达成成就「${title}」${reward}`, 'ok')
            }
            for (const feat of res.newlyUnlockedFeatures) {
              showToast(`已永久解锁${helperLabel(feat)}！`, 'ok')
            }
            const ecoSnap = buildCurrentDdzEconomySnapshot()
            postToDdzIframe({
              type: 'ddz:match-result-ack',
              matchKey,
              ok: true,
              outcome,
              beanDelta: res.delta,
              balanceAfter: economy.value.balance,
              unlockedAchievements: res.unlockedAchievements,
              newlyUnlockedFeatures: res.newlyUnlockedFeatures,
              dailySoloRemaining: ecoSnap.dailySoloRemaining,
              role: role ?? 'peasant',
              isOnline
            })
            pushDdzEconomy()
            pushDdzLeaderboard()
          })
          .catch((err) => {
            showToast(classifyCloudError(err), 'warn')
            postToDdzIframe({
              type: 'ddz:match-result-ack',
              matchKey,
              ok: false,
              error: classifyCloudError(err),
              role: role ?? 'peasant',
              isOnline
            })
          })
        break
      }

      if (isOfflineDegraded.value) {
        const ecoSnap = buildCurrentDdzEconomySnapshot()
        postToDdzIframe({
          type: 'ddz:match-result-ack',
          matchKey,
          ok: true,
          outcome,
          beanDelta: 0,
          balanceAfter: economy.value.balance,
          unlockedAchievements: [],
          newlyUnlockedFeatures: [],
          dailySoloRemaining: ecoSnap.dailySoloRemaining,
          role: role ?? 'peasant',
          isOnline
        })
        showToast('离线只读模式：本局结果仅临时展示，未同步至云端', 'info')
        break
      }

      statsStore.value = recordLocalMatch('doudizhu', '斗地主', outcome, score)
      const settled = settleMatchBeans(economy.value, {
        gameKey: 'doudizhu',
        outcome,
        isOnline,
        score,
        difficulty,
        role
      })
      economy.value = settled.state
      const matchId = onlineRoom ? `${onlineRoom.roomId}:${onlineRoom.roundId ?? 0}` : matchKey
      void syncBalanceToLan(matchId).then(() => refreshLoanLedger())

      const label = outcome === 'win' ? '胜利' : outcome === 'loss' ? '失利' : '平局'
      const scorePart = score > 0 ? `（得分 ${score}）` : ''
      const beanPart = settled.delta > 0 ? ` · +${settled.delta} 云豆` : settled.delta < 0 ? ` · ${settled.delta} 云豆` : ''
      showToast(`已记录：斗地主 ${label}${scorePart}${beanPart}`, outcome === 'loss' ? 'info' : 'ok')
      addLog(`stats.save -> doudizhu ${outcome}${scorePart}${beanPart}`, 'ok')
      for (const ach of settled.unlockedAchievements) {
        showToast(`达成成就「${ach.title}」+${ach.reward} 云豆`, 'ok')
      }
      for (const feat of settled.newlyUnlockedFeatures) {
        showToast(`已永久解锁${helperLabel(feat)}！`, 'ok')
      }
      maybeAutoDeductRepay(settled.delta)

      const ecoSnap = buildCurrentDdzEconomySnapshot()
      postToDdzIframe({
        type: 'ddz:match-result-ack',
        matchKey,
        ok: true,
        outcome,
        beanDelta: settled.delta,
        balanceAfter: economy.value.balance,
        unlockedAchievements: settled.unlockedAchievements,
        newlyUnlockedFeatures: settled.newlyUnlockedFeatures,
        dailySoloRemaining: ecoSnap.dailySoloRemaining,
        role: role ?? 'peasant',
        isOnline
      })
      pushDdzEconomy()
      pushDdzLeaderboard()
      break
    }
    case 'ddz:open-lan-lobby': {
      const patch: Partial<{ mode: DdzMode; difficulty: DdzDifficulty }> = {}
      if (isDdzMode(msg.preferredMode)) patch.mode = msg.preferredMode
      if (isDdzDifficulty(msg.preferredDifficulty)) patch.difficulty = msg.preferredDifficulty
      if (patch.mode || patch.difficulty) {
        ddzPrefs.value = saveDdzPrefs(patch)
      }
      activeSide.value = 'online'
      activeView.value = 'game'
      currentGameKey.value = 'doudizhu'
      onlineCreateGameKey.value = 'doudizhu'
      currentMode.value = 'online'
      if (!room.value) {
        personalStealth.value = false
        statusBanner.value = '局域网联机 · 可创建斗地主房间或等待邀请'
      }
      void refreshDdzPackStatus()
      break
    }
    case 'ddz:request-leaderboard': {
      pushDdzLeaderboard()
      break
    }
    case 'ddz:stats-update': {
      // 战绩与云豆仅通过 ddz:match-result 统一结算，忽略直接改写胜场。
      break
    }
    case 'ddz:lan-intent': {
      const curRoom = room.value
      if (
        !ddzMountIsOnline ||
        !curRoom ||
        curRoom.phase !== 'playing' ||
        isSpectator.value ||
        effectivePaused.value ||
        inRecoveredReplay
      ) return
      const activeRoundId = curRoom.roundId ?? 0
      if (msg.roomId !== undefined && msg.roomId !== curRoom.roomId) return
      if (msg.roundId !== undefined && Number(msg.roundId) !== activeRoundId) return
      roundHasLocalAction = true
      void onlineClient.sendAction('ddz_intent', msg.payload).catch(() => undefined)
      break
    }
    case 'ddz:lan-event': {
      const curRoom = room.value
      if (
        !ddzMountIsOnline ||
        !curRoom ||
        curRoom.phase !== 'playing' ||
        !isHost.value ||
        inRecoveredReplay
      ) return
      const activeRoundId = curRoom.roundId ?? 0
      if (msg.roomId !== undefined && msg.roomId !== curRoom.roomId) return
      if (msg.roundId !== undefined && Number(msg.roundId) !== activeRoundId) return
      roundHasLocalAction = true
      void onlineClient.sendAction('ddz_event', msg.payload).catch(() => undefined)
      break
    }
    case 'ddz:lan-chat': {
      const curRoom = room.value
      if (!ddzMountIsOnline || !curRoom || curRoom.phase !== 'playing' || inRecoveredReplay) return
      const activeRoundId = curRoom.roundId ?? 0
      if (msg.roomId !== undefined && msg.roomId !== curRoom.roomId) return
      if (msg.roundId !== undefined && Number(msg.roundId) !== activeRoundId) return
      const voiceIndex = Number(msg.voiceIndex)
      if (!Number.isFinite(voiceIndex)) return
      void onlineClient.sendAction('ddz_chat', {
        voiceIndex,
        seat: curRoom.mySeat ?? 0
      }).catch(() => undefined)
      break
    }
    case 'ddz:leave-room': {
      if (room.value) {
        if (isHost.value && room.value.phase === 'playing') {
          void handleEndGame()
        } else {
          void doLeaveRoom(false)
        }
      } else {
        activeSide.value = 'explorer'
        statusBanner.value = formatPackStatusBanner('ddz', packStatuses.value.ddz ?? null)
      }
      break
    }
    case 'ddz:restart-online': {
      if (isHost.value && room.value?.phase === 'playing') {
        void restartOnlineGame()
      }
      break
    }
    default:
      break
  }
}

watch(
  [effectivePaused, muted, stealthMode, currentTheme, hasOverdueLoan],
  () => {
    pushDdzControl()
  }
)

watch(personalStealth, (active) => {
  const currentRoom = room.value
  if (!tankIframeReady.value || !tankMountIsOnline || !currentRoom || currentRoom.phase !== 'playing') return
  if (currentRoom.myRole === 'host') {
    postToTankIframe('tank_event', { event: 'autopilot', seat: currentRoom.mySeat, active })
  } else if (currentRoom.myRole === 'guest') {
    void onlineClient.sendAction('tank_event', { event: 'autopilot', active }).catch(() => undefined)
  }
})

watch(
  () => room.value?.members.map((member) => `${member.seat}:${member.connected}:${Boolean(member.isAi)}`).join('|') ?? '',
  syncTankAutopilot
)

watch(
  [economy, hasOverdueLoan],
  () => {
    pushDdzEconomy()
  }
)

watch(
  activePackId,
  (next, prev) => {
    if (prev === 'ddz' && next !== 'ddz') {
      resetDdzSessionState(true)
      ddzMountIsOnline = false
      ddzMountInitData = null
      ddzMountRoomSnapshot = null
    }
    if (prev === 'tank' && next !== 'tank') {
      resetTankSessionState()
      tankMountIsOnline = false
      tankMountInitData = null
      tankMountRoomSnapshot = null
    }
  }
)

watch(
  () => room.value?.gameKey ?? null,
  (gameKey) => {
    if (gameKey === 'doudizhu' && packsSupported.value) {
      void refreshDdzPackStatus()
    }
    if (gameKey === 'tankbattle' && packsSupported.value) {
      void refreshTankPackStatus()
    }
  }
)

function destroyActiveGame(cancelInFlight = true): void {
  activateCurrentHelper = null
  if (cancelInFlight) {
    mountSeq++
    mountingOnlineRoundId = null
    mountingOnlineMeta = null
    resetDdzSessionState(true)
    ddzMountIsOnline = false
    ddzMountInitData = null
    ddzMountRoomSnapshot = null
    resetTankSessionState()
    tankMountIsOnline = false
    tankMountInitData = null
    tankMountRoomSnapshot = null
  } else {
    ddzIframeReady.value = false
    ddzProcessedMatchKeys.clear()
    ddzRoundFeatures.clear()
    ddzRoundFeatureKeys.clear()
    resetTankSessionState()
  }
  mountedGameSupportsPause.value = false
  if (activeInstance) {
    try {
      activeInstance.setPaused?.(true)
    } catch { /* ignore */ }
    try {
      activeInstance.destroy?.()
    } catch { /* ignore */ }
    activeInstance = null
  }
  mountedOnlineMeta = null
}

async function mountGame(
  gameKey: string,
  options?: { mode?: GameMode; roomSnapshot?: RoomSnapshot | null; initData?: unknown }
): Promise<void> {
  const prevDdzReady = Boolean(ddzIframeReady.value && activePackId.value === 'ddz' && packViewRef.value)
  const prevTankReady = Boolean(tankIframeReady.value && activePackId.value === 'tank' && packViewRef.value)
  const prevOnlineMeta = mountedOnlineMeta ?? mountingOnlineMeta
  const seq = ++mountSeq
  destroyActiveGame(false)

  const meta = GAMES_BY_KEY[gameKey]
  if (!meta) return
  activeView.value = 'game'
  currentGameKey.value = gameKey
  persistLastGameKey(gameKey)

  if (options?.mode) {
    currentMode.value = options.mode
  } else if (meta.soloOnly) {
    currentMode.value = 'solo'
  } else if (currentMode.value === 'solo') {
    currentMode.value = 'ai'
  }
  syncBodyFlags()
  setExtraButton(null)

  const gamePackId = PACK_ID_BY_GAME_KEY[gameKey]
  if (gamePackId && packsSupported.value) {
    const packCfg = OFFLINE_PACKS[gamePackId]
    const isOnlinePackMount = Boolean(packCfg.supportsOnline && (options?.mode === 'online' || room.value))
    if (isOnlinePackMount) {
      const onlineRoom = normalizeRoomPerspective(options?.roomSnapshot ?? room.value)
      if (onlineRoom) {
        room.value = onlineRoom
        currentMode.value = 'online'
        const targetRoundId = onlineRoom.roundId ?? 0
        const isSameRoundRemount = Boolean(
          prevOnlineMeta &&
          prevOnlineMeta.roomId === onlineRoom.roomId &&
          prevOnlineMeta.roundId === targetRoundId
        )
        const isSameRoomLive = Boolean(
          (gamePackId === 'tank' ? prevTankReady : prevDdzReady) &&
          prevOnlineMeta &&
          prevOnlineMeta.roomId === onlineRoom.roomId
        )
        if (!isSameRoundRemount) {
          pendingDdzLanIncoming = []
          pendingTankFrame = null
          pendingTankInputs.clear()
        }
        mountingOnlineRoundId = targetRoundId
        mountingOnlineMeta = {
          roomId: onlineRoom.roomId,
          gameKey: onlineRoom.gameKey,
          role: onlineRoom.myRole,
          seat: onlineRoom.mySeat,
          roundId: targetRoundId
        }
        if (options?.initData !== undefined) lastOnlineInitData = options.initData
        if (gamePackId === 'ddz') {
          ddzMountIsOnline = true
          ddzMountRoomSnapshot = onlineRoom
          ddzMountInitData = options?.initData ?? lastOnlineInitData
        } else if (gamePackId === 'tank') {
          tankMountIsOnline = true
          tankMountRoomSnapshot = onlineRoom
          tankMountInitData = options?.initData ?? lastOnlineInitData
        }
        ddzLocalMatchId = crypto.randomUUID()
        unloadOtherGames(null)
        if (stageRef.value) stageRef.value.innerHTML = ''
        statusBanner.value = formatPackStatusBanner(gamePackId, packStatuses.value[gamePackId] ?? null, true)
        syncBodyFlags()
        addLog(`module.pack -> ${gamePackId} (online round=${targetRoundId}, role=${onlineRoom.myRole})`, 'info')
        if (gamePackId === 'ddz') void refreshDdzPackStatus()
        if (gamePackId === 'tank') void refreshTankPackStatus()
        if (isSameRoomLive) {
          if (gamePackId === 'tank') finalizeTankReady()
          else finalizeDdzReady()
        }
        return
      }
    }
    const isSoloPackMount =
      (packCfg.allowFallbackClassic === false || !packFallbackFlags.value[gamePackId]) &&
      options?.mode !== 'online' &&
      !room.value
    if (isSoloPackMount) {
      currentMode.value = 'solo'
      resetOnlineRoundTracking()
      if (gamePackId === 'ddz') {
        ddzMountIsOnline = false
        ddzMountInitData = null
        ddzMountRoomSnapshot = null
        resetDdzSessionState(true)
      } else if (gamePackId === 'tank') {
        tankMountIsOnline = false
        tankMountInitData = null
        tankMountRoomSnapshot = null
        resetTankSessionState()
      }
      unloadOtherGames(null)
      if (stageRef.value) stageRef.value.innerHTML = ''
      statusBanner.value = formatPackStatusBanner(gamePackId, packStatuses.value[gamePackId] ?? null, true)
      syncBodyFlags()
      addLog(`module.pack -> ${gamePackId} (offline pack view)`, 'info')
      if (gamePackId === 'tank' && prevTankReady) void nextTick(finalizeTankReady)
      return
    }
  }

  unloadOtherGames(gameKey)

  const onlineRoom = currentMode.value === 'online'
    ? normalizeRoomPerspective(options?.roomSnapshot ?? room.value)
    : null
  const isOnlineMatch = Boolean(currentMode.value === 'online' && onlineRoom)
  const targetRoundId = isOnlineMatch && onlineRoom ? (onlineRoom.roundId ?? 0) : 0
  // 在 await loadGameScript 之前同步登记挂载中元数据，避免加载期间丢失重放动作或被 room_state 覆盖。
  if (isOnlineMatch && onlineRoom) {
    room.value = onlineRoom
    mountingOnlineRoundId = targetRoundId
    mountingOnlineMeta = {
      roomId: onlineRoom.roomId,
      gameKey: onlineRoom.gameKey,
      role: onlineRoom.myRole,
      seat: onlineRoom.mySeat,
      roundId: targetRoundId
    }
    if (options?.initData !== undefined) {
      lastOnlineInitData = options.initData
    }
  } else {
    resetOnlineRoundTracking()
  }

  const stage = stageRef.value
  if (!stage) {
    if (seq === mountSeq) {
      mountingOnlineRoundId = null
      mountingOnlineMeta = null
    }
    return
  }
  stage.innerHTML = `<div class="lobby-empty" style="padding:36px;">正在按需加载 ${meta.title}...</div>`

  try {
    await loadGameScript(gameKey)
    if (seq !== mountSeq) return

    const initData = isOnlineMatch
      ? (options?.initData !== undefined ? options.initData : lastOnlineInitData)
      : generateGameInitData(gameKey)

    stage.innerHTML = ''
    if (!meta.factoryName) {
      throw new Error(`该游戏由离线资源包提供（${meta.title}）`)
    }
    const factory = window.Games?.[meta.factoryName]
    if (typeof factory !== 'function') {
      throw new Error(`游戏工厂函数缺失: ${meta.factoryName}`)
    }

    const members = onlineRoom ? [...onlineRoom.members].sort((a, b) => a.seat - b.seat) : []
    const realMemberName = (seat: number): string | null => {
      const m = members.find((item) => item.seat === seat)
      if (!m || m.isAi) return null
      return m.nickname
    }

    let resultReported = false
    let localMatchId = crypto.randomUUID()
    const roundFeatures = new Set<HelperFeature>()
    const roundFeatureKeys = new Map<HelperFeature, string>()
    const notifyLocalMatchStart = () => {
      resultReported = false
      localMatchId = crypto.randomUUID()
      if (isCloudMode.value && !isOnlineMatch && !inRecoveredReplay) {
        void startCloudMatchKey(gameKey, {
          gameKey,
          mode: 'solo',
          difficulty: 'standard'
        })
      }
    }
    if (isCloudMode.value && !inRecoveredReplay && !(isOnlineMatch && onlineRoom?.myRole === 'spectator')) {
      void startCloudMatchKey(gameKey, {
        gameKey,
        mode: isOnlineMatch ? 'online' : 'solo',
        difficulty: 'standard',
        roomRef: isOnlineMatch && onlineRoom ? `${onlineRoom.roomId}:${targetRoundId}` : undefined
      })
    }
    const isSpecMount = Boolean(isOnlineMatch && onlineRoom && onlineRoom.myRole === 'spectator')
    const ctx = {
      container: stage,
      mode: currentMode.value,
      role: isOnlineMatch && onlineRoom ? onlineRoom.myRole : 'host',
      myRole: isOnlineMatch && onlineRoom ? onlineRoom.myRole : 'host',
      myName: nickname.value,
      seat: isSpecMount ? 0 : isOnlineMatch && onlineRoom ? onlineRoom.mySeat : 0,
      isSpectator: () => Boolean(isSpectator.value || isSpecMount),
      hostName: isOnlineMatch
        ? (realMemberName(0) || members.find((m) => m.role === 'host')?.nickname || nickname.value)
        : nickname.value,
      guestName: isOnlineMatch ? realMemberName(1) : 'Player 2',
      guest2Name: isOnlineMatch ? realMemberName(2) : null,
      guest3Name: isOnlineMatch ? realMemberName(3) : null,
      players: isOnlineMatch
        ? members.map((m) => ({
            seat: m.seat,
            name: m.nickname,
            nickname: m.nickname,
            role: m.role,
            connected: m.connected !== false,
            isAi: Boolean(m.isAi),
            peerId: m.peerId
          }))
        : [],
      roomCode: isOnlineMatch && onlineRoom ? onlineRoom.roomCode : null,
      opponentJoined: true,
      initData,
      setStatus: (text: string) => { statusBanner.value = text },
      setExtraButton,
      log: (text: string, level = 'info') => {
        const normalized: LogEntry['level'] =
          level === 'ok' || level === 'warn' || level === 'err' ? level : 'info'
        addLog(text, normalized)
      },
      sendAction: async (payload: unknown, actionType?: string) => {
        if (!isOnlineMatch || !onlineClient.supported || !onlineRoom) return false
        if ((isSpectator.value || isSpecMount) && actionType !== CHAT_ACTION_TYPE) return false
        if (seq !== mountSeq) return false
        if (!room.value || room.value.roomId !== onlineRoom.roomId) return false
        if ((room.value.roundId ?? 0) !== targetRoundId) return false
        if (effectivePaused.value || inRecoveredReplay) return false
        roundHasLocalAction = true
        try {
          const res = await onlineClient.sendAction(actionType || 'move', payload)
          return Boolean(res?.ok)
        } catch {
          return false
        }
      },
      notifyMatchStart: notifyLocalMatchStart,
      reportResult: (outcome: MatchOutcome, score = 0) => {
        if (seq !== mountSeq || isSpecMount || inRecoveredReplay || resultReported) return
        resultReported = true
        reportResult(outcome, score)
        const matchId = isOnlineMatch && onlineRoom ? onlineRoom.roomId + ':' + targetRoundId : localMatchId
        void syncBalanceToLan(matchId).then(() => refreshLoanLedger())
      },
      isStealth: () => stealthMode.value,
      isMuted: () => muted.value,
      getTheme: () => currentTheme.value,
      economy: {
        hasFeature: (feature: HelperFeature) => roundFeatures.has(feature) || hasHelperFeature(economy.value, feature),
        requestUnlock: async (feature: HelperFeature) => {
          unlockFeatureModal.value = feature
          return false
        },
        consumeUndoTicket: (_gameKey: string) => {
          if (seq !== mountSeq || isSpecMount || loanBusy.value) return false
          if (approvedPaidUndoMount !== seq) {
            paidUndoRequest.value = { mount: seq, gameKey: _gameKey }
            return false
          }
          approvedPaidUndoMount = -1
          if (isCloudMode.value) {
            return true
          }
          const res = purchaseBoardUndo(economy.value, hasOverdueLoan.value)
          if (!res.ok) {
            showToast(res.reason || '云豆不足，无法悔棋', 'warn')
            return false
          }
          economy.value = res.state
          syncBalanceToLan()
          showToast(`已使用 ${HELPER_COSTS.board_undo.single} 云豆购买悔棋`, 'info')
          return true
        },
        notifyMatchStart: (feature: HelperFeature, dealKey?: string) => {
          if (seq !== mountSeq || isSpecMount) return
          notifyLocalMatchStart()
          roundFeatures.delete(feature)
          const key = isOnlineMatch && onlineRoom
            ? onlineRoom.roomId + ':' + targetRoundId + ':' + sha256Hex(dealKey || '') : localMatchId
          roundFeatureKeys.set(feature, key)
          if (isCloudMode.value) {
            if (!inRecoveredReplay) {
              void startCloudMatchKey(gameKey, {
                gameKey,
                mode: isOnlineMatch ? 'online' : 'solo',
                difficulty: 'standard',
                roomRef: isOnlineMatch && onlineRoom ? `${onlineRoom.roomId}:${targetRoundId}` : undefined,
                feature: hasHelperFeature(economy.value, feature) ? feature : undefined
              })
            }
            if (hasHelperFeature(economy.value, feature)) roundFeatures.add(feature)
            return
          }
          if (isOfflineDegraded.value) return
          if (economy.value.helperRoundSession?.[feature] === key) {
            roundFeatures.add(feature)
            return
          }
          if (inRecoveredReplay || !hasHelperFeature(economy.value, feature)) return
          const status = getHelperStatus(economy.value, feature)
          if (!status.permanent && status.expiresAt <= Date.now() && status.roundPasses > 0) roundFeatures.add(feature)
          const next = consumeHelperRoundPassIfNeeded(economy.value, feature)
          economy.value = roundFeatures.has(feature)
            ? saveEconomyState({ ...next, helperRoundSession: { ...next.helperRoundSession, [feature]: key } }) : next
        }
      }
    }

    activateCurrentHelper = (feature) => {
      const key = roundFeatureKeys.get(feature)
      if (!key || seq !== mountSeq || isSpecMount || roundFeatures.has(feature)) return
      if (isCloudMode.value || isOfflineDegraded.value) {
        roundFeatures.add(feature)
        return
      }
      const status = getHelperStatus(economy.value, feature)
      if (status.permanent || status.expiresAt > Date.now() || status.roundPasses <= 0) return
      roundFeatures.add(feature)
      const next = consumeHelperRoundPassIfNeeded(economy.value, feature)
      economy.value = saveEconomyState({ ...next, helperRoundSession: { ...next.helperRoundSession, [feature]: key } })
    }
    activeInstance = factory(ctx) as LegacyGameInstance
    mountedGameSupportsPause.value = typeof activeInstance?.setPaused === 'function'
    if (inRecoveredReplay || effectivePaused.value) {
      try {
        activeInstance?.setPaused?.(true)
      } catch { /* ignore */ }
    }
    mountedOnlineMeta = isOnlineMatch && onlineRoom
      ? {
          roomId: onlineRoom.roomId,
          gameKey: onlineRoom.gameKey,
          role: onlineRoom.myRole,
          seat: onlineRoom.mySeat,
          roundId: targetRoundId
        }
      : null
    if (isOnlineMatch && onlineRoom) {
      mountingOnlineRoundId = null
      mountingOnlineMeta = null
      const queued = pendingReplayActions
        .filter((item) => item.roundId === 0 || targetRoundId === 0 || item.roundId === targetRoundId)
        .sort((a, b) => a.seq - b.seq)
      pendingReplayActions = []
      for (const item of queued) {
        if (item.seq > 0 && item.seq <= appliedActionSeq) continue
        try {
          const res = activeInstance?.onRemoteAction?.(item.payload, item.actionType) as unknown
          if (res === false) {
            handleReplayFailure('onRemoteAction returned false', item.seq, seq)
            return
          }
          if (item.seq > appliedActionSeq) appliedActionSeq = item.seq
          recordAppliedAction(item.roundId, item.seq, item.payload, item.actionType)
        } catch (err) {
          handleReplayFailure(err instanceof Error ? err.message : String(err), item.seq, seq)
          return
        }
      }
      if (inRecoveredReplay) {
        recoveredReplayMounted = true
        if (recoveredSentinelArrived) {
          finalizeRecoveredReplay()
        }
      } else {
        syncActiveGamePaused()
      }
    } else {
      syncActiveGamePaused()
    }
    syncBodyFlags()
    addLog(`module.load -> ${meta.script ?? gameKey} (${meta.title}) [${currentMode.value}]`, 'ok')
  } catch (err) {
    if (seq === mountSeq) {
      mountingOnlineRoundId = null
      mountingOnlineMeta = null
    }
    const message = err instanceof Error ? err.message : String(err)
    if (stageRef.value) {
      stageRef.value.innerHTML = `<div class="lobby-empty" style="padding:36px;color:#f87171;">加载失败: ${message}</div>`
    }
    addLog(`module.error -> ${gameKey}: ${message}`, 'err')
  }
}

function returnToHomeState(bannerText = '首页', syncPresence = true): void {
  const wasLounge = currentGameKey.value === LOUNGE_GAME_KEY
  pendingSwitchGameKey.value = null
  pendingSwitchMode.value = null
  pendingSwitchHome.value = false
  personalStealth.value = false
  activeView.value = 'home'
  currentMode.value = 'ai'
  soloGameActive.value = false
  packFallbackFlags.value = {}
  if (wasLounge) currentGameKey.value = lastPlayedGameKey.value || 'gomoku'
  destroyActiveGame(true)
  unloadOtherGames(null)
  if (stageRef.value) stageRef.value.innerHTML = ''
  setExtraButton(null)
  statusBanner.value = bannerText
  syncBodyFlags()
  syncDesiredGameBgm()
  if (syncPresence) syncProfileStatus()
}

function goHome(): void {
  unlockAudio()
  if (room.value) {
    personalStealth.value = false
    pendingSwitchGameKey.value = null
    pendingSwitchMode.value = null
    pendingSwitchHome.value = true
    return
  }
  if (isHomeView.value && !stealthMode.value) return
  returnToHomeState()
}

async function performSwitchGame(gameKey: string): Promise<void> {
  pendingSwitchGameKey.value = null
  pendingSwitchMode.value = null
  pendingSwitchHome.value = false
  personalStealth.value = false
  if (room.value) {
    await doLeaveRoom(true)
  }
  if (gameKey !== currentGameKey.value) {
    packFallbackFlags.value = {}
  }
  const meta = GAMES_BY_KEY[gameKey]
  const nextMode: GameMode = meta?.soloOnly ? 'solo' : 'ai'
  activeView.value = 'game'
  soloGameActive.value = true
  void mountGame(gameKey, { mode: nextMode })
  syncProfileStatus()
}

async function performSwitchMode(mode: 'ai' | 'local'): Promise<void> {
  pendingSwitchGameKey.value = null
  pendingSwitchMode.value = null
  pendingSwitchHome.value = false
  personalStealth.value = false
  const wasLounge = currentGameKey.value === LOUNGE_GAME_KEY
  if (room.value) {
    await doLeaveRoom(true)
  }
  const targetGame = wasLounge ? (lastPlayedGameKey.value || 'gomoku') : currentGameKey.value
  activeView.value = 'game'
  currentGameKey.value = targetGame
  currentMode.value = mode
  soloGameActive.value = true
  void mountGame(targetGame, { mode })
  syncProfileStatus()
}

function handleConfirmPendingSwitch(): void {
  if (pendingSwitchHome.value) {
    pendingSwitchHome.value = false
    void doLeaveRoom(false)
    return
  }
  if (pendingSwitchGameKey.value) {
    void performSwitchGame(pendingSwitchGameKey.value)
    return
  }
  if (pendingSwitchMode.value) {
    void performSwitchMode(pendingSwitchMode.value)
  }
}

function cancelPendingSwitch(): void {
  pendingSwitchGameKey.value = null
  pendingSwitchMode.value = null
  pendingSwitchHome.value = false
}

function formatPackStatusBanner(packId: OfflinePackId, next: PackStatus | null, isMountDefault = false): string {
  const cfg = OFFLINE_PACKS[packId]
  if (!next) return cfg.title
  if (next.state === 'installed') {
    return next.installedVersion ? `${cfg.gameName} · 离线包 v${next.installedVersion}` : cfg.title
  }
  if (isMountDefault) return cfg.title
  if (next.state === 'downloading') {
    const pct = next.totalBytes > 0 ? ` ${Math.min(100, Math.round((next.downloadedBytes / next.totalBytes) * 100))}%` : ''
    return `${cfg.gameName} · 离线包下载中${pct}`
  }
  if (next.state === 'verifying') {
    return `${cfg.gameName} · 离线包校验中…`
  }
  if (next.state === 'extracting') {
    return `${cfg.gameName} · 离线包解压中…`
  }
  if (next.state === 'error') {
    return next.installedVersion
      ? `${cfg.gameName} · 离线包 v${next.installedVersion}（更新失败）`
      : `${cfg.gameName} · 离线包异常`
  }
  return `${cfg.gameName} · 未安装离线包`
}

function handlePackFallbackClassic(packId: OfflinePackId): void {
  if (OFFLINE_PACKS[packId].allowFallbackClassic === false) return
  packFallbackFlags.value = { ...packFallbackFlags.value, [packId]: true }
  void mountGame(OFFLINE_PACKS[packId].gameKey, { mode: 'solo' })
}

function handleUsePack(packId: OfflinePackId): void {
  packFallbackFlags.value = { ...packFallbackFlags.value, [packId]: false }
  void mountGame(OFFLINE_PACKS[packId].gameKey, { mode: 'solo' })
}

function handlePackStatusChange(next: PackStatus | null, packId: OfflinePackId): void {
  packStatuses.value = { ...packStatuses.value, [packId]: next }
  if (packId === 'ddz' && (!next || (next.state !== 'installed' && !next.installedVersion))) {
    ddzIframeReady.value = false
  }
  if (packId === 'tank' && (!next || (next.state !== 'installed' && !next.installedVersion))) {
    resetTankSessionState()
  }
  if (activePackId.value !== packId || !next) return
  statusBanner.value = formatPackStatusBanner(packId, next)
}

function handlePackDrawerChange(open: boolean, packId: OfflinePackId): void {
  if (activePackId.value !== packId) return
  packDrawerOpen.value = open
}

function togglePackDrawerFromToolbar(): void {
  packViewRef.value?.toggleDrawer()
}

function onTerminalTabsClick(): void {
  if (!terminalToggleable.value) return
  terminalExpanded.value = !terminalExpanded.value
}

watch(activePackId, () => {
  packDrawerOpen.value = false
})

function selectGame(gameKey: string): void {
  unlockAudio()
  if (activeView.value === 'game' && gameKey === currentGameKey.value && !stealthMode.value) return
  if (room.value && room.value.gameKey !== gameKey) {
    pendingSwitchHome.value = false
    pendingSwitchMode.value = null
    pendingSwitchGameKey.value = gameKey
    return
  }
  if (room.value && room.value.gameKey === gameKey) {
    activeView.value = 'game'
    personalStealth.value = false
    syncBodyFlags()
    return
  }
  pendingSwitchHome.value = false
  personalStealth.value = false
  activeView.value = 'game'
  if (!room.value) soloGameActive.value = true
  if (gameKey !== currentGameKey.value) {
    packFallbackFlags.value = {}
  }
  void mountGame(gameKey, room.value ? { mode: 'online', roomSnapshot: room.value } : undefined)
  syncBodyFlags()
  syncProfileStatus()
}

function selectMode(mode: 'ai' | 'local' | 'online'): void {
  unlockAudio()
  if (isSoloOnly.value && mode !== 'online' && !isHomeView.value) return
  if (mode === 'online') {
    activeSide.value = 'online'
    if (!isHomeView.value && isOnlineSupported(currentGameKey.value)) {
      currentMode.value = 'online'
      if (!room.value) {
        statusBanner.value = '局域网联机 · 可创建房间或等待邀请'
      }
    }
    return
  }
  if (room.value) {
    pendingSwitchHome.value = false
    pendingSwitchGameKey.value = null
    pendingSwitchMode.value = mode
    return
  }
  const targetKey = isHomeView.value ? (lastPlayedGameKey.value || currentGameKey.value) : currentGameKey.value
  activeView.value = 'game'
  currentMode.value = mode
  void mountGame(targetKey, { mode })
  syncBodyFlags()
}

function handleUndo(): void {
  if (currentMode.value === 'online' || effectivePaused.value || isSpectator.value) return
  try {
    activeInstance?.undo?.()
  } catch { /* ignore */ }
}

async function confirmPaidUndo(): Promise<void> {
  const pending = paidUndoRequest.value
  paidUndoRequest.value = null
  if (!pending || pending.mount !== mountSeq || pending.gameKey !== currentGameKey.value
    || currentMode.value === 'online' || effectivePaused.value || isSpectator.value || loanBusy.value) return
  if (isCloudMode.value) {
    loanBusy.value = true
    try {
      const res = await cloudUndo(pending.gameKey)
      if (!res.ok) {
        showToast(res.error || '云豆不足，无法悔棋', 'warn')
        return
      }
      if (res.economy) economy.value = res.economy
      showToast(`已使用 ${HELPER_COSTS.board_undo.single} 云豆购买悔棋`, 'info')
      pushDdzEconomy()
    } catch (err) {
      showToast(classifyCloudError(err), 'warn')
      return
    } finally {
      loanBusy.value = false
    }
  } else if (isOfflineDegraded.value) {
    showToast('当前处于离线只读模式，暂不可消耗云豆悔棋', 'warn')
    return
  }
  approvedPaidUndoMount = pending.mount
  try {
    activeInstance?.undo?.()
  } finally {
    approvedPaidUndoMount = -1
  }
}

async function buildStartInitData(gameKey: string): Promise<unknown> {
  if (gameKey === 'tankbattle' && room.value) {
    return buildTankInitData(room.value, tankPrefs.value)
  }
  if (gameKey === 'doudizhu') {
    const prefs = ddzPrefs.value
    const seats = sortedMembers.value.map((m) => ({
      seat: m.seat,
      name: m.nickname,
      role: m.role,
      connected: m.connected !== false,
      isAi: Boolean(m.isAi),
      peerId: m.peerId
    }))
    return {
      engine: 'midnight-parlor',
      v: 1,
      mode: prefs.mode,
      difficulty: prefs.difficulty,
      hostSeat: 0,
      seats
    }
  }
  try {
    await loadGameScript(gameKey)
    const generated = generateGameInitData(gameKey)
    if (generated !== null && generated !== undefined) {
      return generated
    }
  } catch (err) {
    addLog(`initData.error -> ${gameKey}: ${err instanceof Error ? err.message : String(err)}`, 'warn')
  }
  return { seed: Math.floor(Date.now() % 100000000) }
}

async function handleRestart(): Promise<void> {
  unlockAudio()
  if (isLoungeRoom.value || effectivePaused.value || isSpectator.value) return
  if (currentMode.value === 'online' && room.value) {
    if (!isHost.value) {
      showToast('联机模式仅房主可重开本局', 'info')
      return
    }
    if (room.value.phase === 'playing') {
      await restartOnlineGame()
    } else {
      await handleStartGame()
    }
    return
  }
  syncDesiredGameBgm()
  void mountGame(currentGameKey.value)
}

// ================= 局域网联机操作 =================
function persistPresencePrefs(): void {
  savePresencePrefs({
    manualActivity: manualActivity.value,
    statusNote: statusNote.value
  })
}

function toggleStatusPicker(): void {
  statusPickerOpen.value = !statusPickerOpen.value
  if (statusPickerOpen.value) {
    statusNoteDraft.value = statusNote.value
  }
}

function setManualActivity(next: ManualActivity): void {
  unlockAudio()
  manualActivity.value = next
  awayReason.value = null
  resetIdleAwayTimer()
  persistPresencePrefs()
  if (!stealthMode.value) {
    syncProfileStatus(true)
  }
  const opt = PRESENCE_BY_KEY[next]
  showToast(`已切为「${opt.label}」· ${opt.hint}`, 'info')
}

function saveStatusNote(): void {
  unlockAudio()
  const cleaned = sanitizeStatusNote(statusNoteDraft.value, MAX_STATUS_NOTE_CHARS)
  statusNote.value = cleaned
  statusNoteDraft.value = cleaned
  persistPresencePrefs()
  if (!stealthMode.value) {
    syncProfileStatus(true)
  }
  showToast(cleaned ? `已更新短签名：${cleaned}` : '已清空状态短签名', 'info')
}

function clearStatusNote(): void {
  statusNoteDraft.value = ''
  saveStatusNote()
}

async function toggleMuted(): Promise<void> {
  unlockAudio()
  gameAudio.unlock()
  const next = !muted.value
  muted.value = next
  try {
    window.localStorage.setItem(MUTED_KEY, next ? '1' : '0')
  } catch { /* ignore */ }
  await syncProfilePatch({ muted: next })
  showToast(
    next ? '已开启办公静音（背景音乐、语音与音效已关闭）' : '已开启背景音乐、语音与音效',
    'info'
  )
}

async function toggleBackgroundEnabled(): Promise<void> {
  if (!onlineClient.supported) return
  const next = !backgroundEnabled.value
  try {
    const res = await onlineClient.setBackgroundEnabled(next)
    backgroundEnabled.value = Boolean(res.enabled)
    showToast(
      res.enabled
        ? '已开启后台常驻侦测：关闭主窗释放内存与 GPU'
        : '已关闭后台常驻侦测：关闭主窗后将停止局域网监听',
      'info'
    )
    addLog(`lan.background -> ${res.enabled ? 'on' : 'off'}`, 'info')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '设置后台常驻失败', 'warn')
  }
}

async function handleDismissFirewallHint(): Promise<void> {
  firewallHint.value = false
  if (!onlineClient.supported) return
  try {
    await onlineClient.dismissFirewallHint()
  } catch { /* ignore */ }
}

async function handleRefreshPeers(): Promise<void> {
  unlockAudio()
  if (!onlineClient.supported || refreshingPeers.value) return
  refreshingPeers.value = true
  try {
    const res = await onlineClient.refreshPeers()
    peers.value = res.peers
    addLog(`lan.refresh -> 发现 ${res.peers.filter((p) => p.peerId !== selfPeerId.value).length} 位同网段玩家`, 'info')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '刷新玩家列表失败', 'warn')
  } finally {
    refreshingPeers.value = false
  }
}

async function handleProbePeer(): Promise<void> {
  unlockAudio()
  if (!onlineClient.supported || probing.value) return
  const parsed = parseHostPort(probeAddress.value)
  if (!parsed) {
    showToast('请输入有效 IP，例如 192.168.1.20 或 192.168.1.20:43991', 'warn')
    return
  }
  probing.value = true
  try {
    const res = await onlineClient.probePeer(parsed.host, parsed.port)
    if (res?.peer) {
      upsertPeer(res.peer)
      probeAddress.value = ''
      showToast(`已探测到 ${res.peer.nickname} (${res.peer.ip})`, 'ok')
      addLog(`lan.probe -> ${res.peer.nickname} @ ${res.peer.ip}:${res.peer.signalPort}`, 'ok')
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '探测目标失败，请检查 IP 与防火墙', 'warn')
  } finally {
    probing.value = false
  }
}

function upsertPeer(peer: PeerInfo): void {
  const idx = peers.value.findIndex((p) => p.peerId === peer.peerId)
  if (idx >= 0) {
    const next = [...peers.value]
    next[idx] = peer
    peers.value = next
  } else {
    peers.value = [...peers.value, peer]
  }
}

async function handleCreateRoom(): Promise<void> {
  unlockAudio()
  if (!checkNicknameCompliance(true)) return
  if (!onlineClient.supported || roomBusy.value) return
  const targetKey = isHomeView.value ? onlineCreateGameKey.value : currentGameKey.value
  const meta = GAMES_BY_KEY[targetKey]
  if (!meta || !isOnlineSupported(meta.key)) {
    showToast('纯单机游戏不支持联机建房，请先切换双人/多人游戏', 'warn')
    return
  }
  roomBusy.value = true
  try {
    const res = await onlineClient.createRoom(meta.key, meta.title, meta.maxPlayers)
    room.value = res.room
    activeView.value = 'game'
    currentGameKey.value = meta.key
    persistLastGameKey(meta.key)
    soloGameActive.value = false
    currentMode.value = 'online'
    activeSide.value = 'online'
    destroyActiveGame()
    statusBanner.value = `房间 ${res.room.roomCode} 等待加入`
    syncBodyFlags()
    syncProfileStatus()
    showToast(`已创建房间 ${res.room.roomCode}（${meta.short}）`, 'ok')
    addLog(`lan.room.create -> ${res.room.roomCode} (${meta.key}, max=${meta.maxPlayers})`, 'ok')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '创建房间失败', 'warn')
  } finally {
    roomBusy.value = false
  }
}

async function handleCreateLounge(): Promise<void> {
  unlockAudio()
  if (!checkNicknameCompliance(true)) return
  if (!onlineClient.supported || roomBusy.value) return
  if (isLoungeRoom.value) {
    activeView.value = 'game'
    personalStealth.value = false
    activeSide.value = 'online'
    syncBodyFlags()
    return
  }
  roomBusy.value = true
  try {
    const res = await onlineClient.createRoom(LOUNGE_GAME_KEY, LOUNGE_GAME_TITLE, LOUNGE_MAX_PLAYERS)
    room.value = res.room
    activeView.value = 'game'
    soloGameActive.value = false
    currentGameKey.value = LOUNGE_GAME_KEY
    currentMode.value = 'online'
    activeSide.value = 'online'
    personalStealth.value = false
    destroyActiveGame()
    statusBanner.value = `${LOUNGE_GAME_TITLE} #${res.room.roomCode} · 畅聊中`
    syncBodyFlags()
    syncProfileStatus()
    showToast(`已开启${LOUNGE_GAME_TITLE} #${res.room.roomCode}，最多 6 人同聊`, 'ok')
    addLog(`lan.lounge.create -> ${res.room.roomCode} (max=${LOUNGE_MAX_PLAYERS})`, 'ok')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '创建研讨室失败', 'warn')
  } finally {
    roomBusy.value = false
  }
}

function requestLeaveRoom(): void {
  if (!confirmLeaveRoom.value) {
    confirmLeaveRoom.value = true
    if (leaveConfirmTimer !== null) window.clearTimeout(leaveConfirmTimer)
    leaveConfirmTimer = window.setTimeout(() => {
      confirmLeaveRoom.value = false
      leaveConfirmTimer = null
    }, 3200)
    return
  }
  confirmLeaveRoom.value = false
  if (leaveConfirmTimer !== null) {
    window.clearTimeout(leaveConfirmTimer)
    leaveConfirmTimer = null
  }
  void doLeaveRoom(false)
}

async function doLeaveRoom(silent: boolean): Promise<void> {
  const prevCode = room.value?.roomCode
  const capturedEpoch = ++joinEpoch
  abortRecoveredReplay()
  // 先冻结并销毁旧实例、清空元数据，再执行异步离房请求，防止旧循环继续向旧房间发包。
  destroyActiveGame(true)
  clearBossMetadata()
  lastOnlineInitData = null
  resetOnlineRoundTracking()
  pendingSwitchGameKey.value = null
  pendingSwitchMode.value = null
  pendingSwitchHome.value = false
  room.value = null
  if (onlineClient.supported) {
    try {
      await onlineClient.leaveRoom()
    } catch (err) {
      addLog(`lan.room.leave.err -> ${err instanceof Error ? err.message : String(err)}`, 'warn')
      try {
        const res = await onlineClient.getState()
        if (capturedEpoch !== joinEpoch) return
        const restored = normalizeRoomPerspective(res.room ?? null)
        if (restored) {
          applyAuthoritativeRoomSnapshot(restored, { source: 'resync', trusted: true })
          if (!silent) showToast('离开房间失败，已同步当前房间状态', 'warn')
          syncProfileStatus()
          return
        }
      } catch { /* ignore */ }
    }
  }
  if (!silent) {
    returnToHomeState('已离开房间', false)
    addLog(`lan.room.leave -> ${prevCode || '-'}`, 'info')
    showToast(prevCode ? `已离开房间 ${prevCode}` : '已离开房间', 'info')
  }
  syncProfileStatus()
}

function getActiveInviteForPeer(peerId: string): OutgoingInvite | undefined {
  if (!room.value) return undefined
  return room.value.invites.find((inv) => inv.peerId === peerId)
}

function canSpectatePeer(peer: PeerInfo): boolean {
  if (room.value || !canSpectateAndRecords.value) return false
  if (peer.status !== 'in_game') return false
  const decoded = decodePresenceGameKey(peer.gameKey)
  return Boolean(decoded.gameKey && decoded.gameKey !== LOUNGE_GAME_KEY)
}

async function refreshMatchRecords(): Promise<void> {
  if (!onlineClient.supported || !onlineClient.supportsSpectateAndRecords) return
  const res = await onlineClient.listMatchRecords()
  if (res.ok) {
    matchRecords.value = res.records
    recoverableMatches.value = res.records.filter((r) => r.recoverable)
    ensureReconnectTicker()
  }
}

async function handleSpectatePeer(peer: PeerInfo): Promise<void> {
  unlockAudio()
  if (!checkNicknameCompliance(true)) return
  if (!canSpectateAndRecords.value || spectateBusy.value || room.value) return
  spectateBusy.value = true
  try {
    const res = await onlineClient.spectateRoom({
      peerId: peer.peerId,
      host: peer.ip,
      port: peer.signalPort,
      roomId: peer.roomId || undefined
    })
    if (!res.ok || !res.room) {
      showToast(res.error || '无法观战该房间', 'warn')
      return
    }
    const currentRoomAfterAwait = room.value as RoomSnapshot | null
    const alreadyActive = currentRoomAfterAwait?.roomId === res.room.roomId
    if (!alreadyActive) {
      joinEpoch++
      resetOnlineRoundTracking()
      room.value = normalizeRoomPerspective(res.room)
    }
    activeView.value = 'game'
    currentGameKey.value = (room.value as RoomSnapshot | null)?.gameKey ?? res.room.gameKey
    currentMode.value = 'online'
    activeSide.value = 'online'
    soloGameActive.value = false
    if (!alreadyActive || (!activeInstance && mountingOnlineRoundId === null && !inRecoveredReplay)) {
      statusBanner.value = `观战房间 #${res.room.roomCode} · 正在同步牌局…`
    }
    syncBodyFlags()
    syncProfileStatus()
    ensureReconnectTicker()
    showToast(`已进入 ${peer.nickname} 的房间观战（只读）`, 'ok')
    addLog(`lan.spectate -> ${res.room.roomCode} (${peer.nickname})`, 'ok')
  } finally {
    spectateBusy.value = false
  }
}

async function handleResumeMatch(rec: MatchRecordSummary): Promise<void> {
  unlockAudio()
  if (!checkNicknameCompliance(true)) return
  if (!canSpectateAndRecords.value || resumeBusyRoomId.value) return
  resumeBusyRoomId.value = rec.roomId
  try {
    const res = await onlineClient.resumeMatch(rec.roomId)
    if (!res.ok) {
      showToast(res.error || '恢复对局失败', 'warn')
      void refreshMatchRecords()
      return
    }
    if (res.room) {
      joinEpoch++
      resetOnlineRoundTracking()
      room.value = normalizeRoomPerspective(res.room)
      activeView.value = 'game'
      currentGameKey.value = res.room.gameKey
      currentMode.value = 'online'
      activeSide.value = 'online'
      soloGameActive.value = false
      statusBanner.value = `已恢复房间 #${res.room.roomCode} · 等待对手重连/同步`
      syncBodyFlags()
      syncProfileStatus()
      ensureReconnectTicker()
    }
    showToast(rec.myRole === 'host' ? `已恢复房间 #${rec.roomCode}，等待访客重连` : `正在重连房间 #${rec.roomCode}…`, 'ok')
    addLog(`lan.resume -> ${rec.roomCode} (${rec.myRole})`, 'ok')
    void refreshMatchRecords()
  } finally {
    resumeBusyRoomId.value = null
  }
}

async function handleDeleteMatchRecord(roomId: string): Promise<void> {
  if (!canSpectateAndRecords.value) return
  const res = await onlineClient.deleteMatchRecord(roomId)
  if (res.ok) {
    matchRecords.value = res.records
    recoverableMatches.value = res.records.filter((r) => r.recoverable)
    ensureReconnectTicker()
    showToast('已删除该条对局记录', 'info')
  } else {
    showToast(res.error || '删除记录失败', 'warn')
  }
}

function getInviteDisabledReason(peer: PeerInfo, presence?: ResolvedPeerPresence): string | null {
  if (!onlineClient.supported) return '需升级桌面端'
  if (!room.value) return '请先建房'
  if (!isOnlineSupported(room.value.gameKey)) return '纯单机'
  if (room.value.myRole !== 'host') return '非房主'
  if (room.value.members.length >= room.value.maxPlayers) return '房间已满'
  const resolved = presence ?? resolvePeerPresence(peer)
  if (resolved.inviteBlock) return resolved.inviteBlock
  const existing = getActiveInviteForPeer(peer.peerId)
  if (existing && (existing.status === 'sending' || existing.status === 'pending')) return '待回应'
  return null
}

function canRetryInvite(status: InviteStatus): boolean {
  return (
    status === 'declined' ||
    status === 'busy' ||
    status === 'timeout' ||
    status === 'offline' ||
    status === 'cancelled' ||
    status === 'error'
  )
}

function inviteStatusTone(status: InviteStatus): string {
  switch (status) {
    case 'accepted':
      return 'ok'
    case 'sending':
    case 'pending':
      return 'pending'
    case 'declined':
    case 'busy':
    case 'room_full':
    case 'error':
      return 'warn'
    default:
      return 'muted'
  }
}

async function handleInvitePeer(peerId: string): Promise<void> {
  unlockAudio()
  if (!checkNicknameCompliance(true)) return
  if (!onlineClient.supported || !room.value) return
  try {
    const res = await onlineClient.invitePeer(peerId)
    if (res?.invite && room.value) {
      const idx = room.value.invites.findIndex((i) => i.peerId === peerId)
      const nextInvites = [...room.value.invites]
      if (idx >= 0) nextInvites[idx] = res.invite
      else nextInvites.unshift(res.invite)
      room.value = { ...room.value, invites: nextInvites }
      showToast(`已向 ${res.invite.peerName} 发送邀请`, 'info')
      addLog(`lan.invite.send -> ${res.invite.peerName} (${res.invite.status})`, 'info')
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '发送邀请失败', 'warn')
  }
}

async function handleCancelInvite(inviteId: string): Promise<void> {
  if (!onlineClient.supported) return
  try {
    await onlineClient.cancelInvite(inviteId)
    if (room.value) {
      room.value = {
        ...room.value,
        invites: room.value.invites.map((inv) =>
          inv.inviteId === inviteId ? { ...inv, status: 'cancelled' } : inv
        )
      }
    }
    addLog(`lan.invite.cancel -> ${inviteId}`, 'info')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '取消邀请失败', 'warn')
  }
}

async function handleToggleFillAi(): Promise<void> {
  if (!onlineClient.supported || !room.value || !isHost.value) return
  const next = !room.value.fillWithAi
  try {
    const res = await onlineClient.fillWithAi(next)
    room.value = res.room
    showToast(next ? '已开启 AI 补齐空位' : '已关闭 AI 补齐空位', 'info')
  } catch (err) {
    showToast(err instanceof Error ? err.message : '切换 AI 补位失败', 'warn')
  }
}

async function dispatchStartOnlineGame(allowRestart: boolean): Promise<void> {
  unlockAudio()
  if (!checkNicknameCompliance(true)) return
  if (!onlineClient.supported || !room.value || !isHost.value || roomBusy.value) return
  if (!allowRestart && !canStartGame.value) {
    showToast(startDisabledHint.value, 'warn')
    return
  }
  roomBusy.value = true
  try {
    if (room.value.gameKey === 'doudizhu' || room.value.gameKey === 'tankbattle') {
      const packId = room.value.gameKey === 'tankbattle' ? 'tank' : 'ddz'
      const packsApi = window.opsdeckPlugin?.packs
      if (!packsApi) {
        showToast('当前宿主不支持离线资源包，无法启动联机', 'warn')
        return
      }
      let packStatus = packStatuses.value[packId] ?? null
      if (!packStatus || (packStatus.state !== 'installed' && !packStatus.installedVersion)) {
        try {
          packStatus = await packsApi.status(packId)
          packStatuses.value = { ...packStatuses.value, [packId]: packStatus }
        } catch {
          packStatus = null
        }
      }
      if (!packStatus || (packStatus.state !== 'installed' && !packStatus.installedVersion)) {
        showToast(`请先在单机页面安装「${OFFLINE_PACKS[packId].title}」后再开始联机`, 'warn')
        return
      }
    }
    const initData = await buildStartInitData(room.value.gameKey)
    lastOnlineInitData = initData
    const res = await onlineClient.startGame(initData)
    room.value = normalizeRoomPerspective(res.room)
    addLog(`lan.game.${allowRestart ? 'restart' : 'start'} -> ${res.room.gameKey} (${res.room.roomCode})`, 'ok')
    // 若宿主的 game_start WS 尚未触发挂载，由本端立即响应（带幂等判定）
    syncProfileStatus()
  } catch (err) {
    showToast(err instanceof Error ? err.message : (allowRestart ? '重开本局失败' : '开始对局失败'), 'warn')
  } finally {
    roomBusy.value = false
  }
}

async function handleStartGame(): Promise<void> {
  if (isLoungeRoom.value) return
  await dispatchStartOnlineGame(false)
}

async function restartOnlineGame(): Promise<void> {
  if (isLoungeRoom.value) return
  await dispatchStartOnlineGame(true)
}

async function handleEndGame(): Promise<void> {
  if (!onlineClient.supported || !room.value || !isHost.value) return
  const prevRoom = room.value
  const capturedEpoch = joinEpoch
  const capturedRoomId = prevRoom.roomId
  const capturedRoundId = prevRoom.roundId ?? 0
  // 校验异步响应返回时仍处于同一加入代次、房间与回合，防止旧回合响应覆盖同房间新回合。
  const isSameContext = (): boolean => {
    const cur = room.value
    return (
      capturedEpoch === joinEpoch &&
      cur !== null &&
      cur.roomId === capturedRoomId &&
      (cur.roundId ?? 0) === capturedRoundId
    )
  }
  abortRecoveredReplay()
  // 结束请求前先冻结并销毁旧实例、清空元数据，防止 await 窗口内旧循环重启或继续发包。
  destroyActiveGame(true)
  clearBossMetadata()
  lastOnlineInitData = null
  resetOnlineRoundTracking()
  try {
    const res = await onlineClient.endGame('host_ended')
    if (!isSameContext()) return
    const nextRoom = normalizeRoomPerspective(res.room)
    if (
      !nextRoom ||
      nextRoom.roomId !== capturedRoomId ||
      (nextRoom.roundId ?? 0) < capturedRoundId
    ) return
    if (!applyAuthoritativeRoomSnapshot(nextRoom, { source: 'resync', trusted: true })) return
    statusBanner.value = `房间 ${nextRoom.roomCode} 等待开始`
    syncProfileStatus()
    showToast('已结束本局并返回房间', 'info')
    addLog(`lan.game.end -> ${nextRoom.roomCode}`, 'info')
  } catch (err) {
    if (!isSameContext()) return
    const curRoom = room.value
    if (curRoom && shouldApplyIncomingRoomSnapshot(curRoom, prevRoom, true)) {
      room.value = prevRoom
    }
    try {
      const st = await onlineClient.getState()
      if (!isSameContext()) return
      const synced = normalizeRoomPerspective(st.room ?? null)
      if (
        synced &&
        synced.roomId === capturedRoomId &&
        (synced.roundId ?? 0) >= capturedRoundId
      ) {
        applyAuthoritativeRoomSnapshot(synced, { source: 'resync', trusted: true })
      }
    } catch {
      if (isSameContext()) {
        reconcileBossControlFromRoom(prevRoom, false, true)
      }
    }
    if (!isSameContext()) return
    const finalRoom = room.value
    statusBanner.value = finalRoom?.phase === 'playing' ? `房间 ${finalRoom.roomCode} · 结束请求失败，请重试` : statusBanner.value
    syncProfileStatus()
    showToast(err instanceof Error ? err.message : '结束对局失败', 'warn')
  }
}

async function copyRoomCode(): Promise<void> {
  if (!room.value) return
  try {
    await navigator.clipboard.writeText(room.value.roomCode)
    showToast(`已复制房间码：${room.value.roomCode}`, 'ok')
  } catch {
    showToast(`房间码：${room.value.roomCode}`, 'info')
  }
}

function handlePendingJoin(pj: PendingJoin, roomFromRes?: RoomSnapshot | null): void {
  if (!checkNicknameCompliance(true)) return
  pendingJoinHandledCount++
  activeView.value = 'game'
  currentGameKey.value = pj.gameKey
  currentMode.value = 'online'
  activeSide.value = 'online'
  const normalizedRoom = roomFromRes ? normalizeRoomPerspective(roomFromRes) : null
  const activeMeta = mountedOnlineMeta ?? mountingOnlineMeta
  const alreadyInSameRoom = Boolean(
    (room.value && room.value.roomId === pj.roomId) ||
    (activeMeta && activeMeta.roomId === pj.roomId)
  )
  const alreadyPlayingOrMounting = Boolean(
    alreadyInSameRoom &&
    ((room.value && room.value.phase === 'playing') || activeMeta !== null)
  )

  if (alreadyPlayingOrMounting) {
    // 若 game_start 已先于 consumePendingJoin 返回，保留当前有效对局与初始化数据，绝不回滚或取消挂载。
    if (normalizedRoom && shouldApplyIncomingRoomSnapshot(room.value, normalizedRoom)) {
      room.value = normalizedRoom
    }
    syncBodyFlags()
    syncProfileStatus()
    showToast(`已加入 ${pj.hostName} 的【${GAMES_BY_KEY[pj.gameKey]?.short || pj.gameTitle}】房间`, 'ok')
    addLog(`lan.join -> ${pj.roomCode} (${pj.hostName}) [keep active round]`, 'ok')
    return
  }

  if (!alreadyInSameRoom) {
    joinEpoch++
    lastOnlineInitData = null
    resetOnlineRoundTracking()
    destroyActiveGame()
  }
  const capturedEpoch = joinEpoch
  if (normalizedRoom && shouldApplyIncomingRoomSnapshot(room.value, normalizedRoom)) {
    room.value = normalizedRoom
  }
  syncBodyFlags()
  statusBanner.value = `已加入房间 ${pj.roomCode} · 等待房主开始`
  showToast(`已加入 ${pj.hostName} 的【${GAMES_BY_KEY[pj.gameKey]?.short || pj.gameTitle}】房间`, 'ok')
  addLog(`lan.join -> ${pj.roomCode} (${pj.hostName})`, 'ok')
  if (normalizedRoom) {
    if (normalizedRoom.phase === 'playing') {
      // 不在缺少权威 initData 时本地随机开局，等待房主下发 game_start 与动作重放。
      statusBanner.value = `房间 ${normalizedRoom.roomCode} · 正在等待房主同步当前对局…`
    }
    syncProfileStatus()
  } else if (onlineClient.supported) {
    onlineClient.getState().then((st) => {
      // 防止迟到的旧房间 getState() 覆盖已切换或已关闭的新房间状态。
      if (capturedEpoch !== joinEpoch) return
      if (st.selfPeer?.peerId) selfPeerId.value = st.selfPeer.peerId
      const stRoom = normalizeRoomPerspective(st.room ?? null)
      if (!stRoom || stRoom.roomId !== pj.roomId) return
      const curRoom = room.value
      const metaNow = mountedOnlineMeta ?? mountingOnlineMeta
      if (curRoom && curRoom.roomId !== pj.roomId) return
      if (metaNow && metaNow.roomId !== pj.roomId) return
      if (!shouldApplyIncomingRoomSnapshot(curRoom, stRoom)) return
      room.value = stRoom
      if (stRoom.phase === 'playing' && !metaNow) {
        statusBanner.value = `房间 ${stRoom.roomCode} · 正在等待房主同步当前对局…`
      }
      syncProfileStatus()
    }).catch(() => { /* ignore */ })
  }
}

async function consumePendingJoinSafely(fallbackPendingJoin?: PendingJoin | null): Promise<boolean> {
  if (!checkNicknameCompliance(true)) return false
  if (!onlineClient.supported || consumingPendingJoin) return false
  consumingPendingJoin = true
  try {
    const pendingRes = await onlineClient.consumePendingJoin()
    const pj = pendingRes?.pendingJoin ?? fallbackPendingJoin ?? null
    if (pj) {
      handlePendingJoin(pj, pendingRes?.room ?? null)
      return true
    }
    return false
  } catch {
    if (fallbackPendingJoin) {
      handlePendingJoin(fallbackPendingJoin, null)
      return true
    }
    return false
  } finally {
    consumingPendingJoin = false
  }
}

function unwrapPeersPayload(data: unknown): PeerInfo[] {
  if (Array.isArray(data)) return data as PeerInfo[]
  if (data && typeof data === 'object' && Array.isArray((data as { peers?: unknown }).peers)) {
    return (data as { peers: PeerInfo[] }).peers
  }
  return []
}

function unwrapRoomPayload(data: unknown): RoomSnapshot | null {
  if (data === null || data === undefined) return null
  if (typeof data === 'object' && 'room' in data) {
    return (data as { room: RoomSnapshot | null }).room ?? null
  }
  if (typeof data === 'object' && 'roomId' in data) {
    return data as RoomSnapshot
  }
  return null
}

function registerLanEvents(): void {
  unsubscribers.push(
    onlineClient.onConnectionChange((connected) => {
      lanWsConnected.value = connected
      if (connected) {
        if (hadLanWsConnected) {
          // 本地事件通道重连后主动拉取可信权威快照，并校验代次/房间避免迟到响应覆盖新房间。
          const capturedEpoch = joinEpoch
          const capturedRoomId = room.value?.roomId ?? null
          void onlineClient.getState().then((st) => {
            if (capturedEpoch !== joinEpoch) return
            if ((room.value?.roomId ?? null) !== capturedRoomId) return
            if (st.selfPeer?.peerId) selfPeerId.value = st.selfPeer.peerId
            if (Array.isArray(st.peers)) peers.value = st.peers
            if (st.room !== undefined) {
              const nextRoom = normalizeRoomPerspective(st.room)
              if (capturedRoomId && nextRoom && nextRoom.roomId !== capturedRoomId) return
              const applied = applyAuthoritativeRoomSnapshot(nextRoom, {
                source: 'reconnect',
                trusted: true
              })
              if (applied) syncProfileStatus()
            }
          }).catch(() => { /* ignore */ })
        }
        hadLanWsConnected = true
      }
    })
  )

  unsubscribers.push(
    onlineClient.on('state', (st) => {
      if (!st) return
      lanRunning.value = Boolean(st.running)
      if (st.selfPeer?.peerId) selfPeerId.value = st.selfPeer.peerId
      if (st.selfPeer?.status === 'dnd' && !stealthMode.value && !PRESENCE_BY_KEY[manualActivity.value].blocksInvite) {
        manualActivity.value = 'dnd'
        persistPresencePrefs()
      }
      if (Array.isArray(st.peers)) peers.value = st.peers
      if (st.room !== undefined) {
        const applied = applyAuthoritativeRoomSnapshot(normalizeRoomPerspective(st.room), {
          source: 'state',
          trusted: true
        })
        if (applied) syncProfileStatus()
      }
      if (Array.isArray(st.recoverableMatches)) {
        recoverableMatches.value = st.recoverableMatches
        ensureReconnectTicker()
      }
      if (typeof st.firewallHint === 'boolean') firewallHint.value = st.firewallHint
      if (typeof st.muted === 'boolean') {
        muted.value = st.muted
        try {
          window.localStorage.setItem(MUTED_KEY, st.muted ? '1' : '0')
        } catch { /* ignore */ }
      }
      if (typeof st.backgroundEnabled === 'boolean') backgroundEnabled.value = st.backgroundEnabled
    })
  )

  unsubscribers.push(
    onlineClient.on('peers', (data) => {
      peers.value = unwrapPeersPayload(data)
    })
  )

  unsubscribers.push(
    onlineClient.on('invite_status', (data) => {
      if (!data) return
      const raw = data as Partial<{
        inviteId: string
        peerId: string
        status: InviteStatus
        reason?: string
        invite?: Partial<OutgoingInvite>
      }>
      const inv = raw.invite
      const inviteId = raw.inviteId ?? inv?.inviteId ?? ''
      const peerId = raw.peerId ?? inv?.peerId ?? ''
      const status = raw.status ?? inv?.status
      const reason = raw.reason ?? inv?.reason
      if (!status) return

      let targetName = inv?.peerName || '对方'
      if (room.value) {
        const idx = room.value.invites.findIndex(
          (i) => (inviteId && i.inviteId === inviteId) || (peerId && i.peerId === peerId)
        )
        if (idx >= 0) {
          targetName = room.value.invites[idx].peerName || targetName
          const nextInvites = [...room.value.invites]
          nextInvites[idx] = {
            ...nextInvites[idx],
            inviteId: inviteId || nextInvites[idx].inviteId,
            status,
            reason
          }
          room.value = { ...room.value, invites: nextInvites }
        } else if (inv && inviteId && peerId && inv.peerName) {
          room.value = {
            ...room.value,
            invites: [
              {
                inviteId,
                peerId,
                peerName: inv.peerName,
                deviceName: inv.deviceName || '',
                status,
                reason,
                createdAt: inv.createdAt ?? Date.now(),
                expiresAt: inv.expiresAt ?? Date.now()
              },
              ...room.value.invites
            ]
          }
        }
      }
      const label = inviteStatusLabel(status)
      addLog(`lan.invite.status -> ${targetName}: ${label}${reason ? ` (${reason})` : ''}`, status === 'accepted' ? 'ok' : 'info')

      if (status === 'accepted') {
        const dedupeKey = inviteId || (peerId ? `peer:${peerId}:${room.value?.roomId || ''}` : '')
        if (!muted.value && (!dedupeKey || !playedAcceptedInviteIds.has(dedupeKey))) {
          if (dedupeKey) playedAcceptedInviteIds.add(dedupeKey)
          playInviteAcceptedSound(false)
        }
        showToast(`${targetName} 已接受邀请！`, 'ok')
      } else if (
        status === 'declined' ||
        status === 'dnd' ||
        status === 'stealth' ||
        status === 'busy' ||
        status === 'room_full' ||
        status === 'timeout' ||
        status === 'offline' ||
        status === 'error'
      ) {
        showToast(`${targetName}：${label}`, 'warn')
      }
    })
  )

  unsubscribers.push(
    onlineClient.on('room_state', (data) => {
      const nextRoom = normalizeRoomPerspective(unwrapRoomPayload(data))
      applyAuthoritativeRoomSnapshot(nextRoom, { source: 'room_state', trusted: false })
      ensureReconnectTicker()
      if (!inRecoveredReplay) {
        syncProfileStatus()
      }
    })
  )

  unsubscribers.push(
    onlineClient.on('game_start', (data) => {
      if (!data?.room) return
      const nextRoundId = data.roundId ?? data.room.roundId ?? 0
      const prevRoomId = room.value?.roomId ?? null
      const prevRoomRound = room.value?.roundId ?? 0
      const prevRound = mountedOnlineMeta?.roundId ?? mountingOnlineRoundId
      const normalizedRoom = {
        ...normalizeRoomPerspective(data.room)!,
        roundId: nextRoundId
      }
      const roomChanged = prevRoomId !== normalizedRoom.roomId
      if (roomChanged) {
        joinEpoch++
      }
      room.value = normalizedRoom
      activeView.value = 'game'
      currentGameKey.value = normalizedRoom.gameKey
      currentMode.value = 'online'
      // 绝不在 game_start / recovered 中清除 personalStealth，避免暴露玩家主动伪装。
      const roundChanged = (prevRound !== null && prevRound !== nextRoundId) || (prevRoomRound !== 0 && prevRoomRound !== nextRoundId)
      if (roomChanged || roundChanged) {
        resetOnlineRoundTracking()
        clearBossMetadata()
        chatGuard.resetRoundQuota()
        refreshCooldownState()
      } else if (!data.recovered) {
        clearBossMetadata()
      } else if (normalizedRoom.myRole === 'spectator') {
        // 观战断线重连会从 seq=0 全量重放同局动作，必须重置已应用序号防止棋盘回到开局后丢弃重放步。
        resetOnlineRoundTracking()
      }
      bossTracker.bindRound(nextRoundId)
      if (data.recovered) {
        inRecoveredReplay = true
        recoveredReplayMounted = false
        recoveredSentinelArrived = false
        recoveredReplayRoomId = normalizedRoom.roomId
        recoveredReplayRoundId = nextRoundId
        // 访客端与观战端 lan_arcade.rs 处理 game_start 时会先本地补发一次 room_state，随后在动作补发完毕再转发宿主尾部哨兵 room_state。
        recoveredRoomStatesLeft = normalizedRoom.myRole === 'host' ? 1 : 2
        suppressReplayChatUntilMs = Date.now() + RECOVERED_SUPPRESS_FALLBACK_MS
        recoveredPendingToastText = `已恢复对局：${normalizedRoom.gameTitle}`
        if (recoveredFinishTimer !== null) window.clearTimeout(recoveredFinishTimer)
        recoveredFinishTimer = window.setTimeout(() => {
          recoveredFinishTimer = null
          handleRecoveredReplayTimeout()
        }, RECOVERED_SUPPRESS_FALLBACK_MS)
        reconcileBossControlFromRoom(normalizedRoom, true, true)
      } else {
        abortRecoveredReplay()
        hostClockOffsetMs =
          typeof data.ts === 'number' && Number.isFinite(data.ts)
            ? (normalizedRoom.myRole === 'host' ? 0 : data.ts - Date.now())
            : null
        reconcileBossControlFromRoom(normalizedRoom, false, true)
      }
      lastOnlineInitData = data.initData
      syncBodyFlags()
      if (!data.recovered) {
        syncProfileStatus()
        showToast(`对局开始：${normalizedRoom.gameTitle}`, 'ok')
      }
      addLog(
        `lan.game.start -> recv ${normalizedRoom.roomCode} (${normalizedRoom.gameKey}, round=${nextRoundId}, role=${normalizedRoom.myRole}, seat=${normalizedRoom.mySeat}${data.recovered ? ', recovered' : ''})`,
        'ok'
      )
      void mountGame(normalizedRoom.gameKey, {
        mode: 'online',
        roomSnapshot: normalizedRoom,
        initData: data.initData
      })
    })
  )

  unsubscribers.push(
    onlineClient.on('game_action', (data) => {
      if (!data) return
      // 聊天/挑衅与房主全员伪装控制消息独立拦截：绝不进入游戏引擎、pendingReplayActions、roundAppliedActions 或推进 appliedActionSeq。
      if (data.actionType === CHAT_ACTION_TYPE) {
        handleIncomingChatAction(data)
        return
      }
      if (data.actionType === BOSS_STEALTH_ACTION_TYPE) {
        handleIncomingBossStealth(data)
        return
      }
      if ((currentGameKey.value === 'tankbattle' || activePackId.value === 'tank') &&
        (data.actionType === 'input' || data.actionType === 'frame' || data.actionType === 'tank_event')) {
        handleIncomingTankAction(data)
        return
      }
      const isDdzActionType =
        data.actionType === 'ddz_intent' ||
        data.actionType === 'ddz_event' ||
        data.actionType === 'ddz_chat'
      if ((activePackId.value === 'ddz' || currentGameKey.value === 'doudizhu') && isDdzActionType) {
        if (!isSuppressingRecoveredReplay(Date.now()) && (data.seq ?? 0) > 0) {
          updateHostClockOffset(data.ts, Date.now())
        }
        const isSelfEcho = Boolean(selfPeerId.value && data.fromPeerId === selfPeerId.value)
        if (isSelfEcho && !(inRecoveredReplay && data.replayed)) return
        const actionRoundId = data.roundId ?? 0
        const actionSeq = data.seq ?? 0
        const activeRoundId = mountedOnlineMeta?.roundId ?? mountingOnlineRoundId ?? room.value?.roundId ?? 0
        if (actionRoundId > 0 && activeRoundId > 0 && actionRoundId < activeRoundId) return
        if (actionRoundId === activeRoundId && actionSeq > 0 && actionSeq <= appliedActionSeq) return
        const item: DdzLanIncomingItem = {
          actionType: data.actionType as 'ddz_intent' | 'ddz_event' | 'ddz_chat',
          payload: data.payload,
          fromPeerId: data.fromPeerId,
          fromSeat: data.fromSeat,
          roundId: actionRoundId,
          seq: actionSeq,
          ts: data.ts ?? Date.now(),
          replayed: Boolean(data.replayed || inRecoveredReplay)
        }
        if (!ddzIframeReady.value || activePackId.value !== 'ddz') {
          if (
            mountingOnlineRoundId !== null ||
            (room.value?.phase === 'playing' &&
              (actionRoundId === 0 || actionRoundId === (room.value?.roundId ?? 0)))
          ) {
            if (pendingDdzLanIncoming.length < 512) {
              pendingDdzLanIncoming.push(item)
            }
          }
          return
        }
        const sent = postToDdzIframe({
          type: 'ddz:lan-incoming',
          ...item
        })
        if (sent) {
          if (actionRoundId === 0 || activeRoundId === 0 || actionRoundId === activeRoundId) {
            if (actionSeq > appliedActionSeq) appliedActionSeq = actionSeq
            recordAppliedAction(actionRoundId, actionSeq, data.payload, data.actionType)
          }
        } else if (pendingDdzLanIncoming.length < 512) {
          pendingDdzLanIncoming.push(item)
        }
        return
      }
      if (!isSuppressingRecoveredReplay(Date.now()) && (data.seq ?? 0) > 0) {
        updateHostClockOffset(data.ts, Date.now())
      }
      if (!(inRecoveredReplay && data.replayed) && selfPeerId.value && data.fromPeerId === selfPeerId.value) return
      const actionRoundId = data.roundId ?? 0
      const actionSeq = data.seq ?? 0
      const activeRoundId = mountedOnlineMeta?.roundId ?? mountingOnlineRoundId ?? room.value?.roundId ?? 0
      if (actionRoundId > 0 && activeRoundId > 0 && actionRoundId < activeRoundId) return
      if (actionRoundId === activeRoundId && actionSeq > 0 && actionSeq <= appliedActionSeq) return
      if (!activeInstance) {
        if (mountingOnlineRoundId !== null || (room.value?.phase === 'playing' && actionRoundId > 0 && actionRoundId === (room.value?.roundId ?? 0))) {
          if (pendingReplayActions.length < 1024) {
            pendingReplayActions.push({
              roundId: actionRoundId,
              seq: actionSeq,
              payload: data.payload,
              actionType: data.actionType
            })
          }
        }
        return
      }
      try {
        const res = activeInstance?.onRemoteAction?.(data.payload, data.actionType) as unknown
        if (res === false) {
          if (inRecoveredReplay) {
            handleReplayFailure('onRemoteAction returned false', actionSeq)
          } else {
            if (actionSeq > 0 && (blockedFailedActionSeq === null || actionSeq < blockedFailedActionSeq)) {
              blockedFailedActionSeq = actionSeq
            }
            addLog(`lan.action.reject -> seq=${actionSeq} type=${data.actionType}`, 'warn')
          }
          return
        }
        if (actionRoundId === 0 || activeRoundId === 0 || actionRoundId === activeRoundId) {
          if (blockedFailedActionSeq === null || actionSeq < blockedFailedActionSeq) {
            if (actionSeq > appliedActionSeq) appliedActionSeq = actionSeq
            recordAppliedAction(actionRoundId, actionSeq, data.payload, data.actionType)
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (inRecoveredReplay) {
          handleReplayFailure(msg, actionSeq)
        } else {
          if (actionSeq > 0 && (blockedFailedActionSeq === null || actionSeq < blockedFailedActionSeq)) {
            blockedFailedActionSeq = actionSeq
          }
          addLog(`lan.action.err -> ${msg}`, 'err')
        }
      }
    })
  )

  unsubscribers.push(
    onlineClient.on('game_end', (data) => {
      const nextRoom = data?.room ? normalizeRoomPerspective(data.room) : null
      abortRecoveredReplay()
      destroyActiveGame(true)
      clearBossMetadata()
      lastOnlineInitData = null
      resetOnlineRoundTracking()
      if (nextRoom) {
        room.value = nextRoom
      } else if (room.value) {
        room.value = { ...room.value, phase: 'lobby' }
      }
      statusBanner.value = room.value ? `房间 ${room.value.roomCode} · 本局已结束` : '本局已结束'
      ensureReconnectTicker()
      void refreshMatchRecords()
      syncProfileStatus()
      const toastText = data?.reason === 'host_ended'
        ? '房主已结束本局'
        : data?.reason === 'resync_failed'
          ? '对局状态无法同步，已返回大厅重开'
          : data?.reason === 'ended_while_offline'
            ? '离线期间本局已结束'
            : '本局已结束'
      showToast(toastText, data?.reason === 'resync_failed' ? 'warn' : 'info')
      addLog(`lan.game.end -> ${data?.reason || 'finished'}`, data?.reason === 'resync_failed' ? 'warn' : 'info')
    })
  )

  unsubscribers.push(
    onlineClient.on('peer_left', (data) => {
      if (!data) return
      if (room.value && data.peerId === room.value.hostPeerId && !data.grace && hostBossPaused.value) {
        clearBossMetadata()
        syncActiveGamePaused()
      }
      const member = room.value?.members.find((m) => m.peerId === data.peerId || m.seat === data.seat)
      const who = member?.nickname || `席位 ${data.seat + 1}`
      const msg = data.grace ? `${who} 短暂掉线，等待重连…` : `${who} 已离开房间`
      showToast(msg, 'warn')
      addLog(`lan.peer.left -> ${msg}`, 'warn')
    })
  )

  unsubscribers.push(
    onlineClient.on('room_closed', (data) => {
      const reason = data?.reason ? `（${data.reason}）` : ''
      joinEpoch++
      abortRecoveredReplay()
      clearBossMetadata()
      lastOnlineInitData = null
      resetOnlineRoundTracking()
      room.value = null
      returnToHomeState(`房间已关闭${reason}`, false)
      ensureReconnectTicker()
      void refreshMatchRecords()
      syncProfileStatus()
      showToast(`房间已关闭${reason}`, 'warn')
      addLog(`lan.room.closed -> ${data?.reason || 'closed'}`, 'warn')
    })
  )

  unsubscribers.push(
    onlineClient.on('pending_join', (data) => {
      void consumePendingJoinSafely(data?.pendingJoin ?? null)
    })
  )

  unsubscribers.push(
    onlineClient.on('loan_updated', () => {
      void refreshLoanLedger()
    })
  )
}

async function bootLan(): Promise<void> {
  lanSupported.value = isLanSupported()
  if (!lanSupported.value) {
    addLog('lan.boot -> 当前宿主不支持局域网联机（需升级桌面端）', 'warn')
    syncBodyFlags()
    return
  }

  registerLanEvents()
  onlineClient.connect()

  let hasInitialJoin = false
  const initialPendingCount = pendingJoinHandledCount
  try {
    const st = await onlineClient.getState()
    lanRunning.value = Boolean(st.running)
    if (st.selfPeer?.peerId) selfPeerId.value = st.selfPeer.peerId
    peers.value = Array.isArray(st.peers) ? st.peers : []
    applyAuthoritativeRoomSnapshot(normalizeRoomPerspective(st.room ?? null), {
      source: 'boot',
      trusted: true
    })
    if (Array.isArray(st.recoverableMatches)) {
      recoverableMatches.value = st.recoverableMatches
      ensureReconnectTicker()
    }
    void refreshMatchRecords()
    firewallHint.value = Boolean(st.firewallHint)
    backgroundEnabled.value = st.backgroundEnabled !== false
    if (typeof st.muted === 'boolean') {
      muted.value = st.muted
      try {
        window.localStorage.setItem(MUTED_KEY, st.muted ? '1' : '0')
      } catch { /* ignore */ }
    }
    addLog(`lan.boot -> 原生侦测已就绪 (port ${st.signalPort}, ${peers.value.filter((p) => p.peerId !== selfPeerId.value).length} 位在线)`, 'ok')
    if (st.nicknameValid === false) {
      backendNickInvalidReason.value = st.nicknameReason || '当前昵称不合规，请重新设置中文花名'
      forceRenameOpen.value = true
      renameError.value = backendNickInvalidReason.value
    }
    const initStatus = computeEffectiveStatus()
    const initGameKey = computeEffectiveGameKey()
    lastSyncedStatus = initStatus
    lastSyncedGameKey = initGameKey
    const patch: { nickname?: string; status: PresenceStatus; gameKey: string | null } = {
      status: initStatus,
      gameKey: initGameKey
    }
    if (isNicknameCompliant(nickname.value) && st.nicknameValid !== false) {
      patch.nickname = nickname.value
    }
    await syncProfilePatch(patch)
    syncBalanceToLan()
    void refreshLoanLedger()
  } catch (err) {
    addLog(`lan.boot -> 初始化异常: ${err instanceof Error ? err.message : String(err)}`, 'warn')
  }

  if (await consumePendingJoinSafely()) {
    hasInitialJoin = true
  } else if (pendingJoinHandledCount > initialPendingCount) {
    hasInitialJoin = true
  }

  if (!hasInitialJoin) {
    if (room.value && room.value.phase === 'playing') {
      activeView.value = 'game'
      currentGameKey.value = room.value.gameKey
      currentMode.value = 'online'
      activeSide.value = 'online'
      statusBanner.value = `房间 ${room.value.roomCode} · 正在等待房主同步当前对局…`
      syncBodyFlags()
    } else if (room.value && room.value.phase === 'lobby') {
      activeView.value = 'game'
      currentGameKey.value = room.value.gameKey
      currentMode.value = 'online'
      activeSide.value = 'online'
      statusBanner.value = `房间 ${room.value.roomCode} 等待开始`
      syncBodyFlags()
    } else {
      activeView.value = 'home'
      syncBodyFlags()
      syncProfileStatus()
    }
  }
}

function onTabsWheel(e: WheelEvent): void {
  const el = editorTabsRef.value
  if (el && Math.abs(e.deltaY) > 0) {
    e.preventDefault()
    el.scrollLeft += e.deltaY
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.code === 'F9' || (e.code === 'KeyB' && e.altKey && e.shiftKey)) {
    if (canBossStealth.value) {
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      void toggleBossStealth()
      return
    }
  }
  if (e.code === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat) return
    toggleStealth()
    return
  }
  if (e.isComposing || e.keyCode === 229) return
  if (effectivePaused.value) {
    e.preventDefault()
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

function detachGestureUnlockListeners(): void {
  window.removeEventListener('pointerdown', onFirstGesturePointerDown)
  window.removeEventListener('keydown', onFirstGestureKeydown)
}

function onFirstGesturePointerDown(): void {
  unlockAudio()
  gameAudio.unlock()
  detachGestureUnlockListeners()
}

function onFirstGestureKeydown(e: KeyboardEvent): void {
  if (e.code === 'Escape' || e.key === 'Escape') return
  unlockAudio()
  gameAudio.unlock()
  detachGestureUnlockListeners()
}

let profileHydrateUnsub: (() => void) | null = null
let economyClock: number | null = null

function rehydrateLocalUiPrefsFromStorage(): void {
  const nextTheme = readInitialTheme()
  if (nextTheme !== currentTheme.value) {
    currentTheme.value = nextTheme
  }
  const nextNick = readInitialNick()
  nickname.value = nextNick
  const check = validateNickname(nextNick)
  forceRenameOpen.value = !check.ok
  renameError.value = check.ok ? '' : (check.reason || '请设置合规的中文花名')
  muted.value = readInitialMuted()
  lastPlayedGameKey.value = readInitialLastGameKey()
  ddzPrefs.value = loadDdzPrefs()
  tankPrefs.value = loadTankPrefs()
  syncBodyFlags()
}

function handleCloudHydrated(payload: CloudBootstrapPayload): void {
  rehydrateLocalUiPrefsFromStorage()
  economy.value = payload.economy
  statsStore.value = payload.stats
  loanLedger.value = {
    balance: payload.economy.balance,
    loans: payload.loans,
    overdueCount: payload.loans.filter((l) => l.borrowerPeerId === payload.user.id && isLoanOverdue(l)).length,
    hasOverdue: payload.hasOverdueLoan
  }
  loanLedgerState.value = 'ready'
  statsTab.value = 'leaderboard'
  addLog(`cloud.ready -> ${payload.user.displayName} (云豆 ${payload.economy.balance})`, 'ok')
  try { activeInstance?.onEconomyChange?.() } catch { /* ignore */ }
  pushDdzEconomy()
  pushDdzLeaderboard()
}

function handleBeforeCloudAccountSwitch(): void {
  // 立即卸载当前活动包 iframe，严禁把旧账号存档落盘到新账号。
  packViewRef.value?.teardownForAccountSwitch?.()
  destroyActiveGame(true)
  unloadOtherGames(null)
  if (stageRef.value) stageRef.value.innerHTML = ''
  activeView.value = 'home'
  economyModalOpen.value = false
  unlockFeatureModal.value = null
  loanRequestTarget.value = null
  paidUndoRequest.value = null
  activeMatchIds.clear()
  economy.value = createEmptyEconomyState()
  statsStore.value = { byGame: {}, recent: [] }
  loanLedger.value = { balance: 0, loans: [], overdueCount: 0, hasOverdue: false }
  loanLedgerState.value = 'idle'
  selectedStatsGame.value = 'all'
  syncBodyFlags()
}

function handleCloudLoggedOut(): void {
  rehydrateLocalUiPrefsFromStorage()
  economy.value = loadEconomyState()
  statsStore.value = loadLocalStats()
  statsTab.value = 'mine'
  addLog('cloud.logout -> 已切回本地模式', 'info')
}

onMounted(() => {
  packsSupported.value = Boolean(window.opsdeckPlugin?.packs)
  if (packsSupported.value) {
    void refreshAllPackStatuses()
  }
  profileHydrateUnsub = registerSlotHydrateListener('arcade_state', () => {
    rehydrateLocalUiPrefsFromStorage()
    showToast('已应用云端最新个人偏好设置', 'ok')
  })
  initAudioManager()
  let previousEconomyTick = Date.now()
  economyClock = window.setInterval(() => {
    const now = Date.now()
    nowTickMs.value = now
    const expired = Object.values(economy.value.helperExpiresAt).some((expiry) =>
      expiry !== undefined && expiry > previousEconomyTick && expiry <= now
    )
    previousEconomyTick = now
    if (expired) {
      activeInstance?.onEconomyChange?.()
      pushDdzEconomy()
    }
  }, 1000)
  syncBodyFlags()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('keydown', onUserPresenceActivity, { passive: true })
  window.addEventListener('pointerdown', onUserPresenceActivity, { passive: true })
  window.addEventListener('wheel', onUserPresenceActivity, { passive: true })
  window.addEventListener('pointerdown', onFirstGesturePointerDown, { passive: true })
  window.addEventListener('keydown', onFirstGestureKeydown, { passive: true })
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('pagehide', reportBackgroundOnUnload)
  window.addEventListener('beforeunload', reportBackgroundOnUnload)
  window.addEventListener('pageshow', onPageShow)
  document.addEventListener('visibilitychange', onVisibilityChange)
  resetIdleAwayTimer()
  addLog(`arcade.boot -> 工作台已就绪（共 ${GAMES_MANIFEST.length} 款游戏）`, 'ok')
  void bootCloudSync({
    onBeforeAccountSwitch: handleBeforeCloudAccountSwitch,
    onHydrated: handleCloudHydrated,
    onLoggedOut: handleCloudLoggedOut,
    onLeaderboardUpdated: () => {
      pushDdzLeaderboard()
    }
  })
  void bootLan()
})

onBeforeUnmount(() => {
  if (profileHydrateUnsub) {
    profileHydrateUnsub()
    profileHydrateUnsub = null
  }
  disposeCloudSync()
  if (economyClock !== null) window.clearInterval(economyClock)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('keydown', onUserPresenceActivity)
  window.removeEventListener('pointerdown', onUserPresenceActivity)
  window.removeEventListener('wheel', onUserPresenceActivity)
  detachGestureUnlockListeners()
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('pagehide', reportBackgroundOnUnload)
  window.removeEventListener('beforeunload', reportBackgroundOnUnload)
  window.removeEventListener('pageshow', onPageShow)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  clearBlurAwayTimer()
  clearIdleAwayTimer()
  clearAiReplyTimer()
  stopCooldownTicker()
  stopReconnectTicker()
  clearDanmaku()
  if (leaveConfirmTimer !== null) {
    window.clearTimeout(leaveConfirmTimer)
    leaveConfirmTimer = null
  }
  if (bossRetryTimer !== null) {
    window.clearTimeout(bossRetryTimer)
    bossRetryTimer = null
  }
  if (recoveredFinishTimer !== null) {
    window.clearTimeout(recoveredFinishTimer)
    recoveredFinishTimer = null
  }
  for (const unsub of unsubscribers) {
    try { unsub() } catch { /* ignore */ }
  }
  unsubscribers.length = 0
  destroyActiveGame()
  onlineClient.dispose()
  gameAudio.dispose()
  disposeAudio()
})
</script>

<template>
  <div class="plugin-arcade-shell">
    <div class="arcade-root">
      <div class="vscode-app">
        <!-- 单层原生 IDE / 设计稿顶栏（融合窗口拖拽与控制三键） -->
        <header class="titlebar" @pointerdown="onTitlebarPointerDown" @dblclick="onTitlebarDblClick">
          <div class="titlebar-left only-vscode">
            <IdeIcons name="vscode-logo" :size="16" />
            <nav class="menu-bar">
              <span>File</span><span>Edit</span><span>Selection</span><span>View</span>
              <span>Go</span><span>Run</span><span>Terminal</span><span>Help</span>
            </nav>
          </div>

          <div class="titlebar-left only-idea">
            <IdeIcons name="idea-logo" :size="20" />
            <span class="ij-hamburger" title="主菜单"><IdeIcons name="menu-hamburger" :size="15" /></span>
            <nav class="ij-menu-bar">
              <span class="ij-menu-item">文件(F)</span>
              <span class="ij-menu-item">编辑(E)</span>
              <span class="ij-menu-item">视图(V)</span>
              <span class="ij-menu-item">导航(N)</span>
              <span class="ij-menu-item">代码(C)</span>
              <span class="ij-menu-item">重构(R)</span>
              <span class="ij-menu-item">构建(B)</span>
              <span class="ij-menu-item">运行(U)</span>
              <span class="ij-menu-item">工具(T)</span>
              <span class="ij-menu-item">Git(G)</span>
              <span class="ij-menu-item">窗口(W)</span>
              <span class="ij-menu-item">帮助(H)</span>
            </nav>
            <span class="ij-project-pill">
              <span class="ij-project-badge" :class="{ 'is-idea-grad': stealthMode }">{{ stealthMode ? 'GT' : 'BC' }}</span>
              <span>{{ stealthMode ? 'git_train' : 'backend-core' }}</span>
            </span>
            <span class="ij-branch-pill">
              <IdeIcons name="branch" :size="13" />
              <span class="ij-branch-text">{{ stealthMode ? 'dev_test' : 'main' }}</span>
            </span>
          </div>

          <div class="titlebar-left only-design">
            <IdeIcons name="figma-logo" :size="18" />
            <div class="figma-tools">
              <span class="fig-tool active" title="Move (V)"><IdeIcons name="tool-move" :size="14" /></span>
              <span class="fig-tool" title="Frame (F)"><IdeIcons name="tool-frame" :size="14" /></span>
              <span class="fig-tool" title="Rectangle (R)"><IdeIcons name="tool-rect" :size="14" /></span>
              <span class="fig-tool" title="Pen (P)"><IdeIcons name="tool-pen" :size="14" /></span>
              <span class="fig-tool" title="Text (T)"><IdeIcons name="tool-text" :size="14" /></span>
              <span class="fig-tool" title="Hand (H)"><IdeIcons name="tool-hand" :size="14" /></span>
              <span class="fig-tool" title="Comment (C)"><IdeIcons name="tool-comment" :size="14" /></span>
            </div>
          </div>

          <div class="titlebar-left only-jsdesign">
            <span class="jsd-logo" title="即时设计"><IdeIcons name="jsd-logo" :size="18" /></span>
            <div class="jsd-tools">
              <span class="jsd-tool active" title="选择 (V)"><IdeIcons name="tool-move" :size="14" /></span>
              <span class="jsd-tool" title="画板 (A)"><IdeIcons name="tool-artboard" :size="14" /></span>
              <span class="jsd-tool" title="矩形 (R)"><IdeIcons name="tool-rect" :size="14" /></span>
              <span class="jsd-tool" title="钢笔 (P)"><IdeIcons name="tool-pen" :size="14" /></span>
              <span class="jsd-tool" title="文本 (T)"><IdeIcons name="tool-text" :size="14" /></span>
              <span class="jsd-tool" title="资源库"><IdeIcons name="tool-library" :size="14" /></span>
            </div>
          </div>

          <div class="titlebar-center titlebar-drag">
            <div
              v-if="currentTheme !== 'idea'"
              class="command-search"
              :title="stealthMode ? '' : '按 Esc 一键切换纯工作内容伪装'"
              @click="stealthMode ? undefined : toggleStealth()"
              @dblclick.stop="onStealthResumeDblClick"
            >
              <IdeIcons v-if="currentTheme === 'vscode'" name="search" :size="12" />
              <span>{{ titlebarFileText }}</span>
            </div>
          </div>

          <div class="titlebar-right">
            <div class="ij-run-group only-idea">
              <span class="ij-config-pill">
                <IdeIcons name="java-service" :size="13" />
                <span>{{ stealthMode ? 'RuoYiAdminApplication' : 'SpringBootApp' }}</span>
                <IdeIcons name="chevron-down" :size="11" />
              </span>
              <span class="ij-run-btn" title="Run"><IdeIcons name="run-play" :size="15" /></span>
              <span class="ij-debug-btn" title="Debug"><IdeIcons name="debug-bug" :size="15" /></span>
              <span class="ij-more-btn" title="More Actions"><IdeIcons name="more-vert" :size="14" /></span>
              <span class="ij-toolbar-sep"></span>
              <span class="ij-action-btn" title="Translation"><IdeIcons name="translate" :size="15" /></span>
              <span class="ij-action-btn" title="Build Project"><IdeIcons name="build-hammer" :size="15" /></span>
              <span class="ij-action-btn" title="Search Everywhere"><IdeIcons name="search" :size="15" /></span>
              <span class="ij-action-btn" title="Settings"><IdeIcons name="settings" :size="15" /></span>
            </div>
            <div class="figma-right-group only-design">
              <div class="figma-avatar-stack">
                <span class="figma-avatar">D</span>
              </div>
              <span class="figma-share-btn">Share</span>
              <span class="figma-zoom">100% <IdeIcons name="chevron-down" :size="11" /></span>
            </div>
            <div class="jsd-right-group only-jsdesign">
              <div class="jsd-avatar-stack">
                <span class="jsd-avatar">设</span>
              </div>
              <span class="jsd-share-btn">分享协作</span>
              <span class="jsd-play-btn" title="演示原型"><IdeIcons name="play-proto" :size="11" /></span>
              <span class="jsd-zoom">100% <IdeIcons name="chevron-down" :size="11" /></span>
            </div>
            <button
              v-if="canBossStealth && !stealthMode"
              type="button"
              id="btn-boss-stealth"
              class="boss-stealth-btn stealth-hide"
              :class="{ 'is-active': hostBossPaused }"
              title="一键让全员进入伪装并暂停对局（F9 或 Alt+Shift+B；伪装态再按一次或双击顶栏/状态栏恢复）"
              @click="toggleBossStealth()"
            >
              <IdeIcons :name="hostBossPaused ? 'play-sm' : 'shield'" :size="13" />
              <span>{{ hostBossPaused ? '全员恢复' : '全员伪装' }}</span>
            </button>
            <select
              id="theme-select"
              class="theme-select stealth-hide"
              :value="currentTheme"
              title="切换工作台伪装风格"
              @change="onThemeSelect"
            >
              <option value="vscode">Theme: VS Code</option>
              <option value="idea">Theme: IntelliJ IDEA</option>
              <option value="design">Theme: Figma</option>
              <option value="jsdesign">Theme: 即时设计</option>
            </select>
            <button type="button" id="btn-stealth-toggle" class="win-pill stealth-hide" @click="toggleStealth()">
              Esc: 伪装
            </button>
            <div class="win-controls-group">
              <button type="button" class="win-ctrl-btn" aria-label="最小化" @click="winOp('minimize')">
                <IdeIcons name="win-min" :size="11" />
              </button>
              <button type="button" class="win-ctrl-btn" aria-label="最大化或还原" @click="winOp('maximize')">
                <IdeIcons name="win-max" :size="11" />
              </button>
              <button type="button" class="win-ctrl-btn win-ctrl-close" aria-label="关闭窗口" @click="winOp('close')">
                <IdeIcons name="win-close" :size="11" />
              </button>
            </div>
          </div>
        </header>

        <!-- 工作区主体 -->
        <div class="workbench workbench-gate-host">
          <CloudGateOverlay :stealth="stealthMode" />
          <aside class="activity-bar">
            <template v-if="stealthMode && currentTheme === 'idea'">
              <button type="button" class="act-item active" title="项目"><IdeIcons name="idea-project" :size="18" /></button>
              <button type="button" class="act-item" title="提交"><IdeIcons name="commit" :size="18" /></button>
              <button type="button" class="act-item" title="结构"><IdeIcons name="structure" :size="18" /></button>
              <button type="button" class="act-item" title="更多"><IdeIcons name="idea-more" :size="18" /></button>
              <div class="act-bottom">
                <button type="button" class="act-item" title="调试"><IdeIcons name="idea-debug-tab" :size="17" /></button>
                <button type="button" class="act-item" title="服务"><IdeIcons name="services" :size="17" /></button>
                <button type="button" class="act-item" title="终端"><IdeIcons name="terminal" :size="17" /></button>
                <button type="button" class="act-item" title="问题"><IdeIcons name="problems" :size="17" /></button>
              </div>
            </template>
            <template v-else-if="stealthMode && currentTheme === 'vscode'">
              <button type="button" class="act-item active" title="Explorer"><IdeIcons name="vsc-files" :size="20" /></button>
              <button type="button" class="act-item" title="Search"><IdeIcons name="vsc-search" :size="20" /></button>
              <button type="button" class="act-item" title="Source Control"><IdeIcons name="vsc-scm" :size="20" /></button>
              <button type="button" class="act-item" title="Run and Debug"><IdeIcons name="vsc-debug" :size="20" /></button>
              <button type="button" class="act-item" title="Extensions"><IdeIcons name="vsc-ext" :size="20" /></button>
              <div class="act-bottom">
                <button type="button" class="act-item" title="Accounts"><IdeIcons name="vsc-account" :size="20" /></button>
                <button type="button" class="act-item" title="Manage"><IdeIcons name="settings" :size="20" /></button>
              </div>
            </template>
            <template v-else>
              <button
                type="button"
                class="act-item"
                :class="{ active: activeSide === 'explorer' }"
                title="游戏列表"
                @click="activeSide = 'explorer'"
              >
                <IdeIcons :name="currentTheme === 'idea' ? 'idea-project' : 'vsc-files'" :size="19" />
              </button>
              <button
                type="button"
                class="act-item act-lan-btn"
                :class="{ active: activeSide === 'online' }"
                title="局域网联机"
                @click="activeSide = 'online'"
              >
                <IdeIcons name="globe" :size="19" />
                <span v-if="!stealthMode && onlinePeerCount > 0" class="act-badge">{{ onlinePeerCount > 9 ? '9+' : onlinePeerCount }}</span>
              </button>
              <button
                type="button"
                class="act-item"
                :class="{ active: activeSide === 'stats' }"
                title="本地战绩与最高分"
                @click="activeSide = 'stats'"
              >
                <IdeIcons name="trophy" :size="19" />
              </button>
              <button
                type="button"
                class="act-item"
                :class="{ active: activeSide === 'info' }"
                title="说明与快捷键"
                @click="activeSide = 'info'"
              >
                <IdeIcons name="info" :size="19" />
              </button>
              <div v-if="currentTheme === 'vscode'" class="act-bottom">
                <button type="button" class="act-item" title="Accounts"><IdeIcons name="vsc-account" :size="19" /></button>
                <button type="button" class="act-item" title="Settings"><IdeIcons name="settings" :size="19" /></button>
              </div>
            </template>
          </aside>

          <aside class="sidebar">
            <div class="sidebar-header">
              <span class="sidebar-title">{{ sidebarTitle }}</span>
              <div v-if="stealthMode && (currentTheme === 'idea' || currentTheme === 'vscode')" class="sidebar-actions">
                <button type="button" class="sidebar-act-btn" title="新建" @click="expandAllStealthTree">
                  <IdeIcons name="plus" :size="13" />
                </button>
                <button type="button" class="sidebar-act-btn" title="展开全部" @click="expandAllStealthTree">
                  <IdeIcons name="expand-all" :size="13" />
                </button>
                <button type="button" class="sidebar-act-btn" title="全部折叠" @click="collapseAllStealthTree">
                  <IdeIcons name="collapse-all" :size="13" />
                </button>
                <button type="button" class="sidebar-act-btn" title="更多">
                  <IdeIcons name="more-vert" :size="13" />
                </button>
              </div>
            </div>

            <!-- 视图 1：游戏列表与对战模式 -->
            <div class="side-view" :class="{ active: activeSide === 'explorer' }">
              <div class="tree-section game-only-section">
                <div class="tree-section-title">{{ brand.treeLabel }}</div>
                <ul class="file-tree" id="game-file-tree">
                  <li
                    class="home-tree-item"
                    :class="{ active: isHomeView }"
                    data-home="true"
                    @click="goHome"
                  >
                    <span class="file-icon">⌂</span>
                    <span class="file-name">首页</span>
                    <span class="file-cn">大厅</span>
                  </li>
                  <li
                    v-for="g in GAMES_MANIFEST"
                    :key="g.key"
                    :class="{ active: !isHomeView && currentGameKey === g.key }"
                    :data-game="g.key"
                    @click="selectGame(g.key)"
                  >
                    <span class="file-icon">{{ brand.icon }}</span>
                    <span class="file-name">{{ brand.files[g.key] }}</span>
                    <span class="file-cn">{{ g.short }}</span>
                  </li>
                </ul>
              </div>

              <!-- 伪装模式专用多级可折叠文件树 / 设计图层树 -->
              <div class="tree-section stealth-only-section hidden" id="stealth-tree-section">
                <div v-if="isDesignTheme" class="design-pages-sec">
                  <div class="design-sec-head">
                    <span>{{ currentTheme === 'jsdesign' ? '页面' : 'Pages' }}</span>
                    <IdeIcons name="plus" :size="12" />
                  </div>
                  <div
                    v-for="page in designPages"
                    :key="page"
                    class="design-page-item"
                    :class="{ active: activeDesignPage === page }"
                    @click="selectDesignPage(page)"
                  >
                    {{ page }}
                  </div>
                </div>
                <div v-if="isDesignTheme" class="design-sec-head" style="padding: 8px 10px 4px;">
                  <span>{{ currentTheme === 'jsdesign' ? '图层' : 'Layers' }}</span>
                </div>
                <div class="stealth-tree-list">
                  <div
                    v-for="row in flattenedStealthTree"
                    :key="row.node.id"
                    class="stealth-tree-row"
                    :class="{ 'is-active': isStealthNodeActive(row.node) }"
                    :style="{ '--depth': row.depth }"
                    @click="selectStealthNode(row.node)"
                  >
                    <span
                      class="st-chev"
                      :class="{ 'is-open': row.isExpanded, 'is-empty': !row.hasChildren }"
                    >
                      <IdeIcons v-if="row.hasChildren" name="chevron-right" :size="12" />
                    </span>
                    <span class="st-icon" :class="treeNodeIconClass(row.node.kind)">
                      <IdeIcons :name="treeNodeIcon(row.node.kind)" :size="14" />
                    </span>
                    <span class="st-label">{{ row.node.label }}</span>
                  </div>
                </div>
              </div>

              <div v-show="!isHomeView" class="tree-section game-only-section" id="mode-sidebar-section">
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
                  <button
                    type="button"
                    class="mode-btn mode-btn-online"
                    :class="{ active: currentMode === 'online' }"
                    @click="selectMode('online')"
                  >
                    <span>🌐 局域网联机</span>
                    <span v-if="!stealthMode && room" class="mode-mini-pill">{{ room.roomCode }}</span>
                    <span v-else-if="!stealthMode && onlinePeerCount > 0" class="mode-mini-pill">{{ onlinePeerCount }} 在线</span>
                  </button>
                </div>
              </div>

              <div v-if="!isHomeView && isSoloOnly && !stealthMode" class="tree-section game-only-section">
                <div class="solo-hint-box">纯单机游戏不支持局域网联机</div>
              </div>

              <div class="tree-section game-only-section">
                <div class="tree-section-title">▾ PROFILE (玩家档案)</div>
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
                  <div class="room-status">
                    {{ lanSupported ? (lanRunning ? `局域网已就绪 · ${onlinePeerCount} 位同事在线` : '局域网服务启动中…') : '离线模式 · 需升级桌面端支持联机' }}
                  </div>
                </div>
              </div>
            </div>

            <!-- 视图 2：局域网联机控制台 -->
            <div class="side-view" :class="{ active: activeSide === 'online' }">
              <div id="online-sidebar-box" class="online-console">
                <button
                  type="button"
                  class="online-back-btn"
                  @click="activeSide = 'explorer'"
                >
                  ← 返回游戏列表
                </button>

                <div v-if="!lanSupported" class="lan-upgrade-card">
                  <strong>需升级桌面端支持局域网联机</strong>
                  <p>当前宿主或浏览器预览未提供原生局域网通道，单机打 AI 与本地双人同屏可正常使用。</p>
                </div>

                <template v-else>
                  <!-- 顶部状态条：扩展状态选择器、音效/静音、后台常驻 -->
                  <div class="online-card">
                    <div class="online-strip">
                      <button
                        type="button"
                        class="status-trigger-btn"
                        :class="{ open: statusPickerOpen }"
                        :title="statusNote ? `${selfDisplayLabel} · ${statusNote}` : `当前状态：${selfDisplayLabel}`"
                        @click="toggleStatusPicker"
                      >
                        <i class="peer-dot" :class="`peer-dot-${selfDisplayTone}`"></i>
                        <span class="status-trigger-label">{{ selfDisplayLabel }}</span>
                        <span v-if="statusNote" class="status-trigger-note">· {{ statusNote }}</span>
                        <span class="status-trigger-caret">{{ statusPickerOpen ? '▴' : '▾' }}</span>
                      </button>
                      <button
                        type="button"
                        class="mute-btn"
                        :class="{ 'is-muted': muted }"
                        :title="muted ? '点击开启背景音乐、语音与音效' : '点击静音（办公模式）'"
                        @click="toggleMuted"
                      >
                        {{ muted ? '🔇 静音' : '🔔 音效' }}
                      </button>
                    </div>

                    <div v-if="statusPickerOpen" class="status-picker-panel" @keydown="onStatusPopoverKeydown">
                      <div class="status-opt-grid">
                        <button
                          v-for="opt in MANUAL_PRESENCE_OPTIONS"
                          :key="opt.key || 'idle'"
                          type="button"
                          class="status-opt-btn"
                          :class="{ active: manualActivity === opt.key }"
                          :title="opt.hint"
                          @click="setManualActivity(opt.key)"
                        >
                          <i class="peer-dot" :class="`peer-dot-${opt.tone}`"></i>
                          <span>{{ opt.label }}</span>
                        </button>
                      </div>
                      <form class="status-note-row" @submit.prevent="saveStatusNote">
                        <input
                          ref="statusNoteInputRef"
                          v-model="statusNoteDraft"
                          type="text"
                          class="ide-input status-note-input"
                          :maxlength="MAX_STATUS_NOTE_CHARS"
                          placeholder="短签名（≤12字，如 差一人麻将）"
                        />
                        <button type="submit" class="ide-btn mini-btn ide-btn-primary">保存</button>
                        <button
                          v-if="statusNote"
                          type="button"
                          class="ide-btn mini-btn"
                          @click="clearStatusNote"
                        >
                          清空
                        </button>
                      </form>
                      <div class="status-picker-tip">
                        开会/干饭/勿扰自动屏蔽邀请弹窗；切屏 20s 或静置 5 分钟自动暂离，后台常驻会在关闭主窗时尽力同步。
                      </div>
                    </div>

                    <label class="bg-reside-row">
                      <div class="bg-reside-text">
                        <strong>后台常驻侦测</strong>
                        <small>关闭主窗释放内存与 GPU，仅保留轻量侦测</small>
                      </div>
                      <button
                        type="button"
                        class="toggle-pill"
                        :class="{ on: backgroundEnabled }"
                        :aria-pressed="backgroundEnabled"
                        @click="toggleBackgroundEnabled"
                      >
                        <span class="toggle-knob"></span>
                      </button>
                    </label>
                  </div>

                  <!-- 首次防火墙提示条 -->
                  <div v-if="firewallHint" class="fw-hint-bar">
                    <span>若搜不到同事，请在系统防火墙放行本应用局域网访问。</span>
                    <button type="button" class="ide-btn fw-ok-btn" @click="handleDismissFirewallHint">知道了</button>
                  </div>

                  <!-- 房间面板 -->
                  <div v-if="room" class="online-card room-active-card">
                    <div class="room-head-row">
                      <button type="button" class="room-code-btn" title="点击复制房间码" @click="copyRoomCode">
                        <span>#{{ room.roomCode }}</span>
                        <small>复制</small>
                      </button>
                      <span class="room-cap-pill">{{ room.members.length }} / {{ room.maxPlayers }}</span>
                      <span class="room-role-tag" :class="{ host: isHost, spectator: isSpectator }">
                        {{ isSpectator ? '观战' : isHost ? '房主' : '访客' }}
                      </span>
                    </div>

                    <div class="room-game-meta">
                      <strong>{{ room.gameTitle }}</strong>
                      <small>{{ isSpectator ? '只读观战中' : room.phase === 'playing' ? '对局中' : '等待中' }} · {{ getOnlineGroupLabel(room.gameKey) }}</small>
                    </div>

                    <div v-if="reconnectWait" class="reconnect-wait-inline">
                      <span>{{ reconnectWait.disconnectedNames.join('、') || '玩家' }} 断线等待重连</span>
                      <strong>{{ reconnectWaitCountdown }}</strong>
                    </div>

                    <!-- 席位列表 -->
                    <div class="sub-sec-title">房间席位</div>
                    <div class="seat-list">
                      <div v-for="m in sortedMembers" :key="`${m.peerId}-${m.seat}`" class="seat-row">
                        <span class="seat-idx">#{{ m.seat + 1 }}</span>
                        <span class="seat-name">
                          {{ m.nickname }}
                          <em v-if="m.peerId === selfPeerId">(我)</em>
                        </span>
                        <span v-if="m.isAi" class="seat-tag tag-ai">AI</span>
                        <span v-else-if="m.role === 'host'" class="seat-tag tag-host">房主</span>
                        <span v-else class="seat-tag">访客</span>
                        <span class="seat-conn" :class="m.connected ? 'ok' : 'reconn'">
                          {{ m.connected ? '在线' : '重连中' }}
                        </span>
                      </div>
                    </div>

                    <!-- 观战席位 -->
                    <template v-if="roomSpectators.length > 0">
                      <div class="sub-sec-title">观战席 ({{ roomSpectators.length }})</div>
                      <div class="seat-list">
                        <div v-for="sp in roomSpectators" :key="sp.peerId" class="seat-row spectator-row">
                          <span class="seat-idx">观</span>
                          <span class="seat-name">
                            {{ sp.nickname }}
                            <em v-if="sp.peerId === selfPeerId">(我)</em>
                          </span>
                          <span class="seat-tag tag-spec">观战</span>
                          <span class="seat-conn" :class="sp.connected ? 'ok' : 'reconn'">
                            {{ sp.connected ? '在线' : '重连中' }}
                          </span>
                        </div>
                      </div>
                    </template>

                    <!-- 已发送邀请实时回执 -->
                    <template v-if="room.invites.length > 0">
                      <div class="sub-sec-title">邀请回执</div>
                      <div class="invite-list">
                        <div v-for="inv in room.invites" :key="inv.inviteId" class="invite-row">
                          <div class="invite-row-info">
                            <span class="invite-row-name">{{ inv.peerName }}</span>
                            <span class="inv-status-pill" :class="`inv-tone-${inviteStatusTone(inv.status)}`">
                              {{ inviteStatusLabel(inv.status) }}
                            </span>
                          </div>
                          <button
                            v-if="isHost && (inv.status === 'sending' || inv.status === 'pending')"
                            type="button"
                            class="ide-btn mini-btn"
                            @click="handleCancelInvite(inv.inviteId)"
                          >
                            取消
                          </button>
                          <button
                            v-else-if="isHost && !roomFull && canRetryInvite(inv.status)"
                            type="button"
                            class="ide-btn mini-btn"
                            @click="handleInvitePeer(inv.peerId)"
                          >
                            重邀
                          </button>
                        </div>
                      </div>
                    </template>

                    <!-- 房间操作按钮 -->
                    <div class="room-actions-stack">
                      <button
                        v-if="isHost && room.phase === 'lobby' && !isLoungeRoom && (room.maxPlayers >= 3 || room.members.length < room.maxPlayers)"
                        type="button"
                        class="ide-btn full-w"
                        @click="handleToggleFillAi"
                      >
                        {{ room.fillWithAi ? '✓ 已开启 AI 补齐空位' : '+ 开启 AI 补齐空位' }}
                      </button>
                      <button
                        v-if="isHost && room.phase === 'lobby' && !isLoungeRoom"
                        type="button"
                        class="ide-btn ide-btn-primary full-w"
                        :disabled="!canStartGame || roomBusy"
                        :title="startDisabledHint"
                        @click="handleStartGame"
                      >
                        {{ roomBusy ? '启动中…' : '开始对局' }}
                      </button>
                      <button
                        v-if="isHost && room.phase === 'playing' && !isLoungeRoom"
                        type="button"
                        class="ide-btn full-w"
                        @click="handleEndGame"
                      >
                        结束本局并返回房间
                      </button>
                      <button
                        type="button"
                        class="ide-btn full-w"
                        :class="{ 'btn-danger-confirm': confirmLeaveRoom }"
                        @click="requestLeaveRoom"
                      >
                        {{ confirmLeaveRoom ? (isSpectator ? '再点一次退出观战' : isHost ? '再点一次确认解散' : '再点一次确认离开') : (isSpectator ? '退出观战' : isHost ? (isLoungeRoom ? '解散研讨室' : '解散房间') : (isLoungeRoom ? '离开研讨室' : '离开房间')) }}
                      </button>
                    </div>
                  </div>

                  <!-- 未建房入口 -->
                  <div v-else class="online-card">
                    <!-- 20分钟闪退待重连对局恢复卡 -->
                    <div v-if="activeRecoverableMatches.length > 0" class="recoverable-match-box">
                      <div class="sub-sec-title">可恢复对局（20分钟内）</div>
                      <div v-for="rec in activeRecoverableMatches" :key="rec.roomId" class="recoverable-item">
                        <div class="recoverable-meta">
                          <strong>{{ rec.gameTitle }} <span>#{{ rec.roomCode }}</span></strong>
                          <small>
                            {{ rec.myRole === 'host' ? '房主' : '访客' }} · {{ rec.actionCount }} 步 · 剩 {{ formatCountdownMmSs(rec.reconnectExpiresAt, nowTickMs) }}
                          </small>
                        </div>
                        <div class="recoverable-actions">
                          <button
                            type="button"
                            class="ide-btn ide-btn-primary mini-btn"
                            :disabled="Boolean(resumeBusyRoomId)"
                            @click="handleResumeMatch(rec)"
                          >
                            {{ resumeBusyRoomId === rec.roomId ? '恢复中…' : (rec.myRole === 'host' ? '恢复对局' : '重连对局') }}
                          </button>
                          <button
                            type="button"
                            class="ide-btn mini-btn"
                            @click="handleDeleteMatchRecord(rec.roomId)"
                          >
                            放弃
                          </button>
                        </div>
                      </div>
                    </div>

                    <div class="lounge-quick-card">
                      <strong>{{ LOUNGE_GAME_TITLE }}（6 人大厅）</strong>
                      <small>无需开局即可群聊与互丢挑衅语录，lobby 阶段不占对局日志。</small>
                      <button
                        type="button"
                        class="ide-btn full-w"
                        :disabled="roomBusy"
                        @click="handleCreateLounge"
                      >
                        {{ roomBusy ? '创建中…' : `进入${LOUNGE_GAME_TITLE}（最多 6 人）` }}
                      </button>
                    </div>
                    <div v-if="isHomeView" class="create-room-box">
                      <div class="create-room-info">
                        <strong>选择游戏建房</strong>
                        <small>{{ getOnlineGroupLabel(onlineCreateGameKey) }} · {{ getPlayerRangeLabel(onlineCreateGameKey) }}</small>
                      </div>
                      <select
                        v-model="onlineCreateGameKey"
                        class="ide-input mini-select"
                        aria-label="选择要创建联机房间的游戏"
                      >
                        <option v-for="g in onlineSupportedGames" :key="g.key" :value="g.key">
                          {{ g.short }}（{{ getPlayerRangeLabel(g.key) }}）
                        </option>
                      </select>
                      <button
                        type="button"
                        class="ide-btn ide-btn-primary full-w"
                        :disabled="roomBusy"
                        @click="handleCreateRoom"
                      >
                        {{ roomBusy ? '创建中…' : '创建联机房间' }}
                      </button>
                    </div>
                    <div v-else-if="currentOnlineSupported" class="create-room-box">
                      <div class="create-room-info">
                        <strong>{{ currentMeta.short }}</strong>
                        <small>{{ getOnlineGroupLabel(currentGameKey) }} · {{ getPlayerRangeLabel(currentGameKey) }}</small>
                      </div>
                      <button
                        type="button"
                        class="ide-btn ide-btn-primary full-w"
                        :disabled="roomBusy"
                        @click="handleCreateRoom"
                      >
                        {{ roomBusy ? '创建中…' : '创建联机房间' }}
                      </button>
                    </div>
                    <div v-else class="solo-hint-box">
                      当前选中「{{ currentMeta.short }}」为纯单机游戏，请切换至双人或多人游戏后再建房邀请。
                    </div>
                  </div>

                  <!-- 同局域网在线玩家 -->
                  <div class="online-card">
                    <div class="lobby-header">
                      <span>同局域网在线玩家 <span class="lobby-count">{{ onlinePeerCount }}</span></span>
                      <button
                        type="button"
                        class="ide-btn mini-btn"
                        :disabled="refreshingPeers"
                        @click="handleRefreshPeers"
                      >
                        {{ refreshingPeers ? '刷新中…' : '刷新' }}
                      </button>
                    </div>

                    <div class="lobby-list online-peer-list">
                      <div v-if="!remotePeerEntries.length" class="lobby-empty">
                        暂未发现同网段其他玩家，可点击刷新或下方手动 IP 探测。
                      </div>
                      <div
                        v-for="entry in remotePeerEntries"
                        :key="entry.peer.peerId"
                        class="lobby-item peer-card"
                        :class="{ 'peer-is-lfg': entry.presence.tone === 'lfg' }"
                      >
                        <div class="lobby-item-info">
                          <div class="lobby-item-top">
                            <i class="peer-dot" :class="`peer-dot-${entry.presence.tone}`"></i>
                            <span class="peer-nick">{{ entry.peer.nickname }}</span>
                            <span class="peer-state-tag" :class="`st-${entry.presence.tone}`">{{ entry.presence.label }}</span>
                          </div>
                          <div class="lobby-item-sub">
                            {{ entry.peer.deviceName }} · {{ entry.peer.ip }}
                            <template v-if="entry.presence.gameKey"> · {{ peerGameShort(entry.presence.gameKey) }}</template>
                            <template v-if="entry.peer.manual"> · 手动</template>
                          </div>
                          <div v-if="entry.presence.note" class="peer-note-line" :title="entry.presence.note">
                            “{{ entry.presence.note }}”
                          </div>
                        </div>
                        <button
                          v-if="onlineClient.supportsLoans && isInDebt && !hasOverdueLoan"
                          type="button"
                          class="ide-btn lobby-join-btn ide-btn-loan"
                          :title="`向 ${entry.peer.nickname} 申请云豆借款`"
                          @click="openLoanRequest(entry.peer)"
                        >
                          借款
                        </button>
                        <button
                          v-if="canSpectatePeer(entry.peer)"
                          type="button"
                          class="ide-btn lobby-join-btn ide-btn-spectate"
                          :disabled="spectateBusy"
                          :title="`观战 ${entry.peer.nickname} 的对局（只读）`"
                          @click="handleSpectatePeer(entry.peer)"
                        >
                          {{ spectateBusy ? '进入中' : '观战' }}
                        </button>
                        <button
                          v-else
                          type="button"
                          class="ide-btn lobby-join-btn"
                          :class="{ 'ide-btn-primary': !getInviteDisabledReason(entry.peer, entry.presence) }"
                          :disabled="Boolean(getInviteDisabledReason(entry.peer, entry.presence))"
                          :title="getInviteDisabledReason(entry.peer, entry.presence) || `邀请 ${entry.peer.nickname} 加入房间`"
                          @click="handleInvitePeer(entry.peer.peerId)"
                        >
                          {{ getInviteDisabledReason(entry.peer, entry.presence) || '邀请' }}
                        </button>
                      </div>
                    </div>

                    <!-- 手动 IP 探测 -->
                    <form class="probe-row" @submit.prevent="handleProbePeer">
                      <input
                        v-model="probeAddress"
                        type="text"
                        class="ide-input probe-input"
                        placeholder="IP 或 IP:端口（如 192.168.1.20）"
                      />
                      <button
                        type="submit"
                        class="ide-btn mini-btn"
                        :disabled="probing || !probeAddress.trim()"
                      >
                        {{ probing ? '探测中' : '探测' }}
                      </button>
                    </form>
                  </div>

                  <!-- 借还款入口统一跳转云豆中心，避免重复维护操作界面。 -->
                  <div v-if="isCloudMode || onlineClient.supportsLoans" class="online-card loans-card">
                    <div class="lobby-header">
                      <strong>云豆借还记录</strong>
                      <button type="button" class="ide-btn mini-btn" @click="openEconomyCenter('loans')">
                        查看与管理<span v-if="pendingIncomingLoans.length">（{{ pendingIncomingLoans.length }} 待审批）</span>
                      </button>
                    </div>
                    <p class="lobby-empty">{{ hasOverdueLoan ? '存在逾期借款，请前往云豆中心处理。' : '借入、借出、审批和还款在云豆中心统一管理。' }}</p>
                  </div>

                  <!-- 联机对局记录（持久化 / 20分钟闪退恢复） -->
                  <div v-if="canSpectateAndRecords" class="online-card records-card">
                    <div class="lobby-header">
                      <button
                        type="button"
                        class="records-toggle-btn"
                        @click="recordsOpen = !recordsOpen; if (recordsOpen) refreshMatchRecords()"
                      >
                        {{ recordsOpen ? '▾' : '▸' }} 对局记录
                        <span class="lobby-count">{{ matchRecords.length }}</span>
                      </button>
                      <button
                        type="button"
                        class="ide-btn mini-btn"
                        @click="refreshMatchRecords"
                      >
                        刷新
                      </button>
                    </div>
                    <div v-if="recordsOpen" class="records-list">
                      <div v-if="matchRecords.length === 0" class="lobby-empty">
                        暂无已保存的联机对局记录。
                      </div>
                      <div v-for="rec in matchRecords" :key="rec.roomId" class="record-row">
                        <div class="record-meta">
                          <div class="record-title-line">
                            <strong>{{ rec.gameTitle }}</strong>
                            <span class="record-code">#{{ rec.roomCode }}</span>
                            <span class="record-pill" :class="`tone-${matchPhaseTone(rec)}`">{{ matchPhaseLabel(rec) }}</span>
                          </div>
                          <small>
                            {{ formatTime(rec.updatedAt) }} · {{ rec.actionCount }} 步 · {{ rec.playerNames.join(' / ') || '未知' }}
                          </small>
                        </div>
                        <div class="record-actions">
                          <button
                            v-if="!room && rec.recoverable && (rec.reconnectExpiresAt === 0 || rec.reconnectExpiresAt > nowTickMs)"
                            type="button"
                            class="ide-btn ide-btn-primary mini-btn"
                            :disabled="Boolean(resumeBusyRoomId)"
                            @click="handleResumeMatch(rec)"
                          >
                            恢复
                          </button>
                          <button
                            type="button"
                            class="ide-btn mini-btn"
                            @click="handleDeleteMatchRecord(rec.roomId)"
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
              </div>
            </div>

            <!-- 视图 3：同服务器排行榜 + 我的战绩 -->
            <div class="side-view" :class="{ active: activeSide === 'stats' }">
              <div class="lb-panel">
                <div class="stats-subtabs" role="tablist" aria-label="排行与战绩">
                  <button
                    type="button"
                    role="tab"
                    class="stats-subtab-btn"
                    :class="{ active: statsTab === 'leaderboard' }"
                    :aria-selected="statsTab === 'leaderboard'"
                    @click="statsTab = 'leaderboard'"
                  >
                    排行榜
                  </button>
                  <button
                    type="button"
                    role="tab"
                    class="stats-subtab-btn"
                    :class="{ active: statsTab === 'mine' }"
                    :aria-selected="statsTab === 'mine'"
                    @click="statsTab = 'mine'"
                  >
                    我的战绩
                  </button>
                </div>

                <LeaderboardPanel v-if="statsTab === 'leaderboard'" />

                <template v-else>
                  <div class="lb-controls">
                    <select v-model="selectedStatsGame" class="ide-input">
                      <option value="all">全部游戏</option>
                      <option v-for="g in GAMES_MANIFEST" :key="g.key" :value="g.key">
                        {{ g.short }} ({{ g.title }})
                      </option>
                    </select>
                    <button v-if="!isCloudMode" type="button" class="ide-btn" @click="handleClearStats">清空</button>
                  </div>

                  <div class="lb-section-title">{{ isCloudMode ? '战绩汇总（云端权威）' : '战绩汇总（本地持久化）' }}</div>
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
                    <div class="lb-section-title">
                      快速记录当前游戏：{{ currentMeta.short }}
                      <small v-if="isCloudMode" class="lb-local-note">仅本地备注，不计入云端榜与云豆</small>
                    </div>
                    <div class="lb-report-btns">
                      <button type="button" class="ide-btn ide-btn-primary" @click="reportResult('win', 0, false)">记一胜</button>
                      <button type="button" class="ide-btn" @click="reportResult('draw', 0, false)">记平局</button>
                      <button type="button" class="ide-btn" @click="reportResult('loss', 0, false)">记一负</button>
                    </div>
                  </div>
                </template>
              </div>
            </div>

            <!-- 视图 4：插件说明 -->
            <div class="side-view" :class="{ active: activeSide === 'info' }">
              <div class="guide-doc">
                <h4>// 云舵摸鱼游戏中心 (v1.3.0)</h4>
                <p>内置 <strong>{{ GAMES_MANIFEST.length }} 款</strong>经典休闲与棋牌游戏，支持单机 AI、本地双人同屏、<strong>原生局域网联机</strong>以及全游戏通用聊天与快捷挑衅（含 6 人「开发研讨室」闲聊大厅与双端限流防刷）。</p>
                <h4>// 局域网自动发现与邀请</h4>
                <p>自动发现同网段在线同事，支持手动输入 <code>IP</code> 或 <code>IP:端口</code> 探测（适应企业 Wi-Fi 隔离）。房主可建房、查看实时邀请回执、开启 AI 补位（斗地主/麻将/泡泡堂等）。</p>
                <p>纯单机游戏（消消乐、蜘蛛纸牌、天天酷跑、植物大战僵尸）不支持联机。</p>
                <h4>// 零 GPU 后台常驻侦测</h4>
                <p>开启「后台常驻侦测」后，关闭主窗会彻底销毁 WebView 释放内存与 GPU，仅在 Rust 原生层保留极轻量侦测。收到邀请时弹出右下角 <code>360×184</code> 液态玻璃卡片，支持 30s 倒计时、接受/拒绝/勿扰以及收到与接受双端合成提示音（可在联机面板静音）。</p>
                <h4>// Esc 防社死伪装与存储</h4>
                <p>按 <code>Esc</code> 一键切换纯工作画面（TypeScript / Java Spring / Figma 画板），并自动向局域网同步 <code>stealth</code> 状态停弹邀请卡片，退出后恢复原状态。战绩、皮肤、昵称与静音偏好通过 <code>opsdeckPlugin.storage</code> 持久化。</p>
              </div>
            </div>
          </aside>

          <!-- 主编辑区 + 底部终端 -->
          <div class="editor-column">
            <div ref="editorTabsRef" class="editor-tabs" id="editor-tabs" @wheel="onTabsWheel">
              <div
                class="editor-tab game-tab home-tab"
                :class="{ active: isHomeView }"
                data-home="true"
                @click="goHome"
              >
                <span class="file-icon">⌂</span>
                <span class="tab-name">首页</span>
              </div>
              <div
                v-for="g in GAMES_MANIFEST"
                :key="g.key"
                class="editor-tab game-tab"
                :class="{ active: !isHomeView && currentGameKey === g.key }"
                :data-game="g.key"
                @click="selectGame(g.key)"
              >
                <span class="file-icon">{{ brand.icon }}</span>
                <span class="tab-name">{{ brand.files[g.key] }}</span>
              </div>
              <template v-if="stealthMode && !isDesignTheme">
                <div
                  v-for="tab in activeStealthTabs"
                  :key="tab.id"
                  class="editor-tab stealth-tab"
                  :class="{ active: activeStealthFileId === tab.id }"
                  @click="selectStealthTab(tab.id)"
                >
                  <span class="tab-file-ico"><IdeIcons :name="tab.icon" :size="14" /></span>
                  <span class="tab-name">{{ tab.label }}</span>
                  <button
                    type="button"
                    class="tab-close"
                    aria-label="关闭标签"
                    @click.stop="closeStealthTab(tab.id)"
                  >
                    <IdeIcons name="close" :size="11" />
                  </button>
                </div>
              </template>
              <div v-else-if="stealthMode && isDesignTheme" class="editor-tab stealth-tab active" id="stealth-active-tab">
                <span class="tab-file-ico"><IdeIcons :name="currentTheme === 'jsdesign' ? 'layer-frame' : 'tool-frame'" :size="13" /></span>
                <span>{{ activeDesignPage }}</span>
              </div>
              <div class="tab-spacer"></div>
              <div class="tab-mode-badge" id="tab-mode-badge">{{ modeBadgeText }}</div>
            </div>

            <!-- 游戏舞台 -->
            <main v-show="!stealthMode" class="editor-surface" id="game-editor-view">
              <div class="breadcrumbs-bar">
                <span>{{ crumbText }}</span>
                <div class="game-toolbar">
                  <span v-if="!isHomeView" class="status-banner">{{ statusBanner }}</span>
                  <button
                    v-if="!stealthMode"
                    type="button"
                    class="bean-pill toolbar-bean-pill"
                    :class="{ 'is-debt': isInDebt, 'is-overdue': hasOverdueLoan, 'has-checkin': canCheckIn }"
                    :title="topBeanTitle"
                    @click="openTopBeanCenter"
                  >
                    <span>{{ isInDebt ? `负债 ${beanBalance}` : `云豆 ${beanBalance}` }}</span>
                    <span v-if="hasOverdueLoan" class="bean-inline-tag">逾期</span>
                    <span v-else-if="pendingIncomingLoans.length > 0" class="bean-count-tag">{{ pendingIncomingLoans.length }}</span>
                    <i v-if="canCheckIn && !hasOverdueLoan" class="bean-dot"></i>
                  </button>
                  <CloudSyncPill :stealth="stealthMode" />
                  <div v-if="!isHomeView && !isLoungeRoom" class="chat-toolbar-group" @keydown="onChatToolbarKeydown">
                    <button
                      type="button"
                      class="ide-btn"
                      :class="{ 'ide-btn-primary': chatDrawerOpen }"
                      title="打开聊天面板"
                      @click="toggleChatDrawer"
                    >
                      💬<span v-if="chatUnreadCount > 0" class="chat-unread-dot">{{ chatUnreadCount > 9 ? '9+' : chatUnreadCount }}</span>
                    </button>
                    <button
                      type="button"
                      class="ide-btn"
                      :class="{ 'ide-btn-primary': chatTauntOpen }"
                      title="快捷挑衅语录"
                      @click="toggleTauntPopover"
                    >
                      ⚡{{ chatTauntRemainSec > 0 ? ` ${chatTauntRemainSec}s` : '' }}
                    </button>
                    <button
                      type="button"
                      class="ide-btn"
                      :title="chatDanmakuEnabled ? '点击关闭顶部弹幕' : '点击开启顶部弹幕'"
                      @click="toggleChatDanmaku"
                    >
                      {{ chatDanmakuEnabled ? '弹幕' : '静默' }}
                    </button>
                  </div>
                  <AudioControlPopover
                    v-if="!stealthMode"
                    :muted="muted"
                    :stealth="stealthMode"
                    :packs-supported="packsSupported"
                    @toggle-muted="toggleMuted"
                    @toast="showToast"
                  />
                  <button
                    v-if="!isHomeView && activePackToolbarFolded && !isLoungeRoom && activePackConfig && activePackConfig.allowFallbackClassic !== false"
                    type="button"
                    class="ide-btn"
                    @click="handlePackFallbackClassic(activePackConfig.packId)"
                  >
                    {{ activePackConfig.fallbackLabel }}
                  </button>
                  <button
                    v-if="!isHomeView && activePackToolbarFolded && !isLoungeRoom"
                    type="button"
                    class="ide-btn pack-manage-btn"
                    :title="activePackManageTitle"
                    @click="togglePackDrawerFromToolbar"
                  >
                    资源管理<i v-if="activePackHasUpdate" class="pack-update-dot" aria-hidden="true"></i>
                  </button>
                  <button
                    v-if="!isHomeView && currentPackFallbackConfig"
                    type="button"
                    class="ide-btn"
                    @click="handleUsePack(currentPackFallbackConfig.packId)"
                  >
                    {{ currentPackFallbackConfig.usePackLabel }}
                  </button>
                  <button
                    v-if="!isHomeView && extraBtnLabel && !isLoungeRoom && !usePackView"
                    type="button"
                    class="ide-btn"
                    @click="triggerExtraButton"
                  >
                    {{ extraBtnLabel }}
                  </button>
                  <button
                    v-if="!isHomeView && !isLoungeRoom && !isSpectator && !usePackView"
                    type="button"
                    class="ide-btn"
                    :disabled="isRoomPlaying"
                    :title="isRoomPlaying ? '联机对局不支持悔棋' : '悔棋'"
                    @click="handleUndo"
                  >
                    ↩ 悔棋
                  </button>
                  <button
                    v-if="!isHomeView && !isLoungeRoom && !isSpectator && !usePackView"
                    type="button"
                    class="ide-btn ide-btn-primary"
                    :disabled="currentMode === 'online' && Boolean(room) && !isHost"
                    :title="currentMode === 'online' && room && !isHost ? '仅房主可重开本局' : '重开本局'"
                    @click="handleRestart"
                  >
                    ↺ 重开本局
                  </button>
                  <button
                    v-if="!isHomeView && isSpectator && room"
                    type="button"
                    class="ide-btn"
                    @click="requestLeaveRoom"
                  >
                    退出观战
                  </button>
                </div>
              </div>

              <!-- 切游戏、切模式或返回首页离开房间内联确认条（无原生 confirm） -->
              <div v-if="pendingSwitchGameKey || pendingSwitchMode || pendingSwitchHome" class="switch-confirm-bar">
                <span v-if="pendingSwitchHome">当前正在{{ isLoungeRoom ? LOUNGE_GAME_TITLE : '联机房间' }} #{{ room?.roomCode }} 中，返回首页将离开房间：</span>
                <span v-else-if="pendingSwitchGameKey">当前正在{{ isLoungeRoom ? LOUNGE_GAME_TITLE : '联机房间' }} #{{ room?.roomCode }} 中，切换至「{{ GAMES_BY_KEY[pendingSwitchGameKey]?.short }}」将离开房间：</span>
                <span v-else>当前正在{{ isLoungeRoom ? LOUNGE_GAME_TITLE : '联机房间' }} #{{ room?.roomCode }} 中，切换至「{{ pendingSwitchMode === 'local' ? '本地双人同屏' : '单机打 AI' }}」将离开房间：</span>
                <div class="switch-confirm-actions">
                  <button type="button" class="ide-btn ide-btn-primary mini-btn" @click="handleConfirmPendingSwitch">{{ pendingSwitchHome ? '离开并返回首页' : '离开并切换' }}</button>
                  <button type="button" class="ide-btn mini-btn" @click="cancelPendingSwitch">取消</button>
                </div>
              </div>

              <div class="stage-overlay-host">
                <HomeView
                  v-if="isHomeView"
                  :nickname="nickname"
                  :lan-supported="lanSupported"
                  :lan-running="lanRunning"
                  :online-peers="remotePeerEntries"
                  :online-peer-count="onlinePeerCount"
                  :economy="economy"
                  :now-tick-ms="nowTickMs"
                  :has-overdue-loan="hasOverdueLoan"
                  :pending-loan-count="pendingIncomingLoans.length"
                  :stats-store="statsStore"
                  :last-game-key="lastPlayedGameKey"
                  :pack-statuses="packStatuses"
                  :packs-supported="packsSupported"
                  :recoverable-matches="activeRecoverableMatches"
                  :resume-busy-room-id="resumeBusyRoomId"
                  :room-busy="roomBusy"
                  @select-game="selectGame"
                  @open-online="activeSide = 'online'"
                  @create-lounge="handleCreateLounge"
                  @check-in="handleDailyCheckIn"
                  @open-economy="openEconomyCenter"
                  @resume-match="handleResumeMatch"
                />
                <div v-if="isSpectator && room" class="stage-status-strip is-spectator">
                  <span>观战中 · 只读视角（{{ room.gameTitle }} · #{{ room.roomCode }}）</span>
                  <button type="button" class="ide-btn mini-btn" @click="requestLeaveRoom">退出观战</button>
                </div>
                <div v-if="reconnectWait && room && !isRoomLobbyView" class="stage-status-strip is-reconnect">
                  <span>{{ reconnectWait.disconnectedNames.join('、') || '玩家' }} 断线等待重连 · 剩余 <strong>{{ reconnectWaitCountdown }}</strong></span>
                  <button
                    v-if="isHost && !isLoungeRoom"
                    type="button"
                    class="ide-btn mini-btn"
                    @click="handleEndGame"
                  >
                    结束本局
                  </button>
                </div>
                <!-- 联机房间大厅 / 开发研讨室（6 人吹水大厅） -->
                <div v-if="isRoomLobbyView && room" class="lobby-stage-panel">
                  <div v-if="isLoungeRoom" class="lobby-stage-card is-lounge-card">
                    <div class="lobby-stage-head">
                      <div>
                        <div class="lobby-stage-eyebrow">局域网闲聊大厅 · 最多 {{ room.maxPlayers }} 人 · 不占重放日志</div>
                        <h2>{{ LOUNGE_GAME_TITLE }}</h2>
                      </div>
                      <button type="button" class="room-code-hero" title="点击复制房间码" @click="copyRoomCode">
                        <small>房间码</small>
                        <strong>{{ room.roomCode }}</strong>
                      </button>
                    </div>

                    <div class="lounge-member-strip">
                      <span
                        v-for="m in sortedMembers"
                        :key="`${m.peerId}-${m.seat}`"
                        class="lounge-member-pill"
                        :class="{ offline: !m.connected }"
                      >
                        <i class="peer-dot" :class="m.connected ? 'peer-dot-idle' : 'peer-dot-dnd'"></i>
                        {{ m.nickname }}
                        <em v-if="m.peerId === selfPeerId">(我)</em>
                      </span>
                      <span class="lounge-switch-label">{{ room.members.length }} / {{ room.maxPlayers }} 人在线</span>
                    </div>

                    <ChatOverlay
                      ref="loungeChatRef"
                      embedded
                      :game-key="currentGameKey"
                      :channel-label="chatChannelLabel"
                      :messages="chatMessages"
                      :danmaku-items="danmakuItems"
                      :drawer-open="true"
                      :taunt-open="false"
                      :danmaku-enabled="chatDanmakuEnabled"
                      :log-style="chatLogStyle"
                      :is-playing-round="false"
                      :quota-used="0"
                      :taunt-remain-ms="chatTauntRemainMs"
                      :text-remain-ms="chatTextRemainMs"
                      :custom-phrases="chatCustomPhrases"
                      @send-text="handleSendChatText"
                      @send-taunt="handleSendChatTaunt"
                      @add-custom="handleAddCustomPhrase"
                      @remove-custom="handleRemoveCustomPhrase"
                      @toggle-danmaku="toggleChatDanmaku"
                      @toggle-log-style="toggleChatLogStyle"
                    />

                    <div class="lobby-stage-footer">
                      <div class="lounge-switch-row">
                        <span class="lounge-switch-label">约一局：</span>
                        <button
                          v-for="gk in LOUNGE_QUICK_GAMES"
                          :key="gk"
                          type="button"
                          class="ide-btn mini-btn"
                          @click="selectGame(gk)"
                        >
                          {{ GAMES_BY_KEY[gk]?.short }}
                        </button>
                      </div>
                      <button
                        type="button"
                        class="ide-btn"
                        :class="{ 'btn-danger-confirm': confirmLeaveRoom }"
                        @click="requestLeaveRoom"
                      >
                        {{ confirmLeaveRoom ? '确认离开' : (isHost ? '解散研讨室' : '离开研讨室') }}
                      </button>
                    </div>
                  </div>

                  <div v-else class="lobby-stage-card">
                    <div class="lobby-stage-head">
                      <div>
                        <div class="lobby-stage-eyebrow">局域网联机房间 · {{ getOnlineGroupLabel(room.gameKey) }}</div>
                        <h2>{{ room.gameTitle }}</h2>
                      </div>
                      <button type="button" class="room-code-hero" title="点击复制房间码" @click="copyRoomCode">
                        <small>房间码</small>
                        <strong>{{ room.roomCode }}</strong>
                      </button>
                    </div>

                    <div class="lobby-seats-grid">
                      <div
                        v-for="slot in room.maxPlayers"
                        :key="slot"
                        class="lobby-seat-tile"
                        :class="{ filled: Boolean(sortedMembers[slot - 1]), ai: Boolean(sortedMembers[slot - 1]?.isAi) }"
                      >
                        <template v-if="sortedMembers[slot - 1]">
                          <span class="seat-tile-idx">席位 {{ slot }}</span>
                          <strong>{{ sortedMembers[slot - 1].nickname }}</strong>
                          <small>
                            {{ sortedMembers[slot - 1].isAi ? 'AI 托管' : sortedMembers[slot - 1].role === 'host' ? '房主' : '玩家' }}
                            · {{ sortedMembers[slot - 1].connected ? '在线' : '重连中' }}
                          </small>
                        </template>
                        <template v-else>
                          <span class="seat-tile-idx">席位 {{ slot }}</span>
                          <span class="seat-tile-empty">{{ room.fillWithAi ? '开局自动补 AI' : '等待邀请加入' }}</span>
                        </template>
                      </div>
                    </div>

                    <div v-if="room.gameKey === 'doudizhu'" class="ddz-lobby-config-strip">
                      <label class="ddz-lobby-field">
                        <span>玩法模式</span>
                        <select
                          v-if="isHost"
                          :value="ddzPrefs.mode"
                          class="ide-input mini-select"
                          @change="onDdzModeChange"
                        >
                          <option v-for="opt in DDZ_MODE_OPTIONS" :key="opt.value" :value="opt.value">
                            {{ opt.label }}
                          </option>
                        </select>
                        <strong v-else class="ddz-lobby-readonly">{{ ddzModeLabel }}</strong>
                      </label>
                      <label class="ddz-lobby-field">
                        <span>AI 难度</span>
                        <select
                          v-if="isHost"
                          :value="ddzPrefs.difficulty"
                          class="ide-input mini-select"
                          @change="onDdzDifficultyChange"
                        >
                          <option v-for="opt in DDZ_DIFFICULTY_OPTIONS" :key="opt.value" :value="opt.value">
                            {{ opt.label }}
                          </option>
                        </select>
                        <strong v-else class="ddz-lobby-readonly">{{ ddzDifficultyLabel }}</strong>
                      </label>
                      <span v-if="packsSupported && !ddzPackInstalled" class="ddz-lobby-pack-warn">
                        未安装斗地主离线包
                      </span>
                    </div>

                    <div v-if="room.gameKey === 'tankbattle'" class="ddz-lobby-config-strip">
                      <label class="ddz-lobby-field">
                        <span>战区地图</span>
                        <strong class="ddz-lobby-readonly">{{ tankSeatCount(room) >= 3 ? '扩编 17×15' : '经典 13×13' }}</strong>
                      </label>
                      <label class="ddz-lobby-field">
                        <span>起始关卡</span>
                        <select v-if="isHost" :value="tankPrefs.startStage" class="ide-input mini-select" @change="onTankStageChange">
                          <option v-for="stage in 35" :key="stage" :value="stage">第 {{ stage }} 关</option>
                        </select>
                        <strong v-else class="ddz-lobby-readonly">由房主设置</strong>
                      </label>
                      <label class="ddz-lobby-field">
                        <span>友军冻结</span>
                        <input v-if="isHost" type="checkbox" :checked="tankPrefs.friendlyFire" @change="onTankFriendlyFireChange" />
                        <strong v-else class="ddz-lobby-readonly">由房主设置</strong>
                      </label>
                      <span v-if="packsSupported && !tankPackInstalled" class="ddz-lobby-pack-warn">未安装坦克大战离线包</span>
                    </div>

                    <div class="lobby-stage-footer">
                      <template v-if="isHost">
                        <button
                          v-if="room.maxPlayers >= 3 || room.members.length < room.maxPlayers"
                          type="button"
                          class="ide-btn"
                          @click="handleToggleFillAi"
                        >
                          {{ room.fillWithAi ? '✓ AI 补齐空位' : '+ AI 补齐空位' }}
                        </button>
                        <button
                          type="button"
                          class="ide-btn ide-btn-primary"
                          :disabled="!canStartGame || roomBusy"
                          :title="startDisabledHint"
                          @click="handleStartGame"
                        >
                          {{ roomBusy ? '启动中…' : '开始对局' }}
                        </button>
                      </template>
                      <span v-else class="lobby-waiting-tip">已就绪，等待房主开始对局…</span>
                      <button
                        type="button"
                        class="ide-btn"
                        :class="{ 'btn-danger-confirm': confirmLeaveRoom }"
                        @click="requestLeaveRoom"
                      >
                        {{ confirmLeaveRoom ? '确认离开' : (isHost ? '解散房间' : '离开房间') }}
                      </button>
                    </div>
                  </div>
                </div>

                <div v-if="!isHomeView && !isRoomLobbyView && activePackId === 'tank' && !room" class="tank-solo-config">
                  <label class="ddz-lobby-field">
                    <span>AI 队友</span>
                    <select :value="tankPrefs.soloBots" class="ide-input mini-select" @change="onTankBotsChange">
                      <option v-for="bots in 5" :key="bots - 1" :value="bots - 1">{{ bots - 1 }} 名</option>
                    </select>
                  </label>
                  <span>{{ tankPrefs.soloBots >= 2 ? '扩编 17×15' : '经典 13×13' }}</span>
                  <label class="ddz-lobby-field">
                    <span>起始关卡</span>
                    <select :value="tankPrefs.startStage" class="ide-input mini-select" @change="onTankStageChange">
                      <option v-for="stage in 35" :key="stage" :value="stage">第 {{ stage }} 关</option>
                    </select>
                  </label>
                  <label class="ddz-lobby-field">
                    <span>友军冻结</span>
                    <input type="checkbox" :checked="tankPrefs.friendlyFire" @change="onTankFriendlyFireChange" />
                  </label>
                </div>
                <PackGameView
                  v-if="!isHomeView && !isRoomLobbyView && activePackId"
                  ref="packViewRef"
                  :key="activePackId"
                  :pack-id="activePackId"
                  :paused="effectivePaused"
                  :muted="muted"
                  :stealth="stealthMode"
                  @fallback-classic="handlePackFallbackClassic"
                  @status-change="handlePackStatusChange"
                  @drawer-change="handlePackDrawerChange"
                  @toggle-stealth="toggleStealth"
                  @custom-message="handlePackCustomMessage"
                />
                <div v-show="!isHomeView && !isRoomLobbyView && !usePackView" ref="stageRef" class="stage-container" id="stage-container" @pointerdown="markSoloActive"></div>

                <!-- 联机房主暂停期间，单个成员按 Esc 退出自己伪装时显示拦截蒙层，防止抢跑 -->
                <div v-if="showGuestPauseOverlay" class="boss-pause-overlay">
                  <div class="boss-pause-card">
                    <div class="boss-pause-icon"><IdeIcons name="pause" :size="20" /></div>
                    <div class="boss-pause-title">对局已暂停</div>
                    <div class="boss-pause-desc">
                      {{ isHost ? '你已开启全员伪装暂停，点击顶部「全员恢复」或按 F9 / Alt+Shift+B 继续对局。' : '房主已临时暂停本局，等待房主恢复后自动继续。' }}
                    </div>
                  </div>
                </div>

                <ChatOverlay
                  v-if="!isHomeView && !isLoungeRoom"
                  ref="chatOverlayRef"
                  :game-key="currentGameKey"
                  :channel-label="chatChannelLabel"
                  :hint-text="chatSoloHint"
                  :messages="chatMessages"
                  :danmaku-items="danmakuItems"
                  :drawer-open="chatDrawerOpen"
                  :taunt-open="chatTauntOpen"
                  :danmaku-enabled="chatDanmakuEnabled"
                  :log-style="chatLogStyle"
                  :is-playing-round="isPlayingRoomRound"
                  :quota-used="chatQuotaUsed"
                  :taunt-remain-ms="chatTauntRemainMs"
                  :text-remain-ms="chatTextRemainMs"
                  :custom-phrases="chatCustomPhrases"
                  @update:drawer-open="(v) => { chatDrawerOpen = v; if (v) { chatTauntOpen = false; chatUnreadCount = 0 } }"
                  @update:taunt-open="(v) => { chatTauntOpen = v; if (v) chatDrawerOpen = false }"
                  @send-text="handleSendChatText"
                  @send-taunt="handleSendChatTaunt"
                  @add-custom="handleAddCustomPhrase"
                  @remove-custom="handleRemoveCustomPhrase"
                  @toggle-danmaku="toggleChatDanmaku"
                  @toggle-log-style="toggleChatLogStyle"
                  @open-lounge="handleCreateLounge"
                />
              </div>
            </main>

            <!-- Esc 伪装工作视图 -->
            <main v-show="stealthMode" class="stealth-code-view" id="stealth-code-view">
              <div v-show="!isDesignTheme" class="breadcrumbs-bar idea-hide-top-crumb">
                <span>{{ stealthCrumbText }}</span>
              </div>
              <StealthCodeView
                :theme="currentTheme"
                :file-id="activeStealthFileId"
                @select-layer="onSelectDesignLayer"
              />
            </main>

            <!-- 底部终端 / Run 面板（Figma 与即时设计下由 skins.css 自动隐藏；离线包游玩时默认折叠释放高度） -->
            <section class="terminal-panel" :class="{ 'is-collapsed': terminalCollapsed }">
              <div
                class="terminal-tabs"
                :class="{ 'is-toggleable': terminalToggleable }"
                :title="terminalToggleable ? (terminalExpanded ? '点击折叠底部面板' : '点击展开底部面板') : undefined"
                @click="onTerminalTabsClick"
              >
                <span class="term-tab active">{{ brand.term1 }}</span>
                <span class="term-tab">{{ brand.term2 }}</span>
                <span class="term-tab only-idea">SERVICES</span>
                <span class="term-right" id="term-conn-info">
                  {{ lanSupported ? (lanWsConnected ? `lan · ${onlinePeerCount} peers online` : 'lan · connecting…') : `local · ${GAMES_MANIFEST.length} games ready` }}
                  <span v-if="terminalToggleable" class="term-toggle-chevron" aria-hidden="true">{{ terminalExpanded ? '▾' : '▴' }}</span>
                </span>
              </div>
              <div ref="terminalLogRef" class="terminal-body" id="terminal-log">
                <div v-for="entry in logs" :key="entry.id" :class="`log-${entry.level}`">
                  [{{ entry.ts }}] {{ entry.msg }}
                </div>
              </div>
              <div class="terminal-body hidden" id="stealth-terminal-log">
                <div v-if="currentTheme === 'idea'" class="idea-term-layout">
                  <div class="idea-run-toolbar">
                    <span class="idea-run-tool is-rerun" title="Rerun"><IdeIcons name="run-play" :size="12" /></span>
                    <span class="idea-run-tool is-stop" title="Stop"><IdeIcons name="pause" :size="12" /></span>
                    <span class="idea-run-tool" title="Options"><IdeIcons name="settings" :size="12" /></span>
                  </div>
                  <div class="slog-scroll">
                    <div
                      v-for="(line, idx) in activeStealthLogs"
                      :key="idx"
                      class="slog-line"
                      :class="`slog-${line.level}`"
                    >
                      <span v-if="line.ts" class="slog-ts">{{ line.ts }}</span>
                      <span v-if="line.prefix" class="slog-pfx">[{{ line.prefix }}]</span>
                      <span>{{ line.text }}</span>
                    </div>
                  </div>
                </div>
                <div v-else class="slog-scroll">
                  <div
                    v-for="(line, idx) in activeStealthLogs"
                    :key="idx"
                    class="slog-line"
                    :class="`slog-${line.level}`"
                  >
                    <span v-if="line.ts" class="slog-ts">{{ line.ts }}</span>
                    <span v-if="line.prefix" class="slog-pfx">[{{ line.prefix }}]</span>
                    <span>{{ line.text }}</span>
                  </div>
                </div>
              </div>
            </section>

            <!-- IntelliJ IDEA 伪装态底部面包屑条（紧贴状态栏上方，对齐真实 IDEA New UI） -->
            <div v-if="stealthMode && currentTheme === 'idea' && activeStealthCodeFile" class="idea-bottom-breadcrumbs">
              <template v-for="(seg, idx) in activeStealthCodeFile.breadcrumb" :key="`${seg}-${idx}`">
                <span v-if="idx > 0" class="ibc-sep"><IdeIcons name="chevron-right" :size="11" /></span>
                <span class="ibc-item" :class="{ 'is-current': idx === activeStealthCodeFile.breadcrumb.length - 1 }">
                  <IdeIcons v-if="idx === activeStealthCodeFile.breadcrumb.length - 1" :name="activeStealthCodeFile.tabIcon" :size="12" />
                  <span>{{ seg }}</span>
                </span>
              </template>
            </div>
          </div>

          <!-- IntelliJ IDEA 右侧工具窗口窄条 -->
          <aside class="idea-right-stripe" aria-label="Tool Windows">
            <button type="button" class="idea-stripe-btn" title="Notifications"><IdeIcons name="bell" :size="16" /></button>
            <button type="button" class="idea-stripe-btn" title="Database"><IdeIcons name="database" :size="16" /></button>
            <button type="button" class="idea-stripe-btn" title="Endpoints"><IdeIcons name="endpoints" :size="16" /></button>
            <button type="button" class="idea-stripe-btn" title="AI Assistant"><IdeIcons name="ai-spark" :size="16" /></button>
            <button type="button" class="idea-stripe-btn" title="Plugins"><IdeIcons name="plugins" :size="16" /></button>
            <div class="idea-stripe-bottom">
              <button type="button" class="idea-stripe-btn" title="Settings"><IdeIcons name="gear" :size="16" /></button>
            </div>
          </aside>

          <!-- Figma / 即时设计右侧属性面板（跟随当前选中图层与中英文皮肤动态切换） -->
          <aside class="design-inspector" :aria-label="currentTheme === 'jsdesign' ? '属性检查器' : 'Design Properties'">
            <div class="insp-tabs">
              <span class="insp-tab active">{{ currentTheme === 'jsdesign' ? '设计' : 'Design' }}</span>
              <span class="insp-tab">{{ currentTheme === 'jsdesign' ? '原型' : 'Prototype' }}</span>
              <span class="insp-tab">{{ currentTheme === 'jsdesign' ? '标注' : 'Inspect' }}</span>
            </div>
            <div class="insp-sec">
              <div class="insp-sec-head">
                <span class="insp-title">{{ currentTheme === 'jsdesign' ? '位置与尺寸' : 'Frame' }}</span>
              </div>
              <div class="insp-grid-2">
                <div class="insp-field"><span>X</span><strong>{{ activeDesignLayer.frame.x }}</strong></div>
                <div class="insp-field"><span>Y</span><strong>{{ activeDesignLayer.frame.y }}</strong></div>
                <div class="insp-field"><span>W</span><strong>{{ activeDesignLayer.frame.w }}</strong></div>
                <div class="insp-field"><span>H</span><strong>{{ activeDesignLayer.frame.h }}</strong></div>
              </div>
            </div>
            <div class="insp-sec">
              <div class="insp-sec-head">
                <span class="insp-title">{{ currentTheme === 'jsdesign' ? '自动布局' : 'Auto Layout' }}</span>
                <span class="insp-plus-btn">+</span>
              </div>
              <div class="insp-row"><span>{{ currentTheme === 'jsdesign' ? '方向' : 'Direction' }}</span><strong>{{ activeDesignLayer.layout.direction }}</strong></div>
              <div class="insp-row"><span>{{ currentTheme === 'jsdesign' ? '间距' : 'Gap' }}</span><strong>{{ activeDesignLayer.layout.gap }}</strong></div>
              <div class="insp-row"><span>{{ currentTheme === 'jsdesign' ? '内边距' : 'Padding' }}</span><strong>{{ activeDesignLayer.layout.padding }}</strong></div>
              <div class="insp-row"><span>{{ currentTheme === 'jsdesign' ? '圆角' : 'Radius' }}</span><strong>{{ activeDesignLayer.radius }}</strong></div>
            </div>
            <div class="insp-sec">
              <div class="insp-sec-head">
                <span class="insp-title">{{ currentTheme === 'jsdesign' ? '填充' : 'Fill' }}</span>
                <span class="insp-plus-btn">+</span>
              </div>
              <div class="insp-color-row">
                <i class="insp-swatch" :style="{ background: activeDesignLayer.fill }"></i>
                <span>{{ activeDesignLayer.fill.replace('#', '').toUpperCase() }}</span>
                <span class="insp-opacity">{{ activeDesignLayer.opacity }}</span>
              </div>
            </div>
            <div class="insp-sec">
              <div class="insp-sec-head">
                <span class="insp-title">{{ currentTheme === 'jsdesign' ? '描边' : 'Stroke' }}</span>
                <span class="insp-plus-btn">+</span>
              </div>
              <div class="insp-row"><span>{{ currentTheme === 'jsdesign' ? '边框' : 'Border' }}</span><strong>{{ activeDesignLayer.stroke }}</strong></div>
            </div>
            <div class="insp-sec">
              <div class="insp-sec-head">
                <span class="insp-title">{{ currentTheme === 'jsdesign' ? '导出' : 'Export' }}</span>
                <span class="insp-plus-btn">+</span>
              </div>
              <div class="insp-effect-row"><span>{{ activeDesignLayer.exportLabel }}</span></div>
              <button type="button" class="insp-export-btn">{{ currentTheme === 'jsdesign' ? '导出画板' : 'Export Frame' }}</button>
            </div>
          </aside>
        </div>

        <!-- 底部状态栏 -->
        <footer class="statusbar" id="statusbar" @dblclick="onStealthResumeDblClick">
          <div class="status-left">
            <span v-if="currentTheme === 'vscode'" class="vsc-remote-badge"><IdeIcons name="vsc-remote" :size="12" /></span>
            <span><IdeIcons name="branch" :size="12" /> {{ stealthMode ? (currentTheme === 'idea' ? 'dev_test' : 'main') : 'main*' }}</span>
            <span v-if="currentTheme === 'vscode'" class="vsc-diag-group">
              <span><IdeIcons name="vsc-error" :size="12" /> {{ activeStealthCodeFile?.errors ?? 0 }}</span>
              <span><IdeIcons name="vsc-warn" :size="12" /> {{ activeStealthCodeFile?.warnings ?? 0 }}</span>
            </span>
            <span v-else>{{ stealthMode ? (activeStealthCodeFile?.tabLabel || brand.stealthTab) : (isHomeView ? '首页' : isLoungeRoom ? 'dev-room.log' : (brand.files[currentGameKey] || currentMeta.themeFiles.vscode)) }}</span>
            <span id="status-room-badge">
              {{
                isHomeView
                  ? 'Home'
                  : currentMode === 'online'
                    ? (room ? `LAN #${room.roomCode} (${room.members.length}/${room.maxPlayers})` : 'LAN Lobby')
                    : currentMode === 'local'
                      ? 'Local 2P'
                      : currentMode === 'solo'
                        ? 'Solo'
                        : 'Local AI'
              }}
            </span>
          </div>
          <div class="status-right">
            <span class="sb-metric">{{ stealthMode && activeStealthCodeFile ? activeStealthCodeFile.cursorPos : 'Ln 1, Col 1' }}</span>
            <span class="sb-metric">{{ stealthMode && activeStealthCodeFile ? activeStealthCodeFile.eol : 'CRLF' }}</span>
            <span class="sb-metric">{{ stealthMode && activeStealthCodeFile ? activeStealthCodeFile.encoding : 'UTF-8' }}</span>
            <span class="sb-metric">{{ stealthMode && activeStealthCodeFile ? activeStealthCodeFile.indent : (currentTheme === 'idea' ? '4 个空格' : 'Spaces: 2') }}</span>
            <span class="only-vscode sb-metric">{{ brand.lang }}</span>
            <span class="only-idea sb-mem-pill">512 / 2048M</span>
            <span v-if="!stealthMode" class="status-clickable" id="status-stealth-btn" @click="toggleStealth()">Clean View (Esc)</span>
            <span class="sb-metric"><IdeIcons name="bell" :size="12" /></span>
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

      <!-- 强制中文花名设置弹窗（非可关闭，伪装态下自动隐藏保障 Esc） -->
      <div v-if="forceRenameOpen && !stealthMode" class="arcade-modal-backdrop is-blocking" role="dialog" aria-modal="true">
        <div class="arcade-modal-card rename-modal-card">
          <h3>设置中文花名</h3>
          <p class="modal-sub">
            首次进入或当前昵称不合规时，需先设置 2~8 位含中文的花名（禁用默认占位与受限词），设置后方可正常游玩与联机。
          </p>
          <form class="rename-form" @submit.prevent="submitForceRename">
            <input
              v-model="renameDraft"
              type="text"
              class="ide-input rename-input"
              maxlength="12"
              autofocus
              placeholder="例如：阿明、摸鱼小王01"
            />
            <div v-if="renameError" class="modal-error">{{ renameError }}</div>
            <button type="submit" class="ide-btn ide-btn-primary rename-submit-btn" :disabled="renameBusy">
              {{ renameBusy ? '校验中…' : '确认并进入' }}
            </button>
          </form>
        </div>
      </div>

      <!-- 云豆中心与游戏内快捷解锁共用入口和兑换确认。 -->
      <EconomyUndoConfirm
        v-if="paidUndoRequest && !stealthMode"
        :balance="beanBalance"
        :overdue="hasOverdueLoan"
        :busy="loanBusy"
        :game-key="paidUndoRequest.gameKey"
        @close="paidUndoRequest = null"
        @confirm="confirmPaidUndo"
        @earn="paidUndoRequest = null; openEconomyCenter(hasOverdueLoan ? 'loans' : 'overview')"
      />
      <EconomyCenter
        v-if="(economyModalOpen || unlockFeatureModal) && !stealthMode"
        :economy="economy"
        :now="nowTickMs"
        :initial-tab="unlockFeatureModal ? 'helpers' : economyTab"
        :focus-feature="unlockFeatureModal"
        :overdue="hasOverdueLoan"
        :busy="loanBusy"
        :loans="displayLoans"
        :self-peer-id="effectiveSelfId"
        :loans-supported="isCloudMode || onlineClient.supportsLoans"
        :loans-connected="isCloudMode || (lanWsConnected && lanRunning)"
        :ledger-state="loanLedgerState"
        :is-cloud-mode="isCloudMode"
        :cloud-directory="cloudState.cloudDirectory"
        :cloud-self-user-id="cloudState.user?.id || ''"
        @close="closeEconomyCenter"
        @check-in="handleDailyCheckIn"
        @redeem="handleRedeemHelper"
        @refresh-loans="refreshLoanLedger"
        @toggle-auto-repay="handleToggleAutoDeduct"
        @decide-loan="handleCenterLoanDecision"
        @repay-loan="handleRepayLoan"
        @extend-loan="handleExtendLoan"
        @forgive-loan="handleForgiveLoan"
        @request-cloud-loan="handleRequestCloudLoan"
      />
      <CloudConflictModal :stealth="stealthMode" />

      <!-- 发起局域网借款申请弹窗 -->
      <div v-if="loanRequestTarget && !stealthMode" class="arcade-modal-backdrop" @click.self="loanRequestTarget = null">
        <div class="arcade-modal-card unlock-modal-card">
          <div class="modal-head">
            <h3>向 {{ loanRequestTarget.nickname }} 申请借款</h3>
            <button type="button" class="ide-btn mini-btn" @click="loanRequestTarget = null">关闭</button>
          </div>
          <p class="modal-sub">
            还款周期（按天 / 按局）与利率（0% / 5% / 10%）由放贷方审批时设定。
          </p>
          <form class="rename-form" @submit.prevent="submitLoanRequest">
            <label class="modal-field-label">借款金额（1 ~ 2000 云豆）</label>
            <input v-model.number="loanAmountDraft" type="number" min="1" max="2000" class="ide-input" />
            <label class="modal-field-label">备注（可选）</label>
            <input v-model="loanNoteDraft" type="text" maxlength="60" class="ide-input" placeholder="如：连跪救急，下周发豆就还" />
            <button type="submit" class="ide-btn ide-btn-primary rename-submit-btn" :disabled="loanBusy">
              {{ loanBusy ? '发送中…' : '发送借款申请' }}
            </button>
          </form>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tank-solo-config {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  font-size: 12px;
  color: var(--text-muted);
}

.editor-surface > :deep(.pack-root) {
  flex: 1;
  height: auto;
}

.ddz-lobby-config-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  margin-top: 10px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
}

.ddz-lobby-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
}

.ddz-lobby-readonly {
  color: var(--text-main);
  font-weight: 600;
}

.ddz-lobby-pack-warn {
  margin-left: auto;
  font-size: 11px;
  color: #f59e0b;
}

.workbench-gate-host {
  position: relative;
}

.stats-subtabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 10px;
}

.stats-subtab-btn {
  height: 28px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.stats-subtab-btn.active {
  background: var(--bg-panel);
  border-color: #0e639c;
  color: var(--text-main);
  font-weight: 600;
}

.lb-local-note {
  display: block;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-muted);
  font-weight: 400;
}
</style>
