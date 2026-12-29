// 作者：Lethe；创建日期：2026-12-26。
// 多节日主题前端单测：直接打包运行官网与桌面端真实 TypeScript 源码，覆盖跨年窗口、节后自动恢复、
// 农历长假、同日优先级、旧配置兼容、以及访客/用户偏好优先级。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const require = createRequire(import.meta.url)
const esbuild = require(path.join(REPO_ROOT, 'frontend', 'node_modules', 'esbuild'))

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsdeck-seasonal-test-'))
after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** 将真实 TS 源码经 esbuild 打包为临时 ESM 并动态导入，零拷贝验证生产逻辑 */
async function importTsModule(relPath, outName) {
  const entry = path.join(REPO_ROOT, relPath)
  const outfile = path.join(tmpDir, outName)
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    logLevel: 'silent',
  })
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`)
}

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => { map.set(key, String(val)) },
    removeItem: key => { map.delete(key) },
    clear: () => { map.clear() },
  }
}

// 为 officialState.ts 准备最小浏览器全局桩（必须在 import 前挂载）
const memStorage = createMemoryStorage()
globalThis.localStorage = memStorage
globalThis.location = { pathname: '/', search: '', hash: '', origin: 'http://127.0.0.1:18088' }
globalThis.history = {
  state: null,
  replaceState(_s, _t, url) {
    if (typeof url === 'string') {
      const u = new URL(url, 'http://127.0.0.1:18088')
      globalThis.location.pathname = u.pathname
      globalThis.location.search = u.search
      globalThis.location.hash = u.hash
    }
  },
  pushState(_s, _t, url) {
    this.replaceState(_s, _t, url)
  },
}
globalThis.window = {
  location: globalThis.location,
  history: globalThis.history,
  scrollTo: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
}
globalThis.document = {
  documentElement: { dataset: {}, style: { setProperty: () => {} }, classList: { add: () => {}, remove: () => {}, toggle: () => {} } },
  createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, classList: { add: () => {}, remove: () => {}, toggle: () => {} } }),
  createTextNode: () => ({}),
  addEventListener: () => {},
  removeEventListener: () => {},
}

const officialStatePath = path.join(REPO_ROOT, 'frontend', 'src', 'officialState.ts')
const hasOfficialState = fs.existsSync(officialStatePath)
const webRegistry = await importTsModule('frontend/src/holidayRegistry.ts', 'web-registry.mjs')
const desktopRegistry = await importTsModule('desktop-rust/src/holidayRegistry.ts', 'desktop-registry.mjs')
const desktopSeasonal = await importTsModule('desktop-rust/src/seasonalTheme.ts', 'desktop-seasonal.mjs')
// 公开开源仓不包含闭源官网状态模块 officialState.ts，此时仅跳过依赖该文件的官网用例。
const officialState = hasOfficialState
  ? await importTsModule('frontend/src/officialState.ts', 'official-state.mjs')
  : null

const lunarDates = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'internal', 'app', 'holidays', 'lunar_dates.json'), 'utf8'),
)

test('注册表包含全部 7 个节日且 2020-2050 农历日期与静态资源完整有效', () => {
  const expectedIds = [
    'spring_festival',
    'new_year',
    'dragon_boat',
    'mid_autumn',
    'national_day',
    'halloween',
    'christmas',
  ]
  assert.deepEqual(webRegistry.HOLIDAY_REGISTRY.map(h => h.id), expectedIds)
  assert.deepEqual(desktopRegistry.HOLIDAY_REGISTRY.map(h => h.id), expectedIds)

  for (const h of webRegistry.HOLIDAY_REGISTRY) {
    for (const root of ['frontend/public', 'desktop-rust/public']) {
      assert.equal(fs.existsSync(path.join(REPO_ROOT, root, h.assets.badge)), true, `${root}${h.assets.badge} 缺失`)
      assert.equal(fs.existsSync(path.join(REPO_ROOT, root, h.assets.ornament)), true, `${root}${h.assets.ornament} 缺失`)
    }
  }

  for (let yr = 2020; yr <= 2050; yr++) {
    const entry = lunarDates[String(yr)]
    assert.ok(entry, `缺失 ${yr} 年农历映射`)
    for (const id of ['spring_festival', 'dragon_boat', 'mid_autumn']) {
      assert.match(entry[id], /^\d{4}-\d{2}-\d{2}$/, `${yr} ${id} 格式非法: ${entry[id]}`)
    }
  }
})

test('跨年窗口边界（圣诞收尾 -> 空窗 -> 元旦提前3天触发 -> 跨年当日 -> 节后自动恢复）', () => {
  // 2026-12-26 23:59:59 北京时间：仍在圣诞节后保持期
  const xmasEnd = new Date('2026-12-26T23:59:59+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(xmasEnd)?.seasonKey, 'christmas-2026')
  assert.equal(webRegistry.resolveActiveHoliday(xmasEnd)?.phase, 'hold')
  assert.equal(desktopRegistry.resolveActiveHoliday(xmasEnd)?.seasonKey, 'christmas-2026')

  // 2026-12-27 00:00:00 北京时间：圣诞节后立即恢复默认，下一个节日指向元旦 2027
  const afterXmas = new Date('2026-12-27T00:00:00+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(afterXmas), null)
  assert.equal(desktopRegistry.resolveActiveHoliday(afterXmas), null)
  assert.equal(webRegistry.resolveNextUpcomingHoliday(afterXmas)?.seasonKey, 'new_year-2027')
  assert.equal(desktopRegistry.resolveNextUpcomingHoliday(afterXmas)?.seasonKey, 'new_year-2027')

  // 2026-12-28 23:59:59 北京时间：尚未进入元旦前 3 天窗口
  const beforeNewYearWindow = new Date('2026-12-28T23:59:59+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(beforeNewYearWindow), null)
  assert.equal(desktopRegistry.resolveActiveHoliday(beforeNewYearWindow), null)

  // UTC 2026-12-28T16:00:00Z = 北京时间 2026-12-29 00:00:00+08:00：精准跨年触发 new_year-2027
  const newYearWindowStart = new Date('2026-12-28T16:00:00Z')
  const webNYStart = webRegistry.resolveActiveHoliday(newYearWindowStart)
  const deskNYStart = desktopRegistry.resolveActiveHoliday(newYearWindowStart)
  assert.equal(webNYStart?.seasonKey, 'new_year-2027')
  assert.equal(webNYStart?.phase, 'preview')
  assert.equal(webNYStart?.daysUntil, 3)
  assert.equal(webNYStart?.peakDate, '2027-01-01')
  assert.equal(deskNYStart?.seasonKey, 'new_year-2027')
  assert.equal(deskNYStart?.daysUntil, 3)

  // 2026-12-31 23:59:59 北京时间：跨年夜 eve
  const nyEve = new Date('2026-12-31T23:59:59+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(nyEve)?.phase, 'eve')
  assert.equal(webRegistry.resolveActiveHoliday(nyEve)?.daysUntil, 1)
  assert.equal(desktopRegistry.resolveActiveHoliday(nyEve)?.phase, 'eve')

  // 2027-01-01 00:00:00 北京时间：元旦正日 active
  const nyActive = new Date('2027-01-01T00:00:00+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(nyActive)?.phase, 'active')
  assert.equal(webRegistry.resolveActiveHoliday(nyActive)?.daysUntil, 0)
  assert.equal(desktopRegistry.resolveActiveHoliday(nyActive)?.phase, 'active')

  // 2027-01-02 23:59:59 北京时间：节后保持期 hold 最后一秒
  const nyHoldLast = new Date('2027-01-02T23:59:59+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(nyHoldLast)?.seasonKey, 'new_year-2027')
  assert.equal(webRegistry.resolveActiveHoliday(nyHoldLast)?.phase, 'hold')
  assert.equal(desktopRegistry.resolveActiveHoliday(nyHoldLast)?.seasonKey, 'new_year-2027')

  // 2027-01-03 00:00:00 北京时间：节后自动恢复默认，下一个指向 2027 春节（2027-02-06）
  const nyExpired = new Date('2027-01-03T00:00:00+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(nyExpired), null)
  assert.equal(desktopRegistry.resolveActiveHoliday(nyExpired), null)
  assert.equal(webRegistry.resolveNextUpcomingHoliday(nyExpired)?.seasonKey, 'spring_festival-2027')
  assert.equal(webRegistry.resolveNextUpcomingHoliday(nyExpired)?.peakDate, '2027-02-06')
})

test('农历春节长假窗口、中秋国庆同日优先级与禁用/提前天数覆盖', () => {
  // 2027 春节为 2027-02-06，前 3 天 02-03 开启，节后保持 6 天到 02-12 23:59:59，02-13 00:00:00 恢复
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2027-02-02T23:59:59+08:00')), null)
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2027-02-03T00:00:00+08:00'))?.seasonKey, 'spring_festival-2027')
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2027-02-05T12:00:00+08:00'))?.phase, 'eve')
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2027-02-06T12:00:00+08:00'))?.phase, 'active')
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2027-02-12T23:59:59+08:00'))?.phase, 'hold')
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2027-02-13T00:00:00+08:00')), null)

  // 中秋与国庆同一天（2020-10-01、2031-10-01）：中秋优先级 95 > 国庆 92
  for (const day of ['2020-10-01T10:00:00+08:00', '2031-10-01T10:00:00+08:00']) {
    const dt = new Date(day)
    assert.equal(webRegistry.resolveActiveHoliday(dt)?.def.id, 'mid_autumn')
    assert.equal(desktopRegistry.resolveActiveHoliday(dt)?.def.id, 'mid_autumn')
  }

  // 禁用名单：2026-12-26 禁用圣诞后不激活且下一节日回退到元旦 2027
  const dec26 = new Date('2026-12-26T12:00:00+08:00')
  assert.equal(webRegistry.resolveActiveHoliday(dec26, ['christmas'], 3), null)
  assert.equal(webRegistry.resolveNextUpcomingHoliday(dec26, ['christmas'], 3)?.seasonKey, 'new_year-2027')
  assert.equal(desktopRegistry.resolveActiveHoliday(dec26, ['christmas'], 3), null)
  assert.equal(desktopRegistry.resolveNextUpcomingHoliday(dec26, ['christmas'], 3)?.seasonKey, 'new_year-2027')

  // 提前天数覆盖：leadDays=5 时 2026-12-27 已提前命中元旦
  assert.equal(webRegistry.resolveActiveHoliday(new Date('2026-12-27T00:00:00+08:00'), [], 5)?.seasonKey, 'new_year-2027')
  assert.equal(desktopRegistry.resolveActiveHoliday(new Date('2026-12-27T00:00:00+08:00'), [], 5)?.seasonKey, 'new_year-2027')
})

test('桌面端状态机：跨季重新提示、接受后节后自动恢复、旧配置迁移与手动模式锁定', () => {
  const basePrefs = {
    seasonalMode: 'auto',
    seasonalThemeId: '',
    seasonalPromptEnabled: true,
    seasonalDecorations: true,
    seasonalFullTheme: true,
    seasonalSnowfall: true,
    seasonalAcceptedSeason: '',
    seasonalDismissedSeason: '',
    seasonalLastVersion: '0.2.42',
  }

  // 曾接受 christmas-2026，跨到 2026-12-29 元旦窗口时不应串季，必须重新提示 new_year-2027
  const crossSeason = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalAcceptedSeason: 'christmas-2026' },
    { now: new Date('2026-12-29T09:00:00+08:00') },
  )
  assert.equal(crossSeason.seasonKey, 'new_year-2027')
  assert.equal(crossSeason.active, false)
  assert.equal(crossSeason.skinId, 'default')
  assert.equal(crossSeason.shouldPrompt, true)

  // 接受 new_year-2027 后在窗口内完整生效
  const acceptedNY = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalAcceptedSeason: 'new_year-2027' },
    { now: new Date('2027-01-01T12:00:00+08:00') },
  )
  assert.equal(acceptedNY.active, true)
  assert.equal(acceptedNY.skinId, 'new_year')
  assert.equal(acceptedNY.decorId, 'new_year')
  assert.equal(acceptedNY.fxPreset, 'fireworks')
  assert.equal(acceptedNY.shouldPrompt, false)

  // 节后 2027-01-03 00:00:00 北京时间自动恢复默认皮肤并标记 expiredAuto
  const restored = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalAcceptedSeason: 'new_year-2027' },
    { now: new Date('2027-01-03T00:00:00+08:00') },
  )
  assert.equal(restored.inWindow, false)
  assert.equal(restored.active, false)
  assert.equal(restored.expiredAuto, true)
  assert.equal(restored.skinId, 'default')
  assert.equal(restored.decorId, 'none')
  assert.equal(restored.fxPreset, 'off')
  assert.equal(restored.shouldPrompt, false)

  // 同季暂不后不再提示，但升级新版本时可重新提示一次
  const dismissedSame = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalDismissedSeason: 'new_year-2027' },
    { now: new Date('2026-12-30T10:00:00+08:00'), appVersion: '0.2.42', justUpdated: false },
  )
  assert.equal(dismissedSame.shouldPrompt, false)
  const dismissedUpgraded = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalDismissedSeason: 'new_year-2027' },
    { now: new Date('2026-12-30T10:00:00+08:00'), appVersion: '0.2.43', justUpdated: true },
  )
  assert.equal(dismissedUpgraded.shouldPrompt, true)

  // 关闭提示开关或模式设为 off 时不提示不生效
  assert.equal(
    desktopSeasonal.resolveSeasonalState(
      { ...basePrefs, seasonalPromptEnabled: false },
      { now: new Date('2026-12-30T10:00:00+08:00') },
    ).shouldPrompt,
    false,
  )
  const offState = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalMode: 'off', seasonalAcceptedSeason: 'new_year-2027' },
    { now: new Date('2027-01-01T12:00:00+08:00') },
  )
  assert.equal(offState.active, false)
  assert.equal(offState.shouldPrompt, false)
  assert.equal(offState.skinId, 'default')

  // 兼容旧版 seasonalMode: "christmas" -> manual + christmas，且节后仍保持
  const legacy = desktopSeasonal.resolveSeasonalState(
    { ...basePrefs, seasonalMode: 'christmas', seasonalThemeId: '' },
    { now: new Date('2027-01-03T12:00:00+08:00') },
  )
  assert.equal(legacy.mode, 'manual')
  assert.equal(legacy.active, true)
  assert.equal(legacy.skinId, 'christmas')
  assert.equal(legacy.decorId, 'christmas')
  assert.equal(legacy.fxPreset, 'snow')
})

test('官网状态解析：auto_apply、访客优先、prompt_only 接受、节后恢复与预览参数覆盖', { skip: !hasOfficialState }, () => {
  memStorage.clear()
  globalThis.location.search = ''

  // 重置访客偏好
  officialState.setOfficialVisitorHolidayPref('follow')
  officialState.setOfficialSeasonal({
    enabled: true,
    strategy: 'auto_apply',
    mode: 'auto',
    inWindow: true,
    active: true,
    expiredAuto: false,
    holidayId: 'new_year',
    holidayName: '元旦',
    themeLabel: '星芒元旦',
    fxPreset: 'fireworks',
    decor: true,
    fullTheme: true,
    snowfall: true,
    effects: true,
    seasonKey: 'new_year-2027',
    greeting: '距元旦还有 3 天 · 换上星芒新年主题',
    endsAt: '2027-01-02T23:59:59+08:00',
  })

  // 1) 默认 auto_apply 自动全站换肤并弹提示条
  const autoView = officialState.resolveOfficialSeasonalState()
  assert.equal(autoView.skinId, 'new_year')
  assert.equal(autoView.decorId, 'new_year')
  assert.equal(autoView.fxPreset, 'fireworks')
  assert.equal(autoView.bannerMode, 'auto_apply')
  assert.equal(autoView.showBanner, true)

  // 2) 访客关闭提示条：保留皮肤、隐藏提示条
  officialState.dismissOfficialHolidayBanner('new_year-2027')
  const dismissedAuto = officialState.resolveOfficialSeasonalState()
  assert.equal(dismissedAuto.skinId, 'new_year')
  assert.equal(dismissedAuto.showBanner, false)

  // 3) 访客点击「切回默认」：优先于站点 auto_apply
  officialState.setOfficialVisitorHolidayPref('off')
  const visitorOff = officialState.resolveOfficialSeasonalState()
  assert.equal(visitorOff.skinId, 'default')
  assert.equal(visitorOff.decorId, 'none')
  assert.equal(visitorOff.fxPreset, 'off')
  assert.equal(visitorOff.showBanner, false)

  // 4) URL 预览参数优先级高于访客 off，且不串用当前线上的另一节日到期时间
  globalThis.location.search = '?previewHoliday=christmas&mode=prompt'
  const previewPrompt = officialState.resolveOfficialSeasonalState()
  assert.equal(previewPrompt.skinId, 'default')
  assert.equal(previewPrompt.bannerMode, 'prompt_only')
  assert.equal(previewPrompt.showBanner, true)
  assert.equal(previewPrompt.endsAt, '')
  globalThis.location.search = ''

  // 5) 访客手动锁定春节覆盖站点元旦
  officialState.setOfficialVisitorHolidayPref('manual', 'spring_festival')
  const visitorManual = officialState.resolveOfficialSeasonalState()
  assert.equal(visitorManual.skinId, 'spring_festival')
  assert.equal(visitorManual.fxPreset, 'lantern')
  assert.equal(visitorManual.showBanner, false)

  // 6) prompt_only 模式：默认不换肤仅提示，接受后生效
  officialState.setOfficialVisitorHolidayPref('follow')
  // 清空 dismissedSeason
  officialState.officialVisitorHolidayPref.value = { mode: 'follow' }
  officialState.setOfficialSeasonal({
    enabled: true,
    strategy: 'prompt_only',
    mode: 'auto',
    inWindow: true,
    active: false,
    promptOnly: true,
    expiredAuto: false,
    holidayId: 'new_year',
    seasonKey: 'new_year-2027',
    decor: true,
    fullTheme: true,
    effects: true,
    snowfall: true,
  })
  const promptBefore = officialState.resolveOfficialSeasonalState()
  assert.equal(promptBefore.skinId, 'default')
  assert.equal(promptBefore.bannerMode, 'prompt_only')
  assert.equal(promptBefore.showBanner, true)

  officialState.acceptOfficialHolidayBanner('new_year-2027')
  const promptAfter = officialState.resolveOfficialSeasonalState()
  assert.equal(promptAfter.skinId, 'new_year')
  assert.equal(promptAfter.decorId, 'new_year')
  assert.equal(promptAfter.fxPreset, 'fireworks')
  assert.equal(promptAfter.showBanner, false)

  // 7) 节后后端返回过期恢复态时，跟随模式自动恢复默认
  officialState.setOfficialSeasonal({
    enabled: true,
    strategy: 'auto_apply',
    mode: 'auto',
    inWindow: false,
    active: false,
    expiredAuto: true,
    holidayId: '',
    seasonKey: '',
  })
  const afterSeason = officialState.resolveOfficialSeasonalState()
  assert.equal(afterSeason.skinId, 'default')
  assert.equal(afterSeason.decorId, 'none')
  assert.equal(afterSeason.fxPreset, 'off')
  assert.equal(afterSeason.showBanner, false)
})
