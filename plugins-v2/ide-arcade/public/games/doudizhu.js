(function (root) {
  "use strict";

  const win = root || (typeof window !== "undefined" ? window : globalThis);
  win.Games = win.Games || {};

  // 斗地主牌值映射: 3..10, J(11), Q(12), K(13), A(14), 2(15), 小王(16), 大王(17)
  const DDZ_LABELS = {
    3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9", 10: "10",
    11: "J", 12: "Q", 13: "K", 14: "A", 15: "2", 16: "小王", 17: "大王",
  };
  const DDZ_SUITS = ["♠", "♥", "♣", "♦"];
  const SUIT_FILE_MAP = { "♠": "spade", "♥": "heart", "♣": "club", "♦": "diamond" };

  const PATTERN_LABELS = {
    single: "单张",
    pair: "对子",
    triple: "三张",
    triple1: "三带一",
    triple2: "三带二",
    straight: "顺子",
    double_straight: "连对",
    plane: "飞机",
    plane1: "飞机带单",
    plane2: "飞机带对",
    four2: "四带二单",
    four2pair: "四带两对",
    bomb: "炸弹",
    rocket: "王炸",
  };

  const TRACKER_ORDER = [17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3];
  const INITIAL_DECK_COUNTS = {};
  for (let v = 3; v <= 15; v++) INITIAL_DECK_COUNTS[v] = 4;
  INITIAL_DECK_COUNTS[16] = 1;
  INITIAL_DECK_COUNTS[17] = 1;

  const DIFF_STORAGE_KEY = "ide_ddz_diff_v1";
  const TRACKER_STORAGE_KEY = "ide_ddz_tracker_v1";
  const DIFF_LABELS = { casual: "休闲", standard: "标准", challenge: "挑战" };

  // 图片加载状态缓存（避免无资源时反复请求或渲染闪烁）
  const assetStatusCache = new Map();

  function getCardAssetPath(card) {
    if (!card) return "";
    if (card.val === 16) return "./assets/cards/joker_black.svg";
    if (card.val === 17) return "./assets/cards/joker_red.svg";
    const s = SUIT_FILE_MAP[card.suit] || "spade";
    return `./assets/cards/${s}_${card.val}.svg`;
  }

  function sortHand(cards) {
    return cards.slice().sort((a, b) => b.val - a.val || a.id - b.id);
  }

  function buildCountsMap(cards) {
    const counts = new Map();
    for (const c of cards) {
      if (!counts.has(c.val)) counts.set(c.val, []);
      counts.get(c.val).push(c);
    }
    for (const list of counts.values()) {
      list.sort((a, b) => a.id - b.id);
    }
    return counts;
  }

  function buildCountsArray(cards) {
    const arr = new Int8Array(18);
    for (const c of cards) {
      if (c && c.val >= 3 && c.val <= 17) arr[c.val]++;
    }
    return arr;
  }

  function cloneCountsArray(arr) {
    return new Int8Array(arr);
  }

  function generateDoudizhuDeal() {
    const deck = [];
    let id = 1;
    for (let val = 3; val <= 15; val++) {
      for (let s = 0; s < 4; s++) {
        deck.push({ id: id++, val, suit: DDZ_SUITS[s] });
      }
    }
    deck.push({ id: id++, val: 16, suit: "JOKER" });
    deck.push({ id: id++, val: 17, suit: "JOKER" });

    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return {
      hands: [deck.slice(0, 17), deck.slice(17, 34), deck.slice(34, 51)],
      kitty: deck.slice(51, 54),
      firstBidder: Math.floor(Math.random() * 3),
    };
  }

  // ================= 完整牌型识别与比较 =================
  function findConsecutiveRuns(valsAsc, minLen) {
    const runs = [];
    if (valsAsc.length < minLen) return runs;
    let start = 0;
    for (let i = 1; i <= valsAsc.length; i++) {
      if (i === valsAsc.length || valsAsc[i] !== valsAsc[i - 1] + 1) {
        const segLen = i - start;
        if (segLen >= minLen) {
          runs.push(valsAsc.slice(start, i));
        }
        start = i;
      }
    }
    return runs;
  }

  function analyzePattern(cards) {
    if (!Array.isArray(cards)) return null;
    const n = cards.length;
    if (n === 0) return null;

    const vals = cards.map((c) => c.val).sort((a, b) => a - b);
    const counts = new Map();
    for (const v of vals) counts.set(v, (counts.get(v) || 0) + 1);
    const groups = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || b[0] - a[0]);

    // 王炸
    if (n === 2 && vals[0] === 16 && vals[1] === 17) {
      return { type: "rocket", main: 17, len: 2 };
    }
    // 单张
    if (n === 1) return { type: "single", main: vals[0], len: 1 };
    // 对子
    if (n === 2 && groups[0][1] === 2) return { type: "pair", main: groups[0][0], len: 2 };
    // 三张
    if (n === 3 && groups[0][1] === 3) return { type: "triple", main: groups[0][0], len: 3 };
    // 炸弹
    if (n === 4 && groups[0][1] === 4) return { type: "bomb", main: groups[0][0], len: 4 };
    // 三带一
    if (n === 4 && groups[0][1] === 3 && groups[1][1] === 1) {
      return { type: "triple1", main: groups[0][0], len: 4 };
    }
    // 三带二
    if (n === 5 && groups[0][1] === 3 && groups[1][1] === 2) {
      return { type: "triple2", main: groups[0][0], len: 5 };
    }
    // 顺子 (5+张，最大到 A=14)
    if (n >= 5 && groups.every((g) => g[1] === 1) && vals[n - 1] <= 14) {
      let consec = true;
      for (let i = 1; i < n; i++) {
        if (vals[i] !== vals[i - 1] + 1) {
          consec = false;
          break;
        }
      }
      if (consec) return { type: "straight", main: vals[n - 1], len: n };
    }
    // 连对 (3+对，最大到 A=14)
    if (n >= 6 && n % 2 === 0 && groups.every((g) => g[1] === 2)) {
      const uniq = groups.map((g) => g[0]).sort((a, b) => a - b);
      if (uniq[uniq.length - 1] <= 14) {
        let consec = true;
        for (let i = 1; i < uniq.length; i++) {
          if (uniq[i] !== uniq[i - 1] + 1) {
            consec = false;
            break;
          }
        }
        if (consec) return { type: "double_straight", main: uniq[uniq.length - 1], len: n };
      }
    }
    // 四带二单（排除两个炸弹等情况；可带任意两张单牌或一对，排除王炸）
    if (n === 6 && groups[0][1] === 4) {
      const hasBothJokers = counts.has(16) && counts.has(17);
      if (!hasBothJokers) {
        return { type: "four2", main: groups[0][0], len: 6 };
      }
    }
    // 四带两对（必须是 1 组 4 张 + 2 组不同的对子）
    if (
      n === 8 &&
      groups.length === 3 &&
      groups[0][1] === 4 &&
      groups[1][1] === 2 &&
      groups[2][1] === 2
    ) {
      return { type: "four2pair", main: groups[0][0], len: 8 };
    }

    // 飞机（连续 2+ 个三张，最大到 A=14，不带 / 带单 / 带对）
    const tripleVals = groups
      .filter((g) => g[1] >= 3 && g[0] <= 14)
      .map((g) => g[0])
      .sort((a, b) => a - b);
    if (tripleVals.length >= 2) {
      const runs = findConsecutiveRuns(tripleVals, 2);
      const allQuads = groups.every((g) => g[1] === 4);

      // 优先匹配最大合法飞机长度（不带 > 带单 > 带对）
      if (n % 3 === 0) {
        const k = n / 3;
        if (k >= 2) {
          for (const run of runs) {
            if (run.length >= k && groups.every((g) => g[1] === 3)) {
              const end = run[run.length - 1];
              return { type: "plane", main: end, len: n };
            }
          }
        }
      }
      if (n % 5 === 0) {
        const k = n / 5;
        if (k >= 2) {
          let bestMain = -1;
          for (const run of runs) {
            for (let s = run.length - k; s >= 0; s--) {
              const body = run.slice(s, s + k);
              const bodySet = new Set(body);
              // 机身每组只能恰好 3 张，剩余恰好 k 个不同对子
              const bodyExact = body.every((v) => counts.get(v) === 3);
              if (!bodyExact) continue;
              const rest = groups.filter((g) => !bodySet.has(g[0]));
              if (rest.length === k && rest.every((g) => g[1] === 2)) {
                const end = body[k - 1];
                if (end > bestMain) bestMain = end;
              }
            }
          }
          if (bestMain > 0) return { type: "plane2", main: bestMain, len: n };
        }
      }
      if (n % 4 === 0 && !allQuads) {
        const k = n / 4;
        const hasBothJokers = counts.has(16) && counts.has(17);
        if (k >= 2 && !hasBothJokers) {
          let bestMain = -1;
          for (const run of runs) {
            if (run.length >= k) {
              const end = run[run.length - 1];
              if (end > bestMain) bestMain = end;
            }
          }
          if (bestMain > 0) return { type: "plane1", main: bestMain, len: n };
        }
      }
    }

    return null;
  }

  function canBeat(prev, next) {
    if (!next) return false;
    if (!prev) return true;
    if (next.type === "rocket") return true;
    if (prev.type === "rocket") return false;
    if (next.type === "bomb" && prev.type !== "bomb") return true;
    if (prev.type === "bomb" && next.type !== "bomb") return false;
    return prev.type === next.type && prev.len === next.len && next.main > prev.main;
  }

  // 生成去重签名（按牌值排序），保证提示轮播不会出现两手等值花色重复组合
  function comboSignature(cards) {
    return cards
      .map((c) => c.val)
      .sort((a, b) => a - b)
      .join(",");
  }

  // 从剩余可用牌池中挑选 k 张单牌翅膀（按“单张优先 > 对子 > 三张”，低牌优先）
  function pickKickerSingles(counts, excludeSet, k, maxCombos = 8, allowBombSplit = false) {
    const pool = [];
    for (let v = 3; v <= 17; v++) {
      if (excludeSet.has(v)) continue;
      const list = counts.get(v);
      if (!list || list.length === 0) continue;
      if (!allowBombSplit && list.length === 4) continue;
      pool.push({ val: v, len: list.length, cards: list });
    }
    // 排序：单张低牌最优先，其次对子低牌，其次三张，王最后
    pool.sort((a, b) => {
      const aJ = a.val >= 16 ? 1 : 0;
      const bJ = b.val >= 16 ? 1 : 0;
      if (aJ !== bJ) return aJ - bJ;
      if (a.len !== b.len) return a.len - b.len;
      return a.val - b.val;
    });

    const results = [];
    const seen = new Set();

    function pushResult(picked) {
      if (picked.length !== k) return;
      // 避免携带双王炸作翅膀
      if (picked.some((c) => c.val === 16) && picked.some((c) => c.val === 17)) return;
      const sig = comboSignature(picked);
      if (seen.has(sig)) return;
      seen.add(sig);
      results.push(picked);
    }

    // 优先收集单张组合（DFS 限量）
    const flatPriority = [];
    for (const item of pool) {
      for (let i = 0; i < item.cards.length; i++) {
        // 先只允许取 1 张避免重复
        if (i === 0) flatPriority.push(item.cards[i]);
      }
    }
    const flatAll = [];
    for (const item of pool) {
      for (const c of item.cards) flatAll.push(c);
    }

    // 先生成“不同牌值”组合（最干净的翅膀）
    if (flatPriority.length >= k) {
      const buf = [];
      const dfsDistinct = (idx) => {
        if (results.length >= maxCombos) return;
        if (buf.length === k) {
          pushResult(buf.slice());
          return;
        }
        if (idx >= flatPriority.length || flatPriority.length - idx < k - buf.length) return;
        buf.push(flatPriority[idx]);
        dfsDistinct(idx + 1);
        buf.pop();
        if (results.length < maxCombos) dfsDistinct(idx + 1);
      };
      dfsDistinct(0);
    }

    // 若不同牌值不足或结果较少，再允许从对子/三张中补足（依然优先最低牌）
    if (results.length === 0 && flatAll.length >= k) {
      pushResult(flatAll.slice(0, k));
    }
    if (results.length < 2 && flatAll.length >= k && k <= 4) {
      const buf = [];
      const dfsAny = (idx) => {
        if (results.length >= maxCombos) return;
        if (buf.length === k) {
          pushResult(buf.slice());
          return;
        }
        if (idx >= flatAll.length || flatAll.length - idx < k - buf.length) return;
        buf.push(flatAll[idx]);
        dfsAny(idx + 1);
        buf.pop();
        if (results.length < maxCombos) dfsAny(idx + 1);
      };
      dfsAny(0);
    }

    return results;
  }

  // 从剩余牌池中挑选 k 个不同对子翅膀（对子优先于拆三张，低牌优先）
  function pickKickerPairs(counts, excludeSet, k, maxCombos = 8, allowBombSplit = false) {
    const pairPool = [];
    for (let v = 3; v <= 15; v++) {
      if (excludeSet.has(v)) continue;
      const list = counts.get(v);
      if (!list || list.length < 2) continue;
      if (!allowBombSplit && list.length === 4) continue;
      pairPool.push({ val: v, len: list.length, pair: list.slice(0, 2) });
    }
    pairPool.sort((a, b) => {
      if (a.len !== b.len) return a.len - b.len;
      return a.val - b.val;
    });

    const results = [];
    if (pairPool.length < k) return results;
    const buf = [];
    const dfs = (idx) => {
      if (results.length >= maxCombos) return;
      if (buf.length === k) {
        results.push(buf.flat());
        return;
      }
      if (idx >= pairPool.length || pairPool.length - idx < k - buf.length) return;
      buf.push(pairPool[idx].pair);
      dfs(idx + 1);
      buf.pop();
      if (results.length < maxCombos) dfs(idx + 1);
    };
    dfs(0);
    return results;
  }

  // 生成所有可合法压制 prevPattern 的候选牌（完整覆盖所有 14 种牌型！）
  function findAllBeatingPlays(hand, prevPattern, opts = {}) {
    if (!Array.isArray(hand) || hand.length === 0) return [];
    if (!prevPattern) return findLeadCandidates(hand);

    const allowBombSplit = Boolean(opts.allowBombSplit);
    const counts = buildCountsMap(hand);
    const valsAsc = Array.from(counts.keys()).sort((a, b) => a - b);
    const hasRocket = counts.has(16) && counts.has(17);

    const normal = [];
    const bombs = [];
    const seen = new Set();

    function addCandidate(cards, targetList) {
      if (!cards || cards.length === 0) return;
      const pat = analyzePattern(cards);
      if (!pat || !canBeat(prevPattern, pat)) return;
      const sig = comboSignature(cards);
      if (seen.has(sig)) return;
      seen.add(sig);
      targetList.push(sortHand(cards));
    }

    const pt = prevPattern.type;
    const pm = prevPattern.main;
    const pl = prevPattern.len;

    if (pt === "single") {
      // 先放不拆炸弹/不拆王炸的单张
      for (const v of valsAsc) {
        if (v <= pm) continue;
        const list = counts.get(v);
        if (!allowBombSplit && list.length === 4) continue;
        if (!allowBombSplit && hasRocket && (v === 16 || v === 17)) continue;
        addCandidate([list[0]], normal);
      }
      // 允许拆对/三张按原生张数升序，若无他选再考虑拆王
      if (normal.length === 0 && hasRocket) {
        if (16 > pm) addCandidate([counts.get(16)[0]], normal);
        if (17 > pm) addCandidate([counts.get(17)[0]], normal);
      }
      normal.sort((a, b) => {
        const ca = counts.get(a[0].val).length;
        const cb = counts.get(b[0].val).length;
        if (a[0].val <= 14 && b[0].val <= 14 && ca !== cb) return ca - cb;
        return a[0].val - b[0].val;
      });
    } else if (pt === "pair") {
      for (const v of valsAsc) {
        if (v <= pm || v >= 16) continue;
        const list = counts.get(v);
        if (list.length < 2) continue;
        if (!allowBombSplit && list.length === 4) continue;
        addCandidate(list.slice(0, 2), normal);
      }
      normal.sort((a, b) => {
        const ca = counts.get(a[0].val).length;
        const cb = counts.get(b[0].val).length;
        if (ca !== cb) return ca - cb;
        return a[0].val - b[0].val;
      });
    } else if (pt === "triple") {
      for (const v of valsAsc) {
        if (v <= pm || v >= 16) continue;
        const list = counts.get(v);
        if (list.length < 3) continue;
        if (!allowBombSplit && list.length === 4) continue;
        addCandidate(list.slice(0, 3), normal);
      }
    } else if (pt === "triple1") {
      for (const v of valsAsc) {
        if (v <= pm || v >= 16) continue;
        const list = counts.get(v);
        if (list.length < 3) continue;
        if (!allowBombSplit && list.length === 4) continue;
        const kickers = pickKickerSingles(counts, new Set([v]), 1, 6, allowBombSplit);
        for (const ks of kickers) {
          addCandidate([...list.slice(0, 3), ...ks], normal);
        }
      }
    } else if (pt === "triple2") {
      for (const v of valsAsc) {
        if (v <= pm || v >= 16) continue;
        const list = counts.get(v);
        if (list.length < 3) continue;
        if (!allowBombSplit && list.length === 4) continue;
        const kickers = pickKickerPairs(counts, new Set([v]), 1, 6, allowBombSplit);
        for (const ks of kickers) {
          addCandidate([...list.slice(0, 3), ...ks], normal);
        }
      }
    } else if (pt === "straight") {
      const len = pl;
      for (let start = Math.max(3, pm - len + 2); start <= 14 - len + 1; start++) {
        const pick = [];
        let ok = true;
        for (let x = start; x < start + len; x++) {
          const list = counts.get(x);
          if (!list || (!allowBombSplit && list.length === 4)) {
            ok = false;
            break;
          }
          pick.push(list[0]);
        }
        if (ok) addCandidate(pick, normal);
      }
    } else if (pt === "double_straight") {
      const pairCount = pl / 2;
      if (Number.isInteger(pairCount) && pairCount >= 3) {
        for (let start = Math.max(3, pm - pairCount + 2); start <= 14 - pairCount + 1; start++) {
          const pick = [];
          let ok = true;
          for (let x = start; x < start + pairCount; x++) {
            const list = counts.get(x);
            if (!list || list.length < 2 || (!allowBombSplit && list.length === 4)) {
              ok = false;
              break;
            }
            pick.push(list[0], list[1]);
          }
          if (ok) addCandidate(pick, normal);
        }
      }
    } else if (pt === "plane") {
      const k = pl / 3;
      if (Number.isInteger(k) && k >= 2) {
        for (let start = Math.max(3, pm - k + 2); start <= 14 - k + 1; start++) {
          const pick = [];
          let ok = true;
          for (let x = start; x < start + k; x++) {
            const list = counts.get(x);
            if (!list || list.length < 3 || (!allowBombSplit && list.length === 4)) {
              ok = false;
              break;
            }
            pick.push(list[0], list[1], list[2]);
          }
          if (ok) addCandidate(pick, normal);
        }
      }
    } else if (pt === "plane1") {
      const k = pl / 4;
      if (Number.isInteger(k) && k >= 2) {
        for (let start = Math.max(3, pm - k + 2); start <= 14 - k + 1; start++) {
          const body = [];
          const bodySet = new Set();
          let ok = true;
          for (let x = start; x < start + k; x++) {
            const list = counts.get(x);
            if (!list || list.length < 3 || (!allowBombSplit && list.length === 4)) {
              ok = false;
              break;
            }
            body.push(list[0], list[1], list[2]);
            bodySet.add(x);
          }
          if (!ok) continue;
          const kickers = pickKickerSingles(counts, bodySet, k, 6, allowBombSplit);
          for (const ks of kickers) {
            const cand = [...body, ...ks];
            const pat = analyzePattern(cand);
            if (pat && pat.type === "plane1" && canBeat(prevPattern, pat)) {
              addCandidate(cand, normal);
            }
          }
        }
      }
    } else if (pt === "plane2") {
      const k = pl / 5;
      if (Number.isInteger(k) && k >= 2) {
        for (let start = Math.max(3, pm - k + 2); start <= 14 - k + 1; start++) {
          const body = [];
          const bodySet = new Set();
          let ok = true;
          for (let x = start; x < start + k; x++) {
            const list = counts.get(x);
            if (!list || list.length < 3 || (!allowBombSplit && list.length === 4)) {
              ok = false;
              break;
            }
            body.push(list[0], list[1], list[2]);
            bodySet.add(x);
          }
          if (!ok) continue;
          const kickers = pickKickerPairs(counts, bodySet, k, 6, allowBombSplit);
          for (const ks of kickers) {
            const cand = [...body, ...ks];
            const pat = analyzePattern(cand);
            if (pat && pat.type === "plane2" && canBeat(prevPattern, pat)) {
              addCandidate(cand, normal);
            }
          }
        }
      }
    } else if (pt === "four2") {
      for (const v of valsAsc) {
        if (v <= pm || v >= 16) continue;
        const list = counts.get(v);
        if (list.length !== 4) continue;
        const kickers = pickKickerSingles(counts, new Set([v]), 2, 6, allowBombSplit);
        for (const ks of kickers) {
          addCandidate([...list, ...ks], normal);
        }
      }
    } else if (pt === "four2pair") {
      for (const v of valsAsc) {
        if (v <= pm || v >= 16) continue;
        const list = counts.get(v);
        if (list.length !== 4) continue;
        const kickers = pickKickerPairs(counts, new Set([v]), 2, 6, allowBombSplit);
        for (const ks of kickers) {
          addCandidate([...list, ...ks], normal);
        }
      }
    }

    // 炸弹与王炸
    if (pt !== "rocket") {
      const bombMin = pt === "bomb" ? pm : 0;
      for (const v of valsAsc) {
        if (v > bombMin && counts.get(v).length === 4) {
          addCandidate(counts.get(v).slice(0, 4), bombs);
        }
      }
      if (hasRocket) {
        addCandidate([counts.get(16)[0], counts.get(17)[0]], bombs);
      }
    }

    return [...normal, ...bombs];
  }

  function findBeatingPlay(hand, prevPattern) {
    const all = findAllBeatingPlays(hand, prevPattern);
    return all.length > 0 ? all[0] : null;
  }

  // ================= 手牌拆解与评估引擎（多策略择优） =================
  function extractBombs(cnt) {
    const groups = [];
    if (cnt[16] > 0 && cnt[17] > 0) {
      cnt[16] = 0;
      cnt[17] = 0;
      groups.push({ type: "rocket", vals: [16, 17], main: 17 });
    }
    for (let v = 3; v <= 15; v++) {
      if (cnt[v] === 4) {
        cnt[v] = 0;
        groups.push({ type: "bomb", vals: [v, v, v, v], main: v });
      }
    }
    return groups;
  }

  function extractPlanes(cnt) {
    const groups = [];
    let found = true;
    while (found) {
      found = false;
      let start = -1;
      let len = 0;
      for (let v = 3; v <= 15; v++) {
        if (v <= 14 && cnt[v] >= 3) {
          if (start === -1) start = v;
          len++;
        } else {
          if (len >= 2) {
            const vals = [];
            for (let x = start; x < start + len; x++) {
              cnt[x] -= 3;
              vals.push(x, x, x);
            }
            groups.push({ type: "plane", vals, main: start + len - 1, k: len });
            found = true;
            break;
          }
          start = -1;
          len = 0;
        }
      }
    }
    return groups;
  }

  function extractDoubleStraights(cnt) {
    const groups = [];
    let found = true;
    while (found) {
      found = false;
      let start = -1;
      let len = 0;
      for (let v = 3; v <= 15; v++) {
        if (v <= 14 && cnt[v] >= 2) {
          if (start === -1) start = v;
          len++;
        } else {
          if (len >= 3) {
            const vals = [];
            for (let x = start; x < start + len; x++) {
              cnt[x] -= 2;
              vals.push(x, x);
            }
            groups.push({ type: "double_straight", vals, main: start + len - 1 });
            found = true;
            break;
          }
          start = -1;
          len = 0;
        }
      }
    }
    return groups;
  }

  function extractStraights(cnt) {
    const groups = [];
    // 先找所有最短 5 连顺（最大程度覆盖散牌），再贪心合并延伸
    let found = true;
    while (found) {
      found = false;
      for (let start = 3; start <= 10; start++) {
        let ok = true;
        for (let x = start; x < start + 5; x++) {
          if (cnt[x] < 1) {
            ok = false;
            break;
          }
        }
        if (ok) {
          const vals = [];
          for (let x = start; x < start + 5; x++) {
            cnt[x] -= 1;
            vals.push(x);
          }
          groups.push({ type: "straight", vals, main: start + 4 });
          found = true;
          break;
        }
      }
    }
    // 尝试将散牌延伸到已有顺子尾部或合并相邻顺子
    for (const g of groups) {
      while (g.main < 14 && cnt[g.main + 1] > 0) {
        g.main += 1;
        g.vals.push(g.main);
        cnt[g.main] -= 1;
      }
      let head = g.vals[0];
      while (head > 3 && cnt[head - 1] > 0) {
        head -= 1;
        g.vals.unshift(head);
        cnt[head] -= 1;
      }
    }
    return groups;
  }

  function finishDecomp(groups, cnt) {
    const triples = [];
    const pairs = [];
    const singles = [];
    for (let v = 3; v <= 17; v++) {
      if (cnt[v] === 3) triples.push({ type: "triple", vals: [v, v, v], main: v });
      else if (cnt[v] === 2) pairs.push({ type: "pair", vals: [v, v], main: v });
      else if (cnt[v] === 1) singles.push({ type: "single", vals: [v], main: v });
    }

    const bombs = groups.filter((g) => g.type === "bomb").length;
    const hasRocket = groups.some((g) => g.type === "rocket");
    const planes = groups.filter((g) => g.type === "plane");
    const planeWings = planes.reduce((acc, p) => acc + p.k, 0);
    const baseTurns = groups.length + triples.length + pairs.length + singles.length;

    // 吸收可带单/带对：每个飞机/三张可带掉一个低位散牌或对子
    const absorbCapacity = triples.length + planeWings;
    const lowSingles = singles.filter((s) => s.main <= 14).length;
    const lowPairs = pairs.filter((p) => p.main <= 13).length;
    const absorbedSingles = Math.min(absorbCapacity, lowSingles);
    const absorbedPairs = Math.min(absorbCapacity - absorbedSingles, lowPairs);
    const effectiveTurns = Math.max(
      groups.length + triples.length,
      baseTurns - absorbedSingles - absorbedPairs
    );

    const lowSinglePenalty = singles.filter((s) => s.main <= 10).length * 0.45;
    const allGroups = [...groups, ...triples, ...pairs, ...singles];

    // 综合控制力
    let control = 0;
    for (const g of allGroups) {
      if (g.type === "rocket") control += 8.0;
      else if (g.type === "bomb") control += 5.2 + (g.main - 3) * 0.1;
      else if (g.type === "single" && g.main === 17) control += 4.3;
      else if (g.type === "single" && g.main === 16) control += 3.1;
      else if (g.type === "single" && g.main === 15) control += 2.0;
      else if (g.type === "pair" && g.main === 15) control += 4.4;
      else if (g.type === "triple" && g.main >= 14) control += 3.6;
      else if (g.type === "single" && g.main === 14) control += 0.7;
      else if (g.type === "pair" && g.main === 14) control += 1.6;
    }

    const strength = control - effectiveTurns * 1.15 - lowSinglePenalty + (effectiveTurns <= 4 ? 1.8 : 0);
    return {
      groups: allGroups,
      rawGroups: groups,
      triples,
      pairs,
      singles,
      bombs,
      hasRocket,
      baseTurns,
      effectiveTurns,
      control,
      strength,
    };
  }

  function decomposeHand(hand) {
    const base = buildCountsArray(hand);
    const orders = [
      ["bomb", "plane", "double_straight", "straight"],
      ["bomb", "straight", "double_straight", "plane"],
      ["bomb", "double_straight", "straight", "plane"],
      ["bomb", "plane", "straight", "double_straight"],
    ];
    let best = null;
    for (const order of orders) {
      const cnt = cloneCountsArray(base);
      const groups = [];
      for (const step of order) {
        if (step === "bomb") groups.push(...extractBombs(cnt));
        else if (step === "plane") groups.push(...extractPlanes(cnt));
        else if (step === "double_straight") groups.push(...extractDoubleStraights(cnt));
        else if (step === "straight") groups.push(...extractStraights(cnt));
      }
      const res = finishDecomp(groups, cnt);
      if (
        !best ||
        res.effectiveTurns < best.effectiveTurns ||
        (res.effectiveTurns === best.effectiveTurns && res.strength > best.strength)
      ) {
        best = res;
      }
    }
    return best;
  }

  function evaluateHand(hand) {
    return decomposeHand(hand);
  }

  // 根据牌值列表从手牌中取出具体牌对象
  function materializeCards(hand, vals) {
    const used = new Set();
    const out = [];
    for (const v of vals) {
      const found = hand.find((c) => c.val === v && !used.has(c.id));
      if (!found) return null;
      used.add(found.id);
      out.push(found);
    }
    return sortHand(out);
  }

  function removeCardsByIds(hand, cardsToRemove) {
    const rm = new Set(cardsToRemove.map((c) => c.id));
    return hand.filter((c) => !rm.has(c.id));
  }

  // 根据手牌拆解生成优质首发候选（供提示轮播与 AI 首发共同使用）
  function findLeadCandidates(hand) {
    if (!Array.isArray(hand) || hand.length === 0) return [];
    const directPat = analyzePattern(hand);
    if (directPat) return [sortHand(hand)];

    const decomp = decomposeHand(hand);
    const counts = buildCountsMap(hand);
    const out = [];
    const seen = new Set();

    function push(cards) {
      if (!cards || cards.length === 0) return;
      const pat = analyzePattern(cards);
      if (!pat) return;
      const sig = comboSignature(cards);
      if (seen.has(sig)) return;
      seen.add(sig);
      out.push(sortHand(cards));
    }

    // 1. 飞机（尝试带单 / 带对 / 不带）
    for (const g of decomp.rawGroups.filter((x) => x.type === "plane").sort((a, b) => a.main - b.main)) {
      const body = materializeCards(hand, g.vals);
      if (!body) continue;
      const bodySet = new Set(g.vals);
      const singles = pickKickerSingles(counts, bodySet, g.k, 1, false);
      if (singles.length > 0) push([...body, ...singles[0]]);
      const pairs = pickKickerPairs(counts, bodySet, g.k, 1, false);
      if (pairs.length > 0) push([...body, ...pairs[0]]);
      push(body);
    }
    // 2. 连对
    for (const g of decomp.rawGroups.filter((x) => x.type === "double_straight").sort((a, b) => a.main - b.main)) {
      push(materializeCards(hand, g.vals));
    }
    // 3. 顺子
    for (const g of decomp.rawGroups.filter((x) => x.type === "straight").sort((a, b) => a.main - b.main)) {
      push(materializeCards(hand, g.vals));
    }
    // 4. 三带一 / 三带二 / 三张（低位优先）
    for (const g of decomp.triples.slice().sort((a, b) => a.main - b.main)) {
      const body = materializeCards(hand, g.vals);
      if (!body) continue;
      const exclude = new Set([g.main]);
      const lowSingle = decomp.singles.find((s) => s.main <= 13 && !exclude.has(s.main));
      if (lowSingle) {
        push([...body, ...materializeCards(hand, lowSingle.vals)]);
      } else {
        const lowPair = decomp.pairs.find((p) => p.main <= 12 && !exclude.has(p.main));
        if (lowPair) {
          push([...body, ...materializeCards(hand, lowPair.vals)]);
        } else {
          const ks = pickKickerSingles(counts, exclude, 1, 1, false);
          if (ks.length > 0 && ks[0][0].val <= 14) push([...body, ...ks[0]]);
        }
      }
      push(body);
    }
    // 5. 对子（低位优先）
    for (const g of decomp.pairs.slice().sort((a, b) => a.main - b.main)) {
      push(materializeCards(hand, g.vals));
    }
    // 6. 单张（低位优先）
    for (const g of decomp.singles.slice().sort((a, b) => a.main - b.main)) {
      push(materializeCards(hand, g.vals));
    }
    // 7. 炸弹 / 王炸（垫后）
    for (const g of decomp.rawGroups.filter((x) => x.type === "bomb").sort((a, b) => a.main - b.main)) {
      push(materializeCards(hand, g.vals));
    }
    for (const g of decomp.rawGroups.filter((x) => x.type === "rocket")) {
      push(materializeCards(hand, g.vals));
    }

    if (out.length === 0) {
      const lowest = hand.slice().sort((a, b) => a.val - b.val)[0];
      push([lowest]);
    }
    return out;
  }

  // 智能叫地主评分（返回 want + score 0..3）
  function chooseBid(hand, difficulty = "standard", currentHighBid = 0) {
    const info = evaluateHand(hand);
    let score = info.strength;
    if (difficulty === "casual") score += (Math.random() - 0.5) * 4.2;
    else if (difficulty === "standard") score += (Math.random() - 0.5) * 1.4;
    else score += (info.bombs >= 1 ? 0.6 : 0) + (info.hasRocket ? 0.9 : 0);

    let bid = 0;
    if (score >= 10.5) bid = 3;
    else if (score >= 7.0) bid = 2;
    else if (score >= 3.8) bid = 1;

    if (bid <= currentHighBid) return { want: false, score: 0, evalScore: info.strength };
    return { want: true, score: bid, evalScore: info.strength };
  }

  // 判断当前牌是否“无人能压”（用于 challenge 难度收牌控场）
  function isBossCard(val, myHand, playedCounts) {
    const myCnt = buildCountsArray(myHand);
    for (let v = val + 1; v <= 17; v++) {
      const total = INITIAL_DECK_COUNTS[v] || 0;
      const seen = (playedCounts && playedCounts[v] ? playedCounts[v] : 0) + myCnt[v];
      if (seen < total) return false;
    }
    return true;
  }

  // 核心智能出牌决策（兼容休闲 / 标准 / 挑战）
  function choosePlay(hand, prevPattern, stateInfo = {}) {
    if (!Array.isArray(hand) || hand.length === 0) return null;
    const difficulty = stateInfo.difficulty || "standard";
    const seat = stateInfo.seat ?? 0;
    const landlord = stateInfo.landlord ?? -1;
    const lastSeat = stateInfo.lastSeat ?? -1;
    const handCounts = Array.isArray(stateInfo.handCounts) ? stateInfo.handCounts : [17, 17, 17];
    const playedCounts = stateInfo.playedCounts || null;

    const isLandlord = landlord === seat;
    const nextSeat = (seat + 1) % 3;
    const teammateSeat = !isLandlord && landlord >= 0 ? [0, 1, 2].find((s) => s !== seat && s !== landlord) : -1;
    const isNextLandlord = !isLandlord && landlord === nextSeat;
    const isTeammateLead = Boolean(prevPattern && !isLandlord && landlord >= 0 && lastSeat === teammateSeat);
    const opponentMinCards = isLandlord
      ? Math.min(handCounts[(seat + 1) % 3] ?? 17, handCounts[(seat + 2) % 3] ?? 17)
      : (landlord >= 0 ? (handCounts[landlord] ?? 17) : Math.min(handCounts[(seat + 1) % 3] ?? 17, handCounts[(seat + 2) % 3] ?? 17));
    const teammateCards = teammateSeat >= 0 ? (handCounts[teammateSeat] ?? 17) : 99;

    // 1. 一手出完必胜！
    const wholePat = analyzePattern(hand);
    if (wholePat && canBeat(prevPattern, wholePat)) {
      return sortHand(hand);
    }

    const beforeDecomp = decomposeHand(hand);

    // 2. 自由首发
    if (!prevPattern) {
      const leads = findLeadCandidates(hand);
      if (leads.length === 0) return [hand[hand.length - 1]];

      const scored = leads.map((cards) => {
        const pat = analyzePattern(cards);
        const rem = removeCardsByIds(hand, cards);
        const after = decomposeHand(rem);
        let s = (beforeDecomp.effectiveTurns - after.effectiveTurns) * 10;

        // 优先出多牌型减少回合数
        if (pat.type === "plane" || pat.type === "plane1" || pat.type === "plane2") s += 9.5;
        else if (pat.type === "double_straight") s += 8.0;
        else if (pat.type === "straight") s += 7.0 + Math.min(3, pat.len - 5);
        else if (pat.type === "triple1" || pat.type === "triple2") s += 5.5;
        else if (pat.type === "triple") s += 4.2;
        else if (pat.type === "pair") s += 2.6;
        else if (pat.type === "single") s += 1.2;

        // 避免过早交出炸弹/王炸，除非只剩两手必胜
        if (pat.type === "bomb" || pat.type === "rocket") {
          s -= after.effectiveTurns <= 1 ? -22 : 24;
        }
        // 避免首发就丢大牌 2 / 王
        if (pat.main >= 16 && after.effectiveTurns > 1) s -= 9;
        else if (pat.main === 15 && after.effectiveTurns > 1) s -= 5;
        else s -= (pat.main - 3) * 0.35;

        // 对手只剩 1 张：尽量不出低单张，改出对子/组合/最大单张
        if (opponentMinCards === 1 && pat.type === "single") {
          if (pat.main < 14) s -= 18;
          else s += 4;
        }
        // 队友报单（仅 1 张）：喂低单张放队友走牌！
        if (!isLandlord && teammateCards === 1 && pat.type === "single" && pat.main <= 12) {
          s += 30 - pat.main * 0.5;
        }
        // 队友报双（2 张）：喂低对子
        if (!isLandlord && teammateCards === 2 && pat.type === "pair" && pat.main <= 11) {
          s += 22 - pat.main * 0.5;
        }
        // 一手收尾加权
        if (after.effectiveTurns === 1) s += 18;
        // 挑战难度识别无敌牌（收尾稳赢）
        if (difficulty === "challenge" && pat.type === "single" && isBossCard(pat.main, hand, playedCounts) && after.effectiveTurns <= 2) {
          s += 10;
        }

        return { cards, pat, score: s };
      });

      scored.sort((a, b) => b.score - a.score);
      if (difficulty === "casual" && scored.length > 1 && Math.random() < 0.32) {
        const pick = scored[Math.min(scored.length - 1, Math.floor(Math.random() * 2))];
        return pick.cards;
      }
      return scored[0].cards;
    }

    // 3. 跟牌压制
    const cands = findAllBeatingPlays(hand, prevPattern, { allowBombSplit: false });
    if (cands.length === 0) return null;

    // 队友出牌时的忍让逻辑（标准/挑战难度）
    if (isTeammateLead && difficulty !== "casual") {
      const canWinNow = cands.some((cs) => cs.length === hand.length);
      if (!canWinNow) {
        if (teammateCards <= 3) return null;
        if (
          prevPattern.type === "bomb" ||
          prevPattern.type === "rocket" ||
          prevPattern.main >= 14 ||
          (prevPattern.len >= 5 && prevPattern.main >= 11)
        ) {
          return null;
        }
      }
    }

    const scored = [];
    for (const cards of cands) {
      const pat = analyzePattern(cards);
      if (!pat || !canBeat(prevPattern, pat)) continue;
      const rem = removeCardsByIds(hand, cards);
      if (rem.length === 0) return cards; // 立即获胜

      const after = decomposeHand(rem);
      const isBombPlay = pat.type === "bomb" || pat.type === "rocket";
      const deltaTurns = beforeDecomp.effectiveTurns - after.effectiveTurns;
      const controlLoss = Math.max(0, beforeDecomp.control - after.control);

      let s = deltaTurns * 9 - controlLoss * 1.45 - pat.main * 0.22;

      // 剩余一手稳赢
      if (after.effectiveTurns <= 1) s += 32;
      // 炸弹控制策略
      if (isBombPlay) {
        const urgent = opponentMinCards <= 3 || (isLandlord && opponentMinCards <= 4);
        const hugeLead = prevPattern.type === "bomb" || prevPattern.len >= 8;
        if (after.effectiveTurns <= 1) s += 26;
        else if (urgent) s += 16;
        else if (hugeLead && beforeDecomp.effectiveTurns <= 5) s += 8;
        else s -= 26;
      }

      // 队友出中大牌：谨慎接牌，除非顺牌且不破坏结构
      if (isTeammateLead) {
        if (difficulty === "casual") {
          if (prevPattern.main >= 12) s -= 6;
        } else {
          if (prevPattern.main >= 11) s -= 16;
          else s -= 6;
          if (isBombPlay && opponentMinCards > 2) s -= 30;
        }
      }

      // 顶牌策略：下家是地主且快出完时，单张/对子顶高牌阻拦！
      if (isNextLandlord && opponentMinCards <= 5 && prevPattern.type === "single" && !isBombPlay) {
        if (pat.main >= 12 && pat.main <= 15) s += 5.5;
        else if (pat.main < 10) s -= 4;
      }

      // 对手危险时鼓励积极压制
      if (opponentMinCards <= 2 && !isTeammateLead) {
        s += 12;
      } else if (opponentMinCards <= 4 && !isTeammateLead) {
        s += 5;
      }

      scored.push({ cards, pat, score: s, isBombPlay });
    }

    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score);

    const best = scored[0];
    // 判断是否宁愿“不出”以保留牌型
    const mustStop = !isTeammateLead && opponentMinCards <= 2;
    if (!mustStop) {
      if (best.isBombPlay && best.score < 0) return null;
      if (difficulty !== "casual" && best.score < -3.2 && opponentMinCards > 4) return null;
      if (isTeammateLead && difficulty !== "casual" && best.score < 1.5) return null;
      if (difficulty === "casual" && !best.isBombPlay && isTeammateLead && prevPattern.main >= 11 && Math.random() < 0.7) {
        return null;
      }
    }

    if (difficulty === "casual" && scored.length > 1 && !best.isBombPlay && Math.random() < 0.25) {
      const alt = scored[1];
      if (!alt.isBombPlay && alt.score > -5) return alt.cards;
    }

    return best.cards;
  }

  // 记牌器统计（严格只依赖自己视角手牌 + 公共已出牌，绝对不窥探他人手牌）
  function computeTrackerCounts(myHand, publicPlayedCards) {
    const rem = {};
    for (const v of TRACKER_ORDER) rem[v] = INITIAL_DECK_COUNTS[v];
    if (Array.isArray(myHand)) {
      for (const c of myHand) {
        if (c && rem[c.val] > 0) rem[c.val]--;
      }
    }
    if (Array.isArray(publicPlayedCards)) {
      for (const c of publicPlayedCards) {
        if (c && rem[c.val] > 0) rem[c.val]--;
      }
    }
    return rem;
  }

  const DoudizhuEngine = {
    DDZ_LABELS,
    PATTERN_LABELS,
    TRACKER_ORDER,
    INITIAL_DECK_COUNTS,
    analyzePattern,
    canBeat,
    findAllBeatingPlays,
    findBeatingPlay,
    findLeadCandidates,
    decomposeHand,
    evaluateHand,
    chooseBid,
    choosePlay,
    computeTrackerCounts,
    sortHand,
    getCardAssetPath,
  };

  win.DoudizhuEngine = DoudizhuEngine;
  win.Games.generateDoudizhuDeal = generateDoudizhuDeal;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { DoudizhuEngine, generateDoudizhuDeal };
  }

  // ================= 浏览器 UI 控制器 =================
  win.Games.createDoudizhu = function (ctx) {
    const isAuthoritative = ctx.mode === "online" && Boolean(ctx.initData && ctx.initData.authoritative);
    const validDeal =
      ctx.initData &&
      Array.isArray(ctx.initData.hands) &&
      ctx.initData.hands.length === 3 &&
      ctx.initData.hands.every((h) => Array.isArray(h)) &&
      Array.isArray(ctx.initData.kitty);
    const deal = validDeal
      ? JSON.parse(JSON.stringify(ctx.initData))
      : generateDoudizhuDeal();

    if (ctx.mode === "online" && !validDeal && typeof ctx.log === "function") {
      ctx.log("doudizhu.init -> 未收到有效发牌数据，已使用本地随机发牌。", "warn");
    }

    const myRole = ctx.myRole || ctx.role || (ctx.seat === 0 ? "host" : "guest");
    const isSpectator = Boolean(
      typeof ctx.isSpectator === "function" ? ctx.isSpectator() : myRole === "spectator"
    );
    const isHost = !isSpectator && myRole === "host";
    const mySeat = isSpectator
      ? 0
      : ctx.mode === "online"
      ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat < 3 ? ctx.seat : (isHost ? 0 : 1))
      : 0;
    const useScoreBidding = ctx.mode !== "online";

    let hands = deal.hands.map((h) => sortHand(h));
    let kitty = deal.kitty.slice();
    let phase = deal.phase || "bidding"; // bidding | playing | gameover
    let turn = deal.turn ?? deal.firstBidder ?? 0;
    let landlord = deal.landlord ?? -1;
    let bidPassedCount = deal.bidPassedCount ?? 0;
    let highestBid = deal.highestBid ?? 0;
    let highestBidder = deal.highestBidder ?? -1;
    let bidTurnsDone = deal.bidTurnsDone ?? 0;
    let bidScore = deal.bidScore ?? 1;
    let bombCount = deal.bombCount ?? 0;
    let springType = deal.springType ?? null; // "spring" | "anti_spring" | null
    let playCounts = Array.isArray(deal.playCounts) ? deal.playCounts.slice(0, 3) : [0, 0, 0];
    let lastPlay = deal.lastPlay ?? null; // { seat, cards, pattern }
    let seatLastAction = Array.isArray(deal.seatLastAction) ? deal.seatLastAction.slice(0, 3) : [null, null, null];
    let passStreak = deal.passStreak ?? 0;
    let winnerSeat = deal.winnerSeat ?? -1;
    let selectedIds = new Set();
    let publicPlayedMap = new Map(); // cardId -> card（去重记牌）
    let alertedSeats = new Set();
    let alertedLevelBySeat = [0, 0, 0]; // 0=未报警, 2=已报两张, 1=已报一张
    let resultDismissed = false;

    // 提示轮播状态
    let hintCandidates = [];
    let hintKey = "";
    let hintIdx = -1;

    // 拖拽划选状态
    let dragActive = false;
    let dragMode = "select"; // select | deselect
    let dragTouched = new Set();
    let lastSelectSfxAt = 0;

    // 定时器与生命周期
    let aiTimer = null;
    let pendingAi = null;
    let fxTimers = [];
    let shakeTimer = null;
    let paused = false;
    let destroyed = false;
    let reported = false;
    let hasHydratedAuthState = false;
    let lastSeenAuthPlayKey = "";
    let lastSeenAuthPassKey = "";
    let lastSeenAuthBidKey = "";
    let lastBgmId = "";
    let currentTheme = readTheme();
    let difficulty = loadDifficulty();
    let trackerOpen = loadTrackerOpen();

    function readTheme() {
      try {
        if (typeof ctx.getTheme === "function") {
          const t = ctx.getTheme();
          if (t) return String(t);
        }
      } catch { /* ignore */ }
      return (typeof document !== "undefined" && document.body && document.body.dataset.theme) || "vscode";
    }

    function loadDifficulty() {
      try {
        const v = win.localStorage.getItem(DIFF_STORAGE_KEY);
        if (v === "casual" || v === "standard" || v === "challenge") return v;
      } catch { /* ignore */ }
      return "standard";
    }

    function saveDifficulty(next) {
      difficulty = next;
      try {
        win.localStorage.setItem(DIFF_STORAGE_KEY, next);
      } catch { /* ignore */ }
    }

    function loadTrackerOpen() {
      try {
        const v = win.localStorage.getItem(TRACKER_STORAGE_KEY);
        if (v === "0") return false;
        if (v === "1") return true;
      } catch { /* ignore */ }
      return true;
    }

    function saveTrackerOpen(next) {
      trackerOpen = Boolean(next);
      try {
        win.localStorage.setItem(TRACKER_STORAGE_KEY, trackerOpen ? "1" : "0");
      } catch { /* ignore */ }
    }

    function hasTrackerAccess() {
      return ctx.economy && typeof ctx.economy.hasFeature === "function"
        ? Boolean(ctx.economy.hasFeature("doudizhu_tracker"))
        : true;
    }

    function notifyEconomyMatchStart() {
      if (isSpectator || !ctx.economy || typeof ctx.economy.notifyMatchStart !== "function") return;
      ctx.economy.notifyMatchStart("doudizhu_tracker", JSON.stringify([hands, kitty]));
    }

    function playSfx(name) {
      try {
        if (win.GameSfx && typeof win.GameSfx.play === "function") {
          win.GameSfx.play(name, { isMuted: ctx.isMuted, isStealth: ctx.isStealth });
        }
      } catch { /* ignore */ }
    }

    function isStealthNow() {
      try {
        return typeof ctx.isStealth === "function" && Boolean(ctx.isStealth());
      } catch {
        return false;
      }
    }

    function isMutedNow() {
      try {
        return typeof ctx.isMuted === "function" && Boolean(ctx.isMuted());
      } catch {
        return false;
      }
    }

    function isAudioSilent() {
      return destroyed || paused || isStealthNow() || isMutedNow();
    }

    function getSeatGender(seat) {
      try {
        const pref = win.GameAudio?.getPrefs?.()?.ddzVoiceGender;
        if (pref === "m" || pref === "f") return pref;
      } catch { /* ignore */ }
      const player =
        getPlayerBySeat(seat) ||
        (Array.isArray(ctx.players) ? ctx.players[seat] : null);
      const rawPeerId = player && player.peerId != null ? String(player.peerId) : "";
      if (rawPeerId) {
        let hash = 0;
        for (let i = 0; i < rawPeerId.length; i++) {
          hash = (hash * 31 + rawPeerId.charCodeAt(i)) | 0;
        }
        return Math.abs(hash) % 2 === 1 ? "f" : "m";
      }
      return seat % 2 === 1 ? "f" : "m";
    }

    function playVoice(eventId, seat, priority = 1) {
      if (!eventId || isAudioSilent()) return false;
      try {
        if (!win.GameAudio || typeof win.GameAudio.playVoice !== "function") return false;
        return Boolean(
          win.GameAudio.playVoice(eventId, {
            gender: getSeatGender(seat),
            priority,
            channel: "voice",
            isMuted: ctx.isMuted,
            isStealth: ctx.isStealth,
          })
        );
      } catch {
        return false;
      }
    }

    function playVoiceChainItems(items, seat, defaultToSeatGender = true) {
      if (!Array.isArray(items) || items.length === 0 || isAudioSilent()) return;
      const fallbackGender = defaultToSeatGender ? getSeatGender(seat) : undefined;
      try {
        if (!win.GameAudio || typeof win.GameAudio.playVoiceChain !== "function") return;
        win.GameAudio.playVoiceChain(
          items.map((item) => {
            const entry = {
              eventId: item.eventId,
              delayMs: item.delayMs,
              priority: item.priority ?? 1,
            };
            const g = item.gender !== undefined ? item.gender : fallbackGender;
            if (g === "m" || g === "f") entry.gender = g;
            return entry;
          }),
          {
            channel: "voice",
            isMuted: ctx.isMuted,
            isStealth: ctx.isStealth,
          }
        );
      } catch { /* ignore */ }
    }

    function getPatternVoiceSpec(pat) {
      if (!pat || !pat.type) return null;
      switch (pat.type) {
        case "single":
          return pat.main >= 3 && pat.main <= 17
            ? { eventId: `ddz_single_${pat.main}`, priority: 1 }
            : null;
        case "pair":
          return pat.main >= 3 && pat.main <= 15
            ? { eventId: `ddz_pair_${pat.main}`, priority: 1 }
            : null;
        case "triple":
          return { eventId: "ddz_triple", priority: 1 };
        case "triple1":
          return { eventId: "ddz_triple1", priority: 1 };
        case "triple2":
          return { eventId: "ddz_triple2", priority: 1 };
        case "straight":
          return { eventId: "ddz_straight", priority: 1 };
        case "double_straight":
          return { eventId: "ddz_double_straight", priority: 1 };
        case "plane":
          return { eventId: "ddz_plane", priority: 1 };
        case "plane1":
          return { eventId: "ddz_plane1", priority: 1 };
        case "plane2":
          return { eventId: "ddz_plane2", priority: 1 };
        case "four2":
          return { eventId: "ddz_four2", priority: 1 };
        case "four2pair":
          return { eventId: "ddz_four2pair", priority: 1 };
        case "bomb":
          return { eventId: "ddz_bomb", priority: 0 };
        case "rocket":
          return { eventId: "ddz_rocket", priority: 0 };
        default:
          return null;
      }
    }

    function playPatternVoice(pat, cards, seat) {
      const resolved = pat || analyzePattern(cards);
      const spec = getPatternVoiceSpec(resolved);
      if (!spec) return false;
      return playVoice(spec.eventId, seat, spec.priority);
    }

    function playPassVoice(seat) {
      const idx = 1 + Math.floor(Math.random() * 3);
      return playVoice(`ddz_pass_${idx}`, seat, 1);
    }

    function playBidVoice(seat, want, score) {
      if (typeof score === "number" && Number.isFinite(score)) {
        const clamped = Math.max(0, Math.min(3, Math.floor(score)));
        return playVoice(`ddz_bid_${clamped}`, seat, 1);
      }
      return playVoice(want ? "ddz_bid_yes" : "ddz_bid_0", seat, 1);
    }

    function consumeAlertEvent(seat) {
      if (!Array.isArray(hands[seat])) return null;
      const count = hands[seat].length;
      if (count !== 1 && count !== 2) return null;
      const prevLevel = alertedLevelBySeat[seat] || 0;
      if (prevLevel > 0 && prevLevel <= count) return null;
      alertedLevelBySeat[seat] = count;
      alertedSeats.add(seat);
      playSfx("cardAlert");
      return count === 1 ? "ddz_alert_1" : "ddz_alert_2";
    }

    function playAlertVoiceIfNeeded(seat, delayMs = 420) {
      const eventId = consumeAlertEvent(seat);
      if (!eventId || isAudioSilent()) return;
      if (win.GameAudio && typeof win.GameAudio.playVoiceChain === "function") {
        playVoiceChainItems([{ eventId, delayMs, priority: 0 }], seat, true);
      } else {
        playVoice(eventId, seat, 0);
      }
    }

    function playPatternAndAlertVoice(pat, cards, seat) {
      const resolved = pat || analyzePattern(cards);
      const patSpec = getPatternVoiceSpec(resolved);
      const isHeavy = Boolean(resolved && (resolved.type === "bomb" || resolved.type === "rocket"));
      const alertEventId = consumeAlertEvent(seat);
      if (isAudioSilent()) return;
      if (patSpec && alertEventId && win.GameAudio && typeof win.GameAudio.playVoiceChain === "function") {
        playVoiceChainItems(
          [
            { eventId: patSpec.eventId, delayMs: 0, priority: patSpec.priority },
            { eventId: alertEventId, delayMs: isHeavy ? 550 : 420, priority: 0 },
          ],
          seat,
          true
        );
        return;
      }
      if (patSpec) {
        playVoice(patSpec.eventId, seat, patSpec.priority);
      }
      if (alertEventId) {
        if (win.GameAudio && typeof win.GameAudio.playVoiceChain === "function") {
          playVoiceChainItems(
            [{ eventId: alertEventId, delayMs: isHeavy ? 550 : 420, priority: 0 }],
            seat,
            true
          );
        } else {
          playVoice(alertEventId, seat, 0);
        }
      }
    }

    function playGameOverAudio(won, seatForSpring) {
      if (isAudioSilent()) return;
      const endEventId = won ? "ddz_win" : "ddz_lose";
      let hasEndEvent = false;
      try {
        hasEndEvent = Boolean(win.GameAudio?.hasEvent?.(endEventId));
      } catch { /* ignore */ }
      const springEvent =
        springType === "spring"
          ? "ddz_spring"
          : springType === "anti_spring"
          ? "ddz_anti_spring"
          : null;
      if (springEvent) {
        if (hasEndEvent && win.GameAudio && typeof win.GameAudio.playVoiceChain === "function") {
          playVoiceChainItems(
            [
              { eventId: springEvent, delayMs: 0, priority: 0, gender: getSeatGender(seatForSpring) },
              { eventId: endEventId, delayMs: 650, priority: 0 },
            ],
            seatForSpring,
            false
          );
        } else {
          playVoice(springEvent, seatForSpring, 0);
          if (hasEndEvent) {
            try {
              win.GameAudio?.playVoice?.(endEventId, {
                priority: 0,
                channel: "voice",
                isMuted: ctx.isMuted,
                isStealth: ctx.isStealth,
              });
            } catch { /* ignore */ }
          } else {
            playSfx(won ? "win" : "lose");
          }
        }
        return;
      }
      if (hasEndEvent) {
        try {
          win.GameAudio?.playVoice?.(endEventId, {
            priority: 0,
            channel: "voice",
            isMuted: ctx.isMuted,
            isStealth: ctx.isStealth,
          });
        } catch { /* ignore */ }
      } else {
        playSfx(won ? "win" : "lose");
      }
    }

    function syncDdzBgm() {
      if (destroyed) return;
      if (phase === "gameover") {
        if (lastBgmId !== null) {
          lastBgmId = null;
          try {
            win.GameAudio?.stopBgm?.({ fadeMs: 350 });
          } catch { /* ignore */ }
        }
        return;
      }
      if (isStealthNow() || paused) return;
      const tense =
        getMultiplier() >= 4 ||
        hands.some((h) => Array.isArray(h) && h.length > 0 && h.length <= 3);
      const nextBgm = tense ? "ddz_bgm_tense" : "ddz_bgm_normal";
      if (nextBgm === lastBgmId) return;
      lastBgmId = nextBgm;
      try {
        win.GameAudio?.setBgm?.(nextBgm, { fadeMs: 500 });
      } catch { /* ignore */ }
    }

    function buildAuthBidKey() {
      if (phase !== "bidding") return "";
      const summary = [0, 1, 2]
        .map((s) => {
          const a = seatLastAction[s];
          if (!a || a.type !== "bid") return "";
          return `${s}=${typeof a.score === "number" ? a.score : a.want ? "y" : "n"}`;
        })
        .join(",");
      return `${turn}:${bidPassedCount}:${summary}`;
    }

    function buildAuthPassKey() {
      if (phase !== "playing") return "";
      const passSeats = [0, 1, 2]
        .filter((s) => seatLastAction[s] && seatLastAction[s].type === "pass")
        .join(",");
      return passSeats ? `${turn}:${passStreak}:${passSeats}` : "";
    }

    function recordPlayedCards(cards) {
      if (!Array.isArray(cards)) return;
      for (const c of cards) {
        if (c && c.id != null && !publicPlayedMap.has(c.id)) {
          publicPlayedMap.set(c.id, c);
        }
      }
    }

    function getPublicPlayedArray() {
      return Array.from(publicPlayedMap.values());
    }

    function getPlayedCountsArray() {
      return buildCountsArray(getPublicPlayedArray());
    }

    function getMultiplier() {
      return Math.max(1, bidScore) * Math.pow(2, bombCount) * (springType ? 2 : 1);
    }

    function safeSendAction(payload, actionType) {
      if (isSpectator || paused || destroyed || typeof ctx.sendAction !== "function") return;
      ctx.sendAction(payload, actionType);
    }

    function clearFxTimers() {
      for (const t of fxTimers) clearTimeout(t);
      fxTimers = [];
      if (shakeTimer) {
        clearTimeout(shakeTimer);
        shakeTimer = null;
      }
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
      if (paused || destroyed || phase === "gameover" || !pendingAi || aiTimer) return;
      pendingAi.startedAt = Date.now();
      const waitMs = Math.max(0, pendingAi.remainingMs);
      aiTimer = setTimeout(() => {
        const task = pendingAi;
        aiTimer = null;
        pendingAi = null;
        if (paused || destroyed || phase === "gameover" || !task) return;
        task.fn();
      }, waitMs);
    }

    function escapeHtml(s) {
      return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function getPlayerBySeat(seat) {
      if (!Array.isArray(ctx.players) || ctx.players.length === 0) return null;
      const exact = ctx.players.find((p) => p && p.seat === seat);
      if (exact) return exact;
      const byIdx = ctx.players[seat];
      return byIdx && typeof byIdx.seat !== "number" ? byIdx : null;
    }

    function seatName(seat) {
      if (ctx.mode === "online") {
        const p = getPlayerBySeat(seat);
        if (p) {
          const nm = p.nickname || p.name;
          if (p.isAi) return nm || `AI-${seat}(托管)`;
          if (p.connected === false) return `${nm || `${seat}号`}(离线托管)`;
          if (nm) return nm;
        }
        if (seat === 0) return ctx.hostName || "房主(0号)";
        if (seat === 1) return ctx.guestName || "AI-1(等待加入)";
        return ctx.guest2Name || "AI-2(托管)";
      }
      if (seat === 0) return ctx.myName || "你";
      return seat === 1 ? "下家 AI" : "上家 AI";
    }

    function isAiSeat(seat) {
      if (ctx.mode === "ai") return seat !== 0;
      if (ctx.mode === "local") return false;
      if (seat === 0) return false;
      if (Array.isArray(ctx.players) && ctx.players.length > 0) {
        const p = getPlayerBySeat(seat);
        if (!p) return true;
        return Boolean(p.isAi || p.connected === false);
      }
      if (seat === 1) return !ctx.guestName;
      if (seat === 2) return !ctx.guest2Name;
      return false;
    }

    function currentViewSeat() {
      return ctx.mode === "local" ? turn : mySeat;
    }

    function isMyTurnNow() {
      return !isSpectator && phase !== "gameover" && (ctx.mode === "local" || turn === mySeat);
    }

    function resetHints() {
      hintCandidates = [];
      hintKey = "";
      hintIdx = -1;
    }

    // ================= DOM 骨架（保留特效层不被重绘打断） =================
    const tableEl = document.createElement("div");
    tableEl.className = "ddz-table ddz-pro";
    tableEl.dataset.ddzTheme = currentTheme;
    tableEl.innerHTML = `
      <div class="ddz-hud-shell" id="ddz-hud-shell"></div>
      <div class="ddz-tracker-shell" id="ddz-tracker-shell"></div>
      <div class="ddz-felt" id="ddz-felt"></div>
      <div class="ddz-fx-layer" id="ddz-fx-layer"></div>
      <div class="ddz-result-shell" id="ddz-result-shell"></div>
    `;
    ctx.container.appendChild(tableEl);

    const hudShell = tableEl.querySelector("#ddz-hud-shell");
    const trackerShell = tableEl.querySelector("#ddz-tracker-shell");
    const feltEl = tableEl.querySelector("#ddz-felt");
    const fxLayer = tableEl.querySelector("#ddz-fx-layer");
    const resultShell = tableEl.querySelector("#ddz-result-shell");

    // 浮层特效（隐身模式静音且禁用抖动）
    function triggerBanner(text, kind) {
      if (destroyed || isStealthNow() || !fxLayer) return;
      const el = document.createElement("div");
      el.className = `ddz-fx-banner ${kind}`;
      el.textContent = text;
      fxLayer.appendChild(el);
      const t = setTimeout(() => {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 1200);
      fxTimers.push(t);
    }

    function triggerTableShake() {
      if (destroyed || isStealthNow()) return;
      tableEl.classList.remove("ddz-shake");
      void tableEl.offsetWidth;
      tableEl.classList.add("ddz-shake");
      if (shakeTimer) clearTimeout(shakeTimer);
      shakeTimer = setTimeout(() => {
        tableEl.classList.remove("ddz-shake");
        shakeTimer = null;
      }, 460);
    }

    // 扑克牌 HTML（优先加载 SVG 资源，未加载或失败时无缝展示矢量 CSS 扑克）
    function renderCardHtml(card, opts = {}) {
      const mini = Boolean(opts.mini);
      const selected = Boolean(opts.selected);
      const interactive = Boolean(opts.interactive);
      const isRed = card.suit === "♥" || card.suit === "♦";
      const isSmallJoker = card.val === 16;
      const isBigJoker = card.val === 17;
      const isJoker = isSmallJoker || isBigJoker;
      const src = getCardAssetPath(card);
      const cached = assetStatusCache.get(src);

      const classes = [
        "ddz-card-item",
        mini ? "is-mini" : "",
        isSmallJoker ? "suit-joker-black" : isBigJoker ? "suit-joker-red" : isRed ? "suit-red" : "",
        selected ? "selected" : "",
        cached === "ok" ? "img-ok" : "",
      ].filter(Boolean).join(" ");

      const imgHtml = cached === "fail"
        ? ""
        : `<img class="ddz-card-img" src="${src}" alt="" draggable="false" />`;

      let fallbackHtml = "";
      if (isJoker) {
        const icon = isBigJoker ? "👑" : "🃏";
        fallbackHtml = `
          <div class="ddz-card-fallback">
            <div class="ddz-card-joker-col"><span>J</span><span>O</span><span>K</span><span>E</span><span>R</span></div>
            <div class="ddz-card-center"><span class="ddz-card-joker-icon">${icon}</span></div>
          </div>`;
      } else {
        const rank = DDZ_LABELS[card.val];
        const isCourt = card.val >= 11 && card.val <= 13;
        const centerHtml = isCourt
          ? `<div class="ddz-card-court-badge"><span>${rank}</span><span style="font-size:11px;">${card.suit}</span></div>`
          : `<span class="ddz-card-suit-lg">${card.suit}</span>`;
        fallbackHtml = `
          <div class="ddz-card-fallback">
            <div class="ddz-card-corner">
              <span class="ddz-card-rank">${rank}</span>
              <span class="ddz-card-suit-sm">${card.suit}</span>
            </div>
            <div class="ddz-card-center">${centerHtml}</div>
          </div>`;
      }

      return `<div class="${classes}" ${interactive ? `data-cid="${card.id}"` : ""} data-src="${src}">${fallbackHtml}${imgHtml}</div>`;
    }

    function renderMiniCardBack() {
      return `<div class="ddz-card-item is-mini is-back"><div class="ddz-card-back-inner">✦</div></div>`;
    }

    function wireCardImages(container) {
      if (!container) return;
      container.querySelectorAll(".ddz-card-img").forEach((img) => {
        const cardNode = img.parentElement;
        const src = cardNode ? cardNode.dataset.src : "";
        if (!cardNode || !src) return;
        const cached = assetStatusCache.get(src);
        if (cached === "ok") {
          cardNode.classList.add("img-ok");
          return;
        }
        if (cached === "fail") {
          img.remove();
          return;
        }
        if (img.complete) {
          if (img.naturalWidth > 0) {
            assetStatusCache.set(src, "ok");
            cardNode.classList.add("img-ok");
          } else {
            assetStatusCache.set(src, "fail");
            img.remove();
          }
          return;
        }
        img.addEventListener("load", () => {
          assetStatusCache.set(src, "ok");
          cardNode.classList.add("img-ok");
        }, { once: true });
        img.addEventListener("error", () => {
          assetStatusCache.set(src, "fail");
          img.remove();
        }, { once: true });
      });
    }

    function renderMiniBackFan(count) {
      if (count <= 0) return "";
      const visible = Math.min(5, count);
      let html = "";
      for (let i = 0; i < visible; i++) html += `<div class="ddz-mini-back"></div>`;
      return `<div class="ddz-mini-back-fan">${html}</div>`;
    }

    function renderPlayedHtml(seat) {
      const act = seatLastAction[seat];
      if (!act) return `<span class="ddz-act-pill is-empty">—</span>`;
      if (act.type === "play" && Array.isArray(act.cards)) {
        const pat = act.pattern || analyzePattern(act.cards);
        const patLabel = pat ? (PATTERN_LABELS[pat.type] || pat.type) : "";
        const isBig = pat && (pat.type === "bomb" || pat.type === "rocket" || pat.type === "plane" || pat.type === "plane1" || pat.type === "plane2" || pat.type === "double_straight" || pat.type === "straight");
        const count = act.cards.length;
        const ml = count <= 5 ? -14 : count <= 8 ? -20 : count <= 12 ? -24 : -26;
        const cardsHtml = act.cards.map((c) => renderCardHtml(c, { mini: true })).join("");
        return `
          <div class="ddz-played-cards" style="--ddz-played-ml:${ml}px;">${cardsHtml}</div>
          ${patLabel ? `<span class="ddz-pattern-chip${isBig ? " is-big" : ""}">${patLabel}</span>` : ""}
        `;
      }
      if (act.type === "pass") return `<span class="ddz-act-pill">不出</span>`;
      if (act.type === "bid") {
        if (typeof act.score === "number") {
          return `<span class="ddz-act-pill${act.score > 0 ? " is-bid" : ""}">${act.score > 0 ? `叫 ${act.score} 分` : "不叫"}</span>`;
        }
        return `<span class="ddz-act-pill${act.want ? " is-bid" : ""}">${act.want ? "叫地主！" : "不叫"}</span>`;
      }
      return "";
    }

    function getSelectionFeedback() {
      const viewSeat = currentViewSeat();
      if (phase !== "playing" || !isMyTurnNow() || selectedIds.size === 0) return null;
      const chosen = hands[viewSeat].filter((c) => selectedIds.has(c.id));
      const pat = analyzePattern(chosen);
      const prev = lastPlay && lastPlay.seat !== turn ? lastPlay.pattern : null;
      if (!pat) {
        return { ok: false, text: `已选 ${chosen.length} 张 · 非法牌型` };
      }
      const label = PATTERN_LABELS[pat.type] || pat.type;
      if (!canBeat(prev, pat)) {
        return { ok: false, text: `已选 ${label} · 无法压过` };
      }
      return { ok: true, text: `已选 ${chosen.length} 张 · ${label} ✓` };
    }

    function updateSelectionUiOnly() {
      const handArea = feltEl.querySelector("#ddz-hand-fan");
      if (handArea) {
        handArea.querySelectorAll(".ddz-card-item").forEach((node) => {
          const cid = Number(node.dataset.cid);
          node.classList.toggle("selected", selectedIds.has(cid));
        });
      }
      const fb = getSelectionFeedback();
      const previewEl = feltEl.querySelector("#ddz-sel-preview");
      if (previewEl) {
        if (fb) {
          previewEl.textContent = fb.text;
          previewEl.className = `ddz-sel-preview ${fb.ok ? "is-valid" : "is-invalid"}`;
          previewEl.style.visibility = "visible";
        } else {
          previewEl.textContent = "";
          previewEl.style.visibility = "hidden";
        }
      }
      const playBtn = feltEl.querySelector("#ddz-play");
      if (playBtn) {
        playBtn.disabled = !fb || !fb.ok;
      }
    }

    function updateHandOverlap() {
      const handArea = feltEl.querySelector("#ddz-hand-fan");
      if (!handArea) return;
      const cards = handArea.querySelectorAll(".ddz-card-item");
      const n = cards.length;
      if (n <= 1) {
        handArea.style.setProperty("--ddz-hand-ml", "0px");
        return;
      }
      const areaW = handArea.clientWidth || 760;
      const cardW = cards[0].offsetWidth || 72;
      const avail = Math.max(240, areaW - 24);
      const maxStep = Math.min(54, cardW - 14);
      const rawStep = (avail - cardW) / (n - 1);
      const step = Math.max(21, Math.min(maxStep, rawStep));
      const ml = -(cardW - step);
      handArea.style.setProperty("--ddz-hand-ml", `${ml.toFixed(1)}px`);
    }

    // 绑定拖拽划选 + 点击切换 + 右键快出 + 双击清空
    function bindHandPointerEvents(handArea) {
      handArea.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        if (paused || destroyed || !isMyTurnNow() || phase !== "playing") return;
        const cardEl = e.target.closest(".ddz-card-item");
        if (!cardEl || !handArea.contains(cardEl)) return;
        e.preventDefault();
        const cid = Number(cardEl.dataset.cid);
        if (!Number.isFinite(cid)) return;

        dragActive = true;
        dragTouched = new Set([cid]);
        dragMode = selectedIds.has(cid) ? "deselect" : "select";
        if (dragMode === "select") selectedIds.add(cid);
        else selectedIds.delete(cid);

        const now = Date.now();
        if (now - lastSelectSfxAt > 40) {
          lastSelectSfxAt = now;
          playSfx("cardSelect");
        }
        updateSelectionUiOnly();
      });
    }

    function onGlobalPointerMove(e) {
      if (!dragActive || paused || destroyed || phase !== "playing") return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const cardEl = el && el.closest ? el.closest(".ddz-card-item") : null;
      if (!cardEl || !feltEl.contains(cardEl) || !cardEl.dataset.cid) return;
      const cid = Number(cardEl.dataset.cid);
      if (!Number.isFinite(cid) || dragTouched.has(cid)) return;
      dragTouched.add(cid);
      if (dragMode === "select") selectedIds.add(cid);
      else selectedIds.delete(cid);

      const now = Date.now();
      if (now - lastSelectSfxAt > 42) {
        lastSelectSfxAt = now;
        playSfx("cardSelect");
      }
      updateSelectionUiOnly();
    }

    function onGlobalPointerUp() {
      if (!dragActive) return;
      dragActive = false;
      dragTouched.clear();
    }

    function handlePlaySelected() {
      if (paused || destroyed || !isMyTurnNow() || phase !== "playing") return;
      const chosen = hands[turn].filter((c) => selectedIds.has(c.id));
      const pat = analyzePattern(chosen);
      const prev = lastPlay && lastPlay.seat !== turn ? lastPlay.pattern : null;
      if (!pat) {
        ctx.log("doudizhu.invalid -> 所选牌不构成合法牌型！", "warn");
        return;
      }
      if (!canBeat(prev, pat)) {
        ctx.log("doudizhu.invalid -> 无法压过桌面上的牌！", "warn");
        return;
      }
      applyAction({ type: "play", seat: turn, cardIds: chosen.map((c) => c.id) }, false);
    }

    function handleHintClick() {
      if (paused || destroyed || !isMyTurnNow() || phase !== "playing") return;
      const prev = lastPlay && lastPlay.seat !== turn ? lastPlay.pattern : null;
      const key = `${turn}:${lastPlay ? `${lastPlay.seat}-${lastPlay.cards.map((c) => c.id).join(",")}` : "free"}:${hands[turn].map((c) => c.id).join(",")}`;
      if (hintKey !== key) {
        hintKey = key;
        hintCandidates = prev ? findAllBeatingPlays(hands[turn], prev) : findLeadCandidates(hands[turn]);
        hintIdx = -1;
      }
      if (hintCandidates.length === 0) {
        selectedIds.clear();
        updateSelectionUiOnly();
        ctx.log("doudizhu.hint -> 没有大过桌面的牌，建议点「不出」。", "warn");
        return;
      }
      hintIdx = (hintIdx + 1) % hintCandidates.length;
      const pick = hintCandidates[hintIdx];
      const pat = analyzePattern(pick);
      selectedIds.clear();
      for (const c of pick) selectedIds.add(c.id);
      playSfx("cardSelect");
      updateSelectionUiOnly();
      if (typeof ctx.log === "function") {
        ctx.log(
          `doudizhu.hint -> 提示 ${hintIdx + 1}/${hintCandidates.length}：${pick.map((c) => DDZ_LABELS[c.val]).join(" ")} [${pat ? PATTERN_LABELS[pat.type] : ""}]`,
          "info"
        );
      }
    }

    // 右键快出 / 不出，双击空白处清空选牌
    tableEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (paused || destroyed || !isMyTurnNow() || phase !== "playing") return;
      if (selectedIds.size > 0) {
        handlePlaySelected();
      } else if (lastPlay && lastPlay.seat !== turn) {
        applyAction({ type: "pass", seat: turn }, false);
      }
    });

    tableEl.addEventListener("dblclick", (e) => {
      if (paused || destroyed || !isMyTurnNow() || phase !== "playing") return;
      if (e.target.closest(".ddz-card-item") || e.target.closest("button")) return;
      if (selectedIds.size > 0) {
        selectedIds.clear();
        updateSelectionUiOnly();
      }
    });

    document.addEventListener("pointermove", onGlobalPointerMove);
    document.addEventListener("pointerup", onGlobalPointerUp);
    document.addEventListener("pointercancel", onGlobalPointerUp);

    let resizeObserver = null;
    const onWinResize = () => updateHandOverlap();
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => updateHandOverlap());
      resizeObserver.observe(tableEl);
    } else {
      win.addEventListener("resize", onWinResize);
    }

    // ================= 渲染主函数 =================
    function render() {
      if (destroyed) return;
      const viewSeat = currentViewSeat();
      const leftSeat = (viewSeat + 2) % 3;
      const rightSeat = (viewSeat + 1) % 3;
      const isMyTurn = isMyTurnNow();
      const mult = getMultiplier();

      const statusStr =
        phase === "gameover"
          ? `牌局结束：${winnerSeat === landlord ? "地主" : "农民"}获胜！(${seatName(winnerSeat)} 出完 · ×${mult})`
          : phase === "bidding"
          ? `叫地主阶段 · 轮到 ${seatName(turn)}${useScoreBidding && highestBid > 0 ? ` (当前 ${highestBid} 分)` : ""}`
          : `出牌阶段 · 轮到 ${seatName(turn)}${landlord === turn ? " (地主)" : ""} · ×${mult}`;
      ctx.setStatus(statusStr);

      // 1. 顶部 HUD 栏
      const showDiff = ctx.mode === "ai" || (ctx.mode === "online" && isHost);
      const diffHtml = showDiff
        ? `<div class="ddz-diff-group" title="AI 难度">
            ${["casual", "standard", "challenge"]
              .map(
                (k) =>
                  `<button type="button" class="ddz-diff-btn${difficulty === k ? " active" : ""}" data-diff="${k}">${DIFF_LABELS[k]}</button>`
              )
              .join("")}
          </div>`
        : "";
      const springTag = springType === "spring" ? " · 春天!" : springType === "anti_spring" ? " · 反春天!" : "";
      const trackerAllowed = hasTrackerAccess();
      const showTracker = trackerAllowed && trackerOpen;

      hudShell.innerHTML = `
        <div class="ddz-hud-bar">
          <div class="ddz-hud-left">
            <span class="ddz-pill ddz-pill-mult">底分 ${bidScore} · 倍数 ×${mult}${bombCount > 0 ? ` (炸×${bombCount})` : ""}${springTag}</span>
            <span class="ddz-pill">${ctx.mode === "online" ? "联机局" : ctx.mode === "local" ? "同屏热座" : "人机对战"}</span>
          </div>
          <div class="ddz-hud-right">
            ${diffHtml}
            <button type="button" class="ddz-pill ddz-pill-btn${trackerAllowed ? (showTracker ? " active" : "") : " is-locked"}" id="ddz-tracker-toggle" title="${trackerAllowed ? "切换记牌器显示" : "记牌器未解锁，点击解锁"}">${trackerAllowed ? `📊 记牌器${showTracker ? " ▾" : " ▸"}` : "记牌器 🔒"}</button>
          </div>
        </div>
      `;

      // 2. 记牌器条（仅使用我方视角手牌 + 公共已出牌）
      if (showTracker) {
        const rem = computeTrackerCounts(hands[viewSeat], getPublicPlayedArray());
        trackerShell.innerHTML = `<div class="ddz-tracker-bar">${TRACKER_ORDER.map((v) => {
          const c = rem[v] || 0;
          const rankLabel = v === 17 ? "大" : v === 16 ? "小" : DDZ_LABELS[v];
          const isJoker = v >= 16;
          const isHigh = v === 15 || v === 14;
          const cls = `ddz-tracker-cell${c === 0 ? " is-empty" : ""}${c === 4 ? " is-bomb-risk" : ""}`;
          return `<div class="${cls}" title="${DDZ_LABELS[v]} 剩余未见 ${c} 张"><span class="ddz-tracker-rank${isJoker ? " rank-joker" : isHigh ? " rank-high" : ""}">${rankLabel}</span><span class="ddz-tracker-cnt">${c}</span></div>`;
        }).join("")}</div>`;
      } else {
        trackerShell.innerHTML = "";
      }

      // 3. 底牌
      const kittyHtml =
        landlord >= 0 || phase === "gameover"
          ? kitty.map((c) => renderCardHtml(c, { mini: true })).join("")
          : `${renderMiniCardBack()}${renderMiniCardBack()}${renderMiniCardBack()}`;

      // 4. 操作按钮栏
      let controlsHtml = "";
      if (phase === "bidding" && isMyTurn) {
        if (useScoreBidding) {
          controlsHtml = `
            <button type="button" class="ddz-btn" id="ddz-bid-0">不叫</button>
            <button type="button" class="ddz-btn ddz-btn-bid" id="ddz-bid-1" ${highestBid >= 1 ? "disabled" : ""}>1 分</button>
            <button type="button" class="ddz-btn ddz-btn-bid" id="ddz-bid-2" ${highestBid >= 2 ? "disabled" : ""}>2 分</button>
            <button type="button" class="ddz-btn ddz-btn-bid-3" id="ddz-bid-3" ${highestBid >= 3 ? "disabled" : ""}>3 分</button>
          `;
        } else {
          controlsHtml = `
            <button type="button" class="ddz-btn ddz-btn-primary" id="ddz-bid-yes">📣 叫地主</button>
            <button type="button" class="ddz-btn" id="ddz-bid-no">🙅 不叫</button>
          `;
        }
      } else if (phase === "playing" && isMyTurn) {
        const mustLead = !lastPlay || lastPlay.seat === turn;
        const fb = getSelectionFeedback();
        controlsHtml = `
          <button type="button" class="ddz-btn" id="ddz-pass" ${mustLead ? "disabled" : ""}>不出</button>
          <button type="button" class="ddz-btn" id="ddz-hint">💡 提示</button>
          <button type="button" class="ddz-btn ddz-btn-primary" id="ddz-play" ${!fb || !fb.ok ? "disabled" : ""}>▶ 出牌</button>
          <span class="ddz-sel-preview${fb ? (fb.ok ? " is-valid" : " is-invalid") : ""}" id="ddz-sel-preview" style="visibility:${fb ? "visible" : "hidden"};">${fb ? fb.text : ""}</span>
        `;
      } else if (phase === "gameover") {
        controlsHtml = `<span class="ddz-wait-hint">牌局结束 · 点击右上角「重开本局」再来一盘</span>`;
      } else {
        controlsHtml = `<span class="ddz-wait-hint">等待 ${escapeHtml(seatName(turn))} ${phase === "bidding" ? "叫牌" : "出牌"}<span class="ddz-thinking-dots"></span></span>`;
      }

      const roleTagHtml = (seat) => {
        if (landlord < 0) return "";
        return landlord === seat
          ? `<span class="ddz-role-tag is-landlord">👑 地主</span>`
          : `<span class="ddz-role-tag is-peasant">农民</span>`;
      };

      const renderOppZone = (seat, posLabel, slotSide) => {
        const cnt = hands[seat].length;
        const isAlert = phase === "playing" && cnt > 0 && cnt <= 2;
        const active = turn === seat && phase !== "gameover";
        return `
          <div class="ddz-opponent-zone">
            <div class="ddz-seat-badge-card${active ? " active-turn" : ""}">
              <div class="ddz-seat-meta">
                <div class="ddz-seat-name-row">
                  <span class="ddz-seat-pos">${posLabel}</span>
                  <span>${escapeHtml(seatName(seat))}</span>
                  ${roleTagHtml(seat)}
                </div>
                <div class="ddz-seat-sub">${active ? `<span>思考中</span><span class="ddz-thinking-dots"></span>` : cnt === 0 ? "已出完" : isAlert ? "⚠️ 报警!" : `剩 ${cnt} 张`}</div>
              </div>
              <div class="ddz-opp-stack-wrap">
                ${renderMiniBackFan(cnt)}
                <span class="ddz-count-badge${isAlert ? " is-alert" : ""}">${cnt}</span>
              </div>
            </div>
            <div class="ddz-played-slot slot-${slotSide}">${renderPlayedHtml(seat)}</div>
          </div>
        `;
      };

      const selfCount = hands[viewSeat].length;
      const kittyNote =
        phase === "bidding"
          ? useScoreBidding && highestBid > 0
            ? `最高 ${highestBid} 分`
            : "叫地主中"
          : phase === "gameover"
          ? `${winnerSeat === landlord ? "地主" : "农民"}胜`
          : lastPlay
          ? `最大：${escapeHtml(seatName(lastPlay.seat))}`
          : "自由出牌";

      feltEl.innerHTML = `
        <div class="ddz-top-grid">
          ${renderOppZone(leftSeat, "上家", "left")}
          <div class="ddz-kitty-panel">
            <span class="ddz-kitty-title">底牌 (3张)</span>
            <div class="ddz-kitty-row">${kittyHtml}</div>
            <span class="ddz-kitty-status">${kittyNote}</span>
          </div>
          ${renderOppZone(rightSeat, "下家", "right")}
        </div>

        <div class="ddz-mid-bar">
          <div class="ddz-self-played-row">${renderPlayedHtml(viewSeat)}</div>
          <div class="ddz-controls-row">${controlsHtml}</div>
        </div>

        <div class="ddz-self-zone${turn === viewSeat && phase !== "gameover" ? " active-turn" : ""}">
          <div class="ddz-self-header">
            <div class="ddz-seat-name-row">
              <span>${escapeHtml(seatName(viewSeat))} (${selfCount}张)</span>
              ${roleTagHtml(viewSeat)}
            </div>
            <span class="ddz-self-tips">左键/划选选牌 · 右键快出/不出 · 双击空白取消</span>
          </div>
          <div class="ddz-hand-fan" id="ddz-hand-fan">
            ${hands[viewSeat]
              .map((c) => renderCardHtml(c, { selected: selectedIds.has(c.id), interactive: true }))
              .join("")}
          </div>
        </div>
      `;

      // 5. 结算弹层
      if (phase === "gameover" && !resultDismissed) {
        const landlordWon = winnerSeat === landlord;
        const myIsLandlord = viewSeat === landlord;
        const iWon = ctx.mode === "local" ? true : landlordWon === myIsLandlord;
        const title = landlordWon ? "👑 地主胜利！" : "🌾 农民胜利！";
        const tags = [
          `<span class="ddz-result-tag">底分 ×${bidScore}</span>`,
          bombCount > 0 ? `<span class="ddz-result-tag">炸弹/王炸 ×${Math.pow(2, bombCount)} (${bombCount}个)</span>` : "",
          springType === "spring" ? `<span class="ddz-result-tag is-spring">🌸 春天 ×2</span>` : "",
          springType === "anti_spring" ? `<span class="ddz-result-tag is-spring">🌸 反春天 ×2</span>` : "",
          `<span class="ddz-result-tag">总倍数 ×${mult}</span>`,
        ].filter(Boolean).join("");

        const seatRows = [0, 1, 2].map((s) => {
          const isW = s === winnerSeat;
          const rLabel = s === landlord ? "👑 地主" : "农民";
          const leftCards = hands[s].length === 0 ? "已出完" : `剩 ${hands[s].length} 张 (${hands[s].map((c) => DDZ_LABELS[c.val]).join(" ")})`;
          return `<div class="ddz-result-seat-row"><span><strong>${escapeHtml(seatName(s))}</strong> · ${rLabel}${isW ? " 🏆" : ""}</span><span style="opacity:0.8;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${leftCards}</span></div>`;
        }).join("");

        resultShell.innerHTML = `
          <div class="ddz-result-overlay">
            <div class="ddz-result-card">
              <div class="ddz-result-title ${iWon ? "is-win" : "is-lose"}">${title}</div>
              <div class="ddz-result-tags">${tags}</div>
              <div class="ddz-result-seats">${seatRows}</div>
              <div class="ddz-result-note">点击右上角「重开本局」开始下一盘</div>
              <div class="ddz-result-actions">
                <button type="button" class="ddz-btn ddz-btn-primary" id="ddz-close-result">查看牌桌</button>
              </div>
            </div>
          </div>
        `;
        const closeBtn = resultShell.querySelector("#ddz-close-result");
        if (closeBtn) {
          closeBtn.addEventListener("click", () => {
            resultDismissed = true;
            resultShell.innerHTML = "";
          });
        }
      } else {
        resultShell.innerHTML = "";
      }

      // 绑定图片与事件
      wireCardImages(feltEl);
      updateHandOverlap();

      const handArea = feltEl.querySelector("#ddz-hand-fan");
      if (handArea) bindHandPointerEvents(handArea);

      const trackerToggle = hudShell.querySelector("#ddz-tracker-toggle");
      if (trackerToggle) {
        trackerToggle.addEventListener("click", () => {
          if (paused || destroyed) return;
          if (!hasTrackerAccess()) {
            if (ctx.economy && typeof ctx.economy.requestUnlock === "function") {
              const res = ctx.economy.requestUnlock("doudizhu_tracker");
              if (res && typeof res.then === "function") {
                res.then((unlocked) => {
                  if (unlocked && !destroyed) render();
                }).catch(() => {});
              }
            }
            return;
          }
          saveTrackerOpen(!trackerOpen);
          render();
        });
      }

      hudShell.querySelectorAll(".ddz-diff-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (paused || destroyed) return;
          const next = btn.dataset.diff;
          if (next === "casual" || next === "standard" || next === "challenge") {
            saveDifficulty(next);
            ctx.log(`doudizhu.difficulty -> AI 难度已切换为「${DIFF_LABELS[next]}」`, "info");
            render();
          }
        });
      });

      const bindBidScore = (id, score) => {
        const el = feltEl.querySelector(`#${id}`);
        if (el) el.addEventListener("click", () => {
          if (paused || destroyed) return;
          applyAction({ type: "bid", seat: turn, want: score > 0, score }, false);
        });
      };
      bindBidScore("ddz-bid-0", 0);
      bindBidScore("ddz-bid-1", 1);
      bindBidScore("ddz-bid-2", 2);
      bindBidScore("ddz-bid-3", 3);

      const bidYes = feltEl.querySelector("#ddz-bid-yes");
      const bidNo = feltEl.querySelector("#ddz-bid-no");
      if (bidYes) bidYes.addEventListener("click", () => applyAction({ type: "bid", seat: turn, want: true }, false));
      if (bidNo) bidNo.addEventListener("click", () => applyAction({ type: "bid", seat: turn, want: false }, false));

      const playBtn = feltEl.querySelector("#ddz-play");
      const hintBtn = feltEl.querySelector("#ddz-hint");
      const passBtn = feltEl.querySelector("#ddz-pass");
      if (playBtn) playBtn.addEventListener("click", handlePlaySelected);
      if (hintBtn) hintBtn.addEventListener("click", handleHintClick);
      if (passBtn) passBtn.addEventListener("click", () => applyAction({ type: "pass", seat: turn }, false));
    }

    function finalizeGameOver(seatWon) {
      phase = "gameover";
      winnerSeat = seatWon;
      resultDismissed = false;

      // 判定春天 / 反春天
      springType = null;
      if (landlord >= 0) {
        if (winnerSeat === landlord) {
          const farmersPlayed = [0, 1, 2].some((s) => s !== landlord && playCounts[s] > 0);
          if (!farmersPlayed) springType = "spring";
        } else if (playCounts[landlord] <= 1) {
          springType = "anti_spring";
        }
      }

      const mult = getMultiplier();
      if (springType === "spring") triggerBanner("🌸 春天！ ×2", "fx-spring");
      else if (springType === "anti_spring") triggerBanner("🌸 反春天！ ×2", "fx-spring");

      const landlordWon = winnerSeat === landlord;
      const refSeat = ctx.mode === "local" ? winnerSeat : mySeat;
      const refIsLandlord = refSeat === landlord;
      const won = ctx.mode === "local" ? true : (landlordWon === refIsLandlord);
      syncDdzBgm();
      playGameOverAudio(won, winnerSeat >= 0 ? winnerSeat : refSeat);

      ctx.log(
        `doudizhu.result -> ${landlordWon ? "地主" : "农民"} 获胜！(${springType === "spring" ? "春天 " : springType === "anti_spring" ? "反春天 " : ""}总倍数 ×${mult})`,
        "ok"
      );
      if (!isSpectator && !reported && (ctx.mode === "ai" || ctx.mode === "online") && typeof ctx.reportResult === "function") {
        reported = true;
        ctx.reportResult(won ? "win" : "loss", won ? 100 * mult : 0);
      }
    }

    function applyAuthoritativeState(state) {
      if (destroyed || !state || !Array.isArray(state.hands)) return;
      const prevPhase = phase;
      const prevTurn = turn;
      const wasHydrated = hasHydratedAuthState;
      const hasServerBombCount = typeof state.bombCount === "number";
      hands = state.hands.map((h) => sortHand(h));
      kitty = Array.isArray(state.kitty) ? state.kitty.slice() : kitty;
      phase = state.phase || phase;
      turn = typeof state.turn === "number" ? state.turn : turn;
      landlord = typeof state.landlord === "number" ? state.landlord : landlord;
      bidPassedCount = state.bidPassedCount ?? bidPassedCount;
      lastPlay = state.lastPlay ?? null;
      seatLastAction = Array.isArray(state.seatLastAction) ? state.seatLastAction : [null, null, null];
      passStreak = state.passStreak ?? 0;
      winnerSeat = typeof state.winnerSeat === "number" ? state.winnerSeat : -1;
      if (hasServerBombCount) bombCount = state.bombCount;
      if (typeof state.bidScore === "number") bidScore = state.bidScore;
      if (state.springType) springType = state.springType;

      const playKey =
        lastPlay && Array.isArray(lastPlay.cards) && lastPlay.cards.length > 0
          ? `${lastPlay.seat}:${lastPlay.cards.map((c) => c.id).join(",")}`
          : "";
      const bidKey = buildAuthBidKey();
      const passKey = buildAuthPassKey();

      if (!wasHydrated) {
        hasHydratedAuthState = true;
        if (playKey) {
          lastSeenAuthPlayKey = playKey;
          recordPlayedCards(lastPlay.cards);
        } else {
          lastSeenAuthPlayKey = "";
        }
        lastSeenAuthBidKey = bidKey;
        lastSeenAuthPassKey = passKey;
        alertedLevelBySeat = [0, 0, 0];
        alertedSeats.clear();
        for (let s = 0; s < 3; s++) {
          const cnt = hands[s] ? hands[s].length : 0;
          if (phase === "playing" && (cnt === 1 || cnt === 2)) {
            alertedLevelBySeat[s] = cnt;
            alertedSeats.add(s);
          }
        }
      } else {
        let didPlayChange = false;

        // 叫牌增量语音
        if (prevPhase === "bidding" && phase === "bidding") {
          if (bidKey && bidKey !== lastSeenAuthBidKey) {
            lastSeenAuthBidKey = bidKey;
            const prevBidder = (turn + 2) % 3;
            const bidAct = seatLastAction[prevBidder];
            if (bidAct && bidAct.type === "bid") {
              playBidVoice(
                prevBidder,
                Boolean(bidAct.want),
                typeof bidAct.score === "number" ? bidAct.score : undefined
              );
            }
          }
        } else if (prevPhase === "bidding" && phase === "playing") {
          lastSeenAuthBidKey = "";
          lastSeenAuthPassKey = "";
          if (bidPassedCount >= 3) {
            playBidVoice(prevTurn, false, undefined);
          } else if (landlord >= 0) {
            playBidVoice(
              landlord,
              true,
              useScoreBidding && typeof state.bidScore === "number" ? bidScore : undefined
            );
          }
          playSfx("cardDeal");
        }

        // 增量同步已出牌到记牌器 & 触发炸弹/王炸特效与语音
        if (playKey && playKey !== lastSeenAuthPlayKey) {
          lastSeenAuthPlayKey = playKey;
          didPlayChange = true;
          recordPlayedCards(lastPlay.cards);
          const pat = lastPlay.pattern || analyzePattern(lastPlay.cards);
          if (pat) {
            if (pat.type === "bomb") {
              if (!hasServerBombCount) bombCount++;
              playSfx("cardBomb");
              triggerBanner("💣 炸弹！ ×2", "fx-bomb");
              triggerTableShake();
            } else if (pat.type === "rocket") {
              if (!hasServerBombCount) bombCount++;
              playSfx("cardRocket");
              triggerBanner("🚀 王炸！ ×2", "fx-rocket");
              triggerTableShake();
            } else {
              playSfx("cardPlay");
            }
          }
          playPatternAndAlertVoice(pat, lastPlay.cards, lastPlay.seat);
        } else if (!playKey && phase === "playing") {
          lastSeenAuthPlayKey = "";
        }

        // 不出增量语音
        if (phase === "playing") {
          if (passKey && passKey !== lastSeenAuthPassKey) {
            lastSeenAuthPassKey = passKey;
            const prevActor = (turn + 2) % 3;
            const prevAct = seatLastAction[prevActor];
            if (
              prevAct &&
              prevAct.type === "pass" &&
              !(didPlayChange && lastPlay && lastPlay.seat === prevActor)
            ) {
              playSfx("cardPass");
              playPassVoice(prevActor);
            }
          } else if (!passKey) {
            lastSeenAuthPassKey = "";
          }
        }
      }

      if (phase === "bidding") {
        publicPlayedMap.clear();
        alertedSeats.clear();
        alertedLevelBySeat = [0, 0, 0];
        lastSeenAuthPlayKey = "";
        lastSeenAuthPassKey = "";
        playCounts = [0, 0, 0];
        bombCount = 0;
        springType = null;
        resultDismissed = false;
        if (prevPhase !== "bidding") {
          lastSeenAuthBidKey = bidKey;
          notifyEconomyMatchStart();
        }
      } else if (phase === "gameover" && prevPhase !== "gameover") {
        resultDismissed = false;
        if (springType === "spring") triggerBanner("🌸 春天！ ×2", "fx-spring");
        else if (springType === "anti_spring") triggerBanner("🌸 反春天！ ×2", "fx-spring");
        const landlordWon = winnerSeat === landlord;
        const myIsLandlord = mySeat === landlord;
        syncDdzBgm();
        playGameOverAudio(landlordWon === myIsLandlord, winnerSeat >= 0 ? winnerSeat : mySeat);
      }

      syncDdzBgm();
      selectedIds.clear();
      resetHints();
      render();
      scheduleAiIfNeeded();
    }

    function applyAction(act, fromRemote = false) {
      if (destroyed || phase === "gameover" || !act) return;
      if (!fromRemote && (paused || isSpectator)) return;

      if (isAuthoritative && !fromRemote) {
        safeSendAction(act, "move");
        return;
      }

      if (!Number.isInteger(act.seat) || act.seat < 0 || act.seat > 2 || act.seat !== turn) return;

      if (act.type === "bid" && phase === "bidding") {
        if (useScoreBidding && typeof act.score === "number") {
          const score = Math.max(0, Math.min(3, Math.floor(act.score)));
          seatLastAction[act.seat] = { type: "bid", want: score > 0, score };
          bidTurnsDone++;
          playBidVoice(act.seat, score > 0, score);
          if (score > highestBid) {
            highestBid = score;
            highestBidder = act.seat;
            ctx.log(`doudizhu.bid -> ${seatName(act.seat)} 叫 ${score} 分`, "ok");
          } else {
            ctx.log(`doudizhu.bid -> ${seatName(act.seat)} 不叫`, "info");
          }
          if (score === 3 || bidTurnsDone >= 3) {
            if (highestBidder >= 0) {
              landlord = highestBidder;
              bidScore = highestBid;
            } else {
              landlord = deal.firstBidder || 0;
              bidScore = 1;
              ctx.log(`doudizhu.bid -> 均未叫分，默认 ${seatName(landlord)} 当地主 (1分)`, "warn");
            }
            hands[landlord] = sortHand([...hands[landlord], ...kitty]);
            phase = "playing";
            turn = landlord;
            seatLastAction = [null, null, null];
            playSfx("cardDeal");
            ctx.log(`doudizhu.bid -> ${seatName(landlord)} 成为地主 (+3底牌 · 底分${bidScore})`, "ok");
          } else {
            turn = (turn + 1) % 3;
          }
        } else {
          // 经典联机叫地主协议（100% 兼容 { type: "bid", seat, want }）
          seatLastAction[act.seat] = { type: "bid", want: Boolean(act.want) };
          playBidVoice(act.seat, Boolean(act.want), undefined);
          if (act.want) {
            landlord = act.seat;
            bidScore = 1;
            hands[landlord] = sortHand([...hands[landlord], ...kitty]);
            phase = "playing";
            turn = landlord;
            seatLastAction = [null, null, null];
            playSfx("cardDeal");
            ctx.log(`doudizhu.bid -> ${seatName(landlord)} 成为地主 (+3底牌)`, "ok");
          } else {
            bidPassedCount++;
            ctx.log(`doudizhu.bid -> ${seatName(act.seat)} 不叫`, "info");
            if (bidPassedCount >= 3) {
              landlord = deal.firstBidder || 0;
              bidScore = 1;
              hands[landlord] = sortHand([...hands[landlord], ...kitty]);
              phase = "playing";
              turn = landlord;
              seatLastAction = [null, null, null];
              playSfx("cardDeal");
              ctx.log(`doudizhu.bid -> 均未叫牌，默认 ${seatName(landlord)} 当地主`, "warn");
            } else {
              turn = (turn + 1) % 3;
            }
          }
        }
      } else if (act.type === "play" && phase === "playing") {
        if (!Array.isArray(act.cardIds) || act.cardIds.length === 0) return;
        const idSet = new Set(act.cardIds);
        const playedCards = hands[act.seat].filter((c) => idSet.has(c.id));
        if (playedCards.length !== act.cardIds.length) return;
        const pat = analyzePattern(playedCards);
        const prev = lastPlay && lastPlay.seat !== act.seat ? lastPlay.pattern : null;
        if (!pat || !canBeat(prev, pat)) return;

        if (!lastPlay || lastPlay.seat === act.seat) {
          seatLastAction = [null, null, null];
        }
        hands[act.seat] = hands[act.seat].filter((c) => !idSet.has(c.id));
        const sortedPlayed = sortHand(playedCards);
        lastPlay = { seat: act.seat, cards: sortedPlayed, pattern: pat };
        seatLastAction[act.seat] = { type: "play", cards: sortedPlayed, pattern: pat };
        playCounts[act.seat] = (playCounts[act.seat] || 0) + 1;
        recordPlayedCards(sortedPlayed);
        passStreak = 0;
        selectedIds.clear();
        resetHints();

        // 特效与音效
        if (pat.type === "rocket") {
          bombCount++;
          playSfx("cardRocket");
          triggerBanner("🚀 王炸！ ×2", "fx-rocket");
          triggerTableShake();
        } else if (pat.type === "bomb") {
          bombCount++;
          playSfx("cardBomb");
          triggerBanner("💣 炸弹！ ×2", "fx-bomb");
          triggerTableShake();
        } else {
          playSfx("cardPlay");
          if (pat.type === "plane" || pat.type === "plane1" || pat.type === "plane2") {
            triggerBanner("✈️ 飞机!", "fx-combo");
          } else if (pat.type === "double_straight") {
            triggerBanner("连对!", "fx-combo");
          } else if (pat.type === "straight" && pat.len >= 6) {
            triggerBanner(`${pat.len}张顺子!`, "fx-combo");
          }
        }

        ctx.log(
          `doudizhu.play(${seatName(act.seat)}) -> ${sortedPlayed.map((c) => DDZ_LABELS[c.val]).join(" ")} [${PATTERN_LABELS[pat.type] || pat.type}]`,
          "info"
        );

        playPatternAndAlertVoice(pat, sortedPlayed, act.seat);

        if (hands[act.seat].length === 0) {
          finalizeGameOver(act.seat);
        } else {
          turn = (turn + 1) % 3;
        }
      } else if (act.type === "pass" && phase === "playing") {
        if (!lastPlay || lastPlay.seat === act.seat) return;
        seatLastAction[act.seat] = { type: "pass" };
        passStreak++;
        selectedIds.clear();
        resetHints();
        playSfx("cardPass");
        playPassVoice(act.seat);
        ctx.log(`doudizhu.pass(${seatName(act.seat)}) -> 不出`, "info");
        if (passStreak >= 2) {
          lastPlay = null;
          passStreak = 0;
        }
        turn = (turn + 1) % 3;
      } else {
        return;
      }

      syncDdzBgm();
      render();

      if (!fromRemote && ctx.mode === "online") {
        safeSendAction(act, "move");
      }

      scheduleAiIfNeeded();
    }

    function scheduleAiIfNeeded(preserveIfSameState = false) {
      if (isSpectator || destroyed || phase === "gameover" || !isAiSeat(turn) || (ctx.mode === "online" && !isHost)) {
        clearPendingAi();
        return;
      }
      const key = `${phase}:${turn}:${landlord}:${bidTurnsDone}:${lastPlay ? lastPlay.seat : -1}:${passStreak}`;
      if (preserveIfSameState && pendingAi && pendingAi.key === key) {
        if (!paused) startPendingAiTimer();
        return;
      }
      clearPendingAi();

      const fn = () => {
        if (isAuthoritative) {
          safeSendAction({}, "ai_step");
          return;
        }
        if (phase === "bidding") {
          const decision = chooseBid(hands[turn], difficulty, useScoreBidding ? highestBid : 0);
          if (useScoreBidding) {
            applyAction({ type: "bid", seat: turn, want: decision.want, score: decision.score }, ctx.mode !== "online");
          } else {
            applyAction({ type: "bid", seat: turn, want: decision.want }, ctx.mode !== "online");
          }
        } else if (phase === "playing") {
          const prev = lastPlay && lastPlay.seat !== turn ? lastPlay.pattern : null;
          const pick = choosePlay(hands[turn], prev, {
            seat: turn,
            landlord,
            lastSeat: lastPlay ? lastPlay.seat : -1,
            handCounts: hands.map((h) => h.length),
            playedCounts: getPlayedCountsArray(),
            difficulty,
          });
          if (pick && pick.length > 0) {
            applyAction({ type: "play", seat: turn, cardIds: pick.map((c) => c.id) }, ctx.mode !== "online");
          } else if (prev) {
            applyAction({ type: "pass", seat: turn }, ctx.mode !== "online");
          } else {
            // 兜底：自由首发绝不出空
            const fallback = [hands[turn][hands[turn].length - 1]];
            applyAction({ type: "play", seat: turn, cardIds: fallback.map((c) => c.id) }, ctx.mode !== "online");
          }
        }
      };

      const baseDelay = difficulty === "challenge" ? 780 : 950;
      pendingAi = {
        fn,
        key,
        remainingMs: baseDelay + Math.floor(Math.random() * 480),
        startedAt: null,
      };
      if (!paused) startPendingAiTimer();
    }

    if (phase !== "gameover") {
      notifyEconomyMatchStart();
    }
    render();
    if (phase === "bidding" && !isStealthNow()) {
      playSfx("cardDeal");
    }
    syncDdzBgm();
    scheduleAiIfNeeded();

    return {
      undo() {
        if (paused || destroyed) return;
        ctx.log("斗地主暂不支持悔棋。", "warn");
      },
      onEconomyChange() {
        if (destroyed) return;
        render();
      },
      onRemoteAction(payload, actionType) {
        if (destroyed) return;
        if (actionType && actionType !== "move") return;
        if (payload) applyAction(payload, true);
      },
      onAuthState(state) {
        applyAuthoritativeState(state);
      },
      onPeerReady() {
        if (destroyed) return;
        render();
        scheduleAiIfNeeded(true);
      },
      onThemeChange(theme) {
        if (destroyed) return;
        currentTheme = theme || readTheme();
        tableEl.dataset.ddzTheme = currentTheme;
      },
      setPaused(nextPaused) {
        const next = Boolean(nextPaused);
        if (destroyed || next === paused) return;
        paused = next;
        if (paused) {
          dragActive = false;
          dragTouched.clear();
          pausePendingAi();
          clearFxTimers();
        } else {
          syncDdzBgm();
          if (phase !== "gameover" && isAiSeat(turn) && (ctx.mode !== "online" || isHost)) {
            if (pendingAi) startPendingAiTimer();
            else scheduleAiIfNeeded();
          } else {
            clearPendingAi();
          }
        }
      },
      destroy() {
        destroyed = true;
        dragActive = false;
        clearPendingAi();
        clearFxTimers();
        document.removeEventListener("pointermove", onGlobalPointerMove);
        document.removeEventListener("pointerup", onGlobalPointerUp);
        document.removeEventListener("pointercancel", onGlobalPointerUp);
        if (resizeObserver) {
          resizeObserver.disconnect();
          resizeObserver = null;
        } else {
          win.removeEventListener("resize", onWinResize);
        }
      },
    };
  };
})(typeof window !== "undefined" ? window : undefined);
