<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-13。
// 发布动效舞台：2.5D 液态玻璃矢量火箭 + Canvas 2D 物理粒子引擎 + 极光流光 + 灵动发射岛。
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { activeFlight, dismissFlight } from './releaseFlight'
import { taskProgress } from './taskProgress'
import { performanceMode } from './performanceMode'
import { productionPrompt } from './productionSafety'

type FlightPhase = 'preparing' | 'ascent' | 'boost' | 'orbit' | 'succeeded' | 'aborted'
type TaskbarProgressStatus = 'normal' | 'paused' | 'error' | 'indeterminate' | 'none'

interface Star {
  x: number
  y: number
  z: number
  size: number
  alpha: number
  hue: number
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  grow: number
  alpha: number
  life: number
  maxLife: number
  drag: number
  gravity: number
  kind: 'mist' | 'spark' | 'smoke' | 'confetti' | 'alert'
  color: string
  rotation: number
  spin: number
}

interface Shockwave {
  x: number
  y: number
  radius: number
  maxRadius: number
  lineWidth: number
  alpha: number
  aspect: number
  color: string
  fill?: string
}

const emit = defineEmits<{ inspect: [id: string] }>()
const props = defineProps<{ viewingTaskId?: string }>()

const viewing = computed(() => !!props.viewingTaskId && activeFlight.value?.tasks?.some(task => task.id === props.viewingTaskId))
const visible = computed(() => !!activeFlight.value && !productionPrompt.value && !viewing.value)

const collapsed = ref(false)
const pinnedFullscreen = ref(false)
const arrived = ref(false)
const reduced = ref(false)
const elapsedSec = ref(0)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const query = window.matchMedia('(prefers-reduced-motion: reduce)')
const onMotionChange = () => { reduced.value = query.matches }
onMotionChange()
query.addEventListener('change', onMotionChange)

const quiet = computed(() => performanceMode.value || reduced.value)
const progress = computed(() => activeFlight.value?.task ? taskProgress(activeFlight.value.task) : null)
const success = computed(() => !!activeFlight.value?.tasks?.length && activeFlight.value.tasks.every(task => ['succeeded', 'restored'].includes(task.status)))
const stopped = computed(() => !!activeFlight.value?.error || ['failed', 'partial', 'expired', 'interrupted', 'rolled_back', 'cancelled'].includes(activeFlight.value?.task?.status || ''))
const queued = computed(() => activeFlight.value?.task?.status === 'queued')
const pending = computed(() => !!activeFlight.value?.pending)
const flying = computed(() => !pending.value && !queued.value && !stopped.value && !success.value)

const rawPercent = computed(() => {
  if (success.value) return 100
  return Math.max(0, Math.min(100, progress.value?.percent ?? 0))
})

const displayPercent = computed(() => {
  if (success.value) return 100
  if (pending.value || queued.value) return Math.round(rawPercent.value)
  return Math.round(rawPercent.value)
})

// 胶囊与遥测轨道进度：运行中至少保留 6% 点火推进感，避免火箭停在最左侧。
const trackPercent = computed(() => {
  if (success.value) return 100
  if (stopped.value) return Math.max(12, rawPercent.value)
  if (pending.value) return 4
  if (queued.value) return 8
  return Math.max(8, Math.min(98, rawPercent.value))
})

const phase = computed<FlightPhase>(() => {
  if (success.value) return 'succeeded'
  if (stopped.value) return 'aborted'
  if (pending.value || queued.value) return 'preparing'
  if (rawPercent.value < 45) return 'ascent'
  if (rawPercent.value < 80) return 'boost'
  return 'orbit'
})

const boostersSeparated = computed(() => phase.value === 'boost' || phase.value === 'orbit' || phase.value === 'succeeded')
const showHorizon = computed(() => phase.value === 'orbit' || phase.value === 'succeeded')

const phaseLabel = computed(() => {
  const map: Record<FlightPhase, string> = {
    preparing: queued.value ? '队列待命' : '点火准备',
    ascent: '大气层上升',
    boost: '高速助推分离',
    orbit: '极光入轨',
    succeeded: '光速跃迁完成',
    aborted: '安全逃逸缓降',
  }
  return map[phase.value]
})

const title = computed(() =>
  activeFlight.value?.error
  || (pending.value ? '准备发射，正在提交任务'
    : success.value ? '发布成功，任务已完成'
      : stopped.value ? '发射暂停，请核对任务结果'
        : queued.value ? '已进入发布队列，等待发射'
          : progress.value?.title || '任务已受理'),
)

const machText = computed(() => {
  if (phase.value === 'preparing') return '0.00 M'
  if (phase.value === 'aborted') return '0.18 M'
  if (phase.value === 'succeeded') return 'WARP'
  const p = rawPercent.value
  if (p < 45) return `${(0.85 + (p / 45) * 3.65).toFixed(2)} M`
  if (p < 80) return `${(4.5 + ((p - 45) / 35) * 8.9).toFixed(2)} M`
  return `${(13.4 + ((p - 80) / 20) * 11.6).toFixed(2)} M`
})

const elapsedText = computed(() => {
  const total = Math.max(0, elapsedSec.value)
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
})

// 火箭主体 2.5D 垂直位移：点火时从点击按钮坐标飞入舞台中央，再随真实进度优雅抬升。
const rocketStyle = computed(() => {
  if (quiet.value) return { transform: 'translate(-50%, 0)' }
  const flight = activeFlight.value
  if (!arrived.value) {
    return {
      transform: `translate(calc(-50% + ${flight?.x || 0}px), ${flight?.y || 0}px) scale(0.56)`,
      opacity: '0.45',
    }
  }
  if (phase.value === 'succeeded') {
    return { transform: `translate(-50%, ${-Math.max(420, window.innerHeight * 0.62)}px) scale(0.86)` }
  }
  if (phase.value === 'aborted') {
    return { transform: 'translate(-50%, 34px) scale(0.96)' }
  }
  if (phase.value === 'preparing') {
    return { transform: 'translate(-50%, 0px) scale(1)' }
  }
  const lift = Math.min(window.innerHeight * 0.32, 36 + rawPercent.value * 2.1)
  return { transform: `translate(-50%, ${-lift}px) scale(${phase.value === 'orbit' ? 0.94 : 1})` }
})

// ========== 定时器与跨系统事件广播 ==========
let autoCollapseTimer: ReturnType<typeof setTimeout> | undefined
let finishTimer: ReturnType<typeof setTimeout> | undefined
let elapsedTimer: ReturnType<typeof setInterval> | undefined
let flightStartAt = Date.now()
let lastAuraKey = ''
let lastProgressPayload = ''

function emitEdgeAura(tone: 'success' | 'error') {
  const token = activeFlight.value?.token ?? 0
  const key = `${token}:${tone}`
  if (lastAuraKey === key) return
  lastAuraKey = key
  window.dispatchEvent(new CustomEvent('yunduo:edge-aura', { detail: { tone } }))
}

function emitTaskbarProgress(status: TaskbarProgressStatus, value: number) {
  const normalized = status === 'none' ? 0 : Math.max(0, Math.min(100, Math.round(value)))
  const key = `${status}:${normalized}`
  if (lastProgressPayload === key) return
  lastProgressPayload = key
  window.dispatchEvent(new CustomEvent('yunduo:flight-progress', {
    detail: { status, progress: normalized },
  }))
}

watch(
  [() => activeFlight.value?.token, pending, queued, flying, success, stopped, rawPercent],
  () => {
    if (!activeFlight.value) {
      emitTaskbarProgress('none', 0)
      return
    }
    if (stopped.value) {
      emitTaskbarProgress('error', rawPercent.value)
      return
    }
    if (success.value) {
      emitTaskbarProgress('normal', 100)
      return
    }
    if (queued.value) {
      emitTaskbarProgress('paused', rawPercent.value)
      return
    }
    if (pending.value || rawPercent.value <= 0) {
      emitTaskbarProgress('indeterminate', 0)
      return
    }
    emitTaskbarProgress('normal', rawPercent.value)
  },
  { immediate: true },
)

watch(success, value => {
  clearTimeout(finishTimer)
  if (!value) return
  emitEdgeAura('success')
  if (!quiet.value && !collapsed.value) {
    finishTimer = setTimeout(() => {
      if (!pinnedFullscreen.value) collapsed.value = true
    }, 2600)
  }
})

watch(stopped, value => {
  if (value) emitEdgeAura('error')
})

function syncElapsed() {
  const task = activeFlight.value?.task
  const base = task?.started || task?.created
  const parsed = base ? Date.parse(base) : NaN
  const start = Number.isFinite(parsed) ? parsed : flightStartAt
  elapsedSec.value = Math.max(0, Math.floor((Date.now() - start) / 1000))
}

function startElapsedTicker() {
  clearInterval(elapsedTimer)
  syncElapsed()
  elapsedTimer = setInterval(() => {
    if (!activeFlight.value || success.value || stopped.value) {
      clearInterval(elapsedTimer)
      return
    }
    syncElapsed()
  }, 1000)
}

// 每次新发布启动或生产确认完成后：先全屏点火演出 1.8 秒，运行中且未锁全屏时自动形变为顶部灵动发射岛。
watch(
  [() => activeFlight.value?.token, () => !!productionPrompt.value],
  async () => {
    clearTimeout(autoCollapseTimer)
    clearTimeout(finishTimer)
    pinnedFullscreen.value = false
    arrived.value = false
    if (!activeFlight.value || productionPrompt.value) {
      clearInterval(elapsedTimer)
      return
    }
    flightStartAt = Date.now()
    startElapsedTicker()
    if (quiet.value) {
      collapsed.value = true
      arrived.value = true
      return
    }
    collapsed.value = false
    await nextTick()
    requestAnimationFrame(() => {
      arrived.value = true
      triggerIgnitionBurst()
    })
    autoCollapseTimer = setTimeout(() => {
      if (activeFlight.value && !pinnedFullscreen.value && !success.value && !stopped.value) {
        collapsed.value = true
      }
    }, 1800)
  },
  { immediate: true },
)

watch(quiet, isQuiet => {
  if (isQuiet && activeFlight.value) {
    collapsed.value = true
    stopCanvasEngine()
  }
})

function expandToStage() {
  pinnedFullscreen.value = true
  collapsed.value = false
  clearTimeout(autoCollapseTimer)
  clearTimeout(finishTimer)
}

function collapseToIsland() {
  pinnedFullscreen.value = false
  collapsed.value = true
  clearTimeout(autoCollapseTimer)
}

function inspect() {
  const id = activeFlight.value?.task?.id
  if (!id) return
  collapsed.value = true
  emit('inspect', id)
}

function closeFlight() {
  emitTaskbarProgress('none', 0)
  dismissFlight()
}

// ========== Canvas 2D 物理粒子引擎 ==========
let rafId = 0
let lastFrameTs = 0
let canvasW = 0
let canvasH = 0
let stars: Star[] = []
let particles: Particle[] = []
let shockwaves: Shockwave[] = []
let warpFlashAlpha = 0
let lastStageEffectPhase: FlightPhase | '' = ''
let machWaveCooldown = 0
let radarWaveCooldown = 0
let confettiWaves = 0
let confettiCooldown = 0

function initStars(width: number, height: number) {
  const count = Math.min(72, Math.max(36, Math.floor((width * height) / 26000)))
  stars = Array.from({ length: count }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    z: 0.35 + Math.random() * 0.95,
    size: 1 + Math.random() * 1.8,
    alpha: 0.25 + Math.random() * 0.6,
    hue: 190 + Math.random() * 65,
  }))
}

function resizeCanvas() {
  const canvas = canvasRef.value
  if (!canvas) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvasW = window.innerWidth
  canvasH = window.innerHeight
  canvas.width = Math.max(1, Math.floor(canvasW * dpr))
  canvas.height = Math.max(1, Math.floor(canvasH * dpr))
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (!stars.length) initStars(canvasW, canvasH)
}

function getRocketNozzlePoint() {
  const cx = canvasW * 0.5
  const padY = canvasH - 188
  if (phase.value === 'preparing') return { x: cx, y: padY + 8 }
  if (phase.value === 'aborted') return { x: cx, y: padY + 38 }
  if (phase.value === 'succeeded') return { x: cx, y: canvasH * 0.24 }
  const lift = Math.min(canvasH * 0.32, 36 + rawPercent.value * 2.1)
  return { x: cx, y: padY - lift + 14 }
}

function triggerIgnitionBurst() {
  if (quiet.value || collapsed.value || !canvasW) return
  const flight = activeFlight.value
  const ox = canvasW * 0.5 + (flight?.x || 0)
  const oy = canvasH - 242 + (flight?.y || 0)
  shockwaves.push(
    { x: ox, y: oy, radius: 14, maxRadius: 210, lineWidth: 3.5, alpha: 0.9, aspect: 1, color: 'rgba(116, 232, 255, 1)' },
    { x: ox, y: oy, radius: 8, maxRadius: 150, lineWidth: 2, alpha: 0.75, aspect: 1, color: 'rgba(167, 139, 250, 1)' },
  )
  for (let i = 0; i < 18; i++) {
    const angle = (Math.PI * 2 * i) / 18 + (Math.random() - 0.5) * 0.25
    const speed = 90 + Math.random() * 190
    particles.push({
      x: ox,
      y: oy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 2.2 + Math.random() * 2.4,
      grow: -1.5,
      alpha: 0.95,
      life: 0,
      maxLife: 0.45 + Math.random() * 0.35,
      drag: 0.92,
      gravity: 40,
      kind: 'spark',
      color: i % 2 === 0 ? '#74e8ff' : '#ffd584',
      rotation: 0,
      spin: 0,
    })
  }
}

function spawnBoosterSeparationBurst() {
  const nozzle = getRocketNozzlePoint()
  shockwaves.push({
    x: nozzle.x,
    y: nozzle.y - 44,
    radius: 26,
    maxRadius: 310,
    lineWidth: 4,
    alpha: 0.88,
    aspect: 0.34,
    color: 'rgba(125, 226, 255, 1)',
  })
  for (const side of [-1, 1]) {
    for (let i = 0; i < 14; i++) {
      particles.push({
        x: nozzle.x + side * 34,
        y: nozzle.y - 26 + (Math.random() - 0.5) * 20,
        vx: side * (75 + Math.random() * 110),
        vy: 30 + Math.random() * 85,
        size: 8 + Math.random() * 10,
        grow: 24,
        alpha: 0.42,
        life: 0,
        maxLife: 0.65 + Math.random() * 0.45,
        drag: 0.95,
        gravity: 20,
        kind: 'smoke',
        color: '205, 236, 255',
        rotation: 0,
        spin: 0,
      })
    }
  }
}

function spawnConfettiBurst(cx: number, cy: number) {
  const palette = ['#67f3d5', '#74d8ff', '#a78bfa', '#fde68a', '#f9a8d4']
  for (let i = 0; i < 34; i++) {
    const angle = Math.random() * Math.PI * 2
    const speed = 110 + Math.random() * 290
    particles.push({
      x: cx + (Math.random() - 0.5) * 40,
      y: cy + (Math.random() - 0.5) * 24,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 85,
      size: 3 + Math.random() * 4,
      grow: 0,
      alpha: 1,
      life: 0,
      maxLife: 1.2 + Math.random() * 1.1,
      drag: 0.965,
      gravity: 135,
      kind: 'confetti',
      color: palette[i % palette.length]!,
      rotation: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 8,
    })
  }
}

function emitPhaseParticles(dt: number) {
  const current = phase.value
  const nozzle = getRocketNozzlePoint()

  if (current !== lastStageEffectPhase) {
    if (current === 'boost') spawnBoosterSeparationBurst()
    if (current === 'succeeded') {
      warpFlashAlpha = 0.65
      confettiWaves = 3
      confettiCooldown = 0
      shockwaves.push({
        x: canvasW * 0.5,
        y: canvasH * 0.34,
        radius: 24,
        maxRadius: Math.max(canvasW, canvasH) * 0.58,
        lineWidth: 5,
        alpha: 0.85,
        aspect: 1,
        color: 'rgba(110, 245, 212, 1)',
      })
    }
    if (current === 'aborted') {
      radarWaveCooldown = 0
    }
    lastStageEffectPhase = current
  }

  // 1. 准备/排队阶段：低温液氧白雾向两侧扩散
  if (current === 'preparing') {
    if (particles.length < 180 && Math.random() < dt * 26) {
      const dir = Math.random() < 0.5 ? -1 : 1
      particles.push({
        x: canvasW * 0.5 + dir * (16 + Math.random() * 26),
        y: canvasH - 178 + (Math.random() - 0.5) * 10,
        vx: dir * (28 + Math.random() * 68),
        vy: -10 - Math.random() * 26,
        size: 16 + Math.random() * 18,
        grow: 24,
        alpha: 0.24 + Math.random() * 0.14,
        life: 0,
        maxLife: 1.4 + Math.random() * 0.9,
        drag: 0.97,
        gravity: -8,
        kind: 'mist',
        color: '220, 242, 255',
        rotation: 0,
        spin: 0,
      })
    }
  }

  // 2. 上升阶段（0%~45%）：炽热火星 + 体积烟尘喷射
  if (current === 'ascent') {
    const sparkBudget = Math.min(4, Math.ceil(dt * 120))
    for (let i = 0; i < sparkBudget; i++) {
      if (particles.length > 260) break
      particles.push({
        x: nozzle.x + (Math.random() - 0.5) * 18,
        y: nozzle.y + Math.random() * 8,
        vx: (Math.random() - 0.5) * 95,
        vy: 160 + Math.random() * 240,
        size: 1.8 + Math.random() * 2.4,
        grow: -1,
        alpha: 0.95,
        life: 0,
        maxLife: 0.35 + Math.random() * 0.35,
        drag: 0.96,
        gravity: 90,
        kind: 'spark',
        color: Math.random() < 0.55 ? '#ffbe6b' : '#fff0b8',
        rotation: 0,
        spin: 0,
      })
    }
    if (particles.length < 240 && Math.random() < dt * 32) {
      particles.push({
        x: nozzle.x + (Math.random() - 0.5) * 20,
        y: nozzle.y + 18,
        vx: (Math.random() - 0.5) * 76,
        vy: 85 + Math.random() * 95,
        size: 14 + Math.random() * 16,
        grow: 32,
        alpha: 0.24,
        life: 0,
        maxLife: 0.9 + Math.random() * 0.65,
        drag: 0.95,
        gravity: 16,
        kind: 'smoke',
        color: '226, 232, 240',
        rotation: 0,
        spin: 0,
      })
    }
  }

  // 3. 高速阶段（45%~80%）与入轨（80%~100%）：幽蓝曲速离子粒 + 马赫音爆激波环
  if (current === 'boost' || current === 'orbit') {
    const ionBudget = Math.min(4, Math.ceil(dt * 110))
    for (let i = 0; i < ionBudget; i++) {
      if (particles.length > 260) break
      particles.push({
        x: nozzle.x + (Math.random() - 0.5) * 12,
        y: nozzle.y + Math.random() * 10,
        vx: (Math.random() - 0.5) * 34,
        vy: 260 + Math.random() * 280,
        size: 1.6 + Math.random() * 2.2,
        grow: -1.2,
        alpha: 0.92,
        life: 0,
        maxLife: 0.28 + Math.random() * 0.28,
        drag: 0.98,
        gravity: 30,
        kind: 'spark',
        color: Math.random() < 0.6 ? '#67e8f9' : '#a78bfa',
        rotation: 0,
        spin: 0,
      })
    }
    if (current === 'boost') {
      machWaveCooldown -= dt
      if (machWaveCooldown <= 0) {
        machWaveCooldown = 0.85
        shockwaves.push({
          x: nozzle.x,
          y: nozzle.y - 54,
          radius: 22,
          maxRadius: 230,
          lineWidth: 2.6,
          alpha: 0.68,
          aspect: 0.3,
          color: 'rgba(134, 239, 255, 1)',
        })
      }
    }
  }

  // 4. 成功阶段：多波极光星尘礼花
  if (current === 'succeeded' && confettiWaves > 0) {
    confettiCooldown -= dt
    if (confettiCooldown <= 0) {
      confettiWaves -= 1
      confettiCooldown = 0.36
      const offsetX = confettiWaves === 2 ? 0 : confettiWaves === 1 ? -canvasW * 0.16 : canvasW * 0.16
      const offsetY = confettiWaves === 2 ? canvasH * 0.32 : canvasH * 0.4
      spawnConfettiBurst(canvasW * 0.5 + offsetX, offsetY)
    }
  }

  // 5. 失败/中断/回滚阶段：琥珀红雷达警示波 + 缓降微粒
  if (current === 'aborted') {
    radarWaveCooldown -= dt
    if (radarWaveCooldown <= 0) {
      radarWaveCooldown = 0.95
      shockwaves.push({
        x: nozzle.x,
        y: nozzle.y - 52,
        radius: 18,
        maxRadius: 260,
        lineWidth: 2.4,
        alpha: 0.72,
        aspect: 1,
        color: 'rgba(251, 146, 60, 1)',
        fill: 'rgba(239, 68, 68, 0.08)',
      })
    }
    if (particles.length < 160 && Math.random() < dt * 14) {
      particles.push({
        x: nozzle.x + (Math.random() - 0.5) * 90,
        y: nozzle.y - 40 + (Math.random() - 0.5) * 70,
        vx: (Math.random() - 0.5) * 24,
        vy: -14 - Math.random() * 24,
        size: 2 + Math.random() * 2.2,
        grow: 0,
        alpha: 0.75,
        life: 0,
        maxLife: 1.1 + Math.random() * 0.6,
        drag: 0.98,
        gravity: -4,
        kind: 'alert',
        color: Math.random() < 0.5 ? '#fb923c' : '#f87171',
        rotation: 0,
        spin: 0,
      })
    }
  }
}

function renderCanvasFrame(ts: number) {
  const canvas = canvasRef.value
  if (!canvas || !visible.value || collapsed.value || quiet.value) {
    stopCanvasEngine()
    return
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    stopCanvasEngine()
    return
  }

  const dt = Math.min(0.05, lastFrameTs ? (ts - lastFrameTs) / 1000 : 0.016)
  lastFrameTs = ts

  ctx.clearRect(0, 0, canvasW, canvasH)

  // 1. 纵深星空与 Warp 星轨拉丝
  const current = phase.value
  const warpFactor = current === 'succeeded' ? 28
    : current === 'orbit' ? 19
      : current === 'boost' ? 13
        : current === 'ascent' ? 4.5 + (rawPercent.value / 45) * 5
          : current === 'aborted' ? 0.6
            : 0.8

  for (const star of stars) {
    const speed = (22 + warpFactor * 36) * star.z
    star.y += speed * dt
    if (star.y > canvasH + 40) {
      star.y = -20
      star.x = Math.random() * canvasW
    }
    const streak = Math.min(54, warpFactor * 2.2 * star.z)
    if (streak > 2.5) {
      const grad = ctx.createLinearGradient(star.x, star.y - streak, star.x, star.y)
      grad.addColorStop(0, `hsla(${star.hue}, 92%, 82%, 0)`)
      grad.addColorStop(1, `hsla(${star.hue}, 95%, 88%, ${star.alpha})`)
      ctx.strokeStyle = grad
      ctx.lineWidth = Math.max(1, star.size * 0.75)
      ctx.beginPath()
      ctx.moveTo(star.x, star.y - streak)
      ctx.lineTo(star.x, star.y)
      ctx.stroke()
    } else {
      ctx.fillStyle = `hsla(${star.hue}, 85%, 90%, ${star.alpha})`
      ctx.beginPath()
      ctx.arc(star.x, star.y, star.size * 0.7, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // 2. 发射阶段粒子
  emitPhaseParticles(dt)

  // 3. 更新并绘制粒子
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i]!
    p.life += dt
    if (p.life >= p.maxLife) {
      particles.splice(i, 1)
      continue
    }
    const ratio = 1 - p.life / p.maxLife
    const damping = Math.pow(p.drag, dt * 60)
    p.vx *= damping
    p.vy = p.vy * damping + p.gravity * dt
    p.x += p.vx * dt
    p.y += p.vy * dt
    p.size = Math.max(0.6, p.size + p.grow * dt)
    p.rotation += p.spin * dt

    if (p.kind === 'mist' || p.kind === 'smoke') {
      const a = p.alpha * ratio * ratio
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size)
      grad.addColorStop(0, `rgba(${p.color}, ${a})`)
      grad.addColorStop(1, `rgba(${p.color}, 0)`)
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx.fill()
    } else if (p.kind === 'spark') {
      ctx.save()
      ctx.globalAlpha = Math.max(0, p.alpha * ratio)
      ctx.strokeStyle = p.color
      ctx.lineWidth = p.size
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(p.x, p.y)
      ctx.lineTo(p.x - p.vx * 0.032, p.y - p.vy * 0.032)
      ctx.stroke()
      ctx.restore()
    } else if (p.kind === 'confetti') {
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.rotation)
      ctx.globalAlpha = Math.max(0, p.alpha * ratio)
      ctx.fillStyle = p.color
      ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9)
      ctx.restore()
    } else {
      ctx.save()
      ctx.globalAlpha = Math.max(0, p.alpha * ratio)
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }
  }

  // 4. 更新并绘制能量环 / 音爆激波环 / 雷达警示波
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const wave = shockwaves[i]!
    wave.radius += (wave.maxRadius - wave.radius) * Math.min(1, dt * 4.8) + 46 * dt
    const progressRatio = wave.radius / wave.maxRadius
    if (progressRatio >= 1) {
      shockwaves.splice(i, 1)
      continue
    }
    const alpha = Math.max(0, wave.alpha * (1 - progressRatio))
    ctx.save()
    ctx.translate(wave.x, wave.y)
    ctx.scale(1, wave.aspect)
    ctx.globalAlpha = alpha
    if (wave.fill) {
      ctx.fillStyle = wave.fill
      ctx.beginPath()
      ctx.arc(0, 0, wave.radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.strokeStyle = wave.color
    ctx.lineWidth = Math.max(1, wave.lineWidth * (1 - progressRatio * 0.65))
    ctx.beginPath()
    ctx.arc(0, 0, wave.radius, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }

  // 5. 成功瞬间的柔和光速跃迁闪光
  if (warpFlashAlpha > 0.005) {
    const grad = ctx.createRadialGradient(canvasW * 0.5, canvasH * 0.34, 0, canvasW * 0.5, canvasH * 0.34, Math.max(canvasW, canvasH) * 0.55)
    grad.addColorStop(0, `rgba(224, 255, 250, ${warpFlashAlpha})`)
    grad.addColorStop(0.45, `rgba(103, 232, 249, ${warpFlashAlpha * 0.45})`)
    grad.addColorStop(1, 'rgba(103, 232, 249, 0)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, canvasW, canvasH)
    warpFlashAlpha = Math.max(0, warpFlashAlpha - dt * 1.15)
  }

  rafId = requestAnimationFrame(renderCanvasFrame)
}

function startCanvasEngine() {
  if (rafId || quiet.value || collapsed.value || !visible.value) return
  resizeCanvas()
  lastFrameTs = 0
  rafId = requestAnimationFrame(renderCanvasFrame)
}

function stopCanvasEngine() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  particles = []
  shockwaves = []
  warpFlashAlpha = 0
  lastStageEffectPhase = ''
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
}

const shouldRunCanvas = computed(() => visible.value && !collapsed.value && !quiet.value)

watch(shouldRunCanvas, async run => {
  if (run) {
    await nextTick()
    startCanvasEngine()
  } else {
    stopCanvasEngine()
  }
}, { immediate: true })

window.addEventListener('resize', resizeCanvas)

onUnmounted(() => {
  query.removeEventListener('change', onMotionChange)
  window.removeEventListener('resize', resizeCanvas)
  clearTimeout(autoCollapseTimer)
  clearTimeout(finishTimer)
  clearInterval(elapsedTimer)
  stopCanvasEngine()
  emitTaskbarProgress('none', 0)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="release-flight"
      :class="[
        `phase-${phase}`,
        { collapsed, quiet, success, stopped, queued, flying, separated: boostersSeparated },
      ]"
      aria-label="发布飞行状态"
    >
      <!-- 灵动发射岛（Dynamic Launch Island）：顶部居中炫彩流光胶囊，不遮挡页面操作 -->
      <div
        v-if="collapsed"
        class="launch-island"
        role="status"
        @click="expandToStage"
      >
        <div class="island-aurora" aria-hidden="true"></div>
        <div class="island-inner">
          <div class="island-top">
            <span class="island-badge">{{ phaseLabel }}</span>
            <strong class="island-title" :title="`${activeFlight?.title || ''} · ${title}`">
              {{ title }}
            </strong>
            <span class="island-percent">{{ pending ? '准备中' : `${displayPercent}%` }}</span>
          </div>

          <div class="island-track" aria-hidden="true">
            <div class="island-track-fill" :style="{ width: `${trackPercent}%` }"></div>
            <div class="island-mini-rocket" :style="{ left: `${trackPercent}%` }">
              <svg viewBox="0 0 36 18" class="mini-rocket-svg">
                <path
                  v-if="!stopped"
                  class="mini-flame"
                  d="M2 9 Q8 5 12 7 L12 11 Q8 13 2 9 Z"
                />
                <path fill="#f4f8ff" d="M12 5 L24 5 Q31 6 34 9 Q31 12 24 13 L12 13 Z" />
                <path fill="#38bdf8" d="M24 5 Q31 6 34 9 Q31 12 24 13 Z" />
                <circle cx="21" cy="9" r="2.2" fill="#0f172a" />
                <path fill="#818cf8" d="M12 5 L8 2 L15 5 Z M12 13 L8 16 L15 13 Z" />
              </svg>
            </div>
          </div>

          <div class="island-actions" @click.stop>
            <button type="button" class="island-btn" @click="expandToStage">展开</button>
            <button v-if="activeFlight?.task" type="button" class="island-btn primary-chip" @click="inspect">
              查看日志
            </button>
            <button v-if="success || stopped" type="button" class="island-btn" @click="closeFlight">
              关闭
            </button>
          </div>
        </div>
      </div>

      <!-- 全屏液态毛玻璃发射舞台（隐约透视下方工作台，严禁死黑割裂） -->
      <template v-else>
        <div class="flight-backdrop" aria-hidden="true">
          <div class="aurora-ribbon aurora-a"></div>
          <div class="aurora-ribbon aurora-b"></div>
        </div>

        <canvas ref="canvasRef" class="flight-canvas" aria-hidden="true"></canvas>

        <!-- 入轨阶段（80%~100%）浮现的柔和弧形大气层极光地平线 -->
        <div class="orbit-horizon" :class="{ active: showHorizon }" aria-hidden="true">
          <div class="horizon-glow"></div>
          <div class="horizon-arc"></div>
        </div>

        <!-- 发射台机械臂 -->
        <div class="launch-gantry" :class="{ open: !queued && !pending }" aria-hidden="true">
          <div class="gantry-arm arm-left"></div>
          <div class="gantry-arm arm-right"></div>
          <div class="gantry-base"></div>
        </div>

        <!-- 2.5D 液态玻璃精雕矢量火箭 -->
        <div class="flight-rocket" :style="rocketStyle" aria-hidden="true">
          <svg viewBox="0 0 220 290" class="glass-rocket">
            <defs>
              <linearGradient id="rf-body" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#dbeafe" />
                <stop offset="32%" stop-color="#ffffff" />
                <stop offset="68%" stop-color="#e0f2fe" />
                <stop offset="100%" stop-color="#93c5fd" />
              </linearGradient>
              <linearGradient id="rf-nose" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#67e8f9" />
                <stop offset="55%" stop-color="#38bdf8" />
                <stop offset="100%" stop-color="#4f46e5" />
              </linearGradient>
              <linearGradient id="rf-booster" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#cbd5e1" />
                <stop offset="45%" stop-color="#f8fafc" />
                <stop offset="100%" stop-color="#94a3b8" />
              </linearGradient>
              <linearGradient id="rf-glass" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.92" />
                <stop offset="100%" stop-color="#1e3a8a" stop-opacity="0.88" />
              </linearGradient>
              <linearGradient id="rf-flame-warm" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#fffbeb" />
                <stop offset="38%" stop-color="#fbbf24" />
                <stop offset="78%" stop-color="#f97316" />
                <stop offset="100%" stop-color="#ef4444" stop-opacity="0" />
              </linearGradient>
              <linearGradient id="rf-flame-ion" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#f0fdff" />
                <stop offset="35%" stop-color="#67e8f9" />
                <stop offset="75%" stop-color="#818cf8" />
                <stop offset="100%" stop-color="#6366f1" stop-opacity="0" />
              </linearGradient>
              <linearGradient id="rf-chute" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#fde68a" stop-opacity="0.88" />
                <stop offset="55%" stop-color="#fb923c" stop-opacity="0.82" />
                <stop offset="100%" stop-color="#ef4444" stop-opacity="0.78" />
              </linearGradient>
            </defs>

            <!-- 逃逸降落伞（仅失败/中断/回滚阶段展开） -->
            <g class="escape-chute" :class="{ deployed: stopped }">
              <path d="M52 54 Q110 -8 168 54 Q138 42 110 46 Q82 42 52 54 Z" fill="url(#rf-chute)" stroke="rgba(255,255,255,0.6)" stroke-width="1.5" />
              <line x1="60" y1="53" x2="110" y2="74" stroke="rgba(255,244,230,0.75)" stroke-width="1.3" />
              <line x1="88" y1="48" x2="110" y2="74" stroke="rgba(255,244,230,0.75)" stroke-width="1.3" />
              <line x1="132" y1="48" x2="110" y2="74" stroke="rgba(255,244,230,0.75)" stroke-width="1.3" />
              <line x1="160" y1="53" x2="110" y2="74" stroke="rgba(255,244,230,0.75)" stroke-width="1.3" />
            </g>

            <!-- 左侧可分离助推器 -->
            <g class="booster booster-left">
              <path d="M62 140 Q52 152 52 170 L52 216 L72 216 L72 152 Z" fill="url(#rf-booster)" stroke="rgba(255,255,255,0.65)" stroke-width="1.2" />
              <path d="M52 198 L36 226 L54 218 Z" fill="#60a5fa" opacity="0.88" />
              <path v-if="phase === 'ascent'" class="booster-flame" d="M56 216 Q62 246 68 216 Z" fill="url(#rf-flame-warm)" />
            </g>

            <!-- 右侧可分离助推器 -->
            <g class="booster booster-right">
              <path d="M158 140 Q168 152 168 170 L168 216 L148 216 L148 152 Z" fill="url(#rf-booster)" stroke="rgba(255,255,255,0.65)" stroke-width="1.2" />
              <path d="M168 198 L184 226 L166 218 Z" fill="#60a5fa" opacity="0.88" />
              <path v-if="phase === 'ascent'" class="booster-flame" d="M152 216 Q158 246 164 216 Z" fill="url(#rf-flame-warm)" />
            </g>

            <!-- 主引擎尾焰（准备：蓝白预燃 / 上升：金橙焰 / 高速与入轨：幽蓝曲速离子焰） -->
            <g class="main-flame" :class="`flame-${phase}`">
              <path
                v-if="phase === 'ascent'"
                d="M90 218 Q84 256 110 286 Q136 256 130 218 Z"
                fill="url(#rf-flame-warm)"
              />
              <path
                v-else-if="phase === 'boost' || phase === 'orbit' || phase === 'succeeded'"
                d="M92 218 Q94 264 110 290 Q126 264 128 218 Z"
                fill="url(#rf-flame-ion)"
              />
              <path
                v-else-if="phase === 'preparing'"
                d="M96 218 Q102 238 110 248 Q118 238 124 218 Z"
                fill="url(#rf-flame-ion)"
                opacity="0.72"
              />
              <path
                v-if="!stopped"
                d="M101 218 Q105 244 110 256 Q115 244 119 218 Z"
                fill="#ffffff"
                opacity="0.88"
              />
            </g>

            <!-- 主箭体（2.5D 液态玻璃精雕） -->
            <g class="rocket-core">
              <path
                d="M110 66 Q76 102 80 186 L88 216 L132 216 L140 186 Q144 102 110 66 Z"
                fill="url(#rf-body)"
                stroke="rgba(255,255,255,0.85)"
                stroke-width="1.6"
              />
              <!-- 顶部陶瓷极光整流罩 -->
              <path d="M110 66 Q91 86 85 112 L135 112 Q129 86 110 66 Z" fill="url(#rf-nose)" />
              <!-- 液态玻璃纵向高光带 -->
              <path d="M97 92 Q91 142 96 206 L104 206 Q100 142 104 92 Z" fill="rgba(255,255,255,0.68)" />
              <!-- 金属分节环 -->
              <rect x="83" y="168" width="54" height="5" rx="2.5" fill="rgba(56, 189, 248, 0.35)" />
              <!-- 液态蓝宝石舷窗 -->
              <circle cx="110" cy="140" r="18" fill="rgba(15, 23, 42, 0.55)" stroke="rgba(255,255,255,0.85)" stroke-width="2.5" />
              <circle cx="110" cy="140" r="13" fill="url(#rf-glass)" />
              <path d="M102 134 Q109 128 117 134" fill="none" stroke="rgba(255,255,255,0.82)" stroke-width="2" stroke-linecap="round" />
              <!-- 底部矢量喷口 -->
              <path d="M94 216 L126 216 L131 226 L89 226 Z" fill="#334155" stroke="rgba(148,163,184,0.65)" stroke-width="1" />
            </g>
          </svg>
        </div>

        <!-- 左侧半透明飞行遥测 HUD -->
        <aside class="telemetry-hud hud-left" aria-hidden="true">
          <div class="hud-label">FLIGHT PHASE</div>
          <div class="hud-phase">{{ phaseLabel }}</div>
          <div class="hud-metric">
            <span class="hud-number">{{ displayPercent }}</span>
            <small>%</small>
          </div>
          <ul v-if="progress?.labels?.length" class="hud-steps">
            <li
              v-for="(stepLabel, idx) in progress.labels"
              :key="stepLabel"
              :class="{ done: idx < progress.completed, current: idx === progress.completed && flying }"
            >
              <i></i>
              <span>{{ stepLabel }}</span>
            </li>
          </ul>
        </aside>

        <!-- 右侧半透明飞行遥测 HUD -->
        <aside class="telemetry-hud hud-right" aria-hidden="true">
          <div class="hud-label">TELEMETRY</div>
          <div class="hud-row">
            <span>耗时</span>
            <strong>{{ elapsedText }}</strong>
          </div>
          <div class="hud-row">
            <span>模拟速度</span>
            <strong>{{ machText }}</strong>
          </div>
          <div class="hud-row">
            <span>任务数</span>
            <strong>{{ activeFlight?.tasks?.length || 1 }}</strong>
          </div>
        </aside>

        <!-- 底部玻璃控制台 -->
        <div class="flight-caption" role="status">
          <span class="flight-caption-name">{{ activeFlight?.title }}</span>
          <strong>{{ title }}</strong>
          <p v-if="activeFlight?.task?.queuePosition">
            队列第 {{ activeFlight.task.queuePosition }} 位{{ activeFlight.task.queueBlocked ? '，需先核对中断任务' : '' }}
          </p>
          <div class="flight-controls">
            <button v-if="activeFlight?.task" type="button" class="stage-btn primary-stage" @click="inspect">
              查看执行记录
            </button>
            <button type="button" class="stage-btn" @click="collapseToIsland">
              收起至灵动岛
            </button>
            <button v-if="success || stopped" type="button" class="stage-btn" @click="closeFlight">
              关闭
            </button>
          </div>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.release-flight {
  position: fixed;
  inset: 0;
  z-index: 180;
  pointer-events: none;
  overflow: hidden;
  color: #f1f7ff;
  font-family: inherit;
}

.release-flight.collapsed {
  inset: 0;
  overflow: visible;
}

/* ========== 全屏液态毛玻璃景深层（保留下方工作台透视感） ========== */
.flight-backdrop {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    circle at 50% 44%,
    rgba(28, 56, 94, 0.34) 0%,
    rgba(15, 28, 50, 0.56) 58%,
    rgba(11, 20, 36, 0.72) 100%
  );
  backdrop-filter: blur(12px) saturate(135%);
  -webkit-backdrop-filter: blur(12px) saturate(135%);
  animation: stage-fade-in 260ms cubic-bezier(0.2, 0.8, 0.3, 1);
  transition: background 480ms ease;
}

.phase-succeeded .flight-backdrop {
  background: radial-gradient(
    circle at 50% 38%,
    rgba(20, 92, 86, 0.34) 0%,
    rgba(13, 44, 58, 0.56) 60%,
    rgba(10, 26, 40, 0.72) 100%
  );
}

.phase-aborted .flight-backdrop {
  background: radial-gradient(
    circle at 50% 45%,
    rgba(118, 42, 32, 0.34) 0%,
    rgba(48, 22, 26, 0.58) 60%,
    rgba(26, 14, 20, 0.74) 100%
  );
}

.aurora-ribbon {
  position: absolute;
  width: 66vw;
  height: 36vh;
  border-radius: 50%;
  filter: blur(68px);
  opacity: 0.42;
  pointer-events: none;
}

.aurora-a {
  left: 8%;
  top: 10%;
  background: linear-gradient(120deg, rgba(56, 189, 248, 0.65), rgba(129, 140, 248, 0.45), rgba(45, 212, 191, 0.4));
  animation: aurora-drift 9s ease-in-out infinite alternate;
}

.aurora-b {
  right: 6%;
  bottom: 18%;
  background: linear-gradient(120deg, rgba(99, 102, 241, 0.5), rgba(34, 211, 238, 0.48), rgba(110, 231, 183, 0.35));
  animation: aurora-drift 11s ease-in-out infinite alternate-reverse;
}

.phase-aborted .aurora-a,
.phase-aborted .aurora-b {
  background: linear-gradient(120deg, rgba(251, 146, 60, 0.46), rgba(239, 68, 68, 0.38));
}

.flight-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

/* ========== 入轨阶段底部弧形大气层极光地平线 ========== */
.orbit-horizon {
  position: absolute;
  left: 50%;
  bottom: -240px;
  width: 145vw;
  height: 320px;
  transform: translateX(-50%) translateY(90px);
  opacity: 0;
  transition: opacity 720ms ease, transform 720ms cubic-bezier(0.2, 0.8, 0.3, 1);
  pointer-events: none;
}

.orbit-horizon.active {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}

.horizon-glow {
  position: absolute;
  inset: 0;
  border-radius: 50% 50% 0 0;
  background: radial-gradient(ellipse at 50% 0%, rgba(103, 232, 249, 0.55) 0%, rgba(52, 211, 153, 0.28) 32%, rgba(15, 23, 42, 0) 70%);
  filter: blur(18px);
}

.horizon-arc {
  position: absolute;
  inset: 24px 0 0;
  border-radius: 50% 50% 0 0;
  border-top: 2px solid rgba(165, 243, 252, 0.78);
  background: linear-gradient(180deg, rgba(14, 42, 68, 0.45), rgba(8, 20, 38, 0.12));
  box-shadow: 0 -8px 34px rgba(56, 189, 248, 0.42);
}

/* ========== 发射台与机械臂 ========== */
.launch-gantry {
  position: absolute;
  left: 50%;
  bottom: 164px;
  width: 220px;
  height: 92px;
  transform: translateX(-50%);
  transition: opacity 500ms ease, transform 500ms ease;
}

.launch-gantry.open {
  opacity: 0.22;
  transform: translateX(-50%) translateY(24px);
}

.gantry-base {
  position: absolute;
  left: 50%;
  bottom: 0;
  width: 186px;
  height: 8px;
  transform: translateX(-50%);
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(148, 163, 184, 0.35), rgba(226, 232, 240, 0.9), rgba(148, 163, 184, 0.35));
  box-shadow: 0 0 18px rgba(125, 211, 252, 0.38);
}

.gantry-arm {
  position: absolute;
  bottom: 8px;
  width: 62px;
  height: 6px;
  border-radius: 4px;
  background: linear-gradient(90deg, rgba(148, 163, 184, 0.8), rgba(224, 242, 254, 0.95));
  transition: transform 620ms cubic-bezier(0.22, 1, 0.36, 1);
}

.arm-left {
  left: 24px;
  transform-origin: left bottom;
  transform: rotate(-32deg);
}

.arm-right {
  right: 24px;
  transform-origin: right bottom;
  transform: rotate(32deg);
}

.launch-gantry.open .arm-left {
  transform: rotate(-82deg);
}

.launch-gantry.open .arm-right {
  transform: rotate(82deg);
}

/* ========== 2.5D 液态玻璃火箭主体与阶段动效 ========== */
.flight-rocket {
  position: absolute;
  left: 50%;
  bottom: 156px;
  width: 176px;
  transition: transform 680ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease;
  will-change: transform;
}

.glass-rocket {
  width: 100%;
  display: block;
  filter: drop-shadow(0 16px 32px rgba(14, 165, 233, 0.28));
}

.phase-preparing .rocket-core {
  animation: prelaunch-tremble 140ms linear infinite;
  transform-origin: 110px 150px;
}

.phase-aborted .glass-rocket {
  animation: chute-sway 2.8s ease-in-out infinite;
  transform-origin: 110px 42px;
  filter: drop-shadow(0 14px 28px rgba(251, 146, 60, 0.32));
}

.main-flame {
  transform-origin: 110px 218px;
  animation: flame-flicker 180ms ease-in-out infinite alternate;
}

.flame-boost,
.flame-orbit,
.flame-succeeded {
  animation: ion-pulse 140ms ease-in-out infinite alternate;
}

/* 助推器分离特效（45%~80% 高速阶段触发） */
.booster {
  transform-origin: 110px 180px;
  transition: transform 950ms cubic-bezier(0.18, 0.89, 0.32, 1.05), opacity 880ms ease;
}

.separated .booster-left {
  transform: translate(-74px, 56px) rotate(-38deg) scale(0.82);
  opacity: 0;
}

.separated .booster-right {
  transform: translate(74px, 56px) rotate(38deg) scale(0.82);
  opacity: 0;
}

.escape-chute {
  opacity: 0;
  transform-origin: 110px 72px;
  transform: scale(0.25) translateY(20px);
  transition: transform 520ms cubic-bezier(0.2, 0.9, 0.3, 1.15), opacity 360ms ease;
}

.escape-chute.deployed {
  opacity: 1;
  transform: scale(1) translateY(0);
}

/* ========== 两侧极简半透明飞行遥测 HUD ========== */
.telemetry-hud {
  position: absolute;
  top: 50%;
  transform: translateY(-56%);
  width: 196px;
  padding: 14px 16px;
  border-radius: 14px;
  background: rgba(15, 28, 48, 0.42);
  border: 1px solid rgba(186, 230, 253, 0.24);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
}

.hud-left {
  left: max(22px, calc(50% - 340px));
}

.hud-right {
  right: max(22px, calc(50% - 340px));
}

.hud-label {
  font-size: 10px;
  letter-spacing: 0.14em;
  color: rgba(186, 230, 253, 0.72);
  margin-bottom: 4px;
}

.hud-phase {
  font-size: 14px;
  font-weight: 600;
  color: #f0f9ff;
}

.hud-metric {
  display: flex;
  align-items: baseline;
  gap: 3px;
  margin: 6px 0 10px;
}

.hud-number {
  font-family: var(--font-mono, monospace);
  font-size: 28px;
  font-weight: 600;
  line-height: 1;
  background: linear-gradient(90deg, #e0f2fe, #67e8f9, #a5b4fc);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.hud-metric small {
  color: rgba(186, 230, 253, 0.78);
  font-size: 12px;
}

.hud-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.hud-steps li {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: rgba(203, 213, 225, 0.62);
}

.hud-steps li i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.45);
  flex-shrink: 0;
}

.hud-steps li.done {
  color: rgba(224, 242, 254, 0.94);
}

.hud-steps li.done i {
  background: #34d399;
  box-shadow: 0 0 8px rgba(52, 211, 153, 0.8);
}

.hud-steps li.current {
  color: #7dd3fc;
  font-weight: 500;
}

.hud-steps li.current i {
  background: #38bdf8;
  box-shadow: 0 0 10px rgba(56, 189, 248, 0.95);
}

.hud-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  border-bottom: 1px solid rgba(186, 230, 253, 0.12);
  font-size: 12px;
  color: rgba(203, 213, 225, 0.8);
}

.hud-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.hud-row strong {
  font-family: var(--font-mono, monospace);
  color: #f0f9ff;
  font-weight: 600;
}

/* ========== 底部控制台 ========== */
.flight-caption {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  width: min(560px, calc(100vw - 32px));
  padding: 14px 20px;
  border-radius: 16px;
  text-align: center;
  pointer-events: auto;
  background: rgba(15, 28, 48, 0.56);
  border: 1px solid rgba(186, 230, 253, 0.28);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.24);
}

.flight-caption-name {
  display: block;
  font-size: 12px;
  color: rgba(186, 230, 253, 0.85);
  margin-bottom: 4px;
}

.flight-caption strong {
  font-size: 16px;
  font-weight: 600;
  color: #f8fafc;
}

.phase-aborted .flight-caption strong {
  color: #fdba74;
}

.phase-succeeded .flight-caption strong {
  color: #6ee7b7;
}

.flight-caption p {
  font-size: 12px;
  color: rgba(226, 232, 240, 0.84);
  margin: 6px 0 0;
}

.flight-controls {
  display: flex;
  gap: 10px;
  justify-content: center;
  flex-wrap: wrap;
  margin-top: 12px;
}

.stage-btn {
  font-size: 12px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid rgba(186, 230, 253, 0.34);
  background: rgba(30, 48, 76, 0.65);
  color: #f0f9ff;
  cursor: pointer;
  transition: background-color 160ms ease, border-color 160ms ease, transform 140ms ease;
}

.stage-btn:hover {
  background: rgba(56, 189, 248, 0.26);
  border-color: rgba(125, 211, 252, 0.72);
}

.stage-btn.primary-stage {
  background: linear-gradient(120deg, rgba(37, 99, 235, 0.85), rgba(14, 165, 233, 0.85));
  border-color: rgba(186, 230, 253, 0.55);
}

/* ========== 灵动发射岛（Dynamic Launch Island） ========== */
.launch-island {
  position: fixed;
  top: calc(var(--desktop-height, 0px) + 10px);
  left: 50%;
  transform: translateX(-50%);
  width: min(468px, calc(100vw - 24px));
  padding: 1.5px;
  border-radius: 999px;
  pointer-events: auto;
  cursor: pointer;
  overflow: hidden;
  box-shadow: 0 12px 32px rgba(10, 22, 42, 0.28), 0 0 24px rgba(56, 189, 248, 0.2);
  animation: island-morph-in 380ms cubic-bezier(0.22, 1, 0.36, 1);
  transition: transform 180ms ease, box-shadow 180ms ease;
}

.launch-island:hover {
  transform: translateX(-50%) translateY(1px);
  box-shadow: 0 14px 36px rgba(10, 22, 42, 0.34), 0 0 28px rgba(56, 189, 248, 0.32);
}

.island-aurora {
  position: absolute;
  inset: -140%;
  background: conic-gradient(
    from 0deg,
    #38bdf8,
    #818cf8,
    #34d399,
    #38bdf8,
    #c084fc,
    #38bdf8
  );
  animation: island-spin 4.2s linear infinite;
}

.phase-succeeded .island-aurora {
  background: conic-gradient(from 0deg, #34d399, #67e8f9, #a7f3d0, #34d399);
}

.phase-aborted .island-aurora {
  background: conic-gradient(from 0deg, #fb923c, #ef4444, #fde68a, #fb923c);
}

.island-inner {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 14px 10px;
  border-radius: 999px;
  background: rgba(15, 25, 42, 0.84);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
}

.island-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.island-badge {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.2);
  color: #7dd3fc;
  border: 1px solid rgba(125, 211, 252, 0.35);
}

.phase-succeeded .island-badge {
  background: rgba(52, 211, 153, 0.22);
  color: #6ee7b7;
  border-color: rgba(110, 231, 183, 0.4);
}

.phase-aborted .island-badge {
  background: rgba(251, 146, 60, 0.22);
  color: #fdba74;
  border-color: rgba(253, 186, 116, 0.45);
}

.island-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  color: #f8fafc;
}

.island-percent {
  flex-shrink: 0;
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  font-weight: 600;
  color: #7dd3fc;
}

.phase-succeeded .island-percent {
  color: #6ee7b7;
}

.phase-aborted .island-percent {
  color: #fdba74;
}

.island-track {
  position: relative;
  height: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.22);
  margin: 2px 6px;
}

.island-track-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #38bdf8, #818cf8, #34d399);
  box-shadow: 0 0 12px rgba(56, 189, 248, 0.65);
  transition: width 360ms cubic-bezier(0.2, 0.8, 0.3, 1);
}

.phase-aborted .island-track-fill {
  background: linear-gradient(90deg, #f97316, #ef4444);
  box-shadow: 0 0 12px rgba(249, 115, 22, 0.6);
}

.island-mini-rocket {
  position: absolute;
  top: 50%;
  width: 28px;
  height: 14px;
  transform: translate(-65%, -50%);
  transition: left 360ms cubic-bezier(0.2, 0.8, 0.3, 1);
  pointer-events: none;
}

.mini-rocket-svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 0 6px rgba(103, 232, 249, 0.72));
}

.mini-flame {
  fill: #fbbf24;
  transform-origin: 12px 9px;
  animation: mini-jet 180ms ease-in-out infinite alternate;
}

.phase-boost .mini-flame,
.phase-orbit .mini-flame,
.phase-succeeded .mini-flame {
  fill: #67e8f9;
}

.island-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.island-btn {
  font-size: 11px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(186, 230, 253, 0.28);
  background: rgba(30, 41, 59, 0.78);
  color: #e2e8f0;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.island-btn:hover {
  background: rgba(56, 189, 248, 0.24);
  border-color: rgba(125, 211, 252, 0.65);
}

.island-btn.primary-chip {
  background: rgba(37, 99, 235, 0.72);
  border-color: rgba(147, 197, 253, 0.5);
  color: #fff;
}

/* ========== 性能模式 / 减少动态效果 ========== */
.quiet .island-aurora {
  animation: none;
  background: linear-gradient(90deg, rgba(56, 189, 248, 0.55), rgba(129, 140, 248, 0.55));
}

.quiet .launch-island,
.quiet .flight-backdrop,
.quiet .aurora-ribbon,
.quiet .main-flame,
.quiet .mini-flame,
.quiet .rocket-core,
.quiet .glass-rocket {
  animation: none !important;
}

.quiet .flight-rocket,
.quiet .island-track-fill,
.quiet .island-mini-rocket {
  transition: none;
}

@media (max-width: 820px) {
  .telemetry-hud {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .island-aurora,
  .launch-island,
  .flight-backdrop,
  .aurora-ribbon,
  .main-flame,
  .mini-flame,
  .rocket-core,
  .glass-rocket {
    animation: none !important;
  }
  .flight-rocket,
  .island-track-fill,
  .island-mini-rocket {
    transition: none;
  }
}

@keyframes stage-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes aurora-drift {
  from { transform: translate(-2%, -2%) scale(1); }
  to { transform: translate(4%, 3%) scale(1.08); }
}

@keyframes prelaunch-tremble {
  0%, 100% { transform: translate(0, 0); }
  25% { transform: translate(-1px, 0.5px); }
  50% { transform: translate(1px, -0.5px); }
  75% { transform: translate(-0.6px, 0.6px); }
}

@keyframes flame-flicker {
  from { transform: scaleY(0.86) scaleX(0.95); }
  to { transform: scaleY(1.12) scaleX(1.04); }
}

@keyframes ion-pulse {
  from { transform: scaleY(0.94) scaleX(0.92); opacity: 0.9; }
  to { transform: scaleY(1.2) scaleX(1.05); opacity: 1; }
}

@keyframes chute-sway {
  0%, 100% { transform: rotate(-4deg); }
  50% { transform: rotate(4deg); }
}

@keyframes island-spin {
  to { transform: rotate(360deg); }
}

@keyframes island-morph-in {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(22px) scale(0.92);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0) scale(1);
  }
}

@keyframes mini-jet {
  from { transform: scaleX(0.72); opacity: 0.75; }
  to { transform: scaleX(1.15); opacity: 1; }
}
</style>
