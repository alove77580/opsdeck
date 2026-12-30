// 五子棋核心规则与 AI 引擎（双模式：Web Worker / 主线程脚本 & Node 测试导出）
(function (globalScope) {
  "use strict";

  const SIZE = 15;
  const CELLS = SIZE * SIZE;
  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const DIRS = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  const SCORE_FIVE = 10000000;
  const SCORE_OPEN_FOUR = 1000000;
  const SCORE_DOUBLE_THREAT = 400000;
  const SCORE_RUSH_FOUR = 18000;
  const SCORE_LIVE_THREE = 12000;
  const SCORE_SLEEP_THREE = 900;
  const SCORE_LIVE_TWO = 560;
  const SCORE_SLEEP_TWO = 75;
  const SCORE_INF = 200000000;

  const TT_SIZE = 1 << 18;
  const TT_MASK = TT_SIZE - 1;
  const TT_EXACT = 1;
  const TT_LOWER = 2;
  const TT_UPPER = 3;

  // 预计算 72 条长度 >= 5 的直线
  const LINES = [];
  (function buildLines() {
    for (let r = 0; r < SIZE; r++) {
      const line = new Uint8Array(SIZE);
      for (let c = 0; c < SIZE; c++) line[c] = r * SIZE + c;
      LINES.push(line);
    }
    for (let c = 0; c < SIZE; c++) {
      const line = new Uint8Array(SIZE);
      for (let r = 0; r < SIZE; r++) line[r] = r * SIZE + c;
      LINES.push(line);
    }
    // 主对角线 \
    for (let start = 0; start <= SIZE - 5; start++) {
      const len = SIZE - start;
      const line1 = new Uint8Array(len);
      for (let i = 0; i < len; i++) line1[i] = i * SIZE + (start + i);
      LINES.push(line1);
      if (start > 0) {
        const line2 = new Uint8Array(len);
        for (let i = 0; i < len; i++) line2[i] = (start + i) * SIZE + i;
        LINES.push(line2);
      }
    }
    // 副对角线 /
    for (let start = 4; start < SIZE; start++) {
      const len = start + 1;
      const line1 = new Uint8Array(len);
      for (let i = 0; i < len; i++) line1[i] = i * SIZE + (start - i);
      LINES.push(line1);
      if (start < SIZE - 1) {
        const off = SIZE - 1 - start;
        const line2 = new Uint8Array(len);
        for (let i = 0; i < len; i++) line2[i] = (off + i) * SIZE + (SIZE - 1 - i);
        LINES.push(line2);
      }
    }
  })();

  // 确定性 Zobrist 哈希表（双 32 位，避免 BigInt 分配开销）
  const ZOBRIST_HI = new Int32Array(CELLS * 3);
  const ZOBRIST_LO = new Int32Array(CELLS * 3);
  let TURN_HASH_HI = 0;
  let TURN_HASH_LO = 0;
  (function initZobrist() {
    let seed = 0x51a7c3d9;
    function nextU32() {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed | 0;
    }
    for (let i = 0; i < CELLS * 3; i++) {
      ZOBRIST_HI[i] = nextU32();
      ZOBRIST_LO[i] = nextU32();
    }
    TURN_HASH_HI = nextU32();
    TURN_HASH_LO = nextU32();
  })();

  // 复用静态评估和 TT 缓冲区（单线程/Worker 内安全）
  const ttKeyHi = new Int32Array(TT_SIZE);
  const ttKeyLo = new Int32Array(TT_SIZE);
  const ttDepth = new Int8Array(TT_SIZE);
  const ttFlag = new Uint8Array(TT_SIZE);
  const ttScore = new Int32Array(TT_SIZE);
  const ttBest = new Int16Array(TT_SIZE);
  const ttGen = new Uint8Array(TT_SIZE);
  let currentGen = 1;

  const winStampB = new Int32Array(CELLS);
  const winStampW = new Int32Array(CELLS);
  let evalStamp = 0;

  function toBoardArray(input) {
    if (input instanceof Uint8Array && input.length === CELLS) {
      return new Uint8Array(input);
    }
    const board = new Uint8Array(CELLS);
    if (!input) return board;
    if (Array.isArray(input) && Array.isArray(input[0])) {
      for (let r = 0; r < SIZE; r++) {
        const row = input[r];
        if (!row) continue;
        for (let c = 0; c < SIZE; c++) {
          board[r * SIZE + c] = row[c] === 1 ? BLACK : row[c] === 2 ? WHITE : EMPTY;
        }
      }
    } else if (input.length === CELLS) {
      for (let i = 0; i < CELLS; i++) {
        board[i] = input[i] === 1 ? BLACK : input[i] === 2 ? WHITE : EMPTY;
      }
    }
    return board;
  }

  function normalizeRule(rule) {
    if (rule === "exact" || rule === "renju") return rule;
    return "free";
  }

  function allowOverlineFor(color, rule) {
    return rule === "free" || (rule === "renju" && color === WHITE);
  }

  function countAxisSpan(board, r, c, dr, dc, color) {
    let neg = 0;
    let nr = r - dr;
    let nc = c - dc;
    while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === color) {
      neg++;
      nr -= dr;
      nc -= dc;
    }
    let pos = 0;
    nr = r + dr;
    nc = c + dc;
    while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === color) {
      pos++;
      nr += dr;
      nc += dc;
    }
    return { neg, pos, len: neg + pos + 1 };
  }

  function checkWin(board, r, c, color, rule) {
    const normRule = normalizeRule(rule);
    const allowOver = allowOverlineFor(color, normRule);
    for (let d = 0; d < 4; d++) {
      const dr = DIRS[d][0];
      const dc = DIRS[d][1];
      const span = countAxisSpan(board, r, c, dr, dc, color);
      if (allowOver ? span.len >= 5 : span.len === 5) {
        const cells = [];
        for (let step = -span.neg; step <= span.pos; step++) {
          cells.push([r + dr * step, c + dc * step]);
        }
        cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return cells;
      }
    }
    return null;
  }

  function isImmediateExactFive(board, r, c, dr, dc, color) {
    const span = countAxisSpan(board, r, c, dr, dc, color);
    return span.len === 5;
  }

  function isWinningPlacement(board, r, c, color, rule) {
    const idx = r * SIZE + c;
    if (board[idx] !== EMPTY) return false;
    const allowOver = allowOverlineFor(color, rule);
    board[idx] = color;
    let win = false;
    for (let d = 0; d < 4; d++) {
      const span = countAxisSpan(board, r, c, DIRS[d][0], DIRS[d][1], color);
      if (allowOver ? span.len >= 5 : span.len === 5) {
        win = true;
        break;
      }
    }
    board[idx] = EMPTY;
    return win;
  }

  function formsExactFiveContaining(board, er, ec, targetR, targetC, dr, dc) {
    const eIdx = er * SIZE + ec;
    board[eIdx] = BLACK;
    const span = countAxisSpan(board, er, ec, dr, dc, BLACK);
    board[eIdx] = EMPTY;
    if (span.len !== 5) return false;
    const delta = dr !== 0 ? (targetR - er) / dr : (targetC - ec) / dc;
    return delta >= -span.neg && delta <= span.pos;
  }

  // 连珠禁手判定（严格实现：恰五优先、长连、双四含单线双四、递归真实活三双三）
  function getForbiddenReason(board, r, c, depth) {
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return null;
    const idx = r * SIZE + c;
    if (board[idx] !== EMPTY) return null;
    const dLevel = depth || 0;
    if (dLevel > 8) return null;

    board[idx] = BLACK;

    // 1. 先检查恰五与长连；恰五绝对优先（同时形成长连/双四/双三也不算禁手）
    let hasOverline = false;
    const spans = [null, null, null, null];
    for (let d = 0; d < 4; d++) {
      const span = countAxisSpan(board, r, c, DIRS[d][0], DIRS[d][1], BLACK);
      if (span.len === 5) {
        board[idx] = EMPTY;
        return null;
      }
      if (span.len >= 6) hasOverline = true;
      spans[d] = span;
    }

    if (hasOverline) {
      board[idx] = EMPTY;
      return "overline";
    }

    // 2. 统计四（活四/冲四/跳四/单线双四）与真实活三
    let fourCount = 0;
    let threeCount = 0;

    for (let d = 0; d < 4; d++) {
      const dr = DIRS[d][0];
      const dc = DIRS[d][1];
      const span = spans[d];

      // 快速预过滤：该轴 ±4 范围内除自身外少于 2 个黑子不可能成四或活三
      let otherBlack = 0;
      for (let step = -4; step <= 4; step++) {
        if (step === 0) continue;
        const nr = r + dr * step;
        const nc = c + dc * step;
        if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === BLACK) {
          otherBlack++;
        }
      }
      if (otherBlack < 2) continue;

      let axisFours = 0;
      if (span.len === 4) {
        // 连续四子（活四或冲四均只计为 1 个四，且须至少一端能成恰五）
        const leftR = r - dr * (span.neg + 1);
        const leftC = c - dc * (span.neg + 1);
        const rightR = r + dr * (span.pos + 1);
        const rightC = c + dc * (span.pos + 1);

        let canFive = false;
        if (leftR >= 0 && leftR < SIZE && leftC >= 0 && leftC < SIZE && board[leftR * SIZE + leftC] === EMPTY) {
          const bLeftR = leftR - dr;
          const bLeftC = leftC - dc;
          if (bLeftR < 0 || bLeftR >= SIZE || bLeftC < 0 || bLeftC >= SIZE || board[bLeftR * SIZE + bLeftC] !== BLACK) {
            canFive = true;
          }
        }
        if (!canFive && rightR >= 0 && rightR < SIZE && rightC >= 0 && rightC < SIZE && board[rightR * SIZE + rightC] === EMPTY) {
          const bRightR = rightR + dr;
          const bRightC = rightC + dc;
          if (bRightR < 0 || bRightR >= SIZE || bRightC < 0 || bRightC >= SIZE || board[bRightR * SIZE + bRightC] !== BLACK) {
            canFive = true;
          }
        }
        if (canFive) axisFours = 1;
      } else {
        // 连续长度 < 4：每个能让本轴包含 (r,c) 形成恰五的空点对应一个独立跳四
        for (let step = -4; step <= 4; step++) {
          if (step === 0) continue;
          const er = r + dr * step;
          const ec = c + dc * step;
          if (er < 0 || er >= SIZE || ec < 0 || ec >= SIZE) continue;
          if (board[er * SIZE + ec] !== EMPTY) continue;
          if (formsExactFiveContaining(board, er, ec, r, c, dr, dc)) {
            axisFours++;
          }
        }
      }

      if (axisFours > 0) {
        fourCount += axisFours;
        if (fourCount >= 2) {
          board[idx] = EMPTY;
          return "double-four";
        }
        // 本轴已形成四，不会再独立形成活三
        continue;
      }

      // 真实活三判定：存在一个空点 e，落黑后在本轴形成包含 (r,c) 的合法活四，且 e 本身不是禁手
      for (let step = -4; step <= 4; step++) {
        if (step === 0) continue;
        const er = r + dr * step;
        const ec = c + dc * step;
        if (er < 0 || er >= SIZE || ec < 0 || ec >= SIZE) continue;
        const eIdx = er * SIZE + ec;
        if (board[eIdx] !== EMPTY) continue;

        board[eIdx] = BLACK;
        const eSpan = countAxisSpan(board, er, ec, dr, dc, BLACK);
        let isStraightFour = false;
        if (eSpan.len === 4) {
          const delta = dr !== 0 ? (r - er) / dr : (c - ec) / dc;
          if (delta >= -eSpan.neg && delta <= eSpan.pos) {
            const leftR = er - dr * (eSpan.neg + 1);
            const leftC = ec - dc * (eSpan.neg + 1);
            const rightR = er + dr * (eSpan.pos + 1);
            const rightC = ec + dc * (eSpan.pos + 1);
            const leftOk =
              leftR >= 0 && leftR < SIZE && leftC >= 0 && leftC < SIZE &&
              board[leftR * SIZE + leftC] === EMPTY &&
              (leftR - dr < 0 || leftR - dr >= SIZE || leftC - dc < 0 || leftC - dc >= SIZE ||
                board[(leftR - dr) * SIZE + (leftC - dc)] !== BLACK);
            const rightOk =
              rightR >= 0 && rightR < SIZE && rightC >= 0 && rightC < SIZE &&
              board[rightR * SIZE + rightC] === EMPTY &&
              (rightR + dr < 0 || rightR + dr >= SIZE || rightC + dc < 0 || rightC + dc >= SIZE ||
                board[(rightR + dr) * SIZE + (rightC + dc)] !== BLACK);
            if (leftOk && rightOk) isStraightFour = true;
          }
        }
        board[eIdx] = EMPTY;

        if (isStraightFour && getForbiddenReason(board, er, ec, dLevel + 1) === null) {
          threeCount++;
          break;
        }
      }
    }

    board[idx] = EMPTY;
    if (threeCount >= 2) return "double-three";
    return null;
  }

  function isForbidden(board, r, c) {
    return getForbiddenReason(board, r, c, 0) !== null;
  }

  function getForbiddenPoints(boardInput) {
    const board = toBoardArray(boardInput);
    const pts = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (board[r * SIZE + c] !== EMPTY) continue;
        // 快速过滤：周边 2 格无黑子不可能是禁手
        let nearBlack = 0;
        for (let dr = -2; dr <= 2 && nearBlack < 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === BLACK) {
              nearBlack++;
            }
          }
        }
        if (nearBlack < 2) continue;
        const reason = getForbiddenReason(board, r, c, 0);
        if (reason) pts.push({ r, c, reason });
      }
    }
    return pts;
  }

  // 计算某空点对指定颜色的局部棋型（用于候选排序、威胁分类与 VCF）
  function analyzePoint(board, r, c, color, rule) {
    const idx = r * SIZE + c;
    if (board[idx] !== EMPTY) {
      return { score: 0, isWin: false, liveFour: 0, rushFour: 0, liveThree: 0, sleepThree: 0, liveTwo: 0, rushFourEmpty: -1 };
    }
    const allowOver = allowOverlineFor(color, rule);
    let liveFour = 0;
    let rushFour = 0;
    let liveThree = 0;
    let sleepThree = 0;
    let liveTwo = 0;
    let sleepTwo = 0;
    let isWin = false;
    let rushFourEmpty = -1;

    board[idx] = color;

    for (let d = 0; d < 4; d++) {
      const dr = DIRS[d][0];
      const dc = DIRS[d][1];
      const span = countAxisSpan(board, r, c, dr, dc, color);
      if (allowOver ? span.len >= 5 : span.len === 5) {
        isWin = true;
        break;
      }
      if (!allowOver && span.len >= 6) {
        continue;
      }

      // 统计此轴上本着法造成的成五空点
      let winSpots = 0;
      let lastSpot = -1;
      if (span.len === 4) {
        const leftR = r - dr * (span.neg + 1);
        const leftC = c - dc * (span.neg + 1);
        const rightR = r + dr * (span.pos + 1);
        const rightC = c + dc * (span.pos + 1);
        if (leftR >= 0 && leftR < SIZE && leftC >= 0 && leftC < SIZE && board[leftR * SIZE + leftC] === EMPTY) {
          const ok = allowOver || leftR - dr < 0 || leftR - dr >= SIZE || leftC - dc < 0 || leftC - dc >= SIZE ||
            board[(leftR - dr) * SIZE + (leftC - dc)] !== color;
          if (ok) {
            winSpots++;
            lastSpot = leftR * SIZE + leftC;
          }
        }
        if (rightR >= 0 && rightR < SIZE && rightC >= 0 && rightC < SIZE && board[rightR * SIZE + rightC] === EMPTY) {
          const ok = allowOver || rightR + dr < 0 || rightR + dr >= SIZE || rightC + dc < 0 || rightC + dc >= SIZE ||
            board[(rightR + dr) * SIZE + (rightC + dc)] !== color;
          if (ok) {
            winSpots++;
            lastSpot = rightR * SIZE + rightC;
          }
        }
      } else {
        for (let step = -4; step <= 4; step++) {
          if (step === 0) continue;
          const er = r + dr * step;
          const ec = c + dc * step;
          if (er < 0 || er >= SIZE || ec < 0 || ec >= SIZE) continue;
          const eIdx = er * SIZE + ec;
          if (board[eIdx] !== EMPTY) continue;
          board[eIdx] = color;
          const eSpan = countAxisSpan(board, er, ec, dr, dc, color);
          board[eIdx] = EMPTY;
          const delta = dr !== 0 ? (r - er) / dr : (c - ec) / dc;
          if (delta >= -eSpan.neg && delta <= eSpan.pos && (allowOver ? eSpan.len >= 5 : eSpan.len === 5)) {
            winSpots++;
            lastSpot = eIdx;
          }
        }
      }

      if (winSpots >= 2) {
        liveFour++;
        continue;
      }
      if (winSpots === 1) {
        rushFour++;
        rushFourEmpty = lastSpot;
        continue;
      }

      // 检查活三（一步可成活四）
      let foundLiveThree = false;
      for (let step = -4; step <= 4; step++) {
        if (step === 0) continue;
        const er = r + dr * step;
        const ec = c + dc * step;
        if (er < 0 || er >= SIZE || ec < 0 || ec >= SIZE) continue;
        const eIdx = er * SIZE + ec;
        if (board[eIdx] !== EMPTY) continue;
        board[eIdx] = color;
        const eSpan = countAxisSpan(board, er, ec, dr, dc, color);
        let ok = false;
        if (eSpan.len === 4) {
          const delta = dr !== 0 ? (r - er) / dr : (c - ec) / dc;
          if (delta >= -eSpan.neg && delta <= eSpan.pos) {
            const leftR = er - dr * (eSpan.neg + 1);
            const leftC = ec - dc * (eSpan.neg + 1);
            const rightR = er + dr * (eSpan.pos + 1);
            const rightC = ec + dc * (eSpan.pos + 1);
            const leftOk = leftR >= 0 && leftR < SIZE && leftC >= 0 && leftC < SIZE &&
              board[leftR * SIZE + leftC] === EMPTY &&
              (allowOver || leftR - dr < 0 || leftR - dr >= SIZE || leftC - dc < 0 || leftC - dc >= SIZE ||
                board[(leftR - dr) * SIZE + (leftC - dc)] !== color);
            const rightOk = rightR >= 0 && rightR < SIZE && rightC >= 0 && rightC < SIZE &&
              board[rightR * SIZE + rightC] === EMPTY &&
              (allowOver || rightR + dr < 0 || rightR + dr >= SIZE || rightC + dc < 0 || rightC + dc >= SIZE ||
                board[(rightR + dr) * SIZE + (rightC + dc)] !== color);
            ok = leftOk && rightOk;
          }
        }
        board[eIdx] = EMPTY;
        if (ok) {
          foundLiveThree = true;
          break;
        }
      }

      if (foundLiveThree) {
        liveThree++;
        continue;
      }

      // 眠三 / 活二 / 眠二（基于包含中心的 5 格窗口）
      let bestWinCnt = 0;
      let hasOpenTwo = false;
      for (let start = -4; start <= 0; start++) {
        let stones = 0;
        let opp = 0;
        for (let k = 0; k < 5; k++) {
          const nr = r + dr * (start + k);
          const nc = c + dc * (start + k);
          if (nr < 0 || nr >= SIZE || nc < 0 || nc >= SIZE) {
            opp = 1;
            break;
          }
          const v = board[nr * SIZE + nc];
          if (v === color) stones++;
          else if (v !== EMPTY) {
            opp = 1;
            break;
          }
        }
        if (opp) continue;
        if (stones > bestWinCnt) bestWinCnt = stones;
        if (stones === 2) {
          const br1 = r + dr * (start - 1);
          const bc1 = c + dc * (start - 1);
          const br2 = r + dr * (start + 5);
          const bc2 = c + dc * (start + 5);
          const sR = r + dr * start;
          const sC = c + dc * start;
          const eR = r + dr * (start + 4);
          const eC = c + dc * (start + 4);
          if (
            board[sR * SIZE + sC] === EMPTY &&
            board[eR * SIZE + eC] === EMPTY &&
            br1 >= 0 && br1 < SIZE && bc1 >= 0 && bc1 < SIZE && board[br1 * SIZE + bc1] !== 3 - color &&
            br2 >= 0 && br2 < SIZE && bc2 >= 0 && bc2 < SIZE && board[br2 * SIZE + bc2] !== 3 - color
          ) {
            hasOpenTwo = true;
          }
        }
      }

      if (bestWinCnt >= 3) sleepThree++;
      else if (hasOpenTwo || (span.len === 2 &&
        r - dr * (span.neg + 1) >= 0 && r - dr * (span.neg + 1) < SIZE &&
        c - dc * (span.neg + 1) >= 0 && c - dc * (span.neg + 1) < SIZE &&
        r + dr * (span.pos + 1) >= 0 && r + dr * (span.pos + 1) < SIZE &&
        c + dc * (span.pos + 1) >= 0 && c + dc * (span.pos + 1) < SIZE &&
        board[(r - dr * (span.neg + 1)) * SIZE + (c - dc * (span.neg + 1))] === EMPTY &&
        board[(r + dr * (span.pos + 1)) * SIZE + (c + dc * (span.pos + 1))] === EMPTY)) {
        liveTwo++;
      } else if (bestWinCnt === 2) {
        sleepTwo++;
      }
    }

    board[idx] = EMPTY;

    if (isWin) {
      return { score: SCORE_FIVE, isWin: true, liveFour, rushFour, liveThree, sleepThree, liveTwo, rushFourEmpty };
    }

    let score =
      liveFour * SCORE_OPEN_FOUR +
      rushFour * SCORE_RUSH_FOUR +
      liveThree * SCORE_LIVE_THREE +
      sleepThree * SCORE_SLEEP_THREE +
      liveTwo * SCORE_LIVE_TWO +
      sleepTwo * SCORE_SLEEP_TWO;

    if (rushFour >= 2) score += SCORE_DOUBLE_THREAT;
    else if (rushFour >= 1 && liveThree >= 1) score += 260000;
    else if (liveThree >= 2) score += 90000;
    else if (liveThree >= 1 && sleepThree >= 1) score += 6000;

    return { score, isWin: false, liveFour, rushFour, liveThree, sleepThree, liveTwo, rushFourEmpty };
  }

  // 全盘静态评估（直接扫 72 条线 + 精确统计双方的成五威胁点）
  function evaluateBoard(board, sideToMove, rule) {
    evalStamp = (evalStamp + 1) | 0;
    if (evalStamp === 0) {
      winStampB.fill(0);
      winStampW.fill(0);
      evalStamp = 1;
    }
    const stamp = evalStamp;
    const allowOverB = allowOverlineFor(BLACK, rule);
    const allowOverW = allowOverlineFor(WHITE, rule);

    let winCountB = 0;
    let winCountW = 0;
    let scoreB = 0;
    let scoreW = 0;
    let live3B = 0;
    let live3W = 0;
    let sleep3B = 0;
    let sleep3W = 0;

    for (let li = 0; li < LINES.length; li++) {
      const line = LINES[li];
      const len = line.length;

      // 1. 扫描 5 格窗口检测四威胁（包括连四与跳四）与跳活三
      for (let i = 0; i <= len - 5; i++) {
        let cb = 0;
        let cw = 0;
        let emptyIdx = -1;
        for (let k = 0; k < 5; k++) {
          const p = line[i + k];
          const v = board[p];
          if (v === BLACK) cb++;
          else if (v === WHITE) cw++;
          else emptyIdx = p;
        }
        if (cb === 4 && cw === 0) {
          const before = i > 0 ? board[line[i - 1]] : -1;
          const after = i + 5 < len ? board[line[i + 5]] : -1;
          const exactOk = allowOverB || (before !== BLACK && after !== BLACK);
          if (exactOk && winStampB[emptyIdx] !== stamp) {
            winStampB[emptyIdx] = stamp;
            winCountB++;
          }
        } else if (cw === 4 && cb === 0) {
          const before = i > 0 ? board[line[i - 1]] : -1;
          const after = i + 5 < len ? board[line[i + 5]] : -1;
          const exactOk = allowOverW || (before !== WHITE && after !== WHITE);
          if (exactOk && winStampW[emptyIdx] !== stamp) {
            winStampW[emptyIdx] = stamp;
            winCountW++;
          }
        } else if (cb === 2 && cw === 0) {
          if (i > 0 && i + 5 < len && board[line[i]] === EMPTY && board[line[i + 4]] === EMPTY) {
            scoreB += 120;
          }
        } else if (cw === 2 && cb === 0) {
          if (i > 0 && i + 5 < len && board[line[i]] === EMPTY && board[line[i + 4]] === EMPTY) {
            scoreW += 120;
          }
        }
      }

      // 1b. 扫描 4 格窗口检测真正的跳活三（_X_XX_ 与 _XX_X_）
      for (let i = 1; i <= len - 5; i++) {
        if (board[line[i - 1]] !== EMPTY || board[line[i + 4]] !== EMPTY) continue;
        const p0 = board[line[i]];
        const p3 = board[line[i + 3]];
        if (p0 === EMPTY || p0 !== p3) continue;
        const p1 = board[line[i + 1]];
        const p2 = board[line[i + 2]];
        const isJump3 = (p1 === p0 && p2 === EMPTY) || (p1 === EMPTY && p2 === p0);
        if (!isJump3) continue;
        const l2 = i > 1 ? board[line[i - 2]] : -1;
        const r2 = i + 5 < len ? board[line[i + 5]] : -1;
        if (p0 === BLACK) {
          if (allowOverB || (l2 !== BLACK && r2 !== BLACK)) live3B++;
          else sleep3B++;
        } else {
          if (allowOverW || (l2 !== WHITE && r2 !== WHITE)) live3W++;
          else sleep3W++;
        }
      }

      // 2. 扫描连续棋子（连三、连二、死活边界）
      let i = 0;
      while (i < len) {
        const col = board[line[i]];
        if (col === EMPTY) {
          i++;
          continue;
        }
        let j = i + 1;
        while (j < len && board[line[j]] === col) j++;
        const cnt = j - i;
        const leftOpen = i > 0 && board[line[i - 1]] === EMPTY;
        const rightOpen = j < len && board[line[j]] === EMPTY;
        const open = (leftOpen ? 1 : 0) + (rightOpen ? 1 : 0);

        if (cnt === 3) {
          if (open === 2) {
            const l2 = i > 1 ? board[line[i - 2]] : -1;
            const r2 = j + 1 < len ? board[line[j + 1]] : -1;
            const allowOver = col === BLACK ? allowOverB : allowOverW;
            const canL = l2 === EMPTY && (allowOver || i <= 2 || board[line[i - 3]] !== col);
            const canR = r2 === EMPTY && (allowOver || j + 2 >= len || board[line[j + 2]] !== col);
            const lSafe = allowOver || l2 !== col;
            const rSafe = allowOver || r2 !== col;
            if ((canL || canR) && lSafe && rSafe) {
              if (col === BLACK) live3B++;
              else live3W++;
            } else if (canL || canR || l2 === EMPTY || r2 === EMPTY) {
              if (col === BLACK) sleep3B++;
              else sleep3W++;
            }
          } else if (open === 1) {
            const extOpen = leftOpen ? (i > 1 && board[line[i - 2]] === EMPTY) : (j + 1 < len && board[line[j + 1]] === EMPTY);
            if (extOpen) {
              if (col === BLACK) sleep3B++;
              else sleep3W++;
            }
          }
        } else if (cnt === 2) {
          if (open === 2) {
            const l2 = i > 1 && board[line[i - 2]] === EMPTY;
            const r2 = j + 1 < len && board[line[j + 1]] === EMPTY;
            if (l2 || r2) {
              if (col === BLACK) scoreB += SCORE_LIVE_TWO;
              else scoreW += SCORE_LIVE_TWO;
            }
          } else if (open === 1) {
            if (col === BLACK) scoreB += SCORE_SLEEP_TWO;
            else scoreW += SCORE_SLEEP_TWO;
          }
        }
        i = j;
      }
    }

    // 3. 结合先手节奏（tempo）进行战术剪裁
    const myWinSpots = sideToMove === BLACK ? winCountB : winCountW;
    const oppWinSpots = sideToMove === BLACK ? winCountW : winCountB;
    const myLive3 = sideToMove === BLACK ? live3B : live3W;
    const oppLive3 = sideToMove === BLACK ? live3W : live3B;

    if (myWinSpots >= 1) return SCORE_FIVE - 200;
    if (oppWinSpots >= 2) return -(SCORE_FIVE - 400);

    scoreB += winCountB * SCORE_RUSH_FOUR + live3B * SCORE_LIVE_THREE + sleep3B * SCORE_SLEEP_THREE;
    scoreW += winCountW * SCORE_RUSH_FOUR + live3W * SCORE_LIVE_THREE + sleep3W * SCORE_SLEEP_THREE;

    // 双方无必杀四时，先手活三或对手双活三给予强烈节奏加权
    if (oppWinSpots === 1) {
      // 对手有冲四，自己必须挡；自己先前的活三收益降低
      if (sideToMove === BLACK) scoreW += 16000;
      else scoreB += 16000;
    } else if (myLive3 >= 1 && oppLive3 === 0) {
      if (sideToMove === BLACK) scoreB += 22000;
      else scoreW += 22000;
    } else if (oppLive3 >= 2) {
      if (sideToMove === BLACK) scoreW += 36000;
      else scoreB += 36000;
    } else if (myLive3 >= 2) {
      if (sideToMove === BLACK) scoreB += 28000;
      else scoreW += 28000;
    }

    // 轻微中心控制加分
    for (let idx = 0; idx < CELLS; idx++) {
      const v = board[idx];
      if (v === EMPTY) continue;
      const r = (idx / SIZE) | 0;
      const c = idx % SIZE;
      const dist = Math.abs(r - 7) + Math.abs(c - 7);
      const pos = 14 - dist;
      if (v === BLACK) scoreB += pos;
      else scoreW += pos;
    }

    return sideToMove === BLACK ? scoreB - scoreW : scoreW - scoreB;
  }

  function computeHash(board, sideToMove) {
    let hi = 0;
    let lo = 0;
    for (let i = 0; i < CELLS; i++) {
      const v = board[i];
      if (v !== EMPTY) {
        const off = i * 3 + v;
        hi ^= ZOBRIST_HI[off];
        lo ^= ZOBRIST_LO[off];
      }
    }
    if (sideToMove === WHITE) {
      hi ^= TURN_HASH_HI;
      lo ^= TURN_HASH_LO;
    }
    return { hi, lo };
  }

  function ttLookup(hi, lo, depth, alpha, beta) {
    const slot = (lo ^ (hi >>> 1)) & TT_MASK;
    if (ttGen[slot] !== currentGen || ttKeyHi[slot] !== hi || ttKeyLo[slot] !== lo) {
      return { hit: false, best: -1, score: 0 };
    }
    const best = ttBest[slot];
    if (ttDepth[slot] >= depth) {
      const flag = ttFlag[slot];
      const sc = ttScore[slot];
      if (flag === TT_EXACT) return { hit: true, best, score: sc };
      if (flag === TT_LOWER && sc >= beta) return { hit: true, best, score: sc };
      if (flag === TT_UPPER && sc <= alpha) return { hit: true, best, score: sc };
    }
    return { hit: false, best, score: 0 };
  }

  function ttStore(hi, lo, depth, flag, score, best) {
    const slot = (lo ^ (hi >>> 1)) & TT_MASK;
    if (ttGen[slot] !== currentGen || depth >= ttDepth[slot] || flag === TT_EXACT) {
      ttKeyHi[slot] = hi;
      ttKeyLo[slot] = lo;
      ttDepth[slot] = depth;
      ttFlag[slot] = flag;
      ttScore[slot] = score;
      ttBest[slot] = best;
      ttGen[slot] = currentGen;
    }
  }

  // 生成距离已有棋子半径 2 内的候选点并按攻防战术排序
  function generateCandidates(board, color, rule, limit, ttBestIdx) {
    const opp = 3 - color;
    const myWins = [];
    const oppWins = [];
    const scored = [];
    let hasStone = false;

    for (let i = 0; i < CELLS; i++) {
      if (board[i] !== EMPTY) {
        hasStone = true;
        break;
      }
    }
    if (!hasStone) return [{ idx: 112, score: 1000 }];

    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const idx = r * SIZE + c;
        if (board[idx] !== EMPTY) continue;

        let near = false;
        for (let dr = -2; dr <= 2 && !near; dr++) {
          const nr = r + dr;
          if (nr < 0 || nr >= SIZE) continue;
          const rowOff = nr * SIZE;
          for (let dc = -2; dc <= 2; dc++) {
            const nc = c + dc;
            if (nc >= 0 && nc < SIZE && board[rowOff + nc] !== EMPTY) {
              near = true;
              break;
            }
          }
        }
        if (!near) continue;

        if (rule === "renju" && color === BLACK && getForbiddenReason(board, r, c, 0) !== null) {
          continue;
        }

        const atk = analyzePoint(board, r, c, color, rule);
        if (atk.isWin) {
          myWins.push({ idx, score: SCORE_FIVE, atk, def: null });
          continue;
        }
        const def = analyzePoint(board, r, c, opp, rule);
        if (def.isWin) {
          oppWins.push({ idx, score: SCORE_FIVE - 10, atk, def });
          continue;
        }

        let sc = atk.score * 1.12 + def.score * 0.96 + (14 - (Math.abs(r - 7) + Math.abs(c - 7))) * 2;
        if (idx === ttBestIdx) sc += 8000000;
        scored.push({ idx, score: sc, atk, def });
      }
    }

    if (myWins.length > 0) return myWins.slice(0, 1);
    if (oppWins.length > 0) return oppWins;

    scored.sort((a, b) => b.score - a.score);
    if (limit && scored.length > limit) {
      return scored.slice(0, limit);
    }
    return scored;
  }

  function findWinningSquares(board, color, rule) {
    const res = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const idx = r * SIZE + c;
        if (board[idx] !== EMPTY) continue;
        if (isWinningPlacement(board, r, c, color, rule)) {
          res.push(idx);
        }
      }
    }
    return res;
  }

  // VCF（连续冲四绝杀）求解器
  function solveVCF(board, attacker, maxDepth, rule, state, hashHi, hashLo) {
    if (maxDepth <= 0 || state.aborted) return -1;
    state.vcfNodes++;
    if ((state.vcfNodes & 255) === 0 && Date.now() >= state.deadline) {
      state.aborted = true;
      return -1;
    }
    if (state.vcfNodes > state.maxVcfNodes) return -1;

    const defender = 3 - attacker;

    // 检查是否已有直接成五
    const atkWins = findWinningSquares(board, attacker, rule);
    if (atkWins.length > 0) return atkWins[0];

    // 检查防守方是否已经威胁下一步成五
    const defWins = findWinningSquares(board, defender, rule);
    if (defWins.length > 0) {
      // 攻方只能试图在 defWins[0] 堵且反冲四（如果只有一个威胁点）
      if (defWins.length > 1) return -1;
      const bIdx = defWins[0];
      const br = (bIdx / SIZE) | 0;
      const bc = bIdx % SIZE;
      if (rule === "renju" && attacker === BLACK && getForbiddenReason(board, br, bc, 0) !== null) {
        return -1;
      }
      const info = analyzePoint(board, br, bc, attacker, rule);
      if (info.liveFour >= 1 || info.rushFour >= 2) {
        return bIdx;
      }
      if (info.rushFour === 1 && info.rushFourEmpty >= 0 && maxDepth >= 2) {
        const dIdx = info.rushFourEmpty;
        const dr = (dIdx / SIZE) | 0;
        const dc = dIdx % SIZE;
        board[bIdx] = attacker;
        if (rule === "renju" && defender === BLACK && getForbiddenReason(board, dr, dc, 0) !== null) {
          board[bIdx] = EMPTY;
          return bIdx;
        }
        board[dIdx] = defender;
        const sub = solveVCF(board, attacker, maxDepth - 2, rule, state,
          hashHi ^ ZOBRIST_HI[bIdx * 3 + attacker] ^ ZOBRIST_HI[dIdx * 3 + defender],
          hashLo ^ ZOBRIST_LO[bIdx * 3 + attacker] ^ ZOBRIST_LO[dIdx * 3 + defender]);
        board[dIdx] = EMPTY;
        board[bIdx] = EMPTY;
        if (sub >= 0) return bIdx;
      }
      return -1;
    }

    const vcfKey = `${hashHi}:${hashLo}:${maxDepth}`;
    if (state.vcfFail.has(vcfKey)) return -1;

    // 收集所有冲四/活四着法
    const forcing = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const idx = r * SIZE + c;
        if (board[idx] !== EMPTY) continue;
        let near = false;
        for (let dr = -2; dr <= 2 && !near; dr++) {
          const nr = r + dr;
          if (nr < 0 || nr >= SIZE) continue;
          const off = nr * SIZE;
          for (let dc = -2; dc <= 2; dc++) {
            const nc = c + dc;
            if (nc >= 0 && nc < SIZE && board[off + nc] !== EMPTY) {
              near = true;
              break;
            }
          }
        }
        if (!near) continue;
        if (rule === "renju" && attacker === BLACK && getForbiddenReason(board, r, c, 0) !== null) {
          continue;
        }
        const info = analyzePoint(board, r, c, attacker, rule);
        if (info.isWin) return idx;
        if (info.liveFour >= 1 || info.rushFour >= 2) {
          return idx;
        }
        if (info.rushFour === 1 && info.rushFourEmpty >= 0) {
          forcing.push({ idx, blockIdx: info.rushFourEmpty, score: info.liveThree * 1000 + info.sleepThree * 100 + info.liveTwo * 10 });
        }
      }
    }

    forcing.sort((a, b) => b.score - a.score);

    for (let i = 0; i < forcing.length; i++) {
      if (state.aborted) return -1;
      const move = forcing[i];
      const dIdx = move.blockIdx;
      const dr = (dIdx / SIZE) | 0;
      const dc = dIdx % SIZE;

      board[move.idx] = attacker;

      // 连珠规则：若唯一防点对黑棋为禁手，防守方无法落子，攻方直接获胜
      if (rule === "renju" && defender === BLACK && getForbiddenReason(board, dr, dc, 0) !== null) {
        board[move.idx] = EMPTY;
        return move.idx;
      }

      // 防守方被迫堵截同时反赢则该冲四无效
      if (isWinningPlacement(board, dr, dc, defender, rule)) {
        board[move.idx] = EMPTY;
        continue;
      }

      board[dIdx] = defender;
      const sub = solveVCF(
        board,
        attacker,
        maxDepth - 2,
        rule,
        state,
        hashHi ^ ZOBRIST_HI[move.idx * 3 + attacker] ^ ZOBRIST_HI[dIdx * 3 + defender],
        hashLo ^ ZOBRIST_LO[move.idx * 3 + attacker] ^ ZOBRIST_LO[dIdx * 3 + defender]
      );
      board[dIdx] = EMPTY;
      board[move.idx] = EMPTY;

      if (sub >= 0) return move.idx;
    }

    state.vcfFail.add(vcfKey);
    return -1;
  }

  function negamax(board, depth, alpha, beta, sideToMove, rule, state, hashHi, hashLo, ply) {
    if (state.aborted) return 0;
    state.nodes++;
    if ((state.nodes & 1023) === 0 && Date.now() >= state.deadline) {
      state.aborted = true;
      return 0;
    }

    const origAlpha = alpha;
    const tt = ttLookup(hashHi, hashLo, depth, alpha, beta);
    if (tt.hit) return tt.score;

    if (depth <= 0) {
      return evaluateBoard(board, sideToMove, rule);
    }

    const candLimit = depth >= 4 ? 13 : depth >= 2 ? 11 : 9;
    const cands = generateCandidates(board, sideToMove, rule, candLimit, tt.best);
    if (cands.length === 0) return 0;

    if (cands[0].atk && cands[0].atk.isWin) {
      return SCORE_FIVE - ply * 10;
    }

    let bestScore = -SCORE_INF;
    let bestMove = cands[0].idx;
    const opp = 3 - sideToMove;

    for (let i = 0; i < cands.length; i++) {
      const idx = cands[i].idx;
      board[idx] = sideToMove;
      const off = idx * 3 + sideToMove;
      const nextHi = hashHi ^ ZOBRIST_HI[off] ^ TURN_HASH_HI;
      const nextLo = hashLo ^ ZOBRIST_LO[off] ^ TURN_HASH_LO;

      let sc;
      if (i === 0) {
        sc = -negamax(board, depth - 1, -beta, -alpha, opp, rule, state, nextHi, nextLo, ply + 1);
      } else {
        // Principal Variation Search (PVS)
        sc = -negamax(board, depth - 1, -alpha - 1, -alpha, opp, rule, state, nextHi, nextLo, ply + 1);
        if (!state.aborted && sc > alpha && sc < beta) {
          sc = -negamax(board, depth - 1, -beta, -alpha, opp, rule, state, nextHi, nextLo, ply + 1);
        }
      }

      board[idx] = EMPTY;
      if (state.aborted) return 0;

      if (sc > bestScore) {
        bestScore = sc;
        bestMove = idx;
      }
      if (sc > alpha) {
        alpha = sc;
        if (alpha >= beta) break;
      }
    }

    let flag = TT_EXACT;
    if (bestScore <= origAlpha) flag = TT_UPPER;
    else if (bestScore >= beta) flag = TT_LOWER;
    ttStore(hashHi, hashLo, depth, flag, bestScore, bestMove);

    return bestScore;
  }

  function getDifficultyConfig(level) {
    switch (Number(level)) {
      case 1:
        return { maxDepth: 2, timeLimitMs: 120, vcfDepth: 0, noise: 220, topK: 3, rootLimit: 12 };
      case 2:
        return { maxDepth: 3, timeLimitMs: 250, vcfDepth: 0, noise: 24, topK: 1, rootLimit: 14 };
      case 4:
        return { maxDepth: 6, timeLimitMs: 1600, vcfDepth: 10, noise: 0, topK: 1, rootLimit: 16 };
      case 3:
      default:
        return { maxDepth: 4, timeLimitMs: 700, vcfDepth: 6, noise: 0, topK: 1, rootLimit: 15 };
    }
  }

  function pickOpeningMove(board, stoneCount, color, rule, level) {
    if (stoneCount === 0) return { r: 7, c: 7 };
    if (stoneCount === 1) {
      // 找到第一手位置，在其斜角/邻近应手（开局库）
      let br = 7;
      let bc = 7;
      for (let i = 0; i < CELLS; i++) {
        if (board[i] !== EMPTY) {
          br = (i / SIZE) | 0;
          bc = i % SIZE;
          break;
        }
      }
      const candidates = [];
      const diag = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
      const orth = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      const preferred = Number(level) >= 3 ? diag : diag.concat(orth);
      for (const [dr, dc] of preferred) {
        const nr = br + dr;
        const nc = bc + dc;
        if (nr >= 1 && nr < SIZE - 1 && nc >= 1 && nc < SIZE - 1 && board[nr * SIZE + nc] === EMPTY) {
          if (!(rule === "renju" && color === BLACK && getForbiddenReason(board, nr, nc, 0) !== null)) {
            candidates.push({ r: nr, c: nc });
          }
        }
      }
      if (candidates.length > 0) {
        return candidates[Math.floor(Math.random() * candidates.length)];
      }
    }
    return null;
  }

  function findBestMove(boardInput, colorInput, options) {
    const startMs = Date.now();
    const board = toBoardArray(boardInput);
    const color = colorInput === BLACK ? BLACK : WHITE;
    const opp = 3 - color;
    const rule = normalizeRule(options && options.rule);
    const level = options && options.level ? Number(options.level) : 3;
    const cfg = getDifficultyConfig(level);
    const timeLimitMs = (options && Number(options.timeLimitMs)) || cfg.timeLimitMs;
    const deadline = startMs + Math.max(40, timeLimitMs);

    currentGen = (currentGen + 1) & 255;
    if (currentGen === 0) currentGen = 1;

    let stoneCount = 0;
    for (let i = 0; i < CELLS; i++) {
      if (board[i] !== EMPTY) stoneCount++;
    }

    const opening = pickOpeningMove(board, stoneCount, color, rule, level);
    if (opening) {
      return { r: opening.r, c: opening.c, score: 0, depth: 0, vcf: false, nodes: 0, elapsedMs: Date.now() - startMs };
    }

    const { hi: rootHi, lo: rootLo } = computeHash(board, color);
    const rootCands = generateCandidates(board, color, rule, cfg.rootLimit, -1);

    if (rootCands.length === 0) {
      // 极罕见：若禁手导致局部无点，则全盘寻找合法空点
      for (let i = 0; i < CELLS; i++) {
        if (board[i] !== EMPTY) continue;
        const r = (i / SIZE) | 0;
        const c = i % SIZE;
        if (rule === "renju" && color === BLACK && getForbiddenReason(board, r, c, 0) !== null) continue;
        return { r, c, score: 0, depth: 0, vcf: false, nodes: 0, elapsedMs: Date.now() - startMs };
      }
      return { r: 7, c: 7, score: 0, depth: 0, vcf: false, nodes: 0, elapsedMs: Date.now() - startMs };
    }

    // 1. 立即赢棋
    if (rootCands[0].atk && rootCands[0].atk.isWin) {
      const idx = rootCands[0].idx;
      return { r: (idx / SIZE) | 0, c: idx % SIZE, score: SCORE_FIVE, depth: 1, vcf: false, nodes: 1, elapsedMs: Date.now() - startMs };
    }

    // 2. 必须防守对手下一步成五（若只有一个必须堵点，直接落子）
    if (rootCands.length === 1) {
      const idx = rootCands[0].idx;
      return { r: (idx / SIZE) | 0, c: idx % SIZE, score: 0, depth: 1, vcf: false, nodes: 1, elapsedMs: Date.now() - startMs };
    }

    // 3. 己方活四/双四直接胜（且对手无一步成五，已在 generateCandidates 过滤）
    const oppMustBlock = Boolean(rootCands[0].def && rootCands[0].def.isWin);
    if (!oppMustBlock) {
      for (let i = 0; i < rootCands.length; i++) {
        const atk = rootCands[i].atk;
        if (atk && (atk.liveFour >= 1 || atk.rushFour >= 2)) {
          const idx = rootCands[i].idx;
          return { r: (idx / SIZE) | 0, c: idx % SIZE, score: SCORE_OPEN_FOUR, depth: 1, vcf: true, nodes: i + 1, elapsedMs: Date.now() - startMs };
        }
      }
    }

    const state = {
      deadline,
      aborted: false,
      nodes: 0,
      vcfNodes: 0,
      maxVcfNodes: level >= 4 ? 18000 : 6000,
      vcfFail: new Set(),
    };

    // 4. VCF 主动绝杀搜索（进阶 / 高手）
    if (cfg.vcfDepth > 0) {
      const vcfMove = solveVCF(board, color, cfg.vcfDepth, rule, state, rootHi, rootLo);
      if (vcfMove >= 0) {
        return {
          r: (vcfMove / SIZE) | 0,
          c: vcfMove % SIZE,
          score: SCORE_FIVE - 500,
          depth: cfg.vcfDepth,
          vcf: true,
          nodes: state.vcfNodes,
          elapsedMs: Date.now() - startMs,
        };
      }
    }

    // 5. 迭代加深 + PVS + TT
    let bestMoveIdx = rootCands[0].idx;
    let bestScore = -SCORE_INF;
    let completedDepth = 0;
    let lastScores = rootCands.map((m) => ({ idx: m.idx, score: m.score }));

    for (let depth = 1; depth <= cfg.maxDepth; depth++) {
      if (depth > 1 && Date.now() >= deadline - 10) break;
      state.aborted = false;

      let alpha = -SCORE_INF;
      const beta = SCORE_INF;
      let iterBestIdx = lastScores[0].idx;
      let iterBestScore = -SCORE_INF;
      const currentScores = [];

      for (let i = 0; i < rootCands.length; i++) {
        const idx = rootCands[i].idx;
        board[idx] = color;
        const off = idx * 3 + color;
        const nextHi = rootHi ^ ZOBRIST_HI[off] ^ TURN_HASH_HI;
        const nextLo = rootLo ^ ZOBRIST_LO[off] ^ TURN_HASH_LO;

        let sc;
        if (i === 0) {
          sc = -negamax(board, depth - 1, -beta, -alpha, opp, rule, state, nextHi, nextLo, 1);
        } else {
          sc = -negamax(board, depth - 1, -alpha - 1, -alpha, opp, rule, state, nextHi, nextLo, 1);
          if (!state.aborted && sc > alpha && sc < beta) {
            sc = -negamax(board, depth - 1, -beta, -alpha, opp, rule, state, nextHi, nextLo, 1);
          }
        }
        board[idx] = EMPTY;

        if (state.aborted) break;

        currentScores.push({ idx, score: sc });
        if (sc > iterBestScore) {
          iterBestScore = sc;
          iterBestIdx = idx;
        }
        if (sc > alpha) alpha = sc;
      }

      if (state.aborted) break;

      bestMoveIdx = iterBestIdx;
      bestScore = iterBestScore;
      completedDepth = depth;
      lastScores = currentScores.sort((a, b) => b.score - a.score);

      // 排序根节点候选供下一层使用
      const byIdx = new Map(lastScores.map((s) => [s.idx, s.score]));
      rootCands.sort((a, b) => (byIdx.get(b.idx) ?? -SCORE_INF) - (byIdx.get(a.idx) ?? -SCORE_INF));

      if (bestScore >= SCORE_FIVE - 2000) break;
    }

    // 6. 进阶 / 高手防对手 VCF 绝杀复核
    if (cfg.vcfDepth >= 6 && !oppMustBlock && bestScore < SCORE_FIVE - 5000 && Date.now() < deadline - 40) {
      const oppVcfDepth = Math.min(cfg.vcfDepth, 6);
      let chosenIdx = bestMoveIdx;
      const checkCount = Math.min(lastScores.length, 6);
      for (let i = 0; i < checkCount; i++) {
        if (Date.now() >= deadline - 15) break;
        const candIdx = lastScores[i].idx;
        if (i > 0 && lastScores[i].score < bestScore - 30000) break;
        board[candIdx] = color;
        const off = candIdx * 3 + color;
        const vcfState = {
          deadline: Math.min(deadline, Date.now() + 90),
          aborted: false,
          nodes: 0,
          vcfNodes: 0,
          maxVcfNodes: 2500,
          vcfFail: new Set(),
        };
        const oppKill = solveVCF(board, opp, oppVcfDepth, rule, vcfState,
          rootHi ^ ZOBRIST_HI[off] ^ TURN_HASH_HI,
          rootLo ^ ZOBRIST_LO[off] ^ TURN_HASH_LO);
        board[candIdx] = EMPTY;
        if (oppKill < 0 && !vcfState.aborted) {
          chosenIdx = candIdx;
          break;
        }
      }
      bestMoveIdx = chosenIdx;
    }

    // 7. 萌新 / 休闲轻微扰动，保持自然手感但不漏明显杀招/必防
    if (cfg.noise > 0 && !oppMustBlock && bestScore < 500000 && bestScore > -500000 && lastScores.length > 1) {
      const pool = lastScores
        .slice(0, cfg.topK)
        .filter((s) => s.score >= bestScore - cfg.noise * 2.5);
      if (pool.length > 0) {
        bestMoveIdx = pool[Math.floor(Math.random() * pool.length)].idx;
      }
    }

    return {
      r: (bestMoveIdx / SIZE) | 0,
      c: bestMoveIdx % SIZE,
      score: bestScore,
      depth: completedDepth,
      vcf: false,
      nodes: state.nodes,
      elapsedMs: Date.now() - startMs,
    };
  }

  const api = {
    SIZE,
    CELLS,
    EMPTY,
    BLACK,
    WHITE,
    toBoardArray,
    checkWin,
    getForbiddenReason,
    isForbidden,
    getForbiddenPoints,
    analyzePoint,
    evaluateBoard,
    solveVCF(boardInput, attacker, maxDepth, rule, timeLimitMs) {
      const board = toBoardArray(boardInput);
      const normRule = normalizeRule(rule);
      const col = attacker === BLACK ? BLACK : WHITE;
      const { hi, lo } = computeHash(board, col);
      const state = {
        deadline: Date.now() + (timeLimitMs || 1500),
        aborted: false,
        nodes: 0,
        vcfNodes: 0,
        maxVcfNodes: 40000,
        vcfFail: new Set(),
      };
      const idx = solveVCF(board, col, maxDepth || 8, normRule, state, hi, lo);
      if (idx < 0) return null;
      return { r: (idx / SIZE) | 0, c: idx % SIZE, nodes: state.vcfNodes };
    },
    findBestMove,
  };

  if (globalScope) {
    globalScope.GomokuEngine = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  // 仅在真正 Web Worker 环境下注册消息监听器
  const isWorker =
    typeof WorkerGlobalScope !== "undefined" &&
    typeof self !== "undefined" &&
    self instanceof WorkerGlobalScope;

  if (isWorker) {
    self.onmessage = function (e) {
      const data = e && e.data;
      if (!data) return;
      if (data.type === "search") {
        try {
          const result = findBestMove(data.board, data.color, {
            rule: data.rule,
            level: data.level,
            timeLimitMs: data.timeLimitMs,
          });
          self.postMessage({
            type: "result",
            searchId: data.searchId,
            move: result,
          });
        } catch (err) {
          self.postMessage({
            type: "error",
            searchId: data.searchId,
            message: err && err.message ? err.message : String(err),
          });
        }
      }
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
