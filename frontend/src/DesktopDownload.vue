<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-10。
import { computed, onMounted, ref, watch } from 'vue'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'
import { desktopEnvironment, maySuggestDesktop } from './desktopDownload.mjs'

const props = withDefaults(defineProps<{ allowPrompt?: boolean }>(), { allowPrompt: false })
import { loadDesktopDownloads, type DesktopDownloadItem as Download } from './desktopDownloads'
const environment = desktopEnvironment(navigator)
const items = ref<Download[]>([])
const selected = ref<'windows' | 'mac'>(environment.platform || 'windows')
const current = computed(() => items.value.find(item => item.platform === selected.value))
const open = ref(false)
const loading = ref(false)
const error = ref('')
let suggested = false
const dismissKey = 'opsdeck-desktop-suggest-until'
function dismissal() { try { return localStorage.getItem(dismissKey) } catch { return null } }
function suggest() {
  if (!props.allowPrompt || suggested || !maySuggestDesktop(environment, !!current.value?.available, dismissal())) return
  // 只在登录完成的空闲时段引导一次，不抢占生产确认或其他正在使用的弹窗。
  if (document.hidden || document.querySelector('[aria-modal="true"], dialog[open], .modal-backdrop')) return
  suggested = true; open.value = true
}
async function load() {
  loading.value = true; error.value = ''
  try {
    items.value = await loadDesktopDownloads()
  } catch { error.value = '下载目录暂时不可用，请稍后重试'; items.value = [] }
  finally { loading.value = false }
  suggest()
}
function dismiss() {
  open.value = false; suggested = true
  try { localStorage.setItem(dismissKey, String(Date.now() + 7 * 24 * 60 * 60 * 1000)) } catch { /* 禁用存储时仅本次会话不再提示。 */ }
}
function show() { open.value = true; void load() }
function downloaded() { dismiss() }
onMounted(() => { if (!environment.desktop) void load() })
watch(() => props.allowPrompt, suggest)
</script>
<template>
  <button v-if="!environment.desktop" class="desktop-download-entry" type="button" @click="show"><Icon name="download" :size="14" />下载桌面端</button>
  <!-- 弹窗挂到页面根层，避免顶栏的玻璃模糊使固定定位局限于顶栏。 -->
  <Teleport to="body">
    <SpringModal :open="open" @close="dismiss">
      <section class="modal desktop-download-modal" aria-labelledby="desktop-download-title">
        <div class="modal-heading"><h2 id="desktop-download-title">下载云舵桌面端</h2><button class="icon-button" aria-label="关闭下载弹窗" @click="dismiss"><Icon name="close" /></button></div>
        <p class="desktop-download-intro">发布结果、项目提醒和 AI 回复，通过系统通知及时送达。支持托盘常驻与开机自启动。</p>
        <p v-if="environment.platform" class="desktop-detected">已识别当前系统：{{ environment.platform === 'windows' ? 'Windows' : 'macOS' }}</p>
        <div class="desktop-platforms" role="group" aria-label="选择桌面系统"><button v-for="platform in (['windows', 'mac'] as const)" :key="platform" type="button" :aria-pressed="selected === platform" @click="selected = platform">{{ platform === 'windows' ? 'Windows' : 'macOS' }}<small>{{ platform === 'windows' ? '64 位' : 'Intel / Apple 芯片' }}</small></button></div>
        <p v-if="loading" class="muted" role="status">正在读取已发布的安装包…</p>
        <div v-else-if="error" class="desktop-download-error" role="status"><p>{{ error }}</p><button class="text-button reload-btn" @click="load"><Icon name="refresh" :size="14" /><span>重新加载</span></button></div>
        <div v-else-if="current?.available" class="desktop-package"><Icon name="box" :size="22" /><div><strong>云舵 v{{ current.version }}</strong><span>{{ current.label }} · {{ ((current.size || 0) / 1024 / 1024).toFixed(1) }} MB</span></div></div>
        <p v-else class="desktop-unavailable" role="status">{{ selected === 'mac' ? 'macOS' : 'Windows' }} 安装包尚未发布，请稍后查看。</p>
        <p class="desktop-download-note">安装后使用现有账号登录，自动优先连接内网。关闭窗口可在托盘继续接收消息，客户端退出后停止提醒。</p>
        <div class="modal-footer"><button class="secondary" @click="dismiss">稍后提醒</button><a v-if="current?.available && !loading && !error" class="primary desktop-download-button" :href="current.url" download @click="downloaded"><Icon name="download" :size="15" />下载 {{ selected === 'mac' ? 'macOS' : 'Windows' }} 版</a></div>
      </section>
    </SpringModal>
  </Teleport>
</template>
<style scoped>
.desktop-download-entry{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:6px 10px;background:transparent;color:var(--text-2,#bac8dc);border:1px solid var(--border,#46536a);border-radius:5px;white-space:nowrap;font-size:12px}.desktop-download-entry:hover{color:var(--text-1,#fff);background:var(--surface-2,#202b3e)}.desktop-download-modal{width:min(520px,calc(100vw - 32px))}.desktop-download-intro{font-size:14px;line-height:1.8;color:var(--text-2)}.desktop-detected{font-size:12px;color:var(--text-3)}.desktop-platforms{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:20px 0}.desktop-platforms button{display:grid;gap:6px;padding:15px;border:1px solid var(--border);background:var(--surface-2);color:var(--text-1);text-align:left;border-radius:6px}.desktop-platforms button[aria-pressed=true]{border-color:var(--accent);background:var(--accent-soft)}.desktop-platforms small{font-size:11px;color:var(--text-3)}.desktop-package{display:flex;align-items:center;gap:12px;padding:16px 0}.desktop-package>div{display:grid;gap:5px}.desktop-package span,.desktop-download-note{font-size:12px;color:var(--text-3);line-height:1.7}.desktop-unavailable,.desktop-download-error{font-size:13px;color:var(--text-2);padding:14px 0}.reload-btn{display:inline-flex;align-items:center;gap:6px}.desktop-download-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;text-decoration:none}.desktop-download-note{margin:14px 0}
</style>
