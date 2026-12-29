window.Games = window.Games || {};

// 云舵静态插件版 CS:GO 3A 启动器：受插件 CSP (frame-src 'none' / script-src 'self') 约束，
// 通过独立插件窗口 cs3d 承载完整 3A WebGL FPS 引擎（cs3d.html + cs3d-engine.js）。
window.Games.createCsShooter = function (ctx) {
  const OPTS_LS_KEY = "ide_cs3d_opts_v1";
  const QUALITY_LEVELS = [
    { id: "ultra", label: "极高" },
    { id: "high", label: "高" },
    { id: "medium", label: "中" }
  ];

  let opts = { q: "ultra", muted: true, autostart: false };
  try {
    const saved = JSON.parse(localStorage.getItem(OPTS_LS_KEY) || "null");
    if (saved && typeof saved === "object") {
      if (QUALITY_LEVELS.some((x) => x.id === saved.q)) opts.q = saved.q;
      if (typeof saved.muted === "boolean") opts.muted = saved.muted;
      if (typeof saved.autostart === "boolean") opts.autostart = saved.autostart;
    }
  } catch { /* ignore */ }

  async function persistOpts() {
    try {
      localStorage.setItem(OPTS_LS_KEY, JSON.stringify(opts));
    } catch { /* ignore */ }
    const plugin = window.opsdeckPlugin;
    if (plugin && plugin.storage && typeof plugin.storage.set === "function") {
      try {
        await plugin.storage.set("cs3d_launch_opts", opts);
      } catch { /* ignore */ }
    }
  }

  function buildPreviewUrl() {
    const p = new URLSearchParams();
    p.set("q", opts.q);
    p.set("dynres", "0");
    if (opts.muted) p.set("noaudio", "1");
    if (opts.autostart) p.set("autostart", "1");
    return "./cs3d.html?" + p.toString();
  }

  const prevPad = ctx.container.style.padding;
  const prevOverflow = ctx.container.style.overflow;
  ctx.container.style.padding = "0";
  ctx.container.style.overflow = "hidden";

  const root = document.createElement("div");
  root.className = "cs3d-launcher";

  const card = document.createElement("div");
  card.className = "cs3d-card";

  const eyebrow = document.createElement("div");
  eyebrow.className = "cs3d-card-eyebrow";
  const tag = document.createElement("span");
  tag.className = "cs3d-card-tag";
  tag.textContent = "3A WEBGL FPS";
  const metaText = document.createElement("span");
  metaText.textContent = "独立插件窗口 · 无需外部联网";
  eyebrow.append(tag, metaText);

  const title = document.createElement("h2");
  title.textContent = "CS:GO 战术行动 · 四号泊位";

  const desc = document.createElement("p");
  desc.className = "cs3d-card-desc";
  desc.textContent = "因云舵插件沙箱安全策略禁止内嵌 iframe，3A 射击引擎已适配为独立窗口启动，内置完整 WebGL 港区场景、机械守卫 AI、后坐力与画质调节。启动后可在顶部战术栏随时切换画质、静音、全屏或关闭窗口。";

  const optsGrid = document.createElement("div");
  optsGrid.className = "cs3d-opts";

  // Quality selector
  const qualBox = document.createElement("div");
  qualBox.className = "cs3d-opt-box";
  const qualLabel = document.createElement("label");
  qualLabel.textContent = "渲染画质";
  const qualRow = document.createElement("div");
  qualRow.className = "cs3d-opt-row";
  const qualBtns = [];
  for (const level of QUALITY_LEVELS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cs3d-pill";
    b.textContent = level.label;
    b.addEventListener("click", () => {
      opts.q = level.id;
      syncUI();
      void persistOpts();
    });
    qualBtns.push({ id: level.id, el: b });
    qualRow.appendChild(b);
  }
  qualBox.append(qualLabel, qualRow);

  // Audio toggle
  const muteBox = document.createElement("div");
  muteBox.className = "cs3d-opt-box";
  const muteLabel = document.createElement("label");
  muteLabel.textContent = "办公音频";
  const muteRow = document.createElement("div");
  muteRow.className = "cs3d-opt-row";
  const btnMuteOn = document.createElement("button");
  btnMuteOn.type = "button";
  btnMuteOn.className = "cs3d-pill";
  btnMuteOn.textContent = "办公静音";
  btnMuteOn.addEventListener("click", () => {
    opts.muted = true;
    syncUI();
    void persistOpts();
  });
  const btnMuteOff = document.createElement("button");
  btnMuteOff.type = "button";
  btnMuteOff.className = "cs3d-pill";
  btnMuteOff.textContent = "开启音效";
  btnMuteOff.addEventListener("click", () => {
    opts.muted = false;
    syncUI();
    void persistOpts();
  });
  muteRow.append(btnMuteOn, btnMuteOff);
  muteBox.append(muteLabel, muteRow);

  // Intro toggle
  const introBox = document.createElement("div");
  introBox.className = "cs3d-opt-box";
  const introLabel = document.createElement("label");
  introLabel.textContent = "进场模式";
  const introRow = document.createElement("div");
  introRow.className = "cs3d-opt-row";
  const btnIntroFull = document.createElement("button");
  btnIntroFull.type = "button";
  btnIntroFull.className = "cs3d-pill";
  btnIntroFull.textContent = "标题界面";
  btnIntroFull.addEventListener("click", () => {
    opts.autostart = false;
    syncUI();
    void persistOpts();
  });
  const btnIntroSkip = document.createElement("button");
  btnIntroSkip.type = "button";
  btnIntroSkip.className = "cs3d-pill";
  btnIntroSkip.textContent = "直进战斗";
  btnIntroSkip.addEventListener("click", () => {
    opts.autostart = true;
    syncUI();
    void persistOpts();
  });
  introRow.append(btnIntroFull, btnIntroSkip);
  introBox.append(introLabel, introRow);

  optsGrid.append(qualBox, muteBox, introBox);

  const launchRow = document.createElement("div");
  launchRow.className = "cs3d-launch-row";
  const launchBtn = document.createElement("button");
  launchBtn.type = "button";
  launchBtn.className = "cs3d-launch-btn";
  launchBtn.textContent = "启动 3D 港区突击窗口";
  const launchNote = document.createElement("span");
  launchNote.className = "cs3d-launch-note";
  launchNote.textContent = window.opsdeckPlugin?.window?.open
    ? "将以独立云舵插件窗口运行（支持画质/静音实时重载）"
    : "当前为浏览器预览模式，将打开新标签页运行";

  async function launchCs3d() {
    await persistOpts();
    const plugin = window.opsdeckPlugin;
    if (plugin && plugin.window && typeof plugin.window.open === "function") {
      try {
        await plugin.window.open("cs3d");
        ctx.log("cs3a.open -> 已打开独立窗口 [cs3d]", "ok");
        ctx.setStatus("CS:GO 3A 已在独立窗口启动");
        return;
      } catch (err) {
        ctx.log("cs3a.open 失败: " + (err && err.message ? err.message : String(err)), "err");
      }
    }
    window.open(buildPreviewUrl(), "_blank", "noopener");
    ctx.log("cs3a.preview -> 已在新标签页打开 ./cs3d.html", "ok");
  }

  launchBtn.addEventListener("click", () => void launchCs3d());
  launchRow.append(launchBtn, launchNote);

  const keys = document.createElement("div");
  keys.className = "cs3d-keys";
  const keyDefs = [
    ["WASD", "移动"],
    ["Space", "跳跃"],
    ["Ctrl / C", "蹲伏"],
    ["Shift", "冲刺"],
    ["左键", "开火"],
    ["右键", "精准瞄准"],
    ["R", "换弹"],
    ["E", "切断中继"],
    ["Esc", "暂停 / 释放鼠标"]
  ];
  for (const [k, label] of keyDefs) {
    const item = document.createElement("div");
    const kbd = document.createElement("kbd");
    kbd.textContent = k;
    item.append(kbd, document.createTextNode(label));
    keys.appendChild(item);
  }

  card.append(eyebrow, title, desc, optsGrid, launchRow, keys);
  root.appendChild(card);
  ctx.container.appendChild(root);

  function syncUI() {
    for (const item of qualBtns) {
      item.el.classList.toggle("active", item.id === opts.q);
    }
    btnMuteOn.classList.toggle("active", opts.muted);
    btnMuteOff.classList.toggle("active", !opts.muted);
    btnIntroFull.classList.toggle("active", !opts.autostart);
    btnIntroSkip.classList.toggle("active", opts.autostart);
    const qInfo = QUALITY_LEVELS.find((x) => x.id === opts.q) || QUALITY_LEVELS[0];
    ctx.setStatus("CS:GO 3A 就绪（画质:" + qInfo.label + " · " + (opts.muted ? "办公静音" : "音效已开") + "）");
  }

  syncUI();
  ctx.setExtraButton("启动 3D 窗口", () => void launchCs3d());
  ctx.log("cs3a.ready -> 独立窗口启动器已就绪（无 iframe / CSP 合规）", "ok");

  return {
    undo() {},
    destroy() {
      ctx.container.style.padding = prevPad;
      ctx.container.style.overflow = prevOverflow;
      ctx.setExtraButton(null);
    }
  };
};
