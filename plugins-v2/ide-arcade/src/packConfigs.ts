export type OfflinePackId = 'pvz1' | 'xxl' | 'ddz' | 'tank'

export interface OfflinePackConfig {
  packId: OfflinePackId
  gameKey: 'pvz' | 'match3' | 'doudizhu' | 'tankbattle'
  saveStorageKey: string
  saveIncludePrefixes?: readonly string[]
  saveExcludePrefixes: readonly string[]
  gameName: string
  title: string
  iframeTitle: string
  fallbackLabel: string
  usePackLabel: string
  allowFallbackClassic?: boolean
  supportsOnline?: boolean
  placeholderUrl: string
  exportPrefix: string
  selfHostScript: string
  selfHostPath: string
}

export const OFFLINE_PACKS: Record<OfflinePackId, OfflinePackConfig> = {
  pvz1: {
    packId: 'pvz1',
    gameKey: 'pvz',
    saveStorageKey: 'pack_save_pvz1',
    saveExcludePrefixes: ['ide_', 'xxl_', 'battle-city-ui'],
    gameName: '植物大战僵尸',
    title: '植物大战僵尸 · 原版离线包',
    iframeTitle: '植物大战僵尸离线版',
    fallbackLabel: '先玩内置轻量版',
    usePackLabel: '原版离线包',
    placeholderUrl: 'http://服务器地址/plugin-packs/pvz1',
    exportPrefix: 'pvz1-save',
    selfHostScript: 'scripts/build-pvz-pack.mjs',
    selfHostPath: '/plugin-packs/pvz1'
  },
  xxl: {
    packId: 'xxl',
    gameKey: 'match3',
    saveStorageKey: 'pack_save_xxl',
    saveIncludePrefixes: ['xxl_'],
    saveExcludePrefixes: ['ide_', 'battle-city-ui'],
    gameName: '开心消消乐',
    title: '开心消消乐 · 离线包',
    iframeTitle: '开心消消乐离线版',
    fallbackLabel: '先玩内置经典版',
    usePackLabel: '切换离线包',
    placeholderUrl: 'http://服务器地址/plugin-packs/xxl',
    exportPrefix: 'xxl-save',
    selfHostScript: 'scripts/build-xxl-pack.mjs',
    selfHostPath: '/plugin-packs/xxl'
  },
  ddz: {
    packId: 'ddz',
    gameKey: 'doudizhu',
    saveStorageKey: 'pack_save_ddz',
    saveExcludePrefixes: ['ide_', 'battle-city-ui'],
    gameName: '斗地主',
    title: '斗地主 · 庭院小憩离线包',
    iframeTitle: '斗地主离线版',
    fallbackLabel: '',
    usePackLabel: '切换离线包',
    allowFallbackClassic: false,
    supportsOnline: true,
    placeholderUrl: 'http://服务器地址/plugin-packs/ddz',
    exportPrefix: 'ddz-save',
    selfHostScript: 'scripts/build-ddz-pack.mjs',
    selfHostPath: '/plugin-packs/ddz'
  },
  tank: {
    packId: 'tank',
    gameKey: 'tankbattle',
    saveStorageKey: 'pack_save_tank',
    saveIncludePrefixes: ['battle-city-ui'],
    saveExcludePrefixes: ['ide_'],
    gameName: '经典坦克大战',
    title: '坦克大战 · 离线包',
    iframeTitle: '坦克大战离线版',
    fallbackLabel: '',
    usePackLabel: '切换离线包',
    allowFallbackClassic: false,
    supportsOnline: true,
    placeholderUrl: 'http://服务器地址/plugin-packs/tank',
    exportPrefix: 'tank-save',
    selfHostScript: 'scripts/build-tank-pack.mjs',
    selfHostPath: '/plugin-packs/tank'
  }
}

export const PACK_ID_BY_GAME_KEY: Partial<Record<string, OfflinePackId>> = {
  pvz: 'pvz1',
  match3: 'xxl',
  doudizhu: 'ddz',
  tankbattle: 'tank'
}

export function isPackSaveKey(packId: OfflinePackId, key: string): boolean {
  if (!key) return false
  const cfg = OFFLINE_PACKS[packId]
  if (cfg.saveExcludePrefixes.some((prefix) => key.startsWith(prefix))) {
    return false
  }
  if (cfg.saveIncludePrefixes && cfg.saveIncludePrefixes.length > 0) {
    return cfg.saveIncludePrefixes.some((prefix) => key.startsWith(prefix))
  }
  return true
}
