// 作者：Lethe；创建日期：2026-12-11。
export const PROJECT_GITHUB_URL = 'https://github.com/alove77580/opsdeck'
export const defaultDesktopPreferences = {
  openAtLogin: false, startHidden: false, closeAction: 'tray', globalShortcut: 'CommandOrControl+Alt+O',
  notifications: true, sound: true, soundName: 'system', trayBlink: true, taskbarFlash: true, showUnreadCount: true,
  quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', zoomFactor: 1,
  unloadWhenIdle: true, unloadAfterMinutes: 10, suspendInBackground: true, auroraGlow: true, desktopPet: true,
  activeThemePack: '', activePalettePack: '', activePaletteId: '', activeSeasonalPack: '',
  seasonalMode: 'auto', seasonalThemeId: '', seasonalPromptEnabled: true, seasonalDecorations: true, seasonalFullTheme: true, seasonalSnowfall: true,
  seasonalAcceptedSeason: '', seasonalDismissedSeason: '', seasonalLastVersion: '',
  updateChannel: 'stable', autoCheckUpdates: true, autoDownloadUpdates: true, autoCleanUpdates: true, dataDirectory: '', logDirectory: '', updatesDirectory: '',
}
export type DesktopPreferences = typeof defaultDesktopPreferences
export interface DesktopWorkspace {
  id: string
  type: 'personal' | 'org'
  name: string
  role: string
  memberCount: number
  serverCount: number
}
export interface OfficialDesktopSession {
  authenticated: boolean
  user?: { id: string; name?: string; username?: string }
  expiresAt?: string
  activeWorkspaceId?: string
  workspaces: DesktopWorkspace[]
  authorizationUrl?: string
  callback?: { code: string; state: string }
}
export const officialDesktopAuth = {
  session: () => desktopRequest<OfficialDesktopSession>('auth/session'),
  begin: () => desktopRequest<{ authorizationUrl: string }>('auth/begin', {}),
  exchange: (code: string, state?: string) => desktopRequest<OfficialDesktopSession>('auth/exchange', { code, state }),
  refresh: () => desktopRequest<OfficialDesktopSession>('auth/refresh', {}),
  select: (id: string) => desktopRequest<OfficialDesktopSession>('auth/select', { id }),
  cancel: () => desktopRequest<OfficialDesktopSession>('auth/cancel', {}),
  clear: () => desktopRequest<OfficialDesktopSession>('auth/clear', {}),
}
export async function desktopRequest<T = any>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/_desktop/' + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'X-AutoShip-Request': '1', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => {
    throw new Error('无法连接本机桌面服务，请重试；若仍失败，请重新启动云舵客户端')
  })
  if (!(response.headers.get('Content-Type') || '').includes('application/json')) throw new Error('请在云舵客户端中使用此操作')
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || '桌面操作未完成')
  return value
}
export function desktopAction<T = any>(action: string, value?: unknown) { return desktopRequest<T>('action', { action, value }) }
export async function openExternalUrl(url: string) {
  const target = (url || '').trim()
  if (!/^https?:\/\//i.test(target)) return
  try {
    await desktopAction('open-url', { url: target })
  } catch {
    window.open(target, '_blank', 'noopener,noreferrer')
  }
}
