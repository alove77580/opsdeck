<script setup lang="ts">
import { time as formatTime } from './format'
// 作者：Lethe；创建日期：2026-10-21。
import Pagination from './Pagination.vue'
import { usePagination } from './usePagination'
import { onMounted, reactive, ref } from 'vue'
import { api, post } from './api'
import type { NotificationChannel } from './types'
import Icon from './Icon.vue'
import SpringModal from './SpringModal.vue'

const props = defineProps<{ admin: boolean }>()
const channels = ref<NotificationChannel[]>([])
const loading = ref(false)
const busy = ref('')
const message = ref('')
const error = ref(false)
const open = ref(false)
const formError = ref('')
const form = reactive({ id: '', name: '', kind: 'bark', enabled: true, onSuccess: true, onFailure: true, replaceConfig: true, endpoint: '', signingSecret: '', headers: '' })
const kinds = [
  { id: 'bark', name: 'Bark', note: '填写包含设备密钥的完整推送地址，支持自建 Bark 服务。', placeholder: 'https://api.day.app/设备密钥' },
  { id: 'webhook', name: '通用 Webhook', note: '以 POST JSON 发送 title、body、data；data 包含任务状态、目标、服务器、操作人和耗时。以 HTTP 2xx 判断接收成功。', placeholder: 'https://你的服务地址/通知接口' },
  { id: 'wecom', name: '微信 · 企业微信机器人', note: '在企业微信群中添加机器人，复制完整 Webhook 地址。', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=机器人密钥' },
  { id: 'serverchan', name: '微信 · Server酱', note: '使用 Server酱提供的完整推送 URL，例如 https://sctapi.ftqq.com/你的SendKey.send。', placeholder: 'https://sctapi.ftqq.com/你的SendKey.send' },
  { id: 'dingtalk', name: '钉钉机器人', note: '复制自定义机器人 Webhook；启用加签时填写签名密钥。关键词安全设置请允许 OpsDeck，IP 白名单需允许本工具服务器。', placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=机器人密钥' },
  { id: 'feishu', name: '飞书机器人', note: '复制自定义机器人 Webhook；开启签名校验时填写签名密钥。关键词安全设置请允许 OpsDeck，IP 白名单需允许本工具服务器。', placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/机器人密钥' },
]
function kindName(kind: string) { return kinds.find(item => item.id === kind)?.name || kind }
const time = (value?: string) => formatTime(value, '尚未发送')
function feedback(value: string, failed = false) { message.value = value; error.value = failed }
async function load() { channels.value = await api<NotificationChannel[]>('/api/notifications') }
async function refresh() {
  loading.value = true
  try { await load() } catch (e) { feedback((e as Error).message, true) } finally { loading.value = false }
}
function edit(channel?: NotificationChannel) {
  Object.assign(form, { id: channel?.id || '', name: channel?.name || '', kind: channel?.kind || 'bark', enabled: channel?.enabled ?? true, onSuccess: channel?.onSuccess ?? true, onFailure: channel?.onFailure ?? true, replaceConfig: !channel, endpoint: '', signingSecret: '', headers: '' })
  formError.value = ''; open.value = true
}
function clearCredentials() { form.endpoint = ''; form.signingSecret = ''; form.headers = '' }
function changeKind() { form.replaceConfig = true; clearCredentials() }
async function save() {
  formError.value = ''; busy.value = 'save'
  try {
    let config
    if (form.replaceConfig) {
      let headers: unknown = {}
      if (form.kind === 'webhook' && form.headers.trim()) {
        try { headers = JSON.parse(form.headers) } catch { throw new Error('自定义请求头需要填写 JSON 对象') }
        if (!headers || Array.isArray(headers) || typeof headers !== 'object' || Object.values(headers).some(value => typeof value !== 'string')) throw new Error('请求头必须是名称与字符串值组成的 JSON 对象')
      }
      config = { endpoint: form.endpoint, signingSecret: ['dingtalk', 'feishu'].includes(form.kind) ? form.signingSecret : '', headers }
    }
    await post('/api/notifications', { id: form.id, name: form.name, kind: form.kind, enabled: form.enabled, onSuccess: form.onSuccess, onFailure: form.onFailure, ...(config ? { config } : {}) })
    open.value = false; clearCredentials(); feedback('通知渠道已保存，将用于之后的发布结果。'); await load()
  } catch (e) { formError.value = (e as Error).message } finally { busy.value = '' }
}
async function toggle(channel: NotificationChannel) {
  busy.value = channel.id
  try {
    await post('/api/notifications', { id: channel.id, name: channel.name, kind: channel.kind, enabled: !channel.enabled, onSuccess: channel.onSuccess, onFailure: channel.onFailure })
    await load(); feedback(channel.enabled ? '已停用自动推送。' : '已启用自动推送。')
  } catch (e) { feedback((e as Error).message, true) } finally { busy.value = '' }
}
async function test(channel: NotificationChannel) {
  busy.value = channel.id; feedback('正在发送测试消息…')
  try { await post(`/api/notifications/${channel.id}/test`); feedback('测试消息已被通知服务接收，请查看接收端。') }
  catch (e) { feedback((e as Error).message, true) }
  finally { busy.value = ''; try { await load() } catch { /* 保留本次测试结果，下次刷新再读取渠道状态。 */ } }
}
async function remove(channel: NotificationChannel) {
  if (!confirm(`删除通知渠道「${channel.name}」？之后将不再向此渠道推送发布结果。`)) return
  busy.value = channel.id
  try { await api(`/api/notifications/${channel.id}`, { method: 'DELETE' }); await load(); feedback('通知渠道已删除。') }
  catch (e) { feedback((e as Error).message, true) } finally { busy.value = '' }
}
onMounted(() => { if (props.admin) void refresh() })
const pagination = usePagination(channels)
</script>

<template>
  <div class="notification-page">
    <div class="section-heading"><div><h2>推送通知</h2></div><button v-if="admin" class="primary" :disabled="!!busy || loading" @click="edit()"><Icon name="plus" />新增通知渠道</button></div>
    <div v-if="!admin" class="panel permission-note"><Icon name="shield" /><div><h3>由管理员管理推送通知</h3><p class="muted">通知配置对全部服务器生效，请联系管理员配置接收渠道。</p></div></div>
    <template v-else>
      <p v-if="message" :class="error ? 'inline-error' : 'notification-feedback'" role="status">{{ message }}</p>
      <div v-if="loading" class="panel empty" role="status">正在读取通知配置…</div>
      <div v-else-if="!channels.length" class="panel empty"><Icon name="bell" :size="24" /><h3>还没有通知渠道</h3><p>支持 Bark、Webhook、企业微信、Server酱、钉钉和飞书，可同时启用多个渠道。</p><button class="secondary" @click="edit()"><Icon name="plus" :size="16" />新增通知渠道</button></div>
      <div v-else class="notification-grid">
        <section v-for="channel in pagination.items" :key="channel.id" class="panel notification-card">
          <div class="notification-heading"><span class="notification-icon"><Icon name="bell" /></span><div><h3>{{ channel.name }}</h3><p>{{ kindName(channel.kind) }}</p></div><span :class="['badge', channel.enabled ? 'green' : 'neutral']">{{ channel.enabled ? '已启用' : '已停用' }}</span></div>
          <div class="notification-events"><span :class="{ muted: !channel.onSuccess }"><Icon :name="channel.onSuccess ? 'check' : 'close'" :size="14" />发布成功</span><span :class="{ muted: !channel.onFailure }"><Icon :name="channel.onFailure ? 'check' : 'close'" :size="14" />失败 / 中断</span></div>
          <div class="notification-result"><small>{{ time(channel.lastAttempt) }}</small><p>{{ channel.lastResult || '保存后可发送测试消息，确认接收端可用。' }}</p></div>
          <div class="notification-actions"><button class="secondary" :disabled="!!busy" @click="test(channel)">{{ busy === channel.id ? '处理中…' : '测试发送' }}</button><button class="text-button" :disabled="!!busy" @click="edit(channel)">编辑</button><button class="text-button" :disabled="!!busy" @click="toggle(channel)">{{ channel.enabled ? '停用' : '启用' }}</button><button class="text-button delete-notification" :disabled="!!busy" @click="remove(channel)">删除</button></div>
        </section>
      </div>
      <Pagination v-model:page="pagination.page" v-model:page-size="pagination.pageSize" :total="pagination.total" label="通知渠道" v-if="!loading" />
      <details class="panel notification-notes"><summary><strong>通知范围与安全说明</strong><small class="muted">点击展开查看推送规则、加密与限流说明</small></summary><p>全局配置适用于网站、JAR、批量发布和恢复旧版。失败后自动恢复、中断待核对均归为失败通知；远端脚本执行不推送。</p><p>消息包含目标、服务器、操作人、结果和总耗时。通知在发布结果保存后独立发送，发送失败不影响发布，可在任务日志和此处查看结果。</p><p>连接地址、密钥与自定义请求头均加密保存，编辑时不回显；更换连接配置需重新填写。测试发送会向该渠道发送真实测试消息。</p><p>通知为即时发送，暂不自动重试或补发；工具重启期间可能遗漏通知，请以发布记录为准。</p></details>
    </template>
    <SpringModal :open="open" :locked="!!busy" @close="open = false" @closed="clearCredentials">
      <form class="modal notification-form" @submit.prevent="save">
        <div class="modal-heading"><h2>{{ form.id ? '编辑通知渠道' : '新增通知渠道' }}</h2><button type="button" class="icon-button" aria-label="关闭" :disabled="!!busy" @click="open = false"><Icon name="close" /></button></div>
        <div class="form-grid"><label>渠道名称<input v-model.trim="form.name" maxlength="60" required placeholder="例如：发布结果提醒" /></label><label>通知方式<select v-model="form.kind" @change="changeKind"><option v-for="kind in kinds" :key="kind.id" :value="kind.id">{{ kind.name }}</option></select></label></div>
        <label class="ui-switch-row"><span><strong>启用自动推送</strong><small>关闭后保留配置但暂停向此渠道推送消息</small></span><input v-model="form.enabled" type="checkbox" role="switch" class="ui-switch" /></label>
        <div class="ui-switch-grid"><label class="ui-switch-row"><span><strong>发布成功 / 恢复完成</strong></span><input v-model="form.onSuccess" type="checkbox" role="switch" class="ui-switch ui-switch-sm" /></label><label class="ui-switch-row"><span><strong>失败 / 自动恢复 / 中断</strong></span><input v-model="form.onFailure" type="checkbox" role="switch" class="ui-switch ui-switch-sm ui-switch-warn" /></label></div>
        <label v-if="form.id" class="ui-switch-row"><span><strong>重新填写连接配置</strong><small>关闭则保留已加密保存的推送地址与密钥</small></span><input v-model="form.replaceConfig" type="checkbox" role="switch" class="ui-switch ui-switch-sm" @change="clearCredentials" /></label>
        <template v-if="form.replaceConfig">
          <label>完整推送地址<input v-model.trim="form.endpoint" type="password" autocomplete="new-password" required :placeholder="kinds.find(kind => kind.id === form.kind)?.placeholder" /></label>
          <p class="muted notification-help">{{ kinds.find(kind => kind.id === form.kind)?.note }}</p>
          <label v-if="['dingtalk', 'feishu'].includes(form.kind)">签名密钥（可选）<input v-model.trim="form.signingSecret" type="password" autocomplete="new-password" placeholder="开启机器人签名校验时填写" /></label>
          <label v-if="form.kind === 'webhook'">自定义请求头（可选，JSON 对象）<textarea v-model="form.headers" rows="3" autocomplete="off" placeholder='{"Authorization":"Bearer 你的令牌"}' /></label>
        </template>
        <p v-else class="muted">已有连接配置已加密保存。保存名称、启停与通知条件时无需重新输入密钥。</p>
        <p v-if="formError" class="inline-error" role="alert">{{ formError }}</p>
        <div class="modal-footer"><button type="button" class="secondary" :disabled="!!busy" @click="open = false">取消</button><button class="primary" :disabled="!!busy">{{ busy === 'save' ? '正在保存…' : '保存渠道' }}</button></div>
      </form>
    </SpringModal>
  </div>
</template>

<style scoped>
/* 2026-11-04 按重设计方案统一样式：卡片压平，图标去色块，颜色改用令牌。 */
.notification-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.notification-card{padding:16px;min-width:0}
.notification-heading{display:flex;align-items:center;gap:12px}
.notification-icon{display:flex;color:var(--text-3)}
.notification-heading>div{min-width:0;flex:1}
.notification-heading h3{margin:0 0 2px;font-size:14px;overflow-wrap:anywhere}
.notification-heading p{margin:0;color:var(--muted);font-size:12px}
.notification-events{display:flex;gap:16px;flex-wrap:wrap;margin:12px 0;color:var(--text-2);font-size:12px}
.notification-events span{display:flex;align-items:center;gap:4px}
.notification-result{border-top:1px solid var(--border);padding-top:12px;min-height:72px}
.notification-result small{color:var(--muted);font-size:12px}
.notification-result p{font-size:12px;margin:4px 0 0;overflow-wrap:anywhere}
.notification-actions{display:flex;align-items:center;gap:16px;margin-top:12px;flex-wrap:wrap}
.notification-actions .secondary{font-size:12px;min-height:var(--control-h-sm);padding:3px 10px}
.delete-notification{margin-left:auto;color:var(--err)}
.notification-notes{margin-top:16px;padding:16px}
.notification-notes h3{font-size:13px;margin-bottom:8px}
.notification-notes p{font-size:12px;color:var(--muted);margin:4px 0}
.notification-form{width:620px}
.notification-options{display:flex;gap:24px;flex-wrap:wrap;margin-bottom:16px}
.notification-help{margin-top:-4px;margin-bottom:16px}
.notification-feedback{padding:8px 12px;color:var(--ok);background:var(--ok-bg);border-radius:var(--radius);font-size:13px}
.permission-note{padding:16px;display:flex;gap:12px}
.permission-note>svg{color:var(--text-3);flex-shrink:0;margin-top:2px}
.permission-note h3{font-size:13px;margin-bottom:4px}
.permission-note p{margin:0}
@media(max-width:1100px){.notification-grid{grid-template-columns:1fr}}
@media(max-width:600px){.notification-card,.notification-notes{padding:12px}.notification-options{gap:0;display:block}}
</style>
