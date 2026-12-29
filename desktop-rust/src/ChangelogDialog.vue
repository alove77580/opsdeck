<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-28。
import { computed, ref, watch } from 'vue'
import { api } from './api'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'
import { changelogScopes, type ChangelogResponse } from './changelog'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const content = ref<ChangelogResponse | null>(null)
const loading = ref(false)
const error = ref('')
const showDeployments = ref(false)
let generation = 0
// 兼容旧部署日志：按时间逐次核对已生效范围，隐藏重复功能和旧版自动导入的 Git 条目。
const releases = computed(() => {
  const applied = new Map<string, string>()
  return [...(content.value?.releases || [])].reverse().map(release => {
    const scopes = release.mode === 'all' ? ['frontend', 'backend', 'deployment'] : [release.mode, 'deployment']
    const entries = release.entries.filter(entry => {
      if (entry.description.startsWith('来源于 Git 提交记录')) return false
      const signature = JSON.stringify([entry.title, entry.description, entry.category, entry.date, entry.scopes, entry.commit || ''])
      let changed = false
      for (const scope of entry.scopes.filter(scope => scopes.includes(scope))) {
        const key = `${entry.id}:${scope}`
        if (applied.get(key) !== signature) changed = true
        applied.set(key, signature)
      }
      return changed
    })
    return { ...release, entries }
  }).reverse()
})
const featureReleases = computed(() => releases.value.filter(release => release.entries.length > 0))
const visibleReleases = computed(() => showDeployments.value ? releases.value : featureReleases.value)
function releaseTitle(release: ChangelogResponse['releases'][number]) {
  if (/^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(release.version)) return `版本 ${release.version}`
  return release.entries.length ? '功能更新' : '常规部署'
}
const catalogue = computed(() => content.value?.entries || [])
const scopeNames = changelogScopes as Record<string, string>
function scopeName(scope: string) { return scopeNames[scope] || scope }
function time(value: string) { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—' }
watch(() => props.open, async open => {
  const token = ++generation
  if (!open) return
  showDeployments.value = false
  loading.value = true; error.value = ''
  try { const result = await api<ChangelogResponse>('/api/changelog'); if (token === generation) content.value = result }
  catch (reason) { if (token === generation) error.value = (reason as Error).message }
  finally { if (token === generation) loading.value = false }
})
</script>

<template>
  <SpringModal :open="open" @close="emit('close')">
    <section class="modal large changelog-dialog" aria-labelledby="changelog-title">
      <div class="modal-heading"><h2 id="changelog-title">更新日志</h2><button type="button" class="icon-button" aria-label="关闭更新日志" @click="emit('close')"><Icon name="close" /></button></div>
      <div class="changelog-body">
      <p v-if="loading" class="muted" role="status">正在读取更新内容…</p><p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <template v-if="content && !loading && !error">
        <p v-if="content.historyError" class="warning">{{ content.historyError }}</p>
        <template v-if="content.published">
          <div class="changelog-toolbar">
            <p>查看新功能、体验改进与问题修复</p>
            <button type="button" class="secondary" :aria-pressed="showDeployments" @click="showDeployments = !showDeployments">{{ showDeployments ? '只看功能更新' : '全部部署记录' }}</button>
          </div>
          <div v-if="!visibleReleases.length" class="changelog-empty"><strong>暂无新的功能说明</strong><p>程序已完成部署，可切换到全部部署记录查看时间与范围。</p></div>
          <div class="changelog-timeline">
            <article v-for="release in visibleReleases" :key="release.id" :class="['changelog-release', { 'deployment-only': !release.entries.length }]">
              <span class="timeline-dot"></span>
              <div class="release-heading"><strong>{{ releaseTitle(release) }}</strong><span class="release-scope">{{ scopeNames[release.mode] || release.mode }}</span></div>
              <div class="release-meta"><time :datetime="release.deployedAt">{{ time(release.deployedAt) }}</time><span v-if="release.entries.length">{{ release.entries.length }} 项更新</span></div>
              <ul v-if="release.entries.length">
                <li v-for="entry in release.entries" :key="entry.id">
                  <span :class="['change-category', entry.category === '修复' ? 'fix' : entry.category === '新增' ? 'added' : 'improved']">{{ entry.category }}</span>
                  <div><strong>{{ entry.title }}</strong><p>{{ entry.description }}</p><small v-if="entry.pendingScopes?.length" class="partial-change">{{ entry.pendingScopes.map(scopeName).join('、') }}尚未部署，完整功能待部署后生效。</small></div>
                </li>
              </ul>
              <details v-if="release.commit" class="release-details"><summary>构建信息</summary><p>提交 <code>{{ release.commit.slice(0, 8) }}</code></p></details>
            </article>
          </div>
        </template>
        <template v-else><p class="warning">尚无可核验的成功部署记录。以下为当前源码中的更新说明，不代表这些功能已经部署到此服务器。</p><div class="changelog-timeline"><article v-for="entry in catalogue" :key="entry.id" class="changelog-release"><span class="timeline-dot"></span><time>{{ entry.date }} · 构建内容</time><div class="release-heading"><span class="change-category">{{ entry.category }}</span><strong>{{ entry.title }}</strong></div><p class="catalogue-description">{{ entry.description }}</p><small class="release-commit">涉及：{{ entry.scopes.map(scopeName).join('、') }}</small></article></div></template>
      </template>
      </div>
    </section>
  </SpringModal>
</template>

<style scoped>
/* 固定标题与正文滚动区域，功能说明优先，常规部署按需查看。 */
.modal.large.changelog-dialog{width:760px;max-height:min(780px,calc(100dvh - 48px));padding:0;display:flex;flex-direction:column;overflow:hidden}
.changelog-dialog .modal-heading{position:static;margin:0;padding:16px 24px;flex-shrink:0}
.changelog-body{padding:0 24px 24px;overflow-y:auto;min-height:0;scrollbar-gutter:stable}
.changelog-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 0 24px}
.changelog-toolbar p{margin:0;color:var(--text-3);font-size:12px}
.changelog-toolbar button{flex-shrink:0;font-size:12px}
.changelog-timeline{padding-left:5px}
.changelog-release{position:relative;border-left:1px solid var(--border);padding:0 0 28px 22px}
.changelog-release:last-child{padding-bottom:0;border-left-color:transparent}
.timeline-dot{position:absolute;left:-4px;top:7px;width:7px;height:7px;border-radius:50%;background:var(--text-4);outline:4px solid var(--surface)}
.release-heading{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 6px}
.release-heading>strong{font-size:15px;font-weight:600}
.release-scope{font-size:11px;color:var(--text-3);background:var(--surface-2);border-radius:4px;padding:2px 7px}
.release-meta{display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.release-commit{font-size:12px;color:var(--muted)}
.release-commit{margin:4px 0 12px}
.changelog-release ul{margin:16px 0 0;padding:0;list-style:none;display:grid;gap:16px}
.changelog-release li{display:flex;gap:10px;align-items:flex-start}
.changelog-release li>div{min-width:0}
.changelog-release li strong{font-size:13px;font-weight:600;line-height:22px}
.changelog-release li p,.catalogue-description{font-size:13px;color:var(--text-2);line-height:1.75;margin:4px 0 0;overflow-wrap:anywhere}
.change-category{font-size:11px;line-height:22px;color:var(--text-2);background:var(--surface-2);border-radius:4px;padding:0 6px;flex-shrink:0}
.change-category.added{color:var(--ok);background:var(--ok-bg)}
.change-category.fix{color:var(--warn);background:var(--warn-bg)}
.change-category.improved{color:var(--info);background:var(--info-bg)}
.partial-change{display:block;color:var(--warn);font-size:12px;line-height:1.6;margin-top:4px}
.release-details{margin-top:12px;font-size:11px;color:var(--muted)}
.release-details summary{cursor:pointer;width:fit-content}
.release-details p{margin:6px 0 0}
.release-details code{font-size:11px}
.deployment-only{padding-bottom:20px}
.deployment-only .release-heading>strong{font-size:13px;color:var(--text-2)}
.changelog-empty{padding:24px 0 32px;text-align:center;color:var(--text-2);font-size:13px}
.changelog-empty p{color:var(--muted);font-size:12px;line-height:1.6}
.catalogue-description{margin:8px 0}
@media(max-width:600px){.modal.large.changelog-dialog{max-height:calc(100dvh - 24px)}.changelog-dialog .modal-heading{padding:12px 16px}.changelog-body{padding:0 16px 20px}.changelog-toolbar{align-items:flex-start;padding-bottom:20px}.changelog-release{padding-left:16px}.changelog-toolbar p{max-width:160px;line-height:1.6}}
</style>
