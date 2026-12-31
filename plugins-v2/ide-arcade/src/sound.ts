// 提示音薄封装：统一委托至 gameAudio，确保整个插件共享唯一 AudioContext。
import { gameAudio } from './audioManager.ts'

export function unlockAudio(): void {
  gameAudio.unlock()
}

/**
 * 收到局域网邀请时的轻柔双音叮咚（D5 -> A5，约 0.35s）。
 */
export function playInviteReceivedSound(muted = false): void {
  gameAudio.playUiTone('inviteReceived', muted)
}

/**
 * 接受局域网邀请时的轻快上行三音确认（C5 -> E5 -> G5，约 0.36s）。
 */
export function playInviteAcceptedSound(muted = false): void {
  gameAudio.playUiTone('inviteAccepted', muted)
}

/**
 * 收到房间聊天消息时的轻柔气泡音（单音 G5，极轻不打扰办公）。
 */
export function playChatPopSound(muted = false): void {
  gameAudio.playUiTone('chatPop', muted)
}

/**
 * 收到搞笑挑衅语录时的俏皮双音（E5 -> B5，轻快短促）。
 */
export function playTauntSound(muted = false): void {
  gameAudio.playUiTone('taunt', muted)
}

export function disposeAudio(): void {
  gameAudio.dispose()
}
