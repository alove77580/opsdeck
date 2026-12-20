// 作者：Lethe；创建日期：2026-11-30。
// 只在参数变化时采样弹簧，播放交给 CSS 与 WAAPI，禁止逐帧计算模糊。
(() => {
  const root = document.documentElement;
  const desktop = !!window.desktop || window.opsdeckAssistant?.role === 'main';
  // 网页工作区共用材质，独立宠物和助手聊天窗继续保留各自的背景。
  if (!desktop && window.opsdeckAssistant) return;
  root.dataset.glass = 'true';
  // 桌面使用液态玻璃外壳，普通网页沿用原布局。
  if (desktop) root.dataset.liquid = 'true';
  let signature = '';
  function spring() {
    const style = getComputedStyle(root);
    const damping = Math.min(1, Math.max(.75, parseFloat(style.getPropertyValue('--glass-damping')) || .92));
    const response = Math.min(.6, Math.max(.15, parseFloat(style.getPropertyValue('--glass-response')) || .3));
    if (signature === `${damping}:${response}`) return;
    signature = `${damping}:${response}`;
    const omega = 2 * Math.PI / response;
    const duration = Math.min(.6, Math.max(.2, 7 / (damping * omega)));
    const values = Array.from({ length: 81 }, (_, i) => {
      const t = duration * i / 80, w = omega * Math.sqrt(1 - damping * damping);
      const value = damping === 1 ? 1 - Math.exp(-omega * t) * (1 + omega * t)
        : 1 - Math.exp(-damping * omega * t) * (Math.cos(w * t) + damping * omega / w * Math.sin(w * t));
      return i === 80 ? '1' : value.toFixed(5);
    });
    const easing = `linear(${values.join(',')})`;
    // 浏览器不支持采样曲线时保留样式中的缓出曲线，避免弹窗动画抛错。
    if (window.CSS?.supports('animation-timing-function', easing)) root.style.setProperty('--glass-spring', easing);
    root.style.setProperty('--glass-duration', `${Math.round(duration * 1000)}ms`);
  }
  function visibility() { root.dataset.glassPaused = String(document.hidden); }
  function apply(state = {}) {
    root.dataset.glassQuality = state.performanceMode || state.reducedTransparency ? 'off' : 'full';
    root.dataset.glassNative = String(state.nativeGlass === true);
    if (state.platform) root.dataset.platform = state.platform;
    if (state.theme) root.dataset.theme = state.theme;
    spring();
  }
  visibility(); spring();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('opsdeck:material', event => apply(event.detail));
  window.addEventListener('opsdeck:glass-tune', spring);
  // 只在按下时读取一次坐标，光晕扩散交给合成器，不监听每帧鼠标移动。
  document.addEventListener('pointerdown', event => {
    const button = event.target.closest?.('.liquid-button,.icon-button,.settings-layout>nav button');
    if (!button || button.disabled) return;
    const bounds = button.getBoundingClientRect();
    button.style.setProperty('--glass-press-x', `${event.clientX - bounds.left}px`);
    button.style.setProperty('--glass-press-y', `${event.clientY - bounds.top}px`);
  }, { passive: true });
  if (window.desktop) window.desktop.onState(apply);
  if (!desktop) {
    // 网页不依赖桌面设置，首次打开与系统主题变化时立即同步；性能模式由 perf-mode 统一降级。
    const theme = window.matchMedia('(prefers-color-scheme: dark)');
    const syncTheme = () => apply({ theme: theme.matches ? 'dark' : 'light' });
    syncTheme();
    theme.addEventListener('change', syncTheme);
  }
})();
