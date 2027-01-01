window.Games = window.Games || {};

// 4399 经典：Q 版泡泡堂（修复放泡卡死 + 拐角顺滑滑行 + 2.5D 精致美术 · 单机AI / 双人同屏 / 局域网2~4人）
window.Games.createBomberman = function (ctx) {
  const COLS = 13, ROWS = 11, TILE = 48;
  const W = COLS * TILE, H = ROWS * TILE;
  const isOnline = ctx.mode === "online";
  const isLocal = ctx.mode === "local";
  const myRole = ctx.myRole || ctx.role;
  const isHost = myRole === "host" || (!myRole && ctx.seat === 0);
  const mySeat = isOnline
    ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat < 4 ? ctx.seat : (isHost ? 0 : 1))
    : 0;

  function findPlayerBySeat(seat) {
    return players.find((p) => p && p.idx === seat) || null;
  }

  const SKINS = [
    { body: "#38bdf8", dark: "#0284c7", hat: "#1d4ed8", name: "蓝宝" },
    { body: "#fb923c", dark: "#ea580c", hat: "#9a3412", name: "橙子" },
    { body: "#c084fc", dark: "#9333ea", hat: "#6b21a8", name: "紫电" },
    { body: "#4ade80", dark: "#16a34a", hat: "#166534", name: "绿豆" },
  ];

  let grid = [], items = [], bombs = [], flames = [], pops = [], players = [];
  let gameOver = false, banner = "", resultReported = false;
  const keys = {};
  let rafId = null, lastTs = 0, syncTimer = null;
  let paused = false, destroyed = false;
  let syncBusy = false;
  const lastSent = new Map();

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud">
      <span class="hud-pill" id="bm-p0" style="color:#7dd3fc;">蓝宝 💣1 🔥2</span>
      <span class="hud-pill" id="bm-p1" style="color:#fdba74;">橙子 💣1 🔥2</span>
      <span class="hud-pill hud-pill-accent" id="bm-status">4399 Q版泡泡堂</span>
    </div>
    <canvas id="bm-canvas" class="game-stage-canvas" width="${W}" height="${H}"></canvas>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="bm-restart">↺ 再来一局</button>
      <span class="pk-tip">${isLocal ? "P1: WASD+Space | P2: 方向键+Enter" : "WASD / 方向键移动 · Space 放水泡 · 炸箱子抢 💣多泡 / 🔥长火 / 👟加速鞋"}</span>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("bm-canvas");
  const g = canvas.getContext("2d");

  function mulberry32(a) {
    return () => { let t = a += 0x6D2B79F5; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  function initArena(seed = Date.now()) {
    const rng = mulberry32(seed);
    grid = Array.from({ length: ROWS }, () => Array(COLS).fill(0));
    items = []; bombs = []; flames = []; pops = []; gameOver = false; banner = ""; resultReported = false;

    const safe = new Set(["1,1","1,2","2,1", "1,11","1,10","2,11", "9,1","8,1","9,2", "9,11","8,11","9,10"]);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (r === 0 || r === ROWS - 1 || c === 0 || c === COLS - 1 || (r % 2 === 0 && c % 2 === 0)) {
          grid[r][c] = 1;
        } else if (!safe.has(`${r},${c}`) && rng() < 0.62) {
          grid[r][c] = 2;
        }
      }
    }

    const spawns = [[1.5, 1.5], [11.5, 9.5], [11.5, 1.5], [1.5, 9.5]];
    players = [];
    if (isOnline) {
      const seenSeats = new Set();
      const seatEntries = [];
      if (Array.isArray(ctx.players) && ctx.players.length > 0) {
        ctx.players.forEach((meta, arrIdx) => {
          if (!meta || typeof meta !== "object") return;
          const seat = Number.isInteger(meta.seat) ? meta.seat : arrIdx;
          if (seat < 0 || seat >= 4 || seenSeats.has(seat)) return;
          seenSeats.add(seat);
          seatEntries.push({ seat, meta });
        });
      }
      if (seatEntries.length === 0) {
        const fallbackSeats = new Set([0, 1]);
        if (mySeat >= 0 && mySeat < 4) fallbackSeats.add(mySeat);
        for (const seat of fallbackSeats) {
          seatEntries.push({ seat, meta: null });
        }
      }
      seatEntries.sort((a, b) => a.seat - b.seat);
      for (const { seat, meta } of seatEntries) {
        const sk = SKINS[seat % SKINS.length];
        const pName = meta?.nickname || meta?.name || sk.name;
        const isOnlineAi = isHost && Boolean(meta?.isAi || meta?.connected === false);
        players.push({
          idx: seat, name: pName, skin: sk,
          x: spawns[seat][0], y: spawns[seat][1],
          speed: 3.9, maxBombs: 1, range: 2, alive: true, walkT: 0, dir: 2,
          isAi: isOnlineAi,
          aiDir: [0, 0], aiTimer: 0,
        });
      }
    } else {
      const count = isLocal ? 2 : 4;
      for (let i = 0; i < count; i++) {
        const sk = SKINS[i % SKINS.length];
        const pName = i === 0 ? "你(P1)" : isLocal ? "P2" : `AI_${sk.name}`;
        players.push({
          idx: i, name: pName, skin: sk,
          x: spawns[i][0], y: spawns[i][1],
          speed: 3.9, maxBombs: 1, range: 2, alive: true, walkT: 0, dir: 2,
          isAi: !(i === 0 || (isLocal && i === 1)),
          aiDir: [0, 0], aiTimer: 0,
        });
      }
    }
    updateHud();
  }

  const RAD = 0.28; // 更灵巧的碰撞半径，彻底杜绝拐角卡顿！

  function overlapsCell(px, py, c, r) {
    return px + RAD > c && px - RAD < c + 1 && py + RAD > r && py - RAD < r + 1;
  }

  function isSolidFor(p, c, r) {
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return true;
    if (grid[r][c] !== 0) return true;
    for (const b of bombs) {
      if (b.c === c && b.r === r) {
        // 只要玩家离开前还处于该炸弹的 passThrough 集合中，就绝不会被自己放的炸弹卡死！
        if (b.passThrough && b.passThrough.has(p.idx)) return false;
        return true;
      }
    }
    return false;
  }

  function canStand(p, nx, ny) {
    const c0 = Math.floor(nx - RAD), c1 = Math.floor(nx + RAD);
    const r0 = Math.floor(ny - RAD), r1 = Math.floor(ny + RAD);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (isSolidFor(p, c, r)) return false;
      }
    }
    return true;
  }

  function placeBomb(p, broadcast = true) {
    if (!p || !p.alive || gameOver) return;
    const c = Math.floor(p.x), r = Math.floor(p.y);
    if (bombs.filter((b) => b.owner === p.idx).length >= p.maxBombs) return;
    if (bombs.some((b) => b.r === r && b.c === c)) return;
    const pass = new Set();
    players.forEach((pl) => { if (pl.alive && overlapsCell(pl.x, pl.y, c, r)) pass.add(pl.idx); });
    bombs.push({ r, c, owner: p.idx, range: p.range, timer: 2.35, passThrough: pass });
    if (isOnline && broadcast && (p.idx === mySeat || (isHost && p.isAi))) {
      ctx.sendAction({ seat: p.idx, r, c, range: p.range }, "bm_bomb");
    }
  }

  function detonate(b) {
    const idx = bombs.indexOf(b);
    if (idx !== -1) bombs.splice(idx, 1);
    const addFlame = (r, c, center = false) => {
      flames.push({ r, c, timer: 0.44, center });
      for (let k = 0; k < 5; k++) {
        const a = Math.random() * Math.PI * 2, sp = 35 + Math.random() * 90;
        pops.push({ x: (c + 0.5) * TILE, y: (r + 0.5) * TILE, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.36, color: k % 2 ? "#7dd3fc" : "#e0f2fe" });
      }
      const chain = bombs.find((ob) => ob.r === r && ob.c === c);
      if (chain) detonate(chain);
    };
    addFlame(b.r, b.c, true);
    for (const [dr, dc] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      for (let k = 1; k <= b.range; k++) {
        const nr = b.r + dr * k, nc = b.c + dc * k;
        if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS || grid[nr][nc] === 1) break;
        addFlame(nr, nc, false);
        if (grid[nr][nc] === 2) {
          grid[nr][nc] = 0;
          if (Math.random() < 0.42) {
            const kinds = ["bomb", "fire", "speed"];
            items.push({ r: nr, c: nc, kind: kinds[Math.floor(Math.random() * kinds.length)], t: 0 });
          }
          break;
        }
      }
    }
  }

  function movePlayer(p, dx, dy, dt) {
    const step = p.speed * dt;
    if (dx !== 0) {
      p.dir = dx > 0 ? 1 : 3;
      const nx = p.x + dx * step;
      if (canStand(p, nx, p.y)) {
        p.x = nx;
      } else {
        // 经典泡泡堂拐角顺滑辅助：贴近通道中心自动微调 Y！
        const targetY = Math.floor(p.y) + 0.5;
        const diffY = targetY - p.y;
        if (Math.abs(diffY) > 0.02 && Math.abs(diffY) < 0.42) {
          const ny = p.y + Math.sign(diffY) * Math.min(Math.abs(diffY), step * 1.15);
          if (canStand(p, p.x, ny)) p.y = ny;
        }
      }
    }
    if (dy !== 0) {
      p.dir = dy > 0 ? 2 : 0;
      const ny = p.y + dy * step;
      if (canStand(p, p.x, ny)) {
        p.y = ny;
      } else {
        const targetX = Math.floor(p.x) + 0.5;
        const diffX = targetX - p.x;
        if (Math.abs(diffX) > 0.02 && Math.abs(diffX) < 0.42) {
          const nx = p.x + Math.sign(diffX) * Math.min(Math.abs(diffX), step * 1.15);
          if (canStand(p, nx, p.y)) p.x = nx;
        }
      }
    }
    if (dx || dy) p.walkT += dt * 11;

    // 玩家彻底离开炸弹格后，再解除穿透权限（绝不会卡住！）
    for (const b of bombs) {
      if (b.passThrough && b.passThrough.has(p.idx) && !overlapsCell(p.x, p.y, b.c, b.r)) {
        b.passThrough.delete(p.idx);
      }
    }

    const pr = Math.floor(p.y), pc = Math.floor(p.x);
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].r === pr && items[i].c === pc) {
        const it = items.splice(i, 1)[0];
        if (it.kind === "bomb") p.maxBombs = Math.min(6, p.maxBombs + 1);
        else if (it.kind === "fire") p.range = Math.min(6, p.range + 1);
        else if (it.kind === "speed") p.speed = Math.min(6.4, p.speed + 0.55);
      }
    }
  }

  function isDangerTile(r, c) {
    for (const b of bombs) {
      if (b.r === r && Math.abs(b.c - c) <= b.range) return true;
      if (b.c === c && Math.abs(b.r - r) <= b.range) return true;
    }
    return flames.some((f) => f.r === r && f.c === c);
  }

  function updateAi(p, dt) {
    p.aiTimer -= dt;
    const r = Math.floor(p.y), c = Math.floor(p.x);
    const inDanger = isDangerTile(r, c);
    if (p.aiTimer <= 0 || inDanger) {
      const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
      const safeDirs = dirs.filter(([dc, dr]) => !isSolidFor(p, c + dc, r + dr) && !isDangerTile(r + dr, c + dc));
      if (safeDirs.length > 0) p.aiDir = safeDirs[Math.floor(Math.random() * safeDirs.length)];
      else {
        const openDirs = dirs.filter(([dc, dr]) => !isSolidFor(p, c + dc, r + dr));
        p.aiDir = openDirs.length ? openDirs[Math.floor(Math.random() * openDirs.length)] : [0, 0];
      }
      p.aiTimer = inDanger ? 0.16 : 0.42 + Math.random() * 0.45;
      const nearCrate = dirs.some(([dc, dr]) => grid[r + dr]?.[c + dc] === 2);
      const nearEnemy = players.some((o) => o !== p && o.alive && Math.hypot(o.x - p.x, o.y - p.y) < 2.2);
      if (!inDanger && (nearCrate || nearEnemy) && safeDirs.length > 0 && Math.random() < 0.42) placeBomb(p, isOnline && isHost);
    }
    movePlayer(p, p.aiDir[0], p.aiDir[1], dt);
  }

  function update(dt) {
    if (gameOver || ctx.isStealth()) return;
    const me = findPlayerBySeat(mySeat);
    if (me && me.alive) {
      let dx = 0, dy = 0;
      if (keys.KeyW || (!isLocal && keys.ArrowUp)) dy -= 1;
      if (keys.KeyS || (!isLocal && keys.ArrowDown)) dy += 1;
      if (keys.KeyA || (!isLocal && keys.ArrowLeft)) dx -= 1;
      if (keys.KeyD || (!isLocal && keys.ArrowRight)) dx += 1;
      if (dx || dy) movePlayer(me, dx, dy, dt);
    }
    const localP2 = isLocal ? findPlayerBySeat(1) : null;
    if (localP2?.alive) {
      let dx = 0, dy = 0;
      if (keys.ArrowUp) dy -= 1; if (keys.ArrowDown) dy += 1;
      if (keys.ArrowLeft) dx -= 1; if (keys.ArrowRight) dx += 1;
      if (dx || dy) movePlayer(localP2, dx, dy, dt);
    }

    for (const p of players) if (p.alive && p.isAi) updateAi(p, dt);
    for (const it of items) it.t += dt;
    for (let i = bombs.length - 1; i >= 0; i--) { bombs[i].timer -= dt; if (bombs[i].timer <= 0) detonate(bombs[i]); }
    for (let i = flames.length - 1; i >= 0; i--) { flames[i].timer -= dt; if (flames[i].timer <= 0) flames.splice(i, 1); }
    for (let i = pops.length - 1; i >= 0; i--) { const o = pops[i]; o.life -= dt; o.x += o.vx * dt; o.y += o.vy * dt; if (o.life <= 0) pops.splice(i, 1); }

    for (const p of players) {
      if (!p.alive) continue;
      if (flames.some((f) => f.r === Math.floor(p.y) && f.c === Math.floor(p.x))) {
        p.alive = false;
        ctx.log(`bomberman -> 💥 ${p.name} 被水泡炸飞了！`, "warn");
      }
    }

    const alive = players.filter((p) => p.alive);
    if (players.length > 1 ? alive.length <= 1 : alive.length === 0) {
      gameOver = true;
      banner = alive.length === 1 ? `🏆 ${alive[0].name} 获胜！` : "💥 同归于尽！";
      ctx.log(`bomberman -> ${banner}`, "ok");
      if (!isLocal && !resultReported && typeof ctx.reportResult === "function") {
        resultReported = true;
        const outcome = alive.length === 0 ? (players.length > 1 ? "draw" : "loss") : alive[0].idx === mySeat ? "win" : "loss";
        const score = (outcome === "win" ? 100 : 0) + (me ? (me.maxBombs - 1) * 10 + (me.range - 2) * 10 + Math.round((me.speed - 3.9) / 0.55) * 10 : 0);
        ctx.reportResult(outcome, Math.max(0, Math.round(score || 0)));
      }
    }
    updateHud();
  }

  function updateHud() {
    const p0 = players[0], p1 = players[1];
    const p0El = document.getElementById("bm-p0");
    const p1El = document.getElementById("bm-p1");
    if (p0El && p0) {
      p0El.style.color = p0.skin.body;
      p0El.textContent = `${p0.name}${p0.alive ? "" : "(淘汰)"} 💣${p0.maxBombs} 🔥${p0.range}`;
    }
    if (p1El) {
      if (p1) {
        p1El.style.color = p1.skin.body;
        p1El.textContent = `${p1.name}${p1.alive ? "" : "(淘汰)"} 💣${p1.maxBombs} 🔥${p1.range}`;
      } else {
        p1El.textContent = "等待其他玩家";
      }
    }
    document.getElementById("bm-status").textContent = gameOver ? banner : `存活 ${players.filter((p) => p.alive).length}/${players.length}`;
    ctx.setStatus(gameOver ? banner : `Q版泡泡堂 · 存活 ${players.filter((p) => p.alive).length} 人`);
  }

  function draw() {
    g.clearRect(0, 0, W, H);
    // 1. 精致花园石板草地
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const x = c * TILE, y = r * TILE;
        g.fillStyle = (r + c) % 2 === 0 ? "#4d7c4f" : "#447046";
        g.fillRect(x, y, TILE, TILE);
        g.fillStyle = "rgba(255,255,255,0.04)";
        g.fillRect(x + 2, y + 2, TILE - 4, 3);
        if (grid[r][c] === 1) {
          // 2.5D 立体石墩
          g.fillStyle = "rgba(0,0,0,0.28)"; g.fillRect(x + 4, y + 6, TILE - 4, TILE - 4);
          const sg = g.createLinearGradient(x, y, x, y + TILE);
          sg.addColorStop(0, "#94a3b8"); sg.addColorStop(0.75, "#475569"); sg.addColorStop(1, "#334155");
          g.fillStyle = sg; g.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
          g.fillStyle = "#cbd5e1"; g.fillRect(x + 4, y + 4, TILE - 8, 12);
          g.strokeStyle = "#1e293b"; g.strokeRect(x + 1, y + 1, TILE - 2, TILE - 2);
        } else if (grid[r][c] === 2) {
          // 2.5D 精致带铆钉木箱
          g.fillStyle = "rgba(0,0,0,0.25)"; g.fillRect(x + 5, y + 7, TILE - 6, TILE - 6);
          const cg = g.createLinearGradient(x, y, x, y + TILE);
          cg.addColorStop(0, "#f59e0b"); cg.addColorStop(0.5, "#d97706"); cg.addColorStop(1, "#92400e");
          g.fillStyle = cg; g.fillRect(x + 2, y + 2, TILE - 4, TILE - 4);
          g.strokeStyle = "#78350f"; g.lineWidth = 3; g.strokeRect(x + 5, y + 5, TILE - 10, TILE - 10);
          g.fillStyle = "#fef3c7";
          for (const [rx, ry] of [[8,8],[TILE-10,8],[8,TILE-10],[TILE-10,TILE-10]]) g.fillRect(x + rx, y + ry, 3, 3);
          g.lineWidth = 1;
        }
      }
    }

    // 2. 漂浮发光道具
    for (const it of items) {
      const cx = (it.c + 0.5) * TILE, cy = (it.r + 0.5) * TILE + Math.sin(it.t * 5) * 3;
      const glow = g.createRadialGradient(cx, cy, 4, cx, cy, 19);
      glow.addColorStop(0, "rgba(254,240,138,0.85)"); glow.addColorStop(1, "rgba(250,204,21,0)");
      g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, 19, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#0f172a"; g.beginPath(); g.arc(cx, cy, 13, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#fde047"; g.lineWidth = 2; g.stroke(); g.lineWidth = 1;
      g.font = "16px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(it.kind === "bomb" ? "💣" : it.kind === "fire" ? "🔥" : "👟", cx, cy + 1);
    }

    // 3. 晶莹Q弹水泡
    const pulse = Math.sin(performance.now() / 100) * 2.5;
    for (const b of bombs) {
      const cx = (b.c + 0.5) * TILE, cy = (b.r + 0.5) * TILE;
      g.fillStyle = "rgba(0,0,0,0.3)"; g.beginPath(); g.ellipse(cx, cy + 16, 15, 6, 0, 0, Math.PI * 2); g.fill();
      const gr = g.createRadialGradient(cx - 6, cy - 6, 2, cx, cy, 18 + pulse);
      gr.addColorStop(0, "#ffffff"); gr.addColorStop(0.35, "#38bdf8"); gr.addColorStop(0.85, "#0284c7"); gr.addColorStop(1, "#0c4a6e");
      g.fillStyle = gr; g.beginPath(); g.ellipse(cx, cy, 17 + pulse, 16 - pulse * 0.6, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "rgba(255,255,255,0.75)"; g.beginPath(); g.ellipse(cx - 6, cy - 6, 5, 3, -0.6, 0, Math.PI * 2); g.fill();
    }

    // 4. 水柱喷射与水花粒子
    for (const f of flames) {
      const x = f.c * TILE, y = f.r * TILE, a = Math.min(1, f.timer * 2.6);
      const fg = g.createRadialGradient(x + 24, y + 24, 4, x + 24, y + 24, 28);
      fg.addColorStop(0, `rgba(255,255,255,${a})`); fg.addColorStop(0.5, `rgba(56,189,248,${a * 0.92})`); fg.addColorStop(1, `rgba(2,132,199,${a * 0.65})`);
      g.fillStyle = fg; g.fillRect(x + 2, y + 2, TILE - 4, TILE - 4);
    }
    for (const o of pops) {
      g.fillStyle = o.color; g.globalAlpha = Math.max(0, o.life * 2.5);
      g.beginPath(); g.arc(o.x, o.y, 4, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;

    // 5. Q版带小帽子可爱泡泡堂角色
    for (const p of players) {
      if (!p.alive) continue;
      const cx = p.x * TILE, bob = Math.abs(Math.sin(p.walkT)) * 4;
      const cy = p.y * TILE - bob;
      g.fillStyle = "rgba(0,0,0,0.34)"; g.beginPath(); g.ellipse(cx, p.y * TILE + 17, 15, 6, 0, 0, Math.PI * 2); g.fill();
      // 小身子
      g.fillStyle = p.skin.dark; g.beginPath(); g.roundRect(cx - 12, cy + 2, 24, 14, 7); g.fill();
      // 大头 + 腮红 + 灵动眼睛
      const hg = g.createRadialGradient(cx - 4, cy - 8, 2, cx, cy - 4, 16);
      hg.addColorStop(0, "#fff7ed"); hg.addColorStop(1, "#fed7aa");
      g.fillStyle = hg; g.beginPath(); g.arc(cx, cy - 5, 14, 0, Math.PI * 2); g.fill();
      // 彩色贝雷帽
      g.fillStyle = p.skin.body; g.beginPath(); g.arc(cx, cy - 10, 14, Math.PI, Math.PI * 2); g.fill();
      g.fillStyle = p.skin.hat; g.fillRect(cx - 14, cy - 11, 28, 4);
      g.fillStyle = "#fde047"; g.beginPath(); g.arc(cx, cy - 23, 3.5, 0, Math.PI * 2); g.fill();
      // 眼睛与腮红
      g.fillStyle = "#0f172a";
      g.beginPath(); g.arc(cx - 5, cy - 3, 2.3, 0, Math.PI * 2); g.arc(cx + 5, cy - 3, 2.3, 0, Math.PI * 2); g.fill();
      g.fillStyle = "rgba(244,63,94,0.45)";
      g.beginPath(); g.ellipse(cx - 9, cy, 3, 1.8, 0, 0, Math.PI * 2); g.ellipse(cx + 9, cy, 3, 1.8, 0, 0, Math.PI * 2); g.fill();
      // 昵称标签
      g.fillStyle = "rgba(15,23,42,0.72)"; g.fillRect(cx - 24, cy - 38, 48, 13);
      g.fillStyle = "#f8fafc"; g.font = "bold 9.5px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(p.name.slice(0, 6), cx, cy - 28);
    }

    if (gameOver) {
      g.fillStyle = "rgba(15,23,42,0.84)"; g.fillRect(W / 2 - 175, H / 2 - 36, 350, 72);
      g.strokeStyle = "#38bdf8"; g.lineWidth = 2; g.strokeRect(W / 2 - 175, H / 2 - 36, 350, 72);
      g.fillStyle = "#fde047"; g.font = "bold 20px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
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
      const toSync = players.filter((p) => p && (p.idx === mySeat || (isHost && p.isAi)));
      if (toSync.length === 0) return;
      const now = Date.now();
      syncBusy = true;
      try {
        for (const p of toSync) {
          if (destroyed || paused || gameOver) break;
          const x = +p.x.toFixed(2), y = +p.y.toFixed(2);
          const key = `${x}:${y}:${p.alive ? 1 : 0}`;
          const prev = lastSent.get(p.idx);
          if (prev && prev.key === key && now - prev.at < 1000) continue;
          lastSent.set(p.idx, { key, at: now });
          await ctx.sendAction({ seat: p.idx, x, y, alive: p.alive }, "pvp_state");
        }
      } catch { /* ignore relay errors */ }
      finally { syncBusy = false; }
    }, 105);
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
    if (e.code === "Space") placeBomb(findPlayerBySeat(mySeat), true);
    if (isLocal && e.code === "Enter") placeBomb(findPlayerBySeat(1), false);
  }
  function onKeyUp(e) { keys[e.code] = false; }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  document.getElementById("bm-restart").addEventListener("click", () => {
    if (paused || destroyed) return;
    const seed = Date.now();
    initArena(seed);
    startLoop();
    startSync();
    if (isOnline) ctx.sendAction({ seed }, "bm_reset");
  });

  initArena(Number.isFinite(ctx.initData?.seed) ? ctx.initData.seed : 20264399);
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
      if (destroyed || !payload) return;
      if (type === "bm_reset") {
        // 暂停回放期间仍重置对局模型，但保持循环与同步停止直到恢复
        initArena(Number.isFinite(payload.seed) ? payload.seed : 20264399);
        lastSent.clear();
        if (!paused) {
          startLoop();
          startSync();
        } else {
          draw();
        }
        return;
      }
      if (!Number.isInteger(payload.seat) || payload.seat === mySeat) return;
      const p = findPlayerBySeat(payload.seat);
      if (!p) return;
      if (isHost && p.isAi) return;
      if (type === "pvp_state") {
        if (Number.isFinite(payload.x)) p.x = Math.max(0.5, Math.min(COLS - 0.5, payload.x));
        if (Number.isFinite(payload.y)) p.y = Math.max(0.5, Math.min(ROWS - 0.5, payload.y));
        if (typeof payload.alive === "boolean") p.alive = payload.alive;
        updateHud();
        if (paused) draw();
      } else if (type === "bm_bomb") {
        const r = Number.isInteger(payload.r) ? payload.r : -1;
        const c = Number.isInteger(payload.c) ? payload.c : -1;
        const range = Number.isInteger(payload.range) ? Math.max(1, Math.min(6, payload.range)) : 2;
        if (r >= 0 && r < ROWS && c >= 0 && c < COLS && !bombs.some((b) => b.r === r && b.c === c)) {
          bombs.push({ r, c, owner: payload.seat, range, timer: 2.35, passThrough: new Set([payload.seat]) });
          if (paused) draw();
        }
      }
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
