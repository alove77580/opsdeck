<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。2026-11-04 增加“海风”动效：裙摆与发尾的风吹位移、阵风倾身、风线、浮沫与脚下水波。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { performanceMode } from './performanceMode'

const props = defineProps<{ src: string; label: string; waiting?: boolean; waving?: boolean; subtle?: boolean }>()
const emit = defineEmits<{ ready: []; failed: [] }>()
const host = ref<HTMLElement | null>(null)
const visible = ref(false)
const hidden = ref(document.hidden)
const failed = ref(false)
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
// 系统减少动态效果或性能模式时，形象静止不飘动。
const systemStill = ref(reduced.matches)
const still = computed(() => systemStill.value || performanceMode.value)
let observer: IntersectionObserver | undefined
function visibility() { hidden.value = document.hidden }
function motionChanged() { systemStill.value = reduced.matches }
function unavailable() { failed.value = true; emit('failed') }
onMounted(() => {
  observer = new IntersectionObserver(entries => { visible.value = entries.some(entry => entry.isIntersecting) })
  if (host.value) { observer.observe(host.value) }
  document.addEventListener('visibilitychange', visibility)
  reduced.addEventListener('change', motionChanged)
})
onUnmounted(() => { observer?.disconnect(); document.removeEventListener('visibilitychange', visibility); reduced.removeEventListener('change', motionChanged) })
</script>
<template>
  <span ref="host" class="photo-avatar" :class="{ subtle: props.subtle, paused: !visible || hidden, still, waiting: props.waiting, waving: props.waving }" role="img" :aria-label="label">
    <span v-if="failed" class="photo-avatar-error">形象加载失败</span>
    <template v-else>
      <span class="photo-avatar-attention">
        <span class="photo-avatar-sway">
          <span class="photo-avatar-breath">
            <!-- 上半身保持清晰，下半身用带风吹位移的副本，两层在腰部渐变衔接 -->
            <img class="photo-avatar-base" :src="src" alt="" draggable="false" @load="emit('ready')" @error="unavailable" />
            <img v-if="!still && !subtle" class="photo-avatar-wind" :src="src" alt="" draggable="false" />
          </span>
        </span>
      </span>
      <svg v-if="!subtle" class="photo-avatar-fx" viewBox="0 0 100 300" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <ellipse class="fx-ripple" cx="50" cy="292" rx="30" ry="5" />
        <ellipse class="fx-ripple fx-ripple-late" cx="50" cy="292" rx="30" ry="5" />
        <path class="fx-streak" d="M-30 118c30-10 60 8 92-2s40-10 64-4" pathLength="100" />
        <path class="fx-streak fx-streak-2" d="M-24 188c26-8 52 6 84-2s44-8 66-2" pathLength="100" />
        <path class="fx-streak fx-streak-3" d="M-20 68c18-6 40 4 60-2" pathLength="100" />
        <circle class="fx-bubble" cx="16" cy="250" r="2.6" />
        <circle class="fx-bubble fx-bubble-2" cx="84" cy="230" r="2" />
        <circle class="fx-bubble fx-bubble-3" cx="76" cy="270" r="3" />
        <circle class="fx-bubble fx-bubble-4" cx="26" cy="210" r="1.8" />
        <g class="fx-sparkle"><path d="M86 40l2-5 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" /><path d="M12 64l1.4-3.6 1.4 3.6 3.6 1.4-3.6 1.4-1.4 3.6-1.4-3.6-3.6-1.4 3.6-1.4Z" /></g>
      </svg>
    </template>
  </span>
</template>
<style scoped>
.photo-avatar{display:block;width:100%;height:100%;position:relative;pointer-events:none;user-select:none}
.photo-avatar-attention,.photo-avatar-sway,.photo-avatar-breath{position:absolute;inset:0;display:block;transform-origin:50% 96%}
.photo-avatar-attention{transition:transform var(--d-snap,180ms) var(--ease-out,cubic-bezier(.23,1,.32,1))}
/* 常态静止零 GPU 合成开销，仅在悬停、任务等待或打招呼时播放呼吸与轻风动画 */
.photo-avatar-breath{animation:none}
.photo-avatar-breath img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain}
.photo-avatar-base{-webkit-mask-image:linear-gradient(#000 22%,transparent 46%);mask-image:linear-gradient(#000 22%,transparent 46%)}
/* 下半身使用合成变换模拟海风，避免逐帧改写 SVG 噪声与位移滤镜。 */
.photo-avatar-wind{transform-origin:50% 28%;animation:none;-webkit-mask-image:linear-gradient(transparent 22%,#000 46%);mask-image:linear-gradient(transparent 22%,#000 46%)}
:global(.assistant-launcher:hover) .photo-avatar-breath,:global(.appearance-preview:hover) .photo-avatar-breath,.waiting .photo-avatar-breath,.waving .photo-avatar-breath{animation:photo-breath 4.5s cubic-bezier(.77,0,.175,1) infinite}
:global(.assistant-launcher:hover) .photo-avatar-wind,:global(.appearance-preview:hover) .photo-avatar-wind,.waiting .photo-avatar-wind,.waving .photo-avatar-wind{animation:photo-cloth 7s ease-in-out infinite}
.subtle .photo-avatar-base,.still .photo-avatar-base{-webkit-mask-image:none;mask-image:none}
/* 打招呼时轻跳一下 */
.waving .photo-avatar-attention{animation:photo-hop .9s cubic-bezier(.3,.7,.4,1) 2}
/* 环境动效：常态暂停，悬停或交互态时开启，避免桌面闲置时持续 60fps 合成 */
.photo-avatar-fx{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.fx-ripple{fill:none;stroke:#7FB7DD;stroke-width:1.4;opacity:0;transform-box:fill-box;transform-origin:center;animation:photo-ripple 3.6s ease-out infinite;animation-play-state:paused}
.fx-ripple-late{animation-delay:1.8s}
.fx-streak{fill:none;stroke:#9CCBEA;stroke-width:1.3;stroke-linecap:round;stroke-dasharray:26 100;stroke-dashoffset:26;opacity:0;animation:photo-streak 7s ease-in-out infinite;animation-play-state:paused}
.fx-streak-2{stroke-width:1;animation-delay:.5s}
.fx-streak-3{stroke:#fff;stroke-width:.9;animation-delay:.9s}
.fx-bubble{fill:#E8F4FC;stroke:#8CC3E6;stroke-width:.6;opacity:0;transform-box:fill-box;animation:photo-bubble 5.2s ease-in infinite;animation-play-state:paused}
:global(.assistant-launcher:hover) .photo-avatar-fx *,:global(.appearance-preview:hover) .photo-avatar-fx *,.waiting .photo-avatar-fx *,.waving .photo-avatar-fx *{animation-play-state:running}
.fx-bubble-2{animation-delay:1.3s}
.fx-bubble-3{animation-delay:2.6s}
.fx-bubble-4{animation-delay:3.9s}
.waiting .fx-bubble{animation-duration:2.8s}
.fx-sparkle{display:none}
.fx-sparkle path{fill:#FFD66B;transform-box:fill-box;transform-origin:center;animation:photo-twinkle 1.6s ease-in-out 2 both}
.fx-sparkle path:nth-child(2){fill:#9CCBEA;animation-delay:.4s}
.waving .fx-sparkle{display:inline}
.paused .photo-avatar-wind,.paused .photo-avatar-breath,.paused .photo-avatar-attention,.paused .photo-avatar-fx *{animation-play-state:paused}
.still .photo-avatar-breath,.still .photo-avatar-attention{animation:none!important;transform:none!important}.still .photo-avatar-fx{display:none}
.photo-avatar-error{position:absolute;inset:0;display:grid;place-items:center;font-size:10px;color:var(--muted)}
@keyframes photo-cloth{0%,100%{transform:skewX(-.25deg) scaleX(1)}50%{transform:skewX(.65deg) scaleX(1.008)}}
@keyframes photo-breath{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-.25%) scale(1.004,1.007)}}
@keyframes photo-hop{0%,100%{transform:translateY(0)}40%{transform:translateY(-4%)}70%{transform:translateY(0) scaleY(.985)}}
@keyframes photo-ripple{0%{opacity:.55;transform:scale(.45)}100%{opacity:0;transform:scale(1.25)}}
/* 0% 与 50% 对应阵风最弱与最强，风线在阵风增强时从左向右掠过 */
@keyframes photo-streak{0%,20%{opacity:0;stroke-dashoffset:26}35%{opacity:.75}62%{opacity:0;stroke-dashoffset:-100}100%{opacity:0;stroke-dashoffset:-100}}
@keyframes photo-bubble{0%{opacity:0;transform:translate(0,0) scale(.6)}15%{opacity:.8}100%{opacity:0;transform:translate(6px,-90px) scale(1.1)}}
@keyframes photo-twinkle{0%,100%{opacity:0;transform:scale(.4) rotate(0)}50%{opacity:1;transform:scale(1) rotate(45deg)}}
@media(hover:hover) and (pointer:fine){:global(.assistant-launcher:hover) .photo-avatar-attention,:global(.appearance-preview:hover) .photo-avatar-attention{transform:translateY(-1%) rotate(-1deg)}}
@media(prefers-reduced-motion:reduce){.photo-avatar *{animation:none!important}.photo-avatar-attention{transition:none;transform:none!important}.photo-avatar-fx{display:none}}
</style>
