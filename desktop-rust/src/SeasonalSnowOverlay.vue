<script setup lang="ts">
import SeasonalEffectsOverlay from './SeasonalEffectsOverlay.vue'

defineProps<{
  active: boolean
  dark: boolean
  backgroundPalette?: string
}>()
</script>

<template>
  <SeasonalEffectsOverlay
    :active="active"
    :dark="dark"
    :background-palette="backgroundPalette"
    preset="snow"
    class="seasonal-snow-canvas"
  />
</template>
