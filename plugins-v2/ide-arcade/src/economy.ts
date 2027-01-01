import { sha256Hex } from './nicknameGuard.ts'

export const ECONOMY_STORAGE_KEY = 'ide_arcade_economy_v1'
export const INITIAL_BEANS = 500
export const DEBT_LIMIT = -2000
export const CHECKIN_REWARDS = [60, 80, 100, 120, 150, 180, 260] as const
export const SOLO_WIN_REWARD = { casual: 20, standard: 30, challenge: 40 } as const
export const SOLO_DAILY_CAP = 200
export const ONLINE_BASE_STAKE = 50
export const DOUDIZHU_ONLINE_LANDLORD_MULTIPLIER = 2

export const HELPER_COSTS = {
  doudizhu_tracker: { round: 30, day: 120, week: 600, unlockWins: 20, unlockBalance: 1500 },
  mahjong_helper: { round: 40, day: 150, week: 700, unlockWins: 20, unlockBalance: 1500 },
  board_undo: { single: 25 },
} as const

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_HISTORY = 100
const CHECKSUM_SALT = 'ide_arcade_eco_v1:'

export type HelperFeature = 'doudizhu_tracker' | 'mahjong_helper'
export type RedeemPlan = 'round' | 'day' | 'week'
export type SoloDifficulty = 'casual' | 'standard' | 'challenge'
export type AchievementId =
  | 'win_5'
  | 'win_20'
  | 'win_50'
  | 'streak_3'
  | 'streak_5'
  | 'first_online'
  | 'first_repay'

export interface AchievementDef {
  id: AchievementId
  title: string
  desc: string
  reward: number
}

export interface EconomyHistoryEntry {
  id: string
  ts: number
  delta: number
  label: string
  balanceAfter: number
}

export interface LoanAppliedState {
  disbursed: Record<string, true>
  repaid: Record<string, number>
}

export interface EconomyState {
  version: 1
  balance: number
  starterGranted: boolean
  lastCheckInDate: string
  checkInStreak: number
  dailySoloEarned: number
  dailySoloDate: string
  totalWins: number
  winStreak: number
  maxWinStreak: number
  onlineMatches: number
  onTimeRepays: number
  winsByGame: Record<string, number>
  unlockedPermanent: Partial<Record<HelperFeature, boolean>>
  helperExpiresAt: Partial<Record<HelperFeature, number>>
  helperRoundPass: Partial<Record<HelperFeature, number>>
  achievements: string[]
  autoDeductRepay: boolean
  history: EconomyHistoryEntry[]
  checksum: string
  loanApplied?: LoanAppliedState
  helperRoundSession?: Partial<Record<HelperFeature, string>>
}

export interface EconomyActionResult {
  ok: boolean
  state: EconomyState
  reason?: string
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'win_5', title: '小试牛刀', desc: '累计赢得 5 局游戏', reward: 100 },
  { id: 'win_20', title: '摸鱼达人', desc: '累计赢得 20 局游戏', reward: 260 },
  { id: 'win_50', title: '工位常胜将军', desc: '累计赢得 50 局游戏', reward: 800 },
  { id: 'streak_3', title: '三连胜', desc: '达成 3 局连胜', reward: 150 },
  { id: 'streak_5', title: '五连超神', desc: '达成 5 局连胜', reward: 320 },
  { id: 'first_online', title: '初入江湖', desc: '完成首场局域网联机对局', reward: 120 },
  { id: 'first_repay', title: '有借有还', desc: '首次按时归还好友云豆借款', reward: 180 },
]

const HELPER_GAME_KEY: Record<HelperFeature, string> = {
  doudizhu_tracker: 'doudizhu',
  mahjong_helper: 'mahjong',
}

const HELPER_LABEL: Record<HelperFeature, string> = {
  doudizhu_tracker: '斗地主记牌器',
  mahjong_helper: '麻将听牌助手',
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    /* ignore restricted storage */
  }
  return null
}

function toSafeInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isSafeInteger(Math.trunc(n)) ? Math.trunc(n) : fallback
}

function toNonNegInt(value: unknown, fallback = 0): number {
  return Math.max(0, toSafeInt(value, fallback))
}

function makeHistoryId(ts: number): string {
  return `${ts}_${Math.random().toString(36).slice(2, 7)}`
}

function pushHistory(state: EconomyState, delta: number, label: string, ts: number): void {
  state.history.unshift({
    id: makeHistoryId(ts),
    ts,
    delta,
    label,
    balanceAfter: state.balance,
  })
  if (state.history.length > MAX_HISTORY) {
    state.history.length = MAX_HISTORY
  }
}

function cloneState(state: EconomyState): EconomyState {
  return {
    ...state,
    loanApplied: state.loanApplied ? { disbursed: { ...state.loanApplied.disbursed }, repaid: { ...state.loanApplied.repaid } } : undefined,
    helperRoundSession: state.helperRoundSession ? { ...state.helperRoundSession } : undefined,
    winsByGame: { ...state.winsByGame },
    unlockedPermanent: { ...state.unlockedPermanent },
    helperExpiresAt: { ...state.helperExpiresAt },
    helperRoundPass: { ...state.helperRoundPass },
    achievements: [...state.achievements],
    history: state.history.map((item) => ({ ...item })),
  }
}

function computeChecksum(state: Omit<EconomyState, 'checksum'>): string {
  const payload = JSON.stringify({
    v: state.version,
    b: state.balance,
    s: state.starterGranted,
    lcd: state.lastCheckInDate,
    cis: state.checkInStreak,
    dse: state.dailySoloEarned,
    dsd: state.dailySoloDate,
    tw: state.totalWins,
    ws: state.winStreak,
    mws: state.maxWinStreak,
    om: state.onlineMatches,
    otr: state.onTimeRepays,
    wbg: state.winsByGame,
    up: state.unlockedPermanent,
    hea: state.helperExpiresAt,
    hrp: state.helperRoundPass,
    ach: state.achievements,
    adr: state.autoDeductRepay,
    ...(state.loanApplied ? { lap: state.loanApplied } : {}),
    ...(state.helperRoundSession ? { hrs: state.helperRoundSession } : {}),
  })
  return sha256Hex(CHECKSUM_SALT + payload)
}

function withChecksum(state: EconomyState): EconomyState {
  const { checksum: _ignored, ...rest } = state
  return {
    ...rest,
    checksum: computeChecksum(rest),
  }
}

/**
 * Formats a timestamp as local YYYY-MM-DD.
 */
export function todayKey(now = Date.now()): string {
  const d = new Date(now)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function yesterdayKey(now: number): string {
  const d = new Date(now)
  const prev = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)
  return todayKey(prev.getTime())
}

function createBaseState(now: number): EconomyState {
  const base: EconomyState = {
    version: 1,
    balance: 0,
    starterGranted: false,
    lastCheckInDate: '',
    checkInStreak: 0,
    dailySoloEarned: 0,
    dailySoloDate: todayKey(now),
    totalWins: 0,
    winStreak: 0,
    maxWinStreak: 0,
    onlineMatches: 0,
    onTimeRepays: 0,
    winsByGame: {},
    unlockedPermanent: {},
    helperExpiresAt: {},
    helperRoundPass: {},
    achievements: [],
    autoDeductRepay: false,
    history: [],
    checksum: '',
  }
  return withChecksum(base)
}

function sanitizeNumberRecord(input: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const n = toNonNegInt(v, 0)
    if (k && n > 0) out[k] = n
  }
  return out
}

function sanitizeBoolHelpers(input: unknown): Partial<Record<HelperFeature, boolean>> {
  const out: Partial<Record<HelperFeature, boolean>> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  const src = input as Record<string, unknown>
  if (src.doudizhu_tracker) out.doudizhu_tracker = true
  if (src.mahjong_helper) out.mahjong_helper = true
  return out
}

function sanitizeNumHelpers(input: unknown): Partial<Record<HelperFeature, number>> {
  const out: Partial<Record<HelperFeature, number>> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  const src = input as Record<string, unknown>
  const ddz = toNonNegInt(src.doudizhu_tracker, 0)
  const mj = toNonNegInt(src.mahjong_helper, 0)
  if (ddz > 0) out.doudizhu_tracker = ddz
  if (mj > 0) out.mahjong_helper = mj
  return out
}

function sanitizeHistory(input: unknown): EconomyHistoryEntry[] {
  if (!Array.isArray(input)) return []
  const out: EconomyHistoryEntry[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<EconomyHistoryEntry>
    out.push({
      id: typeof rec.id === 'string' && rec.id ? rec.id : makeHistoryId(toNonNegInt(rec.ts, Date.now())),
      ts: toNonNegInt(rec.ts, Date.now()),
      delta: toSafeInt(rec.delta, 0),
      label: typeof rec.label === 'string' ? rec.label : '云豆变动',
      balanceAfter: toSafeInt(rec.balanceAfter, 0),
    })
    if (out.length >= MAX_HISTORY) break
  }
  return out
}

function sanitizeLoaded(raw: Record<string, unknown>, now: number): EconomyState {
  const today = todayKey(now)
  const dailySoloDate = typeof raw.dailySoloDate === 'string' ? raw.dailySoloDate : today
  const rawDailySoloEarned = Math.min(SOLO_DAILY_CAP, toNonNegInt(raw.dailySoloEarned, 0))
  const achievements = Array.isArray(raw.achievements)
    ? Array.from(new Set(raw.achievements.filter((id): id is string => typeof id === 'string' && id.length > 0)))
    : []

  const state: EconomyState = {
    version: 1,
    balance: Math.max(DEBT_LIMIT, toSafeInt(raw.balance, 0)),
    starterGranted: Boolean(raw.starterGranted),
    lastCheckInDate: typeof raw.lastCheckInDate === 'string' ? raw.lastCheckInDate : '',
    checkInStreak: Math.min(7, toNonNegInt(raw.checkInStreak, 0)),
    dailySoloEarned: dailySoloDate === today ? rawDailySoloEarned : 0,
    dailySoloDate: today,
    totalWins: toNonNegInt(raw.totalWins, 0),
    winStreak: toNonNegInt(raw.winStreak, 0),
    maxWinStreak: toNonNegInt(raw.maxWinStreak, 0),
    onlineMatches: toNonNegInt(raw.onlineMatches, 0),
    onTimeRepays: toNonNegInt(raw.onTimeRepays, 0),
    winsByGame: sanitizeNumberRecord(raw.winsByGame),
    unlockedPermanent: sanitizeBoolHelpers(raw.unlockedPermanent),
    helperExpiresAt: sanitizeNumHelpers(raw.helperExpiresAt),
    helperRoundPass: sanitizeNumHelpers(raw.helperRoundPass),
    achievements,
    autoDeductRepay: Boolean(raw.autoDeductRepay),
    history: sanitizeHistory(raw.history),
    loanApplied: sanitizeLoanApplied(raw.loanApplied),
    helperRoundSession: sanitizeRoundSessions(raw.helperRoundSession),
    checksum: typeof raw.checksum === 'string' ? raw.checksum : '',
  }
  return state
}

function sanitizeLoanApplied(input: unknown): LoanAppliedState | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Partial<LoanAppliedState>
  const disbursed = raw.disbursed && typeof raw.disbursed === 'object' ? raw.disbursed : {}
  return {
    disbursed: Object.fromEntries(Object.entries(disbursed).filter(([, value]) => value === true)),
    repaid: sanitizeNumberRecord(raw.repaid),
  }
}

function sanitizeRoundSessions(input: unknown): EconomyState['helperRoundSession'] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Record<string, unknown>
  const out: Partial<Record<HelperFeature, string>> = {}
  for (const feature of ['doudizhu_tracker', 'mahjong_helper'] as const) {
    const value = raw[feature]
    if (typeof value === 'string' && value.length <= 160) out[feature] = value
  }
  return out
}

function ensureDailySoloWindow(state: EconomyState, now: number): void {
  const today = todayKey(now)
  if (state.dailySoloDate !== today) {
    state.dailySoloDate = today
    state.dailySoloEarned = 0
  }
}

function evaluateAchievements(state: EconomyState, now: number): AchievementDef[] {
  const owned = new Set(state.achievements)
  const unlocked: AchievementDef[] = []
  for (const def of ACHIEVEMENTS) {
    if (owned.has(def.id)) continue
    let met = false
    switch (def.id) {
      case 'win_5':
        met = state.totalWins >= 5
        break
      case 'win_20':
        met = state.totalWins >= 20
        break
      case 'win_50':
        met = state.totalWins >= 50
        break
      case 'streak_3':
        met = state.winStreak >= 3 || state.maxWinStreak >= 3
        break
      case 'streak_5':
        met = state.winStreak >= 5 || state.maxWinStreak >= 5
        break
      case 'first_online':
        met = state.onlineMatches >= 1
        break
      case 'first_repay':
        met = state.onTimeRepays >= 1
        break
    }
    if (met) {
      owned.add(def.id)
      state.achievements.push(def.id)
      state.balance += def.reward
      pushHistory(state, def.reward, `成就奖励：${def.title}`, now)
      unlocked.push(def)
    }
  }
  return unlocked
}

function evaluatePermanentUnlocks(state: EconomyState): HelperFeature[] {
  const newlyUnlocked: HelperFeature[] = []
  const features: HelperFeature[] = ['doudizhu_tracker', 'mahjong_helper']
  for (const feat of features) {
    if (state.unlockedPermanent[feat]) continue
    const wins = state.winsByGame[HELPER_GAME_KEY[feat]] ?? 0
    const cfg = HELPER_COSTS[feat]
    if (wins >= cfg.unlockWins && state.balance >= cfg.unlockBalance) {
      state.unlockedPermanent[feat] = true
      newlyUnlocked.push(feat)
    }
  }
  return newlyUnlocked
}

export function saveEconomyState(state: EconomyState): EconomyState {
  evaluatePermanentUnlocks(state)
  const stamped = withChecksum(state)
  const storage = getStorage()
  if (storage) {
    try {
      storage.setItem(ECONOMY_STORAGE_KEY, JSON.stringify(stamped))
    } catch {
      /* ignore quota or restricted storage errors */
    }
  }
  return stamped
}

export function loadEconomyState(now = Date.now()): EconomyState {
  const storage = getStorage()
  let state: EconomyState | null = null
  let needsSave = false

  if (storage) {
    try {
      const rawStr = storage.getItem(ECONOMY_STORAGE_KEY)
      if (rawStr) {
        const parsed = JSON.parse(rawStr) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const rec = parsed as Record<string, unknown>
          // 必须先验证保存时的原始数据，再重置跨天字段，不能替篡改数据重新签名。
          const { checksum: rawChecksum, ...rawState } = rec
          if (typeof rawChecksum !== 'string' || computeChecksum(rawState as unknown as Omit<EconomyState, 'checksum'>) !== rawChecksum) {
            throw new Error('经济存档校验失败')
          }
          const sanitized = sanitizeLoaded(rec, now)
          const { checksum: storedChecksum, ...rest } = sanitized
          const expected = computeChecksum(rest)
          if (storedChecksum !== expected || rec.dailySoloDate !== sanitized.dailySoloDate) {
            needsSave = true
          }
          state = { ...rest, checksum: expected }
        }
      }
    } catch {
      /* fall through to fresh state */
    }
  }

  if (!state) {
    state = createBaseState(now)
    needsSave = true
  }

  if (!state.starterGranted) {
    state.balance += INITIAL_BEANS
    state.starterGranted = true
    pushHistory(state, INITIAL_BEANS, '新手启动云豆', now)
    needsSave = true
  }

  return needsSave ? saveEconomyState(state) : state
}

export function canCheckInToday(state: EconomyState, now = Date.now()): boolean {
  return state.lastCheckInDate !== todayKey(now)
}

export function getNextCheckInReward(
  state: EconomyState,
  now = Date.now()
): { day: number; beans: number; bonusTicket: boolean } {
  const today = todayKey(now)
  const yesterday = yesterdayKey(now)
  let day = 1
  if (state.lastCheckInDate === today || state.lastCheckInDate === yesterday) {
    day = state.checkInStreak >= 7 ? 1 : Math.max(1, state.checkInStreak + 1)
  }
  const beans = CHECKIN_REWARDS[day - 1]
  return { day, beans, bonusTicket: day === 7 }
}

export function performDailyCheckIn(
  state: EconomyState,
  now = Date.now()
): {
  ok: boolean
  state: EconomyState
  reward: number
  bonusTicket: boolean
  streak: number
  reason?: string
} {
  if (!canCheckInToday(state, now)) {
    return {
      ok: false,
      state,
      reward: 0,
      bonusTicket: false,
      streak: state.checkInStreak,
      reason: '今日已签到，明天再来吧',
    }
  }

  const next = cloneState(state)
  const { day, beans, bonusTicket } = getNextCheckInReward(next, now)
  next.lastCheckInDate = todayKey(now)
  next.checkInStreak = day
  next.balance += beans
  if (bonusTicket) {
    const baseExp = Math.max(now, next.helperExpiresAt.doudizhu_tracker ?? 0)
    next.helperExpiresAt.doudizhu_tracker = baseExp + DAY_MS
  }
  pushHistory(
    next,
    beans,
    bonusTicket ? `第 ${day} 天签到奖励（含记牌器24h）` : `第 ${day} 天签到奖励`,
    now
  )
  const saved = saveEconomyState(next)
  return { ok: true, state: saved, reward: beans, bonusTicket, streak: day }
}

/**
 * Settles beans for a finished match.
 * Note: returned `delta` reflects the match settlement itself; any newly unlocked
 * achievement rewards are applied to `state.balance` and listed in `unlockedAchievements`.
 */
export function settleMatchBeans(
  state: EconomyState,
  params: {
    gameKey: string
    outcome: 'win' | 'draw' | 'loss'
    isOnline: boolean
    score?: number
    difficulty?: SoloDifficulty | 'master'
    role?: 'landlord' | 'peasant'
    now?: number
  }
): {
  state: EconomyState
  delta: number
  unlockedAchievements: AchievementDef[]
  newlyUnlockedFeatures: HelperFeature[]
} {
  const now = params.now ?? Date.now()
  const next = cloneState(state)
  ensureDailySoloWindow(next, now)

  if (params.isOnline) {
    next.onlineMatches += 1
  }

  if (params.outcome === 'win') {
    next.totalWins += 1
    next.winStreak += 1
    next.maxWinStreak = Math.max(next.maxWinStreak, next.winStreak)
    if (params.gameKey) {
      next.winsByGame[params.gameKey] = (next.winsByGame[params.gameKey] ?? 0) + 1
    }
  } else if (params.outcome === 'loss') {
    next.winStreak = 0
  }

  let delta = 0
  if (params.isOnline) {
    const stakeMultiplier =
      params.gameKey === 'doudizhu' && params.role === 'landlord'
        ? DOUDIZHU_ONLINE_LANDLORD_MULTIPLIER
        : 1
    const stake = ONLINE_BASE_STAKE * stakeMultiplier
    if (params.outcome === 'win') {
      delta = stake
    } else if (params.outcome === 'loss') {
      const target = Math.max(DEBT_LIMIT, next.balance - stake)
      delta = target - next.balance
    }
  } else if (params.outcome === 'win') {
    const diff: SoloDifficulty =
      params.difficulty === 'master' ? 'challenge' : (params.difficulty ?? 'standard')
    const baseReward = SOLO_WIN_REWARD[diff] ?? SOLO_WIN_REWARD.standard
    const remaining = Math.max(0, SOLO_DAILY_CAP - next.dailySoloEarned)
    delta = Math.min(baseReward, remaining)
    next.dailySoloEarned += delta
  }

  next.balance += delta
  if (delta !== 0) {
    const modeLabel = params.isOnline ? '联机' : '单人'
    const resultLabel = params.outcome === 'win' ? '胜利' : params.outcome === 'loss' ? '失利' : '平局'
    const roleSuffix =
      params.gameKey === 'doudizhu' && params.isOnline && params.role
        ? params.role === 'landlord'
          ? '·地主'
          : '·农民'
        : ''
    pushHistory(next, delta, `${modeLabel}${resultLabel}（${params.gameKey}${roleSuffix}）`, now)
  }

  const unlockedAchievements = evaluateAchievements(next, now)
  const newlyUnlockedFeatures = evaluatePermanentUnlocks(next)
  const saved = saveEconomyState(next)
  return { state: saved, delta, unlockedAchievements, newlyUnlockedFeatures }
}

/**
 * 合作守鹰按已通过关卡发放小额云豆，单机和联机共用每日上限。
 */
export function grantCoopStageBeans(state: EconomyState, stage: number, now = Date.now()): {
  state: EconomyState
  delta: number
} {
  const next = cloneState(state)
  ensureDailySoloWindow(next, now)
  const safeStage = Number.isInteger(stage) ? Math.max(1, Math.min(35, stage)) : 1
  const reward = Math.min(10, 4 + Math.floor((safeStage - 1) / 5))
  const delta = Math.min(reward, Math.max(0, SOLO_DAILY_CAP - next.dailySoloEarned))
  if (delta > 0) {
    next.dailySoloEarned += delta
    next.balance += delta
    pushHistory(next, delta, `坦克大战第 ${safeStage} 关守鹰奖励`, now)
  }
  return { state: saveEconomyState(next), delta }
}

/**
 * 合作对局只记录胜负，不使用对抗联机的云豆押注规则。
 */
export function recordCoopMatch(state: EconomyState, outcome: 'win' | 'loss', isOnline: boolean, now = Date.now()): EconomyState {
  const next = cloneState(state)
  if (isOnline) next.onlineMatches += 1
  if (outcome === 'win') {
    next.totalWins += 1
    next.winStreak += 1
    next.maxWinStreak = Math.max(next.maxWinStreak, next.winStreak)
    next.winsByGame.tankbattle = (next.winsByGame.tankbattle ?? 0) + 1
  } else {
    next.winStreak = 0
  }
  evaluateAchievements(next, now)
  return saveEconomyState(next)
}

/**
 * Applies a loan-related bean delta (borrow, repay, forgive, etc.).
 * Repayments whose label contains "按时" increment `onTimeRepays` and trigger achievement checks.
 */
export function applyLoanBalanceDelta(
  state: EconomyState,
  delta: number,
  label: string,
  now = Date.now(),
  persist = true
): EconomyState {
  const next = cloneState(state)
  const requested = toSafeInt(delta, 0)
  let applied = requested
  if (applied < 0) {
    const target = Math.max(DEBT_LIMIT, next.balance + applied)
    applied = target - next.balance
  }
  next.balance += applied
  if (applied !== 0) {
    pushHistory(next, applied, label || '借款变动', now)
  }
  if (requested < 0 && label.includes('按时')) {
    next.onTimeRepays += 1
    evaluateAchievements(next, now)
  }
  return persist ? saveEconomyState(next) : next
}

export function hasHelperFeature(
  state: EconomyState,
  feature: HelperFeature,
  now = Date.now()
): boolean {
  if (state.unlockedPermanent[feature]) return true
  if ((state.helperExpiresAt[feature] ?? 0) > now) return true
  if ((state.helperRoundPass[feature] ?? 0) > 0) return true
  return false
}

export function getHelperStatus(
  state: EconomyState,
  feature: HelperFeature,
  now = Date.now()
): {
  active: boolean
  permanent: boolean
  expiresAt: number
  roundPasses: number
  wins: number
  unlockWins: number
  balance: number
  unlockBalance: number
} {
  const cfg = HELPER_COSTS[feature]
  return {
    active: hasHelperFeature(state, feature, now),
    permanent: Boolean(state.unlockedPermanent[feature]),
    expiresAt: Math.max(0, state.helperExpiresAt[feature] ?? 0),
    roundPasses: Math.max(0, Math.floor(state.helperRoundPass[feature] ?? 0)),
    wins: state.winsByGame[HELPER_GAME_KEY[feature]] ?? 0,
    unlockWins: cfg.unlockWins,
    balance: state.balance,
    unlockBalance: cfg.unlockBalance,
  }
}

export function consumeHelperRoundPassIfNeeded(
  state: EconomyState,
  feature: HelperFeature,
  now = Date.now()
): EconomyState {
  if (state.unlockedPermanent[feature] || (state.helperExpiresAt[feature] ?? 0) > now) {
    return state
  }
  const currentPasses = Math.max(0, Math.floor(state.helperRoundPass[feature] ?? 0))
  if (currentPasses <= 0) {
    return state
  }
  const next = cloneState(state)
  if (currentPasses - 1 > 0) {
    next.helperRoundPass[feature] = currentPasses - 1
  } else {
    delete next.helperRoundPass[feature]
  }
  return saveEconomyState(next)
}

export function redeemHelper(
  state: EconomyState,
  feature: HelperFeature,
  plan: RedeemPlan,
  hasOverdue: boolean,
  now = Date.now()
): { ok: boolean; state: EconomyState; reason?: string } {
  if (hasOverdue) {
    return { ok: false, state, reason: '存在逾期未还借款，暂不可兑换辅助功能' }
  }
  if (state.unlockedPermanent[feature]) {
    return { ok: false, state, reason: '该辅助功能已永久解锁，无需兑换' }
  }
  const cost = HELPER_COSTS[feature][plan]
  if (state.balance < cost) {
    return { ok: false, state, reason: `云豆不足（需要 ${cost} 云豆，当前 ${state.balance}）` }
  }

  const next = cloneState(state)
  next.balance -= cost
  let planLabel = '单局体验'
  if (plan === 'round') {
    next.helperRoundPass[feature] = Math.max(0, Math.floor(next.helperRoundPass[feature] ?? 0)) + 1
  } else if (plan === 'day') {
    const baseExp = Math.max(now, next.helperExpiresAt[feature] ?? 0)
    next.helperExpiresAt[feature] = baseExp + DAY_MS
    planLabel = '24小时'
  } else {
    const baseExp = Math.max(now, next.helperExpiresAt[feature] ?? 0)
    next.helperExpiresAt[feature] = baseExp + 7 * DAY_MS
    planLabel = '7天'
  }
  pushHistory(next, -cost, `兑换${HELPER_LABEL[feature]}（${planLabel}）`, now)
  return { ok: true, state: saveEconomyState(next) }
}

export function purchaseBoardUndo(
  state: EconomyState,
  hasOverdue: boolean,
  now = Date.now()
): { ok: boolean; state: EconomyState; reason?: string } {
  if (hasOverdue) {
    return { ok: false, state, reason: '存在逾期未还借款，暂不可购买悔棋' }
  }
  const cost = HELPER_COSTS.board_undo.single
  if (state.balance < cost) {
    return { ok: false, state, reason: `云豆不足（需要 ${cost} 云豆，当前 ${state.balance}）` }
  }
  const next = cloneState(state)
  next.balance -= cost
  pushHistory(next, -cost, '购买棋类悔棋', now)
  return { ok: true, state: saveEconomyState(next) }
}

/**
 * Builds an in-memory EconomyState from authoritative cloud server wallet + history payloads.
 * Accepts both frontend (`winStreak`, `helperExpiresAt`) and Go backend (`currentStreak`, `tempFeatures`)
 * field names, and populates `winsByGame` from `stats.byGame` when provided.
 * Does NOT write to localStorage so cloud mode never mutates legacy global `arcade_state`.
 */
export function hydrateEconomyFromCloud(
  wallet: unknown,
  history: unknown,
  now = Date.now(),
  statsByGame?: Record<string, { wins?: number }> | null
): EconomyState {
  const w = wallet && typeof wallet === 'object' && !Array.isArray(wallet)
    ? (wallet as Record<string, unknown>)
    : {}
  const derivedWinsByGame: Record<string, number> = {}
  if (statsByGame && typeof statsByGame === 'object') {
    for (const [key, val] of Object.entries(statsByGame)) {
      const wins = toNonNegInt(val?.wins, 0)
      if (wins > 0) derivedWinsByGame[key] = wins
    }
  }
  const merged: Record<string, unknown> = {
    ...w,
    winStreak: w.winStreak ?? w.currentStreak,
    maxWinStreak: w.maxWinStreak ?? w.bestStreak,
    onTimeRepays: w.onTimeRepays ?? w.repaidOnTimeCount,
    helperExpiresAt: w.helperExpiresAt ?? w.tempFeatures,
    helperRoundPass: w.helperRoundPass ?? w.roundFeatures,
    winsByGame: w.winsByGame && typeof w.winsByGame === 'object' ? w.winsByGame : derivedWinsByGame,
    history: Array.isArray(history) ? history : (Array.isArray(w.history) ? w.history : []),
  }
  const sanitized = sanitizeLoaded(merged, now)
  const serverToday = (() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(now))
    } catch {
      return todayKey(now)
    }
  })()
  if (typeof w.dailySoloDate === 'string' && (w.dailySoloDate === todayKey(now) || w.dailySoloDate === serverToday)) {
    sanitized.dailySoloEarned = Math.min(SOLO_DAILY_CAP, toNonNegInt(w.dailySoloEarned, 0))
    sanitized.dailySoloDate = todayKey(now)
  }
  return withChecksum(sanitized)
}

/**
 * Creates a clean empty EconomyState with zero balance (used temporarily during account switch
 * before the new account's server bootstrap finishes).
 */
export function createEmptyEconomyState(now = Date.now()): EconomyState {
  return createBaseState(now)
}
