<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-20。
// 桌面登录授权确认：保留原始请求参数，一次性授权码只保存在当前页面内存。
import { computed, ref, watch } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'
import { officialFlowMessages as t } from './i18n'
import { navigateOfficial, officialAccountLoaded, officialAccountLoading, officialUser, openOfficialAuth } from './officialState'

const query = new URLSearchParams(location.search)
const request = {
  codeChallenge: query.get('code_challenge') || '',
  codeChallengeMethod: query.get('code_challenge_method') || '',
  state: query.get('state') || '',
  deviceName: query.get('device_name') || '',
  redirectUri: query.get('redirect_uri') || 'opsdeck://auth/callback',
}
// 浏览器只允许预期的桌面回调入口；授权请求由服务端再次验证。
function desktopCallback(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'opsdeck:' && url.hostname === 'auth' && url.pathname === '/callback' && !url.username && !url.password && !url.port && !url.hash ? url : null
  } catch { return null }
}
const validRequest = computed(() => {
  const redirect = desktopCallback(request.redirectUri)
  return Boolean(request.codeChallenge && /^[A-Za-z0-9_-]{43,128}$/.test(request.codeChallenge) && request.codeChallengeMethod === 'S256' && request.state && request.state.length <= 1024 && redirect && !redirect.search)
})
const busy = ref(false)
const error = ref('')
const authorizationCode = ref('')
const callbackUrl = ref('')
const copied = ref(false)
const oauthError = query.has('oauth_error')
const displayName = computed(() => officialUser.value?.name || officialUser.value?.username || '')
const deviceName = computed(() => request.deviceName || t.value.unknownDevice)

watch(officialAccountLoaded, loaded => {
  if (loaded && !officialUser.value && validRequest.value) openOfficialAuth('login')
}, { immediate: true })
function openDesktop() { if (callbackUrl.value) location.assign(callbackUrl.value) }
async function approve() {
  if (busy.value || authorizationCode.value || !validRequest.value) return
  if (!officialUser.value) { openOfficialAuth('login'); return }
  busy.value = true; error.value = ''
  try {
    const response = await fetch('/api/auth/desktop/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' }, body: JSON.stringify(request),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      if (response.status === 401) openOfficialAuth('login')
      throw new Error(data.error || t.value.approveFailed)
    }
    const callback = desktopCallback(data.callbackUrl || '')
    const code = data.code || data.authorizationCode || callback?.searchParams.get('code') || ''
    if (!callback || !code || callback.searchParams.get('state') !== request.state || callback.searchParams.get('code') !== code) throw new Error(t.value.invalidCallback)
    authorizationCode.value = code
    callbackUrl.value = callback.toString()
    // 唤起失败时保留授权码，用户可手动复制回桌面端。
    try { openDesktop() } catch { /* 浏览器阻止自定义协议时使用页面兜底入口。 */ }
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
async function copyCode() {
  error.value = ''
  try { await navigator.clipboard.writeText(authorizationCode.value); copied.value = true }
  catch {
    // 兼容内嵌浏览器禁用异步剪贴板的场景，失败时保留选中内容供手动复制。
    const field = document.getElementById('desktop-onetime-code') as HTMLTextAreaElement | null
    field?.focus(); field?.select()
    try {
      if (!field || !document.execCommand('copy')) throw new Error()
      copied.value = true
    } catch { error.value = t.value.copyFailed }
  }
}
</script>

<template>
  <main class="authorize-stage">
    <section class="authorize-card" aria-labelledby="authorize-title" :aria-busy="busy || officialAccountLoading">
      <div class="authorize-app"><Icon name="monitor" :size="34" /></div>
      <p class="authorize-eyebrow">OpsDeck Desktop</p>
      <h1 id="authorize-title">{{ authorizationCode ? t.approved : t.desktopTitle }}</h1>
      <p class="authorize-subtitle">{{ authorizationCode ? t.approvedHint : t.desktopIntro }}</p>
      <p v-if="!validRequest" class="authorize-error" role="alert">{{ t.invalidRequest }}</p>
      <template v-else-if="authorizationCode">
        <div class="authorize-code"><label for="desktop-onetime-code">{{ t.oneTimeCode }}</label><textarea id="desktop-onetime-code" :value="authorizationCode" readonly rows="3" spellcheck="false" /><button type="button" class="authorize-primary" @click="copyCode">{{ copied ? t.copied : t.copyCode }}</button></div>
        <button type="button" class="authorize-secondary" @click="openDesktop">{{ t.openDesktop }}</button>
      </template>
      <p v-else-if="officialAccountLoading || !officialAccountLoaded" role="status">{{ t.loading }}</p>
      <template v-else-if="!officialUser">
        <p>{{ t.loginHint }}</p><p class="authorize-methods">{{ t.loginMethods }}</p>
        <p v-if="oauthError" class="authorize-error" role="alert">{{ t.loginFailed }}</p>
        <button type="button" class="authorize-primary" @click="openOfficialAuth('login')">{{ t.login }}</button>
      </template>
      <template v-else>
        <div class="authorize-account">
          <PlanAvatar :avatar="officialUser.avatar || ''" :name="displayName" :plan="officialUser.plan || 'free'" :size="48" />
          <div><strong>{{ displayName }}</strong><span>{{ officialUser.email || officialUser.username }}</span></div>
          <Icon name="check" :size="18" />
        </div>
        <div class="authorize-device"><span>{{ t.device }}</span><strong>{{ deviceName }}</strong></div>
        <div class="authorize-permissions"><h2>{{ t.permissions }}</h2><p><Icon name="user" :size="17" />{{ t.permissionAccount }}</p><p><Icon name="grid" :size="17" />{{ t.permissionWorkspace }}</p></div>
        <div class="authorize-security"><Icon name="shield" :size="19" /><p>{{ t.security }}</p></div>
        <button type="button" class="authorize-primary" :disabled="busy" @click="approve">{{ busy ? t.approving : t.approve }} <span v-if="!busy" aria-hidden="true">↗</span></button>
      </template>
      <p v-if="error" class="authorize-error" role="alert">{{ error }}</p>
      <button type="button" class="authorize-cancel" :disabled="busy" @click="navigateOfficial('home')">{{ authorizationCode || !validRequest ? t.home : t.cancel }}</button>
    </section>
  </main>
</template>

<style scoped>
.authorize-stage { position: relative; z-index: 1; display: grid; place-items: center; min-height: 100vh; box-sizing: border-box; padding: 128px 24px 56px; }
.authorize-card { width: min(540px, 100%); box-sizing: border-box; padding: 36px; border: 1px solid var(--border); border-radius: 28px; color: var(--text); background: var(--card); backdrop-filter: blur(24px); box-shadow: var(--shadow); text-align: center; }
.authorize-app { display: grid; place-items: center; width: 76px; height: 76px; margin: 0 auto 18px; border-radius: 23px; background: linear-gradient(145deg, #3576f6, #6952da); color: white; box-shadow: 0 12px 32px -16px #4169e1; }
.authorize-eyebrow { font-size: 11px; color: var(--accent); letter-spacing: .14em; text-transform: uppercase; }
.authorize-card h1 { font-size: clamp(24px, 4vw, 30px); letter-spacing: -.04em; margin: 10px 0; }
.authorize-subtitle, .authorize-card > p { font-size: 14px; line-height: 1.75; color: var(--muted); }
.authorize-account { display: flex; align-items: center; gap: 13px; padding: 18px; margin: 26px 0 14px; border: 1px solid var(--border); border-radius: 16px; background: var(--bg-soft); text-align: left; }
.authorize-account > div { display: grid; gap: 5px; min-width: 0; flex: 1; }.authorize-account strong, .authorize-account span { overflow-wrap: anywhere; }.authorize-account span { color: var(--muted); font-size: 12px; }.authorize-account > svg { color: var(--accent-3); flex-shrink: 0; }
.authorize-device { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 13px; padding: 4px 2px 20px; border-bottom: 1px solid var(--border); }.authorize-device span { color: var(--muted); }.authorize-device strong { max-width: 100%; overflow-wrap: anywhere; }
.authorize-permissions { text-align: left; padding: 20px 2px 10px; }.authorize-permissions h2 { margin: 0 0 14px; font-size: 13px; font-weight: 600; }.authorize-permissions p { display: flex; align-items: flex-start; gap: 10px; color: var(--muted); font-size: 13px; line-height: 1.7; }.authorize-permissions svg { margin-top: 3px; flex-shrink: 0; color: var(--accent); }
.authorize-security { display: flex; align-items: flex-start; gap: 10px; padding: 14px; margin: 4px 0 24px; border-radius: 12px; background: color-mix(in srgb, var(--accent) 9%, transparent); text-align: left; }.authorize-security svg { flex-shrink: 0; color: var(--accent); }.authorize-security p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.authorize-card button { font: inherit; cursor: pointer; }.authorize-card button:focus-visible, .authorize-code textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
.authorize-primary { width: 100%; min-height: 46px; padding: 12px 18px; display: flex; align-items: center; justify-content: center; gap: 12px; border: 0; border-radius: 12px; background: linear-gradient(135deg, #2563eb, #6551df); color: white; font-weight: 600 !important; }.authorize-primary:disabled { opacity: .55; cursor: wait; }
.authorize-secondary { width: 100%; margin-top: 14px; padding: 12px; border: 1px solid var(--border); border-radius: 12px; color: var(--text); background: var(--bg-soft); }.authorize-cancel { margin-top: 16px; border: 0; background: none; color: var(--muted); padding: 8px 14px; }
.authorize-code { display: grid; gap: 14px; text-align: left; margin-top: 24px; }.authorize-code label { font-size: 13px; color: var(--muted); }.authorize-code textarea { width: 100%; resize: none; box-sizing: border-box; padding: 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg-soft); color: var(--text); font-family: ui-monospace, monospace; font-size: 14px; overflow-wrap: anywhere; user-select: all; }
.authorize-card .authorize-error { color: var(--text); padding: 12px; border: 1px solid color-mix(in srgb, #ef4444 40%, transparent); border-radius: 12px; background: color-mix(in srgb, #ef4444 10%, transparent); overflow-wrap: anywhere; }.authorize-card .authorize-methods { font-size: 12px; }
@media (max-width: 600px) { .authorize-stage { padding: 102px 16px 30px; }.authorize-card { padding: 26px 20px; border-radius: 22px; }.authorize-account { padding: 14px; }.authorize-device { text-align: left; } }
</style>
