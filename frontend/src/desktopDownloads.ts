// 作者：Lethe；创建日期：2026-12-12。
export type DesktopDownloadItem = {
  platform: 'windows' | 'mac'; arch: string; label: string; available: boolean
  version?: string; url?: string; size?: number; releaseNotes?: string; downloadUrls?: string[]
}
let pending: Promise<DesktopDownloadItem[]> | undefined
// 合并同时发起的目录请求，完成后释放，后续刷新仍读取当前发布目录。
export function loadDesktopDownloads(): Promise<DesktopDownloadItem[]> {
  if (pending) return pending
  pending = (async () => {
    const response = await fetch('/api/desktop-downloads', { cache: 'no-store' })
    if (!response.ok) throw new Error('下载目录暂时不可用，请稍后重试')
    const result: { platforms?: unknown } = await response.json()
    if (!Array.isArray(result.platforms)) return []
    return result.platforms.filter((item): item is DesktopDownloadItem =>
      !!item && typeof item === 'object' && ['windows', 'mac'].includes(item.platform)
      && typeof item.arch === 'string' && typeof item.label === 'string'
    ).map(item => ({
      ...item, available: item.available === true && typeof item.url === 'string'
        && (item.url.startsWith('/desktop-updates/') || isPublicReleaseURL(item.url)) && !item.url.includes('..')
        && !item.url.includes(String.fromCharCode(92)) && !/[\r\n]/.test(item.url)
    }))
  })().finally(() => { pending = undefined })
  return pending
}

// 允许后端生成的 GitHub 附件与 HTTPS 镜像地址，禁止脚本、凭据及任意协议。
function isPublicReleaseURL(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search
      && (url.hostname === 'github.com' || url.pathname.startsWith('/https://github.com/')) && value.includes('/releases/download/')
  } catch { return false }
}
