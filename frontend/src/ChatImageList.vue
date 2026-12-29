<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-29。
import Icon from './Icon.vue'
import { chatImageURL, type ImagePreview } from './assistantImages'
defineProps<{ images: ImagePreview[]; removable?: boolean; disabled?: boolean }>()
const emit = defineEmits<{ remove: [id: string]; preview: [image: ImagePreview] }>()
</script>
<template>
  <div v-if="images.length" class="chat-image-list" :aria-label="removable ? '待发送图片' : '消息图片'">
    <figure v-for="image in images" :key="image.id" class="chat-image-item" :class="{ failed: image.state === 'failed' }">
      <button type="button" class="chat-image-preview" :aria-label="`放大查看 ${image.name}`" :title="image.error || image.name" @click="emit('preview', image)"><img :src="chatImageURL(image)" :alt="image.name" loading="lazy" /><span v-if="image.state === 'loading'" class="chat-image-state" role="status"><i class="spinner"></i>处理中</span><span v-else-if="image.state === 'failed'" class="chat-image-state">添加失败</span></button>
      <button v-if="removable" type="button" class="chat-image-remove" :disabled="disabled" :aria-label="`移除 ${image.name}`" title="移除图片" @click="emit('remove', image.id)"><Icon name="close" :size="13" /></button>
    </figure>
  </div>
</template>
<style scoped>
/* 2026-11-04 按重设计方案统一样式：圆角、颜色改用设计令牌。 */
.chat-image-list{display:flex;gap:8px;flex-wrap:wrap;min-width:0;padding:4px}
.chat-image-item{position:relative;width:76px;height:76px;margin:0;flex-shrink:0}
.chat-image-preview{width:100%;height:100%;display:block;padding:2px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);overflow:hidden}
.chat-image-preview img{display:block;width:100%;height:100%;object-fit:cover;border-radius:var(--radius)}
.chat-image-state{position:absolute;inset:auto 2px 2px;display:flex;align-items:center;justify-content:center;gap:4px;padding:4px 0;border-radius:0 0 var(--radius) var(--radius);background:rgb(28 33 41 / .85);color:#fff;font-size:12px;pointer-events:none}
.chat-image-state .spinner{width:10px;height:10px}
.chat-image-remove{position:absolute;right:-4px;top:-4px;width:20px;height:20px;padding:0;border-radius:50%;background:var(--surface);color:var(--text-1);border:2px solid var(--surface);opacity:0;pointer-events:none;transition:opacity var(--d-snap) var(--ease-out)}
.chat-image-item:hover .chat-image-remove,.chat-image-item:focus-within .chat-image-remove{opacity:1;pointer-events:auto}
.chat-image-item.failed .chat-image-preview{border-color:var(--err)}
.chat-image-remove:disabled{opacity:.5}
@media(hover:none),(pointer:coarse){.chat-image-remove{opacity:1;pointer-events:auto}}
@media(prefers-reduced-motion:reduce){.chat-image-remove{transition:none}}
</style>
