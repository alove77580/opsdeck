// 作者：Lethe；创建日期：2026-12-11。
import { createApp } from 'vue'
// 性能模式需在首屏渲染前生效，避免先播放一轮动画。
import './performanceMode'
import App from './DesktopRoot.vue'
import './style.css'
import './login.css'
import './opsdeck.css'
import './liquid-glass.css'
import './seasonal-christmas.css'
import './seasonal-holidays.css'
import './ui-effects.css'

createApp(App).mount('#app')
