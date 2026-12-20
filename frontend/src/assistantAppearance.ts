// 作者：Lethe；创建日期：2026-10-29。
import { reactive } from 'vue'
import additionalModels from './assistantModels.json'

// 回答列表复用当前形象的画布快照，避免每轮消息都创建独立的图形上下文。
export const assistantPortraits = reactive<Record<string, string>>({})

export const assistantAppearances: { id: string; name: string; note: string; color: string; url?: string; image?: string; group?: string; waveImage?: string; subtle?: boolean }[] = [
  { id: 'default', name: '小柚', note: '熟悉的陪伴 · 默认形象', color: '#e4eedf' },
  { id: 'shizuku', name: 'Shizuku', note: '蓝发少女 · 温柔日常', color: '#e1edf5' },
  { id: 'haru', name: 'Haru', note: '元气少女 · 轻快陪伴', color: '#f6e5df' },
  { id: 'haruto', name: 'Haruto', note: '清爽少年 · 简约日常', color: '#e1e9f0' },
  { id: 'hibiki', name: 'Hibiki', note: '活力少女 · 明亮心情', color: '#f7ebda' },
  { id: 'koharu', name: 'Koharu', note: '柔和少女 · 春日气息', color: '#f4e3eb' },
  { id: 'izumi', name: 'Izumi', note: '优雅少女 · 安静相伴', color: '#e9e4f2' },
  { id: 'hijiki', name: 'Hijiki', note: '黑猫伙伴 · 安静守候', color: '#e6e7eb' },
  { id: 'tororo', name: 'Tororo', note: '白猫伙伴 · 软萌陪伴', color: '#f2ede0' },
  { id: 'wanko', name: 'Wanko', note: '小狗伙伴 · 快乐搭档', color: '#f0e4d6' },
  { id: 'z16', name: 'Z16', note: '舰装少女 · 冒险伙伴', color: '#deeaf0' },
]
assistantAppearances.forEach(item => {
  if (item.id !== 'default') { item.url = `/live2d/${item.id}/${item.id}.model.json`; item.group = '经典' }
})
assistantAppearances.splice(1, 0, ...additionalModels)
assistantAppearances.splice(1, 0, { id: 'seaside-breeze', name: '海风', note: '草帽长发 · 轻动态形象', color: '#e9f1fa', image: '/assistant/seaside-breeze.png', group: '定制' })
assistantAppearances.splice(1, 0,
  { id: 'whale-chibi', name: '鲸鱼娘 · Q版', note: '蓝发鲸尾 · 软萌陪伴', color: '#e2ebfa', image: '/assistant/whale/chibi.webp', waveImage: '/assistant/whale/chibi-wave.webp', subtle: true, group: '鲸鱼娘' },
  { id: 'whale-mature', name: '鲸鱼娘 · 成熟版', note: '优雅长发 · 从容相伴', color: '#dfe6f4', image: '/assistant/whale/mature.webp', waveImage: '/assistant/whale/mature-wave.webp', subtle: true, group: '鲸鱼娘' },
)
assistantAppearances.forEach(item => { if (item.image) assistantPortraits[item.id] = item.image })
export type AssistantDisplaySettings = { assistantHideSeconds: number; assistantSize: number; assistantOpacity: number }
export const defaultAssistantSettings: AssistantDisplaySettings = { assistantHideSeconds: 5, assistantSize: 100, assistantOpacity: 100 }
export type AssistantPreference = { showAssistant: boolean; assistantAppearance?: string } & Partial<AssistantDisplaySettings>
export function displaySettings(value: Partial<AssistantDisplaySettings>): AssistantDisplaySettings {
  return { assistantHideSeconds: value.assistantHideSeconds ?? 5, assistantSize: value.assistantSize || 100, assistantOpacity: value.assistantOpacity || 100 }
}
