window.Games = window.Games || {};

window.Games.createGomoku = function (ctx) {
  const SIZE = 15;
  const CELL = 32;
  const PAD = 24;
  const BOARD_PX = PAD * 2 + CELL * (SIZE - 1);

  const isAuthoritative = ctx.mode === "online" && Boolean(ctx.initData && ctx.initData.authoritative);
  const board = Array.from({ length: SIZE }, (_, r) =>
    Array.from({ length: SIZE }, (__, c) => (isAuthoritative && ctx.initData.board?.[r]?.[c]) || 0)
  ); // 0空 1黑 2白
  const history = [];
  let turn = isAuthoritative && typeof ctx.initData.turn === "number" ? ctx.initData.turn : 1;
  let winner = isAuthoritative && typeof ctx.initData.winner === "number" ? ctx.initData.winner : 0;
  let winLine = isAuthoritative && Array.isArray(ctx.initData.winLine) ? ctx.initData.winLine : [];
  let aiThinking = false;
  let aiTimer = null;
  let pendingAi = null; // 待执行的 AI 任务：{ fn, remainingMs, startedAt }
  let paused = false;
  let destroyed = false;
  let reported = false;

  // 暂停或销毁期间统一拦截出站联机消息
  function safeSendAction(payload, actionType) {
    if (paused || destroyed || typeof ctx.sendAction !== "function") return;
    ctx.sendAction(payload, actionType);
  }

  function clearPendingAi() {
    if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
    }
    pendingAi = null;
  }

  function pausePendingAi() {
    if (aiTimer) {
      clearTimeout(aiTimer);
      aiTimer = null;
    }
    if (pendingAi && pendingAi.startedAt !== null) {
      const elapsed = Date.now() - pendingAi.startedAt;
      pendingAi.remainingMs = Math.max(0, pendingAi.remainingMs - elapsed);
      pendingAi.startedAt = null;
    }
  }

  function startPendingAiTimer() {
    if (paused || destroyed || winner || !pendingAi || aiTimer) return;
    pendingAi.startedAt = Date.now();
    const waitMs = Math.max(0, pendingAi.remainingMs);
    aiTimer = setTimeout(() => {
      const task = pendingAi;
      aiTimer = null;
      pendingAi = null;
      if (paused || destroyed || winner || !task) return;
      task.fn();
    }, waitMs);
  }

  function scheduleAiTask(fn, delayMs) {
    clearPendingAi();
    if (destroyed || winner) return;
    pendingAi = { fn, remainingMs: Math.max(0, delayMs), startedAt: null };
    if (!paused) startPendingAiTimer();
  }

  const myRole = ctx.myRole || ctx.role;
  const isHost = myRole === "host" || (!myRole && ctx.seat === 0);
  const myColor = ctx.mode === "online" ? (isHost ? 1 : 2) : 1;

  const wrap = document.createElement("div");
  wrap.className = "board-layout";

  const canvas = document.createElement("canvas");
  canvas.className = "board-canvas";
  canvas.width = BOARD_PX;
  canvas.height = BOARD_PX;
  const g = canvas.getContext("2d");

  const infoBox = document.createElement("div");
  infoBox.className = "side-info-box";
  wrap.appendChild(canvas);
  wrap.appendChild(infoBox);
  ctx.container.appendChild(wrap);

  function coordName(r, c) {
    return `${String.fromCharCode(65 + c)}${SIZE - r}`;
  }

  function updateInfo() {
    const turnStr = winner
      ? (winner === 1 ? "黑棋获胜！" : "白棋获胜！")
      : turn === 1
      ? "黑棋回合"
      : "白棋回合";
    const roleHint =
      ctx.mode === "online"
        ? `你执${myColor === 1 ? "黑(先)" : "白(后)"}`
        : ctx.mode === "ai"
        ? "你执黑 · AI执白"
        : "本地双人";
    ctx.setStatus(`${turnStr} · ${roleHint}`);

    infoBox.innerHTML = `
      <div class="side-info-title">// gomoku.ts (15×15)</div>
      <div class="info-kv"><span>当前手数</span><strong>${history.length}</strong></div>
      <div class="info-kv"><span>黑棋落子</span><strong>${Math.ceil(history.length / 2)}</strong></div>
      <div class="info-kv"><span>白棋落子</span><strong>${Math.floor(history.length / 2)}</strong></div>
      <div class="info-kv"><span>最后落子</span><strong>${history.length ? coordName(history[history.length - 1].r, history[history.length - 1].c) : "-"}</strong></div>
      <div style="color:#858585;margin-top:4px;">先连成五子者获胜。点击棋盘交叉点即可落子。</div>
    `;
  }

  function draw() {
    const t = document.body.dataset.theme;
    const isLight = t === "design" || t === "jsdesign";
    g.clearRect(0, 0, BOARD_PX, BOARD_PX);
    // 提高棋盘与黑子对比度，并自适应浅色设计主题
    g.fillStyle = isLight ? "#f3e5cc" : "#2b303b";
    g.fillRect(0, 0, BOARD_PX, BOARD_PX);

    // 网格线
    g.strokeStyle = isLight ? "#8c7355" : "#565e70";
    g.lineWidth = 1;
    for (let i = 0; i < SIZE; i++) {
      const p = PAD + i * CELL;
      g.beginPath();
      g.moveTo(PAD, p);
      g.lineTo(BOARD_PX - PAD, p);
      g.stroke();
      g.beginPath();
      g.moveTo(p, PAD);
      g.lineTo(p, BOARD_PX - PAD);
      g.stroke();
    }

    // 天元与星位
    g.fillStyle = isLight ? "#6b553b" : "#94a3b8";
    for (const [r, c] of [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]]) {
      g.beginPath();
      g.arc(PAD + c * CELL, PAD + r * CELL, 3.2, 0, Math.PI * 2);
      g.fill();
    }

    // 棋子（高对比立体渐变 + 轮廓环）
    const last = history[history.length - 1];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const v = board[r][c];
        if (!v) continue;
        const x = PAD + c * CELL;
        const y = PAD + r * CELL;

        g.beginPath();
        g.arc(x, y, 13, 0, Math.PI * 2);
        if (v === 1) {
          const grad = g.createRadialGradient(x - 4, y - 4, 2, x, y, 13);
          grad.addColorStop(0, "#334155");
          grad.addColorStop(0.55, "#0f172a");
          grad.addColorStop(1, "#020617");
          g.fillStyle = grad;
          g.fill();
          g.strokeStyle = isLight ? "#0f172a" : "#38bdf8";
          g.lineWidth = isLight ? 1.4 : 2.2;
          g.stroke();
        } else {
          const grad = g.createRadialGradient(x - 4, y - 4, 2, x, y, 13);
          grad.addColorStop(0, "#ffffff");
          grad.addColorStop(0.75, "#e2e8f0");
          grad.addColorStop(1, "#94a3b8");
          g.fillStyle = grad;
          g.fill();
          g.strokeStyle = "#64748b";
          g.lineWidth = 1.4;
          g.stroke();
        }
        if (last && last.r === r && last.c === c) {
          g.fillStyle = "#f43f5e";
          g.beginPath();
          g.arc(x, y, 3.6, 0, Math.PI * 2);
          g.fill();
        }
      }
    }

    // 胜线高亮
    if (winLine.length >= 5) {
      g.strokeStyle = "#22c55e";
      g.lineWidth = 3.2;
      g.beginPath();
      g.moveTo(PAD + winLine[0][1] * CELL, PAD + winLine[0][0] * CELL);
      const end = winLine[winLine.length - 1];
      g.lineTo(PAD + end[1] * CELL, PAD + end[0] * CELL);
      g.stroke();
    }
  }

  function checkWin(r, c, color) {
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (const [dr, dc] of dirs) {
      const cells = [[r, c]];
      for (const sign of [-1, 1]) {
        let nr = r + dr * sign;
        let nc = c + dc * sign;
        while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr][nc] === color) {
          cells.push([nr, nc]);
          nr += dr * sign;
          nc += dc * sign;
        }
      }
      if (cells.length >= 5) {
        cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return cells;
      }
    }
    return null;
  }

  function evaluatePoint(r, c, color) {
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    let total = 0;
    for (const [dr, dc] of dirs) {
      let cnt = 1;
      let open = 0;
      for (const sign of [-1, 1]) {
        let nr = r + dr * sign;
        let nc = c + dc * sign;
        while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr][nc] === color) {
          cnt++;
          nr += dr * sign;
          nc += dc * sign;
        }
        if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr][nc] === 0) {
          open++;
        }
      }
      if (cnt >= 5) total += 100000;
      else if (cnt === 4 && open === 2) total += 15000;
      else if (cnt === 4 && open === 1) total += 2600;
      else if (cnt === 3 && open === 2) total += 2200;
      else if (cnt === 3 && open === 1) total += 320;
      else if (cnt === 2 && open === 2) total += 260;
      else if (cnt === 2 && open === 1) total += 40;
      else total += 8;
    }
    return total;
  }

  const aiAggro = 0.85 + Math.random() * 0.45; // 每局随机攻防性格

  function aiPickMove() {
    const scored = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (board[r][c] !== 0) continue;
        let near = history.length === 0 && r === 7 && c === 7;
        for (let dr = -2; dr <= 2 && !near; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr][nc] !== 0) {
              near = true;
              break;
            }
          }
        }
        if (!near) continue;
        const atk = evaluatePoint(r, c, 2) * aiAggro;
        const def = evaluatePoint(r, c, 1) * (2.05 - aiAggro * 0.8);
        const centerBias = 14 - (Math.abs(r - 7) + Math.abs(c - 7));
        const sc = atk + def + centerBias + Math.random() * 18;
        scored.push({ r, c, sc });
      }
    }
    if (scored.length === 0) return { r: 7, c: 7 };
    scored.sort((a, b) => b.sc - a.sc);
    // 必杀或必防直接下，否则从 Top 4 优质着法里随机选
    if (scored[0].sc >= 12000) return scored[0];
    const threshold = scored[0].sc * 0.82;
    const pool = scored.filter((m) => m.sc >= threshold).slice(0, 4);
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function applyMove(r, c, fromRemote = false) {
    if (destroyed || winner || board[r][c] !== 0) return false;
    if (!fromRemote && paused) return false;
    board[r][c] = turn;
    history.push({ r, c, color: turn });
    ctx.log(`gomoku.place(${turn === 1 ? "BLACK" : "WHITE"}, ${coordName(r, c)})`, "info");

    const line = checkWin(r, c, turn);
    if (line) {
      winner = turn;
      winLine = line;
      clearPendingAi();
      aiThinking = false;
      ctx.log(`gomoku.result -> ${winner === 1 ? "BLACK" : "WHITE"} WINS`, "ok");
      if (!reported && ctx.mode === "ai" && typeof ctx.reportResult === "function") {
        reported = true;
        ctx.reportResult(winner === 1 ? "win" : "loss", history.length);
      }
    } else {
      turn = turn === 1 ? 2 : 1;
    }

    draw();
    updateInfo();

    if (!fromRemote && ctx.mode === "online") {
      safeSendAction({ r, c }, "move");
    }

    if (!winner && ctx.mode === "ai" && turn === 2) {
      aiThinking = true;
      scheduleAiTask(() => {
        aiThinking = false;
        const m = aiPickMove();
        applyMove(m.r, m.c, true);
      }, 220);
    } else {
      clearPendingAi();
      aiThinking = false;
    }
    return true;
  }

  canvas.addEventListener("click", (e) => {
    if (paused || destroyed || winner || aiThinking) return;
    if (ctx.mode === "online" && turn !== myColor) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const c = Math.round((x - PAD) / CELL);
    const r = Math.round((y - PAD) / CELL);
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return;
    if (isAuthoritative) {
      if (board[r][c] !== 0) return;
      safeSendAction({ r, c }, "move");
      return;
    }
    applyMove(r, c, false);
  });

  draw();
  updateInfo();

  return {
    undo() {
      if (paused || destroyed) return;
      if (ctx.mode === "online") {
        ctx.log("联机对战模式下暂不支持本地悔棋。", "warn");
        return;
      }
      if (aiThinking || history.length === 0) return;
      const steps = ctx.mode === "ai" && history.length >= 2 && turn === 1 ? 2 : 1;
      for (let i = 0; i < steps; i++) {
        const last = history.pop();
        if (last) {
          board[last.r][last.c] = 0;
          turn = last.color;
        }
      }
      winner = 0;
      winLine = [];
      draw();
      updateInfo();
      ctx.log("gomoku.undo() executed.", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      // 暂停状态下仍应用权威远端落子，仅延后 AI 思考定时器
      if (actionType === "auth_move" && payload && Number.isInteger(payload.r) && Number.isInteger(payload.c) && payload.r >= 0 && payload.r < SIZE && payload.c >= 0 && payload.c < SIZE && (payload.color === 1 || payload.color === 2)) {
        board[payload.r][payload.c] = payload.color;
        history.push({ r: payload.r, c: payload.c, color: payload.color });
        turn = payload.nextTurn;
        winner = payload.winner || 0;
        winLine = Array.isArray(payload.winLine) ? payload.winLine : [];
        if (winner) {
          clearPendingAi();
          aiThinking = false;
        }
        ctx.log(`gomoku.auth(${payload.color === 1 ? "BLACK" : "WHITE"}, ${coordName(payload.r, payload.c)})`, "info");
        if (winner) {
          ctx.log(`gomoku.result -> ${winner === 1 ? "BLACK" : winner === 2 ? "WHITE" : "DRAW"} (服务端裁决)`, "ok");
        }
        draw();
        updateInfo();
        return;
      }
      if ((!actionType || actionType === "move") && payload && Number.isInteger(payload.r) && Number.isInteger(payload.c) && payload.r >= 0 && payload.r < SIZE && payload.c >= 0 && payload.c < SIZE) {
        applyMove(payload.r, payload.c, true);
      }
    },
    onThemeChange() {
      draw();
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        pausePendingAi();
      } else if (!winner && ctx.mode === "ai" && turn === 2 && pendingAi) {
        startPendingAiTimer();
      } else {
        clearPendingAi();
        aiThinking = false;
      }
    },
    destroy() {
      destroyed = true;
      clearPendingAi();
      aiThinking = false;
    },
  };
};
