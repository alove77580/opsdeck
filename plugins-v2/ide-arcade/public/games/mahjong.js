window.Games = window.Games || {};

// 牌编码:
// 0..8   = 一万..九万
// 9..17  = 一筒..九筒
// 18..26 = 一条..九条
// 27..33 = 东、南、西、北、中、发、白 (仅 136 张模式使用)
const MJ_RULE_STORAGE_KEY = "ide_mahjong_rule_v1";
const MJ_SUIT_CN = ["万", "筒", "条"];
const MJ_NUM_CN = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
const MJ_HONOR_CN = ["东", "南", "西", "北", "中", "发", "白"];

const MJ_RULES = {
  sichuan: { name: "四川血战到底", desc: "108张 · 定缺 · 血战三家胡 · 番数算分", maxCode: 27, allowChi: false, dingque: true, xuezhan: true },
  standard136: { name: "136张大众麻将", desc: "136张 · 东南西北中发白 · 支持吃牌", maxCode: 34, allowChi: true, dingque: false, xuezhan: false },
  quick108: { name: "极速推倒胡", desc: "108张 · 无定缺 · 一家胡即结束", maxCode: 27, allowChi: false, dingque: false, xuezhan: false },
};

function getSavedMjRule() {
  const r = localStorage.getItem(MJ_RULE_STORAGE_KEY);
  return MJ_RULES[r] ? r : "sichuan";
}

function mjTileLabel(code) {
  if (code >= 27) return MJ_HONOR_CN[code - 27] || "?";
  const suit = Math.floor(code / 9);
  const num = code % 9;
  return `${MJ_NUM_CN[num]}${MJ_SUIT_CN[suit]}`;
}

function mjTileParts(code) {
  if (code >= 27) {
    const ch = MJ_HONOR_CN[code - 27];
    let cls = "mj-wind";
    if (code === 31) cls = "mj-wan"; // 红中
    else if (code === 32) cls = "mj-tiao"; // 发财
    else if (code === 33) cls = "mj-tong"; // 白板
    return { top: ch, bottom: "字", suitClass: cls };
  }
  const suit = Math.floor(code / 9);
  const num = code % 9;
  return {
    top: MJ_NUM_CN[num],
    bottom: MJ_SUIT_CN[suit],
    suitClass: suit === 0 ? "mj-wan" : suit === 1 ? "mj-tong" : "mj-tiao",
  };
}

// 递归检查是否全部可拆为顺子/刻子（字牌 27..33 仅允许刻子）
function canFormMelds(counts, maxCode) {
  let first = -1;
  for (let i = 0; i < maxCode; i++) {
    if (counts[i] > 0) {
      first = i;
      break;
    }
  }
  if (first === -1) return true;

  if (counts[first] >= 3) {
    counts[first] -= 3;
    if (canFormMelds(counts, maxCode)) {
      counts[first] += 3;
      return true;
    }
    counts[first] += 3;
  }

  if (first < 27 && first % 9 <= 6 && counts[first + 1] > 0 && counts[first + 2] > 0) {
    counts[first]--;
    counts[first + 1]--;
    counts[first + 2]--;
    if (canFormMelds(counts, maxCode)) {
      counts[first]++;
      counts[first + 1]++;
      counts[first + 2]++;
      return true;
    }
    counts[first]++;
    counts[first + 1]++;
    counts[first + 2]++;
  }
  return false;
}

// 检查是否全部为刻子（碰碰胡）
function canFormAllTriplets(counts, maxCode) {
  for (let i = 0; i < maxCode; i++) {
    if (counts[i] !== 0 && counts[i] !== 3) return false;
  }
  return true;
}

// 胡牌与番数判定
function evaluateWin(tiles, seatMelds, ruleKey, voidSuit, extra = {}) {
  if (tiles.length % 3 !== 2) return null;
  const rule = MJ_RULES[ruleKey];

  // 四川血战定缺检查：手牌和副露都不能有定缺花色
  if (rule.dingque && voidSuit !== null && voidSuit !== undefined) {
    if (tiles.some((t) => t < 27 && Math.floor(t / 9) === voidSuit)) return null;
    if (seatMelds.some((m) => m.tiles.some((t) => t < 27 && Math.floor(t / 9) === voidSuit))) return null;
  }

  const counts = new Array(rule.maxCode).fill(0);
  for (const t of tiles) counts[t]++;

  let baseName = null;
  let fan = 1;

  // 1. 七对子 / 龙七对
  if (tiles.length === 14 && seatMelds.length === 0) {
    let pairs = 0;
    let quads = 0;
    for (let i = 0; i < rule.maxCode; i++) {
      if (counts[i] === 2) pairs += 1;
      else if (counts[i] === 4) {
        pairs += 2;
        quads += 1;
      }
    }
    if (pairs === 7) {
      baseName = quads > 0 ? "龙七对" : "七对子";
      fan = quads > 0 ? 4 : 3;
    }
  }

  // 2. 标准 3n+2 胡牌
  if (!baseName) {
    let won = false;
    let allTriplets = false;
    for (let i = 0; i < rule.maxCode; i++) {
      if (counts[i] >= 2) {
        counts[i] -= 2;
        if (canFormAllTriplets(counts, rule.maxCode)) {
          const meldHasChi = seatMelds.some((m) => m.type === "chi");
          if (!meldHasChi) allTriplets = true;
          won = true;
        } else if (canFormMelds(counts, rule.maxCode)) {
          won = true;
        }
        counts[i] += 2;
        if (allTriplets) break;
      }
    }
    if (!won) return null;
    baseName = allTriplets ? "碰碰胡" : "平胡";
    fan = allTriplets ? 2 : 1;
  }

  // 清一色检测
  const allTiles = [...tiles];
  seatMelds.forEach((m) => allTiles.push(...m.tiles));
  const suitsUsed = new Set(allTiles.map((t) => (t < 27 ? Math.floor(t / 9) : 99)));
  const tags = [baseName];
  if (suitsUsed.size === 1 && !suitsUsed.has(99)) {
    tags.unshift("清一色");
    fan += 2;
  }
  if (extra.isZimo) {
    tags.push("自摸");
    fan += 1;
  }
  if (extra.isGangHua) {
    tags.push("杠上花");
    fan += 1;
  }

  const points = Math.min(32, Math.pow(2, fan - 1)) * 2;
  return { name: tags.join("·"), fan, points };
}

window.Games.generateMahjongDeal = function (explicitRule = null) {
  const ruleKey = MJ_RULES[explicitRule] ? explicitRule : getSavedMjRule();
  const maxCode = MJ_RULES[ruleKey].maxCode;
  const wall = [];
  for (let code = 0; code < maxCode; code++) {
    for (let k = 0; k < 4; k++) wall.push(code);
  }
  for (let i = wall.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return { ruleKey, wall };
};

window.Games.createMahjong = function (ctx) {
  const myRole = ctx.myRole || ctx.role || (ctx.seat === 0 ? "host" : "guest");
  const isHost = myRole === "host";
  const mySeat = ctx.mode === "online"
    ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat < 4 ? ctx.seat : (isHost ? 0 : 1))
    : 0;

  let ruleKey = "sichuan";
  let rule = MJ_RULES[ruleKey];
  let wall = [];
  let hands = [[], [], [], []];
  let melds = [[], [], [], []]; // { type: 'chi'|'peng'|'gang', tiles: number[] }
  let discards = [[], [], [], []];
  let voidSuits = [null, null, null, null]; // 0万 1筒 2条 (四川血战)
  let scores = [100, 100, 100, 100];
  let wonSeats = [null, null, null, null]; // 血战模式已胡记录 { huName, fan, points, tile }
  let turn = 0;
  let lastDrawnTile = null;
  let justGanged = false;
  let phase = "dingque"; // dingque | discard | claim | gameover
  let pendingClaim = null; // { fromSeat, tile, waitingSeat, opts, chiCombos }
  let gameSummary = "";
  let aiTimer = null;
  let pendingAi = null; // 待执行的 AI 动作：{ fn, key, remainingMs, startedAt }
  let paused = false;
  let destroyed = false;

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

  function initFromDeal(rawDeal, warnIfInvalid = false) {
    clearPendingAi();
    const validDeal = rawDeal && Array.isArray(rawDeal.wall) && rawDeal.wall.length >= 53;
    const deal = validDeal
      ? JSON.parse(JSON.stringify(rawDeal))
      : window.Games.generateMahjongDeal();
    if (warnIfInvalid && ctx.mode === "online" && !validDeal && typeof ctx.log === "function") {
      ctx.log("mahjong.init -> 未收到有效牌墙数据，已使用本地随机洗牌。", "warn");
    }

    ruleKey = MJ_RULES[deal.ruleKey] ? deal.ruleKey : getSavedMjRule();
    rule = MJ_RULES[ruleKey];
    localStorage.setItem(MJ_RULE_STORAGE_KEY, ruleKey);

    wall = deal.wall.slice();
    hands = [[], [], [], []];
    melds = [[], [], [], []];
    discards = [[], [], [], []];
    voidSuits = [null, null, null, null];
    scores = [100, 100, 100, 100];
    wonSeats = [null, null, null, null];

    for (let s = 0; s < 4; s++) {
      for (let i = 0; i < 13; i++) hands[s].push(wall.pop());
      hands[s].sort((a, b) => a - b);
    }

    turn = 0;
    lastDrawnTile = null;
    justGanged = false;
    phase = rule.dingque ? "dingque" : "discard";
    pendingClaim = null;
    gameSummary = "";

    if (!rule.dingque) {
      lastDrawnTile = wall.pop();
      hands[0].push(lastDrawnTile);
    }
  }

  initFromDeal(ctx.initData, true);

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
    const wind = ["东", "南", "西", "北"][seat];
    if (ctx.mode === "online") {
      const p = getPlayerBySeat(seat);
      if (p) {
        const nm = p.nickname || p.name;
        if (p.isAi) return `${wind}·${nm || `AI-${seat}`}`;
        if (p.connected === false) return `${wind}·${nm || `${seat}号`}(托管)`;
        if (nm) return `${wind}·${nm}`;
      }
      if (seat === 0) return `${wind}·${ctx.hostName || "房主"}`;
      if (seat === 1) return `${wind}·${ctx.guestName || "AI-南"}`;
      if (seat === 2) return `${wind}·${ctx.guest2Name || "AI-西"}`;
      return `${wind}·${ctx.guest3Name || "AI-北"}`;
    }
    if (seat === 0) return `${wind}·你`;
    return `${wind}·${seat === 1 ? "下家AI" : seat === 2 ? "对家AI" : "上家AI"}`;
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
    return !ctx.guest3Name;
  }

  function activeSeatsCount() {
    return wonSeats.filter((w) => !w).length;
  }

  function nextActiveSeat(fromSeat) {
    for (let i = 1; i <= 4; i++) {
      const s = (fromSeat + i) % 4;
      if (!wonSeats[s]) return s;
    }
    return fromSeat;
  }

  function countInHand(seat, tile) {
    return hands[seat].filter((t) => t === tile).length;
  }

  function removeTiles(seat, tile, n) {
    let removed = 0;
    for (let i = hands[seat].length - 1; i >= 0 && removed < n; i--) {
      if (hands[seat][i] === tile) {
        hands[seat].splice(i, 1);
        removed++;
      }
    }
  }

  function findSelfAnGang(seat) {
    const counts = new Array(rule.maxCode).fill(0);
    for (const t of hands[seat]) counts[t]++;
    const res = [];
    for (let i = 0; i < rule.maxCode; i++) {
      if (counts[i] === 4) {
        if (rule.dingque && i < 27 && Math.floor(i / 9) === voidSuits[seat]) continue;
        res.push(i);
      }
    }
    return res;
  }

  // 查找 136 张模式下的合法吃牌组合
  function findChiCombos(seat, tile) {
    if (!rule.allowChi || tile >= 27) return [];
    const pos = tile % 9;
    const h = hands[seat];
    const combos = [];
    const has = (t) => h.includes(t);
    if (pos >= 2 && has(tile - 2) && has(tile - 1)) combos.push([tile - 2, tile - 1]);
    if (pos >= 1 && pos <= 7 && has(tile - 1) && has(tile + 1)) combos.push([tile - 1, tile + 1]);
    if (pos <= 6 && has(tile + 1) && has(tile + 2)) combos.push([tile + 1, tile + 2]);
    return combos;
  }

  // ================= 听牌提示计算 =================
  function visibleCount(tile, viewSeat) {
    let seen = hands[viewSeat].filter((t) => t === tile).length;
    for (let s = 0; s < 4; s++) {
      for (const d of discards[s]) if (d === tile) seen++;
      for (const m of melds[s]) {
        for (const mt of m.tiles) if (mt === tile) seen++;
      }
    }
    return Math.max(0, 4 - seen);
  }

  function getTingWaits(tiles13, seat) {
    if (tiles13.length % 3 !== 1) return [];
    const waits = [];
    for (let code = 0; code < rule.maxCode; code++) {
      if (rule.dingque && code < 27 && Math.floor(code / 9) === voidSuits[seat]) continue;
      if (evaluateWin([...tiles13, code], melds[seat], ruleKey, voidSuits[seat])) {
        waits.push({ tile: code, remain: visibleCount(code, seat) });
      }
    }
    return waits;
  }

  function getDiscardTingMap(seat) {
    const hand = hands[seat];
    if (hand.length % 3 !== 2) return new Map();
    const map = new Map();
    const checked = new Set();
    for (let i = 0; i < hand.length; i++) {
      const t = hand[i];
      if (checked.has(t)) continue;
      checked.add(t);
      const rest = hand.slice();
      rest.splice(i, 1);
      const waits = getTingWaits(rest, seat);
      if (waits.length > 0) map.set(t, waits);
    }
    return map;
  }

  // AI 定缺：选择手里张数最少的花色
  function aiPickVoidSuit(seat) {
    const suitCnt = [0, 0, 0];
    for (const t of hands[seat]) {
      if (t < 27) suitCnt[Math.floor(t / 9)]++;
    }
    let best = 0;
    if (suitCnt[1] < suitCnt[best]) best = 1;
    if (suitCnt[2] < suitCnt[best]) best = 2;
    return best;
  }

  // AI 选择出牌（四川模式优先打定缺门，否则优先打孤张）
  function aiChooseDiscard(seat) {
    const hand = hands[seat];
    if (rule.dingque && voidSuits[seat] !== null) {
      const voidTiles = hand.filter((t) => t < 27 && Math.floor(t / 9) === voidSuits[seat]);
      if (voidTiles.length > 0) return voidTiles[0];
    }

    const counts = new Array(rule.maxCode).fill(0);
    for (const t of hand) counts[t]++;

    const scored = [];
    for (const t of hand) {
      let sc = 0;
      if (counts[t] >= 3) sc += 32;
      else if (counts[t] === 2) sc += 16;
      if (t < 27) {
        const pos = t % 9;
        if (pos > 0 && counts[t - 1] > 0) sc += 10;
        if (pos < 8 && counts[t + 1] > 0) sc += 10;
        if (pos > 1 && counts[t - 2] > 0) sc += 4;
        if (pos < 7 && counts[t + 2] > 0) sc += 4;
        if (pos === 0 || pos === 8) sc -= 3;
      } else {
        sc -= 4;
      }
      sc += Math.random() * 8;
      scored.push({ t, sc });
    }
    scored.sort((a, b) => a.sc - b.sc);
    // 从最孤立的 2~3 张候选牌里随机打一张
    const pool = scored.filter((x) => x.sc <= scored[0].sc + 7).slice(0, 3);
    return pool[Math.floor(Math.random() * pool.length)].t;
  }

  function finishGame(summary) {
    clearPendingAi();
    phase = "gameover";
    gameSummary = summary;
    ctx.log(`mahjong.end -> ${summary}`, "ok");
    render();
  }

  function drawForSeat(seat) {
    if (destroyed) return;
    if (wall.length === 0) {
      finishGame(rule.xuezhan ? `牌墙摸完！血战结束（已胡 ${4 - activeSeatsCount()} 家）` : "牌墙摸完，本局流局！");
      return;
    }
    const t = wall.pop();
    hands[seat].push(t);
    lastDrawnTile = t;
    turn = seat;
    phase = "discard";
    render();
    scheduleAiIfNeeded();
  }

  function evaluateClaims(fromSeat, tile) {
    const huList = [];
    const pgList = [];
    const chiList = [];

    const nextSeat = nextActiveSeat(fromSeat);
    for (let offset = 1; offset <= 3; offset++) {
      const s = (fromSeat + offset) % 4;
      if (wonSeats[s]) continue;

      const opts = [];
      if (evaluateWin([...hands[s], tile], melds[s], ruleKey, voidSuits[s])) opts.push("hu");

      const isVoidTile = rule.dingque && tile < 27 && Math.floor(tile / 9) === voidSuits[s];
      if (!isVoidTile) {
        const cnt = countInHand(s, tile);
        if (cnt >= 3) opts.push("gang");
        if (cnt >= 2) opts.push("peng");
      }

      const chiCombos = s === nextSeat ? findChiCombos(s, tile) : [];
      if (chiCombos.length > 0) opts.push("chi");

      if (opts.includes("hu")) huList.push({ seat: s, opts, chiCombos });
      else if (opts.includes("gang") || opts.includes("peng")) pgList.push({ seat: s, opts, chiCombos });
      else if (opts.includes("chi")) chiList.push({ seat: s, opts, chiCombos });
    }
    return huList[0] || pgList[0] || chiList[0] || null;
  }

  function settleWin(winnerSeat, fromSeat, tile, isZimo) {
    const res = evaluateWin(
      isZimo ? hands[winnerSeat] : [...hands[winnerSeat], tile],
      melds[winnerSeat],
      ruleKey,
      voidSuits[winnerSeat],
      { isZimo, isGangHua: isZimo && justGanged }
    );
    const winInfo = res || { name: isZimo ? "自摸·平胡" : "平胡", fan: 1, points: 2 };

    if (!isZimo) {
      hands[winnerSeat].push(tile);
      hands[winnerSeat].sort((a, b) => a - b);
    }

    if (isZimo) {
      let totalGain = 0;
      for (let s = 0; s < 4; s++) {
        if (s !== winnerSeat && !wonSeats[s]) {
          scores[s] -= winInfo.points;
          totalGain += winInfo.points;
        }
      }
      scores[winnerSeat] += totalGain;
    } else {
      scores[fromSeat] -= winInfo.points;
      scores[winnerSeat] += winInfo.points;
    }

    wonSeats[winnerSeat] = { ...winInfo, tile };
    ctx.log(
      `mahjong.hu -> ${seatName(winnerSeat)} 【${winInfo.name}】 ${winInfo.fan}番 (+${winInfo.points}分)`,
      "ok"
    );

    if (!rule.xuezhan || activeSeatsCount() <= 1) {
      finishGame(
        rule.xuezhan
          ? `血战到底结束！共 ${4 - activeSeatsCount()} 家胡牌`
          : `${seatName(winnerSeat)} 胡牌！【${winInfo.name} · ${winInfo.fan}番】`
      );
      return;
    }

    // 四川血战：继续由下家未胡者摸牌！
    justGanged = false;
    drawForSeat(nextActiveSeat(winnerSeat));
  }

  // ================= 统一动作执行 =================
  function applyAction(act, fromRemote = false) {
    if (destroyed || phase === "gameover" || !act || !Number.isInteger(act.seat) || act.seat < 0 || act.seat > 3) return;
    if (!fromRemote && paused) return;

    if (act.type === "dingque" && phase === "dingque") {
      if (!Number.isInteger(act.suit) || act.suit < 0 || act.suit > 2) return;
      if (voidSuits[act.seat] !== null) return;
      voidSuits[act.seat] = act.suit;
      ctx.log(`mahjong.dingque(${seatName(act.seat)}) -> 定缺【${MJ_SUIT_CN[act.suit]}】`, "info");

      if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");

      // 检查是否 4 家都已定缺
      if (voidSuits.every((v) => v !== null)) {
        lastDrawnTile = wall.pop();
        hands[0].push(lastDrawnTile);
        turn = 0;
        phase = "discard";
        ctx.log("mahjong.start -> 四家定缺完成，东家开始出牌！", "ok");
      }
      render();
      scheduleAiIfNeeded();
      return;
    }

    if (act.type === "discard" && phase === "discard" && act.seat === turn) {
      const idx = hands[act.seat].indexOf(act.tile);
      if (idx === -1) return;
      hands[act.seat].splice(idx, 1);
      hands[act.seat].sort((a, b) => a - b);
      discards[act.seat].push(act.tile);
      lastDrawnTile = null;
      justGanged = false;
      ctx.log(`mahjong.discard(${seatName(act.seat)}) -> ${mjTileLabel(act.tile)}`, "info");

      const claim = evaluateClaims(act.seat, act.tile);
      if (claim) {
        phase = "claim";
        pendingClaim = {
          fromSeat: act.seat,
          tile: act.tile,
          waitingSeat: claim.seat,
          opts: claim.opts,
          chiCombos: claim.chiCombos || [],
        };
        render();
        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
        scheduleAiIfNeeded();
        return;
      }

      if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
      drawForSeat(nextActiveSeat(act.seat));
      return;
    }

    if (act.type === "zimo" && phase === "discard" && act.seat === turn) {
      if (!evaluateWin(hands[act.seat], melds[act.seat], ruleKey, voidSuits[act.seat])) return;
      if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
      settleWin(act.seat, act.seat, lastDrawnTile, true);
      return;
    }

    if (act.type === "angang" && phase === "discard" && act.seat === turn) {
      if (countInHand(act.seat, act.tile) < 4) return;
      removeTiles(act.seat, act.tile, 4);
      melds[act.seat].push({ type: "gang", tiles: [act.tile, act.tile, act.tile, act.tile] });
      // 下雨暗杠每家付 2 分
      for (let s = 0; s < 4; s++) {
        if (s !== act.seat && !wonSeats[s]) {
          scores[s] -= 2;
          scores[act.seat] += 2;
        }
      }
      justGanged = true;
      ctx.log(`mahjong.angang(${seatName(act.seat)}) -> 暗杠 ${mjTileLabel(act.tile)} (下雨+分)`, "ok");
      if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
      drawForSeat(act.seat);
      return;
    }

    if (act.type === "claim" && phase === "claim" && pendingClaim && act.seat === pendingClaim.waitingSeat) {
      const { fromSeat, tile } = pendingClaim;
      pendingClaim = null;

      if (act.choice === "hu") {
        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
        settleWin(act.seat, fromSeat, tile, false);
        return;
      }

      if (act.choice === "peng") {
        discards[fromSeat].pop();
        removeTiles(act.seat, tile, 2);
        melds[act.seat].push({ type: "peng", tiles: [tile, tile, tile] });
        turn = act.seat;
        phase = "discard";
        lastDrawnTile = null;
        justGanged = false;
        ctx.log(`mahjong.peng(${seatName(act.seat)}) -> 碰 ${mjTileLabel(tile)}`, "ok");
        render();
        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
        scheduleAiIfNeeded();
        return;
      }

      if (act.choice === "gang") {
        discards[fromSeat].pop();
        removeTiles(act.seat, tile, 3);
        melds[act.seat].push({ type: "gang", tiles: [tile, tile, tile, tile] });
        scores[fromSeat] -= 2;
        scores[act.seat] += 2;
        justGanged = true;
        ctx.log(`mahjong.gang(${seatName(act.seat)}) -> 明杠 ${mjTileLabel(tile)} (刮风+2分)`, "ok");
        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
        drawForSeat(act.seat);
        return;
      }

      if (act.choice === "chi" && Array.isArray(act.combo) && act.combo.length === 2) {
        discards[fromSeat].pop();
        removeTiles(act.seat, act.combo[0], 1);
        removeTiles(act.seat, act.combo[1], 1);
        const seq = [act.combo[0], act.combo[1], tile].sort((a, b) => a - b);
        melds[act.seat].push({ type: "chi", tiles: seq });
        turn = act.seat;
        phase = "discard";
        lastDrawnTile = null;
        justGanged = false;
        ctx.log(`mahjong.chi(${seatName(act.seat)}) -> 吃 ${seq.map(mjTileLabel).join("")}`, "ok");
        render();
        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
        scheduleAiIfNeeded();
        return;
      }

      // 过
      ctx.log(`mahjong.pass(${seatName(act.seat)}) -> 过`, "info");
      if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
      drawForSeat(nextActiveSeat(fromSeat));
    }
  }

  function scheduleAiIfNeeded(preserveIfSameState = false) {
    if (destroyed || phase === "gameover" || (ctx.mode === "online" && !isHost)) {
      clearPendingAi();
      return;
    }

    // 定缺阶段自动让所有 AI 座位依次定缺
    if (phase === "dingque") {
      const pendingAiSeat = [0, 1, 2, 3].find((s) => isAiSeat(s) && voidSuits[s] === null);
      if (pendingAiSeat === undefined) {
        clearPendingAi();
        return;
      }
      const key = `dq:${voidSuits.join(",")}`;
      if (preserveIfSameState && pendingAi && pendingAi.key === key) {
        if (!paused) startPendingAiTimer();
        return;
      }
      clearPendingAi();
      pendingAi = {
        fn: () => applyAction({ type: "dingque", seat: pendingAiSeat, suit: aiPickVoidSuit(pendingAiSeat) }, ctx.mode !== "online"),
        key,
        remainingMs: 350,
        startedAt: null,
      };
      if (!paused) startPendingAiTimer();
      return;
    }

    const actor = phase === "claim" ? pendingClaim?.waitingSeat : turn;
    if (actor === undefined || actor === null || !isAiSeat(actor)) {
      clearPendingAi();
      return;
    }
    const key = `${phase}:${turn}:${pendingClaim ? pendingClaim.waitingSeat : -1}:${wall.length}:${discards.map((d) => d.length).join(",")}`;
    if (preserveIfSameState && pendingAi && pendingAi.key === key) {
      if (!paused) startPendingAiTimer();
      return;
    }
    clearPendingAi();

    pendingAi = {
      fn: () => {
        if (phase === "claim" && pendingClaim && pendingClaim.waitingSeat === actor) {
          const opts = pendingClaim.opts;
          if (opts.includes("hu")) {
            applyAction({ type: "claim", seat: actor, choice: "hu" }, ctx.mode !== "online");
          } else if (opts.includes("gang") && Math.random() < 0.85) {
            applyAction({ type: "claim", seat: actor, choice: "gang" }, ctx.mode !== "online");
          } else if (opts.includes("peng") && Math.random() < 0.68) {
            applyAction({ type: "claim", seat: actor, choice: "peng" }, ctx.mode !== "online");
          } else if (opts.includes("chi") && pendingClaim.chiCombos.length > 0 && Math.random() < 0.5) {
            const combo = pendingClaim.chiCombos[Math.floor(Math.random() * pendingClaim.chiCombos.length)];
            applyAction({ type: "claim", seat: actor, choice: "chi", combo }, ctx.mode !== "online");
          } else {
            applyAction({ type: "claim", seat: actor, choice: "pass" }, ctx.mode !== "online");
          }
        } else if (phase === "discard" && turn === actor) {
          if (evaluateWin(hands[actor], melds[actor], ruleKey, voidSuits[actor])) {
            applyAction({ type: "zimo", seat: actor }, ctx.mode !== "online");
            return;
          }
          const gangs = findSelfAnGang(actor);
          if (gangs.length > 0 && wall.length > 0 && Math.random() < 0.85) {
            applyAction({ type: "angang", seat: actor, tile: gangs[0] }, ctx.mode !== "online");
            return;
          }
          const discardTile = aiChooseDiscard(actor);
          applyAction({ type: "discard", seat: actor, tile: discardTile }, ctx.mode !== "online");
        }
      },
      key,
      remainingMs: 850 + Math.floor(Math.random() * 500),
      startedAt: null,
    };
    if (!paused) startPendingAiTimer();
  }

  // ================= UI 渲染 =================
  const tableEl = document.createElement("div");
  tableEl.className = "mj-table";
  ctx.container.appendChild(tableEl);

  function renderTileHtml(code, extraClass = "", dataAttr = "", badge = "") {
    const p = mjTileParts(code);
    return `<div class="mj-tile ${p.suitClass} ${extraClass}" ${dataAttr}>${badge}<span>${p.top}</span><small>${p.bottom}</small></div>`;
  }

  function renderMeldsHtml(seat) {
    if (melds[seat].length === 0) return "";
    return melds[seat]
      .map((m) => `<div class="mj-meld-group">${m.tiles.map((t) => renderTileHtml(t, "mini")).join("")}</div>`)
      .join("");
  }

  function renderDiscardsHtml(seat) {
    if (discards[seat].length === 0) return `<span class="mj-empty-river">—</span>`;
    return discards[seat].map((t) => renderTileHtml(t, "river")).join("");
  }

  function seatBadgeHtml(seat) {
    const parts = [`<span class="mj-score-tag">${scores[seat]}分</span>`];
    if (rule.dingque && voidSuits[seat] !== null) {
      parts.push(`<span class="mj-void-tag">缺${MJ_SUIT_CN[voidSuits[seat]]}</span>`);
    }
    if (wonSeats[seat]) {
      parts.push(`<span class="mj-hu-tag">已胡·${wonSeats[seat].fan}番</span>`);
    }
    return parts.join(" ");
  }

  function switchRuleMode(newRuleKey) {
    if (paused || destroyed) return;
    if (newRuleKey === ruleKey || !MJ_RULES[newRuleKey]) return;
    localStorage.setItem(MJ_RULE_STORAGE_KEY, newRuleKey);
    const nextDeal = window.Games.generateMahjongDeal(newRuleKey);
    initFromDeal(nextDeal, false);
    render();
    scheduleAiIfNeeded();
    if (ctx.mode === "online") {
      safeSendAction({ initData: nextDeal }, "reset");
    }
  }

  function render() {
    const viewSeat =
      ctx.mode === "local"
        ? phase === "dingque"
          ? [0, 1, 2, 3].find((s) => voidSuits[s] === null) ?? 0
          : phase === "claim" && pendingClaim
          ? pendingClaim.waitingSeat
          : turn
        : mySeat;
    const rightSeat = (viewSeat + 1) % 4;
    const topSeat = (viewSeat + 2) % 4;
    const leftSeat = (viewSeat + 3) % 4;

    const canDingqueNow = phase === "dingque" && voidSuits[viewSeat] === null && !isAiSeat(viewSeat);
    const canDiscardNow = phase === "discard" && !wonSeats[viewSeat] && (ctx.mode === "local" || turn === mySeat);
    const canClaimNow = phase === "claim" && pendingClaim && (ctx.mode === "local" || pendingClaim.waitingSeat === mySeat);
    const canZimo = canDiscardNow && Boolean(evaluateWin(hands[viewSeat], melds[viewSeat], ruleKey, voidSuits[viewSeat]));
    const anGangs = canDiscardNow && wall.length > 0 ? findSelfAnGang(viewSeat) : [];

    // 听牌提示计算
    let tingBannerHtml = "";
    let discardTingMap = new Map();
    if (phase !== "dingque" && phase !== "gameover" && !wonSeats[viewSeat]) {
      if (canDiscardNow && hands[viewSeat].length % 3 === 2) {
        discardTingMap = getDiscardTingMap(viewSeat);
        if (discardTingMap.size > 0) {
          const items = [];
          for (const [discTile, waits] of discardTingMap.entries()) {
            const wStr = waits.map((w) => `${mjTileLabel(w.tile)}(剩${w.remain})`).join("、");
            items.push(`打 <strong>${mjTileLabel(discTile)}</strong> → 听 ${wStr}`);
          }
          tingBannerHtml = `<div class="mj-ting-bar">💡 听牌提示：${items.slice(0, 3).join(" &nbsp;|&nbsp; ")}</div>`;
        }
      } else if (hands[viewSeat].length % 3 === 1) {
        const waits = getTingWaits(hands[viewSeat], viewSeat);
        if (waits.length > 0) {
          const wStr = waits.map((w) => `${mjTileLabel(w.tile)}(剩${w.remain})`).join("、");
          tingBannerHtml = `<div class="mj-ting-bar ting-ready">🎯 当前已听牌：听 <strong>${wStr}</strong></div>`;
        }
      }
    }

    const statusStr =
      phase === "gameover"
        ? gameSummary
        : phase === "dingque"
        ? `${rule.name} · 定缺阶段（请选择一门缺花色）`
        : phase === "claim" && pendingClaim
        ? `${seatName(pendingClaim.fromSeat)} 打出 ${mjTileLabel(pendingClaim.tile)} · 等待 ${seatName(pendingClaim.waitingSeat)} 响应`
        : `${rule.name} · 轮到 ${seatName(turn)} 出牌 · 余牌 ${wall.length}`;
    ctx.setStatus(statusStr);

    // 规则切换栏
    const ruleBarHtml = `
      <div class="mj-rule-bar">
        <span class="mj-rule-label">规则模式：</span>
        ${Object.entries(MJ_RULES)
          .map(
            ([k, r]) =>
              `<button type="button" class="mj-rule-btn${k === ruleKey ? " active" : ""}" data-rule="${k}" title="${r.desc}">${r.name}</button>`
          )
          .join("")}
      </div>
    `;

    // 中央操作条
    let actionHtml = `<span style="color:var(--text-muted);font-size:12px;">${
      phase === "gameover"
        ? "点右上角「重开本局」再来一盘"
        : wonSeats[viewSeat]
        ? "你已胡牌！观战其余玩家血战到底..."
        : canDiscardNow
        ? "点击下方任意一张手牌打出"
        : `等待 ${escapeHtml(seatName(phase === "claim" ? pendingClaim.waitingSeat : turn))} 操作...`
    }</span>`;

    if (canDingqueNow) {
      actionHtml = `
        <span style="font-size:12px;color:var(--tok-fn);">请选择本局定缺花色：</span>
        <button type="button" class="ide-btn ide-btn-primary mj-dq-btn" data-suit="0">缺 万</button>
        <button type="button" class="ide-btn ide-btn-primary mj-dq-btn" data-suit="1">缺 筒</button>
        <button type="button" class="ide-btn ide-btn-primary mj-dq-btn" data-suit="2">缺 条</button>
      `;
    } else if (canClaimNow) {
      const opts = pendingClaim.opts;
      const chiBtns = (pendingClaim.chiCombos || [])
        .map((combo, i) => {
          const seq = [...combo, pendingClaim.tile].sort((a, b) => a - b);
          return `<button type="button" class="ide-btn ide-btn-primary mj-chi-btn" data-cidx="${i}">🥢 吃 ${seq.map(mjTileLabel).join("")}</button>`;
        })
        .join("");
      actionHtml = `
        <span style="font-size:12px;color:var(--tok-fn);">响应 ${mjTileLabel(pendingClaim.tile)}：</span>
        ${opts.includes("hu") ? `<button type="button" class="ide-btn ide-btn-primary" id="mj-btn-hu">🎉 胡牌！</button>` : ""}
        ${opts.includes("gang") ? `<button type="button" class="ide-btn ide-btn-primary" id="mj-btn-gang">🀄 明杠</button>` : ""}
        ${opts.includes("peng") ? `<button type="button" class="ide-btn ide-btn-primary" id="mj-btn-peng">🀄 碰</button>` : ""}
        ${chiBtns}
        <button type="button" class="ide-btn" id="mj-btn-pass">⏭ 过</button>
      `;
    } else if (canZimo || anGangs.length > 0) {
      actionHtml = `
        ${canZimo ? `<button type="button" class="ide-btn ide-btn-primary" id="mj-btn-zimo">🎉 自摸胡牌！</button>` : ""}
        ${anGangs.map((t) => `<button type="button" class="ide-btn ide-btn-primary mj-angang-btn" data-tile="${t}">🀄 暗杠 ${mjTileLabel(t)}</button>`).join("")}
        <span style="color:var(--text-muted);font-size:12px;">或直接点手牌打出</span>
      `;
    }

    const myHand = hands[viewSeat];
    const handHtml = myHand
      .map((code, idx) => {
        const isLastDrawn = canDiscardNow && lastDrawnTile !== null && idx === myHand.length - 1;
        const isVoid = rule.dingque && voidSuits[viewSeat] !== null && code < 27 && Math.floor(code / 9) === voidSuits[viewSeat];
        const canTingAfter = discardTingMap.has(code);
        const cls = `hand-tile${isLastDrawn ? " drawn-gap" : ""}${isVoid ? " void-tile" : ""}${canTingAfter ? " ting-tile" : ""}`;
        const badge = canTingAfter ? `<i class="mj-ting-dot">听</i>` : "";
        return renderTileHtml(code, cls, `data-tile="${code}"`, badge);
      })
      .join("");

    tableEl.innerHTML = `
      ${ruleBarHtml}
      ${tingBannerHtml}

      <div class="mj-top-seat">
        <div class="mj-seat-box${turn === topSeat && phase === "discard" ? " active-turn" : ""}">
          <div class="mj-seat-head"><span>对家 · ${escapeHtml(seatName(topSeat))} (${hands[topSeat].length}张)</span><span>${seatBadgeHtml(topSeat)}</span></div>
          <div class="mj-melds-row">${renderMeldsHtml(topSeat)}</div>
          <div class="mj-river">${renderDiscardsHtml(topSeat)}</div>
        </div>
      </div>

      <div class="mj-mid-row">
        <div class="mj-seat-box${turn === leftSeat && phase === "discard" ? " active-turn" : ""}">
          <div class="mj-seat-head"><span>上家 · ${escapeHtml(seatName(leftSeat))} (${hands[leftSeat].length}张)</span><span>${seatBadgeHtml(leftSeat)}</span></div>
          <div class="mj-melds-row">${renderMeldsHtml(leftSeat)}</div>
          <div class="mj-river">${renderDiscardsHtml(leftSeat)}</div>
        </div>

        <div class="mj-center-hub">
          <div class="mj-wall-count">余牌 <strong>${wall.length}</strong></div>
          <div class="mj-actions-bar">${actionHtml}</div>
        </div>

        <div class="mj-seat-box${turn === rightSeat && phase === "discard" ? " active-turn" : ""}">
          <div class="mj-seat-head"><span>下家 · ${escapeHtml(seatName(rightSeat))} (${hands[rightSeat].length}张)</span><span>${seatBadgeHtml(rightSeat)}</span></div>
          <div class="mj-melds-row">${renderMeldsHtml(rightSeat)}</div>
          <div class="mj-river">${renderDiscardsHtml(rightSeat)}</div>
        </div>
      </div>

      <div class="mj-self-zone mj-seat-box${turn === viewSeat && phase === "discard" ? " active-turn" : ""}">
        <div class="mj-seat-head">
          <span>当前视角 · ${escapeHtml(seatName(viewSeat))} (${myHand.length}张)</span>
          <span>${seatBadgeHtml(viewSeat)}</span>
        </div>
        <div class="mj-river self-river">${renderDiscardsHtml(viewSeat)}</div>
        <div class="mj-self-hand-wrap">
          <div class="mj-melds-row">${renderMeldsHtml(viewSeat)}</div>
          <div class="mj-hand-row" id="mj-hand-row">${handHtml}</div>
        </div>
      </div>
    `;

    // 绑定规则切换
    tableEl.querySelectorAll(".mj-rule-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (paused || destroyed) return;
        switchRuleMode(btn.dataset.rule);
      });
    });

    // 绑定定缺按钮
    tableEl.querySelectorAll(".mj-dq-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (paused || destroyed) return;
        applyAction({ type: "dingque", seat: viewSeat, suit: Number(btn.dataset.suit) }, false);
      });
    });

    // 绑定出牌
    tableEl.querySelectorAll("#mj-hand-row .hand-tile").forEach((node) => {
      node.addEventListener("click", () => {
        if (paused || destroyed || !canDiscardNow) return;
        applyAction({ type: "discard", seat: viewSeat, tile: Number(node.dataset.tile) }, false);
      });
    });

    const btnHu = document.getElementById("mj-btn-hu");
    const btnGang = document.getElementById("mj-btn-gang");
    const btnPeng = document.getElementById("mj-btn-peng");
    const btnPass = document.getElementById("mj-btn-pass");
    const btnZimo = document.getElementById("mj-btn-zimo");

    if (btnHu) btnHu.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "hu" }, false));
    if (btnGang) btnGang.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "gang" }, false));
    if (btnPeng) btnPeng.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "peng" }, false));
    if (btnPass) btnPass.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "pass" }, false));
    if (btnZimo) btnZimo.addEventListener("click", () => applyAction({ type: "zimo", seat: viewSeat }, false));

    tableEl.querySelectorAll(".mj-chi-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (paused || destroyed) return;
        const combo = pendingClaim?.chiCombos?.[Number(btn.dataset.cidx)];
        if (combo) applyAction({ type: "claim", seat: viewSeat, choice: "chi", combo }, false);
      });
    });

    tableEl.querySelectorAll(".mj-angang-btn").forEach((b) => {
      b.addEventListener("click", () => {
        if (paused || destroyed) return;
        applyAction({ type: "angang", seat: viewSeat, tile: Number(b.dataset.tile) }, false);
      });
    });
  }

  render();
  scheduleAiIfNeeded();

  return {
    undo() {
      if (paused || destroyed) return;
      ctx.log("麻将含摸牌随机信息，不支持悔棋。", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed || !payload) return;
      // 暂停状态下仍应用远端重开与出牌状态，仅延后 AI 定时行动
      if (actionType === "reset") {
        const nextDeal = payload.initData || payload;
        if (nextDeal && Array.isArray(nextDeal.wall) && nextDeal.wall.length >= 53) {
          initFromDeal(nextDeal, false);
          render();
          scheduleAiIfNeeded();
        }
        return;
      }
      if (actionType && actionType !== "move") return;
      applyAction(payload, true);
    },
    onPeerReady() {
      if (destroyed) return;
      render();
      scheduleAiIfNeeded(true);
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        pausePendingAi();
      } else if (phase !== "gameover" && (ctx.mode !== "online" || isHost)) {
        if (pendingAi) startPendingAiTimer();
        else scheduleAiIfNeeded();
      } else {
        clearPendingAi();
      }
    },
    destroy() {
      destroyed = true;
      clearPendingAi();
    },
  };
};
