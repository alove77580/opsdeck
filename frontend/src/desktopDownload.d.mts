// 作者：赵孔斌；创建日期：2026-11-10。
export type DesktopPlatform = 'windows' | 'mac' | null
export function desktopEnvironment(navigatorLike: { userAgent?: string; platform?: string; maxTouchPoints?: number; userAgentData?: { platform?: string } }): { desktop: boolean; platform: DesktopPlatform }
export function maySuggestDesktop(environment: { desktop: boolean; platform: DesktopPlatform }, available: boolean, dismissUntil: string | number | null, now?: number): boolean
