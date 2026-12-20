// 作者：Lethe；创建日期：2026-10-28。
import type { AgentStep, AgentChange } from './assistantAgent'
import type { AIImage } from './assistantImages'
export type AIModel = { id: string; enabled: boolean }
export type AIProvider = { id: string; name: string; baseUrl: string; hasApiKey?: boolean; apiKey?: string; models: AIModel[] }
export type AIConfiguration = { providers: AIProvider[]; defaultProviderId: string; defaultModelId: string }
export type AIRecord = { agentSteps?: AgentStep[]; agentChanges?: AgentChange[]; agentTaskId?: string; agentStopped?: boolean; memoryIds?: string[]; memoryNote?: string; captureMemory?: boolean; images?: AIImage[]; id: string; actorId: string; actor: string; actorName?: string; taskId?: string; kind: 'question' | 'test' | 'chat'; conversationId?: string; requestId?: string; contextNote?: string; providerId: string; providerName: string; model: string; prompt: string; answer: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted'; error?: string; created: string; finished?: string; inputTokens?: number; outputTokens?: number; totalTokens?: number; elapsedMs?: number; modelElapsedMs?: number }

export const aiStatus: Record<string, string> = { queued: '等待回答', running: '正在执行', succeeded: '已回答', failed: '询问失败', interrupted: '询问中断' }
export function aiPending(record?: AIRecord | null) { return !!record && ['queued', 'running'].includes(record.status) }
export function aiTokens(value?: number) { return value == null ? '未知' : value.toLocaleString('zh-CN') }
// 平均输出速度包含模型响应等待，但排除智能体工具执行时间；旧记录仅在没有工具时使用总耗时。
export function aiTokenRate(record: AIRecord) {
  const elapsed = record.modelElapsedMs ?? (record.agentSteps?.length ? undefined : record.elapsedMs)
  if (record.outputTokens == null || !Number.isFinite(record.outputTokens) || record.outputTokens < 0 || elapsed == null || !Number.isFinite(elapsed) || elapsed <= 0) return '— tok/s'
  return `${(record.outputTokens * 1000 / elapsed).toFixed(1)} tok/s`
}
export function aiTime(value?: string) { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—' }
