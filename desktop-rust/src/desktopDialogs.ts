// 作者：Lethe；创建日期：2026-12-11。
import { shallowRef } from 'vue'

export type DesktopDialog = { title: string; message: string; input?: string; resolve: (value: string | boolean | null) => void }
export const desktopDialog = shallowRef<DesktopDialog>()
const queue: DesktopDialog[] = []
function request(message: string, input?: string): Promise<string | boolean | null> {
  return new Promise(resolve => {
    queue.push({ title: input === undefined ? '请确认此操作' : '填写操作说明', message, input, resolve })
    if (!desktopDialog.value) desktopDialog.value = queue.shift()
  })
}
export async function desktopConfirm(message: string) { return await request(message) === true }
export async function desktopPrompt(message: string, initial = '') { const value = await request(message, initial); return typeof value === 'string' ? value : null }
export function answerDesktopDialog(value: string | boolean | null) {
  const current = desktopDialog.value
  desktopDialog.value = queue.shift()
  current?.resolve(value)
}
