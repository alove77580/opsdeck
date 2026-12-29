<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。
import { ref, watch } from 'vue'
import SpringModal from './SpringModal.vue'
import Icon from './Icon.vue'
import { chatImageURL, type ImagePreview } from './assistantImages'
const props = defineProps<{ image: ImagePreview | null }>()
const emit = defineEmits<{ close: [] }>()
const original = ref(false)
watch(() => props.image, () => { original.value = false })
</script>
<template>
  <SpringModal :open="!!image" :priority="true" @close="emit('close')">
    <section v-if="image" class="modal chat-image-dialog" role="dialog" aria-modal="true" aria-label="图片预览">
      <header><div><strong>图片预览</strong><small>{{ image.name }}</small></div><button type="button" class="text-button" @click="original = !original">{{ original ? '适应窗口' : '原始尺寸' }}</button><button type="button" class="icon-button" aria-label="关闭图片预览" @click="emit('close')"><Icon name="close" :size="20" /></button></header>
      <div class="chat-image-dialog-stage" :class="{ original }"><img :src="chatImageURL(image)" :alt="image.name" /></div>
    </section>
  </SpringModal>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：字号不小于 12px，圆角改用设计令牌。 */
.modal.chat-image-dialog{width:min(1100px,calc(100vw - 32px));max-width:100%;padding:16px;display:flex;flex-direction:column;gap:12px;max-height:calc(100dvh - 32px)}
.chat-image-dialog header{display:flex;align-items:center;gap:16px;flex-shrink:0}
.chat-image-dialog header>div{flex:1;min-width:0}
.chat-image-dialog strong{font-size:14px;font-weight:600}
.chat-image-dialog small{display:block;font-size:12px;color:var(--text-3);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chat-image-dialog-stage{overflow:auto;min-height:0;display:flex;justify-content:center;align-items:center;background:var(--surface-2);border-radius:var(--radius-lg);overscroll-behavior:contain}
.chat-image-dialog-stage img{display:block;max-width:100%;max-height:calc(100dvh - 130px);object-fit:contain}
.chat-image-dialog-stage.original{display:block}
.chat-image-dialog-stage.original img{max-width:none;max-height:none}
@media(max-width:600px){
  .modal.chat-image-dialog{padding:12px;gap:12px}
  .chat-image-dialog header{gap:8px}
}
</style>
