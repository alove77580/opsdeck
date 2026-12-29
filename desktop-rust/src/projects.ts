// 作者：Lethe；创建日期：2026-11-09。
// 项目进度模块共享类型与工具。进度统一以整数 bp 表示（1 bp = 0.01 个百分点），界面不做浮点累加。

export type ReminderPolicy = { version: number; advanceHours: number; dailyTime: string; overdueEveryDays: number; quietStart: string; quietEnd: string; urgentBypassQuiet: boolean; paused: boolean }
export type Project = {
  id: string; code: string; name: string; description: string; ownerId: string; ownerName: string; fallbackApproverId: string; fallbackApproverName: string
  startDate: string; endDate: string; timezone: string; initialBp: number; currentBp: number; status: string; archivedAt?: string; acceptanceEnabled: boolean
  reminderPolicy: ReminderPolicy; createdAt: string; updatedAt: string; createdBy: string; createdByName: string; version: number
  visibleWork: number; visibleOpen: number; visibleOverdue: number; capabilities: Record<string, boolean>
}
export type UserOption = { id: string; username?: string; name: string }
export type DeadlineChange = {
  id: string; workId: string; workKey?: string; workTitle?: string; projectId?: string; projectName?: string; kind: 'request' | 'override'; requesterId: string; requesterName: string
  approverId: string; approverName: string; oldDeadlineAt: string; newDeadlineAt: string; baseDeadlineVersion: number; reason: string; impact: string; exceedsProjectEnd: boolean
  status: string; decisionReason: string; decidedByName: string; decidedAt?: string; createdAt: string; version: number; canDecide: boolean
}
export type Acceptance = {
  id: string; workId: string; workKey?: string; workTitle?: string; projectId?: string; projectName?: string; cycle: number; submitterId: string; submitterName: string
  approverId: string; approverName: string; proposedBp: number; note: string; status: string; decisionReason: string; decidedByName: string; decidedAt?: string; createdAt: string; version: number; canDecide: boolean
}
export type WorkItem = {
  id: string; projectId: string; projectCode: string; projectName: string; workProjectName: string; number: number; key: string; title: string; description: string; typeId: string; typeName: string; priority: string
  assigneeId: string; assigneeName: string; collaborators: UserOption[]; approverId: string; approverName: string; deadlineAt: string; deadlineVersion: number; status: string; overdue: boolean
  acceptanceEnabled: boolean; proposedBp?: number; completionCycle: number; completionNote: string; contributionBp?: number; completedAt?: string; completedDeadlineAt?: string; blockedReason: string; statusReason: string
  createdAt: string; updatedAt: string; createdBy: string; createdByName: string; version: number; pendingDeadline?: DeadlineChange; pendingAcceptance?: Acceptance; capabilities?: Record<string, boolean>
}
export type ProjectMember = { userId: string; name: string; memberKind: string; managerId: string; effectiveManager: string; effectiveName: string; approver: string; approverName: string; joinedAt: string; leftAt?: string; active: boolean }
export type ProgressEntry = { id: string; projectId: string; workId?: string; workKey?: string; workTitle?: string; kind: string; deltaBp: number; beforeBp: number; afterBp: number; cycle?: number; reversesId?: string; reversed: boolean; reason: string; actorName: string; createdAt: string }
export type WorkType = { id: string; code: string; name: string; enabled: boolean; sortOrder: number; version: number }
export type Page<T> = { items: T[]; total: number; page: number; pageSize: number }
export type HandoverItem = { kind: string; id: string; workId: string; workNumber: string; title: string; approverId: string; approverName: string; reason: string; suggested: string; suggestedName: string }

export const projectStatusLabels: Record<string, string> = { not_started: '未开始', in_progress: '进行中', paused: '暂停', pending_close: '待结项', closed: '已结项' }
export const workStatusLabels: Record<string, string> = { todo: '待开始', in_progress: '进行中', blocked: '已阻塞', pending_acceptance: '待验收', done: '已完成', cancelled: '已取消' }
export const workStatusOrder = ['todo', 'in_progress', 'blocked', 'pending_acceptance', 'done', 'cancelled']
export const priorityLabels: Record<string, string> = { urgent: '紧急', high: '高', normal: '普通', low: '低' }
export const approvalStatusLabels: Record<string, string> = { pending: '待处理', approved: '已通过', rejected: '已驳回', returned: '已退回', withdrawn: '已撤回', expired: '已失效' }
export const progressKindLabels: Record<string, string> = { completion: '完成贡献', reversal: '冲回', adjustment: '人工纠正' }
export const memberKindLabels: Record<string, string> = { owner: '负责人', developer: '研发', observer: '观察' }

// formatBp 把 bp 转为两位小数百分比文本。
export function formatBp(bp: number) {
  const sign = bp < 0 ? '-' : ''
  const v = Math.abs(Math.trunc(bp))
  return `${sign}${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}%`
}

// parsePercent 严格解析最多两位小数的百分点文本为 bp；三位及以上小数直接报错，不四舍五入。
export function parsePercent(text: string): { bp?: number; error?: string } {
  const s = text.trim()
  if (!s) return { error: '请填写本次增加的百分点' }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return { error: '只能填写最多两位小数的非负数字' }
  const [whole, frac = ''] = s.split('.')
  const bp = Number(whole) * 100 + Number(frac.padEnd(2, '0'))
  if (bp > 10000) return { error: '不能超过 100.00 个百分点' }
  return { bp }
}

export function time(value?: string) { if (!value || value.startsWith('0001')) return '—'; return new Date(value).toLocaleString('zh-CN', { hour12: false }) }
export function shortTime(value?: string) { if (!value) return '—'; return new Date(value).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) }

// localInputToISO 把 datetime-local 输入（浏览器本地时区）转换为带时区的 ISO 文本。
export function localInputToISO(value: string) {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}
export function isoToLocalInput(value?: string) {
  if (!value) return ''
  const d = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
