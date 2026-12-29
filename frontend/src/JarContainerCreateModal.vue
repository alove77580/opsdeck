<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-24。
import { computed, reactive, ref, watch } from 'vue'
import { api, post } from './api'
import { bytes, time } from './format'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'
import UploadBox from './UploadBox.vue'
import type { Artifact, DirectoryMount, Discovery, Server, Task } from './types'

type PortRow = { hostIp: string; hostPort: string | number; containerPort: string | number; protocol: 'tcp' | 'udp' }
type EnvRow = { key: string; value: string }
type NetworkItem = { name: string; driver: string; scope: string }

const props = defineProps<{
  open: boolean
  server: Server | null
  discovery: Discovery | null
  artifacts: Artifact[]
}>()

const emit = defineEmits<{
  close: []
  uploaded: [artifact: Artifact]
  created: [task: Task]
}>()

const uploading = ref(false)
const submitting = ref(false)
const error = ref('')
const deployDirEdited = ref(false)
const networksLoading = ref(false)
const networksError = ref('')
const networks = ref<NetworkItem[]>([
  { name: 'bridge', driver: 'bridge', scope: 'local' },
  { name: 'host', driver: 'host', scope: 'local' },
  { name: 'none', driver: 'null', scope: 'local' },
])

const form = reactive({
  artifactId: '',
  name: '',
  baseImage: '',
  pullMissing: true,
  deployDir: '',
  imageJarPath: '/app/app.jar',
  network: 'bridge',
  jvmArgs: '',
  restartPolicy: 'unless-stopped',
  healthcheck: '',
  ports: [{ hostIp: '', hostPort: '8080', containerPort: '8080', protocol: 'tcp' }] as PortRow[],
  mounts: [] as DirectoryMount[],
  env: [] as EnvRow[],
})

const jarArtifacts = computed(() =>
  [...props.artifacts]
    .filter(item => item.kind === 'jar')
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created)),
)

const selectedArtifact = computed(() => jarArtifacts.value.find(item => item.id === form.artifactId) || null)

const localImages = computed(() => {
  const seen = new Set<string>()
  const list: { ref: string; size: string }[] = []
  for (const row of props.discovery?.images || []) {
    const repo = (row.Repository || '').trim()
    const tag = (row.Tag || '').trim()
    if (!repo || !tag || repo === '<none>' || tag === '<none>') continue
    const refText = `${repo}:${tag}`
    if (seen.has(refText) || /(?:^|\/)autoship-(?:release|backup|script-backup)\//.test(refText.toLowerCase())) continue
    seen.add(refText)
    list.push({ ref: refText, size: row.Size || '' })
  }
  return list.sort((a, b) => a.ref.localeCompare(b.ref))
})

const serverJarDirs = computed(() => {
  if (!props.server) return []
  return props.server.jarDirs?.length ? props.server.jarDirs : (props.server.jarDir ? [props.server.jarDir] : [])
})

const locked = computed(() => uploading.value || submitting.value)
const defaultDeployDir = computed(() => form.name.trim() ? `/opt/autoship-apps/${form.name.trim()}` : '/opt/autoship-apps/<容器名>')

watch(() => form.name, () => {
  if (!deployDirEdited.value) {
    form.deployDir = form.name.trim() ? `/opt/autoship-apps/${form.name.trim()}` : ''
  }
})

let networkRequestSeq = 0
async function loadNetworks() {
  if (!props.server) return
  const seq = ++networkRequestSeq
  networksLoading.value = true
  networksError.value = ''
  try {
    const rows = await api<NetworkItem[]>(`/api/servers/${encodeURIComponent(props.server.id)}/container-networks`)
    if (seq !== networkRequestSeq) return
    if (Array.isArray(rows) && rows.length) {
      networks.value = rows
      if (!rows.some(item => item.name === form.network)) {
        form.network = rows.some(item => item.name === 'bridge') ? 'bridge' : rows[0]!.name
      }
    }
  } catch (e) {
    if (seq !== networkRequestSeq) return
    networksError.value = (e as Error).message || '读取 Docker 网络失败，已保留常用默认值'
  } finally {
    if (seq === networkRequestSeq) networksLoading.value = false
  }
}

watch(() => props.open, (opened) => {
  networkRequestSeq++
  networksLoading.value = false
  if (!opened) return
  networks.value = [
    { name: 'bridge', driver: 'bridge', scope: 'local' },
    { name: 'host', driver: 'host', scope: 'local' },
    { name: 'none', driver: 'null', scope: 'local' },
  ]
  networksError.value = ''
  error.value = ''
  deployDirEdited.value = false
  Object.assign(form, {
    artifactId: jarArtifacts.value[0]?.id || '',
    name: '',
    baseImage: localImages.value.find(item => /temurin|openjdk|corretto|jdk|jre|java/i.test(item.ref))?.ref || localImages.value[0]?.ref || '',
    pullMissing: true,
    deployDir: '',
    imageJarPath: '/app/app.jar',
    network: 'bridge',
    jvmArgs: '',
    restartPolicy: 'unless-stopped',
    healthcheck: '',
    ports: [{ hostIp: '', hostPort: '8080', containerPort: '8080', protocol: 'tcp' }],
    mounts: [],
    env: [],
  })
  void loadNetworks()
})

watch(() => props.server?.id, () => {
  networkRequestSeq++
  if (props.open) emit('close')
})

function onUploaded(artifact: Artifact) {
  emit('uploaded', artifact)
  form.artifactId = artifact.id
}

function applyJarDir(dir: string) {
  const base = dir.replace(/\/+$/, '')
  const name = form.name.trim()
  form.deployDir = name ? `${base}/${name}` : base
  deployDirEdited.value = true
}

function onDeployDirInput(value: string) {
  form.deployDir = value
  deployDirEdited.value = value.trim() !== '' && value.trim() !== `/opt/autoship-apps/${form.name.trim()}`
}

function addPort() {
  form.ports.push({ hostIp: '', hostPort: '', containerPort: '', protocol: 'tcp' })
}

function addMount() {
  form.mounts.push({ source: '', target: '', readOnly: false, initialize: true })
}

function addEnv() {
  form.env.push({ key: '', value: '' })
}

function validateAndBuildPayload() {
  const name = form.name.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name) || name.includes('-autoship-')) {
    throw new Error('容器名称须以字母或数字开头，仅含字母、数字、点、下划线或短横线，且不能包含 -autoship-')
  }
  if (!form.artifactId) throw new Error('请先上传或选择一个 JAR 安装包')
  const baseImage = form.baseImage.trim()
  if (!baseImage || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(baseImage) || baseImage === 'scratch') {
    throw new Error('请选择或填写有效的 Java 基础镜像')
  }
  const deployDir = form.deployDir.trim() || `/opt/autoship-apps/${name}`
  if (!deployDir.startsWith('/') || deployDir === '/') {
    throw new Error('部署目录必须是绝对路径')
  }
  const imageJarPath = form.imageJarPath.trim() || '/app/app.jar'
  if (!imageJarPath.startsWith('/') || !imageJarPath.endsWith('.jar')) {
    throw new Error('镜像内 JAR 路径必须以 / 开头且以 .jar 结尾')
  }
  const network = form.network.trim() || 'bridge'
  if (network.startsWith('container:') || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(network)) {
    throw new Error('请选择有效的 Docker 网络')
  }
  const ports = (network === 'host' ? [] : form.ports)
    .filter(row => String(row.hostPort).trim() || String(row.containerPort).trim())
    .map(row => {
      const hostPort = Number(row.hostPort)
      const containerPort = Number(row.containerPort)
      if (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535 || !Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535) {
        throw new Error('端口映射须填写 1 至 65535 之间的整数')
      }
      return { hostIp: row.hostIp.trim(), hostPort, containerPort, protocol: row.protocol }
    })
  const mounts = form.mounts
    .filter(row => row.source.trim() || row.target.trim())
    .map(row => {
      const source = row.source.trim()
      const target = row.target.trim()
      if (!source.startsWith('/') || !target.startsWith('/')) {
        throw new Error('目录挂载的宿主目录与容器目录均须为绝对路径')
      }
      return { source, target, readOnly: row.readOnly, initialize: row.readOnly ? false : row.initialize }
    })
  const env = form.env
    .filter(row => row.key.trim() || row.value)
    .map(row => {
      const key = row.key.trim()
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) {
        throw new Error(`环境变量名称无效：${key || '空名称'}`)
      }
      return { key, value: row.value }
    })
  return {
    name,
    artifactId: form.artifactId,
    baseImage,
    pullMissing: form.pullMissing,
    deployDir,
    imageJarPath,
    network,
    ports: network === 'host' ? [] : ports,
    mounts,
    env,
    jvmArgs: form.jvmArgs.trim(),
    restartPolicy: form.restartPolicy,
    healthcheck: form.healthcheck.trim(),
    confirmed: true,
  }
}

async function submit() {
  if (!props.server || locked.value) return
  error.value = ''
  let body
  try {
    body = validateAndBuildPayload()
  } catch (e) {
    error.value = (e as Error).message
    return
  }
  submitting.value = true
  try {
    const task = await post<Task>(`/api/servers/${encodeURIComponent(props.server.id)}/containers`, body)
    emit('created', task)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <SpringModal :open="open" :locked="locked" @close="emit('close')">
    <form class="modal create-container-modal" @submit.prevent="submit">
      <div class="modal-heading">
        <h2>新增 JAR 容器</h2>
        <button type="button" class="icon-button" aria-label="关闭" :disabled="locked" @click="emit('close')">
          <Icon name="close" />
        </button>
      </div>
      <div class="create-banner">
        <Icon name="box" :size="18" />
        <div>
          <strong>{{ server?.name }} <span v-if="server?.production" class="badge production-badge">生产环境</span></strong>
          <span>上传 JAR 构建标准独立镜像并启动容器，创建后自动出现在列表中，后续直接使用「发布 JAR」更新。</span>
        </div>
      </div>

      <section class="create-section">
        <h3>1. 安装包（JAR）</h3>
        <UploadBox kind="jar" :disabled="submitting" @busy="uploading = $event" @uploaded="onUploaded" />
        <label class="mt-8">
          或选择已上传的 JAR
          <select v-model="form.artifactId" :disabled="locked">
            <option value="">请选择 JAR 安装包</option>
            <option v-for="a in jarArtifacts" :key="a.id" :value="a.id">
              {{ time(a.created) }} · {{ a.name }} · {{ bytes(a.size) }} · #{{ a.id.slice(0, 8) }}
            </option>
          </select>
        </label>
        <p v-if="selectedArtifact" class="muted">
          已选：{{ selectedArtifact.name }}（{{ bytes(selectedArtifact.size) }}）· SHA-256 <code>{{ selectedArtifact.sha256.slice(0, 16) }}…</code>
        </p>
      </section>

      <section class="create-section">
        <h3>2. 基础信息与配方</h3>
        <div class="form-grid">
          <label>
            容器名称
            <input v-model.trim="form.name" placeholder="例如：demo-api" required :disabled="locked" />
          </label>
          <label>
            重启策略
            <select v-model="form.restartPolicy" :disabled="locked">
              <option value="unless-stopped">unless-stopped（推荐）</option>
              <option value="always">always</option>
              <option value="on-failure">on-failure（最多 3 次）</option>
              <option value="no">no</option>
            </select>
          </label>
          <label class="span-2">
            基础 Java 镜像（优先选本地，也可手填）
            <div class="image-input-row">
              <input
                v-model.trim="form.baseImage"
                list="autoship-local-images"
                placeholder="例如：eclipse-temurin:17-jre"
                required
                :disabled="locked"
              />
              <datalist id="autoship-local-images">
                <option v-for="img in localImages" :key="img.ref" :value="img.ref">{{ img.size }}</option>
              </datalist>
            </div>
            <div v-if="localImages.length" class="quick-chips" aria-label="本地镜像快捷选择">
              <button
                v-for="img in localImages.slice(0, 8)"
                :key="img.ref"
                type="button"
                class="chip-btn"
                :class="{ active: form.baseImage === img.ref }"
                :disabled="locked"
                @click="form.baseImage = img.ref"
              >
                {{ img.ref }}
              </button>
            </div>
            <label class="checkbox mt-6">
              <input v-model="form.pullMissing" type="checkbox" :disabled="locked" />
              <span>服务器本地不存在该镜像时允许自动执行 docker pull</span>
            </label>
          </label>
          <label class="span-2">
            宿主机部署目录（存放 JAR 与生成的 Dockerfile）
            <input
              :value="form.deployDir"
              :placeholder="defaultDeployDir"
              :disabled="locked"
              @input="onDeployDirInput(($event.target as HTMLInputElement).value)"
            />
            <div v-if="serverJarDirs.length" class="quick-chips">
              <button
                type="button"
                class="chip-btn"
                :disabled="locked"
                @click="deployDirEdited = false; form.deployDir = form.name.trim() ? `/opt/autoship-apps/${form.name.trim()}` : ''"
              >
                默认：/opt/autoship-apps
              </button>
              <button
                v-for="dir in serverJarDirs"
                :key="dir"
                type="button"
                class="chip-btn"
                :disabled="locked"
                @click="applyJarDir(dir)"
              >
                {{ dir }}
              </button>
            </div>
          </label>
          <label>
            镜像内 JAR 路径
            <input v-model.trim="form.imageJarPath" placeholder="/app/app.jar" :disabled="locked" />
          </label>
          <label>
            Docker 网络
            <div class="input-action">
              <input v-model.trim="form.network" list="autoship-docker-networks" placeholder="bridge" :disabled="locked" />
              <datalist id="autoship-docker-networks">
                <option v-for="net in networks" :key="net.name" :value="net.name">{{ net.driver }} · {{ net.scope }}</option>
              </datalist>
              <button type="button" class="secondary" :disabled="locked || networksLoading" @click="loadNetworks">
                {{ networksLoading ? '读取中…' : '刷新' }}
              </button>
            </div>
            <small v-if="networksError" class="muted">{{ networksError }}</small>
          </label>
        </div>
      </section>

      <section class="create-section">
        <div class="section-row-head">
          <h3>3. 端口映射</h3>
          <button type="button" class="text-button" :disabled="locked || form.network === 'host'" @click="addPort">+ 添加端口</button>
        </div>
        <p v-if="form.network === 'host'" class="muted">当前选择 host 网络，容器直接复用宿主机端口，端口映射将自动忽略。</p>
        <template v-else>
          <div v-for="(port, idx) in form.ports" :key="idx" class="port-row">
            <input v-model.trim="port.hostIp" placeholder="绑定 IP（可空）" :disabled="locked" aria-label="绑定 IP" />
            <input v-model.trim="port.hostPort" type="number" min="1" max="65535" placeholder="宿主端口" :disabled="locked" aria-label="宿主端口" />
            <span class="sep">:</span>
            <input v-model.trim="port.containerPort" type="number" min="1" max="65535" placeholder="容器端口" :disabled="locked" aria-label="容器端口" />
            <select v-model="port.protocol" :disabled="locked" aria-label="协议">
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
            </select>
            <button type="button" class="text-button danger" :disabled="locked" @click="form.ports.splice(idx, 1)">删除</button>
          </div>
          <p v-if="!form.ports.length" class="muted">无端口映射（适合后台任务或通过自定义网络内部访问的服务）。</p>
        </template>
      </section>

      <section class="create-section">
        <div class="section-row-head">
          <h3>4. 目录挂载（选填）</h3>
          <button type="button" class="text-button" :disabled="locked" @click="addMount">+ 添加挂载</button>
        </div>
        <div v-for="(mount, idx) in form.mounts" :key="idx" class="mount-card">
          <div class="mount-grid">
            <label>宿主目录<input v-model.trim="mount.source" placeholder="/opt/data/demo" :disabled="locked" /></label>
            <label>容器目录<input v-model.trim="mount.target" placeholder="/app/data" :disabled="locked" /></label>
          </div>
          <div class="mount-opts">
            <label class="checkbox">
              <input v-model="mount.readOnly" type="checkbox" :disabled="locked" @change="mount.initialize = false" />
              <span>只读</span>
            </label>
            <label class="checkbox">
              <input v-model="mount.initialize" type="checkbox" :disabled="locked || mount.readOnly" />
              <span>目录不存在时自动创建并修复权限</span>
            </label>
            <button type="button" class="text-button danger" :disabled="locked" @click="form.mounts.splice(idx, 1)">删除</button>
          </div>
        </div>
        <p v-if="!form.mounts.length" class="muted">未配置挂载；如需持久化日志或上传目录，可在此添加宿主与容器目录映射。</p>
      </section>

      <section class="create-section">
        <div class="section-row-head">
          <h3>5. 启动参数与环境变量（选填）</h3>
          <button type="button" class="text-button" :disabled="locked" @click="addEnv">+ 添加环境变量</button>
        </div>
        <div class="form-grid">
          <label class="span-2">
            JVM 启动参数
            <input v-model="form.jvmArgs" placeholder="例如：-Xms256m -Xmx512m -Dspring.profiles.active=prod" :disabled="locked" />
          </label>
          <label class="span-2">
            健康检查命令（CMD-SHELL）
            <input v-model="form.healthcheck" placeholder="留空不配置；例如：curl -fsS http://127.0.0.1:8080/actuator/health || exit 1" :disabled="locked" />
          </label>
        </div>
        <div v-for="(item, idx) in form.env" :key="idx" class="env-row">
          <input v-model.trim="item.key" placeholder="变量名，如 SPRING_PROFILES_ACTIVE" :disabled="locked" aria-label="环境变量名" />
          <span class="sep">=</span>
          <input v-model="item.value" placeholder="取值，如 prod" :disabled="locked" aria-label="环境变量值" />
          <button type="button" class="text-button danger" :disabled="locked" @click="form.env.splice(idx, 1)">删除</button>
        </div>
      </section>

      <div class="release-summary">
        <Icon name="shield" :size="18" />
        <span>创建过程不会影响其他服务。失败时会自动清理本次创建的容器与临时文件；成功后可直接用现有「发布 JAR」更新。</span>
      </div>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <div class="modal-footer">
        <button type="button" class="secondary" :disabled="locked" @click="emit('close')">取消</button>
        <button type="submit" class="primary" :disabled="locked || !form.artifactId">
          {{ submitting ? '提交中…' : '创建并启动容器' }}
        </button>
      </div>
    </form>
  </SpringModal>
</template>

<style scoped>
.create-container-modal { width: min(760px, calc(100vw - 28px)); max-height: 88vh; overflow-y: auto; }
.create-banner { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface-2); margin-bottom: 14px; }
.create-banner strong { display: flex; align-items: center; gap: 6px; font-size: 13px; margin-bottom: 2px; }
.create-banner span { font-size: 12px; color: var(--text-3); line-height: 1.5; }
.create-section { border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 14px; margin-bottom: 12px; }
.create-section h3 { margin: 0 0 10px; font-size: 13px; font-weight: 600; color: var(--text-1); }
.section-row-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.section-row-head h3 { margin: 0; }
.mt-8 { margin-top: 8px; display: block; }
.mt-6 { margin-top: 6px; }
.image-input-row { display: flex; gap: 8px; }
.image-input-row input { flex: 1; }
.quick-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.chip-btn { padding: 3px 8px; font-size: 11.5px; border: 1px solid var(--border-strong); border-radius: var(--radius); background: var(--surface); color: var(--text-2); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--text-1); }
.chip-btn.active { border-color: var(--accent); color: var(--accent); background: var(--surface-2); }
.port-row { display: grid; grid-template-columns: 1.1fr 0.9fr auto 0.9fr 82px auto; gap: 8px; align-items: center; margin-bottom: 8px; }
.env-row { display: grid; grid-template-columns: 1fr auto 1.2fr auto; gap: 8px; align-items: center; margin-top: 8px; }
.sep { color: var(--text-3); font-weight: 600; }
.mount-card { border-top: 1px solid var(--border); padding-top: 10px; margin-top: 10px; }
.mount-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.mount-opts { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 8px; }
.mount-opts label { margin: 0; }
.danger { color: var(--err); }
.inline-error { color: var(--err); font-size: 12.5px; margin: 10px 0 0; }
@media (max-width: 640px) {
  .port-row { grid-template-columns: 1fr 1fr; }
  .port-row .sep { display: none; }
  .env-row { grid-template-columns: 1fr; }
  .env-row .sep { display: none; }
  .mount-grid { grid-template-columns: 1fr; }
}
</style>
