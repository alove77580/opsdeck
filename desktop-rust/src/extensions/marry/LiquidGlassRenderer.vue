<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-31。
// 按需懒加载的 WebGL 液态玻璃折射引擎（含 @dybot GPU 优化补丁）。
import { onMounted, onUnmounted, ref } from 'vue'
import { isBackgroundInactive, onBackgroundActivityChange } from '../../backgroundActivity'
import { backgroundEdgeStops } from './backgroundPalettes'
import { onSeasonalFrame, seasonalFrame } from '../../seasonalRendering'

const canvas = ref<HTMLCanvasElement>()
const surfaceSelector = [
  '.workspace-bar', '.sidebar', '.panel', '.card', '.dashboard-panel',
  '.dashboard-stat', '.dashboard-section', '.dashboard-card', '.dashboard-kpi',
  '.dashboard-metrics article', '[class$="-card"]', '[class*="-card "]',
  '.modal', '.update-notes-modal', '.client-announcement-modal', '.desktop-settings', '.account-dropdown', '.plugin-launcher-popover', '.desktop-select-menu',
  '.inbox-panel', '.desktop-confirm-panel', '.ws-settings-shell', '.ws-card', '.ps-card',
  '.login-card', '.onboarding-card', '.connection-state-card',
  'button', 'input:not([type=hidden]):not([type=checkbox]):not([type=radio])',
  'select', 'textarea', '.mercury-pill',
].join(',')

type Surface = {
  bounds: [number, number, number, number]
  clip: [number, number, number, number]
  radius: number
  edge: number
  opacity: number
}

const vertexSource = `
attribute vec2 a_position;
uniform vec2 u_size;
uniform vec4 u_draw;
void main() {
  vec2 pixel = u_draw.xy + a_position * u_draw.zw;
  gl_Position = vec4(pixel.x / u_size.x * 2.0 - 1.0,
                     1.0 - pixel.y / u_size.y * 2.0, 0.0, 1.0);
}`

const paletteColors = ['u_aqua', 'u_lilac', 'u_paletteMid', 'u_warm', 'u_sky']
const paletteEdgeSource = ['pixel.x', 'u_size.y - pixel.y', 'u_size.x - pixel.x', 'pixel.y'].map((distance, edge) => {
  const first = backgroundEdgeStops[0]
  const stops = backgroundEdgeStops.slice(1).map((stop, index) => {
    const previous = backgroundEdgeStops[index]
    return `
      float stopAlpha${edge}_${index} = mix(${stop.light.toFixed(4)}, ${stop.dark.toFixed(4)}, u_dark);
      edge${edge} = mix(edge${edge},
        vec4(${paletteColors[stop.color]} * stopAlpha${edge}_${index}, stopAlpha${edge}_${index}),
        clamp((depth${edge} - ${previous.position.toFixed(4)}) / ${(stop.position - previous.position).toFixed(4)}, 0.0, 1.0));
    `
  }).join('\n')
  return `
    float depth${edge} = ${distance} / max(min(u_size.x, u_size.y) * 0.46, 1.0);
    float alpha${edge} = mix(${first.light}, ${first.dark}, u_dark);
    vec4 edge${edge} = vec4(${paletteColors[first.color]} * alpha${edge}, alpha${edge});
    ${stops}
    color = edge${edge}.rgb + color * (1.0 - edge${edge}.a);
  `
}).join('')

const fragmentSource = `
precision highp float;
uniform sampler2D u_backdrop;
uniform sampler2D u_effects;
uniform sampler2D u_scene;
uniform float u_sceneCached;
uniform float u_effectsActive;
uniform vec2 u_size;
uniform float u_ratio;
uniform float u_dark;
uniform float u_mode;
uniform vec4 u_bounds;
uniform float u_radius;
uniform float u_edge;
uniform vec2 u_rim;
uniform float u_edgeRefraction;
uniform vec2 u_pointer;
uniform vec3 u_sky;
uniform vec3 u_aqua;
uniform vec3 u_lilac;
uniform vec3 u_warm;
uniform vec3 u_paletteMid;
uniform float u_palette;
uniform vec4 u_material;
uniform float u_time;
uniform float u_opacity;
uniform float u_blur;
uniform float u_native;

float windowBacking(vec2 pixel) {
  vec2 inset = min(pixel, u_size - pixel);
  float depth = min(inset.x, inset.y);
  return mix(0.62, 0.97, smoothstep(0.0, 56.0, depth));
}

vec2 rotatePoint(vec2 p, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return mat2(c, -s, s, c) * p;
}

// Sharp curved ridges give the lenses a backdrop whose displacement is visible.
vec3 ribbon(vec3 color, vec2 p, vec2 center, vec2 axes, float angle) {
  vec2 local = rotatePoint(p - center, angle) / axes;
  float distance = length(local) - 1.0;
  float inside = 1.0 - smoothstep(-0.003, 0.003, distance);
  float ridge = exp(-abs(distance) * 190.0);
  float caustic = exp(-abs(distance + 0.025) * 58.0);
  vec3 tint = u_aqua;
  color = mix(color, tint, inside * 0.16);
  color += caustic * vec3(0.08, 0.13, 0.14) * 0.2;
  color = mix(color, vec3(0.87, 1.0, 1.0), ridge * mix(0.12, 0.1, u_dark));
  color *= 1.0 - exp(-abs(distance - 0.012) * 100.0) * 0.045;
  return color;
}

vec3 scene(vec2 pixel) {
  vec2 uv = pixel / u_size;
  if (u_palette > 0.5) {
    vec3 base = mix(mix(u_sky, u_lilac, 0.32), mix(u_aqua, u_lilac, 0.3), u_dark);
    vec3 color = base;
    ${paletteEdgeSource}
    return color;
  }
  vec2 p = vec2(uv.x * u_size.x / u_size.y, uv.y);
  float aspect = u_size.x / u_size.y;
  vec3 pale = u_sky;
  vec3 aqua = u_aqua;
  float wash = exp(-length((uv - vec2(0.87 + sin(u_time * 0.07) * 0.04, 0.18)) * vec2(1.15, 0.8)) * 2.0);
  vec3 color = mix(aqua, pale, 0.58 + wash * 0.42);
  float cyanPool = exp(-pow(length((uv - vec2(0.32, 0.35)) * vec2(1.6, 2.5)), 2.0) * 3.0);
  color = mix(color, u_aqua, cyanPool * 0.6);
  color = mix(color, u_lilac, exp(-length((uv - vec2(0.85, 0.68)) * 4.0)) * 0.36);
  color = ribbon(color, p, vec2(aspect * 0.06, 0.12), vec2(aspect * 0.62, 0.48), -0.48);
  color = ribbon(color, p, vec2(aspect * 0.9, -0.17), vec2(aspect * 0.34, 0.73), 0.34);
  color = ribbon(color, p, vec2(aspect * 0.66, 1.3), vec2(aspect * 0.91, 0.52), -0.12);
  vec2 amber = rotatePoint(p - vec2(aspect * 0.68, 0.78), -0.55) / vec2(0.065, 0.045);
  float amberDistance = length(amber);
  float amberMask = 1.0 - smoothstep(0.98, 1.02, amberDistance);
  vec3 amberColor = u_warm;
  amberColor += exp(-abs(amberDistance - 0.94) * 60.0) * vec3(0.3, 0.24, 0.12);
  color = mix(color, amberColor, amberMask * 0.38);
  // The readable workspace tint belongs to the sampled scene, below its lenses.
  vec3 workspaceTint = mix(vec3(0.70, 0.78, 0.79), vec3(0.075, 0.135, 0.18), u_dark);
  color = mix(color, workspaceTint, windowBacking(pixel) * 0.9);
  return color;
}

float roundedDistance(vec2 p) {
  vec2 halfSize = u_bounds.zw * 0.5;
  vec2 q = abs(p - u_bounds.xy - halfSize) - halfSize + u_radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
}

float surfaceReflection(vec2 p) {
  vec2 center = u_bounds.xy + u_bounds.zw * 0.5;
  vec2 local = (p - u_bounds.xy) / max(u_bounds.zw, vec2(1.0));
  float phase = sin(u_bounds.x * 0.011 + u_bounds.y * 0.008) * 0.045;
  float pointerShift = clamp((u_pointer.x - center.x) / u_size.x, -0.5, 0.5) * 0.035;
  return exp(-pow((local.y + local.x * 0.32 - 0.24 - phase - pointerShift) / 0.17, 2.0));
}

vec3 backdrop(vec2 pixel) {
  vec2 uv = clamp(pixel / u_size, 0.001, 0.999);
  return texture2D(u_backdrop, vec2(uv.x, 1.0 - uv.y)).rgb;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, u_size.y * u_ratio - gl_FragCoord.y) / u_ratio;
  if (u_mode < 0.5) {
    // Sample the running background canvas, including its real sprites and trails.
    vec4 effects = texture2D(u_effects, clamp(p / u_size, 0.0, 1.0)) * u_effectsActive;
    vec3 environment = u_sceneCached > 0.5
      ? texture2D(u_scene, vec2(p.x / u_size.x, 1.0 - p.y / u_size.y)).rgb : scene(p);
    gl_FragColor = vec4(mix(environment, effects.rgb, effects.a), 1.0);
    return;
  }
  if (u_mode < 1.5) {
    float effectsAlpha = texture2D(u_effects, clamp(p / u_size, 0.0, 1.0)).a * u_effectsActive;
    float backingAlpha = mix(windowBacking(p), 1.0, effectsAlpha);
    gl_FragColor = vec4(backdrop(p), mix(1.0, backingAlpha, u_native));
    return;
  }

  float distance = roundedDistance(p);
  float coverage = 1.0 - smoothstep(-0.7, 0.3, distance);
  if (coverage < 0.01) discard;
  float depth = max(-distance, 0.0);
  // The window has only an edge lens. Its interior stays completely clear.
  if (u_mode > 2.5 && depth > u_edge + 2.0) discard;
  // 平坦内区保留透射、柔化与反光，无需计算边缘法线、色散和焦散。
  if (u_mode < 2.5 && depth > u_edge + 2.0) {
    vec3 color = backdrop(p);
    vec3 softened = (backdrop(p + vec2(u_blur, 0.0)) + backdrop(p - vec2(u_blur, 0.0))
      + backdrop(p + vec2(0.0, u_blur)) + backdrop(p - vec2(0.0, u_blur))) * 0.25;
    color = mix(color, softened, 0.45);
    float reflection = surfaceReflection(p);
    color = mix(color, mix(vec3(1.0), vec3(0.65, 0.83, 0.94), u_dark), reflection * u_material.z);
    color = mix(color, mix(vec3(1.0), vec3(0.07, 0.15, 0.19), u_dark), u_material.w);
    gl_FragColor = vec4(color, u_opacity * mix(1.0, 0.085 + reflection * 0.06, u_native));
    return;
  }
  vec2 normal = normalize(vec2(
    roundedDistance(p + vec2(0.5, 0.0)) - roundedDistance(p - vec2(0.5, 0.0)),
    roundedDistance(p + vec2(0.0, 0.5)) - roundedDistance(p - vec2(0.0, 0.5))
  ) + vec2(0.0001));
  // A rounded glass cross-section bends rays through its curved shoulder.
  // Its slope falls off rapidly toward the flat, clear center.
  float shoulder = clamp(depth / u_edge, 0.0, 1.0);
  float bevel = 1.0 - smoothstep(0.0, 1.0, shoulder);
  float slope = sqrt(max(0.0, 1.0 - shoulder * shoulder));
  float incident = slope * (1.0 - shoulder);
  float transmitted = incident / 1.46;
  float lens = max(0.0, incident - transmitted) * 2.8;
  vec2 center = u_bounds.xy + u_bounds.zw * 0.5;
  // A narrow second shoulder bends the sampled background just inside the bright lip.
  float lipScale = clamp(u_edge / 12.0, 0.65, 1.7);
  float lipLens = exp(-pow((depth - 3.0 * lipScale) / (2.0 * lipScale), 2.0));
  // Smooth compression preserves the changing curvature across the whole shoulder.
  float rawBend = lens * u_edge * u_material.x * 1.3;
  float cornerCurve = abs(normal.x * normal.y) * 2.0;
  float bendRange = max(1.0, u_edge * (0.9 + cornerCurve * 0.35));
  float edgeBend = bendRange * rawBend / (bendRange + rawBend);
  vec2 displacement = -normal * (edgeBend + lipLens * u_edgeRefraction);
  displacement -= (p - center) * 0.008 * bevel * (1.0 - bevel);
  vec2 samplePoint = p + displacement;
  float dispersion = (lens + lipLens * 0.18) * u_material.y;
  vec3 color;
  color.r = backdrop(samplePoint + normal * dispersion).r;
  color.g = backdrop(samplePoint).g;
  color.b = backdrop(samplePoint - normal * dispersion).b;
  // Blur only the transmitted backdrop. Foreground DOM content stays sharp.
  vec3 softened = (backdrop(samplePoint + vec2(u_blur, 0.0)) + backdrop(samplePoint - vec2(u_blur, 0.0))
    + backdrop(samplePoint + vec2(0.0, u_blur)) + backdrop(samplePoint - vec2(0.0, u_blur))) * 0.25;
  color = mix(color, softened, (1.0 - bevel) * 0.45);
  float reflection = surfaceReflection(p);
  color = mix(color, mix(vec3(1.0), vec3(0.65, 0.83, 0.94), u_dark), reflection * u_material.z * (1.0 - bevel * 0.75));
  // Directional Fresnel reflection at the rim.
  vec3 tint = mix(vec3(1.0), vec3(0.07, 0.15, 0.19), u_dark);
  color = mix(color, tint, u_material.w);
  float directional = dot(normal, normalize(vec2(-0.6, -0.8)));
  float specular = pow(max(directional, 0.0), 5.0);
  float pixelWidth = 1.0 / max(u_ratio, 0.5);
  float rim = 1.0 - smoothstep(max(0.0, u_rim.x - pixelWidth * 0.5), u_rim.x + pixelWidth * 0.5, depth);
  float innerRim = exp(-pow((depth - u_edge * 0.62) / max(1.0, u_edge * 0.19), 2.0));
  float pointerGlow = exp(-length(p - u_pointer) / 130.0);
  color += (specular * 0.025 + pointerGlow * 0.012) * pow(bevel, 3.0);
  color = mix(color, vec3(0.96, 0.995, 1.0), rim * u_rim.y * (0.78 + specular * 0.22));
  float lipCaustic = exp(-pow((depth - 4.6 * lipScale) / (1.4 * lipScale), 2.0));
  // A curved light band and its inner echo reveal the thickness of the clear lens.
  float curvedReflection = exp(-pow((shoulder - 0.23) / 0.15, 2.0));
  float grazingLight = 0.18 + max(directional, 0.0) * 0.82;
  vec3 transmittedColor = backdrop(samplePoint + normal * 1.8);
  color = mix(color, transmittedColor, lipLens * 0.14);
  vec3 reflectedLight = mix(vec3(0.97, 1.0, 1.0), vec3(0.76, 0.91, 1.0), u_dark);
  color = mix(color, reflectedLight, curvedReflection * grazingLight * 0.2);
  color += lipCaustic * grazingLight * vec3(0.038, 0.05, 0.055);
  color += innerRim * (0.2 + specular * 0.8) * vec3(0.035, 0.047, 0.052);
  float reflectedAlpha = (curvedReflection * 0.16 + lipCaustic * 0.08) * grazingLight;
  float transmission = mix(1.0, 0.085 + bevel * 0.32 + reflection * 0.06 + reflectedAlpha, u_native);
  // Cover the undistorted copy only where a real background detail crosses the lens.
  float originalDetail = texture2D(u_effects, clamp(p / u_size, 0.0, 1.0)).a;
  float refractedDetail = texture2D(u_effects, clamp(samplePoint / u_size, 0.0, 1.0)).a;
  float detailCoverage = max(originalDetail, refractedDetail) * u_effectsActive;
  float detailLens = detailCoverage * (1.0 - smoothstep(0.45, 1.0, shoulder));
  transmission = mix(transmission, max(transmission, 0.96), detailLens);
  float alpha = coverage * u_opacity * max(transmission, rim * u_rim.y);
  if (u_mode > 2.5) alpha *= 1.0 - smoothstep(u_edge - 1.0, u_edge + 2.0, depth);
  gl_FragColor = vec4(color, alpha);
}`

let dispose: (() => void) | undefined

onMounted(() => {
  const element = canvas.value
  const host = element?.closest<HTMLElement>('.rust-desktop')
  if (!element || !host) return
  const gl = element.getContext('webgl', { alpha: true, antialias: false, depth: false, premultipliedAlpha: false })
  if (!gl) return

  let program: WebGLProgram | null = null
  let buffer: WebGLBuffer | null = null
  let texture: WebGLTexture | null = null
  let emptyTexture: WebGLTexture | null = null
  let effectsTexture: WebGLTexture | null = null
  let sceneTexture: WebGLTexture | null = null
  let framebuffer: WebGLFramebuffer | null = null
  let sceneFramebuffer: WebGLFramebuffer | null = null
  let uniforms: Record<string, WebGLUniformLocation | null> = {}
  let surfaces: Surface[] = []
  let frame = 0
  let layoutDirty = true
  let backdropDirty = true
  let width = 0
  let height = 0
  let ratio = 1
  let lastTheme = ''
  let pointer = [-1000, -1000]
  let destroyed = false
  let timer = 0
  let animatedUntil = 0
  let lastRenderedAt = 0
  let uploadedCanvas: HTMLCanvasElement | undefined
  let uploadedVersion = -1
  let effectsWidth = 0
  let effectsHeight = 0
  let sceneDirty = true
  let sceneUpdatedAt = 0
  let lastEnvironment = ''
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const lowPower = (navigator.hardwareConcurrency || 4) <= 4
  let materialStyle: CSSStyleDeclaration
  function token(name: string, fallback: number) {
    const value = parseFloat(materialStyle.getPropertyValue(`--liquid-${name}`))
    return Number.isFinite(value) ? value : fallback
  }

  function release() {
    gl!.deleteBuffer(buffer)
    gl!.deleteTexture(texture)
    gl!.deleteTexture(emptyTexture)
    gl!.deleteTexture(effectsTexture)
    gl!.deleteTexture(sceneTexture)
    gl!.deleteFramebuffer(framebuffer)
    gl!.deleteFramebuffer(sceneFramebuffer)
    gl!.deleteProgram(program)
    program = null
    buffer = null
    texture = emptyTexture = effectsTexture = sceneTexture = null
    framebuffer = sceneFramebuffer = null
  }

  function initialize() {
    release()
    const shaders: WebGLShader[] = []
    for (const [type, source] of [[gl!.VERTEX_SHADER, vertexSource], [gl!.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl!.createShader(type)
      if (!shader) return
      gl!.shaderSource(shader, source)
      gl!.compileShader(shader)
      if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
        console.warn('液态玻璃着色器未能编译', gl!.getShaderInfoLog(shader))
        gl!.deleteShader(shader)
        shaders.forEach(item => gl!.deleteShader(item))
        return
      }
      shaders.push(shader)
    }
    program = gl!.createProgram()
    if (!program) return
    shaders.forEach(shader => gl!.attachShader(program!, shader))
    gl!.linkProgram(program)
    shaders.forEach(shader => gl!.deleteShader(shader))
    if (!gl!.getProgramParameter(program, gl!.LINK_STATUS)) {
      console.warn('液态玻璃着色器未能链接', gl!.getProgramInfoLog(program))
      release()
      return
    }
    gl!.useProgram(program)
    buffer = gl!.createBuffer()
    gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer)
    gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl!.STATIC_DRAW)
    const position = gl!.getAttribLocation(program, 'a_position')
    gl!.enableVertexAttribArray(position)
    gl!.vertexAttribPointer(position, 2, gl!.FLOAT, false, 0, 0)
    uniforms = Object.fromEntries(['size', 'draw', 'ratio', 'dark', 'mode', 'bounds', 'radius', 'edge', 'rim', 'edgeRefraction', 'pointer', 'backdrop', 'effects', 'effectsActive', 'scene', 'sceneCached', 'sky', 'aqua', 'lilac', 'warm', 'paletteMid', 'palette', 'material', 'time', 'opacity', 'blur', 'native'].map(name => [name, gl!.getUniformLocation(program!, `u_${name}`)]))
    gl!.activeTexture(gl!.TEXTURE0)
    texture = gl!.createTexture()
    emptyTexture = gl!.createTexture()
    effectsTexture = gl!.createTexture()
    gl!.activeTexture(gl!.TEXTURE1)
    gl!.bindTexture(gl!.TEXTURE_2D, effectsTexture)
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, 1, 1, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE)
    sceneTexture = gl!.createTexture()
    sceneFramebuffer = gl!.createFramebuffer()
    gl!.activeTexture(gl!.TEXTURE2)
    gl!.bindTexture(gl!.TEXTURE_2D, sceneTexture)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE)
    gl!.activeTexture(gl!.TEXTURE0)
    gl!.bindTexture(gl!.TEXTURE_2D, emptyTexture)
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, 1, 1, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]))
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR)
    framebuffer = gl!.createFramebuffer()
    gl!.bindTexture(gl!.TEXTURE_2D, texture)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE)
    width = 0
    effectsWidth = effectsHeight = 0
    uploadedVersion = -1
    uploadedCanvas = undefined
    sceneDirty = true
    backdropDirty = true
    schedule(true)
  }

  function collectSurfaces() {
    surfaces = []
    const parentStyles = new Map<HTMLElement, CSSStyleDeclaration>()
    const rectangles = new Map<HTMLElement, DOMRect>()
    const styleOf = (node: HTMLElement) => {
      let style = parentStyles.get(node)
      if (!style) {
        style = getComputedStyle(node)
        parentStyles.set(node, style)
      }
      return style
    }
    const boundsOf = (node: HTMLElement) => {
      let bounds = rectangles.get(node)
      if (!bounds) {
        bounds = node.getBoundingClientRect()
        rectangles.set(node, bounds)
      }
      return bounds
    }
    for (const node of document.querySelectorAll<HTMLElement>(surfaceSelector)) {
      if (!host!.contains(node) && !node.closest('.desktop-select-menu, .desktop-confirm-panel')) continue
      if (node.matches('[data-liquid-surface=none]')) continue
      if (node.matches('button') && node.closest('.mercury-tabs')) continue
      const rect = boundsOf(node)
      if (rect.width < 14 || rect.height < 14 || rect.bottom <= 0 || rect.top >= height || rect.right <= 0 || rect.left >= width) continue
      const style = styleOf(node)
      if (style.visibility === 'hidden' || Number(style.opacity) === 0) continue
      let left = Math.max(0, rect.left)
      let top = Math.max(0, rect.top)
      let right = Math.min(width, rect.right)
      let bottom = Math.min(height, rect.bottom)
      let opacity = Number(style.opacity)
      // Keep scrolled controls inside their actual scroll container.
      for (let parent = node.parentElement; parent && parent !== host; parent = parent.parentElement) {
        const parentStyle = styleOf(parent)
        opacity *= Number(parentStyle.opacity)
        const clipX = /auto|scroll|hidden|clip/.test(parentStyle.overflowX)
        const clipY = /auto|scroll|hidden|clip/.test(parentStyle.overflowY)
        if (!clipX && !clipY) continue
        const bounds = boundsOf(parent)
        if (clipX) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right) }
        if (clipY) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom) }
      }
      if (right <= left || bottom <= top) continue
      const rawRadius = style.borderTopLeftRadius
      const radius = rawRadius.endsWith('%') ? Math.min(rect.width, rect.height) * parseFloat(rawRadius) / 100 : parseFloat(rawRadius) || 0
      surfaces.push({
        bounds: [rect.left, rect.top, rect.width, rect.height],
        clip: [left, top, right - left, bottom - top],
        radius: Math.min(radius, rect.width / 2, rect.height / 2),
        edge: Math.min(Math.min(rect.width, rect.height) * .28, token(node.matches('button, input, select, textarea, .mercury-pill') ? 'edge-small' : 'edge-panel', 11)),
        opacity,
      })
    }
  }

  function drawSurface(surface: Surface, mode: number) {
    const [left, top, clipWidth, clipHeight] = surface.clip
    const x = Math.round(left * ratio)
    const y = Math.round((height - top - clipHeight) * ratio)
    gl!.scissor(x, y, Math.round((left + clipWidth) * ratio) - x, Math.round((height - top) * ratio) - y)
    gl!.uniform4fv(uniforms.draw, surface.bounds)
    gl!.uniform4fv(uniforms.bounds, surface.bounds)
    gl!.uniform1f(uniforms.radius, surface.radius)
    gl!.uniform1f(uniforms.edge, surface.edge)
    gl!.uniform1f(uniforms.opacity, surface.opacity)
    gl!.uniform1f(uniforms.mode, mode)
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4)
  }

  function render() {
    frame = 0
    clearTimeout(timer)
    timer = 0
    if (destroyed || !program || gl!.isContextLost() || isBackgroundInactive()) return
    const root = document.documentElement
    const enabled = root.dataset.rustGlass !== 'reduced' && !root.classList.contains('perf-mode')
    if (element!.hidden === enabled) element!.hidden = !enabled
    if (!enabled) {
      delete host!.dataset.liquidRenderer
      delete host!.dataset.liquidEffects
      return
    }
    lastRenderedAt = performance.now()

    const nextWidth = window.innerWidth
    const nextHeight = window.innerHeight
    const nextRatio = Math.min(window.devicePixelRatio || 1, 1.25, Math.sqrt((lowPower ? 750000 : 1200000) / Math.max(1, nextWidth * nextHeight)))
    if (width !== nextWidth || height !== nextHeight || ratio !== nextRatio) {
      width = nextWidth
      height = nextHeight
      ratio = nextRatio
      element!.width = Math.max(1, Math.round(width * ratio))
      element!.height = Math.max(1, Math.round(height * ratio))
      gl!.bindTexture(gl!.TEXTURE_2D, texture)
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, element!.width, element!.height, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, null)
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, framebuffer)
      gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, texture, 0)
      const backdropComplete = gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) === gl!.FRAMEBUFFER_COMPLETE
      gl!.activeTexture(gl!.TEXTURE2)
      gl!.bindTexture(gl!.TEXTURE_2D, sceneTexture)
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, element!.width, element!.height, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, null)
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, sceneFramebuffer)
      gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, sceneTexture, 0)
      gl!.activeTexture(gl!.TEXTURE0)
      if (!backdropComplete || gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) !== gl!.FRAMEBUFFER_COMPLETE) {
        element!.hidden = true
        delete host!.dataset.liquidRenderer
        delete host!.dataset.liquidEffects
        return
      }
      backdropDirty = true
      sceneDirty = true
      layoutDirty = true
    }
    const theme = root.dataset.rustTheme || 'light'
    if (theme !== lastTheme) { lastTheme = theme; backdropDirty = true }
    materialStyle = getComputedStyle(host!)
    if (layoutDirty || performance.now() < animatedUntil) { collectSurfaces(); layoutDirty = false }
    gl!.useProgram(program)
    const effectsCanvas = host!.querySelector<HTMLCanvasElement>('.seasonal-effects-canvas')
    const sourceFrame = effectsCanvas ? seasonalFrame(effectsCanvas) : undefined
    const hasEffects = !!effectsCanvas && !!sourceFrame?.active && effectsCanvas.width > 0 && effectsCanvas.height > 0 && !reducedMotion.matches
    gl!.activeTexture(gl!.TEXTURE1)
    gl!.bindTexture(gl!.TEXTURE_2D, effectsTexture)
    if (hasEffects && (uploadedCanvas !== effectsCanvas || uploadedVersion !== sourceFrame!.version)) {
      // 同尺寸纹理复用存储，只上传源画布的新帧；画布更换或尺寸变化时重新分配。
      gl!.pixelStorei(gl!.UNPACK_FLIP_Y_WEBGL, false)
      gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      if (effectsWidth !== effectsCanvas!.width || effectsHeight !== effectsCanvas!.height) {
        gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, effectsCanvas!)
        effectsWidth = effectsCanvas!.width
        effectsHeight = effectsCanvas!.height
      } else {
        gl!.texSubImage2D(gl!.TEXTURE_2D, 0, 0, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, effectsCanvas!)
      }
      uploadedCanvas = effectsCanvas!
      uploadedVersion = sourceFrame!.version
      backdropDirty = true
    }
    gl!.uniform1i(uniforms.effects, 1)
    gl!.uniform1f(uniforms.effectsActive, hasEffects ? 1 : 0)
    gl!.activeTexture(gl!.TEXTURE0)
    if (hasEffects) {
      if (host!.dataset.liquidEffects !== 'canvas') { host!.dataset.liquidEffects = 'canvas'; backdropDirty = true }
    } else if (host!.dataset.liquidEffects) { delete host!.dataset.liquidEffects; backdropDirty = true }
    const environment = ['base', 'aqua', 'lilac', 'warm'].map(name => materialStyle.getPropertyValue(`--liquid-environment-${name}`).trim())
    for (const [index, uniform] of ['sky', 'aqua', 'lilac', 'warm'].entries()) {
      const color = environment[index].split(/\s+/).map(Number)
      gl!.uniform3f(uniforms[uniform], color[0], color[1], color[2])
    }
    const paletteMid = materialStyle.getPropertyValue('--liquid-palette-mid').trim().split(/\s+/).map(Number)
    const environmentKey = `${theme}/${host!.dataset.backgroundPalette}/${environment.join('/')}/${paletteMid.join('/')}`
    if (environmentKey !== lastEnvironment) { lastEnvironment = environmentKey; sceneDirty = true }
    gl!.uniform3f(uniforms.paletteMid, paletteMid[0] || 0, paletteMid[1] || 0, paletteMid[2] || 0)
    gl!.uniform1f(uniforms.palette, host!.dataset.backgroundPalette ? 1 : 0)
    gl!.uniform4f(uniforms.material, token('refraction', 1.25), token('dispersion', .65), token('reflection', .2), token('transmission-tint', .055))
    gl!.uniform2f(uniforms.rim, token('rim-width', 1), token('rim-strength', .7))
    gl!.uniform1f(uniforms.edgeRefraction, token('edge-refraction', 5.2))
    gl!.uniform1f(uniforms.blur, token('blur-px', 1.8) * (lowPower ? .6 : 1))
    gl!.uniform1f(uniforms.native, host!.dataset.native === 'true' ? 1 : 0)
    gl!.uniform1f(uniforms.time, reducedMotion.matches ? 0 : performance.now() / 1000)
    gl!.viewport(0, 0, element!.width, element!.height)
    gl!.uniform2f(uniforms.size, width, height)
    gl!.uniform1f(uniforms.ratio, ratio)
    gl!.uniform1f(uniforms.dark, theme === 'dark' ? 1 : 0)
    gl!.uniform2f(uniforms.pointer, pointer[0], pointer[1])
    gl!.disable(gl!.SCISSOR_TEST)
    gl!.disable(gl!.BLEND)
    gl!.uniform4f(uniforms.draw, 0, 0, width, height)
    // 缓慢流动的环境每秒更新一次，粒子仍逐帧合成，避免重复求解整屏复杂背景。
    if (sceneDirty || (!reducedMotion.matches && !host!.dataset.backgroundPalette && performance.now() - sceneUpdatedAt >= 1000)) {
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, sceneFramebuffer)
      gl!.activeTexture(gl!.TEXTURE2)
      gl!.bindTexture(gl!.TEXTURE_2D, emptyTexture)
      gl!.uniform1i(uniforms.scene, 2)
      gl!.uniform1f(uniforms.sceneCached, 0)
      gl!.uniform1f(uniforms.effectsActive, 0)
      gl!.activeTexture(gl!.TEXTURE0)
      gl!.bindTexture(gl!.TEXTURE_2D, emptyTexture)
      gl!.uniform1f(uniforms.mode, 0)
      gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4)
      sceneDirty = false
      sceneUpdatedAt = performance.now()
      backdropDirty = true
    }
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, framebuffer)
    gl!.activeTexture(gl!.TEXTURE2)
    gl!.bindTexture(gl!.TEXTURE_2D, sceneTexture)
    gl!.uniform1i(uniforms.scene, 2)
    gl!.uniform1f(uniforms.sceneCached, 1)
    gl!.uniform1f(uniforms.effectsActive, hasEffects ? 1 : 0)
    gl!.activeTexture(gl!.TEXTURE0)
    if (backdropDirty) {
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, framebuffer)
      // Detach the sampled texture while drawing into it to avoid a feedback loop.
      gl!.bindTexture(gl!.TEXTURE_2D, emptyTexture)
      gl!.uniform1f(uniforms.mode, 0)
      gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4)
      backdropDirty = false
    }
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, null)
    gl!.activeTexture(gl!.TEXTURE0)
    gl!.bindTexture(gl!.TEXTURE_2D, texture)
    gl!.uniform1i(uniforms.backdrop, 0)
    gl!.uniform1f(uniforms.mode, 1)
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4)
    if (host!.dataset.liquidRenderer !== 'webgl') {
      host!.dataset.liquidRenderer = 'webgl'
      layoutDirty = true
    }
    gl!.enable(gl!.SCISSOR_TEST)
    gl!.enable(gl!.BLEND)
    gl!.blendFuncSeparate(gl!.SRC_ALPHA, gl!.ONE_MINUS_SRC_ALPHA, gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA)
    surfaces.forEach(surface => drawSurface(surface, 2))
    const radius = parseFloat(getComputedStyle(host!).borderTopLeftRadius) || 0
    const edge = token('edge-window', 18)
    // 窗口透镜只覆盖四条边，先裁剪再运行片元着色器，避免整屏计算后丢弃内部像素。
    const band = Math.min(Math.ceil(Math.max(radius + 1, edge + 3)), width / 2, height / 2)
    const clips: Surface['clip'][] = [[0, 0, width, band], [0, height - band, width, band],
      [0, band, band, height - band * 2], [width - band, band, band, height - band * 2]]
    clips.forEach(clip => drawSurface({ bounds: [0, 0, width, height], clip, radius, edge, opacity: 1 }, 3))
    if (performance.now() < animatedUntil) {
      // 交互动画与所有失效通知共用限帧入口，避免观察器绕过帧率预算。
      schedule()
    } else if (!reducedMotion.matches && !hasEffects && !host!.dataset.backgroundPalette) {
      timer = window.setTimeout(() => { timer = 0; schedule() }, 1000)
    }
  }

  function schedule(refreshLayout = false) {
    layoutDirty ||= refreshLayout
    if (destroyed || isBackgroundInactive()) {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      frame = timer = 0
      return
    }
    if (frame) return
    const delay = Math.max(0, (lowPower ? 100 : 1000 / 30) - (performance.now() - lastRenderedAt))
    if (delay > 0) {
      if (!timer) timer = window.setTimeout(() => { timer = 0; schedule() }, delay)
    } else {
      clearTimeout(timer)
      timer = 0
      frame = requestAnimationFrame(render)
    }
  }
  const refresh = () => { backdropDirty = true; animatedUntil = performance.now() + 650; schedule(true) }
  const move = (event: PointerEvent) => { pointer = [event.clientX, event.clientY]; schedule() }
  const observer = new MutationObserver(records => {
    // 装饰粒子和水滴内部更新不改变玻璃表面布局。
    if (records.some(record => !(record.target instanceof Element) ||
      !record.target.closest('.liquid-fusion-layer, .liquid-button-anchor, .seasonal-ornament, .seasonal-effects-canvas, .bar-star'))) refresh()
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'data-native', 'data-background-palette'] })
  const appearanceObserver = new MutationObserver(refresh)
  appearanceObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-rust-theme', 'data-rust-glass', 'data-rust-skin'] })
  const resizeObserver = new ResizeObserver(refresh)
  resizeObserver.observe(host)
  const stopActivity = onBackgroundActivityChange(refresh)
  const stopEffects = onSeasonalFrame(source => {
    if (!host.contains(source)) return
    // 源画布、装饰动画与玻璃在同一展示帧提交，减少透明窗口额外合成。
    if (!isBackgroundInactive() && performance.now() - lastRenderedAt >= (lowPower ? 100 : 1000 / 30)) {
      cancelAnimationFrame(frame)
      frame = 0
      render()
    } else schedule()
  })
  const lost = (event: Event) => {
    event.preventDefault()
    // 上下文丢失后旧对象已失效，恢复时不能再次删除这些对象。
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    frame = timer = 0
    program = null
    buffer = null
    texture = emptyTexture = effectsTexture = sceneTexture = null
    framebuffer = sceneFramebuffer = null
    element.hidden = true
    delete host.dataset.liquidRenderer
    delete host.dataset.liquidEffects
  }
  element.addEventListener('webglcontextlost', lost)
  element.addEventListener('webglcontextrestored', initialize)
  window.addEventListener('resize', refresh)
  document.addEventListener('scroll', refresh, true)
  document.addEventListener('pointermove', move, { passive: true })
  document.addEventListener('pointerdown', refresh)
  document.addEventListener('pointerup', refresh)
  document.addEventListener('transitionend', refresh)
  document.addEventListener('transitionrun', refresh)
  reducedMotion.addEventListener('change', refresh)
  initialize()
  dispose = () => {
    destroyed = true
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    observer.disconnect()
    appearanceObserver.disconnect()
    resizeObserver.disconnect()
    stopActivity()
    stopEffects()
    element.removeEventListener('webglcontextlost', lost)
    element.removeEventListener('webglcontextrestored', initialize)
    window.removeEventListener('resize', refresh)
    document.removeEventListener('scroll', refresh, true)
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerdown', refresh)
    document.removeEventListener('pointerup', refresh)
    document.removeEventListener('transitionend', refresh)
    document.removeEventListener('transitionrun', refresh)
    reducedMotion.removeEventListener('change', refresh)
    delete host.dataset.liquidRenderer
    delete host.dataset.liquidEffects
    release()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
})

onUnmounted(() => dispose?.())
</script>

<template>
  <canvas ref="canvas" class="liquid-glass-canvas" aria-hidden="true" />
</template>

<style scoped>
.liquid-glass-canvas {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: -1;
  pointer-events: none;
}
.liquid-glass-canvas[hidden] { display: none; }
</style>
