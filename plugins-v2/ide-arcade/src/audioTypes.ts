export type AudioChannel = 'bgm' | 'voice' | 'chatVoice' | 'sfx'
export type AudioPriority = 0 | 1 | 2
export type VoiceGender = 'm' | 'f'
export type VoiceGenderPref = 'auto' | VoiceGender
export type XqComboMode = 'chain' | 'check_only'
export type AudioSourceLayer = 'custom_idb' | 'pack' | 'builtin' | 'synth'
export type UiToneKind = 'inviteReceived' | 'inviteAccepted' | 'chatPop' | 'taunt'

export const AUDIO_PREFS_STORAGE_KEY = 'ide_arcade_audio_prefs_v1'
export const AUDIO_PACK_ID = 'arcade-audio'

export interface AudioPrefs {
  bgmEnabled: boolean
  bgmVolume: number
  voiceEnabled: boolean
  voiceVolume: number
  chatVoiceEnabled: boolean
  chatVoiceVolume: number
  selfChatVoice: boolean
  sfxEnabled: boolean
  sfxVolume: number
  ddzVoiceGender: VoiceGenderPref
  xqComboMode: XqComboMode
}

export const DEFAULT_AUDIO_PREFS: Readonly<AudioPrefs> = {
  bgmEnabled: true,
  bgmVolume: 0.26,
  voiceEnabled: true,
  voiceVolume: 0.9,
  chatVoiceEnabled: true,
  chatVoiceVolume: 0.85,
  selfChatVoice: true,
  sfxEnabled: true,
  sfxVolume: 0.85,
  ddzVoiceGender: 'auto',
  xqComboMode: 'chain'
}

export interface AudioFileEntry {
  file: string
  gain?: number
  loop?: boolean
  loopStart?: number
  loopEnd?: number
}

export interface AudioSpriteEntry {
  sprite: string
  start: number
  duration: number
  gain?: number
  loop?: boolean
}

export type AudioManifestEntry = AudioFileEntry | AudioSpriteEntry

export interface AudioManifest {
  schemaVersion: 1
  packId?: string
  version?: string
  sprites?: Record<string, string>
  events: Record<string, AudioManifestEntry>
}

export interface PlayVoiceOptions {
  gender?: VoiceGender
  priority?: AudioPriority
  channel?: 'voice' | 'chatVoice'
  gain?: number
  isMuted?: () => boolean
  isStealth?: () => boolean
}

export interface VoiceChainItem {
  eventId: string
  delayMs?: number
  priority?: AudioPriority
  gender?: VoiceGender
  gain?: number
}

export interface AudioStatusSummary {
  unlocked: boolean
  muted: boolean
  stealth: boolean
  paused: boolean
  currentBgmId: string | null
  packInstalled: boolean
  packVersion: string | null
  packEventCount: number
  builtinLoaded: boolean
  builtinEventCount: number
  customCount: number
  activeSourceHint: AudioSourceLayer
}

export interface CustomImportResult {
  imported: number
  skipped: string[]
  errors: string[]
}

export interface AudioEventSpecItem {
  id: string
  category: AudioChannel
  game: string
  priority: AudioPriority
  supportsGender: boolean
  loop?: boolean
  label: string
  script: string
}

export interface GameAudioApi {
  unlock(): void
  isMuted(): boolean
  setMuted(muted: boolean): void
  isStealth(): boolean
  setStealth(stealth: boolean): void
  isPaused(): boolean
  setPaused(paused: boolean): void
  stopAll(): void
  setBgm(bgmId: string | null, opts?: { fadeMs?: number; restart?: boolean }): void
  stopBgm(opts?: { fadeMs?: number }): void
  hasEvent(eventId: string, gender?: VoiceGender): boolean
  playSfx(
    name: string,
    opts?: { gain?: number; isMuted?: () => boolean; isStealth?: () => boolean }
  ): void
  playVoice(eventId: string, opts?: PlayVoiceOptions): boolean
  playVoiceChain(
    items: VoiceChainItem[],
    opts?: {
      channel?: 'voice' | 'chatVoice'
      isMuted?: () => boolean
      isStealth?: () => boolean
    }
  ): void
  stopVoice(): void
  playChatVoice(
    quickId: string,
    opts?: { isSelf?: boolean; gender?: VoiceGender; gain?: number }
  ): boolean
  playUiTone(kind: UiToneKind, mutedOverride?: boolean): void
  preload(ids?: string[]): void
  getPrefs(): AudioPrefs
  updatePrefs(patch: Partial<AudioPrefs>): AudioPrefs
  subscribe(listener: () => void): () => void
  getStatus(): AudioStatusSummary
  refreshSources(): Promise<void>
  importCustomFiles(files: FileList | File[]): Promise<CustomImportResult>
  clearCustomOverrides(): Promise<void>
  listCustomOverrideIds(): Promise<string[]>
  dispose(): void
}

declare global {
  interface Window {
    GameAudio?: GameAudioApi
    GameSfx?: {
      play(
        name: string,
        opts?: { gain?: number; isMuted?: () => boolean; isStealth?: () => boolean }
      ): void
      unlock(): void
      preload(names?: string[]): void
    }
  }
}
