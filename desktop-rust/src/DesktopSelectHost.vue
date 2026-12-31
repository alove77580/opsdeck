<script setup lang="ts">
import AnchoredPopover from './AnchoredPopover.vue'
// 作者：Lethe；创建日期：2026-12-11。
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
type Choice = { index: number; label: string; disabled: boolean; group: string }
const target = ref<HTMLSelectElement>(), choices = ref<Choice[]>([]), active = ref(-1), panel = ref<HTMLElement>()
const placement = ref<Record<string, string>>({})
let search = '', searchTimer: ReturnType<typeof setTimeout> | undefined
function close(restore = true) { const select = target.value; target.value = undefined; if (restore && select?.isConnected) select.focus({ preventScroll: true }) }
function position() {
  const select = target.value
  if (!select?.isConnected || select.disabled) { close(false); return }
  const bounds = select.getBoundingClientRect(), above = bounds.top - 58, below = innerHeight - bounds.bottom - 12
  const height = Math.max(80, Math.min(300, Math.max(above, below)))
  placement.value = { left: Math.max(12, Math.min(bounds.left, innerWidth - Math.max(bounds.width, 180) - 12)) + 'px', width: Math.min(Math.max(bounds.width, 180), innerWidth - 24) + 'px', maxHeight: height + 'px', ...(below >= Math.min(height, 180) ? { top: bounds.bottom + 6 + 'px' } : { bottom: innerHeight - bounds.top + 6 + 'px' }) }
}
async function open(select: HTMLSelectElement) {
  if (select.disabled || select.multiple || select.size > 1) return
  if (target.value === select) { close(); return }
  target.value = select
  choices.value = [...select.options].map((option, index) => ({ index, label: option.label, disabled: option.disabled || option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled, group: option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : '' }))
  active.value = select.selectedIndex
  position(); await nextTick(); panel.value?.focus({ preventScroll: true }); scrollActive()
}
function scrollActive() { void nextTick(() => panel.value?.querySelector<HTMLElement>('[data-active=true]')?.scrollIntoView({ block: 'nearest' })) }
function choose(index: number) {
  const select = target.value, option = select?.options[index]
  if (!select || !option || select.disabled || choices.value[index]?.disabled) return
  if (select.selectedIndex !== index) { select.selectedIndex = index; select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true })) }
  close()
}
function pointerdown(event: PointerEvent) {
  if (event.button !== 0) return
  const select = event.target instanceof Element ? event.target.closest('select') : null
  if (select instanceof HTMLSelectElement && !select.disabled && !select.multiple && select.size <= 1) { event.preventDefault(); event.stopPropagation(); void open(select) }
  else if (target.value && !panel.value?.contains(event.target as Node)) close(false)
}
function keydown(event: KeyboardEvent) {
  if (!target.value) {
    if (event.target instanceof HTMLSelectElement && ['ArrowDown', 'ArrowUp', ' ', 'Enter'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); void open(event.target) }
    return
  }
  if (event.key === 'Tab') { close(); return }
  if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return }
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); choose(active.value); return }
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault(); event.stopPropagation()
    const enabled = choices.value.filter(item => !item.disabled).map(item => item.index)
    let at = enabled.indexOf(active.value)
    at = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : Math.max(0, Math.min(enabled.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))
    active.value = enabled[at] ?? -1; scrollActive()
  } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
    event.preventDefault(); search += event.key.toLocaleLowerCase(); clearTimeout(searchTimer); searchTimer = setTimeout(() => { search = '' }, 600)
    const match = choices.value.find(item => !item.disabled && item.label.toLocaleLowerCase().startsWith(search))
    if (match) { active.value = match.index; scrollActive() }
  }
}
function scroll(event: Event) { if (target.value && !panel.value?.contains(event.target as Node)) close(false) }
onMounted(() => { document.addEventListener('pointerdown', pointerdown, true); document.addEventListener('keydown', keydown, true); document.addEventListener('scroll', scroll, true); window.addEventListener('resize', position); window.addEventListener('blur', blur) })
function blur() { close(false) }
onUnmounted(() => { document.removeEventListener('pointerdown', pointerdown, true); document.removeEventListener('keydown', keydown, true); document.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', position); window.removeEventListener('blur', blur); clearTimeout(searchTimer) })
</script>
<template><Teleport to="body"><AnchoredPopover :anchor="target"><div v-if="target" ref="panel" class="desktop-select-menu" :style="placement" role="listbox" :aria-label="target.getAttribute('aria-label') || '选择选项'" :aria-activedescendant="'desktop-option-' + active" tabindex="-1"><template v-for="(choice, index) in choices" :key="choice.index"><div v-if="choice.group && choice.group !== choices[index - 1]?.group" class="desktop-select-group">{{ choice.group }}</div><div :id="'desktop-option-' + choice.index" role="option" :aria-selected="target.selectedIndex === choice.index" :aria-disabled="choice.disabled" :data-active="active === choice.index" class="desktop-select-option" @pointermove="!choice.disabled && (active = choice.index)" @click="choose(choice.index)"><span>{{ choice.label }}</span><span v-if="target.selectedIndex === choice.index" aria-hidden="true">✓</span></div></template></div></AnchoredPopover></Teleport></template>
