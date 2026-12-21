// 作者：Lethe；创建日期：2026-12-12。
export type DesktopDownloadItem = {
  platform: 'windows' | 'mac'; arch: string; label: string; available: boolean
  version?: string; url?: string; size?: number; releaseNotes?: string; downloadUrls?: string[]
}
export type FnosDownloadItem = {
  arch: 'x86' | 'arm'; label: string; available: boolean
  version?: string; url?: string; size?: number; downloadUrls?: string[]
}
export type DownloadCatalog = {
  platforms: DesktopDownloadItem[]
  fnos: FnosDownloadItem[]
}
let pendingCatalog: Promise<DownloadCatalog> | undefined
function safeDownloadURL(url: unknown): url is string {
  return typeof url === 'string'
    && (url.startsWith('/desktop-updates/') || isPublicReleaseURL(url)) && !url.includes('..')
    && !url.includes(String.fromCharCode(92)) && !/[\r\n]/.test(url)
}
// 合并同时发起的目录请求，完成后释放，后续刷新仍读取当前发布目录。
export function loadDownloadCatalog(): Promise<DownloadCatalog> {
  if (pendingCatalog) return pendingCatalog
  pendingCatalog = (async () => {
    const response = await fetch('/api/desktop-downloads', { cache: 'no-store' })
    if (!response.ok) throw new Error('下载目录暂时不可用，请稍后重试')
    const result: { platforms?: unknown; fnos?: unknown } = await response.json()
    const platforms = Array.isArray(result.platforms)
      ? result.platforms.filter((item): item is DesktopDownloadItem =>
          !!item && typeof item === 'object' && ['windows', 'mac'].includes(item.platform)
          && typeof item.arch === 'string' && typeof item.label === 'string'
        ).map(item => ({ ...item, available: item.available === true && safeDownloadURL(item.url) }))
      : []
    const fnos = Array.isArray(result.fnos)
      ? result.fnos.filter((item): item is FnosDownloadItem =>
          !!item && typeof item === 'object' && ['x86', 'arm'].includes(item.arch)
          && typeof item.label === 'string'
        ).map(item => ({ ...item, available: item.available === true && safeDownloadURL(item.url) }))
      : []
    return { platforms, fnos }
  })().finally(() => { pendingCatalog = undefined })
  return pendingCatalog
}
export async function loadDesktopDownloads(): Promise<DesktopDownloadItem[]> {
  return (await loadDownloadCatalog()).platforms
}

// 允许后端生成的 GitHub 附件与 HTTPS 镜像地址，禁止脚本、凭据及任意协议。
function isPublicReleaseURL(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search
      && (url.hostname === 'github.com' || url.pathname.startsWith('/https://github.com/')) && value.includes('/releases/download/')
  } catch { return false }
}
