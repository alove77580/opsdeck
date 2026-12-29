<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
import { onMounted, onUnmounted, ref } from 'vue'
import { openExternalUrl, PROJECT_GITHUB_URL } from './desktopClient'
const visible = ref(false)
let deferred: ReturnType<typeof setInterval> | undefined
function show() {
  clearInterval(deferred)
  // 等待当前对话框结束，避免在确认操作或设置页中抢占用户注意力。
  if (document.querySelector('[aria-modal="true"]')) {
    deferred = setInterval(() => { if (!document.querySelector('[aria-modal="true"]')) { clearInterval(deferred); visible.value = true } }, 1000)
  } else visible.value = true
}
function support() { visible.value = false; void openExternalUrl(PROJECT_GITHUB_URL) }
onMounted(() => window.addEventListener('yunduo:star-reminder', show))
onUnmounted(() => { clearInterval(deferred); window.removeEventListener('yunduo:star-reminder', show) })
</script>

<template>
  <aside v-if="visible" class="desktop-star-prompt" role="status" aria-label="支持云舵">
    <strong>喜欢云舵的话，送我们一颗 Star 吧</strong>
    <p>你的支持是我们继续完善云舵的动力。这条提醒只出现一次。</p>
    <div><button type="button" class="desktop-secondary" @click="visible = false">关闭提醒</button><button type="button" class="desktop-primary" @click="support">去 GitHub 点 Star ↗</button></div>
  </aside>
</template>
