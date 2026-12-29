// 作者：Lethe；创建日期：2026-10-26。
import { driver, type Driver } from 'driver.js'
import 'driver.js/dist/driver.css'
import './tour.css'
import { pageTours } from './steps'

// 改为 true 后，仅完整看完才记入本地存储；跳过不记，按账号、页面和教程版本隔离。
export const onlyOnce = false
// 可选强约束：改为 true，点击当前高亮目标后才解锁“下一步”（键盘也不能绕过）。
// 点击仍执行原业务事件；导航类目标会正常切页并结束教程，禁用控件不设点击门槛。
// 可在某一步添加 data: { requireTargetClick: false }，豁免导航、切环境等步骤。
const strictMode = false
let activeTour: Driver | undefined

export function stopTour() { activeTour?.destroy() }
export function hasTour(page: string) { return !!pageTours[page]?.length }

export function startTour(page: string, onMessage: (message: string) => void, accountId = 'local') {
  const steps = pageTours[page]
  if (!steps?.length) { onMessage('当前页面教程正在准备中'); return }
  const storageKey = `autoship:tour:v1:${accountId}:${page}`
  if (onlyOnce) {
    try {
      if (localStorage.getItem(storageKey) === 'completed') { onMessage('你已完成本页教程'); return }
    } catch { /* 存储被禁用时，本次教程仍可使用。 */ }
  }
  // 缺少目标时明确反馈，避免显示无高亮的悬空步骤或静默遗漏步骤。
  if (steps.some(step => typeof step.element === 'string' && !document.querySelector(step.element))) {
    onMessage('页面尚未准备好，请稍后再启动教程'); return
  }
  stopTour()
  let unlocked = true
  let removeTargetListener: (() => void) | undefined
  const tour = driver({
    steps,
    animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    smoothScroll: false,
    overlayColor: '#000000', overlayOpacity: 0.28,
    stagePadding: 7, stageRadius: 12,
    popoverClass: 'autoship-tour', popoverOffset: 14,
    allowClose: false,
    overlayClickBehavior: 'none',
    // 默认阅读教程时不触发业务操作，退出后由驱动库还原目标交互。
    disableActiveInteraction: !strictMode,
    showButtons: ['previous', 'next'],
    showProgress: true, progressText: '{{current}} / {{total}}',
    prevBtnText: '上一步', nextBtnText: '下一步', doneBtnText: '完成',
    onHighlightStarted(element, step) {
      removeTargetListener?.()
      unlocked = !strictMode || step.data?.requireTargetClick === false || !element || element.matches(':disabled')
      if (!unlocked && element) {
        const unlock = () => {
          unlocked = true
          const button = tour.getState().popover?.nextButton as HTMLButtonElement | undefined
          if (button) { button.disabled = false; button.classList.remove('driver-popover-btn-disabled'); button.removeAttribute('title') }
        }
        // 捕获监听只解锁，不取消冒泡、不覆盖原来的点击处理器。
        element.addEventListener('click', unlock, { capture: true, once: true })
        removeTargetListener = () => element.removeEventListener('click', unlock, true)
      }
    },
    onPopoverRender(popover) {
      popover.nextButton.disabled = !unlocked
      popover.nextButton.classList.toggle('driver-popover-btn-disabled', !unlocked)
      if (!unlocked) popover.nextButton.title = '请先点击高亮目标'
      // 首步也保留“上一步”，禁用即可，保持提示卡片布局一致。
      popover.previousButton.style.display = 'inline-block'
      popover.previousButton.disabled = tour.isFirstStep()
      const skip = document.createElement('button')
      skip.type = 'button'
      skip.className = 'autoship-tour-skip'
      skip.textContent = '跳过教程'
      skip.addEventListener('click', () => tour.destroy())
      popover.footer.insertBefore(skip, popover.footerButtons)
    },
    onNextClick() { if (unlocked) tour.moveNext() },
    onDoneClick() {
      if (!unlocked) return
      if (onlyOnce) {
        try { localStorage.setItem(storageKey, 'completed') } catch { /* 存储不可用时仍正常完成教程。 */ }
      }
      tour.destroy()
      onMessage('新手教程已结束，你可以开始使用云舵发布平台')
    },
    onDeselected() { removeTargetListener?.(); removeTargetListener = undefined },
    onDestroyed() {
      removeTargetListener?.()
      if (activeTour === tour) activeTour = undefined
    },
  })
  activeTour = tour
  tour.drive()
}
