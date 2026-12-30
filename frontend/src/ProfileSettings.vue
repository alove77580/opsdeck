<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 个人设置：资料、修改密码与个人外部通知绑定；任何有效账号都可进入，不依赖系统管理权限。
import './project.css'
import { computed, onMounted, reactive, ref } from 'vue'
import Icon from './Icon.vue'
import { api, post, putJSON } from './api'
import { authz } from './authorization'
import { performanceManaged, performanceMode, setPerformanceMode } from './performanceMode'

const emit = defineEmits<{ notify: [message: string, error?: boolean]; passwordChanged: [] }>()
type Binding = { channelId: string; projectId: string; eventKinds: string[]; enabled: boolean }
type View = { channels: { id: string; name: string; kind: string; projectId: string }[]; bindings: Binding[]; events: Record<string, string> }
const view = ref<View | null>(null)
const bindings = ref<Binding[]>([])
const password = reactive({ oldPassword: '', newPassword: '', confirm: '' })
const saving = ref(false)
const loading = ref(false)
const loadError = ref('')
// 兼容尚未配置通知渠道时返回的空值，保证个人设置始终可渲染。
function normalizeView(result: View): View {
  return { channels: result.channels || [], bindings: (result.bindings || []).map(b => ({ ...b, eventKinds: b.eventKinds || [] })), events: result.events || {} }
}
async function load() {
  loading.value = true; loadError.value = ''
  try { view.value = normalizeView(await api<View>('/api/me/notification-bindings')); bindings.value = view.value.bindings.map(b => ({ ...b, eventKinds: [...b.eventKinds] })) }
  catch (e) { loadError.value = (e as Error).message }
  finally { loading.value = false }
}
onMounted(load)
async function changePassword() {
  if (password.newPassword !== password.confirm) { emit('notify', '两次输入的新密码不一致', true); return }
  saving.value = true
  try { await post('/api/me/password', { oldPassword: password.oldPassword, newPassword: password.newPassword }); emit('passwordChanged') }
  catch (e) { emit('notify', (e as Error).message, true) }
  finally { saving.value = false; password.oldPassword = ''; password.newPassword = ''; password.confirm = '' }
}
function addBinding(channelId: string, projectId: string) { if (!bindings.value.some(b => b.channelId === channelId && b.projectId === projectId)) bindings.value.push({ channelId, projectId, eventKinds: ['work.assigned', 'reminder.overdue', 'deadline.decided'], enabled: true }) }
async function saveBindings() {
  saving.value = true
  try { const result = await putJSON<View>('/api/me/notification-bindings', { bindings: bindings.value }); view.value = normalizeView(result); bindings.value = view.value.bindings.map(b => ({ ...b, eventKinds: [...b.eventKinds] })); emit('notify', '通知订阅已保存') }
  catch (e) { emit('notify', (e as Error).message, true) }
  finally { saving.value = false }
}
const channelName = (id: string) => view.value?.channels.find(c => c.id === id)?.name || '渠道已不可用'
// 账号概览：头像首字、角色与可访问工作区。
const displayName = computed(() => authz.data?.user.name || authz.data?.user.username || '')
const initial = computed(() => displayName.value.slice(0, 1).toUpperCase())
// 密码强度只做提示，后端只强制至少 12 位。
const showPassword = ref(false)
const strength = computed(() => {
  const v = password.newPassword
  if (!v) return { level: 0, label: '' }
  let score = 0
  if (v.length >= 12) score++
  if (v.length >= 16) score++
  if (/[a-z]/.test(v) && /[A-Z]/.test(v)) score++
  if (/\d/.test(v)) score++
  if (/[^A-Za-z0-9]/.test(v)) score++
  if (v.length < 12) return { level: 1, label: '太短，至少 12 位' }
  return score >= 4 ? { level: 3, label: '强' } : score >= 3 ? { level: 2, label: '中' } : { level: 1, label: '弱' }
})
const passwordReady = computed(() => !!password.oldPassword && password.newPassword.length >= 12 && password.newPassword === password.confirm)
// 订阅事件按业务分组展示。
const eventGroups = computed(() => {
  const events = view.value?.events || {}
  const groups: { label: string; keys: string[] }[] = [{ label: '工作项', keys: [] }, { label: '审批', keys: [] }, { label: '临期与逾期提醒', keys: [] }, { label: '进度与项目', keys: [] }, { label: '其他', keys: [] }]
  for (const key of Object.keys(events).sort()) {
    const i = key.startsWith('reminder.') ? 2 : key.startsWith('deadline.') || key.startsWith('approval.') || key.startsWith('work.acceptance.') ? 1 : key.startsWith('work.') ? 0 : key.startsWith('progress.') || key.startsWith('project.') ? 3 : 4
    groups[i].keys.push(key)
  }
  return groups.filter(g => g.keys.length)
})
function toggleEvent(b: Binding, key: string) { b.eventKinds = b.eventKinds.includes(key) ? b.eventKinds.filter(k => k !== key) : [...b.eventKinds, key] }
const bindingsDirty = computed(() => JSON.stringify(bindings.value.map(b => [b.channelId, b.projectId, b.enabled, [...b.eventKinds].sort()])) !== JSON.stringify((view.value?.bindings || []).map(b => [b.channelId, b.projectId, b.enabled, [...b.eventKinds].sort()])))
const unusedChannels = computed(() => (view.value?.channels || []).filter(c => !bindings.value.some(b => b.channelId === c.id && b.projectId === c.projectId)))
const kindLabels: Record<string, string> = { bark: 'Bark', webhook: 'Webhook', wecom: '企业微信', serverchan: 'Server 酱', dingtalk: '钉钉', feishu: '飞书' }
</script>

<template>
  <div class="pf">
    <div class="section-heading"><div><h2>个人设置</h2><p>管理您的账号安全与通知偏好，这些设置只影响您本人。</p></div></div>
    <div class="pf-layout">
      <aside class="pf-side">
        <section class="pf-profile">
          <span class="pf-avatar">{{ initial }}</span>
          <h3>{{ displayName }}</h3>
          <p class="pf-username">@{{ authz.data?.user.username }}</p>
          <div class="pf-roles"><span v-for="r in authz.data?.roles || []" :key="r.id" class="pf-role">{{ r.name }}</span><span v-if="!authz.data?.roles.length" class="pf-role muted">未分配角色</span></div>
          <dl class="pf-stats">
            <div><dt>可用能力</dt><dd>{{ authz.data?.super ? '全部' : authz.data?.permissions.length || 0 }}</dd></div>
            <div><dt>工作区</dt><dd>{{ authz.data?.workspaces.length || 0 }}</dd></div>
          </dl>
          <div class="pf-workspaces"><p>可访问的工作区</p><span v-for="w in authz.data?.workspaces || []" :key="w.code" class="pf-ws"><Icon :name="w.icon" :size="13" />{{ w.label }}</span><span v-if="!authz.data?.workspaces.length" class="pf-empty-text">暂无，请联系管理员分配角色</span></div>
        </section>
      </aside>

      <div class="pf-main">
        <!-- 桌面端性能模式由桌面设置统一管理，不在此处重复展示灰显项。 -->
        <section v-if="!performanceManaged" class="ps-card">
          <div class="pf-card-head"><span class="pf-card-icon"><Icon name="cpu" :size="16" /></span><div><h3>性能模式</h3><p>关闭全站动画、毛玻璃与 3D 特效，仅对当前设备生效，适合低配电脑或远程桌面。</p></div></div>
          <label class="ui-switch-row">
            <span><strong>{{ performanceMode ? '已开启性能模式' : '已关闭性能模式' }}</strong><small>关闭动画与 3D 特效，降低 CPU 与显卡占用</small></span>
            <input type="checkbox" role="switch" class="ui-switch" :checked="performanceMode" @change="setPerformanceMode(($event.target as HTMLInputElement).checked)" />
          </label>
        </section>
        <section class="ps-card">
          <div class="pf-card-head"><span class="pf-card-icon"><Icon name="lock" :size="16" /></span><div><h3>修改密码</h3><p>修改成功后全部登录会话立即失效，需要重新登录。</p></div></div>
          <form class="pf-password" @submit.prevent="changePassword">
            <label class="pj-field pf-password-current"><span class="pj-field-label">当前密码</span><input v-model="password.oldPassword" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" required /></label>
            <label class="pj-field"><span class="pj-field-label">新密码</span><input v-model="password.newPassword" :type="showPassword ? 'text' : 'password'" minlength="12" autocomplete="new-password" required />
              <span class="pf-strength" :class="'l' + strength.level"><span></span><span></span><span></span><small>{{ strength.label || '至少 12 位，建议混合大小写、数字与符号' }}</small></span></label>
            <label class="pj-field"><span class="pj-field-label">确认新密码</span><input v-model="password.confirm" :type="showPassword ? 'text' : 'password'" minlength="12" autocomplete="new-password" required /><small v-if="password.confirm && password.confirm !== password.newPassword" class="pj-field-hint error">两次输入不一致</small><small v-else-if="password.confirm" class="pj-field-hint ok">两次输入一致</small></label>
            <div class="pf-form-foot"><label class="ui-switch-label"><input v-model="showPassword" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /><span>显示密码</span></label><button class="primary" :disabled="saving || !passwordReady">{{ saving ? '提交中…' : '修改密码' }}</button></div>
          </form>
        </section>

        <section class="ps-card">
          <div class="pf-card-head"><span class="pf-card-icon"><Icon name="bell" :size="16" /></span><div><h3>站外通知订阅</h3><p>站内通知始终在顶部铃铛展示。这里选择要额外推送到外部渠道的事件；外部消息只含最小摘要，详情需登录查看。</p></div></div>
          <p v-if="loading" role="status" class="muted">正在加载通知订阅…</p>
          <p v-if="loadError" role="alert" class="pj-error">{{ loadError }} <button type="button" class="text-button" style="display:inline-flex;align-items:center;gap:5px" @click="load"><Icon name="refresh" :size="14" /><span>重新加载</span></button></p>
          <div v-if="view && !view.channels.length && !bindings.length" class="pf-empty">
            <span class="pf-empty-icon"><Icon name="bell" :size="22" /></span>
            <strong>暂无可绑定的外部渠道</strong>
            <p>管理员在“系统管理 → 通知配置”中授权个人可用的渠道后，即可在这里订阅。站内通知不受影响。</p>
          </div>
          <template v-else-if="view">
            <div v-for="(b, i) in bindings" :key="b.channelId + b.projectId" class="pf-binding" :class="{ off: !b.enabled }">
              <header>
                <span class="pf-channel"><Icon name="link" :size="15" /><strong>{{ channelName(b.channelId) }}</strong><small>{{ kindLabels[view.channels.find(c => c.id === b.channelId)?.kind || ''] || '' }}{{ b.projectId ? ' · 限定项目' : ' · 全部项目' }}</small></span>
                <span class="pf-binding-actions"><span class="pf-count">已订阅 {{ b.eventKinds.length }} 项</span>
                  <label class="pj-switch" :title="b.enabled ? '已启用' : '已暂停'"><input v-model="b.enabled" type="checkbox" role="switch" :aria-label="'启用 ' + channelName(b.channelId)" /><span class="pj-switch-track"><span></span></span></label>
                  <button type="button" class="icon-button" title="移除" aria-label="移除该渠道" @click="bindings.splice(i, 1)"><Icon name="trash" :size="15" /></button></span>
              </header>
              <div v-for="g in eventGroups" :key="g.label" class="pf-event-group">
                <span class="pf-event-label">{{ g.label }}</span>
                <div class="pf-chips"><button v-for="key in g.keys" :key="key" type="button" class="pf-chip" :aria-pressed="b.eventKinds.includes(key)" :disabled="!b.enabled" @click="toggleEvent(b, key)"><Icon v-if="b.eventKinds.includes(key)" name="check" :size="12" />{{ view.events[key] }}</button></div>
              </div>
            </div>
            <div v-if="unusedChannels.length" class="pf-add"><span>添加渠道</span><button v-for="c in unusedChannels" :key="c.id + c.projectId" class="secondary" type="button" @click="addBinding(c.id, c.projectId)"><Icon name="plus" :size="14" />{{ c.name }}{{ c.projectId ? '（限定项目）' : '' }}</button></div>
            <div class="pf-form-foot"><span :class="['pf-dirty', { on: bindingsDirty }]">{{ bindingsDirty ? '有未保存的修改' : '已与保存的订阅一致' }}</span><button class="primary" :disabled="saving || loading || !!loadError || !bindingsDirty" @click="saveBindings">保存订阅</button></div>
          </template>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 作者：Lethe；创建日期：2026-11-09。个人设置布局：左侧账号概览，右侧安全与通知卡片。 */
.pf{max-width:1180px}
.pf-layout{display:grid;grid-template-columns:300px minmax(0,1fr);gap:20px;align-items:start}
.pf-side{display:flex;flex-direction:column;gap:16px;position:sticky;top:12px}
.pf-main{display:flex;flex-direction:column;gap:16px;min-width:0}
.pf-main .ps-card{margin:0}
.pf-profile{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);padding:24px 20px;text-align:center;background-image:linear-gradient(180deg,var(--accent-soft) 0,var(--accent-soft) 64px,transparent 64px)}
.pf-avatar{display:inline-flex;align-items:center;justify-content:center;width:72px;height:72px;border-radius:50%;background:var(--accent);color:var(--accent-text);font-size:28px;font-weight:600;border:4px solid var(--surface);box-shadow:0 2px 8px rgb(0 0 0 / .08)}
.pf-profile h3{margin:12px 0 2px;font-size:17px;font-weight:600}
.pf-username{margin:0;font-size:12px;color:var(--text-3)}
.pf-roles{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin:12px 0 0}
.pf-role{font-size:12px;padding:2px 10px;border-radius:999px;white-space:nowrap;flex-shrink:0;background:var(--violet-bg);color:var(--violet)}
.pf-role.muted{background:var(--surface-2);color:var(--text-3)}
.pf-stats{display:grid;grid-template-columns:1fr 1fr;margin:18px 0 0;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}
.pf-stats div{padding:12px 0}
.pf-stats div+div{border-left:1px solid var(--border)}
.pf-stats dt{font-size:12px;color:var(--text-4)}
.pf-stats dd{margin:2px 0 0;font-size:18px;font-weight:600;color:var(--text-1)}
.pf-workspaces{text-align:left;margin-top:14px}
.pf-workspaces p{margin:0 0 8px;font-size:12px;color:var(--text-4)}
.pf-ws{display:inline-flex;align-items:center;gap:4px;margin:0 6px 6px 0;padding:3px 8px;border-radius:var(--radius);background:var(--surface-2);font-size:12px;color:var(--text-2)}
.pf-empty-text{font-size:12px;color:var(--text-3)}
.pf-note{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);padding:16px 18px}
.pf-note h4{display:flex;align-items:center;gap:6px;margin:0 0 8px;font-size:13px;font-weight:600;color:var(--text-2)}
.pf-note ul{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px}
.pf-note li{font-size:12px;color:var(--text-3);line-height:1.6}
.pf-performance{display:flex;align-items:center;gap:8px;font-size:13px;flex-wrap:wrap}.pf-performance small{color:var(--text-3);font-size:12px}
.pf-card-head{display:flex;gap:12px;align-items:flex-start;margin:0 0 18px}
.pf-card-head h3{margin:0;font-size:15px;font-weight:600}
.pf-card-head p{margin:4px 0 0;font-size:12px;color:var(--text-3);line-height:1.6}
.pf-card-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;background:var(--accent-soft);color:var(--accent)}
.pf-password{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 20px}
.pf-password-current{grid-column:1 / -1;max-width:420px}
.pf-form-foot{grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px;padding-top:14px;border-top:1px solid var(--border)}
.rm-like-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-2);margin:0;cursor:pointer}
.pf-strength{display:flex;align-items:center;gap:4px}
.pf-strength>span{flex:1;max-width:40px;height:4px;border-radius:999px;background:var(--surface-3)}
.pf-strength small{margin-left:6px;font-size:12px;color:var(--text-4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pf-strength.l1>span:nth-child(1){background:var(--err)}
.pf-strength.l1 small{color:var(--err)}
.pf-strength.l2>span:nth-child(-n+2){background:var(--warn)}
.pf-strength.l2 small{color:var(--warn)}
.pf-strength.l3>span{background:var(--ok)}
.pf-strength.l3 small{color:var(--ok)}
.pj-field-hint.ok{color:var(--ok)}
.pf-empty{display:flex;flex-direction:column;align-items:center;gap:6px;padding:28px 16px;border:1px dashed var(--border-strong);border-radius:var(--radius-lg);text-align:center}
.pf-empty-icon{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%;background:var(--surface-2);color:var(--text-4);margin-bottom:4px}
.pf-empty strong{font-size:13px;font-weight:500;color:var(--text-2)}
.pf-empty p{margin:0;font-size:12px;color:var(--text-3);max-width:420px;line-height:1.6}
.pf-binding{border:1px solid var(--border);border-radius:var(--radius-lg);padding:4px 16px 12px;margin-bottom:12px;transition:opacity .15s}
.pf-binding.off{opacity:.65}
.pf-binding header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--border);margin-bottom:8px}
.pf-channel{display:flex;align-items:center;gap:8px;min-width:0;color:var(--text-3)}
.pf-channel strong{font-size:14px;font-weight:500;color:var(--text-1)}
.pf-channel small{font-size:12px;color:var(--text-4)}
.pf-binding-actions{display:flex;align-items:center;gap:10px}
.pf-count{font-size:12px;color:var(--text-3)}
.pf-event-group{display:grid;grid-template-columns:110px minmax(0,1fr);gap:12px;padding:6px 0;align-items:start}
.pf-event-label{font-size:12px;color:var(--text-3);padding-top:5px}
.pf-chips{display:flex;flex-wrap:wrap;gap:6px}
.pf-chip{display:inline-flex;align-items:center;gap:4px;min-height:0;height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--border-strong);background:var(--surface);color:var(--text-2);font-size:12px;white-space:nowrap;flex-shrink:0}
.pf-chip:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}
.pf-chip[aria-pressed=true]{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:500}
.pf-add{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:4px 0 0}
.pf-add>span{font-size:12px;color:var(--text-3)}
.pf-add .secondary{display:inline-flex;align-items:center;gap:4px}
.pf-dirty{font-size:12px;color:var(--text-4)}
.pf-dirty.on{color:var(--warn);font-weight:500}
@media (max-width:1000px){.pf-layout{grid-template-columns:1fr}.pf-side{position:static}.pf-password{grid-template-columns:1fr}.pf-event-group{grid-template-columns:1fr;gap:4px}}
</style>
