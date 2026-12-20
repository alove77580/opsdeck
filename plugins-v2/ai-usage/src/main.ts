// 作者：Lethe；创建日期：2026-12-12。
import { createApp } from 'vue'
import App from './App.vue'
import '../../shared/base.css'
import '../../shared/glass.css'
if (new URLSearchParams(location.search).get('window') === 'floating') document.documentElement.dataset.rustFloating = '1'
createApp(App).mount('#app')
