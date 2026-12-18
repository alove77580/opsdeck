<script setup lang="ts">
// 作者：Lethe；创建日期：2026-11-09。
// 可手动填写或键盘选择本人历史名称；读取失败仍允许输入，历史只由成功保存的工作项产生。
import { computed, nextTick, ref, useId, watch } from 'vue'
import { api } from './api'
import Icon from './Icon.vue'
import WorkProjectTag from './WorkProjectTag.vue'

const props = defineProps<{ modelValue: string; projectId: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const id = useId()
const root = ref<HTMLElement | null>(null)
const input = ref<HTMLInputElement | null>(null)
const names = ref<string[]>([])
const expanded = ref(false)
const selected = ref(-1)
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const matches = computed(() => names.value.filter(name => name.toLocaleLowerCase().includes(props.modelValue.trim().toLocaleLowerCase())))
watch([() => props.projectId, retry], async (_, __, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  names.value = []; error.value = ''; loading.value = true
  try {
    const result = await api<string[]>(`/api/projects/${encodeURIComponent(props.projectId)}/work-project-names`, { signal: controller.signal })
    if (!controller.signal.aborted) names.value = result
  } catch (e) { if (!controller.signal.aborted) error.value = (e as Error).message }
  finally { if (!controller.signal.aborted) loading.value = false }
}, { immediate: true })
watch(() => props.modelValue, () => { selected.value = -1 })
watch(selected, async index => { await nextTick(); if (expanded.value && index >= 0) document.getElementById(`${id}-option-${index}`)?.scrollIntoView({ block: 'nearest' }) })
function choose(name: string) { emit('update:modelValue', name); expanded.value = false; input.value?.focus() }
function updateName(event: Event) {
  const value = (event.target as HTMLInputElement).value
  emit('update:modelValue', value)
  expanded.value = names.value.some(name => name.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase()))
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && expanded.value) { event.stopPropagation(); expanded.value = false; return }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault(); expanded.value = true
    if (matches.value.length) selected.value = selected.value < 0 ? (event.key === 'ArrowDown' ? 0 : matches.value.length - 1) : (selected.value + (event.key === 'ArrowDown' ? 1 : -1) + matches.value.length) % matches.value.length
  }
  if (event.key === 'Enter' && expanded.value && selected.value >= 0 && matches.value[selected.value]) {
    event.preventDefault(); choose(matches.value[selected.value]!)
  }
}
function blur(event: FocusEvent) { if (!(event.relatedTarget instanceof Node) || !root.value?.contains(event.relatedTarget)) expanded.value = false }
</script>

<template>
  <div ref="root" class="pj-field work-project-field" @focusout="blur">
    <label :for="id">项目名称 <span class="required-mark">*</span></label>
    <div class="name-entry">
      <input :id="id" ref="input" :value="modelValue" role="combobox" aria-autocomplete="list" :aria-expanded="expanded" :aria-controls="`${id}-options`" :aria-activedescendant="expanded && selected >= 0 ? `${id}-option-${selected}` : undefined" maxlength="80" required placeholder="例如：小程序；可输入或选择历史名称" autocomplete="off" @input="updateName" @keydown="keydown" />
      <button type="button" class="name-history" aria-label="选择历史项目名称" :aria-expanded="expanded" @click="expanded = !expanded; selected = -1"><Icon name="chevron-down" :size="16" /></button>
      <div v-if="expanded" class="name-options">
        <p v-if="loading" role="status">正在读取历史名称…</p>
        <p v-else-if="error" role="alert">历史名称读取失败，可继续手动填写。<button type="button" class="text-button" @click="retry++">重试</button></p>
        <template v-else><p>本人在当前所属项目使用过的名称</p><ul :id="`${id}-options`" role="listbox" aria-label="历史项目名称"><li v-for="(name, index) in matches" :key="name"><button :id="`${id}-option-${index}`" type="button" role="option" :aria-selected="selected === index" @mousedown.prevent @click="choose(name)"><WorkProjectTag :name="name" /></button></li></ul><p v-if="!matches.length">{{ names.length ? '没有匹配项，保存后会记住新名称。' : '输入新名称，成功保存后即可在这里选择。' }}</p></template>
      </div>
    </div>
    <small class="pj-field-hint">必填，最多 80 字；支持新增名称和复用历史名称。</small>
  </div>
</template>

<style scoped>
.work-project-field{position:relative}
.work-project-field>label{display:flex;flex-direction:row;align-items:center;gap:4px;margin:0}
.required-mark{color:var(--err)}
.name-entry{position:relative}
.name-entry>input{width:100%;padding-right:40px}
.name-history{position:absolute;right:1px;top:1px;bottom:1px;width:34px;border-radius:var(--radius);color:var(--text-3);background:var(--surface)}
.name-history:hover{background:var(--surface-2)}
.name-options{position:absolute;top:calc(100% + 4px);left:0;right:0;z-index:6;max-height:240px;overflow:auto;padding:4px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow-pop)}
.name-options p{margin:4px 8px;font-size:12px;color:var(--text-3)}
.name-options ul{list-style:none;margin:0;padding:0}
.name-options li>button{width:100%;justify-content:flex-start;text-align:left;padding:6px 8px;border-radius:var(--radius)}
.name-options li>button:hover,.name-options li>button[aria-selected=true]{background:var(--surface-2)}
</style>
