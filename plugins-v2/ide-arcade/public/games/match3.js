window.Games = window.Games || {};

// 开心消消乐升级版（纯单机）：6萌宠 + 破冰关卡 + 激光/爆炸/闪电链/粒子烟花/震屏 + 特效互换大招
window.Games.createMatch3 = function (ctx) {
  const BEST_KEY = "ide_anipop_best_v1";
  const SIZE = 8;
  const PETS = [
    { id: 0, emoji: "🦊", name: "小狐狸", cls: "ap-p0", color: "#fb7185" },
    { id: 1, emoji: "🐸", name: "小青蛙", cls: "ap-p1", color: "#4ade80" },
    { id: 2, emoji: "🐻", name: "小棕熊", cls: "ap-p2", color: "#f59e0b" },
    { id: 3, emoji: "🦉", name: "猫头鹰", cls: "ap-p3", color: "#c084fc" },
    { id: 4, emoji: "🐥", name: "小黄鸡", cls: "ap-p4", color: "#fde047" },
    { id: 5, emoji: "🦛", name: "小河马", cls: "ap-p5", color: "#38bdf8" },
  ];

  const COMBO_WORDS = ["", "", "Good!", "Great!", "Amazing!", "Unbelievable!", "GODLIKE!! 🔥"];

  let grid = [];
  let ice = [];
  let level = 1;
  let score = 0;
  let targetStar3 = 2600;
  let movesLeft = 24;
  let best = Number(localStorage.getItem(BEST_KEY) || 0);
  let selected = null;
  let hintPair = null;
  let busy = false;
  let gameOver = false;
  let resultReported = false;

  function reportRoundResult(outcome, finalScore) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(finalScore || 0)));
    }
  }
  let comboBanner = "";
  let dragStart = null;
  let timers = [];
  let paused = false;
  let destroyed = false;

  // 特效引擎状态
  const particles = [];
  const beams = [];
  const shockwaves = [];
  const lightnings = [];
  let screenFlash = 0;
  let rafId = null;

  function schedule(fn, ms) {
    if (destroyed) return;
    const entry = { id: null, fn, remaining: Math.max(0, ms), startedAt: Date.now() };
    timers.push(entry);
    if (!paused) {
      entry.id = setTimeout(() => {
        timers = timers.filter((t) => t !== entry);
        if (!destroyed && !paused) entry.fn();
      }, entry.remaining);
    }
  }

  function pauseTimers() {
    const now = Date.now();
    for (const entry of timers) {
      if (entry.id !== null) {
        clearTimeout(entry.id);
        entry.id = null;
        entry.remaining = Math.max(0, entry.remaining - (now - entry.startedAt));
      }
    }
  }

  function resumeTimers() {
    if (destroyed || paused) return;
    const now = Date.now();
    for (const entry of timers.slice()) {
      if (entry.id === null) {
        entry.startedAt = now;
        entry.id = setTimeout(() => {
          timers = timers.filter((t) => t !== entry);
          if (!destroyed && !paused) entry.fn();
        }, entry.remaining);
      }
    }
  }

  function clearAllTimers() {
    for (const entry of timers) {
      if (entry.id !== null) clearTimeout(entry.id);
    }
    timers = [];
  }

  function randType(exclude = []) {
    const pool = [];
    for (let i = 0; i < PETS.length; i++) {
      if (!exclude.includes(i)) pool.push(i);
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function iceRemaining() {
    let n = 0;
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (ice[r][c] > 0) n++;
      }
    }
    return n;
  }

  function buildIceForLevel(lv) {
    ice = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
    if (lv === 1) {
      for (let r = 2; r <= 5; r++) {
        for (let c = 2; c <= 5; c++) ice[r][c] = 1;
      }
    } else if (lv === 2) {
      for (let r = 1; r <= 6; r++) {
        for (let c = 1; c <= 6; c++) {
          if (r === 3 || r === 4 || c === 3 || c === 4) ice[r][c] = 2;
          else if ((r + c) % 2 === 0) ice[r][c] = 1;
        }
      }
    } else {
      for (let r = 1; r <= 6; r++) {
        for (let c = 1; c <= 6; c++) {
          const d = Math.abs(r - 3.5) + Math.abs(c - 3.5);
          if (d <= 2.5) ice[r][c] = 2;
          else if (d <= 4.5) ice[r][c] = 1;
        }
      }
    }
  }

  function initLevel(lv) {
    level = lv;
    movesLeft = 22 + Math.min(lv * 2, 10);
    targetStar3 = 2400 + lv * 900;
    gameOver = false;
    resultReported = false;
    selected = null;
    hintPair = null;
    comboBanner = "";
    buildIceForLevel(lv);

    grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const bad = [];
        if (c >= 2 && grid[r][c - 1].type === grid[r][c - 2].type) bad.push(grid[r][c - 1].type);
        if (r >= 2 && grid[r - 1][c].type === grid[r - 2][c].type) bad.push(grid[r - 1][c].type);
        grid[r][c] = { type: randType(bad), special: null };
      }
    }
    if (!findAnyValidMove()) shuffleBoard();
  }

  // UI 构建
  const wrap = document.createElement("div");
  wrap.className = "board-layout";

  const boardWrap = document.createElement("div");
  boardWrap.className = "ap-board-wrap";

  const comboFloat = document.createElement("div");
  comboFloat.className = "ap-combo-banner";

  const boardEl = document.createElement("div");
  boardEl.className = "ap-grid";

  const fxCanvas = document.createElement("canvas");
  fxCanvas.className = "ap-fx-canvas";
  fxCanvas.width = 460;
  fxCanvas.height = 460;
  const fctx = fxCanvas.getContext("2d");

  const floatLayer = document.createElement("div");
  floatLayer.className = "ap-float-layer";

  boardWrap.appendChild(comboFloat);
  boardWrap.appendChild(boardEl);
  boardWrap.appendChild(fxCanvas);
  boardWrap.appendChild(floatLayer);

  const infoBox = document.createElement("div");
  infoBox.className = "side-info-box";

  wrap.appendChild(boardWrap);
  wrap.appendChild(infoBox);
  ctx.container.appendChild(wrap);

  // ================= 炸裂特效绘制系统 =================
  function cellCenter(r, c) {
    // padding 12 + border 2 = 14, cell 50 + gap 5 = 55
    return { x: 14 + c * 55 + 25, y: 14 + r * 55 + 25 };
  }

  function triggerShake(big = false) {
    boardEl.classList.remove("shake-sm", "shake-lg");
    void boardEl.offsetWidth;
    boardEl.classList.add(big ? "shake-lg" : "shake-sm");
  }

  function spawnFloatText(text, x, y, big = false) {
    const el = document.createElement("div");
    el.className = `ap-float-score${big ? " big" : ""}`;
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    floatLayer.appendChild(el);
    schedule(() => el.remove(), 1200);
  }

  function spawnBurstParticles(r, c, color, count = 10, isIce = false) {
    const { x, y } = cellCenter(r, c);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const spd = 65 + Math.random() * 145;
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 30,
        size: isIce ? 4.5 + Math.random() * 4 : 3.5 + Math.random() * 4.5,
        color: isIce ? "#7dd3fc" : color,
        life: 0.72 + Math.random() * 0.35,
        maxLife: 1.05,
        shape: isIce ? "diamond" : i % 2 === 0 ? "circle" : "star",
      });
    }
  }

  function spawnLaserBeam(dir, idx, color = "#38bdf8") {
    const pos = dir === "h" ? cellCenter(idx, 0).y : cellCenter(0, idx).x;
    beams.push({ dir, pos, color, life: 0.56, maxLife: 0.56 });
    triggerShake(false);
  }

  function spawnShockwave(r, c, maxRadius = 125, color = "#f97316") {
    const { x, y } = cellCenter(r, c);
    shockwaves.push({ x, y, r: 12, maxR: maxRadius, color, life: 0.62, maxLife: 0.62 });
    shockwaves.push({ x, y, r: 6, maxR: maxRadius * 0.65, color: "#fef08a", life: 0.48, maxLife: 0.48 });
    spawnBurstParticles(r, c, "#fb923c", 22, false);
    triggerShake(true);
  }

  function spawnLightningArc(r1, c1, r2, c2) {
    const p1 = cellCenter(r1, c1);
    const p2 = cellCenter(r2, c2);
    const palette = ["#f43f5e", "#facc15", "#4ade80", "#38bdf8", "#c084fc"];
    const color = palette[Math.floor(Math.random() * palette.length)];
    const pts = [p1];
    const segs = 6;
    for (let i = 1; i < segs; i++) {
      const t = i / segs;
      pts.push({
        x: p1.x + (p2.x - p1.x) * t + (Math.random() - 0.5) * 26,
        y: p1.y + (p2.y - p1.y) * t + (Math.random() - 0.5) * 26,
      });
    }
    pts.push(p2);
    lightnings.push({ pts, color, life: 0.68, maxLife: 0.68 });
  }

  let lastFxTs = 0;
  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startLoop() {
    if (destroyed || paused || rafId !== null) return;
    lastFxTs = 0;
    rafId = requestAnimationFrame(fxLoop);
  }

  function fxLoop(ts) {
    if (destroyed || paused) {
      rafId = null;
      return;
    }
    if (!lastFxTs) lastFxTs = ts;
    const dt = Math.min((ts - lastFxTs) / 1000, 0.05);
    lastFxTs = ts;

    // 同步画布尺寸
    if (boardEl.offsetWidth > 0 && fxCanvas.width !== boardEl.offsetWidth) {
      fxCanvas.width = boardEl.offsetWidth;
      fxCanvas.height = boardEl.offsetHeight;
    }

    fctx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);

    // 全屏闪光
    if (screenFlash > 0) {
      screenFlash = Math.max(0, screenFlash - dt * 2.8);
      fctx.fillStyle = `rgba(255, 255, 255, ${screenFlash * 0.55})`;
      fctx.fillRect(0, 0, fxCanvas.width, fxCanvas.height);
    }

    // 激光束
    for (let i = beams.length - 1; i >= 0; i--) {
      const b = beams[i];
      b.life -= dt;
      if (b.life <= 0) { beams.splice(i, 1); continue; }
      const alpha = b.life / b.maxLife;
      const thick = 26 * alpha;
      fctx.save();
      fctx.globalAlpha = alpha;
      fctx.shadowBlur = 18;
      fctx.shadowColor = b.color;
      fctx.fillStyle = b.color;
      if (b.dir === "h") {
        fctx.fillRect(8, b.pos - thick / 2, fxCanvas.width - 16, thick);
        fctx.fillStyle = "#ffffff";
        fctx.fillRect(8, b.pos - thick * 0.22, fxCanvas.width - 16, thick * 0.44);
      } else {
        fctx.fillRect(b.pos - thick / 2, 8, thick, fxCanvas.height - 16);
        fctx.fillStyle = "#ffffff";
        fctx.fillRect(b.pos - thick * 0.22, 8, thick * 0.44, fxCanvas.height - 16);
      }
      fctx.restore();
    }

    // 冲击波光环
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const s = shockwaves[i];
      s.life -= dt;
      if (s.life <= 0) { shockwaves.splice(i, 1); continue; }
      const prog = 1 - s.life / s.maxLife;
      const curR = s.r + (s.maxR - s.r) * prog;
      fctx.save();
      fctx.globalAlpha = 1 - prog;
      fctx.strokeStyle = s.color;
      fctx.lineWidth = 8 * (1 - prog) + 2;
      fctx.shadowBlur = 16;
      fctx.shadowColor = s.color;
      fctx.beginPath();
      fctx.arc(s.x, s.y, curR, 0, Math.PI * 2);
      fctx.stroke();
      fctx.restore();
    }

    // 魔力鸟彩虹闪电链
    for (let i = lightnings.length - 1; i >= 0; i--) {
      const l = lightnings[i];
      l.life -= dt;
      if (l.life <= 0) { lightnings.splice(i, 1); continue; }
      const alpha = l.life / l.maxLife;
      fctx.save();
      fctx.globalAlpha = alpha;
      fctx.strokeStyle = l.color;
      fctx.lineWidth = 4;
      fctx.shadowBlur = 14;
      fctx.shadowColor = l.color;
      fctx.beginPath();
      fctx.moveTo(l.pts[0].x, l.pts[0].y);
      for (let k = 1; k < l.pts.length; k++) fctx.lineTo(l.pts[k].x, l.pts[k].y);
      fctx.stroke();
      fctx.strokeStyle = "#ffffff";
      fctx.lineWidth = 1.6;
      fctx.stroke();
      fctx.restore();
    }

    // 粒子烟花与冰屑
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 320 * dt; // 重力
      const alpha = Math.max(0, p.life / p.maxLife);
      fctx.save();
      fctx.globalAlpha = alpha;
      fctx.fillStyle = p.color;
      fctx.shadowBlur = 8;
      fctx.shadowColor = p.color;
      if (p.shape === "diamond") {
        fctx.translate(p.x, p.y);
        fctx.rotate(Math.PI / 4);
        fctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
      } else {
        fctx.beginPath();
        fctx.arc(p.x, p.y, p.size * alpha + 1, 0, Math.PI * 2);
        fctx.fill();
      }
      fctx.restore();
    }

    if (!destroyed && !paused) rafId = requestAnimationFrame(fxLoop);
    else rafId = null;
  }
  startLoop();

  // ================= 匹配与特效识别 =================
  function findMatches(b) {
    const hRuns = [];
    const vRuns = [];

    for (let r = 0; r < SIZE; r++) {
      let c = 0;
      while (c < SIZE) {
        if (!b[r][c] || b[r][c].special === "bird") { c++; continue; }
        const t = b[r][c].type;
        let end = c + 1;
        while (end < SIZE && b[r][end] && b[r][end].special !== "bird" && b[r][end].type === t) end++;
        if (end - c >= 3) {
          const cells = [];
          for (let k = c; k < end; k++) cells.push([r, k]);
          hRuns.push({ type: t, cells });
        }
        c = end;
      }
    }

    for (let c = 0; c < SIZE; c++) {
      let r = 0;
      while (r < SIZE) {
        if (!b[r][c] || b[r][c].special === "bird") { r++; continue; }
        const t = b[r][c].type;
        let end = r + 1;
        while (end < SIZE && b[end][c] && b[end][c].special !== "bird" && b[end][c].type === t) end++;
        if (end - r >= 3) {
          const cells = [];
          for (let k = r; k < end; k++) cells.push([k, c]);
          vRuns.push({ type: t, cells });
        }
        r = end;
      }
    }

    const matched = new Set();
    const specialsToSpawn = [];
    const hSet = new Set();

    hRuns.forEach((run) => {
      run.cells.forEach(([r, c]) => {
        matched.add(`${r},${c}`);
        hSet.add(`${r},${c}`);
      });
      const [mr, mc] = run.cells[Math.floor(run.cells.length / 2)];
      if (run.cells.length >= 5) specialsToSpawn.push({ r: mr, c: mc, type: -1, special: "bird" });
      else if (run.cells.length === 4) specialsToSpawn.push({ r: mr, c: mc, type: run.type, special: "v" });
    });

    vRuns.forEach((run) => {
      let crossCell = null;
      run.cells.forEach(([r, c]) => {
        matched.add(`${r},${c}`);
        if (hSet.has(`${r},${c}`)) crossCell = [r, c];
      });
      if (crossCell) {
        specialsToSpawn.push({ r: crossCell[0], c: crossCell[1], type: run.type, special: "bomb" });
      } else {
        const [mr, mc] = run.cells[Math.floor(run.cells.length / 2)];
        if (run.cells.length >= 5) specialsToSpawn.push({ r: mr, c: mc, type: -1, special: "bird" });
        else if (run.cells.length === 4) specialsToSpawn.push({ r: mr, c: mc, type: run.type, special: "h" });
      }
    });

    return { matched, specialsToSpawn };
  }

  function findAnyValidMove() {
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        // 冰块覆盖的动物不可主动移动
        if (ice[r][c] > 0) continue;

        if (grid[r][c]?.special) {
          if (c + 1 < SIZE && ice[r][c + 1] === 0 && (grid[r][c].special === "bird" || grid[r][c + 1]?.special)) return [[r, c], [r, c + 1]];
          if (r + 1 < SIZE && ice[r + 1][c] === 0 && (grid[r][c].special === "bird" || grid[r + 1][c]?.special)) return [[r, c], [r + 1, c]];
        }
        const tryPair = (r2, c2) => {
          if (ice[r2][c2] > 0) return false;
          const tmp = grid[r][c];
          grid[r][c] = grid[r2][c2];
          grid[r2][c2] = tmp;
          const ok = findMatches(grid).matched.size > 0;
          grid[r2][c2] = grid[r][c];
          grid[r][c] = tmp;
          return ok;
        };
        if (c + 1 < SIZE && tryPair(r, c + 1)) return [[r, c], [r, c + 1]];
        if (r + 1 < SIZE && tryPair(r + 1, c)) return [[r, c], [r + 1, c]];
      }
    }
    return null;
  }

  function shuffleBoard() {
    const flat = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) flat.push(grid[r][c]);
    }
    for (let attempt = 0; attempt < 15; attempt++) {
      for (let i = flat.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [flat[i], flat[j]] = [flat[j], flat[i]];
      }
      let idx = 0;
      for (let r = 0; r < SIZE; r++) {
        for (let c = 0; c < SIZE; c++) grid[r][c] = flat[idx++];
      }
      if (findMatches(grid).matched.size === 0 && findAnyValidMove()) {
        ctx.log("anipop.shuffle -> 无可消步，小动物已重新排列", "warn");
        return;
      }
    }
  }

  function updateStatus() {
    const remIce = iceRemaining();
    const stars = score >= targetStar3 ? "⭐⭐⭐" : score >= targetStar3 * 0.65 ? "⭐⭐" : score >= targetStar3 * 0.3 ? "⭐" : "☆☆☆";

    ctx.setStatus(
      gameOver
        ? `步数耗尽 · 第 ${level} 关挑战失败 · 得分 ${score}`
        : `开心消消乐 第 ${level} 关 · 剩余冰块 ${remIce} · 步数 ${movesLeft} · ${stars}`
    );

    comboFloat.textContent = comboBanner;
    comboFloat.classList.toggle("visible", Boolean(comboBanner));

    infoBox.innerHTML = `
      <div class="side-info-title">// 开心消消乐 (特效增强版)</div>
      <div class="info-kv"><span>当前关卡</span><strong>第 ${level} 关</strong></div>
      <div class="info-kv"><span>剩余冰块</span><strong style="color:#38bdf8;">🧊 ${remIce} 块</strong></div>
      <div class="info-kv"><span>剩余步数</span><strong style="color:${movesLeft <= 5 ? "#f48771" : "var(--tok-fn)"}">${movesLeft} 步</strong></div>
      <div class="info-kv"><span>当前得分</span><strong>${score}</strong></div>
      <div class="info-kv"><span>星级评价</span><strong>${stars}</strong></div>
      <div class="info-kv"><span>历史最高</span><strong>${best}</strong></div>
      <div style="color:var(--text-muted);margin-top:6px;font-size:11.5px;line-height:1.5;">
        🧊 <strong>冰块里的动物不可移动</strong>，需在旁边凑3连或用特效轰碎破冰！<br>
        · 直线+直线 → <strong>十字激光</strong><br>
        · 直线+爆炸 → <strong>3×3巨型十字</strong><br>
        · 爆炸+爆炸 → <strong>5×5核爆</strong><br>
        · 魔力鸟+任意 → <strong>彩虹闪电链</strong>
      </div>
    `;
  }

  function render(flashSet = null) {
    boardEl.innerHTML = "";
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const cell = grid[r][c];
        const iceLv = ice[r][c];
        const div = document.createElement("div");
        const key = `${r},${c}`;
        const isSel = selected && selected[0] === r && selected[1] === c;
        const isHint = hintPair && hintPair.some(([hr, hc]) => hr === r && hc === c);
        const isFlash = flashSet && flashSet.has(key);

        let cls = "ap-cell";
        if (iceLv === 1) cls += " ice-1";
        else if (iceLv >= 2) cls += " ice-2";

        if (!cell) {
          div.className = `${cls} ap-empty`;
        } else if (cell.special === "bird") {
          div.className = `${cls} ap-bird${isSel ? " selected" : ""}${isHint ? " hinted" : ""}${isFlash ? " clearing" : ""}`;
          div.innerHTML = `<span class="ap-emoji">🌈</span><i class="ap-sp">鸟</i>`;
        } else {
          const pet = PETS[cell.type];
          const spGlow = cell.special ? ` sp-glow-${cell.special}` : "";
          div.className = `${cls} ${pet.cls}${spGlow}${isSel ? " selected" : ""}${isHint ? " hinted" : ""}${isFlash ? " clearing" : ""}`;
          const spBadge =
            cell.special === "h"
              ? '<i class="ap-sp">↔</i>'
              : cell.special === "v"
              ? '<i class="ap-sp">↕</i>'
              : cell.special === "bomb"
              ? '<i class="ap-sp">💥</i>'
              : "";
          div.innerHTML = `<span class="ap-emoji">${pet.emoji}</span>${spBadge}`;
        }

        if (cell) {
          div.addEventListener("pointerdown", (e) => {
            if (paused || destroyed || busy || gameOver) return;
            if (ice[r][c] > 0) {
              div.classList.remove("ice-shake");
              void div.offsetWidth;
              div.classList.add("ice-shake");
              return;
            }
            dragStart = { r, c, x: e.clientX, y: e.clientY };
          });
          div.addEventListener("pointerup", (e) => {
            if (paused || destroyed || busy || gameOver || !dragStart) return;
            const dx = e.clientX - dragStart.x;
            const dy = e.clientY - dragStart.y;
            const sr = dragStart.r;
            const sc = dragStart.c;
            dragStart = null;
            if (Math.hypot(dx, dy) >= 18) {
              let tr = sr, tc = sc;
              if (Math.abs(dx) > Math.abs(dy)) tc += dx > 0 ? 1 : -1;
              else tr += dy > 0 ? 1 : -1;
              if (tr >= 0 && tr < SIZE && tc >= 0 && tc < SIZE && ice[tr][tc] === 0) trySwap(sr, sc, tr, tc);
            } else {
              handleCellClick(r, c);
            }
          });
        }
        boardEl.appendChild(div);
      }
    }
    updateStatus();
  }

  function expandSpecials(matchedSet) {
    const queue = Array.from(matchedSet);
    const triggered = new Set();
    while (queue.length > 0) {
      const key = queue.shift();
      if (triggered.has(key)) continue;
      triggered.add(key);

      const [r, c] = key.split(",").map(Number);
      const cell = grid[r][c];
      if (!cell || !cell.special) continue;

      const color = PETS[cell.type]?.color || "#38bdf8";
      if (cell.special === "h") {
        spawnLaserBeam("h", r, color);
        for (let cc = 0; cc < SIZE; cc++) {
          const nk = `${r},${cc}`;
          if (!matchedSet.has(nk)) { matchedSet.add(nk); queue.push(nk); }
        }
      } else if (cell.special === "v") {
        spawnLaserBeam("v", c, color);
        for (let rr = 0; rr < SIZE; rr++) {
          const nk = `${rr},${c}`;
          if (!matchedSet.has(nk)) { matchedSet.add(nk); queue.push(nk); }
        }
      } else if (cell.special === "bomb") {
        spawnShockwave(r, c, 128, "#f97316");
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = r + dr, nc = c + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE) {
              const nk = `${nr},${nc}`;
              if (!matchedSet.has(nk)) { matchedSet.add(nk); queue.push(nk); }
            }
          }
        }
      }
    }
  }

  function clearAndDrop(matchedSet, specialsToSpawn, combo, bigLabel = "") {
    expandSpecials(matchedSet);
    const gained = matchedSet.size * 45 * combo;
    score += gained;
    if (score > best) {
      best = score;
      localStorage.setItem(BEST_KEY, String(best));
    }

    // 计算消除中心并爆出粒子 + 冰屑 + 飘字
    let sumX = 0, sumY = 0, cnt = 0;
    for (const key of matchedSet) {
      const [r, c] = key.split(",").map(Number);
      const cell = grid[r][c];
      const pt = cellCenter(r, c);
      sumX += pt.x;
      sumY += pt.y;
      cnt++;
      const color = cell && cell.type >= 0 ? PETS[cell.type].color : "#fde047";
      spawnBurstParticles(r, c, color, matchedSet.size >= 8 ? 6 : 9, false);
      if (ice[r][c] > 0) spawnBurstParticles(r, c, "#7dd3fc", 7, true);
    }

    if (cnt > 0) {
      const cx = sumX / cnt;
      const cy = sumY / cnt;
      spawnFloatText(bigLabel ? `${bigLabel} +${gained}` : `+${gained}`, cx, cy, Boolean(bigLabel) || combo >= 3);
    }
    if (matchedSet.size >= 6 || combo >= 3) triggerShake(matchedSet.size >= 10);

    if (combo >= 2) {
      comboBanner = COMBO_WORDS[Math.min(combo, COMBO_WORDS.length - 1)] + ` x${combo}`;
      ctx.log(`anipop.combo -> ${comboBanner} (+${gained}分)`, "ok");
    } else {
      comboBanner = "";
    }

    render(matchedSet);

    schedule(() => {
      for (const key of matchedSet) {
        const [r, c] = key.split(",").map(Number);
        if (ice[r][c] > 0) {
          ice[r][c]--;
          // 若仍有残余厚冰，动物继续被冰封在原位；冰块彻底破碎则消除动物
          if (ice[r][c] === 0) grid[r][c] = null;
        } else {
          grid[r][c] = null;
        }
      }
      for (const sp of specialsToSpawn) {
        if (ice[sp.r][sp.c] === 0) {
          grid[sp.r][sp.c] = { type: sp.type, special: sp.special };
        }
      }

      // 仅对未冰封格子执行重力下落（冰封动物原地锁死）
      for (let c = 0; c < SIZE; c++) {
        const freeRows = [];
        const freeCells = [];
        for (let r = SIZE - 1; r >= 0; r--) {
          if (ice[r][c] === 0) {
            freeRows.push(r);
            if (grid[r][c]) freeCells.push(grid[r][c]);
          }
        }
        for (let i = 0; i < freeRows.length; i++) {
          const r = freeRows[i];
          grid[r][c] = i < freeCells.length ? freeCells[i] : { type: randType(), special: null };
        }
      }

      render();
      schedule(() => resolveCascade(combo + 1), 300);
    }, 340);
  }

  function resolveCascade(combo = 1) {
    const { matched, specialsToSpawn } = findMatches(grid);
    if (matched.size === 0) {
      comboBanner = "";
      if (iceRemaining() === 0) {
        const bonus = movesLeft * 150;
        score += bonus;
        if (score > best) {
          best = score;
          localStorage.setItem(BEST_KEY, String(best));
        }
        screenFlash = 0.9;
        spawnShockwave(3, 3, 240, "#4ade80");
        ctx.log(`anipop.clear -> 第 ${level} 关破冰通关！奖励 +${bonus} 分，进入第 ${level + 1} 关！`, "ok");
        reportRoundResult("win", score);
        initLevel(level + 1);
      } else if (movesLeft <= 0) {
        gameOver = true;
        ctx.log(`anipop.gameover -> 第 ${level} 关步数耗尽，剩余 ${iceRemaining()} 块冰`, "warn");
        reportRoundResult("loss", score);
      } else if (!findAnyValidMove()) {
        shuffleBoard();
      }
      busy = false;
      render();
      return;
    }

    clearAndDrop(matched, specialsToSpawn, combo);
  }

  function trySwap(r1, c1, r2, c2) {
    if (ice[r1][c1] > 0 || ice[r2][c2] > 0) return;
    busy = true;
    selected = null;
    hintPair = null;

    const a = grid[r1][c1];
    const b = grid[r2][c2];

    // 1. 魔力鸟交换（彩虹闪电链！）
    if (a?.special === "bird" || b?.special === "bird") {
      movesLeft = Math.max(0, movesLeft - 1);
      const birdPos = a?.special === "bird" ? [r1, c1] : [r2, c2];
      const cleared = new Set([`${r1},${c1}`, `${r2},${c2}`]);
      screenFlash = 1.0;
      triggerShake(true);

      if (a?.special === "bird" && b?.special === "bird") {
        for (let r = 0; r < SIZE; r++) {
          for (let c = 0; c < SIZE; c++) {
            cleared.add(`${r},${c}`);
            if ((r + c) % 3 === 0) spawnLightningArc(birdPos[0], birdPos[1], r, c);
          }
        }
        spawnShockwave(birdPos[0], birdPos[1], 280, "#facc15");
        clearAndDrop(cleared, [], 3, "🌈双鸟清屏!!");
      } else {
        const targetType = a?.special === "bird" ? b.type : a.type;
        for (let r = 0; r < SIZE; r++) {
          for (let c = 0; c < SIZE; c++) {
            if (grid[r][c] && grid[r][c].type === targetType) {
              cleared.add(`${r},${c}`);
              spawnLightningArc(birdPos[0], birdPos[1], r, c);
            }
          }
        }
        clearAndDrop(cleared, [], 2, "🌈魔力闪电!");
      }
      return;
    }

    // 2. 特效 + 特效 超级大招组合！
    if (a?.special && b?.special) {
      movesLeft = Math.max(0, movesLeft - 1);
      const cleared = new Set([`${r1},${c1}`, `${r2},${c2}`]);
      screenFlash = 0.75;

      if (a.special === "bomb" && b.special === "bomb") {
        // 5x5 超级核爆
        spawnShockwave(r2, c2, 210, "#ef4444");
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = r2 + dr, nc = c2 + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE) cleared.add(`${nr},${nc}`);
          }
        }
        clearAndDrop(cleared, [], 3, "💥5×5超级核爆!");
      } else if (a.special === "bomb" || b.special === "bomb") {
        // 3行 + 3列 巨型十字激光
        for (let d = -1; d <= 1; d++) {
          const rr = r2 + d, cc = c2 + d;
          if (rr >= 0 && rr < SIZE) {
            spawnLaserBeam("h", rr, "#f97316");
            for (let k = 0; k < SIZE; k++) cleared.add(`${rr},${k}`);
          }
          if (cc >= 0 && cc < SIZE) {
            spawnLaserBeam("v", cc, "#f97316");
            for (let k = 0; k < SIZE; k++) cleared.add(`${k},${cc}`);
          }
        }
        spawnShockwave(r2, c2, 180, "#fde047");
        clearAndDrop(cleared, [], 3, "⚡巨型十字爆破!");
      } else {
        // 直线 + 直线：十字激光
        spawnLaserBeam("h", r2, "#38bdf8");
        spawnLaserBeam("v", c2, "#38bdf8");
        for (let k = 0; k < SIZE; k++) {
          cleared.add(`${r2},${k}`);
          cleared.add(`${k},${c2}`);
        }
        clearAndDrop(cleared, [], 2, "⚡十字激光!");
      }
      return;
    }

    // 3. 普通交换
    grid[r1][c1] = b;
    grid[r2][c2] = a;

    if (findMatches(grid).matched.size === 0) {
      render();
      schedule(() => {
        grid[r1][c1] = a;
        grid[r2][c2] = b;
        busy = false;
        render();
      }, 240);
      return;
    }

    movesLeft = Math.max(0, movesLeft - 1);
    resolveCascade(1);
  }

  function handleCellClick(r, c) {
    if (paused || destroyed || busy || gameOver || ice[r][c] > 0) return;
    hintPair = null;
    if (!selected) {
      selected = [r, c];
      render();
      return;
    }
    const [sr, sc] = selected;
    if (sr === r && sc === c) {
      selected = null;
      render();
      return;
    }
    if (Math.abs(sr - r) + Math.abs(sc - c) !== 1) {
      selected = [r, c];
      render();
      return;
    }
    trySwap(sr, sc, r, c);
  }

  ctx.setExtraButton("💡 提示一步", () => {
    if (paused || destroyed || busy || gameOver) return;
    hintPair = findAnyValidMove();
    if (!hintPair) {
      shuffleBoard();
      hintPair = findAnyValidMove();
    }
    render();
  });

  initLevel(1);
  render();

  return {
    undo() {
      if (paused || destroyed) return;
      ctx.log("开心消消乐不支持悔棋，可点「💡 提示一步」找可消组合。", "warn");
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        dragStart = null;
        stopLoop();
        pauseTimers();
      } else {
        lastFxTs = 0;
        if (!gameOver) {
          startLoop();
          resumeTimers();
        }
      }
    },
    destroy() {
      destroyed = true;
      paused = true;
      stopLoop();
      clearAllTimers();
    },
  };
};
