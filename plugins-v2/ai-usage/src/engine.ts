// 作者：Lethe；创建日期：2026-12-12。
// 2026-12-23：升级支持 Sub2API Antigravity 多窗口（G·5h/G·周/C·5h/C·周）、Claude/Codex 官方只读查询与 HTTP/HTTPS/SOCKS5/SOCKS5H 代理协议。
const host = () => (window as any).opsdeckPlugin

export type ProviderType = 'sub2api' | 'claude-oauth' | 'codex-oauth'
export type ProxyProtocol = 'direct' | 'http' | 'https' | 'socks5' | 'socks5h'
export type PrimaryGroupMode = 'auto' | 'gemini' | '3p'

export interface UsageWindowItem {
  id: string
  group: string
  label: string
  shortLabel: string
  ringLabel: string
  slot: 'five' | 'seven'
  percent: number | null
  resetsAt: string | null
  cost: number | null
  requests: number | null
  tokens: number | null
}

export interface ProxySettings {
  protocol: ProxyProtocol
  host: string
  port: number
  username: string
}

const defaults = () => ({
  enabled: false,
  floatingEnabled: false,
  provider: 'sub2api' as ProviderType,
  baseUrl: '',
  accountId: 0,
  accountName: '',
  primaryGroup: 'auto' as PrimaryGroupMode,
  intervalMinutes: 30,
  alertEnabled: true,
  alertThreshold: 85,
  proxy: {
    protocol: 'direct' as ProxyProtocol,
    host: '',
    port: 7890,
    username: ''
  } as ProxySettings
})

function normalizeProvider(raw: any): ProviderType {
  if (raw === 'claude-oauth' || raw === 'codex-oauth') return raw
  return 'sub2api'
}

function normalizeProxy(raw: any): ProxySettings {
  const protocol: ProxyProtocol = ['http', 'https', 'socks5', 'socks5h'].includes(raw?.protocol)
    ? raw.protocol
    : 'direct'
  const port = Number(raw?.port)
  return {
    protocol,
    host: String(raw?.host || '').trim(),
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 7890,
    username: String(raw?.username || '').trim()
  }
}

function normalizePrimaryGroup(raw: any): PrimaryGroupMode {
  return raw === 'gemini' || raw === '3p' ? raw : 'auto'
}

let initializing: Promise<void> | undefined
function initialize() {
  return initializing ||= (async () => {
    if (await host().storage.get('config')) return
    const legacy = await host().storage.legacy('ai-usage')
    if (!legacy) {
      await host().storage.set('config', defaults())
      return
    }
    if (legacy.encryptedKey) {
      await host().secrets.set('api-key', new TextDecoder().decode(Uint8Array.from(atob(legacy.encryptedKey), c => c.charCodeAt(0))))
    }
    const { encryptedKey, ...config } = legacy
    await host().storage.set('config', { ...defaults(), ...config })
    await host().storage.removeLegacy('ai-usage')
  })().catch((e: Error) => {
    initializing = undefined
    throw e
  })
}

function urlOf(raw: string, allowHttp = true) {
  let u: URL
  try {
    u = new URL(String(raw || '').trim())
  } catch {
    throw Error(allowHttp ? '请输入有效的 HTTP / HTTPS 服务地址' : '请输入有效的 HTTPS 服务地址')
  }
  const okProtocol = allowHttp ? (u.protocol === 'https:' || u.protocol === 'http:') : u.protocol === 'https:'
  if (!okProtocol || u.username || u.password || u.search || u.hash) {
    throw Error(allowHttp ? '服务地址仅支持 HTTP / HTTPS，且不能包含凭据、查询参数或锚点' : '服务地址必须使用 HTTPS，且不能包含凭据、查询参数或锚点')
  }
  return u.href.replace(/\/$/, '')
}

function validateProxy(raw: any): ProxySettings {
  const p = normalizeProxy(raw)
  if (p.protocol === 'direct') return { ...p, host: '', username: '' }
  if (!p.host || /[\s/?#@\\]/.test(p.host)) throw Error('请输入有效的代理主机地址（不含协议头与路径）')
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) throw Error('代理端口必须在 1–65535 之间')
  return p
}

async function applyProxy(proxy: ProxySettings, suppliedPassword?: string) {
  const normalized = validateProxy(proxy)
  if (normalized.protocol === 'direct') {
    if (typeof host().http.configureProxy === 'function') {
      await host().http.configureProxy({ protocol: 'direct' })
    }
    return
  }
  if (typeof host().http.configureProxy !== 'function') {
    throw Error('当前云舵客户端版本不支持代理协议配置，请重启至最新版本后重试')
  }
  const savedPassword = suppliedPassword !== undefined ? suppliedPassword : (await host().secrets.get('proxy-password') || '')
  await host().http.configureProxy({
    protocol: normalized.protocol,
    host: normalized.host,
    port: normalized.port,
    username: normalized.username,
    password: savedPassword
  })
}

async function config() {
  await initialize()
  const raw = await host().storage.get('config') || {}
  return {
    ...defaults(),
    ...raw,
    floatingEnabled: Boolean(raw.floatingEnabled),
    provider: normalizeProvider(raw.provider),
    primaryGroup: normalizePrimaryGroup(raw.primaryGroup),
    proxy: normalizeProxy(raw.proxy)
  }
}

function clampPct(v: any): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10))
}

function toIso(raw: any): string | null {
  if (raw == null || raw === '') return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000
    return new Date(ms).toISOString()
  }
  const text = String(raw).trim()
  if (!text) return null
  const ms = Date.parse(text)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function parseWindow(raw: any) {
  if (!raw || typeof raw !== 'object') return null
  const val = raw.utilization ?? raw.used_percent ?? raw.percent
  const stats = raw.window_stats || {}
  return {
    percent: clampPct(val),
    resetsAt: toIso(raw.resets_at ?? raw.reset_at ?? raw.reset_time),
    cost: stats.cost ?? stats.actual_cost ?? stats.user_cost ?? null,
    requests: stats.requests ?? stats.request_count ?? stats.total_requests ?? null,
    tokens: stats.tokens ?? stats.total_tokens ?? null
  }
}

function shortGroupPrefix(groupKey: string, groupName = ''): string {
  const k = groupKey.toLowerCase()
  const n = groupName.toLowerCase()
  if (k.includes('gemini') || n.includes('gemini')) return 'G'
  if (k === '3p' || k.includes('claude') || n.includes('claude') || n.includes('gpt')) return 'C'
  return groupName ? groupName.slice(0, 1).toUpperCase() : groupKey.slice(0, 1).toUpperCase()
}

function parseSub2ApiUsage(body: any, primaryGroup: PrimaryGroupMode) {
  const windows: UsageWindowItem[] = []
  const fiveRaw = parseWindow(body?.five_hour)
  const sevenRaw = parseWindow(body?.seven_day)
  if (fiveRaw) {
    windows.push({
      id: 'fiveHour',
      group: 'default',
      label: '5 小时配额',
      shortLabel: '5h',
      ringLabel: '5 小时',
      slot: 'five',
      ...fiveRaw
    })
  }
  if (sevenRaw) {
    windows.push({
      id: 'sevenDay',
      group: 'default',
      label: '7 天配额',
      shortLabel: '7d',
      ringLabel: '7 天',
      slot: 'seven',
      ...sevenRaw
    })
  }

  // 解析 Sub2API Antigravity 配额分组（G·5h / G·周 / C·5h / C·周 等）
  if (Array.isArray(body?.antigravity_quota_groups)) {
    for (const grp of body.antigravity_quota_groups) {
      if (!grp || typeof grp !== 'object' || !Array.isArray(grp.windows)) continue
      const gKey = String(grp.key || '').trim() || 'group'
      const gName = String(grp.name || gKey).trim()
      const prefix = shortGroupPrefix(gKey, gName)
      for (const w of grp.windows) {
        if (!w || typeof w !== 'object') continue
        const wt = String(w.window || '').toLowerCase()
        const isFive = wt.includes('5h') || wt.includes('5_hour') || wt.includes('five') || wt.includes('hour')
        const isWeek = wt.includes('week') || wt.includes('7d') || wt.includes('seven') || wt.includes('day')
        const suffix = isFive ? '5h' : isWeek ? '周' : wt || '窗口'
        const label = isFive ? `${gName} · 5h` : isWeek ? `${gName} · 周` : `${gName} · ${wt}`
        windows.push({
          id: `${gKey}:${wt}`,
          group: gKey,
          label,
          shortLabel: `${prefix}·${suffix}`,
          ringLabel: `${prefix}·${suffix}`,
          slot: isWeek ? 'seven' : 'five',
          percent: clampPct(w.utilization ?? w.used_percent),
          resetsAt: toIso(w.resets_at ?? w.reset_time ?? w.reset_at),
          cost: null,
          requests: null,
          tokens: null
        })
      }
    }
  }

  // 若旧版 Sub2API 未返回 antigravity_quota_groups，则从 per-model antigravity_quota 聚合兜底
  if (!windows.length && body?.antigravity_quota && typeof body.antigravity_quota === 'object') {
    const groups = new Map<string, { label: string; shortLabel: string; percent: number | null; resetsAt: string | null }>()
    for (const [modelId, info] of Object.entries<any>(body.antigravity_quota)) {
      if (!info || typeof info !== 'object') continue
      const pct = clampPct(info.utilization ?? info.used_percent)
      const reset = toIso(info.reset_time ?? info.resets_at)
      const lower = modelId.toLowerCase()
      const isGemini = lower.includes('gemini')
      const key = isGemini ? 'gemini' : '3p'
      const cur = groups.get(key)
      if (!cur || (pct != null && (cur.percent == null || pct > cur.percent))) {
        groups.set(key, {
          label: isGemini ? 'Gemini 模型配额' : 'Claude / GPT 模型配额',
          shortLabel: isGemini ? 'G·模型' : 'C·模型',
          percent: pct,
          resetsAt: reset
        })
      }
    }
    let idx = 0
    for (const [key, item] of groups.entries()) {
      windows.push({
        id: `model:${key}`,
        group: key,
        label: item.label,
        shortLabel: item.shortLabel,
        ringLabel: item.shortLabel,
        slot: idx === 0 ? 'five' : 'seven',
        percent: item.percent,
        resetsAt: item.resetsAt,
        cost: null,
        requests: null,
        tokens: null
      })
      idx++
    }
  }

  // 提取额外积分 / 禁止状态 / 摘要统计
  const aiCredits = Array.isArray(body?.ai_credits)
    ? body.ai_credits
        .filter((c: any) => c && typeof c === 'object')
        .map((c: any) => ({ type: String(c.credit_type || 'AI Credits'), amount: Number(c.amount ?? 0) }))
    : []

  const fiveHour = fiveRaw || (windows[0] ? { percent: windows[0].percent, resetsAt: windows[0].resetsAt, cost: windows[0].cost, requests: windows[0].requests, tokens: windows[0].tokens } : null)
  const sevenDay = sevenRaw || (windows[1] ? { percent: windows[1].percent, resetsAt: windows[1].resetsAt, cost: windows[1].cost, requests: windows[1].requests, tokens: windows[1].tokens } : null)
  const primaryPair = pickPrimaryPair(windows, primaryGroup)
  const pickMetric = (sevenVal: any, fiveVal: any): number | null => {
    const nums = [sevenVal, fiveVal]
      .filter(v => v != null && v !== '' && Number.isFinite(Number(v)))
      .map(v => Number(v))
    if (!nums.length) return null
    return Math.max(...nums)
  }
  const totalRequests = pickMetric(sevenRaw?.requests, fiveRaw?.requests)
  const totalCost = pickMetric(sevenRaw?.cost, fiveRaw?.cost)
  const totalTokens = pickMetric(sevenRaw?.tokens, fiveRaw?.tokens)
  const hasSevenStat = [sevenRaw?.requests, sevenRaw?.cost, sevenRaw?.tokens].some(v => v != null && Number.isFinite(Number(v)) && Number(v) > 0)
  const hasFiveStat = [fiveRaw?.requests, fiveRaw?.cost, fiveRaw?.tokens].some(v => v != null && Number.isFinite(Number(v)) && Number(v) > 0)
  const scope = hasSevenStat ? '7天' : hasFiveStat ? '5小时' : (sevenRaw?.requests != null || sevenRaw?.cost != null ? '7天' : fiveRaw?.requests != null || fiveRaw?.cost != null ? '5小时' : '')

  return {
    fiveHour,
    sevenDay,
    windows,
    primaryPair,
    credits: aiCredits,
    plan: body?.is_forbidden ? `已受限${body.forbidden_reason ? ` · ${body.forbidden_reason}` : ''}` : (body?.source === 'active' ? '活跃' : ''),
    summary: { requests: totalRequests, cost: totalCost, tokens: totalTokens, scope }
  }
}

function parseClaudeOAuthUsage(body: any) {
  const windows: UsageWindowItem[] = []
  const items: Array<[string, string, string, string, 'five' | 'seven']> = [
    ['five_hour', '5 小时配额', '5h', '5 小时', 'five'],
    ['seven_day', '7 天总配额', '7d', '7 天', 'seven'],
    ['seven_day_sonnet', 'Sonnet 7天', 'Son·7d', 'Sonnet', 'seven'],
    ['seven_day_opus', 'Opus 7天', 'Opus·7d', 'Opus', 'seven']
  ]
  for (const [key, label, shortLabel, ringLabel, slot] of items) {
    const parsed = parseWindow(body?.[key])
    if (!parsed || (key !== 'five_hour' && key !== 'seven_day' && parsed.percent == null)) continue
    windows.push({ id: key, group: 'claude', label, shortLabel, ringLabel, slot, ...parsed })
  }
  const extra = body?.extra_usage
  const credits = extra?.is_enabled && extra.used_credits != null
    ? [{ type: 'Extra Usage', amount: Number(extra.used_credits) }]
    : []
  return {
    fiveHour: parseWindow(body?.five_hour),
    sevenDay: parseWindow(body?.seven_day),
    windows,
    primaryPair: pickPrimaryPair(windows, 'auto'),
    credits,
    plan: 'Claude 官方',
    summary: { requests: null, cost: null, tokens: null }
  }
}

function parseCodexOAuthUsage(body: any) {
  const windows: UsageWindowItem[] = []
  const rl = body?.rate_limit || {}
  const pushRateWin = (id: string, raw: any, fallbackSlot: 'five' | 'seven') => {
    if (!raw || typeof raw !== 'object') return
    const secs = Number(raw.limit_window_seconds || 0)
    const isWeek = secs > 86400
    const isFive = secs > 0 && secs <= 86400
    const label = isWeek ? '7 天配额' : isFive ? '5 小时配额' : id === 'primary' ? '主窗口配额' : '次窗口配额'
    const shortLabel = isWeek ? '7d' : isFive ? '5h' : id === 'primary' ? '主' : '次'
    const ringLabel = isWeek ? '7 天' : isFive ? '5 小时' : label
    windows.push({
      id,
      group: 'codex',
      label,
      shortLabel,
      ringLabel,
      slot: isWeek ? 'seven' : isFive ? 'five' : fallbackSlot,
      percent: clampPct(raw.used_percent ?? raw.utilization),
      resetsAt: toIso(raw.reset_at ?? raw.resets_at),
      cost: null,
      requests: null,
      tokens: null
    })
  }
  pushRateWin('primary', rl.primary_window, 'five')
  pushRateWin('secondary', rl.secondary_window, 'seven')
  const credits = body?.credits?.balance != null
    ? [{ type: 'Credits', amount: Number(body.credits.balance) }]
    : []
  const fiveItem = windows.find(w => w.slot === 'five') || windows[0] || null
  const sevenItem = windows.find(w => w.slot === 'seven') || windows[1] || null
  return {
    fiveHour: fiveItem ? { percent: fiveItem.percent, resetsAt: fiveItem.resetsAt, cost: null, requests: null, tokens: null } : null,
    sevenDay: sevenItem ? { percent: sevenItem.percent, resetsAt: sevenItem.resetsAt, cost: null, requests: null, tokens: null } : null,
    windows,
    primaryPair: pickPrimaryPair(windows, 'auto'),
    credits,
    plan: body?.plan_type ? `Codex · ${String(body.plan_type).toUpperCase()}` : 'Codex 官方',
    summary: { requests: null, cost: null, tokens: null }
  }
}

export function pickPrimaryPair(windows: UsageWindowItem[], mode: PrimaryGroupMode): [UsageWindowItem | null, UsageWindowItem | null] {
  if (!windows.length) return [null, null]
  if (mode === 'gemini' || mode === '3p') {
    const matched = windows.filter(w => w.group === mode)
    if (matched.length) {
      const a = matched.find(w => w.slot === 'five') || matched[0]
      const b = matched.find(w => w !== a && w.slot === 'seven') || matched.find(w => w !== a) || null
      return [a, b]
    }
  }
  // auto 模式：若有非零占用的分组，优先展示该分组的 5h/周 成对窗口
  const activeGroup = windows.find(w => (w.percent ?? 0) > 0 && w.group !== 'default')?.group
  if (activeGroup) {
    const grp = windows.filter(w => w.group === activeGroup)
    const a = grp.find(w => w.slot === 'five') || grp[0]
    const b = grp.find(w => w !== a && w.slot === 'seven') || grp.find(w => w !== a) || null
    if (a) return [a, b]
  }
  const firstFive = windows.find(w => w.slot === 'five') || windows[0]
  const firstSeven = windows.find(w => w !== firstFive && w.slot === 'seven') || windows.find(w => w !== firstFive) || null
  return [firstFive, firstSeven]
}

function hydrateWindowsFromState(stateData: any, primaryGroup: PrimaryGroupMode): UsageWindowItem[] {
  if (Array.isArray(stateData?.windows) && stateData.windows.length) return stateData.windows
  const list: UsageWindowItem[] = []
  if (stateData?.fiveHour) {
    list.push({ id: 'fiveHour', group: 'default', label: '5 小时配额', shortLabel: '5h', ringLabel: '5 小时', slot: 'five', ...stateData.fiveHour })
  }
  if (stateData?.sevenDay) {
    list.push({ id: 'sevenDay', group: 'default', label: '7 天配额', shortLabel: '7d', ringLabel: '7 天', slot: 'seven', ...stateData.sevenDay })
  }
  // 顺带确保返回顺序一致
  if (primaryGroup && !list.length) return []
  return list
}

let loading = false
let lastAttemptedAt = 0
let lastPublishedKey: string | undefined

async function snapshot() {
  const cfg = await config()
  const state = await host().storage.get('state') || {}
  const windows = hydrateWindowsFromState(state.data, cfg.primaryGroup)
  const primaryPair = pickPrimaryPair(windows, cfg.primaryGroup)
  return {
    ...cfg,
    hasKey: Boolean(await host().secrets.get('api-key')),
    hasProxyPassword: Boolean(await host().secrets.get('proxy-password')),
    data: state.data ? { ...state.data, windows, primaryPair } : null,
    quota: null,
    updatedAt: 0,
    error: '',
    ...state,
    ...(state.data ? { data: { ...state.data, windows, primaryPair } } : {}),
    loading
  }
}

async function requestUrl(url: string, headers: Record<string, string>, proxy: ProxySettings, proxyPwd?: string) {
  await applyProxy(proxy, proxyPwd)
  await host().http.configure(new URL(url).origin)
  const noCacheHeaders = {
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    ...headers
  }
  let response: any
  try {
    response = await host().http.get(url, noCacheHeaders)
  } catch (e) {
    // 兼容尚未升级请求头白名单的旧版客户端：仅在宿主明确拒绝新请求头时回退重试。
    if (String((e as Error)?.message || '').includes('请求头未授权')) {
      response = await host().http.get(url, headers)
    } else {
      throw e
    }
  }
  if (response.status < 200 || response.status >= 300) {
    throw Error(({
      401: '认证凭据无效或已过期，请重新配置',
      403: '无权访问该配额接口（可能缺少请求头或账号受限）',
      404: '账号或配额接口不存在',
      429: '查询过于频繁，请调大刷新周期后重试'
    } as Record<number, string>)[response.status] || `用量服务返回 HTTP ${response.status}`)
  }
  const body = JSON.parse(response.body)
  return body.data ?? body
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
  const windows: UsageWindowItem[] = s.data?.windows?.length
    ? s.data.windows.slice(0, 4)
    : [
        { id: 'fiveHour', group: 'default', label: '5 小时窗口', shortLabel: '5h', ringLabel: '5 小时', slot: 'five', percent: s.data?.fiveHour?.percent ?? null, resetsAt: s.data?.fiveHour?.resetsAt ?? null, cost: null, requests: null, tokens: null },
        { id: 'sevenDay', group: 'default', label: '7 天窗口', shortLabel: '7d', ringLabel: '7 天', slot: 'seven', percent: s.data?.sevenDay?.percent ?? null, resetsAt: s.data?.sevenDay?.resetsAt ?? null, cost: null, requests: null, tokens: null }
      ]
  const metrics = windows.map(w => ({
    label: w.label,
    shortLabel: w.shortLabel,
    percent: w.percent,
    resetsAt: w.resetsAt
  }))
  const sourceName = s.provider === 'claude-oauth' ? 'Claude 官方' : s.provider === 'codex-oauth' ? 'Codex 官方' : 'AI 用量'
  const payload = {
    title: sourceName + (s.accountName ? ' · ' + s.accountName : ''),
    detail: s.error || '点击查看用量详情',
    status: s.loading ? '刷新中' : s.error ? '查询异常' : '',
    metrics
  }
  const key = JSON.stringify(payload)
  if (force || key !== lastPublishedKey) {
    lastPublishedKey = key
    await host().tray.publish(payload)
  }
  return s
}

async function fetchByProvider(cfg: Awaited<ReturnType<typeof config>>, secretKey: string, proxyPwd?: string) {
  if (cfg.provider === 'claude-oauth') {
    const body = await requestUrl(
      'https://api.anthropic.com/api/oauth/usage',
      {
        Authorization: `Bearer ${secretKey}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/1.0.0',
        Accept: 'application/json'
      },
      cfg.proxy,
      proxyPwd
    )
    return parseClaudeOAuthUsage(body)
  }
  if (cfg.provider === 'codex-oauth') {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${secretKey}`,
      originator: 'codex_cli_rs',
      'User-Agent': 'codex_cli_rs/1.0.0',
      Accept: 'application/json'
    }
    if (cfg.accountName && /^[\w-]{6,}$/.test(cfg.accountName.trim())) {
      headers['ChatGPT-Account-Id'] = cfg.accountName.trim()
    } else if (cfg.accountId > 0) {
      headers['ChatGPT-Account-Id'] = String(cfg.accountId)
    }
    const body = await requestUrl('https://chatgpt.com/backend-api/wham/usage', headers, cfg.proxy, proxyPwd)
    return parseCodexOAuthUsage(body)
  }
  const base = urlOf(cfg.baseUrl, true)
  // 绕过 Sub2API 服务端缓存（OpenAI 被动快照 / Antigravity 3 分钟 / Anthropic 10 分钟）与前置反代缓存。
  const body = await requestUrl(
    `${base}/api/v1/admin/accounts/${cfg.accountId}/usage?source=active&force=true&_t=${Date.now()}`,
    { 'x-api-key': secretKey, Accept: 'application/json' },
    cfg.proxy,
    proxyPwd
  )
  return parseSub2ApiUsage(body, cfg.primaryGroup)
}

let refreshing: Promise<any> | undefined
async function refresh() {
  if (refreshing) return refreshing
  refreshing = (async () => {
    const cfg = await config()
    const key = await host().secrets.get('api-key')
    const ready = cfg.enabled && Boolean(key) && (cfg.provider !== 'sub2api' || (Boolean(cfg.baseUrl) && cfg.accountId > 0))
    if (!ready) return publish()
    const previous = await host().storage.get('state') || {}
    loading = true
    lastAttemptedAt = Date.now()
    await publish()
    try {
      const data = await fetchByProvider(cfg, key)
      if (JSON.stringify(await config()) !== JSON.stringify(cfg)) return publish()
      const max = Math.max(0, ...data.windows.map(w => w.percent ?? 0))
      await host().storage.set('state', { data, updatedAt: Date.now(), error: '' })
      if (cfg.alertEnabled && max >= cfg.alertThreshold) {
        const alert = `${cfg.provider}:${cfg.accountId}:${Math.floor(max / 5)}:${data.windows[0]?.resetsAt || ''}`
        if (await host().storage.get('last-alert') !== alert) {
          await host().notifications.show('AI 用量提醒', `${cfg.accountName || 'AI 账号'} 用量已达 ${max.toFixed(1)}%（阈值 ${cfg.alertThreshold}%）`)
          await host().storage.set('last-alert', alert)
        }
      }
      loading = false
      return publish()
    } catch (e) {
      loading = false
      const message = (e as Error).message
      if (previous.error !== message) {
        await host().storage.set('state', { ...previous, error: message, attemptedAt: Date.now() })
      }
      await publish()
      throw e
    }
  })().finally(() => {
    loading = false
    refreshing = undefined
  })
  return refreshing
}

export async function tick() {
  const cfg = await config()
  const state = await host().storage.get('state') || {}
  const last = Math.max(state.updatedAt || 0, state.attemptedAt || 0, lastAttemptedAt)
  if (cfg.enabled && Date.now() - last >= Math.max(1, cfg.intervalMinutes) * 60000) await refresh()
  else await publish()
}

export async function invoke(command: string, v: any = {}): Promise<any> {
  if (['open', 'open-window'].includes(command)) return host().window.open(v.window || 'usage')
  if (['ready', 'snapshot'].includes(command)) return snapshot()
  if (command === 'usage-refresh') return refresh()
  if (command === 'floating-set') {
    const old = await config()
    const nextEnabled = Boolean(v.enabled)
    const cfg = { ...old, floatingEnabled: nextEnabled }
    await host().storage.set('config', cfg)
    if (nextEnabled) {
      try {
        await host().window.open('floating')
      } catch (e) {
        // 打开悬浮窗失败时回滚状态，避免开关与窗口实际状态不一致。
        await host().storage.set('config', old).catch(() => {})
        throw e
      }
    }
    return publish(true)
  }
  if (command === 'usage-test') {
    const old = await config()
    const provider = normalizeProvider(v.provider ?? old.provider)
    const proxy = validateProxy(v.proxy ?? old.proxy)
    const suppliedProxyPwd = typeof v.proxyPassword === 'string' && v.proxyPassword.length > 0 ? v.proxyPassword : undefined
    const secret = v.key?.trim() || (old.provider === provider ? await host().secrets.get('api-key') : '')
    if (!secret) throw Error(provider === 'sub2api' ? '请输入管理员密钥' : '请输入 OAuth Access Token')
    if (provider === 'sub2api') {
      const base = urlOf(v.baseUrl, true)
      const body = await requestUrl(`${base}/api/v1/admin/accounts?page=1&page_size=50&_t=${Date.now()}`, { 'x-api-key': secret, Accept: 'application/json' }, proxy, suppliedProxyPwd)
      const list = Array.isArray(body) ? body : body.items || body.accounts || body.list
      if (!Array.isArray(list)) throw Error('账号列表格式无法识别')
      return {
        provider,
        accounts: list
          .filter(a => Number.isSafeInteger(a.id) && a.id > 0)
          .map(a => ({ id: a.id, name: a.name || '未命名账号', platform: a.platform || '' }))
      }
    }
    const testCfg = {
      ...old,
      provider,
      baseUrl: '',
      accountId: Number(v.accountId) || 0,
      accountName: String(v.accountName || '').trim(),
      proxy
    }
    const data = await fetchByProvider(testCfg, secret, suppliedProxyPwd)
    return {
      provider,
      accounts: [],
      windowCount: data.windows.length,
      plan: data.plan
    }
  }
  if (command === 'usage-save') {
    const old = await config()
    const provider = normalizeProvider(v.provider ?? old.provider)
    const proxy = validateProxy(v.proxy ?? old.proxy)
    const supplied = v.key?.trim()
    const baseUrl = provider === 'sub2api' ? urlOf(v.baseUrl, true) : ''
    if (provider === 'sub2api') {
      if ((old.provider !== provider || old.baseUrl !== baseUrl) && !supplied) {
        throw Error('切换数据源或服务地址时必须重新输入密钥')
      }
      if (!Number.isSafeInteger(Number(v.accountId)) || Number(v.accountId) <= 0) {
        throw Error('请选择有效账号')
      }
    } else if (old.provider !== provider && !supplied) {
      throw Error('切换为官方查询时必须输入 Access Token')
    } else if (!supplied && !(await host().secrets.get('api-key'))) {
      throw Error('请输入 Access Token')
    }
    if (supplied) await host().secrets.set('api-key', supplied)
    if (typeof v.proxyPassword === 'string' && v.proxyPassword.length > 0) {
      await host().secrets.set('proxy-password', v.proxyPassword)
    } else if (proxy.protocol === 'direct' || !proxy.username) {
      await host().secrets.remove('proxy-password')
    }
    await applyProxy(proxy, typeof v.proxyPassword === 'string' && v.proxyPassword.length > 0 ? v.proxyPassword : undefined)
    const cfg = {
      enabled: v.enabled !== false,
      floatingEnabled: v.floatingEnabled !== undefined ? Boolean(v.floatingEnabled) : old.floatingEnabled,
      provider,
      baseUrl,
      accountId: provider === 'sub2api' ? Number(v.accountId) : 0,
      accountName: String(v.accountName || '').trim(),
      primaryGroup: normalizePrimaryGroup(v.primaryGroup),
      intervalMinutes: Math.max(1, Math.min(1440, Number(v.intervalMinutes) || 30)),
      alertEnabled: v.alertEnabled !== false,
      alertThreshold: Math.max(50, Math.min(99, Number(v.alertThreshold) || 85)),
      proxy
    }
    await host().storage.set('config', cfg)
    await host().storage.remove('state')
    await refresh().catch(() => {})
    return publish(true)
  }
  if (command === 'usage-clear') {
    await initialize()
    await host().secrets.remove('api-key')
    await host().secrets.remove('proxy-password')
    if (typeof host().http.configureProxy === 'function') {
      await host().http.configureProxy({ protocol: 'direct' }).catch(() => {})
    }
    await host().storage.set('config', defaults())
    await host().storage.remove('state')
    await host().storage.remove('last-alert')
    return publish(true)
  }
  throw Error('AI 用量插件命令不存在')
}
