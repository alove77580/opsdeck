(function (root) {
  const isBrowser = typeof window !== "undefined";
  const globalGames = isBrowser ? (window.Games = window.Games || {}) : (root.Games = root.Games || {});

  // 牌编码:
  // 0..8   = 一万..九万
  // 9..17  = 一筒..九筒
  // 18..26 = 一条..九条
  // 27..33 = 东、南、西、北、中、发、白 (仅 136 张模式使用)
  const MJ_RULE_STORAGE_KEY = "ide_mahjong_rule_v1";
  const MJ_TILE_THEME_STORAGE_KEY = "ide_mahjong_tile_theme_v1";
  const MJ_CLICK_MODE_STORAGE_KEY = "ide_mahjong_click_mode_v1";

  const MJ_SUIT_CN = ["万", "筒", "条"];
  const MJ_NUM_CN = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const MJ_HONOR_CN = ["东", "南", "西", "北", "中", "发", "白"];
  const MJ_WIND_SEAT_CN = ["东", "南", "西", "北"];

  const MJ_TILE_THEME_MODES = ["auto", "light", "dark"];
  const MJ_TILE_THEME_LABELS = {
    auto: "跟随皮肤",
    light: "白底象牙",
    dark: "暗底玄墨",
  };

  const MJ_CLICK_MODE_LABELS = {
    single: "单击出牌",
    double: "选中后点出",
  };

  const MJ_RULES = {
    sichuan: {
      name: "四川血战到底",
      desc: "108张 · 定缺 · 血战三家胡 · 番数算分",
      maxCode: 27,
      allowChi: false,
      dingque: true,
      xuezhan: true,
    },
    standard136: {
      name: "136张大众麻将",
      desc: "136张 · 东南西北中发白 · 支持吃牌",
      maxCode: 34,
      allowChi: true,
      dingque: false,
      xuezhan: false,
    },
    quick108: {
      name: "极速推倒胡",
      desc: "108张 · 无定缺 · 一家胡即结束",
      maxCode: 27,
      allowChi: false,
      dingque: false,
      xuezhan: false,
    },
  };

  function safeStorageGet(key) {
    try {
      if (typeof localStorage === "undefined") return null;
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(key, val);
    } catch {
      // 隐私模式或受限环境静默忽略
    }
  }

  function getSavedMjRule() {
    const r = safeStorageGet(MJ_RULE_STORAGE_KEY);
    return MJ_RULES[r] ? r : "sichuan";
  }

  function getSavedTileThemePref() {
    const v = safeStorageGet(MJ_TILE_THEME_STORAGE_KEY);
    return MJ_TILE_THEME_MODES.includes(v) ? v : "auto";
  }

  function getSavedClickMode() {
    const v = safeStorageGet(MJ_CLICK_MODE_STORAGE_KEY);
    return v === "double" ? "double" : "single";
  }

  function normalizeHostTheme(theme) {
    if (theme === "design" || theme === "jsdesign" || theme === "idea" || theme === "vscode") {
      return theme;
    }
    return "vscode";
  }

  function resolveTileTheme(pref, hostTheme) {
    if (pref === "light" || pref === "dark") return pref;
    return hostTheme === "design" || hostTheme === "jsdesign" ? "light" : "dark";
  }

  function mjTileAssetUrl(code, tileTheme) {
    const dir = tileTheme === "light" ? "light" : "dark";
    return `./assets/mahjong/${dir}/${code}.svg`;
  }

  function mjBackAssetUrl(tileTheme) {
    const dir = tileTheme === "light" ? "light" : "dark";
    return `./assets/mahjong/${dir}/back.svg`;
  }

  function mjTileLabel(code) {
    if (code >= 27) return MJ_HONOR_CN[code - 27] || "?";
    const suit = Math.floor(code / 9);
    const num = code % 9;
    return `${MJ_NUM_CN[num] || "?"}${MJ_SUIT_CN[suit] || "?"}`;
  }

  function mjTileParts(code) {
    if (code >= 27) {
      const ch = MJ_HONOR_CN[code - 27] || "?";
      let cls = "mj-wind";
      if (code === 31) cls = "mj-wan"; // 红中
      else if (code === 32) cls = "mj-tiao"; // 发财
      else if (code === 33) cls = "mj-tong mj-haku"; // 白板
      return { top: ch, bottom: "字", suitClass: cls };
    }
    const suit = Math.floor(code / 9);
    const num = code % 9;
    return {
      top: MJ_NUM_CN[num] || "?",
      bottom: MJ_SUIT_CN[suit] || "?",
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
    if (!Array.isArray(tiles) || tiles.length % 3 !== 2) return null;
    const rule = MJ_RULES[ruleKey];
    if (!rule) return null;
    const safeMelds = Array.isArray(seatMelds) ? seatMelds : [];

    // 牌编码合法性检查
    for (const t of tiles) {
      if (!Number.isInteger(t) || t < 0 || t >= rule.maxCode) return null;
    }

    // 四川血战定缺检查：手牌和副露都不能有定缺花色
    if (rule.dingque && voidSuit !== null && voidSuit !== undefined) {
      if (tiles.some((t) => t < 27 && Math.floor(t / 9) === voidSuit)) return null;
      if (safeMelds.some((m) => (m.tiles || []).some((t) => t < 27 && Math.floor(t / 9) === voidSuit))) {
        return null;
      }
    }

    const counts = new Array(rule.maxCode).fill(0);
    for (const t of tiles) counts[t]++;

    let baseName = null;
    let fan = 1;

    // 1. 七对子 / 龙七对
    if (tiles.length === 14 && safeMelds.length === 0) {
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
      const meldHasChi = safeMelds.some((m) => m.type === "chi");
      for (let i = 0; i < rule.maxCode; i++) {
        if (counts[i] >= 2) {
          counts[i] -= 2;
          if (!meldHasChi && canFormAllTriplets(counts, rule.maxCode)) {
            allTriplets = true;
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
    const allTiles = tiles.slice();
    for (const m of safeMelds) {
      if (Array.isArray(m.tiles)) allTiles.push(...m.tiles);
    }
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

  function findSelfAnGang(hand, ruleKey, voidSuit) {
    const rule = MJ_RULES[ruleKey];
    if (!rule || !Array.isArray(hand)) return [];
    const counts = new Array(rule.maxCode).fill(0);
    for (const t of hand) {
      if (t >= 0 && t < rule.maxCode) counts[t]++;
    }
    const res = [];
    for (let i = 0; i < rule.maxCode; i++) {
      if (counts[i] === 4) {
        if (rule.dingque && i < 27 && Math.floor(i / 9) === voidSuit) continue;
        res.push(i);
      }
    }
    return res;
  }

  function findChiCombos(hand, tile, ruleKey) {
    const rule = MJ_RULES[ruleKey];
    if (!rule || !rule.allowChi || tile >= 27 || !Array.isArray(hand)) return [];
    const pos = tile % 9;
    const combos = [];
    const has = (t) => hand.includes(t);
    if (pos >= 2 && has(tile - 2) && has(tile - 1)) combos.push([tile - 2, tile - 1]);
    if (pos >= 1 && pos <= 7 && has(tile - 1) && has(tile + 1)) combos.push([tile - 1, tile + 1]);
    if (pos <= 6 && has(tile + 1) && has(tile + 2)) combos.push([tile + 1, tile + 2]);
    return combos;
  }

  function getTingWaits(tiles13, seatMelds, ruleKey, voidSuit, remainFn) {
    const rule = MJ_RULES[ruleKey];
    if (!rule || !Array.isArray(tiles13) || tiles13.length % 3 !== 1) return [];
    const waits = [];
    for (let code = 0; code < rule.maxCode; code++) {
      if (rule.dingque && code < 27 && Math.floor(code / 9) === voidSuit) continue;
      if (evaluateWin([...tiles13, code], seatMelds, ruleKey, voidSuit)) {
        const remain = typeof remainFn === "function" ? remainFn(code) : 4;
        waits.push({ tile: code, remain });
      }
    }
    return waits;
  }

  function getDiscardTingMap(hand, seatMelds, ruleKey, voidSuit, remainFn) {
    if (!Array.isArray(hand) || hand.length % 3 !== 2) return new Map();
    const map = new Map();
    const checked = new Set();
    for (let i = 0; i < hand.length; i++) {
      const t = hand[i];
      if (checked.has(t)) continue;
      checked.add(t);
      const rest = hand.slice();
      rest.splice(i, 1);
      const waits = getTingWaits(rest, seatMelds, ruleKey, voidSuit, remainFn);
      if (waits.length > 0) map.set(t, waits);
    }
    return map;
  }

  function aiPickVoidSuit(hand) {
    const suitCnt = [0, 0, 0];
    for (const t of hand || []) {
      if (t < 27) suitCnt[Math.floor(t / 9)]++;
    }
    let best = 0;
    if (suitCnt[1] < suitCnt[best]) best = 1;
    if (suitCnt[2] < suitCnt[best]) best = 2;
    return best;
  }

  function aiChooseDiscard(hand, ruleKey, voidSuit) {
    const rule = MJ_RULES[ruleKey];
    if (!rule || !Array.isArray(hand) || hand.length === 0) return 0;
    if (rule.dingque && voidSuit !== null && voidSuit !== undefined) {
      const voidTiles = hand.filter((t) => t < 27 && Math.floor(t / 9) === voidSuit);
      if (voidTiles.length > 0) return voidTiles[0];
    }

    const counts = new Array(rule.maxCode).fill(0);
    for (const t of hand) {
      if (t >= 0 && t < rule.maxCode) counts[t]++;
    }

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
    const pool = scored.filter((x) => x.sc <= scored[0].sc + 7).slice(0, 3);
    return pool[Math.floor(Math.random() * pool.length)].t;
  }

  function generateMahjongDeal(explicitRule = null) {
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
  }

  globalGames.generateMahjongDeal = generateMahjongDeal;

  const MahjongEngine = {
    MJ_RULE_STORAGE_KEY,
    MJ_TILE_THEME_STORAGE_KEY,
    MJ_CLICK_MODE_STORAGE_KEY,
    MJ_SUIT_CN,
    MJ_NUM_CN,
    MJ_HONOR_CN,
    MJ_RULES,
    resolveTileTheme,
    mjTileAssetUrl,
    mjBackAssetUrl,
    mjTileLabel,
    mjTileParts,
    canFormMelds,
    canFormAllTriplets,
    evaluateWin,
    findSelfAnGang,
    findChiCombos,
    getTingWaits,
    getDiscardTingMap,
    aiPickVoidSuit,
    aiChooseDiscard,
    generateMahjongDeal,
  };

  if (isBrowser) {
    window.MahjongEngine = MahjongEngine;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = MahjongEngine;
  }

  globalGames.createMahjong = function (ctx) {
    const myRole = ctx.myRole || ctx.role || (ctx.seat === 0 ? "host" : "guest");
    const isSpectator = Boolean(
      typeof ctx.isSpectator === "function" ? ctx.isSpectator() : myRole === "spectator"
    );
    const isHost = !isSpectator && myRole === "host";
    const mySeat = isSpectator
      ? 0
      : ctx.mode === "online"
        ? Number.isInteger(ctx.seat) && ctx.seat >= 0 && ctx.seat < 4
          ? ctx.seat
          : isHost
          ? 0
          : 1
        : 0;

    let hostTheme = normalizeHostTheme(
      ctx.getTheme?.() || (typeof document !== "undefined" ? document.body?.dataset?.theme : "") || "vscode"
    );
    let tileThemePref = getSavedTileThemePref();
    let clickMode = getSavedClickMode();

    let ruleKey = "sichuan";
    let rule = MJ_RULES[ruleKey];
    let wall = [];
    let hands = [[], [], [], []];
    let melds = [[], [], [], []]; // { type: 'chi'|'peng'|'gang', tiles: number[], concealed?: boolean }
    let discards = [[], [], [], []];
    let voidSuits = [null, null, null, null]; // 0万 1筒 2条 (四川血战)
    let scores = [100, 100, 100, 100];
    let wonSeats = [null, null, null, null]; // { name, fan, points, tile, isZimo, fromSeat }
    let dianpaoCounts = [0, 0, 0, 0];
    let turn = 0;
    let lastDrawnTile = null;
    let lastDiscardInfo = null; // { seat, index, tile }
    let justGanged = false;
    let phase = "dingque"; // dingque | discard | claim | gameover
    let pendingClaim = null; // { fromSeat, tile, waitingSeat, opts, chiCombos }
    let selectedHandIndex = null;
    let gameSummary = "";
    let resultReported = false;
    let playedMyWinSfx = false;

    let aiTimer = null;
    let pendingAi = null;
    let bannerTimer = null;
    let paused = false;
    let destroyed = false;

    // 缓存 SVG 资源加载结果，避免重复闪烁或无效请求
    const loadedAssetUrls = new Set();
    const brokenAssetUrls = new Set();

    function hasHelperAccess() {
      return ctx.economy && typeof ctx.economy.hasFeature === "function"
        ? Boolean(ctx.economy.hasFeature("mahjong_helper"))
        : true;
    }

    function notifyEconomyMatchStart() {
      if (isSpectator || !ctx.economy || typeof ctx.economy.notifyMatchStart !== "function") return;
      ctx.economy.notifyMatchStart("mahjong_helper", economyDealKey);
    }

    function currentTileTheme() {
      return resolveTileTheme(tileThemePref, hostTheme);
    }

    function playSfx(name) {
      if (destroyed || paused) return;
      try {
        window.GameSfx?.play(name, { isMuted: ctx.isMuted, isStealth: ctx.isStealth });
      } catch {
        // 静默忽略音效异常
      }
    }

    function isAudioSuppressed() {
      if (destroyed || paused) return true;
      try {
        if (typeof ctx.isMuted === "function" ? ctx.isMuted() : Boolean(ctx.isMuted)) return true;
        if (typeof ctx.isStealth === "function" ? ctx.isStealth() : Boolean(ctx.isStealth)) return true;
      } catch {
        // 静默忽略静音状态读取异常
      }
      return false;
    }

    function getSeatGender(seat) {
      try {
        const pref = window.GameAudio?.getPrefs?.()?.ddzVoiceGender;
        if (pref === "m" || pref === "f") return pref;
      } catch {
        // 静默忽略音频偏好读取异常
      }
      const peerId = getPlayerBySeat(seat)?.peerId;
      if (typeof peerId === "string" && peerId.length > 0) {
        let hash = 0;
        for (let i = 0; i < peerId.length; i++) {
          hash = (hash * 31 + peerId.charCodeAt(i)) >>> 0;
        }
        return hash % 2 === 1 ? "f" : "m";
      }
      return seat % 2 === 1 ? "f" : "m";
    }

    function playMjVoice(eventId, seat, priority = 1) {
      if (isAudioSuppressed()) return;
      try {
        window.GameAudio?.playVoice?.(eventId, {
          gender: getSeatGender(seat),
          priority,
          channel: "voice",
          isMuted: ctx.isMuted,
          isStealth: ctx.isStealth,
        });
      } catch {
        // 静默忽略语音异常
      }
    }

    function startMjBgm(fadeMs = 400) {
      if (destroyed || paused) return;
      try {
        window.GameAudio?.setBgm?.("mj_bgm", { fadeMs });
      } catch {
        // 静默忽略背景音乐启动异常
      }
    }

    function stopMjBgm(fadeMs = 350) {
      if (destroyed) return;
      try {
        window.GameAudio?.stopBgm?.({ fadeMs });
      } catch {
        // 静默忽略背景音乐停止异常
      }
    }

    function safeSendAction(payload, actionType) {
      if (isSpectator || paused || destroyed || typeof ctx.sendAction !== "function") return;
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

    // ================= 瞬态动作横幅 =================
    const tableEl = document.createElement("div");
    tableEl.className = "mj-table";
    const contentEl = document.createElement("div");
    contentEl.className = "mj-table-inner";
    const bannerEl = document.createElement("div");
    bannerEl.className = "mj-banner-layer";
    bannerEl.setAttribute("aria-hidden", "true");
    tableEl.appendChild(contentEl);
    tableEl.appendChild(bannerEl);
    ctx.container.appendChild(tableEl);

    function syncThemeAttrs() {
      tableEl.dataset.theme = hostTheme;
      tableEl.dataset.tileTheme = currentTileTheme();
    }
    syncThemeAttrs();

    // 捕获阶段统一监听所有 SVG <img> 加载与降级（零内联 JS，兼容 CSP）
    function onImgLoad(evt) {
      const img = evt.target;
      if (!img || img.tagName !== "IMG") return;
      const src = img.dataset.mjSrc;
      if (!src) return;
      loadedAssetUrls.add(src);
      brokenAssetUrls.delete(src);
      const tile = img.closest(".mj-tile, .mj-opp-back");
      if (tile) {
        tile.classList.add("has-svg");
        tile.classList.remove("img-failed");
      }
    }

    function onImgError(evt) {
      const img = evt.target;
      if (!img || img.tagName !== "IMG") return;
      const src = img.dataset.mjSrc;
      if (!src) return;
      brokenAssetUrls.add(src);
      loadedAssetUrls.delete(src);
      const tile = img.closest(".mj-tile, .mj-opp-back");
      if (tile) {
        tile.classList.add("img-failed");
        tile.classList.remove("has-svg");
      }
      img.remove();
    }

    tableEl.addEventListener("load", onImgLoad, true);
    tableEl.addEventListener("error", onImgError, true);

    function clearBanner() {
      if (bannerTimer) {
        clearTimeout(bannerTimer);
        bannerTimer = null;
      }
      bannerEl.innerHTML = "";
    }

    function showBanner(text, kind = "claim", durationMs = 1100) {
      if (destroyed || paused) return;
      try {
        if (typeof ctx.isStealth === "function" && ctx.isStealth()) return;
      } catch {
        // ignore
      }
      clearBanner();
      const chip = document.createElement("div");
      chip.className = `mj-action-banner is-${kind}`;
      chip.textContent = text;
      bannerEl.appendChild(chip);
      bannerTimer = setTimeout(() => {
        bannerTimer = null;
        if (!destroyed) bannerEl.innerHTML = "";
      }, durationMs);
    }

    let economyDealKey = "";
    function initFromDeal(rawDeal, warnIfInvalid = false) {
      clearPendingAi();
      clearBanner();
      const validDeal = rawDeal && Array.isArray(rawDeal.wall) && rawDeal.wall.length >= 53;
      const deal = validDeal ? JSON.parse(JSON.stringify(rawDeal)) : generateMahjongDeal();
      economyDealKey = JSON.stringify(deal.wall);
      if (warnIfInvalid && ctx.mode === "online" && !validDeal && typeof ctx.log === "function") {
        ctx.log("mahjong.init -> 未收到有效牌墙数据，已使用本地随机洗牌。", "warn");
      }

      ruleKey = MJ_RULES[deal.ruleKey] ? deal.ruleKey : getSavedMjRule();
      rule = MJ_RULES[ruleKey];
      safeStorageSet(MJ_RULE_STORAGE_KEY, ruleKey);

      wall = deal.wall.slice();
      hands = [[], [], [], []];
      melds = [[], [], [], []];
      discards = [[], [], [], []];
      voidSuits = [null, null, null, null];
      scores = [100, 100, 100, 100];
      wonSeats = [null, null, null, null];
      dianpaoCounts = [0, 0, 0, 0];

      for (let s = 0; s < 4; s++) {
        for (let i = 0; i < 13; i++) hands[s].push(wall.pop());
        hands[s].sort((a, b) => a - b);
      }

      turn = 0;
      lastDrawnTile = null;
      lastDiscardInfo = null;
      justGanged = false;
      phase = rule.dingque ? "dingque" : "discard";
      pendingClaim = null;
      selectedHandIndex = null;
      gameSummary = "";
      resultReported = false;
      playedMyWinSfx = false;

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
      const wind = MJ_WIND_SEAT_CN[seat];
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

    function visibleRemainForSeat(tile, viewSeat) {
      let seen = hands[viewSeat].filter((t) => t === tile).length;
      for (let s = 0; s < 4; s++) {
        for (const d of discards[s]) if (d === tile) seen++;
        for (const m of melds[s]) {
          for (const mt of m.tiles) if (mt === tile) seen++;
        }
      }
      return Math.max(0, 4 - seen);
    }

    function computeOutcomeForMySeat() {
      const anyWinner = wonSeats.some((w) => Boolean(w));
      if (!anyWinner) return "draw";
      if (rule.xuezhan) {
        if (wonSeats[mySeat] || scores[mySeat] > 100) return "win";
        return "loss";
      }
      return wonSeats[mySeat] ? "win" : "loss";
    }

    function finishGame(summary) {
      clearPendingAi();
      selectedHandIndex = null;
      phase = "gameover";
      gameSummary = summary;
      ctx.log(`mahjong.end -> ${summary}`, "ok");

      const outcome = computeOutcomeForMySeat();
      if (!isSpectator && !resultReported) {
        resultReported = true;
        try {
          ctx.reportResult?.(outcome, Math.max(0, scores[mySeat]));
        } catch {
          // 战绩上报异常不影响终局展示
        }
      }

      if (outcome === "win" && !playedMyWinSfx) {
        playedMyWinSfx = true;
        playSfx("win");
      } else if (outcome === "loss") {
        playSfx("lose");
      }
      if (!wonSeats.some((w) => Boolean(w))) {
        playMjVoice("mj_liuju", 0, 1);
      }
      stopMjBgm(350);
      render();
    }

    function drawForSeat(seat) {
      if (destroyed) return;
      if (wall.length === 0) {
        finishGame(
          rule.xuezhan ? `牌墙摸完！血战结束（已胡 ${4 - activeSeatsCount()} 家）` : "牌墙摸完，本局流局！"
        );
        return;
      }
      const t = wall.pop();
      hands[seat].push(t);
      lastDrawnTile = t;
      turn = seat;
      phase = "discard";
      selectedHandIndex = null;
      playSfx("mjDraw");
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

        const chiCombos = s === nextSeat ? findChiCombos(hands[s], tile, ruleKey) : [];
        if (chiCombos.length > 0) opts.push("chi");

        if (opts.includes("hu")) huList.push({ seat: s, opts, chiCombos });
        else if (opts.includes("gang") || opts.includes("peng")) pgList.push({ seat: s, opts, chiCombos });
        else if (opts.includes("chi")) chiList.push({ seat: s, opts, chiCombos });
      }
      return huList[0] || pgList[0] || chiList[0] || null;
    }

    function settleWin(winnerSeat, fromSeat, tile, isZimo) {
      const isGangHua = isZimo && justGanged;
      const res = evaluateWin(
        isZimo ? hands[winnerSeat] : [...hands[winnerSeat], tile],
        melds[winnerSeat],
        ruleKey,
        voidSuits[winnerSeat],
        { isZimo, isGangHua }
      );
      const winInfo = res || { name: isZimo ? "自摸·平胡" : "平胡", fan: 1, points: 2 };

      if (!isZimo) {
        hands[winnerSeat].push(tile);
        hands[winnerSeat].sort((a, b) => a - b);
        dianpaoCounts[fromSeat] += 1;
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

      wonSeats[winnerSeat] = { ...winInfo, tile, isZimo, fromSeat };
      lastDiscardInfo = null;
      selectedHandIndex = null;
      ctx.log(
        `mahjong.hu -> ${seatName(winnerSeat)} 【${winInfo.name}】 ${winInfo.fan}番 (+${winInfo.points}分)`,
        "ok"
      );

      showBanner(isGangHua ? "杠上花!" : isZimo ? "自摸!" : "胡!", "win", 1450);
      playMjVoice(isGangHua ? "mj_ganghua" : isZimo ? "mj_zimo" : "mj_hu", winnerSeat, 0);
      if (winnerSeat === mySeat && !playedMyWinSfx) {
        playedMyWinSfx = true;
        playSfx("win");
      }

      if (!rule.xuezhan || activeSeatsCount() <= 1) {
        finishGame(
          rule.xuezhan
            ? `血战到底结束！共 ${4 - activeSeatsCount()} 家胡牌`
            : `${seatName(winnerSeat)} 胡牌！【${winInfo.name} · ${winInfo.fan}番】`
        );
        return;
      }

      // 四川血战：继续由下家未胡者摸牌
      justGanged = false;
      drawForSeat(nextActiveSeat(winnerSeat));
    }

    // ================= 统一动作执行 =================
    function applyAction(act, fromRemote = false) {
      if (destroyed || phase === "gameover" || !act || !Number.isInteger(act.seat) || act.seat < 0 || act.seat > 3) {
        return;
      }
      if (!fromRemote && (paused || isSpectator)) return;

      if (act.type === "dingque" && phase === "dingque") {
        if (!Number.isInteger(act.suit) || act.suit < 0 || act.suit > 2) return;
        if (voidSuits[act.seat] !== null) return;
        voidSuits[act.seat] = act.suit;
        ctx.log(`mahjong.dingque(${seatName(act.seat)}) -> 定缺【${MJ_SUIT_CN[act.suit]}】`, "info");

        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");

        if (voidSuits.every((v) => v !== null)) {
          lastDrawnTile = wall.pop();
          hands[0].push(lastDrawnTile);
          turn = 0;
          phase = "discard";
          selectedHandIndex = null;
          ctx.log("mahjong.start -> 四家定缺完成，东家开始出牌！", "ok");
          playSfx("mjDraw");
          showBanner("开局!", "info", 950);
        } else if (act.seat === mySeat || ctx.mode === "local") {
          showBanner(`缺${MJ_SUIT_CN[act.suit]}`, "dingque", 750);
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
        lastDiscardInfo = { seat: act.seat, index: discards[act.seat].length - 1, tile: act.tile };
        lastDrawnTile = null;
        selectedHandIndex = null;
        justGanged = false;
        playSfx("mjDiscard");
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
        melds[act.seat].push({ type: "gang", tiles: [act.tile, act.tile, act.tile, act.tile], concealed: true });
        for (let s = 0; s < 4; s++) {
          if (s !== act.seat && !wonSeats[s]) {
            scores[s] -= 2;
            scores[act.seat] += 2;
          }
        }
        justGanged = true;
        selectedHandIndex = null;
        playSfx("mjClaim");
        playMjVoice("mj_angang", act.seat, 1);
        showBanner("暗杠!", "gang", 1100);
        ctx.log(`mahjong.angang(${seatName(act.seat)}) -> 暗杠 ${mjTileLabel(act.tile)} (下雨+分)`, "ok");
        if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
        drawForSeat(act.seat);
        return;
      }

      if (act.type === "claim" && phase === "claim" && pendingClaim && act.seat === pendingClaim.waitingSeat) {
        const { fromSeat, tile } = pendingClaim;
        pendingClaim = null;
        selectedHandIndex = null;

        if (act.choice === "hu") {
          if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
          settleWin(act.seat, fromSeat, tile, false);
          return;
        }

        if (act.choice === "peng") {
          discards[fromSeat].pop();
          lastDiscardInfo = null;
          removeTiles(act.seat, tile, 2);
          melds[act.seat].push({ type: "peng", tiles: [tile, tile, tile] });
          turn = act.seat;
          phase = "discard";
          lastDrawnTile = null;
          justGanged = false;
          playSfx("mjClaim");
          playMjVoice("mj_peng", act.seat, 1);
          showBanner("碰!", "peng", 1050);
          ctx.log(`mahjong.peng(${seatName(act.seat)}) -> 碰 ${mjTileLabel(tile)}`, "ok");
          render();
          if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
          scheduleAiIfNeeded();
          return;
        }

        if (act.choice === "gang") {
          discards[fromSeat].pop();
          lastDiscardInfo = null;
          removeTiles(act.seat, tile, 3);
          melds[act.seat].push({ type: "gang", tiles: [tile, tile, tile, tile], concealed: false });
          scores[fromSeat] -= 2;
          scores[act.seat] += 2;
          justGanged = true;
          playSfx("mjClaim");
          playMjVoice("mj_gang", act.seat, 1);
          showBanner("杠!", "gang", 1100);
          ctx.log(`mahjong.gang(${seatName(act.seat)}) -> 明杠 ${mjTileLabel(tile)} (刮风+2分)`, "ok");
          if (!fromRemote && ctx.mode === "online") safeSendAction(act, "move");
          drawForSeat(act.seat);
          return;
        }

        if (act.choice === "chi" && Array.isArray(act.combo) && act.combo.length === 2) {
          discards[fromSeat].pop();
          lastDiscardInfo = null;
          removeTiles(act.seat, act.combo[0], 1);
          removeTiles(act.seat, act.combo[1], 1);
          const seq = [act.combo[0], act.combo[1], tile].sort((a, b) => a - b);
          melds[act.seat].push({ type: "chi", tiles: seq });
          turn = act.seat;
          phase = "discard";
          lastDrawnTile = null;
          justGanged = false;
          playSfx("mjClaim");
          playMjVoice("mj_chi", act.seat, 1);
          showBanner("吃!", "chi", 1050);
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
      if (isSpectator || destroyed || phase === "gameover" || (ctx.mode === "online" && !isHost)) {
        clearPendingAi();
        return;
      }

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
          fn: () =>
            applyAction(
              { type: "dingque", seat: pendingAiSeat, suit: aiPickVoidSuit(hands[pendingAiSeat]) },
              ctx.mode !== "online"
            ),
          key,
          remainingMs: 360,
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
      const key = `${phase}:${turn}:${pendingClaim ? pendingClaim.waitingSeat : -1}:${wall.length}:${discards
        .map((d) => d.length)
        .join(",")}`;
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
            const gangs = findSelfAnGang(hands[actor], ruleKey, voidSuits[actor]);
            if (gangs.length > 0 && wall.length > 0 && Math.random() < 0.85) {
              applyAction({ type: "angang", seat: actor, tile: gangs[0] }, ctx.mode !== "online");
              return;
            }
            const discardTile = aiChooseDiscard(hands[actor], ruleKey, voidSuits[actor]);
            applyAction({ type: "discard", seat: actor, tile: discardTile }, ctx.mode !== "online");
          }
        },
        key,
        remainingMs: 780 + Math.floor(Math.random() * 420),
        startedAt: null,
      };
      if (!paused) startPendingAiTimer();
    }

    // ================= UI 渲染辅助 =================
    function renderTileBackHtml(extraClass = "") {
      const tileTheme = currentTileTheme();
      const url = mjBackAssetUrl(tileTheme);
      const isFailed = brokenAssetUrls.has(url);
      const isLoaded = loadedAssetUrls.has(url);
      const cls = `mj-tile-back-base ${extraClass}${isLoaded ? " has-svg" : ""}${isFailed ? " img-failed" : ""}`;
      const imgHtml = isFailed
        ? ""
        : `<img class="mj-tile-img" src="${url}" data-mj-src="${url}" alt="牌背" draggable="false" />`;
      return `<div class="${cls}" aria-hidden="true">${imgHtml}<span class="mj-back-pattern"></span></div>`;
    }

    function renderTileHtml(code, extraClass = "", dataAttr = "", badge = "", title = "") {
      const p = mjTileParts(code);
      const tileTheme = currentTileTheme();
      const url = mjTileAssetUrl(code, tileTheme);
      const isFailed = brokenAssetUrls.has(url);
      const isLoaded = loadedAssetUrls.has(url);
      const label = mjTileLabel(code);
      const safeTitle = title ? ` title="${escapeHtml(title)}"` : ` title="${escapeHtml(label)}"`;
      const cls = `mj-tile ${p.suitClass} ${extraClass}${isLoaded ? " has-svg" : ""}${isFailed ? " img-failed" : ""}`;
      const imgHtml = isFailed
        ? ""
        : `<img class="mj-tile-img" src="${url}" data-mj-src="${url}" alt="${escapeHtml(label)}" draggable="false" />`;
      return `<div class="${cls}" ${dataAttr}${safeTitle}>${badge}${imgHtml}<span class="mj-tile-fallback"><span class="mj-fb-top">${p.top}</span><small class="mj-fb-bot">${p.bottom}</small></span></div>`;
    }

    function renderOppBacksHtml(seat, extraClass = "") {
      const cnt = hands[seat].length;
      if (cnt <= 0) return "";
      const tiles = [];
      for (let i = 0; i < cnt; i++) {
        tiles.push(renderTileBackHtml(`mj-opp-back ${extraClass}`));
      }
      return `<div class="mj-opp-hand-row ${extraClass}" title="剩余手牌 ${cnt} 张">${tiles.join("")}</div>`;
    }

    function renderMeldsHtml(seat) {
      if (melds[seat].length === 0) return "";
      return melds[seat]
        .map((m) => {
          const isAnGang = m.type === "gang" && Boolean(m.concealed);
          const tagLabel = m.type === "chi" ? "吃" : m.type === "peng" ? "碰" : isAnGang ? "暗" : "杠";
          const inner = m.tiles
            .map((t, idx) => {
              if (isAnGang && (idx === 0 || idx === m.tiles.length - 1)) {
                return renderTileBackHtml("mj-tile mini is-concealed");
              }
              return renderTileHtml(t, "mini");
            })
            .join("");
          return `<div class="mj-meld-group${isAnGang ? " is-angang" : ""}" title="${tagLabel === "暗" ? "暗杠" : tagLabel}">${inner}<i class="mj-meld-tag">${tagLabel}</i></div>`;
        })
        .join("");
    }

    function renderDiscardsHtml(seat, riverClass = "") {
      if (discards[seat].length === 0) return `<span class="mj-empty-river">暂无弃牌</span>`;
      return discards[seat]
        .map((t, idx) => {
          const isLast = lastDiscardInfo && lastDiscardInfo.seat === seat && lastDiscardInfo.index === idx;
          const badge = isLast ? `<i class="mj-last-dot" aria-label="最新打出"></i>` : "";
          return renderTileHtml(t, `river${isLast ? " last-discard" : ""}`, "", badge);
        })
        .join("");
    }

    function seatBadgeHtml(seat) {
      const delta = scores[seat] - 100;
      const deltaStr = delta === 0 ? "" : ` (${delta > 0 ? `+${delta}` : delta})`;
      const parts = [`<span class="mj-score-tag">${scores[seat]}分${deltaStr}</span>`];
      if (rule.dingque && voidSuits[seat] !== null) {
        parts.push(`<span class="mj-void-tag">缺${MJ_SUIT_CN[voidSuits[seat]]}</span>`);
      }
      if (wonSeats[seat]) {
        parts.push(`<span class="mj-hu-tag">已胡·${wonSeats[seat].fan}番</span>`);
      }
      return parts.join(" ");
    }

    function restartWithRule(targetRuleKey) {
      if (isSpectator || paused || destroyed || (ctx.mode === "online" && !isHost)) return;
      const nextRule = MJ_RULES[targetRuleKey] ? targetRuleKey : ruleKey;
      safeStorageSet(MJ_RULE_STORAGE_KEY, nextRule);
      const nextDeal = generateMahjongDeal(nextRule);
      initFromDeal(nextDeal, false);
      startMjBgm(400);
      notifyEconomyMatchStart();
      render();
      scheduleAiIfNeeded();
      if (ctx.mode === "online") {
        safeSendAction({ initData: nextDeal }, "reset");
      }
    }

    function switchRuleMode(newRuleKey) {
      if (newRuleKey === ruleKey || !MJ_RULES[newRuleKey]) return;
      restartWithRule(newRuleKey);
    }

    function cycleTileThemePref() {
      if (paused || destroyed) return;
      const idx = MJ_TILE_THEME_MODES.indexOf(tileThemePref);
      tileThemePref = MJ_TILE_THEME_MODES[(idx + 1) % MJ_TILE_THEME_MODES.length];
      safeStorageSet(MJ_TILE_THEME_STORAGE_KEY, tileThemePref);
      syncThemeAttrs();
      render();
    }

    function toggleClickMode() {
      if (paused || destroyed) return;
      clickMode = clickMode === "double" ? "single" : "double";
      selectedHandIndex = null;
      safeStorageSet(MJ_CLICK_MODE_STORAGE_KEY, clickMode);
      render();
    }

    function renderScoreSummaryHtml() {
      const anyWinner = wonSeats.some((w) => Boolean(w));
      const rows = [0, 1, 2, 3]
        .map((s) => {
          const w = wonSeats[s];
          const delta = scores[s] - 100;
          const deltaCls = delta > 0 ? "is-pos" : delta < 0 ? "is-neg" : "is-zero";
          const deltaTxt = delta > 0 ? `+${delta}` : `${delta}`;
          let statusTxt = anyWinner ? (dianpaoCounts[s] > 0 ? `点炮 ${dianpaoCounts[s]} 次` : "未胡") : "流局";
          let tileHtml = `<span class="mj-sum-no-tile">—</span>`;
          if (w) {
            statusTxt = `${escapeHtml(w.name)} · <strong>${w.fan}番</strong>`;
            if (Number.isInteger(w.tile)) {
              tileHtml = renderTileHtml(w.tile, "mini sum-tile");
            }
          }
          const isMe = s === mySeat;
          return `
            <div class="mj-sum-row${w ? " is-winner" : ""}${isMe ? " is-me" : ""}">
              <span class="mj-sum-seat">${escapeHtml(seatName(s))}${isMe && ctx.mode !== "local" ? ` <em class="mj-me-pill">我</em>` : ""}</span>
              <span class="mj-sum-pattern">${statusTxt}</span>
              <span class="mj-sum-tile-col">${tileHtml}</span>
              <span class="mj-sum-delta ${deltaCls}">${deltaTxt} <small>(${scores[s]}分)</small></span>
            </div>
          `;
        })
        .join("");

      const canReplay = !isSpectator && (ctx.mode !== "online" || isHost);
      return `
        <div class="mj-summary-card">
          <div class="mj-sum-head">
            <span class="mj-sum-title">${escapeHtml(gameSummary || "本局结束")}</span>
            ${canReplay ? `<button type="button" class="mj-replay-btn" id="mj-btn-replay">再来一局</button>` : `<span class="mj-sum-wait">等待房主重开...</span>`}
          </div>
          <div class="mj-sum-list">${rows}</div>
        </div>
      `;
    }

    function hydrateCachedImages() {
      const imgs = contentEl.querySelectorAll("img.mj-tile-img");
      imgs.forEach((img) => {
        const src = img.dataset.mjSrc;
        if (!src) return;
        if (img.complete) {
          if (img.naturalWidth > 0) {
            loadedAssetUrls.add(src);
            const tile = img.closest(".mj-tile, .mj-opp-back");
            if (tile) {
              tile.classList.add("has-svg");
              tile.classList.remove("img-failed");
            }
          } else {
            brokenAssetUrls.add(src);
            const tile = img.closest(".mj-tile, .mj-opp-back");
            if (tile) {
              tile.classList.add("img-failed");
              tile.classList.remove("has-svg");
            }
            img.remove();
          }
        }
      });
    }

    function render() {
      syncThemeAttrs();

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

      const myHand = hands[viewSeat];
      if (selectedHandIndex !== null && (selectedHandIndex < 0 || selectedHandIndex >= myHand.length)) {
        selectedHandIndex = null;
      }

      const canDingqueNow = !isSpectator && phase === "dingque" && voidSuits[viewSeat] === null && !isAiSeat(viewSeat);
      const canDiscardNow =
        !isSpectator && phase === "discard" && !wonSeats[viewSeat] && (ctx.mode === "local" || turn === mySeat);
      if (!canDiscardNow) selectedHandIndex = null;

      const canClaimNow =
        !isSpectator && phase === "claim" && pendingClaim && (ctx.mode === "local" || pendingClaim.waitingSeat === mySeat);
      const canZimo =
        canDiscardNow && Boolean(evaluateWin(myHand, melds[viewSeat], ruleKey, voidSuits[viewSeat]));
      const anGangs = canDiscardNow && wall.length > 0 ? findSelfAnGang(myHand, ruleKey, voidSuits[viewSeat]) : [];

      // 听牌提示计算
      const helperAllowed = hasHelperAccess();
      let tingBannerHtml = "";
      let discardTingMap = new Map();
      const remainFn = (tile) => visibleRemainForSeat(tile, viewSeat);
      if (phase !== "dingque" && phase !== "gameover" && !wonSeats[viewSeat]) {
        const formatWaits = (waits) =>
          waits
            .map((w) => (helperAllowed ? `${mjTileLabel(w.tile)}(剩${w.remain})` : mjTileLabel(w.tile)))
            .join("、");
        const unlockBtnHtml = helperAllowed
          ? ""
          : `<button type="button" class="mj-ting-unlock-btn" id="mj-btn-unlock-helper" title="解锁听牌余张数量提示">解锁余张 🔒</button>`;
        if (canDiscardNow && myHand.length % 3 === 2) {
          discardTingMap = getDiscardTingMap(myHand, melds[viewSeat], ruleKey, voidSuits[viewSeat], remainFn);
          if (discardTingMap.size > 0) {
            const items = [];
            for (const [discTile, waits] of discardTingMap.entries()) {
              items.push(`打 <strong>${mjTileLabel(discTile)}</strong> → 听 ${formatWaits(waits)}`);
            }
            tingBannerHtml = `<div class="mj-ting-bar"><span>听牌提示：${items.slice(0, 3).join(" &nbsp;|&nbsp; ")}</span>${unlockBtnHtml}</div>`;
          }
        } else if (myHand.length % 3 === 1) {
          const waits = getTingWaits(myHand, melds[viewSeat], ruleKey, voidSuits[viewSeat], remainFn);
          if (waits.length > 0) {
            tingBannerHtml = `<div class="mj-ting-bar ting-ready"><span>已听牌：听 <strong>${formatWaits(waits)}</strong></span>${unlockBtnHtml}</div>`;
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

      // 顶部精简控制栏：规则切换 + 牌面主题切换 + 出牌点击模式
      const effTileTheme = currentTileTheme();
      const ruleBarHtml = `
        <div class="mj-rule-bar">
          <div class="mj-rule-group">
            <span class="mj-rule-label">规则</span>
            ${Object.entries(MJ_RULES)
              .map(
                ([k, r]) =>
                  `<button type="button" class="mj-rule-btn${k === ruleKey ? " active" : ""}" data-rule="${k}" title="${r.desc}">${r.name}</button>`
              )
              .join("")}
          </div>
          <div class="mj-pref-group">
            ${!helperAllowed && !tingBannerHtml ? `<button type="button" class="mj-pref-btn mj-pref-unlock-btn" id="mj-btn-unlock-helper" title="解锁听牌余张数量提示">解锁余张 🔒</button>` : ""}
            <button type="button" class="mj-pref-btn" id="mj-btn-tile-theme" title="点击切换牌面底色：跟随皮肤 / 白底象牙 / 暗底玄墨">牌面：${MJ_TILE_THEME_LABELS[tileThemePref]}${tileThemePref === "auto" ? `(${effTileTheme === "light" ? "白" : "暗"})` : ""}</button>
            <button type="button" class="mj-pref-btn${clickMode === "double" ? " is-active" : ""}" id="mj-btn-click-mode" title="切换出牌操作方式：单击出牌 / 选中后再次点击打出">${MJ_CLICK_MODE_LABELS[clickMode]}</button>
          </div>
        </div>
      `;

      // 中央操作条
      let actionHtml = `<span class="mj-wait-hint">${
        phase === "gameover"
          ? "点「再来一局」或右上角重开"
          : wonSeats[viewSeat]
          ? "你已胡牌！观战血战到底..."
          : canDiscardNow
          ? clickMode === "double" && selectedHandIndex !== null
            ? `已选中 ${mjTileLabel(myHand[selectedHandIndex])}，再点一次打出`
            : clickMode === "double"
            ? "点击选中手牌，再次点击打出"
            : "点击下方任意一张手牌打出"
          : `等待 ${escapeHtml(seatName(phase === "claim" ? pendingClaim.waitingSeat : turn))}...`
      }</span>`;

      if (canDingqueNow) {
        actionHtml = `
          <span class="mj-prompt-label">请选择本局定缺：</span>
          <div class="mj-btn-row">
            <button type="button" class="ide-btn ide-btn-primary mj-dq-btn" data-suit="0">缺 万</button>
            <button type="button" class="ide-btn ide-btn-primary mj-dq-btn" data-suit="1">缺 筒</button>
            <button type="button" class="ide-btn ide-btn-primary mj-dq-btn" data-suit="2">缺 条</button>
          </div>
        `;
      } else if (canClaimNow) {
        const opts = pendingClaim.opts;
        const chiBtns = (pendingClaim.chiCombos || [])
          .map((combo, i) => {
            const seq = [...combo, pendingClaim.tile].sort((a, b) => a - b);
            return `<button type="button" class="ide-btn ide-btn-primary mj-chi-btn" data-cidx="${i}">吃 ${seq.map(mjTileLabel).join("")}</button>`;
          })
          .join("");
        actionHtml = `
          <span class="mj-prompt-label">响应 ${mjTileLabel(pendingClaim.tile)}：</span>
          <div class="mj-btn-row">
            ${opts.includes("hu") ? `<button type="button" class="ide-btn ide-btn-primary mj-hu-btn" id="mj-btn-hu">胡牌!</button>` : ""}
            ${opts.includes("gang") ? `<button type="button" class="ide-btn ide-btn-primary" id="mj-btn-gang">明杠</button>` : ""}
            ${opts.includes("peng") ? `<button type="button" class="ide-btn ide-btn-primary" id="mj-btn-peng">碰</button>` : ""}
            ${chiBtns}
            <button type="button" class="ide-btn" id="mj-btn-pass">过</button>
          </div>
        `;
      } else if (canZimo || anGangs.length > 0) {
        actionHtml = `
          <div class="mj-btn-row">
            ${canZimo ? `<button type="button" class="ide-btn ide-btn-primary mj-hu-btn" id="mj-btn-zimo">自摸胡牌!</button>` : ""}
            ${anGangs.map((t) => `<button type="button" class="ide-btn ide-btn-primary mj-angang-btn" data-tile="${t}">暗杠 ${mjTileLabel(t)}</button>`).join("")}
          </div>
          <span class="mj-wait-hint">或直接出牌</span>
        `;
      }

      const handHtml = myHand
        .map((code, idx) => {
          const isLastDrawn = canDiscardNow && lastDrawnTile !== null && idx === myHand.length - 1;
          const isVoid =
            rule.dingque && voidSuits[viewSeat] !== null && code < 27 && Math.floor(code / 9) === voidSuits[viewSeat];
          const canTingAfter = discardTingMap.has(code);
          const isSelected = clickMode === "double" && selectedHandIndex === idx;
          const cls = `hand-tile${canDiscardNow ? " playable" : ""}${isLastDrawn ? " drawn-gap" : ""}${isVoid ? " void-tile" : ""}${canTingAfter ? " ting-tile" : ""}${isSelected ? " is-selected" : ""}`;
          const badge = canTingAfter
            ? `<i class="mj-ting-dot">听</i>`
            : isVoid
            ? `<i class="mj-void-dot">缺</i>`
            : "";
          const tip = isSelected
            ? `再次点击打出 ${mjTileLabel(code)}`
            : canTingAfter
            ? `${mjTileLabel(code)}（打出可听牌）`
            : mjTileLabel(code);
          return renderTileHtml(code, cls, `data-tile="${code}" data-hidx="${idx}"`, badge, tip);
        })
        .join("");

      const centerContent =
        phase === "gameover"
          ? renderScoreSummaryHtml()
          : `
            <div class="mj-center-hub">
              <div class="mj-compass-meta">
                <span class="mj-wall-count">余牌 <strong>${wall.length}</strong></span>
                <span class="mj-turn-pill">${escapeHtml(MJ_WIND_SEAT_CN[turn])}风圈</span>
              </div>
              <div class="mj-actions-bar">${actionHtml}</div>
            </div>
          `;

      contentEl.innerHTML = `
        ${ruleBarHtml}
        ${tingBannerHtml}

        <div class="mj-top-seat">
          <div class="mj-seat-box is-top${turn === topSeat && phase === "discard" ? " active-turn" : ""}">
            <div class="mj-seat-head"><span>对家 · ${escapeHtml(seatName(topSeat))} (${hands[topSeat].length}张)</span><span>${seatBadgeHtml(topSeat)}</span></div>
            <div class="mj-opp-top-strip">
              ${renderOppBacksHtml(topSeat, "is-top")}
              <div class="mj-melds-row">${renderMeldsHtml(topSeat)}</div>
            </div>
            <div class="mj-river river-top">${renderDiscardsHtml(topSeat, "river-top")}</div>
          </div>
        </div>

        <div class="mj-mid-row${phase === "gameover" ? " is-gameover" : ""}">
          <div class="mj-seat-box is-side${turn === leftSeat && phase === "discard" ? " active-turn" : ""}">
            <div class="mj-seat-head"><span>上家 · ${escapeHtml(seatName(leftSeat))} (${hands[leftSeat].length}张)</span><span>${seatBadgeHtml(leftSeat)}</span></div>
            <div class="mj-opp-side-strip">
              ${renderOppBacksHtml(leftSeat, "is-side")}
              <div class="mj-melds-row">${renderMeldsHtml(leftSeat)}</div>
            </div>
            <div class="mj-river river-side">${renderDiscardsHtml(leftSeat, "river-side")}</div>
          </div>

          ${centerContent}

          <div class="mj-seat-box is-side${turn === rightSeat && phase === "discard" ? " active-turn" : ""}">
            <div class="mj-seat-head"><span>下家 · ${escapeHtml(seatName(rightSeat))} (${hands[rightSeat].length}张)</span><span>${seatBadgeHtml(rightSeat)}</span></div>
            <div class="mj-opp-side-strip">
              ${renderOppBacksHtml(rightSeat, "is-side")}
              <div class="mj-melds-row">${renderMeldsHtml(rightSeat)}</div>
            </div>
            <div class="mj-river river-side">${renderDiscardsHtml(rightSeat, "river-side")}</div>
          </div>
        </div>

        <div class="mj-self-zone mj-seat-box${turn === viewSeat && phase === "discard" ? " active-turn" : ""}">
          <div class="mj-seat-head">
            <span>当前视角 · ${escapeHtml(seatName(viewSeat))} (${myHand.length}张)</span>
            <span>${seatBadgeHtml(viewSeat)}</span>
          </div>
          <div class="mj-river self-river">${renderDiscardsHtml(viewSeat, "self-river")}</div>
          <div class="mj-self-hand-wrap">
            <div class="mj-melds-row">${renderMeldsHtml(viewSeat)}</div>
            <div class="mj-hand-row" id="mj-hand-row">${handHtml}</div>
          </div>
        </div>
      `;

      hydrateCachedImages();

      // 绑定规则切换
      contentEl.querySelectorAll(".mj-rule-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (paused || destroyed) return;
          switchRuleMode(btn.dataset.rule);
        });
      });

      // 绑定牌面皮肤、余张解锁 & 出牌模式切换
      const btnUnlockHelper = contentEl.querySelector("#mj-btn-unlock-helper");
      const btnTileTheme = contentEl.querySelector("#mj-btn-tile-theme");
      const btnClickMode = contentEl.querySelector("#mj-btn-click-mode");
      if (btnUnlockHelper) {
        btnUnlockHelper.addEventListener("click", () => {
          if (paused || destroyed) return;
          if (ctx.economy && typeof ctx.economy.requestUnlock === "function") {
            const res = ctx.economy.requestUnlock("mahjong_helper");
            if (res && typeof res.then === "function") {
              res.then((unlocked) => {
                if (unlocked && !destroyed) render();
              }).catch(() => {});
            }
          }
        });
      }
      if (btnTileTheme) btnTileTheme.addEventListener("click", cycleTileThemePref);
      if (btnClickMode) btnClickMode.addEventListener("click", toggleClickMode);

      // 绑定再来一局
      const btnReplay = contentEl.querySelector("#mj-btn-replay");
      if (btnReplay) {
        btnReplay.addEventListener("click", () => {
          if (paused || destroyed) return;
          restartWithRule(ruleKey);
        });
      }

      // 绑定定缺按钮
      contentEl.querySelectorAll(".mj-dq-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (paused || destroyed) return;
          applyAction({ type: "dingque", seat: viewSeat, suit: Number(btn.dataset.suit) }, false);
        });
      });

      // 绑定出牌（支持单击直接打出 / 选中后再次点击打出）
      contentEl.querySelectorAll("#mj-hand-row .hand-tile").forEach((node) => {
        node.addEventListener("click", () => {
          if (paused || destroyed || !canDiscardNow) return;
          const idx = Number(node.dataset.hidx);
          const tile = Number(node.dataset.tile);
          if (clickMode === "double") {
            if (selectedHandIndex === idx) {
              selectedHandIndex = null;
              applyAction({ type: "discard", seat: viewSeat, tile }, false);
            } else {
              selectedHandIndex = idx;
              render();
            }
            return;
          }
          applyAction({ type: "discard", seat: viewSeat, tile }, false);
        });
      });

      const btnHu = contentEl.querySelector("#mj-btn-hu");
      const btnGang = contentEl.querySelector("#mj-btn-gang");
      const btnPeng = contentEl.querySelector("#mj-btn-peng");
      const btnPass = contentEl.querySelector("#mj-btn-pass");
      const btnZimo = contentEl.querySelector("#mj-btn-zimo");

      if (btnHu) btnHu.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "hu" }, false));
      if (btnGang) btnGang.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "gang" }, false));
      if (btnPeng) btnPeng.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "peng" }, false));
      if (btnPass) btnPass.addEventListener("click", () => applyAction({ type: "claim", seat: viewSeat, choice: "pass" }, false));
      if (btnZimo) btnZimo.addEventListener("click", () => applyAction({ type: "zimo", seat: viewSeat }, false));

      contentEl.querySelectorAll(".mj-chi-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (paused || destroyed) return;
          const combo = pendingClaim?.chiCombos?.[Number(btn.dataset.cidx)];
          if (combo) applyAction({ type: "claim", seat: viewSeat, choice: "chi", combo }, false);
        });
      });

      contentEl.querySelectorAll(".mj-angang-btn").forEach((b) => {
        b.addEventListener("click", () => {
          if (paused || destroyed) return;
          applyAction({ type: "angang", seat: viewSeat, tile: Number(b.dataset.tile) }, false);
        });
      });
    }

    notifyEconomyMatchStart();
    render();
    scheduleAiIfNeeded();

    return {
      undo() {
        if (paused || destroyed) return;
        ctx.log("麻将含摸牌随机信息，不支持悔棋。", "warn");
      },
      onEconomyChange() {
        if (destroyed) return;
        render();
      },
      onRemoteAction(payload, actionType) {
        if (destroyed || !payload) return;
        // 暂停状态下仍应用远端重开与出牌状态，仅延后 AI 定时行动
        if (actionType === "reset") {
          const nextDeal = payload.initData || payload;
          if (nextDeal && Array.isArray(nextDeal.wall) && nextDeal.wall.length >= 53) {
            initFromDeal(nextDeal, false);
            startMjBgm(400);
            notifyEconomyMatchStart();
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
      onThemeChange(theme) {
        if (destroyed) return;
        const next = normalizeHostTheme(theme);
        if (next === hostTheme) return;
        hostTheme = next;
        syncThemeAttrs();
        render();
      },
      setPaused(nextPaused) {
        const next = Boolean(nextPaused);
        if (destroyed || next === paused) return;
        paused = next;
        if (paused) {
          pausePendingAi();
          clearBanner();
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
        clearBanner();
        tableEl.removeEventListener("load", onImgLoad, true);
        tableEl.removeEventListener("error", onImgError, true);
      },
    };
  };
})(typeof window !== "undefined" ? window : globalThis);
