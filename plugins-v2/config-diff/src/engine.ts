// 作者：Lethe；创建日期：2026-12-11。
// 对比业务全部随插件发布，宿主只提供按插件隔离的存储。
import { parseDocument } from 'yaml'
type Entry = { type: string; value: string }
type Project = { name: string; [key: string]: unknown }
function parse(text: string): Map<string, Entry> {
  if (text.length > 2 * 1024 * 1024) throw Error('单侧配置不能超过 2 MB')
  const result = new Map<string, Entry>()
  const put = (key: string, value: unknown) => {
    if (result.has(key)) throw Error(`配置路径重复：${key}`)
    result.set(key, { type: value === null ? 'null' : typeof value, value: value === null ? 'null' : String(value) })
  }
  const walk = (value: unknown, prefix = '', depth = 0) => {
    if (depth > 50 || result.size > 30000) throw Error('配置嵌套过深或字段过多')
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${prefix}[${i}]`, depth + 1))
    else if (value !== null && typeof value === 'object') Object.entries(value).forEach(([k, v]) => walk(v, prefix ? `${prefix}.${k}` : k, depth + 1))
    else put(prefix, value)
  }
  const trimmed = text.trim()
  if (!trimmed) return result
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) { walk(JSON.parse(trimmed)); return result }
  const lines = trimmed.split(/\r?\n/).filter(line => line.trim() && !/^\s*[#!]/.test(line))
  if (lines.length && lines.every(line => /^\s*(?:export\s+)?[^=]+\s*=/.test(line))) {
    for (const line of lines) {
      const pos = line.indexOf('='); const key = line.slice(0, pos).trim().replace(/^export\s+/, '')
      const raw = line.slice(pos + 1).trim(); const quoted = /^(['"]).*\1$/.test(raw)
      const value = quoted ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, '')
      const typed = /^(true|false)$/i.test(value) ? value.toLowerCase() === 'true' : /^(null|~)$/.test(value) ? null : /^[-+]?\d+(\.\d+)?$/.test(value) ? Number(value) : value
      put(key, typed)
    }
  } else {
    const doc = parseDocument(trimmed, { uniqueKeys: true })
    if (doc.errors.length) throw Error(`YAML 格式错误：${doc.errors[0].message}`)
    const value = doc.toJS({ maxAliasCount: 50 })
    if (value === null || typeof value !== 'object') throw Error('配置必须包含键值项')
    walk(value)
  }
  return result
}
const mask = (key: string, value: string) => /password|passwd|pwd|secret|token|apikey|api_key|private/i.test(key) && value ? '******（已脱敏）' : value
export function compare(value: any) {
  const left = parse(value.leftText || ''), right = parse(value.rightText || '')
  const accepted = new Set(value.acceptedKeys || [])
  const summary = { total: 0, same: 0, changed: 0, typeChanged: 0, missingLeft: 0, missingRight: 0 }
  const rows = [...new Set([...left.keys(), ...right.keys()])].sort().map(key => {
    const l = left.get(key), r = right.get(key)
    const status = !l ? 'missing-left' : !r ? 'missing-right' : l.type !== r.type ? 'type-changed' : l.value !== r.value ? 'changed' : 'same'
    const counter = { 'missing-left': 'missingLeft', 'missing-right': 'missingRight', 'type-changed': 'typeChanged', changed: 'changed', same: 'same' }[status] as keyof typeof summary
    summary[counter]++; summary.total++
    return { key, status, leftType: l?.type || '', rightType: r?.type || '', leftValue: value.redact ? mask(key, l?.value || '') : l?.value || '', rightValue: value.redact ? mask(key, r?.value || '') : r?.value || '', accepted: accepted.has(key) }
  })
  return { rows, summary }
}
let operation: Promise<any> = Promise.resolve()
async function command(command: string, value: any) {
  if (command === 'compare') return compare(value)
  if (command === 'export') {
    const safe = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]/g, ' ')
    const diff = compare({ ...value, redact: true })
    return { markdown: `# 环境配置对比脱敏报告\n\n| 配置项 | 状态 | ${safe(value.leftLabel)} | ${safe(value.rightLabel)} |\n|---|---|---|---|\n` + diff.rows.filter(r => r.status !== 'same').map(r => `| ${safe(r.key)} | ${r.status} | ${safe(r.leftValue)} | ${safe(r.rightValue)} |`).join('\n') }
  }
  const sdk = (window as any).opsdeckPlugin
  if (!sdk) throw Error('请在支持独立插件的云舵客户端中打开，以保存项目模板')
  let stored = await sdk.storage.get('projects')
  if (stored === null) {
    const legacy = await sdk.storage.legacy('config-diff')
    stored = legacy?.projects || {}
    await sdk.storage.set('projects', stored)
  }
  const projects = new Map<string, Project>(Object.entries(stored || {}))
  if (command === 'save-project') {
    const name = String(value.name || '').trim()
    if (!name || name.length > 100) throw Error('请输入 1–100 字的模板名称')
    projects.set(name, { ...value, name })
  } else if (command === 'delete-project') projects.delete(value.name)
  else if (!['ready', 'list-projects'].includes(command)) throw Error('插件命令不存在')
  if (['save-project', 'delete-project'].includes(command)) await sdk.storage.set('projects', Object.fromEntries(projects))
  return { projects: [...projects.values()] }
}
export function invoke(commandName: string, value: any = {}): Promise<any> {
  const task = operation.then(() => command(commandName, value))
  operation = task.catch(() => {})
  return task
}
