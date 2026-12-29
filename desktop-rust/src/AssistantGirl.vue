<script setup lang="ts">
// 作者：Lethe；创建日期：2026-10-28。2026-11-04 重绘为“柚子”主题 Q 版形象：栗色双马尾、柚子发饰、琥珀渐变眼与柚黄连帽裙。
import { useId } from 'vue'

defineProps<{ waiting?: boolean; waving?: boolean; small?: boolean }>()
// 同一页面会同时出现多个小柚（浮动形象、对话头像、设置预览），渐变 id 必须唯一，
// 否则引用到被 v-show 隐藏实例中的定义时，Chromium 会丢失渐变填充。
const uid = useId()
const paint = (name: string) => `url(#${uid}-${name})`
</script>

<template>
  <svg class="assistant-girl" :class="{ waiting, waving, small }" viewBox="0 0 120 142" fill="none" aria-hidden="true">
    <defs>
      <linearGradient :id="`${uid}-hair`" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8A5638" /><stop offset="1" stop-color="#5B3424" /></linearGradient>
      <linearGradient :id="`${uid}-coat`" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE38A" /><stop offset="1" stop-color="#F6B23E" /></linearGradient>
      <linearGradient :id="`${uid}-iris`" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4A2A1C" /><stop offset=".55" stop-color="#9A5A2E" /><stop offset="1" stop-color="#F0B25A" /></linearGradient>
      <radialGradient :id="`${uid}-yuzu`" cx=".38" cy=".35" r=".7"><stop offset="0" stop-color="#FFF1A8" /><stop offset=".6" stop-color="#FFC93C" /><stop offset="1" stop-color="#EE9A22" /></radialGradient>
      <radialGradient :id="`${uid}-face`" cx=".5" cy=".42" r=".62"><stop offset=".7" stop-color="#FFEDE2" /><stop offset="1" stop-color="#FAD9C8" /></radialGradient>
    </defs>
    <ellipse class="girl-shadow" cx="60" cy="135" rx="25" ry="3.6" fill="#5B3424" fill-opacity=".14" />
    <g class="girl-body">
      <!-- 后发与双马尾：发尾单独成组，便于随身体轻摆 -->
      <path d="M27 64C23 38 38 20 60 20s37 18 33 44c-2 12-5 20-9 24-9 4-39 4-48 0-4-4-7-12-9-24Z" :fill="paint('hair')" />
      <g class="girl-tail-left"><path d="M31 70c-9 4-14 16-12 30 1 7 5 12 9 14-2-6-2-11 0-15 0 6 3 11 8 13-3-7-3-16 0-24 2-6 2-12-5-18Z" :fill="paint('hair')" /><path d="M26 82c-2 6-2 12 0 18" stroke="#B57A55" stroke-width="1.4" stroke-linecap="round" stroke-opacity=".7" /></g>
      <g class="girl-tail-right"><path d="M89 70c9 4 14 16 12 30-1 7-5 12-9 14 2-6 2-11 0-15 0 6-3 11-8 13 3-7 3-16 0-24-2-6-2-12 5-18Z" :fill="paint('hair')" /><path d="M94 82c2 6 2 12 0 18" stroke="#B57A55" stroke-width="1.4" stroke-linecap="round" stroke-opacity=".7" /></g>
      <!-- 腿与小皮鞋 -->
      <path d="M50 112h7v15h-7zM63 112h7v15h-7z" fill="#FFE9DC" stroke="#EDC3AC" stroke-width="1" />
      <path d="M49.5 118.5h8v6.5h-8zM62.5 118.5h8v6.5h-8z" fill="#FFFDF7" stroke="#E8D9C0" stroke-width=".8" /><path d="M49.5 120.5h8M62.5 120.5h8" stroke="#8CC98A" stroke-width="1.2" />
      <path d="M47 128.5c0-3 3-4.5 6.5-4.5s5.5 1.5 5.5 4.5c0 2-3 2.5-6 2.5s-6-.5-6-2.5ZM73 128.5c0-3-3-4.5-6.5-4.5s-5.5 1.5-5.5 4.5c0 2 3 2.5 6 2.5s6-.5 6-2.5Z" fill="#7A4630" />
      <!-- 柚黄连帽裙：帽兜在颈后，白色翻领与叶片领结 -->
      <path d="M41 90c4-7 34-7 38 0l-3 5H44l-3-5Z" fill="#F2A93A" />
      <path d="M45 88c-6 9-10 19-12 28 17 7 37 7 54 0-2-9-6-19-12-28-9-3-21-3-30 0Z" :fill="paint('coat')" />
      <path d="M34 113c17 7 35 7 52 0l1 3c-17 7-37 7-54 0l1-3Z" fill="#FFF8E6" />
      <path d="M50 87l10 10 10-10c-6-2-14-2-20 0Z" fill="#FFF8E6" />
      <path d="M60 97c-6-4-11-2-11 1 2 3 7 3 11-1Zm0 0c6-4 11-2 11 1-2 3-7 3-11-1Z" fill="#6DB36F" />
      <path d="M60 97l-7 0M60 97l7 0" stroke="#3F8E55" stroke-width=".9" stroke-linecap="round" />
      <circle cx="60" cy="97" r="2" fill="#FFC93C" />
      <circle cx="60" cy="105" r="1.4" fill="#E99A2C" /><circle cx="60" cy="111" r="1.4" fill="#E99A2C" />
      <!-- 右臂自然垂放 -->
      <path d="M74 90c6 4 9 10 9 17h-6c0-5-2-9-6-12l3-5Z" :fill="paint('coat')" />
      <circle cx="80" cy="108" r="3.6" fill="#FFE9DC" stroke="#F1C7B0" stroke-width="1" />
      <!-- 脖子与脸 -->
      <path d="M55 82h10v7c-3 2-7 2-10 0v-7Z" fill="#F6CDB8" />
      <path d="M33 58c0-17 12-26 27-26s27 9 27 26c0 17-11 30-27 30S33 75 33 58Z" :fill="paint('face')" />
      <!-- 鬓发与刘海 -->
      <path d="M34 50c-4 10-4 24 1 36 2-8 4-18 4-30l-5-6ZM86 50c4 10 4 24-1 36-2-8-4-18-4-30l5-6Z" :fill="paint('hair')" />
      <path d="M27 62C23 35 40 18 60 18s37 17 33 44c-2-7-4-12-8-17-1 5-5 8-10 9 0-6-3-11-7-14-1 6-6 11-13 12 1-5 0-9-2-12-3 6-8 10-14 12 0-3 1-6 2-8-4 4-6 10-7 18Z" :fill="paint('hair')" />
      <path d="M40 30c7-7 22-9 34-4" stroke="#C88B66" stroke-width="2.6" stroke-linecap="round" stroke-opacity=".75" />
      <path d="M46 26c3-2 6-3 9-3" stroke="#F3C9A6" stroke-width="1.6" stroke-linecap="round" stroke-opacity=".7" />
      <path class="girl-ahoge" d="M61 19c-2-7 1-12 7-13-4 3-5 6-4 9 2-2 5-3 8-2-4 1-7 3-9 7l-2-1Z" :fill="paint('hair')" />
      <!-- 柚子发饰：两侧马尾绑带与刘海小发夹 -->
      <g class="girl-yuzu"><circle cx="31" cy="70" r="5.2" :fill="paint('yuzu')" /><circle cx="29.4" cy="68.4" r="1.4" fill="#fff" fill-opacity=".8" /><path d="M32 65c2-3 6-3 7-1-2 2-5 2-7 1Z" fill="#6DB36F" /></g>
      <g class="girl-yuzu"><circle cx="89" cy="70" r="5.2" :fill="paint('yuzu')" /><circle cx="87.4" cy="68.4" r="1.4" fill="#fff" fill-opacity=".8" /><path d="M88 65c-2-3-6-3-7-1 2 2 5 2 7 1Z" fill="#6DB36F" /></g>
      <path d="M76 33c4-4 10-4 12 0-4 3-9 3-12 0Z" fill="#6DB36F" /><path d="M76 33h11" stroke="#3F8E55" stroke-width=".8" stroke-linecap="round" />
      <circle cx="74.5" cy="35.5" r="3" :fill="paint('yuzu')" />
      <!-- 左臂：打招呼时挥动，画在发饰之上避免被遮挡 -->
      <g class="girl-hand">
        <path d="M47 91c-11-2-20-7-27-14l5-5c6 5 12 8 20 9.5l2 9.5Z" :fill="paint('coat')" />
        <path d="M20 77l5-5" stroke="#FFF8E6" stroke-width="2.2" stroke-linecap="round" />
        <path transform="translate(-12 0)" d="M30.5 74.5c-2-2-2-6 0-8 1-1 2.5-.5 2.5 1v-3c0-1.5 2-2 2.7-.5l.6 2.2c.4-1.5 2.4-1.4 2.6.2.3 2.6-.6 6.2-2.7 8.2-2 1.6-4.2 1.4-5.7-.1Z" fill="#FFE9DC" stroke="#F1C7B0" stroke-width="1" />
      </g>
      <!-- 眉、眼、腮红与嘴 -->
      <path d="M43 50.5c2.5-1.2 5-1.4 7.5-.8M77 50.5c-2.5-1.2-5-1.4-7.5-.8" stroke="#6E4532" stroke-width="1.5" stroke-linecap="round" />
      <g class="girl-eyes">
        <ellipse cx="47.5" cy="62" rx="5.6" ry="7" fill="#fff" /><ellipse cx="72.5" cy="62" rx="5.6" ry="7" fill="#fff" />
        <ellipse cx="47.8" cy="62.6" rx="4.7" ry="6.3" :fill="paint('iris')" /><ellipse cx="72.2" cy="62.6" rx="4.7" ry="6.3" :fill="paint('iris')" />
        <ellipse cx="47.8" cy="62" rx="2.1" ry="3" fill="#2B1710" /><ellipse cx="72.2" cy="62" rx="2.1" ry="3" fill="#2B1710" />
        <circle cx="46" cy="59.4" r="1.9" fill="#fff" /><circle cx="70.4" cy="59.4" r="1.9" fill="#fff" />
        <circle cx="49.6" cy="65.6" r=".9" fill="#fff" fill-opacity=".85" /><circle cx="74" cy="65.6" r=".9" fill="#fff" fill-opacity=".85" />
        <path d="M41 58.5c3-4.4 10-4.8 13.6-.6M79 58.5c-3-4.4-10-4.8-13.6-.6" stroke="#3A2018" stroke-width="2.2" stroke-linecap="round" />
        <path d="M41 58.5l-2.2-1.4M79 58.5l2.2-1.4" stroke="#3A2018" stroke-width="1.5" stroke-linecap="round" />
      </g>
      <ellipse cx="40.5" cy="71" rx="5" ry="2.6" fill="#FF9C8A" fill-opacity=".5" /><ellipse cx="79.5" cy="71" rx="5" ry="2.6" fill="#FF9C8A" fill-opacity=".5" />
      <path d="M38.5 70.5l1-1.6M41.5 70.5l1-1.6M78 70.5l1-1.6M81 70.5l1-1.6" stroke="#F07E6E" stroke-width=".8" stroke-linecap="round" stroke-opacity=".6" />
      <circle cx="60" cy="68.5" r=".7" fill="#E3A792" />
      <path class="girl-mouth" d="M56.5 73c1.6 3.6 5.4 3.6 7 0-2.3.8-4.7.8-7 0Z" fill="#C9665B" stroke="#B5554B" stroke-width=".8" stroke-linejoin="round" />
    </g>
    <g v-if="waiting" class="girl-thinking"><circle cx="96" cy="14" r="2.6" fill="#FFC93C" /><circle cx="104" cy="9" r="3.2" fill="#6DB36F" /><circle cx="113" cy="6" r="3.8" fill="#F6B23E" /></g>
    <g v-if="waving" class="girl-sparkle"><path d="M98 34l1.6-4 1.6 4 4 1.6-4 1.6-1.6 4-1.6-4-4-1.6 4-1.6Z" fill="#FFC93C" /><path d="M14 40l1-2.6 1 2.6 2.6 1-2.6 1-1 2.6-1-2.6-2.6-1 2.6-1Z" fill="#F6B23E" /></g>
  </svg>
</template>

<style scoped>
.assistant-girl{display:block;width:100%;height:100%;overflow:visible}
/* 常态静止零合成开销，仅在悬停、等待任务或打招呼交互态时激活灵动微动画 */
.girl-body{transform-origin:60px 128px}
.girl-shadow{transform-box:fill-box;transform-origin:center}
.girl-eyes{transform-box:fill-box;transform-origin:center 60%}
.girl-ahoge{transform-box:fill-box;transform-origin:10% 100%}
.girl-tail-left{transform-box:fill-box;transform-origin:70% 0}
.girl-tail-right{transform-box:fill-box;transform-origin:30% 0}
.girl-hand{transform-box:fill-box;transform-origin:95% 90%}
:global(.assistant-launcher:hover) .girl-body,:global(.appearance-preview:hover) .girl-body,.waiting .girl-body{animation:girl-float 5.6s ease-in-out infinite}
:global(.assistant-launcher:hover) .girl-shadow,:global(.appearance-preview:hover) .girl-shadow,.waiting .girl-shadow{animation:girl-shadow 5.6s ease-in-out infinite}
:global(.assistant-launcher:hover) .girl-eyes,:global(.appearance-preview:hover) .girl-eyes,.waiting .girl-eyes,.waving .girl-eyes{animation:girl-blink 6.4s linear infinite}
:global(.assistant-launcher:hover) .girl-ahoge,:global(.appearance-preview:hover) .girl-ahoge,.waiting .girl-ahoge{animation:girl-ahoge 2.8s ease-in-out infinite}
:global(.assistant-launcher:hover) .girl-tail-left,:global(.appearance-preview:hover) .girl-tail-left,.waiting .girl-tail-left{animation:girl-tail 5.6s ease-in-out infinite}
:global(.assistant-launcher:hover) .girl-tail-right,:global(.appearance-preview:hover) .girl-tail-right,.waiting .girl-tail-right{animation:girl-tail 5.6s ease-in-out infinite reverse}
.waving .girl-hand{animation:girl-wave 1.6s ease-in-out 2}
.waiting .girl-hand{animation:girl-wave 2.6s ease-in-out infinite}
.waving .girl-body{animation:girl-hop .9s cubic-bezier(.3,.7,.4,1) 2}
.girl-thinking circle{animation:girl-think 1.8s ease-in-out infinite}
.girl-thinking circle:nth-child(2){animation-delay:.2s}
.girl-thinking circle:nth-child(3){animation-delay:.4s}
.girl-sparkle path{transform-box:fill-box;transform-origin:center;animation:girl-twinkle 1.6s ease-in-out 2 both}
.girl-sparkle path:nth-child(2){animation-delay:.4s}
/* 小尺寸头像只保留眨眼，避免对话列表里多个头像同时晃动 */
.small .girl-body,.small .girl-hand,.small .girl-tail-left,.small .girl-tail-right,.small .girl-ahoge,.small .girl-shadow{animation:none}
@keyframes girl-float{0%,100%{transform:translateY(0) rotate(-.8deg)}50%{transform:translateY(-2.5px) rotate(.8deg)}}
@keyframes girl-shadow{0%,100%{transform:scaleX(1);opacity:1}50%{transform:scaleX(.9);opacity:.75}}
@keyframes girl-blink{0%,44%,48%,100%{transform:scaleY(1)}46%{transform:scaleY(.1)}}
@keyframes girl-ahoge{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(8deg)}}
@keyframes girl-tail{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg)}}
@keyframes girl-wave{0%,100%{transform:rotate(0)}25%,65%{transform:rotate(-16deg)}45%,85%{transform:rotate(10deg)}}
@keyframes girl-hop{0%,100%{transform:translateY(0)}40%{transform:translateY(-6px)}70%{transform:translateY(0) scaleY(.97)}}
@keyframes girl-think{0%,100%{opacity:.4;transform:translateY(0)}50%{opacity:1;transform:translateY(-3px)}}
@keyframes girl-twinkle{0%,100%{opacity:0;transform:scale(.4) rotate(0)}50%{opacity:1;transform:scale(1) rotate(45deg)}}
@media(prefers-reduced-motion:reduce){.assistant-girl *{animation:none!important}}
</style>
