// 作者：Lethe；创建日期：2026-10-29。
import { reactive } from 'vue'

export interface AssistantAppearanceItem {
  id: string
  name: string
  note: string
  color: string
  url?: string
  image?: string
  group?: string
  waveImage?: string
  subtle?: boolean
}

// 回答列表复用当前形象的画布快照，避免每轮消息都创建独立的图形上下文。
export const assistantPortraits = reactive<Record<string, string>>({})

// 仓库仅内置原创「小柚」形象；
// 外部 Live2D 运行时与模型不随仓分发，如需使用可通过 AUTOSHIP_LIVE2D_DIR 自行挂载。
export const assistantAppearances = reactive<AssistantAppearanceItem[]>([
  { id: 'default', name: '小柚', note: '熟悉的陪伴 · 默认形象', color: '#e4eedf', group: '内置' },
])
assistantAppearances.forEach(item => { if (item.image) assistantPortraits[item.id] = item.image })

let mountedLoadPromise: Promise<void> | undefined

function isValidMountedModel(item: unknown): item is AssistantAppearanceItem {
  if (!item || typeof item !== 'object') return false
  const record = item as Partial<AssistantAppearanceItem>
  return typeof record.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(record.id)
    && typeof record.name === 'string' && record.name.trim().length > 0
    && typeof record.url === 'string' && record.url.startsWith('/live2d/') && !record.url.includes('..')
}

// 按需读取本地挂载目录（AUTOSHIP_LIVE2D_DIR）中的 models.json 清单；未挂载时后端返回空数组。
export function loadMountedLive2DModels(): Promise<void> {
  if (!mountedLoadPromise) {
    mountedLoadPromise = (async () => {
      try {
        const response = await fetch('/live2d/models.json', { cache: 'no-store' })
        if (!response.ok) return
        const payload = await response.json()
        if (!Array.isArray(payload)) return
        for (const item of payload) {
          if (!isValidMountedModel(item)) continue
          if (assistantAppearances.some(existing => existing.id === item.id)) continue
          assistantAppearances.push({
            id: item.id,
            name: item.name.trim(),
            note: typeof item.note === 'string' && item.note.trim() ? item.note.trim() : '外部挂载 Live2D 形象',
            color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : '#edf1fa',
            url: item.url,
            group: typeof item.group === 'string' && item.group.trim() ? item.group.trim() : '挂载',
          })
        }
      } catch {
        // 未挂载外部 Live2D 目录或网络暂不可用时保持内置形象可用。
      }
    })()
  }
  return mountedLoadPromise
}

export type AssistantDisplaySettings = { assistantHideSeconds: number; assistantSize: number; assistantOpacity: number }
export const defaultAssistantSettings: AssistantDisplaySettings = { assistantHideSeconds: 5, assistantSize: 100, assistantOpacity: 100 }
export type AssistantPreference = { showAssistant: boolean; assistantAppearance?: string } & Partial<AssistantDisplaySettings>
export function displaySettings(value: Partial<AssistantDisplaySettings>): AssistantDisplaySettings {
  return { assistantHideSeconds: value.assistantHideSeconds ?? 5, assistantSize: value.assistantSize || 100, assistantOpacity: value.assistantOpacity || 100 }
}
