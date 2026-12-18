// 作者：Lethe；创建日期：2026-12-12。
// 日志缓冲、脱敏、堆栈、追踪及聚类完全随独立插件发布。
interface Row { id: number; sourceId: string; service: string; level: string; trace: string; text: string; time: number; group: string }
let rows: Row[] = [], seq = 0, dropped = 0
const limit = 12000, maxLine = 16384
export function redact(text: string) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/((?:password|passwd|secret|token|api_key)\s*[=:]\s*["']?|Authorization:\s*Bearer\s+)[^\s,;&"'}]+/gi, '$1[已隐藏]').slice(0, maxLine)
}
function levelOf(text: string) {
  const s = text.toUpperCase()
  return /FATAL|CRITICAL/.test(s) ? 'FATAL' : /ERROR|EXCEPTION/.test(s) ? 'ERROR' : /WARN/.test(s) ? 'WARN' : /INFO/.test(s) ? 'INFO' : /DEBUG/.test(s) ? 'DEBUG' : /TRACE/.test(s) ? 'TRACE' : 'OTHER'
}
async function fingerprint(level: string, text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${level}:${text.slice(0, 180).replace(/\d/g, '#')}`))
  return [...new Uint8Array(bytes).slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join('')
}
function matched(v: any) {
  const query = String(v.query || '').trim().toLowerCase(), trace = String(v.trace || '').trim().toLowerCase()
  return rows.filter(r => (!v.level || v.level === r.level) && (!v.source || v.source === r.sourceId) && (!v.group || v.group === r.group) && (!trace || r.trace.toLowerCase().includes(trace) || r.text.toLowerCase().includes(trace)) && (!query || r.text.toLowerCase().includes(query) || r.service.toLowerCase().includes(query)))
}
function query(v: any) {
  const all = matched(v), groups = new Map<string, any>()
  let errors = 0
  for (const row of all) if (['ERROR', 'FATAL'].includes(row.level)) {
    errors++
    const g = groups.get(row.group) || { id: row.group, title: row.text.split('\n')[0].slice(0, 200), count: 0, services: [], last: 0 }
    g.count++; if (!g.services.includes(row.service)) g.services.push(row.service); g.last = Math.max(g.last, row.time); groups.set(row.group, g)
  }
  const pages = Math.max(1, Math.ceil(all.length / 150)), page = v.tail !== false ? pages : Math.max(1, Math.min(pages, Number(v.page) || 1))
  return { rows: all.slice((page - 1) * 150, page * 150), total: all.length, pages, page, errors, groups: [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 50), retained: rows.length, dropped }
}
let ingestQueue = Promise.resolve()
export async function invoke(command: string, v: any = {}): Promise<any> {
  if (command === 'ingest') {
    // 串行化文件与轮询导入，保证合并堆栈时不会交叉污染来源。
    const ingest = async () => {
      const sourceId = String(v.sourceId || 'local'), service = String(v.service || '本地日志'), time = Date.now()
      for (const line of String(v.text || '').split(/\r?\n/)) {
        if (!line.trim()) continue
        const text = redact(line), level = levelOf(text), last = rows.at(-1)
        if (level === 'OTHER' && /^(?:\t|  |\s*(?:at |Caused by:|Suppressed:|\.\.\. ))/.test(text) && last?.sourceId === sourceId && last.text.length + text.length < maxLine) { last.text += '\n' + text; continue }
        rows.push({ id: ++seq, sourceId, service, time, text, level, trace: text.match(/trace_?id\s*[=:]\s*["']?([\w.-]{4,64})/i)?.[1] || '', group: await fingerprint(level, text) })
        if (rows.length > limit) { const n = rows.length - limit; rows.splice(0, n); dropped += n }
      }
    }
    ingestQueue = ingestQueue.then(ingest, ingest); await ingestQueue
    return query({ tail: true })
  }
  await ingestQueue
  if (command === 'clear') { rows = []; dropped = 0; return query({}) }
  if (command === 'export') return { text: matched(v).map(r => `[${r.service}][${r.level}] ${r.text}`).join('\n') }
  if (['ready', 'query'].includes(command)) return query(v)
  throw Error('日志插件命令不存在')
}
