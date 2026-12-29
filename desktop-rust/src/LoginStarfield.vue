<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-12。
// 登录页 WebGL 星空：程序化星云天穹 + 远处螺旋星系 + 纵深分布的“部署拓扑”节点与流光连线 + 前景漂浮星尘。
// 镜头随指针做轻微视差；页面不可见、离开视口或系统开启“减少动态效果”时停止循环，只保留静帧。
// 初始化失败或图形上下文丢失时通知父组件，继续使用原有 CSS/SVG 背景。
import { onMounted, onUnmounted, ref } from 'vue'
import * as THREE from 'three'
import { createMemoryCosmos, createMemoryGlow } from './memoryCosmos'
import { disposeObject, seeded } from './threeStage'
import { isReduced } from './motion'

const emit = defineEmits<{ ready: []; failed: [] }>()
const host = ref<HTMLElement | null>(null)
const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(55, 1, .1, 320)
const world = new THREE.Group()
const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5)
let renderer: THREE.WebGLRenderer | undefined
let cosmos: ReturnType<typeof createMemoryCosmos> | undefined
let glow: THREE.CanvasTexture | undefined
let sizeObserver: ResizeObserver | undefined
let cleanup: (() => void) | undefined
let elapsed = 0, lastFrame = 0, reduced = false, failed = false
// 指针目标与平滑后的当前值，范围 -1~1。
const aim = { x: 0, y: 0, cx: 0, cy: 0 }
const animated: { material: THREE.ShaderMaterial }[] = []
let galaxy: THREE.Group | undefined
let dust: THREE.Points | undefined
const nodeSprites: { sprite: THREE.Sprite; base: number; phase: number }[] = []

// 拓扑节点沿用原 SVG 的 1600×1000 布局，刻意避开中间登录卡片，并赋予不同纵深。
const layout = [
  [180, 220], [420, 140], [300, 480], [150, 760], [470, 830], [800, 80],
  [1180, 160], [1430, 300], [1300, 590], [1460, 820], [1110, 870], [820, 935],
] as const
const edges = [[0, 1], [0, 2], [1, 2], [2, 3], [3, 4], [2, 4], [1, 5], [5, 6], [6, 7], [7, 8], [6, 8], [8, 9], [9, 10], [8, 10], [10, 11], [4, 11]] as const

function buildGalaxy() {
  // 三旋臂螺旋星系：核心偏暖、旋臂偏蓝紫，放在右上远处缓慢自转，作为画面视觉锚点。
  const group = new THREE.Group()
  const positions: number[] = [], colors: number[] = [], sizes: number[] = []
  const core = new THREE.Color('#ffe2b8'), arm = new THREE.Color('#7f9dff'), edge = new THREE.Color('#b07cff')
  for (let i = 0; i < 14000; i++) {
    const t = Math.pow(seeded(i * 3 + 11), 2.2)
    const radius = .4 + t * 16
    const branch = (i % 3) / 3 * Math.PI * 2
    const spin = radius * .42
    const spread = Math.pow(seeded(i * 3 + 12), 3) * (1.2 + t * 2.6) * (seeded(i * 7) > .5 ? 1 : -1)
    const spreadZ = Math.pow(seeded(i * 3 + 13), 3) * (1.2 + t * 2.6) * (seeded(i * 5) > .5 ? 1 : -1)
    positions.push(Math.cos(branch + spin) * radius + spread, (seeded(i * 11) - .5) * (1.4 - t) * .9, Math.sin(branch + spin) * radius + spreadZ)
    const color = core.clone().lerp(arm, Math.min(1, t * 1.8)).lerp(edge, Math.max(0, t - .55))
    colors.push(color.r, color.g, color.b)
    sizes.push(.35 + Math.pow(seeded(i * 13 + 1), 8) * 2.2)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('starSize', new THREE.Float32BufferAttribute(sizes, 1))
  group.add(new THREE.Points(geometry, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, vertexColors: true, blending: THREE.AdditiveBlending,
    uniforms: { pixelRatio: { value: pixelRatio } },
    vertexShader: `attribute float starSize; uniform float pixelRatio; varying vec3 tint;
      void main(){ tint = color; vec4 view = modelViewMatrix * vec4(position,1.0); gl_PointSize = clamp(starSize * pixelRatio * 120.0 / -view.z, 1.0, 4.0); gl_Position = projectionMatrix * view; }`,
    fragmentShader: `varying vec3 tint; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(tint, exp(-d * d * 4.0) * 0.62); }`,
  })))
  // 核心辉光：两层叠加的柔光精灵。
  for (const [size, opacity, color] of [[6, .9, '#fff1dc'], [16, .45, '#ffd3a0'], [40, .16, '#8fa6ff']] as const) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }))
    sprite.scale.setScalar(size); group.add(sprite)
  }
  // 沿旋臂铺设低透明度星云光团，让旋臂结构在远处也能辨认。
  for (let i = 0; i < 24; i++) {
    const radius = 2.5 + (i % 8) * 1.7, angle = Math.floor(i / 8) / 3 * Math.PI * 2 + radius * .42
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: i % 2 ? '#6f86ff' : '#a77bff', transparent: true, opacity: .16 - (i % 8) * .012, depthWrite: false, blending: THREE.AdditiveBlending }))
    sprite.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius); sprite.scale.setScalar(5 + (i % 8) * .6); group.add(sprite)
  }
  group.position.set(38, 15, -66); group.rotation.set(1.0, 0, -.42)
  return group
}

function buildTopology() {
  const group = new THREE.Group()
  const points = layout.map(([x, y], i) => new THREE.Vector3((x / 1600 - .5) * 60, -(y / 1000 - .5) * 38, -36 + (seeded(i * 9) - .5) * 14))
  points.forEach((point, i) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: i % 4 === 0 ? '#b9c9ff' : '#8fb3ff', transparent: true, opacity: .9, depthWrite: false, blending: THREE.AdditiveBlending }))
    const base = .9 + seeded(i * 5) * .6
    sprite.scale.setScalar(base); sprite.position.copy(point); group.add(sprite)
    nodeSprites.push({ sprite, base, phase: seeded(i * 3) * Math.PI * 2 })
  })
  // 连线为轻微弯曲的弧线，沿线有错峰流动的数据包光点，表达发布链路。
  edges.forEach(([a, b], i) => {
    const from = points[a]!, to = points[b]!
    const control = from.clone().add(to).multiplyScalar(.5).add(new THREE.Vector3(0, 0, 3 + seeded(i) * 3))
    const curvePoints = new THREE.QuadraticBezierCurve3(from, control, to).getPoints(48)
    const geometry = new THREE.BufferGeometry().setFromPoints(curvePoints)
    geometry.setAttribute('along', new THREE.Float32BufferAttribute(curvePoints.map((_, n) => n / 48), 1))
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { time: { value: 0 }, offset: { value: seeded(i * 17) }, speed: { value: .1 + seeded(i * 19) * .08 }, packet: { value: i % 2 === 0 ? 1 : 0 } },
      vertexShader: `attribute float along; varying float t; void main(){ t = along; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform float time; uniform float offset; uniform float speed; uniform float packet; varying float t;
        void main(){ float head = fract(time * speed + offset); float d = t - head; float pulse = exp(-d * d * 500.0) * packet;
          gl_FragColor = vec4(mix(vec3(0.55, 0.68, 1.0), vec3(0.85, 0.95, 1.0), pulse), 0.12 + pulse * 0.85); }`,
    })
    animated.push({ material })
    group.add(new THREE.Line(geometry, material))
  })
  return group
}

function buildDust() {
  // 前景星尘：近处缓慢漂移的细小颗粒，配合指针视差产生纵深。
  const positions: number[] = [], seeds: number[] = []
  for (let i = 0; i < 700; i++) {
    positions.push((seeded(i * 4) - .5) * 70, (seeded(i * 4 + 1) - .5) * 44, -6 - seeded(i * 4 + 2) * 26)
    seeds.push(seeded(i * 4 + 3))
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('seed', new THREE.Float32BufferAttribute(seeds, 1))
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { time: { value: 0 }, pixelRatio: { value: pixelRatio } },
    vertexShader: `attribute float seed; uniform float time; uniform float pixelRatio; varying float alpha;
      void main(){
        // 颗粒缓慢上浮并左右轻摆，超出范围后从底部循环回来，循环边缘淡出避免闪现。
        vec3 p = position;
        p.x += sin(time * 0.05 + seed * 30.0) * 1.2;
        p.y = mod(position.y + time * (0.12 + seed * 0.2) + 22.0, 44.0) - 22.0;
        vec4 view = modelViewMatrix * vec4(p, 1.0);
        alpha = (0.25 + seed * 0.5) * (1.0 - smoothstep(16.0, 22.0, abs(p.y)));
        gl_PointSize = clamp((0.6 + seed * 1.6) * pixelRatio * 26.0 / -view.z, 1.0, 5.0);
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `varying float alpha; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vec3(0.75, 0.85, 1.0), exp(-d * d * 4.0) * alpha); }`,
  })
  animated.push({ material })
  return new THREE.Points(geometry, material)
}

function frame(time: number, still: boolean) {
  const t = still ? 0 : time
  cosmos?.update(t, still)
  for (const { material } of animated) material.uniforms.time!.value = t
  if (galaxy) galaxy.rotation.y = t * .02
  nodeSprites.forEach(({ sprite, base, phase }) => sprite.scale.setScalar(base * (still ? 1 : 1 + Math.sin(t * 1.1 + phase) * .18)))
  // 镜头缓慢漂移 + 指针视差，插值平滑，避免跟手抖动。
  aim.cx += (aim.x - aim.cx) * (still ? 1 : .04); aim.cy += (aim.y - aim.cy) * (still ? 1 : .04)
  camera.position.set(aim.cx * 2.2 + Math.sin(t * .03) * 1.5, -aim.cy * 1.4 + Math.cos(t * .025) * .8, 0)
  camera.lookAt(aim.cx * 4, -aim.cy * 2.5, -60)
  world.rotation.z = Math.sin(t * .015) * .02
  renderer?.render(scene, camera)
}
function animate(now: number) {
  if (now - lastFrame < 1000 / 30) return
  elapsed += Math.min((now - lastFrame) / 1000, .1); lastFrame = now
  frame(elapsed, false)
}
function sync() {
  if (!renderer || failed) return
  lastFrame = performance.now()
  const running = document.visibilityState !== 'hidden' && !reduced
  renderer.setAnimationLoop(running ? animate : null)
  frame(elapsed, reduced)
}
function track(event: PointerEvent) {
  if (event.pointerType === 'touch') return
  aim.x = event.clientX / innerWidth * 2 - 1; aim.y = event.clientY / innerHeight * 2 - 1
}
onMounted(() => {
  if (!host.value) return
  try {
    reduced = isReduced()
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power' })
    renderer.setPixelRatio(pixelRatio); renderer.setClearColor('#070b17', 1)
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.4
    const canvas = renderer.domElement
    host.value.appendChild(canvas)
    glow = createMemoryGlow()
    scene.add(camera, world)
    cosmos = createMemoryCosmos(scene, camera, glow)
    galaxy = buildGalaxy(); dust = buildDust()
    world.add(galaxy, buildTopology(), dust)
    const lost = (event: Event) => { event.preventDefault(); failed = true; renderer?.setAnimationLoop(null); emit('failed') }
    canvas.addEventListener('webglcontextlost', lost)
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const motionChange = () => { reduced = isReduced(); sync() }
    motion.addEventListener('change', motionChange)
    document.addEventListener('visibilitychange', sync)
    if (!reduced) window.addEventListener('pointermove', track, { passive: true })
    sizeObserver = new ResizeObserver(() => {
      if (!host.value || !renderer) return
      const width = host.value.clientWidth, height = host.value.clientHeight
      if (!width || !height) return
      renderer.setSize(width, height); camera.aspect = width / height
      // 竖屏时拉宽视野，保证两侧拓扑节点仍在画面内。
      camera.fov = camera.aspect < 1 ? 70 : 55; camera.updateProjectionMatrix()
      frame(elapsed, reduced)
    })
    sizeObserver.observe(host.value)
    cleanup = () => {
      canvas.removeEventListener('webglcontextlost', lost); motion.removeEventListener('change', motionChange)
      document.removeEventListener('visibilitychange', sync); window.removeEventListener('pointermove', track)
    }
    sync(); emit('ready')
  } catch { failed = true; emit('failed') }
})
onUnmounted(() => {
  renderer?.setAnimationLoop(null); cleanup?.(); sizeObserver?.disconnect()
  disposeObject(world, new Set(glow ? [glow] : [])); cosmos?.dispose(); glow?.dispose()
  renderer?.dispose(); renderer?.forceContextLoss(); renderer?.domElement.remove()
})
</script>

<template><div ref="host" class="login-starfield"></div></template>

<style scoped>
.login-starfield{position:absolute;inset:0}.login-starfield :deep(canvas){display:block;width:100%;height:100%}
</style>
