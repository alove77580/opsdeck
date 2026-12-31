<script setup lang="ts">
// 作者：Lethe；免费悔棋用尽后，先确认费用再由原游戏执行悔棋。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { HELPER_COSTS } from './economy'
import { GAMES_BY_KEY } from './games'
import './economy.css'

const props = defineProps<{ balance: number; overdue: boolean; busy: boolean; gameKey: string }>()
const emit = defineEmits<{ (event: 'confirm'): void; (event: 'close'): void; (event: 'earn'): void }>()
const dialog = ref<HTMLDialogElement | null>(null)
const cost = HELPER_COSTS.board_undo.single
const disabled = computed(() => props.busy || props.overdue || props.balance < cost)
let opener: HTMLElement | null = null
onMounted(() => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  dialog.value?.showModal()
})
onBeforeUnmount(() => { dialog.value?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }) })
function handleKeydown(event: KeyboardEvent): void {
  if (event.code === 'F9' || (event.code === 'KeyB' && event.altKey && event.shiftKey)) return
  event.stopPropagation()
}
</script>

<template>
  <dialog ref="dialog" class="ec-dialog ec-undo-dialog" aria-labelledby="ec-undo-title" @cancel.prevent="emit('close')" @keydown="handleKeydown">
    <div class="ec-header ec-row"><h2 id="ec-undo-title">确认付费悔棋</h2><button type="button" class="ec-button" @click="emit('close')">取消</button></div>
    <div class="ec-undo-content">
      <p>{{ GAMES_BY_KEY[gameKey]?.short || '当前游戏' }}的本局免费悔棋已用完。</p>
      <div class="ec-confirm"><div class="ec-row"><span>本次扣除</span><strong>{{ cost }} 云豆</strong></div><div class="ec-row"><span>扣费后余额</span><strong>{{ disabled ? '暂不可兑换' : `${balance - cost} 云豆` }}</strong></div></div>
      <p v-if="overdue" class="ec-warning ec-small ec-space">存在逾期借款，结清后才能购买悔棋。</p>
      <p v-else-if="balance < cost" class="ec-warning ec-small ec-space">当前余额 {{ balance }} 云豆，还差 {{ cost - balance }} 云豆。</p>
      <div class="ec-actions"><button type="button" class="ec-button ec-primary" :disabled="disabled" @click="emit('confirm')">确认扣费并悔棋</button><button v-if="overdue || balance < cost" type="button" class="ec-link" @click="emit('earn')">前往云豆中心 →</button></div>
    </div>
  </dialog>
</template>
