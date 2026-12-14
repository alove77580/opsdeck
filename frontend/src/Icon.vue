<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-12。
defineProps<{ name: string; size?: number }>()
const paths: Record<string, string> = {
  book: 'M12 5c-3-2-7-2-10-1v15c3-1 7-1 10 1 M12 5c3-2 7-2 10-1v15c-3-1-7-1-10 1V5 M5 8h4 M15 8h4',
  topology: 'M9 2h6v6H9z M2 16h6v6H2z M16 16h6v6h-6z M12 8v4 M5 16v-4h14v4',
  database: 'M21 6c0 2-4 4-9 4s-9-2-9-4 4-4 9-4 9 2 9 4 M3 6v12c0 2 4 4 9 4s9-2 9-4V6 M3 12c0 2 4 4 9 4s9-2 9-4',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  volume: 'M11 4L6 8H3v8h3l5 4z M15 8a6 6 0 0 1 0 8 M18 5a10 10 0 0 1 0 14',
  sparkles: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z M20 2v4 M18 4h4',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  list: 'M8 5h13 M8 12h13 M8 19h13 M3 5h.01 M3 12h.01 M3 19h.01',
  'arrow-up': 'M12 21V3 M5 10l7-7 7 7',
  'arrow-down': 'M12 3v18 M5 14l7 7 7-7',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  home: 'M3 10l9-7 9 7v10H3z M9 20v-7h6v7',
  server: 'M4 3h16v7H4z M4 14h16v7H4z M7 6h.01 M7 17h.01 M11 6h6 M11 17h6',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M3 12h18 M12 3c5 5 5 13 0 18 M12 3c-5 5-5 13 0 18',
  box: 'M12 3l9 5-9 5-9-5z M3 8v9l9 5 9-5V8 M12 13v9',
  package: 'M4 7h16v14H4z M3 3h18v4H3z M10 11h4',
  history: 'M3 11a9 9 0 1 1 2 7 M3 4v7h7 M12 7v5l3 2',
  settings: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  plus: 'M12 5v14 M5 12h14',
  upload: 'M12 16V3 M7 8l5-5 5 5 M4 15v6h16v-6',
  download: 'M12 3v13 M7 11l5 5 5-5 M4 17v4h16v-4',
  check: 'M5 12l4 4L19 6',
  refresh: 'M20 7a9 9 0 0 0-15-1L3 9 M3 3v6h6 M4 17a9 9 0 0 0 15 1l2-3 M21 21v-6h-6',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  shield: 'M12 3l8 3v6c0 5-8 10-8 10S4 17 4 12V6z M8 12l3 3 5-6',
  terminal: 'M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4',
  close: 'M6 6l12 12 M18 6L6 18',
  logout: 'M10 4H4v16h6 M10 12h11 M17 8l4 4-4 4',
  folder: 'M3 6h7l2 3h9v12H3z',
  // 2026-11-03：侧栏分组与折叠所需图标。
  script: 'M14 3H6v18h12V7z M14 3v4h4 M9 13l-2 2 2 2 M15 13l2 2-2 2',
  archive: 'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
  cpu: 'M7 7h10v10H7z M10 10h4v4h-4z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
  'panel-left': 'M3 4h18v16H3z M9 4v16',
  'chevron-down': 'M6 9l6 6 6-6',
  // 2026-11-04：登录页输入框前置图标。
  user: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8 M4 21c0-4 4-6 8-6s8 2 8 6',
  lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4 M12 15v2',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  'eye-off': 'M3 3l18 18 M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 4 M6.6 6.6C3.8 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 5.4-1.6 M9.9 9.9a3 3 0 0 0 4.2 4.2',
}
</script>
<template><svg :width="size || 20" :height="size || 20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="paths[name] || paths.box" /></svg></template>
