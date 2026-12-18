// 作者：Lethe；创建日期：2026-10-28。
import { shallowRef } from 'vue'
import { post } from './api'

export type JarReuseItem = { target: string; expectedContainerId: string; artifactId: string }
export type JarReuseMatch = { target: string; artifactId: string; taskId: string; name: string; size: number; sha256: string; created: string; backupPath: string }
export const jarReusePrompt = shallowRef<{ serverId: string; matches: JarReuseMatch[] }>()
let resolveChoice: ((value: Record<string, string> | null) => void) | undefined
let generation = 0
let checking = false

export function answerJarReuse(value: Record<string, string> | null) {
  const resolve = resolveChoice
  resolveChoice = undefined
  jarReusePrompt.value = undefined
  resolve?.(value)
}

export function cancelJarReuse(serverId?: string) {
  if (serverId && jarReusePrompt.value && jarReusePrompt.value.serverId !== serverId) return
  generation++
  checking = false
  answerJarReuse(null)
}

// 返回空对象表示明确选择覆盖传输，null 表示取消；只有远端实际匹配后才弹窗。
export async function chooseJarReuse(serverId: string, items: JarReuseItem[]): Promise<Record<string, string> | null> {
  if (checking || resolveChoice) throw new Error('请先完成当前远端包检查及复用选择')
  checking = true
  const token = ++generation
  try {
    // 批量发布条目还包含上传目录等配置，复用检查只提交接口允许的三个字段。
    const checks = items.map(({ target, expectedContainerId, artifactId }) => ({ target, expectedContainerId, artifactId }))
    const result = await post<{ matches: JarReuseMatch[] }>(`/api/servers/${encodeURIComponent(serverId)}/jar-reuse-check`, { items: checks })
    if (token !== generation) return null
    if (!result.matches.length) return {}
    jarReusePrompt.value = { serverId, matches: result.matches }
    return await new Promise(resolve => { resolveChoice = resolve })
  } finally { if (token === generation) checking = false }
}
