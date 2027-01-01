window.Games = window.Games || {};

// 4399 / 全民爆款：贪吃蛇大作战（霓虹发光光点 + 炫彩鳞片蛇身 + 加速尾焰 · AI 混战 / 局域网 2~4 人）
window.Games.createSlither = function (ctx) {
  const W = 860, H = 510, WORLD = 2000;
  const isOnline = ctx.mode === "online";
  const myRole = ctx.myRole || ctx.role || (ctx.seat === 0 ? "host" : "guest");
  const isHost = myRole === "host";
  const hasExplicitSeat = Number.isInteger(ctx.seat) && ctx.seat >= 0;
  const mySeat = isOnline ? (hasExplicitSeat ? ctx.seat : (isHost ? 0 : 1)) : 0;
  const myPeerId =
    isOnline && Array.isArray(ctx.players)
      ? ctx.players.find((p) => p && p.seat === mySeat)?.peerId || ""
      : "";
  const myName = ctx.myName || "你";
  const myId = myPeerId
    ? `peer_${myPeerId}`
    : hasExplicitSeat
    ? `${myRole}_s${mySeat}_${myName}`
    : `${myRole}_s${mySeat}_${myName}_${Math.random().toString(36).slice(2, 6)}`;

  const SKINS = [
    ["#38bdf8", "#0284c7"], ["#fb923c", "#ea580c"], ["#c084fc", "#7e22ce"],
    ["#4ade80", "#15803d"], ["#f472b6", "#be185d"], ["#facc15", "#ca8a04"], ["#2dd4bf", "#0f766e"],
  ];
  let me = null, aiSnakes = [], remoteSnakes = new Map(), orbs = [];
  let mouseX = W / 2, mouseY = H / 2, boosting = false, dead = false, kills = 0, resultReported = false;
  let rafId = null, lastTs = 0, syncTimer = null;
  let paused = false, destroyed = false, pausedAtMs = 0;
  let syncBusy = false, lastSentKey = "", lastSentAt = 0;

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud">
      <span class="hud-pill" style="color:#86efac;">🐍 长度 <strong id="sl-len">18</strong></span>
      <span class="hud-pill hud-pill-accent">💥 截杀 <strong id="sl-kills">0</strong></span>
      <span class="hud-pill" id="sl-rank" style="color:#7dd3fc;">实时排名 #1</span>
    </div>
    <canvas id="sl-canvas" class="game-stage-canvas" width="${W}" height="${H}" style="cursor:crosshair;"></canvas>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="sl-restart">↺ 重新复活</button>
      <span class="pk-tip">鼠标控制方向 · 按住左键或 Space 冲刺加速 · 绕到对手前面截杀爆一地大光点！</span>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("sl-canvas");
  const g = canvas.getContext("2d");

  function makeSnake(name, skin, isPlayer = false) {
    const x = 300 + Math.random() * (WORLD - 600), y = 300 + Math.random() * (WORLD - 600);
    const ang = Math.random() * Math.PI * 2;
    const segs = [];
    for (let i = 0; i < 18; i++) segs.push({ x: x - Math.cos(ang) * i * 6, y: y - Math.sin(ang) * i * 6 });
    return { name, skin, ang, segs, score: 18, boost: false, alive: true, isPlayer, aiTimer: 0, aiTarget: ang };
  }

  function spawnOrb(x, y, val = 1, color = null) {
    const sk = SKINS[Math.floor(Math.random() * SKINS.length)];
    orbs.push({
      x: x ?? (60 + Math.random() * (WORLD - 120)),
      y: y ?? (60 + Math.random() * (WORLD - 120)),
      val, r: val > 2 ? 7.5 : 4.5,
      color: color || sk[0],
    });
  }

  function initArena() {
    dead = false; kills = 0; resultReported = false;
    me = makeSnake(myName, SKINS[0], true);
    aiSnakes = [];
    const botNames = ["闪电蛇", "摸鱼王", "熬夜龙", "老六蛇", "冲刺手", "吃货蛇", "贪心怪", "大蟒蛇"];
    const botCount = isOnline ? 4 : 8;
    for (let i = 0; i < botCount; i++) aiSnakes.push(makeSnake(botNames[i % botNames.length], SKINS[(i + 1) % SKINS.length], false));
    orbs = [];
    for (let i = 0; i < 240; i++) spawnOrb();
  }

  function killSnake(s, killer = null) {
    if (!s.alive) return;
    s.alive = false;
    for (let i = 0; i < s.segs.length; i += 2) {
      spawnOrb(s.segs[i].x + (Math.random() - 0.5) * 14, s.segs[i].y + (Math.random() - 0.5) * 14, 3, s.skin[0]);
    }
    if (killer === me) { kills++; ctx.log(`slither -> 💥 截杀 ${s.name}！`, "ok"); }
    if (s === me) {
      dead = true;
      ctx.log("slither -> 撞车了！点「重新复活」再来！", "warn");
      if (!resultReported && typeof ctx.reportResult === "function") {
        resultReported = true;
        const finalScore = Math.max(0, Math.round(me.score || 0));
        ctx.reportResult(finalScore >= 50 ? "win" : "loss", finalScore);
      }
    }
  }

  function stepSnake(s, dt) {
    if (!s.alive) return;
    const canBoost = s.boost && s.score > 14;
    const spd = canBoost ? 290 : 168;
    if (canBoost) {
      s.score -= dt * 3.0;
      if (Math.random() < dt * 8) {
        const tail = s.segs[s.segs.length - 1];
        spawnOrb(tail.x, tail.y, 1, s.skin[0]);
      }
    }
    const head = s.segs[0];
    const nx = head.x + Math.cos(s.ang) * spd * dt, ny = head.y + Math.sin(s.ang) * spd * dt;
    if (nx < 24 || nx > WORLD - 24 || ny < 24 || ny > WORLD - 24) { killSnake(s); return; }

    s.segs.unshift({ x: nx, y: ny });
    const wantLen = Math.max(12, Math.floor(s.score));
    while (s.segs.length > wantLen) s.segs.pop();

    for (let i = orbs.length - 1; i >= 0; i--) {
      if (Math.hypot(nx - orbs[i].x, ny - orbs[i].y) < 19 + orbs[i].r) {
        s.score += orbs[i].val * 0.85; orbs.splice(i, 1);
      }
    }
  }

  function update(dt) {
    if (ctx.isStealth()) return;
    while (orbs.length < 220) spawnOrb();

    if (me.alive) {
      const targetAng = Math.atan2(mouseY - H / 2, mouseX - W / 2);
      let diff = targetAng - me.ang;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      me.ang += Math.max(-5.4 * dt, Math.min(5.4 * dt, diff));
      me.boost = boosting;
      stepSnake(me, dt);
    }

    for (let i = 0; i < aiSnakes.length; i++) {
      const s = aiSnakes[i];
      if (!s.alive) { aiSnakes[i] = makeSnake(s.name, s.skin, false); continue; }
      s.aiTimer -= dt;
      const hd = s.segs[0];
      if (hd.x < 160 || hd.x > WORLD - 160 || hd.y < 160 || hd.y > WORLD - 160) {
        s.aiTarget = Math.atan2(WORLD / 2 - hd.y, WORLD / 2 - hd.x);
      } else if (s.aiTimer <= 0) {
        let bestOrb = null, bd = 260;
        for (let k = 0; k < Math.min(30, orbs.length); k++) {
          const o = orbs[Math.floor(Math.random() * orbs.length)];
          const d = Math.hypot(o.x - hd.x, o.y - hd.y);
          if (d < bd) { bd = d; bestOrb = o; }
        }
        s.aiTarget = bestOrb ? Math.atan2(bestOrb.y - hd.y, bestOrb.x - hd.x) : s.ang + (Math.random() - 0.5) * 1.4;
        s.boost = Math.random() < 0.14;
        s.aiTimer = 0.5 + Math.random() * 0.8;
      }
      let diff = s.aiTarget - s.ang;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      s.ang += Math.max(-4.2 * dt, Math.min(4.2 * dt, diff));
      stepSnake(s, dt);
    }

    const now = Date.now();
    for (const [rid, rs] of remoteSnakes.entries()) {
      if (now - (rs.updatedAt || 0) > 6000) remoteSnakes.delete(rid);
    }

    const allSnakes = [me, ...aiSnakes, ...Array.from(remoteSnakes.values())].filter((s) => s && s.alive);
    for (const a of allSnakes) {
      if (a.isRemote) continue;
      const hd = a.segs[0];
      for (const b of allSnakes) {
        if (a === b) continue;
        for (let k = 1; k < b.segs.length; k += 2) {
          if (Math.hypot(hd.x - b.segs[k].x, hd.y - b.segs[k].y) < 13) { killSnake(a, b); break; }
        }
        if (!a.alive) break;
      }
    }

    const ranked = allSnakes.slice().sort((a, b) => b.score - a.score);
    const myRank = ranked.indexOf(me) + 1;
    document.getElementById("sl-len").textContent = String(Math.floor(me.score));
    document.getElementById("sl-kills").textContent = String(kills);
    document.getElementById("sl-rank").textContent = dead ? "已阵亡" : `实时排名 #${myRank}/${ranked.length}`;
    ctx.setStatus(dead ? "贪吃蛇大作战 · 已阵亡" : `贪吃蛇大作战 · 长度 ${Math.floor(me.score)} · #${myRank}`);
  }

  function drawSnake(s, camX, camY) {
    if (!s.alive || !s.segs.length) return;
    const rad = Math.min(16, 8.5 + Math.sqrt(s.score) * 0.36);
    for (let i = s.segs.length - 1; i >= 0; i--) {
      const p = s.segs[i];
      const sx = p.x - camX, sy = p.y - camY;
      if (sx < -30 || sx > W + 30 || sy < -30 || sy > H + 30) continue;
      if (s.boost && i % 3 === 0) {
        g.fillStyle = "rgba(254,240,138,0.22)";
        g.beginPath(); g.arc(sx, sy, rad * 1.45, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = i % 2 === 0 ? s.skin[0] : s.skin[1];
      g.beginPath(); g.arc(sx, sy, rad * (i === 0 ? 1.18 : 1), 0, Math.PI * 2); g.fill();
    }
    const hd = s.segs[0], hx = hd.x - camX, hy = hd.y - camY;
    for (const side of [-1, 1]) {
      const ex = hx + Math.cos(s.ang + side * 0.55) * (rad * 0.55);
      const ey = hy + Math.sin(s.ang + side * 0.55) * (rad * 0.55);
      g.fillStyle = "#fff"; g.beginPath(); g.arc(ex, ey, 4.2, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#0f172a"; g.beginPath(); g.arc(ex + Math.cos(s.ang) * 1.5, ey + Math.sin(s.ang) * 1.5, 2.2, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = "#f8fafc"; g.font = "bold 11px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
    g.fillText(s.name, hx, hy - rad - 9);
  }

  function draw() {
    const hd = me.segs[0] || { x: WORLD / 2, y: WORLD / 2 };
    const camX = hd.x - W / 2, camY = hd.y - H / 2;

    g.fillStyle = "#080d1a"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(56,189,248,0.06)"; g.lineWidth = 1;
    const gx0 = -(camX % 48), gy0 = -(camY % 48);
    for (let x = gx0; x < W; x += 48) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = gy0; y < H; y += 48) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }

    g.strokeStyle = "#f43f5e"; g.lineWidth = 5;
    g.strokeRect(20 - camX, 20 - camY, WORLD - 40, WORLD - 40);

    for (const o of orbs) {
      const sx = o.x - camX, sy = o.y - camY;
      if (sx < -14 || sx > W + 14 || sy < -14 || sy > H + 14) continue;
      g.fillStyle = o.color + "33"; g.beginPath(); g.arc(sx, sy, o.r * 2.1, 0, Math.PI * 2); g.fill();
      g.fillStyle = o.color; g.beginPath(); g.arc(sx, sy, o.r, 0, Math.PI * 2); g.fill();
    }

    for (const s of remoteSnakes.values()) drawSnake(s, camX, camY);
    aiSnakes.forEach((s) => drawSnake(s, camX, camY));
    drawSnake(me, camX, camY);

    const top = [me, ...aiSnakes, ...Array.from(remoteSnakes.values())]
      .filter((s) => s && s.alive).sort((a, b) => b.score - a.score).slice(0, 5);
    g.fillStyle = "rgba(15,23,42,0.8)"; g.beginPath(); g.roundRect(W - 172, 12, 160, 24 + top.length * 19, 8); g.fill();
    g.strokeStyle = "rgba(148,163,184,0.22)"; g.lineWidth = 1; g.stroke();
    g.fillStyle = "#fde047"; g.font = "bold 11.5px Consolas, 'Microsoft YaHei', sans-serif"; g.textAlign = "left";
    g.fillText("🏆 蛇王榜 TOP 5", W - 160, 29);
    top.forEach((s, idx) => {
      g.fillStyle = s === me ? "#4ade80" : "#e2e8f0";
      g.fillText(`${idx + 1}. ${s.name.slice(0, 7)}  ${Math.floor(s.score)}`, W - 160, 48 + idx * 19);
    });

    if (dead) {
      g.fillStyle = "rgba(15,23,42,0.86)"; g.fillRect(W / 2 - 165, H / 2 - 36, 330, 72);
      g.strokeStyle = "#fb7185"; g.lineWidth = 2; g.strokeRect(W / 2 - 165, H / 2 - 36, 330, 72);
      g.fillStyle = "#fb7185"; g.font = "bold 20px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
      g.fillText(`💥 撞车阵亡！最终长度 ${Math.floor(me.score)}`, W / 2, H / 2 + 4);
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

  async function sendSyncNow(force = false) {
    if (!isOnline || syncBusy || destroyed || paused || !me || ctx.isStealth()) return;
    const head = me.segs[0] || { x: 0, y: 0 };
    const key = `${me.alive ? 1 : 0}:${Math.round(head.x)}:${Math.round(head.y)}:${+me.ang.toFixed(2)}:${Math.floor(me.score)}`;
    const now = Date.now();
    if (!me.alive && lastSentKey.startsWith("0:")) return;
    if (!force && key === lastSentKey && now - lastSentAt < 1000) return;
    syncBusy = true;
    lastSentKey = key;
    lastSentAt = now;
    try {
      const step = Math.max(1, Math.floor(me.segs.length / 22));
      const pts = [];
      for (let i = 0; i < me.segs.length; i += step) pts.push([Math.round(me.segs[i].x), Math.round(me.segs[i].y)]);
      await ctx.sendAction({ id: myId, name: myName, ang: +me.ang.toFixed(2), score: Math.floor(me.score), alive: me.alive, pts }, "pvp_state");
    } catch { /* ignore relay errors */ }
    finally { syncBusy = false; }
  }

  function startSync() {
    if (!isOnline || destroyed || paused || dead || syncTimer !== null) return;
    syncTimer = setInterval(() => {
      void sendSyncNow(false);
    }, 120);
  }

  canvas.addEventListener("mousemove", (e) => {
    if (paused || destroyed) return;
    const rect = canvas.getBoundingClientRect();
    mouseX = (e.clientX - rect.left) * (W / rect.width);
    mouseY = (e.clientY - rect.top) * (H / rect.height);
  });
  canvas.addEventListener("mousedown", () => {
    if (paused || destroyed) return;
    boosting = true;
  });
  function onMouseUp() { boosting = false; }
  window.addEventListener("mouseup", onMouseUp);
  function onKeyDown(e) {
    if (paused || destroyed || ctx.isStealth()) return;
    if (e.code === "Space") { e.preventDefault(); boosting = true; }
  }
  function onKeyUp(e) { if (e.code === "Space") boosting = false; }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  document.getElementById("sl-restart").addEventListener("click", () => {
    if (paused || destroyed) return;
    dead = false;
    resultReported = false;
    me = makeSnake(myName, SKINS[0], true);
    lastSentKey = "";
    startLoop();
    startSync();
  });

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

  initArena();
  startLoop();
  startSync();

  return {
    undo() {},
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        // 仅在由运行切入暂停时记录时间戳，避免重复暂停覆盖起点
        pausedAtMs = Date.now();
        boosting = false;
        stopLoop();
        stopSync();
      } else {
        // 恢复时顺延远端蛇时间戳，防止长暂停后被 6s 超时误清理
        const now = Date.now();
        if (pausedAtMs > 0) {
          const pauseDelta = Math.max(0, now - pausedAtMs);
          pausedAtMs = 0;
          for (const rs of remoteSnakes.values()) {
            rs.updatedAt = Math.min(now, (rs.updatedAt || 0) + pauseDelta);
          }
        }
        lastTs = 0;
        lastSentKey = "";
        lastSentAt = 0;
        if (!dead) {
          startLoop();
          startSync();
          void sendSyncNow(true);
        }
      }
    },
    onRemoteAction(payload, type) {
      if (destroyed) return;
      if (type && type !== "pvp_state") return;
      if (payload && typeof payload.id === "string" && payload.id.length > 0 && payload.id !== myId) {
        const segs = Array.isArray(payload.pts)
          ? payload.pts
              .filter((pt) => Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
              .map(([x, y]) => ({ x: Math.max(0, Math.min(WORLD, x)), y: Math.max(0, Math.min(WORLD, y)) }))
          : [];
        remoteSnakes.set(payload.id, {
          name: typeof payload.name === "string" && payload.name ? payload.name : "对手",
          skin: SKINS[1],
          ang: Number.isFinite(payload.ang) ? payload.ang : 0,
          score: Number.isFinite(payload.score) ? Math.max(0, payload.score) : 18,
          alive: Boolean(payload.alive) && segs.length > 0,
          isRemote: true,
          segs,
          updatedAt: Date.now(),
        });
        if (paused) draw();
      }
    },
    destroy() {
      destroyed = true;
      paused = true;
      stopLoop();
      stopSync();
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    },
  };
};
