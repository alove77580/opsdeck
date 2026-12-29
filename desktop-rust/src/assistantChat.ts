// 作者：Lethe；创建日期：2026-10-28。
import type { AIRecord } from './ai'
export type AssistantConversation = { id: string; actorId: string; title: string; taskId?: string; created: string; updated: string }
export type AssistantRecord = AIRecord & { conversationId?: string; contextNote?: string }
export type AssistantConversationDetail = { conversation: AssistantConversation; records: AssistantRecord[]; preview?: string }
