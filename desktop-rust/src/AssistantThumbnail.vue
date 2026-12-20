<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Live2DAvatar from './Live2DAvatar.vue'
import Icon from './Icon.vue'
import { assistantPortraits } from './assistantAppearance'
import { enqueueThumbnail, releaseThumbnail, thumbnailQueue } from './assistantThumbnails'

const props = defineProps<{ model: string }>()
const host = ref<HTMLElement | null>(null)
const failed = ref(false)
const portrait = computed(() => assistantPortraits[props.model])
const active = computed(() => !portrait.value && !failed.value && thumbnailQueue.value[0] === props.model)
let observer: IntersectionObserver | undefined
watch(portrait, value => { if (value) releaseThumbnail(props.model) })
onMounted(() => {
  observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return
    observer?.disconnect()
    if (!portrait.value) enqueueThumbnail(props.model)
  }, { rootMargin: '100px' })
  if (host.value) observer.observe(host.value)
})
onUnmounted(() => { observer?.disconnect(); releaseThumbnail(props.model) })
function unavailable() { failed.value = true; releaseThumbnail(props.model) }
</script>
<template>
  <span ref="host" class="assistant-thumbnail">
    <img v-if="portrait" :src="portrait" alt="" />
    <Live2DAvatar v-else-if="active" :model="model" @ready="releaseThumbnail(model)" @failed="unavailable" />
    <Icon v-else name="sparkles" :size="22" />
  </span>
</template>
<style scoped>
.assistant-thumbnail{display:flex;width:100%;height:100%;align-items:center;justify-content:center}.assistant-thumbnail img{width:100%;height:100%;object-fit:contain}.assistant-thumbnail>svg{color:var(--text-3)}
</style>
