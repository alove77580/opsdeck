// 作者：Lethe；创建日期：2026-12-22。
// 桌面设置项检索索引与匹配引擎（参考 WinShun SettingsSearch 权重与聚合模型）。

export type SettingsPageId =
  | 'general'
  | 'appearance'
  | 'notifications'
  | 'connection'
  | 'performance'
  | 'storage'
  | 'updates'
  | 'about'

export interface SettingsTabMeta {
  id: SettingsPageId
  label: string
  icon: string
  keywords: string[]
}

export interface SettingsSectionMeta {
  id: string
  page: SettingsPageId
  title: string
  icon: string
}

export interface SettingsCatalogItem {
  id: string
  page: SettingsPageId
  section: string
  title: string
  description: string
  keywords: string[]
  options?: string[]
  /** 所属父开关 ID：父项关闭时若搜到子项，将提示“打开后可以设置”。 */
  parentId?: string
  /** 仅在某种服务模式下出现（不填则在两种模式下均可检索）。 */
  profile?: 'official' | 'self_hosted'
}

export interface TextSegment {
  text: string
  matched: boolean
}

export interface SettingsSearchMatch {
  item: SettingsCatalogItem
  score: number
  titleParts: TextSegment[]
  descParts: TextSegment[]
  unlockedTitles: string[]
}

export const SETTINGS_TABS: SettingsTabMeta[] = [
  { id: 'general', label: '通用', icon: 'settings', keywords: ['常规', '启动', '快捷键', '托盘', 'general'] },
  { id: 'appearance', label: '外观', icon: 'palette', keywords: ['主题', '深色', '浅色', '暗色', '流光', '玻璃', '节日', '春节', '元旦', '端午', '中秋', '国庆', '万圣', '圣诞', '暖冬', '飘雪', '小柚', 'appearance', 'holiday'] },
  { id: 'notifications', label: '通知', icon: 'bell', keywords: ['消息', '提醒', '声音', '免打扰', '托盘', 'notification'] },
  { id: 'connection', label: '连接', icon: 'globe', keywords: ['网络', '服务', '中继', '内网', '外网', '直连', 'connection'] },
  { id: 'performance', label: '性能', icon: 'activity', keywords: ['内存', '进程', 'CPU', '回收', '流畅', 'performance'] },
  { id: 'storage', label: '存储', icon: 'folder', keywords: ['磁盘', '目录', '迁移', '日志', '缓存', '清理', 'storage'] },
  { id: 'updates', label: '更新', icon: 'refresh', keywords: ['版本', '升级', '通道', '稳定版', '抢先版', 'update'] },
  { id: 'about', label: '关于', icon: 'compass', keywords: ['作者', '开源', 'GitHub', '版本信息', 'about'] }
]

export const SETTINGS_SECTIONS: Record<string, SettingsSectionMeta> = {
  'general-window': { id: 'general-window', page: 'general', title: '启动与窗口', icon: 'sliders' },
  'appearance-theme': { id: 'appearance-theme', page: 'appearance', title: '主题与窗口质感', icon: 'palette' },
  'appearance-extensions': { id: 'appearance-extensions', page: 'appearance', title: '扩展外观', icon: 'palette' },
  'appearance-seasonal': { id: 'appearance-seasonal', page: 'appearance', title: '节日主题', icon: 'sparkles' },
  'appearance-effects': { id: 'appearance-effects', page: 'appearance', title: '视觉与显示', icon: 'sparkles' },
  'notif-alerts': { id: 'notif-alerts', page: 'notifications', title: '消息提醒', icon: 'bell' },
  'notif-quiet': { id: 'notif-quiet', page: 'notifications', title: '免打扰时段', icon: 'moon' },
  'conn-mode': { id: 'conn-mode', page: 'connection', title: '服务模式与连接', icon: 'globe' },
  'conn-relay': { id: 'conn-relay', page: 'connection', title: '官方中继与故障切换', icon: 'zap' },
  'perf-overview': { id: 'perf-overview', page: 'performance', title: '运行状况', icon: 'activity' },
  'perf-tuning': { id: 'perf-tuning', page: 'performance', title: '内存回收策略', icon: 'cpu' },
  'storage-overview': { id: 'storage-overview', page: 'storage', title: '本机存储占用', icon: 'hard-drive' },
  'storage-folders': { id: 'storage-folders', page: 'storage', title: '文件夹用量与迁移', icon: 'folder' },
  'storage-clean': { id: 'storage-clean', page: 'storage', title: '自动清理与维护', icon: 'trash' },
  'updates-channel': { id: 'updates-channel', page: 'updates', title: '软件更新', icon: 'refresh' },
  'about-info': { id: 'about-info', page: 'about', title: '关于云舵', icon: 'compass' }
}

export const SETTINGS_CATALOG: SettingsCatalogItem[] = [
  // 通用
  {
    id: 'theme',
    page: 'appearance',
    section: 'appearance-theme',
    title: '主题',
    description: '“跟随系统”时随 Windows 的浅色、深色模式自动切换。',
    keywords: ['外观', '深色', '浅色', '暗色', '夜间', '液态玻璃', '毛玻璃', '跟随系统', 'theme', 'dark', 'light'],
    options: ['跟随系统', '浅色', '深色']
  },
  {
    id: 'themeExtensions',
    page: 'appearance',
    section: 'appearance-extensions',
    title: '外观市场 / 扩展外观',
    description: '下载、启用或停用扩展主题、背景配色与节日特效包，随时恢复云舵经典默认外观。',
    keywords: ['外观市场', '扩展外观', '主题市场', '主题包', '皮肤市场', '背景配色', '液态玻璃', '恢复默认', 'themes', 'market']
  },
  {
    id: 'globalShortcut',
    page: 'general',
    section: 'general-window',
    title: '唤起全局快捷键',
    description: '点击输入框后按下组合键，随时唤起或隐藏云舵主窗口。',
    keywords: ['热键', '键盘', '快捷', '唤起', 'hotkey', 'shortcut', 'ctrl', 'alt']
  },
  {
    id: 'openAtLogin',
    page: 'general',
    section: 'general-window',
    title: '开机自启动',
    description: '登录电脑后自动运行云舵。',
    keywords: ['开机', '启动', '自动启动', '登录', 'startup', 'autostart']
  },
  {
    id: 'startHidden',
    page: 'general',
    section: 'general-window',
    title: '启动时收起到托盘',
    description: '在后台自动连接服务并接收消息提醒。',
    keywords: ['静默', '最小化', '后台启动', '托盘', 'tray', 'hidden']
  },
  {
    id: 'closeAction',
    page: 'general',
    section: 'general-window',
    title: '关闭主窗口时',
    description: '收起后继续接收后台消息，退出则停止接收。',
    keywords: ['关闭按钮', '最小化到托盘', '退出', 'close', 'quit'],
    options: ['收起到托盘', '退出应用']
  },
  {
    id: 'auroraGlow',
    page: 'appearance',
    section: 'appearance-effects',
    title: '炫彩流光效果',
    description: '为窗口边缘、标题栏与液态玻璃底景增加柔和流动的极光炫彩高光，性能模式下自动暂停。',
    keywords: ['极光', '流光', '光效', '高光', '动画', 'aurora', 'glow']
  },
  {
    id: 'desktopPet',
    page: 'appearance',
    section: 'appearance-effects',
    title: '显示小柚助手',
    description: '在工作区中显示悬浮助手入口。',
    keywords: ['桌宠', '悬浮球', '小柚', '助手', 'pet', 'assistant']
  },
  {
    id: 'seasonalMode',
    page: 'appearance',
    section: 'appearance-seasonal',
    title: '节日主题模式',
    description: '“自动跟随”在每个节日前 3 天提示换肤，节后自动恢复；“手动指定”可随时常驻任意中国或国际节日主题。',
    keywords: ['节日', '主题', '皮肤', '春节', '元旦', '端午', '中秋', '国庆', '万圣', '圣诞', '暖冬', '装扮', 'holiday', 'seasonal', 'festival', 'christmas'],
    options: ['自动跟随', '手动指定', '关闭']
  },
  {
    id: 'seasonalThemePicker',
    page: 'appearance',
    section: 'appearance-seasonal',
    title: '节日主题库',
    description: '分类浏览中国传统/法定节日与国际节日主题，点击卡片即时预览并锁定启用。',
    keywords: ['春节', '新春', '元旦', '端午', '中秋', '国庆', '万圣', '圣诞', '皮肤库', '画廊', '默认外观', 'holiday', 'gallery']
  },
  {
    id: 'seasonalPromptEnabled',
    page: 'appearance',
    section: 'appearance-seasonal',
    title: '节日前 3 天自动提醒',
    description: '在自动模式下，进入节日窗口前 3 天弹出轻提示条，可一键换肤、仅装扮或本季暂不。',
    keywords: ['提醒', '提示', '弹窗', '自动提示', '前三天', 'prompt', 'reminder']
  },
  {
    id: 'seasonalDecorations',
    page: 'appearance',
    section: 'appearance-seasonal',
    title: '节日装扮',
    description: '为左上角云舵图标点缀对应节日角标，并在右上角挂起阻尼轻摆挂饰与导航渐变细条。',
    keywords: ['圣诞帽', '灯笼', '挂饰', '装扮', '装饰', '角标', 'ornament', 'hat', 'badge']
  },
  {
    id: 'seasonalFullTheme',
    page: 'appearance',
    section: 'appearance-seasonal',
    title: '完整主题配色',
    description: '启用当前节日专属明暗双套配色方案与四角氛围插画或矢量纹样。',
    keywords: ['暖冬', '红金', '奶油', '松绿', '可可', '配色', '插画', '节日主题']
  },
  {
    id: 'seasonalSnowfall',
    page: 'appearance',
    section: 'appearance-seasonal',
    title: '动态氛围特效',
    description: '随节日自动切换飘雪、灯火金屑、星尘礼花、竹影、桂花、暖金光斑或南瓜萤火，性能模式下自动暂停。',
    keywords: ['飘雪', '下雪', '雪花', '特效', '动画', '桂花', '灯火', '烟花', 'snow', 'effects']
  },

  // 通知
  {
    id: 'notifications',
    page: 'notifications',
    section: 'notif-alerts',
    title: '系统通知',
    description: '在后台收到发布、AI 与项目消息时显示系统通知。',
    keywords: ['弹窗', '推送', '桌面通知', '横幅', 'notification']
  },
  {
    id: 'sound',
    page: 'notifications',
    section: 'notif-alerts',
    title: '通知声音',
    description: '使用系统或自带提示音，免打扰期间保持安静。',
    keywords: ['音效', '铃声', '静音', '声音', 'sound', 'audio']
  },
  {
    id: 'trayBlink',
    page: 'notifications',
    section: 'notif-alerts',
    title: '新消息时闪动托盘',
    description: '仅后台新消息触发，打开主窗口后停止闪动。',
    keywords: ['托盘', '闪烁', '闪动', '图标', 'blink']
  },
  {
    id: 'taskbarFlash',
    page: 'notifications',
    section: 'notif-alerts',
    title: '任务栏提醒',
    description: '后台新消息到达时提醒你返回工作区。',
    keywords: ['任务栏', '高亮', '提醒', 'taskbar', 'flash']
  },
  {
    id: 'showUnreadCount',
    page: 'notifications',
    section: 'notif-alerts',
    title: '显示未读消息数量',
    description: '在托盘图标提示中显示当前未读数。',
    keywords: ['未读', '数字', '红点', '角标', 'badge', 'unread']
  },
  {
    id: 'soundName',
    page: 'notifications',
    section: 'notif-alerts',
    title: '通知提示音',
    description: '可选系统默认或云舵自带音色，点击右侧试听。',
    keywords: ['音色', '试听', '叮咚', '水滴', '风铃', '木琴', '星光', 'ringtone'],
    options: ['系统默认', '清脆 · 双音提示', '叮咚 · 门铃', '水滴 · 轻快', '风铃 · 空灵', '木琴 · 上行三音', '电子 · 短促双响', '柔和 · 和弦', '星光 · 琶音']
  },
  {
    id: 'quietEnabled',
    page: 'notifications',
    section: 'notif-quiet',
    title: '定时免打扰',
    description: '按本机时间暂停系统通知、声音与托盘闪动，未读消息保留。',
    keywords: ['静音时段', '勿扰', '晚上', '安静', 'quiet', 'dnd']
  },
  {
    id: 'quietRange',
    page: 'notifications',
    section: 'notif-quiet',
    title: '免打扰时间范围',
    description: '支持跨午夜时段；开始与结束相同表示全天免打扰。',
    keywords: ['开始时间', '结束时间', '跨午夜', '全天', '时段'],
    parentId: 'quietEnabled'
  },

  // 连接
  {
    id: 'serviceProfile',
    page: 'connection',
    section: 'conn-mode',
    title: '服务模式',
    description: '随时在官方云端服务与私有自托管部署间切换，应用后自动重连。',
    keywords: ['官方', '私有', '自托管', '云端', '模式', 'profile', 'official', 'self-hosted'],
    options: ['官方云端服务（推荐）', '私有 / 自托管部署']
  },
  {
    id: 'lanUrl',
    page: 'connection',
    section: 'conn-mode',
    title: '内网地址',
    description: '局域网或 VPN 直连地址。',
    keywords: ['局域网', 'IP', 'VPN', '地址', 'lan'],
    profile: 'self_hosted'
  },
  {
    id: 'wanUrl',
    page: 'connection',
    section: 'conn-mode',
    title: '外网地址',
    description: '公网域名或端口映射地址。',
    keywords: ['公网', '域名', '端口映射', '地址', 'wan'],
    profile: 'self_hosted'
  },
  {
    id: 'connectionMode',
    page: 'connection',
    section: 'conn-mode',
    title: '连接方式',
    description: '默认自动优先内网通道，内网不可达时自动切换外网；切换远程地址会刷新工作区。',
    keywords: ['自动切换', '内网优先', '仅内网', '仅外网', 'mode'],
    options: ['自动（内网优先）', '仅内网', '仅外网'],
    profile: 'self_hosted'
  },
  {
    id: 'localAccelerate',
    page: 'connection',
    section: 'conn-mode',
    title: '本机直连加速',
    description: '文档、协作、历史记录保留在远程工作台，仅将大文件直读发布、SSH、日志与环境探测切换为本机直连。',
    keywords: ['加速', '直连', 'SSH', '上传', 'accelerate']
  },
  {
    id: 'officialRelayPool',
    page: 'connection',
    section: 'conn-relay',
    title: '官方中继加速与故障切换',
    description: '自动同步官方在线中继节点，按延迟择优连接并在节点异常时自动故障切换。',
    keywords: ['中继', '节点', '测速', '延迟', '故障切换', '香港', 'relay', 'latency'],
    profile: 'official'
  },

  // 性能
  {
    id: 'memoryOverview',
    page: 'performance',
    section: 'perf-overview',
    title: '内存与进程占用',
    description: '实时统计当前桌面端各进程工作集与 CPU 占用，支持释放工作区内存。',
    keywords: ['内存', 'CPU', '进程', 'PID', '刷新', '释放', 'memory', 'process']
  },
  {
    id: 'backgroundMemoryPolicy',
    page: 'performance',
    section: 'perf-tuning',
    title: '后台内存回收策略',
    description: '收起窗口后释放业务页资源，保留系统通知、托盘与常驻插件，重新打开自动恢复。',
    keywords: ['回收', '释放', '后台', '闲置', '省内存', 'unload', 'suspend'],
    options: ['缩小到后台/托盘立即释放', '托盘闲置后释放', '关闭自动释放']
  },
  {
    id: 'unloadAfterMinutes',
    page: 'performance',
    section: 'perf-tuning',
    title: '闲置时长（分钟）',
    description: '托盘闲置达到设定分钟数后自动回收页面资源，范围 5–120 分钟。',
    keywords: ['闲置时间', '分钟', '超时', 'minutes']
  },
  {
    id: 'performanceMode',
    page: 'appearance',
    section: 'appearance-effects',
    title: '性能模式',
    description: '降低透明度，关闭业务页动画、毛玻璃与 3D 特效。',
    keywords: ['省电', '低配', '关闭动画', '关闭毛玻璃', '流畅', 'reduced', 'performance']
  },

  // 存储
  {
    id: 'storageOverview',
    page: 'storage',
    section: 'storage-overview',
    title: '本机存储占用',
    description: '统计云舵在当前电脑上的数据、日志、更新包与网页缓存，支持一键迁移到 D 盘。',
    keywords: ['占用', '空间', 'C盘', 'D盘', '迁移', '缓存', 'storage', 'disk']
  },
  {
    id: 'storageFolders',
    page: 'storage',
    section: 'storage-folders',
    title: '各文件夹的存储用量',
    description: '单独迁移或打开应用数据、本地运行日志与更新安装包目录。',
    keywords: ['应用数据', '运行日志', '更新安装包', '打开目录', '浏览', 'folder']
  },
  {
    id: 'migrateLogs',
    page: 'storage',
    section: 'storage-clean',
    title: '迁移日志时自动转移旧文件',
    description: '更改日志目录时，同时转移原目录中的云舵日志文件。',
    keywords: ['日志迁移', '转移', '日志文件']
  },
  {
    id: 'autoCleanUpdates',
    page: 'storage',
    section: 'storage-clean',
    title: '更新安装包自动清理',
    description: '启动客户端及安装新版后，自动清理过期的旧安装包和下载残留。',
    keywords: ['清理', '旧安装包', '残留', '释放空间', 'clean']
  },
  {
    id: 'resetCache',
    page: 'storage',
    section: 'storage-clean',
    title: '重建页面缓存',
    description: '清空本地网页缓存并在需要时重新加载界面资源。',
    keywords: ['重建缓存', '清缓存', '缓存', 'reset', 'cache']
  },

  // 更新
  {
    id: 'updateChannel',
    page: 'updates',
    section: 'updates-channel',
    title: '更新通道',
    description: '选择稳定版或抢先版更新通道；切回稳定版不会自动降级。',
    keywords: ['稳定版', '抢先版', '内测', 'beta', 'stable', 'channel'],
    options: ['稳定版', '抢先版']
  },
  {
    id: 'autoCheckUpdates',
    page: 'updates',
    section: 'updates-channel',
    title: '自动检查更新',
    description: '启动后及每 15 分钟自动检测更新通道，支持下载校验并自动升级。',
    keywords: ['检查更新', '自动升级', '新版', 'update', 'check']
  },
  {
    id: 'autoDownloadUpdates',
    page: 'updates',
    section: 'updates-channel',
    title: '自动下载更新',
    description: '检测到新版本后在后台静默下载，下载完成后提示重启并自动更新。',
    keywords: ['自动下载', '静默下载', '后台下载', '重启更新', 'download', 'auto']
  },

  // 关于
  {
    id: 'aboutProduct',
    page: 'about',
    section: 'about-info',
    title: '关于云舵与开源地址',
    description: '查看当前版本号、桌面架构（Rust · Tauri 2）、作者信息与 GitHub 仓库。',
    keywords: ['版本', '作者', 'Lethe', 'Tauri', 'Rust', 'GitHub', 'Star', '官网', 'about']
  }
]

export function parseSettingsQuery(raw: string): string[] {
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
}

function findRanges(text: string, tokens: string[]): Array<[number, number]> {
  if (!text || !tokens.length) return []
  const lower = text.toLowerCase()
  const ranges: Array<[number, number]> = []
  for (const token of tokens) {
    let idx = 0
    while ((idx = lower.indexOf(token, idx)) !== -1) {
      ranges.push([idx, idx + token.length])
      idx += token.length
    }
  }
  if (!ranges.length) return []
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<[number, number]> = [ranges[0]]
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = ranges[i]
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1])
    } else {
      merged.push(cur)
    }
  }
  return merged
}

export function buildHighlightParts(text: string, tokens: string[]): TextSegment[] {
  const ranges = findRanges(text, tokens)
  if (!ranges.length) return [{ text, matched: false }]
  const parts: TextSegment[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), matched: false })
    parts.push({ text: text.slice(start, end), matched: true })
    cursor = end
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), matched: false })
  return parts
}

export function matchSettingsCatalog(
  rawQuery: string,
  serviceProfile: string,
  isItemEnabled: (id: string) => boolean
): {
  tokens: string[]
  matches: SettingsSearchMatch[]
  countsByPage: Record<string, number>
  total: number
} {
  const tokens = parseSettingsQuery(rawQuery)
  if (!tokens.length) {
    return { tokens: [], matches: [], countsByPage: {}, total: 0 }
  }

  const tabMap = new Map(SETTINGS_TABS.map(t => [t.id, t]))
  const directHits = new Map<string, number>()
  const itemById = new Map(SETTINGS_CATALOG.map(item => [item.id, item]))

  for (const item of SETTINGS_CATALOG) {
    if (item.profile && item.profile !== serviceProfile) continue
    const tab = tabMap.get(item.page)
    const section = SETTINGS_SECTIONS[item.section]
    const titleLower = item.title.toLowerCase()
    const descLower = item.description.toLowerCase()
    const keywordsLower = item.keywords.map(k => k.toLowerCase())
    const optionsLower = (item.options || []).map(o => o.toLowerCase())
    const contextLower = [tab?.label || '', ...(tab?.keywords || []), section?.title || ''].map(s => s.toLowerCase())

    let score = 0
    let allMatched = true

    for (const token of tokens) {
      let best = 0
      if (titleLower === token) best = 120
      else if (titleLower.includes(token)) best = 85
      else if (keywordsLower.some(k => k === token)) best = 65
      else if (keywordsLower.some(k => k.includes(token))) best = 48
      else if (optionsLower.some(o => o.includes(token))) best = 36
      else if (descLower.includes(token)) best = 24
      else if (contextLower.some(c => c.includes(token))) best = 10

      if (best === 0) {
        allMatched = false
        break
      }
      score += best
    }

    if (allMatched && score > 0) {
      directHits.set(item.id, score)
    }
  }

  // 若子项命中但父开关当前关闭，则把子项折叠到父开关上并提示“打开后可以设置”。
  const unlockedByParent = new Map<string, string[]>()
  for (const [id] of directHits) {
    const item = itemById.get(id)
    if (item?.parentId && !isItemEnabled(item.parentId)) {
      const list = unlockedByParent.get(item.parentId) || []
      list.push(item.title)
      unlockedByParent.set(item.parentId, list)
      directHits.delete(id)
      if (!directHits.has(item.parentId)) {
        directHits.set(item.parentId, 12)
      }
    }
  }

  const matches: SettingsSearchMatch[] = []
  const countsByPage: Record<string, number> = {}

  for (const item of SETTINGS_CATALOG) {
    const score = directHits.get(item.id)
    if (score === undefined) continue
    matches.push({
      item,
      score,
      titleParts: buildHighlightParts(item.title, tokens),
      descParts: buildHighlightParts(item.description, tokens),
      unlockedTitles: unlockedByParent.get(item.id) || []
    })
    countsByPage[item.page] = (countsByPage[item.page] || 0) + 1
  }

  matches.sort((a, b) => b.score - a.score)
  return {
    tokens,
    matches,
    countsByPage,
    total: matches.length
  }
}
