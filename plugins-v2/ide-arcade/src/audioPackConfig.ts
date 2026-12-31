export const AUDIO_PACK_ID = 'arcade-audio'
export const AUDIO_PACK_PLACEHOLDER_URL = 'http://服务器地址/plugin-packs/arcade-audio'
export const AUDIO_SELF_HOST_SCRIPT = 'scripts/build-audio-pack.mjs'
export const AUDIO_SELF_HOST_PATH = '/plugin-packs/arcade-audio'
export const AUDIO_MANIFEST_FILE = 'audio_manifest.json'
export const BUILTIN_AUDIO_BASE = './assets/audio'

/**
 * 判断当前是否运行在独立来电邀请弹窗（invite.html）。
 * 宿主禁止在邀请弹窗调用 packs.* 接口，音频管理器也跳过资源包与 IndexedDB 探测。
 */
export function isAudioWindowInvite(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const pathname = (window.location?.pathname || '').toLowerCase()
    return pathname === '/invite.html' || pathname.endsWith('/invite.html') || pathname === 'invite.html'
  } catch {
    return false
  }
}
