// 作者：Lethe；创建日期：2026-10-13。
import type { Task } from './types'

export function isBuildRepairTask(task: Task) {
  return task.kind === 'container' && task.targetName.startsWith('修复构建资料：')
}

export function isCreateContainerTask(task: Task) {
  return task.kind === 'container' && task.targetName.startsWith('创建容器：')
}

export function containerTaskResult(task: Task) {
  if (isCreateContainerTask(task)) {
    const ready = task.events.some(event => event.message.startsWith('应用就绪检查通过：'))
    return {
      title: ready ? '容器已创建，就绪检查通过' : '容器已创建并启动，业务未验证',
      description: ready ? '镜像已构建并写入配方标签，Docker 健康检查通过；后续可直接使用「发布 JAR」更新。' : '镜像已构建并写入配方标签，容器已稳定运行；未配置健康检查，后续可直接使用「发布 JAR」更新。',
      health: ready ? 'Docker 健康检查通过' : '未配置 Docker 健康检查，业务未验证',
    }
  }
  if (isBuildRepairTask(task)) return {
    title: '构建资料修复成功',
    description: '构建配方已保存并复核，备份位置见执行日志。容器保持原样运行，重新发现资源后可核对发布入口。',
    health: '构建配方保存与复核结果；本操作不检查应用就绪',
  }
  const has = (prefix: string) => task.events.some(event => event.message.startsWith(prefix))
  const stopped = has('容器停止已验证') || task.targetName.startsWith('停止容器：')
  const ready = has('应用就绪检查通过：')
  const verified = has('容器启动已验证：')
  const unverified = has('未配置 Docker 健康检查：')
  const action = task.targetName.startsWith('重启容器：') ? '重启' : '启动'
  return {
    title: stopped ? '容器已停止' : ready ? `容器已${action}，就绪检查通过` : verified ? `容器已${action}，业务未验证` : '容器操作完成，业务未验证',
    description: stopped ? '已确认容器停止。' : ready ? '启动时间已更新，Docker 健康检查已通过；业务功能仍以实际访问为准。' : verified ? '已确认启动时间更新；未配置 Docker 健康检查，未验证应用是否就绪。' : '历史记录仅核对容器状态，未记录启动时间验证或应用就绪检查。',
    health: stopped ? '已核对停止状态' : ready ? 'Docker 健康检查通过' : unverified ? '未配置 Docker 健康检查，业务未验证' : verified ? 'Docker 健康检查尚未确认通过' : '历史记录未验证应用就绪',
  }
}

export function taskStatusHint(task: Task) {
  const messages = task.events.map(event => event.message.trim()).filter(Boolean)
  const last = messages.at(-1)
  if (!last) return '暂无具体原因，请查看任务详情'
  if (task.status === 'cancelled') return last
  if (['failed', 'partial', 'expired', 'rolled_back', 'interrupted'].includes(task.status)) {
    // 优先展示底层错误，保留最后结果，避免自动恢复消息遮住真正的失败原因。
    const errors = messages.filter(message => /error|failed|failure|forbidden|denied|exception|timeout|失败|错误|异常|超时|未完成|中断/i.test(message))
    return [...new Set([...errors.slice(-6), last])].join('\n')
  }
  return last
}

export function taskProgress(task: Task) {
  if (task.kind === 'database') {
    const labels = ['核对连接与脚本', '备份选中表', '执行 SQL', '记录结果']
    const successful = task.status === 'succeeded'
    const phase = task.database?.status
    const completed = successful ? labels.length : phase === 'running' || phase === 'partial' ? 2 : phase === 'backing_up' ? 1 : 0
    const titles: Record<string, string> = { expired: '计划已失效', scheduled: '等待计划时间或数据库空闲', running: phase === 'backing_up' ? '正在核对与备份' : '正在执行 SQL', succeeded: '数据库发布完成', failed: '数据库发布失败', cancelled: '已取消，未执行 SQL', interrupted: '数据库结果待人工核对' }
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: titles[task.status] || task.status }
  }
 if (task.status === 'scheduled') return { labels: ['准备环境', '备份与发布', '验证结果'], completed: 0, successful: false, running: false, percent: 0, title: '等待计划时间' }

  if (task.kind === 'cleanup') {
    const labels = ['复核资源与备份引用', '逐项清理', '记录清理结果']
    const successful = task.status === 'succeeded'
    const completed = successful ? 3 : task.events.some(event => event.message.startsWith('清理完成：')) ? 2 : task.events.some(event => event.message.startsWith('清理范围与备份引用已核对')) ? 1 : 0
    const titles: Record<string, string> = { queued: '等待清理', running: '正在清理选中资源', succeeded: '资源清理完成', failed: '部分资源未清理，请核对日志', interrupted: '清理中断，等待核对' }
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: titles[task.status] || task.status }
  }
  if (task.kind === 'env_install') {
    const labels = ['环境预检', '执行安装或修复', '验证结果']
    const successful = task.status === 'succeeded'
    const has = (prefix: string) => task.events.some(event => event.message.startsWith(prefix))
    let completed = has('环境预检通过：') ? 1 : 0
    if (has('Docker 自检通过：') || has('nginx 安装完成：') || has('openresty 安装完成：') || has('已将用户 ') || has('全部选中环境操作已完成')) completed = 2
    if (successful) completed = 3
    const titles: Record<string, string> = { queued: '等待执行环境配置', running: '正在安装或修复运行环境', succeeded: '运行环境配置完成', failed: '运行环境配置失败', interrupted: '运行环境配置中断，等待核对' }
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: titles[task.status] || task.status }
  }
  if (isBuildRepairTask(task)) {
    const labels = ['核对容器与 JAR', '恢复并保存配方', '复核构建资料']
    const has = (prefix: string) => task.events.some(event => event.message.startsWith(prefix))
    const successful = task.status === 'succeeded'
    // 修复日志只表示对应阶段完成，不能据此覆盖后端的最终任务状态。
    let completed = has('修复范围已核对：') || has('已找到并核对原始配方：') || has('未找到可用的原始文件，开始核对') ? 1 : 0
    if (has('构建资料已备份并保存')) completed = 2
    if (has('修复成功：') || successful) completed = labels.length
    const manuallyClosed = task.status === 'failed' && task.events.some(event => event.message.includes('已确认人工核对远端状态，结束本地记录'))
    const titles: Record<string, string> = { queued: '等待修复构建资料', running: '正在修复构建资料', succeeded: '构建资料修复成功', failed: '构建资料修复失败', interrupted: '构建资料修复结果待核对' }
    if (manuallyClosed) titles.failed = '修复记录已人工结束，结果需核对'
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: titles[task.status] || task.status }
  }
  if (isCreateContainerTask(task)) {
    const labels = ['核对与上传', '构建镜像', '启动与检查']
    const has = (prefix: string) => task.events.some(event => event.message.startsWith(prefix))
    const successful = task.status === 'succeeded'
    let completed = has('JAR 安装包已上传至远端暂存目录') ? 1 : 0
    if (has('镜像构建并校验通过') || has('开始创建并启动容器：')) completed = 2
    if (successful) completed = labels.length
    const titles: Record<string, string> = { queued: '等待创建容器', running: '正在创建容器', succeeded: containerTaskResult(task).title, failed: '创建容器失败', interrupted: '创建结果待核对' }
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: titles[task.status] || task.status }
  }
  if (task.kind === 'container') {
    const unchecked = task.events.some(event => event.message.startsWith('未配置 Docker 健康检查：'))
    const legacy = task.status === 'succeeded' && !task.events.some(event => /^(容器启动已验证|容器停止已验证)/.test(event.message))
    const labels = ['核对容器', '执行操作', task.targetName.startsWith('停止容器：') ? '核对停止状态' : unchecked ? '记录业务未验证' : legacy ? '核对状态（历史记录）' : '检查应用就绪']
    const successful = task.status === 'succeeded'
    let completed = task.events.some(event => event.message.startsWith('容器身份及状态已核对')) ? 1 : 0
    if (task.events.some(event => /^(容器启动已验证|容器停止已验证|容器操作完成)/.test(event.message))) completed = 2
    if (successful) completed = labels.length
    const titles: Record<string, string> = { queued: '等待操作', running: '正在操作容器', succeeded: '容器操作成功', failed: '容器操作失败', interrupted: '容器状态待核对' }
    if (successful) titles.succeeded = containerTaskResult(task).title
    if (task.status === 'running' && task.events.some(event => event.message.startsWith('应用启动中：'))) titles.running = '应用启动中，等待就绪检查'
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: titles[task.status] || task.status }
  }
  if (task.kind === 'script' || task.kind === 'compose') {
    const successful = task.status === 'succeeded'
    const labels = task.kind === 'script' ? ['核对脚本', '执行脚本', '进程结束'] : ['核对并保护旧镜像', '并行构建', '更新所选服务', '状态检查']
    let completed = 0
    for (const { message } of task.events) {
      if (task.kind === 'script' && message.startsWith('执行脚本：')) completed = Math.max(completed, 1)
      if (task.kind === 'compose' && message.startsWith('开始限制并发构建')) completed = Math.max(completed, 1)
      if (task.kind === 'compose' && message === '全部镜像构建完成，仅更新所选服务') completed = Math.max(completed, 2)
    }
    if (successful) completed = labels.length
    return { labels, completed, successful, running: task.status === 'running', percent: completed / labels.length * 100, title: successful ? '执行完成' : task.status === 'expired' ? '计划已失效' : task.status === 'scheduled' ? '等待计划执行' : task.status === 'failed' ? '执行失败，请核对日志' : task.status === 'cancelled' ? '取消发布' : task.status === 'queued' ? '等待执行' : task.status === 'interrupted' ? '执行中断，等待核对' : '正在执行' }
  }
  const restoring = task.kind === 'rollback'
  const labels = restoring
    ? ['核对备份', '恢复旧版', '验证结果']
    : ['准备环境', '传输与校验', '备份旧版', task.kind === 'jar' ? '构建与重启' : '更新网站', '验证结果']
  const successful = task.status === 'succeeded' || task.status === 'restored'
  const running = task.status === 'running'
  let completed = 0
  // 仅使用发布流程自身的完整阶段消息，避免把 Docker 输出中的普通文字当作完成信号。
  for (const { message } of task.events) {
    if (restoring) {
      if (message === '核对备份归属完成，开始恢复旧版本') completed = Math.max(completed, 1)
    } else {
      if (message.startsWith('备份位置：')) completed = Math.max(completed, 1)
      if (message === '开始备份旧版本') completed = Math.max(completed, 2)
      if (['备份完成，切换网站内容；保留原有软链接关系', '旧 JAR、镜像和容器配置已备份，开始构建独立版本镜像'].includes(message)) completed = Math.max(completed, 3)
      if (['检查容器连续运行及已有 Docker 健康状态', '前端 index.html 已校验，文件发布验证完成'].includes(message)) completed = Math.max(completed, 4)
    }
  }
  if (successful) completed = labels.length
  const statusText: Record<string, string> = { scheduled: '等待计划执行', partial: '部分成功，应用已发布，数据库变更未完成', expired: '计划已失效', queued: '等待执行', running: '正在执行', cancelled: '取消发布', succeeded: '发布成功', restored: '恢复完成', failed: '执行失败', rolled_back: '发布未通过，已恢复旧版', interrupted: '执行中断，等待核对' }
  return { labels, completed, successful, running, percent: completed / labels.length * 100, title: statusText[task.status] || task.status }
}
