<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import AssistantGirl from './AssistantGirl.vue'
import PhotoAvatar from './PhotoAvatar.vue'
import { assistantPortraits, assistantAppearances } from './assistantAppearance'
import { drawableBounds, visibleBounds, type DrawableModel, type ModelBounds } from './live2dFraming'
import { isPerformanceMode, onPerformanceModeChange } from './performanceMode'

const props = defineProps<{ model: string; waiting?: boolean; waving?: boolean; paused?: boolean }>()
const photoAppearance = computed(() => assistantAppearances.find(item => item.id === props.model && item.image))
const emit = defineEmits<{ ready: []; failed: [] }>()
const host = ref<HTMLDivElement | null>(null)
const failed = ref(false)
const loading = ref(true)
interface Model extends DrawableModel {
  width: number; height: number; x: number; y: number
  scale: { set(value: number): void }
  update(milliseconds: number): void
  destroy(options?: object): void
}
interface Application {
  view: HTMLCanvasElement
  stage: { addChild(model: Model): void; removeChild(model: Model): void }
  renderer: { resize(width: number, height: number): void; render(stage: Application['stage']): void; gl?: WebGLRenderingContext | WebGL2RenderingContext }
  ticker: { maxFPS: number; start(): void; stop(): void }
  destroy(removeView: boolean, options: object): void
}
interface Runtime {
  Application: new (options: object) => Application
  live2d: { Live2DModel: { from(url: string, options: object): Promise<Model> } }
}
let app: Application | undefined
let model: Model | undefined
let bounds: ModelBounds | undefined
let modelScale = 1
let observer: ResizeObserver | undefined
let generation = 0
let disposed = false

// 多个预览实例共用脚本加载任务，失败后允许再次进入页面重试。
function runtime(): Promise<Runtime> {
  const shared = window as unknown as { PIXI?: Runtime; autoShipLive2D?: Promise<Runtime> }
  if (!shared.autoShipLive2D) {
    shared.autoShipLive2D = (async () => {
      for (const file of ['live2d.min.js', 'pixi.min.js', 'cubism2.min.js']) {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement('script')
          script.src = `/live2d/runtime/${file}`
          script.onload = () => resolve()
          script.onerror = () => { script.remove(); reject(new Error('形象运行时加载失败')) }
          document.head.append(script)
        })
      }
      if (!shared.PIXI?.live2d) throw new Error('形象运行时不可用')
      return shared.PIXI
    })().catch(error => { shared.autoShipLive2D = undefined; throw error })
  }
  return shared.autoShipLive2D
}
function cleanup() {
  observer?.disconnect(); observer = undefined
  document.removeEventListener('visibilitychange', visibility)
  const gl = app?.renderer?.gl
  app?.destroy(true, { children: true, texture: false, baseTexture: false })
  // 主动归还 WebGL 上下文，避免 Chromium GPU 进程长期滞留已卸载 Live2D 的纹理与帧缓冲。
  try { gl?.getExtension('WEBGL_lose_context')?.loseContext() } catch { /* 上下文已丢失时忽略 */ }
  app = undefined; model = undefined; bounds = undefined
}
// 性能模式下停止 PIXI 常驻渲染循环：先运行片刻让模型完成姿势更新，再冻结为静态画面。
let freezeTimer: ReturnType<typeof setTimeout> | undefined
function visibility() {
  clearTimeout(freezeTimer)
  if (props.paused || document.hidden || !host.value?.clientWidth || !host.value?.clientHeight) app?.ticker.stop()
  else if (isPerformanceMode()) { app?.ticker.start(); freezeTimer = setTimeout(() => { if (isPerformanceMode()) app?.ticker.stop() }, 800) }
  else app?.ticker.start()
}
const offPerformance = onPerformanceModeChange(() => visibility())
function fit() {
  if (!host.value || !app || !model) return
  visibility()
  const { width, height } = host.value.getBoundingClientRect()
  if (!width || !height) return
  app.renderer.resize(width, height)
  model.scale.set(1)
  const frame = bounds || { x: 0, y: 0, width: model.width, height: model.height }
  modelScale = Math.min(width / frame.width, height / frame.height) * .9
  model.scale.set(modelScale)
  model.x = (width - frame.width * modelScale) / 2 - frame.x * modelScale
  model.y = (height - frame.height * modelScale) / 2 - frame.y * modelScale
}
async function load() {
  const token = ++generation
  const selected = props.model
  loading.value = true; failed.value = false
  // 轻动态图片复用形象入口，不加载图形运行时，也不进入模型缩略图绘制队列。
  if (photoAppearance.value) { cleanup(); return }
  try {
    const pixi = await runtime()
    if (disposed || token !== generation || !host.value) return
    const entry = assistantAppearances.find(item => item.id === selected)
    if (!entry?.url) throw new Error('未找到形象资源')
    const loaded = await pixi.live2d.Live2DModel.from(entry.url, { autoInteract: false, autoUpdate: true, motionPreload: 'IDLE', sound: false })
    if (disposed || token !== generation) { loaded.destroy({ texture: false, baseTexture: false }); return }
    if (!app) {
      // 关闭 preserveDrawingBuffer 避免 D3D/ANGLE 强制拷贝帧缓冲，限帧 30fps 并封顶 1.5x 分辨率以大幅降显存。
      app = new pixi.Application({ width: 180, height: 240, backgroundAlpha: 0, antialias: true, preserveDrawingBuffer: false, resolution: Math.min(devicePixelRatio || 1, 1.5), autoDensity: true })
      app.ticker.maxFPS = 30
      host.value.append(app.view)
      observer = new ResizeObserver(fit); observer.observe(host.value)
      document.addEventListener('visibilitychange', visibility)
    }
    // 新形象准备完成前保留旧画布，避免闪过默认形象或空白帧。
    const previous = model
    const previousBounds = bounds
    if (previous) app.stage.removeChild(previous)
    model = loaded; bounds = undefined; app.stage.addChild(model)
    try {
      fit()
      // 首次渲染前主动推进一帧，让核心完成网格、透明度与部件状态初始化。
      model.update(1000 / 60)
      app.renderer.render(app.stage)
      bounds = drawableBounds(model)
      fit(); app.renderer.render(app.stage)
      try { bounds = visibleBounds(app.view, model.x, model.y, modelScale) || bounds } catch { /* 像素读取不可用时仍按实际网格取景。 */ }
      fit(); app.renderer.render(app.stage)
    } catch (error) {
      app.stage.removeChild(loaded); loaded.destroy({ texture: false, baseTexture: false })
      model = previous; bounds = previousBounds
      if (previous) { app.stage.addChild(previous); fit(); app.renderer.render(app.stage) }
      throw error
    }
    previous?.destroy({ texture: false, baseTexture: false })
    try { assistantPortraits[selected] = app.view.toDataURL('image/png') } catch { /* 快照不可用时仍保留动态形象。 */ }
    visibility()
    emit('ready')
  } catch { if (token === generation && !disposed) { failed.value = true; emit('failed') } }
  finally { if (token === generation) loading.value = false }
}
onMounted(() => { void load() })
watch(() => props.model, () => { void load() }, { flush: 'post' })
watch(() => props.paused, () => { visibility() })
onUnmounted(() => { disposed = true; generation++; offPerformance(); clearTimeout(freezeTimer); cleanup() })
</script>
<template>
  <PhotoAvatar v-if="photoAppearance?.image" :key="props.model" :src="waving && photoAppearance.waveImage ? photoAppearance.waveImage : photoAppearance.image" :subtle="photoAppearance.subtle" :waiting="waiting" :waving="waving" :label="`${photoAppearance.name} 轻动态形象`" @ready="loading = false; failed = false; emit('ready')" @failed="loading = false; failed = true; emit('failed')" />
  <span v-else class="live2d-avatar" :aria-label="failed ? '形象加载失败，请重新选择' : `${props.model} Live2D 形象`" :aria-busy="loading" role="img">
    <img v-if="loading && !model && assistantPortraits[props.model]" class="live2d-poster" :src="assistantPortraits[props.model]" alt="" />
    <span v-if="failed && !model" class="live2d-fallback"><AssistantGirl /></span>
    <span v-if="loading && !model && !assistantPortraits[props.model]" class="live2d-loading"><i class="spinner"></i><small>形象加载中</small></span>
    <span v-if="failed" class="live2d-state">加载失败，请重新选择</span>
    <span ref="host" class="live2d-canvas"></span>
  </span>
</template>
<style scoped>
.live2d-avatar{position:relative;display:block;width:100%;height:100%;pointer-events:none}.live2d-canvas{position:absolute;inset:0;display:block}.live2d-canvas :deep(canvas){display:block;width:100%;height:100%}.live2d-fallback{position:absolute;inset:0;display:block}.live2d-state{position:absolute;bottom:0;left:0;width:100%;font-size:9px;text-align:center;color:#6c7484}
.live2d-poster{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}.live2d-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;color:var(--muted)}.live2d-loading small{font-size:9px}.live2d-state{color:var(--muted)}
</style>
