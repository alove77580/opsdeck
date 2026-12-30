// 纯 WebAudio 合成提示音工具：零外部音频文件依赖，支持静音检查与邀请 ID 去重。

let sharedCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!sharedCtx || sharedCtx.state === 'closed') {
    try {
      sharedCtx = new Ctor()
    } catch {
      return null
    }
  }
  return sharedCtx
}

export function unlockAudio(): void {
  const ctx = getAudioContext()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => { /* ignore autoplay restriction */ })
  }
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
  wave: OscillatorType = 'sine'
): void {
  const now = ctx.currentTime + startOffsetSec
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()

  osc.type = wave
  osc.frequency.setValueAtTime(freq, now)

  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec)

  osc.connect(gain)
  gain.connect(ctx.destination)

  osc.start(now)
  osc.stop(now + durationSec + 0.02)
}

/**
 * 收到局域网邀请时的轻柔双音叮咚（D5 -> A5，约 0.35s）。
 */
export function playInviteReceivedSound(muted = false): void {
  if (muted) return
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => { /* ignore */ })
    }
    scheduleTone(ctx, 587.33, 0, 0.17, 0.11, 'sine')
    scheduleTone(ctx, 1174.66, 0, 0.12, 0.022, 'triangle')
    scheduleTone(ctx, 880, 0.13, 0.23, 0.1, 'sine')
    scheduleTone(ctx, 1760, 0.13, 0.16, 0.018, 'triangle')
  } catch {
    /* ignore audio errors */
  }
}

/**
 * 接受局域网邀请时的轻快上行三音确认（C5 -> E5 -> G5，约 0.36s）。
 */
export function playInviteAcceptedSound(muted = false): void {
  if (muted) return
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => { /* ignore */ })
    }
    scheduleTone(ctx, 523.25, 0, 0.14, 0.095, 'triangle')
    scheduleTone(ctx, 659.25, 0.09, 0.16, 0.095, 'triangle')
    scheduleTone(ctx, 783.99, 0.18, 0.2, 0.11, 'sine')
  } catch {
    /* ignore audio errors */
  }
}

/**
 * 收到房间聊天消息时的轻柔气泡音（单音 G5，极轻不打扰办公）。
 */
export function playChatPopSound(muted = false): void {
  if (muted) return
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => { /* ignore */ })
    }
    scheduleTone(ctx, 783.99, 0, 0.085, 0.055, 'sine')
  } catch {
    /* ignore audio errors */
  }
}

/**
 * 收到搞笑挑衅语录时的俏皮双音（E5 -> B5，轻快短促）。
 */
export function playTauntSound(muted = false): void {
  if (muted) return
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => { /* ignore */ })
    }
    scheduleTone(ctx, 659.25, 0, 0.09, 0.065, 'triangle')
    scheduleTone(ctx, 987.77, 0.07, 0.13, 0.06, 'sine')
  } catch {
    /* ignore audio errors */
  }
}

export function disposeAudio(): void {
  if (!sharedCtx) return
  const ctx = sharedCtx
  sharedCtx = null
  try {
    void ctx.close()
  } catch {
    /* ignore */
  }
}
