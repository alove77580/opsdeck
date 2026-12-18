// 作者：Lethe；创建日期：2026-12-12。
// 用量协议、刷新周期、告警规则及托盘内容由插件维护；宿主只提供通用能力。
const host = () => (window as any).opsdeckPlugin
const defaults = () => ({ enabled: false, baseUrl: '', accountId: 0, accountName: '', intervalMinutes: 30, alertEnabled: true, alertThreshold: 85 })
let initializing: Promise<void> | undefined
function initialize() {
  return initializing ||= (async () => {
    if (await host().storage.get('config')) return
    const legacy = await host().storage.legacy('ai-usage')
    if (!legacy) { await host().storage.set('config', defaults()); return }
    if (legacy.encryptedKey) await host().secrets.set('api-key', new TextDecoder().decode(Uint8Array.from(atob(legacy.encryptedKey), c => c.charCodeAt(0))))
    const { encryptedKey, ...config } = legacy
    await host().storage.set('config', { ...defaults(), ...config })
    await host().storage.removeLegacy('ai-usage')
  })().catch((e: Error) => { initializing = undefined; throw e })
}
function urlOf(raw: string) {
  let u: URL
  try { u = new URL(raw.trim()) } catch { throw Error('请输入有效的 HTTPS 服务地址') }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw Error('服务地址必须使用 HTTPS，且不能包含凭据、查询参数或锚点')
  return u.href.replace(/\/$/, '')
}
async function config() { await initialize(); return { ...defaults(), ...await host().storage.get('config') } }
let loading = false
let lastAttemptedAt = 0
let lastPublishedKey: string | undefined
async function snapshot() {
  const cfg = await config(), state = await host().storage.get('state') || {}
  return { ...cfg, hasKey: Boolean(await host().secrets.get('api-key')), data: null, quota: null, updatedAt: 0, error: '', ...state, loading }
}
async function request(base: string, key: string, route: string) {
  await host().http.configure(new URL(base).origin)
  const response = await host().http.get(base + route, { 'x-api-key': key, accept: 'application/json' })
  if (response.status < 200 || response.status >= 300) throw Error(({ 401: '管理员密钥无效，请重新配置', 403: '密钥没有此操作权限', 404: '账号或接口不存在', 429: '查询过于频繁，请稍后再试' } as any)[response.status] || `用量服务返回 HTTP ${response.status}`)
  const body = JSON.parse(response.body)
  return body.data ?? body
}
export function parseWindow(raw: any) {
  if (!raw || typeof raw !== 'object') return null
  const val = raw.utilization ?? raw.used_percent, stats = raw.window_stats || {}
  return { percent: typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null, resetsAt: raw.resets_at ?? raw.reset_at ?? null, cost: stats.cost ?? stats.actual_cost ?? null, requests: stats.requests ?? stats.request_count ?? stats.total_requests ?? null, tokens: stats.tokens ?? stats.total_tokens ?? null }
}
async function publish(force = false) {
  const s = await snapshot()
  if (!s.enabled) {
    if (force || lastPublishedKey !== 'disabled') {
      lastPublishedKey = 'disabled'
      await host().tray.publish(null)
    }
    return s
  }
  const metrics = [['fiveHour', '5小时窗口', '5h'], ['sevenDay', '7天窗口', '7d']].map(([key, label, shortLabel]) => ({ label, shortLabel, percent: s.data?.[key]?.percent ?? null, resetsAt: s.data?.[key]?.resetsAt ?? null }))
  const payload = { title: 'AI 用量' + (s.accountName ? ' · ' + s.accountName : ''), detail: s.error || '点击查看用量详情', status: s.loading ? '刷新中' : s.error ? '查询异常' : '', metrics }
  const key = JSON.stringify(payload)
  if (force || key !== lastPublishedKey) {
    lastPublishedKey = key
    await host().tray.publish(payload)
  }
  return s
}
let refreshing: Promise<any> | undefined
async function refresh() {
  if (refreshing) return refreshing
  refreshing = (async () => {
    const cfg = await config(), key = await host().secrets.get('api-key')
    if (!cfg.enabled || !cfg.baseUrl || cfg.accountId <= 0 || !key) return publish()
    const previous = await host().storage.get('state') || {}
    // loading 状态仅保存在内存中，避免每次轮询前额外落盘写 state.json。
    loading = true
    lastAttemptedAt = Date.now()
    await publish()
    try {
      const body = await request(cfg.baseUrl, key, `/api/v1/admin/accounts/${cfg.accountId}/usage`)
      // 配置切换期间的旧响应不能覆盖新账号。
      if (JSON.stringify(await config()) !== JSON.stringify(cfg)) return publish()
      const data = { fiveHour: parseWindow(body.five_hour), sevenDay: parseWindow(body.seven_day) }, max = Math.max(data.fiveHour?.percent || 0, data.sevenDay?.percent || 0)
      const changed = JSON.stringify(previous.data || null) !== JSON.stringify(data) || Boolean(previous.error) || !previous.updatedAt
      // 仅当用量数据或错误状态实际变化时才落盘写入 state.json，数据无变化时零写盘。
      if (changed) {
        await host().storage.set('state', { data, updatedAt: Date.now(), error: '' })
      }
      if (cfg.alertEnabled && max >= cfg.alertThreshold) {
        const alert = `${cfg.accountId}:${Math.floor(max / 5)}:${data.fiveHour?.resetsAt || ''}`
        if (await host().storage.get('last-alert') !== alert) { await host().notifications.show('AI 用量提醒', `${cfg.accountName || 'AI 账号'} 用量已达 ${max.toFixed(1)}%（阈值 ${cfg.alertThreshold}%）`); await host().storage.set('last-alert', alert) }
      }
      loading = false
      return publish()
    } catch (e) {
      loading = false
      const message = (e as Error).message
      if (previous.error !== message) {
        await host().storage.set('state', { ...previous, error: message, attemptedAt: Date.now() })
      }
      await publish(); throw e
    }
  })().finally(() => { loading = false; refreshing = undefined })
  return refreshing
}
export async function tick() {
  const cfg = await config(), state = await host().storage.get('state') || {}
  const last = Math.max(state.updatedAt || 0, state.attemptedAt || 0, lastAttemptedAt)
  if (cfg.enabled && Date.now() - last >= Math.max(1, cfg.intervalMinutes) * 60000) await refresh()
  else await publish()
}
export async function invoke(command: string, v: any = {}): Promise<any> {
  if (['open', 'open-window'].includes(command)) return host().window.open(v.window || 'usage')
  if (['ready', 'snapshot'].includes(command)) return snapshot()
  if (command === 'usage-refresh') return refresh()
  if (command === 'usage-test') {
    const cfg = await config(), base = urlOf(v.baseUrl), key = v.key?.trim() || (cfg.baseUrl === base ? await host().secrets.get('api-key') : '')
    if (!key) throw Error('请输入管理员密钥')
    const body = await request(base, key, '/api/v1/admin/accounts?page=1&page_size=50'), list = Array.isArray(body) ? body : body.items || body.accounts || body.list
    if (!Array.isArray(list)) throw Error('账号列表格式无法识别')
    return { accounts: list.filter(a => Number.isSafeInteger(a.id) && a.id > 0).map(a => ({ id: a.id, name: a.name || '未命名账号', platform: a.platform || '' })) }
  }
  if (command === 'usage-save') {
    const old = await config(), baseUrl = urlOf(v.baseUrl), supplied = v.key?.trim()
    if (old.baseUrl !== baseUrl && !supplied) throw Error('切换服务地址时必须重新输入密钥')
    if (!Number.isSafeInteger(Number(v.accountId)) || Number(v.accountId) <= 0) throw Error('请选择有效账号')
    if (supplied) await host().secrets.set('api-key', supplied)
    const cfg = { enabled: v.enabled !== false, baseUrl, accountId: Number(v.accountId), accountName: String(v.accountName || ''), intervalMinutes: Math.max(1, Math.min(1440, Number(v.intervalMinutes) || 30)), alertEnabled: v.alertEnabled !== false, alertThreshold: Math.max(50, Math.min(99, Number(v.alertThreshold) || 85)) }
    await host().storage.set('config', cfg); await host().storage.remove('state'); await refresh().catch(() => {}); return publish()
  }
  if (command === 'usage-clear') { await initialize(); await host().secrets.remove('api-key'); await host().storage.set('config', defaults()); await host().storage.remove('state'); await host().storage.remove('last-alert'); return publish() }
  throw Error('AI 用量插件命令不存在')
}
