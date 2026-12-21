// 作者：Lethe；创建日期：2026-12-18。
// 云舵 Rust 桌面端结构化更新日志数据模型、内置版本说明与兼容解析工具。

import releaseHistory from './desktop-releases.json'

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
export const DESKTOP_RELEASE_HISTORY: DesktopReleaseNote[] = releaseHistory
  .map(normalizeDesktopRelease)
  .filter((release): release is DesktopReleaseNote => Boolean(release))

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
