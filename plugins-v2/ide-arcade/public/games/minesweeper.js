window.Games = window.Games || {};

const MS_DIFF_KEY = "ide_minesweeper_diff_v1";
const MS_DIFFS = {
  easy: { name: "初级 9×9", rows: 9, cols: 9, mines: 10 },
  medium: { name: "中级 16×16", rows: 16, cols: 16, mines: 40 },
  hard: { name: "高级 20×14", rows: 14, cols: 20, mines: 55 },
};

window.Games.generateMinesweeperBoard = function (explicitDiff = null) {
  let diffKey = explicitDiff || localStorage.getItem(MS_DIFF_KEY) || "easy";
  if (!MS_DIFFS[diffKey]) diffKey = "easy";
  const cfg = MS_DIFFS[diffKey];
  const cells = [];
  for (let r = 0; r < cfg.rows; r++) {
    for (let c = 0; c < cfg.cols; c++) cells.push([r, c]);
  }
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const mines = cells.slice(0, cfg.mines);
  return { diffKey, mines };
};

window.Games.createMinesweeper = function (ctx) {
  const BEST_PREFIX = "ide_minesweeper_best_";

  let diffKey = ctx.initData?.diffKey || localStorage.getItem(MS_DIFF_KEY) || "easy";
  if (!MS_DIFFS[diffKey]) diffKey = "easy";
  let cfg = MS_DIFFS[diffKey];

  let grid = [];
  let started = false;
  let finished = false;
  let won = false;
  let resultReported = false;

  function reportRoundResult(outcome, score) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(score || 0)));
    }
  }
  let flagMode = false;
  let elapsed = 0;
  let timerId = null;
  let paused = false;
  let destroyed = false;

  // 联机对手实时进度
  let oppProgress = { opened: 0, totalSafe: cfg.rows * cfg.cols - cfg.mines, state: "waiting", time: 0 };

  const wrap = document.createElement("div");
  wrap.className = "ms-wrap";
  ctx.container.appendChild(wrap);

  function stopTimer() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer() {
    if (destroyed || paused || !started || finished || timerId !== null) return;
    timerId = setInterval(() => {
      if (!destroyed && !paused && !ctx.isStealth() && !finished) {
        elapsed++;
        updateHeaderOnly();
      }
    }, 1000);
  }

  function neighbors(r, c) {
    const out = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < cfg.rows && nc >= 0 && nc < cfg.cols) out.push([nr, nc]);
      }
    }
    return out;
  }

  function computeAdj() {
    for (let r = 0; r < cfg.rows; r++) {
      for (let c = 0; c < cfg.cols; c++) {
        if (grid[r][c].mine) continue;
        let adj = 0;
        for (const [nr, nc] of neighbors(r, c)) if (grid[nr][nc].mine) adj++;
        grid[r][c].adj = adj;
      }
    }
  }

  function initGame(newDiff = null, presetMines = null) {
    if (newDiff && MS_DIFFS[newDiff]) {
      diffKey = newDiff;
      localStorage.setItem(MS_DIFF_KEY, diffKey);
    }
    cfg = MS_DIFFS[diffKey];
    stopTimer();
    started = false;
    finished = false;
    won = false;
    resultReported = false;
    elapsed = 0;
    oppProgress = { opened: 0, totalSafe: cfg.rows * cfg.cols - cfg.mines, state: "playing", time: 0 };

    grid = Array.from({ length: cfg.rows }, () =>
      Array.from({ length: cfg.cols }, () => ({ mine: false, open: false, flag: false, adj: 0 }))
    );

    if (Array.isArray(presetMines) && presetMines.length > 0) {
      for (const entry of presetMines) {
        if (Array.isArray(entry) && grid[entry[0]] && grid[entry[0]][entry[1]]) {
          grid[entry[0]][entry[1]].mine = true;
        }
      }
      computeAdj();
      started = true;
      // 暂停回放期间仅标记已开局，计时器待恢复后再启动
      if (!paused) startTimer();
    }

    render();
  }

  function placeMinesSafe(safeR, safeC) {
    const forbidden = new Set([`${safeR},${safeC}`]);
    for (const [nr, nc] of neighbors(safeR, safeC)) forbidden.add(`${nr},${nc}`);

    const candidates = [];
    for (let r = 0; r < cfg.rows; r++) {
      for (let c = 0; c < cfg.cols; c++) {
        if (!forbidden.has(`${r},${c}`)) candidates.push([r, c]);
      }
    }
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const count = Math.min(cfg.mines, candidates.length);
    for (let i = 0; i < count; i++) {
      const [r, c] = candidates[i];
      grid[r][c].mine = true;
    }
    computeAdj();
  }

  function countOpenedSafe() {
    let n = 0;
    for (let r = 0; r < cfg.rows; r++) {
      for (let c = 0; c < cfg.cols; c++) {
        if (!grid[r][c].mine && grid[r][c].open) n++;
      }
    }
    return n;
  }

  function syncOnlineProgress(stateStr = "playing") {
    if (ctx.mode !== "online") return;
    ctx.sendAction(
      {
        opened: countOpenedSafe(),
        totalSafe: cfg.rows * cfg.cols - cfg.mines,
        state: stateStr,
        time: elapsed,
      },
      "score_sync"
    );
  }

  function reveal(r, c) {
    if (paused || destroyed || finished) return;
    const cell = grid[r][c];
    if (cell.flag || cell.open) return;

    if (!started) {
      started = true;
      startTimer();
      placeMinesSafe(r, c);
    }

    if (cell.mine) {
      cell.open = true;
      finished = true;
      won = false;
      stopTimer();
      for (let rr = 0; rr < cfg.rows; rr++) {
        for (let cc = 0; cc < cfg.cols; cc++) {
          if (grid[rr][cc].mine) grid[rr][cc].open = true;
        }
      }
      ctx.log(`minesweeper.boom -> 踩雷了！用时 ${elapsed}s`, "err");
      reportRoundResult("loss", countOpenedSafe());
      syncOnlineProgress("boom");
      render();
      return;
    }

    const queue = [[r, c]];
    cell.open = true;
    while (queue.length > 0) {
      const [cr, cc] = queue.shift();
      if (grid[cr][cc].adj === 0) {
        for (const [nr, nc] of neighbors(cr, cc)) {
          const ncCell = grid[nr][nc];
          if (!ncCell.open && !ncCell.flag && !ncCell.mine) {
            ncCell.open = true;
            queue.push([nr, nc]);
          }
        }
      }
    }

    const totalSafe = cfg.rows * cfg.cols - cfg.mines;
    if (countOpenedSafe() >= totalSafe) {
      finished = true;
      won = true;
      stopTimer();
      const bKey = BEST_PREFIX + diffKey;
      const prevBest = Number(localStorage.getItem(bKey) || 0);
      if (!prevBest || elapsed < prevBest) localStorage.setItem(bKey, String(elapsed));
      ctx.log(`minesweeper.win -> ${cfg.name} 清雷成功！用时 ${elapsed}s`, "ok");
      reportRoundResult("win", totalSafe);
      syncOnlineProgress("won");
    } else {
      syncOnlineProgress("playing");
    }

    render();
  }

  function chordReveal(r, c) {
    if (paused || destroyed) return;
    const cell = grid[r][c];
    if (!cell.open || cell.adj <= 0 || finished) return;
    const ns = neighbors(r, c);
    const flagCnt = ns.filter(([nr, nc]) => grid[nr][nc].flag).length;
    if (flagCnt !== cell.adj) return;
    for (const [nr, nc] of ns) {
      if (!grid[nr][nc].open && !grid[nr][nc].flag) reveal(nr, nc);
    }
  }

  function toggleFlag(r, c) {
    if (paused || destroyed || finished) return;
    const cell = grid[r][c];
    if (cell.open) return;
    cell.flag = !cell.flag;
    render();
  }

  function flagsCount() {
    let n = 0;
    for (let r = 0; r < cfg.rows; r++) {
      for (let c = 0; c < cfg.cols; c++) if (grid[r][c].flag) n++;
    }
    return n;
  }

  function updateHeaderOnly() {
    const tEl = document.getElementById("ms-timer-val");
    if (tEl) tEl.textContent = `${elapsed}s`;
  }

  function render() {
    const remMines = cfg.mines - flagsCount();
    const totalSafe = cfg.rows * cfg.cols - cfg.mines;
    const myOpened = countOpenedSafe();
    const bestVal = localStorage.getItem(BEST_PREFIX + diffKey);

    let statusText = finished
      ? won
        ? `🎉 扫雷获胜！用时 ${elapsed}s`
        : `💥 挑战失败！点「重开本局」再来`
      : `扫雷 (${cfg.name}) · 进度 ${myOpened}/${totalSafe} · 剩雷 ${remMines}`;

    if (ctx.mode === "online" && !finished) {
      statusText += ` | 对手 ${oppProgress.opened}/${oppProgress.totalSafe}`;
    }
    ctx.setStatus(statusText);

    const diffBtns = Object.entries(MS_DIFFS)
      .map(
        ([k, d]) =>
          `<button type="button" class="mj-rule-btn${k === diffKey ? " active" : ""}" data-diff="${k}">${d.name}</button>`
      )
      .join("");

    const onlineBar =
      ctx.mode === "online"
        ? `<div class="mj-ting-bar">🌐 联机同图竞速：你 <strong>${myOpened}/${totalSafe}</strong> &nbsp;VS&nbsp; 对手 <strong>${oppProgress.opened}/${oppProgress.totalSafe}</strong> ${
            oppProgress.state === "boom" ? "(对手已踩雷!)" : oppProgress.state === "won" ? "(对手已通关!)" : ""
          }</div>`
        : "";

    wrap.innerHTML = `
      <div class="mj-rule-bar">
        <span class="mj-rule-label">难度：</span>
        ${diffBtns}
        <span class="ms-meta-pill">💣 剩余: <strong>${remMines}</strong></span>
        <span class="ms-meta-pill">⏱ <strong id="ms-timer-val">${elapsed}s</strong>${bestVal ? ` (最快 ${bestVal}s)` : ""}</span>
      </div>
      ${onlineBar}
      <div class="ms-grid" id="ms-grid" style="grid-template-columns: repeat(${cfg.cols}, 28px);"></div>
      <div class="ms-tip">左键翻开 · 右键插旗（或点右上角切插旗模式） · 点击已翻开数字可快捷开周围</div>
    `;

    wrap.querySelectorAll(".mj-rule-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (paused || destroyed) return;
        const nextDiff = btn.dataset.diff;
        localStorage.setItem(MS_DIFF_KEY, nextDiff);
        if (ctx.mode === "online") {
          const nextBoard = window.Games.generateMinesweeperBoard(nextDiff);
          initGame(nextBoard.diffKey, nextBoard.mines);
          ctx.sendAction({ initData: nextBoard }, "reset");
        } else {
          initGame(nextDiff);
        }
      });
    });

    const gridEl = document.getElementById("ms-grid");
    for (let r = 0; r < cfg.rows; r++) {
      for (let c = 0; c < cfg.cols; c++) {
        const cell = grid[r][c];
        const div = document.createElement("div");
        div.className = `ms-cell${cell.open ? " open" : ""}${cell.flag ? " flagged" : ""}${cell.open && cell.mine ? " mine" : ""}`;
        if (cell.open) {
          if (cell.mine) div.textContent = "💣";
          else if (cell.adj > 0) {
            div.textContent = String(cell.adj);
            div.classList.add(`ms-n${cell.adj}`);
          }
        } else if (cell.flag) {
          div.textContent = "🚩";
        }

        div.addEventListener("click", () => {
          if (cell.open) chordReveal(r, c);
          else if (flagMode) toggleFlag(r, c);
          else reveal(r, c);
        });
        div.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          toggleFlag(r, c);
        });
        gridEl.appendChild(div);
      }
    }
  }

  const toggleFlagBtn = () => {
    if (paused || destroyed) return;
    flagMode = !flagMode;
    ctx.setExtraButton(flagMode ? "🚩 当前：插旗模式" : "⛏️ 当前：挖雷模式", toggleFlagBtn);
  };
  ctx.setExtraButton("⛏️ 当前：挖雷模式", toggleFlagBtn);

  initGame(diffKey, ctx.mode === "online" && ctx.initData?.mines ? ctx.initData.mines : null);

  return {
    undo() {
      if (paused || destroyed) return;
      ctx.log("扫雷不支持悔棋，点「重开本局」可随时重来。", "warn");
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        stopTimer();
      } else {
        if (started && !finished) startTimer();
      }
    },
    onRemoteAction(payload, actionType) {
      if (destroyed || !payload) return;
      if (actionType === "reset") {
        const nextInit = payload.initData || payload;
        if (nextInit && Array.isArray(nextInit.mines)) {
          initGame(MS_DIFFS[nextInit.diffKey] ? nextInit.diffKey : diffKey, nextInit.mines);
        }
        return;
      }
      if (actionType && actionType !== "score_sync") return;
      const totalSafeFallback = cfg.rows * cfg.cols - cfg.mines;
      oppProgress = {
        opened: Number.isFinite(payload.opened) ? payload.opened : oppProgress.opened,
        totalSafe: Number.isFinite(payload.totalSafe) ? payload.totalSafe : totalSafeFallback,
        state: typeof payload.state === "string" ? payload.state : oppProgress.state,
        time: Number.isFinite(payload.time) ? payload.time : oppProgress.time,
      };
      if (!finished && oppProgress.state === "won") {
        finished = true;
        won = false;
        stopTimer();
        ctx.log(`minesweeper.online -> 对手率先清雷通关 (${oppProgress.time}s)！`, "warn");
        reportRoundResult("loss", countOpenedSafe());
      } else if (!finished && oppProgress.state === "boom") {
        finished = true;
        won = true;
        stopTimer();
        ctx.log(`minesweeper.online -> 对手踩雷了，你赢得本局竞速！`, "ok");
        reportRoundResult("win", countOpenedSafe());
      }
      render();
    },
    destroy() {
      destroyed = true;
      paused = true;
      stopTimer();
    },
  };
};
