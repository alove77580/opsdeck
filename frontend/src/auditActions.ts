// 作者：Lethe；创建日期：2026-11-09。
// 审计动作编码的中文名称与工作项时间线描述。编码保持稳定用于检索，界面只展示中文。
import { formatBp, priorityLabels, shortTime, workStatusLabels } from './projects'

export const auditActionLabels: Record<string, string> = {
  'account.migrate': '旧账号迁移',
  'user.create': '创建账号',
  'user.update': '修改账号',
  'user.delete': '删除账号',
  'user.enable': '启用账号',
  'user.disable': '停用账号',
  'user.roles.assign': '分配角色',
  'role.create': '创建角色',
  'role.update': '修改角色',
  'role.permissions': '修改角色授权',
  'menu.preferences': '修改菜单配置',
  'relation.global': '调整汇报关系',
  'notification.grants': '修改渠道授权',
  'notification.retry': '人工重试通知',
  'project.create': '创建项目',
  'project.update': '修改项目设置',
  'project.members': '维护项目成员',
  'project.close': '项目结项',
  'project.archive': '项目归档',
  'project.reopen': '重新打开项目',
  'progress.adjust': '人工纠正进度',
  'work_type.save': '维护工作项类型',
  'work.create': '创建工作项',
  'work.update': '编辑工作项',
  'work.collaborators': '调整协作人',
  'work.assign': '转交负责人',
  'work.transition': '变更状态',
  'work.complete': '完成工作项',
  'work.submit_acceptance': '提交验收',
  'work.reopen': '重新打开',
  'work.cancel': '取消工作项',
  'work.restore': '恢复为待开始',
  'work.approver.transfer': '移交审批人',
  'work.attachment.upload': '上传附件',
  'work.attachment.remove': '移除附件',
  'acceptance.approved': '验收通过',
  'acceptance.returned': '验收退回',
  'acceptance.withdraw': '撤回验收',
  'acceptance.transfer': '移交验收人',
  'deadline.request': '申请改期',
  'deadline.approved': '改期审批通过',
  'deadline.rejected': '改期审批驳回',
  'deadline.withdraw': '撤回改期申请',
  'deadline.transfer': '移交改期审批人',
  'deadline.override': '管理员例外改期',
  comment: '发表评论',
}

const deadlineStatusLabels: Record<string, string> = { pending: '待审批', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回', expired: '已失效' }

// actionLabel 返回动作中文名；未登记的编码原样返回，避免信息丢失。
export function actionLabel(code: string) {
  if (auditActionLabels[code]) return auditActionLabels[code]
  // 时间线中的改期记录编码形如 deadline.request.pending、deadline.override.approved。
  const m = /^deadline\.(request|override)\.(\w+)$/.exec(code)
  if (m) return m[1] === 'override' ? '管理员例外改期' : `改期申请（${deadlineStatusLabels[m[2]] || m[2]}）`
  return code
}

function parse(value: string): unknown {
  if (!value) return undefined
  try { return JSON.parse(value) } catch { return value }
}
const isTime = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)

export type TimelineItem = { at: string; kind: string; actorName: string; action: string; text: string; before?: string; after?: string; id: string }

// describeTimeline 把一条时间线记录转换为“变化内容”与“原因”两段中文说明。
export function describeTimeline(t: TimelineItem): { change: string; reason: string } {
  const before = parse(t.before || '')
  const after = parse(t.after || '')
  let change = ''
  if (t.kind === 'deadline' || t.action === 'deadline.override') {
    if (isTime(before) && isTime(after)) change = `截止时间 ${shortTime(before)} → ${shortTime(after)}`
  } else if (t.action === 'work.transition' && typeof before === 'string' && typeof after === 'string') {
    change = `状态 ${workStatusLabels[before] || before} → ${workStatusLabels[after] || after}`
  } else if (t.action === 'work.create' && after && typeof after === 'object') {
    const a = after as Record<string, unknown>
    change = [a.key ? `编号 ${a.key}` : '', a.workProjectName ? `项目名称「${a.workProjectName}」` : '', isTime(a.deadlineAt) ? `截止 ${shortTime(a.deadlineAt)}` : '', a.acceptance ? '需要验收' : '直接完成'].filter(Boolean).join(' · ')
  } else if (t.action === 'work.update' && before && after && typeof before === 'object' && typeof after === 'object') {
    const b = before as Record<string, string>, a = after as Record<string, string>
    const parts: string[] = []
    if (b.workProjectName !== a.workProjectName) parts.push(`项目名称「${b.workProjectName || '未填写'}」→「${a.workProjectName}」`)
    if (b.title !== a.title) parts.push(`标题改为「${a.title}」`)
    if (b.priority !== a.priority) parts.push(`优先级 ${priorityLabels[b.priority] || b.priority} → ${priorityLabels[a.priority] || a.priority}`)
    if (b.typeId !== a.typeId) parts.push('类型已调整')
    change = parts.join('；') || '更新了描述'
  } else if (t.action === 'work.complete' && after && typeof after === 'object') {
    const a = after as Record<string, number>
    change = `贡献 +${formatBp(a.contributionBp || 0)}，项目进度 ${typeof before === 'number' ? formatBp(before) + ' → ' : ''}${formatBp(a.projectBp || 0)}`
  } else if (t.action === 'work.submit_acceptance' && after && typeof after === 'object') {
    change = `拟增加 ${formatBp((after as Record<string, number>).proposedBp || 0)}，等待验收`
  } else if (t.action === 'work.reopen' && before && typeof before === 'object') {
    change = `冲回贡献 ${formatBp((before as Record<string, number>).contributionBp || 0)}`
  } else if (t.action === 'work.cancel' && after && typeof after === 'object') {
    const r = (after as Record<string, number>).reversedBp
    change = r ? `冲回贡献 ${formatBp(r)}` : ''
  } else if (t.action === 'work.restore') {
    change = '状态 已取消 → 待开始'
  } else if (t.action === 'work.attachment.upload' && after && typeof after === 'object') {
    change = `附件「${(after as Record<string, string>).name}」`
  } else if (t.action === 'work.attachment.remove' && typeof before === 'string') {
    change = `附件「${before}」`
  } else if (t.action === 'work.collaborators' && Array.isArray(after)) {
    change = after.length ? `协作人 ${after.length} 人` : '清空协作人'
  }
  return { change, reason: t.kind === 'comment' ? t.text : t.text }
}
