// 作者：Lethe；创建日期：2026-10-30。
import * as THREE from 'three'
import { glslNoise, seeded as random } from './threeStage'

// 使用程序纹理生成柔和光晕，无需下载图片或外部资源。
export function createMemoryGlow() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(.08, 'rgba(255,255,255,.95)')
  gradient.addColorStop(.22, 'rgba(255,255,255,.35)')
  gradient.addColorStop(.5, 'rgba(255,255,255,.08)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(canvas)
}

// 银河带所在平面的法线：略微倾斜，避免与记忆星系平面平行显得呆板。
const bandNormal = new THREE.Vector3(.18, 1, -.32).normalize()

export function createMemoryCosmos(scene: THREE.Scene, camera: THREE.PerspectiveCamera, glow: THREE.Texture) {
  const sky = new THREE.Group()
  const overlay = new THREE.Group()
  scene.add(sky); camera.add(overlay)

  // 程序化星云天穹：分形噪声叠加冷暖两色气团与一条倾斜银河带，全部在着色器内生成。
  const dome = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false,
    uniforms: { time: { value: 0 }, band: { value: bandNormal } },
    vertexShader: `varying vec3 dir; void main(){ dir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `${glslNoise}
      uniform float time; uniform vec3 band; varying vec3 dir;
      void main(){
        vec3 d = normalize(dir);
        float drift = time * 0.004;
        float lane = 1.0 - abs(dot(d, band));
        float milky = pow(lane, 9.0);
        float n = fbm(d * 2.6 + vec3(drift, 0.0, -drift));
        float detail = fbm(d * 7.0 - vec3(0.0, drift * 2.0, 0.0));
        float dustLane = smoothstep(0.45, 0.75, fbm(d * 11.0 + 3.1)) * milky;
        vec3 deep = vec3(0.012, 0.02, 0.045);
        vec3 violet = vec3(0.24, 0.12, 0.42) * smoothstep(0.42, 0.85, n) * 0.32;
        vec3 teal = vec3(0.05, 0.22, 0.38) * smoothstep(0.5, 0.9, fbm(d * 3.4 + 7.0)) * 0.3;
        vec3 core = vec3(0.55, 0.5, 0.62) * milky * (0.35 + detail * 0.65) * 0.2;
        vec3 warm = vec3(0.6, 0.38, 0.22) * pow(lane, 22.0) * detail * 0.22;
        vec3 color = deep + violet + teal + core + warm;
        color *= 1.0 - dustLane * 0.65;
        gl_FragColor = vec4(color, 1.0);
      }`,
  })
  const domeMesh = new THREE.Mesh(new THREE.SphereGeometry(140, 48, 32), dome)
  domeMesh.renderOrder = -10; sky.add(domeMesh)

  // 星点：约六成集中在银河带附近，亮星带十字衍射芒，模拟真实望远镜成像。
  const positions: number[] = [], phases: number[] = [], sizes: number[] = [], colors: number[] = []
  const palette = ['#ffd2a1', '#fff4e8', '#d5e5ff', '#a4beff', '#9fd8ff'].map(value => new THREE.Color(value))
  const tangent = new THREE.Vector3(1, 0, 0).cross(bandNormal).normalize(), bitangent = bandNormal.clone().cross(tangent)
  const point = new THREE.Vector3()
  for (let i = 0; i < 4200; i++) {
    const radius = 95 + random(i * 7 + 2) * 30
    if (i % 5 < 3) {
      const angle = random(i * 7) * Math.PI * 2
      const spread = (random(i * 7 + 1) - .5) * (random(i * 7 + 5) * .45)
      point.copy(tangent).multiplyScalar(Math.cos(angle)).addScaledVector(bitangent, Math.sin(angle)).addScaledVector(bandNormal, spread).normalize()
    } else {
      const theta = random(i * 7) * Math.PI * 2, vertical = random(i * 7 + 1) * 2 - 1, ring = Math.sqrt(1 - vertical * vertical)
      point.set(Math.cos(theta) * ring, vertical, Math.sin(theta) * ring)
    }
    positions.push(point.x * radius, point.y * radius, point.z * radius)
    phases.push(random(i * 7 + 3) * Math.PI * 2)
    sizes.push(.9 + Math.pow(random(i * 7 + 4), 7) * 6)
    const color = palette[Math.floor(random(i * 7 + 6) * palette.length)]!
    colors.push(color.r, color.g, color.b)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('phase', new THREE.Float32BufferAttribute(phases, 1))
  geometry.setAttribute('starSize', new THREE.Float32BufferAttribute(sizes, 1))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  const stars = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, vertexColors: true, blending: THREE.AdditiveBlending,
    uniforms: { time: { value: 0 }, motion: { value: 1 }, pixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
    vertexShader: `attribute float phase; attribute float starSize;
      uniform float time; uniform float motion; uniform float pixelRatio;
      varying vec3 tint; varying float brightness; varying float spike;
      void main() {
        tint = color;
        float wave = sin(time * (0.45 + fract(phase) * 0.8) + phase);
        brightness = mix(0.7, 0.35 + 0.65 * pow(wave * 0.5 + 0.5, 3.0), motion);
        spike = smoothstep(3.2, 6.0, starSize);
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(starSize * pixelRatio * 95.0 / max(20.0, -view.z) * (1.0 + spike * 2.2), 1.0, 22.0);
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `varying vec3 tint; varying float brightness; varying float spike;
      void main() {
        vec2 p = gl_PointCoord - vec2(0.5);
        float d = length(p) * 2.0;
        float core = exp(-d * d * mix(5.0, 28.0, spike));
        float cross = spike * (exp(-abs(p.x) * 70.0) + exp(-abs(p.y) * 70.0)) * (1.0 - smoothstep(0.1, 1.0, d)) * 0.55;
        float alpha = (core + cross) * (1.0 - smoothstep(0.85, 1.0, d));
        gl_FragColor = vec4(tint * (0.85 + brightness), alpha * brightness);
      }`,
  })
  sky.add(new THREE.Points(geometry, stars))

  // 近景星云：少量大尺寸柔光团，加深层次感，远离记忆节点，避免误认成可操作数据。
  for (let i = 0; i < 18; i++) {
    const material = new THREE.SpriteMaterial({ map: glow, color: i % 3 === 0 ? '#3d6bc4' : i % 3 === 1 ? '#6a43b0' : '#2a8a9a', transparent: true, opacity: .03, depthWrite: false, blending: THREE.AdditiveBlending })
    const cloud = new THREE.Sprite(material)
    const angle = i * .61
    cloud.position.set(Math.cos(angle) * (20 + i * 1.1), Math.sin(angle) * 8 - 6, -38 - random(i) * 26)
    cloud.scale.set(40 + random(i + 100) * 34, 20 + random(i + 200) * 22, 1)
    material.rotation = angle
    sky.add(cloud)
  }

  const meteorMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { opacity: { value: 0 } },
    vertexShader: `varying vec2 tex; void main(){ tex=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: `uniform float opacity; varying vec2 tex;
      void main(){ float core=pow(max(0.0,1.0-abs(tex.y-.5)*2.0),2.0);
        float tail=pow(tex.x,2.8); gl_FragColor=vec4(vec3(.6,.8,1.0)*1.8,core*tail*opacity); }`,
  })
  const meteor = new THREE.Group()
  const streak = new THREE.Mesh(new THREE.PlaneGeometry(7, .11), meteorMaterial)
  streak.position.x = -3.5
  meteor.add(streak)
  const headMaterial = new THREE.SpriteMaterial({ map: glow, color: '#d3edff', blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 })
  const head = new THREE.Sprite(headMaterial); head.scale.setScalar(.7); meteor.add(head)
  meteor.rotation.z = -2.6; meteor.visible = false; overlay.add(meteor)
  let nextMeteor = 4.5, started = -10, serial = 0
  const origin = new THREE.Vector3()
  return {
    update(time: number, reduced: boolean) {
      stars.uniforms.time!.value = time
      stars.uniforms.motion!.value = reduced ? 0 : 1
      dome.uniforms.time!.value = reduced ? 0 : time
      if (reduced) { meteor.visible = false; return }
      if (time >= nextMeteor) {
        started = time; serial++
        origin.set(9 + random(serial * 3) * 12, 5 + random(serial * 3 + 1) * 7, -35)
        nextMeteor = time + 8 + random(serial * 3 + 2) * 9
      }
      const age = time - started
      meteor.visible = age >= 0 && age < 1.5
      if (meteor.visible) {
        meteor.position.copy(origin).add(new THREE.Vector3(-17 * age, -10 * age, 0))
        const alpha = Math.min(1, age * 7) * Math.max(0, 1 - Math.pow(age / 1.5, 3))
        meteorMaterial.uniforms.opacity!.value = alpha
        headMaterial.opacity = alpha
      }
    },
    dispose() {
      for (const root of [sky, overlay]) {
        root.traverse(object => {
          if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Sprite) {
            object.geometry?.dispose()
            const materials = Array.isArray(object.material) ? object.material : [object.material]
            materials.forEach(material => material.dispose())
          }
        })
        root.removeFromParent()
      }
    },
  }
}
