// 作者：Lethe；创建日期：2027-01-01。
// 坦克大战离线包与局域网房间共用的配置及消息校验。
import type { RoomSnapshot } from './onlineClient'

export interface TankPrefs {
  soloBots: number
  friendlyFire: boolean
  startStage: number
}

export interface TankInitData {
  engine: 'battle-city'
  v: 1
  seats: number
  mode: 'classic' | 'wide'
  friendlyFire: boolean
  startStage: number
}

export interface TankPackMessage {
  source: 'tank-pack'
  type: 'ready' | 'input' | 'frame' | 'tank_event'
  payload?: Record<string, unknown>
}

const PREFS_KEY = 'ide_tank_prefs_v1'

function boundedInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback
}

export function loadTankPrefs(): TankPrefs {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PREFS_KEY) || '{}') as Partial<TankPrefs>
    return {
      soloBots: boundedInt(raw.soloBots, 0, 4, 0),
      friendlyFire: raw.friendlyFire === true,
      startStage: boundedInt(raw.startStage, 1, 35, 1)
    }
  } catch {
    return { soloBots: 0, friendlyFire: false, startStage: 1 }
  }
}

export function saveTankPrefs(patch: Partial<TankPrefs>): TankPrefs {
  const current = loadTankPrefs()
  const next: TankPrefs = {
    soloBots: boundedInt(patch.soloBots, 0, 4, current.soloBots),
    friendlyFire: patch.friendlyFire === undefined ? current.friendlyFire : patch.friendlyFire === true,
    startStage: boundedInt(patch.startStage, 1, 35, current.startStage)
  }
  try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(next)) } catch { /* 忽略存储受限 */ }
  return next
}

export function tankSeatCount(room: RoomSnapshot): number {
  const lastSeat = Math.max(0, ...room.members.map((member) => member.seat))
  return Math.min(5, Math.max(1, lastSeat + 1, room.fillWithAi ? room.maxPlayers : 1))
}

export function buildTankInitData(room: RoomSnapshot, prefs: TankPrefs): TankInitData {
  const seats = tankSeatCount(room)
  return {
    engine: 'battle-city',
    v: 1,
    seats,
    mode: seats >= 3 ? 'wide' : 'classic',
    friendlyFire: prefs.friendlyFire,
    startStage: prefs.startStage
  }
}

export function parseTankInitData(raw: unknown, room: RoomSnapshot): TankInitData {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Partial<TankInitData> : {}
  const seats = boundedInt(data.seats, 1, 5, tankSeatCount(room))
  return {
    engine: 'battle-city',
    v: 1,
    seats,
    mode: seats >= 3 ? 'wide' : 'classic',
    friendlyFire: data.friendlyFire === true,
    startStage: boundedInt(data.startStage, 1, 35, 1)
  }
}

export function isTankPackMessage(raw: Record<string, unknown>): raw is Record<string, unknown> & TankPackMessage {
  return raw.source === 'tank-pack' &&
    (raw.type === 'ready' || raw.type === 'input' || raw.type === 'frame' || raw.type === 'tank_event') &&
    (raw.payload === undefined || (typeof raw.payload === 'object' && raw.payload !== null && !Array.isArray(raw.payload)))
}

export function tankInputMask(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 31 ? value : null
}
