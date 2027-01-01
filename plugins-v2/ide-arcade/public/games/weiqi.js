window.Games = window.Games || {};

window.Games.createWeiqi = function (ctx) {
  const SIZE = 9;
  const CELL = 46;
  const PAD = 32;
  const BOARD_PX = PAD * 2 + CELL * (SIZE - 1);
  const KOMI = 5.5;

  let board = Array.from({ length: SIZE }, () => Array(SIZE).fill(0)); // 0空 1黑 2白
  let turn = 1;
  let lastMove = null;
  let prevBoardHash = null;
  let captures = { 1: 0, 2: 0 };
  let consecutivePasses = 0;
  let finished = false;
  let resultReported = false;
  let aiThinking = false;
  let aiTimer = null;
  let pendingAi = null; // 待执行的 AI 落子任务：{ fn, remainingMs, startedAt }
  let paused = false;
  let destroyed = false;
  const undoStack = [];

  // 暂停或销毁期间拦截出站联机消息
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
    if (paused || destroyed || finished || !pendingAi || aiTimer) return;
    pendingAi.startedAt = Date.now();
    const waitMs = Math.max(0, pendingAi.remainingMs);
    aiTimer = setTimeout(() => {
      const task = pendingAi;
      aiTimer = null;
      pendingAi = null;
      if (paused || destroyed || finished || !task) return;
      task.fn();
    }, waitMs);
  }

  function scheduleAiTask(fn, delayMs) {
    clearPendingAi();
    if (destroyed || finished) return;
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

  function cloneBoard(b) {
    return b.map((row) => row.slice());
  }

  function hashBoard(b) {
    return b.map((row) => row.join("")).join("|");
  }

  function neighbors(r, c) {
    const out = [];
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE) out.push([nr, nc]);
    }
    return out;
  }

  function getGroupAndLiberties(b, r, c) {
    const color = b[r][c];
    const visited = new Set([`${r},${c}`]);
    const queue = [[r, c]];
    const group = [];
    const libs = new Set();

    while (queue.length > 0) {
      const [cr, cc] = queue.shift();
      group.push([cr, cc]);
      for (const [nr, nc] of neighbors(cr, cc)) {
        const key = `${nr},${nc}`;
        if (b[nr][nc] === 0) {
          libs.add(key);
        } else if (b[nr][nc] === color && !visited.has(key)) {
          visited.add(key);
          queue.push([nr, nc]);
        }
      }
    }
    return { group, liberties: libs.size };
  }

  // 尝试落子，返回 { ok, nextBoard, captured }
  function tryPlace(b, r, c, color, koHash) {
    if (b[r][c] !== 0) return { ok: false };
    const next = cloneBoard(b);
    next[r][c] = color;
    const opp = color === 1 ? 2 : 1;
    let captured = 0;

    for (const [nr, nc] of neighbors(r, c)) {
      if (next[nr][nc] === opp) {
        const info = getGroupAndLiberties(next, nr, nc);
        if (info.liberties === 0) {
          captured += info.group.length;
          for (const [gr, gc] of info.group) next[gr][gc] = 0;
        }
      }
    }

    const selfInfo = getGroupAndLiberties(next, r, c);
    if (selfInfo.liberties === 0) return { ok: false, reason: "禁着点（自杀手）" };
    if (koHash && hashBoard(next) === koHash) return { ok: false, reason: "打劫禁止立即回提" };

    return { ok: true, nextBoard: next, captured };
  }

  // 中国规则数子法自动点目
  function scoreBoard() {
    let black = 0, white = KOMI;
    const visited = new Set();
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (board[r][c] === 1) black++;
        else if (board[r][c] === 2) white++;
        else if (!visited.has(`${r},${c}`)) {
          const region = [];
          const borders = new Set();
          const q = [[r, c]];
          visited.add(`${r},${c}`);
          while (q.length) {
            const [cr, cc] = q.shift();
            region.push([cr, cc]);
            for (const [nr, nc] of neighbors(cr, cc)) {
              if (board[nr][nc] === 0 && !visited.has(`${nr},${nc}`)) {
                visited.add(`${nr},${nc}`);
                q.push([nr, nc]);
              } else if (board[nr][nc] !== 0) {
                borders.add(board[nr][nc]);
              }
            }
          }
          if (borders.size === 1) {
            if (borders.has(1)) black += region.length;
            if (borders.has(2)) white += region.length;
          }
        }
      }
    }
    return { black, white };
  }

  function updateInfo(scoreSummary = null) {
    if (finished && scoreSummary) {
      const winStr = scoreSummary.black > scoreSummary.white ? "黑棋胜" : "白棋胜";
      ctx.setStatus(`终局点目：黑 ${scoreSummary.black} vs 白 ${scoreSummary.white} (${winStr})`);
    } else {
      const roleHint =
        ctx.mode === "online"
          ? `你执${myColor === 1 ? "黑" : "白"}`
          : ctx.mode === "ai"
          ? "你执黑 · AI执白"
          : "本地双人";
      ctx.setStatus(`${turn === 1 ? "黑棋" : "白棋"}落子 · ${roleHint}`);
    }

    infoBox.innerHTML = `
      <div class="side-info-title">// weiqi.ts (9×9 快棋)</div>
      <div class="info-kv"><span>黑方提子</span><strong>${captures[1]}</strong></div>
      <div class="info-kv"><span>白方提子</span><strong>${captures[2]}</strong></div>
      <div class="info-kv"><span>贴目 (Komi)</span><strong>${KOMI}</strong></div>
      <div style="color:#858585;margin-top:4px;">支持提子、禁自杀、打劫校验。双方连续停一手自动按中国规则数子结算。</div>
    `;
  }

  function draw() {
    g.clearRect(0, 0, BOARD_PX, BOARD_PX);
    g.fillStyle = "#1b1c20";
    g.fillRect(0, 0, BOARD_PX, BOARD_PX);

    g.strokeStyle = "#484c57";
    g.lineWidth = 1.2;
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

    g.fillStyle = "#6b7280";
    for (const [r, c] of [[2, 2], [2, 6], [4, 4], [6, 2], [6, 6]]) {
      g.beginPath();
      g.arc(PAD + c * CELL, PAD + r * CELL, 3.2, 0, Math.PI * 2);
      g.fill();
    }

    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const v = board[r][c];
        if (!v) continue;
        const x = PAD + c * CELL;
        const y = PAD + r * CELL;
        g.beginPath();
        g.arc(x, y, 17.5, 0, Math.PI * 2);
        if (v === 1) {
          g.fillStyle = "#0e1014";
          g.fill();
          g.strokeStyle = "#569cd6";
          g.lineWidth = 1.8;
          g.stroke();
        } else {
          g.fillStyle = "#dcdcaa";
          g.fill();
          g.strokeStyle = "#8a8a68";
          g.lineWidth = 1.4;
          g.stroke();
        }
        if (lastMove && lastMove.r === r && lastMove.c === c) {
          g.fillStyle = "#f48771";
          g.beginPath();
          g.arc(x, y, 4, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }

  const aiTerrBias = 0.7 + Math.random() * 0.7; // 每局随机战法倾向（实地 vs 战斗）

  function pickAiMove() {
    const scored = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const res = tryPlace(board, r, c, 2, prevBoardHash);
        if (!res.ok) continue;

        const ns = neighbors(r, c);
        const allOwn = ns.every(([nr, nc]) => board[nr][nc] === 2);
        if (allOwn && res.captured === 0) continue;

        let sc = res.captured * 65 + Math.random() * 18;
        const selfInfo = getGroupAndLiberties(res.nextBoard, r, c);
        if (selfInfo.liberties === 1) sc -= 35;
        else sc += Math.min(selfInfo.liberties, 4) * 5;

        for (const [nr, nc] of ns) {
          if (board[nr][nc] === 1) {
            const oppAfter = getGroupAndLiberties(res.nextBoard, nr, nc);
            if (oppAfter.liberties === 1) sc += 28 * aiTerrBias;
          } else if (board[nr][nc] === 2) {
            const ownBefore = getGroupAndLiberties(board, nr, nc);
            if (ownBefore.liberties === 1 && selfInfo.liberties > 1) sc += 42;
          }
        }

        if ((r === 2 || r === 6) && (c === 2 || c === 6)) sc += 14 * (1.4 - aiTerrBias * 0.3);
        if (r === 4 && c === 4) sc += 12;
        if (r === 0 || r === SIZE - 1 || c === 0 || c === SIZE - 1) sc -= 6;

        scored.push({ r, c, sc });
      }
    }
    if (scored.length === 0) return null;
    scored.sort((a, b) => b.sc - a.sc);
    if (scored[0].sc <= -10) return null;
    const pool = scored.filter((m) => m.sc >= scored[0].sc - 18).slice(0, 4);
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function applyAction(act, fromRemote = false) {
    if (destroyed || finished || !act) return;
    if (!fromRemote && paused) return;

    if (act.type === "pass") {
      undoStack.push({ board: cloneBoard(board), turn, lastMove, prevBoardHash, captures: { ...captures }, consecutivePasses });
      consecutivePasses++;
      ctx.log(`weiqi.pass(${turn === 1 ? "BLACK" : "WHITE"})`, "warn");
      if (consecutivePasses >= 2) {
        finished = true;
        const sc = scoreBoard();
        ctx.log(`weiqi.score -> BLACK ${sc.black} : WHITE ${sc.white}`, "ok");
        if (!resultReported && typeof ctx.reportResult === "function" && (ctx.mode === "ai" || ctx.mode === "online")) {
          resultReported = true;
          const winnerColor = sc.black > sc.white ? 1 : sc.white > sc.black ? 2 : 0;
          const outcome = winnerColor === 0 ? "draw" : winnerColor === myColor ? "win" : "loss";
          const myScore = myColor === 1 ? sc.black : sc.white;
          ctx.reportResult(outcome, Math.max(0, Math.round(myScore || 0)));
        }
        draw();
        updateInfo(sc);
      } else {
        turn = turn === 1 ? 2 : 1;
        draw();
        updateInfo();
      }
    } else if (act.type === "place") {
      if (!Number.isInteger(act.r) || !Number.isInteger(act.c) || act.r < 0 || act.r >= SIZE || act.c < 0 || act.c >= SIZE) return;
      const res = tryPlace(board, act.r, act.c, turn, prevBoardHash);
      if (!res.ok) {
        if (!fromRemote && res.reason) ctx.log(`weiqi.invalid: ${res.reason}`, "warn");
        return;
      }
      undoStack.push({ board: cloneBoard(board), turn, lastMove, prevBoardHash, captures: { ...captures }, consecutivePasses });
      prevBoardHash = hashBoard(board);
      board = res.nextBoard;
      captures[turn] += res.captured;
      lastMove = { r: act.r, c: act.c };
      consecutivePasses = 0;
      ctx.log(`weiqi.place(${turn === 1 ? "BLACK" : "WHITE"}, [${act.r},${act.c}]${res.captured ? ` +capture ${res.captured}` : ""})`, "info");
      turn = turn === 1 ? 2 : 1;
      draw();
      updateInfo();
    } else {
      return;
    }

    if (!fromRemote && ctx.mode === "online") {
      safeSendAction(act, "move");
    }

    if (!finished && ctx.mode === "ai" && turn === 2) {
      aiThinking = true;
      scheduleAiTask(() => {
        aiThinking = false;
        const m = pickAiMove();
        if (m) applyAction({ type: "place", r: m.r, c: m.c }, true);
        else applyAction({ type: "pass" }, true);
      }, 240);
    } else {
      clearPendingAi();
      aiThinking = false;
    }
  }

  canvas.addEventListener("click", (e) => {
    if (paused || destroyed || finished || aiThinking) return;
    if (ctx.mode === "online" && turn !== myColor) return;
    const rect = canvas.getBoundingClientRect();
    const c = Math.round((e.clientX - rect.left - PAD) / CELL);
    const r = Math.round((e.clientY - rect.top - PAD) / CELL);
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return;
    applyAction({ type: "place", r, c }, false);
  });

  ctx.setExtraButton("⏸ 停一手 (Pass)", () => {
    if (paused || destroyed || finished || aiThinking) return;
    if (ctx.mode === "online" && turn !== myColor) return;
    applyAction({ type: "pass" }, false);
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
      if (aiThinking || undoStack.length === 0) return;
      const steps = ctx.mode === "ai" && undoStack.length >= 2 && turn === 1 ? 2 : 1;
      for (let i = 0; i < steps; i++) {
        const snap = undoStack.pop();
        if (snap) {
          board = snap.board;
          turn = snap.turn;
          lastMove = snap.lastMove;
          prevBoardHash = snap.prevBoardHash;
          captures = snap.captures;
          consecutivePasses = snap.consecutivePasses;
        }
      }
      finished = false;
      draw();
      updateInfo();
      ctx.log("weiqi.undo() executed.", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      // 暂停状态下仍应用权威远端落子/停手，仅延后 AI 思考定时器
      if (actionType && actionType !== "move") return;
      if (payload) applyAction(payload, true);
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        pausePendingAi();
      } else if (!finished && ctx.mode === "ai" && turn === 2 && pendingAi) {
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
