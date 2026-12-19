<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-20。
// 公开邀请预览与登录后接受邀请，共用官网登录弹窗和主题。
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { locale, officialFlowMessages as t, workspaceMessages as w } from './i18n'
import { navigateOfficial, officialAccountLoading, officialUser, openOfficialAuth } from './officialState'

interface InvitePreview {
  workspaceId: string
  workspaceName: string
  role: string
  expiresAt?: string
  remainingUses: number | null
}
const token = (() => {
  try { return decodeURIComponent(location.pathname.split('/')[2] || '') }
  catch { return '' }
})()
const preview = ref<InvitePreview | null>(null)
const loading = ref(true)
const busy = ref(false)
const invalid = ref(false)
const error = ref('')
const joinedWorkspaceId = ref('')
const oauthError = new URLSearchParams(location.search).has('oauth_error')
const roleLabel = computed(() => { const role = preview.value?.role; return role === 'admin' ? w.value.admin : role === 'ops' ? w.value.ops : role === 'developer' ? w.value.developer : role === 'viewer' ? w.value.viewer : w.value.member })
const expiryLabel = computed(() => preview.value?.expiresAt ? new Date(preview.value.expiresAt).toLocaleString(locale.value) : t.value.forever)

async function loadPreview() {
  loading.value = true; invalid.value = false; error.value = ''; preview.value = null
  try {
    if (!token) throw new Error(t.value.inviteInvalid)
    const response = await fetch(`/api/invites/${encodeURIComponent(token)}`, { cache: 'no-store' })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      invalid.value = [400, 404, 410].includes(response.status)
      throw new Error(data.error || (invalid.value ? t.value.inviteInvalid : t.value.joinFailed))
    }
    const invitation = data.invite || data
    const expiresAt = invitation.expiresAt || undefined
    const maxUses = invitation.maxUses ?? 0
    const remainingUses = invitation.remainingUses ?? data.remainingUses ?? (maxUses > 0 ? Math.max(0, maxUses - (invitation.usedCount ?? invitation.uses ?? 0)) : null)
    if (data.valid === false || invitation.valid === false || invitation.revoked || invitation.revokedAt || (expiresAt && new Date(expiresAt).getTime() <= Date.now()) || remainingUses === 0) {
      invalid.value = true
      throw new Error(data.reason || invitation.reason || t.value.inviteInvalid)
    }
    const workspace = data.workspace || invitation.workspace || {}
    preview.value = {
      workspaceId: invitation.workspaceId || workspace.id || '',
      workspaceName: invitation.workspaceName || data.workspaceName || workspace.name || '',
      role: invitation.role || 'member', expiresAt, remainingUses: remainingUses === null || remainingUses < 0 ? null : remainingUses,
    }
    if (!preview.value.workspaceName) { invalid.value = true; throw new Error(t.value.inviteInvalid) }
  } catch (e) { error.value = (e as Error).message }
  finally { loading.value = false }
}
async function acceptInvite() {
  if (busy.value || invalid.value || joinedWorkspaceId.value) return
  if (!officialUser.value) { openOfficialAuth('login'); return }
  busy.value = true; error.value = ''
  try {
    const response = await fetch(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AutoShip-Request': '1' }, body: '{}',
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      if (response.status === 401) openOfficialAuth('login')
      if ([404, 410].includes(response.status)) invalid.value = true
      throw new Error(data.error || t.value.joinFailed)
    }
    const workspaceId = data.workspaceId || data.workspace?.id || preview.value?.workspaceId
    if (!workspaceId) throw new Error(t.value.joinFailed)
    joinedWorkspaceId.value = workspaceId
    try { localStorage.setItem('opsdeck_active_workspace', workspaceId) }
    catch { error.value = t.value.storageError }
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
function enterWorkspace() {
  try { localStorage.setItem('opsdeck_active_workspace', joinedWorkspaceId.value); location.assign('/web') }
  catch { error.value = t.value.storageError }
}
onMounted(() => { void loadPreview() })
</script>

<template>
  <main class="invite-stage">
    <section class="invite-card" aria-labelledby="invite-title" :aria-busy="loading || busy">
      <div class="invite-icon"><Icon name="user" :size="32" /></div>
      <p class="invite-eyebrow">OpsDeck · {{ w.title }}</p>
      <h1 id="invite-title">{{ joinedWorkspaceId ? t.joined : invalid ? t.inviteError : t.inviteTitle }}</h1>
      <p v-if="loading" role="status">{{ t.loading }}</p>
      <template v-else>
        <p v-if="error" class="invite-error" role="alert">{{ error }}</p>
        <template v-if="preview && !invalid">
          <p>{{ t.inviteIntro }}</p>
          <h2>{{ preview.workspaceName }}</h2>
          <dl class="invite-details">
            <div><dt>{{ t.inviteRole }}</dt><dd>{{ roleLabel }}</dd></div>
            <div><dt>{{ t.inviteExpires }}</dt><dd>{{ expiryLabel }}</dd></div>
            <div><dt>{{ t.inviteRemaining }}</dt><dd>{{ preview.remainingUses === null ? t.unlimited : preview.remainingUses }}</dd></div>
          </dl>
          <button v-if="joinedWorkspaceId" type="button" class="invite-primary" @click="enterWorkspace">{{ t.enter }} <span aria-hidden="true">↗</span></button>
          <p v-else-if="officialAccountLoading" role="status">{{ t.loading }}</p>
          <template v-else-if="!officialUser">
            <p>{{ t.loginHint }}</p><p class="invite-methods">{{ t.loginMethods }}</p>
            <p v-if="oauthError" class="invite-error" role="alert">{{ t.loginFailed }}</p>
            <button type="button" class="invite-primary" @click="openOfficialAuth('login')">{{ t.login }}</button>
          </template>
          <button v-else type="button" class="invite-primary" :disabled="busy" @click="acceptInvite">{{ busy ? t.joining : t.join }}</button>
        </template>
        <button v-if="error && !invalid && !preview" type="button" class="invite-primary" @click="loadPreview">{{ t.retry }}</button>
        <button type="button" class="invite-back" @click="navigateOfficial('home')">{{ t.home }}</button>
      </template>
    </section>
  </main>
</template>

<style scoped>
.invite-stage { position: relative; z-index: 1; min-height: 100vh; box-sizing: border-box; display: grid; place-items: center; padding: 128px 24px 56px; }
.invite-card { width: min(520px, 100%); box-sizing: border-box; padding: 36px; border: 1px solid var(--border); border-radius: 28px; background: var(--card); box-shadow: var(--shadow); backdrop-filter: blur(20px); text-align: center; }
.invite-icon { display: grid; place-items: center; width: 70px; height: 70px; margin: 0 auto 20px; border-radius: 22px; color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); border: 1px solid var(--border); }
.invite-eyebrow { font-size: 12px; letter-spacing: .08em; color: var(--accent) !important; }
.invite-card h1 { margin: 12px 0; font-size: clamp(24px, 4vw, 30px); letter-spacing: -.04em; }
.invite-card h2 { font-size: 22px; overflow-wrap: anywhere; }
.invite-card p { color: var(--muted); line-height: 1.7; font-size: 14px; }
.invite-details { text-align: left; padding: 8px 18px; margin: 26px 0; border: 1px solid var(--border); border-radius: 16px; background: var(--bg-soft); }
.invite-details div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; padding: 12px 0; font-size: 13px; }
.invite-details dt { color: var(--muted); }.invite-details dd { margin: 0; overflow-wrap: anywhere; }
.invite-card button { font: inherit; cursor: pointer; }.invite-card button:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
.invite-primary { display: flex; align-items: center; justify-content: center; gap: 12px; width: 100%; min-height: 46px; padding: 12px 18px; border: 0; border-radius: 12px; background: linear-gradient(135deg, #2563eb, #6551df); color: #fff; font-weight: 600 !important; }
.invite-primary:disabled { opacity: .55; cursor: wait; }.invite-back { margin-top: 22px; border: 0; background: none; color: var(--muted); padding: 8px; }
.invite-card .invite-error { border: 1px solid color-mix(in srgb, #ef4444 40%, transparent); padding: 12px; border-radius: 12px; color: var(--text); background: color-mix(in srgb, #ef4444 10%, transparent); overflow-wrap: anywhere; }
.invite-card .invite-methods { font-size: 12px; }
@media (max-width: 600px) { .invite-stage { padding: 102px 16px 30px; }.invite-card { padding: 26px 20px; border-radius: 22px; }.invite-details { padding: 8px 14px; } }
</style>
