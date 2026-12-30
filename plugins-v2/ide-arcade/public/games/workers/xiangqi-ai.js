// 中国象棋高性能 AI 引擎（支持 Web Worker 与 Node/主线程双模式）
// 核心技术：Int8Array(90) 增量 make/unmake、Zobrist 哈希、置换表(TT)、
// PST 局面评估、PVS + Alpha-Beta + 静态搜索(Quiescence) + MVV-LVA + 杀手启发 + 历史启发 + 迭代加深 + 经典开局库
(function (root) {
  "use strict";

  const ROWS = 10;
  const COLS = 9;
  const BOARD_SIZE = 90;

  // 棋子编码：正数红方，负数黑方
  // 1=K(帅/将) 2=A(仕/士) 3=E(相/象) 4=H(马) 5=R(车) 6=C(炮) 7=P(兵/卒)
  const EMPTY = 0;
  const P_K = 1, P_A = 2, P_E = 3, P_H = 4, P_R = 5, P_C = 6, P_P = 7;

  const TYPE_TO_NUM = { K: 1, A: 2, E: 3, H: 4, R: 5, C: 6, P: 7 };
  const PIECE_VALUES = [0, 10000, 210, 210, 420, 900, 470, 100];

  const MATE_SCORE = 30000;
  const MATE_THRESHOLD = 28000;
  const INF = 32000;
  const MAX_PLY = 48;

  // 难度配置
  const DIFF_CONFIG = {
    1: { maxDepth: 2, timeMs: 120, noise: 110, topPool: 4, useBook: false },
    2: { maxDepth: 3, timeMs: 260, noise: 28, topPool: 3, useBook: false },
    3: { maxDepth: 4, timeMs: 650, noise: 0, topPool: 1, useBook: true },
    4: { maxDepth: 6, timeMs: 1600, noise: 0, topPool: 1, useBook: true },
  };

  // 子力位置价值表（红方视角：row 0 = 黑方底线, row 9 = 红方底线；黑方按 9 - r 镜像）
  // 长度 90，索引 r * 9 + c
  const PST_RED = {
    [P_K]: [
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, -20, -24, -20, 0, 0, 0,
      0, 0, 0, -4, 4, -4, 0, 0, 0,
      0, 0, 0, 6, 14, 6, 0, 0, 0,
    ],
    [P_A]: [
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, -4, 0, -4, 0, 0, 0,
      0, 0, 0, 0, 18, 0, 0, 0, 0,
      0, 0, 0, 4, 0, 4, 0, 0, 0,
    ],
    [P_E]: [
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 6, 0, 0, 0, 6, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      -4, 0, 0, 0, 18, 0, 0, 0, -4,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 8, 0, 0, 0, 8, 0, 0,
    ],
    [P_H]: [
      -10, 4, 12, 10, 4, 10, 12, 4, -10,
      2, 14, 24, 34, 18, 34, 24, 14, 2,
      6, 16, 30, 38, 30, 38, 30, 16, 6,
      4, 14, 26, 30, 26, 30, 26, 14, 4,
      0, 12, 20, 24, 20, 24, 20, 12, 0,
      0, 10, 18, 16, 20, 16, 18, 10, 0,
      -4, 4, 14, 10, 12, 10, 14, 4, -4,
      -4, 4, 14, 10, 8, 10, 14, 4, -4,
      -6, -2, 4, 6, -4, 6, 4, -2, -6,
      -16, -12, -6, -4, -6, -4, -6, -12, -16,
    ],
    [P_R]: [
      18, 22, 18, 26, 20, 26, 18, 22, 18,
      24, 30, 28, 34, 32, 34, 28, 30, 24,
      20, 24, 22, 30, 28, 30, 22, 24, 20,
      14, 18, 16, 24, 24, 24, 16, 18, 14,
      12, 18, 18, 24, 26, 24, 18, 18, 12,
      8, 12, 12, 18, 20, 18, 12, 12, 8,
      2, 6, 8, 14, 14, 14, 8, 6, 2,
      0, 4, 6, 14, 10, 14, 6, 4, 0,
      4, 10, 6, 16, 12, 16, 6, 10, 4,
      -8, 8, 6, 16, 0, 16, 6, 8, -8,
    ],
    [P_C]: [
      6, 6, 4, 14, 18, 14, 4, 6, 6,
      4, 4, 6, 10, 14, 10, 6, 4, 4,
      4, 6, 8, 10, 20, 10, 8, 6, 4,
      2, 2, 4, 6, 12, 6, 4, 2, 2,
      2, 4, 4, 6, 10, 6, 4, 4, 2,
      0, 2, 2, 4, 8, 4, 2, 2, 0,
      -2, 0, 0, 2, 8, 2, 0, 0, -2,
      4, 4, 2, 6, 24, 6, 2, 4, 4,
      0, 2, 2, 2, 6, 2, 2, 2, 0,
      0, 0, 4, 4, 2, 4, 4, 0, 0,
    ],
    [P_P]: [
      4, 6, 12, 18, 14, 18, 12, 6, 4,
      36, 46, 60, 74, 84, 74, 60, 46, 36,
      32, 44, 56, 68, 76, 68, 56, 44, 32,
      24, 34, 44, 52, 58, 52, 44, 34, 24,
      14, 22, 30, 36, 40, 36, 30, 22, 14,
      6, 0, 10, 0, 14, 0, 10, 0, 6,
      0, 0, -2, 0, 6, 0, -2, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
    ],
  };

  // 合并基础分与 PST，预计算红/黑查询表（pieceIdx 0..13）
  const PST_TOTAL = Array.from({ length: 14 }, () => new Int32Array(BOARD_SIZE));
  for (let t = 1; t <= 7; t++) {
    const base = PIECE_VALUES[t];
    const tbl = PST_RED[t];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const sq = r * COLS + c;
        const msq = (ROWS - 1 - r) * COLS + c;
        PST_TOTAL[pieceToIdx(t)][sq] = base + tbl[sq];
        PST_TOTAL[pieceToIdx(-t)][sq] = base + tbl[msq];
      }
    }
  }

  function pieceToIdx(p) {
    return p > 0 ? p - 1 : 6 - p; // R: 0..6, B: 7..13
  }

  // 确定性 Zobrist 随机数表（双 32 位哈希，免 BigInt 开销）
  let rngSeed = 0x9e3779b9;
  function nextRand32() {
    let x = rngSeed | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngSeed = x | 0;
    return x | 0;
  }

  const Z_HI = Array.from({ length: 14 }, () => new Int32Array(BOARD_SIZE));
  const Z_LO = Array.from({ length: 14 }, () => new Int32Array(BOARD_SIZE));
  for (let i = 0; i < 14; i++) {
    for (let sq = 0; sq < BOARD_SIZE; sq++) {
      Z_HI[i][sq] = nextRand32();
      Z_LO[i][sq] = nextRand32();
    }
  }
  const Z_TURN_HI = nextRand32();
  const Z_TURN_LO = nextRand32();

  // 置换表（131072 项 ≈ 3MB）
  const TT_SIZE = 1 << 17;
  const TT_MASK = TT_SIZE - 1;
  const TT_EXACT = 1;
  const TT_LOWER = 2;
  const TT_UPPER = 3;

  const ttKeyHi = new Int32Array(TT_SIZE);
  const ttKeyLo = new Int32Array(TT_SIZE);
  const ttDepth = new Int8Array(TT_SIZE);
  const ttFlag = new Uint8Array(TT_SIZE);
  const ttScore = new Int32Array(TT_SIZE);
  const ttMove = new Int32Array(TT_SIZE);

  function clearTT() {
    ttFlag.fill(0);
    ttMove.fill(0);
  }

  // 棋步打包：from (0..89) | (to << 7) | ((cap + 7) << 14)
  function packMove(fr, to, cap) {
    return fr | (to << 7) | ((cap + 7) << 14);
  }
  function moveFrom(mv) { return mv & 0x7f; }
  function moveTo(mv) { return (mv >> 7) & 0x7f; }
  function moveCap(mv) { return ((mv >> 14) & 0x1f) - 7; }

  // 预分配每层候选步缓冲，减少 GC
  const moveBuf = Array.from({ length: MAX_PLY + 8 }, () => new Int32Array(128));
  const scoreBuf = Array.from({ length: MAX_PLY + 8 }, () => new Int32Array(128));
  const killers = Array.from({ length: MAX_PLY + 8 }, () => [0, 0]);
  const history = [new Int32Array(BOARD_SIZE * BOARD_SIZE), new Int32Array(BOARD_SIZE * BOARD_SIZE)];

  // 历史局面键栈，用于搜索内重复检测
  const pathKeyHi = new Int32Array(256);
  const pathKeyLo = new Int32Array(256);
  let pathLen = 0;

  let nodes = 0;
  let deadline = 0;
  let aborted = false;

  // 马的 8 方向及对应马腿偏移（相对起点）
  const HORSE_STEPS = [
    [-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
    [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1],
  ];
  const ORTH_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const DIAG_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const ELE_DIRS = [[2, 2], [2, -2], [-2, 2], [-2, -2]];

  function createPositionFromBoard2D(board2D, turnStr) {
    const b = new Int8Array(BOARD_SIZE);
    let rk = -1, bk = -1;
    let hi = 0, lo = 0;
    let redScore = 0, blackScore = 0;
    let pieceCount = 0;

    for (let r = 0; r < ROWS; r++) {
      const row = board2D[r];
      if (!row) continue;
      for (let c = 0; c < COLS; c++) {
        const cell = row[c];
        if (!cell) continue;
        const num = TYPE_TO_NUM[cell.type];
        if (!num) continue;
        const p = cell.side === "R" ? num : -num;
        const sq = r * COLS + c;
        b[sq] = p;
        const idx = pieceToIdx(p);
        hi ^= Z_HI[idx][sq];
        lo ^= Z_LO[idx][sq];
        if (p === P_K) rk = sq;
        else if (p === -P_K) bk = sq;
        if (p > 0) redScore += PST_TOTAL[idx][sq];
        else blackScore += PST_TOTAL[idx][sq];
        pieceCount++;
      }
    }

    const side = turnStr === "B" ? -1 : 1;
    if (side === -1) {
      hi ^= Z_TURN_HI;
      lo ^= Z_TURN_LO;
    }

    return { b, side, rk, bk, hi, lo, redScore, blackScore, pieceCount };
  }

  function makeMove(pos, mv) {
    const fr = mv & 0x7f;
    const to = (mv >> 7) & 0x7f;
    const p = pos.b[fr];
    const cap = pos.b[to];
    const pIdx = pieceToIdx(p);

    // 移除起点棋子
    pos.hi ^= Z_HI[pIdx][fr];
    pos.lo ^= Z_LO[pIdx][fr];
    if (p > 0) pos.redScore -= PST_TOTAL[pIdx][fr];
    else pos.blackScore -= PST_TOTAL[pIdx][fr];

    // 若吃子，移除终点棋子
    if (cap !== EMPTY) {
      const cIdx = pieceToIdx(cap);
      pos.hi ^= Z_HI[cIdx][to];
      pos.lo ^= Z_LO[cIdx][to];
      if (cap > 0) pos.redScore -= PST_TOTAL[cIdx][to];
      else pos.blackScore -= PST_TOTAL[cIdx][to];
      pos.pieceCount--;
      if (cap === P_K) pos.rk = -1;
      else if (cap === -P_K) pos.bk = -1;
    }

    // 放入终点
    pos.b[fr] = EMPTY;
    pos.b[to] = p;
    pos.hi ^= Z_HI[pIdx][to];
    pos.lo ^= Z_LO[pIdx][to];
    if (p > 0) {
      pos.redScore += PST_TOTAL[pIdx][to];
      if (p === P_K) pos.rk = to;
    } else {
      pos.blackScore += PST_TOTAL[pIdx][to];
      if (p === -P_K) pos.bk = to;
    }

    pos.side = -pos.side;
    pos.hi ^= Z_TURN_HI;
    pos.lo ^= Z_TURN_LO;
    return cap;
  }

  function unmakeMove(pos, mv, cap) {
    const fr = mv & 0x7f;
    const to = (mv >> 7) & 0x7f;
    const p = pos.b[to];
    const pIdx = pieceToIdx(p);

    pos.side = -pos.side;
    pos.hi ^= Z_TURN_HI;
    pos.lo ^= Z_TURN_LO;

    pos.hi ^= Z_HI[pIdx][to];
    pos.lo ^= Z_LO[pIdx][to];
    if (p > 0) {
      pos.redScore -= PST_TOTAL[pIdx][to];
      if (p === P_K) pos.rk = fr;
    } else {
      pos.blackScore -= PST_TOTAL[pIdx][to];
      if (p === -P_K) pos.bk = fr;
    }

    pos.b[fr] = p;
    pos.b[to] = cap;
    pos.hi ^= Z_HI[pIdx][fr];
    pos.lo ^= Z_LO[pIdx][fr];
    if (p > 0) pos.redScore += PST_TOTAL[pIdx][fr];
    else pos.blackScore += PST_TOTAL[pIdx][fr];

    if (cap !== EMPTY) {
      const cIdx = pieceToIdx(cap);
      pos.hi ^= Z_HI[cIdx][to];
      pos.lo ^= Z_LO[cIdx][to];
      if (cap > 0) {
        pos.redScore += PST_TOTAL[cIdx][to];
        if (cap === P_K) pos.rk = to;
      } else {
        pos.blackScore += PST_TOTAL[cIdx][to];
        if (cap === -P_K) pos.bk = to;
      }
      pos.pieceCount++;
    }
  }

  function kingsFacing(pos) {
    const rk = pos.rk, bk = pos.bk;
    if (rk < 0 || bk < 0) return false;
    const rc = rk % COLS, bc = bk % COLS;
    if (rc !== bc) return false;
    const b = pos.b;
    for (let sq = bk + COLS; sq < rk; sq += COLS) {
      if (b[sq] !== EMPTY) return false;
    }
    return true;
  }

  // 检查 side 的将/帅是否正在被攻击（含将帅照面）
  function isInCheck(pos, side) {
    const kingSq = side === 1 ? pos.rk : pos.bk;
    if (kingSq < 0) return true;
    const enemyKingSq = side === 1 ? pos.bk : pos.rk;
    if (enemyKingSq < 0) return false;

    const b = pos.b;
    const kr = (kingSq / COLS) | 0;
    const kc = kingSq % COLS;
    const opp = -side;

    // 1. 将帅照面
    if (kc === enemyKingSq % COLS) {
      const top = kingSq < enemyKingSq ? kingSq : enemyKingSq;
      const bot = kingSq < enemyKingSq ? enemyKingSq : kingSq;
      let clear = true;
      for (let sq = top + COLS; sq < bot; sq += COLS) {
        if (b[sq] !== EMPTY) { clear = false; break; }
      }
      if (clear) return true;
    }

    const oppR = opp * P_R;
    const oppC = opp * P_C;
    const oppH = opp * P_H;
    const oppP = opp * P_P;

    // 2. 车 / 炮（四个正交方向）
    // 上
    let jumped = false;
    for (let r = kr - 1; r >= 0; r--) {
      const p = b[r * COLS + kc];
      if (p !== EMPTY) {
        if (!jumped) {
          if (p === oppR) return true;
          jumped = true;
        } else {
          if (p === oppC) return true;
          break;
        }
      }
    }
    // 下
    jumped = false;
    for (let r = kr + 1; r < ROWS; r++) {
      const p = b[r * COLS + kc];
      if (p !== EMPTY) {
        if (!jumped) {
          if (p === oppR) return true;
          jumped = true;
        } else {
          if (p === oppC) return true;
          break;
        }
      }
    }
    // 左
    jumped = false;
    for (let c = kc - 1; c >= 0; c--) {
      const p = b[kr * COLS + c];
      if (p !== EMPTY) {
        if (!jumped) {
          if (p === oppR) return true;
          jumped = true;
        } else {
          if (p === oppC) return true;
          break;
        }
      }
    }
    // 右
    jumped = false;
    for (let c = kc + 1; c < COLS; c++) {
      const p = b[kr * COLS + c];
      if (p !== EMPTY) {
        if (!jumped) {
          if (p === oppR) return true;
          jumped = true;
        } else {
          if (p === oppC) return true;
          break;
        }
      }
    }

    // 3. 马（马脚相对目标格即为 (sign(dr), sign(dc))）
    for (let i = 0; i < 8; i++) {
      const st = HORSE_STEPS[i];
      const hr = kr + st[0];
      const hc = kc + st[1];
      if (hr < 0 || hr >= ROWS || hc < 0 || hc >= COLS) continue;
      if (b[hr * COLS + hc] !== oppH) continue;
      const lr = kr + (st[0] > 0 ? 1 : -1);
      const lc = kc + (st[1] > 0 ? 1 : -1);
      if (b[lr * COLS + lc] === EMPTY) return true;
    }

    // 4. 兵/卒（敌兵正向或过河横向）
    // 若己方为红(1)，敌方为黑(-1)向下走，黑卒在 (kr-1, kc) 或过河后左右 (kr, kc±1)
    const pawnRow = kr - side;
    if (pawnRow >= 0 && pawnRow < ROWS && b[pawnRow * COLS + kc] === oppP) return true;
    const oppCrossed = opp === 1 ? kr <= 4 : kr >= 5;
    if (oppCrossed) {
      if (kc > 0 && b[kr * COLS + kc - 1] === oppP) return true;
      if (kc < COLS - 1 && b[kr * COLS + kc + 1] === oppP) return true;
    }

    return false;
  }

  function genPseudoMoves(pos, side, out, capturesOnly) {
    const b = pos.b;
    let count = 0;
    const isRed = side === 1;
    const rMinPalace = isRed ? 7 : 0;
    const rMaxPalace = isRed ? 9 : 2;
    const rMinEle = isRed ? 5 : 0;
    const rMaxEle = isRed ? 9 : 4;
    const pawnDir = isRed ? -1 : 1;

    for (let sq = 0; sq < BOARD_SIZE; sq++) {
      const p = b[sq];
      if (p === EMPTY || (p > 0 ? 1 : -1) !== side) continue;
      const t = p > 0 ? p : -p;
      const r = (sq / COLS) | 0;
      const c = sq % COLS;

      if (t === P_K) {
        for (let i = 0; i < 4; i++) {
          const nr = r + ORTH_DIRS[i][0];
          const nc = c + ORTH_DIRS[i][1];
          if (nr < rMinPalace || nr > rMaxPalace || nc < 3 || nc > 5) continue;
          const nsq = nr * COLS + nc;
          const dst = b[nsq];
          if (dst !== EMPTY && (dst > 0 ? 1 : -1) === side) continue;
          if (capturesOnly && dst === EMPTY) continue;
          out[count++] = packMove(sq, nsq, dst);
        }
      } else if (t === P_A) {
        for (let i = 0; i < 4; i++) {
          const nr = r + DIAG_DIRS[i][0];
          const nc = c + DIAG_DIRS[i][1];
          if (nr < rMinPalace || nr > rMaxPalace || nc < 3 || nc > 5) continue;
          const nsq = nr * COLS + nc;
          const dst = b[nsq];
          if (dst !== EMPTY && (dst > 0 ? 1 : -1) === side) continue;
          if (capturesOnly && dst === EMPTY) continue;
          out[count++] = packMove(sq, nsq, dst);
        }
      } else if (t === P_E) {
        for (let i = 0; i < 4; i++) {
          const dr = ELE_DIRS[i][0], dc = ELE_DIRS[i][1];
          const nr = r + dr, nc = c + dc;
          if (nr < rMinEle || nr > rMaxEle || nc < 0 || nc >= COLS) continue;
          if (b[(r + (dr >> 1)) * COLS + (c + (dc >> 1))] !== EMPTY) continue;
          const nsq = nr * COLS + nc;
          const dst = b[nsq];
          if (dst !== EMPTY && (dst > 0 ? 1 : -1) === side) continue;
          if (capturesOnly && dst === EMPTY) continue;
          out[count++] = packMove(sq, nsq, dst);
        }
      } else if (t === P_H) {
        for (let i = 0; i < 8; i++) {
          const st = HORSE_STEPS[i];
          const nr = r + st[0], nc = c + st[1];
          if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
          if (b[(r + st[2]) * COLS + (c + st[3])] !== EMPTY) continue;
          const nsq = nr * COLS + nc;
          const dst = b[nsq];
          if (dst !== EMPTY && (dst > 0 ? 1 : -1) === side) continue;
          if (capturesOnly && dst === EMPTY) continue;
          out[count++] = packMove(sq, nsq, dst);
        }
      } else if (t === P_R) {
        for (let i = 0; i < 4; i++) {
          const dr = ORTH_DIRS[i][0], dc = ORTH_DIRS[i][1];
          let nr = r + dr, nc = c + dc;
          while (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS) {
            const nsq = nr * COLS + nc;
            const dst = b[nsq];
            if (dst === EMPTY) {
              if (!capturesOnly) out[count++] = packMove(sq, nsq, EMPTY);
            } else {
              if ((dst > 0 ? 1 : -1) !== side) out[count++] = packMove(sq, nsq, dst);
              break;
            }
            nr += dr;
            nc += dc;
          }
        }
      } else if (t === P_C) {
        for (let i = 0; i < 4; i++) {
          const dr = ORTH_DIRS[i][0], dc = ORTH_DIRS[i][1];
          let nr = r + dr, nc = c + dc;
          let jumped = false;
          while (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS) {
            const nsq = nr * COLS + nc;
            const dst = b[nsq];
            if (!jumped) {
              if (dst === EMPTY) {
                if (!capturesOnly) out[count++] = packMove(sq, nsq, EMPTY);
              } else {
                jumped = true;
              }
            } else if (dst !== EMPTY) {
              if ((dst > 0 ? 1 : -1) !== side) out[count++] = packMove(sq, nsq, dst);
              break;
            }
            nr += dr;
            nc += dc;
          }
        }
      } else if (t === P_P) {
        const nr = r + pawnDir;
        if (nr >= 0 && nr < ROWS) {
          const nsq = nr * COLS + c;
          const dst = b[nsq];
          if (dst === EMPTY) {
            if (!capturesOnly) out[count++] = packMove(sq, nsq, EMPTY);
          } else if ((dst > 0 ? 1 : -1) !== side) {
            out[count++] = packMove(sq, nsq, dst);
          }
        }
        const crossed = isRed ? r <= 4 : r >= 5;
        if (crossed) {
          if (c > 0) {
            const nsq = sq - 1;
            const dst = b[nsq];
            if (dst === EMPTY) {
              if (!capturesOnly) out[count++] = packMove(sq, nsq, EMPTY);
            } else if ((dst > 0 ? 1 : -1) !== side) {
              out[count++] = packMove(sq, nsq, dst);
            }
          }
          if (c < COLS - 1) {
            const nsq = sq + 1;
            const dst = b[nsq];
            if (dst === EMPTY) {
              if (!capturesOnly) out[count++] = packMove(sq, nsq, EMPTY);
            } else if ((dst > 0 ? 1 : -1) !== side) {
              out[count++] = packMove(sq, nsq, dst);
            }
          }
        }
      }
    }
    return count;
  }

  function evaluate(pos) {
    // 相对当前走子方视角
    let score = pos.redScore - pos.blackScore;

    // 轻微的士象全稳固加成与双车联动提示
    const b = pos.b;
    let rA = 0, bA = 0, rR = 0, bR = 0, rC = 0, bC = 0;
    for (let sq = 0; sq < BOARD_SIZE; sq++) {
      const p = b[sq];
      if (p === P_A) rA++;
      else if (p === -P_A) bA++;
      else if (p === P_R) rR++;
      else if (p === -P_R) bR++;
      else if (p === P_C) rC++;
      else if (p === -P_C) bC++;
    }
    if (rA === 2 && (bR > 0 || bC > 0)) score += 14;
    if (bA === 2 && (rR > 0 || rC > 0)) score -= 14;
    if (rR === 2) score += 18;
    if (bR === 2) score -= 18;

    return pos.side === 1 ? score + 6 : -score + 6;
  }

  function isRepetition(hi, lo) {
    // 从后向前跳 2 步检查同走子方重复局面
    for (let i = pathLen - 2; i >= 0; i -= 2) {
      if (pathKeyHi[i] === hi && pathKeyLo[i] === lo) return true;
    }
    return false;
  }

  function scoreMoves(pos, moves, scores, count, ttMv, ply) {
    const b = pos.b;
    const hArr = history[pos.side === 1 ? 0 : 1];
    const k0 = killers[ply][0];
    const k1 = killers[ply][1];

    for (let i = 0; i < count; i++) {
      const mv = moves[i];
      if (mv === ttMv) {
        scores[i] = 1000000;
        continue;
      }
      const cap = moveCap(mv);
      if (cap !== EMPTY) {
        const att = b[mv & 0x7f];
        const vVal = PIECE_VALUES[cap > 0 ? cap : -cap];
        const aVal = PIECE_VALUES[att > 0 ? att : -att];
        scores[i] = 100000 + vVal * 16 - aVal;
      } else if (mv === k0) {
        scores[i] = 90000;
      } else if (mv === k1) {
        scores[i] = 80000;
      } else {
        const fr = mv & 0x7f;
        const to = (mv >> 7) & 0x7f;
        const hs = hArr[fr * BOARD_SIZE + to];
        scores[i] = hs > 70000 ? 70000 : hs;
      }
    }
  }

  function pickNextMove(moves, scores, startIdx, count) {
    let bestIdx = startIdx;
    let bestScore = scores[startIdx];
    for (let i = startIdx + 1; i < count; i++) {
      if (scores[i] > bestScore) {
        bestScore = scores[i];
        bestIdx = i;
      }
    }
    if (bestIdx !== startIdx) {
      const tm = moves[startIdx]; moves[startIdx] = moves[bestIdx]; moves[bestIdx] = tm;
      const ts = scores[startIdx]; scores[startIdx] = scores[bestIdx]; scores[bestIdx] = ts;
    }
    return moves[startIdx];
  }

  function quiescence(pos, alpha, beta, ply) {
    nodes++;
    if ((nodes & 1023) === 0 && Date.now() >= deadline) {
      aborted = true;
      return 0;
    }
    if (ply >= MAX_PLY) return evaluate(pos);

    const inCheck = isInCheck(pos, pos.side);
    if (!inCheck) {
      const standPat = evaluate(pos);
      if (standPat >= beta) return beta;
      if (standPat > alpha) alpha = standPat;
    }

    const moves = moveBuf[ply];
    const scores = scoreBuf[ply];
    // 被将军时必须搜索全部合法解将步，避免漏算绝杀
    const count = genPseudoMoves(pos, pos.side, moves, !inCheck);
    scoreMoves(pos, moves, scores, count, 0, ply);

    let legalCount = 0;
    for (let i = 0; i < count; i++) {
      const mv = pickNextMove(moves, scores, i, count);
      const cap = makeMove(pos, mv);
      if (isInCheck(pos, -pos.side)) {
        unmakeMove(pos, mv, cap);
        continue;
      }
      legalCount++;
      const score = -quiescence(pos, -beta, -alpha, ply + 1);
      unmakeMove(pos, mv, cap);
      if (aborted) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }

    if (inCheck && legalCount === 0) {
      return -MATE_SCORE + ply;
    }
    return alpha;
  }

  function negamax(pos, depth, alpha, beta, ply, allowNull) {
    nodes++;
    if ((nodes & 1023) === 0 && Date.now() >= deadline) {
      aborted = true;
      return 0;
    }

    // 根外重复局面检测
    if (ply > 0 && isRepetition(pos.hi, pos.lo)) {
      return -15;
    }

    const inCheck = isInCheck(pos, pos.side);
    // 将军延伸
    if (inCheck && ply < MAX_PLY - 2) {
      depth += 1;
    }

    if (depth <= 0 || ply >= MAX_PLY - 1) {
      return quiescence(pos, alpha, beta, ply);
    }

    // 置换表查询
    const ttIdx = pos.lo & TT_MASK;
    let ttMv = 0;
    if (ttFlag[ttIdx] !== 0 && ttKeyHi[ttIdx] === pos.hi && ttKeyLo[ttIdx] === pos.lo) {
      ttMv = ttMove[ttIdx];
      if (ttDepth[ttIdx] >= depth && ply > 0) {
        let s = ttScore[ttIdx];
        if (s > MATE_THRESHOLD) s -= ply;
        else if (s < -MATE_THRESHOLD) s += ply;
        const flag = ttFlag[ttIdx];
        if (flag === TT_EXACT) return s;
        if (flag === TT_LOWER && s >= beta) return s;
        if (flag === TT_UPPER && s <= alpha) return s;
      }
    }

    // 空步裁剪（仅中局子力充足且未被将军时使用，防残局无步逼和误判）
    if (allowNull && !inCheck && ply > 0 && depth >= 3 && pos.pieceCount >= 14 && beta < MATE_THRESHOLD) {
      const staticEval = evaluate(pos);
      if (staticEval >= beta) {
        pos.side = -pos.side;
        pos.hi ^= Z_TURN_HI;
        pos.lo ^= Z_TURN_LO;
        pathKeyHi[pathLen] = pos.hi;
        pathKeyLo[pathLen] = pos.lo;
        pathLen++;
        const R = depth >= 6 ? 3 : 2;
        const nullScore = -negamax(pos, depth - 1 - R, -beta, -beta + 1, ply + 1, false);
        pathLen--;
        pos.side = -pos.side;
        pos.hi ^= Z_TURN_HI;
        pos.lo ^= Z_TURN_LO;
        if (aborted) return 0;
        if (nullScore >= beta && nullScore < MATE_THRESHOLD) {
          return beta;
        }
      }
    }

    const origAlpha = alpha;
    const moves = moveBuf[ply];
    const scores = scoreBuf[ply];
    const count = genPseudoMoves(pos, pos.side, moves, false);
    scoreMoves(pos, moves, scores, count, ttMv, ply);

    let bestScore = -INF;
    let bestMove = 0;
    let legalCount = 0;

    for (let i = 0; i < count; i++) {
      const mv = pickNextMove(moves, scores, i, count);
      const isCap = moveCap(mv) !== EMPTY;
      const cap = makeMove(pos, mv);
      if (isInCheck(pos, -pos.side)) {
        unmakeMove(pos, mv, cap);
        continue;
      }
      legalCount++;

      pathKeyHi[pathLen] = pos.hi;
      pathKeyLo[pathLen] = pos.lo;
      pathLen++;

      let score;
      if (legalCount === 1) {
        score = -negamax(pos, depth - 1, -beta, -alpha, ply + 1, true);
      } else {
        // 温和 LMR（后置安静步）
        let reduction = 0;
        if (!inCheck && !isCap && depth >= 3 && legalCount >= 5 && !isInCheck(pos, pos.side)) {
          reduction = legalCount >= 10 && depth >= 4 ? 2 : 1;
        }
        score = -negamax(pos, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true);
        if (!aborted && score > alpha && (reduction > 0 || score < beta)) {
          score = -negamax(pos, depth - 1, -beta, -alpha, ply + 1, true);
        }
      }

      pathLen--;
      unmakeMove(pos, mv, cap);
      if (aborted) return 0;

      if (score > bestScore) {
        bestScore = score;
        bestMove = mv;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) {
            if (!isCap) {
              if (killers[ply][0] !== mv) {
                killers[ply][1] = killers[ply][0];
                killers[ply][0] = mv;
              }
              const hArr = history[pos.side === 1 ? 0 : 1];
              const hIdx = (mv & 0x7f) * BOARD_SIZE + ((mv >> 7) & 0x7f);
              const nextH = hArr[hIdx] + depth * depth;
              hArr[hIdx] = nextH > 65000 ? 65000 : nextH;
            }
            break;
          }
        }
      }
    }

    // 无合法走法：象棋中绝杀与困毙均判负
    if (legalCount === 0) {
      return -MATE_SCORE + ply;
    }

    // 写入置换表
    let storeScore = bestScore;
    if (storeScore > MATE_THRESHOLD) storeScore += ply;
    else if (storeScore < -MATE_THRESHOLD) storeScore -= ply;
    let flag = TT_EXACT;
    if (bestScore <= origAlpha) flag = TT_UPPER;
    else if (bestScore >= beta) flag = TT_LOWER;

    if (ttFlag[ttIdx] === 0 || depth >= ttDepth[ttIdx] || ttKeyHi[ttIdx] !== pos.hi || ttKeyLo[ttIdx] !== pos.lo) {
      ttKeyHi[ttIdx] = pos.hi;
      ttKeyLo[ttIdx] = pos.lo;
      ttDepth[ttIdx] = depth;
      ttFlag[ttIdx] = flag;
      ttScore[ttIdx] = storeScore;
      ttMove[ttIdx] = bestMove;
    }

    return bestScore;
  }

  // 紧凑局面指纹（仅开局库匹配前 4 步使用）
  function compactKey(b, side) {
    let s = side === 1 ? "R:" : "B:";
    for (let i = 0; i < BOARD_SIZE; i++) {
      const p = b[i];
      if (p !== EMPTY) s += `${i}=${p},`;
    }
    return s;
  }

  // 预构建经典开局库（中炮、屏风马、顺炮、飞相局、仙人指路等）
  function initialBoard2D() {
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

  const OPENING_BOOK = new Map();
  function addBookLine(moves, replies) {
    const pos = createPositionFromBoard2D(initialBoard2D(), "R");
    for (const [fr, fc, tr, tc] of moves) {
      const mv = packMove(fr * COLS + fc, tr * COLS + tc, pos.b[tr * COLS + tc]);
      makeMove(pos, mv);
    }
    const key = compactKey(pos.b, pos.side);
    const list = OPENING_BOOK.get(key) || [];
    for (const rep of replies) list.push(rep);
    OPENING_BOOK.set(key, list);
  }

  // 红首着 炮二平五 -> 黑应 屏风马 / 顺炮 / 列炮
  addBookLine([[7, 7, 7, 4]], [[0, 7, 2, 6], [0, 1, 2, 2], [2, 7, 2, 4], [2, 1, 2, 4]]);
  // 红首着 炮八平五 -> 黑应 屏风马 / 顺炮
  addBookLine([[7, 1, 7, 4]], [[0, 1, 2, 2], [0, 7, 2, 6], [2, 1, 2, 4], [2, 7, 2, 4]]);
  // 红 炮二平五 马8进7 马二进三 -> 黑 卒7进1 / 车9平8 / 马2进3
  addBookLine([[7, 7, 7, 4], [0, 7, 2, 6], [9, 7, 7, 6]], [[0, 1, 2, 2], [3, 6, 4, 6], [0, 8, 0, 7]]);
  // 红 炮八平五 马2进3 马八进七 -> 黑 马8进7 / 卒3进1 / 车1平2
  addBookLine([[7, 1, 7, 4], [0, 1, 2, 2], [9, 1, 7, 2]], [[0, 7, 2, 6], [3, 2, 4, 2], [0, 0, 0, 1]]);
  // 红 炮二平五 马2进3 马二进三 -> 黑 马8进7（屏风马）
  addBookLine([[7, 7, 7, 4], [0, 1, 2, 2], [9, 7, 7, 6]], [[0, 7, 2, 6], [0, 0, 0, 1]]);
  // 红 炮二平五 炮8平5 马二进三 -> 黑 马8进7
  addBookLine([[7, 7, 7, 4], [2, 7, 2, 4], [9, 7, 7, 6]], [[0, 7, 2, 6], [0, 1, 2, 2]]);
  // 红 飞相局 相三进五 / 相七进五 -> 黑 中炮 / 卒底炮 / 马
  addBookLine([[9, 6, 7, 4]], [[2, 1, 2, 4], [2, 7, 2, 4], [0, 7, 2, 6], [3, 6, 4, 6]]);
  addBookLine([[9, 2, 7, 4]], [[2, 7, 2, 4], [2, 1, 2, 4], [0, 1, 2, 2], [3, 2, 4, 2]]);
  // 红 仙人指路 兵三进一 / 兵七进一
  addBookLine([[6, 6, 5, 6]], [[3, 6, 4, 6], [2, 1, 2, 2], [0, 7, 2, 6], [2, 7, 2, 4]]);
  addBookLine([[6, 2, 5, 2]], [[3, 2, 4, 2], [2, 7, 2, 6], [0, 1, 2, 2], [2, 1, 2, 4]]);
  // 红 起马 马二进三 / 马八进七
  addBookLine([[9, 7, 7, 6]], [[3, 6, 4, 6], [0, 7, 2, 6], [2, 1, 2, 4]]);
  addBookLine([[9, 1, 7, 2]], [[3, 2, 4, 2], [0, 1, 2, 2], [2, 7, 2, 4]]);
  // 红先开局（沙盘红先等）
  addBookLine([], [[7, 7, 7, 4], [7, 1, 7, 4], [9, 6, 7, 4], [6, 6, 5, 6]]);

  function unpackToObj(mv) {
    const frSq = mv & 0x7f;
    const toSq = (mv >> 7) & 0x7f;
    return {
      fr: (frSq / COLS) | 0,
      fc: frSq % COLS,
      tr: (toSq / COLS) | 0,
      tc: toSq % COLS,
    };
  }

  function genLegalMovesPacked(pos) {
    const raw = new Int32Array(128);
    const count = genPseudoMoves(pos, pos.side, raw, false);
    const legal = [];
    for (let i = 0; i < count; i++) {
      const mv = raw[i];
      const cap = makeMove(pos, mv);
      if (!isInCheck(pos, -pos.side)) legal.push(mv);
      unmakeMove(pos, mv, cap);
    }
    return legal;
  }

  function pickBestMove(board2D, turnStr, options) {
    const started = Date.now();
    const opts = options || {};
    const diffNum = Math.min(4, Math.max(1, Number(opts.difficulty) || 3));
    const cfg = DIFF_CONFIG[diffNum];
    const timeLimitMs = typeof opts.timeLimitMs === "number" && opts.timeLimitMs > 0
      ? opts.timeLimitMs
      : cfg.timeMs;

    const pos = createPositionFromBoard2D(board2D, turnStr);
    const legalMoves = genLegalMovesPacked(pos);
    if (legalMoves.length === 0) {
      return { move: null, score: -MATE_SCORE, depth: 0, nodes: 0, elapsedMs: Date.now() - started, book: false };
    }
    if (legalMoves.length === 1) {
      return { move: unpackToObj(legalMoves[0]), score: 0, depth: 1, nodes: 1, elapsedMs: Date.now() - started, book: false };
    }

    // 尝试开局库
    if (cfg.useBook) {
      const bKey = compactKey(pos.b, pos.side);
      const bookCandidates = OPENING_BOOK.get(bKey);
      if (bookCandidates && bookCandidates.length) {
        const valid = [];
        for (const [fr, fc, tr, tc] of bookCandidates) {
          const frSq = fr * COLS + fc;
          const toSq = tr * COLS + tc;
          const mv = legalMoves.find((m) => (m & 0x7f) === frSq && ((m >> 7) & 0x7f) === toSq);
          if (mv !== undefined) valid.push(mv);
        }
        if (valid.length > 0) {
          const picked = valid[Math.floor(Math.random() * valid.length)];
          return {
            move: unpackToObj(picked),
            score: 0,
            depth: 0,
            nodes: 0,
            elapsedMs: Date.now() - started,
            book: true,
          };
        }
      }
    }

    // 准备搜索状态
    nodes = 0;
    aborted = false;
    deadline = started + timeLimitMs;
    for (let i = 0; i < killers.length; i++) {
      killers[i][0] = 0;
      killers[i][1] = 0;
    }
    // 历史表温和衰减而非清零，便于残局复用
    for (let s = 0; s < 2; s++) {
      const arr = history[s];
      for (let i = 0; i < arr.length; i++) arr[i] >>= 1;
    }

    // 填充历史局面哈希（最多 40 步）
    pathLen = 0;
    if (Array.isArray(opts.recentKeys)) {
      const recent = opts.recentKeys.slice(-40);
      for (const pair of recent) {
        if (Array.isArray(pair) && pair.length === 2 && pathLen < 200) {
          pathKeyHi[pathLen] = pair[0] | 0;
          pathKeyLo[pathLen] = pair[1] | 0;
          pathLen++;
        }
      }
    }
    pathKeyHi[pathLen] = pos.hi;
    pathKeyLo[pathLen] = pos.lo;
    pathLen++;

    let bestMove = legalMoves[0];
    let bestScore = -INF;
    let completedDepth = 0;
    let lastRootScored = [];

    for (let depth = 1; depth <= cfg.maxDepth; depth++) {
      const rootScored = [];
      let alpha = -INF;
      const beta = INF;
      // 优先搜索上一迭代的最佳步
      legalMoves.sort((a, b) => (a === bestMove ? -1 : b === bestMove ? 1 : 0));

      let iterBestMove = legalMoves[0];
      let iterBestScore = -INF;

      for (let i = 0; i < legalMoves.length; i++) {
        const mv = legalMoves[i];
        const cap = makeMove(pos, mv);
        pathKeyHi[pathLen] = pos.hi;
        pathKeyLo[pathLen] = pos.lo;
        pathLen++;

        let score;
        if (i === 0) {
          score = -negamax(pos, depth - 1, -beta, -alpha, 1, true);
        } else {
          score = -negamax(pos, depth - 1, -alpha - 1, -alpha, 1, true);
          if (!aborted && score > alpha && score < beta) {
            score = -negamax(pos, depth - 1, -beta, -alpha, 1, true);
          }
        }

        pathLen--;
        unmakeMove(pos, mv, cap);

        if (aborted) break;

        rootScored.push({ mv, score });
        if (score > iterBestScore) {
          iterBestScore = score;
          iterBestMove = mv;
          if (score > alpha) alpha = score;
        }
        // 已找到必杀（绝杀）且接近根部，提前结束
        if (iterBestScore >= MATE_SCORE - 2 && depth >= 1) {
          break;
        }
      }

      if (aborted) break;

      bestMove = iterBestMove;
      bestScore = iterBestScore;
      completedDepth = depth;
      lastRootScored = rootScored;

      if (bestScore >= MATE_SCORE - 4) break;
      // 剩余时间不足 35% 时不再开启更深一层，避免无谓超时
      if (Date.now() - started > timeLimitMs * 0.65 && depth >= 2) break;
    }

    // 较低难度增加轻微随机性（绝杀或白捡大子时依然果断走最佳）
    if (cfg.noise > 0 && lastRootScored.length > 1 && bestScore < MATE_THRESHOLD) {
      lastRootScored.sort((a, b) => b.score - a.score);
      const topScore = lastRootScored[0].score;
      const pool = lastRootScored
        .filter((item) => item.score >= topScore - cfg.noise)
        .slice(0, cfg.topPool);
      if (pool.length > 1) {
        const chosen = pool[Math.floor(Math.random() * pool.length)];
        bestMove = chosen.mv;
        bestScore = chosen.score;
      }
    }

    return {
      move: unpackToObj(bestMove),
      score: bestScore,
      depth: completedDepth,
      nodes,
      elapsedMs: Date.now() - started,
      book: false,
    };
  }

  // 对外纯函数辅助（供测试与主线程降级复用）
  function genLegalMoves2D(board2D, turnStr) {
    const pos = createPositionFromBoard2D(board2D, turnStr);
    return genLegalMovesPacked(pos).map(unpackToObj);
  }

  function isInCheck2D(board2D, sideStr) {
    const pos = createPositionFromBoard2D(board2D, sideStr);
    return isInCheck(pos, sideStr === "B" ? -1 : 1);
  }

  function computeZobrist2D(board2D, turnStr) {
    const pos = createPositionFromBoard2D(board2D, turnStr);
    return [pos.hi, pos.lo];
  }

  function evaluate2D(board2D, turnStr) {
    const pos = createPositionFromBoard2D(board2D, turnStr);
    return evaluate(pos);
  }

  const api = {
    pickBestMove,
    genLegalMoves2D,
    isInCheck2D,
    computeZobrist2D,
    evaluate2D,
    clearTT,
    createPositionFromBoard2D,
    makeMove,
    unmakeMove,
    isInCheck,
    kingsFacing,
    genPseudoMoves,
    initialBoard2D,
    MATE_SCORE,
    DIFF_CONFIG,
  };

  if (typeof root !== "undefined" && root) {
    root.XiangqiEngine = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  // Web Worker 入口
  if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof window === "undefined") {
    self.onmessage = function (e) {
      const msg = e.data;
      if (!msg || msg.type !== "search") return;
      try {
        const res = pickBestMove(msg.board, msg.turn, {
          difficulty: msg.difficulty,
          timeLimitMs: msg.timeLimitMs,
          recentKeys: msg.recentKeys,
        });
        self.postMessage({
          id: msg.id,
          type: "result",
          move: res.move,
          score: res.score,
          depth: res.depth,
          nodes: res.nodes,
          elapsedMs: res.elapsedMs,
          book: res.book,
        });
      } catch (err) {
        self.postMessage({
          id: msg.id,
          type: "error",
          error: err && err.message ? err.message : String(err),
        });
      }
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
