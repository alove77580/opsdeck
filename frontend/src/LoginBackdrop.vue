<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-04。
// 登录页背景：缓慢漂移的极光光晕 + 网格 + “部署拓扑”节点连线，连线上有数据包流动，暗示发布链路。
// 指针移动时在所属 .login-shell 上写入 --mx/--my（像素）与 --px/--py（-1~1），供聚光灯、卡片描边与轻微视差使用。
// 系统开启“减少动态效果”时不跟踪指针，CSS 侧也会停掉所有循环动画。
// 2026-11-12：叠加懒加载的 WebGL 星空（LoginStarfield.vue），就绪后接替 SVG 拓扑与网格；加载失败时保持原背景。
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { isReduced } from './motion'
import { performanceMode } from './performanceMode'

const LoginStarfield = defineAsyncComponent(() => import('./LoginStarfield.vue'))
const root = ref<HTMLElement | null>(null)
// 星空状态：idle 未就绪、ready 已接管、failed 已降级到 CSS/SVG 背景。
const starfield = ref<'idle' | 'ready' | 'failed'>('idle')
// 节点坐标基于 1600×1000 的 viewBox，刻意避开中间卡片所在区域。
const nodes = [
  [180, 220], [420, 140], [300, 480], [150, 760], [470, 830], [800, 80],
  [1180, 160], [1430, 300], [1300, 590], [1460, 820], [1110, 870], [820, 935],
] as const
const edges = [[0, 1], [0, 2], [1, 2], [2, 3], [3, 4], [2, 4], [1, 5], [5, 6], [6, 7], [7, 8], [6, 8], [8, 9], [9, 10], [8, 10], [10, 11], [4, 11]] as const
// 只有部分连线跑数据包，保持画面安静；时长与延迟错开，避免整齐划一的机械感。
const packets = [
  { edge: 0, dur: 5.5, delay: 0 }, { edge: 3, dur: 7, delay: 1.8 }, { edge: 6, dur: 6.5, delay: 3.2 },
  { edge: 7, dur: 6, delay: .6 }, { edge: 9, dur: 7.5, delay: 2.4 }, { edge: 12, dur: 6.2, delay: 4.1 },
  { edge: 15, dur: 8, delay: 1.1 }, { edge: 2, dur: 6.8, delay: 5 },
]
const linePath = (index: number) => {
  const [from, to] = edges[index]
  return `M${nodes[from][0]} ${nodes[from][1]}L${nodes[to][0]} ${nodes[to][1]}`
}

let frame = 0
let pending: PointerEvent | undefined
function apply() {
  frame = 0
  const shell = root.value?.parentElement
  if (!shell || !pending) return
  const { clientX: x, clientY: y } = pending
  shell.style.setProperty('--mx', `${x}px`)
  shell.style.setProperty('--my', `${y}px`)
  shell.style.setProperty('--px', (x / innerWidth * 2 - 1).toFixed(3))
  shell.style.setProperty('--py', (y / innerHeight * 2 - 1).toFixed(3))
}
function track(event: PointerEvent) {
  if (event.pointerType === 'touch') return
  pending = event
  if (!frame) frame = requestAnimationFrame(apply)
}
onMounted(() => { if (!isReduced()) window.addEventListener('pointermove', track, { passive: true }) })
onBeforeUnmount(() => { window.removeEventListener('pointermove', track); cancelAnimationFrame(frame) })
</script>

<template>
  <div ref="root" class="login-backdrop" :class="{ 'is-webgl': starfield === 'ready' && !performanceMode }" aria-hidden="true">
    <!-- 性能模式下不加载 WebGL 星空，保留静态 CSS 背景。 -->
    <LoginStarfield v-if="starfield !== 'failed' && !performanceMode" @ready="starfield = 'ready'" @failed="starfield = 'failed'" />
    <div class="login-aurora"><i></i><i></i><i></i></div>
    <div class="login-grid"></div>
    <svg class="login-topology" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
      <g class="topology-edges"><path v-for="(_, index) in edges" :key="index" :d="linePath(index)" /></g>
      <g class="topology-packets">
        <path v-for="packet in packets" :key="packet.edge" :d="linePath(packet.edge)" pathLength="100" :style="{ animationDuration: `${packet.dur}s`, animationDelay: `${packet.delay}s` }" />
      </g>
      <g v-for="([x, y], index) in nodes" :key="index" class="topology-node" :style="{ '--delay': `${(index * 0.73) % 4}s` }">
        <circle class="node-halo" :cx="x" :cy="y" r="4" />
        <circle class="node-core" :cx="x" :cy="y" r="3" />
      </g>
    </svg>
    <div class="login-spot"></div>
  </div>
</template>
