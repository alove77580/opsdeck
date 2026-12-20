// 作者：Lethe；创建日期：2026-11-17。
import type { AssistantDisplaySettings } from './assistantAppearance'
import type { CompanionCue } from './taskCompanion'
export type AssistantState = {
  userId: string; petEnabled: boolean; foreground: boolean; chatVisible: boolean; cue?: CompanionCue | null
  settings?: AssistantDisplaySettings; appearance?: string; compact?: boolean
  dock?: 'left' | 'right' | null; performanceMode?: boolean
}
export type AssistantEvent =
  | { type: 'state'; value: AssistantState }
  | { type: 'invoke'; method?: string; args?: unknown[] }
  | { type: 'event'; name?: string; args?: unknown[] }
declare global {
  interface Window {
    opsdeckAssistant?: {
      role: string
      command(action: 'enabled' | 'claim', value?: unknown): Promise<boolean>
      command(action: string, value?: unknown): Promise<unknown>
      onEvent(callback: (event: AssistantEvent) => void): () => void
    }
  }
}
