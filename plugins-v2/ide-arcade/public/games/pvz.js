window.Games = window.Games || {};

// 4399 经典塔防：植物大战僵尸（彻底修复每帧重建卡片导致点不动Bug + 精绘矢量卡通植物/僵尸/除草机 + 5x9后院草坪）
window.Games.createPvz = function (ctx) {
  const ROWS = 5, COLS = 9, CELL_W = 82, CELL_H = 84, OFF_X = 72, OFF_Y = 34;
  const W = OFF_X + COLS * CELL_W + 26, H = OFF_Y + ROWS * CELL_H + 18;

  const PLANTS = [
    { id: "sun",    name: "向日葵", icon: "🌻", cost: 50,  hp: 90,  cd: 5.0 },
    { id: "pea",    name: "豌豆",   icon: "🌱", cost: 100, hp: 100, cd: 5.0 },
    { id: "ice",    name: "寒冰",   icon: "❄️", cost: 175, hp: 100, cd: 6.5 },
    { id: "nut",    name: "坚果墙", icon: "🥜", cost: 50,  hp: 480, cd: 11.0 },
    { id: "potato", name: "土豆雷", icon: "🥔", cost: 25,  hp: 65,  cd: 10.0 },
    { id: "cherry", name: "樱桃弹", icon: "🍒", cost: 150, hp: 999, cd: 16.0 },
  ];

  let sun = 150, selected = "sun", shovel = false;
  let grid = [], zombies = [], peas = [], suns = [], mowers = [], fx = [];
  let cds = {}, skySunTimer = 4.2, spawnTimer = 5.5, kills = 0, targetKills = 28;
  let gameOver = false, won = false, resultReported = false, animT = 0, hoverCell = null;

  function reportRoundResult(outcome, score) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(score || 0)));
    }
  }
  let rafId = null, lastTs = 0;
  let paused = false, destroyed = false;

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud" style="gap:8px;">
      <span class="hud-pill hud-pill-accent">☀️ <strong id="pvz-sun">150</strong></span>
      <div id="pvz-cards" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
      <button type="button" class="pvz-card-btn" id="pvz-shovel">⛏️ 铲子</button>
      <span class="hud-pill" id="pvz-prog" style="color:#86efac;">波次进度 0/28</span>
    </div>
    <canvas id="pvz-canvas" class="game-stage-canvas" width="${W}" height="${H}" style="cursor:pointer;"></canvas>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="pvz-restart">↺ 重种草坪</button>
      <span class="pk-tip">先选上方植物卡片再点草坪种植 · 点 ☀️ 阳光球收集 · 5台除草机兜底护院！</span>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("pvz-canvas");
  const g = canvas.getContext("2d");
  const cardsEl = document.getElementById("pvz-cards");
  const shovelBtn = document.getElementById("pvz-shovel");
  const sunEl = document.getElementById("pvz-sun");
  const progEl = document.getElementById("pvz-prog");

  // 卡片 DOM 只创建一次！彻底修复每帧 innerHTML 重建导致点击被吞的致命 Bug！
  const cardButtons = {};
  PLANTS.forEach((p) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pvz-card-btn";
    btn.dataset.id = p.id;
    btn.innerHTML = `<span>${p.icon} ${p.name}</span><small style="color:#fde047;">$${p.cost}</small><span class="pvz-cd" style="font-size:10px;color:#94a3b8;"></span>`;
    btn.addEventListener("click", () => {
      if (paused || destroyed) return;
      shovel = false;
      selected = p.id;
      syncCardStates();
    });
    cardsEl.appendChild(btn);
    cardButtons[p.id] = btn;
  });

  function syncCardStates() {
    sunEl.textContent = String(sun);
    progEl.textContent = `波次进度 ${kills}/${targetKills}`;
    shovelBtn.classList.toggle("selected", shovel);
    for (const p of PLANTS) {
      const btn = cardButtons[p.id];
      const cd = cds[p.id] || 0;
      btn.classList.toggle("selected", !shovel && selected === p.id);
      btn.classList.toggle("cooling", cd > 0 || sun < p.cost);
      const cdSpan = btn.querySelector(".pvz-cd");
      const txt = cd > 0 ? `${Math.ceil(cd)}s` : "";
      if (cdSpan.textContent !== txt) cdSpan.textContent = txt;
    }
    ctx.setStatus(won ? "🏆 植物大战僵尸胜利！" : gameOver ? "🧟 防线失守" : `植物大战僵尸 · ☀️${sun} · 击退 ${kills}/${targetKills}`);
  }

  function resetGame() {
    sun = 150; selected = "sun"; shovel = false;
    grid = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    zombies = []; peas = []; suns = []; fx = []; cds = {};
    mowers = Array.from({ length: ROWS }, (_, r) => ({ r, x: 14, active: false, used: false }));
    skySunTimer = 4.0; spawnTimer = 5.5; kills = 0; gameOver = false; won = false; resultReported = false;
    syncCardStates();
  }

  function spawnSun(x, y, targetY, val = 25) { suns.push({ x, y, targetY, val, life: 11 }); }

  function spawnZombie() {
    const r = Math.floor(Math.random() * ROWS);
    const roll = Math.random();
    let kind = "normal", hp = 120, spd = 22;
    if (kills > 13 && roll < 0.28) { kind = "bucket"; hp = 320; spd = 19; }
    else if (kills > 4 && roll < 0.56) { kind = "cone"; hp = 210; spd = 21; }
    else if (kills > 9 && roll > 0.82) { kind = "fast"; hp = 105; spd = 35; }
    zombies.push({ r, x: W + 18, hp, maxHp: hp, spd, kind, slow: 0, eatCd: 0, step: Math.random() * 6 });
  }

  function update(dt) {
    animT += dt;
    if (gameOver || won || ctx.isStealth()) return;
    for (const k of Object.keys(cds)) if (cds[k] > 0) cds[k] = Math.max(0, cds[k] - dt);

    skySunTimer -= dt;
    if (skySunTimer <= 0) {
      spawnSun(OFF_X + 45 + Math.random() * (COLS * CELL_W - 90), 10, OFF_Y + 60 + Math.random() * (ROWS * CELL_H - 95), 25);
      skySunTimer = 5.8;
    }

    spawnTimer -= dt;
    if (spawnTimer <= 0 && kills + zombies.length < targetKills) {
      spawnZombie();
      if (kills > 15 && Math.random() < 0.42) spawnZombie();
      spawnTimer = Math.max(2.0, 6.0 - kills * 0.14);
    }

    for (let r = 0; r < ROWS; r++) {
      const hasZInRow = zombies.some((z) => z.r === r && z.x < W - 8);
      for (let c = 0; c < COLS; c++) {
        const pl = grid[r][c];
        if (!pl) continue;
        const cx = OFF_X + (c + 0.5) * CELL_W, cy = OFF_Y + (r + 0.5) * CELL_H;
        if (pl.id === "sun") {
          pl.timer -= dt;
          if (pl.timer <= 0) { spawnSun(cx + (Math.random() - 0.5) * 26, cy - 16, cy + 16, 25); pl.timer = 9.0; }
        } else if ((pl.id === "pea" || pl.id === "ice") && hasZInRow) {
          pl.timer -= dt;
          if (pl.timer <= 0) {
            peas.push({ r, x: cx + 22, y: cy - 10, ice: pl.id === "ice", dmg: 25 });
            pl.timer = 1.4;
          }
        } else if (pl.id === "potato") {
          if (!pl.armed) { pl.armTimer -= dt; if (pl.armTimer <= 0) pl.armed = true; }
          else {
            const hitZ = zombies.find((z) => z.r === r && Math.abs(z.x - cx) < 36);
            if (hitZ) {
              fx.push({ x: cx, y: cy, text: "SPUDOW! 💥", life: 0.9 });
              zombies.forEach((z) => { if (z.r === r && Math.abs(z.x - cx) < 68) z.hp -= 550; });
              grid[r][c] = null;
            }
          }
        } else if (pl.id === "cherry") {
          pl.timer -= dt;
          if (pl.timer <= 0) {
            fx.push({ x: cx, y: cy, text: "BOOM! 💥", life: 0.95 });
            zombies.forEach((z) => { if (Math.abs(z.r - r) <= 1 && Math.abs(z.x - cx) < CELL_W * 1.65) z.hp -= 900; });
            grid[r][c] = null;
          }
        }
      }
    }

    for (let i = peas.length - 1; i >= 0; i--) {
      const p = peas[i];
      p.x += 360 * dt;
      if (p.x > W + 20) { peas.splice(i, 1); continue; }
      const hitZ = zombies.find((z) => z.r === p.r && Math.abs(z.x - p.x) < 24);
      if (hitZ) { hitZ.hp -= p.dmg; if (p.ice) hitZ.slow = 3.5; peas.splice(i, 1); }
    }

    for (let i = zombies.length - 1; i >= 0; i--) {
      const z = zombies[i];
      if (z.hp <= 0) { zombies.splice(i, 1); kills++; continue; }
      if (z.slow > 0) z.slow -= dt;

      // 精准啃咬前方紧邻格子的植物
      const frontC = Math.floor((z.x - 16 - OFF_X) / CELL_W);
      const pl = frontC >= 0 && frontC < COLS ? grid[z.r][frontC] : null;
      if (pl && pl.id !== "cherry" && !(pl.id === "potato" && pl.armed)) {
        z.eatCd -= dt;
        if (z.eatCd <= 0) { pl.hp -= 24; z.eatCd = 0.7; if (pl.hp <= 0) grid[z.r][frontC] = null; }
      } else {
        z.x -= z.spd * (z.slow > 0 ? 0.5 : 1) * dt;
        z.step += dt * (z.slow > 0 ? 3 : 6);
      }

      if (z.x < OFF_X - 4) {
        const mw = mowers[z.r];
        if (mw && !mw.used) { mw.active = true; mw.used = true; }
        else if (!mw?.active) { gameOver = true; ctx.log("pvz -> 🧟 僵尸进屋了！", "err"); reportRoundResult("loss", kills); }
      }
    }

    for (const mw of mowers) {
      if (!mw.active) continue;
      mw.x += 430 * dt;
      zombies.forEach((z) => { if (z.r === mw.r && Math.abs(z.x - mw.x) < 38) z.hp = 0; });
      if (mw.x > W + 40) mw.active = false;
    }

    for (let i = suns.length - 1; i >= 0; i--) {
      const s = suns[i];
      if (s.y < s.targetY) s.y += 68 * dt;
      s.life -= dt;
      if (s.life <= 0) suns.splice(i, 1);
    }
    for (let i = fx.length - 1; i >= 0; i--) { fx[i].life -= dt; if (fx[i].life <= 0) fx.splice(i, 1); }

    if (kills >= targetKills && zombies.length === 0) { won = true; ctx.log("pvz -> 🏆 成功保卫草坪！", "ok"); reportRoundResult("win", kills); }
    syncCardStates();
  }

  // 精绘矢量卡通植物
  function drawPlant(pl, cx, cy) {
    const sway = Math.sin(animT * 4 + cx) * 2.5;
    g.fillStyle = "rgba(0,0,0,0.22)"; g.beginPath(); g.ellipse(cx, cy + 26, 22, 7, 0, 0, Math.PI * 2); g.fill();
    if (pl.id === "sun") {
      g.strokeStyle = "#15803d"; g.lineWidth = 5; g.beginPath(); g.moveTo(cx, cy + 24); g.quadraticCurveTo(cx + sway, cy + 8, cx + sway, cy - 4); g.stroke();
      g.fillStyle = "#facc15";
      for (let a = 0; a < 10; a++) {
        const ang = (a / 10) * Math.PI * 2 + animT * 0.4;
        g.beginPath(); g.ellipse(cx + sway + Math.cos(ang) * 16, cy - 8 + Math.sin(ang) * 16, 7, 4, ang, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = "#78350f"; g.beginPath(); g.arc(cx + sway, cy - 8, 12, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fff"; g.beginPath(); g.arc(cx + sway - 4, cy - 10, 2, 0, Math.PI * 2); g.arc(cx + sway + 4, cy - 10, 2, 0, Math.PI * 2); g.fill();
    } else if (pl.id === "pea" || pl.id === "ice") {
      const main = pl.id === "ice" ? "#38bdf8" : "#4ade80", dark = pl.id === "ice" ? "#0284c7" : "#15803d";
      g.strokeStyle = dark; g.lineWidth = 5; g.beginPath(); g.moveTo(cx, cy + 24); g.lineTo(cx, cy - 2); g.stroke();
      g.fillStyle = main; g.beginPath(); g.arc(cx - 2, cy - 10, 15, 0, Math.PI * 2); g.fill();
      g.fillRect(cx + 6, cy - 17, 16, 12);
      g.fillStyle = dark; g.beginPath(); g.ellipse(cx + 22, cy - 11, 3.5, 6.5, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#0f172a"; g.beginPath(); g.arc(cx + 3, cy - 14, 2.5, 0, Math.PI * 2); g.fill();
    } else if (pl.id === "nut") {
      const ng = g.createRadialGradient(cx - 5, cy - 6, 3, cx, cy, 24);
      ng.addColorStop(0, "#d97706"); ng.addColorStop(1, "#78350f");
      g.fillStyle = ng; g.beginPath(); g.ellipse(cx, cy + 2, 20, 24, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fff"; g.beginPath(); g.arc(cx - 6, cy - 6, 4, 0, Math.PI * 2); g.arc(cx + 6, cy - 6, 4, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#0f172a"; g.beginPath(); g.arc(cx - 5, cy - 6, 2, 0, Math.PI * 2); g.arc(cx + 7, cy - 6, 2, 0, Math.PI * 2); g.fill();
      if (pl.hp < pl.maxHp * 0.6) {
        g.strokeStyle = "#451a03"; g.lineWidth = 2; g.beginPath(); g.moveTo(cx - 10, cy - 14); g.lineTo(cx - 2, cy); g.lineTo(cx - 8, cy + 12); g.stroke();
      }
    } else if (pl.id === "potato") {
      g.fillStyle = "#92400e"; g.beginPath(); g.ellipse(cx, cy + 14, 18, pl.armed ? 14 : 7, 0, 0, Math.PI * 2); g.fill();
      if (pl.armed) {
        g.fillStyle = Math.floor(animT * 6) % 2 ? "#ef4444" : "#fde047";
        g.beginPath(); g.arc(cx, cy - 3, 5, 0, Math.PI * 2); g.fill();
      }
    } else if (pl.id === "cherry") {
      g.strokeStyle = "#15803d"; g.lineWidth = 3; g.beginPath(); g.moveTo(cx - 10, cy + 4); g.quadraticCurveTo(cx, cy - 22, cx + 10, cy + 6); g.stroke();
      g.fillStyle = "#dc2626"; g.beginPath(); g.arc(cx - 11, cy + 8, 12, 0, Math.PI * 2); g.arc(cx + 11, cy + 10, 12, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fef08a"; g.fillRect(cx - 16, cy + 4, 5, 3); g.fillRect(cx + 6, cy + 6, 5, 3);
    }
    if (pl.hp < pl.maxHp && pl.id !== "cherry") {
      g.fillStyle = "rgba(0,0,0,0.6)"; g.fillRect(cx - 22, cy - 32, 44, 5);
      g.fillStyle = "#4ade80"; g.fillRect(cx - 22, cy - 32, 44 * (pl.hp / pl.maxHp), 5);
    }
    g.lineWidth = 1;
  }

  // 精绘矢量卡通僵尸
  function drawZombie(z) {
    const cy = OFF_Y + (z.r + 0.5) * CELL_H, bob = Math.abs(Math.sin(z.step)) * 4;
    g.fillStyle = "rgba(0,0,0,0.28)"; g.beginPath(); g.ellipse(z.x, cy + 28, 18, 6, 0, 0, Math.PI * 2); g.fill();
    // 棕色西装 + 蓝裤子
    g.fillStyle = z.slow > 0 ? "#0369a1" : "#334155"; g.fillRect(z.x - 8, cy + 8, 6, 20); g.fillRect(z.x + 2, cy + 8, 6, 20);
    g.fillStyle = z.slow > 0 ? "#0ea5e9" : "#78350f"; g.beginPath(); g.roundRect(z.x - 13, cy - 12 - bob, 26, 24, 5); g.fill();
    g.fillStyle = "#dc2626"; g.fillRect(z.x - 2, cy - 8 - bob, 4, 14); // 红领带
    // 僵直伸出的手臂
    g.strokeStyle = z.slow > 0 ? "#7dd3fc" : "#84cc16"; g.lineWidth = 5;
    g.beginPath(); g.moveTo(z.x - 8, cy - 4 - bob); g.lineTo(z.x - 24, cy - 6 - bob); g.stroke();
    // 绿僵尸头 + 呆萌眼
    g.fillStyle = z.slow > 0 ? "#7dd3fc" : "#a3e635"; g.beginPath(); g.arc(z.x, cy - 22 - bob, 13, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#fff"; g.beginPath(); g.arc(z.x - 5, cy - 24 - bob, 4, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#0f172a"; g.beginPath(); g.arc(z.x - 6, cy - 24 - bob, 1.8, 0, Math.PI * 2); g.fill();
    // 路障 / 铁桶防具
    if (z.kind === "cone") {
      g.fillStyle = "#f97316"; g.beginPath(); g.moveTo(z.x - 12, cy - 30 - bob); g.lineTo(z.x, cy - 52 - bob); g.lineTo(z.x + 12, cy - 30 - bob); g.closePath(); g.fill();
    } else if (z.kind === "bucket") {
      g.fillStyle = "#94a3b8"; g.fillRect(z.x - 12, cy - 46 - bob, 24, 18); g.strokeStyle = "#334155"; g.strokeRect(z.x - 12, cy - 46 - bob, 24, 18);
    }
    g.fillStyle = "rgba(0,0,0,0.65)"; g.fillRect(z.x - 20, cy - 56 - bob, 40, 5);
    g.fillStyle = "#ef4444"; g.fillRect(z.x - 20, cy - 56 - bob, 40 * Math.max(0, z.hp / z.maxHp), 5);
    g.lineWidth = 1;
  }

  function draw() {
    // 1. 院子木栅栏 + 门廊石砖 + 5x9 阳光草坪
    g.fillStyle = "#451a03"; g.fillRect(0, 0, W, OFF_Y);
    g.fillStyle = "#64748b"; g.fillRect(0, OFF_Y, OFF_X, H - OFF_Y);
    g.fillStyle = "#14532d"; g.fillRect(OFF_X, OFF_Y, W - OFF_X, H - OFF_Y);

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        g.fillStyle = (r + c) % 2 === 0 ? "#22c55e" : "#16a34a";
        g.fillRect(OFF_X + c * CELL_W, OFF_Y + r * CELL_H, CELL_W, CELL_H);
      }
    }
    if (hoverCell && !gameOver && !won) {
      g.fillStyle = shovel ? "rgba(239,68,68,0.28)" : "rgba(254,240,138,0.25)";
      g.fillRect(OFF_X + hoverCell.c * CELL_W, OFF_Y + hoverCell.r * CELL_H, CELL_W, CELL_H);
      g.strokeStyle = shovel ? "#ef4444" : "#fde047"; g.lineWidth = 2;
      g.strokeRect(OFF_X + hoverCell.c * CELL_W + 1, OFF_Y + hoverCell.r * CELL_H + 1, CELL_W - 2, CELL_H - 2);
      g.lineWidth = 1;
    }

    // 红色小推车除草机
    for (const mw of mowers) {
      if (!mw.used || mw.active) {
        const my = OFF_Y + (mw.r + 0.5) * CELL_H;
        g.fillStyle = "#dc2626"; g.beginPath(); g.roundRect(mw.x, my - 12, 34, 22, 5); g.fill();
        g.fillStyle = "#1e293b"; g.beginPath(); g.arc(mw.x + 8, my + 10, 6, 0, Math.PI * 2); g.arc(mw.x + 26, my + 10, 6, 0, Math.PI * 2); g.fill();
        g.strokeStyle = "#cbd5e1"; g.lineWidth = 3; g.beginPath(); g.moveTo(mw.x + 4, my - 10); g.lineTo(mw.x - 6, my - 22); g.stroke();
        g.lineWidth = 1;
      }
    }

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const pl = grid[r][c];
        if (pl) drawPlant(pl, OFF_X + (c + 0.5) * CELL_W, OFF_Y + (r + 0.5) * CELL_H);
      }
    }

    for (const p of peas) {
      g.fillStyle = p.ice ? "#38bdf8" : "#a3e635";
      g.beginPath(); g.arc(p.x, p.y, 7.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fff"; g.beginPath(); g.arc(p.x - 2, p.y - 2, 2.5, 0, Math.PI * 2); g.fill();
    }

    zombies.forEach(drawZombie);

    for (const s of suns) {
      const gr = g.createRadialGradient(s.x, s.y, 4, s.x, s.y, 22);
      gr.addColorStop(0, "#ffffff"); gr.addColorStop(0.5, "#facc15"); gr.addColorStop(1, "rgba(234,179,8,0)");
      g.fillStyle = gr; g.beginPath(); g.arc(s.x, s.y, 22, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#78350f"; g.font = "bold 11px Consolas"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText("+25", s.x, s.y + 1);
    }

    for (const f of fx) {
      g.fillStyle = "#fde047"; g.font = "bold 20px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(f.text, f.x, f.y - (1 - f.life) * 32);
    }

    if (gameOver || won) {
      g.fillStyle = "rgba(15,23,42,0.86)"; g.fillRect(W / 2 - 195, H / 2 - 36, 390, 72);
      g.strokeStyle = won ? "#4ade80" : "#fb7185"; g.lineWidth = 2; g.strokeRect(W / 2 - 195, H / 2 - 36, 390, 72);
      g.fillStyle = won ? "#4ade80" : "#fb7185"; g.font = "bold 22px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(won ? "🏆 植物保卫战胜利！" : "🧟 僵尸进屋了！点下方重玩", W / 2, H / 2 + 4);
    }
  }

  canvas.addEventListener("mousemove", (e) => {
    if (paused || destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (W / rect.width);
    const my = (e.clientY - rect.top) * (H / rect.height);
    const c = Math.floor((mx - OFF_X) / CELL_W), r = Math.floor((my - OFF_Y) / CELL_H);
    hoverCell = r >= 0 && r < ROWS && c >= 0 && c < COLS ? { r, c } : null;
  });
  canvas.addEventListener("mouseleave", () => { hoverCell = null; });

  canvas.addEventListener("mousedown", (e) => {
    if (paused || destroyed || gameOver || won) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (W / rect.width);
    const my = (e.clientY - rect.top) * (H / rect.height);

    for (let i = suns.length - 1; i >= 0; i--) {
      if (Math.hypot(mx - suns[i].x, my - suns[i].y) < 30) {
        sun += suns[i].val; suns.splice(i, 1); syncCardStates(); return;
      }
    }

    const c = Math.floor((mx - OFF_X) / CELL_W), r = Math.floor((my - OFF_Y) / CELL_H);
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return;

    if (shovel) { grid[r][c] = null; shovel = false; syncCardStates(); return; }
    if (grid[r][c]) return;
    const def = PLANTS.find((p) => p.id === selected);
    if (!def || sun < def.cost || (cds[def.id] || 0) > 0) return;

    sun -= def.cost;
    cds[def.id] = def.cd;
    grid[r][c] = {
      id: def.id, icon: def.icon, hp: def.hp, maxHp: def.hp,
      timer: def.id === "cherry" ? 0.55 : def.id === "sun" ? 4.2 : 0.75,
      armed: false, armTimer: 3.6,
    };
    syncCardStates();
  });

  shovelBtn.addEventListener("click", () => {
    if (paused || destroyed) return;
    shovel = !shovel;
    syncCardStates();
  });
  document.getElementById("pvz-restart").addEventListener("click", () => {
    if (paused || destroyed) return;
    resetGame();
    startLoop();
  });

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

  resetGame();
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
        if (!gameOver && !won) startLoop();
      }
    },
    destroy() {
      destroyed = true;
      paused = true;
      stopLoop();
    },
  };
};
