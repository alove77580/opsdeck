// 作者：Lethe；创建日期：2026-10-29。
export const memoryCategories = ['个人偏好', '项目约定', '环境知识', '故障经验', '其他'] as const
export const memoryColors: Record<string, string> = { 个人偏好: '#e8b779', 项目约定: '#8aaff2', 环境知识: '#79cbb7', 故障经验: '#c6a2e8', 其他: '#a5bbc7' }
export type AIMemory = { id: string; actorId: string; content: string; category: string; project: string; status: 'candidate' | 'confirmed'; enabled: boolean; sourceRecordId?: string; sourceQuote?: string; relatedIds: string[]; created: string; updated: string; version: number; useCount: number; lastUsedAt?: string }
export type MemorySettings = { capture: boolean; recall: boolean }
export type MemoryResult = { memories: AIMemory[]; settings: MemorySettings }
export type MemoryRequest = { sourceId?: string; focusId?: string; nonce: number }
