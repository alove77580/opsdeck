<script setup lang="ts">
// 作者：Lethe；创建日期：2026-12-11。
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { answerDesktopDialog, desktopDialog } from './desktopDialogs'
const panel = ref<HTMLElement>(), input = ref('')
let previous: HTMLElement | null = null
watch(desktopDialog, async value => {
  if (value) {
    previous ||= document.activeElement as HTMLElement
    input.value = value.input || ''
    await nextTick()
    panel.value?.querySelector<HTMLElement>(value.input === undefined ? '[data-cancel]' : 'textarea')?.focus()
  } else { previous?.focus(); previous = null }
})
function close(accepted: boolean) { answerDesktopDialog(accepted ? desktopDialog.value?.input === undefined ? true : input.value : desktopDialog.value?.input === undefined ? false : null) }
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(false) }
  if (event.key !== 'Tab') return
  const items = [...panel.value!.querySelectorAll<HTMLElement>('button,textarea')], first = items[0], last = items.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
onBeforeUnmount(() => { if (desktopDialog.value) close(false) })
</script>
<template>
  <Teleport to="body"><Transition name="liquid-dialog"><div v-if="desktopDialog" class="desktop-confirm-overlay" @keydown="keydown" @click.self="close(false)"><section ref="panel" class="desktop-confirm-panel" role="alertdialog" aria-modal="true" aria-labelledby="desktop-confirm-title" aria-describedby="desktop-confirm-message"><span class="edition-label">云舵</span><h2 id="desktop-confirm-title">{{ desktopDialog.title }}</h2><p id="desktop-confirm-message">{{ desktopDialog.message }}</p><textarea v-if="desktopDialog.input !== undefined" v-model="input" rows="3" aria-label="操作说明"></textarea><footer><button data-cancel class="desktop-secondary" @click="close(false)">取消</button><button class="desktop-primary" @click="close(true)">确认</button></footer></section></div></Transition></Teleport>
</template>
