import { reactive } from 'vue'
import type { EconomyState, HelperFeature, RedeemPlan } from './economy'
import { hydrateEconomyFromCloud } from './economy'
import type { LoanRecord, LoanRepayMode, LoanStatus } from './onlineClient'
import {
  applyHydratedPrefs,
  clearProfilePrefsLocal,
  exportProfilePrefs,
  filterProfilePrefs,
  readLegacyArcadeState,
  readLegacyEconomyAndStats,
  setCloudProfileBridge,
  type GameStatSummary,
  type LocalStatsStore,
  type MatchRecord
} from './storageBridge'
import type { MatchOutcome } from './games'

export type CloudMode = 'initializing' | 'cloud' | 'local' | 'offline_degraded'
export type CloudGateState = 'checking' | 'syncing' | 'ready' | 'error'
export type GateStepStatus = 'pending' | 'active' | 'done' | 'error'
export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'pending' | 'conflict' | 'offline'
export type CloudLeaderboardMetric = 'balance' | 'wins' | 'winRate' | 'bestScore'

export interface CloudGateStep {
  id: 'auth' | 'prefs' | 'economy' | 'social'
  label: string
  status: GateStepStatus
  detail?: string
}

export interface CloudDirectoryUser {
  id: string
  username: string
  displayName: string
  avatar?: string
}

export interface CloudLeaderboardEntry {
  rank: number
  userId: string
  username: string
  displayName: string
  avatar?: string
  isSelf: boolean
  wins: number
  losses: number
  draws: number
  gamesPlayed: number
  winRate: number
  bestScore: number
  balance: number
}

export interface CloudConflictPrompt {
  slot: string
  label: string
  currentRevision: number
  currentUpdatedAt: number
  onUseCloud: () => Promise<void>
  onUseLocal: () => Promise<void>
}

export interface CloudBootstrapPayload {
  user: OpsdeckCloudUser
  exists: boolean
  economy: EconomyState
  stats: LocalStatsStore
  loans: LoanRecord[]
  hasOverdueLoan: boolean
  directory: CloudDirectoryUser[]
  serverTime: number
}

export interface CloudSyncCallbacks {
  onBeforeAccountSwitch?: () => void
  onHydrated?: (payload: CloudBootstrapPayload) => void
  onLoggedOut?: () => void
  onLeaderboardUpdated?: (entries: CloudLeaderboardEntry[]) => void
}

const REQUEST_TIMEOUT_MS = 12000
const SWITCH_POLL_INTERVAL_MS = 30000
const PROFILE_SLOT = 'arcade_state'

function createDefaultSteps(): CloudGateStep[] {
  return [
    { id: 'auth', label: '校验账号身份', status: 'pending' },
    { id: 'prefs', label: '同步个人偏好', status: 'pending' },
    { id: 'economy', label: '同步云豆与战绩', status: 'pending' },
    { id: 'social', label: '拉取借贷与排行榜', status: 'pending' }
  ]
}

export const cloudState = reactive({
  supported: false,
  mode: 'initializing' as CloudMode,
  gateState: 'checking' as CloudGateState,
  gateSteps: createDefaultSteps(),
  gateError: '',
  user: null as OpsdeckCloudUser | null,
  serverOrigin: null as string | null,
  syncStatus: 'idle' as CloudSyncStatus,
  lastSyncedAt: 0,
  lastError: '',
  saveRevisions: new Map<string, number>(),
  conflictPrompt: null as CloudConflictPrompt | null,
  leaderboard: [] as CloudLeaderboardEntry[],
  ddzLeaderboard: [] as CloudLeaderboardEntry[],
  leaderboardGame: 'all',
  leaderboardMetric: 'balance' as CloudLeaderboardMetric,
  leaderboardLoading: false,
  leaderboardError: '',
  cloudLoans: [] as LoanRecord[],
  cloudHasOverdueLoan: false,
  cloudDirectory: [] as CloudDirectoryUser[],
  legacyClaimed: false,
  legacyClaimedByCurrent: false
})

let syncEpoch = 0
let boundOrigin: string | null = null
let boundUserId: string | null = null
let callbacks: CloudSyncCallbacks = {}
let watcherTimer: number | null = null
let watcherAttached = false
let checkingSwitch = false
let bootInFlight: Promise<void> | null = null
let profilePushPending = false
let lastDirtyProfile: Record<string, string> | null = null
const slotHydrateListeners = new Map<string, Set<(data: unknown, revision: number) => void>>()

export function getCloudApi(): OpsdeckPluginCloudApi | null {
  return window.opsdeckPlugin?.cloud ?? null
}

export function getSyncEpoch(): number {
  return syncEpoch
}

export function isCloudReady(): boolean {
  return cloudState.mode === 'cloud' && cloudState.gateState === 'ready'
}

export function registerSlotHydrateListener(
  slot: string,
  handler: (data: unknown, revision: number) => void
): () => void {
  let set = slotHydrateListeners.get(slot)
  if (!set) {
    set = new Set()
    slotHydrateListeners.set(slot, set)
  }
  set.add(handler)
  return () => {
    set?.delete(handler)
    if (set && set.size === 0) slotHydrateListeners.delete(slot)
  }
}

function notifySlotHydrated(slot: string, data: unknown, revision: number): void {
  const set = slotHydrateListeners.get(slot)
  if (!set) return
  for (const fn of set) {
    try {
      fn(data, revision)
    } catch {
      /* ignore listener errors */
    }
  }
}

function resetSteps(): void {
  cloudState.gateSteps = createDefaultSteps()
}

function setStepStatus(id: CloudGateStep['id'], status: GateStepStatus, detail?: string): void {
  const step = cloudState.gateSteps.find((item) => item.id === id)
  if (!step) return
  step.status = status
  if (detail !== undefined) step.detail = detail
}

function withTimeout<T>(promise: Promise<T>, ms = REQUEST_TIMEOUT_MS, label = '云端请求'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label}超时（${Math.round(ms / 1000)}s）`))
    }, ms)
    promise.then(
      (val) => {
        window.clearTimeout(timer)
        resolve(val)
      },
      (err) => {
        window.clearTimeout(timer)
        reject(err)
      }
    )
  })
}

export function classifyCloudError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '')
  const lower = raw.toLowerCase()
  if (lower.includes('超时') || lower.includes('timeout') || lower.includes('timed out')) {
    return '网络请求超时，请检查飞牛服务器连接后重试'
  }
  if (
    lower.includes('401') ||
    lower.includes('unauthorized') ||
    lower.includes('unauth') ||
    lower.includes('token') ||
    lower.includes('登录') && lower.includes('过期')
  ) {
    return '登录状态已过期，请在主客户端重新登录后重试'
  }
  if (lower.includes('403') || lower.includes('forbidden')) {
    return '当前账号无权访问云端存档服务'
  }
  if (lower.includes('409') || lower.includes('conflict')) {
    return '检测到多端存档版本冲突，请选择保留版本'
  }
  if (lower.includes('500') || lower.includes('502') || lower.includes('503') || lower.includes('504') || lower.includes('internal')) {
    return '云端服务暂时异常，请稍后重试'
  }
  if (lower.includes('unreachable') || lower.includes('network') || lower.includes('fetch') || lower.includes('econn') || lower.includes('离线')) {
    return '无法连接云端服务器，请检查网络或服务器地址'
  }
  return raw ? `云端同步失败：${raw}` : '云端同步失败，请稍后重试'
}

export function normalizeCloudStats(raw: unknown): LocalStatsStore {
  const empty: LocalStatsStore = { byGame: {}, recent: [] }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty
  const src = raw as Record<string, unknown>
  const byGame: Record<string, GameStatSummary> = {}
  if (src.byGame && typeof src.byGame === 'object' && !Array.isArray(src.byGame)) {
    for (const [k, v] of Object.entries(src.byGame as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue
      const row = v as Record<string, unknown>
      byGame[k] = {
        wins: Math.max(0, Math.trunc(Number(row.wins) || 0)),
        losses: Math.max(0, Math.trunc(Number(row.losses) || 0)),
        draws: Math.max(0, Math.trunc(Number(row.draws) || 0)),
        bestScore: Math.max(0, Math.trunc(Number(row.bestScore) || 0)),
        lastPlayedAt: Math.max(0, Math.trunc(Number(row.lastPlayedAt) || 0))
      }
    }
  }
  const recent: MatchRecord[] = []
  if (Array.isArray(src.recent)) {
    for (const item of src.recent) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const r = item as Record<string, unknown>
      const outcome: MatchOutcome =
        r.outcome === 'win' || r.outcome === 'loss' || r.outcome === 'draw' ? r.outcome : 'draw'
      recent.push({
        id: typeof r.id === 'string' && r.id ? r.id : `${Date.now()}_${recent.length}`,
        game: typeof r.game === 'string' ? r.game : (typeof r.gameKey === 'string' ? r.gameKey : ''),
        title: typeof r.title === 'string' ? r.title : (typeof r.game === 'string' ? r.game : '对局'),
        outcome,
        score: Math.max(0, Math.trunc(Number(r.score) || 0)),
        playedAt: Math.max(0, Math.trunc(Number(r.playedAt ?? r.settledAt ?? r.ts) || Date.now()))
      })
    }
  }
  return { byGame, recent }
}

export function normalizeCloudLoans(rawLoans: unknown): LoanRecord[] {
  if (!Array.isArray(rawLoans)) return []
  const out: LoanRecord[] = []
  for (const item of rawLoans) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    const statusRaw = String(r.status || 'pending')
    const status: LoanStatus =
      statusRaw === 'active' || statusRaw === 'repaid' || statusRaw === 'rejected' || statusRaw === 'forgiven'
        ? statusRaw
        : 'pending'
    const repayMode: LoanRepayMode = r.repayMode === 'rounds' ? 'rounds' : 'days'
    const borrowerId = String(r.borrowerUserId ?? r.borrowerPeerId ?? '')
    const lenderId = String(r.lenderUserId ?? r.lenderPeerId ?? '')
    const principal = Math.max(0, Math.trunc(Number(r.principal ?? r.amount) || 0))
    const totalDue = Math.max(principal, Math.trunc(Number(r.totalDue) || principal))
    const remaining = Math.max(0, Math.trunc(Number(r.remaining) || 0))
    out.push({
      loanId: String(r.loanId ?? r.id ?? ''),
      borrowerPeerId: borrowerId,
      borrowerName: String(r.borrowerName ?? r.borrowerDisplayName ?? r.borrowerUsername ?? '未知用户'),
      lenderPeerId: lenderId,
      lenderName: String(r.lenderName ?? r.lenderDisplayName ?? r.lenderUsername ?? '未知用户'),
      paidTotal: Number.isFinite(Number(r.paidTotal)) ? Math.max(0, Math.trunc(Number(r.paidTotal))) : Math.max(0, totalDue - remaining),
      principal,
      interestRate: Number(r.interestRate) || 0,
      totalDue,
      remaining,
      repayMode,
      repayDays: r.repayDays !== undefined && r.repayDays !== null ? Number(r.repayDays) : null,
      repayRounds: r.repayRounds !== undefined && r.repayRounds !== null ? Number(r.repayRounds) : null,
      roundsElapsed: Number(r.roundsElapsed) || 0,
      createdAt: Number(r.createdAt) || Date.now(),
      repayDueAt: (r.repayDueAt ?? r.dueAt) !== undefined && (r.repayDueAt ?? r.dueAt) !== null
        ? Number(r.repayDueAt ?? r.dueAt)
        : null,
      status,
      note: typeof r.note === 'string' ? r.note : undefined,
      pendingSync: false,
      updatedAt: Number(r.updatedAt ?? r.createdAt) || Date.now()
    })
  }
  return out
}

export function normalizeCloudDirectory(raw: unknown): CloudDirectoryUser[] {
  if (!Array.isArray(raw)) return []
  const out: CloudDirectoryUser[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const u = item as Record<string, unknown>
    const id = String(u.id ?? u.userId ?? '')
    if (!id) continue
    out.push({
      id,
      username: String(u.username ?? ''),
      displayName: String(u.displayName ?? u.username ?? id),
      avatar: typeof u.avatar === 'string' && u.avatar ? u.avatar : undefined
    })
  }
  return out
}

export function normalizeCloudLeaderboard(rawEntries: unknown): CloudLeaderboardEntry[] {
  if (!Array.isArray(rawEntries)) return []
  return rawEntries
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map((e, idx) => {
      const wins = Math.max(0, Math.trunc(Number(e.wins) || 0))
      const losses = Math.max(0, Math.trunc(Number(e.losses) || 0))
      const draws = Math.max(0, Math.trunc(Number(e.draws) || 0))
      const gamesPlayed = Math.max(wins + losses + draws, Math.trunc(Number(e.gamesPlayed) || 0))
      const rawRate = Number(e.winRate)
      const winRate = Number.isFinite(rawRate)
        ? (rawRate > 1 ? Math.round(rawRate) : Math.round(rawRate * 100))
        : (gamesPlayed > 0 ? Math.round((wins / gamesPlayed) * 100) : 0)
      return {
        rank: Math.max(1, Math.trunc(Number(e.rank) || idx + 1)),
        userId: String(e.userId ?? e.id ?? ''),
        username: String(e.username ?? ''),
        displayName: String(e.displayName ?? e.username ?? '玩家'),
        avatar: typeof e.avatar === 'string' && e.avatar ? e.avatar : undefined,
        isSelf: Boolean(e.isSelf),
        wins,
        losses,
        draws,
        gamesPlayed,
        winRate,
        bestScore: Math.max(0, Math.trunc(Number(e.bestScore) || 0)),
        balance: Math.trunc(Number(e.balance) || 0)
      }
    })
}

export async function ensureLegacyClaimedForMigration(): Promise<boolean> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud' && cloudState.mode !== 'initializing') return false
  if (cloudState.legacyClaimedByCurrent) return true
  if (cloudState.legacyClaimed && !cloudState.legacyClaimedByCurrent) return false
  try {
    const res = await withTimeout(api.claimLegacy(), REQUEST_TIMEOUT_MS, '认领本地旧存档')
    if (res.ok && !res.alreadyClaimed) {
      cloudState.legacyClaimed = true
      cloudState.legacyClaimedByCurrent = true
      return true
    }
    if (res.claimedByCurrent) {
      cloudState.legacyClaimed = true
      cloudState.legacyClaimedByCurrent = true
      return true
    }
    cloudState.legacyClaimed = true
    cloudState.legacyClaimedByCurrent = false
    return false
  } catch {
    return false
  }
}

export function canAttemptLegacyMigration(): boolean {
  return !cloudState.legacyClaimed || cloudState.legacyClaimedByCurrent
}

async function scheduleCloudProfilePush(prefs: Record<string, string>): Promise<void> {
  if (cloudState.mode === 'offline_degraded') {
    cloudState.syncStatus = 'offline'
    return
  }
  if (cloudState.mode !== 'cloud') return
  lastDirtyProfile = prefs
  profilePushPending = true
  cloudState.syncStatus = 'pending'
  const res = await pushSlot(PROFILE_SLOT, prefs, { label: '个人偏好设置', silent: true })
  if (res.ok) {
    profilePushPending = false
    lastDirtyProfile = null
  }
}

function clearAccountMemoryState(): void {
  cloudState.saveRevisions.clear()
  cloudState.conflictPrompt = null
  cloudState.leaderboard = []
  cloudState.ddzLeaderboard = []
  cloudState.leaderboardError = ''
  cloudState.cloudLoans = []
  cloudState.cloudHasOverdueLoan = false
  cloudState.cloudDirectory = []
  cloudState.lastSyncedAt = 0
  cloudState.lastError = ''
  cloudState.legacyClaimed = false
  cloudState.legacyClaimedByCurrent = false
  profilePushPending = false
  lastDirtyProfile = null
  lastStatsByGame = null
}

function stopWatcher(): void {
  if (watcherTimer !== null) {
    window.clearInterval(watcherTimer)
    watcherTimer = null
  }
  if (watcherAttached) {
    watcherAttached = false
    window.removeEventListener('focus', onWatcherTrigger)
    document.removeEventListener('visibilitychange', onWatcherVisibility)
  }
}

function onWatcherVisibility(): void {
  if (!document.hidden) void checkAccountSwitch()
}

function onWatcherTrigger(): void {
  void checkAccountSwitch()
}

function startWatcher(): void {
  if (watcherTimer === null) {
    watcherTimer = window.setInterval(() => {
      void checkAccountSwitch()
    }, SWITCH_POLL_INTERVAL_MS)
  }
  if (!watcherAttached) {
    watcherAttached = true
    window.addEventListener('focus', onWatcherTrigger)
    document.addEventListener('visibilitychange', onWatcherVisibility)
  }
}

export async function checkAccountSwitch(): Promise<void> {
  const api = getCloudApi()
  if (!api || checkingSwitch || bootInFlight) return
  if (cloudState.mode === 'offline_degraded' || cloudState.mode === 'initializing') return
  checkingSwitch = true
  try {
    const st = await withTimeout(api.status(), 8000, '检查账号状态')
    const wasCloud = cloudState.mode === 'cloud'
    if (st.supported === false || st.officialProfile) {
      if (wasCloud) {
        syncEpoch += 1
        boundOrigin = null
        boundUserId = null
        setCloudProfileBridge({ suppressLocalFlush: true, onChange: null })
        callbacks.onBeforeAccountSwitch?.()
        clearAccountMemoryState()
        clearProfilePrefsLocal()
        cloudState.user = null
        cloudState.serverOrigin = null
        cloudState.mode = 'local'
        cloudState.gateState = 'ready'
        cloudState.syncStatus = 'idle'
        setCloudProfileBridge({ suppressLocalFlush: false, onChange: null })
        callbacks.onLoggedOut?.()
      }
      return
    }
    const nextOrigin = st.serverOrigin ?? null
    const nextUserId = st.loggedIn && st.user ? st.user.id : null
    if (wasCloud && (!st.loggedIn || !nextUserId || nextUserId !== boundUserId || nextOrigin !== boundOrigin)) {
      if (st.unreachable) {
        cloudState.syncStatus = 'offline'
        cloudState.lastError = '暂时无法连接云端服务器'
        return
      }
      // Account switched or logged out: immediately lock gate, bump epoch, tear down game without flushing!
      syncEpoch += 1
      boundOrigin = null
      boundUserId = null
      setCloudProfileBridge({ suppressLocalFlush: true, onChange: null })
      callbacks.onBeforeAccountSwitch?.()
      clearAccountMemoryState()
      clearProfilePrefsLocal()
      cloudState.user = null
      cloudState.serverOrigin = nextOrigin
      if (!st.loggedIn) {
        cloudState.mode = 'local'
        cloudState.gateState = 'ready'
        cloudState.syncStatus = 'idle'
        setCloudProfileBridge({ suppressLocalFlush: false, onChange: null })
        callbacks.onLoggedOut?.()
      } else {
        cloudState.mode = 'initializing'
        cloudState.gateState = 'syncing'
        void bootCloudSync()
      }
      return
    }

    // Logged in while previously in local mode -> re-lock and sync cloud!
    if (!wasCloud && st.loggedIn && nextUserId) {
      syncEpoch += 1
      callbacks.onBeforeAccountSwitch?.()
      clearAccountMemoryState()
      cloudState.mode = 'initializing'
      cloudState.gateState = 'syncing'
      void bootCloudSync()
    }
  } catch {
    /* ignore background poll failures */
  } finally {
    checkingSwitch = false
  }
}

export async function bootCloudSync(cbs?: CloudSyncCallbacks): Promise<void> {
  if (cbs) callbacks = cbs
  if (bootInFlight) return bootInFlight

  const run = async (): Promise<void> => {
    const api = getCloudApi()
    cloudState.supported = Boolean(api)
    if (!api) {
      cloudState.mode = 'local'
      cloudState.gateState = 'ready'
      cloudState.syncStatus = 'idle'
      cloudState.gateError = ''
      setCloudProfileBridge({ suppressLocalFlush: false, onChange: null })
      return
    }

    const epoch = ++syncEpoch
    resetSteps()
    cloudState.gateError = ''
    cloudState.gateState = 'checking'
    cloudState.mode = 'initializing'
    cloudState.syncStatus = 'syncing'
    setCloudProfileBridge({ suppressLocalFlush: true, onChange: null })
    setStepStatus('auth', 'active')

    try {
      const status = await withTimeout(api.status(), REQUEST_TIMEOUT_MS, '校验登录状态')
      if (epoch !== syncEpoch) return
      cloudState.serverOrigin = status.serverOrigin ?? null

      if (status.supported === false || status.officialProfile) {
        boundOrigin = null
        boundUserId = null
        cloudState.user = null
        cloudState.serverOrigin = null
        cloudState.mode = 'local'
        cloudState.gateState = 'ready'
        cloudState.syncStatus = 'idle'
        setCloudProfileBridge({ suppressLocalFlush: false, onChange: null })
        startWatcher()
        return
      }

      if (!status.loggedIn || !status.user) {
        if (status.unreachable) {
          setStepStatus('auth', 'error', '无法连接服务器')
          cloudState.gateState = 'error'
          cloudState.syncStatus = 'offline'
          cloudState.gateError = status.reason
            ? classifyCloudError(status.reason)
            : '无法连接飞牛云端服务器，请检查网络后重试或以离线模式进入'
          startWatcher()
          return
        }
        boundOrigin = null
        boundUserId = null
        cloudState.user = null
        cloudState.mode = 'local'
        cloudState.gateState = 'ready'
        cloudState.syncStatus = 'idle'
        setCloudProfileBridge({ suppressLocalFlush: false, onChange: null })
        startWatcher()
        return
      }

      boundOrigin = status.serverOrigin ?? null
      boundUserId = status.user.id
      cloudState.user = { ...status.user }
      setStepStatus('auth', 'done', status.user.displayName || status.user.username)
      cloudState.gateState = 'syncing'

      // Check legacy local ownership BEFORE any migration upload
      try {
        const legacyStatus = await withTimeout(api.legacyClaimStatus(), REQUEST_TIMEOUT_MS, '检查本地旧存档归属')
        if (epoch !== syncEpoch) return
        cloudState.legacyClaimed = Boolean(legacyStatus.claimed)
        cloudState.legacyClaimedByCurrent = Boolean(legacyStatus.claimedByCurrent)
      } catch {
        // Fail closed so a second account never steals the first account's local data.
        cloudState.legacyClaimed = true
        cloudState.legacyClaimedByCurrent = false
      }

      // Step 2: Profile/settings slot (`arcade_state`)
      setStepStatus('prefs', 'active')
      const profileGet = await withTimeout(api.getSave(PROFILE_SLOT), REQUEST_TIMEOUT_MS, '拉取个人偏好')
      if (epoch !== syncEpoch) return
      if (profileGet.exists) {
        const rev = Math.max(0, Math.trunc(Number(profileGet.revision) || 0))
        cloudState.saveRevisions.set(PROFILE_SLOT, rev)
        applyHydratedPrefs(profileGet.data, true)
        void api.cacheSet(PROFILE_SLOT, filterProfilePrefs(profileGet.data)).catch(() => undefined)
        setStepStatus('prefs', 'done', `v${rev}`)
      } else {
        const legacyRaw = canAttemptLegacyMigration() ? await readLegacyArcadeState() : {}
        const legacyPrefs = filterProfilePrefs(legacyRaw)
        if (epoch !== syncEpoch) return
        if (canAttemptLegacyMigration() && Object.keys(legacyPrefs).length > 0 && await ensureLegacyClaimedForMigration()) {
          if (epoch !== syncEpoch) return
          const putRes = await withTimeout(
            api.putSave(PROFILE_SLOT, legacyPrefs, { expectedRevision: 0, migratedFromLocal: true }),
            REQUEST_TIMEOUT_MS,
            '迁移个人偏好'
          )
          if (epoch !== syncEpoch) return
          if (putRes.ok) {
            const rev = Math.max(1, Math.trunc(Number(putRes.revision) || 1))
            cloudState.saveRevisions.set(PROFILE_SLOT, rev)
            applyHydratedPrefs(legacyPrefs, true)
            void api.cacheSet(PROFILE_SLOT, legacyPrefs).catch(() => undefined)
            setStepStatus('prefs', 'done', '已迁移本地偏好')
          } else if (putRes.conflict) {
            const retryGet = await withTimeout(api.getSave(PROFILE_SLOT), REQUEST_TIMEOUT_MS, '拉取最新个人偏好')
            if (epoch !== syncEpoch) return
            const rev = Math.max(0, Math.trunc(Number(retryGet.revision) || 0))
            cloudState.saveRevisions.set(PROFILE_SLOT, rev)
            applyHydratedPrefs(retryGet.data, true)
            void api.cacheSet(PROFILE_SLOT, filterProfilePrefs(retryGet.data)).catch(() => undefined)
            setStepStatus('prefs', 'done', `已合并云端 v${rev}`)
          } else {
            throw new Error(putRes.error || '个人偏好迁移失败')
          }
        } else {
          cloudState.saveRevisions.set(PROFILE_SLOT, 0)
          clearProfilePrefsLocal()
          setStepStatus('prefs', 'done', '已初始化')
        }
      }

      // Step 3: Economy & stats bootstrap (+ one-time migration if unclaimed legacy data exists)
      setStepStatus('economy', 'active')
      let bootData = await withTimeout(api.arcade('bootstrap'), REQUEST_TIMEOUT_MS, '同步云豆与战绩')
      if (epoch !== syncEpoch) return

      if (!bootData?.exists) {
        const legacy = canAttemptLegacyMigration()
          ? await readLegacyEconomyAndStats()
          : { economy: null, stats: null }
        if (epoch !== syncEpoch) return
        const hasLegacyEco = Boolean(legacy.economy || legacy.stats)
        if (hasLegacyEco && canAttemptLegacyMigration() && await ensureLegacyClaimedForMigration()) {
          if (epoch !== syncEpoch) return
          const migrated = await withTimeout(
            api.arcade('migrate', {
              economy: mapEconomyForCloudMigrate(legacy.economy as Record<string, unknown> | null),
              stats: legacy.stats ?? undefined
            }),
            REQUEST_TIMEOUT_MS,
            '迁移云豆与战绩'
          )
          if (epoch !== syncEpoch) return
          if (migrated?.conflict) {
            bootData = await withTimeout(api.arcade('bootstrap'), REQUEST_TIMEOUT_MS, '重新同步云豆与战绩')
          } else if (migrated?.wallet) {
            bootData = { ...bootData, ...migrated, exists: true }
          } else {
            bootData = await withTimeout(api.arcade('bootstrap'), REQUEST_TIMEOUT_MS, '重新同步云豆与战绩')
          }
        } else {
          const inited = await withTimeout(api.arcade('init'), REQUEST_TIMEOUT_MS, '初始化云豆钱包')
          if (epoch !== syncEpoch) return
          if (inited?.wallet) {
            bootData = { ...bootData, ...inited, exists: true }
          } else {
            bootData = await withTimeout(api.arcade('bootstrap'), REQUEST_TIMEOUT_MS, '拉取初始化钱包')
          }
        }
      }
      if (epoch !== syncEpoch) return

      const hydratedStats = normalizeCloudStats(bootData?.stats)
      lastStatsByGame = hydratedStats.byGame
      const hydratedEconomy = hydrateEconomyFromCloud(bootData?.wallet, bootData?.history, Date.now(), lastStatsByGame)
      const loans = normalizeCloudLoans(bootData?.loans)
      const hasOverdueLoan = Boolean(bootData?.hasOverdueLoan)
      const directory = normalizeCloudDirectory(bootData?.directory)
      const serverTime = Number(bootData?.serverTime) || Date.now()

      cloudState.cloudLoans = loans
      cloudState.cloudHasOverdueLoan = hasOverdueLoan
      cloudState.cloudDirectory = directory
      setStepStatus('economy', 'done', `云豆 ${hydratedEconomy.balance}`)

      // Step 4: Directory/loans fallback & Leaderboard
      setStepStatus('social', 'active')
      if (directory.length === 0) {
        try {
          const dirRes = await withTimeout(api.arcade('directory'), 8000, '拉取同服账号列表')
          if (epoch === syncEpoch && dirRes?.users) {
            cloudState.cloudDirectory = normalizeCloudDirectory(dirRes.users)
          }
        } catch { /* non-fatal */ }
      }
      try {
        const lbRes = await withTimeout(
          api.arcade('leaderboard', { game: cloudState.leaderboardGame, metric: cloudState.leaderboardMetric, limit: 50 }),
          REQUEST_TIMEOUT_MS,
          '拉取排行榜'
        )
        if (epoch === syncEpoch) {
          cloudState.leaderboard = normalizeCloudLeaderboard(lbRes?.entries)
        }
      } catch {
        cloudState.leaderboardError = '排行榜暂时无法加载'
      }
      try {
        const ddzLbRes = await withTimeout(
          api.arcade('leaderboard', { game: 'doudizhu', metric: 'wins', limit: 50 }),
          REQUEST_TIMEOUT_MS,
          '拉取斗地主排行榜'
        )
        if (epoch === syncEpoch) {
          cloudState.ddzLeaderboard = normalizeCloudLeaderboard(ddzLbRes?.entries)
        }
      } catch { /* non-fatal */ }
      if (epoch !== syncEpoch) return

      setStepStatus('social', 'done', `${cloudState.leaderboard.length} 位玩家`)

      cloudState.mode = 'cloud'
      cloudState.gateState = 'ready'
      cloudState.syncStatus = 'synced'
      cloudState.lastSyncedAt = Date.now()
      cloudState.lastError = ''

      setCloudProfileBridge({
        suppressLocalFlush: true,
        onChange: (prefs) => {
          void scheduleCloudProfilePush(prefs)
        }
      })

      callbacks.onHydrated?.({
        user: { ...status.user },
        exists: true,
        economy: hydratedEconomy,
        stats: hydratedStats,
        loans: cloudState.cloudLoans,
        hasOverdueLoan: cloudState.cloudHasOverdueLoan,
        directory: cloudState.cloudDirectory,
        serverTime
      })
      callbacks.onLeaderboardUpdated?.(cloudState.ddzLeaderboard.length > 0 ? cloudState.ddzLeaderboard : cloudState.leaderboard)
      startWatcher()
    } catch (err) {
      if (epoch !== syncEpoch) return
      const activeStep = cloudState.gateSteps.find((s) => s.status === 'active')
      if (activeStep) activeStep.status = 'error'
      const msg = classifyCloudError(err)
      cloudState.gateState = 'error'
      cloudState.syncStatus = 'offline'
      cloudState.gateError = msg
      cloudState.lastError = msg
      startWatcher()
    }
  }

  bootInFlight = run().finally(() => {
    bootInFlight = null
  })
  return bootInFlight
}

export function enterOfflineDegraded(): void {
  syncEpoch += 1
  cloudState.mode = 'offline_degraded'
  cloudState.gateState = 'ready'
  cloudState.syncStatus = 'offline'
  cloudState.gateError = ''
  setCloudProfileBridge({ suppressLocalFlush: true, onChange: null })
}

export async function pullSlot(slot: string, label = slot): Promise<OpsdeckCloudSaveGetResult> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') {
    throw new Error('当前未处于云端同步模式')
  }
  const epoch = syncEpoch
  const res = await withTimeout(api.getSave(slot), REQUEST_TIMEOUT_MS, `拉取${label}`)
  if (epoch !== syncEpoch) {
    throw new Error('账号已切换，已放弃过期拉取')
  }
  const rev = res.exists ? Math.max(0, Math.trunc(Number(res.revision) || 0)) : 0
  cloudState.saveRevisions.set(slot, rev)
  if (res.exists) {
    void api.cacheSet(slot, res.data).catch(() => undefined)
  }
  return res
}

export async function pushSlot(
  slot: string,
  data: unknown,
  opts?: { label?: string; migratedFromLocal?: boolean; forceRevision?: number; silent?: boolean }
): Promise<OpsdeckCloudSavePutResult & { offline?: boolean; skipped?: boolean }> {
  const api = getCloudApi()
  if (cloudState.mode === 'offline_degraded') {
    cloudState.syncStatus = 'offline'
    return { ok: false, offline: true, error: '当前处于离线只读模式，未上传云端' }
  }
  if (!api || cloudState.mode !== 'cloud') {
    return { ok: false, skipped: true }
  }
  const epoch = syncEpoch
  const expectedRevision = opts?.forceRevision ?? cloudState.saveRevisions.get(slot) ?? 0
  const label = opts?.label || slot
  if (!opts?.silent) cloudState.syncStatus = 'syncing'
  try {
    const res = await withTimeout(
      api.putSave(slot, data, {
        expectedRevision,
        migratedFromLocal: opts?.migratedFromLocal
      }),
      REQUEST_TIMEOUT_MS,
      `上传${label}`
    )
    if (epoch !== syncEpoch) return { ok: false, skipped: true }
    if (res.ok) {
      const nextRev = Math.max(0, Math.trunc(Number(res.revision) || expectedRevision + 1))
      cloudState.saveRevisions.set(slot, nextRev)
      cloudState.lastSyncedAt = Date.now()
      cloudState.lastError = ''
      if (cloudState.conflictPrompt?.slot === slot) {
        cloudState.conflictPrompt = null
      }
      cloudState.syncStatus = 'synced'
      void api.cacheSet(slot, data).catch(() => undefined)
      return res
    }
    if (res.conflict) {
      const currentRevision = Math.max(0, Math.trunc(Number(res.currentRevision) || 0))
      const currentUpdatedAt = Math.max(0, Math.trunc(Number(res.currentUpdatedAt) || Date.now()))
      cloudState.syncStatus = 'conflict'
      cloudState.conflictPrompt = {
        slot,
        label,
        currentRevision,
        currentUpdatedAt,
        onUseCloud: async () => {
          const pulled = await pullSlot(slot, label)
          if (slot === PROFILE_SLOT && pulled.exists) {
            applyHydratedPrefs(pulled.data, true)
            profilePushPending = false
            lastDirtyProfile = null
          }
          notifySlotHydrated(slot, pulled.exists ? pulled.data : {}, pulled.revision ?? 0)
          cloudState.conflictPrompt = null
          cloudState.syncStatus = 'synced'
          cloudState.lastSyncedAt = Date.now()
        },
        onUseLocal: async () => {
          const forced = await pushSlot(slot, data, {
            label,
            forceRevision: currentRevision
          })
          if (forced.ok) {
            if (slot === PROFILE_SLOT) {
              profilePushPending = false
              lastDirtyProfile = null
            }
            cloudState.conflictPrompt = null
            cloudState.syncStatus = 'synced'
          }
        }
      }
      return res
    }
    cloudState.lastError = classifyCloudError(res.error || '上传失败')
    cloudState.syncStatus = 'pending'
    return res
  } catch (err) {
    if (epoch !== syncEpoch) return { ok: false, skipped: true }
    cloudState.lastError = classifyCloudError(err)
    cloudState.syncStatus = 'pending'
    return { ok: false, error: cloudState.lastError }
  }
}

export async function cloudSyncNow(): Promise<boolean> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') return false
  cloudState.syncStatus = 'syncing'
  try {
    if (profilePushPending) {
      await pushSlot(PROFILE_SLOT, lastDirtyProfile ?? exportProfilePrefs(), { label: '个人偏好设置' })
    }
    const [bootData] = await Promise.all([
      withTimeout(api.arcade('bootstrap'), REQUEST_TIMEOUT_MS, '刷新云端状态'),
      refreshCloudLeaderboard(cloudState.leaderboardGame, cloudState.leaderboardMetric),
      refreshDdzCloudLeaderboard()
    ])
    if (bootData?.wallet) {
      const stats = normalizeCloudStats(bootData.stats)
      lastStatsByGame = stats.byGame
      const eco = hydrateEconomyFromCloud(bootData.wallet, bootData.history, Date.now(), lastStatsByGame)
      cloudState.cloudLoans = normalizeCloudLoans(bootData.loans)
      cloudState.cloudHasOverdueLoan = Boolean(bootData.hasOverdueLoan)
      if (Array.isArray(bootData.directory)) {
        cloudState.cloudDirectory = normalizeCloudDirectory(bootData.directory)
      }
      if (cloudState.user) {
        callbacks.onHydrated?.({
          user: { ...cloudState.user },
          exists: Boolean(bootData.exists),
          economy: eco,
          stats,
          loans: cloudState.cloudLoans,
          hasOverdueLoan: cloudState.cloudHasOverdueLoan,
          directory: cloudState.cloudDirectory,
          serverTime: Number(bootData.serverTime) || Date.now()
        })
      }
    }
    cloudState.lastSyncedAt = Date.now()
    cloudState.lastError = ''
    if (!cloudState.conflictPrompt) cloudState.syncStatus = 'synced'
    return true
  } catch (err) {
    cloudState.lastError = classifyCloudError(err)
    cloudState.syncStatus = 'offline'
    return false
  }
}

export async function refreshCloudLeaderboard(
  game = cloudState.leaderboardGame,
  metric: CloudLeaderboardMetric = cloudState.leaderboardMetric,
  limit = 50
): Promise<CloudLeaderboardEntry[]> {
  const api = getCloudApi()
  cloudState.leaderboardGame = game
  cloudState.leaderboardMetric = metric
  if (!api || cloudState.mode !== 'cloud') return []
  const epoch = syncEpoch
  cloudState.leaderboardLoading = true
  cloudState.leaderboardError = ''
  try {
    const res = await withTimeout(
      api.arcade('leaderboard', { game, metric, limit }),
      REQUEST_TIMEOUT_MS,
      '拉取排行榜'
    )
    if (epoch !== syncEpoch) return []
    const entries = normalizeCloudLeaderboard(res?.entries)
    cloudState.leaderboard = entries
    if (game === 'doudizhu' && metric === 'wins') {
      cloudState.ddzLeaderboard = entries
      callbacks.onLeaderboardUpdated?.(entries)
    }
    return entries
  } catch (err) {
    if (epoch === syncEpoch) {
      cloudState.leaderboardError = classifyCloudError(err)
    }
    return []
  } finally {
    if (epoch === syncEpoch) {
      cloudState.leaderboardLoading = false
    }
  }
}

export async function refreshDdzCloudLeaderboard(): Promise<CloudLeaderboardEntry[]> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') return []
  const epoch = syncEpoch
  try {
    const res = await withTimeout(
      api.arcade('leaderboard', { game: 'doudizhu', metric: 'wins', limit: 50 }),
      REQUEST_TIMEOUT_MS,
      '拉取斗地主排行榜'
    )
    if (epoch !== syncEpoch) return []
    const entries = normalizeCloudLeaderboard(res?.entries)
    cloudState.ddzLeaderboard = entries
    callbacks.onLeaderboardUpdated?.(entries)
    return entries
  } catch {
    return cloudState.ddzLeaderboard
  }
}

export async function refreshCloudLoans(): Promise<{ loans: LoanRecord[]; hasOverdueLoan: boolean }> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') return { loans: [], hasOverdueLoan: false }
  const epoch = syncEpoch
  const res = await withTimeout(api.arcade('loans'), REQUEST_TIMEOUT_MS, '拉取借还记录')
  if (epoch !== syncEpoch) return { loans: [], hasOverdueLoan: false }
  const loans = normalizeCloudLoans(res?.loans)
  const hasOverdueLoan = Boolean(res?.hasOverdueLoan)
  cloudState.cloudLoans = loans
  cloudState.cloudHasOverdueLoan = hasOverdueLoan
  return { loans, hasOverdueLoan }
}

export async function refreshCloudDirectory(): Promise<CloudDirectoryUser[]> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') return []
  const epoch = syncEpoch
  const res = await withTimeout(api.arcade('directory'), REQUEST_TIMEOUT_MS, '拉取同服账号列表')
  if (epoch !== syncEpoch) return []
  const list = normalizeCloudDirectory(res?.users)
  cloudState.cloudDirectory = list
  return list
}

let lastStatsByGame: Record<string, { wins?: number }> | null = null

function mapEconomyForCloudMigrate(raw: Record<string, unknown> | null): Record<string, unknown> | undefined {
  if (!raw) return undefined
  return {
    ...raw,
    currentStreak: raw.currentStreak ?? raw.winStreak ?? 0,
    bestStreak: raw.bestStreak ?? raw.maxWinStreak ?? 0,
    repaidOnTimeCount: raw.repaidOnTimeCount ?? raw.onTimeRepays ?? 0,
    tempFeatures: raw.tempFeatures ?? raw.helperExpiresAt ?? {},
    roundFeatures: raw.roundFeatures ?? raw.helperRoundPass ?? {}
  }
}

export async function cloudCheckIn(idempotencyKey?: string) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  const key = idempotencyKey || `checkin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const res = await withTimeout(api.arcade('checkin', { idempotencyKey: key }), REQUEST_TIMEOUT_MS, '云端签到')
  return {
    ok: Boolean(res?.ok),
    day: Math.trunc(Number(res?.day) || 1),
    beans: Math.trunc(Number(res?.beans) || 0),
    grantedTracker: Boolean(res?.grantedTracker),
    economy: res?.wallet ? hydrateEconomyFromCloud(res.wallet, res.history, Date.now(), lastStatsByGame) : null,
    error: typeof res?.error === 'string' ? res.error : (typeof res?.reason === 'string' ? res.reason : '')
  }
}

export async function cloudMatchStart(payload: {
  gameKey: string
  mode: string
  difficulty?: string
  roomRef?: string
  feature?: string
}): Promise<string | null> {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') return null
  try {
    const res = await withTimeout(api.arcade('matchStart', payload), REQUEST_TIMEOUT_MS, '创建对局记录')
    return typeof res?.matchId === 'string' && res.matchId ? res.matchId : null
  } catch {
    return null
  }
}

export async function cloudMatchSettle(payload: {
  matchId: string
  outcome: MatchOutcome
  score: number
  isLandlord?: boolean
  coop?: boolean
}) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  const res = await withTimeout(api.arcade('matchSettle', payload), REQUEST_TIMEOUT_MS, '云端对局结算')
  if (typeof res?.hasOverdueLoan === 'boolean') {
    cloudState.cloudHasOverdueLoan = res.hasOverdueLoan
  }
  const normalizedStats = res?.stats ? normalizeCloudStats(res.stats) : null
  if (normalizedStats) lastStatsByGame = normalizedStats.byGame
  return {
    ok: Boolean(res?.ok),
    alreadySettled: Boolean(res?.alreadySettled),
    delta: Math.trunc(Number(res?.delta) || 0),
    unlockedAchievements: Array.isArray(res?.unlockedAchievements) ? res.unlockedAchievements : [],
    newlyUnlockedFeatures: Array.isArray(res?.newlyUnlockedFeatures) ? (res.newlyUnlockedFeatures as HelperFeature[]) : [],
    economy: res?.wallet ? hydrateEconomyFromCloud(res.wallet, res.history, Date.now(), lastStatsByGame) : null,
    stats: normalizedStats,
    hasOverdueLoan: Boolean(res?.hasOverdueLoan),
    error: typeof res?.error === 'string' ? res.error : ''
  }
}

export async function cloudCoopStage(stage: number) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  const res = await withTimeout(api.arcade('coopStage', { stage }), REQUEST_TIMEOUT_MS, '关卡守鹰奖励结算')
  return {
    ok: Boolean(res?.ok),
    delta: Math.trunc(Number(res?.delta) || 0),
    economy: res?.wallet ? hydrateEconomyFromCloud(res.wallet, res.history, Date.now(), lastStatsByGame) : null,
    error: typeof res?.error === 'string' ? res.error : ''
  }
}

export async function cloudRedeemHelper(payload: {
  feature: HelperFeature
  plan: RedeemPlan
  matchKey?: string
  idempotencyKey?: string
}) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  const res = await withTimeout(
    api.arcade('redeemHelper', {
      ...payload,
      idempotencyKey: payload.idempotencyKey || `redeem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    }),
    REQUEST_TIMEOUT_MS,
    '兑换辅助权益'
  )
  return {
    ok: Boolean(res?.ok),
    economy: res?.wallet ? hydrateEconomyFromCloud(res.wallet, res.history, Date.now(), lastStatsByGame) : null,
    error: typeof res?.error === 'string' ? res.error : (typeof res?.reason === 'string' ? res.reason : '')
  }
}

export async function cloudUndo(gameKey: string, idempotencyKey?: string) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  const res = await withTimeout(
    api.arcade('undo', {
      gameKey,
      idempotencyKey: idempotencyKey || `undo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    }),
    REQUEST_TIMEOUT_MS,
    '购买悔棋'
  )
  return {
    ok: Boolean(res?.ok),
    economy: res?.wallet ? hydrateEconomyFromCloud(res.wallet, res.history, Date.now(), lastStatsByGame) : null,
    error: typeof res?.error === 'string' ? res.error : (typeof res?.reason === 'string' ? res.reason : '')
  }
}

export async function cloudRequestLoan(payload: { lenderUserId: string; amount: number; note?: string }) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  return withTimeout(api.arcade('requestLoan', payload), REQUEST_TIMEOUT_MS, '发起借款申请')
}

export async function cloudDecideLoan(payload: {
  loanId: string
  decision: 'approve' | 'reject'
  amount?: number
  repayMode?: LoanRepayMode
  repayDays?: number
  repayRounds?: number
  interestRate?: number
}) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  return withTimeout(api.arcade('decideLoan', payload), REQUEST_TIMEOUT_MS, '审批借款申请')
}

export async function cloudRepayLoan(payload: { loanId: string; amount: number }) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  return withTimeout(api.arcade('repayLoan', payload), REQUEST_TIMEOUT_MS, '归还云豆借款')
}

export async function cloudExtendLoan(payload: { loanId: string; extraDays?: number; extraRounds?: number }) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  return withTimeout(api.arcade('extendLoan', payload), REQUEST_TIMEOUT_MS, '借款展期')
}

export async function cloudForgiveLoan(loanId: string) {
  const api = getCloudApi()
  if (!api || cloudState.mode !== 'cloud') throw new Error('未处于云端模式')
  return withTimeout(api.arcade('forgiveLoan', { loanId }), REQUEST_TIMEOUT_MS, '免除剩余债务')
}

export function disposeCloudSync(): void {
  stopWatcher()
  setCloudProfileBridge({ suppressLocalFlush: false, onChange: null })
}
