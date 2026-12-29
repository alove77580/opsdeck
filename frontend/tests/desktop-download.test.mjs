// 作者：Lethe；创建日期：2026-11-10。
import test from 'node:test'
import assert from 'node:assert/strict'
import { desktopEnvironment, maySuggestDesktop } from '../src/desktopDownload.mjs'

test('自动识别 Windows 与 Mac，避免将 iPad 误判为 Mac', () => {
  assert.equal(desktopEnvironment({ userAgent: 'Windows NT 10.0', platform: 'Win32' }).platform, 'windows')
  assert.equal(desktopEnvironment({ userAgent: 'Macintosh; Intel Mac OS X', platform: 'MacIntel' }).platform, 'mac')
  assert.equal(desktopEnvironment({ userAgentData: { platform: 'Windows' } }).platform, 'windows')
  assert.equal(desktopEnvironment({ platform: 'MacIntel', maxTouchPoints: 5 }).platform, null)
  assert.equal(desktopEnvironment({ userAgent: 'Android', platform: 'Linux' }).platform, null)
})
test('桌面客户端不重复引导，缺包不自动提示，稍后提醒七天内有效', () => {
  assert.equal(desktopEnvironment({ userAgent: 'OpsDeckDesktop/0.1.3 Windows' }).desktop, false)
  assert.equal(maySuggestDesktop({ desktop: true, platform: 'windows' }, true, null), false)
  assert.equal(maySuggestDesktop({ desktop: false, platform: 'mac' }, false, null), false)
  assert.equal(maySuggestDesktop({ desktop: false, platform: 'windows' }, true, 200, 100), false)
  assert.equal(maySuggestDesktop({ desktop: false, platform: 'windows' }, true, 200, 201), true)
})
