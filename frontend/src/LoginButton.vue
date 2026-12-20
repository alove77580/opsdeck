<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-22。
// 2026-11-04：去掉“按钮收拢 + 圆环描线”的成功动画，改为按钮内直接显示“登录成功”并短暂停留，
// succeed() 仍返回 Promise，父组件等待它结束后再进入工作台。
import { onBeforeUnmount, ref } from 'vue'
import Icon from './Icon.vue'
import { isReduced } from './motion'

defineProps<{ loading: boolean }>()
const succeeded = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let complete: (() => void) | undefined

function settle() {
  clearTimeout(timer); timer = undefined
  complete?.(); complete = undefined
}
function succeed() {
  settle()
  succeeded.value = true
  if (document.hidden || isReduced()) return Promise.resolve()
  return new Promise<void>(resolve => {
    complete = resolve
    // 停留时长需覆盖对勾描线动画（350ms），让用户看清成功状态。
    timer = setTimeout(settle, 550)
  })
}
function reset() {
  settle()
  succeeded.value = false
}
defineExpose({ succeed, reset })
onBeforeUnmount(settle)
</script>

<template>
  <button type="submit" class="primary wide login-submit" :class="{ 'is-success': succeeded }" :disabled="loading || succeeded" :aria-busy="loading && !succeeded">
    <template v-if="succeeded"><Icon name="check" :size="16" />登录成功</template>
    <template v-else><span v-if="loading" class="spinner" aria-hidden="true"></span>{{ loading ? '正在登录' : '登录' }}</template>
    <span class="sr-only" role="status">{{ succeeded ? '登录成功，正在进入工作台' : loading ? '正在验证账号' : '' }}</span>
  </button>
</template>

<style scoped>
/* 2026-11-04：配合登录页重构，按钮加高并使用渐变；悬停时一道高光扫过，成功时底色平滑转绿、对勾描线出现。 */
.login-submit{position:relative;overflow:hidden;min-height:42px;border-radius:9px;font-weight:600;letter-spacing:.5px;
  background:linear-gradient(180deg,var(--accent-hover),var(--accent));box-shadow:0 6px 16px -6px rgb(47 91 183 / .7),inset 0 1px 0 #ffffff2e;
  transition:background-color .3s var(--ease-out),box-shadow .2s var(--ease-out),transform var(--d-press) var(--ease-out)}
.login-submit::after{content:"";position:absolute;inset:0;background:linear-gradient(105deg,transparent 35%,#ffffff38 50%,transparent 65%);transform:translateX(-120%);pointer-events:none}
.login-submit:hover:not(:disabled){box-shadow:0 10px 22px -8px rgb(47 91 183 / .85),inset 0 1px 0 #ffffff2e}
.login-submit:hover:not(:disabled)::after{transform:translateX(120%);transition:transform .75s var(--ease-out)}
.login-submit:active:not(:disabled){transform:translateY(1px)}
.login-submit:disabled{opacity:1;cursor:wait}
.login-submit .spinner{border-color:currentColor;border-top-color:transparent}
.login-submit.is-success{background:var(--ok);box-shadow:0 6px 16px -6px rgb(26 127 75 / .7);cursor:default}
.login-submit.is-success :deep(path){stroke-dasharray:24;stroke-dashoffset:24;animation:check-draw .35s var(--ease-out) forwards}
@keyframes check-draw{to{stroke-dashoffset:0}}
@media (prefers-reduced-motion:reduce){.login-submit.is-success :deep(path){animation:none;stroke-dashoffset:0}}
.sr-only{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
</style>
