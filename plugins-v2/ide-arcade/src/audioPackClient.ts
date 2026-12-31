import {
  AUDIO_PACK_ID,
  AUDIO_PACK_PLACEHOLDER_URL,
  isAudioWindowInvite
} from './audioPackConfig.ts'

export { AUDIO_PACK_ID, AUDIO_PACK_PLACEHOLDER_URL }

export interface AudioPackController {
  supported: boolean
  getStatus(): Promise<PackStatus | null>
  setSource(url: string | null): Promise<PackStatus>
  install(): Promise<PackStatus>
  cancel(): Promise<PackStatus>
  remove(): Promise<PackStatus>
}

function getPacksApi(): OpsdeckPluginPacksApi | null {
  if (typeof window === 'undefined') return null
  if (isAudioWindowInvite()) return null
  return window.opsdeckPlugin?.packs ?? null
}

function isSafeSameOriginEntryUrl(entryUrl: string | null | undefined): boolean {
  if (typeof entryUrl !== 'string') return false
  const trimmed = entryUrl.trim()
  if (!trimmed || trimmed.includes('\\') || trimmed.startsWith('//')) return false
  const packPrefix = `/packs/${AUDIO_PACK_ID}`
  if (trimmed === packPrefix || trimmed.startsWith(`${packPrefix}/`)) {
    return true
  }
  if (typeof window === 'undefined' || !window.location?.origin) return false
  try {
    const parsed = new URL(trimmed, window.location.origin)
    if (parsed.origin !== window.location.origin) return false
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === window.location.protocol
  } catch {
    return false
  }
}

export function createAudioPackClient(): AudioPackController {
  return {
    get supported(): boolean {
      return Boolean(getPacksApi())
    },

    async getStatus(): Promise<PackStatus | null> {
      const api = getPacksApi()
      if (!api) return null
      try {
        return await api.status(AUDIO_PACK_ID)
      } catch {
        return null
      }
    },

    async setSource(url: string | null): Promise<PackStatus> {
      const api = getPacksApi()
      if (!api) {
        throw new Error('当前环境不支持离线资源包接口')
      }
      const normalized = typeof url === 'string' ? url.trim() || null : null
      return await api.setSource(AUDIO_PACK_ID, normalized)
    },

    async install(): Promise<PackStatus> {
      const api = getPacksApi()
      if (!api) {
        throw new Error('当前环境不支持离线资源包接口')
      }
      return await api.install(AUDIO_PACK_ID)
    },

    async cancel(): Promise<PackStatus> {
      const api = getPacksApi()
      if (!api) {
        throw new Error('当前环境不支持离线资源包接口')
      }
      await api.cancel(AUDIO_PACK_ID)
      return await api.status(AUDIO_PACK_ID)
    },

    async remove(): Promise<PackStatus> {
      const api = getPacksApi()
      if (!api) {
        throw new Error('当前环境不支持离线资源包接口')
      }
      await api.remove(AUDIO_PACK_ID)
      return await api.status(AUDIO_PACK_ID)
    }
  }
}

export async function getInstalledAudioPackBase(): Promise<{
  baseUrl: string
  version: string | null
} | null> {
  const api = getPacksApi()
  if (!api) return null
  try {
    const status = await api.status(AUDIO_PACK_ID)
    if (!status) return null
    const installed = status.state === 'installed' || Boolean(status.installedVersion)
    if (!installed || !isSafeSameOriginEntryUrl(status.entryUrl)) {
      return null
    }
    return {
      baseUrl: `/packs/${AUDIO_PACK_ID}`,
      version: status.installedVersion ?? null
    }
  } catch {
    return null
  }
}
