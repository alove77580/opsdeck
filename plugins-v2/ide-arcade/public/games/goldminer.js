window.Games = window.Games || {};

// 4399 镇站神作：黄金矿工（精绘矿工老头+旋转绞盘+多面体金属金块/钻石/矿洞地层/浮字特效 + 补给商店）
window.Games.createGoldMiner = function (ctx) {
  const W = 840, H = 520;
  const isOnline = ctx.mode === "online";
  const isLocal = ctx.mode === "local";
  const is2P = isLocal || isOnline;
  const myRole = ctx.myRole || ctx.role;
  const isHost = myRole === "host" || (!myRole && ctx.seat === 0);
  const myIdx = isOnline ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat <= 1 ? ctx.seat : (isHost ? 0 : 1)) : 0;

  function getPlayerName(idx) {
    if (!isOnline) return idx === 0 ? "P1" : "P2";
    if (Array.isArray(ctx.players) && ctx.players.length > 0) {
      const p = ctx.players.find((it) => it && it.seat === idx) || (typeof ctx.players[idx]?.seat !== "number" ? ctx.players[idx] : null);
      if (p && (p.nickname || p.name)) return p.nickname || p.name;
    }
    return idx === 0 ? (ctx.hostName || "P1") : (ctx.guestName || "P2");
  }

  let level = 1, targetScore = 650, timeLeft = 60, state = "playing", resultReported = false;
  let items = [], miners = [], particles = [], floatTexts = [], pebbles = [];
  let rafId = null, lastTs = 0, gearAngle = 0;
  let paused = false, destroyed = false;

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud">
      <span class="hud-pill hud-pill-accent">第 <strong id="gm-lv">1</strong> 关 · 目标 <strong id="gm-target">$650</strong></span>
      <span class="hud-pill" id="gm-s0" style="color:#7dd3fc;">P1: $0</span>
      <span class="hud-pill" id="gm-s1" style="color:#fdba74;display:${is2P ? "inline-flex" : "none"};">P2: $0</span>
      <span class="hud-pill" style="color:#fda4af;">⏱ <strong id="gm-time">60s</strong></span>
    </div>
    <div style="position:relative;width:${W}px;height:${H}px;">
      <canvas id="gm-canvas" class="game-stage-canvas" width="${W}" height="${H}"></canvas>
      <div id="gm-shop" class="hidden" style="position:absolute;inset:0;background:rgba(15,12,9,0.92);border-radius:8px;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;color:#fef3c7;padding:24px;border:2px solid #b45309;"></div>
    </div>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="gm-restart">↺ 从第1关重玩</button>
      <span class="pk-tip">${isLocal ? "P1: S放钩 · W丢炸药 | P2: ↓放钩 · ↑丢炸药" : "点击矿洞或按 ↓/Space 放钩抓金 · 按 ↑/W 丢炸药炸碎石头"}</span>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("gm-canvas");
  const g = canvas.getContext("2d");
  const shopEl = document.getElementById("gm-shop");

  function mulberry32(a) {
    return () => { let t = a += 0x6D2B79F5; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  function makeMiner(idx, x) {
    return {
      idx, name: getPlayerName(idx),
      x, y: 102, angle: 0.2, dir: 1, len: 38, mode: "swing", grab: null,
      score: 0, bombs: 1, strength: false, clover: false, diamondBoost: false,
    };
  }

  function initGame(seed = 439901) {
    level = 1;
    miners = is2P ? [makeMiner(0, W * 0.34), makeMiner(1, W * 0.66)] : [makeMiner(0, W * 0.5)];
    setupLevel(level, seed);
  }

  function setupLevel(lv, seed = lv * 7919 + 4399) {
    const rng = mulberry32(seed);
    level = lv;
    targetScore = Math.round((is2P ? 900 : 650) + (lv - 1) * (is2P ? 750 : 580));
    timeLeft = 60; state = "playing"; resultReported = false;
    shopEl.style.display = "none"; shopEl.classList.add("hidden");
    miners.forEach((m) => { m.len = 38; m.mode = "swing"; m.grab = null; });

    // 地层纹理碎石点
    pebbles = Array.from({ length: 75 }, () => ({
      x: rng() * W, y: 118 + rng() * (H - 125), r: 1.5 + rng() * 3.5, a: 0.08 + rng() * 0.14,
    }));

    items = [];
    let idSeq = 1;
    const addObj = (kind, r, val, weight, yMin, yMax, vx = 0) => {
      for (let tries = 0; tries < 32; tries++) {
        const x = 58 + rng() * (W - 116), y = yMin + rng() * (yMax - yMin);
        if (items.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 16)) continue;
        // 预先生成不规则多边形顶点，让金块与岩石立体逼真！
        const poly = [];
        const sides = 7;
        for (let k = 0; k < sides; k++) {
          const ang = (k / sides) * Math.PI * 2;
          const rad = r * (0.78 + rng() * 0.32);
          poly.push([Math.cos(ang) * rad, Math.sin(ang) * rad]);
        }
        items.push({ id: idSeq++, kind, x, y, r, val, weight, vx, poly, shine: rng() * 6 });
        return;
      }
    };

    for (let i = 0; i < 3 + Math.min(3, lv); i++) addObj("goldBig", 32, 500, 4.1, 270, H - 52);
    for (let i = 0; i < 5; i++) addObj("goldMid", 20, 200, 2.1, 190, H - 72);
    for (let i = 0; i < 4; i++) addObj("goldSmall", 13, 80, 1.2, 162, 345);
    for (let i = 0; i < 4 + lv; i++) addObj("rock", 25, 25, 4.6, 185, H - 68);
    for (let i = 0; i < 2 + Math.floor(lv / 2); i++) addObj("diamond", 13, 600, 1.0, 255, H - 48);
    for (let i = 0; i < 2; i++) addObj("bag", 18, 0, 1.6, 205, H - 62);
    if (lv >= 2) {
      addObj("tnt", 19, 2, 1.0, 225, H - 82);
      addObj("mole", 17, 380, 1.1, 215, 395, (rng() < 0.5 ? 1 : -1) * 62);
    }
    updateHud();
  }

  function launchHook(m, broadcast = true, fromRemote = false) {
    // 暂停时仅放行远程回放指令，且禁止向外广播
    if ((paused && !fromRemote) || destroyed || !m || state !== "playing") return false;
    if (m.mode !== "swing") {
      // 暂停回放期间物理未推进回收，钩子已处于伸出/回收中时视作幂等成功
      return Boolean(fromRemote && paused);
    }
    m.mode = "extend";
    if (isOnline && broadcast && m.idx === myIdx) ctx.sendAction({ idx: myIdx, angle: m.angle }, "gm_launch");
    return true;
  }

  function useBomb(m, broadcast = true, fromRemote = false) {
    if ((paused && !fromRemote) || destroyed || !m || state !== "playing" || m.bombs <= 0) return false;
    // 暂停回放期间物理冻结导致钩子停留在 extend 且未抓取目标，绕过阶段限制以正确扣减炸药并产生爆炸
    const bypassPhase = fromRemote && paused;
    if (!bypassPhase && (m.mode !== "retract" || !m.grab)) return false;
    m.bombs--;
    const hx = m.x + Math.sin(m.angle) * m.len, hy = m.y + Math.cos(m.angle) * m.len;
    spawnBoom(hx, hy);
    floatTexts.push({ x: hx, y: hy, text: "BOOM! 🧨", color: "#fb923c", life: 0.9 });
    m.grab = null;
    if (bypassPhase) {
      m.mode = "swing";
      m.len = 38;
    }
    if (isOnline && broadcast && m.idx === myIdx) ctx.sendAction({ idx: myIdx }, "gm_bomb");
    updateHud();
    return true;
  }

  function spawnBoom(x, y) {
    for (let i = 0; i < 24; i++) {
      const a = Math.random() * Math.PI * 2, s = 55 + Math.random() * 190;
      particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5, color: i % 2 ? "#f97316" : "#fde047" });
    }
  }

  function reportRoundResult(outcome, score) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(score || 0)));
    }
  }

  function openShop() {
    state = "shop";
    const me = miners[myIdx];
    const total = miners.reduce((s, m) => s + m.score, 0);
    shopEl.style.display = "flex"; shopEl.classList.remove("hidden");
    if (total < targetScore) {
      state = "gameover";
      reportRoundResult("loss", total);
      shopEl.innerHTML = `
        <h2 style="margin:0;color:#fb7185;">⏰ 第 ${level} 关未达标</h2>
        <p style="margin:0;color:#e2e8f0;">本关收益 <strong style="color:#fde047;">$${total}</strong> / 目标 <strong>$${targetScore}</strong></p>
        <button type="button" class="ide-btn ide-btn-primary" id="gm-retry-btn" style="padding:8px 22px;">↺ 从第 1 关重新开挖</button>
      `;
      document.getElementById("gm-retry-btn").addEventListener("click", () => {
        if (paused || destroyed) return;
        const seed = Date.now();
        initGame(seed);
        startLoop();
        if (isOnline) ctx.sendAction({ seed }, "gm_reset");
      });
      return;
    }
    reportRoundResult("win", total);
    const goods = [
      { id: "strength", name: "💪 大力药水", cost: 220, desc: "下关拉大金块速度翻倍！" },
      { id: "bomb", name: "🧨 矿工炸药 +1", cost: 150, desc: "抓到石头按 ↑/W 瞬间炸碎" },
      { id: "diamond", name: "💎 钻石抛光剂", cost: 300, desc: "下关钻石身价涨到 $900" },
      { id: "clover", name: "🍀 四叶幸运草", cost: 180, desc: "神秘钱袋更容易开出大奖" },
    ];
    shopEl.innerHTML = `
      <h2 style="margin:0;color:#fde047;">⛏️ 矿洞补给站 · 第 ${level} 关通关！</h2>
      <p style="margin:0;color:#4ade80;font-size:15px;">当前资金：<strong>$${me.score}</strong></p>
      <div style="display:grid;grid-template-columns:repeat(2,240px);gap:12px;">
        ${goods.map((gd) => `<button type="button" class="ide-btn gm-buy" data-id="${gd.id}" data-cost="${gd.cost}" ${me.score < gd.cost ? "disabled" : ""} style="padding:12px;text-align:left;display:flex;flex-direction:column;gap:4px;background:#291f16;border-color:#b45309;"><strong style="color:#fde047;">${gd.name} · $${gd.cost}</strong><small style="color:#d6d3d1;">${gd.desc}</small></button>`).join("")}
      </div>
      <button type="button" class="ide-btn ide-btn-primary" id="gm-next-lv" style="padding:9px 28px;font-size:14px;">▶ 进入第 ${level + 1} 关</button>
    `;
    shopEl.querySelectorAll(".gm-buy").forEach((b) => {
      b.addEventListener("click", () => {
        if (paused || destroyed) return;
        const cost = Number(b.dataset.cost);
        if (me.score < cost) return;
        me.score -= cost;
        const id = b.dataset.id;
        if (id === "strength") me.strength = true;
        else if (id === "bomb") me.bombs++;
        else if (id === "diamond") me.diamondBoost = true;
        else if (id === "clover") me.clover = true;
        openShop();
      });
    });
    document.getElementById("gm-next-lv").addEventListener("click", () => {
      if (paused || destroyed) return;
      const seed = (level + 1) * 7919 + 4399;
      setupLevel(level + 1, seed);
      startLoop();
      if (isOnline) ctx.sendAction({ lv: level, seed }, "gm_next");
    });
  }

  function update(dt) {
    if (state !== "playing" || ctx.isStealth()) return;
    timeLeft -= dt;
    if (timeLeft <= 0 || items.length === 0) {
      timeLeft = Math.max(0, timeLeft);
      miners.forEach((m) => { m.strength = false; m.diamondBoost = false; m.clover = false; });
      openShop();
      return;
    }

    for (const o of items) {
      o.shine += dt * 3;
      if (o.vx) { o.x += o.vx * dt; if (o.x < 52 || o.x > W - 52) o.vx *= -1; }
    }

    for (const m of miners) {
      if (m.mode === "swing") {
        m.angle += m.dir * 1.38 * dt;
        if (m.angle > 1.24) { m.angle = 1.24; m.dir = -1; }
        if (m.angle < -1.24) { m.angle = -1.24; m.dir = 1; }
      } else if (m.mode === "extend") {
        gearAngle += dt * 8;
        m.len += 450 * dt;
        const hx = m.x + Math.sin(m.angle) * m.len, hy = m.y + Math.cos(m.angle) * m.len;
        if (hx < 12 || hx > W - 12 || hy > H - 12) m.mode = "retract";
        else {
          for (let i = items.length - 1; i >= 0; i--) {
            const o = items[i];
            if (Math.hypot(hx - o.x, hy - o.y) <= o.r + 10) {
              items.splice(i, 1);
              if (o.kind === "tnt") {
                spawnBoom(o.x, o.y);
                for (let j = items.length - 1; j >= 0; j--) if (Math.hypot(items[j].x - o.x, items[j].y - o.y) < 120) items.splice(j, 1);
                m.mode = "retract";
              } else { m.grab = o; m.mode = "retract"; }
              break;
            }
          }
        }
      } else if (m.mode === "retract") {
        gearAngle -= dt * (m.grab ? 4 : 9);
        let spd = m.grab ? 380 / m.grab.weight : 540;
        if (m.strength && m.grab) spd *= 2.1;
        m.len -= spd * dt;
        if (m.len <= 38) {
          m.len = 38; m.mode = "swing";
          if (m.grab) {
            let gain = m.grab.val;
            if (m.grab.kind === "diamond" && m.diamondBoost) gain = 900;
            if (m.grab.kind === "bag") gain = m.clover ? (380 + Math.floor(Math.random() * 420)) : (120 + Math.floor(Math.random() * 480));
            m.score += gain;
            floatTexts.push({ x: m.x, y: m.y - 26, text: `+$${gain}`, color: gain >= 400 ? "#fde047" : "#4ade80", life: 1.1 });
            m.grab = null;
          }
        }
      }
    }

    for (let i = particles.length - 1; i >= 0; i--) { const p = particles[i]; p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; if (p.life <= 0) particles.splice(i, 1); }
    for (let i = floatTexts.length - 1; i >= 0; i--) { const f = floatTexts[i]; f.life -= dt; f.y -= 36 * dt; if (f.life <= 0) floatTexts.splice(i, 1); }
    updateHud();
  }

  function updateHud() {
    document.getElementById("gm-lv").textContent = String(level);
    document.getElementById("gm-target").textContent = `$${targetScore}`;
    document.getElementById("gm-time").textContent = `${Math.ceil(timeLeft)}s`;
    if (miners[0]) document.getElementById("gm-s0").textContent = `${miners[0].name}: $${miners[0].score} · 🧨${miners[0].bombs}`;
    if (miners[1]) document.getElementById("gm-s1").textContent = `${miners[1].name}: $${miners[1].score} · 🧨${miners[1].bombs}`;
    ctx.setStatus(`黄金矿工 第${level}关 · 目标 $${targetScore} · 剩余 ${Math.ceil(timeLeft)}s`);
  }

  function drawItem(o, x, y) {
    g.save(); g.translate(x, y);
    if (o.kind.startsWith("gold")) {
      // 不规则切面金属大金块
      const gr = g.createLinearGradient(-o.r, -o.r, o.r, o.r);
      gr.addColorStop(0, "#fef9c3"); gr.addColorStop(0.35, "#facc15"); gr.addColorStop(0.75, "#ca8a04"); gr.addColorStop(1, "#713f12");
      g.fillStyle = gr;
      g.beginPath();
      o.poly.forEach(([px, py], i) => (i === 0 ? g.moveTo(px, py) : g.lineTo(px, py)));
      g.closePath(); g.fill();
      g.strokeStyle = "#854d0e"; g.lineWidth = 2; g.stroke();
      // 高光闪点
      g.fillStyle = "rgba(255,255,255,0.65)";
      g.beginPath(); g.ellipse(-o.r * 0.28, -o.r * 0.28, o.r * 0.25, o.r * 0.14, -0.5, 0, Math.PI * 2); g.fill();
    } else if (o.kind === "rock") {
      const rg = g.createLinearGradient(-o.r, -o.r, o.r, o.r);
      rg.addColorStop(0, "#94a3b8"); rg.addColorStop(0.55, "#64748b"); rg.addColorStop(1, "#334155");
      g.fillStyle = rg;
      g.beginPath();
      o.poly.forEach(([px, py], i) => (i === 0 ? g.moveTo(px, py) : g.lineTo(px, py)));
      g.closePath(); g.fill();
      g.strokeStyle = "#1e293b"; g.lineWidth = 2; g.stroke();
    } else if (o.kind === "diamond") {
      // 闪耀蓝宝石切面钻石
      const dg = g.createLinearGradient(0, -o.r, 0, o.r);
      dg.addColorStop(0, "#ffffff"); dg.addColorStop(0.4, "#38bdf8"); dg.addColorStop(1, "#0369a1");
      g.fillStyle = dg;
      g.beginPath();
      g.moveTo(-o.r * 0.6, -o.r * 0.85); g.lineTo(o.r * 0.6, -o.r * 0.85);
      g.lineTo(o.r * 1.1, -o.r * 0.15); g.lineTo(0, o.r * 1.05); g.lineTo(-o.r * 1.1, -o.r * 0.15);
      g.closePath(); g.fill();
      g.strokeStyle = "#e0f2fe"; g.lineWidth = 1.6; g.stroke();
      if (Math.sin(o.shine) > 0.3) {
        g.strokeStyle = "#fff"; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(-o.r * 0.4, -o.r * 1.2); g.lineTo(-o.r * 0.4, -o.r * 0.6); g.moveTo(-o.r * 0.7, -o.r * 0.9); g.lineTo(-o.r * 0.1, -o.r * 0.9); g.stroke();
      }
    } else if (o.kind === "bag") {
      g.fillStyle = "#b45309"; g.beginPath(); g.ellipse(0, 4, 15, 14, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#d97706"; g.beginPath(); g.moveTo(-8, -8); g.lineTo(8, -8); g.lineTo(5, -16); g.lineTo(-5, -16); g.closePath(); g.fill();
      g.strokeStyle = "#fde047"; g.lineWidth = 2; g.beginPath(); g.moveTo(-7, -7); g.lineTo(7, -7); g.stroke();
      g.fillStyle = "#fef08a"; g.font = "bold 15px Consolas"; g.textAlign = "center"; g.fillText("?", 0, 10);
    } else if (o.kind === "tnt") {
      g.fillStyle = "#b91c1c"; g.beginPath(); g.roundRect(-16, -18, 32, 36, 4); g.fill();
      g.fillStyle = "#1e293b"; g.fillRect(-16, -12, 32, 4); g.fillRect(-16, 8, 32, 4);
      g.fillStyle = "#fef08a"; g.font = "bold 11px Consolas"; g.textAlign = "center"; g.fillText("TNT", 0, 4);
    } else if (o.kind === "mole") {
      const dir = o.vx >= 0 ? 1 : -1;
      g.scale(dir, 1);
      g.fillStyle = "#92400e"; g.beginPath(); g.ellipse(0, 2, 16, 11, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fde047"; g.beginPath(); g.arc(4, -6, 9, Math.PI, Math.PI * 2); g.fill(); // 矿工小安全帽
      g.fillStyle = "#fff"; g.beginPath(); g.arc(10, -2, 3, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#0f172a"; g.beginPath(); g.arc(11, -2, 1.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#38bdf8"; g.beginPath(); g.arc(16, 2, 5, 0, Math.PI * 2); g.fill(); // 叼着蓝钻！
    }
    g.restore();
  }

  function drawMiner(m) {
    // 矿车木架 + 转动铁齿轮
    g.fillStyle = "#78350f"; g.fillRect(m.x - 36, m.y - 12, 72, 14);
    g.fillStyle = "#451a03"; g.fillRect(m.x - 38, m.y - 2, 76, 6);
    // 矿工老头（白胡子 + 红领巾 + 宽边牛仔矿帽）
    g.fillStyle = m.idx === 0 ? "#2563eb" : "#ea580c";
    g.beginPath(); g.roundRect(m.x - 18, m.y - 44, 36, 32, 8); g.fill();
    g.fillStyle = "#dc2626"; g.beginPath(); g.moveTo(m.x - 10, m.y - 42); g.lineTo(m.x + 10, m.y - 42); g.lineTo(m.x, m.y - 30); g.closePath(); g.fill();
    g.fillStyle = "#fed7aa"; g.beginPath(); g.arc(m.x, m.y - 54, 13, 0, Math.PI * 2); g.fill();
    // 蓬松白胡子
    g.fillStyle = "#f8fafc"; g.beginPath(); g.arc(m.x, m.y - 46, 10, 0, Math.PI); g.fill();
    // 宽边矿帽 + 头灯
    g.fillStyle = "#d97706"; g.beginPath(); g.ellipse(m.x, m.y - 62, 20, 5, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(m.x, m.y - 63, 12, Math.PI, Math.PI * 2); g.fill();
    g.fillStyle = "#fef08a"; g.beginPath(); g.arc(m.x, m.y - 69, 4, 0, Math.PI * 2); g.fill();
    // 旋转铁绞盘
    g.save(); g.translate(m.x, m.y); g.rotate(gearAngle);
    g.fillStyle = "#475569"; g.beginPath(); g.arc(0, 0, 12, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#cbd5e1"; g.lineWidth = 2.5;
    for (let k = 0; k < 4; k++) { g.rotate(Math.PI / 4); g.beginPath(); g.moveTo(-11, 0); g.lineTo(11, 0); g.stroke(); }
    g.restore();

    // 钢丝绳与双爪铁钩
    const hx = m.x + Math.sin(m.angle) * m.len, hy = m.y + Math.cos(m.angle) * m.len;
    g.strokeStyle = "#cbd5e1"; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(m.x, m.y); g.lineTo(hx, hy); g.stroke();

    g.save(); g.translate(hx, hy); g.rotate(-m.angle);
    g.strokeStyle = "#e2e8f0"; g.lineWidth = 3.2;
    g.beginPath(); g.arc(0, 6, 11, Math.PI * 0.15, Math.PI * 0.85, true); g.stroke();
    g.fillStyle = "#64748b"; g.beginPath(); g.arc(0, 0, 5, 0, Math.PI * 2); g.fill();
    g.restore();

    if (m.grab) drawItem(m.grab, hx, hy + m.grab.r * 0.45);
  }

  function draw() {
    // 1. 暖阳西部矿山天空 + 远山剪影
    const sky = g.createLinearGradient(0, 0, 0, 110);
    sky.addColorStop(0, "#1e3a5f"); sky.addColorStop(0.65, "#d97706"); sky.addColorStop(1, "#fcd34d");
    g.fillStyle = sky; g.fillRect(0, 0, W, 110);
    g.fillStyle = "rgba(120,53,15,0.45)";
    g.beginPath(); g.moveTo(0, 110); g.lineTo(110, 58); g.lineTo(240, 110); g.lineTo(410, 48); g.lineTo(620, 110); g.lineTo(760, 64); g.lineTo(W, 110); g.fill();
    // 2. 多层丰富矿洞岩层
    const soil = g.createLinearGradient(0, 108, 0, H);
    soil.addColorStop(0, "#7c3f1d"); soil.addColorStop(0.35, "#592b12"); soil.addColorStop(0.75, "#3b1c0c"); soil.addColorStop(1, "#221006");
    g.fillStyle = soil; g.fillRect(0, 108, W, H - 108);
    g.fillStyle = "#166534"; g.fillRect(0, 104, W, 8);
    g.fillStyle = "#22c55e"; g.fillRect(0, 104, W, 3);
    for (const pb of pebbles) {
      g.fillStyle = `rgba(255,237,213,${pb.a})`;
      g.beginPath(); g.arc(pb.x, pb.y, pb.r, 0, Math.PI * 2); g.fill();
    }

    for (const o of items) drawItem(o, o.x, o.y);
    for (const m of miners) drawMiner(m);

    for (const p of particles) {
      g.fillStyle = p.color; g.globalAlpha = Math.max(0, p.life * 2);
      g.beginPath(); g.arc(p.x, p.y, 4.5, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    for (const f of floatTexts) {
      g.fillStyle = f.color; g.globalAlpha = Math.min(1, f.life * 1.4);
      g.font = "bold 18px Consolas, 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(f.text, f.x, f.y);
    }
    g.globalAlpha = 1;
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
    if (["Space", "ArrowDown", "ArrowUp"].includes(e.code)) e.preventDefault();
    if (isLocal) {
      if (e.code === "KeyS") launchHook(miners[0], false);
      if (e.code === "KeyW") useBomb(miners[0], false);
      if (e.code === "ArrowDown") launchHook(miners[1], false);
      if (e.code === "ArrowUp") useBomb(miners[1], false);
    } else {
      if (e.code === "Space" || e.code === "ArrowDown" || e.code === "KeyS") launchHook(miners[myIdx], true);
      if (e.code === "ArrowUp" || e.code === "KeyW") useBomb(miners[myIdx], true);
    }
  }
  canvas.addEventListener("mousedown", () => launchHook(miners[myIdx], true));
  window.addEventListener("keydown", onKeyDown);
  document.getElementById("gm-restart").addEventListener("click", () => {
    if (paused || destroyed) return;
    const seed = Date.now();
    initGame(seed);
    startLoop();
    if (isOnline) ctx.sendAction({ seed }, "gm_reset");
  });

  initGame(Number.isFinite(ctx.initData?.seed) ? ctx.initData.seed : 439901);
  startLoop();

  return {
    undo() {},
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        stopLoop();
      } else {
        lastTs = 0;
        if (state === "playing") startLoop();
      }
    },
    onRemoteAction(payload, type) {
      if (destroyed || !payload) return false;
      if (type === "gm_launch") {
        if (!Number.isInteger(payload.idx) || !miners[payload.idx]) return false;
        if (payload.idx === myIdx) return true;
        if (Number.isFinite(payload.angle)) {
          miners[payload.idx].angle = Math.max(-1.24, Math.min(1.24, payload.angle));
        }
        const applied = launchHook(miners[payload.idx], false, true);
        if (paused) draw();
        return applied;
      }
      if (type === "gm_bomb") {
        if (!Number.isInteger(payload.idx) || !miners[payload.idx]) return false;
        if (payload.idx === myIdx) return true;
        const applied = useBomb(miners[payload.idx], false, true);
        if (paused) draw();
        return applied;
      }
      if (type === "gm_next") {
        const lv = Number.isInteger(payload.lv) && payload.lv >= 1 ? payload.lv : level + 1;
        const seed = Number.isFinite(payload.seed) ? payload.seed : lv * 7919 + 4399;
        setupLevel(lv, seed);
        if (!paused) startLoop();
        else draw();
        return true;
      }
      if (type === "gm_reset") {
        initGame(Number.isFinite(payload.seed) ? payload.seed : 439901);
        if (!paused) startLoop();
        else draw();
        return true;
      }
      return false;
    },
    destroy() {
      destroyed = true;
      paused = true;
      stopLoop();
      window.removeEventListener("keydown", onKeyDown);
    },
  };
};
