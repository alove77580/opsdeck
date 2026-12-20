// 作者：Lethe；创建日期：2026-11-12。
// 记忆星图与登录星空共用的渲染基础设施：抗锯齿后期管线、程序化环境光照与资源释放。
import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { isPerformanceMode } from './performanceMode'

/**
 * 后期管线不继承画布抗锯齿，在色调映射之后追加 SMAA，让舰体边缘和细线保持干净。
 * 不使用多重采样渲染目标：部分 Windows ANGLE/D3D 驱动下 MSAA 半浮点目标会静默输出空白。
 */
export function createStageComposer(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, bloom: { strength: number; radius: number; threshold: number }) {
  const composer = new EffectComposer(renderer)
  try {
  composer.addPass(new RenderPass(scene, camera))
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), bloom.strength, bloom.radius, bloom.threshold))
  composer.addPass(new OutputPass())
  composer.addPass(new SMAAPass())
  return composer
  } catch (error) {
    for (const pass of composer.passes) { try { pass.dispose() } catch { /* 继续释放已取得的后处理资源。 */ } }
    composer.dispose()
    throw error
  }
}

/** 用内置房间场景生成 PMREM 环境贴图，金属装甲才能有真实反射，且不依赖任何外部 HDR 资源。 */
export function createStageEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene, intensity: number) {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  try {
    const target = pmrem.fromScene(room, .04)
    scene.environment = target.texture
    scene.environmentIntensity = intensity
    // 所有者释放整个渲染目标，不能只销毁贴图而遗留帧缓冲。
    return target
  } finally { room.dispose(); pmrem.dispose() }
}

/** 遍历释放几何体、材质及其贴图；共享资源用 Set 去重，避免重复释放。 */
export function disposeObject(root: THREE.Object3D, keep: Set<THREE.Texture> = new Set()) {
  const resources = new Set<{ dispose: () => void }>()
  root.traverse(object => {
    const target = object as THREE.Mesh
    if (!target.geometry) return
    resources.add(target.geometry)
    for (const material of Array.isArray(target.material) ? target.material : [target.material]) {
      if (!material) continue
      resources.add(material)
      for (const value of Object.values(material)) if (value instanceof THREE.Texture && !keep.has(value)) resources.add(value)
      const uniforms = (material as THREE.ShaderMaterial).uniforms
      if (uniforms) for (const uniform of Object.values(uniforms)) if (uniform.value instanceof THREE.Texture && !keep.has(uniform.value)) resources.add(uniform.value)
    }
  })
  resources.forEach(resource => resource.dispose())
}

/** 确定性伪随机，保证每次刷新布局与细节一致，不随机跳位。 */
export function seeded(n: number) {
  const value = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return value - Math.floor(value)
}

/** GLSL 公共噪声函数：值噪声 + 分形布朗运动，用于星云、恒星表面和尾焰。 */
export const glslNoise = `
float hash3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise3(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p){ float v = 0.0; float a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise3(p); p = p * 2.03 + vec3(1.7, 9.2, 4.1); a *= 0.5; } return v; }
`

/** 渲染像素比：性能模式固定为 1，否则最高 1.5，兼顾清晰度与显卡负载。 */
export function stagePixelRatio() {
  return isPerformanceMode() ? 1 : Math.min(window.devicePixelRatio || 1, 1.5)
}

/** 性能模式切换后重设像素比与画布尺寸，后处理管线同步调整。 */
export function applyStageQuality(renderer: THREE.WebGLRenderer, composer: EffectComposer | undefined, host: HTMLElement | null) {
  const ratio = stagePixelRatio()
  renderer.setPixelRatio(ratio); composer?.setPixelRatio(ratio)
  if (host?.clientWidth && host.clientHeight) { renderer.setSize(host.clientWidth, host.clientHeight); composer?.setSize(host.clientWidth, host.clientHeight) }
}
