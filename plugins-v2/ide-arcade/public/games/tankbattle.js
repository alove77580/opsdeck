window.Games = window.Games || {};

// 4399 / FC 经典：坦克大战（修复过关重置命数/拐弯卡墙/坦克穿模/误伤老鹰/炮弹对撞 + 金属装甲美术）
window.Games.createTankBattle = function (ctx) {
  const GRID = 13, TILE = 42;
  const W = GRID * TILE, H = GRID * TILE;
  const isOnline = ctx.mode === "online";
  const isLocal = ctx.mode === "local";
  const is2P = isLocal || isOnline;
  const myRole = ctx.myRole || ctx.role;
  const isHost = myRole === "host" || (!myRole && ctx.seat === 0);
  const myIdx = isOnline ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat <= 1 ? ctx.seat : (isHost ? 0 : 1)) : 0;

  let map = []; // 0空 1砖墙 2钢墙 3草丛 4基地
  let players = [], enemies = [], bullets = [], powerups = [], booms = [];
  let wave = 1, enemiesLeft = 12, spawnTimer = 1, freezeTimer = 0, fortTimer = 0, gameOver = false, banner = "";
  const keys = {};
  let rafId = null, lastTs = 0, syncTimer = null;
  let paused = false, destroyed = false;
  let syncBusy = false, lastSentKey = "", lastSentAt = 0;

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud">
      <span class="hud-pill hud-pill-accent">第 <strong id="tk-wave">1</strong> 关</span>
      <span class="hud-pill" style="color:#fda4af;">敌军剩余: <strong id="tk-left">12</strong></span>
      <span class="hud-pill" id="tk-p1" style="color:#fde047;">P1 命:3 Lv.1</span>
      <span class="hud-pill" id="tk-p2" style="color:#4ade80;display:${is2P ? "inline-flex" : "none"};">P2 命:3 Lv.1</span>
    </div>
    <canvas id="tk-canvas" class="game-stage-canvas" width="${W}" height="${H}"></canvas>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="tk-restart">↺ 重新开战</button>
      <span class="pk-tip">${isLocal ? "P1: WASD+Space | P2: 方向键+Enter" : "WASD/方向键移动 · Space开炮 · 守卫底部老鹰，吃 ⭐升穿甲 / 🛡护盾 / ⏱定身 / 🏗钢壁 / 💣清屏！"}</span>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("tk-canvas");
  const g = canvas.getContext("2d");

  const LAYOUT = [
    ".............",
    ".1.1.1.1.1.1.",
    ".1.1.121.1.1.",
    ".1.1..3..1.1.",
    "...1.111.1...",
    "2..3.....3..2",
    ".11..1.1..11.",
    ".....121.....",
    ".1.1.....1.1.",
    ".1.1.111.1.1.",
    ".1...1.1...1.",
    ".....111.....",
    ".....141.....",
  ];

  function initStage(wv = 1, keepPlayers = false) {
    wave = wv;
    map = LAYOUT.map((row) => row.split("").map((ch) => (ch === "." ? 0 : Number(ch))));
    enemies = []; bullets = []; powerups = []; booms = [];
    enemiesLeft = 10 + wv * 2;
    spawnTimer = 0.8; freezeTimer = 0; fortTimer = 0; gameOver = false; banner = "";

    const makeP = (idx, x, prev = null) => ({
      idx, x, y: 12 * TILE + 6, dir: 0,
      w: 30, h: 30,
      lives: prev ? Math.max(1, prev.lives) : 3,
      tier: prev ? prev.tier : 1,
      shield: 3.5, fireCd: 0, alive: true, tread: 0,
      color: idx === 0 ? "#facc15" : "#4ade80",
      dark: idx === 0 ? "#a16207" : "#15803d",
    });
    if (keepPlayers && players.length) {
      players = players.map((p, i) => makeP(i, (i === 0 ? 4 : 8) * TILE + 6, p));
    } else {
      players = is2P ? [makeP(0, 4 * TILE + 6), makeP(1, 8 * TILE + 6)] : [makeP(0, 4 * TILE + 6)];
    }
    updateHud();
  }

  function boxesOverlap(ax, ay, aw, ah, bx, by, bw, bh) {
    return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
  }

  function rectBlocked(x, y, w, h, self = null) {
    if (x < 0 || y < 0 || x + w > W || y + h > H) return true;
    const c0 = Math.floor(x / TILE), c1 = Math.floor((x + w - 1) / TILE);
    const r0 = Math.floor(y / TILE), r1 = Math.floor((y + h - 1) / TILE);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const v = map[r]?.[c];
        if (v === 1 || v === 2 || v === 4) return true;
      }
    }
    // 坦克彼此不再穿模！
    for (const o of [...players, ...enemies]) {
      if (!o.alive || o === self) continue;
      if (boxesOverlap(x, y, w, h, o.x, o.y, o.w, o.h)) return true;
    }
    return false;
  }

  function fireTank(t, isPlayer, broadcast = true, fromRemote = false) {
    if (!t || !t.alive) return false;
    // 暂停回放期间物理计时冻结，绕过冷却限制且不写入 fireCd 以免阻塞后续历史开炮
    const bypassCd = fromRemote && paused;
    if (!bypassCd && t.fireCd > 0) return false;
    if (!bypassCd) {
      t.fireCd = isPlayer ? Math.max(0.24, 0.44 - t.tier * 0.06) : 0.95;
    }
    const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    const [dx, dy] = dirs[t.dir];
    const spd = isPlayer ? (330 + t.tier * 45) : 260;
    bullets.push({
      x: t.x + t.w / 2 + dx * 16, y: t.y + t.h / 2 + dy * 16,
      vx: dx * spd, vy: dy * spd,
      isPlayer, owner: t.idx ?? -1, pierce: isPlayer && t.tier >= 3,
    });
    if (isOnline && isPlayer && broadcast && t.idx === myIdx) {
      ctx.sendAction({ idx: myIdx, x: Math.round(t.x), y: Math.round(t.y), dir: t.dir }, "tk_fire");
    }
    return true;
  }

  function spawnEnemy() {
    if (enemiesLeft <= 0 || enemies.length >= 4) return;
    const xs = [6, 6 * TILE + 6, 12 * TILE + 6];
    const x = xs[Math.floor(Math.random() * xs.length)];
    if (rectBlocked(x, 6, 30, 30, null)) return; // 出生点被占则稍后再刷，绝不叠怪！
    const kind = Math.random() < 0.25 ? "heavy" : Math.random() < 0.48 ? "fast" : "normal";
    enemies.push({
      x, y: 6, dir: 2, w: 30, h: 30, alive: true, fireCd: 1.0, aiTimer: 0.8, tread: 0,
      hp: kind === "heavy" ? 3 : 1,
      spd: kind === "fast" ? 136 : kind === "heavy" ? 76 : 98,
      color: kind === "heavy" ? "#fb7185" : kind === "fast" ? "#38bdf8" : "#cbd5e1",
      dark: kind === "heavy" ? "#9f1239" : kind === "fast" ? "#0369a1" : "#475569",
    });
    enemiesLeft--;
  }

  function setBaseFort(wallType) {
    for (const [r, c] of [[11,5],[11,6],[11,7],[12,5],[12,7]]) map[r][c] = wallType;
  }

  function spawnBoom(x, y, rad = 24) { booms.push({ x, y, rad, life: 0.34 }); }

  function update(dt) {
    if (gameOver || ctx.isStealth()) return;
    if (freezeTimer > 0) freezeTimer = Math.max(0, freezeTimer - dt);
    if (fortTimer > 0) {
      fortTimer -= dt;
      if (fortTimer <= 0) setBaseFort(1);
    }

    const moveP = (p, u, d, l, r, fireKey) => {
      if (!p || !p.alive) return;
      if (p.fireCd > 0) p.fireCd -= dt;
      if (p.shield > 0) p.shield -= dt;
      let dx = 0, dy = 0;
      if (u) { dy = -1; p.dir = 0; }
      else if (d) { dy = 1; p.dir = 2; }
      else if (l) { dx = -1; p.dir = 3; }
      else if (r) { dx = 1; p.dir = 1; }
      if (dx || dy) {
        p.tread += dt * 16;
        const spd = 144 + p.tier * 10;
        const nx = p.x + dx * spd * dt, ny = p.y + dy * spd * dt;
        if (!rectBlocked(nx, ny, p.w, p.h, p)) {
          p.x = nx; p.y = ny;
        } else {
          // 坦克拐弯自动对齐 42px 车道，绝不卡墙角！
          if (dx !== 0) {
            const snapY = Math.round((p.y - 6) / TILE) * TILE + 6;
            const diff = snapY - p.y;
            if (Math.abs(diff) > 0.5 && Math.abs(diff) < 18) {
              const ty = p.y + Math.sign(diff) * Math.min(Math.abs(diff), spd * dt);
              if (!rectBlocked(p.x, ty, p.w, p.h, p)) p.y = ty;
            }
          } else if (dy !== 0) {
            const snapX = Math.round((p.x - 6) / TILE) * TILE + 6;
            const diff = snapX - p.x;
            if (Math.abs(diff) > 0.5 && Math.abs(diff) < 18) {
              const tx = p.x + Math.sign(diff) * Math.min(Math.abs(diff), spd * dt);
              if (!rectBlocked(tx, p.y, p.w, p.h, p)) p.x = tx;
            }
          }
        }
      }
      if (fireKey) fireTank(p, true, true);

      for (let i = powerups.length - 1; i >= 0; i--) {
        const pw = powerups[i];
        if (Math.hypot(p.x + 15 - pw.x, p.y + 15 - pw.y) < 28) {
          powerups.splice(i, 1);
          if (pw.kind === "star") { p.tier = Math.min(3, p.tier + 1); ctx.log("tank -> ⭐ 坦克火力升级（Lv.3 可穿钢墙）！", "ok"); }
          else if (pw.kind === "shield") { p.shield = 8; ctx.log("tank -> 🛡 获得无敌护盾！", "ok"); }
          else if (pw.kind === "freeze") { freezeTimer = 6.5; ctx.log("tank -> ⏱ 敌军全员定身！", "ok"); }
          else if (pw.kind === "fort") { fortTimer = 12; setBaseFort(2); ctx.log("tank -> 🏗 老鹰基地升级为钢墙防护 12 秒！", "ok"); }
          else if (pw.kind === "bomb") {
            enemies.forEach((e) => { spawnBoom(e.x + 15, e.y + 15, 32); e.alive = false; });
            enemies = []; ctx.log("tank -> 💣 全屏轰炸清场！", "ok");
          }
        }
      }
    };

    moveP(
      players[myIdx],
      keys.KeyW || (!isLocal && keys.ArrowUp),
      keys.KeyS || (!isLocal && keys.ArrowDown),
      keys.KeyA || (!isLocal && keys.ArrowLeft),
      keys.KeyD || (!isLocal && keys.ArrowRight),
      keys.Space
    );
    if (isLocal && players[1]) moveP(players[1], keys.ArrowUp, keys.ArrowDown, keys.ArrowLeft, keys.ArrowRight, keys.Enter);

    spawnTimer -= dt;
    if (spawnTimer <= 0) { spawnEnemy(); spawnTimer = 2.4; }

    for (const e of enemies) {
      if (!e.alive || freezeTimer > 0) continue;
      if (e.fireCd > 0) e.fireCd -= dt;
      e.aiTimer -= dt;
      const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      const [dx, dy] = dirs[e.dir];
      const nx = e.x + dx * e.spd * dt, ny = e.y + dy * e.spd * dt;
      if (rectBlocked(nx, ny, e.w, e.h, e) || e.aiTimer <= 0) {
        e.dir = Math.random() < 0.45 ? 2 : Math.floor(Math.random() * 4);
        e.aiTimer = 0.65 + Math.random() * 1.1;
      } else { e.x = nx; e.y = ny; e.tread += dt * 12; }
      if (e.fireCd <= 0 && Math.random() < 0.36) fireTank(e, false, false);
    }

    // 炮弹对撞抵消 + 碰撞判定
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      if (!b) continue;
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (b.x < 0 || b.x > W || b.y < 0 || b.y > H) { bullets.splice(i, 1); continue; }

      // 敌我炮弹空中互抵
      let cancelled = false;
      for (let j = i - 1; j >= 0; j--) {
        if (bullets[j].isPlayer !== b.isPlayer && Math.hypot(bullets[j].x - b.x, bullets[j].y - b.y) < 10) {
          spawnBoom(b.x, b.y, 12);
          bullets.splice(i, 1); bullets.splice(j, 1); i--; cancelled = true; break;
        }
      }
      if (cancelled) continue;

      const c = Math.floor(b.x / TILE), r = Math.floor(b.y / TILE);
      const cell = map[r]?.[c];
      if (cell === 1) { map[r][c] = 0; spawnBoom(b.x, b.y, 18); bullets.splice(i, 1); continue; }
      if (cell === 2) { if (b.pierce) map[r][c] = 0; spawnBoom(b.x, b.y, 14); bullets.splice(i, 1); continue; }
      if (cell === 4) {
        if (!b.isPlayer) { // 防止玩家误伤自家老鹰基地！
          map[r][c] = 0; gameOver = true; banner = "💥 老鹰基地被摧毁！";
          spawnBoom(b.x, b.y, 48);
        }
        bullets.splice(i, 1); continue;
      }

      if (b.isPlayer) {
        let hit = false;
        for (let j = enemies.length - 1; j >= 0; j--) {
          const e = enemies[j];
          if (b.x > e.x && b.x < e.x + e.w && b.y > e.y && b.y < e.y + e.h) {
            e.hp--; hit = true;
            if (e.hp <= 0) {
              spawnBoom(e.x + 15, e.y + 15, 28);
              if (Math.random() < 0.3) {
                const ks = ["star", "shield", "freeze", "fort", "bomb"];
                powerups.push({ x: e.x + 15, y: e.y + 15, kind: ks[Math.floor(Math.random() * ks.length)] });
              }
              enemies.splice(j, 1);
            }
            break;
          }
        }
        if (hit) { bullets.splice(i, 1); continue; }
      } else {
        for (const p of players) {
          if (!p.alive || p.shield > 0) continue;
          if (b.x > p.x && b.x < p.x + p.w && b.y > p.y && b.y < p.y + p.h) {
            bullets.splice(i, 1);
            spawnBoom(p.x + 15, p.y + 15, 28);
            p.lives--;
            if (p.lives > 0) { p.x = (p.idx === 0 ? 4 : 8) * TILE + 6; p.y = 12 * TILE + 6; p.shield = 3.5; p.tier = 1; }
            else p.alive = false;
            break;
          }
        }
      }
    }

    for (let i = booms.length - 1; i >= 0; i--) { booms[i].life -= dt; if (booms[i].life <= 0) booms.splice(i, 1); }

    if (players.every((p) => !p.alive)) { gameOver = true; banner = "💥 我方全军覆没！"; }
    else if (enemiesLeft === 0 && enemies.length === 0) {
      ctx.log(`tank -> 🏆 第 ${wave} 关全歼敌军！保留火力进入第 ${wave + 1} 关`, "ok");
      initStage(wave + 1, true); // 保留命数与火力等级！
    }
    updateHud();
  }

  function updateHud() {
    document.getElementById("tk-wave").textContent = String(wave);
    document.getElementById("tk-left").textContent = String(enemiesLeft + enemies.length);
    if (players[0]) document.getElementById("tk-p1").textContent = `P1 命:${players[0].lives} Lv.${players[0].tier}`;
    if (players[1]) document.getElementById("tk-p2").textContent = `P2 命:${players[1].lives} Lv.${players[1].tier}`;
    ctx.setStatus(gameOver ? banner : `坦克大战 第${wave}关 · 剩余敌军 ${enemiesLeft + enemies.length}`);
  }

  function drawTank(t) {
    if (!t.alive) return;
    g.save();
    g.translate(t.x + t.w / 2, t.y + t.h / 2);
    g.rotate(t.dir * (Math.PI / 2));
    // 装甲履带（带滚动齿纹）
    g.fillStyle = "#1e293b"; g.fillRect(-15, -15, 7, 30); g.fillRect(8, -15, 7, 30);
    g.fillStyle = "#475569";
    const off = Math.floor(t.tread) % 6;
    for (let y = -14 + off; y < 14; y += 6) { g.fillRect(-15, y, 7, 2); g.fillRect(8, y, 7, 2); }
    // 立体装甲车体 + 炮塔 + 金属炮管
    g.fillStyle = t.dark; g.fillRect(-10, -13, 20, 26);
    g.fillStyle = t.color; g.fillRect(-8, -11, 16, 22);
    g.fillStyle = t.dark; g.beginPath(); g.arc(0, 0, 7.5, 0, Math.PI * 2); g.fill();
    g.fillStyle = t.color; g.beginPath(); g.arc(0, 0, 5.5, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#e2e8f0"; g.fillRect(-2.5, -19, 5, 16);
    g.fillStyle = "#475569"; g.fillRect(-3.5, -20, 7, 3);
    g.restore();
    if (t.shield > 0) {
      g.strokeStyle = "#38bdf8"; g.lineWidth = 2.5;
      g.beginPath(); g.arc(t.x + 15, t.y + 15, 20 + Math.sin(performance.now() / 80) * 2, 0, Math.PI * 2); g.stroke();
      g.lineWidth = 1;
    }
  }

  function draw() {
    g.fillStyle = "#0b1120"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(148,163,184,0.04)";
    for (let i = 0; i <= GRID; i++) {
      g.beginPath(); g.moveTo(i * TILE, 0); g.lineTo(i * TILE, H); g.stroke();
      g.beginPath(); g.moveTo(0, i * TILE); g.lineTo(W, i * TILE); g.stroke();
    }
    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        const v = map[r][c], x = c * TILE, y = r * TILE;
        if (v === 1) {
          g.fillStyle = "#c2410c"; g.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
          g.fillStyle = "#7c2d12";
          g.fillRect(x + 1, y + 13, TILE - 2, 2); g.fillRect(x + 1, y + 27, TILE - 2, 2);
          g.fillRect(x + 20, y + 1, 2, 13); g.fillRect(x + 10, y + 15, 2, 12); g.fillRect(x + 28, y + 15, 2, 12); g.fillRect(x + 20, y + 29, 2, 12);
        } else if (v === 2) {
          const sg = g.createLinearGradient(x, y, x + TILE, y + TILE);
          sg.addColorStop(0, "#e2e8f0"); sg.addColorStop(0.5, "#94a3b8"); sg.addColorStop(1, "#475569");
          g.fillStyle = sg; g.fillRect(x + 2, y + 2, TILE - 4, TILE - 4);
          g.strokeStyle = "#1e293b"; g.strokeRect(x + 8, y + 8, TILE - 16, TILE - 16);
        } else if (v === 4) {
          g.fillStyle = "#1e293b"; g.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
          g.strokeStyle = "#fde047"; g.lineWidth = 2; g.strokeRect(x + 3, y + 3, TILE - 6, TILE - 6); g.lineWidth = 1;
          g.font = "28px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
          g.fillText("🦅", x + TILE / 2, y + TILE / 2 + 2);
        }
      }
    }

    players.forEach(drawTank);
    enemies.forEach(drawTank);

    for (const b of bullets) {
      g.fillStyle = b.isPlayer ? "#fde047" : "#fb7185";
      g.beginPath(); g.arc(b.x, b.y, 4.5, 0, Math.PI * 2); g.fill();
    }

    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        if (map[r][c] === 3) {
          g.fillStyle = "rgba(22, 163, 74, 0.8)";
          g.fillRect(c * TILE + 2, r * TILE + 2, TILE - 4, TILE - 4);
          g.fillStyle = "rgba(74, 222, 128, 0.4)";
          g.fillRect(c * TILE + 8, r * TILE + 8, 10, 10); g.fillRect(c * TILE + 24, r * TILE + 22, 10, 10);
        }
      }
    }

    g.font = "20px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    for (const pw of powerups) {
      g.fillStyle = "rgba(250,204,21,0.28)"; g.beginPath(); g.arc(pw.x, pw.y, 16, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#fde047"; g.stroke();
      g.fillText(pw.kind === "star" ? "⭐" : pw.kind === "shield" ? "🛡" : pw.kind === "freeze" ? "⏱" : pw.kind === "fort" ? "🏗" : "💣", pw.x, pw.y + 1);
    }

    for (const bm of booms) {
      const a = Math.max(0, bm.life * 3);
      const bg = g.createRadialGradient(bm.x, bm.y, 2, bm.x, bm.y, bm.rad * (1.25 - bm.life));
      bg.addColorStop(0, `rgba(254,240,138,${a})`); bg.addColorStop(0.5, `rgba(249,115,22,${a * 0.9})`); bg.addColorStop(1, "rgba(220,38,38,0)");
      g.fillStyle = bg; g.beginPath(); g.arc(bm.x, bm.y, bm.rad * (1.25 - bm.life), 0, Math.PI * 2); g.fill();
    }

    if (gameOver) {
      g.fillStyle = "rgba(15,23,42,0.86)"; g.fillRect(W / 2 - 165, H / 2 - 36, 330, 72);
      g.strokeStyle = "#fb7185"; g.lineWidth = 2; g.strokeRect(W / 2 - 165, H / 2 - 36, 330, 72);
      g.fillStyle = "#fb7185"; g.font = "bold 20px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(banner, W / 2, H / 2 + 4);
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
    if (!isOnline || destroyed || paused || gameOver || syncTimer !== null) return;
    syncTimer = setInterval(async () => {
      if (syncBusy || destroyed || paused || gameOver || ctx.isStealth()) return;
      const p = players[myIdx];
      if (!p) return;
      const x = Math.round(p.x), y = Math.round(p.y);
      const key = `${x}:${y}:${p.dir}:${p.alive ? 1 : 0}`;
      const now = Date.now();
      if (key === lastSentKey && now - lastSentAt < 1000) return;
      syncBusy = true;
      lastSentKey = key;
      lastSentAt = now;
      try { await ctx.sendAction({ idx: myIdx, x, y, dir: p.dir, alive: p.alive }, "pvp_state"); }
      catch { /* ignore relay errors */ }
      finally { syncBusy = false; }
    }, 95);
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
  document.getElementById("tk-restart").addEventListener("click", () => {
    if (paused || destroyed) return;
    initStage(1, false);
    lastSentKey = "";
    startLoop();
    startSync();
    if (isOnline) ctx.sendAction({}, "tk_reset");
  });

  initStage(1, false);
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
      } else {
        lastTs = 0;
        if (!gameOver) {
          startLoop();
          startSync();
        }
      }
    },
    onRemoteAction(payload, type) {
      if (destroyed || !payload) return false;
      if (type === "tk_reset") {
        // 暂停回放期间仍重置战场，但保持循环与同步停止直到恢复
        initStage(1, false);
        lastSentKey = "";
        lastSentAt = 0;
        if (!paused) {
          startLoop();
          startSync();
        } else {
          draw();
        }
        return true;
      }
      if (type !== "pvp_state" && type !== "tk_fire") return false;
      if (!Number.isInteger(payload.idx) || !players[payload.idx]) return false;
      if (payload.idx === myIdx) return true;
      const target = players[payload.idx];
      if (type === "pvp_state") {
        if (Number.isFinite(payload.x)) target.x = Math.max(0, Math.min(W - target.w, payload.x));
        if (Number.isFinite(payload.y)) target.y = Math.max(0, Math.min(H - target.h, payload.y));
        if (Number.isInteger(payload.dir) && payload.dir >= 0 && payload.dir <= 3) target.dir = payload.dir;
        if (typeof payload.alive === "boolean") target.alive = payload.alive;
        updateHud();
        if (paused) draw();
        return true;
      }
      if (Number.isFinite(payload.x)) target.x = Math.max(0, Math.min(W - target.w, payload.x));
      if (Number.isFinite(payload.y)) target.y = Math.max(0, Math.min(H - target.h, payload.y));
      if (Number.isInteger(payload.dir) && payload.dir >= 0 && payload.dir <= 3) target.dir = payload.dir;
      const fired = fireTank(target, true, false, true);
      if (paused) draw();
      return fired;
    },
    destroy() {
      destroyed = true;
      paused = true;
      stopLoop();
      stopSync();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    },
  };
};
