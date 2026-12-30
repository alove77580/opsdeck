window.Games = window.Games || {};

window.Games.createXiangqi = function (ctx) {
  const ROWS = 10;
  const COLS = 9;
  const CELL = 48;
  const PAD = 32;
  const W = PAD * 2 + CELL * (COLS - 1);
  const H = PAD * 2 + CELL * (ROWS - 1);

  const LABELS = {
    R_K: "帅", R_A: "仕", R_E: "相", R_H: "马", R_R: "车", R_C: "炮", R_P: "兵",
    B_K: "将", B_A: "士", B_E: "象", B_H: "马", B_R: "车", B_C: "炮", B_P: "卒",
  };

  const VALUES = { K: 10000, R: 900, C: 480, H: 420, E: 210, A: 210, P: 120 };

  function initialBoard() {
    const b = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    const back = ["R", "H", "E", "A", "K", "A", "E", "H", "R"];
    for (let c = 0; c < 9; c++) {
      b[0][c] = { side: "B", type: back[c] };
      b[9][c] = { side: "R", type: back[c] };
    }
    b[2][1] = { side: "B", type: "C" };
    b[2][7] = { side: "B", type: "C" };
    b[7][1] = { side: "R", type: "C" };
    b[7][7] = { side: "R", type: "C" };
    for (const c of [0, 2, 4, 6, 8]) {
      b[3][c] = { side: "B", type: "P" };
      b[6][c] = { side: "R", type: "P" };
    }
    return b;
  }

  let board = initialBoard();
  let turn = "R";
  let selected = null;
  let legalMoves = [];
  let lastMove = null;
  let winner = null;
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
    if (paused || destroyed || winner || sandboxMode || !pendingAi || aiTimer) return;
    pendingAi.startedAt = Date.now();
    const waitMs = Math.max(0, pendingAi.remainingMs);
    aiTimer = setTimeout(() => {
      const task = pendingAi;
      aiTimer = null;
      pendingAi = null;
      if (paused || destroyed || winner || sandboxMode || !task) return;
      task.fn();
    }, waitMs);
  }

  function scheduleAiTask(fn, delayMs) {
    clearPendingAi();
    if (destroyed || winner || sandboxMode) return;
    pendingAi = { fn, remainingMs: Math.max(0, delayMs), startedAt: null };
    if (!paused) startPendingAiTimer();
  }

  // 沙盘模式状态
  let sandboxMode = false;
  let brushPiece = { side: "R", type: "R" }; // null 表示橡皮擦

  const SANDBOX_PRESETS = {
    doubleRook: {
      name: "双车错杀",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [0, 3, "B", "A"], [0, 5, "B", "A"], [2, 4, "B", "E"],
        [9, 4, "R", "K"], [1, 0, "R", "R"], [2, 8, "R", "R"],
      ],
    },
    horseCannon: {
      name: "马后炮杀局",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [0, 3, "B", "A"], [1, 4, "B", "A"], [0, 0, "B", "R"],
        [9, 4, "R", "K"], [2, 3, "R", "H"], [4, 4, "R", "C"], [5, 1, "R", "R"],
      ],
    },
    woCaoHorse: {
      name: "卧槽马绝杀",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [0, 5, "B", "A"], [0, 2, "B", "E"], [0, 8, "B", "R"],
        [9, 4, "R", "K"], [3, 2, "R", "H"], [1, 1, "R", "R"], [7, 4, "R", "C"],
      ],
    },
  };

  function loadPreset(key) {
    if (paused || destroyed) return;
    const p = SANDBOX_PRESETS[key];
    if (!p) return;
    board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    for (const [r, c, side, type] of p.pieces) {
      board[r][c] = { side, type };
    }
    turn = p.turn;
    winner = null;
    selected = null;
    legalMoves = [];
    lastMove = null;
    undoStack.length = 0;
    ctx.log(`xiangqi.sandbox -> 载入经典残局【${p.name}】`, "ok");
    draw();
    updateInfo();
  }

  const myRole = ctx.myRole || ctx.role;
  const isHost = myRole === "host" || (!myRole && ctx.seat === 0);
  const mySide = ctx.mode === "online" ? (isHost ? "R" : "B") : "R";

  const wrap = document.createElement("div");
  wrap.className = "board-layout";
  const canvas = document.createElement("canvas");
  canvas.className = "board-canvas";
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");

  const infoBox = document.createElement("div");
  infoBox.className = "side-info-box";
  wrap.appendChild(canvas);
  wrap.appendChild(infoBox);
  ctx.container.appendChild(wrap);

  function inBounds(r, c) {
    return r >= 0 && r < ROWS && c >= 0 && c < COLS;
  }

  function cloneBoard(b) {
    return b.map((row) => row.map((cell) => (cell ? { ...cell } : null)));
  }

  function findKing(b, side) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = b[r][c];
        if (p && p.side === side && p.type === "K") return [r, c];
      }
    }
    return null;
  }

  function kingsFacing(b) {
    const rk = findKing(b, "R");
    const bk = findKing(b, "B");
    if (!rk || !bk || rk[1] !== bk[1]) return false;
    for (let r = bk[0] + 1; r < rk[0]; r++) {
      if (b[r][rk[1]]) return false;
    }
    return true;
  }

  function pseudoMoves(b, r, c) {
    const p = b[r][c];
    if (!p) return [];
    const res = [];
    const addIfValid = (nr, nc) => {
      if (!inBounds(nr, nc)) return;
      const t = b[nr][nc];
      if (!t || t.side !== p.side) res.push([nr, nc]);
    };

    if (p.type === "K") {
      const rMin = p.side === "R" ? 7 : 0;
      const rMax = p.side === "R" ? 9 : 2;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nr = r + dr, nc = c + dc;
        if (nr >= rMin && nr <= rMax && nc >= 3 && nc <= 5) addIfValid(nr, nc);
      }
    } else if (p.type === "A") {
      const rMin = p.side === "R" ? 7 : 0;
      const rMax = p.side === "R" ? 9 : 2;
      for (const [dr, dc] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nr = r + dr, nc = c + dc;
        if (nr >= rMin && nr <= rMax && nc >= 3 && nc <= 5) addIfValid(nr, nc);
      }
    } else if (p.type === "E") {
      const rMin = p.side === "R" ? 5 : 0;
      const rMax = p.side === "R" ? 9 : 4;
      for (const [dr, dc] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
        const nr = r + dr, nc = c + dc;
        if (nr >= rMin && nr <= rMax && inBounds(nr, nc) && !b[r + dr / 2][c + dc / 2]) {
          addIfValid(nr, nc);
        }
      }
    } else if (p.type === "H") {
      const steps = [
        [-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
        [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1],
      ];
      for (const [dr, dc, lr, lc] of steps) {
        const nr = r + dr, nc = c + dc;
        if (inBounds(nr, nc) && !b[r + lr][c + lc]) addIfValid(nr, nc);
      }
    } else if (p.type === "R") {
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let nr = r + dr, nc = c + dc;
        while (inBounds(nr, nc)) {
          if (!b[nr][nc]) {
            res.push([nr, nc]);
          } else {
            if (b[nr][nc].side !== p.side) res.push([nr, nc]);
            break;
          }
          nr += dr;
          nc += dc;
        }
      }
    } else if (p.type === "C") {
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let nr = r + dr, nc = c + dc;
        let jumped = false;
        while (inBounds(nr, nc)) {
          if (!jumped) {
            if (!b[nr][nc]) res.push([nr, nc]);
            else jumped = true;
          } else {
            if (b[nr][nc]) {
              if (b[nr][nc].side !== p.side) res.push([nr, nc]);
              break;
            }
          }
          nr += dr;
          nc += dc;
        }
      }
    } else if (p.type === "P") {
      const dir = p.side === "R" ? -1 : 1;
      addIfValid(r + dir, c);
      const crossed = p.side === "R" ? r <= 4 : r >= 5;
      if (crossed) {
        addIfValid(r, c - 1);
        addIfValid(r, c + 1);
      }
    }
    return res;
  }

  function isInCheck(b, side) {
    const king = findKing(b, side);
    if (!king) return true;
    if (kingsFacing(b)) return true;
    const opp = side === "R" ? "B" : "R";
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (b[r][c] && b[r][c].side === opp) {
          const ms = pseudoMoves(b, r, c);
          if (ms.some(([mr, mc]) => mr === king[0] && mc === king[1])) return true;
        }
      }
    }
    return false;
  }

  function getLegalMoves(b, r, c) {
    const p = b[r][c];
    if (!p) return [];
    const ms = pseudoMoves(b, r, c);
    return ms.filter(([nr, nc]) => {
      const next = cloneBoard(b);
      next[nr][nc] = next[r][c];
      next[r][c] = null;
      return !isInCheck(next, p.side);
    });
  }

  function allSideMoves(b, side) {
    const out = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (b[r][c] && b[r][c].side === side) {
          for (const [nr, nc] of getLegalMoves(b, r, c)) {
            out.push({ fr: r, fc: c, tr: nr, tc: nc });
          }
        }
      }
    }
    return out;
  }

  function evaluateBoard(b) {
    let score = 0; // 正数利黑(AI)，负数利红
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = b[r][c];
        if (!p) continue;
        let val = VALUES[p.type] || 100;
        if (p.type === "P") {
          const crossed = p.side === "B" ? r >= 5 : r <= 4;
          if (crossed) val += 85;
        }
        val += (4 - Math.abs(c - 4)) * 6;
        score += p.side === "B" ? val : -val;
      }
    }
    return score;
  }

  function minimax(b, depth, alpha, beta, maximizing) {
    const side = maximizing ? "B" : "R";
    const moves = allSideMoves(b, side);
    if (moves.length === 0) return maximizing ? -99999 : 99999;
    if (depth === 0) return evaluateBoard(b);

    // 优先搜索吃子步提高剪枝效率
    moves.sort((m1, m2) => {
      const v1 = b[m1.tr][m1.tc] ? VALUES[b[m1.tr][m1.tc].type] : 0;
      const v2 = b[m2.tr][m2.tc] ? VALUES[b[m2.tr][m2.tc].type] : 0;
      return v2 - v1;
    });

    if (maximizing) {
      let best = -Infinity;
      for (const m of moves) {
        const next = cloneBoard(b);
        next[m.tr][m.tc] = next[m.fr][m.fc];
        next[m.fr][m.fc] = null;
        const val = minimax(next, depth - 1, alpha, beta, false);
        if (val > best) best = val;
        if (best > alpha) alpha = best;
        if (beta <= alpha) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const m of moves) {
        const next = cloneBoard(b);
        next[m.tr][m.tc] = next[m.fr][m.fc];
        next[m.fr][m.fc] = null;
        const val = minimax(next, depth - 1, alpha, beta, true);
        if (val < best) best = val;
        if (best < beta) beta = best;
        if (beta <= alpha) break;
      }
      return best;
    }
  }

  function pickAiMove() {
    const moves = allSideMoves(board, "B");
    if (moves.length === 0) return null;
    const scored = [];
    for (const m of moves) {
      const next = cloneBoard(board);
      next[m.tr][m.tc] = next[m.fr][m.fc];
      next[m.fr][m.fc] = null;
      const val = minimax(next, 1, -Infinity, Infinity, false) + Math.random() * 24;
      scored.push({ m, val });
    }
    scored.sort((a, b) => b.val - a.val);
    // 绝杀或极大优势直接走，否则从 Top 4 相近好棋中随机选，避免每局固定背谱
    if (scored[0].val >= 5000) return scored[0].m;
    const pool = scored.filter((x) => x.val >= scored[0].val - 45).slice(0, 4);
    return pool[Math.floor(Math.random() * pool.length)].m;
  }

  function updateInfo() {
    if (sandboxMode) {
      ctx.setStatus(`🧱 沙盘摆子模式 · 先手：${turn === "R" ? "红先" : "黑先"} · 点棋盘自由放子`);
      const paletteItems = [
        { side: "R", type: "K" }, { side: "R", type: "R" }, { side: "R", type: "H" }, { side: "R", type: "C" },
        { side: "R", type: "A" }, { side: "R", type: "E" }, { side: "R", type: "P" }, null,
        { side: "B", type: "K" }, { side: "B", type: "R" }, { side: "B", type: "H" }, { side: "B", type: "C" },
        { side: "B", type: "A" }, { side: "B", type: "E" }, { side: "B", type: "P" },
      ];
      const palHtml = paletteItems
        .map((item, idx) => {
          if (!item) {
            const act = brushPiece === null ? " active" : "";
            return `<button type="button" class="xq-pal-btn${act}" data-pidx="erase" title="点击棋盘删除棋子">橡皮</button>`;
          }
          const act = brushPiece && brushPiece.side === item.side && brushPiece.type === item.type ? " active" : "";
          return `<button type="button" class="xq-pal-btn side-${item.side}${act}" data-pidx="${idx}">${LABELS[`${item.side}_${item.type}`]}</button>`;
        })
        .join("");

      infoBox.innerHTML = `
        <div class="side-info-title">// 象棋沙盘 (自由摆子)</div>
        <div class="xq-sandbox-palette">${palHtml}</div>
        <div class="xq-sb-actions">
          <button type="button" class="ide-btn" id="xq-sb-turn">先手: ${turn === "R" ? "红先" : "黑先"}</button>
          <button type="button" class="ide-btn" id="xq-sb-clear">🧹 仅留将帅</button>
          <button type="button" class="ide-btn" id="xq-sb-reset">♻ 标准开局</button>
          <button type="button" class="ide-btn ide-btn-primary" id="xq-sb-play">▶ 开始对弈</button>
        </div>
        <div class="side-info-title" style="margin-top:6px;">// 经典残局一键载入</div>
        <div class="xq-sb-actions">
          <button type="button" class="ide-btn xq-preset-btn" data-preset="doubleRook">双车错杀</button>
          <button type="button" class="ide-btn xq-preset-btn" data-preset="horseCannon">马后炮</button>
          <button type="button" class="ide-btn xq-preset-btn" data-preset="woCaoHorse">卧槽马</button>
        </div>
      `;

      infoBox.querySelectorAll(".xq-pal-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (paused || destroyed) return;
          const idx = btn.dataset.pidx;
          brushPiece = idx === "erase" ? null : paletteItems[Number(idx)];
          updateInfo();
        });
      });
      document.getElementById("xq-sb-turn").addEventListener("click", () => {
        if (paused || destroyed) return;
        turn = turn === "R" ? "B" : "R";
        updateInfo();
      });
      document.getElementById("xq-sb-clear").addEventListener("click", () => {
        if (paused || destroyed) return;
        board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
        board[0][4] = { side: "B", type: "K" };
        board[9][4] = { side: "R", type: "K" };
        lastMove = null;
        draw();
        updateInfo();
      });
      document.getElementById("xq-sb-reset").addEventListener("click", () => {
        if (paused || destroyed) return;
        board = initialBoard();
        turn = "R";
        lastMove = null;
        draw();
        updateInfo();
      });
      document.getElementById("xq-sb-play").addEventListener("click", () => toggleSandbox(false));
      infoBox.querySelectorAll(".xq-preset-btn").forEach((b) => {
        b.addEventListener("click", () => loadPreset(b.dataset.preset));
      });
      return;
    }

    const inCheck = !winner && isInCheck(board, turn);
    const statusText = winner
      ? `${winner === "R" ? "红方" : "黑方"}获胜！`
      : `${turn === "R" ? "红方" : "黑方"}走棋${inCheck ? " [将军!]" : ""}`;
    const roleHint =
      ctx.mode === "online"
        ? `你执${mySide === "R" ? "红" : "黑"}`
        : ctx.mode === "ai"
        ? "你执红 · AI执黑"
        : "本地双人";
    ctx.setStatus(`${statusText} · ${roleHint}`);

    infoBox.innerHTML = `
      <div class="side-info-title">// xiangqi.ts</div>
      <div class="info-kv"><span>回合数</span><strong>${undoStack.length}</strong></div>
      <div class="info-kv"><span>将军状态</span><strong>${inCheck ? "CHECK!" : "安全"}</strong></div>
      <div style="color:#858585;margin-top:4px;">支持完整象棋规则：蹩马腿、塞象眼、炮隔山打牛、将帅不见面、应将校验。点上方「🧱 沙盘摆子」可自由摆残局推演！</div>
    `;
  }

  function toggleSandbox(force = null) {
    if (paused || destroyed) return;
    if (ctx.mode === "online") {
      ctx.log("联机对战模式下不可开启沙盘摆子，请切回单机或本地双人。", "warn");
      return;
    }
    clearPendingAi();
    aiThinking = false;
    const next = force !== null ? force : !sandboxMode;
    if (!next) {
      // 校验红帅黑将都存在
      if (!findKing(board, "R") || !findKing(board, "B")) {
        ctx.log("沙盘校验：红「帅」和黑「将」必须各留一个才能开始对弈！", "warn");
        return;
      }
      winner = null;
      selected = null;
      legalMoves = [];
    }
    sandboxMode = next;
    ctx.setExtraButton(sandboxMode ? "▶ 结束摆子并开打" : "🧱 沙盘摆子", () => toggleSandbox());
    draw();
    updateInfo();
    if (!sandboxMode && ctx.mode === "ai" && turn === "B") {
      aiThinking = true;
      scheduleAiTask(() => {
        aiThinking = false;
        const m = pickAiMove();
        if (m) executeMove(m.fr, m.fc, m.tr, m.tc, true);
      }, 260);
    }
  }

  function draw() {
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#1b1c20";
    g.fillRect(0, 0, W, H);

    g.strokeStyle = "#484c57";
    g.lineWidth = 1.2;

    // 横线
    for (let r = 0; r < ROWS; r++) {
      g.beginPath();
      g.moveTo(PAD, PAD + r * CELL);
      g.lineTo(W - PAD, PAD + r * CELL);
      g.stroke();
    }
    // 竖线（楚河汉界断开）
    for (let c = 0; c < COLS; c++) {
      const x = PAD + c * CELL;
      if (c === 0 || c === COLS - 1) {
        g.beginPath();
        g.moveTo(x, PAD);
        g.lineTo(x, H - PAD);
        g.stroke();
      } else {
        g.beginPath();
        g.moveTo(x, PAD);
        g.lineTo(x, PAD + 4 * CELL);
        g.stroke();
        g.beginPath();
        g.moveTo(x, PAD + 5 * CELL);
        g.lineTo(x, H - PAD);
        g.stroke();
      }
    }

    // 九宫斜线
    const drawX = (r1, r2) => {
      g.beginPath();
      g.moveTo(PAD + 3 * CELL, PAD + r1 * CELL);
      g.lineTo(PAD + 5 * CELL, PAD + r2 * CELL);
      g.moveTo(PAD + 5 * CELL, PAD + r1 * CELL);
      g.lineTo(PAD + 3 * CELL, PAD + r2 * CELL);
      g.stroke();
    };
    drawX(0, 2);
    drawX(7, 9);

    // 楚河汉界文字
    g.fillStyle = "#6a9955";
    g.font = "15px 'Microsoft YaHei', monospace";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("楚 河", PAD + 2 * CELL, PAD + 4.5 * CELL);
    g.fillText("汉 界", PAD + 6 * CELL, PAD + 4.5 * CELL);

    // 上一步高亮
    if (lastMove) {
      g.strokeStyle = "#dcdcaa";
      g.lineWidth = 1.5;
      for (const [r, c] of [[lastMove.fr, lastMove.fc], [lastMove.tr, lastMove.tc]]) {
        g.strokeRect(PAD + c * CELL - 19, PAD + r * CELL - 19, 38, 38);
      }
    }

    // 棋子
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        if (!p) continue;
        const x = PAD + c * CELL;
        const y = PAD + r * CELL;

        g.beginPath();
        g.arc(x, y, 18.5, 0, Math.PI * 2);
        g.fillStyle = p.side === "R" ? "#331e21" : "#1c2836";
        g.fill();
        g.strokeStyle =
          selected && selected[0] === r && selected[1] === c
            ? "#dcdcaa"
            : p.side === "R"
            ? "#f48771"
            : "#75beff";
        g.lineWidth = selected && selected[0] === r && selected[1] === c ? 2.6 : 1.6;
        g.stroke();

        g.fillStyle = p.side === "R" ? "#f48771" : "#9cdcfe";
        g.font = "bold 18px 'Microsoft YaHei', serif";
        g.fillText(LABELS[`${p.side}_${p.type}`], x, y + 1);
      }
    }

    // 合法落点提示
    for (const [mr, mc] of legalMoves) {
      const x = PAD + mc * CELL;
      const y = PAD + mr * CELL;
      g.beginPath();
      g.arc(x, y, board[mr][mc] ? 20 : 5, 0, Math.PI * 2);
      if (board[mr][mc]) {
        g.strokeStyle = "#4ec9b0";
        g.lineWidth = 2.4;
        g.stroke();
      } else {
        g.fillStyle = "#4ec9b0";
        g.fill();
      }
    }
  }

  function executeMove(fr, fc, tr, tc, fromRemote = false) {
    if (destroyed) return;
    if (!fromRemote && paused) return;
    const piece = board[fr][fc];
    if (!piece) return;
    undoStack.push({ board: cloneBoard(board), turn, lastMove });
    const captured = board[tr][tc];
    board[tr][tc] = piece;
    board[fr][fc] = null;
    lastMove = { fr, fc, tr, tc };
    selected = null;
    legalMoves = [];

    const name = LABELS[`${piece.side}_${piece.type}`];
    ctx.log(`xiangqi.move(${name} [${fr},${fc}]->[${tr},${tc}]${captured ? " x" + LABELS[`${captured.side}_${captured.type}`] : ""})`, "info");

    turn = turn === "R" ? "B" : "R";
    const nextMoves = allSideMoves(board, turn);
    if (nextMoves.length === 0) {
      winner = turn === "R" ? "B" : "R";
      ctx.log(`xiangqi.checkmate -> ${winner === "R" ? "红方" : "黑方"} 绝杀获胜！`, "ok");
    }

    draw();
    updateInfo();

    if (!fromRemote && ctx.mode === "online") {
      safeSendAction({ fr, fc, tr, tc }, "move");
    }

    if (!winner && !sandboxMode && ctx.mode === "ai" && turn === "B") {
      aiThinking = true;
      scheduleAiTask(() => {
        aiThinking = false;
        const m = pickAiMove();
        if (m) executeMove(m.fr, m.fc, m.tr, m.tc, true);
      }, 250);
    } else {
      clearPendingAi();
      aiThinking = false;
    }
  }

  canvas.addEventListener("click", (e) => {
    if (paused || destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const c = Math.round((e.clientX - rect.left - PAD) / CELL);
    const r = Math.round((e.clientY - rect.top - PAD) / CELL);
    if (!inBounds(r, c)) return;

    // 沙盘模式：自由放子 / 擦除
    if (sandboxMode) {
      if (!brushPiece) {
        board[r][c] = null;
      } else {
        // 帅/将保持唯一，放新位置时自动移走旧帅/将
        if (brushPiece.type === "K") {
          const old = findKing(board, brushPiece.side);
          if (old) board[old[0]][old[1]] = null;
        }
        board[r][c] = { side: brushPiece.side, type: brushPiece.type };
      }
      lastMove = null;
      draw();
      return;
    }

    if (winner || aiThinking) return;
    if (ctx.mode === "online" && turn !== mySide) return;

    if (selected && legalMoves.some(([mr, mc]) => mr === r && mc === c)) {
      executeMove(selected[0], selected[1], r, c, false);
      return;
    }

    const p = board[r][c];
    if (p && p.side === turn) {
      selected = [r, c];
      legalMoves = getLegalMoves(board, r, c);
    } else {
      selected = null;
      legalMoves = [];
    }
    draw();
  });

  if (ctx.mode !== "online") {
    ctx.setExtraButton("🧱 沙盘摆子", () => toggleSandbox());
  }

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
      const steps = ctx.mode === "ai" && undoStack.length >= 2 && turn === "R" ? 2 : 1;
      for (let i = 0; i < steps; i++) {
        const snap = undoStack.pop();
        if (snap) {
          board = snap.board;
          turn = snap.turn;
          lastMove = snap.lastMove;
        }
      }
      winner = null;
      selected = null;
      legalMoves = [];
      draw();
      updateInfo();
      ctx.log("xiangqi.undo() executed.", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      // 暂停期间仍应用权威远端走子，仅延后 AI 定时器
      if (actionType && actionType !== "move") return;
      if (
        !winner &&
        payload &&
        Number.isInteger(payload.fr) &&
        Number.isInteger(payload.fc) &&
        Number.isInteger(payload.tr) &&
        Number.isInteger(payload.tc) &&
        inBounds(payload.fr, payload.fc) &&
        inBounds(payload.tr, payload.tc) &&
        board[payload.fr][payload.fc]?.side === turn
      ) {
        executeMove(payload.fr, payload.fc, payload.tr, payload.tc, true);
      }
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        pausePendingAi();
      } else if (!winner && !sandboxMode && ctx.mode === "ai" && turn === "B" && pendingAi) {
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
