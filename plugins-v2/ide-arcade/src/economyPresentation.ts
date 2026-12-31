// 作者：Lethe；云豆中心的展示计算，不改变积分结算与存档。
import { GAMES_BY_KEY } from './games'
import type { AchievementId, EconomyState, HelperFeature } from './economy'
import type { LoanRecord } from './onlineClient'

export type EconomyTab = 'overview' | 'helpers' | 'achievements' | 'loans' | 'history'

export interface LoanDecisionDraft {
  mode: 'days' | 'rounds'
  days: number
  rounds: number
  rate: 0 | 5 | 10
}

export function helperTitle(feature: HelperFeature): string {
  return feature === 'doudizhu_tracker' ? '斗地主记牌器' : '麻将听牌助手'
}

export function achievementProgress(state: EconomyState, id: AchievementId): { current: number; target: number } {
  switch (id) {
    case 'win_5': return { current: state.totalWins, target: 5 }
    case 'win_20': return { current: state.totalWins, target: 20 }
    case 'win_50': return { current: state.totalWins, target: 50 }
    case 'streak_3': return { current: state.maxWinStreak, target: 3 }
    case 'streak_5': return { current: state.maxWinStreak, target: 5 }
    case 'first_online': return { current: state.onlineMatches, target: 1 }
    case 'first_repay': return { current: state.onTimeRepays, target: 1 }
  }
}

export function formatEconomyTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '时间未知'
  return new Date(ts).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function formatEconomyLabel(label: string): string {
  return label.replace(/（([a-z\d_-]+)(·[^）]+)?）/g, (original, key: string, role: string | undefined) => {
    const game = GAMES_BY_KEY[key]
    return game ? ` · ${game.short}${role || ''}` : original
  })
}

export function loanIsOverdue(loan: LoanRecord, now: number): boolean {
  if (loan.status !== 'active') return false
  if (loan.repayMode === 'rounds') return Boolean(loan.repayRounds && (loan.roundsElapsed ?? 0) >= loan.repayRounds)
  return Boolean(loan.repayDueAt && now > loan.repayDueAt)
}

export function loanStateTitle(loan: LoanRecord, now: number): string {
  if (loanIsOverdue(loan, now)) return '已逾期'
  return { pending: '待审批', active: '待还款', repaid: '已结清', rejected: '已拒绝', forgiven: '已免除' }[loan.status]
}
