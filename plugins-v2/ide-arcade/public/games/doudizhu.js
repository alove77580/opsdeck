window.Games = window.Games || {};

// 斗地主牌值映射: 3..10, J(11), Q(12), K(13), A(14), 2(15), 小王(16), 大王(17)
const DDZ_LABELS = {
  3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9", 10: "10",
  11: "J", 12: "Q", 13: "K", 14: "A", 15: "2", 16: "小王", 17: "大王",
};
const DDZ_SUITS = ["♠", "♥", "♣", "♦"];

window.Games.generateDoudizhuDeal = function () {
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
};

window.Games.createDoudizhu = function (ctx) {
  const isAuthoritative = ctx.mode === "online" && Boolean(ctx.initData && ctx.initData.authoritative);
  const validDeal =
    ctx.initData &&
    Array.isArray(ctx.initData.hands) &&
    ctx.initData.hands.length === 3 &&
    ctx.initData.hands.every((h) => Array.isArray(h)) &&
    Array.isArray(ctx.initData.kitty);
  const deal = validDeal
    ? JSON.parse(JSON.stringify(ctx.initData))
    : window.Games.generateDoudizhuDeal();
  if (ctx.mode === "online" && !validDeal && typeof ctx.log === "function") {
    ctx.log("doudizhu.init -> 未收到有效发牌数据，已使用本地随机发牌。", "warn");
  }

  let hands = deal.hands.map((h) => sortHand(h));
  let kitty = deal.kitty.slice();

  let phase = deal.phase || "bidding"; // bidding | playing | gameover
  let turn = deal.turn ?? deal.firstBidder ?? 0;
  let landlord = deal.landlord ?? -1;
  let bidPassedCount = deal.bidPassedCount ?? 0;
  let lastPlay = deal.lastPlay ?? null; // { seat, cards, pattern }
  let seatLastAction = Array.isArray(deal.seatLastAction) ? deal.seatLastAction : [null, null, null];
  let passStreak = deal.passStreak ?? 0;
  let winnerSeat = deal.winnerSeat ?? -1;
  let selectedIds = new Set();
  let aiTimer = null;
  let pendingAi = null; // 待执行的 AI 托管任务：{ fn, key, remainingMs, startedAt }
  let paused = false;
  let destroyed = false;
  let reported = false;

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

  const myRole = ctx.myRole || ctx.role || (ctx.seat === 0 ? "host" : "guest");
  const isHost = myRole === "host";
  const mySeat = ctx.mode === "online"
    ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat < 3 ? ctx.seat : (isHost ? 0 : 1))
    : 0;

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sortHand(cards) {
    return cards.slice().sort((a, b) => b.val - a.val || a.id - b.id);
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
    if (seat === 0) return "你";
    return seat === 1 ? "下家 AI" : "上家 AI";
  }

  function isAiSeat(seat) {
    if (ctx.mode === "ai") return seat !== 0;
    if (ctx.mode === "local") return false;
    // 联机模式：由房主代管空位/AI/掉线座位（2人+1AI 也能直接开局）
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

  // ================= 完整牌型识别与比较 =================
  function analyzePattern(cards) {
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
    if (n === 4 && groups[0][1] === 3) return { type: "triple1", main: groups[0][0], len: 4 };
    // 三带二
    if (n === 5 && groups[0][1] === 3 && groups[1][1] === 2) return { type: "triple2", main: groups[0][0], len: 5 };
    // 四带二单
    if (n === 6 && groups[0][1] === 4) return { type: "four2", main: groups[0][0], len: 6 };
    // 四带两对
    if (n === 8 && groups[0][1] === 4 && groups[1][1] === 2 && groups[2][1] === 2) {
      return { type: "four2pair", main: groups[0][0], len: 8 };
    }
    // 顺子 (5+张，最大到A=14)
    if (n >= 5 && groups.every((g) => g[1] === 1) && vals[n - 1] <= 14) {
      let consec = true;
      for (let i = 1; i < n; i++) {
        if (vals[i] !== vals[i - 1] + 1) consec = false;
      }
      if (consec) return { type: "straight", main: vals[n - 1], len: n };
    }
    // 连对 (3+对，最大到A=14)
    if (n >= 6 && n % 2 === 0 && groups.every((g) => g[1] === 2)) {
      const uniq = groups.map((g) => g[0]).sort((a, b) => a - b);
      if (uniq[uniq.length - 1] <= 14) {
        let consec = true;
        for (let i = 1; i < uniq.length; i++) {
          if (uniq[i] !== uniq[i - 1] + 1) consec = false;
        }
        if (consec) return { type: "double_straight", main: uniq[uniq.length - 1], len: n };
      }
    }
    // 飞机（连续2+个三张，不带/带单/带对）
    const triples = groups.filter((g) => g[1] >= 3 && g[0] <= 14).map((g) => g[0]).sort((a, b) => a - b);
    if (triples.length >= 2) {
      // 找最长连续三张
      let bestRun = [];
      let cur = [triples[0]];
      for (let i = 1; i < triples.length; i++) {
        if (triples[i] === triples[i - 1] + 1) cur.push(triples[i]);
        else {
          if (cur.length > bestRun.length) bestRun = cur;
          cur = [triples[i]];
        }
      }
      if (cur.length > bestRun.length) bestRun = cur;
      const k = bestRun.length;
      if (k >= 2) {
        if (n === k * 3) return { type: "plane", main: bestRun[k - 1], len: n };
        if (n === k * 4) return { type: "plane1", main: bestRun[k - 1], len: n };
        if (n === k * 5) {
          const rest = groups.filter((g) => !bestRun.includes(g[0]));
          if (rest.length === k && rest.every((g) => g[1] === 2)) {
            return { type: "plane2", main: bestRun[k - 1], len: n };
          }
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

  // 查找一手可压制 prevPattern 的牌（用于提示按钮和 AI）
  function findBeatingPlay(hand, prevPattern) {
    const counts = new Map();
    for (const c of hand) {
      if (!counts.has(c.val)) counts.set(c.val, []);
      counts.get(c.val).push(c);
    }
    const valsAsc = Array.from(counts.keys()).sort((a, b) => a - b);

    // 自由出牌：根据随机风格（顺子/三带/对子/单张）灵活首发，告别固定死板出法
    if (!prevPattern) {
      const candidates = [];
      const singles = valsAsc.filter((v) => v <= 14);
      let run = [];
      for (const v of singles) {
        if (run.length === 0 || v === run[run.length - 1] + 1) run.push(v);
        else {
          if (run.length >= 5) { candidates.push(run.map((rv) => counts.get(rv)[0])); break; }
          run = [v];
        }
      }
      if (run.length >= 5) candidates.push(run.map((rv) => counts.get(rv)[0]));

      const tri = valsAsc.find((v) => counts.get(v).length === 3);
      if (tri !== undefined) {
        const kicker = valsAsc.find((v) => v !== tri && counts.get(v).length === 1);
        candidates.push(kicker !== undefined ? [...counts.get(tri), counts.get(kicker)[0]] : counts.get(tri).slice());
      }
      const pair = valsAsc.find((v) => counts.get(v).length === 2);
      if (pair !== undefined) candidates.push(counts.get(pair).slice());

      const lowSingles = valsAsc.slice(0, Math.min(3, valsAsc.length));
      if (lowSingles.length > 0) {
        const pickSingle = lowSingles[Math.floor(Math.random() * lowSingles.length)];
        candidates.push([counts.get(pickSingle)[0]]);
      }
      return candidates[Math.floor(Math.random() * candidates.length)];
    }

    // 跟牌：先尝试同牌型压制
    if (prevPattern.type === "single") {
      const v = valsAsc.find((x) => x > prevPattern.main && counts.get(x).length < 4);
      if (v !== undefined) return [counts.get(v)[0]];
    } else if (prevPattern.type === "pair") {
      const v = valsAsc.find((x) => x > prevPattern.main && counts.get(x).length >= 2 && counts.get(x).length < 4);
      if (v !== undefined) return counts.get(v).slice(0, 2);
    } else if (prevPattern.type === "triple") {
      const v = valsAsc.find((x) => x > prevPattern.main && counts.get(x).length === 3);
      if (v !== undefined) return counts.get(v).slice(0, 3);
    } else if (prevPattern.type === "triple1") {
      const v = valsAsc.find((x) => x > prevPattern.main && counts.get(x).length === 3);
      if (v !== undefined) {
        const k = valsAsc.find((x) => x !== v);
        if (k !== undefined) return [...counts.get(v).slice(0, 3), counts.get(k)[0]];
      }
    } else if (prevPattern.type === "triple2") {
      const v = valsAsc.find((x) => x > prevPattern.main && counts.get(x).length === 3);
      if (v !== undefined) {
        const k = valsAsc.find((x) => x !== v && counts.get(x).length >= 2);
        if (k !== undefined) return [...counts.get(v).slice(0, 3), ...counts.get(k).slice(0, 2)];
      }
    } else if (prevPattern.type === "straight") {
      const len = prevPattern.len;
      for (let start = prevPattern.main - len + 2; start <= 14 - len + 1; start++) {
        let ok = true;
        const pick = [];
        for (let x = start; x < start + len; x++) {
          if (!counts.has(x)) { ok = false; break; }
          pick.push(counts.get(x)[0]);
        }
        if (ok) return pick;
      }
    }

    // 尝试炸弹压制
    const bombMin = prevPattern.type === "bomb" ? prevPattern.main : 0;
    if (prevPattern.type !== "rocket") {
      const bv = valsAsc.find((x) => x > bombMin && counts.get(x).length === 4);
      if (bv !== undefined) return counts.get(bv).slice(0, 4);
      if (counts.has(16) && counts.has(17)) return [counts.get(16)[0], counts.get(17)[0]];
    }
    return null;
  }

  // ================= UI 渲染 =================
  const tableEl = document.createElement("div");
  tableEl.className = "ddz-table";
  ctx.container.appendChild(tableEl);

  function renderCardHtml(card, mini = false, isSelected = false) {
    const isRed = card.suit === "♥" || card.suit === "♦" || card.val === 17;
    const isJoker = card.val >= 16;
    const cls = `ddz-card${mini ? " mini" : ""}${isJoker ? " suit-joker" : isRed ? " suit-red" : ""}${isSelected ? " selected" : ""}`;
    return `<div class="${cls}" data-cid="${card.id}"><span>${DDZ_LABELS[card.val]}</span><span>${isJoker ? "★" : card.suit}</span></div>`;
  }

  function renderSeatPlayedHtml(seat) {
    const act = seatLastAction[seat];
    if (!act) {
      return `<span style="color:var(--text-muted);font-size:11px;">—</span>`;
    }
    if (act.type === "play") {
      return act.cards.map((c) => renderCardHtml(c, true, false)).join("");
    }
    if (act.type === "pass") {
      return `<span class="ddz-action-badge">不出</span>`;
    }
    if (act.type === "bid") {
      return `<span class="ddz-action-badge${act.want ? " badge-bid" : ""}">${act.want ? "叫地主！" : "不叫"}</span>`;
    }
    return "";
  }

  function render() {
    const viewSeat = ctx.mode === "local" ? turn : mySeat;
    const leftSeat = (viewSeat + 2) % 3;
    const rightSeat = (viewSeat + 1) % 3;
    const isMyTurn =
      phase !== "gameover" &&
      ((ctx.mode === "local") || (turn === mySeat));

    const statusStr =
      phase === "gameover"
        ? `牌局结束：${winnerSeat === landlord ? "地主" : "农民"}获胜！(${seatName(winnerSeat)} 出完)`
        : phase === "bidding"
        ? `叫地主阶段 · 轮到 ${seatName(turn)}`
        : `出牌阶段 · 轮到 ${seatName(turn)}${landlord === turn ? " (地主)" : ""}`;
    ctx.setStatus(statusStr);

    const kittyHtml =
      landlord >= 0
        ? kitty.map((c) => renderCardHtml(c, true, false)).join("")
        : `<div class="ddz-card mini back">?</div><div class="ddz-card mini back">?</div><div class="ddz-card mini back">?</div>`;

    const controlsHtml =
      phase === "bidding" && isMyTurn
        ? `<button type="button" class="ide-btn ide-btn-primary" id="ddz-bid-yes">📣 叫地主</button>
           <button type="button" class="ide-btn" id="ddz-bid-no">🙅 不叫</button>`
        : phase === "playing" && isMyTurn
        ? `<button type="button" class="ide-btn ide-btn-primary" id="ddz-play">▶ 出牌</button>
           <button type="button" class="ide-btn" id="ddz-hint">💡 提示</button>
           <button type="button" class="ide-btn" id="ddz-pass" ${!lastPlay || lastPlay.seat === turn ? "disabled" : ""}>⏭ 不出</button>`
        : `<span style="color:var(--text-muted);font-size:12px;">${phase === "gameover" ? "点右上角「重开本局」再来一盘" : `等待 ${escapeHtml(seatName(turn))} 思考出牌...`}</span>`;

    tableEl.innerHTML = `
      <div class="ddz-top-row">
        <div class="ddz-seat-col">
          <div class="ddz-seat-card${turn === leftSeat && phase !== "gameover" ? " active-turn" : ""}">
            <div class="ddz-seat-head">
              <span>上家 · ${escapeHtml(seatName(leftSeat))}</span>
              ${landlord === leftSeat ? '<span class="ddz-landlord-tag">地主</span>' : ""}
            </div>
            <div>剩余手牌：<strong>${hands[leftSeat].length}</strong> 张</div>
          </div>
          <div class="ddz-seat-played" id="ddz-played-left">${renderSeatPlayedHtml(leftSeat)}</div>
        </div>

        <div class="ddz-kitty-box">
          <span>底牌 (3张)</span>
          <div class="ddz-kitty-cards">${kittyHtml}</div>
          <span style="margin-top:4px;font-size:11px;color:var(--tok-fn);">${lastPlay ? `当前最大：${escapeHtml(seatName(lastPlay.seat))}` : phase === "bidding" ? "叫地主中" : "自由出牌"}</span>
        </div>

        <div class="ddz-seat-col">
          <div class="ddz-seat-card${turn === rightSeat && phase !== "gameover" ? " active-turn" : ""}">
            <div class="ddz-seat-head">
              <span>下家 · ${escapeHtml(seatName(rightSeat))}</span>
              ${landlord === rightSeat ? '<span class="ddz-landlord-tag">地主</span>' : ""}
            </div>
            <div>剩余手牌：<strong>${hands[rightSeat].length}</strong> 张</div>
          </div>
          <div class="ddz-seat-played" id="ddz-played-right">${renderSeatPlayedHtml(rightSeat)}</div>
        </div>
      </div>

      <div class="ddz-controls">${controlsHtml}</div>

      <div class="ddz-seat-card${turn === viewSeat && phase !== "gameover" ? " active-turn" : ""}">
        <div class="ddz-seat-head">
          <span>当前视角 · ${escapeHtml(seatName(viewSeat))} (${hands[viewSeat].length}张)</span>
          ${landlord === viewSeat ? '<span class="ddz-landlord-tag">地主</span>' : ""}
        </div>
        <div class="ddz-hand-area" id="ddz-hand-area">
          ${hands[viewSeat].map((c) => renderCardHtml(c, false, selectedIds.has(c.id))).join("")}
        </div>
        <div class="ddz-self-played" id="ddz-played-self">${renderSeatPlayedHtml(viewSeat)}</div>
      </div>
    `;

    // 绑定选牌点击
    tableEl.querySelectorAll("#ddz-hand-area .ddz-card").forEach((node) => {
      node.addEventListener("click", () => {
        if (paused || destroyed || !isMyTurn || phase !== "playing") return;
        const cid = Number(node.dataset.cid);
        if (selectedIds.has(cid)) selectedIds.delete(cid);
        else selectedIds.add(cid);
        render();
      });
    });

    const bidYes = document.getElementById("ddz-bid-yes");
    const bidNo = document.getElementById("ddz-bid-no");
    const playBtn = document.getElementById("ddz-play");
    const hintBtn = document.getElementById("ddz-hint");
    const passBtn = document.getElementById("ddz-pass");

    if (bidYes) bidYes.addEventListener("click", () => applyAction({ type: "bid", seat: turn, want: true }, false));
    if (bidNo) bidNo.addEventListener("click", () => applyAction({ type: "bid", seat: turn, want: false }, false));

    if (hintBtn) {
      hintBtn.addEventListener("click", () => {
        if (paused || destroyed) return;
        const prev = lastPlay && lastPlay.seat !== turn ? lastPlay.pattern : null;
        const suggestion = findBeatingPlay(hands[turn], prev);
        selectedIds.clear();
        if (suggestion) {
          suggestion.forEach((c) => selectedIds.add(c.id));
          render();
        } else {
          ctx.log("doudizhu.hint -> 没有大过桌面的牌，建议点「不出」。", "warn");
        }
      });
    }

    if (playBtn) {
      playBtn.addEventListener("click", () => {
        if (paused || destroyed) return;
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
      });
    }

    if (passBtn) {
      passBtn.addEventListener("click", () => applyAction({ type: "pass", seat: turn }, false));
    }
  }

  function applyAuthoritativeState(state) {
    if (destroyed || !state || !Array.isArray(state.hands)) return;
    // 暂停期间仍同步权威牌局状态，AI 行动由 scheduleAiIfNeeded 延后至恢复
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
    selectedIds.clear();
    render();
    scheduleAiIfNeeded();
  }

  function applyAction(act, fromRemote = false) {
    if (destroyed || phase === "gameover" || !act) return;
    if (!fromRemote && paused) return;

    // 服务端权威模式下，本地出牌/叫地主直接发送指令给服务端校验，等待按座位裁剪的 auth_state 推送
    if (isAuthoritative && !fromRemote) {
      safeSendAction(act, "move");
      return;
    }

    if (!Number.isInteger(act.seat) || act.seat < 0 || act.seat > 2 || act.seat !== turn) return;

    if (act.type === "bid" && phase === "bidding") {
      seatLastAction[act.seat] = { type: "bid", want: act.want };
      if (act.want) {
        landlord = act.seat;
        hands[landlord] = sortHand([...hands[landlord], ...kitty]);
        phase = "playing";
        turn = landlord;
        seatLastAction = [null, null, null];
        ctx.log(`doudizhu.bid -> ${seatName(landlord)} 成为地主 (+3底牌)`, "ok");
      } else {
        bidPassedCount++;
        ctx.log(`doudizhu.bid -> ${seatName(act.seat)} 不叫`, "info");
        if (bidPassedCount >= 3) {
          landlord = deal.firstBidder || 0;
          hands[landlord] = sortHand([...hands[landlord], ...kitty]);
          phase = "playing";
          turn = landlord;
          seatLastAction = [null, null, null];
          ctx.log(`doudizhu.bid -> 均未叫牌，默认 ${seatName(landlord)} 当地主`, "warn");
        } else {
          turn = (turn + 1) % 3;
        }
      }
    } else if (act.type === "play" && phase === "playing") {
      if (!Array.isArray(act.cardIds) || act.cardIds.length === 0) return;
      const idSet = new Set(act.cardIds);
      const playedCards = hands[act.seat].filter((c) => idSet.has(c.id));
      const pat = analyzePattern(playedCards);
      if (!pat) return;
      if (!lastPlay || lastPlay.seat === act.seat) {
        seatLastAction = [null, null, null];
      }
      hands[act.seat] = hands[act.seat].filter((c) => !idSet.has(c.id));
      const sortedPlayed = sortHand(playedCards);
      lastPlay = { seat: act.seat, cards: sortedPlayed, pattern: pat };
      seatLastAction[act.seat] = { type: "play", cards: sortedPlayed };
      passStreak = 0;
      selectedIds.clear();
      ctx.log(`doudizhu.play(${seatName(act.seat)}) -> ${playedCards.map((c) => DDZ_LABELS[c.val]).join(" ")} [${pat.type}]`, "info");

      if (hands[act.seat].length === 0) {
        phase = "gameover";
        winnerSeat = act.seat;
        ctx.log(`doudizhu.result -> ${winnerSeat === landlord ? "地主" : "农民"} 获胜！`, "ok");
        if (!reported && ctx.mode === "ai" && typeof ctx.reportResult === "function") {
          reported = true;
          const landlordWon = winnerSeat === landlord;
          const iAmLandlord = landlord === 0;
          const won = landlordWon ? iAmLandlord : !iAmLandlord;
          ctx.reportResult(won ? "win" : "loss", won ? 100 : 0);
        }
      } else {
        turn = (turn + 1) % 3;
      }
    } else if (act.type === "pass" && phase === "playing") {
      seatLastAction[act.seat] = { type: "pass" };
      passStreak++;
      selectedIds.clear();
      ctx.log(`doudizhu.pass(${seatName(act.seat)}) -> 不出`, "info");
      if (passStreak >= 2) {
        lastPlay = null;
        passStreak = 0;
      }
      turn = (turn + 1) % 3;
    } else {
      return;
    }

    render();

    if (!fromRemote && ctx.mode === "online") {
      safeSendAction(act, "move");
    }

    scheduleAiIfNeeded();
  }

  function scheduleAiIfNeeded(preserveIfSameState = false) {
    if (destroyed || phase === "gameover" || !isAiSeat(turn) || (ctx.mode === "online" && !isHost)) {
      clearPendingAi();
      return;
    }
    const key = `${phase}:${turn}:${landlord}:${lastPlay ? lastPlay.seat : -1}`;
    if (preserveIfSameState && pendingAi && pendingAi.key === key) {
      if (!paused) startPendingAiTimer();
      return;
    }
    clearPendingAi();

    const fn = () => {
      if (isAuthoritative) {
        // 联机权威模式下，由服务端根据隐藏的真实 AI 手牌决策，避免任何客户端窥牌
        safeSendAction({}, "ai_step");
        return;
      }
      if (phase === "bidding") {
        const highCards = hands[turn].filter((c) => c.val >= 15).length;
        const want = highCards >= 3 || Math.random() < 0.35;
        applyAction({ type: "bid", seat: turn, want }, ctx.mode !== "online");
      } else if (phase === "playing") {
        const prev = lastPlay && lastPlay.seat !== turn ? lastPlay.pattern : null;
        const pick = findBeatingPlay(hands[turn], prev);
        // 队友出大牌或不想轻易交炸弹时，带随机忍让策略，更像真人打牌
        const isTeammateLead = lastPlay && landlord >= 0 && turn !== landlord && lastPlay.seat !== landlord;
        const pickPat = pick ? analyzePattern(pick) : null;
        const saveBomb = pickPat && (pickPat.type === "bomb" || pickPat.type === "rocket") && hands[turn].length > 6 && Math.random() < 0.45;
        const letTeammate = isTeammateLead && prev && prev.main >= 12 && Math.random() < 0.65;

        if (pick && !saveBomb && !letTeammate) {
          applyAction({ type: "play", seat: turn, cardIds: pick.map((c) => c.id) }, ctx.mode !== "online");
        } else {
          applyAction({ type: "pass", seat: turn }, ctx.mode !== "online");
        }
      }
    };
    pendingAi = {
      fn,
      key,
      remainingMs: 1150 + Math.floor(Math.random() * 600),
      startedAt: null,
    };
    if (!paused) startPendingAiTimer();
  }

  render();
  scheduleAiIfNeeded();

  return {
    undo() {
      if (paused || destroyed) return;
      ctx.log("斗地主暂不支持悔棋。", "warn");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed) return;
      // 暂停期间仍应用远端动作，仅延后 AI 定时出牌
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
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        pausePendingAi();
      } else if (phase !== "gameover" && isAiSeat(turn) && (ctx.mode !== "online" || isHost)) {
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
