<script setup lang="ts">
import { desktopConfirm } from './desktopDialogs'
const desktopProps = defineProps<{ officialCloud?: boolean }>()
const desktopEmit = defineEmits<{ (event: 'reauthorize'): void }>()

// 作者：Lethe；创建日期：2026-12-11。
import Pagination from './Pagination.vue'
import { usePagination } from './usePagination'
import { conditionalReader, saveLocalServerCredentials, syncLocalServers } from './api'
import { useSerialPoll } from './useSerialPoll'
import { useTaskHistory } from './useTaskHistory'
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, reactive, ref, watch, watchEffect } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'
import { performanceManaged, performanceMode, setPerformanceMode } from './performanceMode'
import ContainerBrowser from './ContainerBrowser.vue'
const JarContainerCreateModal = defineAsyncComponent(() => import('./JarContainerCreateModal.vue'))
const ServerEnvSetupModal = defineAsyncComponent(() => import('./ServerEnvSetupModal.vue'))
import DockerCleanup from './DockerCleanup.vue'
import { version as packageVersion } from '../package.json'
const appVersion = ref(import.meta.env.VITE_APP_VERSION || packageVersion)
const versionDetail = ref('本地构建版本；实际上线版本以成功部署记录为准')
let versionCheckedAt = 0
async function refreshAppVersion() {
  if (Date.now() - versionCheckedAt < 30000) return
  versionCheckedAt = Date.now()
  try {
    const response = await fetch('/api/version', { cache: 'no-store' })
    if (!response.ok) return
    const release = await response.json()
    if (release.published && /^\d+\.\d+\.\d+$/.test(release.version)) {
      appVersion.value = release.version
      versionDetail.value = `发布版本 ${release.version}；前端 ${release.componentVersions?.frontend || '未记录'}；后端 ${release.componentVersions?.backend || '未记录'}`
    }
  } catch { /* 版本探测失败不影响登录或业务操作。 */ }
}
const SshWorkspace = defineAsyncComponent(() => import('./SshWorkspace.vue'))
const DatabaseWorkspace = defineAsyncComponent(() => import('./DatabaseWorkspace.vue'))
const DatabaseReleases = defineAsyncComponent(() => import('./DatabaseReleases.vue'))
const ArchitectureSandbox = defineAsyncComponent(() => import('./ArchitectureSandbox.vue'))
const notificationTab = ref<'channels' | 'deliveries'>('channels')
import ScriptManager from './ScriptManager.vue'
import JarBatch from './JarBatch.vue'
import UploadBox from './UploadBox.vue'
import ArtifactManager from './ArtifactManager.vue'
import BackupManager from './BackupManager.vue'
import DirectoryMounts from './DirectoryMounts.vue'
import TaskDialog from './TaskDialog.vue'
import ReleaseSchedulePicker from './ReleaseSchedulePicker.vue'
import ReleaseDatabaseForm from './ReleaseDatabaseForm.vue'
import NotificationManager from './NotificationManager.vue'
import { authz, can, canAny, clearAuthorization, loadAuthorization, menuAllowed, menusOf, workspaceOfMenu } from './authorization'
// 项目进度与系统管理页面按需加载，不影响发布运维首屏。
const ProjectWorkspace = defineAsyncComponent(() => import('./ProjectWorkspace.vue'))
const UserManager = defineAsyncComponent(() => import('./UserManager.vue'))
const RoleManager = defineAsyncComponent(() => import('./RoleManager.vue'))
const ReportingRelations = defineAsyncComponent(() => import('./ReportingRelations.vue'))
const AuditLog = defineAsyncComponent(() => import('./AuditLog.vue'))
const ProfileSettings = defineAsyncComponent(() => import('./ProfileSettings.vue'))
const AccountConsoleModal = defineAsyncComponent(() => import('./AccountConsoleModal.vue'))
const CommercialAdminModal = defineAsyncComponent(() => import('./CommercialAdminModal.vue'))
const NotificationDeliveries = defineAsyncComponent(() => import('./NotificationDeliveries.vue'))
import ReleaseInbox from './ReleaseInbox.vue'
import CommandPalette, { type CommandPaletteItem } from './CommandPalette.vue'
import HoldConfirmButton from './HoldConfirmButton.vue'
import { clearNotices, DESKTOP_INBOX_OPEN_EVENT, emitDesktopUnreadSync, notify, notifyToast } from './noticeCenter'
import { triggerEdgeAura, useMercuryIndicator } from './uiEffects'
import { defaultAssistantSettings, displaySettings, type AssistantDisplaySettings, type AssistantPreference } from './assistantAppearance'
import AIConfig from './AIConfig.vue'
import AIAskDialog from './AIAskDialog.vue'
import FloatingAssistant from './FloatingAssistant.vue'
import { presentation } from './notificationPresentation'
import ReleaseFlight from './ReleaseFlight.vue'
import { flightRequest, syncFlight, dismissFlight, launchDemoFlight } from './releaseFlight'
import { useTaskCompanion } from './useTaskCompanion'
import type { MemoryRequest } from './memory'
import ReleaseOverview from './ReleaseOverview.vue'
import type { AIRecord } from './ai'
import JarReuseDialog from './JarReuseDialog.vue'
import { chooseJarReuse, cancelJarReuse } from './jarReuse'
import { taskDuration, taskWaitingDuration, taskExecutionDuration, useTaskClock } from './taskMetrics'
import { taskStatusHint } from './taskProgress'
import SpringModal from './SpringModal.vue'
import ServerSwitch from './ServerSwitch.vue'
import ColorLog from './ColorLog.vue'
import { createLogStream } from './logStream'
import { limitLogText } from './logBuffer'
import LoginButton from './LoginButton.vue'
import { hasTour, startTour, stopTour } from './tours'
import { api, post, resetApiSession } from './api'
import { answerProductionPrompt, configureProductionSafety, productionPrompt, reducedProductionServer, resetProductionSafety } from './productionSafety'
import type { Artifact, Container, Discovery, Server, ServerEnvironment, Site, Task, User, MyNotification, ReleaseDatabaseDraft } from './types'

const user = ref<User | null>(null)
const ready = ref(false)
const taskNow = useTaskClock()
const page = ref('overview')
// 顶部工作区：由当前账号授权的菜单生成，无可访问子页面的工作区不展示。profile 为个人设置，denied 为无权限页。
type Workspace = 'release' | 'servers' | 'database' | 'terminal' | 'projects' | 'system' | 'profile' | 'denied'
const workspace = ref<Workspace>('release')
// 项目进度工作区的地址分段，例如 projects/项目编号/work。
const projectPath = ref<string[]>(['projects'])
const sidebarWorkspaces = ['release', 'servers', 'projects', 'system']
const hasSidebar = computed(() => workspace.value !== 'servers' && sidebarWorkspaces.includes(workspace.value) && sidebarGroups.value.length > 0)
// 侧栏按菜单分组展示当前工作区的可访问页面。
const sidebarGroups = computed(() => {
  const groups: { label: string; items: { id: string; label: string; icon: string }[] }[] = []
  for (const m of menusOf(workspace.value)) {
    let g = groups.find(x => x.label === m.group)
    if (!g) { g = { label: m.group, items: [] }; groups.push(g) }
    g.items.push({ id: m.code, label: m.label, icon: m.icon })
  }
  return groups
})
const currentPage = computed(() => workspace.value === 'projects' ? projectPath.value[0] === 'work' ? '' : projectPath.value[0] : page.value)
const databaseVisited = ref(false)
const databaseReleaseUnsaved = ref(false)
const databaseWorkspaceRef = ref<{ hasUnsaved: () => boolean; useAssistantSQL: (target: string, sql: string) => Promise<boolean> } | null>(null)
const terminalWorkspaceRef = ref<InstanceType<typeof SshWorkspace> | null>(null)
async function askTerminalAI(target: string, context: string) {
  await nextTick()
  if (assistantRef.value) await assistantRef.value.openTerminal(target, context)
  else toast('AI 助手正在准备，请稍后重试', true)
}
async function insertAssistantCommand(target: string, command: string) {
  switchWorkspace('terminal')
  await nextTick()
  if (await terminalWorkspaceRef.value?.useAssistantCommand(target, command)) { assistantRef.value?.closePanel(); toast('命令已填入原终端，请核对后按回车执行') }
  else toast('无法填入：请确认原终端仍连接，并回到空的命令提示符；命令必须是单行且不含控制字符', true)
}
const terminalVisited = ref(false)
const terminalVisible = computed(() => workspace.value === 'terminal')
function switchWorkspace(value: Workspace) {
  if (switchingServer.value || productionPrompt.value) return
  // 带侧栏的工作区进入其第一个可访问页面；当前页面仍属于该工作区时保留。
  if (sidebarWorkspaces.includes(value)) {
    const first = menusOf(value)[0]?.code
    if (!first) { showDenied(); return }
    if (value === 'projects') { navigate(projectPath.value[0] === 'work' ? first : projectPath.value[0] && menuAllowed(projectPath.value[0]) ? projectPath.value.join('/') : first); return }
    navigate(workspaceOfMenu(page.value) === value ? page.value : first)
    return
  }
  if ((value === 'database' && !can('database.view')) || (value === 'terminal' && !can('terminal.connect'))) { showDenied(); return }
  workspace.value = value
  if (value === 'database') databaseVisited.value = true
  if (value === 'terminal') terminalVisited.value = true
  stopTour()
  history.replaceState(null, '', '#' + value)
}
// 无权深链显示明确的无权限页面，不泄露目标是否存在。
function showDenied() { workspace.value = 'denied'; stopTour() }
// 默认落在第一个有权工作区；没有任何业务授权时显示空态。
function firstWorkspace() {
  const first = authz.data?.workspaces[0]?.code as Workspace | undefined
  if (!first) { workspace.value = 'denied'; return }
  switchWorkspace(first)
}

const containerTab = ref<'containers' | 'images' | 'batch' | 'cleanup'>('containers')
const loginButton = ref<InstanceType<typeof LoginButton> | null>(null)
// 侧栏折叠状态只保存在本机浏览器，不区分账号。
const navCollapsed = ref(false)
try { navCollapsed.value = localStorage.getItem('opsdeck-nav-collapsed') === '1' } catch { /* 存储不可用时默认展开。 */ }
watch(navCollapsed, value => { try { localStorage.setItem('opsdeck-nav-collapsed', value ? '1' : '0') } catch { /* 存储不可用时仅本次生效。 */ } })
// 顶栏账号菜单：点击菜单外部或按 Esc 收起。
const accountMenu = ref<HTMLElement | null>(null)
const accountMenuOpen = ref(false)
const accountConsoleOpen = ref(false)
const commercialAdminOpen = ref(false)
function closeAccountMenu(event: Event) {
  if (!accountMenuOpen.value) return
  if (event instanceof KeyboardEvent ? event.key === 'Escape' : !accountMenu.value?.contains(event.target as Node)) accountMenuOpen.value = false
}
onMounted(() => { document.addEventListener('pointerdown', closeAccountMenu, true); document.addEventListener('keydown', closeAccountMenu) })
onUnmounted(() => { document.removeEventListener('pointerdown', closeAccountMenu, true); document.removeEventListener('keydown', closeAccountMenu) })
const servers = ref<Server[]>([])
const serverId = ref('')
const serverSwitchOpen = ref(false)
const switchingServer = ref(false)
const switchDestination = ref<Server | null>(null)
const discovered = ref<Discovery | null>(null)
const discovering = ref(false)
const discoveryStale = ref(false)
const discoveryError = ref('')
let discoveryGeneration = 0
let accountGeneration = 0
let polling = false
const sessionChangeKey = 'autoship-session-change:' + location.host
const artifacts = ref<Artifact[]>([])
const tasks = ref<Task[]>([])
const readRecentTasks = conditionalReader<Task[]>()
const readNotifications = conditionalReader<MyNotification[]>()
const readTaskDetail = conditionalReader<Task>()
const taskDetail = ref<Task | null>(null)
let detailController: AbortController | undefined
let detailGeneration = 0
const myNotifications = ref<MyNotification[]>([])
const notificationsReady = ref(false)
const aiOpen = ref(false)
const assistantRef = ref<InstanceType<typeof FloatingAssistant> | null>(null)
const assistantOpen = ref(false)
const memoryRequest = ref<MemoryRequest>()
function openMemory(sourceId?: string, focusId?: string) { memoryRequest.value = { sourceId, focusId, nonce: Date.now() }; navigate('ai') }
const desktopAssistant = !!window.opsdeckAssistant
const desktopPetEnabled = ref(true)
let desktopPetKnown = false
const assistantModePrompt = ref(false)
const showAssistant = ref(true)
const assistantAppearance = ref('default')
const assistantSettings = ref({ ...defaultAssistantSettings })
const passwordVisible = ref(false)
const assistantPreferencesReady = ref(false)
const assistantSaving = ref(false)
const serversLoaded = ref(false)
const { enabled: companionEnabled, cue: companionCue, dismiss: dismissCompanion } = useTaskCompanion(user, serverId, tasks, serversLoaded)
watch(tasks, value => syncFlight(value), { deep: true })
watch(() => user.value?.id, () => dismissFlight())
const aiTaskId = ref('')
const aiRecordId = ref('')
const users = ref<User[]>([])
const busy = ref('')
const testingServerId = ref('')
const notice = ref('')
const noticeError = ref(false)
const query = ref('')
const primarySitesOnly = ref(false)
const loginForm = reactive({ username: '', password: '' })
const loginCaptchaProvider = ref<'builtin' | 'off'>('off')
const loginCaptchaId = ref('')
const loginCaptchaImage = ref('')
const loginCaptchaCode = ref('')
const loginCaptchaLoading = ref(false)
async function refreshLoginCaptcha() {
  loginCaptchaLoading.value = true
  loginCaptchaCode.value = ''
  try {
    const res = await fetch('/api/auth/captcha?client=desktop', {
      cache: 'no-store',
      headers: { 'X-OpsDeck-Client': 'desktop' },
    })
    if (!res.ok) { loginCaptchaProvider.value = 'off'; return }
    const data = await res.json().catch(() => ({}))
    if (data?.provider === 'off') {
      loginCaptchaProvider.value = 'off'
      loginCaptchaId.value = ''
      loginCaptchaImage.value = ''
      return
    }
    loginCaptchaProvider.value = 'builtin'
    loginCaptchaId.value = data?.id || ''
    loginCaptchaImage.value = data?.image || ''
  } catch {
    loginCaptchaProvider.value = 'off'
  } finally {
    loginCaptchaLoading.value = false
  }
}
const rememberLogin = ref(false)
const rememberedUsername = ref('')
const usingRemembered = computed(() => rememberLogin.value && rememberedUsername.value === loginForm.username && !loginForm.password)
async function restoreRememberedLogin() {
  if (desktopProps.officialCloud) return
  try {
    const result = await api<{ remembered: boolean; username?: string }>('/api/login/remembered')
    if (!user.value && result.remembered && result.username) {
      rememberedUsername.value = result.username; loginForm.username = result.username; rememberLogin.value = true
      notice.value = ''
    }
  } catch { /* 旧服务未升级或暂时断网时仍可输入密码登录。 */ }
}
async function changeRememberLogin() {
  if (rememberLogin.value) return
  rememberedUsername.value = ''
  try { await post('/api/login/forget') } catch { toast('清除设备凭证失败，请联网后重试', true) }
}
const showServer = ref(false)
const detectedFingerprint = ref('')
const serverResourcePreview = ref<Discovery | null>(null)
async function detectServerResources() {
  const id = serverForm.id
  if (!id) return
  await perform('检测服务器资源', async () => {
    const result = await post<Discovery>(`/api/servers/${id}/discover`)
    if (serverForm.id === id) serverResourcePreview.value = result
  })
}
const serverForm = reactive({ id: '', name: '', host: '', port: 22, username: '', password: '', privateKey: '', passphrase: '', fingerprint: '', backupDir: '', jarDirsText: '/ldmc', jarConcurrency: 0, readOnly: true, production: false })
const showUser = ref(false)
const editingUserId = ref('')
const userForm = reactive<{ username: string; name: string; password: string; role: User['role'] }>({ username: '', name: '', password: '', role: 'viewer' })
const release = ref<{ kind: 'site' | 'jar'; site?: Site; container?: Container } | null>(null)
const createContainerOpen = ref(false)
const releaseMountReady = ref(false)
const releaseForm = reactive({ scheduledFor: '', artifactId: '', sharedConfirmed: false, uploadDir: '', externalUpload: false })
// 发布附带的数据库变更；每次打开发布弹窗都重建表单，避免沿用上一次的脚本。
const releaseDatabase = ref<ReleaseDatabaseDraft | null>(null)
const releaseDatabaseReady = ref(true)
const releaseSeq = ref(0)
function releaseDatabaseChanged(draft: ReleaseDatabaseDraft | null, ready: boolean) { releaseDatabase.value = draft; releaseDatabaseReady.value = ready }
const noteSite = ref<Site | null>(null)
const siteNote = ref('')
const taskId = ref('')
// 弹窗的“是否展开”与“展示哪条数据”分开保存：关闭时先播放退场动效，
// 等 SpringModal 的 closed 事件到达后再清空数据，否则内容会在动画途中消失。
const releaseOpen = ref(false)
const releaseStep = ref(1)
const noteOpen = ref(false)
const taskOpen = ref(false)
const logContainer = ref('')
const logFiles = ref<string[]>([])
const logFile = ref('')
const logText = ref('')
const logConnected = ref(false)
const coloredLogs = ref(true)
try { coloredLogs.value = localStorage.getItem('autoship-colored-logs') !== '0' } catch { /* 浏览器禁用存储时沿用默认彩色显示。 */ }
watch(coloredLogs, value => { try { localStorage.setItem('autoship-colored-logs', value ? '1' : '0') } catch { /* 显示开关仍在本次页面内生效。 */ } })
let logStream: ReturnType<typeof createLogStream> | undefined
// 离开日志页或切换环境后不得继续读取旧服务器，暂停也不能被自动重连覆盖。
watch([workspace, page, serverId, () => user.value?.id], () => { disconnectLogs(); logText.value = '' }, { flush: 'sync' })
onUnmounted(disconnectLogs)
let noticeTimer: ReturnType<typeof setTimeout> | undefined
// 菜单由后端能力目录与当前授权生成，见 authorization.ts。
const roleName = () => authz.data?.roles.map(r => r.name).join('、') || '未分配角色'
// 顶栏服务器状态：发现进行中或结果过期时直接显示文字，否则收进提示。
const discoveryText = computed(() => discovering.value ? (discovered.value ? '正在更新资源…' : '正在发现资源…') : discovered.value ? (discoveryStale.value ? '上次结果 ' : '最近发现 ') + time(discovered.value.at) : '尚无资源结果')
const current = computed(() => servers.value.find(s => s.id === serverId.value))
const productionAcknowledged = ref(false)
const productionDialog = ref(productionPrompt.value)
configureProductionSafety({
  server: id => servers.value.find(s => s.id === id),
  task: id => tasks.value.find(t => t.id === id),
  releaseTarget: (id, kind, target) => {
    if (id !== serverId.value) return
    if (kind === 'site') {
      const site = discovered.value?.sites.find(s => s.id === target)
      return site ? `${site.note || site.name}\n${site.realPath}\n影响网站：${site.shared.join('、') || site.name}` : undefined
    }
    const container = discovered.value?.containers.find(c => c.name === target)
    return container ? `${container.name}\n${container.jarPath}` : undefined
  },
})
watch(productionPrompt, value => { if (value) { productionDialog.value = value; productionAcknowledged.value = false } }, { flush: 'sync' })
// 切换服务器、账号或主机配置后恢复完整提醒，并取消尚未确认的旧操作。
watch([() => user.value?.id, () => authz.data?.permissionVersion, serverId, () => current.value?.production, () => current.value?.host, () => current.value?.port, () => current.value?.username, () => current.value?.fingerprint, () => current.value?.readOnly], resetProductionSafety, { flush: 'sync' })
watch(page, () => { stopTour(); answerProductionPrompt(false) }, { flush: 'sync' })
watch(() => user.value?.id, stopTour, { flush: 'sync' })
// 能力判断集中来自当前授权；后端对每个操作同等或更严格校验，这里只决定界面是否展示入口。
const canWrite = computed(() => canAny('site.release', 'container.release', 'container.control'))
const admin = computed(() => can('server.manage'))
const canTerminal = computed(() => can('terminal.connect'))
watch([serverId, canWrite], () => { containerTab.value = 'containers' })
// 资源标签支持方向键切换，隐藏面板保留批量发布的选择和上传状态。
function containerTabKeydown(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const tabs = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'))
  if (!tabs.length) return
  event.preventDefault()
  const index = tabs.findIndex(tab => tab === document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  tabs[next]?.click(); tabs[next]?.focus()
}
const activeTasks = computed(() => tasks.value.filter(t => ['running', 'queued', 'interrupted'].includes(t.status)))
const taskKind = (t: Task) => ({ site: '前端发布', rollback: '恢复旧版', script: '脚本执行', compose: '批量发布', container: '容器操作', cleanup: '资源清理', env_install: '环境配置' } as Record<string, string>)[t.kind] || 'JAR 发布'
const sites = computed(() => (discovered.value?.sites || []).filter(s => (!primarySitesOnly.value || (s.valid && !s.link)) && matches(s.name + (s.note || '') + s.domains.join(' ') + s.realPath)))
watch([user, tasks, serverId, taskOpen, taskId, companionEnabled, showAssistant, desktopPetEnabled, assistantOpen], () => {
  presentation.account = user.value?.id || ''
  presentation.detailTaskId = taskOpen.value ? taskId.value : ''
  presentation.companion = companionEnabled.value
  presentation.companionTaskIds = tasks.value.filter(task => task.serverId === serverId.value && (task.actorId ? task.actorId === user.value?.id : task.actor === user.value?.username)).map(task => task.id)
  presentation.assistantVisible = desktopAssistant && desktopPetEnabled.value ? true : showAssistant.value
  presentation.chatOpen = assistantOpen.value
}, { immediate: true, flush: 'sync' })
const assistantStateOff = window.opsdeckAssistant?.onEvent(event => {
  if (event.type === 'state') {
    if (desktopPetKnown && desktopPetEnabled.value && !event.value.petEnabled) assistantModePrompt.value = true
    desktopPetKnown = true
    desktopPetEnabled.value = event.value.petEnabled
    if (event.value.petEnabled) assistantOpen.value = event.value.chatVisible
    presentation.desktopForeground = event.value.foreground
  }
  if (event.type === 'event' && event.name === 'chat-status' && desktopPetEnabled.value) presentation.recordIds = event.args?.[0]?.recordIds || []
})
onUnmounted(() => assistantStateOff?.())
async function toggleAssistant() {
  if (desktopAssistant && !desktopPetEnabled.value && assistantRef.value?.hasUnsaved()) { toast('请先发送页面聊天中的草稿，并等待回答完成后切换显示方式', true); return }
  if (desktopAssistant) {
    try { desktopPetEnabled.value = await window.opsdeckAssistant!.command('enabled', !desktopPetEnabled.value); if (!desktopPetEnabled.value) assistantModePrompt.value = true }
    catch (error) { toast(String(error).includes('草稿') ? '请先发送独立聊天窗口中的草稿，并等待回答完成后切换显示方式' : '切换小柚显示方式失败，请稍后重试', true) }
  }
  else await saveAssistantVisibility(!showAssistant.value)
}
async function setPageAssistant(value: boolean) {
  await saveAssistantVisibility(value)
  if (showAssistant.value === value) assistantModePrompt.value = false
}
const chosenTask = computed(() => taskDetail.value?.id === taskId.value ? taskDetail.value : tasks.value.find(t => t.id === taskId.value))
const sortedArtifacts = computed(() => [...artifacts.value].sort((a, b) => Date.parse(b.created) - Date.parse(a.created)))
const installChoices = computed(() => {
  const target = release.value
  if (target?.kind !== 'jar') return sortedArtifacts.value.filter(a => a.kind === target?.kind)
  if (!target.container) return []
  // 使用完整服务名或实际 JAR 名匹配，去除版本后缀，避免相近服务之间误选安装包。
  const jarName = (name: string) => name.replace(/\\/g, '/').split('/').pop()!.replace(/\.jar$/i, '').replace(/[-_]v?\d.*$/i, '').toLowerCase()
  const names = new Set([target.container.name.toLowerCase(), target.container.service?.toLowerCase(), jarName(target.container.jarPath)].filter(Boolean))
  // 仓库已按上传时间倒序排列，每个发布目标只展示最新的一份匹配包。
  return sortedArtifacts.value.filter(a => a.kind === 'jar' && names.has(jarName(a.name))).slice(0, 1)
})
const selectedArtifact = computed(() => installChoices.value.find(a => a.id === releaseForm.artifactId))
watch(installChoices, choices => {
  if (!releaseOpen.value || release.value?.kind !== 'jar') return
  const latest = choices[0]?.id || ''
  if (releaseForm.artifactId !== latest) {
    releaseForm.artifactId = latest
    // 仓库刷新导致可发布包改变时重新核对，不能沿用旧包的确认结果。
    releaseStep.value = 1
  }
})
watch(selectedArtifact, artifact => { releaseForm.externalUpload = false; releaseForm.uploadDir = release.value?.kind === 'jar' && artifact?.uploadDirs?.length === 1 ? artifact.uploadDirs[0] : '' })
const statuses: Record<string, string> = { scheduled: '定时待发布', running: '执行中', queued: '排队中', interrupted: '待核对', succeeded: '成功', partial: '部分成功', expired: '已失效', failed: '失败', cancelled: '取消发布', rolled_back: '已自动恢复', restored: '已恢复旧版' }
function matches(value: string) { return value.toLowerCase().includes(query.value.toLowerCase()) }
function openTask(id: string) { taskId.value = id; taskOpen.value = true }
async function refreshTaskDetail(signal?: AbortSignal) {
  const token = ++detailGeneration
  detailController?.abort()
  if (!taskOpen.value || !taskId.value || !user.value) return
  const request = new AbortController(); detailController = request
  const abort = () => request.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) request.abort()
  const timeout = setTimeout(abort, 30000)
  try {
    const result = await readTaskDetail('/api/tasks/' + encodeURIComponent(taskId.value), request.signal)
    if (token === detailGeneration && !request.signal.aborted) taskDetail.value = result
  } catch (error) { if (!request.signal.aborted && token === detailGeneration) toast((error as Error).message, true) }
  finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort) }
}
watch([taskId, taskOpen, () => user.value?.id], () => {
  detailController?.abort(); detailGeneration++
  if (!taskId.value || !user.value) taskDetail.value = null
  if (taskOpen.value) void refreshTaskDetail()
})
onUnmounted(() => { detailGeneration++; detailController?.abort(); taskDetail.value = null })
async function openAIQuestion(id: string) { await nextTick(); if (assistantRef.value) await assistantRef.value.openTask(id); else toast('AI 助手正在准备，请稍后重试', true) }
async function askDatabaseAI(target: string, context: string) { await nextTick(); if (assistantRef.value) await assistantRef.value.openSQL(target, context); else toast('AI 助手正在准备，请稍后重试', true) }
async function insertAssistantSQL(target: string, sql: string) {
  if (await databaseWorkspaceRef.value?.useAssistantSQL(target, sql)) { switchWorkspace('database'); assistantRef.value?.closePanel(); toast('SQL 已填入原编辑器，请核对后执行') }
}
async function openAIRecord(id: string) {
  const generation = accountGeneration
  try {
    const record = await api<AIRecord>(`/api/ai/records/${encodeURIComponent(id)}`)
    if (generation !== accountGeneration || !user.value) return
    // 管理员查看其他账号的审计记录时只读展示，不导入或续问别人的会话。
    if (record.actorId !== user.value.id) { aiRecordId.value = id; aiTaskId.value = ''; aiOpen.value = true; return }
    await nextTick()
    if (assistantRef.value) await assistantRef.value.openRecord(id)
  } catch (error) { if (generation === accountGeneration) toast((error as Error).message, true) }
}
function saveAssistantVisibility(value: boolean) { return saveAssistantPreference({ showAssistant: value, assistantAppearance: assistantAppearance.value }) }
function saveAssistantAppearance(value: string) { return saveAssistantPreference({ showAssistant: showAssistant.value, assistantAppearance: value }) }
function saveAssistantSettings(value: AssistantDisplaySettings) { return saveAssistantPreference({ showAssistant: showAssistant.value, assistantAppearance: assistantAppearance.value, ...value }) }
async function saveAssistantPreference(value: AssistantPreference) {
  if (!user.value || assistantSaving.value) return
  const generation = accountGeneration
  value = { ...assistantSettings.value, ...value }
  const before = { showAssistant: showAssistant.value, assistantAppearance: assistantAppearance.value, ...assistantSettings.value }
  assistantSaving.value = true
  assistantSettings.value = displaySettings(value)
  showAssistant.value = value.showAssistant; assistantAppearance.value = value.assistantAppearance || 'default'
  try {
    const saved = await post<AssistantPreference>('/api/ai/preferences', value)
    if (generation === accountGeneration && user.value) { showAssistant.value = saved.showAssistant; assistantAppearance.value = saved.assistantAppearance || 'default'; assistantSettings.value = displaySettings(saved) }
  } catch (error) {
    if (generation === accountGeneration) { showAssistant.value = before.showAssistant; assistantAppearance.value = before.assistantAppearance || 'default'; assistantSettings.value = displaySettings(before); toast((error as Error).message, true) }
  } finally { if (generation === accountGeneration) assistantSaving.value = false }
}
async function reloadAINotifications() {
  const generation = accountGeneration
  try {
    const result = await api<MyNotification[]>('/api/my-notifications')
    if (generation === accountGeneration && user.value) { myNotifications.value = result; notificationsReady.value = true }
  } catch { /* 暂时失败时由登录校验和定时轮询继续刷新。 */ }
}
function statusName(status: string) { return statuses[status] || status }
function bytes(n: number) { if (!n) return '0 B'; const i = Math.min(3, Math.floor(Math.log(n) / Math.log(1024))); return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][i]}` }
function time(value?: string) { if (!value || value.startsWith('0001')) return '—'; return new Date(value).toLocaleString('zh-CN', { hour12: false }) }
function toast(message: string, error = false) {
  if (!user.value) {
    notice.value = message
    noticeError.value = error
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => { notice.value = '' }, 6500)
    return
  }
  notifyToast(message, error)
}
async function perform(label: string, action: () => Promise<void>) { if (busy.value) return; const generation = accountGeneration; busy.value = label; try { await action() } catch (e) { if (generation === accountGeneration) toast((e as Error).message, true) } finally { if (generation === accountGeneration) busy.value = '' } }
async function resolveDatabase(task: Task) {
  const d = task.database
  if (!d?.needsReview) return
  const message = `${d.production ? '【生产数据库】' : ''}已核对「${d.connectionName}」${d.schema} 的实际状态和备份表，确认结案？结案不会重放 SQL、恢复数据或删除备份表。`
  if (!(await desktopConfirm(message))) return
  await perform('保存数据库核对结果', async () => {
    await post(`/api/tasks/${task.id}/database/resolve`, { confirmed: true })
    await reload()
    toast('数据库已人工核对结案')
  })
}
async function resolveRemote(task: Task) { await perform('保存核对结果', async () => { await post('/api/tasks/' + task.id + '/resolve-remote', { confirmed: true }); await reload(); toast('已结束本地记录，未对远端发送命令') }) }
async function reload() {
  const generation = accountGeneration
  // 只请求当前账号有权访问的数据，研发等无服务器授权的账号不会触发服务器初始化或资源发现。
  const [s, a, t, n, preferences] = await Promise.all([
    can('server.view') ? api<Server[]>('/api/servers') : Promise.resolve([] as Server[]),
    can('artifact.view') ? api<Artifact[]>('/api/artifacts') : Promise.resolve([] as Artifact[]),
    can('task.view') ? readRecentTasks('/api/tasks?summary=1&limit=100') : Promise.resolve([] as Task[]),
    readNotifications('/api/my-notifications'), api<AssistantPreference>('/api/ai/preferences'),
  ])
  if (generation !== accountGeneration || !user.value) return
  servers.value = s; serversLoaded.value = true; artifacts.value = a; tasks.value = t
  void syncLocalServersIfActive(s)
  myNotifications.value = n; notificationsReady.value = true
  showAssistant.value = preferences.showAssistant; assistantAppearance.value = preferences.assistantAppearance || 'default'; assistantSettings.value = displaySettings(preferences); assistantPreferencesReady.value = true
  if (!s.some(server => server.id === serverId.value)) {
    let saved: string | null = null
    try { saved = localStorage.getItem('autoship-server') } catch { /* 浏览器禁用存储时选择首台服务器。 */ }
    serverId.value = s.find(server => server.id === saved)?.id || s[0]?.id || ''
  }
  enforceServerSetup()
  await Promise.all([refreshTaskDetail(), taskHistory.refresh()])
}
// 没有服务器时只进入添加入口，不能将空占位项当成一个可切换的环境。
function enforceServerSetup(navigating = false) {
  // 仅在发布运维工作区且账号可配置服务器时引导添加；项目进度、系统管理及其深链不受影响。
  const head = location.hash.slice(1).split('/')[0]
  if (!navigating && head && head !== 'logs' && workspaceOfMenu(head) !== 'release') return false
  if (workspace.value !== 'release' || !admin.value || !user.value || !serversLoaded.value || servers.value.length) return false
  workspace.value = 'servers'
  serverId.value = ''; page.value = 'servers'
  history.replaceState(null, '', '#servers')
  if (admin.value && !showServer.value) editServer()
  return true
}
// 清除整个账号工作区并关闭终端组件，避免下一位用户看到上一位用户的数据与权限。
function clearAccount() {
  lastLicenseSyncAt = 0
  void fetch('/_desktop/license/clear-cloud', {
    method: 'POST', headers: { 'X-AutoShip-Request': '1' },
  }).catch(() => {})
  void window.opsdeckAssistant?.command('reset');
  memoryRequest.value = undefined
  clearNotices()
  emitDesktopUnreadSync(0, [], true)
  workspace.value = 'release'; databaseVisited.value = false; terminalVisited.value = false; projectPath.value = ['projects']
  clearAuthorization()
  stopTour()
  ++accountGeneration; resetApiSession(); ++discoveryGeneration
  detailController?.abort(); detailGeneration++; taskDetail.value = null
  loginButton.value?.reset()
  assistantOpen.value = false; assistantModePrompt.value = false; assistantPreferencesReady.value = false; assistantSaving.value = false; serversLoaded.value = false; showAssistant.value = true; assistantAppearance.value = 'default'; assistantSettings.value = { ...defaultAssistantSettings }; passwordVisible.value = false; resetProductionSafety(); cancelJarReuse(); disconnectLogs(); closeDialogs(); aiOpen.value = false; aiTaskId.value = ''; aiRecordId.value = ''; myNotifications.value = []; notificationsReady.value = false
  testingServerId.value = ''; user.value = null; users.value = []; servers.value = []; tasks.value = []; artifacts.value = []
  discovered.value = null; discovering.value = false; discoveryStale.value = false; discoveryError.value = ''
  serverId.value = ''; busy.value = ''; query.value = ''; page.value = 'overview'
  serverSwitchOpen.value = false; switchingServer.value = false; switchDestination.value = null
  loginForm.username = ''; loginForm.password = ''; userForm.username = ''; userForm.name = ''; userForm.password = ''; userForm.role = 'viewer'; editingUserId.value = ''
  rememberedUsername.value = ''; rememberLogin.value = false
  serverForm.password = ''; serverForm.privateKey = ''; serverForm.passphrase = ''
  release.value = null; taskId.value = ''; noteSite.value = null; logText.value = ''; logFiles.value = []; logFile.value = ''; logContainer.value = ''
}
function sessionExpired() { clearAccount(); toast(desktopProps.officialCloud ? '官方登录已失效，请返回浏览器重新授权' : '登录已失效，请重新输入账号和密码', true) }
function notifySessionChange() { try { localStorage.setItem(sessionChangeKey, Date.now() + ':' + Math.random()) } catch { /* 存储禁用时仍由接口与定时会话检查处理。 */ } }
function sessionChanged(event: StorageEvent) { if (event.key === sessionChangeKey) { clearAccount(); toast('其他页面已切换登录状态，请重新登录', true) } }
watch([ready, user], ([isReady, curUser]) => {
  if (isReady && !curUser && !desktopProps.officialCloud) void refreshLoginCaptcha()
}, { immediate: true })

async function login() {
  await perform('登录中', async () => {
    const generation = accountGeneration
    const remembered = usingRemembered.value
    if (!remembered && loginCaptchaProvider.value !== 'off' && !loginCaptchaCode.value.trim()) {
      throw new Error('请先输入下方图形验证码')
    }
    let authenticated: User
    try {
      const payload: Record<string, unknown> = {
        ...loginForm,
        remember: rememberLogin.value,
        useRemembered: remembered,
      }
      if (!remembered && loginCaptchaId.value) payload.captchaId = loginCaptchaId.value
      if (!remembered && loginCaptchaCode.value.trim()) payload.captchaCode = loginCaptchaCode.value.trim()
      authenticated = await post<User>('/api/login', payload)
    } catch (error) {
      if (loginCaptchaProvider.value !== 'off') void refreshLoginCaptcha()
      if (remembered) { rememberedUsername.value = ''; throw new Error('记住的登录凭证已失效，请重新输入密码') }
      throw error
    }
    loginForm.password = ''
    loginCaptchaCode.value = ''
    notice.value = ''
    // 成功反馈播完再交付工作区；期间账号失效或被其他标签页切换时丢弃旧结果。
    await loginButton.value?.succeed()
    if (generation !== accountGeneration) return
    user.value = authenticated
    notifySessionChange()
    await loadAuthorization()
    void syncDesktopLicense(true)
    await reload(); readHash(); if (can('server.view')) void loadResources()
  })
}
let lastLicenseSyncAt = 0
async function syncDesktopLicense(force = false) {
  if (!user.value) return
  const generation = accountGeneration
  const now = Date.now()
  if (!force && lastLicenseSyncAt > 0 && now - lastLicenseSyncAt < 6 * 3600 * 1000) return
  try {
    const data = await api<{ licenseToken?: string; publicKey?: string }>('/api/account/subscription')
    if (generation !== accountGeneration || !user.value) return
    if (data?.licenseToken && data?.publicKey) {
      const response = await fetch('/_desktop/license/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' },
        body: JSON.stringify({ token: data.licenseToken, publicKey: data.publicKey, source: 'cloud' }),
      })
      if (response.ok && generation === accountGeneration) lastLicenseSyncAt = Date.now()
    }
  } catch { /* 离线或暂未开启云端订阅时静默保留本机已校验授权 */ }
}
async function logout() { if (databaseWorkspaceRef.value?.hasUnsaved() && !(await desktopConfirm('数据库工作台有未提交的修改或 SQL 草稿，退出后将丢失，确定退出？'))) return; await perform('退出登录', async () => { await post('/api/logout'); clearAccount(); notifySessionChange(); notice.value = ''; await restoreRememberedLogin() }) }
// 退出登录时一并收起弹窗，避免遗留的弹窗浮在登录页之上。
function closeDialogs() { showServer.value = false; showUser.value = false; releaseOpen.value = false; release.value = null; noteOpen.value = false; noteSite.value = null; taskOpen.value = false; taskId.value = ''; envSetupOpen.value = false }
function navigate(id: string) {
  const [head, ...rest] = id.split('/')
  if (head === 'terminal' || head === 'database') { switchWorkspace(head); return }
  if (head === 'profile') { workspace.value = 'profile'; history.replaceState(null, '', '#profile'); return }
  // 项目进度：projects/项目编号/页签 与 work/工作项编号 由项目工作区解析。
  if (head === 'work' || workspaceOfMenu(head) === 'projects') {
    if (head !== 'work' && !menuAllowed(head)) { showDenied(); return }
    if (head === 'work' && !can('work.view')) { showDenied(); return }
    workspace.value = 'projects'; projectPath.value = [head, ...rest]; history.replaceState(null, '', '#' + [head, ...rest].join('/')); disconnectLogs(); return
  }
  const ws = workspaceOfMenu(head) as Workspace | undefined
  if (head !== 'logs' && !ws) { showDenied(); return }
  workspace.value = ws || 'release'
  if (enforceServerSetup(true)) return
  query.value = ''; page.value = head; history.replaceState(null, '', `#${head}`); if (head !== 'logs') disconnectLogs()
}
function changeServer() { envSetupOpen.value = false; disconnectLogs(); query.value = ''; void loadResources() }
function startServerSwitch(target: Server) {
  if (!target.id || target.id === serverId.value || busy.value || switchingServer.value || productionPrompt.value) return
  switchDestination.value = { ...target }
  closeDialogs()
  switchingServer.value = true
  serverSwitchOpen.value = true
}
function requestServerSwitch(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  // 原生选择框先恢复已提交的值，旧工作区被遮住后才提交新服务器。
  ;(event.target as HTMLSelectElement).value = serverId.value
  if (!id || id === serverId.value || busy.value || switchingServer.value || productionPrompt.value) return
  const target = servers.value.find(s => s.id === id)
  if (!target) return
  startServerSwitch(target)
}
async function applyServerSwitch() {
  if (!user.value) { serverSwitchOpen.value = false; return }
  serverId.value = switchDestination.value?.id || ''
  // 日志归属于旧服务器与容器，切换后返回容器页，避免混用日志目标。
  if (page.value === 'logs') navigate('containers')
  logText.value = ''
  logContainer.value = ''
  logFiles.value = []
  changeServer()
  await nextTick()
  serverSwitchOpen.value = false
}
watch(user, value => { if (!value) { serverSwitchOpen.value = false; switchingServer.value = false; switchDestination.value = null } })
// 快照来自后端持久存储，浏览器仅记住服务器编号，不存放资源或连接凭据。
async function loadResources() {
  const id = serverId.value
  const generation = ++discoveryGeneration
  discovered.value = null
  discoveryStale.value = false
  discoveryError.value = ''
  discovering.value = !!id
  if (!id || !user.value) return
  localStorage.setItem('autoship-server', id)
  try {
    const cached = await api<Discovery | null>(`/api/servers/${id}/discovery`)
    if (generation !== discoveryGeneration) return
    discovered.value = cached
    discoveryStale.value = !!cached
  } catch { /* 快照不可读时仍尝试读取服务器现状。 */ }
  if (generation === discoveryGeneration) await refreshResources(id, generation, false)
}
const envSetupOpen = ref(false)
const pendingEnvAutoOpen = ref('')
function envSetupDismissed(id: string) { try { return localStorage.getItem(`autoship-env-dismiss-${id}`) === '1' } catch { return false } }
function hasModernEnvProbe(env?: ServerEnvironment) {
  return Boolean(env?.dockerStatus || env?.region || env?.recommendedMirror)
}
function detectEnvIssues(env?: ServerEnvironment, sites?: Site[]) {
  if (!env || !hasModernEnvProbe(env)) return [] as string[]
  const issues: string[] = []
  const dockerStatus = env.dockerStatus || (env.dockerAvailable ? 'ready' : 'missing')
  if (dockerStatus === 'missing') issues.push('Docker 未安装')
  else if (dockerStatus === 'stopped') issues.push('Docker 未启动')
  else if (dockerStatus === 'no_permission') issues.push('Docker 无访问权限')
  else if (!env.composeAvailable) issues.push('缺 Compose v2')
  // 双重兜底：若已发现带容器 ID 的网站，不再误报缺失 Web 服务。
  const hasDiscoveredWebSite = !!sites?.some(s => Boolean(s.containerId))
  if (!env.webServers?.length && !env.containerWebDetected && !hasDiscoveredWebSite) issues.push('未发现 Web 服务')
  return issues
}
const envIssues = computed(() => detectEnvIssues(discovered.value?.environment, discovered.value?.sites))
const envBannerVisible = computed(() => ['overview', 'sites', 'containers'].includes(page.value) && !!current.value && !!discovered.value?.environment && envIssues.value.length > 0)
const envMirrorHint = computed(() => {
  const rec = discovered.value?.environment?.recommendedMirror
  if (rec === 'aliyun') return '推荐阿里云源'
  if (rec === 'tuna') return '推荐清华源'
  if (rec === 'official') return '推荐官方源'
  return ''
})
async function envInstallStarted(task: Task) {
  envSetupOpen.value = false
  await reload()
  openTask(task.id)
}
async function refreshResources(id: string, generation: number, manual: boolean) {
  const hadCached = !!discovered.value
  discovering.value = true
  discoveryError.value = ''
  try {
    const result = await post<Discovery>(`/api/servers/${id}/discover`)
    // 切换服务器或退出后，旧请求不得覆盖当前页面。
    if (generation !== discoveryGeneration || serverId.value !== id || !user.value) return
    discovered.value = result
    discoveryStale.value = false
    if (manual) toast('已更新网站、容器和备份目录信息')
    const shouldAutoOpen = !manual && (pendingEnvAutoOpen.value === id || !hadCached)
    if (pendingEnvAutoOpen.value === id) pendingEnvAutoOpen.value = ''
    if (shouldAutoOpen && !envSetupDismissed(id) && detectEnvIssues(result.environment, result.sites).length > 0) {
      envSetupOpen.value = true
    }
  } catch (e) {
    if (generation !== discoveryGeneration) return
    discoveryStale.value = !!discovered.value
    discoveryError.value = (e as Error).message
  } finally {
    if (generation === discoveryGeneration) discovering.value = false
  }
}
async function discover() {
  if (!current.value || discovering.value) return
  await refreshResources(serverId.value, ++discoveryGeneration, true)
}
async function controlContainer(container: Container, action: 'start' | 'restart' | 'stop') {
  if (!current.value || !canWrite.value || current.value.readOnly || busy.value || discovering.value || discoveryStale.value) return
  const labels = { start: '启动', restart: '重启', stop: '停止' }
  const server = current.value
  // 生产环境由统一弹窗核对服务器和容器；其他环境的中断性操作也要确认。
  if (!server.production && action !== 'start' && !(await desktopConfirm(`确认${labels[action]}容器「${container.name}」？${action === 'stop' ? '该容器提供的服务将停止。' : '该容器提供的服务会短暂中断。'}`))) return
  await perform(labels[action] + '容器', async () => {
    const task = await post<Task>(`/api/servers/${encodeURIComponent(server.id)}/container-control`, { container: container.name, expectedContainerId: container.id, action, confirmed: true })
    await reload()
    openTask(task.id)
    if (tasks.value.some(item => item.id === task.id && !['queued', 'running'].includes(item.status))) await discover()
    toast(`已提交${labels[action]}容器任务`)
  })
}
async function repairContainerBuild(container: Container) {
  if (!current.value || !can('container.release') || current.value.readOnly || busy.value || discovering.value || discoveryStale.value) return
  const server = current.value
  await perform('修复构建资料', async () => {
    const task = await post<Task>(`/api/servers/${encodeURIComponent(server.id)}/container-build-repair`, { container: container.name, expectedContainerId: container.id, confirmed: true })
    await reload()
    openTask(task.id)
    if (tasks.value.some(item => item.id === task.id && !['queued', 'running'].includes(item.status))) await discover()
    toast('已提交构建资料修复任务')
  })
}
// 操作完成后更新容器状态，避免按钮继续使用操作前的快照。
watch(tasks, (latest, previous) => {
  if (latest.some(task => ['container', 'cleanup', 'env_install'].includes(task.kind) && task.serverId === serverId.value && !['queued', 'running'].includes(task.status) && previous.some(old => old.id === task.id && ['queued', 'running'].includes(old.status)))) void discover()
})
function serverJarDirs(s?: Server) { return s?.jarDirs?.length ? s.jarDirs : [s?.jarDir || '/ldmc'] }
function editServer(s?: Server) { serverResourcePreview.value = null; if (s) void api<Discovery | null>(`/api/servers/${s.id}/discovery`).then(d => { if (serverForm.id === s.id) serverResourcePreview.value = d }).catch(() => {}); Object.assign(serverForm, { id: s?.id || '', name: s?.name || '', host: s?.host || '', port: s?.port || 22, username: s?.username || '', fingerprint: s?.fingerprint || '', password: '', privateKey: '', passphrase: '', backupDir: s?.backupDir || '', jarDirsText: serverJarDirs(s).join('\n'), jarConcurrency: s?.jarConcurrency || 0, readOnly: s?.readOnly ?? true, production: s?.production ?? false }); detectedFingerprint.value = ''; showServer.value = true }
async function probe() { await perform('检测身份', async () => { const result = await post<{ fingerprint: string }>('/api/servers/probe', { host: serverForm.host, port: serverForm.port }); detectedFingerprint.value = result.fingerprint }) }
async function testServerConnection(server: Server) {
  await perform('测试 SSH 连接', async () => {
    const generation = accountGeneration
    testingServerId.value = server.id
    try {
      const result = await post<{ elapsedMs: number }>(`/api/servers/${encodeURIComponent(server.id)}/test-connection`)
      if (generation === accountGeneration) toast(`${server.name}：SSH 连接成功，身份校验和登录通过（${result.elapsedMs} ms）`)
    } finally {
      if (generation === accountGeneration) testingServerId.value = ''
    }
  })
}
async function saveServer() { await perform('保存中', async () => { const { jarDirsText, ...connection } = serverForm; const isNew = !connection.id; const jarDirs = jarDirsText.split(/\r?\n/).map(dir => dir.trim()).filter(Boolean); if (!jarDirs.length) throw new Error('请至少填写一个 JAR 目录'); const saved = await post<Server>('/api/servers', { ...connection, jarDirs }); showServer.value = false; serverForm.password = ''; serverForm.privateKey = ''; serverForm.passphrase = ''; if (isNew) pendingEnvAutoOpen.value = saved.id; await reload(); serverId.value = saved.id; changeServer(); toast(isNew ? '服务器已保存，正在自动探测运行环境' : '服务器已保存，可执行只读发现') }) }
function envBadges(env?: ServerEnvironment) {
  if (!env) return [] as { label: string; cls: string }[]
  const badges: { label: string; cls: string }[] = []
  for (const panel of env.panels || []) badges.push({ label: panel, cls: panel === '原生 Linux' ? 'neutral' : 'green' })
  if (env.webServers?.length) badges.push({ label: env.webServers.includes('openresty') ? '原生 OpenResty' : '原生 Nginx', cls: 'purple' })
  const dockerStatus = env.dockerStatus || (env.dockerAvailable ? 'ready' : 'missing')
  if (dockerStatus === 'missing') badges.push({ label: '无 Docker', cls: 'neutral' })
  else if (dockerStatus === 'stopped') badges.push({ label: 'Docker 未启动', cls: 'warn' })
  else if (dockerStatus === 'no_permission') badges.push({ label: 'Docker 无权限', cls: 'warn' })
  else if (!env.composeAvailable) badges.push({ label: '缺 Compose', cls: 'warn' })
  if (env.region === 'cn') badges.push({ label: '国内网络', cls: 'green' })
  else if (env.region === 'global') badges.push({ label: '国际网络', cls: 'purple' })
  return badges
}
function openRelease(kind: 'site' | 'jar', site?: Site, container?: Container) { if (discovering.value || discoveryStale.value) { toast('请先成功更新资源后再发布', true); return }; if (current.value?.readOnly) { toast('服务器为只读模式，请先由管理员启用发布', true); return }; releaseStep.value = 1; releaseSeq.value++; releaseDatabase.value = null; releaseDatabaseReady.value = true; release.value = { kind, site, container }; Object.assign(releaseForm, { scheduledFor: '', artifactId: installChoices.value[0]?.id || '', sharedConfirmed: false, externalUpload: false, uploadDir: kind === 'jar' && installChoices.value[0]?.uploadDirs?.length === 1 ? installChoices.value[0]!.uploadDirs![0] : '' }); releaseMountReady.value = false; releaseOpen.value = true }
// 下一步只校验当前表单，最后确认才创建发布任务。
function advanceRelease() {
  if (busy.value || !selectedArtifact.value) return
  if (releaseStep.value >= 2 && release.value?.site && release.value.site.shared.length > 1 && !releaseForm.sharedConfirmed) { toast('请确认全部受影响的网站', true); return }
  if (releaseStep.value >= 2 && release.value?.kind === 'jar' && !releaseMountReady.value) { toast('请先确认并保存目录映射', true); return }
  if (releaseStep.value >= 2 && !releaseDatabaseReady.value) { toast('请先检查数据库变更脚本与备份表，或取消勾选数据库变更', true); return }
  if (releaseStep.value < 3) releaseStep.value++
  else void submitRelease()
}
async function submitRelease() { if (release.value?.kind === 'jar' && !releaseMountReady.value) { toast('请先确认并保存目录映射', true); return }; await perform('提交发布', async () => { const target = release.value!; const reuse = target.kind === 'jar' && target.container ? await chooseJarReuse(serverId.value, [{ target: target.container.name, expectedContainerId: target.container.id, artifactId: releaseForm.artifactId }]) : {}; if (reuse === null) return; const db = releaseDatabase.value; if (db?.production && !(await desktopConfirm(`本次发布会在生产数据库「${db.connectionName}」的 ${db.schema} 中执行 ${db.statements} 条语句（${db.phase === 'before' ? '应用切换前' : '发布验证通过后'}），并备份 ${db.tables.length} 张表。确认继续？`))) return; const result = await flightRequest(target.kind, target.site?.note || target.site?.name || target.container?.name || '发布任务', () => post<Task>('/api/releases', { database: db ? { connectionId: db.connectionId, revision: db.revision, database: db.database, schema: db.schema, phase: db.phase, sql: db.sql, rollbackSql: db.rollbackSql, tables: db.tables, noBackup: db.noBackup, confirmed: true } : undefined, serverId: serverId.value, kind: target.kind, target: target.site?.id || target.container?.name, ...releaseForm, scheduledFor: releaseForm.scheduledFor || undefined, uploadDir: releaseForm.externalUpload ? '' : releaseForm.uploadDir, expectedRealPath: target.site?.realPath || '', expectedShared: target.site?.shared || [], expectedContainerId: target.container?.id || '', reuseTaskId: target.container ? reuse[target.container.name] || '' : '' })); releaseOpen.value = false; await reload(); openTask(result.id) }) }
function setUploadBusy(value: boolean) { busy.value = value ? '上传与校验中' : '' }
function uploaded(artifact: Artifact) {
  artifacts.value = [artifact, ...artifacts.value.filter(a => a.id !== artifact.id)]
  const selectable = installChoices.value.some(a => a.id === artifact.id)
  if (release.value?.kind === artifact.kind && selectable) releaseForm.artifactId = artifact.id
  const selectionNotice = !release.value ? '' : selectable ? '，已选中，确认后再发布' : '；未选中，请上传与当前容器对应的最新 JAR'
  toast(`${artifact.name} 已上传并通过校验${selectionNotice}`)
  // 上传后保留策略可能清理旧包，同步仓库和发布选择列表。
  void api<Artifact[]>('/api/artifacts').then(result => { if (user.value) artifacts.value = result }).catch(() => { /* 读取失败时保留当前展示，稍后可刷新仓库。 */ })
}
function createContainerUploaded(artifact: Artifact) {
  artifacts.value = [artifact, ...artifacts.value.filter(a => a.id !== artifact.id)]
  toast(`${artifact.name} 已上传并通过校验，已自动选中`)
  void api<Artifact[]>('/api/artifacts').then(result => { if (user.value) artifacts.value = result }).catch(() => { /* 读取失败时保留当前展示。 */ })
}
async function jarContainerCreated(task: Task) {
  createContainerOpen.value = false
  await reload()
  openTask(task.id)
  toast('已提交新增容器任务，完成后将自动刷新列表')
}
function editNote(site: Site) { noteSite.value = site; siteNote.value = site.note || ''; noteOpen.value = true }
async function saveNote() {
  await perform('保存备注', async () => {
    const site = noteSite.value!
    const result = await post<{ note: string }>(`/api/servers/${serverId.value}/site-notes`, { siteId: site.id, note: siteNote.value })
    site.note = result.note
    noteOpen.value = false
    toast('网站备注已保存')
  })
}
async function rollback(t: Task) { if (!(await desktopConfirm(`恢复「${t.targetName}」在此次发布之前的版本？只恢复应用文件和容器，不恢复数据库。${t.database?.backups?.length && !t.database.backupsDroppedAt ? '数据库变更需在任务详情中单独选择“恢复数据库”。' : ''}`))) return; await perform('提交恢复', async () => { const result = await post<Task>(`/api/tasks/${t.id}/rollback`); await reload(); openTask(result.id) }) }
// 数据库恢复只写回备份表数据并执行回滚脚本，不涉及应用文件；生产库在提示中单独标明。
async function restoreDatabase(t: Task) {
  const d = t.database
  if (!d) return
  const scope = [d.hasRollback ? '先执行回滚脚本' : '', d.backups?.length && !d.backupsDroppedAt ? `再用备份表覆盖 ${d.backups.map(b => b.table).join('、')} 的全部数据` : ''].filter(Boolean).join('，')
  if (!(await desktopConfirm(`${d.production ? '【生产数据库】' : ''}恢复「${d.connectionName}」${d.schema} 的数据库变更：${scope}。备份之后写入的新数据会被覆盖，表结构的回退仅依赖回滚脚本。确认继续？`))) return
  await perform('提交数据库恢复', async () => { await post(`/api/tasks/${t.id}/database/restore`, { confirmed: true }); await reload(); toast('数据库恢复已开始，进度见任务记录') })
}
async function dropDatabaseBackups(t: Task) {
  const d = t.database
  if (!d?.backups?.length) return
  if (!(await desktopConfirm(`删除「${d.connectionName}」中本任务创建的 ${d.backups.length} 张备份表？删除后不能再恢复数据库。`))) return
  await perform('删除备份表', async () => { await post(`/api/tasks/${t.id}/database/drop-backups`, { confirmed: true }); await reload(); toast('备份表已删除') })
}
async function inspect(t: Task) { await perform('核对远端', async () => { const result = await post<Record<string, string>>(`/api/tasks/${t.id}/inspect`); await reload(); toast(`远端阶段：${result.phase}${result.message ? '，' + result.message : ''}`) }) }
async function syncRemoteTask(t: Task) { await perform('同步远端结果', async () => { await post<Task>(`/api/tasks/${t.id}/sync-remote`, {}); await reload(); toast('已同步远端定时发布结果') }) }
function logContext() { return JSON.stringify([accountGeneration, user.value?.id, workspace.value, page.value, serverId.value, logContainer.value, logFile.value]) }
async function openLogs(c: Container) {
  disconnectLogs(); workspace.value = 'release'; logContainer.value = c.name; logFile.value = ''; page.value = 'logs'
  history.replaceState(null, '', `#logs/${encodeURIComponent(serverId.value)}/${encodeURIComponent(c.name)}`)
  const context = logContext()
  await loadLogFiles()
  if (context === logContext()) connectLogs()
}
async function loadLogFiles() {
  const context = logContext()
  try {
    const files = await api<string[]>(`/api/servers/${encodeURIComponent(serverId.value)}/log-files?container=${encodeURIComponent(logContainer.value)}`)
    if (context === logContext()) logFiles.value = files
  } catch (e) { if (context === logContext()) { logFiles.value = []; toast((e as Error).message, true) } }
}
function disconnectLogs() { logStream?.stop(); logStream = undefined; logConnected.value = false }
function clearLogs() { logStream?.clear(); logText.value = '' }
function connectLogs() {
  disconnectLogs()
  if (!user.value || !serverId.value || workspace.value !== 'release' || page.value !== 'logs') return
  logText.value = ''
  const context = logContext()
  const params = new URLSearchParams({ container: logContainer.value, file: logFile.value })
  const url = `/api/servers/${encodeURIComponent(serverId.value)}/logs?${params}`
  logStream = createLogStream({
    url: () => url,
    active: () => context === logContext(),
    append: text => { logText.value = limitLogText(logText.value + text) },
    connected: value => { logConnected.value = value },
    ended: () => toast('日志自动重连未恢复，请核对容器后手动重新连接', true),
  })
  logStream.start()
}
async function loadUsers() { const generation = accountGeneration; const result = await api<User[]>('/api/users'); if (generation === accountGeneration && admin.value) users.value = result }
function editUser(account?: User) {
  if (!admin.value || busy.value) return
  editingUserId.value = account?.id || ''
  Object.assign(userForm, { username: account?.username || '', name: account?.name || '', password: '', role: account?.role || 'viewer' })
  showUser.value = true
}
async function saveUser() {
  if (!admin.value) return
  await perform(editingUserId.value ? '保存账号' : '创建账号', async () => {
    const id = editingUserId.value
    const ownAccount = id === user.value?.id
    const passwordChanged = !!userForm.password
    if (id) await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify(userForm) })
    else await post('/api/users', userForm)
    showUser.value = false
    userForm.password = ''
    // 自己重置密码或调整角色后清空工作区，避免继续显示旧身份下的数据。
    if (ownAccount && (passwordChanged || userForm.role !== user.value?.role)) {
      clearAccount(); notifySessionChange(); toast('账号已更新，请重新登录'); return
    }
    if (ownAccount && user.value) user.value = { ...user.value, username: userForm.username, name: userForm.name }
    await loadUsers()
    toast(id ? '账号已更新' : '账号已创建')
  })
}
async function deleteUser(account: User) {
  if (!admin.value || busy.value || account.id === user.value?.id) return
  if (!(await desktopConfirm(`确定删除账号「${account.username}」？删除后该账号将无法登录，已有登录会话立即失效。`))) return
  await perform('删除账号', async () => {
    await api(`/api/users/${account.id}`, { method: 'DELETE' })
    await loadUsers()
    toast('账号已删除')
  })
}
function readHash() {
  // 文档路径包含文件名转义，保留原编码交由文档中心解码一次。
  if (/^#documents(?:\/|$)/.test(location.hash)) { navigate(location.hash.slice(1)); return }
  let h: string[]
  try { h = location.hash.slice(1).split('/').map(decodeURIComponent) } catch { showDenied(); return }
  // 兼容旧地址：#settings 定位到个人设置；#servers 定位到服务器工作区。
  if (!h[0]) { firstWorkspace(); return }
  if (h[0] === 'settings') { navigate(can('system.users.view') ? 'users' : 'profile'); return }
  if (h[0] === 'logs' && h.length === 3) {
    if (!can('container.view')) { showDenied(); return }
    workspace.value = 'release'; serverId.value = h[1]; logContainer.value = h[2]; page.value = 'logs'; void loadLogFiles().then(connectLogs); return
  }
  if (['database', 'terminal', 'profile', 'work'].includes(h[0]) || workspaceOfMenu(h[0])) { navigate(h.join('/')); return }
  showDenied()
}
// 权限变化或 403 后刷新能力与菜单；当前页面已无权访问时跳转第一个有权页面，并清除失去授权的缓存。
let authRefreshing = false
async function refreshAuthorization() {
  if (!user.value || authRefreshing) return
  authRefreshing = true
  const generation = accountGeneration
  try {
    await loadAuthorization()
    if (generation !== accountGeneration) return
    if (!can('server.view')) { servers.value = []; discovered.value = null; serverId.value = '' }
    if (!can('task.view')) tasks.value = []
    if (!can('artifact.view')) artifacts.value = []
    const visiblePage = workspace.value === 'projects' ? currentPage.value : page.value
    const stillAllowed = workspace.value === 'profile' || workspace.value === 'denied' || (workspace.value === 'database' ? can('database.view') : workspace.value === 'terminal' ? can('terminal.connect') : workspace.value === 'projects' && projectPath.value[0] === 'work' ? can('work.view') : menuAllowed(visiblePage) || visiblePage === 'logs')
    if (!stillAllowed) { closeDialogs(); toast('当前账号权限已变化，已返回可访问的页面', true); firstWorkspace() }
    await reload()
  } catch { /* 读取失败时保留当前状态，由会话检查继续处理。 */ }
  finally { authRefreshing = false }
}
let forbiddenTimer: ReturnType<typeof setTimeout> | undefined
function forbidden() { clearTimeout(forbiddenTimer); forbiddenTimer = setTimeout(() => void refreshAuthorization(), 300) }
// 轮询同时核对实际账号，防止共享 Cookie 被其他页面切换后仍显示旧管理员身份。
async function pollSession(signal: AbortSignal) {
  if (!user.value || polling) return
  polling = true
  void refreshAppVersion()
  const generation = accountGeneration
  try {
    const actual = await api<User>('/api/me', { signal })
    if (generation !== accountGeneration || !user.value) return
    if (actual.id !== user.value.id) {
      clearAccount(); toast('当前账号已改变，请重新登录', true); return
    }
    if (JSON.stringify(user.value) !== JSON.stringify(actual)) user.value = actual
    void syncDesktopLicense(false)
    if (actual.permissionVersion && actual.permissionVersion !== authz.data?.permissionVersion) await refreshAuthorization()
    const [taskOutcome, noticeOutcome] = await Promise.allSettled([can('task.view') ? readRecentTasks('/api/tasks?summary=1&limit=100', signal) : Promise.resolve([] as Task[]), readNotifications('/api/my-notifications', signal)])
    if (generation === accountGeneration && user.value) {
      if (taskOutcome.status === 'fulfilled') tasks.value = taskOutcome.value
      if (noticeOutcome.status === 'fulfilled') { myNotifications.value = noticeOutcome.value; notificationsReady.value = true }
      await Promise.allSettled([refreshTaskDetail(signal), taskHistory.refresh()])
    }
  } catch { /* 暂时断网保留当前展示；登录失效由统一处理器清空工作区。 */ }
  finally { polling = false }
}
// 桌面端只读取活动计数，不给远程网页开放退出、安装或文件访问权限。
watchEffect(() => {
  document.documentElement.dataset.opsdeckTasks = String(user.value ? tasks.value.filter(task => ['queued', 'running', 'restoring'].includes(task.status)).length : 0)
  document.documentElement.dataset.opsdeckBusy = String(!!user.value && !!busy.value)
  document.documentElement.dataset.opsdeckUnsaved = String(!!user.value && (!!releaseOpen.value || !!showServer.value || !!showUser.value || !!databaseWorkspaceRef.value?.hasUnsaved() || !!assistantRef.value?.hasUnsaved() || databaseReleaseUnsaved.value))
})
const workspaceTabsRef = ref<HTMLElement | null>(null)
const { style: mercuryStyle, sync: syncMercury } = useMercuryIndicator(workspaceTabsRef)
watch([workspace, () => authz.data?.workspaces?.length, () => !!user.value], () => { syncMercury() }, { immediate: true })

const commandPaletteOpen = ref(false)
const commandPaletteItems = computed<CommandPaletteItem[]>(() => {
  const list: CommandPaletteItem[] = []
  for (const ws of authz.data?.workspaces || []) {
    list.push({
      id: `ws:${ws.code}`,
      group: '工作区跳转',
      title: ws.label,
      subtitle: '切换主工作区',
      icon: ws.icon,
      run: () => switchWorkspace(ws.code as Workspace),
    })
  }
  const quickPages: Array<{ id: string; title: string; icon: string; perm?: string }> = [
    { id: 'overview', title: '发布概览', icon: 'activity', perm: 'task.view' },
    { id: 'sites', title: '前端网站发布', icon: 'globe', perm: 'site.view' },
    { id: 'containers', title: 'JAR 容器发布', icon: 'box', perm: 'container.view' },
    { id: 'history', title: '发布与执行记录', icon: 'history', perm: 'task.view' },
    { id: 'servers', title: '服务器管理', icon: 'server', perm: 'server.view' },
    { id: 'notifications', title: '推送通知配置', icon: 'bell', perm: 'notification.manage' },
    { id: 'ai', title: 'AI 与助手配置', icon: 'sparkles', perm: 'ai.manage' },
    { id: 'profile', title: '个人设置', icon: 'user' },
  ]
  for (const p of quickPages) {
    if (p.perm && !can(p.perm)) continue
    list.push({
      id: `page:${p.id}`,
      group: '页面导航',
      title: p.title,
      icon: p.icon,
      run: () => navigate(p.id),
    })
  }
  if (can('server.view')) {
    for (const s of servers.value) {
      list.push({
        id: `server:${s.id}`,
        group: '切换服务器',
        title: s.name,
        subtitle: `${s.username}@${s.host}:${s.port}`,
        keywords: `${s.host} ${s.production ? '生产 production' : '测试'}`,
        icon: 'server',
        badge: s.production ? '生产' : s.id === serverId.value ? '当前' : undefined,
        tone: s.production ? 'prod' : s.id === serverId.value ? 'ok' : 'default',
        run: () => { startServerSwitch(s) },
      })
    }
  }
  if (discovered.value && can('site.view')) {
    for (const site of discovered.value.sites.slice(0, 30)) {
      list.push({
        id: `site:${site.name}`,
        group: '当前服务器网站',
        title: site.note || site.name,
        subtitle: site.domains?.join(' · ') || site.realPath,
        keywords: `${site.name} ${site.realPath}`,
        icon: 'globe',
        run: () => {
          navigate('sites')
          query.value = site.name
        },
      })
    }
  }
  if (discovered.value && can('container.view')) {
    for (const c of discovered.value.containers.slice(0, 30)) {
      list.push({
        id: `container:${c.name}`,
        group: '当前服务器容器',
        title: c.name,
        subtitle: c.image || c.state,
        keywords: `${c.state} ${c.jarPath || ''}`,
        icon: 'box',
        badge: c.state?.toLowerCase() === 'running' ? '运行中' : c.state,
        tone: c.state?.toLowerCase() === 'running' ? 'ok' : 'warn',
        run: () => {
          navigate('containers')
          query.value = c.name
        },
      })
    }
  }
  list.push(
    {
      id: 'act:inbox',
      group: '快捷操作',
      title: '打开我的通知中心',
      subtitle: '查看未读发布、AI 与项目提醒',
      icon: 'bell',
      run: () => { window.dispatchEvent(new Event(DESKTOP_INBOX_OPEN_EVENT)) },
    },
    {
      id: 'act:assistant',
      group: '快捷操作',
      title: '唤起小柚 AI 助手',
      subtitle: '提问运维、日志或 SQL 问题',
      icon: 'sparkles',
      run: async () => { if (assistantRef.value) await assistantRef.value.openChat(); else toast('小柚助手正在准备，请稍后重试') },
    },
    {
      id: 'act:rediscover',
      group: '快捷操作',
      title: '重新发现当前服务器资源',
      subtitle: current.value ? current.value.name : '需先选择服务器',
      icon: 'refresh',
      run: () => { if (current.value && !discovering.value) void discover() },
    },
    {
      id: 'fx:demo-flight',
      group: '特效预览',
      title: '模拟试飞：2.5D 液态玻璃火箭 + 灵动发射岛',
      subtitle: '纯本地演示（含助推器分离、音爆环与任务栏进度条），不触碰服务器',
      keywords: 'rocket flight 火箭 发射 动画 特效 演示',
      icon: 'sparkles',
      badge: '演示',
      tone: 'ok',
      run: () => { launchDemoFlight() },
    },
    {
      id: 'fx:demo-notice',
      group: '特效预览',
      title: '预览：炫彩流光提醒通知（多条堆叠 + 倒计时）',
      subtitle: '同时弹出极光 / 成功 / 预警三张流光卡片，支持悬停暂停与关闭',
      keywords: 'toast notice 提醒 流光 通知 特效 演示',
      icon: 'bell',
      badge: '演示',
      run: () => {
        notify.aurora('云舵极光引擎已就绪', { eyebrow: '炫彩流光预览 · 幻彩', body: '支持鼠标悬停暂停倒计时、手动关闭与多条堆叠。', duration: 6000 })
        setTimeout(() => notify.success('演示任务发布成功', { eyebrow: '炫彩流光预览 · 成功', body: '已自动同步桌面托盘角标与边缘极光反馈。', duration: 6500 }), 220)
        setTimeout(() => notify.warning('注意：检测到生产环境配置变更', { eyebrow: '炫彩流光预览 · 预警', body: '生产环境危险操作需长按 1.2 秒充能确认。', duration: 7000 }), 440)
      },
    },
    {
      id: 'fx:demo-aura',
      group: '特效预览',
      title: '预览：屏幕边缘极光呼吸光带',
      subtitle: '在窗口最外圈扫过 0.9 秒炫彩极光呼吸边框',
      keywords: 'aura edge 极光 光带 边框 特效 演示',
      icon: 'sparkles',
      badge: '演示',
      run: () => { triggerEdgeAura('aurora') },
    },
  )
  return list
})

function handleGlobalKeydown(event: KeyboardEvent) {
  if (!user.value) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    const target = event.target as HTMLElement | null
    if (target?.closest('.xterm')) return
    event.preventDefault()
    commandPaletteOpen.value = !commandPaletteOpen.value
  }
}

const localAccelerateActive = ref(document.documentElement.dataset.opsdeckLocalAccelerate === 'true')
const localCredStatus = ref<Record<string, boolean>>({})
const localCredOpen = ref(false)
const localCredServerId = ref('')
const localCredMessage = ref('')
const localCredSaving = ref(false)
const localCredForm = reactive({ password: '', privateKey: '', passphrase: '' })
const localCredServer = computed(() => servers.value.find(s => s.id === localCredServerId.value) || current.value || null)

async function syncLocalServersIfActive(list: Server[]) {
  if (!localAccelerateActive.value || !list.length) return
  try {
    const res = await syncLocalServers(list.map(s => ({
      id: s.id,
      name: s.name,
      host: s.host,
      port: s.port,
      username: s.username,
      fingerprint: s.fingerprint,
      backupDir: s.backupDir,
      jarDir: s.jarDir,
      jarDirs: s.jarDirs,
      allowedSiteRoots: s.allowedSiteRoots,
      manualSites: s.manualSites,
      production: s.production,
      readOnly: s.readOnly,
      jarConcurrency: s.jarConcurrency,
    })))
    localCredStatus.value = res.credentials || {}
  } catch { /* 本机加速引擎尚未就绪时静默忽略，待用户下次操作时重试。 */ }
}

function openLocalCredModal(targetServerId?: string, message = '') {
  const id = targetServerId || serverId.value || servers.value[0]?.id || ''
  if (!id) return
  localCredServerId.value = id
  localCredMessage.value = message
  localCredForm.password = ''
  localCredForm.privateKey = ''
  localCredForm.passphrase = ''
  localCredOpen.value = true
}

function handleLocalCredentialsRequired(event: Event) {
  const detail = (event as CustomEvent<{ serverId?: string; message?: string }>).detail
  openLocalCredModal(detail?.serverId, detail?.message || '本机直连加速需先在本机保存一次该服务器的 SSH 凭据（仅存本机，不上传云端）')
}

function handleLocalAccelerateChanged(event: Event) {
  const detail = (event as CustomEvent<{ active?: boolean }>).detail
  localAccelerateActive.value = Boolean(detail?.active)
  if (localAccelerateActive.value && servers.value.length) {
    void syncLocalServersIfActive(servers.value)
  }
}

async function submitLocalCredentials(clear = false) {
  if (!localCredServerId.value || localCredSaving.value) return
  if (!clear && !localCredForm.password && !localCredForm.privateKey.trim()) {
    toast('请填写 SSH 密码或私钥内容', true)
    return
  }
  localCredSaving.value = true
  try {
    const res = await saveLocalServerCredentials(
      localCredServerId.value,
      clear
        ? { clear: true }
        : {
            password: localCredForm.password,
            privateKey: localCredForm.privateKey,
            passphrase: localCredForm.passphrase,
          }
    )
    localCredStatus.value = { ...localCredStatus.value, [res.serverId]: res.hasCredentials }
    localCredForm.password = ''
    localCredForm.privateKey = ''
    localCredForm.passphrase = ''
    localCredOpen.value = false
    if (clear) {
      toast('已清除该服务器的本机直连 SSH 凭据')
    } else {
      toast('本机直连 SSH 凭据已加密保存（仅存本机，不上传远程）')
      if (res.serverId === serverId.value && !discovered.value && !discovering.value) {
        void discover()
      }
    }
  } catch (e) {
    toast((e as Error).message || '保存本机凭据失败', true)
  } finally {
    localCredSaving.value = false
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('hashchange', readHash)
  void refreshAppVersion()
  window.addEventListener('autoship-session-expired', sessionExpired)
  window.addEventListener('autoship-forbidden', forbidden)
  window.addEventListener('autoship-local-credentials-required', handleLocalCredentialsRequired)
  window.addEventListener('opsdeck:local-accelerate-changed', handleLocalAccelerateChanged)
  window.addEventListener('storage', sessionChanged)
  try { user.value = await api<User>('/api/me'); await loadAuthorization(); void syncDesktopLicense(true); await reload(); readHash(); if (can('server.view')) void loadResources() } catch { if (user.value) clearAccount() } finally { if (!user.value) await restoreRememberedLogin(); ready.value = true }
})
onUnmounted(() => { window.removeEventListener('hashchange', readHash); window.removeEventListener('keydown', handleGlobalKeydown); stopTour(); window.removeEventListener('autoship-forbidden', forbidden); clearTimeout(forbiddenTimer); window.removeEventListener('autoship-session-expired', sessionExpired); window.removeEventListener('autoship-local-credentials-required', handleLocalCredentialsRequired); window.removeEventListener('opsdeck:local-accelerate-changed', handleLocalAccelerateChanged); window.removeEventListener('storage', sessionChanged); resetProductionSafety(); clearTimeout(noticeTimer); disconnectLogs() })
const serverPagination = usePagination(servers, () => JSON.stringify([user.value?.id, page.value]))
const sitePagination = usePagination(sites, () => JSON.stringify([user.value?.id, serverId.value, query.value, primarySitesOnly.value, page.value]))
const taskHistory = useTaskHistory(() => ({ account: user.value?.id || '', active: page.value === 'history' && can('task.view'), server: serverId.value, query: query.value }), toast)
const historyPagination = taskHistory.state
// 活动任务维持原有刷新时效，空闲与后台降低请求频率；返回页面立即校验账号。
useSerialPoll(pollSession, () => document.hidden ? 15000 : tasks.value.some(task => ['running', 'queued'].includes(task.status)) || taskOpen.value ? 3000 : 10000)
const userPagination = usePagination(users, () => JSON.stringify([user.value?.id, page.value]))
async function openDesktopPanel(action: string) {
  if (!ready.value) await new Promise<void>(resolve => { const stop = watch(ready, value => { if (value) { stop(); resolve() } }) })
  if (!user.value) { toast('请先登录，再打开' + (action === 'assistant' ? '小柚聊天' : '通知中心')); return }
  await nextTick()
  if (action === 'assistant') { if (assistantRef.value) await assistantRef.value.openChat(); else toast('小柚助手正在准备，请稍后重试') }
  else window.dispatchEvent(new Event('yunduo:inbox'))
}
defineExpose({ openDesktopPanel })
</script>

<template>
  <ReleaseFlight :viewing-task-id="taskOpen ? taskId : ''" @inspect="openTask" />
  <div v-if="!ready" class="boot">正在载入工作台…</div>
  <div v-else-if="!user && desktopProps.officialCloud" class="connection-state">
    <h1>暂时无法加载官方工作台</h1>
    <p>请检查网络后重试，或在浏览器中重新授权。</p>
    <button class="desktop-primary" @click="desktopEmit('reauthorize')">登录云舵官方云端</button>
  </div>
  <div v-else-if="!user" class="login-shell">
    <div class="login-stage">
      <div class="login-brand login-rise" style="--i:0">
        <span class="login-mark" aria-hidden="true"><Icon name="box" :size="18" /></span>
        <span class="login-brand-text"><strong>云舵</strong><small>云端部署管理</small></span>
      </div>
      <form class="login-card" :class="{ 'has-error': notice }" @submit.prevent="login">
        <div class="login-head login-rise" style="--i:1">
          <h1>欢迎回来</h1>
          <p>登录后管理发布、数据库与 SSH 终端</p>
        </div>
        <label class="login-field login-rise" style="--i:2" for="login-username">
          <span class="login-label">用户名</span>
          <span class="login-control"><Icon name="user" :size="16" /><input id="login-username" v-model="loginForm.username" autocomplete="username" placeholder="请输入用户名" required :disabled="!!busy" /></span>
        </label>
        <label class="login-field login-rise" style="--i:3" for="login-password">
          <span class="login-label">密码</span>
          <span class="login-control"><Icon name="lock" :size="16" /><input id="login-password" v-model="loginForm.password" :type="passwordVisible ? 'text' : 'password'" autocomplete="current-password" :placeholder="usingRemembered ? '已记住密码，可直接点击登录' : '请输入密码'" :required="!usingRemembered" :disabled="!!busy" /><button type="button" class="icon-button" :aria-pressed="passwordVisible" :aria-label="passwordVisible ? '隐藏密码' : '显示密码'" :title="passwordVisible ? '隐藏密码' : '显示密码'" @click="passwordVisible = !passwordVisible"><Icon :name="passwordVisible ? 'eye-off' : 'eye'" :size="16" /></button></span>
        </label>
        <div v-if="loginCaptchaProvider !== 'off' && !usingRemembered" class="login-field login-rise" style="--i:4">
          <span class="login-label">人机验证</span>
          <div class="login-captcha-row">
            <span class="login-control"><Icon name="shield" :size="16" /><input v-model="loginCaptchaCode" type="text" maxlength="6" autocomplete="off" placeholder="输入右侧字符" required :disabled="!!busy" /></span>
            <button type="button" class="login-captcha-img-btn" :title="loginCaptchaLoading ? '刷新中…' : '点击刷新验证码'" :disabled="loginCaptchaLoading" @click="refreshLoginCaptcha">
              <img v-if="loginCaptchaImage" :src="loginCaptchaImage" alt="图形验证码" />
              <span v-else>{{ loginCaptchaLoading ? '加载中…' : '刷新' }}</span>
            </button>
          </div>
        </div>
        <label class="checkbox login-remember login-rise" style="--i:4"><input v-model="rememberLogin" type="checkbox" :disabled="!!busy" @change="changeRememberLogin" /><span>记住账号密码 · 30 天，仅限个人设备</span></label>
        <div class="login-rise" style="--i:4"><LoginButton ref="loginButton" :loading="!!busy" /></div>
        <p v-if="notice" :key="notice" class="inline-error login-error" role="alert">{{ notice }}</p>
        <p class="login-note login-rise" style="--i:5">账号由管理员创建，忘记密码请联系管理员。</p>
      </form>
      <p class="login-footer login-rise" style="--i:6"><span class="login-status" aria-hidden="true"></span>已连接服务 · 云舵</p>
    </div>
  </div>
  <div v-else class="app-shell" :class="{ 'production-environment': workspace === 'release' && page !== 'database-releases' && current?.production, 'nav-collapsed': navCollapsed }" :inert="switchingServer" :aria-busy="switchingServer">
    <div class="workspace-bar">
      <strong class="workspace-brand"><span class="workspace-logo" aria-hidden="true"><Icon name="box" :size="15" /></span>云舵</strong>
      <nav ref="workspaceTabsRef" class="workspace-tabs mercury-tabs" aria-label="工作区切换">
        <span class="mercury-pill" :style="mercuryStyle" aria-hidden="true"></span>
        <button v-for="ws in authz.data?.workspaces || []" :key="ws.code" :aria-pressed="workspace === ws.code" :disabled="switchingServer || !!productionPrompt" @click="switchWorkspace(ws.code as Workspace)"><Icon :name="ws.icon" :size="16" /><span>{{ ws.label }}</span></button>
      </nav>
      <div class="workspace-actions">
        <button type="button" class="cmdp-trigger-btn" title="打开全局聚光灯命令面板 (Ctrl+K)" @click="commandPaletteOpen = true"><Icon name="search" :size="13" /><span>快捷搜索</span><kbd>Ctrl K</kbd></button>
        <button v-if="workspace === 'release' && hasTour(page)" class="secondary tour-trigger" type="button" :disabled="switchingServer || !!productionPrompt" @click="startTour(page, toast, user.id)">操作教程</button>
        <span v-if="busy" class="busy"><span class="spinner"></span>{{ busy }}</span>
        <span v-if="busy" class="busy"><span class="spinner"></span>{{ busy }}</span>
        <!-- 服务器选择器合并了原内容区顶部的服务器信息条：状态点、只读标识，生产服务器整体橙色描边；地址与发现时间放在提示里。 -->
        <div v-if="((workspace === 'release' && page !== 'database-releases') || workspace === 'terminal') && can('server.view')" class="server-picker" :class="{ production: current?.production }" :title="current ? `${current.name}\n${current.username}@${current.host}:${current.port}\n${current.readOnly ? '只读模式' : '允许发布'} · ${discoveryText}` : '尚未配置服务器'">
          <span class="server-picker-dot" :class="{ stale: !!current && (discoveryStale || !!discoveryError), idle: !current, 'live-pulse': !!current && !discoveryStale && !discoveryError }" aria-hidden="true"></span>
          <select class="environment-select" data-tour="environment" :value="serverId" aria-label="当前服务器" :disabled="!servers.length || !!busy || switchingServer || !!productionPrompt" @change="requestServerSwitch"><option value="" disabled hidden>选择服务器</option><option v-for="s in servers" :key="s.id" :value="s.id">{{ s.production ? '【生产】' : '' }}{{ s.name }}</option></select>
          <span v-if="current?.readOnly" class="server-picker-mode">只读</span>
        </div>
        <span v-if="workspace === 'release' && page !== 'database-releases' && current && (discovering || discoveryStale || !discovered)" class="discovery-status" role="status">{{ discoveryText }}</span>
        <button data-tour="rediscover" type="button" v-show="workspace === 'release' && page !== 'database-releases'" class="bar-icon rediscover-trigger" :class="{ 'is-refreshing': discovering }" :disabled="!current || !!busy || discovering" :title="discovering ? '正在重新发现资源' : `重新发现资源（${discoveryText}）`" :aria-label="discovering ? '正在重新发现资源' : '重新发现资源'" @click="discover"><Icon name="refresh" :size="17" /></button>
        <ReleaseInbox :key="user.id" :user="user" :items="myNotifications" :loaded="notificationsReady" :assistant-open="assistantOpen" @changed="myNotifications = $event" @open-task="openTask" @open-ai="openAIRecord" @open-work="id => navigate(`work/${id}`)" @open-project="id => navigate(`projects/${id}`)" @notify="toast" />
        <div ref="accountMenu" class="account-menu">
          <button type="button" class="account-trigger" aria-haspopup="menu" :aria-expanded="accountMenuOpen" :title="(user.name || user.username) + ' · ' + roleName()" @click="accountMenuOpen = !accountMenuOpen"><PlanAvatar :avatar="user.avatar" :name="user.name || user.username" :plan="user.plan" :size="24" /><span class="account-name">{{ user.name || user.username }}</span><Icon name="chevron-down" :size="14" /></button>
          <div v-if="accountMenuOpen" class="account-dropdown" role="menu">
            <div class="account-info"><strong>{{ user.name || user.username }}</strong><small>{{ user.username }} · {{ roleName() }}</small></div>
            <button type="button" role="menuitem" @click="accountMenuOpen = false; navigate('profile')"><Icon name="user" :size="15" />个人设置</button>
            <button v-if="user?.cloudMode" type="button" role="menuitem" @click="accountMenuOpen = false; accountConsoleOpen = true"><Icon name="sparkles" :size="15" />个人控制台</button>
            <button v-if="user?.cloudMode && (user?.isSuper || authz.data?.super)" type="button" role="menuitem" @click="accountMenuOpen = false; commercialAdminOpen = true"><Icon name="settings" :size="15" />商业后台</button>
            <!-- 2026-11-12：性能模式按设备保存；桌面端统一控制时只读。 -->
            <button v-if="!performanceManaged" type="button" role="menuitemcheckbox" class="account-performance" :aria-checked="performanceMode" title="关闭动画与 3D 特效，降低 CPU / 显卡占用" @click="setPerformanceMode(!performanceMode)"><Icon name="cpu" :size="15" />性能模式<span class="account-switch" :class="{ on: performanceMode }" aria-hidden="true"></span></button>
            <button type="button" role="menuitemcheckbox" class="account-performance" :aria-checked="companionEnabled" @click="companionEnabled = !companionEnabled"><Icon name="bell" :size="15" />小柚任务提示<span class="account-switch" :class="{ on: companionEnabled }" aria-hidden="true"></span></button>
            <button type="button" role="menuitemcheckbox" class="account-performance" :aria-checked="desktopAssistant ? desktopPetEnabled : showAssistant" :disabled="assistantSaving || !assistantPreferencesReady" @click="toggleAssistant"><Icon name="sparkles" :size="15" />{{ desktopAssistant ? '小柚桌面桌宠' : '小柚悬浮助手' }}<span class="account-switch" :class="{ on: desktopAssistant ? desktopPetEnabled : showAssistant }" aria-hidden="true"></span></button>
            <button v-if="desktopAssistant && !desktopPetEnabled" type="button" role="menuitemcheckbox" class="account-performance" :aria-checked="showAssistant" :disabled="assistantSaving || !assistantPreferencesReady" @click="saveAssistantVisibility(!showAssistant)"><Icon name="sparkles" :size="15" />小柚仅在页面显示<span class="account-switch" :class="{ on: showAssistant }" aria-hidden="true"></span></button>
            <button v-if="!user?.localMode" type="button" role="menuitem" class="danger" @click="accountMenuOpen = false; logout()"><Icon name="logout" :size="15" />退出登录</button>
            <p v-else class="account-version">本机直连 · 免密管理员</p>
            <p class="account-version" :title="versionDetail">云舵 · 作者：Lethe</p>
          </div>
        </div>
      </div>
    </div>
    <aside v-show="hasSidebar" class="sidebar" :class="{ collapsed: navCollapsed }">
      <nav data-tour="navigation" aria-label="工作区导航">
        <div v-for="group in sidebarGroups" :key="group.label" class="nav-group">
          <p class="nav-group-label">{{ group.label }}</p>
          <button v-for="item in group.items" :key="item.id" :data-tour="item.id === 'overview' ? 'overview-menu' : undefined" :aria-label="item.label" :title="item.label" :class="{ active: currentPage === item.id }" :aria-current="currentPage === item.id ? 'page' : undefined" @click="navigate(item.id)"><Icon :name="item.icon" :size="16" /><span>{{ item.label }}</span><span v-if="item.id === 'history' && activeTasks.length" class="nav-count">{{ activeTasks.length }}</span></button>
        </div>
      </nav>
      <button type="button" class="nav-collapse" :aria-label="navCollapsed ? '展开侧栏' : '收起侧栏'" :title="navCollapsed ? '展开侧栏' : '收起侧栏'" @click="navCollapsed = !navCollapsed"><Icon name="panel-left" :size="16" /><span>收起侧栏</span></button>
    </aside>
    <main class="main" :class="{ 'tools-main': !hasSidebar, 'terminal-main': workspace === 'terminal' }">
      <!-- 生产环境保持持续可见的细条提示；二次确认弹窗不受影响。 -->
      <div v-if="workspace === 'release' && page !== 'database-releases' && current?.production" class="production-banner" role="note"><Icon name="shield" :size="14" /><strong>生产环境 · {{ current.name }}</strong><span>{{ reducedProductionServer === serverId ? '已减少重复提醒；恢复、删除、清理及权限修改仍需确认。' : '发布、脚本执行与远程修改将额外确认。' }}</span><label class="ui-switch-label production-banner-toggle" title="仅本次页面会话、当前服务器生效。恢复、删除、清理和权限修改仍需确认。"><input type="checkbox" role="switch" class="ui-switch ui-switch-sm ui-switch-warn" :checked="reducedProductionServer === serverId" :disabled="!!busy || !!productionPrompt" @change="reducedProductionServer = ($event.target as HTMLInputElement).checked ? serverId : ''" /><span>减少二次确认</span></label></div>
      <div class="opsdeck-body" :class="{ 'with-terminal': terminalVisible && canTerminal, 'full-terminal': workspace === 'terminal' }">
      <div v-show="workspace !== 'terminal'" class="primary-pane">
      <div v-show="workspace === 'release' || workspace === 'servers'" class="content">
        <div v-if="discoveryError && page !== 'database-releases'" class="warning"><strong>自动更新资源失败</strong><p>{{ discoveryError }}。{{ discovered ? '已保留上次成功结果，仅供查看；重新发现成功后可发布。' : '请检查服务器连接配置后重新发现。' }}</p></div>
        <div v-if="envBannerVisible" class="env-recommend-banner" role="status">
          <Icon name="cpu" :size="16" />
          <div class="env-recommend-banner-text">
            <strong>检测到待完善运行环境：{{ envIssues.join('、') }}</strong>
            <span class="muted">已根据探测结果匹配安装或修复建议<template v-if="envMirrorHint">（{{ envMirrorHint }}）</template>。</span>
          </div>
          <button type="button" class="secondary env-recommend-btn" @click="envSetupOpen = true">查看与推荐安装</button>
        </div>

        <template v-if="page === 'overview'">
          <ReleaseOverview :account="user.id" :server="current" :server-count="servers.length" :tasks="tasks" :discovery="discovered" :stale="discoveryStale || !!discoveryError" :discovering="discovering" :admin="admin" :can-view-tasks="can('task.view')" @navigate="navigate" @task="openTask" @add-server="editServer()" />
        </template>

        <template v-else-if="page === 'servers'"><div class="section-heading"><div><h2>服务器</h2></div><button v-if="admin" class="primary" @click="editServer()"><Icon name="plus" :size="16" />添加服务器</button></div><div v-if="!servers.length" class="panel empty tall"><Icon name="server" :size="24" /><h3>还没有服务器</h3><p>支持 SSH 密码或私钥认证，默认以只读模式接入。</p><button v-if="admin" class="primary" @click="editServer()">添加服务器</button><p v-if="!admin" class="muted" role="status">当前账号没有新增服务器权限，请联系管理员添加。</p></div><div v-else class="panel table-wrap"><table><thead><tr><th>名称</th><th>SSH 地址</th><th>模式</th><th>备份目录</th><th>JAR 目录</th><th class="actions-col">操作</th></tr></thead><tbody><tr v-for="s in serverPagination.items" :key="s.id"><td><strong>{{ s.name }}</strong> <span v-if="s.production" class="badge production-badge">生产</span></td><td><code>{{ s.username }}@{{ s.host }}:{{ s.port }}</code></td><td><span :class="['badge', s.readOnly ? 'neutral' : 'green']">{{ s.readOnly ? '只读' : '可发布' }}</span></td><td>{{ s.backupDir || '自动选择' }}</td><td><code v-for="dir in serverJarDirs(s)" :key="dir" class="cell-line">{{ dir }}</code></td><td class="actions-col"><div class="row-actions"><button class="text-button" :disabled="!!busy" @click="testServerConnection(s)"><span v-if="testingServerId === s.id" class="spinner"></span>{{ testingServerId === s.id ? '测试中…' : '测试连接' }}</button><button v-if="admin" class="text-button" :disabled="!!busy" @click="editServer(s)">编辑</button></div></td></tr></tbody></table></div><Pagination v-model:page="serverPagination.page" v-model:page-size="serverPagination.pageSize" :total="serverPagination.total" label="服务器" /></template>

        <template v-else-if="page === 'sites'"><div class="section-heading"><div><h2>网站管理</h2><p>主目录保存实际内容，软链接网站共用同一份文件。<span v-if="discovered?.environment" class="env-badge-group"><span v-for="b in envBadges(discovered.environment)" :key="b.label" :class="['badge', b.cls]">{{ b.label }}</span></span></p></div><div class="site-filters"><label class="ui-switch-label"><input v-model="primarySitesOnly" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>只看主目录</span></label><input v-model="query" class="search" placeholder="搜索备注、网站、域名或目录" aria-label="搜索网站" /></div></div><div v-if="!discovered" class="panel empty tall"><Icon name="globe" :size="24" /><h3>{{ discovering ? '正在发现服务器资源' : '尚无可用资源结果' }}</h3><p>选择服务器后自动读取网站配置，也可手动重新发现。</p><button class="primary" :disabled="!current || !!busy || discovering" @click="discover">发现资源</button></div><template v-else><div v-for="warning in discovered.warnings" :key="warning" class="warning">{{ warning }}</div><div class="panel table-wrap"><table><thead><tr><th>网站 / 域名</th><th>目录类型</th><th>真实目录与影响范围</th><th>操作</th></tr></thead><tbody><tr v-for="s in sitePagination.items" :key="s.id"><td><strong>{{ s.note || s.name }}</strong><small v-if="s.note">网站标识：{{ s.name }}</small><small v-for="domain in s.domains" :key="domain">{{ domain }}</small><button v-if="canWrite" class="text-button site-note-button" :disabled="!!busy" @click="editNote(s)">{{ s.note ? "编辑备注" : "添加备注" }}</button></td><td><span :class="['badge', !s.valid ? 'failed' : s.link ? 'purple' : 'green']"><Icon :name="s.link ? 'link' : 'folder'" :size="13" />{{ !s.valid ? '目录异常' : s.link ? '软链接' : '主目录' }}</span><small v-if="s.link">来源：{{ s.primary }}</small></td><td><code>{{ s.realPath }}</code><small v-if="s.link">{{ s.path }} → {{ s.linkTarget || s.realPath }}</small><small :class="{ 'shared-note': s.shared.length > 1 }">{{ s.shared.length > 1 ? '共用网站：' + s.shared.join('、') : '独立内容目录' }}</small><small v-if="s.problem" class="inline-error">{{ s.problem }}</small></td><td><button v-if="canWrite" class="secondary" :disabled="!s.valid || current?.readOnly || !!busy || discovering || discoveryStale" @click="openRelease('site', s)"><Icon name="upload" :size="16" />发布 ZIP</button><span v-else class="muted">只读账号</span></td></tr><tr v-if="!sites.length"><td colspan="4" class="table-empty">未发现匹配的网站。</td></tr></tbody></table></div><Pagination v-model:page="sitePagination.page" v-model:page-size="sitePagination.pageSize" :total="sitePagination.total" label="网站" /><section class="panel backup-panel"><Icon name="shield" /><div><h3>备份目录</h3><p v-if="discovered.backups.length"><code>{{ current?.backupDir || discovered.backups[0].path }}</code><span class="badge green">{{ current?.backupDir ? '指定目录' : '自动推荐' }}</span><small>推荐位置剩余 {{ bytes(discovered.backups[0].free) }}；发布前还会检查目标目录和构建所需空间。</small></p><p v-else class="inline-error">未找到可用备份位置，请编辑服务器配置。</p></div></section></template></template>

        <DatabaseReleases v-else-if="page === 'database-releases'" :key="user.id + ':' + authz.data?.permissionVersion" :active="workspace === 'release'" :user-id="user.id" :super-user="!!authz.data?.super" :can-write="can('database.write')" @unsaved="databaseReleaseUnsaved = $event" />
        <ArchitectureSandbox v-else-if="page === 'architecture'" :key="user.id" :servers="servers" :current-id="serverId" :discovery="discovered" :admin="can('database.view')" :discovering="discovering" :stale="discoveryStale" @refresh="discover" @navigate="navigate" @database="switchWorkspace('database')" />
        <template v-else-if="page === 'terminal'"><div v-if="!current || !canWrite" class="panel empty">请选择服务器；只读账号不能访问交互终端。</div></template>
        <template v-else-if="page === 'scripts'"><ScriptManager v-if="current && can('script.view')" :key="serverId" :server="current" :can-write="can('script.save')" @task="id => { openTask(id); void reload() }" /><div v-else class="panel empty">请选择服务器；脚本管理需要操作权限。</div></template>
        <template v-else-if="page === 'containers'">
          <div class="container-tabs" role="tablist" aria-label="容器功能" @keydown="containerTabKeydown">
            <button id="containers-tab" type="button" role="tab" aria-controls="containers-panel" :aria-selected="containerTab === 'containers'" :tabindex="containerTab === 'containers' ? 0 : -1" @click="containerTab = 'containers'">容器</button>
            <button id="images-tab" type="button" role="tab" aria-controls="images-panel" :aria-selected="containerTab === 'images'" :tabindex="containerTab === 'images' ? 0 : -1" @click="containerTab = 'images'">本地镜像</button>
            <button id="cleanup-tab" type="button" role="tab" aria-controls="cleanup-panel" :aria-selected="containerTab === 'cleanup'" :tabindex="containerTab === 'cleanup' ? 0 : -1" @click="containerTab = 'cleanup'">资源清理</button>
            <button v-if="canWrite" id="jar-batch-tab" type="button" role="tab" aria-controls="jar-batch-panel" :aria-selected="containerTab === 'batch'" :tabindex="containerTab === 'batch' ? 0 : -1" @click="containerTab = 'batch'">批量发布 JAR</button>
          </div>
          <section id="containers-panel" v-show="containerTab === 'containers'" role="tabpanel" aria-labelledby="containers-tab" tabindex="0"><ContainerBrowser :key="JSON.stringify([user.id, authz.data?.permissionVersion, current])" :server-id="serverId" :active="containerTab === 'containers' && !!discovered" :discovery="discovered" :discovering="discovering" :busy="!!busy" :can-write="canWrite" :can-create="can('container.release')" :can-repair="can('container.release')" :read-only="!!current?.readOnly" :stale="discoveryStale" :task-active="activeTasks.some(t => t.serverId === serverId)" @create="createContainerOpen = true" @control="controlContainer" @repair="repairContainerBuild" @discover="discover" @logs="openLogs" @release="c => openRelease('jar', undefined, c)" /></section>
          <section id="images-panel" v-show="containerTab === 'images'" role="tabpanel" aria-labelledby="images-tab" tabindex="0"><ContainerBrowser mode="images" :key="JSON.stringify([user.id, authz.data?.permissionVersion, current])" :server-id="serverId" :active="false" :discovery="discovered" :discovering="discovering" :busy="!!busy" :can-write="canWrite" :can-repair="can('container.release')" :read-only="!!current?.readOnly" :stale="discoveryStale" :task-active="activeTasks.some(t => t.serverId === serverId)" @control="controlContainer" @repair="repairContainerBuild" @discover="discover" @logs="openLogs" @release="c => openRelease('jar', undefined, c)" /></section>
          <section id="cleanup-panel" v-show="containerTab === 'cleanup'" role="tabpanel" aria-labelledby="cleanup-tab" tabindex="0"><DockerCleanup :key="JSON.stringify([user.id, authz.data?.permissionVersion, current])" :server-id="serverId" :server-name="current?.name || ''" :active="containerTab === 'cleanup'" :read-only="current?.readOnly ?? true" :can-clean="can('container.cleanup')" :task-active="activeTasks.some(t => t.serverId === serverId)" @task="id => { openTask(id); void reload() }" /></section>
          <section id="jar-batch-panel" v-show="containerTab === 'batch' && canWrite" role="tabpanel" aria-labelledby="jar-batch-tab" tabindex="0">
            <JarBatch v-if="current && canWrite" :key="serverId" :server="current" :discovery="discovered" :containers="discovered?.containers || []" :can-write="can('container.release')" :admin="can('container.mounts.manage')" :stale="discoveryStale || discovering || !discovered" @task="id => { openTask(id); void reload() }" />
            <div v-else class="panel empty tall"><Icon name="server" :size="24" /><h3>请先选择服务器</h3><p>选择服务器并发现资源后，即可批量发布 JAR。</p></div>
          </section>
        </template>

        <ArtifactManager v-else-if="page === 'artifacts'" :artifacts="artifacts" :admin="can('artifact.delete')" :can-write="can('artifact.upload')" :busy="!!busy" @changed="reload" @uploaded="uploaded" @busy="value => busy = value ? '安装包操作中' : ''" />

        <BackupManager v-else-if="page === 'backups'" :server-id="serverId" :read-only="current?.readOnly ?? true" :admin="can('backup.delete')" :task-active="activeTasks.some(t => t.serverId === serverId)" @changed="reload" @inspect="openTask" @busy="value => busy = value ? '备份管理' : ''" />
        <template v-else-if="page === 'history'"><div class="section-heading"><div><h2>发布记录</h2></div><input v-model="query" class="search" placeholder="搜索目标、服务器或操作人" /></div><div class="panel table-wrap"><table><thead><tr><th>发布目标</th><th>服务器</th><th>状态</th><th>操作人 / 时间</th><th>耗时</th><th>操作</th></tr></thead><tbody><tr v-for="t in historyPagination.items" :key="t.id"><td><strong>{{ t.targetName }}</strong><small>{{ taskKind(t) }}</small></td><td>{{ t.serverName }}</td><td><span :class="['badge', t.status]" :title="taskStatusHint(t)">{{ statusName(t.status) }}</span><span v-if="t.releasePlan?.remoteScheduled" class="badge neutral">远端离线定时（{{ t.releasePlan.remoteScheduler || '自动' }}）</span><span v-if="t.database?.needsReview" class="badge failed">数据库待核对</span><span v-else-if="t.database && ['failed', 'partial'].includes(t.database.status)" class="badge failed" :title="t.database.error || ''">数据库{{ t.database.status === 'partial' ? '部分生效' : '失败' }}</span><button v-if="['failed', 'interrupted', 'rolled_back'].includes(t.status)" type="button" class="ai-insight-button" title="询问小柚 · 分析发布故障" aria-label="询问 AI，分析发布故障" @click="openAIQuestion(t.id)"><Icon name="sparkles" :size="16" /></button></td><td>{{ t.actorName || t.actor }}<small>{{ time(t.created) }}</small><small v-if="t.scheduledFor">计划：{{ time(t.scheduledFor) }}</small></td><td class="task-duration">{{ taskDuration(t, taskNow) }}<small v-if="['site', 'jar'].includes(t.kind)">等待 {{ taskWaitingDuration(t, taskNow) }} · 执行 {{ taskExecutionDuration(t, taskNow) }}</small><small v-else-if="['running', 'queued'].includes(t.status)">已持续</small></td><td><button class="text-button" @click="openTask(t.id)">查看详情</button><button v-if="t.releasePlan?.remoteScheduled && ['scheduled', 'running'].includes(t.status) && t.scheduledFor && Date.parse(t.scheduledFor) <= taskNow" class="text-button" :disabled="!!busy" @click="syncRemoteTask(t)">同步远端结果</button></td></tr><tr v-if="!historyPagination.items.length"><td colspan="6" class="table-empty">{{ historyPagination.loading ? '正在读取发布记录…' : '没有匹配的发布记录。' }}</td></tr></tbody></table></div><Pagination v-model:page="historyPagination.page" v-model:page-size="historyPagination.pageSize" :total="historyPagination.total" label="发布记录" /></template>

        <template v-else-if="page === 'logs'"><div class="section-heading"><div><h2>{{ logContainer }} <span :class="['badge', logConnected ? 'green' : 'neutral']">{{ logConnected ? '实时连接' : '未连接' }}</span></h2><p>此页面地址可收藏，重新打开后读取当前容器日志。</p></div><button class="secondary" @click="navigate('containers')">返回容器</button></div><div class="log-toolbar"><select v-model="logFile" aria-label="日志来源" @change="connectLogs"><option value="">容器控制台</option><option v-for="file in logFiles" :key="file" :value="file">{{ file }}</option></select><button class="secondary" @click="connectLogs"><Icon name="refresh" :size="16" />重新连接</button><button class="secondary" @click="disconnectLogs">暂停</button><button class="text-button" @click="clearLogs">清空显示</button><label class="ui-switch-label log-color-toggle"><input v-model="coloredLogs" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>彩色日志</span></label></div><ColorLog :text="logText" :connected="logConnected" :colored="coloredLogs" /></template>

      </div>
      <div v-if="workspace === 'projects'" class="content"><ProjectWorkspace :key="user.id" :path="projectPath" :user-id="user.id" @route="hash => navigate(hash)" @notify="toast" /></div>
      <div v-if="workspace === 'system'" class="content">
        <template v-if="page === 'users'"><UserManager :key="user.id" :current-user-id="user.id" @notify="toast" @self-changed="clearAccount(); notifySessionChange(); toast('账号已更新，请重新登录')" /></template>
        <RoleManager v-else-if="page === 'roles'" :key="user.id" @notify="toast" @changed="refreshAuthorization" />
        <ReportingRelations v-else-if="page === 'relations'" :key="user.id" @notify="toast" />
        <AuditLog v-else-if="page === 'audit'" :key="user.id" />
        <template v-else-if="page === 'notifications'"><div class="notif-page-tabs" role="tablist" aria-label="通知配置分区"><button type="button" role="tab" :aria-selected="notificationTab === 'channels'" :class="{ active: notificationTab === 'channels' }" @click="notificationTab = 'channels'">推送通知渠道</button><button type="button" role="tab" :aria-selected="notificationTab === 'deliveries'" :class="{ active: notificationTab === 'deliveries' }" @click="notificationTab = 'deliveries'">个人订阅授权与发送记录</button></div><NotificationManager v-if="notificationTab === 'channels'" :admin="can('notification.manage')" /><NotificationDeliveries v-else :key="user.id" @notify="toast" /></template>
        <template v-else-if="page === 'ai'"><AIConfig :memory-request="memoryRequest" :admin="can('ai.manage')" :assistant-saving="assistantSaving" :assistant-appearance="assistantAppearance" :assistant-settings="assistantSettings" @assistant-settings="saveAssistantSettings" @assistant-appearance="saveAssistantAppearance" @records-changed="reloadAINotifications(); assistantRef?.syncHistory()" @open-record="openAIRecord" /></template>
      </div>
      <div v-if="workspace === 'profile'" class="content"><ProfileSettings :key="user.id" @notify="toast" @password-changed="clearAccount(); notifySessionChange(); toast('密码已修改，请重新登录')" /></div>
      <div v-if="workspace === 'denied'" class="content"><div class="panel empty tall pj-denied"><Icon name="shield" :size="24" /><h3>{{ authz.data?.workspaces.length ? '无权访问该页面' : '当前账号尚未获得任何业务授权' }}</h3><p>{{ authz.data?.workspaces.length ? '目标不存在或您没有访问权限。' : '可以通过右上角头像进入个人设置；如需使用业务功能，请联系管理员分配角色。' }}</p><button v-if="authz.data?.workspaces.length" class="primary" @click="firstWorkspace">返回可访问的页面</button></div></div>
      <DatabaseWorkspace v-if="databaseVisited" v-show="workspace === 'database'" ref="databaseWorkspaceRef" :key="user.id" :active="workspace === 'database'" :admin="can('database.view')" @ask-sql="askDatabaseAI" @notify="toast" />
      </div>
      <section v-if="canTerminal && terminalVisited" v-show="terminalVisible" class="terminal-dock" aria-label="共享 SSH 终端">
        <p v-if="!current" class="muted terminal-empty">尚未配置服务器，请前往发布运维中的服务器页面添加连接。</p>
        <p v-else-if="current.readOnly" class="warning">当前 SSH 服务器处于只读模式，禁止建立命令终端。切换到允许操作的服务器后可新建会话。</p>
        <SshWorkspace :account-id="user.id" ref="terminalWorkspaceRef" :key="user.id" @ask-ai="askTerminalAI" :server="current" :servers="servers" :active="terminalVisible" :can-write="canTerminal" />
      </section>
      <section v-if="workspace === 'terminal' && !canTerminal" class="content"><div class="panel empty"><h2>当前账号不能使用 SSH 命令终端</h2><p>只读账号可在发布运维中查看资源和日志。</p></div></section>
      </div>
    </main>
  </div>


  <ServerSwitch :open="serverSwitchOpen" :server="switchDestination" :from="current" @covered="applyServerSwitch" @finished="switchingServer = false; switchDestination = null" />
  <SpringModal :open="!!productionPrompt" :priority="true" @close="answerProductionPrompt(false)"><div v-if="productionDialog" class="modal production-confirmation"><div class="modal-heading"><h2>确认操作生产环境</h2><button class="icon-button" aria-label="取消生产环境操作" @click="answerProductionPrompt(false)"><Icon name="close" /></button></div><div class="production-confirm-target"><Icon name="shield" :size="24" /><div><strong>{{ productionDialog.server.name }}</strong><code>{{ productionDialog.server.host }}:{{ productionDialog.server.port }}</code></div><span class="badge production-badge">生产环境</span></div><dl class="production-operation"><dt>本次操作</dt><dd>{{ productionDialog.title }}</dd><dt>目标与说明</dt><dd>{{ productionDialog.target || '请核对当前操作的目标与影响范围' }}</dd></dl><p class="warning">此次操作可能影响线上服务或数据，请确认目标服务器及操作内容正确。</p><label class="checkbox"><input v-model="productionAcknowledged" type="checkbox" /><span>我已核对这是生产环境，确认继续上述操作</span></label><p v-if="productionDialog.alwaysConfirm" class="muted">此类操作始终保留生产环境确认，不受“减少二次确认”影响。</p><div class="modal-footer"><button class="secondary" @click="answerProductionPrompt(false)">取消操作</button><HoldConfirmButton :disabled="!productionAcknowledged" label="长按确认继续" holding-label="持续按住充能中…" @confirmed="answerProductionPrompt(true)" /></div></div></SpringModal>
  <SpringModal :open="showServer" :locked="!!busy" @close="showServer = false"><form class="modal large" @submit.prevent="saveServer"><div class="modal-heading"><h2>{{ serverForm.id ? '编辑服务器' : '添加服务器' }}</h2><button type="button" class="icon-button" aria-label="关闭" @click="showServer = false"><Icon name="close" /></button></div><div class="form-grid"><p class="form-group-title span-2">连接</p><label>服务器名称<input v-model="serverForm.name" placeholder="例如：公司测试环境" required /></label><label>SSH 地址<input v-model="serverForm.host" placeholder="IP 或主机名" required /></label><label>SSH 端口<input v-model.number="serverForm.port" type="number" min="1" max="65535" required /></label><label>SSH 用户名<input v-model="serverForm.username" autocomplete="off" required /></label><p class="form-group-title span-2">认证</p><label class="span-2">SSH 密码<input v-model="serverForm.password" type="password" autocomplete="new-password" :placeholder="serverForm.id ? '留空保留原凭据；填入新凭据会替换原认证方式' : '密码和私钥至少填写一种'" /></label><details class="span-2"><summary>使用私钥认证</summary><label>私钥内容<textarea v-model="serverForm.privateKey" rows="4" placeholder="粘贴 OpenSSH / PEM 私钥" /></label><label>私钥口令<input v-model="serverForm.passphrase" type="password" autocomplete="new-password" /></label></details><label class="span-2">主机指纹<div class="input-action"><input v-model="serverForm.fingerprint" placeholder="先检测并核对 SSH 主机身份" required /><button type="button" class="secondary" :disabled="!!busy" @click="probe">检测身份</button></div></label><div v-if="detectedFingerprint" class="fingerprint span-2"><code>{{ detectedFingerprint }}</code><p>请与服务器管理员提供的指纹核对后使用。</p><button type="button" class="text-button" @click="serverForm.fingerprint = detectedFingerprint">使用此指纹</button></div><p class="form-group-title span-2">目录与发布并发</p><label class="span-2">JAR 目录<textarea v-model="serverForm.jarDirsText" rows="3" placeholder="每行填写一个项目目录，例如：&#10;/ldmc/project-a&#10;/ldmc/project-b" required /><small>每行一个绝对路径；按容器名匹配目录内的 JAR，同名文件冲突时需绑定完整路径。</small></label><label>备份目录<input v-model="serverForm.backupDir" placeholder="留空自动选择持久目录" /></label><label>并发模式<select v-model.number="serverForm.jarConcurrency"><option :value="0">自动推荐（按 CPU 与可用内存）</option><option v-for="n in 16" :key="n" :value="n">手动：{{ n }} 个服务</option></select></label><div class="span-2"><p v-if="serverResourcePreview?.resources" class="muted">检测到 {{ serverResourcePreview.resources.cpuCores }} 核 / {{ (serverResourcePreview.resources.memoryTotal / 1024 ** 3).toFixed(1) }} GB 内存，可用 {{ (serverResourcePreview.resources.memoryAvailable / 1024 ** 3).toFixed(1) }} GB；推荐并发 {{ serverResourcePreview.recommendedJarConcurrency || 1 }}。采样时间：{{ time(serverResourcePreview.at) }}</p><p class="muted">自动按每 2 核一个名额、每项 3GB 启动余量并额外保留 2GB 估算，最多 8 项；资源未知时为 1。发布前重新检测；手动设置适用于所有批次和单项 JAR 发布。</p><button v-if="serverForm.id" type="button" class="secondary" :disabled="!!busy" @click="detectServerResources">检测资源与推荐并发</button><small v-else>保存连接后可检测推荐值。</small></div><p class="form-group-title span-2">安全</p><label class="ui-switch-row span-2 production-option"><span><strong>生产环境</strong><small>开启后全站醒目标识，发布、恢复、脚本及远程修改会额外确认。</small></span><input v-model="serverForm.production" type="checkbox" role="switch" class="ui-switch ui-switch-warn" /></label><label class="ui-switch-row span-2 readonly-option"><span><strong>只读模式</strong><small>允许发现和查看日志，禁止发布与恢复。</small></span><input v-model="serverForm.readOnly" type="checkbox" role="switch" class="ui-switch" /></label></div><div class="modal-footer"><button type="button" class="secondary" @click="showServer = false">取消</button><button class="primary" :disabled="!!busy">保存服务器</button></div></form></SpringModal>
  <SpringModal :open="releaseOpen" :locked="!!busy" @close="releaseOpen = false" @closed="release = null"><form v-if="release" class="modal release-modal" @submit.prevent="advanceRelease"><div class="modal-heading"><h2>发布到 {{ release.site?.note || release.site?.name || release.container?.name }}</h2><button type="button" class="icon-button" aria-label="关闭" :disabled="!!busy" @click="releaseOpen = false"><Icon name="close" /></button></div><div class="release-target"><Icon :name="release.kind === 'site' ? 'globe' : 'box'" /><div><strong>{{ current?.name }} <span v-if="current?.production" class="badge production-badge">生产环境</span></strong><code>{{ release.site?.realPath || release.container?.jarPath }}</code></div></div><ol class="release-steps" aria-label="发布步骤"><li v-for="(label, i) in ['选择安装包', '核对目标', '确认发布']" :key="label" :class="{ active: releaseStep === i + 1 }" :aria-current="releaseStep === i + 1 ? 'step' : undefined"><span>{{ i + 1 }}</span>{{ label }}</li></ol><div v-show="releaseStep === 1"><UploadBox :kind="release.kind" :disabled="!!busy" @busy="setUploadBusy" @uploaded="uploaded" /><p class="muted upload-hint">上传不会立即发布。{{ release.kind === 'jar' ? '匹配当前容器的最新 JAR 会自动选中，确认后再发布。' : '校验通过后自动选中安装包，再点击下方“备份并发布”。' }}</p><p v-if="release.kind === 'jar' && !installChoices.length" class="muted">暂无与 {{ release.container?.name }} 对应的 JAR，请上传该服务的安装包。</p><label>{{ release.kind === 'jar' ? '对应容器的最新 JAR' : '或选择已有安装包' }}<select v-model="releaseForm.artifactId" :disabled="!!busy" :required="releaseStep === 1"><option value="">选择已上传安装包</option><option v-for="a in installChoices" :key="a.id" :value="a.id">{{ a.id === installChoices[0]?.id ? "【最新上传】" : "" }}{{ time(a.created) }} · {{ a.name }} · {{ bytes(a.size) }} · #{{ a.id.slice(0, 8) }}</option></select></label><div v-if="selectedArtifact" class="selected-artifact"><div><strong>{{ selectedArtifact.name }}</strong><span v-if="selectedArtifact.id === installChoices[0]?.id" class="badge green">最新上传</span><span v-else class="badge neutral">历史安装包</span></div><dl><dt>上传时间</dt><dd>{{ time(selectedArtifact.created) }}</dd><dt>大小</dt><dd>{{ bytes(selectedArtifact.size) }}</dd><dt>包编号</dt><dd><code>{{ selectedArtifact.id.slice(0, 8) }}</code></dd><dt>校验码</dt><dd><code :title="selectedArtifact.sha256">{{ selectedArtifact.sha256.slice(0, 16) }}…</code></dd></dl></div></div><div v-show="releaseStep === 2"><div v-if="release.site && release.site.shared.length > 1" class="warning"><strong>此目录被多个网站共用</strong><p>此次发布同时影响：{{ release.site.shared.join('、') }}</p><label class="checkbox"><input v-model="releaseForm.sharedConfirmed" type="checkbox" :required="releaseStep === 2" /><span>我已确认全部受影响的网站</span></label></div><template v-if="release.kind === 'jar' && release.container"><label class="checkbox"><input v-model="releaseForm.externalUpload" type="checkbox" :disabled="!!busy" /><span>已确认使用对象存储或不需要本地上传目录</span></label><label v-if="!releaseForm.externalUpload">运行时上传目录<input v-model.trim="releaseForm.uploadDir" :required="releaseStep === 2 && !!selectedArtifact?.uploadDirs?.length" placeholder="例如 /opt/upFiles；不使用本地上传可留空" :disabled="!!busy" /></label><p v-if="selectedArtifact?.uploadDirs?.length" class="muted">JAR 配置候选：{{ selectedArtifact.uploadDirs.join('、') }}。请核对当前启用配置和环境变量覆盖后的实际目录。</p><DirectoryMounts :key="serverId + '/' + release.container.name" :server-id="serverId" :container="release.container" :admin="admin" :upload-dir="releaseForm.externalUpload ? '' : releaseForm.uploadDir" :busy="!!busy" @ready="value => releaseMountReady = value" /></template><ReleaseDatabaseForm :key="releaseSeq" :busy="!!busy" @change="releaseDatabaseChanged" /></div><section v-if="releaseStep === 3" class="release-review"><h3>核对本次发布</h3><ReleaseSchedulePicker v-model="releaseForm.scheduledFor" :disabled="!!busy" :local-mode="localAccelerateActive || !!user?.localMode" :has-database="!!releaseDatabase" /><dl><dt>目标服务器</dt><dd>{{ current?.name }}</dd><dt>发布目标</dt><dd>{{ release.site?.note || release.site?.name || release.container?.name }}</dd><dt>安装包</dt><dd>{{ selectedArtifact?.name }} · {{ bytes(selectedArtifact?.size || 0) }}<br /><code>{{ selectedArtifact?.sha256 }}</code></dd><dt>目标路径</dt><dd><code>{{ release.site?.realPath || release.container?.jarPath }}</code></dd><dt v-if="release.site">影响网站</dt><dd v-if="release.site">{{ release.site.shared.join('、') || release.site.name }}</dd><dt v-if="release.kind === 'jar'">上传目录</dt><dd v-if="release.kind === 'jar'">{{ releaseForm.externalUpload ? '使用对象存储或无需本地目录' : releaseForm.uploadDir || '未设置' }}</dd><dt>数据库变更</dt><dd v-if="releaseDatabase">{{ releaseDatabase.connectionName }} · {{ releaseDatabase.database ? releaseDatabase.database + " / " : "" }}{{ releaseDatabase.schema }}<span v-if="releaseDatabase.production" class="badge production-badge">生产库</span><br />{{ releaseDatabase.statements }} 条语句，{{ releaseDatabase.phase === 'before' ? '应用切换前' : '发布验证通过后' }}执行；{{ releaseDatabase.noBackup ? '不备份任何表' : '先备份 ' + releaseDatabase.tables.map(t => t.table).join('、') }}{{ releaseDatabase.rollbackSql.trim() ? '；已提供回滚脚本' : '' }}</dd><dd v-else>无</dd></dl></section><div class="release-summary"><Icon name="shield" :size="18" /><span>{{ release.kind === 'jar' && !releaseDatabase ? '按服务器并发额度执行。' : '按服务器队列依次执行。' }}先备份旧版，再{{ release.kind === 'site' ? '替换前端目录' : '构建镜像并重建选中容器' }}。失败后尝试恢复旧版。</span></div><div class="modal-footer release-footer"><button v-if="releaseStep > 1" type="button" class="secondary step-back" :disabled="!!busy" @click="releaseStep--">上一步</button><button type="button" class="secondary" :disabled="!!busy" @click="releaseOpen = false">取消</button><button v-if="releaseStep < 3" type="submit" class="primary" :disabled="!!busy || !selectedArtifact || (releaseStep === 2 && ((release.kind === 'jar' && !releaseMountReady) || (release.site && release.site.shared.length > 1 && !releaseForm.sharedConfirmed) || !releaseDatabaseReady))">{{ releaseStep === 1 ? '下一步：核对目标' : '下一步：确认发布' }}<Icon name="arrow" :size="16" /></button><button v-else type="submit" class="primary" :disabled="!!busy || !selectedArtifact || (release.kind === 'jar' && !releaseMountReady) || !releaseDatabaseReady">{{ releaseForm.scheduledFor ? '创建定时发布' : '备份并发布' }}<Icon name="arrow" :size="16" /></button></div></form></SpringModal>
  <SpringModal :open="noteOpen" :locked="!!busy" @close="noteOpen = false" @closed="noteSite = null"><form v-if="noteSite" class="modal" @submit.prevent="saveNote"><div class="modal-heading"><h2>网站备注</h2><button type="button" class="icon-button" aria-label="关闭" :disabled="!!busy" @click="noteOpen = false"><Icon name="close" /></button></div><p><strong>{{ noteSite.name }}</strong></p><p class="muted">{{ noteSite.domains.join('、') }}</p><label>备注<textarea v-model="siteNote" maxlength="200" rows="3" placeholder="例如：培训系统管理后台" :disabled="!!busy" /></label><p class="muted">仅保存在 OpsDeck 中，不修改服务器配置。留空保存可清除备注。</p><div class="modal-footer"><button type="button" class="secondary" :disabled="!!busy" @click="noteOpen = false">取消</button><button class="primary" :disabled="!!busy">保存备注</button></div></form></SpringModal>
  <SpringModal :open="assistantModePrompt && !!user" :locked="assistantSaving" @close="assistantModePrompt = false"><div class="modal"><div class="modal-heading"><h2>桌宠已关闭，小柚还可以留在页面里</h2><button class="icon-button" aria-label="关闭" @click="assistantModePrompt = false"><Icon name="close" /></button></div><p>选择“仅在页面显示”后，小柚和网页版一样，只在 工作区里悬浮和聊天。之后可在头像菜单重新开启桌面桌宠。</p><div class="modal-footer"><button class="secondary" :disabled="assistantSaving" @click="setPageAssistant(false)">隐藏页面悬浮入口</button><button class="primary" :disabled="assistantSaving" @click="setPageAssistant(true)">仅在页面显示</button></div></div></SpringModal>
  <FloatingAssistant v-if="user && assistantPreferencesReady" :inline-mode="!desktopPetEnabled" :companion-enabled="companionEnabled" :server-id="serverId" ref="assistantRef" :key="user.id" :user="user" :show-assistant="showAssistant" :appearance="assistantAppearance" :settings="assistantSettings" :companion="companionCue" @remember-record="(id: string) => openMemory(id)" @open-memory="(id: string) => openMemory(undefined, id)" @dismiss-companion="dismissCompanion" @inspect-task="openTask" @analyze-task="(id: string) => { dismissCompanion(); void openAIQuestion(id) }" @open-change="assistantOpen = $event" @use-sql="insertAssistantSQL" @use-command="insertAssistantCommand" @changed="reloadAINotifications" />
  <AIAskDialog :open="aiOpen" :task-id="aiTaskId || undefined" :record-id="aiRecordId || undefined" @close="aiOpen = false" @changed="reloadAINotifications" />
  <TaskDialog v-if="chosenTask" :key="chosenTask.id" :task="chosenTask" :can-schedule="(user?.id === chosenTask.actorId || authz.data?.super) && can(chosenTask.kind === 'site' ? 'site.release' : 'container.release')" @schedule-changed="reload" :open="taskOpen" :can-write="canAny('backup.restore', 'task.resolve')" :busy="!!busy" @close="taskOpen = false" @closed="taskId = ''" @resolve-remote="resolveRemote" :can-resolve-database="!!(user?.id === chosenTask.actorId || authz.data?.super) && can('task.resolve') && can('database.release')" @resolve-database="resolveDatabase" @inspect="inspect" @rollback="rollback" @ask="t => openAIQuestion(t.id)" :admin="can('backup.delete')" @restore-database="restoreDatabase" @drop-database-backups="dropDatabaseBackups" />
  <CommandPalette v-if="user" :open="commandPaletteOpen" :items="commandPaletteItems" @close="commandPaletteOpen = false" />
  <JarContainerCreateModal :open="createContainerOpen" :server="current || null" :discovery="discovered" :artifacts="artifacts" @close="createContainerOpen = false" @uploaded="createContainerUploaded" @created="jarContainerCreated" />
  <ServerEnvSetupModal :open="envSetupOpen" :server="current || null" :busy="!!busy" @close="envSetupOpen = false" @started="envInstallStarted" @notify="toast" />
  <JarReuseDialog />
  <SpringModal :open="localCredOpen" :locked="localCredSaving" @close="localCredOpen = false">
    <form class="modal" @submit.prevent="submitLocalCredentials(false)">
      <div class="modal-heading">
        <h2>配置本机直连 SSH 凭据</h2>
        <button type="button" class="icon-button" aria-label="关闭" :disabled="localCredSaving" @click="localCredOpen = false"><Icon name="close" /></button>
      </div>
      <p v-if="localCredServer"><strong>{{ localCredServer.name }}</strong> <code style="margin-left:6px">{{ localCredServer.username }}@{{ localCredServer.host }}:{{ localCredServer.port }}</code></p>
      <p class="muted">{{ localCredMessage || '本机直连加速会从本机直接连接目标服务器，需在本机保存一次 SSH 凭据。' }}</p>
      <p class="muted"><strong>安全说明：</strong>凭据仅使用本机密钥加密保存在当前电脑，绝不上传至远程工作台。</p>
      <label>SSH 密码<input v-model="localCredForm.password" type="password" autocomplete="new-password" placeholder="输入 SSH 登录密码（或下方填写私钥）" :disabled="localCredSaving" /></label>
      <details>
        <summary>改用私钥认证</summary>
        <label>私钥内容<textarea v-model="localCredForm.privateKey" rows="4" placeholder="粘贴 OpenSSH / PEM 私钥" :disabled="localCredSaving" /></label>
        <label>私钥口令<input v-model="localCredForm.passphrase" type="password" autocomplete="new-password" placeholder="若私钥未加密可留空" :disabled="localCredSaving" /></label>
      </details>
      <div class="modal-footer">
        <button v-if="localCredStatus[localCredServerId]" type="button" class="secondary" :disabled="localCredSaving" @click="submitLocalCredentials(true)">清除本机凭据</button>
        <button type="button" class="secondary" :disabled="localCredSaving" @click="localCredOpen = false">取消</button>
        <button type="submit" class="primary" :disabled="localCredSaving">{{ localCredSaving ? '正在加密保存…' : '仅保存在本机' }}</button>
      </div>
    </form>
  </SpringModal>
  <AccountConsoleModal
    :open="accountConsoleOpen"
    :user="user"
    @close="accountConsoleOpen = false"
    @avatar-updated="avatar => { if (user) user.avatar = avatar }"
    @updated="plan => { if (user) user.plan = plan }"
    @logout="logout"
  />
  <CommercialAdminModal :open="commercialAdminOpen" @close="commercialAdminOpen = false" />
</template>

<style>
/* 失败任务旁的 AI 分析入口：普通图标按钮，不做渐变与缩放。 */
.ai-insight-button{display:inline-flex;vertical-align:middle;align-items:center;justify-content:center;width:24px;height:24px;padding:0;margin-left:6px;border:1px solid var(--border-strong);border-radius:var(--radius);background:var(--surface);color:var(--text-3)}
.production-banner-toggle{margin-left:auto;color:var(--prod);font-weight:500}
.notif-page-tabs{display:inline-flex;gap:4px;padding:4px;margin-bottom:14px;border-radius:var(--radius-lg);border:1px solid var(--border);background:var(--surface-2)}
.notif-page-tabs button{padding:6px 14px;border-radius:var(--radius);font-size:13px;color:var(--text-2);font-weight:500}
.notif-page-tabs button.active{background:var(--surface);color:var(--text-1);box-shadow:0 1px 4px rgb(15 23 42 / .08)}
.ai-insight-button:hover{background:var(--surface-2);color:var(--accent)}
.env-badge-group{display:inline-flex;gap:6px;margin-left:8px;vertical-align:middle;flex-wrap:wrap}
.badge.warn{color:var(--warn);background:var(--warn-bg)}
.env-recommend-banner{display:flex;align-items:center;gap:12px;padding:10px 14px;margin-bottom:14px;border:1px solid color-mix(in srgb,var(--warn) 35%,var(--border));border-radius:10px;background:var(--warn-bg);color:var(--text-1);flex-wrap:wrap}
.env-recommend-banner>svg{color:var(--warn);flex-shrink:0}
.env-recommend-banner-text{flex:1;min-width:220px;display:flex;flex-direction:column;gap:2px;font-size:12.5px}
.env-recommend-banner-text span{font-size:11.5px}
.env-recommend-btn{flex-shrink:0;font-size:12px;min-height:30px}
.cmdp-trigger-btn{display:inline-flex;align-items:center;gap:6px;flex-shrink:0;white-space:nowrap;height:28px;padding:0 9px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);color:var(--text-2);font-size:12px;line-height:1;cursor:pointer;transition:border-color .16s ease,color .16s ease,background-color .16s ease}
.cmdp-trigger-btn:hover{border-color:var(--accent);color:var(--text-1);background:var(--surface)}
.cmdp-trigger-btn span{white-space:nowrap}
.cmdp-trigger-btn kbd{flex-shrink:0;white-space:nowrap;font-family:inherit;font-size:10.5px;padding:1px 5px;border-radius:5px;border:1px solid var(--border);background:var(--surface);color:var(--text-3)}
@media(max-width:1620px){.cmdp-trigger-btn kbd{display:none}}
@media(max-width:1460px){.cmdp-trigger-btn{padding:0 7px;width:28px;justify-content:center}.cmdp-trigger-btn span{display:none}}
.login-captcha-row{display:flex;align-items:center;gap:10px}
.login-captcha-row .login-control{flex:1}
.login-captcha-img-btn{padding:0;width:136px;height:44px;border-radius:10px;border:1px solid rgba(255,255,255,.14);background:#0f172a;color:#94a3b8;font-size:12px;overflow:hidden;cursor:pointer;flex-shrink:0;display:grid;place-items:center}
.login-captcha-img-btn img{width:100%;height:100%;object-fit:cover;display:block}
</style>
