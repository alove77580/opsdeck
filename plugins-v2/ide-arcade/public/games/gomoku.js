window.Games = window.Games || {};

window.Games.createGomoku = function (ctx) {
  const SIZE = 15;
  const CELL = 32;
  const PAD = 30;
  const BOARD_PX = PAD * 2 + CELL * (SIZE - 1);
  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const DRAW = 3;

  const STORAGE_KEYS = {
    skin: "ide_gomoku_skin_v1",
    num: "ide_gomoku_num_v1",
    rule: "ide_gomoku_rule_v1",
    diff: "ide_gomoku_diff_v1",
  };

  function readPref(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null || v === "" ? fallback : v;
    } catch {
      return fallback;
    }
  }

  function writePref(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch {
      // 忽略无存储权限环境
    }
  }

  const isOnline = ctx.mode === "online";
  const isAiMode = ctx.mode === "ai";
  const isAuthoritative = isOnline && Boolean(ctx.initData && ctx.initData.authoritative);

  const myRole = ctx.myRole || ctx.role;
  const isSpectator = Boolean(
    typeof ctx.isSpectator === "function" ? ctx.isSpectator() : myRole === "spectator"
  );
  const isHost = !isSpectator && (myRole === "host" || (!myRole && ctx.seat === 0));
  const myColor = isOnline ? (isHost ? BLACK : WHITE) : BLACK;

  let activeTheme =
    (typeof ctx.getTheme === "function" && ctx.getTheme()) ||
    document.body.dataset.theme ||
    "vscode";

  function isLightTheme() {
    return activeTheme === "design" || activeTheme === "jsdesign";
  }

  // 用户偏好
  let skin = readPref(STORAGE_KEYS.skin, "wood");
  if (skin !== "wood" && skin !== "paper") skin = "wood";

  let numMode = readPref(STORAGE_KEYS.num, "last");
  if (numMode !== "off" && numMode !== "last" && numMode !== "all") numMode = "last";

  let rule = isOnline ? "free" : readPref(STORAGE_KEYS.rule, "free");
  if (rule !== "free" && rule !== "exact" && rule !== "renju") rule = "free";

  let difficulty = Number(readPref(STORAGE_KEYS.diff, "3"));
  if (![1, 2, 3, 4].includes(difficulty)) difficulty = 3;

  let showForbiddenHint = true;

  // 对局核心状态
  const board = Array.from({ length: SIZE }, (_, r) =>
    Array.from({ length: SIZE }, (__, c) =>
      isAuthoritative && ctx.initData.board?.[r]?.[c] ? ctx.initData.board[r][c] : EMPTY
    )
  );
  let history = [];
  let turn = isAuthoritative && typeof ctx.initData.turn === "number" ? ctx.initData.turn : BLACK;
  let winner = isAuthoritative && typeof ctx.initData.winner === "number" ? ctx.initData.winner : EMPTY;
  let winLine = isAuthoritative && Array.isArray(ctx.initData.winLine) ? ctx.initData.winLine : [];

  // 回放状态：null 表示实时对局；0..history.length 表示正在查看某一步
  let viewIndex = null;

  // 暂停 / 销毁 / 上报 / 计时
  let paused = false;
  let destroyed = false;
  let reported = false;
  let freeUndosUsed = 0;
  let totalElapsedSec = 0;
  let turnElapsedSec = 0;
  let clockTimer = null;

  // 交互与动画状态
  let hoverPos = null; // { r, c }
  let forbiddenCache = []; // [{ r, c, reason }]
  let forbiddenMap = new Map(); // "r,c" -> reason
  let forbiddenFlash = null; // { r, c, reason, startedAt }
  let placePulse = null; // { r, c, color, startedAt }
  let overlayTimer = null;
  let rafId = null;

  // AI Worker 与搜索取消控制
  let aiThinking = false;
  let pendingAi = false;
  let aiDelayTimer = null;
  let aiWorker = null;
  let workerFailed = false;
  let engineScriptLoading = false;
  let searchSeq = 0;

  // 预加载纹理素材（失败自动回退到精细 Canvas 程序化绘制）
  const assets = {
    black: { img: new Image(), ready: false },
    white: { img: new Image(), ready: false },
    wood: { img: new Image(), ready: false },
  };

  function preloadAssets() {
    const entries = [
      ["black", "./assets/gomoku/stone_black.png"],
      ["white", "./assets/gomoku/stone_white.png"],
      ["wood", "./assets/gomoku/board_wood_light.jpg"],
    ];
    for (const [key, src] of entries) {
      const entry = assets[key];
      entry.img.onload = () => {
        entry.ready = true;
        if (!destroyed) draw();
      };
      entry.img.onerror = () => {
        entry.ready = false;
      };
      entry.img.src = src;
    }
  }

  // 加载引擎脚本到主线程（用于实时禁手判定 & Worker 失败回退）
  function ensureMainEngine(cb) {
    if (globalThis.GomokuEngine) {
      if (cb) cb(globalThis.GomokuEngine);
      return;
    }
    if (engineScriptLoading) {
      if (cb) {
        const waitTimer = setInterval(() => {
          if (destroyed) {
            clearInterval(waitTimer);
            return;
          }
          if (!engineScriptLoading && !globalThis.GomokuEngine) {
            clearInterval(waitTimer);
            cb(null);
            return;
          }
          if (globalThis.GomokuEngine) {
            clearInterval(waitTimer);
            cb(globalThis.GomokuEngine);
          }
        }, 40);
      }
      return;
    }
    engineScriptLoading = true;
    const script = document.createElement("script");
    script.src = "./games/workers/gomoku-ai.js";
    script.async = true;
    script.onload = () => {
      engineScriptLoading = false;
      if (!destroyed) {
        refreshForbiddenCache();
        draw();
        if (cb && globalThis.GomokuEngine) cb(globalThis.GomokuEngine);
      }
    };
    script.onerror = () => {
      engineScriptLoading = false;
      if (cb) cb(null);
    };
    document.head.appendChild(script);
  }

  function playSfx(name) {
    if (paused || destroyed) return;
    window.GameSfx?.play(name, { isMuted: ctx.isMuted, isStealth: ctx.isStealth });
  }

  function safeSendAction(payload, actionType) {
    if (isSpectator || paused || destroyed || typeof ctx.sendAction !== "function") return;
    ctx.sendAction(payload, actionType);
  }

  function coordName(r, c) {
    return `${String.fromCharCode(65 + c)}${SIZE - r}`;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function forbiddenLabel(reason) {
    if (reason === "overline") return "长连（6子及以上）";
    if (reason === "double-four") return "四四禁手";
    if (reason === "double-three") return "三三禁手";
    return "禁手";
  }

  function ruleLabel(r) {
    if (r === "exact") return "恰五";
    if (r === "renju") return "黑禁手";
    return "自由五子";
  }

  function diffLabel(lv) {
    if (lv === 1) return "萌新";
    if (lv === 2) return "休闲";
    if (lv === 4) return "高手";
    return "进阶";
  }

  // 构建 UI 骨架（一次创建，后续仅局部更新 DOM，避免输入框/滑块失焦）
  const wrap = document.createElement("div");
  wrap.className = "gomoku-layout";

  const boardCol = document.createElement("div");
  boardCol.className = "gomoku-board-col";

  const canvasFrame = document.createElement("div");
  canvasFrame.className = "gomoku-canvas-frame";

  const canvas = document.createElement("canvas");
  canvas.className = "gomoku-canvas";
  const g = canvas.getContext("2d");

  const overlayPill = document.createElement("div");
  overlayPill.className = "gomoku-overlay-pill";

  canvasFrame.appendChild(canvas);
  canvasFrame.appendChild(overlayPill);

  // 回放条
  const replayBar = document.createElement("div");
  replayBar.className = "gomoku-replay-bar";
  replayBar.innerHTML = `
    <button type="button" class="gomoku-icon-btn" data-act="start" title="回到开局">|◀</button>
    <button type="button" class="gomoku-icon-btn" data-act="prev" title="上一步">◀</button>
    <input type="range" class="gomoku-slider" min="0" max="0" value="0" aria-label="回放进度" />
    <button type="button" class="gomoku-icon-btn" data-act="next" title="下一步">▶</button>
    <button type="button" class="gomoku-icon-btn" data-act="live" title="回到实时">▶|</button>
    <span class="gomoku-step-label">0/0</span>
    <span class="gomoku-replay-sep"></span>
    <button type="button" class="gomoku-icon-btn" data-act="copy" title="复制棋谱 (JSON)">复制</button>
    <button type="button" class="gomoku-icon-btn" data-act="import" title="导入棋谱 (JSON)">导入</button>
  `;

  boardCol.appendChild(canvasFrame);
  boardCol.appendChild(replayBar);

  // 右侧面板
  const panel = document.createElement("div");
  panel.className = "gomoku-panel";

  const themeTitle = activeTheme === "idea"
    ? "// GomokuService.java"
    : activeTheme === "design"
    ? "Gomoku Board 15×15"
    : activeTheme === "jsdesign"
    ? "五子棋 · 网格布局"
    : "// gomoku.ts (15×15)";

  panel.innerHTML = `
    <div class="gomoku-panel-head">
      <div class="gomoku-panel-title">${themeTitle}</div>
      <span class="gomoku-mode-chip">${isOnline ? "联机" : isAiMode ? "人机" : "双人"}</span>
    </div>
    <div class="gomoku-turn-banner">
      <div class="gomoku-turn-left">
        <span class="gomoku-stone-dot is-black"></span>
        <span class="gomoku-turn-text">黑棋回合</span>
      </div>
      <span class="gomoku-role-tag"></span>
    </div>
    <div class="gomoku-stats-grid">
      <div class="gomoku-stat"><span>当前手数</span><strong data-stat="moves">0</strong></div>
      <div class="gomoku-stat"><span>最后落子</span><strong data-stat="last">-</strong></div>
      <div class="gomoku-stat"><span>本手用时</span><strong data-stat="turnTime">00:00</strong></div>
      <div class="gomoku-stat"><span>对局总时</span><strong data-stat="totalTime">00:00</strong></div>
    </div>
    <div class="gomoku-ctrl-group">
      <div class="gomoku-ctrl-label">
        <span>规则模式</span>
        <span class="gomoku-lock-note" data-el="ruleNote"></span>
      </div>
      <div class="gomoku-seg" data-group="rule">
        <button type="button" class="gomoku-seg-btn" data-val="free">自由五子</button>
        <button type="button" class="gomoku-seg-btn" data-val="exact">标准恰五</button>
        <button type="button" class="gomoku-seg-btn" data-val="renju">黑棋禁手</button>
      </div>
    </div>
    <div class="gomoku-ctrl-group" data-el="diffGroup">
      <div class="gomoku-ctrl-label"><span>AI 难度</span><span data-el="diffHint"></span></div>
      <div class="gomoku-seg" data-group="diff">
        <button type="button" class="gomoku-seg-btn" data-val="1">萌新</button>
        <button type="button" class="gomoku-seg-btn" data-val="2">休闲</button>
        <button type="button" class="gomoku-seg-btn" data-val="3">进阶</button>
        <button type="button" class="gomoku-seg-btn" data-val="4">高手</button>
      </div>
    </div>
    <div class="gomoku-ctrl-group">
      <div class="gomoku-ctrl-label"><span>棋盘外观</span></div>
      <div class="gomoku-seg" data-group="skin">
        <button type="button" class="gomoku-seg-btn" data-val="wood">木纹质感</button>
        <button type="button" class="gomoku-seg-btn" data-val="paper">极简纸感</button>
      </div>
    </div>
    <div class="gomoku-ctrl-group">
      <div class="gomoku-ctrl-label"><span>落子手数</span></div>
      <div class="gomoku-seg" data-group="num">
        <button type="button" class="gomoku-seg-btn" data-val="off">关</button>
        <button type="button" class="gomoku-seg-btn" data-val="last">仅末手</button>
        <button type="button" class="gomoku-seg-btn" data-val="all">全部</button>
      </div>
    </div>
    <label class="gomoku-check-row" data-el="forbiddenToggleWrap">
      <span>显示禁手提示（禁）</span>
      <input type="checkbox" data-el="forbiddenToggle" checked />
    </label>
    <div class="gomoku-hint-box" data-el="hintBox">先连成五子者获胜，点击交叉点落子。</div>
    <div class="gomoku-action-row" data-el="actionRow">
      <button type="button" class="gomoku-action-btn is-primary" data-act="newGame">重新开始</button>
    </div>
    <div class="gomoku-import-box" data-el="importBox">
      <textarea class="gomoku-import-textarea" placeholder='粘贴导出的 JSON 棋谱，例如 {"size":15,"moves":[{"r":7,"c":7,"color":1}]}'></textarea>
      <div class="gomoku-import-err"></div>
      <div class="gomoku-action-row">
        <button type="button" class="gomoku-action-btn is-primary" data-act="doImport">确定导入</button>
        <button type="button" class="gomoku-action-btn" data-act="cancelImport">取消</button>
      </div>
    </div>
  `;

  wrap.appendChild(boardCol);
  wrap.appendChild(panel);
  ctx.container.appendChild(wrap);

  // 缓存 DOM 引用
  const el = {
    title: panel.querySelector(".gomoku-panel-title"),
    stoneDot: panel.querySelector(".gomoku-stone-dot"),
    turnText: panel.querySelector(".gomoku-turn-text"),
    roleTag: panel.querySelector(".gomoku-role-tag"),
    statMoves: panel.querySelector('[data-stat="moves"]'),
    statLast: panel.querySelector('[data-stat="last"]'),
    statTurnTime: panel.querySelector('[data-stat="turnTime"]'),
    statTotalTime: panel.querySelector('[data-stat="totalTime"]'),
    ruleNote: panel.querySelector('[data-el="ruleNote"]'),
    diffGroup: panel.querySelector('[data-el="diffGroup"]'),
    diffHint: panel.querySelector('[data-el="diffHint"]'),
    forbiddenWrap: panel.querySelector('[data-el="forbiddenToggleWrap"]'),
    forbiddenToggle: panel.querySelector('[data-el="forbiddenToggle"]'),
    hintBox: panel.querySelector('[data-el="hintBox"]'),
    actionRow: panel.querySelector('[data-el="actionRow"]'),
    importBox: panel.querySelector('[data-el="importBox"]'),
    importArea: panel.querySelector(".gomoku-import-textarea"),
    importErr: panel.querySelector(".gomoku-import-err"),
    slider: replayBar.querySelector(".gomoku-slider"),
    stepLabel: replayBar.querySelector(".gomoku-step-label"),
    btnStart: replayBar.querySelector('[data-act="start"]'),
    btnPrev: replayBar.querySelector('[data-act="prev"]'),
    btnNext: replayBar.querySelector('[data-act="next"]'),
    btnLive: replayBar.querySelector('[data-act="live"]'),
    btnCopy: replayBar.querySelector('[data-act="copy"]'),
    btnImport: replayBar.querySelector('[data-act="import"]'),
  };

  if (!isAiMode) {
    el.diffGroup.style.display = "none";
  }
  if (isOnline) {
    el.actionRow.style.display = "none";
    el.btnImport.disabled = true;
    el.btnImport.title = "联机模式下不可导入棋谱";
  }

  function setCanvasDpi() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(BOARD_PX * dpr);
    canvas.height = Math.round(BOARD_PX * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  setCanvasDpi();

  function isReviewing() {
    return viewIndex !== null && viewIndex < history.length;
  }

  function getDisplayedState() {
    if (!isReviewing()) {
      return {
        grid: board,
        moves: history,
        count: history.length,
        lastMove: history.length ? history[history.length - 1] : null,
        showWinLine: winLine.length >= 5 ? winLine : null,
      };
    }
    const grid = Array.from({ length: SIZE }, () => new Array(SIZE).fill(EMPTY));
    const slice = history.slice(0, viewIndex);
    for (const m of slice) {
      grid[m.r][m.c] = m.color;
    }
    return {
      grid,
      moves: slice,
      count: slice.length,
      lastMove: slice.length ? slice[slice.length - 1] : null,
      showWinLine: null,
    };
  }

  // 回退规则判定（主线程脚本未就绪前保障基本胜负判断）
  function fallbackCheckWin(grid, r, c, color, activeRule) {
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    const allowOver = activeRule === "free" || (activeRule === "renju" && color === WHITE);
    for (const [dr, dc] of dirs) {
      const cells = [[r, c]];
      for (const sign of [-1, 1]) {
        let nr = r + dr * sign;
        let nc = c + dc * sign;
        while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && grid[nr][nc] === color) {
          cells.push([nr, nc]);
          nr += dr * sign;
          nc += dc * sign;
        }
      }
      if (allowOver ? cells.length >= 5 : cells.length === 5) {
        cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return cells;
      }
    }
    return null;
  }

  function checkWinUnified(grid, r, c, color, activeRule) {
    if (globalThis.GomokuEngine) {
      return globalThis.GomokuEngine.checkWin(globalThis.GomokuEngine.toBoardArray(grid), r, c, color, activeRule);
    }
    return fallbackCheckWin(grid, r, c, color, activeRule);
  }

  function getForbiddenUnified(grid, r, c) {
    if (rule !== "renju" || !globalThis.GomokuEngine) return null;
    const flat = globalThis.GomokuEngine.toBoardArray(grid);
    return globalThis.GomokuEngine.getForbiddenReason(flat, r, c, 0);
  }

  function refreshForbiddenCache() {
    forbiddenCache = [];
    forbiddenMap = new Map();
    if (rule !== "renju" || winner || turn !== BLACK || isReviewing()) return;
    if (!globalThis.GomokuEngine) {
      ensureMainEngine();
      return;
    }
    const pts = globalThis.GomokuEngine.getForbiddenPoints(board);
    forbiddenCache = pts;
    for (const p of pts) {
      forbiddenMap.set(`${p.r},${p.c}`, p.reason);
    }
  }

  function canPlayerActNow() {
    if (isSpectator || paused || destroyed || winner || aiThinking || isReviewing()) return false;
    if (isOnline && turn !== myColor) return false;
    if (isAiMode && turn !== BLACK) return false;
    return true;
  }

  function showOverlay(text, variant, autoHideMs) {
    if (overlayTimer) {
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }
    if (!text) {
      overlayPill.className = "gomoku-overlay-pill";
      overlayPill.textContent = "";
      return;
    }
    overlayPill.textContent = text;
    overlayPill.className = `gomoku-overlay-pill is-visible is-${variant || "info"}`;
    if (autoHideMs > 0) {
      overlayTimer = setTimeout(() => {
        overlayTimer = null;
        syncOverlay();
      }, autoHideMs);
    }
  }

  function syncOverlay() {
    if (overlayTimer) return;
    if (isReviewing()) {
      showOverlay(`回放中 (${viewIndex}/${history.length}) · 点击 ▶| 回到实时`, "review", 0);
    } else if (aiThinking && !paused) {
      showOverlay(`AI (${diffLabel(difficulty)}) 思考中…`, "thinking", 0);
    } else {
      showOverlay("", "info", 0);
    }
  }

  function setHint(text, isWarn) {
    el.hintBox.textContent = text;
    el.hintBox.className = isWarn ? "gomoku-hint-box is-warn" : "gomoku-hint-box";
  }

  function updateInfo() {
    const turnStr = winner === BLACK
      ? "黑棋获胜！"
      : winner === WHITE
      ? "白棋获胜！"
      : winner === DRAW
      ? "棋盘已满 · 平局"
      : turn === BLACK
      ? "黑棋回合"
      : "白棋回合";

    const roleHint = isSpectator
      ? "观战中 · 只读视角"
      : isOnline
      ? `你执${myColor === BLACK ? "黑(先)" : "白(后)"}`
      : isAiMode
      ? `执黑 · AI(${diffLabel(difficulty)})`
      : "本地双人";

    ctx.setStatus(`${turnStr} · ${roleHint}${rule !== "free" ? ` · ${ruleLabel(rule)}` : ""}`);

    // 面板标题随主题更新
    el.title.textContent =
      activeTheme === "idea"
        ? "// GomokuService.java"
        : activeTheme === "design"
        ? "Gomoku Board 15×15"
        : activeTheme === "jsdesign"
        ? "五子棋 · 网格布局"
        : "// gomoku.ts (15×15)";

    el.stoneDot.className = `gomoku-stone-dot ${(winner ? winner : turn) === WHITE ? "is-white" : "is-black"}`;
    el.turnText.textContent = turnStr;
    if (winner === DRAW || isSpectator) {
      el.turnText.className = "gomoku-turn-text";
    } else if (winner) {
      const iWon = isOnline ? winner === myColor : winner === BLACK || !isAiMode;
      el.turnText.className = `gomoku-turn-text ${iWon ? "is-win" : "is-loss"}`;
    } else {
      el.turnText.className = "gomoku-turn-text";
    }

    el.roleTag.textContent = isSpectator
      ? "观战"
      : isOnline
      ? myColor === BLACK ? "黑先" : "白后"
      : isAiMode
      ? aiThinking ? "思考中" : "黑先"
      : "双人";

    const last = history.length ? history[history.length - 1] : null;
    el.statMoves.textContent = String(history.length);
    el.statLast.textContent = last ? coordName(last.r, last.c) : "-";
    el.statTurnTime.textContent = formatTime(turnElapsedSec);
    el.statTotalTime.textContent = formatTime(totalElapsedSec);

    // 规则开关状态
    el.ruleNote.textContent = isOnline ? "联机锁定" : "";
    panel.querySelectorAll('[data-group="rule"] .gomoku-seg-btn').forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.val === rule);
      btn.disabled = isOnline;
    });
    panel.querySelectorAll('[data-group="diff"] .gomoku-seg-btn').forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.val) === difficulty);
    });
    el.diffHint.textContent = diffLabel(difficulty);
    panel.querySelectorAll('[data-group="skin"] .gomoku-seg-btn').forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.val === skin);
    });
    panel.querySelectorAll('[data-group="num"] .gomoku-seg-btn').forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.val === numMode);
    });

    el.forbiddenWrap.style.display = rule === "renju" ? "flex" : "none";
    el.forbiddenToggle.checked = showForbiddenHint;

    // 提示语
    if (winner === BLACK) {
      setHint("黑棋胜出！可拖动下方回放条复盘，或点击复制棋谱。", false);
    } else if (winner === WHITE) {
      setHint("白棋胜出！可拖动下方回放条复盘，或点击复制棋谱。", false);
    } else if (winner === DRAW) {
      setHint("棋盘已落满，双方握手言和。", false);
    } else if (isReviewing()) {
      setHint(`正在回放第 ${viewIndex} / ${history.length} 手，点击 ▶| 返回实时对局。`, false);
    } else if (rule === "renju") {
      setHint("连珠禁手：黑棋禁长连/四四/三三（恰五优先获胜），白棋无禁手。", false);
    } else if (rule === "exact") {
      setHint("标准恰五：须恰好连成 5 子才获胜，6 子及以上长连不判胜。", false);
    } else {
      setHint("自由五子：先连成 5 子及以上者获胜，点击交叉点落子。", false);
    }

    // 回放栏同步
    const total = history.length;
    const shown = isReviewing() ? viewIndex : total;
    el.slider.max = String(total);
    el.slider.value = String(shown);
    el.slider.disabled = total === 0;
    el.stepLabel.textContent = `${shown}/${total}`;
    el.btnStart.disabled = total === 0 || shown === 0;
    el.btnPrev.disabled = total === 0 || shown === 0;
    el.btnNext.disabled = total === 0 || shown >= total;
    el.btnLive.disabled = !isReviewing();
    el.btnLive.classList.toggle("is-accent", isReviewing());
    el.btnCopy.disabled = total === 0;

    canvas.classList.toggle("is-disabled", !canPlayerActNow());
    syncOverlay();
  }

  // 动画驱动：仅在有脉冲或胜线时运行 rAF，静止时零 CPU 消耗
  function needsAnimation() {
    if (paused || destroyed) return false;
    const now = performance.now();
    if (placePulse && now - placePulse.startedAt < 520) return true;
    if (forbiddenFlash && now - forbiddenFlash.startedAt < 750) return true;
    if (winner && winLine.length >= 5 && !isReviewing()) return true;
    return false;
  }

  function scheduleFrame() {
    if (rafId || !needsAnimation()) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (destroyed || paused) return;
      draw();
      if (needsAnimation()) scheduleFrame();
    });
  }

  function stopAnimation() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  // 计时器控制
  function startClock() {
    if (clockTimer || paused || destroyed || winner) return;
    clockTimer = setInterval(() => {
      if (paused || destroyed || winner) {
        stopClock();
        return;
      }
      totalElapsedSec++;
      turnElapsedSec++;
      el.statTurnTime.textContent = formatTime(turnElapsedSec);
      el.statTotalTime.textContent = formatTime(totalElapsedSec);
    }, 1000);
  }

  function stopClock() {
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  }

  // 精细渲染：支持高 DPI、木纹/极简纸感双皮肤、深浅四主题自适应、坐标、幽灵子、禁手、胜线呼吸光
  function drawBoardSurface(light) {
    if (skin === "wood") {
      if (assets.wood.ready) {
        const img = assets.wood.img;
        const iw = img.naturalWidth || BOARD_PX;
        const ih = img.naturalHeight || BOARD_PX;
        const scale = Math.max(BOARD_PX / iw, BOARD_PX / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        g.drawImage(img, (BOARD_PX - dw) / 2, (BOARD_PX - dh) / 2, dw, dh);
      } else {
        // 程序化温润木纹兜底
        const grad = g.createLinearGradient(0, 0, BOARD_PX, BOARD_PX);
        grad.addColorStop(0, "#e2be86");
        grad.addColorStop(0.5, "#d8ae70");
        grad.addColorStop(1, "#c89652");
        g.fillStyle = grad;
        g.fillRect(0, 0, BOARD_PX, BOARD_PX);

        g.save();
        g.globalAlpha = 0.08;
        g.strokeStyle = "#5c3415";
        for (let y = 0; y < BOARD_PX; y += 6) {
          g.beginPath();
          g.moveTo(0, y);
          g.bezierCurveTo(
            BOARD_PX * 0.3,
            y + Math.sin(y * 0.04) * 5,
            BOARD_PX * 0.7,
            y - Math.cos(y * 0.03) * 4,
            BOARD_PX,
            y + Math.sin(y * 0.02) * 3
          );
          g.lineWidth = (y % 18 === 0) ? 1.8 : 0.9;
          g.stroke();
        }
        g.restore();
      }

      // 深色主题优雅压暗为胡桃木质感，避免刺眼
      if (!light) {
        const shade = g.createRadialGradient(
          BOARD_PX / 2,
          BOARD_PX / 2,
          BOARD_PX * 0.12,
          BOARD_PX / 2,
          BOARD_PX / 2,
          BOARD_PX * 0.72
        );
        shade.addColorStop(0, "rgba(32, 22, 14, 0.44)");
        shade.addColorStop(1, "rgba(18, 12, 8, 0.68)");
        g.fillStyle = shade;
        g.fillRect(0, 0, BOARD_PX, BOARD_PX);
      } else {
        const vig = g.createRadialGradient(
          BOARD_PX / 2,
          BOARD_PX / 2,
          BOARD_PX * 0.3,
          BOARD_PX / 2,
          BOARD_PX / 2,
          BOARD_PX * 0.75
        );
        vig.addColorStop(0, "rgba(255, 248, 228, 0.06)");
        vig.addColorStop(1, "rgba(92, 54, 20, 0.18)");
        g.fillStyle = vig;
        g.fillRect(0, 0, BOARD_PX, BOARD_PX);
      }

      // 柔和倒角外框
      g.strokeStyle = light ? "rgba(120, 74, 30, 0.55)" : "rgba(217, 174, 118, 0.25)";
      g.lineWidth = 3;
      g.strokeRect(1.5, 1.5, BOARD_PX - 3, BOARD_PX - 3);
      g.strokeStyle = light ? "rgba(255, 248, 228, 0.45)" : "rgba(0, 0, 0, 0.35)";
      g.lineWidth = 1;
      g.strokeRect(4.5, 4.5, BOARD_PX - 9, BOARD_PX - 9);
    } else {
      // 极简纸感 / 扁平工程风
      g.fillStyle = light ? "#fafaf7" : "#1c212b";
      g.fillRect(0, 0, BOARD_PX, BOARD_PX);

      // 外框细线
      g.strokeStyle = light ? "#cbd5e1" : "#334155";
      g.lineWidth = 1.5;
      g.strokeRect(2.5, 2.5, BOARD_PX - 5, BOARD_PX - 5);
    }
  }

  function drawStone(x, y, color, radius, alpha) {
    g.save();
    g.globalAlpha = alpha === undefined ? 1 : alpha;

    // 接触阴影
    if (alpha === undefined || alpha > 0.7) {
      g.beginPath();
      g.arc(x + 1.4, y + 2.1, radius * 0.99, 0, Math.PI * 2);
      g.fillStyle = skin === "wood"
        ? "rgba(0, 0, 0, 0.34)"
        : isLightTheme()
        ? "rgba(15, 23, 42, 0.16)"
        : "rgba(0, 0, 0, 0.42)";
      g.fill();
    }

    const useSprite =
      skin === "wood" &&
      ((color === BLACK && assets.black.ready) || (color === WHITE && assets.white.ready));

    if (useSprite) {
      const img = color === BLACK ? assets.black.img : assets.white.img;
      const drawR = radius * 1.08;
      g.drawImage(img, x - drawR, y - drawR, drawR * 2, drawR * 2);
      // 深色木纹下给黑子微弱高光边，保证辨识度
      if (color === BLACK && !isLightTheme()) {
        g.beginPath();
        g.arc(x, y, radius - 0.5, 0, Math.PI * 2);
        g.strokeStyle = "rgba(148, 163, 184, 0.28)";
        g.lineWidth = 1;
        g.stroke();
      }
    } else if (skin === "paper") {
      g.beginPath();
      g.arc(x, y, radius, 0, Math.PI * 2);
      if (color === BLACK) {
        g.fillStyle = isLightTheme() ? "#111827" : "#0b1120";
        g.fill();
        g.strokeStyle = isLightTheme() ? "#020617" : "#475569";
        g.lineWidth = 1.2;
        g.stroke();
        // 极简高光弧
        g.beginPath();
        g.arc(x - radius * 0.28, y - radius * 0.28, radius * 0.22, 0, Math.PI * 2);
        g.fillStyle = "rgba(255, 255, 255, 0.14)";
        g.fill();
      } else {
        g.fillStyle = isLightTheme() ? "#ffffff" : "#e2e8f0";
        g.fill();
        g.strokeStyle = isLightTheme() ? "#64748b" : "#94a3b8";
        g.lineWidth = 1.3;
        g.stroke();
      }
    } else {
      // 精致立体程序化棋子兜底（云子/蛤碁石质感）
      g.beginPath();
      g.arc(x, y, radius, 0, Math.PI * 2);
      if (color === BLACK) {
        const grad = g.createRadialGradient(
          x - radius * 0.32,
          y - radius * 0.32,
          radius * 0.12,
          x,
          y,
          radius
        );
        grad.addColorStop(0, "#4b5563");
        grad.addColorStop(0.45, "#111827");
        grad.addColorStop(1, "#020617");
        g.fillStyle = grad;
        g.fill();
        g.strokeStyle = isLightTheme() ? "rgba(15, 23, 42, 0.7)" : "rgba(148, 163, 184, 0.38)";
        g.lineWidth = 1.1;
        g.stroke();
      } else {
        const grad = g.createRadialGradient(
          x - radius * 0.3,
          y - radius * 0.32,
          radius * 0.14,
          x,
          y,
          radius
        );
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.72, "#f1f5f9");
        grad.addColorStop(1, "#cbd5e1");
        g.fillStyle = grad;
        g.fill();
        g.strokeStyle = "rgba(100, 116, 139, 0.65)";
        g.lineWidth = 1.1;
        g.stroke();
      }
    }

    g.restore();
  }

  function draw() {
    if (!g) return;
    const light = isLightTheme();
    const now = performance.now();
    const state = getDisplayedState();

    g.clearRect(0, 0, BOARD_PX, BOARD_PX);
    drawBoardSurface(light);

    // 网格与边框
    const gridStart = PAD;
    const gridEnd = BOARD_PX - PAD;
    const gridColor =
      skin === "wood"
        ? light
          ? "rgba(74, 44, 18, 0.72)"
          : "rgba(222, 190, 146, 0.42)"
        : light
        ? "#cbd5e1"
        : "#334155";
    const outerGridColor =
      skin === "wood"
        ? light
          ? "rgba(58, 32, 10, 0.88)"
          : "rgba(232, 204, 162, 0.62)"
        : light
        ? "#64748b"
        : "#475569";

    g.strokeStyle = gridColor;
    g.lineWidth = 1;
    for (let i = 0; i < SIZE; i++) {
      const p = PAD + i * CELL + 0.5;
      g.beginPath();
      g.moveTo(gridStart, p);
      g.lineTo(gridEnd, p);
      g.stroke();
      g.beginPath();
      g.moveTo(p, gridStart);
      g.lineTo(p, gridEnd);
      g.stroke();
    }
    g.strokeStyle = outerGridColor;
    g.lineWidth = 1.6;
    g.strokeRect(gridStart + 0.5, gridStart + 0.5, CELL * (SIZE - 1), CELL * (SIZE - 1));

    // A-O / 1-15 坐标刻度
    const tickColor =
      skin === "wood"
        ? light
          ? "rgba(70, 40, 14, 0.78)"
          : "rgba(226, 203, 168, 0.64)"
        : light
        ? "#64748b"
        : "#64748b";
    g.save();
    g.fillStyle = tickColor;
    g.font = '600 9.5px "Cascadia Code", Consolas, "Microsoft YaHei", sans-serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let i = 0; i < SIZE; i++) {
      const letter = String.fromCharCode(65 + i);
      const num = String(SIZE - i);
      const x = PAD + i * CELL;
      const y = PAD + i * CELL;
      g.globalAlpha = 0.92;
      g.fillText(letter, x, BOARD_PX - 12);
      g.fillText(num, 13, y);
      g.globalAlpha = 0.45;
      g.fillText(letter, x, 12);
      g.fillText(num, BOARD_PX - 13, y);
    }
    g.restore();

    // 天元与四星位
    g.fillStyle = outerGridColor;
    for (const [r, c] of [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]]) {
      g.beginPath();
      g.arc(PAD + c * CELL, PAD + r * CELL, r === 7 && c === 7 ? 3.8 : 3.0, 0, Math.PI * 2);
      g.fill();
    }

    // 禁手点常驻提示标记（仅连珠规则黑方回合）
    if (
      rule === "renju" &&
      showForbiddenHint &&
      !winner &&
      turn === BLACK &&
      !isReviewing() &&
      forbiddenCache.length > 0
    ) {
      g.save();
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = '700 11px "Microsoft YaHei", sans-serif';
      for (const fp of forbiddenCache) {
        if (state.grid[fp.r][fp.c] !== EMPTY) continue;
        const x = PAD + fp.c * CELL;
        const y = PAD + fp.r * CELL;
        g.beginPath();
        g.arc(x, y, 8.5, 0, Math.PI * 2);
        g.fillStyle = "rgba(220, 38, 38, 0.16)";
        g.fill();
        g.strokeStyle = "rgba(239, 68, 68, 0.72)";
        g.lineWidth = 1.2;
        g.stroke();
        g.fillStyle = "#ef4444";
        g.fillText("禁", x, y + 0.5);
      }
      g.restore();
    }

    // 落子悬停十字准星 & 幽灵预览
    if (hoverPos && canPlayerActNow() && state.grid[hoverPos.r][hoverPos.c] === EMPTY) {
      const hx = PAD + hoverPos.c * CELL;
      const hy = PAD + hoverPos.r * CELL;

      // 细微十字准星
      g.save();
      g.strokeStyle = light ? "rgba(14, 116, 144, 0.34)" : "rgba(56, 189, 248, 0.32)";
      g.lineWidth = 1;
      g.setLineDash([3, 3]);
      g.beginPath();
      g.moveTo(gridStart, hy);
      g.lineTo(gridEnd, hy);
      g.moveTo(hx, gridStart);
      g.lineTo(hx, gridEnd);
      g.stroke();
      g.restore();

      const hoverForbidden =
        rule === "renju" && turn === BLACK
          ? forbiddenMap.get(`${hoverPos.r},${hoverPos.c}`) || getForbiddenUnified(board, hoverPos.r, hoverPos.c)
          : null;

      if (hoverForbidden) {
        g.save();
        g.beginPath();
        g.arc(hx, hy, 12.5, 0, Math.PI * 2);
        g.fillStyle = "rgba(220, 38, 38, 0.25)";
        g.fill();
        g.strokeStyle = "#ef4444";
        g.lineWidth = 2;
        g.stroke();
        g.fillStyle = "#ffffff";
        g.font = '700 13px "Microsoft YaHei", sans-serif';
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText("禁", hx, hy + 0.5);
        g.restore();
      } else {
        drawStone(hx, hy, turn, 13.4, 0.42);
      }
    }

    // 构建手数映射（用于“仅末手”/“全部”渲染）
    const moveNumMap = numMode === "all" ? new Map() : null;
    if (moveNumMap) {
      for (let i = 0; i < state.moves.length; i++) {
        const m = state.moves[i];
        moveNumMap.set(`${m.r},${m.c}`, i + 1);
      }
    }

    // 落子扩散脉冲（绘制于棋子下方）
    if (placePulse && !isReviewing()) {
      const elapsed = now - placePulse.startedAt;
      if (elapsed >= 0 && elapsed < 520) {
        const t = elapsed / 520;
        const px = PAD + placePulse.c * CELL;
        const py = PAD + placePulse.r * CELL;
        g.save();
        g.beginPath();
        g.arc(px, py, 13 + t * 17, 0, Math.PI * 2);
        g.strokeStyle = placePulse.color === BLACK
          ? `rgba(56, 189, 248, ${(1 - t) * 0.72})`
          : `rgba(245, 158, 11, ${(1 - t) * 0.72})`;
        g.lineWidth = 2.4 * (1 - t * 0.5);
        g.stroke();
        g.restore();
      }
    }

    // 绘制所有棋子
    const last = state.lastMove;
    const stoneR = 13.8;
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const v = state.grid[r][c];
        if (!v) continue;
        const x = PAD + c * CELL;
        const y = PAD + r * CELL;
        drawStone(x, y, v, stoneR, 1);

        const isLast = Boolean(last && last.r === r && last.c === c);
        if (numMode === "all" && moveNumMap) {
          const n = moveNumMap.get(`${r},${c}`);
          if (n !== undefined) {
            g.save();
            g.font = `700 ${n >= 100 ? 9 : 10}px "Cascadia Code", Consolas, sans-serif`;
            g.textAlign = "center";
            g.textBaseline = "middle";
            g.fillStyle = isLast
              ? v === BLACK ? "#fda4af" : "#e11d48"
              : v === BLACK ? "#f8fafc" : "#0f172a";
            g.fillText(String(n), x, y + 0.5);
            g.restore();
          }
          if (isLast) {
            g.save();
            g.beginPath();
            g.arc(x, y, stoneR - 1.4, 0, Math.PI * 2);
            g.strokeStyle = "#f43f5e";
            g.lineWidth = 1.6;
            g.stroke();
            g.restore();
          }
        } else if (numMode === "last" && isLast) {
          g.save();
          g.beginPath();
          g.arc(x, y, stoneR - 1.4, 0, Math.PI * 2);
          g.strokeStyle = "#f43f5e";
          g.lineWidth = 1.6;
          g.stroke();
          g.font = `700 ${state.count >= 100 ? 9 : 10.5}px "Cascadia Code", Consolas, sans-serif`;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.fillStyle = v === BLACK ? "#fda4af" : "#e11d48";
          g.fillText(String(state.count), x, y + 0.5);
          g.restore();
        } else if (isLast) {
          g.save();
          g.fillStyle = "#f43f5e";
          g.beginPath();
          g.arc(x, y, 3.6, 0, Math.PI * 2);
          g.fill();
          g.restore();
        }
      }
    }

    // 禁手拒绝闪烁红圈
    if (forbiddenFlash) {
      const elapsed = now - forbiddenFlash.startedAt;
      if (elapsed >= 0 && elapsed < 750) {
        const fx = PAD + forbiddenFlash.c * CELL;
        const fy = PAD + forbiddenFlash.r * CELL;
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 0.025);
        g.save();
        g.beginPath();
        g.arc(fx, fy, 13 + pulse * 5, 0, Math.PI * 2);
        g.strokeStyle = `rgba(239, 68, 68, ${(1 - elapsed / 750) * 0.95})`;
        g.lineWidth = 3;
        g.stroke();
        g.restore();
      }
    }

    // 胜线呼吸发光高亮
    if (state.showWinLine && state.showWinLine.length >= 5) {
      const pulse = 0.65 + 0.35 * Math.sin(now * 0.006);
      const start = state.showWinLine[0];
      const end = state.showWinLine[state.showWinLine.length - 1];
      const sx = PAD + start[1] * CELL;
      const sy = PAD + start[0] * CELL;
      const ex = PAD + end[1] * CELL;
      const ey = PAD + end[0] * CELL;

      g.save();
      g.lineCap = "round";
      g.strokeStyle = `rgba(34, 197, 94, ${0.35 + pulse * 0.3})`;
      g.lineWidth = 8 + pulse * 3;
      g.beginPath();
      g.moveTo(sx, sy);
      g.lineTo(ex, ey);
      g.stroke();

      g.strokeStyle = `rgba(134, 239, 172, ${0.8 + pulse * 0.2})`;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(sx, sy);
      g.lineTo(ex, ey);
      g.stroke();

      for (const [wr, wc] of state.showWinLine) {
        g.beginPath();
        g.arc(PAD + wc * CELL, PAD + wr * CELL, stoneR + 1.5, 0, Math.PI * 2);
        g.strokeStyle = `rgba(74, 222, 128, ${0.7 + pulse * 0.3})`;
        g.lineWidth = 2.2;
        g.stroke();
      }
      g.restore();
    }
  }

  // 上报战绩（每局最多一次）
  function reportGameOutcome(finalWinner) {
    if (reported || typeof ctx.reportResult !== "function") return;
    if (isAiMode) {
      reported = true;
      if (finalWinner === BLACK) ctx.reportResult("win", history.length);
      else if (finalWinner === WHITE) ctx.reportResult("loss", history.length);
      else ctx.reportResult("draw", history.length);
    } else if (isOnline) {
      reported = true;
      if (finalWinner === myColor) ctx.reportResult("win", history.length);
      else if (finalWinner === BLACK || finalWinner === WHITE) ctx.reportResult("loss", history.length);
      else ctx.reportResult("draw", history.length);
    }
  }

  // AI Worker 管理
  function cancelAiSearch(terminateWorker) {
    searchSeq++;
    if (aiDelayTimer) {
      clearTimeout(aiDelayTimer);
      aiDelayTimer = null;
    }
    if (terminateWorker && aiWorker) {
      try {
        aiWorker.terminate();
      } catch {
        // ignore
      }
      aiWorker = null;
    }
    aiThinking = false;
  }

  function ensureWorker() {
    if (workerFailed || typeof Worker === "undefined") return null;
    if (aiWorker) return aiWorker;
    try {
      const worker = new Worker("./games/workers/gomoku-ai.js");
      worker.onmessage = (e) => {
        const data = e && e.data;
        if (!data || data.searchId !== searchSeq) return;
        if (destroyed || paused || winner || isReviewing() || turn !== WHITE) {
          aiThinking = false;
          syncOverlay();
          return;
        }
        aiThinking = false;
        if (data.type === "result" && data.move && Number.isInteger(data.move.r) && Number.isInteger(data.move.c)) {
          applyMove(data.move.r, data.move.c, true);
        } else {
          runMainThreadAi(data.searchId);
        }
      };
      worker.onerror = () => {
        workerFailed = true;
        const seqNow = searchSeq;
        if (aiWorker === worker) {
          try {
            worker.terminate();
          } catch {
            // ignore
          }
          aiWorker = null;
        }
        if (!destroyed && !paused && !winner && aiThinking && turn === WHITE) {
          runMainThreadAi(seqNow);
        }
      };
      aiWorker = worker;
      return aiWorker;
    } catch {
      workerFailed = true;
      return null;
    }
  }

  function inlineFallbackMove() {
    const scored = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (board[r][c] !== EMPTY) continue;
        let near = history.length === 0 && r === 7 && c === 7;
        for (let dr = -2; dr <= 2 && !near; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr][nc] !== EMPTY) {
              near = true;
              break;
            }
          }
        }
        if (!near) continue;
        const centerBias = 14 - (Math.abs(r - 7) + Math.abs(c - 7));
        scored.push({ r, c, sc: centerBias + Math.random() });
      }
    }
    scored.sort((a, b) => b.sc - a.sc);
    return scored[0] || { r: 7, c: 7 };
  }

  function runMainThreadAi(expectedSeq) {
    ensureMainEngine((engine) => {
      if (destroyed || paused || winner || isReviewing() || turn !== WHITE || expectedSeq !== searchSeq) return;
      aiDelayTimer = setTimeout(() => {
        aiDelayTimer = null;
        if (destroyed || paused || winner || isReviewing() || turn !== WHITE || expectedSeq !== searchSeq) return;
        aiThinking = false;
        const move = engine
          ? engine.findBestMove(board, WHITE, { rule, level: difficulty })
          : inlineFallbackMove();
        applyMove(move.r, move.c, true);
      }, 60);
    });
  }

  function triggerAiMove() {
    if (!isAiMode || winner || turn !== WHITE || destroyed || isReviewing()) {
      pendingAi = false;
      return;
    }
    if (paused) {
      pendingAi = true;
      return;
    }
    pendingAi = false;
    cancelAiSearch(false);
    const mySeq = searchSeq;
    aiThinking = true;
    updateInfo();

    // 留出极短绘制帧，让玩家落子与思考指示立即渲染
    aiDelayTimer = setTimeout(() => {
      aiDelayTimer = null;
      if (destroyed || paused || winner || isReviewing() || turn !== WHITE || mySeq !== searchSeq) return;
      const worker = ensureWorker();
      if (worker) {
        const flat = new Uint8Array(SIZE * SIZE);
        for (let r = 0; r < SIZE; r++) {
          for (let c = 0; c < SIZE; c++) flat[r * SIZE + c] = board[r][c];
        }
        worker.postMessage({
          type: "search",
          searchId: mySeq,
          board: flat,
          color: WHITE,
          rule,
          level: difficulty,
        });
      } else {
        runMainThreadAi(mySeq);
      }
    }, 90);
  }

  function rejectForbidden(r, c, reason) {
    forbiddenFlash = { r, c, reason, startedAt: performance.now() };
    const msg = `禁手：${forbiddenLabel(reason)}`;
    showOverlay(msg, "warn", 1800);
    setHint(`${coordName(r, c)} 为黑棋${forbiddenLabel(reason)}，请选择其他交叉点。`, true);
    ctx.log(`gomoku.forbidden(${coordName(r, c)}) -> ${reason}`, "warn");
    scheduleFrame();
  }

  function applyMove(r, c, fromRemote) {
    if (destroyed || winner || r < 0 || r >= SIZE || c < 0 || c >= SIZE) return false;
    if (board[r][c] !== EMPTY) return false;
    if (!fromRemote && paused) return false;

    // 连珠禁手校验（本地黑方落子）
    if (!fromRemote && !isOnline && rule === "renju" && turn === BLACK) {
      const reason = getForbiddenUnified(board, r, c);
      if (reason) {
        rejectForbidden(r, c, reason);
        return false;
      }
    }

    const placedColor = turn;
    board[r][c] = placedColor;
    history.push({ r, c, color: placedColor });
    turnElapsedSec = 0;
    placePulse = { r, c, color: placedColor, startedAt: performance.now() };

    if (!paused) playSfx("stonePlace");
    ctx.log(`gomoku.place(${placedColor === BLACK ? "BLACK" : "WHITE"}, ${coordName(r, c)})`, "info");

    const line = checkWinUnified(board, r, c, placedColor, rule);
    if (line) {
      winner = placedColor;
      winLine = line;
      cancelAiSearch(false);
      pendingAi = false;
      stopClock();
      ctx.log(`gomoku.result -> ${winner === BLACK ? "BLACK" : "WHITE"} WINS`, "ok");
      if (!paused) {
        const iWon = isOnline ? winner === myColor : winner === BLACK || !isAiMode;
        playSfx(iWon ? "win" : "lose");
      }
      reportGameOutcome(winner);
    } else if (history.length >= SIZE * SIZE) {
      winner = DRAW;
      winLine = [];
      cancelAiSearch(false);
      pendingAi = false;
      stopClock();
      ctx.log("gomoku.result -> DRAW (BOARD FULL)", "ok");
      reportGameOutcome(DRAW);
    } else {
      turn = placedColor === BLACK ? WHITE : BLACK;
    }

    refreshForbiddenCache();
    draw();
    updateInfo();
    scheduleFrame();

    if (!fromRemote && isOnline) {
      safeSendAction({ r, c }, "move");
    }

    if (!winner && isAiMode && turn === WHITE) {
      triggerAiMove();
    } else if (!winner) {
      pendingAi = false;
    }
    return true;
  }

  function resetGame(logMsg) {
    cancelAiSearch(true);
    pendingAi = false;
    for (let r = 0; r < SIZE; r++) board[r].fill(EMPTY);
    history = [];
    turn = BLACK;
    winner = EMPTY;
    winLine = [];
    viewIndex = null;
    reported = false;
    ctx.notifyMatchStart?.();
    freeUndosUsed = 0;
    totalElapsedSec = 0;
    turnElapsedSec = 0;
    placePulse = null;
    forbiddenFlash = null;
    hoverPos = null;
    stopClock();
    startClock();
    refreshForbiddenCache();
    draw();
    updateInfo();
    if (logMsg) ctx.log(logMsg, "info");
  }

  function setViewStep(nextStep) {
    const total = history.length;
    if (total === 0) {
      viewIndex = null;
    } else {
      const clamped = Math.max(0, Math.min(total, nextStep));
      viewIndex = clamped >= total ? null : clamped;
    }
    refreshForbiddenCache();
    draw();
    updateInfo();
    scheduleFrame();
  }

  function buildRecordJson() {
    return JSON.stringify(
      {
        game: "gomoku",
        version: 1,
        size: SIZE,
        rule,
        winner,
        moves: history.map((m) => ({
          r: m.r,
          c: m.c,
          color: m.color,
          coord: coordName(m.r, m.c),
        })),
      },
      null,
      2
    );
  }

  function copyRecord() {
    if (!history.length) return;
    const text = buildRecordJson();
    const done = () => {
      showOverlay("已复制 JSON 棋谱", "review", 1400);
      ctx.log(`gomoku.export(${history.length} moves)`, "ok");
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(done).catch(() => {
        fallbackCopy(text, done);
      });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, cb) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      if (cb) cb();
    } catch {
      showOverlay("复制失败，请手动选中复制", "warn", 1800);
    }
  }

  function importRecord(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: "JSON 格式错误，请检查引号与括号。" };
    }
    const movesRaw = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.moves) ? parsed.moves : null;
    if (!movesRaw) {
      return { ok: false, error: "缺少 moves 数组。" };
    }
    if (!Array.isArray(parsed) && parsed.size !== undefined && Number(parsed.size) !== SIZE) {
      return { ok: false, error: "仅支持 15×15 棋谱。" };
    }
    if (movesRaw.length > SIZE * SIZE) {
      return { ok: false, error: "手数超出棋盘容量。" };
    }

    const tempGrid = Array.from({ length: SIZE }, () => new Array(SIZE).fill(EMPTY));
    const parsedMoves = [];
    for (let i = 0; i < movesRaw.length; i++) {
      const item = movesRaw[i];
      if (!item || !Number.isInteger(item.r) || !Number.isInteger(item.c)) {
        return { ok: false, error: `第 ${i + 1} 手缺少整数坐标 r/c。` };
      }
      if (item.r < 0 || item.r >= SIZE || item.c < 0 || item.c >= SIZE) {
        return { ok: false, error: `第 ${i + 1} 手坐标越界。` };
      }
      if (tempGrid[item.r][item.c] !== EMPTY) {
        return { ok: false, error: `第 ${i + 1} 手位置重复落子。` };
      }
      const color = item.color === BLACK || item.color === WHITE ? item.color : i % 2 === 0 ? BLACK : WHITE;
      tempGrid[item.r][item.c] = color;
      parsedMoves.push({ r: item.r, c: item.c, color });
    }

    // 导入成功
    cancelAiSearch(true);
    pendingAi = false;
    if (!isOnline && !Array.isArray(parsed) && (parsed.rule === "free" || parsed.rule === "exact" || parsed.rule === "renju")) {
      rule = parsed.rule;
      writePref(STORAGE_KEYS.rule, rule);
    }

    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) board[r][c] = tempGrid[r][c];
    }
    history = parsedMoves;
    winner = EMPTY;
    winLine = [];
    if (parsedMoves.length > 0) {
      const last = parsedMoves[parsedMoves.length - 1];
      const line = checkWinUnified(board, last.r, last.c, last.color, rule);
      if (line) {
        winner = last.color;
        winLine = line;
        turn = last.color;
      } else if (parsedMoves.length >= SIZE * SIZE) {
        winner = DRAW;
        turn = last.color;
      } else {
        turn = last.color === BLACK ? WHITE : BLACK;
      }
    } else {
      turn = BLACK;
    }

    viewIndex = null;
    reported = true; // 导入复盘不上报战绩
    turnElapsedSec = 0;
    placePulse = null;
    forbiddenFlash = null;
    stopClock();
    if (!winner) startClock();

    refreshForbiddenCache();
    draw();
    updateInfo();
    scheduleFrame();
    showOverlay(`已导入 ${parsedMoves.length} 手棋谱`, "review", 1600);
    ctx.log(`gomoku.import(${parsedMoves.length} moves, rule=${rule})`, "ok");
    return { ok: true };
  }

  // 事件绑定
  function pointerToCell(e) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = ((e.clientX - rect.left) / rect.width) * BOARD_PX;
    const y = ((e.clientY - rect.top) / rect.height) * BOARD_PX;
    const c = Math.round((x - PAD) / CELL);
    const r = Math.round((y - PAD) / CELL);
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return null;
    const dist = Math.hypot(x - (PAD + c * CELL), y - (PAD + r * CELL));
    if (dist > CELL * 0.48) return null;
    return { r, c };
  }

  canvas.addEventListener("mousemove", (e) => {
    const pos = pointerToCell(e);
    const changed =
      (pos === null) !== (hoverPos === null) ||
      (pos && hoverPos && (pos.r !== hoverPos.r || pos.c !== hoverPos.c));
    if (!changed) return;
    hoverPos = pos;

    if (pos && canPlayerActNow() && board[pos.r][pos.c] === EMPTY && rule === "renju" && turn === BLACK) {
      const f = forbiddenMap.get(`${pos.r},${pos.c}`) || getForbiddenUnified(board, pos.r, pos.c);
      canvas.classList.toggle("is-forbidden", Boolean(f));
    } else {
      canvas.classList.remove("is-forbidden");
    }
    draw();
  });

  canvas.addEventListener("mouseleave", () => {
    if (hoverPos) {
      hoverPos = null;
      canvas.classList.remove("is-forbidden");
      draw();
    }
  });

  canvas.addEventListener("click", (e) => {
    if (!canPlayerActNow()) return;
    const pos = pointerToCell(e);
    if (!pos) return;
    const { r, c } = pos;
    if (isAuthoritative) {
      if (board[r][c] !== EMPTY) return;
      safeSendAction({ r, c }, "move");
      return;
    }
    applyMove(r, c, false);
  });

  // 回放控制事件
  replayBar.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    const cur = isReviewing() ? viewIndex : history.length;
    if (act === "start") setViewStep(0);
    else if (act === "prev") setViewStep(cur - 1);
    else if (act === "next") setViewStep(cur + 1);
    else if (act === "live") setViewStep(history.length);
    else if (act === "copy") copyRecord();
    else if (act === "import" && !isOnline) {
      el.importErr.textContent = "";
      el.importBox.classList.toggle("is-open");
      if (el.importBox.classList.contains("is-open")) el.importArea.focus();
    }
  });

  el.slider.addEventListener("input", () => {
    const val = Number(el.slider.value);
    if (Number.isFinite(val)) setViewStep(val);
  });

  // 右侧面板设置与操作事件
  panel.addEventListener("click", (e) => {
    const segBtn = e.target.closest(".gomoku-seg-btn");
    if (segBtn && !segBtn.disabled) {
      const group = segBtn.parentElement && segBtn.parentElement.dataset.group;
      const val = segBtn.dataset.val;
      if (group === "skin" && (val === "wood" || val === "paper")) {
        skin = val;
        writePref(STORAGE_KEYS.skin, skin);
        draw();
        updateInfo();
      } else if (group === "num" && (val === "off" || val === "last" || val === "all")) {
        numMode = val;
        writePref(STORAGE_KEYS.num, numMode);
        draw();
        updateInfo();
      } else if (group === "rule" && !isOnline && (val === "free" || val === "exact" || val === "renju")) {
        if (val !== rule) {
          rule = val;
          writePref(STORAGE_KEYS.rule, rule);
          if (rule === "renju") ensureMainEngine();
          refreshForbiddenCache();
          draw();
          updateInfo();
          ctx.log(`gomoku.rule -> ${rule}`, "info");
        }
      } else if (group === "diff") {
        const lv = Number(val);
        if ([1, 2, 3, 4].includes(lv)) {
          difficulty = lv;
          writePref(STORAGE_KEYS.diff, difficulty);
          updateInfo();
          ctx.log(`gomoku.ai.level -> ${lv} (${diffLabel(lv)})`, "info");
        }
      }
      return;
    }

    const actBtn = e.target.closest("button[data-act]");
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === "newGame" && !isOnline) {
      el.importBox.classList.remove("is-open");
      resetGame("gomoku.reset() -> new game started");
    } else if (act === "doImport" && !isOnline) {
      const res = importRecord(el.importArea.value.trim());
      if (res.ok) {
        el.importBox.classList.remove("is-open");
        el.importArea.value = "";
        el.importErr.textContent = "";
      } else {
        el.importErr.textContent = res.error;
      }
    } else if (act === "cancelImport") {
      el.importBox.classList.remove("is-open");
      el.importErr.textContent = "";
    }
  });

  el.forbiddenToggle.addEventListener("change", () => {
    showForbiddenHint = el.forbiddenToggle.checked;
    refreshForbiddenCache();
    draw();
  });

  // 监听 DPR 变化（如跨屏拖拽）
  const onWindowResize = () => {
    if (destroyed) return;
    setCanvasDpi();
    draw();
  };
  window.addEventListener("resize", onWindowResize);

  // 初始化
  preloadAssets();
  if (isAiMode || rule === "renju") ensureMainEngine();
  refreshForbiddenCache();
  draw();
  updateInfo();
  if (!winner) startClock();
  scheduleFrame();

  return {
    undo() {
      if (paused || destroyed) return;
      if (isOnline) {
        ctx.log("联机对战模式下暂不支持本地悔棋。", "warn");
        return;
      }
      if (isSpectator || aiThinking || history.length === 0) return;
      if (freeUndosUsed < 1) {
        freeUndosUsed++;
      } else if (ctx.economy && typeof ctx.economy.consumeUndoTicket === "function") {
        const allowed = Boolean(ctx.economy.consumeUndoTicket("gomoku"));
        if (!allowed) return;
      }

      cancelAiSearch(false);
      pendingAi = false;
      viewIndex = null;

      let steps = 1;
      if (isAiMode && history.length >= 2) {
        // AI 执白：轮到黑棋或白棋刚赢时回退 2 手，确保回到玩家回合
        if (turn === BLACK && winner !== BLACK) steps = 2;
        else if (winner === WHITE) steps = 2;
      }
      for (let i = 0; i < steps; i++) {
        const last = history.pop();
        if (last) {
          board[last.r][last.c] = EMPTY;
          turn = last.color;
        }
      }
      winner = EMPTY;
      winLine = [];
      // 已结算的棋局悔棋后仍只允许复盘，不能重复领取胜利奖励。
      turnElapsedSec = 0;
      placePulse = null;
      startClock();
      refreshForbiddenCache();
      draw();
      updateInfo();
      ctx.log(`gomoku.undo(${steps}) executed.`, "warn");
    },

    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      // 暂停状态下仍应用远端/权威落子，仅不播放音效且延后 AI
      if (
        actionType === "auth_move" &&
        payload &&
        Number.isInteger(payload.r) &&
        Number.isInteger(payload.c) &&
        payload.r >= 0 &&
        payload.r < SIZE &&
        payload.c >= 0 &&
        payload.c < SIZE &&
        (payload.color === BLACK || payload.color === WHITE)
      ) {
        board[payload.r][payload.c] = payload.color;
        history.push({ r: payload.r, c: payload.c, color: payload.color });
        turn = payload.nextTurn;
        const rawWinner = payload.winner;
        if (payload.isDraw || rawWinner === "draw" || rawWinner === DRAW || rawWinner === -1) {
          winner = DRAW;
        } else if (rawWinner === BLACK || rawWinner === WHITE) {
          winner = rawWinner;
        } else {
          winner = rawWinner ? DRAW : EMPTY;
        }
        winLine = Array.isArray(payload.winLine) ? payload.winLine : [];
        turnElapsedSec = 0;
        placePulse = { r: payload.r, c: payload.c, color: payload.color, startedAt: performance.now() };
        if (!paused) playSfx("stonePlace");

        if (winner) {
          cancelAiSearch(false);
          pendingAi = false;
          stopClock();
          const label = winner === BLACK ? "BLACK" : winner === WHITE ? "WHITE" : "DRAW";
          ctx.log(`gomoku.auth(${payload.color === BLACK ? "BLACK" : "WHITE"}, ${coordName(payload.r, payload.c)})`, "info");
          ctx.log(`gomoku.result -> ${label} (服务端裁决)`, "ok");
          if (!paused) {
            if (winner === BLACK || winner === WHITE) {
              playSfx(winner === myColor ? "win" : "lose");
            }
          }
          reportGameOutcome(winner);
        } else {
          ctx.log(`gomoku.auth(${payload.color === BLACK ? "BLACK" : "WHITE"}, ${coordName(payload.r, payload.c)})`, "info");
        }
        refreshForbiddenCache();
        draw();
        updateInfo();
        scheduleFrame();
        return;
      }

      if (
        (!actionType || actionType === "move") &&
        payload &&
        Number.isInteger(payload.r) &&
        Number.isInteger(payload.c) &&
        payload.r >= 0 &&
        payload.r < SIZE &&
        payload.c >= 0 &&
        payload.c < SIZE
      ) {
        applyMove(payload.r, payload.c, true);
      }
    },

    onThemeChange(theme) {
      if (destroyed) return;
      activeTheme = theme || document.body.dataset.theme || "vscode";
      draw();
      updateInfo();
    },

    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        stopClock();
        stopAnimation();
        if (aiThinking) {
          // 立即终止进行中的 Worker 搜索，恢复后再重算
          cancelAiSearch(true);
          pendingAi = true;
        } else if (aiDelayTimer) {
          clearTimeout(aiDelayTimer);
          aiDelayTimer = null;
          pendingAi = true;
        }
        canvas.classList.add("is-disabled");
      } else {
        if (!winner) startClock();
        if (!winner && isAiMode && turn === WHITE && !isReviewing() && pendingAi) {
          triggerAiMove();
        } else {
          pendingAi = false;
        }
        draw();
        updateInfo();
        scheduleFrame();
      }
    },

    destroy() {
      destroyed = true;
      stopClock();
      stopAnimation();
      cancelAiSearch(true);
      pendingAi = false;
      if (overlayTimer) {
        clearTimeout(overlayTimer);
        overlayTimer = null;
      }
      window.removeEventListener("resize", onWindowResize);
    },
  };
};
