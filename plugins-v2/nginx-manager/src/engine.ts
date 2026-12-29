// 作者：Lethe；创建日期：2026-12-12。
// 本地 Nginx 的解析、配置生成、实例选择、备份、校验与回滚均属于独立插件。
const host = () => (window as any).opsdeckPlugin
const local = () => host().localSystem
export const normPath = (p: string) => String(p || '').replace(/\\/g, '/').replace(/\/+/g, '/')
export function samePath(a: string, b: string, platform?: string) {
  const x = normPath(a), y = normPath(b)
  return (platform ?? paths?.platform) === 'windows' ? x.toLowerCase() === y.toLowerCase() : x === y
}
const join = (...parts: string[]) => normPath(parts.filter(Boolean).join('/'))
const basename = (p: string) => normPath(p).split('/').at(-1) || ''
const parent = (p: string) => normPath(p).replace(/\/[^/]+$/, '')
const read = async (path: string, tailBytes = 0) => (await local().read({ path, tailBytes })).content as string
const exists = async (path: string) => (await local().stat({ path })).exists as boolean
const list = async (path: string): Promise<any[]> => { try { return await local().list({ path }) } catch { return [] } }
const write = async (path: string, content: string) => { await local().mkdir({ path: parent(path) }); await local().write({ path, content }) }
const remove = async (path: string) => { if (await exists(path)) await local().remove({ path }) }
let initializing: Promise<void> | undefined
let paths: any
async function initialize() {
  return initializing ||= (async () => {
    paths = await local().paths()
    if (!await host().storage.get('config')) {
      const legacy = await host().storage.legacy('nginx-manager')
      await host().storage.set('config', legacy || { nginxDir: '' })
    }
    await local().mkdir({ path: join(paths.data, 'backups') })
    if (!await host().storage.get('legacy-backups-imported')) {
      for (const file of await list(join(paths.legacyData, 'backups'))) if (file.file && file.name.endsWith('.bak')) {
        const target = join(paths.data, 'backups', file.name)
        if (!await exists(target)) await write(target, await read(file.path))
      }
      await host().storage.set('legacy-backups-imported', true)
    }
  })().catch((e: Error) => { initializing = undefined; throw e })
}
// 词法扫描保留字符位置，忽略注释及引号中的分隔符，避免修改其他 server 块。
export function tokens(text: string) {
  const out: { value: string; start: number; end: number }[] = []
  let i = 0
  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue }
    if (text[i] === '#') { while (i < text.length && text[i] !== '\n') i++; continue }
    const start = i
    if ('{};'.includes(text[i])) { out.push({ value: text[i++], start, end: i }); continue }
    let value = '', quote = ''
    while (i < text.length) {
      const ch = text[i]
      if (ch === '\\' && i + 1 < text.length) { value += text[i + 1]; i += 2; continue }
      if (quote) { i++; if (ch === quote) quote = ''; else value += ch; continue }
      if (ch === '"' || ch === "'") { quote = ch; i++; continue }
      if (/\s/.test(ch) || '{};#'.includes(ch)) break
      value += ch; i++
    }
    if (i === start) i++
    out.push({ value, start, end: i })
  }
  return out
}
export function blocks(text: string, keyword: string) {
  const ts = tokens(text), out: { start: number; end: number; header: string; body: string; open: number; close: number }[] = []
  for (let i = 0; i < ts.length; i++) if (ts[i].value === keyword && (i === 0 || [';', '{', '}'].includes(ts[i - 1].value))) {
    let open = i + 1
    while (open < ts.length && !['{', ';', '}'].includes(ts[open].value)) open++
    if (ts[open]?.value !== '{') continue
    let depth = 1, close = open + 1
    for (; close < ts.length; close++) { if (ts[close].value === '{') depth++; if (ts[close].value === '}' && --depth === 0) break }
    if (depth) continue
    out.push({ start: ts[i].start, end: ts[close].end, header: text.slice(ts[i].end, ts[open].start).trim(), body: text.slice(ts[open].end, ts[close].start), open: ts[open].end, close: ts[close].start }); i = close
  }
  return out
}
function directives(text: string) {
  const out: Record<string, string[]> = Object.create(null), ts = tokens(text)
  let depth = 0, line: string[] = []
  for (const token of ts) {
    const v = token.value
    if (v === '{') { depth++; line = []; continue }
    if (v === '}') { depth--; line = []; continue }
    if (depth) continue
    if (v === ';') { if (line.length) (out[line[0]] ||= []).push(line.slice(1).join(' ')); line = [] } else line.push(v)
  }
  return out
}
function domainKey(domains: string) {
  return String(domains || '').trim().toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ')
}
function parseServerBlock(b: { start: number; end: number; header: string; body: string; open: number; close: number }, blockIndex: number) {
  const ds = directives(b.body), listen = (ds.listen?.[0] || '80').split(/\s+/), address = listen[0], match = address.match(/^(.*):(\d+)$/)
  const port = Number(match?.[2] || address) || 80, bind = match?.[1] || '0.0.0.0'
  const domains = (ds.server_name?.[0] || 'localhost').trim()
  const tls = listen.includes('ssl') || !!ds.ssl_certificate
  const locBlocks = blocks(b.body, 'location')
  const returnVal = (ds.return?.[0] || '').trim()
  const hasInlineRedirect = /return\s+30[12]\s+https:\/\//.test(b.body)
  const isRedirect = !tls && port === 80 && locBlocks.length === 0 && /^30[12]\s+https:\/\//i.test(returnVal)
  return {
    blockIndex,
    domains,
    bind,
    port,
    tls,
    certificate: ds.ssl_certificate?.[0] || '',
    key: ds.ssl_certificate_key?.[0] || '',
    hasInlineRedirect,
    isRedirect,
    root: ds.root?.[0] || '',
    index: ds.index?.[0] || 'index.html index.htm',
    routes: locBlocks.map(loc => { const d = directives(loc.body); return { path: loc.header || '/', proxyPass: d.proxy_pass?.[0] || '', root: d.root?.[0] || d.alias?.[0] || '', websocket: /[Uu]pgrade/.test(loc.body) } })
  }
}
export function scanSites(content: string, file: string, name: string) {
  const normalizedFile = normPath(file)
  const parsed = blocks(content, 'server').map((b, blockIndex) => parseServerBlock(b, blockIndex))
  const pairedRedirectIndices = new Set<number>()
  const redirectByDomain = new Map<string, number[]>()
  for (const p of parsed) {
    if (!p.isRedirect) continue
    const key = domainKey(p.domains)
    const bucket = redirectByDomain.get(key) || []
    bucket.push(p.blockIndex)
    redirectByDomain.set(key, bucket)
  }
  const sites = parsed.map(p => {
    let redirect = p.hasInlineRedirect
    let redirectBlockIndices: number[] = []
    // 将同文件内与 HTTPS 站点域名匹配的 HTTP 80 跳转块归并为一个可视化站点，避免重复展示与重复生成。
    if (p.tls && p.port !== 80) {
      const matches = redirectByDomain.get(domainKey(p.domains)) || []
      if (matches.length) {
        redirect = true
        redirectBlockIndices = matches
        for (const idx of matches) pairedRedirectIndices.add(idx)
      }
    }
    return {
      id: `${normalizedFile}#${p.blockIndex}`,
      file: normalizedFile,
      fileName: name,
      enabled: !normalizedFile.endsWith('.disabled'),
      managed: name !== 'nginx.conf',
      blockIndex: p.blockIndex,
      redirectBlockIndices,
      domains: p.domains,
      bind: p.bind,
      port: p.port,
      tls: p.tls,
      certificate: p.certificate,
      key: p.key,
      redirect,
      root: p.root,
      index: p.index,
      routes: p.routes
    }
  })
  return sites.filter(s => !pairedRedirectIndices.has(s.blockIndex))
}
const GENERATED_COMMENT = '# 由云舵本地 Nginx 管理器生成'
function expandLeadingGeneratedComment(text: string, start: number) {
  const prefix = text.slice(0, start)
  const matched = prefix.match(/(?:^|\r?\n)([ \t]*# 由云舵本地 Nginx 管理器生成[ \t]*\r?\n[ \t]*)$/)
  if (!matched) return start
  return start - matched[1].length
}
function expandTrailingBlank(text: string, end: number) {
  let cursor = end
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor++
  if (text.slice(cursor, cursor + 2) === '\r\n') cursor += 2
  else if (text[cursor] === '\n') cursor += 1
  return cursor
}
// 替换目标 server 块，并同步清理同文件内配对的 HTTP 80 跳转块与重复生成注释，确保重复保存幂等。
export function replaceSiteBlock(before: string, site: any, rendered: string) {
  const allBlocks = blocks(before, 'server')
  const targetIdx = Number(site.blockIndex || 0)
  const target = allBlocks[targetIdx]
  if (!target) throw Error('原站点块已经改变，请重新加载')
  const oldParsed = parseServerBlock(target, targetIdx)
  const oldDomains = oldParsed.domains
  const oldKey = domainKey(oldDomains)
  const targetKey = domainKey(site.domains)
  const newIsTlsNon80 = Boolean(site.tls) && Number(site.port) !== 80
  const oldIsTlsNon80 = oldParsed.tls && oldParsed.port !== 80
  const removeIndices = new Set<number>()
  if (oldIsTlsNon80 || newIsTlsNon80) {
    const matchKeys = new Set<string>([oldKey])
    if (newIsTlsNon80 && site.redirect) matchKeys.add(targetKey)
    for (let idx = 0; idx < allBlocks.length; idx++) {
      if (idx === targetIdx) continue
      const p = parseServerBlock(allBlocks[idx], idx)
      if (p.isRedirect && matchKeys.has(domainKey(p.domains))) removeIndices.add(idx)
    }
  }
  const edits: { start: number; end: number; text: string }[] = [
    { start: expandLeadingGeneratedComment(before, target.start), end: target.end, text: rendered.trimEnd() }
  ]
  for (const idx of removeIndices) {
    const b = allBlocks[idx]
    edits.push({ start: expandLeadingGeneratedComment(before, b.start), end: expandTrailingBlank(before, b.end), text: '' })
  }
  edits.sort((a, b) => b.start - a.start)
  let after = before
  for (const edit of edits) after = after.slice(0, edit.start) + edit.text + after.slice(edit.end)
  after = after.replace(/(\r?\n[ \t]*){3,}/g, '\n\n')
  if (!after.endsWith('\n')) after += '\n'
  const afterParsed = blocks(after, 'server').map((b, idx) => parseServerBlock(b, idx))
  const exact = afterParsed.find(p => domainKey(p.domains) === targetKey && p.port === Number(site.port) && p.tls === Boolean(site.tls))
  const fallback = afterParsed.filter(p => domainKey(p.domains) === targetKey).at(-1)
  return { after, oldDomains, savedBlockIndex: (exact || fallback)?.blockIndex ?? 0 }
}
function safe(value: any, label: string) { const s = String(value || '').trim(); if (/[;{}#\r\n"'\0]/.test(s)) throw Error(`${label}包含不允许的配置字符`); return s }
export function renderSite(site: any) {
  const domains = safe(site.domains, '域名'), bind = safe(site.bind, '监听地址'), port = Number(site.port)
  if (!domains || !domains.split(/\s+/).every(d => /^[\w.*-]+$/.test(d))) throw Error('请填写有效域名')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('监听端口无效')
  const address = (p: number) => !bind || bind === '0.0.0.0' ? String(p) : `${bind.includes(':') && !bind.startsWith('[') ? '[' + bind + ']' : bind}:${p}`
  const out = [GENERATED_COMMENT]
  if (site.tls && site.redirect && port !== 80) out.push(`server {\n    listen ${address(80)};\n    server_name ${domains};\n    return 301 https://$host$request_uri;\n}\n`)
  out.push(`server {\n    listen ${address(port)}${site.tls ? ' ssl' : ''};\n    server_name ${domains};`)
  if (site.tls) {
    if (!site.certificate || !site.key) throw Error('HTTPS 必须同时提供证书与私钥路径')
    out.push(`    ssl_certificate "${safe(site.certificate, '证书路径').replace(/\\/g, '/')}";`, `    ssl_certificate_key "${safe(site.key, '私钥路径').replace(/\\/g, '/')}";`, '    ssl_protocols TLSv1.2 TLSv1.3;')
  }
  if (site.root) out.push(`    root "${safe(site.root, '静态目录').replace(/\\/g, '/')}";`, `    index ${safe(site.index || 'index.html index.htm', '默认首页')};`)
  for (const r of site.routes?.length ? site.routes : [{ path: '/', root: site.root || 'html' }]) {
    out.push(`    location ${safe(r.path || '/', '路由')} {`)
    if (r.proxyPass) {
      const proxy = safe(r.proxyPass, '代理地址'); if (!/^https?:\/\//.test(proxy)) throw Error('代理地址必须是 HTTP 或 HTTPS')
      out.push(`        proxy_pass ${proxy};`, '        proxy_set_header Host $host;', '        proxy_set_header X-Real-IP $remote_addr;', '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;', '        proxy_set_header X-Forwarded-Proto $scheme;')
      if (r.websocket) out.push('        proxy_http_version 1.1;', '        proxy_set_header Upgrade $http_upgrade;', '        proxy_set_header Connection "upgrade";')
    } else { if (r.root) out.push(`        root "${safe(r.root, '路由目录').replace(/\\/g, '/')}";`); out.push('        try_files $uri $uri/ /index.html;') }
    out.push('    }')
  }
  return out.concat('}', '').join('\n')
}
async function selected() {
  await initialize()
  const cfg = await host().storage.get('config'), candidates = cfg.nginxDir ? [cfg.nginxDir] : paths.platform === 'windows' ? ['C:/nginx', 'D:/nginx', 'E:/nginx', 'C:/tools/nginx', 'D:/tools/nginx'] : ['/usr/local/nginx', '/etc/nginx', '/opt/homebrew/etc/nginx']
  if (!cfg.nginxDir && paths.platform === 'windows') for (const drive of ['C:/', 'D:/', 'E:/']) for (const e of await list(drive)) if (e.directory && /^nginx-/i.test(e.name)) candidates.push(e.path)
  const instances: string[] = []
  for (const dir of [...new Set(candidates)]) if (await exists(join(dir, 'conf/nginx.conf')) || await exists(join(dir, 'nginx.conf'))) instances.push(normPath(dir))
  const dir = instances[0] || normPath(cfg.nginxDir || ''), conf = dir && await exists(join(dir, 'conf/nginx.conf')) ? join(dir, 'conf') : dir
  return { dir, conf, instances }
}
async function processInfo(dir: string, conf: string) {
  if (!dir) return []
  try {
    const ds = directives(await read(join(conf, 'nginx.conf'))), pidFile = ds.pid?.[0] || 'logs/nginx.pid', pid = Number((await read(/^(?:[a-z]:|\/)/i.test(pidFile) ? pidFile : join(dir, pidFile))).trim())
    if (!Number.isSafeInteger(pid) || pid <= 0) return []
    const result = paths.platform === 'windows' ? await local().exec({ executable: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `Get-Process -Id ${pid} -ErrorAction Stop | Select-Object -ExpandProperty Path`] }) : await local().exec({ executable: 'ps', args: ['-p', String(pid), '-o', 'comm='] })
    return result.code === 0 && /nginx/i.test(result.stdout) ? [pid] : []
  } catch { return [] }
}
async function confFiles(conf: string) {
  const out: any[] = []
  if (!conf) return out
  if (await exists(join(conf, 'nginx.conf'))) out.push({ name: 'nginx.conf', path: join(conf, 'nginx.conf'), kind: '主配置' })
  for (const sub of ['', 'conf.d', 'sites-enabled']) for (const item of await list(join(conf, sub))) if (item.file && item.name !== 'nginx.conf' && /\.conf(?:\.disabled)?$/.test(item.name)) out.push({ name: sub ? sub + '/' + item.name : item.name, path: normPath(item.path), kind: item.name.endsWith('.disabled') ? '已停用站点' : '站点配置' })
  return out
}
async function status() {
  const { dir, conf, instances } = await selected(), pids = await processInfo(dir, conf), files = await confFiles(conf), sites: any[] = []
  for (const f of files) { try { sites.push(...scanSites(await read(f.path), f.path, f.name)) } catch { /* 无权限的配置不参与表单扫描。 */ } }
  const backups = (await list(join(paths.data, 'backups'))).filter(e => e.file).map(e => ({ ...e, size: 0 })).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 30)
  return { nginxDir: dir, instances, running: pids.length > 0, pids, confFiles: files, sites, backups }
}
function confined(path: string, conf: string) {
  const normalized = path.replace(/\\/g, '/'), base = conf.replace(/\\/g, '/').replace(/\/$/, '')
  if (!base || !normalized.toLowerCase().startsWith(base.toLowerCase() + '/') || normalized.split('/').some(p => p === '..' || p === '.') || !/\.(?:conf|disabled)$/i.test(path)) throw Error('配置目标必须位于选定实例的配置目录中')
  return normalized
}
// 将 Nginx 常见英文命令行输出与报错翻译为易懂的中文提示，并保留关键路径与行号。
export function localizeNginxOutput(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const translated: string[] = []
  let syntaxOk = false
  let testOk = false
  for (const line of lines) {
    if (/syntax is ok/i.test(line)) {
      syntaxOk = true
      continue
    }
    if (/test is successful/i.test(line)) {
      testOk = true
      continue
    }
    let m: RegExpMatchArray | null
    if ((m = line.match(/invalid PID number\s+"([^"]*)"\s+in\s+"([^"]+)"/i))) {
      translated.push(
        m[1]
          ? `PID 文件内容无效（"${m[1]}"，文件：${m[2]}），请确认 Nginx 是否正常运行`
          : `Nginx 当前未运行（PID 文件为空：${m[2]}），请先点击「启动」`
      )
      continue
    }
    if ((m = line.match(/(?:CreateFile|open)\(\)\s+"([^"]*nginx\.pid[^"]*)"\s+failed/i))) {
      translated.push(`Nginx 当前未运行（未找到 PID 文件：${m[1]}），请先点击「启动」`)
      continue
    }
    if ((m = line.match(/(?:CreateFile|open)\(\)\s+"([^"]+)"\s+failed\s+\(([^)]+)\)/i))) {
      const reason = /cannot find|No such file/i.test(m[2])
        ? '文件不存在'
        : /Access is denied|Permission denied/i.test(m[2])
          ? '权限不足'
          : m[2]
      translated.push(`无法打开文件 "${m[1]}"（${reason}）`)
      continue
    }
    if (/OpenEvent\("Global\\ngx_/i.test(line)) {
      translated.push('无法向正在运行的 Nginx 发送控制信号，实例可能已退出或需要管理员权限')
      continue
    }
    if ((m = line.match(/bind\(\)\s+to\s+([^\s]+)\s+failed/i))) {
      const reason = /10048|Address already in use/i.test(line)
        ? '端口已被其他程序占用'
        : /10013|Permission denied/i.test(line)
          ? '端口无监听权限或被系统保留'
          : '端口绑定失败'
      translated.push(`监听地址 ${m[1]} 失败：${reason}`)
      continue
    }
    if ((m = line.match(/unknown directive\s+"([^"]+)"\s+in\s+(.+)$/i))) {
      translated.push(`存在未知配置指令 "${m[1]}"（位置：${m[2]}）`)
      continue
    }
    if ((m = line.match(/unexpected\s+"([^"]+)"\s+in\s+(.+)$/i))) {
      translated.push(`配置语法异常，出现意外符号 "${m[1]}"（位置：${m[2]}）`)
      continue
    }
    if ((m = line.match(/directive\s+"([^"]+)"\s+is not terminated by ";"\s+in\s+(.+)$/i))) {
      translated.push(`配置指令 "${m[1]}" 缺少结尾分号 ";"（位置：${m[2]}）`)
      continue
    }
    if ((m = line.match(/cannot load certificate key\s+"([^"]+)"/i))) {
      translated.push(`无法加载 HTTPS 私钥文件 "${m[1]}"，请检查路径与文件内容`)
      continue
    }
    if ((m = line.match(/cannot load certificate\s+"([^"]+)"/i))) {
      translated.push(`无法加载 HTTPS 证书文件 "${m[1]}"，请检查路径与文件内容`)
      continue
    }
    if ((m = line.match(/host not found in upstream\s+"([^"]+)"\s+in\s+(.+)$/i))) {
      translated.push(`代理目标主机无法解析 "${m[1]}"（位置：${m[2]}）`)
      continue
    }
    if (/configuration file .+ test failed/i.test(line)) {
      translated.push('Nginx 配置文件校验未通过，请根据上方提示修正后重试')
      continue
    }
    if (/duplicate listen options|conflicting server name/i.test(line)) {
      translated.push(`配置存在端口或域名冲突：${line.replace(/^nginx:\s*\[[^\]]+\]\s*/i, '')}`)
      continue
    }
    translated.push(
      line
        .replace(/^nginx:\s*\[emerg\]\s*/i, 'Nginx 严重错误：')
        .replace(/^nginx:\s*\[alert\]\s*/i, 'Nginx 告警：')
        .replace(/^nginx:\s*\[error\]\s*/i, 'Nginx 错误：')
        .replace(/^nginx:\s*\[warn\]\s*/i, 'Nginx 警告：')
    )
  }
  if (syntaxOk && testOk && !translated.length) {
    return '配置语法校验通过（syntax ok）'
  }
  if (syntaxOk && testOk) {
    translated.push('配置语法校验通过')
  }
  return translated.join('；')
}

async function run(dir: string, conf: string, args: string[]) {
  const executable = paths.platform === 'windows' ? join(dir, 'nginx.exe') : await exists(join(dir, 'sbin/nginx')) ? join(dir, 'sbin/nginx') : 'nginx'
  const res = await local().exec({ executable, cwd: dir, args: ['-p', dir.replace(/\\/g, '/') + '/', '-c', join(conf, 'nginx.conf'), ...args], detach: args.length === 0 })
  const text = localizeNginxOutput((res.stdout + '\n' + res.stderr).trim())
  if (res.code !== 0) throw Error(text || 'Nginx 执行失败')
  return text || '执行成功'
}
async function backup(path: string, content: string) {
  const file = join(paths.data, 'backups', `${Date.now()}-${crypto.randomUUID()}-${basename(path)}.bak`)
  await write(file, content)
  return file
}
async function transaction(dir: string, conf: string, changes: Map<string, string | null>, action = 'save') {
  const previous = new Map<string, string | null>(), running = (await processInfo(dir, conf)).length > 0
  for (const path of changes.keys()) { const old = await exists(path) ? await read(path) : null; previous.set(path, old); if (old !== null) await backup(path, old) }
  try {
    for (const [path, text] of changes) if (text === null) await remove(path); else await write(path, text)
    await run(dir, conf, ['-t'])
    if (action === 'reload' && running) await run(dir, conf, ['-s', 'reload'])
    if (action === 'start' && !running) await run(dir, conf, [])
  } catch (e) {
    const errors: string[] = []
    for (const [path, text] of previous) try { if (text === null) await remove(path); else await write(path, text) } catch { errors.push(path) }
    if (!errors.length && running && action !== 'save') try { await run(dir, conf, ['-t']); await run(dir, conf, ['-s', 'reload']) } catch { errors.push('原配置重载失败') }
    throw Error((e as Error).message + (errors.length ? `；回滚未完成：${errors.join('、')}` : '；已自动回滚'))
  }
}
function ensureInclude(main: string) {
  const http = blocks(main, 'http')[0]
  if (!http) throw Error('主配置中没有 http 块')
  if ((directives(http.body).include || []).some(p => /(?:^|\/)conf\.d\/\*\.conf$/.test(p))) return main
  return main.slice(0, http.close) + '\n    include conf.d/*.conf;\n' + main.slice(http.close)
}
function hostsPath() { return paths.platform === 'windows' ? join(paths.systemRoot || 'C:/Windows', 'System32/drivers/etc/hosts') : '/etc/hosts' }
function validHostsNames(domains: string) {
  return String(domains || '').split(/\s+/).filter(d => d && d !== '_' && d !== 'localhost' && !d.includes('*'))
}
// 从系统 hosts 读取指定站点首个域名的当前生效 IP（首条匹配优先），用于表单反显。
export function lookupHostsIp(content: string, domains: string): string {
  const names = new Set(validHostsNames(domains).map(d => d.toLowerCase()))
  if (!names.size) return ''
  const body = String(content || '').replace(/^\uFEFF/, '')
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trimStart()
    if (!trimmed || trimmed.startsWith('#')) continue
    const hashIdx = line.indexOf('#')
    const rawEntry = (hashIdx >= 0 ? line.slice(0, hashIdx) : line).trim()
    const parts = rawEntry.split(/\s+/)
    if (parts.length < 2) continue
    const entryIp = parts[0]
    if (!/^[\da-fA-F:.]+$/.test(entryIp)) continue
    if (parts.slice(1).some(h => names.has(h.toLowerCase()))) return entryIp
  }
  return ''
}
const HOSTS_MARKER_RE = /#\s*opsdeck-nginx:([^\s#]+)\s*$/i
// 生成原地替换后的 hosts 内容：保留 BOM 与换行风格，替换已有同名行以避免首条旧记录遮蔽，并去除重复项。
export function updateHostsContent(old: string, domains: string, ip: string, deleting = false, oldDomains = ''): { content: string; changed: boolean } {
  const names = [...new Set(validHostsNames(domains))]
  const targetIp = (ip || '127.0.0.1').trim()
  if (!names.every(d => /^[\w.-]+$/.test(d)) || !/^[\da-fA-F:.]+$/.test(targetIp)) throw Error('hosts 域名或 IP 无效')
  const canonicalByLower = new Map(names.map(d => [d.toLowerCase(), d]))
  const targetSet = new Set(canonicalByLower.keys())
  const removedSet = new Set(
    deleting
      ? []
      : validHostsNames(oldDomains).map(d => d.toLowerCase()).filter(d => !targetSet.has(d))
  )
  if (!targetSet.size && !removedSet.size) return { content: old, changed: false }
  const hasBom = old.startsWith('\uFEFF')
  const eol = old.includes('\r\n') ? '\r\n' : '\n'
  const rawBody = hasBom ? old.slice(1) : old
  const lines = rawBody.split(/\r?\n/)
  if (rawBody.endsWith('\n') && lines.length && lines[lines.length - 1] === '') lines.pop()
  const out: string[] = []
  const placed = new Set<string>()
  for (const line of lines) {
    const markerMatch = line.match(HOSTS_MARKER_RE)
    const markerDomain = markerMatch?.[1]?.toLowerCase() || ''
    if (deleting) {
      if (markerDomain && targetSet.has(markerDomain)) continue
      out.push(line)
      continue
    }
    if (markerDomain && removedSet.has(markerDomain)) continue
    const trimmed = line.trimStart()
    if (!trimmed || trimmed.startsWith('#')) {
      out.push(line)
      continue
    }
    const hashIdx = line.indexOf('#')
    const rawEntry = hashIdx >= 0 ? line.slice(0, hashIdx) : line
    const comment = hashIdx >= 0 ? line.slice(hashIdx) : ''
    const parts = rawEntry.trim().split(/\s+/)
    if (parts.length < 2 || !/^[\da-fA-F:.]+$/.test(parts[0])) {
      out.push(line)
      continue
    }
    const entryIp = parts[0]
    const entryHosts = parts.slice(1)
    const matched = entryHosts.filter(h => targetSet.has(h.toLowerCase()))
    if (!matched.length) {
      if (markerDomain && targetSet.has(markerDomain)) continue
      out.push(line)
      continue
    }
    const keptHosts = entryHosts.filter(h => !targetSet.has(h.toLowerCase()))
    const emitted: string[] = []
    for (const h of matched) {
      const lower = h.toLowerCase()
      if (placed.has(lower)) continue
      placed.add(lower)
      const canonical = canonicalByLower.get(lower) || h
      emitted.push(`${targetIp} ${canonical} # opsdeck-nginx:${canonical}`)
    }
    if (keptHosts.length) {
      const keepComment = markerDomain && targetSet.has(markerDomain) ? '' : (comment ? ` ${comment}` : '')
      out.push(`${entryIp} ${keptHosts.join(' ')}${keepComment}`)
    }
    out.push(...emitted)
  }
  if (!deleting) {
    for (const d of names) {
      const lower = d.toLowerCase()
      if (!placed.has(lower)) {
        placed.add(lower)
        out.push(`${targetIp} ${d} # opsdeck-nginx:${d}`)
      }
    }
  }
  const content = (hasBom ? '\uFEFF' : '') + (out.length ? out.join(eol) + eol : '')
  return { content, changed: content !== old }
}
interface HostsSyncResult {
  ok: boolean
  status: 'updated' | 'unchanged' | 'elevated' | 'error' | 'skipped'
  message: string
}
async function syncHosts(domains: string, ip: string, deleting = false, oldDomains = ''): Promise<HostsSyncResult> {
  const path = hostsPath()
  const old = await read(path)
  const next = updateHostsContent(old, domains, ip, deleting, oldDomains)
  if (!next.changed) return { ok: true, status: 'unchanged', message: 'hosts 已是最新，无需写入' }
  const bakPath = await backup(path, old)
  try {
    const res = await local().write({ path, content: next.content, elevate: true })
    if (res?.elevated) return { ok: true, status: 'elevated', message: '已通过管理员授权同步 hosts 并刷新 DNS 缓存' }
    return { ok: true, status: 'updated', message: '已原地同步 hosts' }
  } catch (e) {
    // 写入失败或用户取消 UAC 时清理未生效的备份文件，避免堆积冗余 hosts 备份。
    await remove(bakPath).catch(() => {})
    throw e
  }
}
let mutationQueue = Promise.resolve()
export async function invoke(command: string, v: any = {}): Promise<any> {
  await initialize()
  if (['ready', 'status'].includes(command)) return status()
  if (command === 'probe') { const start = performance.now(); try { const url = new URL(v.url); await host().http.configure(url.origin); const r = await host().http.get(url.href); return { ok: r.status >= 200 && r.status < 300, status: r.status, ms: Math.round(performance.now() - start) } } catch (e) { return { ok: false, status: 0, ms: Math.round(performance.now() - start), error: (e as Error).message } } }
  if (command === 'read-hosts') return { path: hostsPath(), content: await read(hostsPath()) }
  const action = async () => {
    if (command === 'set-dir') { const nginxDir = String(v.nginxDir || '').trim(); if (!nginxDir || !await exists(join(nginxDir, 'nginx.conf')) && !await exists(join(nginxDir, 'conf/nginx.conf'))) throw Error('该目录下未找到 Nginx 主配置'); await host().storage.set('config', { nginxDir }); return status() }
    const { dir, conf } = await selected()
    if (!dir) throw Error('请先选择有效的本机 Nginx 目录')
    if (command === 'read-logs') { const path = join(dir, 'logs/error.log'); return { path, content: await exists(path) ? (await read(path, 256 * 1024)).split('\n').slice(-200).join('\n') : '暂无 error.log 内容' } }
    if (command === 'read-conf') { const path = confined(v.path, conf); return { path, content: await read(path) } }
    if (command === 'control') {
      const arg = ({ reload: ['-s', 'reload'], stop: ['-s', 'quit'], quit: ['-s', 'quit'], 'force-stop': ['-s', 'stop'], test: ['-t'], start: [], restart: [] } as any)[v.action]
      if (!arg) throw Error('不支持的 Nginx 控制动作')
      const running = (await processInfo(dir, conf)).length > 0
      if (['reload', 'stop', 'quit', 'force-stop'].includes(v.action) && !running) {
        throw Error(v.action === 'reload' ? 'Nginx 当前未运行，无法执行平滑重载，请先点击「启动」' : 'Nginx 当前未运行，无需停止')
      }
      if (['reload', 'start', 'restart'].includes(v.action)) await run(dir, conf, ['-t'])
      if (v.action === 'restart') {
        if (running) {
          await run(dir, conf, ['-s', 'quit'])
          for (let i = 0; i < 20 && (await processInfo(dir, conf)).length; i++) await new Promise(r => setTimeout(r, 250))
          if ((await processInfo(dir, conf)).length) throw Error('原实例尚未退出，取消重新启动')
        }
      }
      const output = await run(dir, conf, arg); return { ...await status(), output }
    }
    const changes = new Map<string, string | null>()
    let savedPath = '', savedBlockIndex = 0, savedDomains = '', savedPort = 0, oldDomains = '', note = '配置已备份、校验并保存', applyAction = 'save'
    if (command === 'save-site') {
      const site = v.site
      if (site.file && (!site.managed || basename(site.file).toLowerCase() === 'nginx.conf')) {
        throw Error('主配置 nginx.conf 中的站点不支持从可视化表单直接保存，请前往「配置源码」修改，或点击「复制站点」另存为独立配置')
      }
      const rendered = renderSite(site), slug = site.domains.split(/\s+/)[0].replace(/[^a-zA-Z0-9.-]/g, '_')
      savedPath = site.file && site.managed ? confined(site.file, conf) : join(conf, 'conf.d', slug + '.conf')
      savedDomains = String(site.domains || '').trim()
      savedPort = Number(site.port)
      const before = await exists(savedPath) ? await read(savedPath) : ''
      // 多个 server 共用一个文件时，替换目标块并合并/清理配对的 HTTP 80 跳转块，保留同文件的其他站点与注释。
      let after = rendered
      if (site.file && site.managed) {
        const replaced = replaceSiteBlock(before, site, rendered)
        after = replaced.after
        oldDomains = replaced.oldDomains
        savedBlockIndex = replaced.savedBlockIndex
      } else {
        if (await exists(savedPath)) throw Error('同名配置已存在，请选择已有站点或更换域名')
        const created = blocks(after, 'server').map((b, idx) => parseServerBlock(b, idx))
        savedBlockIndex = (created.find(p => domainKey(p.domains) === domainKey(savedDomains) && p.port === savedPort && p.tls === Boolean(site.tls)) || created.at(-1))?.blockIndex ?? 0
      }
      if (v.previewOnly) return { preview: true, path: savedPath, before, after }
      changes.set(savedPath, after)
      const mainPath = join(conf, 'nginx.conf'), main = await read(mainPath), next = ensureInclude(main)
      if (next !== main) changes.set(mainPath, next)
      applyAction = ['reload', 'start', 'save'].includes(v.applyAction) ? v.applyAction : 'reload'
    } else if (command === 'save-conf') changes.set(confined(v.path, conf), String(v.content ?? ''))
    else if (command === 'restore-backup') {
      const backupPath = String(v.backupPath), target = confined(v.targetPath, conf), backupRoot = join(paths.data, 'backups') + '/'
      const normBackup = normPath(backupPath)
      const insideBackup = paths.platform === 'windows' ? normBackup.toLowerCase().startsWith(backupRoot.toLowerCase()) : normBackup.startsWith(backupRoot)
      if (!insideBackup || basename(backupPath).includes('..') || !backupPath.endsWith('.bak')) throw Error('备份文件不在插件备份目录中')
      changes.set(target, await read(backupPath)); applyAction = 'reload'; note = '历史备份已校验并恢复'
    } else if (['toggle-site', 'delete-site'].includes(command)) {
      const file = confined(v.file, conf)
      if (basename(file) === 'nginx.conf') throw Error('主配置不能停用或删除')
      if (!await exists(file)) throw Error('站点配置文件不存在')
      if (command === 'toggle-site') { const next = file.endsWith('.disabled') ? file.slice(0, -9) : file + '.disabled'; if (await exists(next)) throw Error('目标配置文件已存在'); changes.set(next, await read(file)); note = '站点启用状态已切换' } else note = '站点已备份后删除'
      changes.set(file, null); applyAction = 'reload'
    } else throw Error('Nginx 插件命令不存在')
    await transaction(dir, conf, changes, applyAction)
    let hostsResult: HostsSyncResult | undefined
    if ((command === 'save-site' && v.syncHosts) || (command === 'delete-site' && v.domains)) {
      try {
        hostsResult = await syncHosts(v.site?.domains || v.domains, v.hostsIp || '127.0.0.1', command === 'delete-site', oldDomains)
        if (hostsResult.status !== 'skipped') note += ' · ' + hostsResult.message
      } catch (e) {
        hostsResult = { ok: false, status: 'error', message: (e as Error).message || 'hosts 同步失败' }
      }
    }
    return { ...await status(), output: note, savedPath, savedBlockIndex, savedDomains, savedPort, hostsResult }
  }
  const result = mutationQueue.then(action, action); mutationQueue = result.then(() => {}, () => {}); return result
}
