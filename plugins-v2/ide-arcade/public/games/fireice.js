window.Games = window.Games || {};

// 4399 经典双人合作：森林冰火人（古神殿火把青苔美术 + 灵动火娃/水滴冰娃 + 3大机关关卡 · 同屏/局域网）
window.Games.createFireIce = function (ctx) {
  const W = 820, H = 490;
  const isOnline = ctx.mode === "online";
  const myRole = ctx.myRole || ctx.role;
  const isHost = myRole === "host" || (!myRole && ctx.seat === 0);
  const myChar = isOnline ? (isHost ? "fire" : "ice") : "both";

  const LEVELS = [
    {
      name: "第1关 · 光明神殿",
      fireStart: [60, 415], iceStart: [110, 415],
      fireDoor: [690, 62], iceDoor: [744, 62],
      platforms: [
        [0, 458, 820, 32], [0, 0, 24, 490], [796, 0, 24, 490], [0, 0, 820, 24],
        [24, 344, 575, 20], [225, 236, 571, 20], [24, 122, 772, 20],
        [648, 398, 126, 18], [52, 290, 118, 18], [656, 182, 118, 18],
      ],
      hazards: [
        { x: 268, y: 452, w: 72, h: 10, kind: "lava" },
        { x: 446, y: 452, w: 72, h: 10, kind: "water" },
        { x: 356, y: 338, w: 68, h: 10, kind: "acid" },
        { x: 392, y: 230, w: 72, h: 10, kind: "lava" },
      ],
      plate: { x: 180, y: 336, w: 46, h: 8 },
      gate:  { x: 528, y: 142, w: 20, h: 94, openY: 50 },
      gems: [
        { x: 304, y: 416, kind: "fire" }, { x: 482, y: 416, kind: "ice" },
        { x: 295, y: 308, kind: "ice" },  { x: 428, y: 200, kind: "fire" },
        { x: 330, y: 90, kind: "fire" },  { x: 495, y: 90, kind: "ice" },
      ],
    },
    {
      name: "第2关 · 机关回廊",
      fireStart: [58, 415], iceStart: [730, 415],
      fireDoor: [345, 64], iceDoor: [420, 64],
      platforms: [
        [0, 458, 820, 32], [0, 0, 24, 490], [796, 0, 24, 490], [0, 0, 820, 24],
        [165, 348, 490, 20], [24, 244, 286, 20], [510, 244, 286, 20],
        [240, 124, 340, 20], [44, 400, 96, 18], [680, 400, 96, 18],
        [356, 192, 108, 18],
      ],
      hazards: [
        { x: 262, y: 452, w: 76, h: 10, kind: "lava" },
        { x: 472, y: 452, w: 76, h: 10, kind: "water" },
        { x: 368, y: 342, w: 74, h: 10, kind: "acid" },
      ],
      plate: { x: 112, y: 236, w: 48, h: 8 },
      gate:  { x: 550, y: 144, w: 20, h: 100, openY: 54 },
      gems: [
        { x: 300, y: 418, kind: "fire" }, { x: 510, y: 418, kind: "ice" },
        { x: 156, y: 212, kind: "fire" }, { x: 654, y: 212, kind: "ice" },
        { x: 410, y: 162, kind: "fire" }, { x: 410, y: 92, kind: "ice" },
      ],
    },
    {
      name: "第3关 · 冰火试炼",
      fireStart: [65, 415], iceStart: [118, 415],
      fireDoor: [68, 64], iceDoor: [128, 64],
      platforms: [
        [0, 458, 820, 32], [0, 0, 24, 490], [796, 0, 24, 490], [0, 0, 820, 24],
        [184, 350, 612, 20], [24, 248, 600, 20], [24, 124, 595, 20],
        [670, 190, 114, 18], [52, 304, 108, 18],
      ],
      hazards: [
        { x: 295, y: 452, w: 76, h: 10, kind: "water" },
        { x: 505, y: 452, w: 76, h: 10, kind: "lava" },
        { x: 338, y: 344, w: 72, h: 10, kind: "acid" },
        { x: 258, y: 242, w: 72, h: 10, kind: "water" },
        { x: 452, y: 242, w: 72, h: 10, kind: "lava" },
      ],
      plate: { x: 700, y: 342, w: 48, h: 8 },
      gate:  { x: 256, y: 34, w: 20, h: 90, openY: -50 },
      gems: [
        { x: 333, y: 418, kind: "ice" },  { x: 543, y: 418, kind: "fire" },
        { x: 294, y: 214, kind: "ice" },  { x: 488, y: 214, kind: "fire" },
        { x: 365, y: 92, kind: "fire" },  { x: 430, y: 92, kind: "ice" },
      ],
    },
  ];

  let lvIdx = 0, lv = LEVELS[0], gems = [], gateY = 0, won = false, deadMsg = "", resultReported = false;
  let fire = null, ice = null, animT = 0;
  const keys = {};
  let rafId = null, lastTs = 0, syncTimer = null, levelTimer = null;
  let paused = false, destroyed = false, pendingLevel = null;
  let syncBusy = false, lastSentKey = "", lastSentAt = 0;

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud">
      <span class="hud-pill hud-pill-accent" id="fi-lv">第1关 · 光明神殿</span>
      <span class="hud-pill" id="fi-gems" style="color:#7dd3fc;">💎 宝石 0/6</span>
      <span class="hud-pill" style="color:#86efac;">🔥火娃怕水 · 🧊冰娃怕火 · ☠绿毒都怕</span>
    </div>
    <canvas id="fi-canvas" class="game-stage-canvas" width="${W}" height="${H}"></canvas>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="fi-restart">↺ 重玩本关</button>
      <button type="button" class="ide-btn" id="fi-next">⏭ 切换关卡</button>
      <span class="pk-tip">${isOnline ? (myChar === "fire" ? "你是🔥火娃：WASD控制" : "你是🧊冰娃：WASD/方向键控制") : "🔥火娃: WASD · 🧊冰娃: 方向键 · 踩金板升降石门，双人同时进门过关！"}</span>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("fi-canvas");
  const g = canvas.getContext("2d");

  function clearLevelTimer(keepPending = false) {
    if (levelTimer !== null) {
      clearTimeout(levelTimer);
      levelTimer = null;
    }
    if (!keepPending) pendingLevel = null;
  }

  function scheduleLevelAdvance(targetLv, delayMs) {
    clearLevelTimer();
    pendingLevel = { lv: targetLv, remainingMs: Math.max(50, delayMs), startedAt: Date.now() };
    if (destroyed || paused) return;
    levelTimer = setTimeout(() => {
      const nextLv = pendingLevel ? pendingLevel.lv : targetLv;
      levelTimer = null;
      pendingLevel = null;
      if (destroyed || paused) return;
      loadLevel(nextLv);
      if (isOnline && isHost) ctx.sendAction({ lv: lvIdx }, "fi_lv");
    }, pendingLevel.remainingMs);
  }

  function loadLevel(i) {
    clearLevelTimer();
    const safeIdx = Number.isInteger(i) ? ((i % LEVELS.length) + LEVELS.length) % LEVELS.length : 0;
    lvIdx = safeIdx;
    lv = LEVELS[lvIdx];
    fire = { x: lv.fireStart[0], y: lv.fireStart[1], vx: 0, vy: 0, w: 24, h: 36, onGround: false, coyote: 0, facing: 1, runT: 0 };
    ice  = { x: lv.iceStart[0],  y: lv.iceStart[1],  vx: 0, vy: 0, w: 24, h: 36, onGround: false, coyote: 0, facing: -1, runT: 0 };
    gems = lv.gems.map((gm) => ({ ...gm, taken: false }));
    gateY = lv.gate.y; won = false; deadMsg = ""; resultReported = false;
    updateHud();
  }

  function reportRoundResult(outcome, score) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(score || 0)));
    }
  }

  function overlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function stepChar(ch, moveL, moveR, jump, dt, solids) {
    ch.vx = (moveR ? 1 : 0) * 248 - (moveL ? 1 : 0) * 248;
    if (ch.vx !== 0) { ch.facing = ch.vx > 0 ? 1 : -1; ch.runT += dt * 13; }
    if (ch.onGround) ch.coyote = 0.1;
    else ch.coyote = Math.max(0, ch.coyote - dt);
    if (jump && ch.coyote > 0) { ch.vy = -500; ch.onGround = false; ch.coyote = 0; }
    ch.vy = Math.min(640, ch.vy + 1120 * dt);

    ch.x += ch.vx * dt;
    for (const s of solids) {
      if (overlap(ch, s)) {
        if (ch.vx > 0) ch.x = s.x - ch.w;
        else if (ch.vx < 0) ch.x = s.x + s.w;
      }
    }
    ch.y += ch.vy * dt;
    ch.onGround = false;
    for (const s of solids) {
      if (overlap(ch, s)) {
        if (ch.vy > 0) { ch.y = s.y - ch.h; ch.vy = 0; ch.onGround = true; }
        else if (ch.vy < 0) { ch.y = s.y + s.h; ch.vy = 0; }
      }
    }
  }

  function update(dt) {
    animT += dt;
    if (won || deadMsg || ctx.isStealth()) return;
    const plateOn = overlap(fire, lv.plate) || overlap(ice, lv.plate);
    gateY += ((plateOn ? lv.gate.openY : lv.gate.y) - gateY) * Math.min(1, dt * 8);

    const solids = lv.platforms.map(([x, y, w, h]) => ({ x, y, w, h }));
    solids.push({ x: lv.gate.x, y: gateY, w: lv.gate.w, h: lv.gate.h });

    if (myChar === "both" || myChar === "fire") stepChar(fire, keys.KeyA, keys.KeyD, keys.KeyW, dt, solids);
    if (myChar === "both" || myChar === "ice") {
      const l = myChar === "ice" ? (keys.ArrowLeft || keys.KeyA) : keys.ArrowLeft;
      const r = myChar === "ice" ? (keys.ArrowRight || keys.KeyD) : keys.ArrowRight;
      const j = myChar === "ice" ? (keys.ArrowUp || keys.KeyW || keys.Space) : keys.ArrowUp;
      stepChar(ice, l, r, j, dt, solids);
    }

    for (const gm of gems) {
      if (gm.taken) continue;
      const box = { x: gm.x - 11, y: gm.y - 11, w: 22, h: 22 };
      if ((gm.kind === "fire" && overlap(fire, box)) || (gm.kind === "ice" && overlap(ice, box))) gm.taken = true;
    }

    for (const hz of lv.hazards) {
      // 致命判定框左右内收 6px、仅检测脚底踩进池内，擦边绝不冤死！
      const hBox = { x: hz.x + 6, y: hz.y + 3, w: Math.max(16, hz.w - 12), h: hz.h };
      if (overlap(fire, hBox) && (hz.kind === "water" || hz.kind === "acid")) {
        deadMsg = "🔥 火娃掉进了水/毒池！1.2秒后重试...";
        reportRoundResult("loss", gems.filter((gm) => gm.taken).length);
        scheduleLevelAdvance(lvIdx, 1200);
      }
      if (overlap(ice, hBox) && (hz.kind === "lava" || hz.kind === "acid")) {
        deadMsg = "🧊 冰娃掉进了岩浆/毒池！1.2秒后重试...";
        reportRoundResult("loss", gems.filter((gm) => gm.taken).length);
        scheduleLevelAdvance(lvIdx, 1200);
      }
    }

    const fIn = overlap(fire, { x: lv.fireDoor[0], y: lv.fireDoor[1], w: 42, h: 60 });
    const iIn = overlap(ice,  { x: lv.iceDoor[0],  y: lv.iceDoor[1],  w: 42, h: 60 });
    if (fIn && iIn) {
      won = true;
      ctx.log(`fireice -> 🎉 通关 ${lv.name}！`, "ok");
      reportRoundResult("win", gems.filter((gm) => gm.taken).length);
      scheduleLevelAdvance(lvIdx + 1, 1600);
    }
    updateHud();
  }

  function updateHud() {
    document.getElementById("fi-lv").textContent = lv.name;
    document.getElementById("fi-gems").textContent = `💎 宝石 ${gems.filter((gm) => gm.taken).length}/${gems.length}`;
    ctx.setStatus(won ? `🎉 通关 ${lv.name}！` : `森林冰火人 · ${lv.name}`);
  }

  function drawHero(ch, isFire) {
    const cx = ch.x + ch.w / 2, bot = ch.y + ch.h;
    const stride = Math.abs(ch.vx) > 5 ? Math.sin(ch.runT) * 5 : 0;
    // 外发光柔晕
    const aura = g.createRadialGradient(cx, ch.y + 18, 4, cx, ch.y + 18, 28);
    aura.addColorStop(0, isFire ? "rgba(251,146,60,0.42)" : "rgba(56,189,248,0.42)");
    aura.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = aura; g.beginPath(); g.arc(cx, ch.y + 18, 28, 0, Math.PI * 2); g.fill();

    // 奔跑双腿
    g.strokeStyle = isFire ? "#dc2626" : "#0284c7"; g.lineWidth = 4.5; g.lineCap = "round";
    g.beginPath();
    g.moveTo(cx - 4, bot - 12); g.lineTo(cx - 5 - stride, bot - 1);
    g.moveTo(cx + 4, bot - 12); g.lineTo(cx + 5 + stride, bot - 1);
    g.stroke();

    // 优雅流线身体
    const bg = g.createLinearGradient(cx, ch.y + 12, cx, bot - 10);
    if (isFire) { bg.addColorStop(0, "#fb923c"); bg.addColorStop(1, "#b91c1c"); }
    else { bg.addColorStop(0, "#7dd3fc"); bg.addColorStop(1, "#0369a1"); }
    g.fillStyle = bg;
    g.beginPath(); g.ellipse(cx, ch.y + 22, 8.5, 11, 0, 0, Math.PI * 2); g.fill();

    // 灵动头部 + 火焰皇冠 / 水滴长发
    const wave = Math.sin(animT * 9 + (isFire ? 0 : 2)) * 2.5;
    if (isFire) {
      // 摇曳三瓣火焰发冠
      g.fillStyle = "#f97316";
      g.beginPath();
      g.moveTo(cx - 11, ch.y + 10);
      g.quadraticCurveTo(cx - 12, ch.y - 6, cx - 5 + wave, ch.y - 10);
      g.lineTo(cx, ch.y - 3);
      g.lineTo(cx + 2 - wave, ch.y - 15);
      g.lineTo(cx + 6, ch.y - 4);
      g.quadraticCurveTo(cx + 13, ch.y - 6, cx + 11, ch.y + 10);
      g.closePath(); g.fill();
      g.fillStyle = "#fde047";
      g.beginPath(); g.arc(cx, ch.y + 9, 10, 0, Math.PI * 2); g.fill();
    } else {
      // 晶莹水滴冰冠马尾
      g.fillStyle = "#0ea5e9";
      g.beginPath();
      g.moveTo(cx - 11, ch.y + 10);
      g.quadraticCurveTo(cx - 13, ch.y - 8, cx - ch.facing * 8 + wave, ch.y - 13);
      g.quadraticCurveTo(cx + 12, ch.y - 6, cx + 11, ch.y + 10);
      g.closePath(); g.fill();
      g.fillStyle = "#bae6fd";
      g.beginPath(); g.arc(cx, ch.y + 9, 10, 0, Math.PI * 2); g.fill();
    }
    // 萌系大眼睛
    const ex = cx + ch.facing * 2;
    g.fillStyle = "#0f172a";
    g.beginPath(); g.ellipse(ex - 4, ch.y + 9, 2.3, 3.2, 0, 0, Math.PI * 2); g.ellipse(ex + 4, ch.y + 9, 2.3, 3.2, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#fff";
    g.beginPath(); g.arc(ex - 3.3, ch.y + 7.8, 1.1, 0, Math.PI * 2); g.arc(ex + 4.7, ch.y + 7.8, 1.1, 0, Math.PI * 2); g.fill();
  }

  function draw() {
    // 1. 神秘古老森林神殿背景 + 摇曳火把
    const wallBg = g.createLinearGradient(0, 0, 0, H);
    wallBg.addColorStop(0, "#1c1917"); wallBg.addColorStop(1, "#29221d");
    g.fillStyle = wallBg; g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(255,235,205,0.045)"; g.lineWidth = 1;
    for (let y = 0; y < H; y += 34) {
      g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      const off = (y / 34) % 2 === 0 ? 0 : 28;
      for (let x = off; x < W; x += 56) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 34); g.stroke(); }
    }
    // 背景古神殿壁灯火把
    for (const [tx, ty] of [[160, 195], [640, 195], [410, 315]]) {
      const fl = 42 + Math.sin(animT * 10 + tx) * 6;
      const tg = g.createRadialGradient(tx, ty, 3, tx, ty, fl);
      tg.addColorStop(0, "rgba(251,191,36,0.34)"); tg.addColorStop(1, "rgba(251,146,60,0)");
      g.fillStyle = tg; g.beginPath(); g.arc(tx, ty, fl, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#78350f"; g.fillRect(tx - 3, ty, 6, 18);
      g.fillStyle = "#fde047"; g.beginPath(); g.arc(tx, ty - 2, 5, 0, Math.PI * 2); g.fill();
    }

    // 2. 苔藓石台平台
    for (const [x, y, w, h] of lv.platforms) {
      const pg = g.createLinearGradient(x, y, x, y + h);
      pg.addColorStop(0, "#78716c"); pg.addColorStop(1, "#44403c");
      g.fillStyle = pg; g.fillRect(x, y, w, h);
      g.fillStyle = "#4d7c0f"; g.fillRect(x, y, w, 4); // 顶部青苔边
      g.strokeStyle = "#1c1917"; g.strokeRect(x, y, w, h);
    }

    // 3. 压力板 & 黄金浮雕闸门
    g.fillStyle = "#facc15"; g.beginPath(); g.roundRect(lv.plate.x, lv.plate.y, lv.plate.w, lv.plate.h, 3); g.fill();
    const gg = g.createLinearGradient(lv.gate.x, gateY, lv.gate.x + lv.gate.w, gateY);
    gg.addColorStop(0, "#f59e0b"); gg.addColorStop(1, "#92400e");
    g.fillStyle = gg; g.fillRect(lv.gate.x, gateY, lv.gate.w, lv.gate.h);
    g.strokeStyle = "#fef08a"; g.strokeRect(lv.gate.x, gateY, lv.gate.w, lv.gate.h);

    // 4. 动态冒泡岩浆/水流/毒液池
    for (const hz of lv.hazards) {
      const col = hz.kind === "lava" ? "#f97316" : hz.kind === "water" ? "#0ea5e9" : "#22c55e";
      const top = hz.kind === "lava" ? "#fde047" : hz.kind === "water" ? "#bae6fd" : "#bef264";
      g.fillStyle = col; g.fillRect(hz.x, hz.y, hz.w, hz.h);
      g.fillStyle = top;
      for (let bx = hz.x + 8; bx < hz.x + hz.w - 8; bx += 18) {
        const by = hz.y + 2 + Math.sin(animT * 6 + bx) * 2.5;
        g.beginPath(); g.arc(bx, by, 3, 0, Math.PI * 2); g.fill();
      }
    }

    // 5. 拱形符文神殿石门
    const drawDoor = (pos, color, glow, icon) => {
      g.fillStyle = "#0c0a09";
      g.beginPath(); g.roundRect(pos[0], pos[1], 42, 60, [20, 20, 0, 0]); g.fill();
      g.strokeStyle = color; g.lineWidth = 3.5; g.stroke();
      const dg = g.createRadialGradient(pos[0] + 21, pos[1] + 34, 2, pos[0] + 21, pos[1] + 34, 22);
      dg.addColorStop(0, glow); dg.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = dg; g.fillRect(pos[0] + 4, pos[1] + 8, 34, 48);
      g.font = "18px sans-serif"; g.textAlign = "center"; g.fillText(icon, pos[0] + 21, pos[1] + 38);
      g.lineWidth = 1;
    };
    drawDoor(lv.fireDoor, "#ef4444", "rgba(239,68,68,0.4)", "🔥");
    drawDoor(lv.iceDoor,  "#38bdf8", "rgba(56,189,248,0.4)", "🧊");

    // 6. 悬浮发光红蓝宝石
    for (const gm of gems) {
      if (gm.taken) continue;
      const gy = gm.y + Math.sin(animT * 4 + gm.x) * 3;
      g.fillStyle = gm.kind === "fire" ? "#ef4444" : "#38bdf8";
      g.beginPath(); g.moveTo(gm.x, gy - 11); g.lineTo(gm.x + 9, gy); g.lineTo(gm.x, gy + 11); g.lineTo(gm.x - 9, gy); g.closePath(); g.fill();
      g.strokeStyle = "#fff"; g.lineWidth = 1.4; g.stroke();
    }

    drawHero(fire, true);
    drawHero(ice, false);

    if (won || deadMsg) {
      g.fillStyle = "rgba(15,23,42,0.86)"; g.fillRect(W / 2 - 195, H / 2 - 34, 390, 68);
      g.strokeStyle = won ? "#4ade80" : "#fb7185"; g.lineWidth = 2; g.strokeRect(W / 2 - 195, H / 2 - 34, 390, 68);
      g.fillStyle = won ? "#4ade80" : "#fb7185"; g.font = "bold 18px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(won ? `🎉 通关成功！即将开启下一神殿...` : deadMsg, W / 2, H / 2 + 6);
    }
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startLoop() {
    if (destroyed || paused || rafId !== null) return;
    lastTs = 0;
    rafId = requestAnimationFrame(loop);
  }

  function stopSync() {
    if (syncTimer !== null) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  }

  function startSync() {
    if (!isOnline || destroyed || paused || syncTimer !== null) return;
    syncTimer = setInterval(async () => {
      if (syncBusy || destroyed || paused || ctx.isStealth()) return;
      const ch = myChar === "fire" ? fire : ice;
      if (!ch) return;
      const x = Math.round(ch.x), y = Math.round(ch.y);
      const key = `${lvIdx}:${x}:${y}`;
      const now = Date.now();
      if (key === lastSentKey && now - lastSentAt < 1000) return;
      syncBusy = true;
      lastSentKey = key;
      lastSentAt = now;
      try { await ctx.sendAction({ who: myChar, x, y }, "pvp_state"); }
      catch { /* ignore relay errors */ }
      finally { syncBusy = false; }
    }, 90);
  }

  function loop(ts) {
    if (destroyed || paused) {
      rafId = null;
      return;
    }
    if (!lastTs) lastTs = ts;
    const dt = Math.min((ts - lastTs) / 1000, 0.05);
    lastTs = ts;
    update(dt);
    draw();
    if (!destroyed && !paused) rafId = requestAnimationFrame(loop);
    else rafId = null;
  }

  function onKeyDown(e) {
    if (paused || destroyed || ctx.isStealth()) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    keys[e.code] = true;
  }
  function onKeyUp(e) { keys[e.code] = false; }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  document.getElementById("fi-restart").addEventListener("click", () => {
    if (paused || destroyed) return;
    loadLevel(lvIdx);
    if (isOnline) ctx.sendAction({ lv: lvIdx }, "fi_lv");
  });
  document.getElementById("fi-next").addEventListener("click", () => {
    if (paused || destroyed) return;
    loadLevel(lvIdx + 1);
    if (isOnline) ctx.sendAction({ lv: lvIdx }, "fi_lv");
  });

  loadLevel(Number.isInteger(ctx.initData?.lv) ? ctx.initData.lv : 0);
  startLoop();
  startSync();

  return {
    undo() {},
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        for (const k of Object.keys(keys)) keys[k] = false;
        stopLoop();
        stopSync();
        if (pendingLevel && levelTimer !== null) {
          pendingLevel.remainingMs = Math.max(50, pendingLevel.remainingMs - (Date.now() - pendingLevel.startedAt));
          clearLevelTimer(true);
        }
      } else {
        lastTs = 0;
        startLoop();
        startSync();
        if (pendingLevel) {
          scheduleLevelAdvance(pendingLevel.lv, pendingLevel.remainingMs);
        }
      }
    },
    onRemoteAction(payload, type) {
      if (destroyed || !payload) return;
      if (type === "pvp_state") {
        if (payload.who !== "fire" && payload.who !== "ice") return;
        const ch = payload.who === "fire" ? fire : ice;
        if (payload.who !== myChar && ch) {
          if (Number.isFinite(payload.x)) ch.x = Math.max(0, Math.min(W - ch.w, payload.x));
          if (Number.isFinite(payload.y)) ch.y = Math.max(0, Math.min(H - ch.h, payload.y));
          if (paused) draw();
        }
      } else if (type === "fi_lv" && Number.isInteger(payload.lv)) {
        // 暂停回放期间仍应用远程切关并清理待执行切关定时器，不启动主循环与同步
        loadLevel(payload.lv);
        lastSentKey = "";
        lastSentAt = 0;
        if (paused) draw();
      }
    },
    destroy() {
      destroyed = true;
      paused = true;
      clearLevelTimer();
      stopLoop();
      stopSync();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    },
  };
};
