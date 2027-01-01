window.Games = window.Games || {};

// 经典 5x10 军棋翻棋：50 颗棋子（每方25颗，含行营保护、工兵排雷、炸弹同归于尽、扛军旗）
const JUNQI_PIECES = [
  { name: "司令", rank: 9, count: 1 },
  { name: "军长", rank: 8, count: 1 },
  { name: "师长", rank: 7, count: 2 },
  { name: "旅长", rank: 6, count: 2 },
  { name: "团长", rank: 5, count: 2 },
  { name: "营长", rank: 4, count: 2 },
  { name: "连长", rank: 3, count: 3 },
  { name: "排长", rank: 2, count: 3 },
  { name: "工兵", rank: 1, count: 3 },
  { name: "炸弹", rank: 10, count: 2 },
  { name: "地雷", rank: 11, count: 3 },
  { name: "军旗", rank: 0, count: 1 },
];

const JUNQI_CAMPS = new Set(["2,1", "2,3", "3,2", "6,2", "7,1", "7,3"]);

window.Games.generateJunqiBoard = function () {
  const pool = [];
  for (const side of ["R", "B"]) {
    for (const def of JUNQI_PIECES) {
      for (let i = 0; i < def.count; i++) {
        pool.push({ side, name: def.name, rank: def.rank, revealed: false });
      }
    }
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const grid = Array.from({ length: 10 }, () => Array(5).fill(null));
  let idx = 0;
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 5; c++) {
      grid[r][c] = pool[idx++];
    }
  }
  return grid;
};

window.Games.createJunqi = function (ctx) {
  const ROWS = 10;
  const COLS = 5;

  const rawInit = Array.isArray(ctx.initData)
    ? ctx.initData
    : Array.isArray(ctx.initData?.grid)
    ? ctx.initData.grid
    : Array.isArray(ctx.initData?.board)
    ? ctx.initData.board
    : null;
  const validInit =
    rawInit &&
    rawInit.length === ROWS &&
    rawInit.every((row) => Array.isArray(row) && row.length === COLS);
  let grid = validInit
    ? rawInit.map((row) => row.map((cell) => (cell ? { ...cell } : null)))
    : window.Games.generateJunqiBoard();
  if (ctx.mode === "online" && !validInit && typeof ctx.log === "function") {
    ctx.log("junqi.init -> 未收到有效初始棋盘，已使用本地随机布局。", "warn");
  }

  let turnIdx = 0; // 0: 玩家1(房主/你), 1: 玩家2(客方/AI)
  let playerSides = [null, null]; // 首次翻棋自动分配红蓝阵营
  let selected = null;
  let legalTargets = [];
  let winner = null;
  let resultReported = false;
  let aiThinking = false;
  let aiTimer = null;
  let pendingAi = null; // 待执行的 AI 行动：{ fn, remainingMs, startedAt }
  let paused = false;
  let destroyed = false;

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
  const myIdx = ctx.mode === "online" ? (isHost ? 0 : 1) : 0;

  const wrap = document.createElement("div");
  wrap.className = "board-layout";

  const boardEl = document.createElement("div");
  boardEl.className = "junqi-grid";

  const infoBox = document.createElement("div");
  infoBox.className = "side-info-box";

  wrap.appendChild(boardEl);
  wrap.appendChild(infoBox);
  ctx.container.appendChild(wrap);

  function isCamp(r, c) {
    return JUNQI_CAMPS.has(`${r},${c}`);
  }

  function minesLeft(side) {
    let n = 0;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = grid[r][c];
        if (p && p.side === side && p.rank === 11) n++;
      }
    }
    return n;
  }

  // 返回战斗结果: "win" | "both" | "invalid"
  function battleOutcome(att, def) {
    if (!att || !def || att.side === def.side) return "invalid";
    if (!def.revealed) return "invalid";
    if (att.rank === 0 || att.rank === 11) return "invalid"; // 军旗/地雷不能动
    if (def.rank === 0) {
      // 扛军旗需先清除对方全部地雷
      return minesLeft(def.side) === 0 ? "win" : "invalid";
    }
    if (att.rank === 10 || def.rank === 10) return "both"; // 炸弹同归于尽
    if (def.rank === 11) {
      return att.rank === 1 ? "win" : "invalid"; // 仅工兵可排雷
    }
    if (att.rank > def.rank) return "win";
    if (att.rank === def.rank) return "both";
    return "invalid";
  }

  function getLegalMoves(r, c) {
    const p = grid[r][c];
    if (!p || !p.revealed || p.rank === 0 || p.rank === 11) return [];
    const res = [];
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
      const target = grid[nr][nc];
      if (!target) {
        res.push([nr, nc]);
      } else if (target.revealed && target.side !== p.side && !isCamp(nr, nc)) {
        if (battleOutcome(p, target) !== "invalid") {
          res.push([nr, nc]);
        }
      }
    }
    return res;
  }

  function checkWinner() {
    let hasRFlag = false, hasBFlag = false;
    let rCanAct = false, bCanAct = false;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = grid[r][c];
        if (!p) continue;
        if (p.rank === 0) {
          if (p.side === "R") hasRFlag = true;
          if (p.side === "B") hasBFlag = true;
        }
        if (!p.revealed) {
          rCanAct = true;
          bCanAct = true;
        } else if (getLegalMoves(r, c).length > 0) {
          if (p.side === "R") rCanAct = true;
          if (p.side === "B") bCanAct = true;
        }
      }
    }
    if (!hasRFlag) return "B";
    if (!hasBFlag) return "R";
    if (playerSides[0] && !rCanAct) return "B";
    if (playerSides[0] && !bCanAct) return "R";
    return null;
  }

  function updateInfo() {
    const curSide = playerSides[turnIdx];
    const sideLabel = curSide === "R" ? "红方" : curSide === "B" ? "蓝方" : "待翻棋定色";
    const status = winner
      ? `${winner === "R" ? "红方" : "蓝方"} 扛旗获胜！`
      : `${turnIdx === 0 ? "先手" : "后手"}回合 (${sideLabel})`;
    ctx.setStatus(status);

    infoBox.innerHTML = `
      <div class="side-info-title">// junqi.ts (翻棋)</div>
      <div class="info-kv"><span>红方剩余地雷</span><strong>${minesLeft("R")}</strong></div>
      <div class="info-kv"><span>蓝方剩余地雷</span><strong>${minesLeft("B")}</strong></div>
      <div class="info-kv"><span>你的阵营</span><strong>${playerSides[myIdx] === "R" ? "红方" : playerSides[myIdx] === "B" ? "蓝方" : "未定"}</strong></div>
      <div style="color:#858585;margin-top:4px;">规则：点击暗棋翻开；虚线格为<strong>行营</strong>（进驻免疫攻击）；工兵可排雷；炸弹同归于尽；清完对方地雷后可扛走军旗获胜。</div>
    `;
  }

  function render() {
    boardEl.innerHTML = "";
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const cell = document.createElement("div");
        const p = grid[r][c];
        cell.className = "jq-cell";
        if (isCamp(r, c)) cell.classList.add("camp");
        if (selected && selected[0] === r && selected[1] === c) cell.classList.add("selected");
        if (legalTargets.some(([lr, lc]) => lr === r && lc === c)) cell.classList.add("legal-move");

        if (!p) {
          cell.textContent = isCamp(r, c) ? "行营" : "";
          cell.style.color = "#4ec9b0";
          cell.style.fontSize = "10.5px";
        } else if (!p.revealed) {
          cell.classList.add("hidden-piece");
          cell.textContent = "??";
        } else {
          cell.classList.add(`side-${p.side}`);
          cell.textContent = p.name;
        }

        cell.addEventListener("click", () => handleCellClick(r, c));
        boardEl.appendChild(cell);
      }
    }
    updateInfo();
  }

  function applyAction(act, fromRemote = false) {
    if (destroyed || winner || !act) return;
    if (!fromRemote && paused) return;

    if (act.type === "flip") {
      if (!Number.isInteger(act.r) || !Number.isInteger(act.c) || act.r < 0 || act.r >= ROWS || act.c < 0 || act.c >= COLS) return;
      const p = grid[act.r][act.c];
      if (!p || p.revealed) return;
      p.revealed = true;
      if (!playerSides[0]) {
        playerSides[turnIdx] = p.side;
        playerSides[1 - turnIdx] = p.side === "R" ? "B" : "R";
      }
      ctx.log(`junqi.flip([${act.r},${act.c}]) -> ${p.side === "R" ? "红" : "蓝"}·${p.name}`, "info");
    } else if (act.type === "move") {
      if (
        !Number.isInteger(act.fr) || !Number.isInteger(act.fc) ||
        !Number.isInteger(act.tr) || !Number.isInteger(act.tc) ||
        act.fr < 0 || act.fr >= ROWS || act.fc < 0 || act.fc >= COLS ||
        act.tr < 0 || act.tr >= ROWS || act.tc < 0 || act.tc >= COLS
      ) return;
      const att = grid[act.fr][act.fc];
      const def = grid[act.tr][act.tc];
      if (!att) return;
      if (!def) {
        grid[act.tr][act.tc] = att;
        grid[act.fr][act.fc] = null;
        ctx.log(`junqi.move(${att.name} -> [${act.tr},${act.tc}])`, "info");
      } else {
        const res = battleOutcome(att, def);
        if (res === "win") {
          grid[act.tr][act.tc] = att;
          grid[act.fr][act.fc] = null;
          ctx.log(`junqi.capture(${att.name} x ${def.name})`, "ok");
        } else if (res === "both") {
          grid[act.tr][act.tc] = null;
          grid[act.fr][act.fc] = null;
          ctx.log(`junqi.clash(${att.name} == ${def.name} 同归于尽)`, "warn");
        } else {
          return;
        }
      }
    } else {
      return;
    }

    selected = null;
    legalTargets = [];
    winner = checkWinner();
    if (!winner) {
      turnIdx = 1 - turnIdx;
    } else {
      ctx.log(`junqi.victory -> ${winner === "R" ? "红方" : "蓝方"} 获胜！`, "ok");
      if (!resultReported && typeof ctx.reportResult === "function" && (ctx.mode === "ai" || ctx.mode === "online")) {
        resultReported = true;
        const mySide = playerSides[myIdx];
        const outcome = !mySide ? "draw" : winner === mySide ? "win" : "loss";
        let piecesLeft = 0;
        if (mySide) {
          for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < COLS; c++) {
              if (grid[r][c] && grid[r][c].side === mySide) piecesLeft++;
            }
          }
        }
        ctx.reportResult(outcome, Math.max(0, Math.round(piecesLeft || 0)));
      }
    }

    render();

    if (!fromRemote && ctx.mode === "online") {
      safeSendAction(act, "move");
    }

    if (!winner && ctx.mode === "ai" && turnIdx === 1) {
      aiThinking = true;
      scheduleAiTask(() => {
        aiThinking = false;
        aiTakeTurn();
      }, 280);
    } else {
      clearPendingAi();
      aiThinking = false;
    }
  }

  function aiTakeTurn() {
    const aiSide = playerSides[1];
    // 1. 优先寻找吃子机会
    const captures = [];
    const walks = [];
    const unrevealed = [];

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = grid[r][c];
        if (!p) continue;
        if (!p.revealed) {
          unrevealed.push([r, c]);
        } else if (p.side === aiSide) {
          for (const [tr, tc] of getLegalMoves(r, c)) {
            const def = grid[tr][tc];
            if (def) {
              const prio = def.rank === 0 ? 100 : def.rank === 11 ? 30 : def.rank * 3;
              captures.push({ fr: r, fc: c, tr, tc, prio });
            } else {
              walks.push({ fr: r, fc: c, tr, tc });
            }
          }
        }
      }
    }

    if (captures.length > 0 && (Math.random() < 0.78 || unrevealed.length === 0)) {
      captures.sort((a, b) => b.prio - a.prio);
      // 扛军旗必走，其余从前 3 个吃子机会里随机选
      const topCap = captures[0].prio >= 90 ? captures[0] : captures[Math.floor(Math.random() * Math.min(3, captures.length))];
      applyAction({ type: "move", ...topCap }, true);
      return;
    }
    if (unrevealed.length > 0 && (Math.random() < 0.62 || walks.length === 0)) {
      const [r, c] = unrevealed[Math.floor(Math.random() * unrevealed.length)];
      applyAction({ type: "flip", r, c }, true);
      return;
    }
    if (walks.length > 0) {
      // 优先一定概率进驻行营，其余随机游走
      const campWalks = walks.filter((w) => isCamp(w.tr, w.tc));
      const pick = campWalks.length > 0 && Math.random() < 0.55
        ? campWalks[Math.floor(Math.random() * campWalks.length)]
        : walks[Math.floor(Math.random() * walks.length)];
      applyAction({ type: "move", ...pick }, true);
    }
  }

  function handleCellClick(r, c) {
    if (paused || destroyed || winner || aiThinking) return;
    if (ctx.mode === "online" && turnIdx !== myIdx) return;

    const p = grid[r][c];
    if (selected && legalTargets.some(([lr, lc]) => lr === r && lc === c)) {
      applyAction({ type: "move", fr: selected[0], fc: selected[1], tr: r, tc: c }, false);
      return;
    }

    if (p && !p.revealed) {
      applyAction({ type: "flip", r, c }, false);
      return;
    }

    const curSide = playerSides[turnIdx];
    if (p && p.revealed && p.side === curSide) {
      selected = [r, c];
      legalTargets = getLegalMoves(r, c);
    } else {
      selected = null;
      legalTargets = [];
    }
    render();
  }

  render();

  return {
    undo() {
      ctx.log("军棋翻棋含暗棋随机信息，不支持悔棋。", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      // 暂停状态下仍同步远端翻棋与走子，仅延后 AI 定时行动
      if (actionType && actionType !== "move") return;
      if (payload) applyAction(payload, true);
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        pausePendingAi();
      } else if (!winner && ctx.mode === "ai" && turnIdx === 1 && pendingAi) {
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
