import { createApp } from 'vue'
import '../../shared/base.css'
import '../../shared/glass.css'
import '../../shared/winshun.css'
import './arcade.css'
import './skins.css'
import App from './App.vue'
import { initStorageBridge } from './storageBridge'

void initStorageBridge().finally(() => {
  createApp(App).mount('#app')
})
