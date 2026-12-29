// 作者：Lethe；创建日期：2026-11-10。
export function desktopEnvironment(navigatorLike) {
  const ua = navigatorLike.userAgent || '';
  // Rust 桌面端通过独立壳层与网关运行，不会进入官网下载提示；保留字段以兼容调用签名。
  const desktop = false;
  const platform = `${navigatorLike.userAgentData?.platform || ''} ${navigatorLike.platform || ''} ${ua}`;
  if (/Android|iPhone|iPad|iPod/i.test(platform) || (/Mac/i.test(platform) && navigatorLike.maxTouchPoints > 1)) return { desktop, platform: null };
  return { desktop, platform: /Windows|Win32|Win64/i.test(platform) ? 'windows' : /Mac/i.test(platform) ? 'mac' : null };
}
export function maySuggestDesktop(environment, available, dismissUntil, now = Date.now()) {
  return !environment.desktop && !!environment.platform && available && !(Number(dismissUntil) > now);
}
