// 作者：Lethe；创建日期：2026-12-26。
// 官网统一节日注册表与公历/农历窗口解析（数据直接同源于 internal/app/holidays/*.json）。
import registryRaw from '../../internal/app/holidays/registry.json'
import lunarDatesRaw from '../../internal/app/holidays/lunar_dates.json'

export type HolidayCategory = 'cn' | 'intl'
export type HolidayPhase = 'preview' | 'eve' | 'active' | 'hold'
export type FxPreset = 'lantern' | 'fireworks' | 'bamboo' | 'osmanthus' | 'gold_bokeh' | 'spooky' | 'snow'

export interface HolidayDefinition {
  id: string
  name: string
  shortName: string
  themeLabel: string
  category: HolidayCategory
  calendar: 'solar' | 'lunar'
  month: number
  day: number
  dateLabel: string
  leadDays: number
  holdAfterDays: number
  priority: number
  fxPreset: FxPreset
  fxLabel: string
  decorDesc: string
  themeDesc: string
  fxDesc: string
  assets: {
    badge: string
    ornament: string
  }
  greetings: {
    preview: string
    eve: string
    active: string
    hold: string
  }
  preview: {
    lightBg: string
    lightBar: string
    lightAccent: string
    lightSecondary: string
    darkBg: string
    darkBar: string
    darkAccent: string
    darkSecondary: string
  }
  enabledByDefault: boolean
}

export interface HolidayOccurrence {
  def: HolidayDefinition
  year: number
  seasonKey: string
  peakMs: number
  startMs: number
  endMs: number
  peakDate: string
  endsAtLabel: string
  daysUntil: number
  phase: HolidayPhase
  greeting: string
}

const CST_OFFSET_MS = 8 * 3600 * 1000
const DAY_MS = 24 * 3600 * 1000

export const HOLIDAY_REGISTRY: readonly HolidayDefinition[] = registryRaw as HolidayDefinition[]
const HOLIDAY_MAP = new Map<string, HolidayDefinition>(HOLIDAY_REGISTRY.map(item => [item.id, item]))
const LUNAR_DATES = lunarDatesRaw as Record<string, Record<string, string>>

export function isValidHolidayId(raw?: string | null): boolean {
  return Boolean(raw && HOLIDAY_MAP.has(raw.trim()))
}

export function getHolidayById(raw?: string | null): HolidayDefinition | null {
  if (!raw) return null
  return HOLIDAY_MAP.get(raw.trim()) ?? null
}

function cstMidnightMs(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day, 0, 0, 0) - CST_OFFSET_MS
}

function getCstParts(date = new Date()): { year: number; month: number; day: number } {
  const shifted = new Date(date.getTime() + CST_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  }
}

function formatCstDate(ms: number): string {
  const p = getCstParts(new Date(ms))
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

function formatCstMonthDay(ms: number): string {
  const p = getCstParts(new Date(ms))
  return `${p.month}月${p.day}日`
}

function getPeakMs(def: HolidayDefinition, year: number): number | null {
  if (def.calendar === 'solar') {
    return cstMidnightMs(year, def.month, def.day)
  }
  const str = LUNAR_DATES[String(year)]?.[def.id]
  if (!str) return null
  const [y, m, d] = str.split('-').map(Number)
  if (!y || !m || !d) return null
  return cstMidnightMs(y, m, d)
}

function formatGreeting(def: HolidayDefinition, daysUntil: number): string {
  if (daysUntil > 1) return def.greetings.preview.replace('{days}', String(daysUntil))
  if (daysUntil === 1) return def.greetings.eve || def.greetings.preview.replace('{days}', '1')
  if (daysUntil === 0) return def.greetings.active
  return def.greetings.hold || def.greetings.active
}

function buildOccurrence(def: HolidayDefinition, year: number, now: Date, leadDaysOverride?: number): HolidayOccurrence | null {
  const peakMs = getPeakMs(def, year)
  if (peakMs === null) return null
  const leadDays = leadDaysOverride && leadDaysOverride > 0 ? leadDaysOverride : (def.leadDays || 3)
  const holdAfterDays = def.holdAfterDays ?? 1
  const startMs = peakMs - leadDays * DAY_MS
  const endMs = peakMs + (holdAfterDays + 1) * DAY_MS - 1
  const parts = getCstParts(now)
  const todayMidnightMs = cstMidnightMs(parts.year, parts.month, parts.day)
  const daysUntil = Math.round((peakMs - todayMidnightMs) / DAY_MS)
  const phase: HolidayPhase = daysUntil > 1 ? 'preview' : daysUntil === 1 ? 'eve' : daysUntil === 0 ? 'active' : 'hold'
  return {
    def,
    year,
    seasonKey: `${def.id}-${year}`,
    peakMs,
    startMs,
    endMs,
    peakDate: formatCstDate(peakMs),
    endsAtLabel: formatCstMonthDay(peakMs + holdAfterDays * DAY_MS),
    daysUntil,
    phase,
    greeting: formatGreeting(def, daysUntil),
  }
}

export function resolveActiveHoliday(now = new Date(), leadDaysOverride?: number, disabledIds?: readonly string[]): HolidayOccurrence | null {
  const disabled = new Set(disabledIds ?? [])
  const nowMs = now.getTime()
  const { year } = getCstParts(now)
  const candidates: HolidayOccurrence[] = []
  for (const def of HOLIDAY_REGISTRY) {
    if (disabled.has(def.id)) continue
    for (const y of [year - 1, year, year + 1]) {
      const occ = buildOccurrence(def, y, now, leadDaysOverride)
      if (!occ) continue
      if (nowMs >= occ.startMs && nowMs <= occ.endMs) {
        candidates.push(occ)
      }
    }
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => {
    const da = Math.abs(a.daysUntil)
    const db = Math.abs(b.daysUntil)
    if (da !== db) return da - db
    return b.def.priority - a.def.priority
  })
  return candidates[0]
}

export function resolveNextUpcomingHoliday(now = new Date(), leadDaysOverride?: number, disabledIds?: readonly string[]): HolidayOccurrence | null {
  const disabled = new Set(disabledIds ?? [])
  const { year } = getCstParts(now)
  let best: HolidayOccurrence | null = null
  for (const def of HOLIDAY_REGISTRY) {
    if (disabled.has(def.id)) continue
    for (const y of [year, year + 1]) {
      const occ = buildOccurrence(def, y, now, leadDaysOverride)
      if (!occ || occ.daysUntil < 0) continue
      if (!best || occ.daysUntil < best.daysUntil || (occ.daysUntil === best.daysUntil && occ.def.priority > best.def.priority)) {
        best = occ
      }
    }
  }
  return best
}
