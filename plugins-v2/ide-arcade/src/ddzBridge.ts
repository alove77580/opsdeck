import { getHelperStatus, HELPER_COSTS, SOLO_DAILY_CAP, type EconomyState } from './economy'
import type { ThemeKey } from './games'
import type { PeerInfo, RoomSnapshot } from './onlineClient'
import type { LocalStatsStore } from './storageBridge'

export type DdzMode =
  | 'classic'
  | 'unshuffled'
  | 'laizi'
  | 'laizi_unshuffled'
  | 'tiandilaizi'
  | 'menzhua'

export type DdzDifficulty = 'casual' | 'standard' | 'master'

export interface DdzModeOption {
  value: DdzMode
  label: string
}

export interface DdzDifficultyOption {
  value: DdzDifficulty
  label: string
}

export const DDZ_MODE_OPTIONS: readonly DdzModeOption[] = [
  { value: 'classic', label: '经典斗地主' },
  { value: 'unshuffled', label: '不洗牌' },
  { value: 'laizi', label: '癞子斗地主' },
  { value: 'laizi_unshuffled', label: '不洗牌癞子' },
  { value: 'tiandilaizi', label: '天地癞子' },
  { value: 'menzhua', label: '闷抓' }
] as const

export const DDZ_DIFFICULTY_OPTIONS: readonly DdzDifficultyOption[] = [
  { value: 'casual', label: '轻松' },
  { value: 'standard', label: '标准' },
  { value: 'master', label: '大师' }
] as const

export const DDZ_PREFS_STORAGE_KEY = 'ide_ddz_prefs_v1'

export interface DdzPrefs {
  mode: DdzMode
  difficulty: DdzDifficulty
}

export interface DdzEconomySnapshot {
  balance: number
  isInDebt: boolean
  hasOverdueLoan: boolean
  dailySoloEarned: number
  dailySoloCap: number
  dailySoloRemaining: number
  tracker: {
    active: boolean
    permanent: boolean
    expiresAt: number
    roundPasses: number
    wins: number
    unlockWins: number
    balance: number
    unlockBalance: number
    costs: { round: number; day: number; week: number }
  }
}

export type DdzLeaderboardSource = 'self' | 'lan_room' | 'lan_peer'

export interface DdzLeaderboardEntry {
  id: string
  name: string
  source: DdzLeaderboardSource
  sourceLabel: string
  isSelf: boolean
  wins: number | null
  losses: number | null
  draws: number | null
  gamesPlayed: number | null
  winRate: number | null
  bestScore: number | null
  balance: number | null
  statusLabel?: string
  online: boolean
  seat?: number
  role?: 'host' | 'guest' | 'spectator'
  isAi?: boolean
}

export interface DdzControlState {
  paused: boolean
  muted: boolean
  stealth: boolean
  theme: ThemeKey
  hasOverdueLoan: boolean
}

export interface DdzPlayerSeat {
  seat: number
  name: string
  role: 'host' | 'guest'
  connected: boolean
  isAi: boolean
  peerId: string
}

export interface DdzOnlineConfig {
  mode: DdzMode
  difficulty: DdzDifficulty
  hostSeat: number
  seats: DdzPlayerSeat[]
}

export interface DdzStatsSnapshot {
  gamesPlayed: number
  wins: number
  losses: number
  draws: number
  bestScore: number
  lastPlayedAt: number
}

export interface DdzInitPayload {
  packId: 'ddz'
  type: 'ddz:init'
  mode: 'solo' | 'online'
  myName: string
  selfPeerId: string
  preferredMode: DdzMode
  preferredDifficulty: DdzDifficulty
  roomId: string | null
  roomCode: string | null
  roundId: number
  myRole: 'host' | 'guest' | 'spectator'
  mySeat: number
  players: DdzPlayerSeat[]
  isSpectator: boolean
  inRecoveredReplay: boolean
  onlineConfig: DdzOnlineConfig | null
  initData: unknown
  control: DdzControlState
  economy: DdzEconomySnapshot
  stats: DdzStatsSnapshot
  leaderboard: DdzLeaderboardEntry[]
}

export interface DdzLanIncomingItem {
  actionType: 'ddz_intent' | 'ddz_event' | 'ddz_chat'
  payload: unknown
  fromPeerId: string
  fromSeat: number
  roundId: number
  seq: number
  ts: number
  replayed: boolean
}

const VALID_MODES = new Set<string>(DDZ_MODE_OPTIONS.map((item) => item.value))
const VALID_DIFFICULTIES = new Set<string>(DDZ_DIFFICULTY_OPTIONS.map((item) => item.value))

export function isDdzMode(value: unknown): value is DdzMode {
  return typeof value === 'string' && VALID_MODES.has(value)
}

export function isDdzDifficulty(value: unknown): value is DdzDifficulty {
  return typeof value === 'string' && VALID_DIFFICULTIES.has(value)
}

export function getDdzModeLabel(mode: DdzMode): string {
  return DDZ_MODE_OPTIONS.find((item) => item.value === mode)?.label ?? mode
}

export function getDdzDifficultyLabel(difficulty: DdzDifficulty): string {
  return DDZ_DIFFICULTY_OPTIONS.find((item) => item.value === difficulty)?.label ?? difficulty
}

export function loadDdzPrefs(): DdzPrefs {
  const fallback: DdzPrefs = { mode: 'classic', difficulty: 'standard' }
  try {
    const raw = window.localStorage.getItem(DDZ_PREFS_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<{ mode: unknown; difficulty: unknown }>
    return {
      mode: isDdzMode(parsed.mode) ? parsed.mode : fallback.mode,
      difficulty: isDdzDifficulty(parsed.difficulty) ? parsed.difficulty : fallback.difficulty
    }
  } catch {
    return fallback
  }
}

export function saveDdzPrefs(patch: Partial<DdzPrefs>): DdzPrefs {
  const current = loadDdzPrefs()
  const next: DdzPrefs = {
    mode: isDdzMode(patch.mode) ? patch.mode : current.mode,
    difficulty: isDdzDifficulty(patch.difficulty) ? patch.difficulty : current.difficulty
  }
  try {
    window.localStorage.setItem(DDZ_PREFS_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* ignore quota or restricted storage errors */
  }
  return next
}

export function buildDdzEconomySnapshot(
  economy: EconomyState,
  hasOverdueLoan: boolean,
  now = Date.now()
): DdzEconomySnapshot {
  const tracker = getHelperStatus(economy, 'doudizhu_tracker', now)
  const dailySoloRemaining = Math.max(0, SOLO_DAILY_CAP - economy.dailySoloEarned)
  const costs = HELPER_COSTS.doudizhu_tracker
  return {
    balance: economy.balance,
    isInDebt: economy.balance < 0,
    hasOverdueLoan,
    dailySoloEarned: economy.dailySoloEarned,
    dailySoloCap: SOLO_DAILY_CAP,
    dailySoloRemaining,
    tracker: {
      active: tracker.active,
      permanent: tracker.permanent,
      expiresAt: tracker.expiresAt,
      roundPasses: tracker.roundPasses,
      wins: tracker.wins,
      unlockWins: tracker.unlockWins,
      balance: economy.balance,
      unlockBalance: tracker.unlockBalance,
      costs: { round: costs.round, day: costs.day, week: costs.week }
    }
  }
}

export interface CloudDdzLeaderboardInput {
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

export function buildDdzLeaderboard(params: {
  selfPeerId: string
  selfName: string
  statsStore: LocalStatsStore
  economy: EconomyState
  room: RoomSnapshot | null
  peers: PeerInfo[]
  cloudEntries?: CloudDdzLeaderboardInput[]
}): DdzLeaderboardEntry[] {
  const { selfPeerId, selfName, statsStore, economy, room, peers, cloudEntries } = params
  const selfStats = statsStore.byGame.doudizhu
  const entries: DdzLeaderboardEntry[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()

  // 云端模式优先渲染同服务器真实账号排行（不再使用 null 占位行）。
  if (cloudEntries && cloudEntries.length > 0) {
    const roomMembers = room ? [...room.members].sort((a, b) => a.seat - b.seat) : []
    for (const row of cloudEntries) {
      if (!row.userId || seenIds.has(row.userId)) continue
      seenIds.add(row.userId)
      const display = row.displayName || row.username || (row.isSelf ? (selfName || '我') : '同服玩家')
      seenNames.add(display)
      const matchedMember = roomMembers.find((m) =>
        row.isSelf
          ? (selfPeerId ? m.peerId === selfPeerId : m.role === room?.myRole)
          : (!m.isAi && m.nickname === display)
      )
      if (matchedMember?.peerId) seenIds.add(matchedMember.peerId)
      const normalizedWinRate =
        row.gamesPlayed > 0
          ? (row.winRate > 1 ? Math.round(row.winRate) : Math.round(row.winRate * 100))
          : 0
      entries.push({
        id: row.userId,
        name: display,
        source: row.isSelf ? 'self' : (matchedMember ? 'lan_room' : 'lan_peer'),
        sourceLabel: row.isSelf ? '本机' : (matchedMember ? '同房玩家' : '同服排行'),
        isSelf: row.isSelf,
        wins: row.wins,
        losses: row.losses,
        draws: row.draws,
        gamesPlayed: row.gamesPlayed,
        winRate: normalizedWinRate,
        bestScore: row.bestScore,
        balance: row.balance,
        online: matchedMember ? matchedMember.connected !== false : true,
        ...(matchedMember ? { seat: matchedMember.seat, role: matchedMember.role, isAi: Boolean(matchedMember.isAi) } : {})
      })
    }

    // 保留同房间的 AI 或未映射到本地云端账号的访客成员，便于对局内展示座位。
    for (const member of roomMembers) {
      if (!member.isAi && selfPeerId && member.peerId === selfPeerId) continue
      if (seenIds.has(member.peerId)) continue
      if (!member.isAi && seenNames.has(member.nickname)) continue
      seenIds.add(member.peerId)
      entries.push({
        id: member.peerId,
        name: member.nickname,
        source: 'lan_room',
        sourceLabel: member.isAi ? '房间 AI' : '同房访客',
        ...(member.connected === false ? { statusLabel: '重连中' } : {}),
        isSelf: false,
        wins: null,
        losses: null,
        draws: null,
        gamesPlayed: null,
        winRate: null,
        bestScore: null,
        balance: null,
        online: member.connected !== false,
        seat: member.seat,
        role: member.role,
        isAi: Boolean(member.isAi)
      })
    }
    return entries
  }

  const selfId = selfPeerId || 'self'
  if (selfPeerId) seenIds.add(selfPeerId)

  const selfWins = selfStats?.wins ?? 0
  const selfLosses = selfStats?.losses ?? 0
  const selfDraws = selfStats?.draws ?? 0
  const selfGamesPlayed = selfWins + selfLosses + selfDraws
  const selfWinRate = selfGamesPlayed > 0 ? Math.round((selfWins / selfGamesPlayed) * 100) : 0

  entries.push({
    id: selfId,
    name: selfName || '我',
    source: 'self',
    sourceLabel: '本机',
    isSelf: true,
    wins: selfWins,
    losses: selfLosses,
    draws: selfDraws,
    gamesPlayed: selfGamesPlayed,
    winRate: selfWinRate,
    bestScore: selfStats?.bestScore ?? 0,
    balance: economy.balance,
    online: true,
    ...(room ? { seat: room.mySeat, role: room.myRole } : {})
  })

  if (room) {
    const members = [...room.members].sort((a, b) => a.seat - b.seat)
    for (const member of members) {
      if (!member.isAi && selfPeerId && member.peerId === selfPeerId) continue
      if (seenIds.has(member.peerId)) continue
      seenIds.add(member.peerId)
      const label = member.isAi ? '房间 AI' : '同房玩家'
      entries.push({
        id: member.peerId,
        name: member.nickname,
        source: 'lan_room',
        sourceLabel: label,
        ...(member.connected === false ? { statusLabel: '重连中' } : {}),
        isSelf: false,
        wins: null,
        losses: null,
        draws: null,
        gamesPlayed: null,
        winRate: null,
        bestScore: null,
        balance: null,
        online: member.connected !== false,
        seat: member.seat,
        role: member.role,
        isAi: Boolean(member.isAi)
      })
    }
  }

  const remotePeers = [...peers]
    .filter((p) => p.peerId && !seenIds.has(p.peerId))
    .sort((a, b) => a.nickname.localeCompare(b.nickname, 'zh-CN'))

  for (const peer of remotePeers) {
    seenIds.add(peer.peerId)
    const label = peer.manual ? '局域网玩家(手动)' : '局域网在线'
    entries.push({
      id: peer.peerId,
      name: peer.nickname,
      source: 'lan_peer',
      sourceLabel: label,
      isSelf: false,
      wins: null,
      losses: null,
      draws: null,
      gamesPlayed: null,
      winRate: null,
      bestScore: null,
      balance: null,
      online: true
    })
  }

  return entries
}
