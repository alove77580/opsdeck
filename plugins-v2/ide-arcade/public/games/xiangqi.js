window.Games = window.Games || {};

window.Games.createXiangqi = function (ctx) {
  "use strict";

  const ROWS = 10;
  const COLS = 9;
  const CELL = 50;
  const PAD_X = 44;
  const PAD_Y = 46;
  const W = PAD_X * 2 + CELL * (COLS - 1);
  const H = PAD_Y * 2 + CELL * (ROWS - 1);
  const PIECE_R = 21;

  const STYLE_STORAGE_KEY = "ide_xiangqi_style_v1";
  const DIFF_STORAGE_KEY = "ide_xiangqi_diff_v1";
  const WORKER_URL = "./games/workers/xiangqi-ai.js";
  const WOOD_TEXTURE_URL = "./assets/gomoku/board_wood_light.jpg";

  const LABELS = {
    R_K: "帅", R_A: "仕", R_E: "相", R_H: "马", R_R: "车", R_C: "炮", R_P: "兵",
    B_K: "将", B_A: "士", B_E: "象", B_H: "马", B_C: "炮", B_R: "车", B_P: "卒",
  };
  const PIECE_ORDER = { R: 1, C: 2, H: 3, E: 4, A: 5, P: 6, K: 9 };
  const VALUES = { K: 10000, R: 900, C: 470, H: 420, E: 210, A: 210, P: 100 };
  const RED_NUMS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const BLACK_NUMS = ["", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  const PIECE_TYPES = ["k", "a", "e", "h", "r", "c", "p"];
  const DIFF_LABELS = { 1: "入门", 2: "休闲", 3: "进阶", 4: "大师" };

  const SANDBOX_PRESETS = {
    doubleRook: {
      name: "双车错杀",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [2, 3, "B", "A"], [2, 0, "B", "E"], [6, 6, "B", "P"],
        [9, 5, "R", "K"], [1, 0, "R", "R"], [2, 8, "R", "R"],
      ],
    },
    horseCannon: {
      name: "马后炮杀局",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [2, 0, "B", "E"], [2, 8, "B", "E"], [0, 0, "B", "R"],
        [9, 5, "R", "K"], [4, 5, "R", "H"], [6, 4, "R", "C"],
      ],
    },
    woCaoHorse: {
      name: "卧槽马绝杀",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [0, 5, "B", "A"], [2, 0, "B", "E"], [0, 8, "B", "R"],
        [9, 4, "R", "K"], [3, 1, "R", "H"], [3, 3, "R", "R"], [1, 8, "R", "R"], [7, 4, "R", "C"],
      ],
    },
    diaoYuHorse: {
      name: "钓鱼马",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [0, 5, "B", "A"], [2, 8, "B", "E"], [0, 8, "B", "R"],
        [9, 5, "R", "K"], [2, 2, "R", "H"], [2, 0, "R", "R"],
      ],
    },
    daDanChuanXin: {
      name: "大胆穿心",
      turn: "R",
      pieces: [
        [0, 4, "B", "K"], [1, 4, "B", "A"], [2, 8, "B", "E"], [0, 8, "B", "R"],
        [9, 4, "R", "K"], [4, 4, "R", "R"], [5, 5, "R", "R"], [1, 3, "R", "P"], [7, 4, "R", "C"],
      ],
    },
  };

  function readStorage(key, fallback) {
    try {
      const v = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
      return v !== null ? v : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, String(value));
    } catch {
      // 受限环境忽略持久化异常
    }
  }

  function initialBoard() {
    const b = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    const back = ["R", "H", "E", "A", "K", "A", "E", "H", "R"];
    for (let c = 0; c < COLS; c++) {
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

  function inBounds(r, c) {
    return r >= 0 && r < ROWS && c >= 0 && c < COLS;
  }

  function cloneBoard(b) {
    return b.map((row) => row.map((cell) => (cell ? { side: cell.side, type: cell.type } : null)));
  }

  function boardToCanonicalKey(b, side) {
    let s = side + ":";
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = b[r][c];
        s += p ? (p.side === "R" ? p.type : p.type.toLowerCase()) : ".";
      }
    }
    return s;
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
          } else if (b[nr][nc]) {
            if (b[nr][nc].side !== p.side) res.push([nr, nc]);
            break;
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
      const dst = b[nr][nc];
      b[nr][nc] = p;
      b[r][c] = null;
      const safe = !isInCheck(b, p.side);
      b[r][c] = p;
      b[nr][nc] = dst;
      return safe;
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

  // 中文纵线记谱（含同列前后消歧）
  function formatChineseNotation(b, fr, fc, tr, tc) {
    const p = b[fr][fc];
    if (!p) return "";
    const isRed = p.side === "R";
    const nums = isRed ? RED_NUMS : BLACK_NUMS;
    const name = LABELS[`${p.side}_${p.type}`];
    const fileOf = (c) => (isRed ? 9 - c : c + 1);

    // 统计同列同兵种
    const sameFileRows = [];
    for (let r = 0; r < ROWS; r++) {
      const cell = b[r][fc];
      if (cell && cell.side === p.side && cell.type === p.type) {
        sameFileRows.push(r);
      }
    }

    let head = "";
    if (sameFileRows.length >= 2) {
      // 红方 row 小为前，黑方 row 大为前
      sameFileRows.sort((a, bRow) => (isRed ? a - bRow : bRow - a));
      const idx = sameFileRows.indexOf(fr);
      if (sameFileRows.length === 2) {
        head = (idx === 0 ? "前" : "后") + name;
      } else if (sameFileRows.length === 3) {
        const prefix = idx === 0 ? "前" : idx === 1 ? "中" : "后";
        head = prefix + name;
      } else {
        const prefix = idx === 0 ? "前" : idx === sameFileRows.length - 1 ? "后" : nums[idx + 1] || String(idx + 1);
        head = prefix + name;
      }
    } else {
      head = name + nums[fileOf(fc)];
    }

    let action = "";
    let tail = "";
    if (tr === fr) {
      action = "平";
      tail = nums[fileOf(tc)];
    } else {
      const forward = isRed ? tr < fr : tr > fr;
      action = forward ? "进" : "退";
      if (p.type === "H" || p.type === "A" || p.type === "E") {
        tail = nums[fileOf(tc)];
      } else {
        tail = nums[Math.abs(tr - fr)];
      }
    }
    return head + action + tail;
  }

  // 主线程兜底极简 Alpha-Beta（仅当 Worker 与脚本引擎均不可用时使用）
  function fallbackPickAiMove(b, side, diff) {
    const evalBoard = (bd) => {
      let s = 0;
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const p = bd[r][c];
          if (!p) continue;
          let v = VALUES[p.type] || 100;
          if (p.type === "P") {
            const crossed = p.side === "B" ? r >= 5 : r <= 4;
            if (crossed) v += 85;
          }
          v += (4 - Math.abs(c - 4)) * 6;
          s += p.side === side ? v : -v;
        }
      }
      return s;
    };

    const ab = (bd, curSide, depth, alpha, beta) => {
      const ms = allSideMoves(bd, curSide);
      if (ms.length === 0) return curSide === side ? -99999 : 99999;
      if (depth === 0) return evalBoard(bd);
      ms.sort((m1, m2) => {
        const v1 = bd[m1.tr][m1.tc] ? VALUES[bd[m1.tr][m1.tc].type] : 0;
        const v2 = bd[m2.tr][m2.tc] ? VALUES[bd[m2.tr][m2.tc].type] : 0;
        return v2 - v1;
      });
      if (curSide === side) {
        let best = -Infinity;
        for (const m of ms) {
          const cap = bd[m.tr][m.tc];
          bd[m.tr][m.tc] = bd[m.fr][m.fc];
          bd[m.fr][m.fc] = null;
          const val = ab(bd, curSide === "R" ? "B" : "R", depth - 1, alpha, beta);
          bd[m.fr][m.fc] = bd[m.tr][m.tc];
          bd[m.tr][m.tc] = cap;
          if (val > best) best = val;
          if (best > alpha) alpha = best;
          if (beta <= alpha) break;
        }
        return best;
      }
      let best = Infinity;
      for (const m of ms) {
        const cap = bd[m.tr][m.tc];
        bd[m.tr][m.tc] = bd[m.fr][m.fc];
        bd[m.fr][m.fc] = null;
        const val = ab(bd, curSide === "R" ? "B" : "R", depth - 1, alpha, beta);
        bd[m.fr][m.fc] = bd[m.tr][m.tc];
        bd[m.tr][m.tc] = cap;
        if (val < best) best = val;
        if (best < beta) beta = best;
        if (beta <= alpha) break;
      }
      return best;
    };

    const moves = allSideMoves(b, side);
    if (!moves.length) return null;
    const work = cloneBoard(b);
    const d = diff >= 3 ? 2 : 1;
    const opp = side === "R" ? "B" : "R";
    const scored = moves.map((m) => {
      const cap = work[m.tr][m.tc];
      work[m.tr][m.tc] = work[m.fr][m.fc];
      work[m.fr][m.fc] = null;
      const val = ab(work, opp, d - 1, -Infinity, Infinity) + Math.random() * 14;
      work[m.fr][m.fc] = work[m.tr][m.tc];
      work[m.tr][m.tc] = cap;
      return { m, val };
    });
    scored.sort((a, bItem) => bItem.val - a.val);
    return scored[0].m;
  }

  // ==================== 角色与状态 ====================
  const myRole = ctx.myRole || ctx.role;
  const isSpectator = Boolean(
    typeof ctx.isSpectator === "function" ? ctx.isSpectator() : myRole === "spectator"
  );
  const isHost = !isSpectator && (myRole === "host" || (!myRole && ctx.seat === 0));
  const mySide = ctx.mode === "online" ? (isHost ? "R" : "B") : "R";

  let board = initialBoard();
  let turn = "R";
  let selected = null;
  let legalMoves = [];
  let lastMove = null;
  let winner = null; // null | "R" | "B" | "DRAW"
  let endReason = "";
  let reported = false;
  let freeUndosUsed = 0;
  let flipped = ctx.mode === "online" && mySide === "B";
  let currentTheme = (typeof ctx.getTheme === "function" && ctx.getTheme()) ||
    (typeof document !== "undefined" && document.body?.dataset?.theme) || "vscode";

  const savedStyle = readStorage(STYLE_STORAGE_KEY, "wood");
  let pieceStyle = savedStyle === "flat" ? "flat" : "wood";
  const savedDiff = Number(readStorage(DIFF_STORAGE_KEY, "3"));
  let aiDifficulty = savedDiff >= 1 && savedDiff <= 4 ? savedDiff : 3;

  let paused = false;
  let destroyed = false;
  let sandboxMode = false;
  let brushPiece = { side: "R", type: "R" };

  // 历史记录 & 只读回看
  let initialSnapshot = makeSnapshot(board, turn, null, [], []);
  let history = [];
  let viewIndex = null; // null=实时；0=开局；1..history.length=对应步后局面
  let positionCounts = new Map();
  let checkStreak = { R: 0, B: 0 };
  let capturedRed = []; // 黑方被吃子（红方战果）
  let capturedBlack = []; // 红方被吃子（黑方战果）
  let repetitionWarnedKey = "";

  // 计时器（当前回合用时）
  let turnElapsedSec = 0;
  let timerHandle = null;

  // 动画状态（将军脉动 + 提子飞跃过渡 + 落子波纹 + 浮动提示）
  let pulseRaf = null;
  let bannerTimer = null;
  let pendingAudioTimers = [];
  let moveAnim = null;
  let landRipple = null;

  function animNow() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  }

  function isReducedMotion() {
    try {
      return typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }

  // 基于 cubic-bezier(x1, y1, x2, y2) 的精确缓动求值
  function evalCubicBezier(t, p1x, p1y, p2x, p2y) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const cx = 3 * p1x;
    const bx = 3 * (p2x - p1x) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * p1y;
    const by = 3 * (p2y - p1y) - cy;
    const ay = 1 - cy - by;
    let u = t;
    for (let i = 0; i < 6; i++) {
      const x = ((ax * u + bx) * u + cx) * u - t;
      const dx = (3 * ax * u + 2 * bx) * u + cx;
      if (Math.abs(x) < 1e-5 || Math.abs(dx) < 1e-6) break;
      u = Math.max(0, Math.min(1, u - x / dx));
    }
    return ((ay * u + by) * u + cy) * u;
  }

  const easeOutStrong = (t) => evalCubicBezier(t, 0.23, 1, 0.32, 1);
  const easeInOutStrong = (t) => evalCubicBezier(t, 0.77, 0, 0.175, 1);

  function calcMoveDuration(fr, fc, tr, tc, pieceType) {
    const dist = Math.hypot(tr - fr, tc - fc);
    const jumpBonus = pieceType === "H" || pieceType === "C" || pieceType === "E" ? 18 : 0;
    return Math.round(Math.min(400, Math.max(290, 255 + dist * 20 + jumpBonus)));
  }

  function getRemainingMoveAnimMs() {
    if (!moveAnim) return 0;
    return Math.max(0, moveAnim.duration - (animNow() - moveAnim.startTime));
  }

  function fireLandingFeedback(anim, allowBanner) {
    if (!anim || anim.feedbackFired) return;
    anim.feedbackFired = true;
    if (destroyed) return;
    if (allowBanner && anim.banner) {
      showBanner(anim.banner.text, anim.banner.tone, anim.banner.durationMs);
    }
    if (isAudioBlocked()) return;
    if (anim.stopBgm) {
      stopBgm(350);
    }
    if (anim.sfx) {
      playSfx(anim.sfx);
    }
    if (anim.voiceItems && anim.voiceItems.length > 0) {
      playVoiceChain(anim.voiceItems);
    }
    if (anim.endSfx) {
      const delayMs = Math.max(0, Number(anim.sfxDelayMs) || 0);
      if (delayMs > 0) {
        scheduleAudioTimer(() => {
          if (!isCtxSilent()) playSfx(anim.endSfx);
        }, delayMs);
      } else if (!isCtxSilent()) {
        playSfx(anim.endSfx);
      }
    }
  }

  function finishMoveAnim(triggerFeedback = false) {
    if (!moveAnim) return;
    const anim = moveAnim;
    moveAnim = null;
    if (triggerFeedback) {
      fireLandingFeedback(anim, !paused && !sandboxMode && viewIndex === null);
    }
  }

  function clearMoveEffects() {
    moveAnim = null;
    landRipple = null;
  }

  function startMoveAnim(opts) {
    finishMoveAnim(true);
    const dist = Math.hypot(opts.tr - opts.fr, opts.tc - opts.fc);
    const jumpBonus = opts.piece.type === "H" || opts.piece.type === "C" || opts.piece.type === "E" ? 3 : 0;
    moveAnim = {
      fr: opts.fr,
      fc: opts.fc,
      tr: opts.tr,
      tc: opts.tc,
      piece: { side: opts.piece.side, type: opts.piece.type },
      captured: opts.captured ? { side: opts.captured.side, type: opts.captured.type } : null,
      startTime: animNow(),
      duration: calcMoveDuration(opts.fr, opts.fc, opts.tr, opts.tc, opts.piece.type),
      startLift: opts.fromSelected ? 2.5 : 0,
      peakLift: Math.min(28, 17 + dist * 1.4 + jumpBonus),
      sfx: opts.sfx || null,
      banner: opts.banner || null,
      voiceItems: opts.voiceItems || null,
      endSfx: opts.endSfx || null,
      sfxDelayMs: Number(opts.sfxDelayMs) || 0,
      stopBgm: Boolean(opts.stopBgm),
      feedbackFired: false,
    };
    landRipple = null;
  }

  function sampleMoveAnim(now) {
    if (!moveAnim) return null;
    const p = Math.min(1, Math.max(0, (now - moveAnim.startTime) / moveAnim.duration));
    // 三段式：先原地提起 (0~0.14)，再带弧度飞越 (0.14~0.84)，最后稳稳落下 (0.72~1.00)
    let moveT = 0;
    if (p <= 0.14) moveT = 0;
    else if (p >= 0.84) moveT = 1;
    else moveT = easeInOutStrong((p - 0.14) / 0.70);

    let liftPx = 0;
    if (p <= 0.22) {
      const u = p / 0.22;
      liftPx = moveAnim.startLift + (moveAnim.peakLift - moveAnim.startLift) * easeOutStrong(u);
    } else if (p <= 0.72) {
      const u = (p - 0.22) / 0.50;
      liftPx = moveAnim.peakLift + 3 * Math.sin(u * Math.PI);
    } else {
      const u = (p - 0.72) / 0.28;
      liftPx = moveAnim.peakLift * (1 - easeInOutStrong(u));
    }

    const scale = 1 + Math.max(0, liftPx / 26) * 0.14;
    const ringAlpha = p < 0.85 ? Math.min(1, liftPx / Math.max(1, moveAnim.peakLift)) : (1 - p) / 0.15;

    let capturedAlpha = 1;
    let capturedScale = 1;
    if (moveAnim.captured && p > 0.72) {
      const cu = Math.min(1, (p - 0.72) / 0.22);
      const ce = easeOutStrong(cu);
      capturedAlpha = 1 - ce;
      capturedScale = 1 - 0.14 * ce;
    }

    return {
      p,
      moveT,
      liftPx,
      scale,
      ringAlpha: Math.max(0, Math.min(1, ringAlpha)),
      capturedAlpha,
      capturedScale,
    };
  }

  // AI Worker 管理
  let aiWorker = null;
  let workerUnavailable = false;
  let scriptEngineLoading = false;
  let aiThinking = false;
  let aiDelayTimer = null;
  let searchId = 0;
  let pendingAiCommit = null;

  function makeSnapshot(b, t, lm, capR, capB) {
    return {
      board: cloneBoard(b),
      turn: t,
      lastMove: lm ? { ...lm } : null,
      boardKey: boardToCanonicalKey(b, t),
      capturedRed: [...capR],
      capturedBlack: [...capB],
    };
  }

  function resetPositionTracking() {
    clearPendingAudioTimers();
    positionCounts = new Map();
    const k = boardToCanonicalKey(board, turn);
    positionCounts.set(k, 1);
    checkStreak = { R: 0, B: 0 };
    capturedRed = [];
    capturedBlack = [];
    repetitionWarnedKey = "";
    initialSnapshot = makeSnapshot(board, turn, lastMove, [], []);
    history = [];
    viewIndex = null;
    freeUndosUsed = 0;
  }

  resetPositionTracking();

  // ==================== 音效与联机封装 ====================
  function isAudioBlocked() {
    return destroyed || paused || sandboxMode || viewIndex !== null;
  }

  function isCtxSilent() {
    try {
      const muted = typeof ctx.isMuted === "function" ? ctx.isMuted() : Boolean(ctx.isMuted);
      const stealth = typeof ctx.isStealth === "function" ? ctx.isStealth() : Boolean(ctx.isStealth);
      return Boolean(muted || stealth);
    } catch {
      return false;
    }
  }

  function scheduleAudioTimer(fn, delayMs) {
    const id = setTimeout(() => {
      pendingAudioTimers = pendingAudioTimers.filter((t) => t !== id);
      if (isAudioBlocked()) return;
      fn();
    }, delayMs);
    pendingAudioTimers.push(id);
    return id;
  }

  function clearPendingAudioTimers() {
    while (pendingAudioTimers.length > 0) {
      clearTimeout(pendingAudioTimers.pop());
    }
  }

  function playSfx(name) {
    try {
      window.GameSfx?.play(name, { isMuted: ctx.isMuted, isStealth: ctx.isStealth });
    } catch {
      // 忽略音效失败
    }
  }

  function playVoiceChain(items) {
    if (!items || items.length === 0 || isAudioBlocked()) return;
    try {
      window.GameAudio?.playVoiceChain?.(items, {
        channel: "voice",
        isMuted: ctx.isMuted,
        isStealth: ctx.isStealth,
      });
    } catch {
      // 忽略语音失败
    }
  }

  function stopBgm(fadeMs = 350) {
    try {
      window.GameAudio?.stopBgm?.({ fadeMs });
    } catch {
      // 忽略背景音乐停止失败
    }
  }

  function canPlayVoiceEvent(eventId) {
    try {
      const audio = window.GameAudio;
      if (!audio || typeof audio.hasEvent !== "function") return false;
      const prefs = typeof audio.getPrefs === "function" ? audio.getPrefs() : null;
      if (prefs && prefs.voiceEnabled === false) return false;
      return Boolean(audio.hasEvent(eventId));
    } catch {
      return false;
    }
  }

  function getXqComboMode() {
    try {
      return window.GameAudio?.getPrefs?.()?.xqComboMode === "check_only" ? "check_only" : "chain";
    } catch {
      return "chain";
    }
  }

  function safeSendAction(payload, actionType) {
    if (isSpectator || paused || destroyed || typeof ctx.sendAction !== "function") return;
    ctx.sendAction(payload, actionType);
  }

  function reportGameFinish(outcome, moveCount) {
    if (isSpectator || reported || destroyed) return;
    if (ctx.mode !== "ai" && ctx.mode !== "online") return;
    reported = true;
    try {
      ctx.reportResult?.(outcome, moveCount);
    } catch {
      // 忽略回调异常
    }
  }

  function isLightTheme(t) {
    return t === "design" || t === "jsdesign";
  }

  function toDisplay(r, c) {
    return flipped ? [ROWS - 1 - r, COLS - 1 - c] : [r, c];
  }

  function fromDisplay(dr, dc) {
    return flipped ? [ROWS - 1 - dr, COLS - 1 - dc] : [dr, dc];
  }

  // ==================== 贴图与矢量资源预加载 ====================
  const spriteCache = { wood: {}, flat: {} };
  let woodTextureImg = null;
  let woodTextureReady = false;
  const boardBgCache = new Map();

  function preloadAssets() {
    if (typeof Image !== "function") return;
    for (const st of ["wood", "flat"]) {
      for (const side of ["r", "b"]) {
        for (const tp of PIECE_TYPES) {
          const key = `${side}_${tp}`;
          const img = new Image();
          const entry = { img, status: "loading" };
          spriteCache[st][key] = entry;
          img.onload = () => {
            entry.status = "ok";
            if (!destroyed && pieceStyle === st) draw();
          };
          img.onerror = () => {
            entry.status = "err";
          };
          img.src = `./assets/xiangqi/${st}/${key}.svg`;
        }
      }
    }

    const bgImg = new Image();
    woodTextureImg = bgImg;
    bgImg.onload = () => {
      woodTextureReady = true;
      boardBgCache.clear();
      if (!destroyed) draw();
    };
    bgImg.onerror = () => {
      woodTextureReady = false;
    };
    bgImg.src = WOOD_TEXTURE_URL;
  }

  preloadAssets();

  // ==================== DOM 结构 ====================
  const wrap = document.createElement("div");
  wrap.className = "board-layout xq-root";

  const boardWrap = document.createElement("div");
  boardWrap.className = "xq-board-wrap";

  const canvasFrame = document.createElement("div");
  canvasFrame.className = "xq-canvas-frame";

  const canvas = document.createElement("canvas");
  canvas.className = "board-canvas xq-canvas";
  const g = canvas.getContext("2d");

  const bannerEl = document.createElement("div");
  bannerEl.className = "xq-banner";

  const previewBar = document.createElement("div");
  previewBar.className = "xq-preview-bar hidden";
  const previewText = document.createElement("span");
  const previewBackBtn = document.createElement("button");
  previewBackBtn.type = "button";
  previewBackBtn.className = "xq-preview-back";
  previewBackBtn.textContent = "回到当前";
  previewBar.appendChild(previewText);
  previewBar.appendChild(previewBackBtn);

  canvasFrame.appendChild(canvas);
  canvasFrame.appendChild(bannerEl);
  canvasFrame.appendChild(previewBar);
  boardWrap.appendChild(canvasFrame);

  const infoBox = document.createElement("div");
  infoBox.className = "side-info-box xq-side-panel";

  wrap.appendChild(boardWrap);
  wrap.appendChild(infoBox);
  ctx.container.appendChild(wrap);

  // 高清 DPI 初始化
  let currentDpr = 1;
  function syncCanvasResolution() {
    const dpr = Math.min(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      currentDpr = dpr;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.aspectRatio = `${W} / ${H}`;
    } else {
      currentDpr = dpr;
    }
  }
  syncCanvasResolution();

  // ==================== 右侧面板固定节点构建 ====================
  const panelHeader = document.createElement("div");
  panelHeader.className = "xq-header-row";
  const panelTitle = document.createElement("div");
  panelTitle.className = "side-info-title";
  panelTitle.textContent = "// xiangqi.ts";
  const timerEl = document.createElement("span");
  timerEl.className = "xq-timer-pill";
  timerEl.textContent = "00:00";
  panelHeader.appendChild(panelTitle);
  panelHeader.appendChild(timerEl);

  const normalBody = document.createElement("div");
  normalBody.style.cssText = "display:flex;flex-direction:column;gap:8px;flex:1 1 auto;min-height:0;";

  const statusCard = document.createElement("div");
  statusCard.className = "xq-status-card";
  const turnInd = document.createElement("div");
  turnInd.className = "xq-turn-indicator";
  const turnDot = document.createElement("span");
  turnDot.className = "xq-turn-dot side-R";
  const turnText = document.createElement("span");
  turnInd.appendChild(turnDot);
  turnInd.appendChild(turnText);
  const statusBadge = document.createElement("span");
  statusBadge.className = "xq-badge";
  statusCard.appendChild(turnInd);
  statusCard.appendChild(statusBadge);

  const diffRow = document.createElement("div");
  diffRow.className = "xq-diff-row";
  const diffLabel = document.createElement("div");
  diffLabel.className = "xq-section-label";
  diffLabel.innerHTML = "<span>AI 棋力</span><span>Worker 引擎</span>";
  const diffSeg = document.createElement("div");
  diffSeg.className = "xq-seg";
  const diffButtons = {};
  for (const d of [1, 2, 3, 4]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "xq-seg-btn";
    btn.textContent = DIFF_LABELS[d];
    btn.dataset.diff = String(d);
    btn.addEventListener("click", () => {
      if (paused || destroyed) return;
      aiDifficulty = d;
      writeStorage(DIFF_STORAGE_KEY, d);
      syncControls();
      ctx.log(`xiangqi.ai -> 切换难度为【${DIFF_LABELS[d]}】`, "info");
    });
    diffButtons[d] = btn;
    diffSeg.appendChild(btn);
  }
  diffRow.appendChild(diffLabel);
  diffRow.appendChild(diffSeg);
  if (ctx.mode !== "ai") diffRow.style.display = "none";

  const toolbar = document.createElement("div");
  toolbar.className = "xq-toolbar";
  const btnFlip = document.createElement("button");
  btnFlip.type = "button";
  btnFlip.className = "xq-tool-btn";
  btnFlip.textContent = "翻转棋盘";
  btnFlip.addEventListener("click", () => {
    if (paused || destroyed) return;
    flipped = !flipped;
    draw();
  });

  const btnStyle = document.createElement("button");
  btnStyle.type = "button";
  btnStyle.className = "xq-tool-btn";
  btnStyle.addEventListener("click", () => {
    if (paused || destroyed) return;
    pieceStyle = pieceStyle === "wood" ? "flat" : "wood";
    writeStorage(STYLE_STORAGE_KEY, pieceStyle);
    syncControls();
    draw();
  });

  const btnCopy = document.createElement("button");
  btnCopy.type = "button";
  btnCopy.className = "xq-tool-btn";
  btnCopy.textContent = "复制棋谱";
  btnCopy.addEventListener("click", copyNotation);

  toolbar.appendChild(btnFlip);
  toolbar.appendChild(btnStyle);
  toolbar.appendChild(btnCopy);

  const capturedBox = document.createElement("div");
  capturedBox.className = "xq-captured-box";
  const capRedRow = document.createElement("div");
  capRedRow.className = "xq-cap-row";
  capRedRow.innerHTML = `<span class="xq-cap-label">红吃子</span><div class="xq-cap-list" data-cap="R"></div>`;
  const capBlackRow = document.createElement("div");
  capBlackRow.className = "xq-cap-row";
  capBlackRow.innerHTML = `<span class="xq-cap-label">黑吃子</span><div class="xq-cap-list" data-cap="B"></div>`;
  capturedBox.appendChild(capRedRow);
  capturedBox.appendChild(capBlackRow);
  const capRedList = capRedRow.querySelector("[data-cap='R']");
  const capBlackList = capBlackRow.querySelector("[data-cap='B']");

  const historyWrap = document.createElement("div");
  historyWrap.className = "xq-history-wrap";
  const historyHead = document.createElement("div");
  historyHead.className = "xq-history-head";
  const historyCountEl = document.createElement("span");
  historyCountEl.textContent = "着法记录 (0)";
  const historyStartBtn = document.createElement("button");
  historyStartBtn.type = "button";
  historyStartBtn.className = "xq-history-start-btn";
  historyStartBtn.textContent = "回看开局";
  historyStartBtn.addEventListener("click", () => {
    if (paused || destroyed) return;
    if (history.length === 0) return;
    setViewIndex(0);
  });
  historyHead.appendChild(historyCountEl);
  historyHead.appendChild(historyStartBtn);

  const historyList = document.createElement("div");
  historyList.className = "xq-history-list";
  historyList.addEventListener("click", (e) => {
    if (paused || destroyed) return;
    const cell = e.target && e.target.closest ? e.target.closest("[data-ply]") : null;
    if (!cell) return;
    const ply = Number(cell.dataset.ply);
    if (!Number.isInteger(ply)) return;
    if (ply >= history.length) setViewIndex(null);
    else setViewIndex(ply);
  });

  historyWrap.appendChild(historyHead);
  historyWrap.appendChild(historyList);

  const hintFoot = document.createElement("div");
  hintFoot.className = "xq-hint-foot";
  hintFoot.textContent = ctx.mode === "online"
    ? "联机默认己方在下；点击棋谱可只读回看局面。"
    : "点击棋谱可回看历史；「沙盘摆子」可载入经典残局。";

  normalBody.appendChild(statusCard);
  normalBody.appendChild(diffRow);
  normalBody.appendChild(toolbar);
  normalBody.appendChild(capturedBox);
  normalBody.appendChild(historyWrap);
  normalBody.appendChild(hintFoot);

  const sandboxBody = document.createElement("div");
  sandboxBody.className = "xq-sandbox-body";
  sandboxBody.style.display = "none";

  infoBox.appendChild(panelHeader);
  infoBox.appendChild(normalBody);
  infoBox.appendChild(sandboxBody);

  previewBackBtn.addEventListener("click", () => {
    if (paused || destroyed) return;
    setViewIndex(null);
  });

  function formatTimer(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function startTimer() {
    if (timerHandle || destroyed) return;
    timerHandle = setInterval(() => {
      if (paused || destroyed || winner || sandboxMode) return;
      turnElapsedSec++;
      timerEl.textContent = formatTimer(turnElapsedSec);
    }, 1000);
  }

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function resetTurnTimer() {
    turnElapsedSec = 0;
    timerEl.textContent = "00:00";
  }

  function showBanner(text, tone, durationMs = 1500) {
    if (bannerTimer) {
      clearTimeout(bannerTimer);
      bannerTimer = null;
    }
    bannerEl.textContent = text;
    bannerEl.className = `xq-banner tone-${tone} show`;
    if (durationMs > 0) {
      bannerTimer = setTimeout(() => {
        bannerTimer = null;
        bannerEl.classList.remove("show");
      }, durationMs);
    }
  }

  function hideBanner() {
    if (bannerTimer) {
      clearTimeout(bannerTimer);
      bannerTimer = null;
    }
    bannerEl.classList.remove("show");
  }

  function copyNotation() {
    if (paused || destroyed) return;
    if (history.length === 0) {
      ctx.log("暂无着法记录可复制。", "warn");
      return;
    }
    const lines = [];
    for (let i = 0; i < history.length; i += 2) {
      const roundNo = Math.floor(i / 2) + 1;
      const rStr = history[i]?.notation || "";
      const bStr = history[i + 1]?.notation || "";
      lines.push(bStr ? `${roundNo}. ${rStr} ${bStr}` : `${roundNo}. ${rStr}`);
    }
    const text = lines.join("\n");
    const done = () => {
      btnCopy.textContent = "已复制";
      ctx.log(`已复制棋谱（共 ${history.length} 手）。`, "ok");
      setTimeout(() => {
        if (!destroyed) btnCopy.textContent = "复制棋谱";
      }, 1200);
    };
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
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
      cb();
    } catch {
      ctx.log("复制失败，请手动查看着法列表。", "warn");
    }
  }

  function setViewIndex(idx) {
    finishMoveAnim(true);
    landRipple = null;
    if (idx === null || idx >= history.length) {
      viewIndex = null;
      previewBar.classList.add("hidden");
    } else {
      viewIndex = Math.max(0, idx);
      previewText.textContent = `回看中 ${viewIndex}/${history.length}（只读）`;
      previewBar.classList.remove("hidden");
    }
    selected = null;
    legalMoves = [];
    syncHistoryUI();
    syncCapturedUI();
    draw();
    syncPulseLoop();
  }

  function getDisplayedState() {
    if (viewIndex === null) {
      return {
        board,
        turn,
        lastMove,
        capturedRed,
        capturedBlack,
        isPreview: false,
      };
    }
    if (viewIndex === 0) {
      return {
        board: initialSnapshot.board,
        turn: initialSnapshot.turn,
        lastMove: initialSnapshot.lastMove,
        capturedRed: initialSnapshot.capturedRed,
        capturedBlack: initialSnapshot.capturedBlack,
        isPreview: true,
      };
    }
    const item = history[viewIndex - 1];
    return {
      board: item.boardAfter,
      turn: item.turnAfter,
      lastMove: item.lastMove,
      capturedRed: item.capturedRed,
      capturedBlack: item.capturedBlack,
      isPreview: true,
    };
  }

  // ==================== AI Worker 管理 ====================
  function terminateWorker() {
    searchId++;
    if (aiDelayTimer) {
      clearTimeout(aiDelayTimer);
      aiDelayTimer = null;
    }
    pendingAiCommit = null;
    if (aiWorker) {
      try { aiWorker.terminate(); } catch { /* ignore */ }
      aiWorker = null;
    }
    aiThinking = false;
  }

  function ensureWorker() {
    if (workerUnavailable || destroyed || paused) return null;
    if (aiWorker) return aiWorker;
    if (typeof Worker !== "function") {
      workerUnavailable = true;
      return null;
    }
    try {
      const w = new Worker(WORKER_URL);
      aiWorker = w;
      w.onerror = () => {
        workerUnavailable = true;
        try { w.terminate(); } catch { /* ignore */ }
        if (aiWorker === w) aiWorker = null;
        if (aiThinking && !paused && !destroyed && !winner && !sandboxMode && ctx.mode === "ai" && turn === "B") {
          runMainThreadAi(searchId);
        }
      };
      return w;
    } catch {
      workerUnavailable = true;
      return null;
    }
  }

  function loadEngineScriptIfNeeded() {
    if (typeof window === "undefined") return;
    if (window.XiangqiEngine || scriptEngineLoading || typeof document === "undefined") return;
    scriptEngineLoading = true;
    try {
      const s = document.createElement("script");
      s.src = WORKER_URL;
      s.async = true;
      s.onerror = () => { scriptEngineLoading = false; };
      document.head.appendChild(s);
    } catch {
      scriptEngineLoading = false;
    }
  }

  function scheduleAiCommit(mySearchId, move, delayMs, metaText) {
    if (mySearchId !== searchId || destroyed) return;
    pendingAiCommit = { move, metaText };
    if (aiDelayTimer) clearTimeout(aiDelayTimer);
    aiDelayTimer = setTimeout(() => {
      aiDelayTimer = null;
      if (mySearchId !== searchId || paused || destroyed || winner || sandboxMode) return;
      const task = pendingAiCommit;
      pendingAiCommit = null;
      aiThinking = false;
      updateInfo();
      if (task && task.move && board[task.move.fr]?.[task.move.fc]?.side === turn) {
        if (task.metaText) ctx.log(task.metaText, "info");
        executeMove(task.move.fr, task.move.fc, task.move.tr, task.move.tc, true);
      }
    }, Math.max(0, delayMs, getRemainingMoveAnimMs() + 140));
  }

  function buildRecentZobristPairs() {
    const eng = typeof globalThis !== "undefined" ? globalThis.XiangqiEngine : null;
    if (!eng || typeof eng.computeZobrist2D !== "function") return [];
    const pairs = [];
    const start = Math.max(0, history.length - 20);
    if (start === 0) pairs.push(eng.computeZobrist2D(initialSnapshot.board, initialSnapshot.turn));
    for (let i = start; i < history.length; i++) {
      pairs.push(eng.computeZobrist2D(history[i].boardAfter, history[i].turnAfter));
    }
    return pairs;
  }

  function runMainThreadAi(mySearchId) {
    if (mySearchId !== searchId || paused || destroyed || winner || sandboxMode) return;
    loadEngineScriptIfNeeded();
    aiDelayTimer = setTimeout(() => {
      aiDelayTimer = null;
      if (mySearchId !== searchId || paused || destroyed || winner || sandboxMode) return;
      const eng = typeof globalThis !== "undefined" ? globalThis.XiangqiEngine : null;
      let move = null;
      let meta = "";
      if (eng && typeof eng.pickBestMove === "function") {
        const res = eng.pickBestMove(board, turn, {
          difficulty: aiDifficulty,
          timeLimitMs: aiDifficulty === 4 ? 900 : undefined,
          recentKeys: buildRecentZobristPairs(),
        });
        move = res?.move || null;
        if (move) {
          meta = `xiangqi.ai[降级:${DIFF_LABELS[aiDifficulty]}] depth=${res.depth} ${res.elapsedMs}ms${res.book ? " (开局库)" : ""}`;
        }
      } else {
        move = fallbackPickAiMove(board, turn, aiDifficulty);
        if (move) meta = `xiangqi.ai[内置:${DIFF_LABELS[aiDifficulty]}]`;
      }
      if (!move) {
        aiThinking = false;
        updateInfo();
        return;
      }
      aiThinking = false;
      updateInfo();
      if (meta) ctx.log(meta, "info");
      executeMove(move.fr, move.fc, move.tr, move.tc, true);
    }, Math.max(120, getRemainingMoveAnimMs() + 140));
  }

  function triggerAiTurn() {
    if (paused || destroyed || winner || sandboxMode || ctx.mode !== "ai" || turn !== "B") return;
    terminateWorker();
    const mySearchId = ++searchId;
    aiThinking = true;
    const startedAt = Date.now();
    updateInfo();

    const w = ensureWorker();
    if (!w) {
      runMainThreadAi(mySearchId);
      return;
    }

    w.onmessage = (e) => {
      const msg = e.data;
      if (!msg || msg.id !== mySearchId || mySearchId !== searchId || paused || destroyed) return;
      if (msg.type === "error" || !msg.move) {
        aiThinking = false;
        updateInfo();
        runMainThreadAi(mySearchId);
        return;
      }
      const elapsed = Date.now() - startedAt;
      const waitMs = Math.max(0, 220 - elapsed, getRemainingMoveAnimMs() + 140);
      const info = `xiangqi.ai[${DIFF_LABELS[aiDifficulty]}] depth=${msg.depth} nodes=${msg.nodes} ${msg.elapsedMs}ms${msg.book ? " (开局库)" : ""}`;
      scheduleAiCommit(mySearchId, msg.move, waitMs, info);
    };

    try {
      w.postMessage({
        id: mySearchId,
        type: "search",
        board: cloneBoard(board),
        turn,
        difficulty: aiDifficulty,
      });
    } catch {
      workerUnavailable = true;
      terminateWorker();
      aiThinking = true;
      updateInfo();
      runMainThreadAi(searchId);
    }
  }

  // ==================== 沙盘逻辑 ====================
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
    endReason = "";
    reported = false;
    selected = null;
    legalMoves = [];
    lastMove = null;
    clearMoveEffects();
    resetPositionTracking();
    resetTurnTimer();
    hideBanner();
    ctx.log(`xiangqi.sandbox -> 载入经典残局【${p.name}】`, "ok");
    draw();
    updateInfo();
  }

  function renderSandboxPanel() {
    const paletteItems = [
      { side: "R", type: "K" }, { side: "R", type: "R" }, { side: "R", type: "H" }, { side: "R", type: "C" },
      { side: "R", type: "A" }, { side: "R", type: "E" }, { side: "R", type: "P" }, null,
      { side: "B", type: "K" }, { side: "B", type: "R" }, { side: "B", type: "H" }, { side: "B", type: "C" },
      { side: "B", type: "A" }, { side: "B", type: "E" }, { side: "B", type: "P" },
    ];
    const palHtml = paletteItems.map((item, idx) => {
      if (!item) {
        const act = brushPiece === null ? " active" : "";
        return `<button type="button" class="xq-pal-btn${act}" data-pidx="erase" title="点击棋盘删除棋子">橡皮</button>`;
      }
      const act = brushPiece && brushPiece.side === item.side && brushPiece.type === item.type ? " active" : "";
      const ch = LABELS[`${item.side}_${item.type}`];
      return `<button type="button" class="xq-pal-btn side-${item.side}${act}" data-pidx="${idx}"><span class="xq-pal-disc">${ch}</span></button>`;
    }).join("");

    const presetHtml = Object.entries(SANDBOX_PRESETS)
      .map(([k, v]) => `<button type="button" class="ide-btn xq-preset-btn" data-preset="${k}">${v.name}</button>`)
      .join("");

    sandboxBody.innerHTML = `
      <div class="xq-sandbox-palette">${palHtml}</div>
      <div class="xq-sb-actions">
        <button type="button" class="ide-btn" id="xq-sb-turn">先手: ${turn === "R" ? "红先" : "黑先"}</button>
        <button type="button" class="ide-btn" id="xq-sb-clear">仅留将帅</button>
        <button type="button" class="ide-btn" id="xq-sb-reset">标准开局</button>
        <button type="button" class="ide-btn ide-btn-primary" id="xq-sb-play">开始对弈</button>
      </div>
      <div class="side-info-title" style="margin-top:2px;">// 经典残局一键载入</div>
      <div class="xq-preset-grid">${presetHtml}</div>
    `;

    sandboxBody.querySelectorAll(".xq-pal-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (paused || destroyed) return;
        const idx = btn.dataset.pidx;
        brushPiece = idx === "erase" ? null : paletteItems[Number(idx)];
        renderSandboxPanel();
      });
    });
    const turnBtn = sandboxBody.querySelector("#xq-sb-turn");
    turnBtn?.addEventListener("click", () => {
      if (paused || destroyed) return;
      turn = turn === "R" ? "B" : "R";
      updateInfo();
    });
    sandboxBody.querySelector("#xq-sb-clear")?.addEventListener("click", () => {
      if (paused || destroyed) return;
      board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
      board[0][4] = { side: "B", type: "K" };
      board[9][4] = { side: "R", type: "K" };
      lastMove = null;
      clearMoveEffects();
      resetPositionTracking();
      draw();
      updateInfo();
    });
    sandboxBody.querySelector("#xq-sb-reset")?.addEventListener("click", () => {
      if (paused || destroyed) return;
      board = initialBoard();
      turn = "R";
      lastMove = null;
      clearMoveEffects();
      resetPositionTracking();
      draw();
      updateInfo();
    });
    sandboxBody.querySelector("#xq-sb-play")?.addEventListener("click", () => toggleSandbox(false));
    sandboxBody.querySelectorAll(".xq-preset-btn").forEach((b) => {
      b.addEventListener("click", () => loadPreset(b.dataset.preset));
    });
  }

  function toggleSandbox(force = null) {
    if (paused || destroyed) return;
    if (ctx.mode === "online") {
      ctx.log("联机对战模式下不可开启沙盘摆子，请切回单机或本地双人。", "warn");
      return;
    }
    terminateWorker();
    const next = force !== null ? force : !sandboxMode;
    if (!next) {
      if (!findKing(board, "R") || !findKing(board, "B")) {
        ctx.log("沙盘校验：红「帅」和黑「将」必须各留一个才能开始对弈！", "warn");
        return;
      }
      if (kingsFacing(board)) {
        ctx.log("沙盘校验：将帅不可直接照面！", "warn");
        return;
      }
      const opp = turn === "R" ? "B" : "R";
      if (isInCheck(board, opp)) {
        ctx.log(`沙盘校验：${opp === "R" ? "红方" : "黑方"}正被将军却轮到对方走棋，请调整棋子或先手！`, "warn");
        return;
      }
      winner = null;
      endReason = "";
      reported = false;
      selected = null;
      legalMoves = [];
      resetPositionTracking();
      resetTurnTimer();
      hideBanner();
    } else {
      clearPendingAudioTimers();
      clearMoveEffects();
      hideBanner();
      setViewIndex(null);
    }
    sandboxMode = next;
    ctx.setExtraButton(sandboxMode ? "▶ 结束摆子并开打" : "🧱 沙盘摆子", () => toggleSandbox());
    draw();
    updateInfo();
    if (!sandboxMode && ctx.mode === "ai" && turn === "B") {
      triggerAiTurn();
    }
  }

  // ==================== 界面同步 ====================
  function syncControls() {
    for (const d of [1, 2, 3, 4]) {
      diffButtons[d].classList.toggle("active", aiDifficulty === d);
    }
    btnStyle.textContent = pieceStyle === "wood" ? "木刻风" : "极简矢量";
  }

  function syncCapturedUI() {
    const view = getDisplayedState();
    const renderList = (el, items, pieceSide) => {
      if (!items.length) {
        el.innerHTML = `<span class="xq-cap-empty">-</span>`;
        return;
      }
      const sorted = [...items].sort((a, b) => (PIECE_ORDER[a] || 9) - (PIECE_ORDER[b] || 9));
      el.innerHTML = sorted
        .map((tp) => `<span class="xq-cap-chip side-${pieceSide}">${LABELS[`${pieceSide}_${tp}`]}</span>`)
        .join("");
    };
    renderList(capRedList, view.capturedRed, "B");
    renderList(capBlackList, view.capturedBlack, "R");
  }

  function syncHistoryUI() {
    historyCountEl.textContent = `着法记录 (${history.length})`;
    if (history.length === 0) {
      historyList.innerHTML = `<div class="xq-history-empty">尚未落子</div>`;
      return;
    }
    const activePly = viewIndex === null ? history.length : viewIndex;
    const rowsHtml = [];
    for (let i = 0; i < history.length; i += 2) {
      const roundNo = Math.floor(i / 2) + 1;
      const rItem = history[i];
      const bItem = history[i + 1];
      const rCls = `xq-hist-cell side-R${rItem.isCheck ? " is-check" : ""}${activePly === i + 1 ? " active" : ""}`;
      const rBtn = `<button type="button" class="${rCls}" data-ply="${i + 1}">${rItem.notation}</button>`;
      let bBtn = `<span></span>`;
      if (bItem) {
        const bCls = `xq-hist-cell side-B${bItem.isCheck ? " is-check" : ""}${activePly === i + 2 ? " active" : ""}`;
        bBtn = `<button type="button" class="${bCls}" data-ply="${i + 2}">${bItem.notation}</button>`;
      }
      rowsHtml.push(`<div class="xq-hist-row"><span class="xq-hist-no">${roundNo}.</span>${rBtn}${bBtn}</div>`);
    }
    historyList.innerHTML = rowsHtml.join("");
    if (viewIndex === null) {
      historyList.scrollTop = historyList.scrollHeight;
    }
  }

  function updateInfo() {
    syncControls();
    if (sandboxMode) {
      panelTitle.textContent = "// xiangqi.sandbox";
      normalBody.style.display = "none";
      sandboxBody.style.display = "flex";
      ctx.setStatus(`🧱 沙盘摆子模式 · 先手：${turn === "R" ? "红先" : "黑先"} · 点棋盘自由放子`);
      renderSandboxPanel();
      syncPulseLoop();
      return;
    }

    panelTitle.textContent = "// xiangqi.ts";
    normalBody.style.display = "flex";
    sandboxBody.style.display = "none";

    const inCheck = !winner && isInCheck(board, turn);
    canvasFrame.classList.toggle("is-check", inCheck && viewIndex === null);

    let statusText = "";
    if (winner === "DRAW") {
      statusText = `和棋${endReason ? "（" + endReason + "）" : ""}`;
      turnDot.className = "xq-turn-dot side-DRAW";
      turnText.textContent = "双方和棋";
      statusBadge.className = "xq-badge is-win";
      statusBadge.textContent = endReason || "和棋";
    } else if (winner) {
      const winLabel = winner === "R" ? "红方" : "黑方";
      statusText = `${winLabel}获胜${endReason ? "（" + endReason + "）" : ""}`;
      turnDot.className = `xq-turn-dot side-${winner}`;
      turnText.textContent = `${winLabel}胜`;
      statusBadge.className = "xq-badge is-win";
      statusBadge.textContent = endReason || "绝杀";
    } else {
      const sideLabel = turn === "R" ? "红方" : "黑方";
      statusText = `${sideLabel}走棋${inCheck ? " [将军!]" : ""}`;
      turnDot.className = `xq-turn-dot side-${turn}`;
      turnText.textContent = aiThinking ? "AI 思考中…" : `${sideLabel}回合`;
      if (aiThinking) {
        statusBadge.className = "xq-badge is-thinking";
        statusBadge.textContent = DIFF_LABELS[aiDifficulty];
      } else if (inCheck) {
        statusBadge.className = "xq-badge is-check";
        statusBadge.textContent = "将军!";
      } else {
        statusBadge.className = "xq-badge";
        statusBadge.textContent = `第 ${Math.floor(history.length / 2) + 1} 回合`;
      }
    }

    const roleHint = isSpectator
      ? "观战中 · 只读视角"
      : ctx.mode === "online"
      ? `你执${mySide === "R" ? "红" : "黑"}`
      : ctx.mode === "ai"
      ? `你执红 · AI(${DIFF_LABELS[aiDifficulty]})执黑`
      : "本地双人";
    ctx.setStatus(`${statusText} · ${roleHint}`);

    syncCapturedUI();
    syncHistoryUI();
    syncPulseLoop();
  }

  // ==================== 高精度 Canvas 渲染 ====================
  function buildBoardSurface(themeKey) {
    if (boardBgCache.has(themeKey)) return boardBgCache.get(themeKey);
    if (typeof document === "undefined") return null;
    const off = document.createElement("canvas");
    off.width = Math.round(W * 2);
    off.height = Math.round(H * 2);
    const og = off.getContext("2d");
    if (!og) return null;
    og.scale(2, 2);

    const light = isLightTheme(themeKey);

    // 外框底色（斜面木框）
    const frameGrad = og.createLinearGradient(0, 0, W, H);
    if (light) {
      frameGrad.addColorStop(0, "#b88752");
      frameGrad.addColorStop(0.5, "#8f6132");
      frameGrad.addColorStop(1, "#6b431f");
    } else if (themeKey === "idea") {
      frameGrad.addColorStop(0, "#3b352d");
      frameGrad.addColorStop(0.5, "#2b2722");
      frameGrad.addColorStop(1, "#1e1b18");
    } else {
      frameGrad.addColorStop(0, "#362f28");
      frameGrad.addColorStop(0.5, "#27221d");
      frameGrad.addColorStop(1, "#1c1915");
    }
    og.fillStyle = frameGrad;
    og.fillRect(0, 0, W, H);

    // 内盘木纹区域
    const padFrame = 10;
    const innerX = padFrame;
    const innerY = padFrame;
    const innerW = W - padFrame * 2;
    const innerH = H - padFrame * 2;

    const boardGrad = og.createLinearGradient(innerX, innerY, innerX + innerW, innerY + innerH);
    if (light) {
      boardGrad.addColorStop(0, "#f2dbb2");
      boardGrad.addColorStop(0.45, "#e8c896");
      boardGrad.addColorStop(1, "#ddb880");
    } else if (themeKey === "idea") {
      boardGrad.addColorStop(0, "#2f2c26");
      boardGrad.addColorStop(0.5, "#282521");
      boardGrad.addColorStop(1, "#22201c");
    } else {
      boardGrad.addColorStop(0, "#2d2823");
      boardGrad.addColorStop(0.5, "#25211d");
      boardGrad.addColorStop(1, "#1f1c19");
    }
    og.fillStyle = boardGrad;
    og.fillRect(innerX, innerY, innerW, innerH);

    // 可选木纹图片低透明度叠加（加载完毕后自动刷新缓存）
    if (woodTextureReady && woodTextureImg) {
      og.save();
      og.globalAlpha = light ? 0.14 : 0.05;
      try {
        og.drawImage(woodTextureImg, innerX, innerY, innerW, innerH);
      } catch {
        // 忽略绘制异常
      }
      og.restore();
    }

    // 程序化细腻木纹纤维（确定性伪随机，无闪烁）
    og.save();
    og.beginPath();
    og.rect(innerX, innerY, innerW, innerH);
    og.clip();
    let seed = light ? 1337 : 7331;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const grainCount = 46;
    for (let i = 0; i < grainCount; i++) {
      const yBase = innerY + (i / grainCount) * innerH + (rand() - 0.5) * 8;
      og.beginPath();
      og.moveTo(innerX, yBase);
      const amp = 2 + rand() * 5;
      const freq = 0.008 + rand() * 0.012;
      const phase = rand() * Math.PI * 2;
      for (let x = innerX; x <= innerX + innerW; x += 24) {
        og.lineTo(x, yBase + Math.sin(x * freq + phase) * amp);
      }
      og.strokeStyle = light
        ? `rgba(120, 74, 30, ${0.03 + rand() * 0.05})`
        : `rgba(214, 185, 138, ${0.015 + rand() * 0.025})`;
      og.lineWidth = 0.8 + rand() * 1.4;
      og.stroke();
    }
    og.restore();

    // 柔和内阴影与边框高光
    og.strokeStyle = light ? "rgba(255, 245, 224, 0.55)" : "rgba(255, 232, 198, 0.12)";
    og.lineWidth = 1.2;
    og.strokeRect(innerX + 0.6, innerY + 0.6, innerW - 1.2, innerH - 1.2);
    og.strokeStyle = light ? "rgba(92, 54, 22, 0.45)" : "rgba(0, 0, 0, 0.55)";
    og.strokeRect(innerX - 0.5, innerY - 0.5, innerW + 1, innerH + 1);

    // 棋盘格子线
    const lineColor = light ? "#5e3d1e" : "#8b7a62";
    const riverTextColor = light ? "rgba(92, 58, 28, 0.72)" : "rgba(210, 186, 146, 0.58)";
    const coordColor = light ? "rgba(92, 58, 28, 0.8)" : "rgba(205, 188, 160, 0.68)";

    // 双外边框
    og.strokeStyle = lineColor;
    og.lineWidth = 2.4;
    og.strokeRect(PAD_X - 4, PAD_Y - 4, CELL * (COLS - 1) + 8, CELL * (ROWS - 1) + 8);
    og.lineWidth = 1.2;

    // 横线
    for (let r = 0; r < ROWS; r++) {
      const y = PAD_Y + r * CELL;
      og.beginPath();
      og.moveTo(PAD_X, y);
      og.lineTo(PAD_X + CELL * (COLS - 1), y);
      og.stroke();
    }
    // 竖线（楚河汉界断开）
    for (let c = 0; c < COLS; c++) {
      const x = PAD_X + c * CELL;
      if (c === 0 || c === COLS - 1) {
        og.beginPath();
        og.moveTo(x, PAD_Y);
        og.lineTo(x, PAD_Y + CELL * (ROWS - 1));
        og.stroke();
      } else {
        og.beginPath();
        og.moveTo(x, PAD_Y);
        og.lineTo(x, PAD_Y + 4 * CELL);
        og.stroke();
        og.beginPath();
        og.moveTo(x, PAD_Y + 5 * CELL);
        og.lineTo(x, PAD_Y + 9 * CELL);
        og.stroke();
      }
    }

    // 九宫斜线
    const drawPalace = (r1, r2) => {
      og.beginPath();
      og.moveTo(PAD_X + 3 * CELL, PAD_Y + r1 * CELL);
      og.lineTo(PAD_X + 5 * CELL, PAD_Y + r2 * CELL);
      og.moveTo(PAD_X + 5 * CELL, PAD_Y + r1 * CELL);
      og.lineTo(PAD_X + 3 * CELL, PAD_Y + r2 * CELL);
      og.stroke();
    };
    drawPalace(0, 2);
    drawPalace(7, 9);

    // 炮位 / 兵位十字花角标
    const drawTick = (r, c) => {
      const cx = PAD_X + c * CELL;
      const cy = PAD_Y + r * CELL;
      const gap = 4.5;
      const len = 7.5;
      og.lineWidth = 1.1;
      const corners = [
        [-1, -1], [1, -1], [-1, 1], [1, 1],
      ];
      for (const [sx, sy] of corners) {
        if ((c === 0 && sx < 0) || (c === COLS - 1 && sx > 0)) continue;
        og.beginPath();
        og.moveTo(cx + sx * (gap + len), cy + sy * gap);
        og.lineTo(cx + sx * gap, cy + sy * gap);
        og.lineTo(cx + sx * gap, cy + sy * (gap + len));
        og.stroke();
      }
    };
    for (const [r, c] of [[2, 1], [2, 7], [7, 1], [7, 7]]) drawTick(r, c);
    for (const c of [0, 2, 4, 6, 8]) {
      drawTick(3, c);
      drawTick(6, c);
    }

    // 楚河汉界（河道浅底 + 书法字）
    og.fillStyle = light ? "rgba(182, 134, 72, 0.08)" : "rgba(255, 224, 178, 0.03)";
    og.fillRect(PAD_X + 1, PAD_Y + 4 * CELL + 1, CELL * (COLS - 1) - 2, CELL - 2);
    og.fillStyle = riverTextColor;
    og.font = "600 22px 'STKaiti', 'KaiTi', 'FangSong', 'Microsoft YaHei', serif";
    og.textAlign = "center";
    og.textBaseline = "middle";
    og.fillText("楚  河", PAD_X + 2 * CELL, PAD_Y + 4.5 * CELL + 1);
    og.fillText("汉  界", PAD_X + 6 * CELL, PAD_Y + 4.5 * CELL + 1);

    // 将坐标色存入对象以便绘制随翻转变化的文件号
    const res = { off, coordColor };
    boardBgCache.set(themeKey, res);
    return res;
  }

  function drawCornerBrackets(ctx2d, x, y, half, color, width) {
    const seg = 8;
    ctx2d.save();
    ctx2d.strokeStyle = color;
    ctx2d.lineWidth = width;
    ctx2d.lineCap = "round";
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx2d.beginPath();
      ctx2d.moveTo(x + sx * half, y + sy * (half - seg));
      ctx2d.lineTo(x + sx * half, y + sy * half);
      ctx2d.lineTo(x + sx * (half - seg), y + sy * half);
      ctx2d.stroke();
    }
    ctx2d.restore();
  }

  function drawMoveArrow(ctx2d, x1, y1, x2, y2, light, alpha = 1) {
    if (alpha <= 0.01) return;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 10) return;
    const ux = dx / dist;
    const uy = dy / dist;
    const startX = x1 + ux * 10;
    const startY = y1 + uy * 10;
    const endX = x2 - ux * (PIECE_R + 3);
    const endY = y2 - uy * (PIECE_R + 3);
    if (Math.hypot(endX - startX, endY - startY) < 6) return;

    ctx2d.save();
    ctx2d.globalAlpha *= alpha;
    const color = light ? "rgba(217, 119, 6, 0.42)" : "rgba(251, 191, 36, 0.36)";
    ctx2d.strokeStyle = color;
    ctx2d.fillStyle = color;
    ctx2d.lineWidth = 4;
    ctx2d.lineCap = "round";
    ctx2d.beginPath();
    ctx2d.moveTo(startX, startY);
    ctx2d.lineTo(endX, endY);
    ctx2d.stroke();

    const headLen = 10;
    const angle = Math.atan2(dy, dx);
    ctx2d.beginPath();
    ctx2d.moveTo(endX + ux * 4, endY + uy * 4);
    ctx2d.lineTo(endX - headLen * Math.cos(angle - 0.55), endY - headLen * Math.sin(angle - 0.55));
    ctx2d.lineTo(endX - headLen * Math.cos(angle + 0.55), endY - headLen * Math.sin(angle + 0.55));
    ctx2d.closePath();
    ctx2d.fill();
    ctx2d.restore();
  }

  function drawProceduralPieceBody(ctx2d, x, y, side, type, isSelected, light, highlightActive) {
    const isRed = side === "R";

    if (pieceStyle === "flat") {
      // 极简矢量风回退绘制
      ctx2d.beginPath();
      ctx2d.arc(x, y, PIECE_R, 0, Math.PI * 2);
      ctx2d.fillStyle = light
        ? (isRed ? "#fff7f5" : "#f1f5f9")
        : (isRed ? "#3a2224" : "#1f2a38");
      ctx2d.fill();
      ctx2d.lineWidth = isSelected || highlightActive ? 2.6 : 2;
      ctx2d.strokeStyle = isSelected || highlightActive
        ? "#f59e0b"
        : isRed
        ? (light ? "#c62828" : "#f07167")
        : (light ? "#1e293b" : "#7cc4fa");
      ctx2d.stroke();

      ctx2d.beginPath();
      ctx2d.arc(x, y, PIECE_R - 4, 0, Math.PI * 2);
      ctx2d.lineWidth = 0.9;
      ctx2d.strokeStyle = isRed
        ? (light ? "rgba(198,40,40,0.4)" : "rgba(240,113,103,0.4)")
        : (light ? "rgba(30,41,59,0.35)" : "rgba(124,196,250,0.35)");
      ctx2d.stroke();

      ctx2d.fillStyle = isRed
        ? (light ? "#b91c1c" : "#ff8a80")
        : (light ? "#0f172a" : "#bae6fd");
      ctx2d.font = "700 20px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx2d.textAlign = "center";
      ctx2d.textBaseline = "middle";
      ctx2d.fillText(LABELS[`${side}_${type}`], x, y + 0.5);
      return;
    }

    // 木刻风高级精雕棋子
    // 侧壁厚度边
    ctx2d.beginPath();
    ctx2d.arc(x, y + 1.4, PIECE_R, 0, Math.PI * 2);
    ctx2d.fillStyle = light ? "#a67c4e" : "#403121";
    ctx2d.fill();

    // 棋面径向渐变
    const face = ctx2d.createRadialGradient(x - 6, y - 7, 2, x, y, PIECE_R);
    if (light) {
      face.addColorStop(0, "#fff8e8");
      face.addColorStop(0.68, "#f3dfb8");
      face.addColorStop(1, "#d9ba84");
    } else {
      face.addColorStop(0, "#f2e2c2");
      face.addColorStop(0.68, "#dec397");
      face.addColorStop(1, "#b4915e");
    }
    ctx2d.beginPath();
    ctx2d.arc(x, y, PIECE_R, 0, Math.PI * 2);
    ctx2d.fillStyle = face;
    ctx2d.fill();

    // 外圈金/木描边
    ctx2d.lineWidth = isSelected || highlightActive ? 2.5 : 1.4;
    ctx2d.strokeStyle = isSelected || highlightActive ? "#f59e0b" : light ? "#8b5d2e" : "#6a4c2a";
    ctx2d.stroke();

    // 双道内刻环
    const inkColor = isRed ? "#a81d1d" : "#182230";
    ctx2d.beginPath();
    ctx2d.arc(x, y, PIECE_R - 3.6, 0, Math.PI * 2);
    ctx2d.strokeStyle = isRed ? "rgba(168, 29, 29, 0.72)" : "rgba(24, 34, 48, 0.68)";
    ctx2d.lineWidth = 1.4;
    ctx2d.stroke();

    ctx2d.beginPath();
    ctx2d.arc(x, y, PIECE_R - 6.0, 0, Math.PI * 2);
    ctx2d.strokeStyle = isRed ? "rgba(168, 29, 29, 0.28)" : "rgba(24, 34, 48, 0.28)";
    ctx2d.lineWidth = 0.7;
    ctx2d.stroke();

    // 轻微左上高光弧
    ctx2d.beginPath();
    ctx2d.arc(x, y, PIECE_R - 1.5, Math.PI * 1.1, Math.PI * 1.65);
    ctx2d.strokeStyle = "rgba(255, 255, 255, 0.42)";
    ctx2d.lineWidth = 1.1;
    ctx2d.stroke();

    // 阴刻楷书文字
    ctx2d.save();
    ctx2d.font = "800 22px 'STKaiti', 'KaiTi', 'BiauKai', 'FangSong', 'Microsoft YaHei', serif";
    ctx2d.textAlign = "center";
    ctx2d.textBaseline = "middle";
    ctx2d.fillStyle = "rgba(255, 250, 236, 0.55)";
    ctx2d.fillText(LABELS[`${side}_${type}`], x + 0.5, y + 1.5);
    ctx2d.fillStyle = inkColor;
    ctx2d.fillText(LABELS[`${side}_${type}`], x, y + 0.6);
    ctx2d.restore();
  }

  function drawPieceAt(ctx2d, x, y, piece, opts) {
    const isSelected = Boolean(opts.isSelected);
    const liftPx = opts.liftPx !== undefined ? opts.liftPx : (isSelected ? 2.5 : 0);
    const scale = opts.scale !== undefined ? opts.scale : 1;
    const alpha = opts.alpha !== undefined ? opts.alpha : 1;
    const ringAlpha = opts.ringAlpha !== undefined ? opts.ringAlpha : (isSelected ? 1 : 0);
    const light = Boolean(opts.light);
    if (alpha <= 0.01) return;

    const liftY = y - liftPx;
    const liftRatio = Math.min(1, Math.max(0, liftPx / 26));

    // 投射阴影留在棋盘平面，随提子高度轻微右下偏移并柔和放大
    ctx2d.save();
    ctx2d.globalAlpha *= alpha;
    const shX = x + liftPx * 0.14;
    const shY = y + 2.2 + liftPx * 0.36;
    const shR = PIECE_R * (isSelected ? 1.0 : 0.98 + liftRatio * 0.1);
    if (liftRatio > 0.08) {
      const shAlpha = light ? Math.max(0.14, 0.30 - liftRatio * 0.12) : Math.max(0.20, 0.44 - liftRatio * 0.18);
      const rad = ctx2d.createRadialGradient(shX, shY, shR * 0.35, shX, shY, shR * 1.18);
      rad.addColorStop(0, `rgba(0, 0, 0, ${shAlpha})`);
      rad.addColorStop(0.75, `rgba(0, 0, 0, ${shAlpha * 0.55})`);
      rad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx2d.fillStyle = rad;
      ctx2d.beginPath();
      ctx2d.arc(shX, shY, shR * 1.18, 0, Math.PI * 2);
      ctx2d.fill();
    } else {
      ctx2d.beginPath();
      ctx2d.arc(x, y + (isSelected ? 4 : 2.2), PIECE_R - 0.5, 0, Math.PI * 2);
      ctx2d.fillStyle = isSelected ? "rgba(0, 0, 0, 0.42)" : light ? "rgba(62, 34, 12, 0.30)" : "rgba(0, 0, 0, 0.34)";
      ctx2d.fill();
    }

    // 棋子本体（抬起时围绕自身中心轻微放大，呈现立体离盘透视）
    ctx2d.translate(x, liftY);
    if (scale !== 1) ctx2d.scale(scale, scale);

    if (ringAlpha > 0.02) {
      ctx2d.save();
      ctx2d.globalAlpha *= ringAlpha;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, PIECE_R + (isSelected ? 4.5 : 3.2), 0, Math.PI * 2);
      ctx2d.fillStyle = isSelected ? "rgba(251, 191, 36, 0.22)" : "rgba(251, 191, 36, 0.14)";
      ctx2d.fill();
      ctx2d.strokeStyle = isSelected ? "#f59e0b" : "rgba(245, 158, 11, 0.85)";
      ctx2d.lineWidth = isSelected ? 2 : 1.7;
      ctx2d.stroke();
      ctx2d.restore();
    }

    const key = `${piece.side.toLowerCase()}_${piece.type.toLowerCase()}`;
    const entry = spriteCache[pieceStyle]?.[key];
    let drewSprite = false;
    if (entry && entry.status === "ok") {
      try {
        ctx2d.drawImage(entry.img, -PIECE_R, -PIECE_R, PIECE_R * 2, PIECE_R * 2);
        if (ringAlpha > 0.02) {
          ctx2d.save();
          ctx2d.globalAlpha *= ringAlpha;
          ctx2d.beginPath();
          ctx2d.arc(0, 0, PIECE_R + 1.2, 0, Math.PI * 2);
          ctx2d.strokeStyle = "#f59e0b";
          ctx2d.lineWidth = 2.1;
          ctx2d.stroke();
          ctx2d.restore();
        }
        drewSprite = true;
      } catch {
        drewSprite = false;
      }
    }

    if (!drewSprite) {
      drawProceduralPieceBody(ctx2d, 0, 0, piece.side, piece.type, isSelected, light, ringAlpha > 0.1);
    }

    ctx2d.restore();
  }

  function drawPiece(ctx2d, r, c, piece, isSelected, light) {
    const [dr, dc] = toDisplay(r, c);
    const x = PAD_X + dc * CELL;
    const y = PAD_Y + dr * CELL;
    drawPieceAt(ctx2d, x, y, piece, { isSelected, light });
  }

  function hasActiveAnimation() {
    const view = getDisplayedState();
    if (destroyed || paused || sandboxMode || view.isPreview) return false;
    if (moveAnim || landRipple) return true;
    return !winner && isInCheck(view.board, view.turn);
  }

  function syncPulseLoop() {
    const shouldPulse = hasActiveAnimation();
    if (shouldPulse && !pulseRaf && typeof requestAnimationFrame === "function") {
      const tick = () => {
        pulseRaf = null;
        if (destroyed || paused || sandboxMode || viewIndex !== null) return;
        const now = animNow();
        if (moveAnim && now - moveAnim.startTime >= moveAnim.duration) {
          const landed = moveAnim;
          moveAnim = null;
          fireLandingFeedback(landed, true);
          landRipple = { r: landed.tr, c: landed.tc, startTime: now, duration: 200 };
        }
        if (landRipple && now - landRipple.startTime >= landRipple.duration) {
          landRipple = null;
        }
        draw();
        if (hasActiveAnimation()) {
          pulseRaf = requestAnimationFrame(tick);
        }
      };
      pulseRaf = requestAnimationFrame(tick);
    } else if (!shouldPulse && pulseRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(pulseRaf);
      pulseRaf = null;
    }
  }

  function draw() {
    if (!g) return;
    syncCanvasResolution();
    const light = isLightTheme(currentTheme);
    const view = getDisplayedState();

    g.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);
    g.clearRect(0, 0, W, H);

    // 1. 缓存木纹棋盘底图
    const surface = buildBoardSurface(currentTheme);
    if (surface && surface.off) {
      g.drawImage(surface.off, 0, 0, W, H);
    } else {
      g.fillStyle = light ? "#e8c896" : "#25211d";
      g.fillRect(0, 0, W, H);
    }

    // 2. 动态坐标（随翻转同步切换）
    g.save();
    g.fillStyle = surface?.coordColor || (light ? "#5c3a1c" : "#cbb898");
    g.font = "600 12px 'Cascadia Code', 'Microsoft YaHei', sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let dc = 0; dc < COLS; dc++) {
      const absCol = flipped ? COLS - 1 - dc : dc;
      const x = PAD_X + dc * CELL;
      const topLabel = flipped ? RED_NUMS[9 - absCol] : BLACK_NUMS[absCol + 1];
      const botLabel = flipped ? BLACK_NUMS[absCol + 1] : RED_NUMS[9 - absCol];
      g.fillText(topLabel, x, 20);
      g.fillText(botLabel, x, H - 19);
    }
    g.restore();

    const now = animNow();
    const activeAnim = !view.isPreview && !sandboxMode && moveAnim ? sampleMoveAnim(now) : null;

    // 3. 上一步箭头与起止角标（飞行中起手角标立即显示，箭头随行程渐显，落点角标待落子时呈现）
    if (view.lastMove) {
      const [frD, fcD] = toDisplay(view.lastMove.fr, view.lastMove.fc);
      const [trD, tcD] = toDisplay(view.lastMove.tr, view.lastMove.tc);
      const x1 = PAD_X + fcD * CELL;
      const y1 = PAD_Y + frD * CELL;
      const x2 = PAD_X + tcD * CELL;
      const y2 = PAD_Y + trD * CELL;
      const bracketColor = light ? "#b45309" : "#fbbf24";
      drawMoveArrow(g, x1, y1, x2, y2, light, activeAnim ? activeAnim.moveT : 1);
      drawCornerBrackets(g, x1, y1, 18, bracketColor, 2);
      if (!activeAnim || activeAnim.p >= 0.84) {
        drawCornerBrackets(g, x2, y2, PIECE_R + 2.5, bracketColor, 2.2);
      }
    }

    // 4. 将军红色脉动光晕
    if (!sandboxMode && isInCheck(view.board, view.turn)) {
      const kingPos = findKing(view.board, view.turn);
      if (kingPos) {
        const [krD, kcD] = toDisplay(kingPos[0], kingPos[1]);
        const kx = PAD_X + kcD * CELL;
        const ky = PAD_Y + krD * CELL;
        const pulse = 0.55 + 0.45 * Math.sin(Date.now() * 0.0085);
        g.save();
        const rad = g.createRadialGradient(kx, ky, PIECE_R * 0.4, kx, ky, PIECE_R + 12 + pulse * 5);
        rad.addColorStop(0, `rgba(239, 68, 68, ${0.42 + pulse * 0.25})`);
        rad.addColorStop(0.65, `rgba(220, 38, 38, ${0.28 + pulse * 0.2})`);
        rad.addColorStop(1, "rgba(220, 38, 38, 0)");
        g.fillStyle = rad;
        g.beginPath();
        g.arc(kx, ky, PIECE_R + 17, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = `rgba(255, 86, 86, ${0.6 + pulse * 0.4})`;
        g.lineWidth = 2.6;
        g.beginPath();
        g.arc(kx, ky, PIECE_R + 2.5, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
    }

    // 5. 所有棋子（非选中先画；飞行中的被吃子暂留原位淡出；飞行中的主动子最后绘制以凌驾所有棋子之上）
    let selPiece = null;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (activeAnim && moveAnim && r === moveAnim.tr && c === moveAnim.tc) {
          continue;
        }
        const p = view.board[r][c];
        if (!p) continue;
        const isSel = !view.isPreview && selected && selected[0] === r && selected[1] === c;
        if (isSel) {
          selPiece = { r, c, p };
          continue;
        }
        drawPiece(g, r, c, p, false, light);
      }
    }
    if (activeAnim && moveAnim && moveAnim.captured && activeAnim.capturedAlpha > 0.01) {
      const [crD, ccD] = toDisplay(moveAnim.tr, moveAnim.tc);
      drawPieceAt(g, PAD_X + ccD * CELL, PAD_Y + crD * CELL, moveAnim.captured, {
        light,
        scale: activeAnim.capturedScale,
        alpha: activeAnim.capturedAlpha,
      });
    }
    if (selPiece) {
      drawPiece(g, selPiece.r, selPiece.c, selPiece.p, true, light);
    }

    // 5.5 落子瞬间的轻微扩散波纹
    if (!view.isPreview && !sandboxMode && landRipple) {
      const rp = Math.min(1, Math.max(0, (now - landRipple.startTime) / landRipple.duration));
      const re = easeOutStrong(rp);
      const [rrD, rcD] = toDisplay(landRipple.r, landRipple.c);
      g.save();
      g.beginPath();
      g.arc(PAD_X + rcD * CELL, PAD_Y + rrD * CELL, PIECE_R + 1 + re * 8, 0, Math.PI * 2);
      g.strokeStyle = light
        ? `rgba(180, 83, 9, ${0.46 * (1 - rp)})`
        : `rgba(251, 191, 36, ${0.52 * (1 - rp)})`;
      g.lineWidth = 2 * (1 - rp * 0.5);
      g.stroke();
      g.restore();
    }

    // 6. 合法落点提示
    if (!view.isPreview && !sandboxMode && selected) {
      for (const [mr, mc] of legalMoves) {
        const [dr, dc] = toDisplay(mr, mc);
        const x = PAD_X + dc * CELL;
        const y = PAD_Y + dr * CELL;
        if (view.board[mr][mc]) {
          g.save();
          g.beginPath();
          g.arc(x, y, PIECE_R + 2, 0, Math.PI * 2);
          g.strokeStyle = light ? "rgba(22, 163, 74, 0.9)" : "rgba(78, 201, 176, 0.92)";
          g.lineWidth = 3;
          g.stroke();
          g.restore();
        } else {
          g.save();
          g.beginPath();
          g.arc(x, y, 6.2, 0, Math.PI * 2);
          g.fillStyle = light ? "rgba(22, 163, 74, 0.78)" : "rgba(78, 201, 176, 0.85)";
          g.fill();
          g.strokeStyle = "rgba(255, 255, 255, 0.5)";
          g.lineWidth = 1;
          g.stroke();
          g.restore();
        }
      }
    }

    // 7. 飞行中的棋子置于最顶层，确保跳马/翻炮/长车跨越时不被遮挡
    if (activeAnim && moveAnim) {
      const [frD, fcD] = toDisplay(moveAnim.fr, moveAnim.fc);
      const [trD, tcD] = toDisplay(moveAnim.tr, moveAnim.tc);
      const fx = PAD_X + fcD * CELL;
      const fy = PAD_Y + frD * CELL;
      const tx = PAD_X + tcD * CELL;
      const ty = PAD_Y + trD * CELL;
      const gx = fx + (tx - fx) * activeAnim.moveT;
      const gy = fy + (ty - fy) * activeAnim.moveT;
      drawPieceAt(g, gx, gy, moveAnim.piece, {
        light,
        liftPx: activeAnim.liftPx,
        scale: activeAnim.scale,
        ringAlpha: activeAnim.ringAlpha * 0.75,
      });
    }
  }

  // ==================== 走子与终局判定 ====================
  function executeMove(fr, fc, tr, tc, fromRemote = false) {
    if (destroyed) return;
    if (!fromRemote && paused) return;
    const piece = board[fr][fc];
    if (!piece) return;

    const notation = formatChineseNotation(board, fr, fc, tr, tc);
    const captured = board[tr][tc];
    const moverSide = piece.side;
    const fromSelected = Boolean(selected && selected[0] === fr && selected[1] === fc);

    board[tr][tc] = piece;
    board[fr][fc] = null;
    lastMove = { fr, fc, tr, tc };
    selected = null;
    legalMoves = [];

    if (captured) {
      if (captured.side === "B") capturedRed.push(captured.type);
      else capturedBlack.push(captured.type);
    }

    const oppSide = moverSide === "R" ? "B" : "R";
    const givingCheck = isInCheck(board, oppSide);
    if (givingCheck) checkStreak[moverSide]++;
    else checkStreak[moverSide] = 0;

    turn = oppSide;
    const boardKey = boardToCanonicalKey(board, turn);
    const nextCount = (positionCounts.get(boardKey) || 0) + 1;
    positionCounts.set(boardKey, nextCount);

    history.push({
      fr, fc, tr, tc,
      piece: { ...piece },
      captured: captured ? { ...captured } : null,
      notation,
      boardAfter: cloneBoard(board),
      turnAfter: turn,
      lastMove: { ...lastMove },
      boardKey,
      isCheck: givingCheck,
      moverSide,
      capturedRed: [...capturedRed],
      capturedBlack: [...capturedBlack],
    });

    resetTurnTimer();

    const name = LABELS[`${piece.side}_${piece.type}`];
    ctx.log(
      `xiangqi.move(${notation} · ${name}[${fr},${fc}]->[${tr},${tc}]${captured ? " x" + LABELS[`${captured.side}_${captured.type}`] : ""}${givingCheck ? " 将军!" : ""})`,
      "info"
    );

    let moveSfx = null;
    let moveEndSfx = null;
    let moveSfxDelayMs = 0;
    let moveVoiceItems = null;
    let moveStopBgm = false;
    let moveBanner = null;
    const nextMoves = allSideMoves(board, turn);
    if (nextMoves.length === 0) {
      winner = moverSide;
      endReason = givingCheck ? "绝杀" : "困毙";
      moveBanner = { text: givingCheck ? "绝杀！" : "困毙！", tone: "win", durationMs: 3200 };
      ctx.log(`xiangqi.end -> ${winner === "R" ? "红方" : "黑方"} ${endReason}获胜！`, "ok");

      if (ctx.mode === "ai") {
        moveEndSfx = winner === "R" ? "win" : "lose";
        reportGameFinish(winner === "R" ? "win" : "loss", history.length);
      } else if (ctx.mode === "online") {
        moveEndSfx = winner === mySide ? "win" : "lose";
        reportGameFinish(winner === mySide ? "win" : "loss", history.length);
      } else {
        moveEndSfx = "win";
      }

      const endVoiceId = givingCheck ? "xq_checkmate" : "xq_stalemate";
      const hasEndVoice = canPlayVoiceEvent(endVoiceId);
      moveSfx = captured ? "chessCapture" : null;
      moveStopBgm = true;
      if (hasEndVoice) {
        moveVoiceItems = [{ eventId: endVoiceId, delayMs: 0, priority: 0 }];
        moveSfxDelayMs = 420;
      }
    } else if (nextCount >= 3 && repetitionWarnedKey !== boardKey) {
      repetitionWarnedKey = boardKey;
      const perpetualSide = checkStreak.R >= 3 ? "R" : checkStreak.B >= 3 ? "B" : null;
      if (perpetualSide) {
        const label = perpetualSide === "R" ? "红方" : "黑方";
        moveBanner = { text: `${label}长将警告`, tone: "warn", durationMs: 2600 };
        ctx.log(`xiangqi.rule -> 三次重复局面：检测到${label}连续长将，请变着！`, "warn");
        moveSfx = "chessCheck";
        moveVoiceItems = [{ eventId: "xq_perpetual", delayMs: 40, priority: 0 }];
      } else {
        winner = "DRAW";
        endReason = "三次重复";
        moveBanner = { text: "和棋 · 三次重复", tone: "draw", durationMs: 3200 };
        ctx.log("xiangqi.draw -> 出现三次重复局面，判为和棋。", "warn");
        moveSfx = captured ? "chessCapture" : "chessMove";
        moveVoiceItems = [{ eventId: "xq_draw", delayMs: 50, priority: 0 }];
        moveStopBgm = true;
        reportGameFinish("draw", history.length);
      }
    } else if (givingCheck) {
      moveBanner = { text: "将军！", tone: "check", durationMs: 1250 };
      if (captured) {
        moveSfx = "chessCapture";
        if (getXqComboMode() === "check_only") {
          moveVoiceItems = [{ eventId: "xq_check", delayMs: 40, priority: 0 }];
        } else {
          moveVoiceItems = [
            { eventId: "xq_capture", delayMs: 50, priority: 1 },
            { eventId: "xq_check", delayMs: 360, priority: 0 },
          ];
        }
      } else {
        moveSfx = "chessCheck";
        moveVoiceItems = [{ eventId: "xq_check", delayMs: 40, priority: 0 }];
      }
    } else if (captured) {
      moveSfx = "chessCapture";
      moveVoiceItems = [{ eventId: "xq_capture", delayMs: 50, priority: 1 }];
    } else {
      moveSfx = "chessMove";
    }

    const shouldAnimate =
      !paused &&
      !sandboxMode &&
      viewIndex === null &&
      !isReducedMotion() &&
      typeof requestAnimationFrame === "function";
    if (shouldAnimate) {
      startMoveAnim({
        fr,
        fc,
        tr,
        tc,
        piece,
        captured,
        fromSelected,
        sfx: moveSfx,
        banner: moveBanner,
        voiceItems: moveVoiceItems,
        endSfx: moveEndSfx,
        sfxDelayMs: moveSfxDelayMs,
        stopBgm: moveStopBgm,
      });
    } else {
      clearMoveEffects();
      fireLandingFeedback(
        {
          sfx: moveSfx,
          banner: moveBanner,
          voiceItems: moveVoiceItems,
          endSfx: moveEndSfx,
          sfxDelayMs: moveSfxDelayMs,
          stopBgm: moveStopBgm,
          feedbackFired: false,
        },
        !paused && !sandboxMode && viewIndex === null
      );
    }

    draw();
    updateInfo();

    if (!fromRemote && ctx.mode === "online") {
      safeSendAction({ fr, fc, tr, tc }, "move");
    }

    if (!winner && !sandboxMode && ctx.mode === "ai" && turn === "B" && !paused) {
      triggerAiTurn();
    } else if (winner || sandboxMode || turn !== "B") {
      terminateWorker();
    }
  }

  // ==================== 交互事件 ====================
  canvas.addEventListener("click", (e) => {
    if (isSpectator || paused || destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? W / rect.width : 1;
    const scaleY = rect.height > 0 ? H / rect.height : 1;
    const lx = (e.clientX - rect.left) * scaleX;
    const ly = (e.clientY - rect.top) * scaleY;

    const dc = Math.round((lx - PAD_X) / CELL);
    const dr = Math.round((ly - PAD_Y) / CELL);
    if (!inBounds(dr, dc)) return;
    const dist = Math.hypot(lx - (PAD_X + dc * CELL), ly - (PAD_Y + dr * CELL));
    if (dist > CELL * 0.56) return;

    const [r, c] = fromDisplay(dr, dc);

    // 沙盘摆子模式
    if (sandboxMode) {
      if (!brushPiece) {
        board[r][c] = null;
      } else {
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

    // 回看历史中禁止落子，避免误操作
    if (viewIndex !== null) {
      ctx.log("当前处于棋谱回看模式，请先点「回到当前」继续对弈。", "warn");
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

  startTimer();
  draw();
  updateInfo();

  return {
    undo() {
      if (paused || destroyed) return;
      if (ctx.mode === "online") {
        ctx.log("联机对战模式下暂不支持本地悔棋。", "warn");
        return;
      }
      if (isSpectator || sandboxMode || history.length === 0) return;
      if (freeUndosUsed < 1) {
        freeUndosUsed++;
      } else if (ctx.economy && typeof ctx.economy.consumeUndoTicket === "function") {
        const allowed = Boolean(ctx.economy.consumeUndoTicket("xiangqi"));
        if (!allowed) return;
      }
      terminateWorker();
      clearPendingAudioTimers();
      clearMoveEffects();
      const steps = ctx.mode === "ai" && history.length >= 2 && turn === "R" ? 2 : 1;
      for (let i = 0; i < steps; i++) {
        if (history.length > 0) history.pop();
      }
      const snap = history.length > 0 ? history[history.length - 1] : initialSnapshot;
      board = cloneBoard(history.length > 0 ? snap.boardAfter : snap.board);
      turn = history.length > 0 ? snap.turnAfter : snap.turn;
      lastMove = snap.lastMove ? { ...snap.lastMove } : null;
      capturedRed = [...snap.capturedRed];
      capturedBlack = [...snap.capturedBlack];

      // 重建重复计数器与长将计数
      positionCounts = new Map();
      positionCounts.set(initialSnapshot.boardKey, 1);
      checkStreak = { R: 0, B: 0 };
      for (const item of history) {
        positionCounts.set(item.boardKey, (positionCounts.get(item.boardKey) || 0) + 1);
        if (item.isCheck) checkStreak[item.moverSide]++;
        else checkStreak[item.moverSide] = 0;
      }
      repetitionWarnedKey = "";
      winner = null;
      endReason = "";
      // 悔棋保留结算标记，防止同局重复结算。
      selected = null;
      legalMoves = [];
      viewIndex = null;
      previewBar.classList.add("hidden");
      hideBanner();
      resetTurnTimer();

      draw();
      updateInfo();
      ctx.log("xiangqi.undo() executed.", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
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
        // 校验远端走法合法性，防止异常包破坏棋局
        const ms = getLegalMoves(board, payload.fr, payload.fc);
        if (!ms.some(([mr, mc]) => mr === payload.tr && mc === payload.tc)) return;
        executeMove(payload.fr, payload.fc, payload.tr, payload.tc, true);
      }
    },
    onThemeChange(theme) {
      if (destroyed) return;
      currentTheme = theme || (typeof document !== "undefined" && document.body?.dataset?.theme) || "vscode";
      draw();
      updateInfo();
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        terminateWorker();
        clearPendingAudioTimers();
        finishMoveAnim(false);
        landRipple = null;
        draw();
        syncPulseLoop();
      } else {
        syncPulseLoop();
        if (!winner && !sandboxMode && ctx.mode === "ai" && turn === "B") {
          triggerAiTurn();
        }
      }
    },
    destroy() {
      destroyed = true;
      terminateWorker();
      clearPendingAudioTimers();
      clearMoveEffects();
      stopTimer();
      hideBanner();
      if (pulseRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(pulseRaf);
        pulseRaf = null;
      }
    },
  };
};
