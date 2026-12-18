<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-13。
// 云舵官网核心动画舞台：参考 Mira 吞吐流水线视觉叙事，左侧 10 个运维/研发场景节点
// 持续向中央「云舵像素核心」发射彩色像素数据流，右侧源源不断弹出云舵安全交付成果卡片。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isEn } from './i18n'

const nodeShortEn: Record<string, string> = {
  site: 'Web',
  jar: 'Docker',
  db: 'Database',
  ssh: 'SSH',
  ai: 'AI Ops',
  work: 'Collab',
  shield: 'Guard',
  schedule: 'Cron',
  notify: 'Alerts',
  plugin: 'Plugins',
}

const cardTitleEn: Record<string, string> = {
  cutover: 'Instant Cutover',
  rollback: 'Auto Rollback',
  sql: 'SQL Migration Guard',
  health: 'Health Checks Pass',
  notify: 'Live Multi-Device Sync',
  zero: 'Isolated Recreate',
  audit: 'Full Audit Trail',
  plugin: 'Ed25519 Signed',
}

const props = withDefaults(defineProps<{
  theme?: 'dark' | 'light'
}>(), {
  theme: 'dark',
})

interface SourceNode {
  id: string
  label: string
  short: string
  color: string
  bg: string
  row: number
  col: number
  // 归一化坐标（相对舞台 1080 x 430）
  cx: number
  cy: number
  badges: string[]
  iconType: 'site' | 'jar' | 'db' | 'ssh' | 'ai' | 'work' | 'shield' | 'schedule' | 'notify' | 'plugin'
}

interface OutputCard {
  id: string
  title: string
  tag: string
  color: string
  accent: string
  tilt: number
  icon: 'cutover' | 'rollback' | 'sql' | 'health' | 'notify' | 'zero' | 'audit' | 'plugin'
}

interface Particle {
  nodeIdx: number
  color: string
  t: number
  speed: number
  size: number
  jitterY: number
  jitterX: number
}

const STAGE_W = 1080
const STAGE_H = 420
const CORE_X = 532
const CORE_Y = 198

const sourceNodes: SourceNode[] = [
  // 第一排（3 个）
  { id: 'site', label: '前端发布', short: '前端', color: '#3b82f6', bg: '#dbeafe', row: 0, col: 0, cx: 122, cy: 84, badges: ['Vue', 'Vite'], iconType: 'site' },
  { id: 'jar', label: 'JAR 容器', short: '容器', color: '#f97316', bg: '#ffedd5', row: 0, col: 1, cx: 230, cy: 84, badges: ['JDK', 'Docker'], iconType: 'jar' },
  { id: 'db', label: '数据库变更', short: '数据库', color: '#10b981', bg: '#d1fae5', row: 0, col: 2, cx: 338, cy: 84, badges: ['MySQL', 'PG'], iconType: 'db' },
  // 第二排（4 个）
  { id: 'ssh', label: 'SSH 终端', short: '终端', color: '#84cc16', bg: '#ecfccb', row: 1, col: 0, cx: 74, cy: 196, badges: ['TTY', 'SFTP'], iconType: 'ssh' },
  { id: 'ai', label: '小柚 AI', short: 'AI 排障', color: '#ec4899', bg: '#fce7f3', row: 1, col: 1, cx: 178, cy: 196, badges: ['日志', 'SQL'], iconType: 'ai' },
  { id: 'work', label: '项目协作', short: '协作', color: '#8b5cf6', bg: '#ede9fe', row: 1, col: 2, cx: 282, cy: 196, badges: ['看板', '验收'], iconType: 'work' },
  { id: 'shield', label: '生产护盾', short: '安全', color: '#2563eb', bg: '#dbeafe', row: 1, col: 3, cx: 386, cy: 196, badges: ['备份', '复核'], iconType: 'shield' },
  // 第三排（3 个）
  { id: 'schedule', label: '定时调度', short: '调度', color: '#06b6d4', bg: '#cffafe', row: 2, col: 0, cx: 122, cy: 308, badges: ['Cron', '队列'], iconType: 'schedule' },
  { id: 'notify', label: '多端通知', short: '通知', color: '#f59e0b', bg: '#fef3c7', row: 2, col: 1, cx: 230, cy: 308, badges: ['托盘', '飞书'], iconType: 'notify' },
  { id: 'plugin', label: '插件生态', short: '插件', color: '#ef4444', bg: '#fee2e2', row: 2, col: 2, cx: 338, cy: 308, badges: ['签名', '热装'], iconType: 'plugin' },
]

const outputDeck: OutputCard[] = [
  { id: 'cutover', title: '秒级无感切流', tag: '零停机上线', color: '#2563eb', accent: '#93c5fd', tilt: -7, icon: 'cutover' },
  { id: 'rollback', title: '自动备份回滚', tag: '异常即刻恢复', color: '#10b981', accent: '#6ee7b7', tilt: 6, icon: 'rollback' },
  { id: 'sql', title: 'SQL 变更护航', tag: '先备份再执行', color: '#7c3aed', accent: '#c4b5fd', tilt: -5, icon: 'sql' },
  { id: 'health', title: '健康检查通过', tag: '就绪探针绿灯', color: '#0ea5e9', accent: '#7dd3fc', tilt: 5, icon: 'health' },
  { id: 'notify', title: '多端实时同步', tag: '托盘 + 站内信', color: '#f59e0b', accent: '#fde68a', tilt: -6, icon: 'notify' },
  { id: 'zero', title: '独立容器重建', tag: '严防误重启', color: '#ec4899', accent: '#f9a8d4', tilt: 7, icon: 'zero' },
  { id: 'audit', title: '全链路审计', tag: '操作完整留痕', color: '#14b8a6', accent: '#99f6e4', tilt: -4, icon: 'audit' },
  { id: 'plugin', title: 'Ed25519 签名', tag: '插件安全分发', color: '#ef4444', accent: '#fca5a5', tilt: 5, icon: 'plugin' },
]

// 中央 18x12 像素云舵徽标矩阵（1 表示主舵形像素点，2 表示核心高亮）
const PIXEL_COLS = 18
const PIXEL_ROWS = 12
const COMPASS_PATTERN = [
  '........22........',
  '.......2112.......',
  '....1...11...1....',
  '...111.1111.111...',
  '....1111221111....',
  '..211122..221112..',
  '..211122..221112..',
  '....1111221111....',
  '...111.1111.111...',
  '....1...11...1....',
  '.......2112.......',
  '........22........',
]

const canvasRef = ref<HTMLCanvasElement | null>(null)
const hoveredNode = ref<string | null>(null)
const reducedMotion = ref(false)
const pixelBars = ref<number[]>(Array.from({ length: PIXEL_COLS }, (_, i) => (i % 3) + 1))

// 先发远端三张，再补近端两张，给标签留出共同的阅读时间。
const targets = [
  { x: 948, y: 172 }, { x: 876, y: 59 }, { x: 910, y: 282 },
  { x: 716, y: 119 }, { x: 720, y: 254 },
]
const interval = 0.145
const cycle = 2.45
const flyingCards = ref(targets.map((_, i) => ({ card: outputDeck[i]! })))
const layer = ref<HTMLElement | null>(null)
const engine = ref<HTMLElement | null>(null)
let elapsed = cycle - 0.32
let rafId: number | null = null
let lastFrame = 0
let particles: Particle[] = []
let spawnAcc = 0
let barAcc = 0

// 卡片坐标和画布使用同一套比例，逐帧只更新合成属性。
function animateDelivery(ctx: CanvasRenderingContext2D) {
  const children = layer.value?.children
  if (!children || !engine.value) return
  const still = reducedMotion.value
  const phase = elapsed % cycle
  const beat = phase < interval * targets.length ? (phase % interval) / interval : 1
  const kick = still ? 0 : Math.sin(beat * Math.PI * 2) * (1 - beat) ** 2
  engine.value.style.transform = `translateX(${-kick * 18}%) rotate(${kick * -6}deg) scale(${1 - kick * 0.15}, ${1 + kick * 0.12})`

  targets.forEach((target, i) => {
    const element = children[i] as HTMLElement
    const time = elapsed - i * interval
    const age = still ? 1 : time % cycle
    const card = outputDeck[(Math.floor(time / cycle) * targets.length + i) % outputDeck.length]!
    if (flyingCards.value[i]!.card.id !== card.id) flyingCards.value[i]!.card = card
    const flight = Math.min(1, age / 0.32)
    const exit = Math.max(0, (age - cycle + 0.24) / 0.24)
    const travel = 1 - (1 - flight) ** 3
    const bounce = Math.max(0, age - 0.32)
    const spring = Math.sin(19 * bounce) * Math.exp(-5 * bounce)
    const arc = Math.sin(flight * Math.PI)
    const direction = target.y < CORE_Y ? -1 : 1
    const x = CORE_X + (target.x - CORE_X) * travel + 42 * spring + 210 * exit ** 2
    const y = CORE_Y + (target.y - CORE_Y) * travel - 47 * arc - 48 * spring + direction * 55 * exit
    const angle = card.tilt * (1 + 8 * arc - 4 * spring + 6 * exit)
    element.style.transform = `translate3d(${x / STAGE_W * 100}%, ${y / STAGE_H * 100}%, 0)`
    element.style.opacity = String(Math.min(1, age / 0.075, 1 - exit))
    const icon = element.firstElementChild as HTMLElement
    icon.style.transform = `rotate(${angle}deg) scale(${1 + 0.28 * arc + 0.2 * spring})`
    const label = element.lastElementChild as HTMLElement
    // 错开相邻图标穿行的时间，回弹落稳后再显示文字。
    label.style.opacity = String(Math.max(0, Math.min(1, (age - 0.48) / 0.12, 1 - exit * 4)))

    // 每次弹射都从引擎右边缘带出一束短促的像素尾迹。
    if (age >= 0.42) return
    const t = age / 0.42
    for (let j = 0; j < 18; j++) {
      const speed = 90 + (j * 37) % 175
      const dx = 58 + speed * (1 - (1 - t) ** 2)
      const dy = (target.y - CORE_Y) * dx / (target.x - CORE_X)
      ctx.globalAlpha = (1 - t) ** 2
      ctx.fillStyle = j % 3 ? card.color : card.accent
      ctx.fillRect(CORE_X + dx, CORE_Y + dy + Math.sin(j * 13) * (8 + t * 90), 5 + j % 4 * 4, 4)
    }
    ctx.globalAlpha = 1
  })
}

function initParticles() {
  particles = []
  for (let i = 0; i < 68; i++) {
    const nodeIdx = i % sourceNodes.length
    const node = sourceNodes[nodeIdx]!
    particles.push({
      nodeIdx,
      color: node.color,
      t: Math.random(),
      speed: 0.65 + Math.random() * 0.55,
      size: Math.random() > 0.4 ? 5 : 4,
      jitterX: (Math.random() - 0.5) * 10,
      jitterY: (Math.random() - 0.5) * 14,
    })
  }
}

function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number) {
  const mt = 1 - t
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3
}

function drawCanvas(dt: number) {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const targetW = Math.round(STAGE_W * dpr)
  const targetH = Math.round(STAGE_H * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, STAGE_W, STAGE_H)

  const activeId = hoveredNode.value
  const isDark = props.theme === 'dark'

  // 1. 淡淡的连接引导曲线（左侧节点 -> 中央核心）
  for (const node of sourceNodes) {
    const isFocused = !activeId || activeId === node.id
    ctx.beginPath()
    ctx.moveTo(node.cx + 38, node.cy)
    ctx.bezierCurveTo(
      node.cx + 120,
      node.cy,
      CORE_X - 105,
      CORE_Y + (node.cy - CORE_Y) * 0.22,
      CORE_X - 58,
      CORE_Y + (node.cy - CORE_Y) * 0.14,
    )
    ctx.strokeStyle = isFocused
      ? (isDark ? `${node.color}36` : `${node.color}42`)
      : (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.05)')
    ctx.lineWidth = activeId === node.id ? 2 : 1.2
    ctx.setLineDash([4, 5])
    ctx.stroke()
    ctx.setLineDash([])
  }

  // 2. 更新并绘制彩色像素数据流粒子
  if (!reducedMotion.value) {
    spawnAcc += dt
    if (spawnAcc > 0.055 && particles.length < 96) {
      spawnAcc = 0
      const pool = activeId
        ? sourceNodes.findIndex(n => n.id === activeId)
        : Math.floor(Math.random() * sourceNodes.length)
      const nodeIdx = pool >= 0 ? pool : 0
      const node = sourceNodes[nodeIdx]!
      particles.push({
        nodeIdx,
        color: node.color,
        t: 0,
        speed: (activeId === node.id ? 1.25 : 0.75) + Math.random() * 0.24,
        size: Math.random() > 0.35 ? 5 : 4,
        jitterX: (Math.random() - 0.5) * 8,
        jitterY: (Math.random() - 0.5) * 14,
      })
    }
  }

  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i]!
    const node = sourceNodes[p.nodeIdx]!
    if (!reducedMotion.value) {
      const boost = activeId === node.id ? 1.45 : 1
      p.t += p.speed * boost * dt
      if (p.t >= 1) {
        p.t = 0
      }
    }

    const startX = node.cx + 36
    const startY = node.cy
    const endX = CORE_X - 52
    const endY = CORE_Y + (node.cy - CORE_Y) * 0.12
    const x = cubicBezier(startX, startX + 88, endX - 66, endX, p.t) + p.jitterX * Math.sin(p.t * Math.PI)
    const y = cubicBezier(startY, startY, CORE_Y + (startY - CORE_Y) * 0.22, endY, p.t) + p.jitterY * Math.sin(p.t * Math.PI)

    const alpha = (!activeId || activeId === node.id ? 0.92 : 0.18) * Math.sin(Math.min(1, p.t * 1.15) * Math.PI)
    ctx.globalAlpha = Math.max(0.08, alpha)
    ctx.fillStyle = p.color
    ctx.fillRect(Math.round(x), Math.round(y), p.size, p.size)
  }

  animateDelivery(ctx)

  // 3. 中央核心下方少量散落的彩色像素屑（还原 Mira 灵动细节）
  ctx.globalAlpha = isDark ? 0.55 : 0.72
  const crumbColors = ['#3b82f6', '#ec4899', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4']
  for (let i = 0; i < 10; i++) {
    const phase = (lastFrame * 0.0006 + i * 0.7) % 1
    const cx = CORE_X - 24 + (i * 19) % 110
    const cy = CORE_Y + 72 + Math.sin(phase * Math.PI * 2 + i) * 14 + (i % 3) * 11
    ctx.fillStyle = crumbColors[i % crumbColors.length]!
    ctx.fillRect(Math.round(cx), Math.round(cy), 4, 4)
  }
  ctx.globalAlpha = 1
}

function tick(now: number) {
  if (!lastFrame) lastFrame = now
  const dt = Math.min(0.12, (now - lastFrame) / 1000)
  lastFrame = now

  elapsed += dt
  drawCanvas(dt)

  if (!reducedMotion.value) {
    // 更新核心底部彩色像素柱跳动
    barAcc += dt
    if (barAcc > 0.16) {
      barAcc = 0
      pixelBars.value = pixelBars.value.map((val, idx) => {
        const wave = Math.round(2 + Math.sin(now * 0.004 + idx * 0.55) * 1.6 + Math.random() * 1.1)
        return Math.max(1, Math.min(4, Math.round((val + wave) / 2)))
      })
    }

  }

  rafId = requestAnimationFrame(tick)
}

const activeLegend = computed(() => hoveredNode.value)

function pixelColor(r: number, c: number): string {
  const ch = COMPASS_PATTERN[r]?.[c] || '.'
  if (ch === '2') return props.theme === 'dark' ? '#38bdf8' : '#2563eb'
  if (ch === '1') return props.theme === 'dark' ? '#e2e8f0' : '#1e293b'
  const barH = pixelBars.value[c] || 1
  if (PIXEL_ROWS - 1 - r < barH) {
    const palette = ['#2563eb', '#3b82f6', '#06b6d4', '#10b981', '#84cc16', '#f59e0b', '#f97316', '#ec4899', '#8b5cf6']
    return palette[Math.floor((c / PIXEL_COLS) * palette.length)]!
  }
  return 'transparent'
}

let mq: MediaQueryList | null = null
let visible = false
let observer: IntersectionObserver | undefined

function syncPlayback() {
  if (rafId !== null) cancelAnimationFrame(rafId)
  rafId = null
  lastFrame = 0
  if (!visible) return
  if (reducedMotion.value) drawCanvas(0)
  else rafId = requestAnimationFrame(tick)
}

function applyMotionPreference() {
  reducedMotion.value = !!mq?.matches
  syncPlayback()
}

function togglePlayback() {
  reducedMotion.value = !reducedMotion.value
  if (!reducedMotion.value) elapsed = Math.ceil(elapsed / cycle) * cycle - 0.24
  syncPlayback()
}

onMounted(() => {
  mq = window.matchMedia('(prefers-reduced-motion: reduce)')
  applyMotionPreference()
  mq.addEventListener('change', applyMotionPreference)
  initParticles()
  observer = new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting
    syncPlayback()
  })
  if (canvasRef.value) observer.observe(canvasRef.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  if (rafId !== null) cancelAnimationFrame(rafId)
  mq?.removeEventListener('change', applyMotionPreference)
})

watch([() => props.theme, hoveredNode], () => {
  if (visible && reducedMotion.value) drawCanvas(0)
})
</script>

<template>
  <section class="yd-pipeline-wrap" aria-label="云舵全链路自动化交付动画">
    <div class="yd-pipeline-stage" :data-theme="props.theme">
      <button type="button" class="yd-playback" :aria-label="reducedMotion ? '播放交付动画' : '暂停交付动画'" @click="togglePlayback">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path :d="reducedMotion ? 'M4 2L14 8L4 14Z' : 'M3 2H7V14H3Z M9 2H13V14H9Z'" />
        </svg>
      </button>
      <!-- 透明 Canvas 彩色像素粒子流层 -->
      <canvas ref="canvasRef" class="yd-pipeline-canvas" aria-hidden="true"></canvas>

      <!-- 左侧 10 个云舵场景圆环节点（3-4-3 错落矩阵） -->
      <div class="yd-stage-nodes">
        <button
          v-for="node in sourceNodes"
          :key="node.id"
          type="button"
          class="yd-node-circle"
          :class="{ active: hoveredNode === node.id, dimmed: hoveredNode && hoveredNode !== node.id }"
          :style="{
            left: `${(node.cx / STAGE_W) * 100}%`,
            top: `${(node.cy / STAGE_H) * 100}%`,
            '--node-color': node.color,
            '--node-bg': node.bg,
          }"
          @mouseenter="hoveredNode = node.id"
          @mouseleave="hoveredNode = null"
          @focus="hoveredNode = node.id"
          @blur="hoveredNode = null"
        >
          <span class="yd-node-art" aria-hidden="true">
            <!-- 精雕场景微插画 -->
            <svg viewBox="0 0 64 64" class="yd-node-svg">
              <circle cx="32" cy="32" r="30" :fill="node.bg" />
              <!-- 场景背景元素 -->
              <template v-if="node.iconType === 'site'">
                <rect x="11" y="14" width="42" height="24" rx="4" fill="#93c5fd" opacity=".55" />
                <circle cx="17" cy="20" r="2" fill="#2563eb" />
                <circle cx="23" cy="20" r="2" fill="#60a5fa" />
                <rect x="16" y="26" width="24" height="5" rx="2.5" fill="#fff" opacity=".85" />
              </template>
              <template v-else-if="node.iconType === 'jar'">
                <rect x="12" y="15" width="16" height="16" rx="3" fill="#fdba74" />
                <rect x="31" y="15" width="19" height="16" rx="3" fill="#fb923c" opacity=".65" />
                <rect x="20" y="24" width="24" height="12" rx="3" fill="#fff" opacity=".7" />
              </template>
              <template v-else-if="node.iconType === 'db'">
                <ellipse cx="32" cy="18" rx="16" ry="5" fill="#34d399" />
                <path d="M16 18v16c0 2.8 7.2 5 16 5s16-2.2 16-5V18" fill="#6ee7b7" opacity=".75" />
                <ellipse cx="32" cy="26" rx="16" ry="4" fill="none" stroke="#059669" stroke-width="1.5" opacity=".5" />
              </template>
              <template v-else-if="node.iconType === 'ssh'">
                <rect x="10" y="14" width="44" height="26" rx="5" fill="#1e293b" />
                <path d="M17 24l5 4-5 4m9 0h9" stroke="#a3e635" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none" />
              </template>
              <template v-else-if="node.iconType === 'ai'">
                <circle cx="46" cy="18" r="7" fill="#f9a8d4" />
                <path d="M20 14l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#ec4899" />
              </template>
              <template v-else-if="node.iconType === 'work'">
                <rect x="12" y="15" width="12" height="22" rx="3" fill="#c4b5fd" />
                <rect x="26" y="15" width="12" height="16" rx="3" fill="#a78bfa" />
                <rect x="40" y="15" width="12" height="20" rx="3" fill="#8b5cf6" opacity=".65" />
              </template>
              <template v-else-if="node.iconType === 'shield'">
                <path d="M32 11l16 6v11c0 9-6.6 15.5-16 19-9.4-3.5-16-10-16-19V17z" fill="#93c5fd" opacity=".8" />
                <path d="M25 28l5 5 10-10" fill="none" stroke="#1d4ed8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
              </template>
              <template v-else-if="node.iconType === 'schedule'">
                <circle cx="32" cy="24" r="13" fill="#67e8f9" opacity=".65" />
                <path d="M32 16v8l6 4" fill="none" stroke="#0e7490" stroke-width="2.8" stroke-linecap="round" />
              </template>
              <template v-else-if="node.iconType === 'notify'">
                <path d="M32 13a10 10 0 0 0-10 10v7l-3 4h26l-3-4v-7a10 10 0 0 0-10-10z" fill="#fcd34d" />
                <circle cx="43" cy="17" r="4" fill="#ef4444" />
              </template>
              <template v-else>
                <rect x="15" y="16" width="15" height="15" rx="4" fill="#fca5a5" />
                <rect x="33" y="16" width="15" height="15" rx="4" fill="#f87171" />
                <rect x="24" y="25" width="16" height="14" rx="4" fill="#fff" opacity=".82" />
              </template>

              <!-- 底部可爱云舵小精灵（拟人化活感） -->
              <rect x="19" y="34" width="26" height="19" rx="9.5" :fill="node.color" />
              <circle cx="28" cy="43" r="2.2" fill="#fff" />
              <circle cx="36" cy="43" r="2.2" fill="#fff" />
              <path d="M29.5 47.5q2.5 2 5 0" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </span>
          <span class="yd-node-pill">
            <i>{{ isEn ? (nodeShortEn[node.id] || node.short) : node.short }}</i>
          </span>
        </button>
      </div>

      <!-- 正中央：云舵像素核心处理中枢 -->
      <div
        class="yd-pixel-core"
        :style="{
          left: `${(CORE_X / STAGE_W) * 100}%`,
          top: `${(CORE_Y / STAGE_H) * 100}%`,
        }"
      >
        <div ref="engine" class="yd-pixel-core-frame">
          <div class="yd-pixel-grid" aria-hidden="true">
            <template v-for="r in PIXEL_ROWS" :key="r">
              <span
                v-for="c in PIXEL_COLS"
                :key="`${r}-${c}`"
                class="yd-px"
                :style="{ backgroundColor: pixelColor(r - 1, c - 1) }"
              ></span>
            </template>
          </div>
        </div>
        <span class="yd-core-shadow" aria-hidden="true"></span>
        <span class="yd-core-caption">{{ isEn ? 'OpsDeck Engine' : '云舵调度引擎' }}</span>
      </div>

      <!-- 右侧：分批弹出的云舵交付成果卡片 -->
      <div ref="layer" class="yd-artifacts-layer" aria-hidden="true">
        <div
          v-for="(item, index) in flyingCards"
          :key="index"
          class="yd-artifact-card"
        >
          <div class="yd-artifact-visual">
            <svg viewBox="0 0 88 62" class="yd-artifact-svg">
              <template v-if="item.card.icon === 'cutover'">
                <rect x="6" y="8" width="76" height="46" rx="10" :fill="item.card.color" />
                <path d="M20 31h48m-12-10 12 10-12 10" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
                <circle cx="24" cy="20" r="3" :fill="item.card.accent" />
              </template>
              <template v-else-if="item.card.icon === 'rollback'">
                <rect x="6" y="8" width="76" height="46" rx="10" :fill="item.card.color" />
                <path d="M30 22l-10 9 10 9" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" />
                <path d="M22 31h28a10 10 0 1 1 0 20h-8" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" />
              </template>
              <template v-else-if="item.card.icon === 'sql'">
                <rect x="10" y="6" width="68" height="50" rx="10" :fill="item.card.color" />
                <ellipse cx="44" cy="20" rx="18" ry="6" fill="#fff" opacity=".92" />
                <path d="M26 20v18c0 3.3 8 6 18 6s18-2.7 18-6V20" fill="none" stroke="#fff" stroke-width="3" />
              </template>
              <template v-else-if="item.card.icon === 'health'">
                <rect x="6" y="8" width="76" height="46" rx="10" :fill="item.card.color" />
                <path d="M16 34h14l7-14 10 24 8-14h17" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" />
              </template>
              <template v-else-if="item.card.icon === 'notify'">
                <rect x="8" y="8" width="72" height="46" rx="10" :fill="item.card.color" />
                <path d="M44 16a11 11 0 0 0-11 11v8l-4 5h30l-4-5v-8a11 11 0 0 0-11-11z" fill="#fff" />
                <circle cx="57" cy="20" r="5" fill="#ef4444" />
              </template>
              <template v-else-if="item.card.icon === 'zero'">
                <rect x="8" y="8" width="72" height="46" rx="10" :fill="item.card.color" />
                <rect x="18" y="18" width="20" height="26" rx="5" fill="#fff" opacity=".92" />
                <rect x="44" y="18" width="26" height="11" rx="4" :fill="item.card.accent" />
                <rect x="44" y="33" width="26" height="11" rx="4" fill="#fff" opacity=".82" />
              </template>
              <template v-else-if="item.card.icon === 'audit'">
                <rect x="10" y="6" width="68" height="50" rx="10" :fill="item.card.color" />
                <path d="M24 22h40M24 32h30M24 42h36" stroke="#fff" stroke-width="3.4" stroke-linecap="round" />
              </template>
              <template v-else>
                <rect x="8" y="8" width="72" height="46" rx="10" :fill="item.card.color" />
                <path d="M44 15l15 6v9c0 8-6 14-15 17-9-3-15-9-15-17v-9z" fill="#fff" opacity=".92" />
                <path d="M38 31l4 4 9-9" fill="none" :stroke="item.card.color" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
              </template>
            </svg>
          </div>
          <span class="yd-artifact-pill">{{ isEn ? (cardTitleEn[item.card.id] || item.card.title) : item.card.title }}</span>
        </div>
      </div>

      <!-- 底部多彩吞吐分类条（还原 Mira 底部 10 色标签与效率指标） -->
      <div class="yd-pipeline-legend" role="list" aria-label="云舵十大核心场景">
        <button
          v-for="node in sourceNodes"
          :key="node.id"
          type="button"
          class="yd-legend-item"
          :class="{ active: activeLegend === node.id }"
          @mouseenter="hoveredNode = node.id"
          @mouseleave="hoveredNode = null"
          @focus="hoveredNode = node.id"
          @blur="hoveredNode = null"
        >
          <span class="yd-legend-bar" :style="{ backgroundColor: node.color }"></span>
          <small>{{ isEn ? (nodeShortEn[node.id] || node.short) : node.short }}</small>
        </button>
        <span class="yd-legend-metric">{{ isEn ? 'Zero Downtime' : '零停机' }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.yd-pipeline-wrap {
  padding: 8px 0 18px;
}

.yd-pipeline-stage {
  position: relative;
  width: 100%;
  container-type: inline-size;
  aspect-ratio: 1080 / 420;
  min-height: 310px;
  border-radius: 24px;
  border: 1px solid var(--border);
  background:
    radial-gradient(65% 85% at 50% 48%, rgba(59, 130, 246, 0.08), transparent 72%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.03), rgba(255, 255, 255, 0.015));
  box-shadow: var(--shadow);
  overflow: hidden;
  user-select: none;
}

.yd-pipeline-stage[data-theme="light"] {
  background:
    radial-gradient(68% 85% at 50% 48%, rgba(59, 130, 246, 0.07), transparent 72%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.92), rgba(246, 246, 242, 0.88));
}

.yd-playback {
  position: absolute;
  z-index: 6;
  top: 8px;
  left: 8px;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
}

.yd-pipeline-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.yd-stage-nodes {
  position: absolute;
  inset: 0;
  z-index: 2;
}

.yd-node-circle {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 7.2cqw;
  height: 7.2cqw;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;
}

.yd-node-circle:hover,
.yd-node-circle.active {
  transform: translate(-50%, -50%) scale(1.12);
  z-index: 6;
}

.yd-node-circle.dimmed {
  opacity: 0.42;
}

.yd-node-art {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  border: 2.5px solid var(--node-color);
  overflow: hidden;
  box-shadow: 0 8px 20px -8px rgba(0, 0, 0, 0.35);
  background: var(--node-bg);
}

.yd-node-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.yd-node-pill {
  position: absolute;
  left: 50%;
  bottom: -9px;
  transform: translateX(-50%);
  padding: 1.5px 7px;
  border-radius: 999px;
  border: 1.5px solid var(--node-color);
  background: #141720;
  color: #f8fafc;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.28);
}

.yd-pipeline-stage[data-theme="light"] .yd-node-pill {
  background: #ffffff;
  color: #0f172a;
}

.yd-node-pill i {
  font-style: normal;
}

/* 中央像素核心中枢 */
.yd-pixel-core {
  position: absolute;
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: center;
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.yd-pixel-core-frame {
  width: 12cqw;
  padding: 8px;
  border-radius: 12px;
  border: 2.5px solid #e2e8f0;
  background: #0f1218;
  box-shadow:
    0 18px 42px -12px rgba(0, 0, 0, 0.55),
    0 0 0 4px rgba(59, 130, 246, 0.12);
}

.yd-pipeline-stage[data-theme="light"] .yd-pixel-core-frame {
  border-color: #1e293b;
  background: #ffffff;
  box-shadow:
    0 16px 36px -14px rgba(15, 23, 42, 0.25),
    0 0 0 4px rgba(59, 130, 246, 0.08);
}

.yd-pixel-grid {
  display: grid;
  grid-template-columns: repeat(18, 1fr);
  gap: 1.5px;
  aspect-ratio: 18 / 12;
}

.yd-px {
  border-radius: 1px;
  transition: background-color 140ms linear;
}

.yd-core-shadow {
  width: 68%;
  height: 8px;
  margin-top: 12px;
  border-radius: 50%;
  background: radial-gradient(ellipse at center, rgba(15, 23, 42, 0.36), transparent 72%);
}

.yd-core-caption {
  margin-top: 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--muted);
}

/* 右侧交付成果卡片层 */
.yd-artifacts-layer {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  overflow: hidden;
}

.yd-artifact-card {
  position: absolute;
  inset: 0;
  opacity: 0;
}

.yd-artifact-visual {
  position: absolute;
  width: 11cqw;
  translate: -50% -50%;
  border-radius: 14px;
  filter: drop-shadow(0 12px 22px rgba(0, 0, 0, 0.26));
}

.yd-artifact-svg {
  width: 100%;
  height: auto;
  display: block;
}

.yd-artifact-pill {
  position: absolute;
  top: 3.8cqw;
  translate: -50% 0;
  padding: 3px 9px;
  border-radius: 999px;
  background: #141720;
  color: #f8fafc;
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.28);
  border: 1px solid rgba(255, 255, 255, 0.14);
}

/* 底部 10 色分类图例条 */
.yd-pipeline-legend {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 5;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  backdrop-filter: blur(10px);
  border: 1px solid var(--border);
  max-width: calc(100% - 24px);
  overflow-x: auto;
}

.yd-legend-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border: 0;
  background: transparent;
  cursor: pointer;
  transition: transform 180ms ease;
}

.yd-legend-item:hover,
.yd-legend-item.active {
  transform: translateY(-2px);
}

.yd-legend-bar {
  width: 34px;
  height: 7px;
  border-radius: 3px;
  display: block;
}

.yd-legend-item small {
  font-size: 10.5px;
  color: var(--muted);
  white-space: nowrap;
}

.yd-legend-item.active small,
.yd-legend-item:hover small {
  color: var(--text);
  font-weight: 600;
}

.yd-legend-metric {
  align-self: center;
  margin-left: 6px;
  font-size: 15px;
  font-weight: 750;
  font-family: var(--mono);
  background: linear-gradient(90deg, #3b82f6, #06b6d4, #10b981);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  white-space: nowrap;
}

@media (max-width: 820px) {
  .yd-pipeline-stage {
    aspect-ratio: auto;
    min-height: 360px;
  }
  .yd-legend-bar {
    width: 22px;
  }
}
@container (max-width: 1000px) {
  .yd-pipeline-legend { bottom: 4px; width: max-content; }
  .yd-artifact-pill { font-size: 10px; padding: 2px 3px; }
}

@container (max-width: 760px) {
  .yd-node-pill, .yd-core-caption { display: none; }
  .yd-pixel-core-frame { padding: 3px; border-radius: 6px; }
  .yd-pixel-grid { gap: 0.5px; }
  .yd-core-shadow { position: absolute; top: 100%; }
  .yd-artifact-pill {
    max-width: 14cqw;
    overflow-wrap: anywhere;
    white-space: normal;
    text-align: center;
  }
}
</style>
