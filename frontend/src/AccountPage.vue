<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-18。
// 独立账号页面先核对身份，再挂载个人控制台或管理后台。
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import CloudAuthModal from './CloudAuthModal.vue'
const AccountConsole = defineAsyncComponent(() => import('./AccountConsoleModal.vue'))
const CommercialAdmin = defineAsyncComponent(() => import('./CommercialAdminModal.vue'))
const adminPage = location.pathname === '/admin'
const loading = ref(true)
const user = ref<{ username: string; name?: string; role?: string; isSuper?: boolean } | null>(null)
const authOpen = ref(false)
const error = ref('')
const canAdmin = computed(() => !!user.value && (user.value.isSuper || user.value.role === 'admin'))
async function loadAccount() {
  loading.value = true
  error.value = ''
  try {
    const response = await fetch('/api/me', { cache: 'no-store' })
    if (response.status === 401) { user.value = null; return }
    if (!response.ok) throw new Error('账号信息暂时不可用，请重试')
    user.value = await response.json()
  } catch (e) { error.value = (e as Error).message }
  finally { loading.value = false }
}
onMounted(loadAccount)
</script>

<template>
  <div class="account-page">
    <header class="account-header">
      <a class="account-brand" href="/">云舵 <small>OpsDeck</small></a>
      <nav aria-label="账号导航">
        <a href="/console" :class="{ active: !adminPage }">个人控制台</a>
        <a v-if="canAdmin" href="/admin" :class="{ active: adminPage }">管理后台</a>
        <a href="/web">进入工作台 ↗</a>
      </nav>
      <span v-if="user" class="account-user">{{ user.name || user.username }}</span>
    </header>
    <main class="account-content">
      <div class="account-breadcrumb"><a href="/">官网首页</a><span>/</span>{{ adminPage ? '管理后台' : '个人控制台' }}</div>
      <section v-if="loading" class="account-empty">正在加载账号信息…</section>
      <section v-else-if="error" class="account-empty"><p role="alert">{{ error }}</p><button @click="loadAccount">重试</button></section>
      <section v-else-if="!user" class="account-empty">
        <h1>登录你的云舵账号</h1><p>查看自己的订阅、设备权益与授权信息。</p><button @click="authOpen = true">登录账号</button>
      </section>
      <section v-else-if="adminPage && !canAdmin" class="account-empty"><h1>没有访问权限</h1><p>此页面仅对管理员开放。</p><a href="/console">返回个人控制台</a></section>
      <CommercialAdmin v-else-if="adminPage" :open="true" embedded />
      <AccountConsole v-else :open="true" embedded />
    </main>
    <CloudAuthModal :open="authOpen" initial-mode="login" @close="authOpen = false" @success="loadAccount" />
  </div>
</template>

<style scoped>
.account-page { min-height: 100vh; background: #0b101a; color: #e5eaf3; font-family: inherit; }
.account-header { min-height: 80px; display: flex; align-items: center; gap: 40px; padding: 16px max(24px, calc((100vw - 1180px) / 2)); border-bottom: 1px solid #ffffff12; }
.account-brand { font-size: 22px; font-weight: 750; white-space: nowrap; }
.account-brand small { font-size: 12px; color: #8996ad; font-weight: 500; margin-left: 6px; }
.account-header nav { display: flex; gap: 24px; flex: 1; flex-wrap: wrap; }
.account-page a { color: #9eabc1; text-decoration: none; }
.account-page a:hover,.account-page a.active,.account-brand { color: #f2f6ff; }
.account-header nav a.active { color: #9ebcff; }
.account-user { font-size: 13px; color: #a6b3c9; }
.account-content { max-width: 1180px; margin: auto; padding: 32px 24px 80px; }
.account-breadcrumb { display: flex; gap: 12px; color: #cad4e5; font-size: 13px; margin-bottom: 28px; }
.account-empty { padding: 80px 24px; text-align: center; background: #111827; border: 1px solid #ffffff12; border-radius: 20px; }
.account-empty h1 { font-size: 26px; margin: 0 0 16px; }.account-empty p { color: #9eabc1; }
.account-empty button { margin-top: 14px; padding: 12px 24px; background: #4678ed; border: 0; border-radius: 10px; color: white; cursor: pointer; }
@media(max-width: 700px) { .account-header { gap: 18px; flex-wrap: wrap; }.account-header nav { gap: 16px; order: 3; flex-basis: 100%; }.account-user { margin-left: auto; }.account-content { padding: 24px 16px 48px; } }
</style>
