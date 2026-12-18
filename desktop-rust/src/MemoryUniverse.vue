<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { createMemoryCosmos, createMemoryGlow } from './memoryCosmos'
import { applyStageQuality, createStageComposer, createStageEnvironment, disposeObject, glslNoise, seeded, stagePixelRatio } from './threeStage'
import { isReduced } from './motion'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'
import { memoryCategories, memoryColors, type AIMemory } from './memory'

const props = defineProps<{ memories: AIMemory[]; selected: string }>()
const emit = defineEmits<{ select: [id: string]; link: [source: string, target: string] }>()
const host = ref<HTMLElement | null>(null)
const error = ref('')
const hover = ref('')
let renderer: THREE.WebGLRenderer | undefined
let controls: OrbitControls | undefined
let composer: EffectComposer | undefined
let cosmos: ReturnType<typeof createMemoryCosmos> | undefined
let glow: THREE.CanvasTexture | undefined
let motion: MediaQueryList | undefined
let inView = true
let viewportObserver: IntersectionObserver | undefined
let elapsed = 0, lastFrame = 0
const scene = new THREE.Scene()
const content = new THREE.Group()
const camera = new THREE.PerspectiveCamera(43, 1, .1, 300)
const ray = new THREE.Raycaster()
const pointer = new THREE.Vector2()
const nodes = new Map<string, THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>>()
let observer: ResizeObserver | undefined
let cleanup: (() => void) | undefined
let offPerformance: (() => void) | undefined
let moveFrame = 0
let latestMove: PointerEvent | undefined
let disposed = false
const pickable: THREE.Object3D[] = []
const intersections: THREE.Intersection[] = []
const dragPoint = new THREE.Vector3()
const memoryIndex = computed(() => new Map(props.memories.map(memory => [memory.id, memory])))
let drag: { id: string; pointer: number; x: number; y: number; moved: boolean; origin: THREE.Vector3; plane: THREE.Plane } | undefined

// 动态元素集合：恒星表面、旋转星尘与关联流光都由同一时钟驱动。
const suns: THREE.ShaderMaterial[] = []
const swirls: THREE.Object3D[] = []
const flows: THREE.ShaderMaterial[] = []
// 选中标记独立于 content，重建星图时不会被释放。
const marker = new THREE.Group()
let environment: ReturnType<typeof createStageEnvironment> | undefined

function render() {
  if (!renderer || error.value || document.visibilityState === 'hidden' || !inView) return
  const node = nodes.get(props.selected)
  marker.visible = !!node
  if (node) { marker.position.copy(node.position); marker.lookAt(camera.position) }
  // 性能模式跳过泛光后处理，直接渲染。
  composer && !isPerformanceMode() ? composer.render() : renderer.render(scene, camera)
}
function tick(time: number, reduced: boolean) {
  const t = reduced ? 0 : time
  for (const sun of suns) sun.uniforms.time!.value = t
  for (const flow of flows) flow.uniforms.time!.value = t
  swirls.forEach((swirl, i) => { swirl.rotation.y = -t * (.035 + i * .004) })
  if (marker.children[0]) marker.children[0].rotation.z = t * .6
  if (marker.children[1]) marker.children[1].rotation.z = -t * .9
}
function animate(time: number) {
  if (time - lastFrame < 1000 / 30) return
  elapsed += Math.min((time - lastFrame) / 1000, .1); lastFrame = time
  cosmos?.update(elapsed, isReduced()); tick(elapsed, isReduced()); render()
}
function updateAnimation() {
  lastFrame = performance.now()
  renderer?.setAnimationLoop(document.visibilityState === 'hidden' || !inView || isReduced() || error.value ? null : animate)
  cosmos?.update(elapsed, isReduced()); tick(elapsed, isReduced()); render()
}
function disposeGroup() {
  // 缓存拥有星球纹理，即使初始化中断、纹理尚未挂入场景，也要释放。
  try { disposeObject(content, new Set([...(glow ? [glow] : []), ...planetTextures.values()])) }
  finally { for (const texture of planetTextures.values()) texture.dispose(); planetTextures.clear() }
  content.clear(); nodes.clear(); pickable.length = 0; intersections.length = 0; suns.length = 0; swirls.length = 0; flows.length = 0
}
function resetView() {
  const bounds = new THREE.Box3()
  for (const node of nodes.values()) bounds.expandByPoint(node.position)
  const span = bounds.isEmpty() ? 6 : Math.max(6, bounds.getSize(new THREE.Vector3()).length())
  const distance = Math.max(15, span * 1.9 / Math.min(camera.aspect || 1, 1.4))
  camera.position.set(0, distance * .65, distance * .76)
  controls?.target.set(0, 0, 0); controls?.update(); render()
}
function halo(parent: THREE.Object3D, color: THREE.Color, size: number, opacity: number) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }))
  sprite.scale.setScalar(size); parent.add(sprite)
}
// 主题恒星：分形噪声驱动的等离子表面 + 临边增亮，颜色取自记忆主题色。
function sunMaterial(color: THREE.Color) {
  const material = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, tint: { value: color.clone() } },
    vertexShader: `varying vec3 local; varying vec3 normalView; varying vec3 viewDir;
      void main(){ local = position; normalView = normalize(normalMatrix * normal);
        vec4 view = modelViewMatrix * vec4(position, 1.0); viewDir = normalize(-view.xyz); gl_Position = projectionMatrix * view; }`,
    fragmentShader: `${glslNoise}
      uniform float time; uniform vec3 tint; varying vec3 local; varying vec3 normalView; varying vec3 viewDir;
      void main(){
        vec3 p = normalize(local) * 3.2;
        float cells = fbm(p + vec3(time * 0.12, -time * 0.08, time * 0.05));
        float spots = fbm(p * 2.4 - vec3(0.0, time * 0.15, 0.0));
        float rim = pow(1.0 - max(dot(normalView, viewDir), 0.0), 2.2);
        vec3 hot = mix(tint, vec3(1.0, 0.97, 0.9), 0.55);
        vec3 color = mix(tint * 0.9, hot, smoothstep(0.35, 0.75, cells)) * (0.75 + spots * 0.6);
        gl_FragColor = vec4(color * 1.45 + tint * rim * 2.0, 1.0);
      }`,
  })
  suns.push(material)
  return material
}
// 气态行星条带纹理：按主题色程序生成，带湍流扰动，每次重建结果一致。
const planetTextures = new Map<string, THREE.CanvasTexture>()
function planetTexture(category: string, color: THREE.Color) {
  const cached = planetTextures.get(category)
  if (cached) return cached
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 128
  const ctx = canvas.getContext('2d')!
  const seed = category.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0)
  for (let y = 0; y < 128; y++) {
    const band = Math.sin(y * .19 + seeded(seed) * 6) * .5 + Math.sin(y * .53 + seeded(seed + 1) * 9) * .3 + seeded(seed + y) * .2
    for (let x = 0; x < 256; x += 4) {
      const swirl = Math.sin(x * .05 + y * .11 + seeded(seed + 7) * 6) * .08
      const light = .55 + (band + swirl) * .32
      const shade = color.clone().lerp(new THREE.Color('#ffffff'), Math.max(0, light - .7)).multiplyScalar(Math.min(1.15, light))
      ctx.fillStyle = `#${shade.getHexString()}`; ctx.fillRect(x, y, 4, 1)
    }
  }
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.wrapS = THREE.RepeatWrapping
  planetTextures.set(category, texture)
  return texture
}
// 大气层：背面渲染的菲涅尔外壳，让星球边缘出现柔和的主题色辉光。
function atmosphere(parent: THREE.Mesh, color: THREE.Color, radius: number, strength: number) {
  const shell = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.32, 32, 20), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    uniforms: { tint: { value: color.clone() }, strength: { value: strength } },
    vertexShader: `varying vec3 normalView; varying vec3 viewDir; void main(){ normalView = normalize(normalMatrix * normal); vec4 view = modelViewMatrix * vec4(position,1.0); viewDir = normalize(-view.xyz); gl_Position = projectionMatrix * view; }`,
    fragmentShader: `uniform vec3 tint; uniform float strength; varying vec3 normalView; varying vec3 viewDir;
      void main(){ float f = pow(clamp(0.78 + dot(normalView, viewDir), 0.0, 1.0), 3.0); gl_FragColor = vec4(tint * 1.6, f * strength); }`,
  }))
  shell.raycast = () => {}
  parent.add(shell)
}
// 关联线：抬升的贝塞尔弧线，沿线有缓慢流动的光脉冲，表达记忆之间的引用方向。
function relation(from: THREE.Vector3, to: THREE.Vector3, index: number) {
  const lift = from.distanceTo(to) * .28
  const control = from.clone().add(to).multiplyScalar(.5).add(new THREE.Vector3(0, lift, 0))
  const curve = new THREE.QuadraticBezierCurve3(from.clone(), control, to.clone())
  const points = curve.getPoints(64)
  const geometry = new THREE.BufferGeometry().setFromPoints(points)
  geometry.setAttribute('along', new THREE.Float32BufferAttribute(points.map((_, i) => i / 64), 1))
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { time: { value: 0 }, offset: { value: seeded(index) } },
    vertexShader: `attribute float along; varying float t; void main(){ t = along; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform float time; uniform float offset; varying float t;
      void main(){ float head = fract(time * 0.22 + offset); float d = t - head; float pulse = exp(-d * d * 260.0);
        float edge = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.92, 1.0, t));
        gl_FragColor = vec4(mix(vec3(0.87, 0.74, 0.51), vec3(1.0, 0.95, 0.82), pulse) * (1.0 + pulse * 2.0), (0.38 + pulse * 0.62) * edge); }`,
  })
  flows.push(material)
  content.add(new THREE.Line(geometry, material))
}
function rebuild() {
  if (disposed) return
  if (drag) { const node = nodes.get(drag.id); if (node) node.position.copy(drag.origin); drag = undefined; if (controls) controls.enabled = true }
  disposeGroup()
  const groups = memoryCategories.filter(category => props.memories.some(m => m.category === category))
  // 主题之间根据共同项目和显式连线轻微靠近，布局保持确定性，刷新不会随机跳位。
  const centers = new Map(groups.map((category, i) => [category, new THREE.Vector3(Math.cos(i / groups.length * Math.PI * 2) * (groups.length > 1 ? 9 : 0), 0, Math.sin(i / groups.length * Math.PI * 2) * (groups.length > 1 ? 7 : 0))]))
  for (let step = 0; step < 24; step++) {
    const moves = new Map(groups.map(category => [category, new THREE.Vector3()]))
    groups.forEach((a, i) => groups.slice(i + 1).forEach(b => {
      const left = props.memories.filter(m => m.category === a), right = props.memories.filter(m => m.category === b)
      const related = left.some(m => right.some(n => (m.project && m.project === n.project) || m.relatedIds.includes(n.id)))
      const delta = centers.get(b)!.clone().sub(centers.get(a)!)
      const distance = Math.max(1, delta.length())
      const force = ((related ? .055 : .015) * (distance - 12) - 1.5 / distance) * .15
      moves.get(a)!.addScaledVector(delta.normalize(), force); moves.get(b)!.addScaledVector(delta, -force)
    }))
    groups.forEach(category => centers.get(category)!.add(moves.get(category)!))
  }
  groups.forEach((category, groupIndex) => {
    const center = centers.get(category)!
    const color = new THREE.Color(memoryColors[category])
    const star = new THREE.Mesh(new THREE.SphereGeometry(.55, 64, 40), sunMaterial(color))
    halo(star, color, 3.2, .9); halo(star, color, 7.5, .45)
    star.position.copy(center); content.add(star)
    // 星尘呈双旋臂分布并缓慢自转，内核偏暖白、外缘为主题色；它们不是记忆节点。
    const swirl = new THREE.Group(); swirl.position.copy(center); swirl.rotation.x = (seeded(groupIndex) - .5) * .18
    const dustPositions: number[] = [], dustColors: number[] = [], dustSizes: number[] = []
    const warm = new THREE.Color('#fff1dc')
    for (let n = 0; n < 1500; n++) {
      const t = Math.pow(seeded(n * 3 + groupIndex * 997), .75)
      const radius = .75 + t * 4.9
      const arm = (n % 2) * Math.PI
      const scatter = (seeded(n * 3 + 1 + groupIndex * 997) - .5) * (.35 + t * .9)
      const angle = arm + radius * 1.05 + scatter
      const height = (seeded(n * 3 + 2 + groupIndex * 997) - .5) * .5 * (1 - t * .6)
      dustPositions.push(Math.cos(angle) * radius, height, Math.sin(angle) * radius * .78)
      const tint = warm.clone().lerp(color, Math.min(1, t * 1.4)).multiplyScalar(1 - t * .45)
      dustColors.push(tint.r, tint.g, tint.b)
      dustSizes.push(.5 + Math.pow(seeded(n * 5 + groupIndex), 6) * 2.5)
    }
    const dust = new THREE.BufferGeometry()
    dust.setAttribute('position', new THREE.Float32BufferAttribute(dustPositions, 3))
    dust.setAttribute('color', new THREE.Float32BufferAttribute(dustColors, 3))
    dust.setAttribute('dustSize', new THREE.Float32BufferAttribute(dustSizes, 1))
    swirl.add(new THREE.Points(dust, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, vertexColors: true, blending: THREE.AdditiveBlending,
      uniforms: { pixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
      vertexShader: `attribute float dustSize; uniform float pixelRatio; varying vec3 tint;
        void main(){ tint = color; vec4 view = modelViewMatrix * vec4(position,1.0); gl_PointSize = clamp(dustSize * pixelRatio * 40.0 / -view.z, 1.0, 9.0); gl_Position = projectionMatrix * view; }`,
      fragmentShader: `varying vec3 tint; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(tint, exp(-d * d * 4.5) * 0.85); }`,
    })))
    swirl.raycast = () => {}
    swirls.push(swirl); content.add(swirl)
    const members = props.memories.filter(m => m.category === category).sort((a, b) => a.created.localeCompare(b.created))
    const surface = planetTexture(category, color)
    members.forEach((memory, i) => {
      const orbit = 2.4 + Math.sqrt(i) * .75
      const angle = i * 2.399963
      const candidate = memory.status === 'candidate'
      const size = candidate ? .21 : .29
      const geometry = new THREE.SphereGeometry(size, 40, 28)
      const material = new THREE.MeshStandardMaterial({ color: '#ffffff', map: candidate ? null : surface, roughness: .55, metalness: .05, transparent: candidate || !memory.enabled, opacity: candidate ? .55 : memory.enabled ? 1 : .35, emissive: color, emissiveIntensity: .45, wireframe: candidate })
      if (candidate) material.color.copy(color)
      const planet = new THREE.Mesh(geometry, material)
      planet.rotation.set(seeded(i + 31) * .6, seeded(i + 57) * Math.PI * 2, 0)
      halo(planet, color, 2.2, candidate || !memory.enabled ? .16 : .38)
      if (!candidate) atmosphere(planet, color, size, memory.enabled ? .85 : .3)
      // 部分已确认记忆带行星环，增加辨识度；环随星球一起缩放，但不参与拾取。
      if (!candidate && i % 3 === 1) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(size * 1.45, size * 2.15, 64), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .4, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }))
        ring.rotation.x = Math.PI / 2.4; ring.raycast = () => {}; planet.add(ring)
      }
      planet.position.set(center.x + Math.cos(angle) * orbit, Math.sin(i * 1.8) * .65, center.z + Math.sin(angle) * orbit)
      planet.userData.id = memory.id; nodes.set(memory.id, planet); content.add(planet)
      if (i % 6 === 0) {
        const points = Array.from({ length: 129 }, (_, n) => new THREE.Vector3(center.x + Math.cos(n / 128 * Math.PI * 2) * orbit, -.2, center.z + Math.sin(n / 128 * Math.PI * 2) * orbit))
        content.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, transparent: true, opacity: .14 })))
      }
    })
  })
  const drawn = new Set<string>()
  for (const memory of props.memories) {
    for (const id of memory.relatedIds) {
      const key = [memory.id, id].sort().join(':')
      const from = nodes.get(memory.id), to = nodes.get(id)
      if (!from || !to || drawn.has(key)) continue
      drawn.add(key)
      relation(from.position, to.position, drawn.size)
    }
  }
  tick(elapsed, isReduced()); highlight()
}
function highlight() {
  for (const [id, mesh] of nodes) { mesh.scale.setScalar(id === props.selected ? 1.45 : 1); mesh.material.emissiveIntensity = id === props.selected ? 1.1 : .32 }
  render()
}
// 选中瞄准环：内外两层反向旋转的虚线圈，始终面向相机。
function createMarker() {
  const ring = (radius: number, segments: number, opacity: number) => {
    const points: THREE.Vector3[] = []
    for (let i = 0; i < segments; i++) {
      const a = i / segments * Math.PI * 2, b = (i + .55) / segments * Math.PI * 2
      points.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0), new THREE.Vector3(Math.cos(b) * radius, Math.sin(b) * radius, 0))
    }
    return new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: '#f3dcb0', transparent: true, opacity, depthTest: false }))
  }
  marker.add(ring(.78, 24, .9), ring(.98, 6, .55)); marker.children.forEach(child => { child.renderOrder = 5 }); marker.visible = false
}
function aim(event: PointerEvent) {
  const bounds = renderer!.domElement.getBoundingClientRect()
  pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -(event.clientY - bounds.top) / bounds.height * 2 + 1)
  ray.setFromCamera(pointer, camera)
}
function hit(exclude = '') {
  if (pickable.length !== nodes.size) { pickable.length = 0; pickable.push(...nodes.values()) }
  intersections.length = 0
  ray.intersectObjects(pickable, false, intersections)
  const target = intersections.find(item => item.object.userData.id !== exclude)?.object as THREE.Mesh | undefined
  intersections.length = 0
  return target
}
// 高频移动事件按帧合并，松手时仍同步计算最终目标。
function queuedMove(event: PointerEvent) {
  latestMove = event
  if (moveFrame) return
  moveFrame = requestAnimationFrame(() => {
    moveFrame = 0
    const current = latestMove; latestMove = undefined
    if (current && !disposed) move(current)
  })
}
function cancelMove() { cancelAnimationFrame(moveFrame); moveFrame = 0; latestMove = undefined }
function down(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || !renderer || drag) return
  aim(event); const node = hit(); if (!node) return
  event.stopImmediatePropagation()
  const id = String(node.userData.id)
  drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false, origin: node.position.clone(), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), node.position) }
  if (controls) controls.enabled = false
  renderer.domElement.setPointerCapture(event.pointerId)
  emit('select', id)
}
function move(event: PointerEvent) {
  if (!renderer) return
  aim(event)
  if (!drag) { const node = hit(); hover.value = memoryIndex.value.get(String(node?.userData.id))?.content || ''; return }
  if (event.pointerId !== drag.pointer) return
  if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 7 && !drag.moved) return
  drag.moved = true
  const point = ray.ray.intersectPlane(drag.plane, dragPoint)
  if (point) nodes.get(drag.id)?.position.copy(point)
  const target = hit(drag.id)
  hover.value = target ? '松开以关联这两条记忆' : '拖到另一颗星球上建立关联'
  render()
}
function up(event: PointerEvent) {
  cancelMove()
  if (!drag || drag.pointer !== event.pointerId || !renderer) return
  aim(event)
  const target = drag.moved && event.type === 'pointerup' ? hit(drag.id) : undefined
  const source = drag.id
  nodes.get(source)?.position.copy(drag.origin)
  if (renderer.domElement.hasPointerCapture(drag.pointer)) renderer.domElement.releasePointerCapture(drag.pointer)
  drag = undefined; hover.value = ''; if (controls) controls.enabled = true; render()
  if (target) emit('link', source, String(target.userData.id))
}
function visibility() {
  if (document.hidden) cancelMove()
  if (document.visibilityState === 'hidden' && drag) { nodes.get(drag.id)?.position.copy(drag.origin); drag = undefined; if (controls) controls.enabled = true }
  updateAnimation()
}
watch(() => props.memories.map(memory => [memory.id, memory.version, memory.category, memory.project, memory.status, memory.enabled].join(':')).join('|'), rebuild)
watch(() => props.selected, highlight)
onMounted(() => {
  if (!host.value) return
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(stagePixelRatio()); renderer.setClearColor('#060b18', 1)
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1
    composer = createStageComposer(renderer, scene, camera, { strength: .8, radius: .6, threshold: .78 })
    environment = createStageEnvironment(renderer, scene, .35)
    glow = createMemoryGlow(); scene.add(camera); cosmos = createMemoryCosmos(scene, camera, glow)
    motion = window.matchMedia('(prefers-reduced-motion: reduce)'); motion.addEventListener('change', updateAnimation)
    offPerformance = onPerformanceModeChange(() => { if (renderer) applyStageQuality(renderer, composer, host.value); updateAnimation() })
    const canvas = renderer.domElement
    canvas.setAttribute('aria-label', '记忆星图，可旋转缩放；也可通过右侧列表选择和关联记忆')
    canvas.setAttribute('role', 'img')
    const lost = (event: Event) => { event.preventDefault(); error.value = '图形上下文暂不可用，可继续使用记忆列表。'; updateAnimation() }
    // 在后续初始化前登记清理，中途失败也不会遗留全局订阅与画布监听。
    cleanup = () => { canvas.removeEventListener('pointerdown', down, true); canvas.removeEventListener('pointermove', queuedMove); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up); canvas.removeEventListener('webglcontextlost', lost); document.removeEventListener('visibilitychange', visibility) }
    host.value.appendChild(canvas)
    createMarker(); scene.add(content, marker, new THREE.HemisphereLight('#d9eaff', '#1e2440', .85))
    const light = new THREE.DirectionalLight('#ffffff', 2); light.position.set(3, 15, 10); scene.add(light)
    // 先注册记忆拖拽，再建立相机控制，避免拖动星球时旋转场景。
    canvas.addEventListener('pointerdown', down, true); canvas.addEventListener('pointermove', queuedMove); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up)
    canvas.addEventListener('webglcontextlost', lost)
    controls = new OrbitControls(camera, canvas); controls.enableDamping = false; controls.minDistance = 5; controls.maxDistance = 85; controls.addEventListener('change', render)
    rebuild(); resetView()
    let firstSize = true
    observer = new ResizeObserver(() => {
      if (!host.value || !renderer) return
      const width = host.value.clientWidth, height = host.value.clientHeight
      if (!width || !height) return
      renderer.setSize(width, height); composer?.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix()
      if (firstSize) { resetView(); firstSize = false }
      render()
    }); observer.observe(host.value)
    document.addEventListener('visibilitychange', visibility)
    viewportObserver = new IntersectionObserver(entries => { inView = !!entries[0]?.isIntersecting; updateAnimation() }); viewportObserver.observe(host.value)
    updateAnimation()
  } catch { error.value = '当前设备无法显示 3D 星图，可继续通过右侧列表管理所有记忆。'; disposeScene() }
})
function disposeScene() {
  if (disposed) return
  disposed = true; cancelMove(); drag = undefined
  const releases = [() => renderer?.setAnimationLoop(null), () => offPerformance?.(), () => cleanup?.(),
    () => observer?.disconnect(), () => viewportObserver?.disconnect(), () => motion?.removeEventListener('change', updateAnimation),
    () => controls?.dispose(), disposeGroup, () => disposeObject(marker), () => environment?.dispose(), () => cosmos?.dispose(),
    () => glow?.dispose(), ...((composer?.passes || []).map(pass => () => pass.dispose())), () => composer?.dispose(),
    () => renderer?.dispose(), () => renderer?.forceContextLoss(), () => renderer?.domElement.remove()]
  for (const release of releases) { try { release() } catch { /* 单项释放失败不阻断其余资源清理。 */ } }
  renderer = undefined; composer = undefined; controls = undefined; cosmos = undefined; glow = undefined; environment = undefined
  offPerformance = cleanup = undefined; planetTextures.clear(); scene.environment = null; scene.clear()
}
onUnmounted(disposeScene)
defineExpose({ resetView })
</script>

<template><div class="memory-universe"><div ref="host" class="memory-canvas"></div><div class="memory-universe-title"><span>YOUR MEMORY / CONSTELLATIONS</span><strong>让每一次了解，都有迹可循。</strong></div><div v-if="error" class="memory-render-error" role="status">{{ error }}</div><div v-else-if="!memories.length" class="memory-universe-empty"><span>✦</span><strong>你的星图，等待第一颗星。</strong><p>手动添加记忆，或开启候选提取后与小柚聊聊。</p></div><div class="memory-legend"><span v-for="category in memoryCategories" :key="category"><i :style="{ background: memoryColors[category] }"></i>{{ category }}</span></div><p class="memory-universe-help">{{ hover || '拖动空白旋转 · 滚轮缩放 · 点选星球 · 拖拽星球到另一颗以关联' }}</p></div></template>

<style scoped>
.memory-universe{position:relative;height:570px;min-width:0;background:#0d1727;color:#deebf5;overflow:hidden;border-radius:14px;border:1px solid #26384f}.memory-canvas{position:absolute;inset:0;touch-action:none}.memory-canvas :deep(canvas){display:block;max-width:100%}.memory-universe-title{position:absolute;left:25px;top:25px;pointer-events:none;right:25px}.memory-universe-title span{display:block;color:#7d95b1;font:9px/1.8 Consolas,monospace;letter-spacing:.15em}.memory-universe-title strong{display:block;margin-top:8px;font-size:18px;font-weight:500;letter-spacing:.03em}.memory-universe-empty,.memory-render-error{position:absolute;inset:30% 25px auto;text-align:center;pointer-events:none}.memory-universe-empty>span{display:block;color:#d2b58e;font-size:46px;margin-bottom:15px}.memory-universe-empty strong{font-size:16px;font-weight:500}.memory-universe-empty p,.memory-render-error{font-size:12px;line-height:1.9;color:#9fb2c9}.memory-legend{position:absolute;left:24px;right:24px;bottom:55px;display:flex;gap:12px;flex-wrap:wrap;pointer-events:none;font-size:10px;color:#b5c5d7}.memory-legend i{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px}.memory-universe-help{position:absolute;left:24px;right:24px;bottom:14px;margin:0;color:#a0b4cc;font-size:10px;line-height:1.6;pointer-events:none;overflow-wrap:anywhere}@media(max-width:700px){.memory-universe{height:430px}.memory-universe-title{left:18px;top:18px}.memory-universe-title strong{font-size:16px}.memory-legend{left:18px;right:18px;bottom:64px;gap:8px}.memory-universe-help{left:18px;right:18px}}
</style>
