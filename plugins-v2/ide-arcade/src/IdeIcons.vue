<!-- 作者：Lethe；创建日期：2026-12-30。 -->
<script setup lang="ts">
withDefaults(
  defineProps<{
    name: string;
    size?: number;
  }>(),
  { size: 16 }
);
</script>

<template>
  <svg
    class="ide-icon"
    :width="size"
    :height="size"
    viewBox="0 0 16 16"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <!-- 窗口控制按钮 -->
    <template v-if="name === 'win-min'">
      <path d="M3 8.5H13" stroke="currentColor" stroke-width="1.2" stroke-linecap="square" />
    </template>
    <template v-else-if="name === 'win-max'">
      <rect x="3.5" y="3.5" width="9" height="9" stroke="currentColor" stroke-width="1.2" />
    </template>
    <template v-else-if="name === 'win-close'">
      <path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </template>

    <!-- 通用图标 -->
    <template v-else-if="name === 'chevron-right'">
      <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'chevron-down'">
      <path d="M3.5 6L8 10.5L12.5 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'close'">
      <path d="M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'plus'">
      <path d="M8 3V13M3 8H13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'minus'">
      <path d="M3 8H13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="7" cy="7" r="4.25" stroke="currentColor" stroke-width="1.35" />
      <path d="M10.2 10.2L13.2 13.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'settings' || name === 'gear'">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" stroke-width="1.3" />
      <path
        d="M8 1.8V3.2M8 12.8V14.2M1.8 8H3.2M12.8 8H14.2M3.6 3.6L4.6 4.6M11.4 11.4L12.4 12.4M12.4 3.6L11.4 4.6M4.6 11.4L3.6 12.4"
        stroke="currentColor"
        stroke-width="1.3"
        stroke-linecap="round"
      />
      <circle cx="8" cy="8" r="4.6" stroke="currentColor" stroke-width="1.1" stroke-dasharray="2.4 1.8" />
    </template>
    <template v-else-if="name === 'more-vert'">
      <circle cx="8" cy="3.5" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="12.5" r="1.15" fill="currentColor" />
    </template>
    <template v-else-if="name === 'bell'">
      <path
        d="M8 2.2C5.8 2.2 4.3 3.9 4.3 6.2V8.8L3 10.8H13L11.7 8.8V6.2C11.7 3.9 10.2 2.2 8 2.2Z"
        stroke="currentColor"
        stroke-width="1.25"
        stroke-linejoin="round"
      />
      <path d="M6.4 11.2C6.6 12.4 7.2 13.1 8 13.1C8.8 13.1 9.4 12.4 9.6 11.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'folder'">
      <path d="M2 4C2 3.45 2.45 3 3 3H6.2L7.7 4.6H13C13.55 4.6 14 5.05 14 5.6V12C14 12.55 13.55 13 13 13H3C2.45 13 2 12.55 2 12V4Z" stroke="currentColor" stroke-width="1.2" fill="currentColor" fill-opacity="0.14" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'folder-open'">
      <path d="M2 4C2 3.45 2.45 3 3 3H6.2L7.6 4.5H13C13.55 4.5 14 4.95 14 5.5V6.8H3.4L2 12V4Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
      <path d="M3.4 6.8H14L12.7 12.4C12.6 12.75 12.25 13 11.88 13H2.6C2.15 13 1.85 12.58 1.98 12.15L3.4 6.8Z" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'terminal'">
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M4.6 6L6.8 8L4.6 10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M8.2 10H11.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'git' || name === 'branch'">
      <circle cx="5" cy="3.8" r="1.6" stroke="currentColor" stroke-width="1.25" />
      <circle cx="5" cy="12.2" r="1.6" stroke="currentColor" stroke-width="1.25" />
      <circle cx="11.2" cy="5.5" r="1.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M5 5.4V10.6M11.2 7.1C11.2 9.2 9.4 9.8 6.6 10.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'refresh'">
      <path d="M12.6 6.4A5 5 0 1 0 12.9 9.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      <path d="M13 3.4V6.6H9.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'collapse-all'">
      <rect x="3" y="3" width="10" height="10" rx="1.5" stroke="currentColor" stroke-width="1.2" />
      <path d="M5.5 8H10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'expand-all'">
      <rect x="3" y="3" width="10" height="10" rx="1.5" stroke="currentColor" stroke-width="1.2" />
      <path d="M5.5 8H10.5M8 5.5V10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'target'">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.25" />
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" stroke-width="1.25" />
      <path d="M8 1.5V3.5M8 12.5V14.5M1.5 8H3.5M12.5 8H14.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'eye'">
      <path d="M1.8 8C3.2 5.2 5.4 3.8 8 3.8C10.6 3.8 12.8 5.2 14.2 8C12.8 10.8 10.6 12.2 8 12.2C5.4 12.2 3.2 10.8 1.8 8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
      <circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.25" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect x="3.5" y="7" width="9" height="6.2" rx="1.4" stroke="currentColor" stroke-width="1.25" />
      <path d="M5.5 7V5.2C5.5 3.7 6.6 2.6 8 2.6C9.4 2.6 10.5 3.7 10.5 5.2V7" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
      <circle cx="8" cy="10.1" r="0.9" fill="currentColor" />
    </template>
    <template v-else-if="name === 'info'">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M8 7.2V11" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
      <circle cx="8" cy="5.1" r="0.85" fill="currentColor" />
    </template>
    <template v-else-if="name === 'trophy'">
      <path d="M5 2.8H11V6.5C11 8.3 9.7 9.6 8 9.6C6.3 9.6 5 8.3 5 6.5V2.8Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M5 4H3V5.8C3 6.9 3.9 7.6 5 7.6M11 4H13V5.8C13 6.9 12.1 7.6 11 7.6" stroke="currentColor" stroke-width="1.15" />
      <path d="M8 9.6V12.2M5.5 13H10.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'globe'">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.25" />
      <ellipse cx="8" cy="8" rx="2.5" ry="5.6" stroke="currentColor" stroke-width="1.1" />
      <path d="M2.6 6.2H13.4M2.6 9.8H13.4" stroke="currentColor" stroke-width="1.05" />
    </template>
    <template v-else-if="name === 'shield'">
      <path d="M8 2.2L13 4.2V7.8C13 10.7 10.9 12.9 8 13.9C5.1 12.9 3 10.7 3 7.8V4.2L8 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
      <path d="M5.8 8L7.3 9.5L10.3 6.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'pause'">
      <rect x="4.5" y="3.2" width="2.4" height="9.6" rx="0.6" fill="currentColor" />
      <rect x="9.1" y="3.2" width="2.4" height="9.6" rx="0.6" fill="currentColor" />
    </template>
    <template v-else-if="name === 'play-sm'">
      <path d="M5 3.3L12.5 8L5 12.7V3.3Z" fill="currentColor" />
    </template>
    <template v-else-if="name === 'check-circle'">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M5.5 8.1L7.3 9.9L10.8 6.3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'sun'">
      <circle cx="8" cy="8" r="2.7" stroke="currentColor" stroke-width="1.25" />
      <path d="M8 1.8V3.2M8 12.8V14.2M1.8 8H3.2M12.8 8H14.2M3.6 3.6L4.6 4.6M11.4 11.4L12.4 12.4M12.4 3.6L11.4 4.6M4.6 11.4L3.6 12.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'moon'">
      <path d="M12.6 9.8A5.2 5.2 0 1 1 6.2 3.4A4.1 4.1 0 0 0 12.6 9.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
    </template>

    <!-- IntelliJ IDEA 新版界面图标 -->
    <template v-else-if="name === 'idea-logo'">
      <rect x="0.8" y="0.8" width="14.4" height="14.4" rx="2.6" fill="#FE315D" />
      <polygon points="0.8,9.5 15.2,0.8 15.2,15.2 0.8,15.2" fill="#087CFA" />
      <polygon points="0.8,4 9.6,0.8 15.2,8 5.2,15.2" fill="#F97A12" opacity="0.68" />
      <rect x="3.1" y="3.1" width="9.8" height="9.8" rx="1" fill="#18191C" />
      <path d="M5.2 5.2V9.3M4.4 5.2H6M4.4 9.3H6" stroke="#FFFFFF" stroke-width="1.15" stroke-linecap="square" />
      <path d="M9.7 5.2V8.2C9.7 9 9.1 9.5 8.3 9.5C7.7 9.5 7.3 9.2 7 8.8" stroke="#FFFFFF" stroke-width="1.15" stroke-linecap="round" />
      <path d="M4.8 11H9" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="square" />
    </template>
    <template v-else-if="name === 'menu-hamburger'">
      <path d="M2.5 4.2H13.5M2.5 8H13.5M2.5 11.8H13.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'run-play'">
      <path d="M4.2 2.8L12.8 8L4.2 13.2V2.8Z" fill="#57965C" stroke="#57965C" stroke-width="0.9" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'debug-bug'">
      <rect x="5" y="5.5" width="6" height="7" rx="3" stroke="#57965C" stroke-width="1.25" fill="#57965C" fill-opacity="0.18" />
      <path d="M6.4 5.3C6.4 4.1 7.1 3.4 8 3.4C8.9 3.4 9.6 4.1 9.6 5.3" stroke="#57965C" stroke-width="1.2" />
      <path d="M2.5 7.2H5M11 7.2H13.5M2.8 10.6L5 9.8M13.2 10.6L11 9.8M3.3 4.3L5.2 5.9M12.7 4.3L10.8 5.9" stroke="#57965C" stroke-width="1.15" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'build-hammer'">
      <path d="M5.6 3.2L9.4 3.2L11 4.8L8.9 6.9L7.4 5.4L4.2 8.6L2.8 7.2L6 4L5.6 3.2Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" fill="currentColor" fill-opacity="0.18" />
      <path d="M7.6 6.8L13 12.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'translate'">
      <path d="M2.5 4.2H8.5M5.5 2.7V4.2M7.3 4.2C6.8 6.4 5.4 8.2 3.3 9.3M4.2 6.2C4.9 7.3 6 8.3 7.3 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      <path d="M8.6 12.8L10.9 7.2L13.2 12.8M9.3 11.1H12.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'ai-spark'">
      <path d="M8 2L9.4 6.2L13.6 7.6L9.4 9L8 13.2L6.6 9L2.4 7.6L6.6 6.2L8 2Z" fill="#9E7BFF" fill-opacity="0.22" stroke="#9E7BFF" stroke-width="1.2" stroke-linejoin="round" />
      <circle cx="12.6" cy="3.4" r="1" fill="#56A8F5" />
    </template>
    <template v-else-if="name === 'module-box'">
      <path d="M2 4.3C2 3.8 2.4 3.4 2.9 3.4H6.1L7.4 4.8H13.1C13.6 4.8 14 5.2 14 5.7V11.8C14 12.3 13.6 12.7 13.1 12.7H2.9C2.4 12.7 2 12.3 2 11.8V4.3Z" stroke="#6F737A" stroke-width="1.15" fill="#6F737A" fill-opacity="0.2" stroke-linejoin="round" />
      <rect x="9.6" y="8.4" width="4.4" height="4.4" rx="0.6" fill="#3574F0" />
    </template>
    <template v-else-if="name === 'package-icon'">
      <path d="M2 4.2C2 3.7 2.4 3.3 2.9 3.3H6.1L7.5 4.7H13.1C13.6 4.7 14 5.1 14 5.6V11.9C14 12.4 13.6 12.8 13.1 12.8H2.9C2.4 12.8 2 12.4 2 11.9V4.2Z" stroke="#9DA0A8" stroke-width="1.15" fill="#9DA0A8" fill-opacity="0.14" stroke-linejoin="round" />
      <circle cx="8" cy="8.8" r="1.4" fill="#9DA0A8" />
    </template>
    <template v-else-if="name === 'java-class'">
      <circle cx="8" cy="8" r="6" fill="#3574F0" fill-opacity="0.22" stroke="#56A8F5" stroke-width="1.1" />
      <path d="M9.9 6.1C9.5 5.6 8.9 5.3 8.2 5.3C6.8 5.3 5.9 6.4 5.9 8C5.9 9.6 6.8 10.7 8.2 10.7C8.9 10.7 9.5 10.4 9.9 9.9" stroke="#56A8F5" stroke-width="1.4" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'java-interface'">
      <circle cx="8" cy="8" r="6" fill="#57965C" fill-opacity="0.22" stroke="#6AAB73" stroke-width="1.1" />
      <path d="M8 5.2V10.8M6.5 5.2H9.5M6.5 10.8H9.5" stroke="#6AAB73" stroke-width="1.35" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'java-enum'">
      <circle cx="8" cy="8" r="6" fill="#C77DBB" fill-opacity="0.22" stroke="#C77DBB" stroke-width="1.1" />
      <path d="M9.8 5.4H6.4V10.6H9.8M6.4 8H9.3" stroke="#C77DBB" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'java-service'">
      <circle cx="8" cy="8" r="6" fill="#57965C" fill-opacity="0.22" stroke="#6AAB73" stroke-width="1.1" />
      <path d="M9.7 6C9.3 5.5 8.7 5.3 8 5.3C6.9 5.3 6.2 5.8 6.2 6.6C6.2 8.2 9.9 7.6 9.9 9.4C9.9 10.2 9.1 10.8 8 10.8C7.2 10.8 6.5 10.5 6.1 9.9" stroke="#6AAB73" stroke-width="1.3" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'database'">
      <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" stroke="currentColor" stroke-width="1.2" />
      <path d="M3.2 4.2V11.8C3.2 12.8 5.3 13.6 8 13.6C10.7 13.6 12.8 12.8 12.8 11.8V4.2" stroke="currentColor" stroke-width="1.2" />
      <path d="M3.2 8C3.2 9 5.3 9.8 8 9.8C10.7 9.8 12.8 9 12.8 8" stroke="currentColor" stroke-width="1.15" />
    </template>
    <template v-else-if="name === 'services'">
      <circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.2" />
      <path d="M8 2.2V4.1M8 11.9V13.8M2.2 8H4.1M11.9 8H13.8M4 4L5.3 5.3M10.7 10.7L12 12M12 4L10.7 5.3M5.3 10.7L4 12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'problems'">
      <path d="M8 2.4L13.8 12.8H2.2L8 2.4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M8 6.4V9.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      <circle cx="8" cy="11.2" r="0.75" fill="currentColor" />
    </template>
    <template v-else-if="name === 'structure'">
      <rect x="2.6" y="2.8" width="4" height="3.2" rx="0.7" stroke="currentColor" stroke-width="1.15" />
      <rect x="9.4" y="2.8" width="4" height="3.2" rx="0.7" stroke="currentColor" stroke-width="1.15" />
      <rect x="9.4" y="9.8" width="4" height="3.2" rx="0.7" stroke="currentColor" stroke-width="1.15" />
      <path d="M4.6 6V11.4H9.4M4.6 4.4H9.4" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'plugins'">
      <path d="M5.5 3.5C5.5 2.7 6.2 2 7 2C7.8 2 8.5 2.7 8.5 3.5H11.5V6.5C12.3 6.5 13 7.2 13 8C13 8.8 12.3 9.5 11.5 9.5V12.5H3V3.5H5.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'spring-bean'">
      <path d="M13.2 2.8C13.4 7.5 11.3 12.8 5.2 12.8C3.8 12.8 2.9 12.2 2.4 11.4C2.2 6.8 5.2 3.1 10.6 3.1C11.6 3.1 12.5 3 13.2 2.8Z" fill="#6DB33F" fill-opacity="0.28" stroke="#6DB33F" stroke-width="1.15" stroke-linejoin="round" />
      <path d="M4.2 11.2C6.4 9.5 8.8 7.5 11.6 4.4" stroke="#6DB33F" stroke-width="1.15" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'http-endpoint'">
      <circle cx="8" cy="8" r="5.6" fill="#3574F0" fill-opacity="0.2" stroke="#56A8F5" stroke-width="1.1" />
      <ellipse cx="8" cy="8" rx="2.4" ry="5.5" stroke="#56A8F5" stroke-width="1" />
      <path d="M2.6 8H13.4" stroke="#56A8F5" stroke-width="1" />
    </template>
    <template v-else-if="name === 'run-gutter'">
      <path d="M4.5 2.8L12.6 8L4.5 13.2V2.8Z" fill="#57965C" />
    </template>
    <template v-else-if="name === 'commit'">
      <circle cx="8" cy="8" r="2.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M1.8 8H5.4M10.6 8H14.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'endpoints'">
      <path d="M3 5.2L6.2 2.5L9.4 5.2M6.2 2.5V10.5M13 10.8L9.8 13.5L6.6 10.8M9.8 13.5V5.5" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'idea-run-tab'">
      <path d="M4.5 3L12.5 8L4.5 13V3Z" fill="#57965C" stroke="#57965C" stroke-width="0.8" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'idea-project'">
      <path d="M2.2 4.2C2.2 3.6 2.7 3.2 3.2 3.2H6.4L7.8 4.8H12.8C13.3 4.8 13.8 5.2 13.8 5.8V11.8C13.8 12.3 13.3 12.8 12.8 12.8H3.2C2.7 12.8 2.2 12.3 2.2 11.8V4.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'idea-debug-tab'">
      <rect x="5" y="5.6" width="6" height="6.8" rx="3" stroke="currentColor" stroke-width="1.2" />
      <path d="M6.4 5.5C6.4 4.2 7.1 3.4 8 3.4C8.9 3.4 9.6 4.2 9.6 5.5M2.6 7.3H5M11 7.3H13.4M2.9 10.6L5 9.8M13.1 10.6L11 9.8" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'idea-more'">
      <circle cx="3.5" cy="8" r="1.15" fill="currentColor" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.15" fill="currentColor" />
    </template>

    <!-- VS Code 图标 -->
    <template v-else-if="name === 'vscode-logo'">
      <path d="M11.6 1.5L14.3 2.8V13.2L11.6 14.5L5.2 8.7L2.6 10.7L1.4 9.9L3.6 8L1.4 6.1L2.6 5.3L5.2 7.3L11.6 1.5Z" fill="#007ACC" />
      <path d="M11.6 1.5V14.5L14.3 13.2V2.8L11.6 1.5Z" fill="#1F9CF0" />
      <path d="M6.8 8L11.6 4.5V11.5L6.8 8Z" fill="#15202B" fill-opacity="0.35" />
    </template>
    <template v-else-if="name === 'vsc-files'">
      <path d="M5.2 2.5H11.5L13.2 4.2V11.8H5.2V2.5Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
      <path d="M3 4.8V13.5H10.8" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'vsc-search'">
      <circle cx="7" cy="7" r="4.2" stroke="currentColor" stroke-width="1.3" />
      <path d="M10.1 10.1L13.4 13.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'vsc-scm'">
      <circle cx="4.8" cy="3.8" r="1.5" stroke="currentColor" stroke-width="1.2" />
      <circle cx="4.8" cy="12.2" r="1.5" stroke="currentColor" stroke-width="1.2" />
      <circle cx="11.2" cy="5.2" r="1.5" stroke="currentColor" stroke-width="1.2" />
      <path d="M4.8 5.3V10.7M11.2 6.7C11.2 9 8.9 9.5 6.3 10.5" stroke="currentColor" stroke-width="1.2" />
    </template>
    <template v-else-if="name === 'vsc-debug'">
      <path d="M6.2 3.2L12.6 8L6.2 12.8V3.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <circle cx="4.2" cy="11.4" r="1.8" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1" />
    </template>
    <template v-else-if="name === 'vsc-ext'">
      <rect x="2.5" y="7" width="4.4" height="4.4" stroke="currentColor" stroke-width="1.15" />
      <rect x="2.5" y="11.4" width="4.4" height="2.1" stroke="currentColor" stroke-width="1.15" />
      <rect x="6.9" y="7" width="4.4" height="4.4" stroke="currentColor" stroke-width="1.15" />
      <rect x="8.8" y="2.5" width="4.4" height="4.4" stroke="currentColor" stroke-width="1.15" />
    </template>
    <template v-else-if="name === 'vsc-account'">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.2" />
      <circle cx="8" cy="6.4" r="1.8" stroke="currentColor" stroke-width="1.15" />
      <path d="M4.6 12C5.4 10.6 6.6 9.9 8 9.9C9.4 9.9 10.6 10.6 11.4 12" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'vsc-ts'">
      <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="1.6" fill="#3178C6" />
      <path d="M4.2 6.8H8.6M6.4 6.8V11.6" stroke="#FFFFFF" stroke-width="1.35" stroke-linecap="square" />
      <path d="M12.2 7.5C11.9 7 11.3 6.8 10.6 6.8C9.8 6.8 9.2 7.3 9.2 8C9.2 9.4 12.3 8.9 12.3 10.4C12.3 11.2 11.6 11.7 10.6 11.7C9.9 11.7 9.3 11.4 8.9 10.9" stroke="#FFFFFF" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'vsc-error'">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.25" />
      <path d="M5.7 5.7L10.3 10.3M10.3 5.7L5.7 10.3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'vsc-warn'">
      <path d="M8 2.4L13.8 12.8H2.2L8 2.4Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
      <path d="M8 6.4V9.3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
      <circle cx="8" cy="11.1" r="0.7" fill="currentColor" />
    </template>
    <template v-else-if="name === 'vsc-split'">
      <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.2" stroke="currentColor" stroke-width="1.2" />
      <path d="M8 2.8V13.2" stroke="currentColor" stroke-width="1.2" />
    </template>
    <template v-else-if="name === 'vsc-new-file'">
      <path d="M4 2.5H9.6L12.2 5.1V13.5H4V2.5Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
      <path d="M8 7V11M6 9H10" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'vsc-new-folder'">
      <path d="M2 4.2C2 3.7 2.4 3.3 2.9 3.3H6.2L7.5 4.7H13.1C13.6 4.7 14 5.1 14 5.6V12.1C14 12.6 13.6 13 13.1 13H2.9C2.4 13 2 12.6 2 12.1V4.2Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
      <path d="M8 7V10.8M6.1 8.9H9.9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'vsc-remote'">
      <path d="M5.5 4.5L9.5 8L5.5 11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M10.5 11.5L6.5 8L10.5 4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'vsc-copilot'">
      <rect x="2.8" y="4.5" width="10.4" height="7.6" rx="3.4" stroke="currentColor" stroke-width="1.25" />
      <circle cx="6.2" cy="8.3" r="1" fill="currentColor" />
      <circle cx="9.8" cy="8.3" r="1" fill="currentColor" />
      <path d="M8 4.5V2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>

    <!-- Figma / 即时设计图标 -->
    <template v-else-if="name === 'figma-logo'">
      <path d="M5.8 2H8V6H5.8C4.7 6 3.8 5.1 3.8 4C3.8 2.9 4.7 2 5.8 2Z" fill="#F24E1E" />
      <path d="M8 2H10.2C11.3 2 12.2 2.9 12.2 4C12.2 5.1 11.3 6 10.2 6H8V2Z" fill="#FF7262" />
      <path d="M5.8 6H8V10H5.8C4.7 10 3.8 9.1 3.8 8C3.8 6.9 4.7 6 5.8 6Z" fill="#A259FF" />
      <circle cx="10.2" cy="8" r="2" fill="#1ABCFE" />
      <path d="M5.8 10H8V12C8 13.1 7.1 14 6 14C4.8 14 3.8 13.1 3.8 12C3.8 10.9 4.7 10 5.8 10Z" fill="#0ACF83" />
    </template>
    <template v-else-if="name === 'jsd-logo'">
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.4" fill="#3370FF" />
      <path d="M5.2 5.2L10.8 5.2L8.4 8.2H11L6.2 11.4L7.4 8.6H5.2V5.2Z" fill="#FFFFFF" />
    </template>
    <template v-else-if="name === 'tool-move'">
      <path d="M4 2.5L12.2 7.8L8.2 8.7L6.5 12.8L4 2.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" fill="currentColor" fill-opacity="0.16" />
    </template>
    <template v-else-if="name === 'tool-frame' || name === 'layer-frame'">
      <path d="M4.8 2V14M11.2 2V14M2 4.8H14M2 11.2H14" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'tool-artboard'">
      <rect x="4" y="4" width="8" height="8" rx="1" stroke="currentColor" stroke-width="1.2" />
      <path d="M4 1.8V3.2M12 1.8V3.2M1.8 4H3.2M1.8 12H3.2" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" />
    </template>
    <template v-else-if="name === 'tool-rect'">
      <rect x="2.8" y="3.2" width="10.4" height="9.6" rx="1.2" stroke="currentColor" stroke-width="1.25" />
    </template>
    <template v-else-if="name === 'tool-pen'">
      <path d="M8 2.2L12.6 8.6L10.2 13.5H5.8L3.4 8.6L8 2.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M8 2.2V8.2" stroke="currentColor" stroke-width="1.1" />
      <circle cx="8" cy="8.5" r="1.2" fill="currentColor" />
    </template>
    <template v-else-if="name === 'tool-text' || name === 'layer-text'">
      <path d="M3.2 4.2V3H12.8V4.2M8 3V13M6.2 13H9.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'tool-hand'">
      <path d="M5.2 8.2V4.2C5.2 3.7 5.6 3.3 6.1 3.3C6.6 3.3 7 3.7 7 4.2V7.2M7 7.2V3.2C7 2.7 7.4 2.3 7.9 2.3C8.4 2.3 8.8 2.7 8.8 3.2V7.2M8.8 7.2V3.8C8.8 3.3 9.2 2.9 9.7 2.9C10.2 2.9 10.6 3.3 10.6 3.8V7.6M10.6 7.6V5.5C10.6 5 11 4.6 11.5 4.6C12 4.6 12.4 5 12.4 5.5V9.5C12.4 11.8 10.7 13.4 8.4 13.4C6.4 13.4 5.2 12.3 4.2 10.4L3 8.2C2.8 7.7 3 7.1 3.5 6.9C3.9 6.7 4.5 6.9 4.8 7.4L5.2 8.2Z" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'tool-comment'">
      <path d="M3 4.2C3 3.4 3.6 2.8 4.4 2.8H11.6C12.4 2.8 13 3.4 13 4.2V9.5C13 10.3 12.4 10.9 11.6 10.9H6.2L3.5 13.2V10.9C3.2 10.6 3 10.1 3 9.5V4.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'tool-component' || name === 'layer-component'">
      <path d="M8 2.1L10.3 4.4L8 6.7L5.7 4.4L8 2.1Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
      <path d="M11.6 5.7L13.9 8L11.6 10.3L9.3 8L11.6 5.7Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
      <path d="M8 9.3L10.3 11.6L8 13.9L5.7 11.6L8 9.3Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
      <path d="M4.4 5.7L6.7 8L4.4 10.3L2.1 8L4.4 5.7Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'tool-library'">
      <path d="M3.2 2.8H6V13.2H3.2V2.8ZM7.1 2.8H9.8V13.2H7.1V2.8ZM10.9 3.6L13.4 4.3L12.1 13.2L9.8 12.7L10.9 3.6Z" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'layer-autolayout'">
      <rect x="2.6" y="3.2" width="4.4" height="9.6" rx="0.9" stroke="currentColor" stroke-width="1.2" />
      <rect x="9" y="3.2" width="4.4" height="9.6" rx="0.9" stroke="currentColor" stroke-width="1.2" />
    </template>
    <template v-else-if="name === 'layer-vector'">
      <path d="M3 12.2C3.5 7 6.5 3.8 13 3.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      <circle cx="3" cy="12.2" r="1.4" fill="currentColor" />
      <circle cx="13" cy="3.8" r="1.4" fill="currentColor" />
      <path d="M3 12.2L8.4 4.2" stroke="currentColor" stroke-width="1" stroke-dasharray="1.8 1.5" />
    </template>
    <template v-else-if="name === 'layer-page'">
      <path d="M3.8 2.4H9.6L12.4 5.2V13.6H3.8V2.4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M9.6 2.4V5.2H12.4" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'play-proto'">
      <path d="M4.6 3L12.8 8L4.6 13V3Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
    </template>
    <template v-else-if="name === 'design-grid'">
      <rect x="2.5" y="2.5" width="4.4" height="4.4" rx="0.7" stroke="currentColor" stroke-width="1.15" />
      <rect x="9.1" y="2.5" width="4.4" height="4.4" rx="0.7" stroke="currentColor" stroke-width="1.15" />
      <rect x="2.5" y="9.1" width="4.4" height="4.4" rx="0.7" stroke="currentColor" stroke-width="1.15" />
      <rect x="9.1" y="9.1" width="4.4" height="4.4" rx="0.7" stroke="currentColor" stroke-width="1.15" />
    </template>

    <!-- 默认兜底圆点 -->
    <template v-else>
      <circle cx="8" cy="8" r="2.2" fill="currentColor" />
    </template>
  </svg>
</template>

<style scoped>
.ide-icon {
  display: inline-block;
  flex-shrink: 0;
  vertical-align: middle;
}
</style>
