window.Games = window.Games || {};

window.Games.create2048 = function (ctx) {
  const BEST_KEY = "ide_2048_best_v1";

  function emptyGrid() {
    return Array.from({ length: 4 }, () => Array(4).fill(0));
  }

  function cloneGrid(g) {
    return g.map((r) => r.slice());
  }

  function addRandomTile(g) {
    const empties = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (g[r][c] === 0) empties.push([r, c]);
      }
    }
    if (empties.length === 0) return false;
    const [r, c] = empties[Math.floor(Math.random() * empties.length)];
    g[r][c] = Math.random() < 0.9 ? 2 : 4;
    return true;
  }

  function slideLine(line) {
    const nums = line.filter((x) => x !== 0);
    let gained = 0;
    const out = [];
    for (let i = 0; i < nums.length; i++) {
      if (nums[i] === nums[i + 1]) {
        const merged = nums[i] * 2;
        out.push(merged);
        gained += merged;
        i++;
      } else {
        out.push(nums[i]);
      }
    }
    while (out.length < 4) out.push(0);
    return { line: out, gained };
  }

  function moveGrid(g, dir) {
    const next = cloneGrid(g);
    let moved = false;
    let gained = 0;

    if (dir === "left" || dir === "right") {
      for (let r = 0; r < 4; r++) {
        const row = dir === "right" ? next[r].slice().reverse() : next[r].slice();
        const res = slideLine(row);
        const finalRow = dir === "right" ? res.line.reverse() : res.line;
        if (finalRow.some((v, idx) => v !== next[r][idx])) moved = true;
        next[r] = finalRow;
        gained += res.gained;
      }
    } else {
      for (let c = 0; c < 4; c++) {
        const col = [next[0][c], next[1][c], next[2][c], next[3][c]];
        const rev = dir === "down" ? col.slice().reverse() : col;
        const res = slideLine(rev);
        const finalCol = dir === "down" ? res.line.reverse() : res.line;
        for (let r = 0; r < 4; r++) {
          if (finalCol[r] !== next[r][c]) moved = true;
          next[r][c] = finalCol[r];
        }
        gained += res.gained;
      }
    }
    return { next, moved, gained };
  }

  function canMove(g) {
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (g[r][c] === 0) return true;
        if (r < 3 && g[r][c] === g[r + 1][c]) return true;
        if (c < 3 && g[r][c] === g[r][c + 1]) return true;
      }
    }
    return false;
  }

  function maxTile(g) {
    return Math.max(...g.flat());
  }

  // 玩家状态
  let grid = emptyGrid();
  addRandomTile(grid);
  addRandomTile(grid);
  let score = 0;
  let best = Number(localStorage.getItem(BEST_KEY) || 0);
  let prevSnap = null;
  let gameOver = false;
  let resultReported = false;

  function reportRoundResult(outcome, finalScore) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(finalScore || 0)));
    }
  }

  // 对手状态（AI 竞速 或 联机对手实时同步）
  let oppGrid = emptyGrid();
  addRandomTile(oppGrid);
  addRandomTile(oppGrid);
  let oppScore = 0;
  let oppOver = false;
  let aiInterval = null;
  let paused = false;
  let destroyed = false;

  const wrap = document.createElement("div");
  wrap.className = "g2048-wrap";

  const myBox = document.createElement("div");
  myBox.className = "g2048-board-box";
  myBox.innerHTML = `
    <div class="g2048-header">
      <strong style="color:#4ec9b0;">// YOUR BOARD (方向键 / WASD)</strong>
      <span>Score: <strong id="g2048-my-score" style="color:#dcdcaa;">0</strong> · Best: <strong id="g2048-best">${best}</strong></span>
    </div>
    <div class="g2048-grid" id="g2048-my-grid"></div>
  `;
  wrap.appendChild(myBox);

  let oppBox = null;
  if (ctx.mode === "ai" || ctx.mode === "online") {
    oppBox = document.createElement("div");
    oppBox.className = "g2048-board-box";
    oppBox.innerHTML = `
      <div class="g2048-header">
        <strong style="color:#f48771;">// ${ctx.mode === "ai" ? "AI BOT (实时竞速)" : "ONLINE PEER (联机比分)"}</strong>
        <span>Score: <strong id="g2048-opp-score" style="color:#9cdcfe;">0</strong></span>
      </div>
      <div class="g2048-grid mini" id="g2048-opp-grid"></div>
    `;
    wrap.appendChild(oppBox);
  }

  ctx.container.appendChild(wrap);

  function renderGridTo(elId, g) {
    const container = document.getElementById(elId);
    if (!container) return;
    container.innerHTML = "";
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const v = g[r][c];
        const cell = document.createElement("div");
        cell.className = `g2048-cell${v ? ` t-${Math.min(v, 2048)}` : ""}`;
        cell.textContent = v ? String(v) : "";
        container.appendChild(cell);
      }
    }
  }

  function renderAll() {
    renderGridTo("g2048-my-grid", grid);
    const scoreEl = document.getElementById("g2048-my-score");
    const bestEl = document.getElementById("g2048-best");
    if (scoreEl) scoreEl.textContent = String(score);
    if (bestEl) bestEl.textContent = String(best);

    if (oppBox) {
      renderGridTo("g2048-opp-grid", oppGrid);
      const oppScoreEl = document.getElementById("g2048-opp-score");
      if (oppScoreEl) oppScoreEl.textContent = String(oppScore);
    }

    const modeHint =
      ctx.mode === "ai"
        ? `你 ${score} vs AI ${oppScore}`
        : ctx.mode === "online"
        ? `你 ${score} vs 对手 ${oppScore}`
        : `最高方块 ${maxTile(grid)}`;
    ctx.setStatus(gameOver ? `本局结束 · 得分 ${score}` : `2048 进行中 · ${modeHint}`);
  }

  function stepPlayer(dir) {
    if (paused || destroyed || gameOver || ctx.isStealth()) return;
    const res = moveGrid(grid, dir);
    if (!res.moved) return;

    prevSnap = { grid: cloneGrid(grid), score };
    grid = res.next;
    score += res.gained;
    addRandomTile(grid);

    if (score > best) {
      best = score;
      localStorage.setItem(BEST_KEY, String(best));
    }
    const topTile = maxTile(grid);
    if (topTile >= 2048) {
      reportRoundResult("win", score);
    }
    if (!canMove(grid)) {
      gameOver = true;
      ctx.log(`grid2048.gameover -> final score: ${score}, maxTile: ${topTile}`, "warn");
      reportRoundResult(topTile >= 2048 ? "win" : "loss", score);
    }

    renderAll();

    if (ctx.mode === "online") {
      ctx.sendAction({ grid, score, gameOver }, "score_sync");
    }
  }

  // 每局随机挑选角落偏好 + 轻微探索随机性
  const aiCorner = Math.floor(Math.random() * 4);
  function eval2048(g) {
    const base = [
      [16, 12, 8, 4],
      [11, 7, 4, 2],
      [6, 4, 2, 1],
      [3, 2, 1, 0],
    ];
    let s = 0;
    let empties = 0;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (g[r][c] === 0) empties++;
        else {
          const wr = aiCorner >= 2 ? 3 - r : r;
          const wc = aiCorner % 2 === 1 ? 3 - c : c;
          s += g[r][c] * base[wr][wc];
        }
      }
    }
    return s + empties * 120 + Math.random() * 40;
  }

  function stepAi() {
    if (oppOver) return;
    const legal = [];
    for (const dir of ["up", "left", "right", "down"]) {
      const res = moveGrid(oppGrid, dir);
      if (!res.moved) continue;
      legal.push({ dir, val: eval2048(res.next) + res.gained * 4 });
    }
    if (legal.length === 0) {
      oppOver = true;
      return;
    }
    legal.sort((a, b) => b.val - a.val);
    const chosen = legal.length > 1 && Math.random() < 0.16 ? legal[1].dir : legal[0].dir;
    const res = moveGrid(oppGrid, chosen);
    oppGrid = res.next;
    oppScore += res.gained;
    addRandomTile(oppGrid);
    if (!canMove(oppGrid)) oppOver = true;
    renderAll();
  }

  function stopAiTimer() {
    if (aiInterval !== null) {
      clearInterval(aiInterval);
      aiInterval = null;
    }
  }

  function startAiTimer() {
    if (ctx.mode !== "ai" || destroyed || paused || gameOver || oppOver || aiInterval !== null) return;
    aiInterval = setInterval(() => {
      if (!destroyed && !paused && !ctx.isStealth() && !gameOver && !oppOver && Math.random() < 0.85) stepAi();
    }, 580);
  }

  startAiTimer();

  function onKeyDown(e) {
    if (paused || destroyed || ctx.isStealth()) return;
    const map = {
      ArrowUp: "up", KeyW: "up",
      ArrowDown: "down", KeyS: "down",
      ArrowLeft: "left", KeyA: "left",
      ArrowRight: "right", KeyD: "right",
    };
    const dir = map[e.code];
    if (dir) {
      e.preventDefault();
      stepPlayer(dir);
    }
  }
  window.addEventListener("keydown", onKeyDown);

  renderAll();

  return {
    undo() {
      if (paused || destroyed || !prevSnap) return;
      grid = prevSnap.grid;
      score = prevSnap.score;
      prevSnap = null;
      gameOver = false;
      startAiTimer();
      renderAll();
      ctx.log("grid2048.undo() executed.", "warn");
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        stopAiTimer();
      } else {
        if (ctx.mode === "ai" && !gameOver && !oppOver) startAiTimer();
      }
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      if (actionType && actionType !== "score_sync") return;
      if (
        payload &&
        Array.isArray(payload.grid) &&
        payload.grid.length === 4 &&
        payload.grid.every((row) => Array.isArray(row) && row.length === 4)
      ) {
        // 暂停回放期间照常同步对手棋盘与得分，不启动 AI 定时器
        oppGrid = payload.grid.map((row) => row.slice());
        oppScore = Number.isFinite(payload.score) ? payload.score : 0;
        oppOver = Boolean(payload.gameOver);
        renderAll();
      }
    },
    destroy() {
      destroyed = true;
      paused = true;
      window.removeEventListener("keydown", onKeyDown);
      stopAiTimer();
    },
  };
};
