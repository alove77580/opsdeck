// 作者：Lethe；创建日期：2026-10-12。
import { createApp, defineAsyncComponent, defineComponent, h, onMounted, onUnmounted, ref } from 'vue'
// 性能模式需在首屏渲染前生效，避免先播放一轮动画。
import './performanceMode'
import { desktopEnvironment } from './desktopDownload.mjs'

// 仅在真正进入工作台或桌面助手时才加载工作台全量 CSS 与液态玻璃脚本，避免阻塞官网首屏。
let workspaceStylesPromise: Promise<unknown> | undefined
function loadWorkspaceStyles() {
  if (!workspaceStylesPromise) workspaceStylesPromise = import('./workspaceStyles')
  return workspaceStylesPromise
}

const App = defineAsyncComponent(() => Promise.all([loadWorkspaceStyles(), import('./App.vue')]).then(([, mod]) => mod.default))
const OfficialShell = defineAsyncComponent(() => import('virtual:official-shell'))

function isOfficialRoutePath(pathname: string) {
  const normalized = pathname.replace(/\/$/, '') || '/'
  if (/^\/invite\/[^/]+$/.test(normalized)) return true
  if (normalized === '/desktop/authorize') return true
  if (normalized === '/plugins' || normalized === '/pricing' || normalized === '/changelog' || normalized === '/community') return true
  if (normalized === '/console' || normalized.startsWith('/console/')) return true
  if (normalized === '/admin' || normalized.startsWith('/admin/')) return true
  return false
}

function shouldEnterWebApp() {
  if (!__OPSDECK_OFFICIAL_ENABLED__) return true
  // 官网路由优先保留官网壳层，避免桌面环境标识或查询参数误把官网跳入工作台。
  const officialPath = (location.pathname || '/').replace(/\/$/, '') || '/'
  if (/^\/invite\/[^/]+$/.test(officialPath) || officialPath === '/desktop/authorize') return false
  // 私有部署由服务端标记直接进入工作台，保留旧桌面根地址连接及原查询参数。
  if (document.querySelector('meta[name="opsdeck-workspace-only"]')?.getAttribute('content') === 'true') return true
  if (desktopEnvironment(navigator).desktop) return true
  const path = location.pathname || '/'
  if (path.startsWith('/web') || path.startsWith('/app')) return true
  // 明确的官网子路径不受工作台查询参数影响。
  if (isOfficialRoutePath(path)) return false
  const params = new URLSearchParams(location.search)
  for (const key of ['log', 'server', 'view', 'tab', 'workspace', 'task']) {
    if (params.has(key)) return true
  }
  return false
}

const WebEntryRoot = defineComponent({
  setup() {
    const inWeb = ref(shouldEnterWebApp())
    function sync() {
      inWeb.value = shouldEnterWebApp()
    }
    function enterWeb() {
      if (!location.pathname.startsWith('/web')) {
        history.pushState({}, '', '/web')
      }
      inWeb.value = true
    }
    onMounted(() => window.addEventListener('popstate', sync))
    onUnmounted(() => window.removeEventListener('popstate', sync))
    return () => (!__OPSDECK_OFFICIAL_ENABLED__ || inWeb.value ? h(App) : h(OfficialShell, { onEnterWeb: enterWeb }))
  }
})

if (window.opsdeckAssistant && ['pet', 'chat'].includes(window.opsdeckAssistant.role)) {
  void Promise.all([loadWorkspaceStyles(), import('./DesktopAssistant.vue')]).then(([, { default: DesktopAssistant }]) => {
    createApp(DesktopAssistant).mount('#app')
  })
} else {
  createApp(WebEntryRoot).mount('#app')
}
