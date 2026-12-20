// 作者：Lethe；创建日期：2026-12-18。
// 云舵 Rust 桌面端结构化更新日志数据模型、内置版本说明与兼容解析工具。

export type UpdateCategoryKey = 'feature' | 'fix' | 'performance' | 'breaking' | 'upgrade'

export interface DesktopReleaseEntry {
  category: UpdateCategoryKey
  title: string
  description: string
  issue?: string
}

export interface DesktopReleaseNote {
  version: string
  date: string
  summary?: string[]
  items: DesktopReleaseEntry[]
}

export type DesktopUpdateModalMode = 'updated' | 'available' | 'history'

export interface DesktopUpdateModalData {
  mode: DesktopUpdateModalMode
  fromVersion: string
  targetVersion: string
  publishedAt: string
  releaseUrl: string
  size?: number
  ready?: boolean
  installMode?: string
  releases: DesktopReleaseNote[]
}

export const DEFAULT_GITHUB_REPO_URL = 'https://github.com/alove77580/opsdeck'

export const UPDATE_CATEGORIES: Array<{
  key: UpdateCategoryKey
  label: string
  layout: 'cards' | 'list'
}> = [
  { key: 'feature', label: '新功能', layout: 'cards' },
  { key: 'fix', label: '修复', layout: 'cards' },
  { key: 'performance', label: '性能', layout: 'cards' },
  { key: 'breaking', label: '破坏性变更', layout: 'list' },
  { key: 'upgrade', label: '升级提示', layout: 'list' },
]

// 详情视图的分组展示顺序：风险提示优先，其次新功能、性能与修复。
export const DETAIL_CATEGORY_ORDER: UpdateCategoryKey[] = [
  'breaking',
  'upgrade',
  'feature',
  'performance',
  'fix',
]

// 内置近期 Rust 桌面端版本说明，用于更新完成后回看、离线预览与跨版本更新汇总。
export const DESKTOP_RELEASE_HISTORY: DesktopReleaseNote[] = [
  {
    version: '0.2.30', date: '2026-12-18',
    summary: ['安装包与插件统一从 GitHub 分发，默认使用加速线路，保留公司业务连接。'],
    items: [
      { category: 'feature', title: 'GitHub 统一分发与多线路下载', description: '更新与插件源独立于业务服务器；加速下载失败或摘要校验失败后自动切换备用线路。' },
      { category: 'upgrade', title: '公司客户端平滑迁移', description: '保留原有连接、账号与插件数据；旧服务器仍可作为分发兜底。Windows 支持覆盖升级，Mac 下载验签后手动安装。' },
    ],
  },
  {
    version: '0.2.29',
    date: '2026-12-18',
    summary: [
      '云舵 Rust 桌面端稳定版正式发布：全面引入结构化更新内容弹窗、标题栏版本快捷入口，修复托盘检查更新跳转偏移与桌面端外部链接打开问题，并支持从旧版无感静默覆盖升级。',
    ],
    items: [
      {
        category: 'feature',
        title: '全新结构化更新内容弹窗与标题栏快捷入口',
        description: '升级完成重启后自动展示版本对比、分类数量胶囊筛选、多版本折叠与双列特性卡片；标题栏「云舵」右侧新增版本号快捷按钮，随时一键查看更新内容。',
      },
      {
        category: 'fix',
        title: '托盘「检查软件更新」精准跳转与弹窗防遮挡',
        description: '修复右键托盘检查更新因设置页异步撑高误落到「性能」区的问题，并在设置页点击「查看更新内容」时自动关闭设置页置顶展示弹窗。',
      },
      {
        category: 'fix',
        title: '桌面端 GitHub 与外部链接原生浏览器打开',
        description: '修复更新内容弹窗「在 GitHub 上查看」及设置「关于」页外链在客户端内点击无反应的问题，统一直唤系统默认浏览器打开。',
      },
      {
        category: 'upgrade',
        title: '静默覆盖升级完整保留本地配置',
        description: 'Windows 已安装环境自动关闭旧进程并静默覆盖原目录，保留登录状态、插件与个人偏好设置。',
      },
    ],
  },
  {
    version: '0.2.28',
    date: '2026-12-18',
    summary: [
      '本次抢先版补齐了标题栏版本快捷入口，并修复了从设置页打开更新内容弹窗时被遮挡以及桌面端外部链接无法唤起系统浏览器的问题。',
    ],
    items: [
      {
        category: 'feature',
        title: '标题栏版本号快捷入口',
        description: '在标题栏左上角「云舵」右侧新增当前版本胶囊按钮，随时一键打开更新内容弹窗，并避免误触发窗口拖拽或双击最大化。',
      },
      {
        category: 'fix',
        title: '更新内容弹窗不再被设置页遮挡',
        description: '在设置页点击「查看更新内容」时自动保存并关闭设置页，同时提升更新内容弹窗层级，确保始终完整置顶显示。',
      },
      {
        category: 'fix',
        title: '修复 GitHub 与外部链接点击无反应',
        description: '桌面端新增原生系统浏览器外链打开通道，修复更新内容弹窗「在 GitHub 上查看」及设置「关于」页外链无法跳转网页的问题。',
      },
    ],
  },
  {
    version: '0.2.27',
    date: '2026-12-18',
    summary: [
      '本次更新重构了桌面端更新内容弹窗与托盘更新跳转体验：升级完成后自动弹出版本更新概览，可直观对比更新前后版本、按分类查看新功能与修复详情，并支持在设置页随时回看历史更新。',
      '同时修复了右键托盘点击「检查软件更新」因设置页异步加载撑高而错误定位到「性能」分区的问题，确保精准跳转至「更新」区并自动触发检查。',
    ],
    items: [
      {
        category: 'feature',
        title: '全新结构化更新内容弹窗',
        description: '支持版本对比条、分类数量胶囊筛选、多版本折叠手风琴、双列特性卡片与一键展开全部，更新完成后首次启动自动展示，也可在设置页随时查看。',
      },
      {
        category: 'feature',
        title: '发现新版本结构化预览',
        description: '检测到新版本时直接在同款更新内容视图中呈现变更详情、安装包体积与静默覆盖升级进度，无需翻阅纯文本日志。',
      },
      {
        category: 'fix',
        title: '托盘「检查软件更新」精准跳转',
        description: '修复右键托盘点击检查更新后，因插件与性能监控区块异步加载撑高导致滚动落到「性能」页的问题，现在会稳定锚定到「更新」分区并自动发起检测。',
      },
      {
        category: 'fix',
        title: '设置页已打开时的二次定位',
        description: '修复桌面设置窗口已处于打开状态时，从托盘再次点击「检查软件更新」或「插件市场」未能切换对应分区的问题。',
      },
      {
        category: 'performance',
        title: '更新清单结构化字段向下兼容',
        description: 'Ed25519 签名清单新增可选结构化更新日志字段，同时保留纯文本 releaseNotes 自动解析兜底，老版本清单无缝兼容。',
      },
      {
        category: 'upgrade',
        title: '静默覆盖升级保留本地配置',
        description: 'Windows 已安装环境升级仍自动关闭旧进程并静默覆盖原目录，保留登录状态、插件与个人偏好设置，升级完成后自动启动新版。',
      },
    ],
  },
  {
    version: '0.2.26',
    date: '2026-12-15',
    summary: [
      '完善 Rust + Tauri 2 桌面端稳定版 / 抢先版双通道更新机制，并优化右键托盘菜单、插件市场与性能/存储可视化体验。',
    ],
    items: [
      {
        category: 'feature',
        title: '稳定版与抢先版双更新通道',
        description: '支持在设置页自由切换稳定版与抢先版更新通道，切换后自动刷新检测状态并独立校验通道签名清单。',
      },
      {
        category: 'feature',
        title: '独立签名静态 v2 插件中心',
        description: '支持插件市场安装、启停、快捷启动与更新检测，宿主机仅保留通用安全能力边界。',
      },
      {
        category: 'performance',
        title: '后台自动降载与内存回收',
        description: '窗口隐藏到托盘或空闲时支持按策略卸载业务页并回收 WebView 内存，降低常驻资源占用。',
      },
      {
        category: 'fix',
        title: '托盘与任务栏未读状态同步',
        description: '修复后台轮询与前台工作区切换期间偶发的未读角标延迟与重复通知问题。',
      },
    ],
  },
]

function cleanVersion(value?: string): string {
  return (value || '').trim().replace(/^v/i, '')
}

export function compareSemver(a: string, b: string): number {
  const pa = cleanVersion(a).split('.').map(n => Number(n) || 0)
  const pb = cleanVersion(b).split('.').map(n => Number(n) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const da = pa[i] || 0
    const db = pb[i] || 0
    if (da !== db) return da > db ? 1 : -1
  }
  return 0
}

export function formatReleaseDate(raw?: string): string {
  const text = (raw || '').trim()
  if (!text) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) return text
  const y = parsed.getFullYear()
  const m = String(parsed.getMonth() + 1).padStart(2, '0')
  const d = String(parsed.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function normalizeCategory(raw?: string): UpdateCategoryKey {
  const value = (raw || '').trim().toLowerCase()
  if (['feature', 'features', 'feat', 'added', 'new', '新功能', '新增'].includes(value)) return 'feature'
  if (['fix', 'fixes', 'bugfix', 'bug', '修复', '问题修复'].includes(value)) return 'fix'
  if (['performance', 'perf', '性能', '性能优化', '优化'].includes(value)) return 'performance'
  if (['breaking', 'breaking-change', 'breaking_change', '破坏性变更', '不兼容变更'].includes(value)) return 'breaking'
  if (['upgrade', 'upgrade-note', 'upgrade_note', 'notice', '升级提示', '迁移提示'].includes(value)) return 'upgrade'
  return 'feature'
}

function inferCategoryFromText(line: string): { category: UpdateCategoryKey; text: string } {
  const prefixMatch = line.match(/^(?:[-*•]\s*)?[\[【(（]?\s*(新功能|新增|修复|问题修复|性能|性能优化|优化|破坏性变更|不兼容变更|升级提示|迁移提示|feat|fix|perf|breaking|upgrade)\s*[\]】)）:：-]\s*(.+)$/i)
  if (prefixMatch) {
    return {
      category: normalizeCategory(prefixMatch[1]),
      text: prefixMatch[2].trim(),
    }
  }
  const stripped = line.replace(/^[-*•\d.)、\s]+/, '').trim()
  if (/破坏性|不兼容|协议变更/.test(stripped)) return { category: 'breaking', text: stripped }
  if (/升级提示|注意|首次|迁移|覆盖|卸载/.test(stripped)) return { category: 'upgrade', text: stripped }
  if (/修复|解决|修正|避免|防止/.test(stripped)) return { category: 'fix', text: stripped }
  if (/性能|内存|体积|启动更快|缩减|提速|降载/.test(stripped)) return { category: 'performance', text: stripped }
  return { category: 'feature', text: stripped }
}

function splitTitleAndDescription(text: string): { title: string; description: string } {
  const colonMatch = text.match(/^([^：:]{2,26})[：:]\s*(.+)$/)
  if (colonMatch) {
    return { title: colonMatch[1].trim(), description: colonMatch[2].trim() }
  }
  const commaMatch = text.match(/^([^，,。]{3,18})[，,]\s*(.+)$/)
  if (commaMatch) {
    return { title: commaMatch[1].trim(), description: text }
  }
  const shortTitle = text.length > 18 ? `${text.slice(0, 16)}…` : text
  return { title: shortTitle, description: text }
}

export function parsePlainReleaseNotes(notes: string, version: string, date?: string): DesktopReleaseNote | null {
  const lines = (notes || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  if (!lines.length) return null
  const items: DesktopReleaseEntry[] = lines.map(line => {
    const { category, text } = inferCategoryFromText(line)
    const { title, description } = splitTitleAndDescription(text)
    return { category, title, description }
  })
  return {
    version: cleanVersion(version) || '0.0.0',
    date: formatReleaseDate(date) || formatReleaseDate(new Date().toISOString()),
    items,
  }
}

export function normalizeDesktopRelease(raw: any): DesktopReleaseNote | null {
  if (!raw || typeof raw !== 'object') return null
  const version = cleanVersion(String(raw.version || ''))
  if (!version) return null
  const date = formatReleaseDate(String(raw.date || raw.publishedAt || ''))
  const summary = Array.isArray(raw.summary)
    ? raw.summary.map((s: any) => String(s || '').trim()).filter(Boolean)
    : typeof raw.summary === 'string' && raw.summary.trim()
      ? raw.summary.split(/\r?\n\r?\n/).map((s: string) => s.trim()).filter(Boolean)
      : undefined
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items: DesktopReleaseEntry[] = rawItems
    .map((entry: any) => {
      if (!entry || typeof entry !== 'object') return null
      const title = String(entry.title || '').trim()
      const description = String(entry.description || entry.detail || '').trim()
      if (!title && !description) return null
      return {
        category: normalizeCategory(String(entry.category || entry.type || '')),
        title: title || description.slice(0, 18),
        description: description || title,
        issue: entry.issue ? String(entry.issue).trim() : undefined,
      }
    })
    .filter(Boolean) as DesktopReleaseEntry[]
  if (!items.length && !summary?.length) return null
  return { version, date, summary, items }
}

export function buildUpdateModalData(input: {
  mode: DesktopUpdateModalMode
  currentVersion?: string
  fromVersion?: string
  targetVersion?: string
  publishedAt?: string
  notes?: string
  releaseUrl?: string
  releases?: any[]
  size?: number
  ready?: boolean
  installMode?: string
}): DesktopUpdateModalData {
  const targetVersion = cleanVersion(input.targetVersion || input.currentVersion || DESKTOP_RELEASE_HISTORY[0]?.version || '0.2.26')
  const fromVersion = cleanVersion(input.fromVersion || (input.mode === 'available' ? input.currentVersion : ''))

  // 合并远端结构化版本与本地内置版本，相同版本号优先采用远端清单数据。
  const releaseMap = new Map<string, DesktopReleaseNote>()
  for (const local of DESKTOP_RELEASE_HISTORY) {
    releaseMap.set(cleanVersion(local.version), local)
  }

  const remoteStructured = Array.isArray(input.releases)
    ? input.releases.map(normalizeDesktopRelease).filter((item): item is DesktopReleaseNote => Boolean(item))
    : []
  for (const item of remoteStructured) {
    releaseMap.set(cleanVersion(item.version), item)
  }

  // 若目标版本尚未在结构化列表中，则用纯文本 notes 兜底生成。
  if (targetVersion && !releaseMap.has(targetVersion) && input.notes?.trim()) {
    const parsed = parsePlainReleaseNotes(input.notes, targetVersion, input.publishedAt)
    if (parsed) releaseMap.set(targetVersion, parsed)
  }

  // 若仍为空（如无 notes 且未命中内置版本），构造一条基础说明，避免空弹窗。
  if (targetVersion && !releaseMap.has(targetVersion)) {
    releaseMap.set(targetVersion, {
      version: targetVersion,
      date: formatReleaseDate(input.publishedAt) || formatReleaseDate(new Date().toISOString()),
      summary: [`云舵桌面客户端 v${targetVersion} 已发布，包含稳定性与交互体验改进。`],
      items: [
        {
          category: 'upgrade',
          title: '客户端版本已更新',
          description: `当前版本为 v${targetVersion}，可点击左下角链接前往 GitHub 仓库查看完整提交与发布说明。`,
        },
      ],
    })
  }

  let list = [...releaseMap.values()].sort((a, b) => compareSemver(b.version, a.version))

  // 当存在明确的升级区间（fromVersion -> targetVersion）时，聚焦展示该区间内的版本；
  // 历史回看模式则展示全部已收录版本。
  if (input.mode !== 'history' && targetVersion) {
    const ranged = list.filter(rel => {
      const leTarget = compareSemver(rel.version, targetVersion) <= 0
      const gtFrom = !fromVersion || compareSemver(rel.version, fromVersion) > 0
      return leTarget && gtFrom
    })
    if (ranged.length) {
      list = ranged
    } else {
      const exact = releaseMap.get(targetVersion)
      if (exact) list = [exact]
    }
  }

  const publishedAt = formatReleaseDate(input.publishedAt) || list[0]?.date || formatReleaseDate(new Date().toISOString())

  return {
    mode: input.mode,
    fromVersion,
    targetVersion,
    publishedAt,
    releaseUrl: (input.releaseUrl || '').trim() || DEFAULT_GITHUB_REPO_URL,
    size: input.size,
    ready: input.ready,
    installMode: input.installMode,
    releases: list,
  }
}
