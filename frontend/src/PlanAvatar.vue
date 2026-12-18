<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 分套餐差异化头像组件：支持自定义上传头像，并根据 free / pro / team / enterprise 呈现不同光环边框效果。
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  avatar?: string
  name?: string
  plan?: string
  size?: number
  showBadge?: boolean
  editable?: boolean
}>(), {
  avatar: '',
  name: 'U',
  plan: 'free',
  size: 32,
  showBadge: false,
  editable: false,
})

const normalizedPlan = computed(() => {
  const p = (props.plan || 'free').toLowerCase()
  if (p === 'pro' || p === 'team' || p === 'enterprise') return p
  return 'free'
})

const initial = computed(() => (props.name || 'U').trim().slice(0, 1).toUpperCase() || 'U')

const badgeText = computed(() => {
  switch (normalizedPlan.value) {
    case 'pro': return 'PRO'
    case 'team': return 'TEAM'
    case 'enterprise': return 'ENT'
    default: return ''
  }
})

const ringStyle = computed(() => ({
  '--avatar-size': `${props.size}px`,
  '--avatar-ring': props.size >= 44 ? '3px' : '2.5px',
  '--avatar-gap': props.size >= 44 ? '2.5px' : '1.5px',
}))
</script>

<template>
  <span
    class="plan-avatar-wrap"
    :class="[`plan-${normalizedPlan}`, { editable }]"
    :style="ringStyle"
  >
    <span class="plan-avatar-ring" aria-hidden="true"></span>
    <span class="plan-avatar-core">
      <img v-if="avatar" :src="avatar" :alt="name" class="plan-avatar-img" />
      <span v-else class="plan-avatar-initial">{{ initial }}</span>
      <span v-if="editable" class="plan-avatar-edit-mask" aria-hidden="true">更换</span>
    </span>
    <span v-if="showBadge && badgeText" class="plan-avatar-badge">{{ badgeText }}</span>
  </span>
</template>

<style scoped>
.plan-avatar-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--avatar-size) + (var(--avatar-ring) + var(--avatar-gap)) * 2);
  height: calc(var(--avatar-size) + (var(--avatar-ring) + var(--avatar-gap)) * 2);
  border-radius: 999px;
  flex-shrink: 0;
  vertical-align: middle;
}

.plan-avatar-ring {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  pointer-events: none;
}

.plan-avatar-core {
  position: relative;
  z-index: 1;
  width: var(--avatar-size);
  height: var(--avatar-size);
  border-radius: 999px;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, #2563eb, #6366f1);
  color: #fff;
  font-weight: 700;
  font-size: calc(var(--avatar-size) * 0.44);
  line-height: 1;
  box-shadow: 0 0 0 var(--avatar-gap) #0d1221;
}

.plan-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.plan-avatar-initial {
  user-select: none;
}

/* 免费版 Free：简约细边框 */
.plan-free .plan-avatar-ring {
  background: rgba(148, 163, 184, 0.35);
}

/* 专业版 Pro：类似 Google One 的五彩渐变流光环 */
.plan-pro .plan-avatar-ring {
  background: conic-gradient(
    from 0deg,
    #4285f4 0deg,
    #34a853 90deg,
    #fbbc05 180deg,
    #ea4335 270deg,
    #a855f7 325deg,
    #4285f4 360deg
  );
  box-shadow: 0 0 12px rgba(66, 133, 244, 0.32);
  animation: plan-ring-spin 6s linear infinite;
}

/* 团队版 Team：极光青紫霓虹双色星环 */
.plan-team .plan-avatar-ring {
  background: conic-gradient(
    from 45deg,
    #06b6d4 0deg,
    #3b82f6 110deg,
    #8b5cf6 210deg,
    #ec4899 300deg,
    #06b6d4 360deg
  );
  box-shadow: 0 0 14px rgba(139, 92, 246, 0.38);
  animation: plan-ring-spin 5s linear infinite;
}

/* 企业版 Enterprise：黑金流光尊享边框 */
.plan-enterprise .plan-avatar-ring {
  background: conic-gradient(
    from 30deg,
    #fef3c7 0deg,
    #f59e0b 75deg,
    #78350f 150deg,
    #fde68a 225deg,
    #d97706 300deg,
    #fef3c7 360deg
  );
  box-shadow: 0 0 15px rgba(245, 158, 11, 0.45);
  animation: plan-ring-spin 7s linear infinite;
}

.plan-enterprise .plan-avatar-core {
  background: linear-gradient(135deg, #1f1a10, #452e0d);
  color: #fde68a;
}

.plan-avatar-badge {
  position: absolute;
  bottom: -4px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.04em;
  line-height: 1.3;
  white-space: nowrap;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
}

.plan-pro .plan-avatar-badge {
  background: linear-gradient(90deg, #3b82f6, #8b5cf6);
  color: #fff;
}

.plan-team .plan-avatar-badge {
  background: linear-gradient(90deg, #06b6d4, #6366f1);
  color: #fff;
}

.plan-enterprise .plan-avatar-badge {
  background: linear-gradient(90deg, #f59e0b, #fef3c7);
  color: #2b1903;
}

.plan-avatar-edit-mask {
  position: absolute;
  inset: 0;
  background: rgba(8, 12, 22, 0.62);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  display: grid;
  place-items: center;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.plan-avatar-wrap.editable:hover .plan-avatar-edit-mask {
  opacity: 1;
}

@keyframes plan-ring-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .plan-avatar-ring {
    animation: none !important;
  }
}
</style>
