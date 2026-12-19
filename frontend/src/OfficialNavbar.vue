<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 全站统一居中悬浮毛玻璃胶囊导航栏：供官网首页、插件市场、个人控制台与商业管理后台共享，切换零刷新。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import PlanAvatar from './PlanAvatar.vue'
import AnnouncementCenter from './AnnouncementCenter.vue'
import { formatStarCount, messages, toggleLocale } from './i18n'
import {
  navigateOfficial,
  officialCanAdmin,
  officialCloudInfo,
  officialGithubMeta,
  officialHomeTab,
  officialLoggingOut,
  officialPlan,
  officialPluginsCount,
  officialRoute,
  officialTheme,
  officialUser,
  openOfficialAuth,
  logoutOfficialSession,
  toggleOfficialTheme,
} from './officialState'

const emit = defineEmits<{
  enterWeb: []
  prefetch: [route: 'console' | 'admin']
}>()

const t = computed(() => messages.value)
const accountMenuOpen = ref(false)
const mobileMenuOpen = ref(false)
const isScrolled = ref(false)
const accountMenuRef = ref<HTMLElement | null>(null)
const navWrapRef = ref<HTMLElement | null>(null)

const starText = computed(() => formatStarCount(officialGithubMeta.value.stars))
const planBadgeText = computed(() => {
  const map: Record<string, string> = { free: 'Free', pro: 'Pro', team: 'Team', enterprise: 'Enterprise' }
  return map[officialPlan.value] || officialPlan.value.toUpperCase()
})

function goHome(tab: 'home' | 'plugins' = 'home', anchor?: string) {
  mobileMenuOpen.value = false
  accountMenuOpen.value = false
  navigateOfficial('home', { homeTab: tab, anchor })
}

function goPage(target: 'pricing' | 'console' | 'admin') {
  mobileMenuOpen.value = false
  accountMenuOpen.value = false
  navigateOfficial(target)
}

async function handleLogout() {
  accountMenuOpen.value = false
  mobileMenuOpen.value = false
  await logoutOfficialSession()
}

function onDocClick(e: MouseEvent) {
  const target = e.target as Node | null
  if (accountMenuOpen.value && accountMenuRef.value && target && !accountMenuRef.value.contains(target)) {
    accountMenuOpen.value = false
  }
  if (mobileMenuOpen.value && navWrapRef.value && target && !navWrapRef.value.contains(target)) {
    mobileMenuOpen.value = false
  }
}

function onScroll() {
  isScrolled.value = window.scrollY > 24
}

onMounted(() => {
  onScroll()
  document.addEventListener('click', onDocClick)
  window.addEventListener('scroll', onScroll, { passive: true })
})
onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('scroll', onScroll)
})
</script>

<template>
  <header ref="navWrapRef" class="yd-nav-wrap" :class="{ scrolled: isScrolled }" @keydown.esc="accountMenuOpen = false; mobileMenuOpen = false">
    <nav class="yd-nav" :aria-label="t.nav.aria">
      <a class="yd-brand" href="/" @click.prevent="goHome('home')">
        <span class="yd-brand-dot"><Icon name="compass" :size="15" /></span>
        <strong>{{ t.brand }}</strong>
      </a>

      <div class="yd-nav-links">
        <a
          href="/"
          :class="{ active: officialRoute === 'home' && officialHomeTab === 'home' }"
          @click.prevent="goHome('home')"
        >{{ t.nav.home }}</a>
        <a href="/#features" @click.prevent="goHome('home', 'features')">{{ t.nav.features }}</a>
        <a href="/#downloads" @click.prevent="goHome('home', 'downloads')">{{ t.nav.downloads }}</a>
        <button
          type="button"
          class="yd-nav-tab"
          :class="{ active: officialRoute === 'home' && officialHomeTab === 'plugins' }"
          @click="goHome('plugins')"
        >
          <span>{{ t.nav.plugins }}</span>
          <em v-if="officialPluginsCount" class="yd-nav-count">{{ officialPluginsCount }}</em>
        </button>
        <a
          href="/pricing"
          :class="{ active: officialRoute === 'pricing' }"
          @click.prevent="goPage('pricing')"
        >{{ t.nav.pricing }}</a>
      </div>

      <div class="yd-nav-utils">
        <!-- GitHub 星标实时徽章 -->
        <a
          class="yd-gh-pill"
          :href="officialGithubMeta.url"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="t.nav.githubStar"
          :title="`${officialGithubMeta.repository}${starText ? ` ★ ${starText}` : ''}`"
        >
          <Icon name="github" :size="14" />
          <template v-if="starText">
            <Icon name="star" :size="12" class="yd-star-icon" />
            <span class="yd-star-num">{{ starText }}</span>
          </template>
        </a>

        <!-- 中英文切换 -->
        <button
          type="button"
          class="yd-lang-btn"
          :aria-label="t.nav.switchLang"
          :title="t.nav.switchLang"
          @click="toggleLocale"
        >
          <span>{{ t.nav.langShort }}</span>
        </button>

        <!-- 公告小铃铛与首页未读弹窗 -->
        <AnnouncementCenter />

        <!-- 明暗主题切换 -->
        <button
          type="button"
          class="yd-theme-btn"
          :aria-label="officialTheme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark"
          :title="officialTheme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark"
          @click="toggleOfficialTheme($event)"
        >
          <Icon :name="officialTheme === 'dark' ? 'sun' : 'moon'" :size="15" class="yd-theme-icon" />
        </button>

        <!-- 已登录：带套餐光环头像下拉 + 进入工作台 -->
        <template v-if="officialUser">
          <div ref="accountMenuRef" class="yd-account-menu">
            <button
              type="button"
              class="yd-nav-user"
              :class="{ open: accountMenuOpen }"
              :data-plan="officialPlan"
              aria-haspopup="menu"
              :aria-expanded="accountMenuOpen"
              @click.stop="accountMenuOpen = !accountMenuOpen"
              @mouseenter="emit('prefetch', 'console')"
            >
              <PlanAvatar
                :avatar="officialUser.avatar"
                :name="officialUser.name || officialUser.username"
                :plan="officialPlan"
                :size="24"
              />
              <span class="yd-user-name">{{ officialUser.name || officialUser.username }}</span>
              <span v-if="officialPlan !== 'free'" class="yd-nav-plan-chip" :data-plan="officialPlan">{{ planBadgeText }}</span>
              <Icon name="chevron-down" :size="14" class="yd-chevron-icon" />
            </button>
            <div v-if="accountMenuOpen" class="yd-account-dropdown" :data-plan="officialPlan" role="menu">
              <div class="yd-account-summary" :data-plan="officialPlan">
                <PlanAvatar
                  :avatar="officialUser.avatar"
                  :name="officialUser.name || officialUser.username"
                  :plan="officialPlan"
                  :size="36"
                  show-badge
                />
                <div class="yd-account-summary-meta">
                  <strong>{{ officialUser.name || officialUser.username }}</strong>
                  <span class="yd-account-plan">
                    <i class="yd-plan-tag" :data-plan="officialPlan">{{ planBadgeText }}</i>
                    <span>{{ officialUser.email || t.nav.myAccount }}</span>
                  </span>
                </div>
              </div>
              <a
                href="/console"
                role="menuitem"
                :class="{ active: officialRoute === 'console' }"
                @mouseenter="emit('prefetch', 'console')"
                @click.prevent="goPage('console')"
              >
                <Icon name="user" :size="14" />
                <span>{{ t.nav.console }}</span>
              </a>
              <a
                v-if="officialCanAdmin"
                href="/admin"
                role="menuitem"
                class="yd-nav-admin-link"
                :class="{ active: officialRoute === 'admin' }"
                @mouseenter="emit('prefetch', 'admin')"
                @click.prevent="goPage('admin')"
              >
                <Icon name="shield" :size="14" />
                <span>{{ t.nav.admin }}</span>
              </a>
              <div class="yd-dropdown-sep" role="separator"></div>
              <button type="button" class="yd-dropdown-logout" role="menuitem" :disabled="officialLoggingOut" @click="handleLogout">
                <Icon name="logout" :size="14" />
                <span>{{ t.nav.logout }}</span>
              </button>
            </div>
          </div>
          <a href="/web" class="yd-nav-cta" @click.prevent="emit('enterWeb')">
            <span>{{ t.nav.enterWorkbench }}</span>
            <Icon name="arrow" :size="13" />
          </a>
        </template>

        <!-- 未登录：单一【登录 / 注册】按钮 -->
        <template v-else>
          <button type="button" class="yd-nav-cta" @click="openOfficialAuth('login')">
            <span>{{ officialCloudInfo.registrationEnabled ? t.nav.loginRegister : t.nav.loginOnly }}</span>
            <Icon name="arrow" :size="13" />
          </button>
        </template>

        <!-- 移动端折叠按钮 -->
        <button
          type="button"
          class="yd-mobile-toggle"
          :aria-label="mobileMenuOpen ? t.nav.menuClose : t.nav.menuOpen"
          :aria-expanded="mobileMenuOpen"
          @click="mobileMenuOpen = !mobileMenuOpen"
        >
          <Icon :name="mobileMenuOpen ? 'close' : 'menu'" :size="16" />
        </button>
      </div>
    </nav>

    <!-- 移动端抽屉菜单 -->
    <div v-if="mobileMenuOpen" class="yd-mobile-drawer">
      <a href="/" :class="{ active: officialRoute === 'home' && officialHomeTab === 'home' }" @click.prevent="goHome('home')">{{ t.nav.home }}</a>
      <a href="/#features" @click.prevent="goHome('home', 'features')">{{ t.nav.features }}</a>
      <a href="/#downloads" @click.prevent="goHome('home', 'downloads')">{{ t.nav.downloads }}</a>
      <button type="button" :class="{ active: officialRoute === 'home' && officialHomeTab === 'plugins' }" @click="goHome('plugins')">
        <span>{{ t.nav.plugins }}</span>
        <em v-if="officialPluginsCount" class="yd-nav-count">{{ officialPluginsCount }}</em>
      </button>
      <a href="/pricing" :class="{ active: officialRoute === 'pricing' }" @click.prevent="goPage('pricing')">{{ t.nav.pricing }}</a>
      <a :href="officialGithubMeta.url" target="_blank" rel="noopener noreferrer">
        <Icon name="github" :size="14" />
        <span>GitHub{{ starText ? ` ★ ${starText}` : '' }}</span>
      </a>
      <template v-if="officialUser">
        <a href="/console" :class="{ active: officialRoute === 'console' }" @click.prevent="goPage('console')">{{ t.nav.console }}</a>
        <a v-if="officialCanAdmin" href="/admin" :class="{ active: officialRoute === 'admin' }" @click.prevent="goPage('admin')">{{ t.nav.admin }}</a>
        <a href="/web" @click.prevent="mobileMenuOpen = false; emit('enterWeb')">{{ t.nav.enterWorkbench }}</a>
        <button type="button" class="yd-drawer-danger" @click="handleLogout">{{ t.nav.logout }}</button>
      </template>
      <template v-else>
        <button type="button" class="yd-drawer-primary" @click="mobileMenuOpen = false; openOfficialAuth('login')">
          <span>{{ officialCloudInfo.registrationEnabled ? t.nav.loginRegister : t.nav.loginOnly }}</span>
          <Icon name="arrow" :size="13" />
        </button>
      </template>
    </div>
  </header>
</template>

<style scoped>
.yd-nav-wrap {
  position: fixed;
  top: 16px;
  left: 0;
  right: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 var(--yd-page-gutter, 24px);
  pointer-events: none;
  transition: top 0.28s var(--ease);
}
.yd-nav-wrap.scrolled {
  top: 10px;
}
.yd-nav {
  pointer-events: auto;
  width: min(var(--yd-page-max, 1320px), 100%);
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 16px;
  padding: 7px 10px 7px 16px;
  border-radius: 999px;
  background: var(--nav-bg);
  border: 1px solid var(--nav-border);
  backdrop-filter: blur(22px) saturate(160%);
  -webkit-backdrop-filter: blur(22px) saturate(160%);
  box-shadow: 0 10px 36px rgba(0, 0, 0, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  transition: background-color 0.28s var(--ease), border-color 0.28s var(--ease), box-shadow 0.28s var(--ease), padding 0.28s var(--ease);
  box-sizing: border-box;
}
.yd-nav-wrap.scrolled .yd-nav {
  padding: 6px 10px 6px 16px;
  background: var(--nav-bg-scrolled, var(--nav-bg));
  border-color: var(--border-strong, var(--nav-border));
  box-shadow: 0 16px 44px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.yd-brand {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  text-decoration: none;
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.02em;
  white-space: nowrap;
}
.yd-brand-dot {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, var(--accent), var(--accent-2));
  color: #fff;
  box-shadow: 0 4px 12px color-mix(in srgb, var(--accent) 40%, transparent);
}
.yd-nav-links {
  justify-self: center;
  display: flex;
  align-items: center;
  gap: 4px;
}
.yd-nav-links a,
.yd-nav-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--muted);
  text-decoration: none;
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.18s var(--ease), background 0.18s var(--ease);
}
.yd-nav-links a:hover,
.yd-nav-tab:hover {
  color: var(--text);
  background: var(--card-hover);
}
.yd-nav-links a.active,
.yd-nav-tab.active {
  color: var(--text);
  background: color-mix(in srgb, var(--accent) 16%, var(--card-hover));
  font-weight: 600;
}
.yd-nav-count {
  font-style: normal;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent);
  font-weight: 700;
}
.yd-nav-utils {
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 6px;
}
.yd-gh-pill,
.yd-lang-btn,
.yd-theme-btn,
.yd-nav-cta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 34px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  text-decoration: none;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.18s var(--ease), border-color 0.18s var(--ease), transform 0.18s var(--ease);
}
.yd-gh-pill:hover,
.yd-lang-btn:hover,
.yd-theme-btn:hover {
  background: var(--card-hover);
  border-color: var(--border-strong);
}
.yd-star-icon { color: #f59e0b; }
.yd-star-num { font-variant-numeric: tabular-nums; font-weight: 600; }
.yd-theme-btn {
  width: 34px;
  padding: 0;
  justify-content: center;
}
.yd-theme-btn:hover .yd-theme-icon { transform: rotate(18deg) scale(1.06); }
.yd-theme-icon { transition: transform 0.3s var(--ease); }
.yd-nav-cta {
  background: var(--text);
  color: var(--bg);
  border-color: transparent;
  font-weight: 600;
  padding: 0 14px;
}
.yd-nav-cta:hover { opacity: 0.92; }

/* 已登录账号下拉菜单 */
.yd-account-menu { position: relative; }
.yd-nav-user {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 3px 10px 3px 4px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.2s ease, box-shadow 0.2s ease, background-color 0.2s ease;
}
.yd-nav-user[data-plan="pro"] {
  border-color: rgba(96, 165, 250, 0.5);
  box-shadow: 0 0 14px rgba(66, 133, 244, 0.18);
}
.yd-nav-user[data-plan="team"] {
  border-color: rgba(139, 92, 246, 0.55);
  box-shadow: 0 0 14px rgba(139, 92, 246, 0.22);
}
.yd-nav-user[data-plan="enterprise"] {
  border-color: rgba(245, 158, 11, 0.6);
  background: linear-gradient(135deg, rgba(245, 158, 11, 0.14), rgba(15, 23, 42, 0.65));
  box-shadow: 0 0 16px rgba(245, 158, 11, 0.24);
}
.yd-nav-plan-chip {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.04em;
  line-height: 1.4;
}
.yd-nav-plan-chip[data-plan="pro"] { background: linear-gradient(90deg, #4285f4, #a855f7); color: #fff; }
.yd-nav-plan-chip[data-plan="team"] { background: linear-gradient(90deg, #06b6d4, #6366f1); color: #fff; }
.yd-nav-plan-chip[data-plan="enterprise"] { background: linear-gradient(90deg, #f59e0b, #fef3c7); color: #2b1903; }
.yd-user-name {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.yd-chevron-icon {
  color: var(--muted);
  transition: transform 0.22s var(--ease), color 0.22s var(--ease);
}
.yd-nav-user.open .yd-chevron-icon {
  transform: rotate(180deg);
  color: var(--text);
}
.yd-account-dropdown {
  position: absolute;
  top: calc(100% + 12px);
  right: 0;
  min-width: 248px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 96%, transparent);
  backdrop-filter: blur(18px);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.42);
  z-index: 70;
}
.yd-account-dropdown[data-plan="pro"] { border-color: rgba(96, 165, 250, 0.35); }
.yd-account-dropdown[data-plan="team"] { border-color: rgba(139, 92, 246, 0.38); }
.yd-account-dropdown[data-plan="enterprise"] { border-color: rgba(245, 158, 11, 0.45); }
.yd-account-summary {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 11px;
  border-radius: 11px;
  padding: 10px;
  margin-bottom: 4px;
}
.yd-account-summary[data-plan="pro"] { background: linear-gradient(135deg, rgba(66, 133, 244, 0.14), rgba(168, 85, 247, 0.1)); }
.yd-account-summary[data-plan="team"] { background: linear-gradient(135deg, rgba(6, 182, 212, 0.14), rgba(139, 92, 246, 0.12)); }
.yd-account-summary[data-plan="enterprise"] { background: linear-gradient(135deg, rgba(245, 158, 11, 0.18), rgba(120, 53, 15, 0.16)); }
.yd-account-summary-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.yd-account-summary strong {
  font-size: 13.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.yd-account-plan {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11.5px;
}
.yd-plan-tag {
  font-style: normal;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: var(--card-hover);
  color: var(--text);
}
.yd-plan-tag[data-plan="pro"] { background: rgba(59, 130, 246, 0.22); color: #93c5fd; }
.yd-plan-tag[data-plan="team"] { background: rgba(139, 92, 246, 0.22); color: #c4b5fd; }
.yd-plan-tag[data-plan="enterprise"] { background: rgba(245, 158, 11, 0.22); color: #fcd34d; }
.yd-account-dropdown a,
.yd-account-dropdown button {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--text);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s ease;
}
.yd-account-dropdown a:hover,
.yd-account-dropdown button:hover,
.yd-account-dropdown a.active {
  background: var(--card-hover);
}
.yd-nav-admin-link { color: #f59e0b !important; }
.yd-dropdown-sep {
  height: 1px;
  background: var(--border);
  margin: 4px 6px;
}
.yd-dropdown-logout { color: #f87171 !important; }

.yd-mobile-toggle {
  display: none;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.yd-mobile-drawer {
  pointer-events: auto;
  margin-top: 10px;
  width: min(360px, 100%);
  padding: 10px;
  border-radius: 18px;
  border: 1px solid var(--nav-border);
  background: var(--nav-bg);
  backdrop-filter: blur(22px);
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.38);
}
.yd-mobile-drawer a,
.yd-mobile-drawer button {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 0;
  background: transparent;
  color: var(--text);
  text-decoration: none;
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
}
.yd-mobile-drawer a.active,
.yd-mobile-drawer button.active,
.yd-mobile-drawer a:hover,
.yd-mobile-drawer button:hover {
  background: var(--card-hover);
}
.yd-drawer-primary {
  justify-content: center;
  background: var(--text) !important;
  color: var(--bg) !important;
  font-weight: 600 !important;
  margin-top: 4px;
}
.yd-drawer-danger { color: #f87171 !important; }

@media (max-width: 1480px) {
  /* 1280/1440px 下英文长文案 + Enterprise 登录态右侧较宽，改用 flex 保证间距均衡不挤偏 */
  .yd-nav {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
}

@media (max-width: 1240px) {
  .yd-nav {
    gap: 10px;
  }
  .yd-nav-links a,
  .yd-nav-tab {
    padding: 6px 10px;
    font-size: 13px;
  }
  .yd-nav-plan-chip {
    display: none;
  }
  .yd-user-name {
    max-width: 82px;
  }
}

@media (max-width: 1080px) {
  .yd-gh-pill {
    display: none;
  }
}

@media (max-width: 960px) {
  .yd-nav-links,
  .yd-gh-pill {
    display: none;
  }
  .yd-mobile-toggle {
    display: inline-flex;
  }
}

@media (max-width: 640px) {
  .yd-user-name,
  .yd-nav-plan-chip,
  .yd-chevron-icon {
    display: none;
  }
  .yd-nav-user {
    padding: 3px;
  }
  /* 手机端“进入工作台 / 登录注册”统一收进抽屉，避免 320~375px 宽屏/英文文案挤出胶囊 */
  .yd-nav-cta {
    display: none;
  }
}
</style>
