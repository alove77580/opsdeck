<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-21。
// 官网社区讨论单页（/community）：展示 GitHub 目标 Star 进度（如 4 / 100），
// 达标后展示后台配置的微信群二维码，未配置时提示“管理员正在创群，请稍等”。
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { locale } from './i18n'
import { officialGithubMeta } from './officialState'

interface CommunityState {
  repository: string
  repoUrl: string
  targetStars: number
  currentStars: number
  unlocked: boolean
  hasGroupImage: boolean
  wechatGroupImage?: string
  wechatGroupHint?: string
}

const isEn = computed(() => locale.value === 'en-US')
const loading = ref(true)
const state = ref<CommunityState>({
  repository: officialGithubMeta.value.repository || 'alove77580/opsdeck',
  repoUrl: officialGithubMeta.value.url || 'https://github.com/alove77580/opsdeck',
  targetStars: 100,
  currentStars: officialGithubMeta.value.stars >= 0 ? officialGithubMeta.value.stars : -1,
  unlocked: false,
  hasGroupImage: false,
})

const repoUrl = computed(() => (state.value.repoUrl || officialGithubMeta.value.url || 'https://github.com/alove77580/opsdeck').replace(/\/$/, ''))
const displayStars = computed(() => (state.value.currentStars >= 0 ? state.value.currentStars : (officialGithubMeta.value.stars >= 0 ? officialGithubMeta.value.stars : 0)))
const targetStars = computed(() => Math.max(1, state.value.targetStars || 100))
const remainingStars = computed(() => Math.max(0, targetStars.value - displayStars.value))
const progressPercent = computed(() => Math.min(100, Math.round((displayStars.value / targetStars.value) * 100)))
const isUnlocked = computed(() => state.value.unlocked || displayStars.value >= targetStars.value)

async function loadCommunity() {
  loading.value = true
  try {
    const res = await fetch('/api/public/community', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    state.value = {
      repository: data.repository || state.value.repository,
      repoUrl: data.repoUrl || state.value.repoUrl,
      targetStars: Number(data.targetStars) > 0 ? Number(data.targetStars) : 100,
      currentStars: typeof data.currentStars === 'number' ? data.currentStars : -1,
      unlocked: Boolean(data.unlocked),
      hasGroupImage: Boolean(data.hasGroupImage),
      wechatGroupImage: typeof data.wechatGroupImage === 'string' ? data.wechatGroupImage : '',
      wechatGroupHint: typeof data.wechatGroupHint === 'string' ? data.wechatGroupHint : '',
    }
  } catch {
    // 离线预览或接口不可用时保留默认 100 目标与已有星标缓存。
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadCommunity()
})
</script>

<template>
  <main class="yd-cm-page">
    <section class="yd-cm-hero">
      <span class="yd-cm-eyebrow">{{ isEn ? 'COMMUNITY' : '开源社区' }}</span>
      <h1 class="yd-cm-title">{{ isEn ? 'Community & Discussions' : '社区讨论' }}</h1>
      <p class="yd-cm-lead">
        {{ isEn
          ? 'Star OpsDeck on GitHub to help reach our milestone and unlock the community WeChat group.'
          : '点亮 GitHub Star，一起达成里程碑目标并解锁云舵微信交流群。' }}
      </p>
    </section>

    <section class="yd-cm-goal-card">
      <div class="yd-cm-goal-head">
        <div>
          <span class="yd-cm-goal-label">{{ isEn ? 'STAR MILESTONE' : '微信群解锁进度' }}</span>
          <div class="yd-cm-counter" :aria-label="`${displayStars} / ${targetStars}`">
            <strong>{{ displayStars }}</strong>
            <span class="yd-cm-slash">/</span>
            <span class="yd-cm-target">{{ targetStars }}</span>
            <em class="yd-cm-percent">{{ progressPercent }}%</em>
          </div>
          <p class="yd-cm-sub">
            <template v-if="isUnlocked">
              {{ isEn ? 'Milestone reached! Thank you for supporting OpsDeck.' : '目标 Star 已达成，感谢每一位支持云舵的朋友！' }}
            </template>
            <template v-else>
              {{ isEn
                ? `Goal: ${targetStars} Stars · Current: ${displayStars} · ${remainingStars} more to unlock the WeChat group`
                : `目标 Star ${targetStars} · 当前 Star ${displayStars} · 再获 ${remainingStars} 个 Star 即可解锁微信交流群` }}
            </template>
          </p>
        </div>

        <a
          class="yd-cm-star-btn"
          :href="repoUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Icon name="star" :size="16" class="yd-cm-star-icon" />
          <span>{{ isEn ? 'Star on GitHub' : '前往 GitHub 点 Star' }}</span>
          <Icon name="external" :size="13" />
        </a>
      </div>

      <div class="yd-cm-track" role="progressbar" :aria-valuenow="displayStars" :aria-valuemin="0" :aria-valuemax="targetStars">
        <div class="yd-cm-fill" :style="{ width: `${progressPercent}%` }"></div>
      </div>

      <div class="yd-cm-unlock-panel">
        <template v-if="loading && !isUnlocked && !state.wechatGroupImage">
          <div class="yd-cm-status-box">
            <Icon name="history" :size="20" />
            <span>{{ isEn ? 'Loading community status…' : '正在加载社区进度…' }}</span>
          </div>
        </template>

        <template v-else-if="isUnlocked && state.wechatGroupImage">
          <div class="yd-cm-qr-wrap">
            <div class="yd-cm-qr-frame">
              <img :src="state.wechatGroupImage" :alt="isEn ? 'WeChat group QR code' : '云舵微信交流群二维码'" />
            </div>
            <div class="yd-cm-qr-copy">
              <span class="yd-cm-unlocked-badge">{{ isEn ? 'Unlocked' : '已解锁' }}</span>
              <h2>{{ isEn ? 'Scan to join the WeChat group' : '扫码加入云舵微信交流群' }}</h2>
              <p>{{ state.wechatGroupHint || (isEn ? 'Scan with WeChat to join discussions with developers and users.' : '使用微信扫描二维码即可加入，与其他开发者和运维伙伴交流经验。') }}</p>
            </div>
          </div>
        </template>

        <template v-else-if="isUnlocked">
          <div class="yd-cm-status-box is-pending">
            <span class="yd-cm-status-icon"><Icon name="bell" :size="20" /></span>
            <div>
              <strong>{{ isEn ? 'Admin is creating the group, please wait' : '管理员正在创群，请稍等' }}</strong>
              <p>{{ isEn ? 'The Star milestone has been reached. The QR code will appear here once uploaded.' : '目标 Star 已经达成，管理员上传微信群二维码后会第一时间在此公开。' }}</p>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="yd-cm-status-box">
            <span class="yd-cm-status-icon"><Icon name="lock" :size="20" /></span>
            <div>
              <strong>{{ isEn ? `WeChat group locked (${displayStars} / ${targetStars})` : `微信群暂未解锁（${displayStars} / ${targetStars}）` }}</strong>
              <p>{{ isEn ? 'The QR code will automatically unlock here once GitHub Stars reach the target.' : '当 GitHub 仓库 Star 达到目标后，微信交流群二维码将在此自动公开。' }}</p>
            </div>
          </div>
        </template>
      </div>
    </section>

    <section class="yd-cm-links">
      <a class="yd-cm-link-card" :href="`${repoUrl}/discussions`" target="_blank" rel="noopener noreferrer">
        <span class="yd-cm-link-icon is-violet"><Icon name="globe" :size="18" /></span>
        <div class="yd-cm-link-copy">
          <strong>{{ isEn ? 'GitHub Discussions' : 'GitHub 讨论区' }}</strong>
          <small>{{ isEn ? 'Usage Q&A, tips and open roadmap ideas' : '使用问答、部署经验分享与功能讨论' }}</small>
        </div>
        <Icon name="external" :size="14" class="yd-cm-ext" />
      </a>
      <a class="yd-cm-link-card" :href="`${repoUrl}/issues`" target="_blank" rel="noopener noreferrer">
        <span class="yd-cm-link-icon is-rose"><Icon name="bell" :size="18" /></span>
        <div class="yd-cm-link-copy">
          <strong>{{ isEn ? 'Issues & Feedback' : '问题反馈' }}</strong>
          <small>{{ isEn ? 'Report bugs or track feature requests' : 'Bug 报告、改进建议与进度跟踪' }}</small>
        </div>
        <Icon name="external" :size="14" class="yd-cm-ext" />
      </a>
      <a class="yd-cm-link-card" :href="repoUrl" target="_blank" rel="noopener noreferrer">
        <span class="yd-cm-link-icon is-slate"><Icon name="github" :size="18" /></span>
        <div class="yd-cm-link-copy">
          <strong>{{ isEn ? 'GitHub Repository' : 'GitHub 开源仓库' }}</strong>
          <small>{{ isEn ? 'Browse source code, PRs and releases' : '查看桌面端、后端、Web 与插件全部源码' }}</small>
        </div>
        <Icon name="external" :size="14" class="yd-cm-ext" />
      </a>
    </section>
  </main>
</template>

<style scoped>
.yd-cm-page {
  position: relative;
  z-index: 1;
  width: min(var(--yd-page-max, 1320px), calc(100% - var(--yd-page-gutter, 24px) * 2));
  margin: 0 auto;
  padding: 132px 0 96px;
  box-sizing: border-box;
}

.yd-cm-hero {
  max-width: 720px;
  margin-bottom: 34px;
}

.yd-cm-eyebrow {
  display: inline-block;
  margin-bottom: 12px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #f59e0b;
}

.yd-cm-title {
  margin: 0 0 14px;
  font-size: clamp(34px, 5vw, 52px);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.08;
  color: var(--text);
}

.yd-cm-lead {
  margin: 0;
  font-size: 17px;
  line-height: 1.65;
  color: var(--muted);
}

.yd-cm-goal-card {
  padding: 32px;
  border-radius: 24px;
  border: 1px solid var(--border);
  background: var(--card);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  box-shadow: var(--shadow);
  margin-bottom: 22px;
}

.yd-cm-goal-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 24px;
}

.yd-cm-goal-label {
  display: inline-block;
  margin-bottom: 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--accent);
}

.yd-cm-counter {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  line-height: 1.05;
}

.yd-cm-counter strong {
  font-size: clamp(44px, 6vw, 64px);
  font-weight: 850;
  letter-spacing: -0.04em;
  color: var(--text);
}

.yd-cm-slash {
  font-size: clamp(28px, 4vw, 38px);
  color: var(--muted);
  opacity: 0.6;
}

.yd-cm-target {
  font-size: clamp(28px, 4vw, 38px);
  font-weight: 700;
  color: var(--muted);
}

.yd-cm-percent {
  font-style: normal;
  margin-left: 8px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 700;
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent);
}

.yd-cm-sub {
  margin: 12px 0 0;
  font-size: 14.5px;
  color: var(--muted);
  line-height: 1.6;
}

.yd-cm-star-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 20px;
  border-radius: 999px;
  background: var(--text);
  color: var(--bg);
  text-decoration: none;
  font-size: 14px;
  font-weight: 650;
  white-space: nowrap;
  transition: transform 0.18s var(--ease), opacity 0.18s var(--ease);
}

.yd-cm-star-btn:hover {
  opacity: 0.92;
  transform: translateY(-1px);
}

.yd-cm-star-icon {
  color: #f59e0b;
}

.yd-cm-track {
  width: 100%;
  height: 12px;
  border-radius: 999px;
  background: var(--card-hover);
  border: 1px solid var(--border);
  overflow: hidden;
  margin-bottom: 28px;
}

.yd-cm-fill {
  height: 100%;
  min-width: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2), #f59e0b);
  transition: width 0.55s var(--ease);
}

.yd-cm-unlock-panel {
  border-top: 1px solid var(--border);
  padding-top: 26px;
}

.yd-cm-status-box {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px 22px;
  border-radius: 16px;
  border: 1px dashed var(--border-strong);
  background: color-mix(in srgb, var(--bg-soft) 55%, transparent);
  color: var(--muted);
}

.yd-cm-status-box.is-pending {
  border-color: rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.08);
}

.yd-cm-status-icon {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  background: var(--card-hover);
  color: var(--text);
}

.yd-cm-status-box.is-pending .yd-cm-status-icon {
  background: rgba(245, 158, 11, 0.18);
  color: #f59e0b;
}

.yd-cm-status-box strong {
  display: block;
  margin-bottom: 4px;
  font-size: 16px;
  color: var(--text);
}

.yd-cm-status-box p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--muted);
}

.yd-cm-qr-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 28px;
}

.yd-cm-qr-frame {
  width: 216px;
  height: 216px;
  padding: 12px;
  border-radius: 18px;
  background: #ffffff;
  border: 1px solid var(--border);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.yd-cm-qr-frame img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: 10px;
}

.yd-cm-qr-copy {
  flex: 1;
  min-width: 220px;
}

.yd-cm-unlocked-badge {
  display: inline-block;
  margin-bottom: 10px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  background: rgba(16, 185, 129, 0.16);
  color: #10b981;
}

.yd-cm-qr-copy h2 {
  margin: 0 0 8px;
  font-size: 22px;
  font-weight: 750;
  color: var(--text);
}

.yd-cm-qr-copy p {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.65;
  color: var(--muted);
}

.yd-cm-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.yd-cm-link-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 20px;
  border-radius: 18px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  text-decoration: none;
  backdrop-filter: blur(14px);
  transition: border-color 0.18s var(--ease), background 0.18s var(--ease), transform 0.18s var(--ease);
}

.yd-cm-link-card:hover {
  border-color: var(--border-strong);
  background: var(--card-hover);
  transform: translateY(-2px);
}

.yd-cm-link-icon {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  background: var(--card-hover);
}

.yd-cm-link-icon.is-violet { background: rgba(139, 92, 246, 0.16); color: #a78bfa; }
.yd-cm-link-icon.is-rose { background: rgba(244, 63, 94, 0.16); color: #fb7185; }
.yd-cm-link-icon.is-slate { background: rgba(148, 163, 184, 0.16); color: var(--text); }
:global(.yd-shell[data-theme="light"]) .yd-cm-link-icon.is-violet { color: #7c3aed; }
:global(.yd-shell[data-theme="light"]) .yd-cm-link-icon.is-rose { color: #e11d48; }

.yd-cm-link-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.yd-cm-link-copy strong {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text);
}

.yd-cm-link-copy small {
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.4;
}

.yd-cm-ext {
  color: var(--muted);
  flex-shrink: 0;
}

@media (max-width: 900px) {
  .yd-cm-page {
    padding-top: 108px;
  }
  .yd-cm-goal-card {
    padding: 22px 20px;
  }
  .yd-cm-links {
    grid-template-columns: 1fr;
  }
}
</style>
