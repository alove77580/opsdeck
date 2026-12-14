// 作者：Lethe；创建日期：2026-11-10。
export function desktopEnvironment(navigatorLike) {
  const ua = navigatorLike.userAgent || '';
  const desktop = /OpsDeckDesktop\/|Electron\//i.test(ua);
  const platform = `${navigatorLike.userAgentData?.platform || ''} ${navigatorLike.platform || ''} ${ua}`;
  if (/Android|iPhone|iPad|iPod/i.test(platform) || (/Mac/i.test(platform) && navigatorLike.maxTouchPoints > 1)) return { desktop, platform: null };
  return { desktop, platform: /Windows|Win32|Win64/i.test(platform) ? 'windows' : /Mac/i.test(platform) ? 'mac' : null };
}
export function maySuggestDesktop(environment, available, dismissUntil, now = Date.now()) {
  return !environment.desktop && !!environment.platform && available && !(Number(dismissUntil) > now);
}
