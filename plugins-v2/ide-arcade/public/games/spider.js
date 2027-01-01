window.Games = window.Games || {};

// 经典蜘蛛纸牌（10列 104张牌 · 支持单花色/双花色/四花色 · 悔棋 · 提示 · K->A自动收牌）
window.Games.createSpider = function (ctx) {
  const MODE_KEY = "ide_spider_mode_v1";
  const MODES = {
    1: { name: "单花色 ♠ (休闲)", suits: ["♠", "♠", "♠", "♠", "♠", "♠", "♠", "♠"] },
    2: { name: "双花色 ♠♥ (进阶)", suits: ["♠", "♠", "♠", "♠", "♥", "♥", "♥", "♥"] },
    4: { name: "四花色 ♠♥♣♦ (大师)", suits: ["♠", "♠", "♥", "♥", "♣", "♣", "♦", "♦"] },
  };
  const RANK_LABELS = ["", "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

  let suitMode = Number(localStorage.getItem(MODE_KEY) || 1);
  if (!MODES[suitMode]) suitMode = 1;

  let columns = []; // 10 列，每张牌 { suit, rank: 1..13, faceUp }
  let stock = [];   // 50 张待发牌（每次发 10 张）
  let completed = 0; // 已收牌组数（8 组通关）
  let moves = 0;
  let resultReported = false;
  let selected = null; // { col, idx }
  let hintMove = null; // { fromCol, idx, toCol }
  let undoStack = [];
  let paused = false;
  let destroyed = false;

  const wrap = document.createElement("div");
  wrap.className = "sp-wrap";
  ctx.container.appendChild(wrap);

  function cloneState() {
    return {
      columns: columns.map((col) => col.map((c) => ({ ...c }))),
      stock: stock.map((c) => ({ ...c })),
      completed,
      moves,
    };
  }

  function initGame(newMode = null) {
    if (newMode && MODES[newMode]) {
      suitMode = newMode;
      localStorage.setItem(MODE_KEY, String(suitMode));
    }
    const deck = [];
    for (const suit of MODES[suitMode].suits) {
      for (let rank = 1; rank <= 13; rank++) {
        deck.push({ suit, rank, faceUp: false });
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }

    columns = Array.from({ length: 10 }, () => []);
    for (let c = 0; c < 10; c++) {
      const count = c < 4 ? 6 : 5;
      for (let k = 0; k < count; k++) {
        const card = deck.pop();
        card.faceUp = k === count - 1;
        columns[c].push(card);
      }
    }
    stock = deck; // 剩余 50 张
    completed = 0;
    moves = 0;
    resultReported = false;
    selected = null;
    hintMove = null;
    undoStack = [];
    render();
  }

  // 检查从 col[idx] 到列尾是否构成同花色连续递减序列
  function isMovableSequence(colIdx, startIdx) {
    const col = columns[colIdx];
    if (startIdx < 0 || startIdx >= col.length || !col[startIdx].faceUp) return false;
    for (let i = startIdx; i < col.length - 1; i++) {
      if (col[i].suit !== col[i + 1].suit || col[i].rank !== col[i + 1].rank + 1) {
        return false;
      }
    }
    return true;
  }

  function canDropOn(movingTopCard, targetColIdx) {
    const targetCol = columns[targetColIdx];
    if (targetCol.length === 0) return true;
    const destTop = targetCol[targetCol.length - 1];
    return destTop.faceUp && destTop.rank === movingTopCard.rank + 1;
  }

  function checkCompleteRun(colIdx) {
    const col = columns[colIdx];
    if (col.length < 13) return;
    const start = col.length - 13;
    const suit = col[start].suit;
    for (let i = 0; i < 13; i++) {
      const c = col[start + i];
      if (!c.faceUp || c.suit !== suit || c.rank !== 13 - i) return;
    }
    col.splice(start, 13);
    completed += 1;
    if (col.length > 0 && !col[col.length - 1].faceUp) {
      col[col.length - 1].faceUp = true;
    }
    ctx.log(`spider.collect -> 完成 1 组 ${suit} K→A！(${completed}/8)`, "ok");
    if (completed >= 8 && !resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      const score = completed * 100 + Math.max(0, 500 - moves);
      ctx.reportResult("win", Math.max(0, Math.round(score || 0)));
    }
  }

  function moveSequence(fromCol, startIdx, toCol) {
    if (paused || destroyed) return false;
    if (fromCol === toCol) return false;
    if (!isMovableSequence(fromCol, startIdx)) return false;
    const moving = columns[fromCol].slice(startIdx);
    if (!canDropOn(moving[0], toCol)) return false;

    undoStack.push(cloneState());
    if (undoStack.length > 50) undoStack.shift();

    columns[fromCol].splice(startIdx);
    columns[toCol].push(...moving);
    if (columns[fromCol].length > 0 && !columns[fromCol][columns[fromCol].length - 1].faceUp) {
      columns[fromCol][columns[fromCol].length - 1].faceUp = true;
    }
    moves += 1;
    selected = null;
    hintMove = null;
    checkCompleteRun(toCol);
    render();
    return true;
  }

  function dealFromStock() {
    if (paused || destroyed) return;
    if (stock.length < 10) {
      ctx.log("spider.deal -> 牌堆已发完。", "warn");
      return;
    }
    if (columns.some((c) => c.length === 0)) {
      ctx.log("spider.deal -> 有空列时不能发牌，请先将任意牌移入空列。", "warn");
      return;
    }
    undoStack.push(cloneState());
    for (let c = 0; c < 10; c++) {
      const card = stock.pop();
      card.faceUp = true;
      columns[c].push(card);
      checkCompleteRun(c);
    }
    selected = null;
    hintMove = null;
    moves += 1;
    ctx.log(`spider.deal -> 发出 10 张新牌（剩余 ${Math.floor(stock.length / 10)} 轮）`, "info");
    render();
  }

  function findHint() {
    // 优先找同花色拼接，其次任意非空列拼接，最后移到空列
    let fallback = null;
    for (let fc = 0; fc < 10; fc++) {
      const col = columns[fc];
      // 找当前列最顶部的可移动同花色顺子起点
      let startIdx = col.length - 1;
      if (startIdx < 0) continue;
      while (startIdx > 0 && isMovableSequence(fc, startIdx - 1)) startIdx--;
      const topCard = col[startIdx];

      for (let tc = 0; tc < 10; tc++) {
        if (tc === fc) continue;
        if (!canDropOn(topCard, tc)) continue;
        const destCol = columns[tc];
        if (destCol.length > 0) {
          const destTop = destCol[destCol.length - 1];
          // 避免把已经接好同花色的牌无意义平挪
          if (startIdx > 0 && col[startIdx - 1].faceUp && col[startIdx - 1].suit === topCard.suit && col[startIdx - 1].rank === topCard.rank + 1) {
            continue;
          }
          if (destTop.suit === topCard.suit) return { fromCol: fc, idx: startIdx, toCol: tc };
          if (!fallback) fallback = { fromCol: fc, idx: startIdx, toCol: tc };
        } else if (!fallback && startIdx > 0) {
          fallback = { fromCol: fc, idx: startIdx, toCol: tc };
        }
      }
    }
    return fallback;
  }

  function handleCardClick(colIdx, cardIdx) {
    if (paused || destroyed) return;
    hintMove = null;
    if (selected) {
      if (selected.col === colIdx && selected.idx === cardIdx) {
        selected = null;
        render();
        return;
      }
      if (moveSequence(selected.col, selected.idx, colIdx)) return;
    }

    if (isMovableSequence(colIdx, cardIdx)) {
      selected = { col: colIdx, idx: cardIdx };
      render();
    } else {
      selected = null;
      render();
    }
  }

  function render() {
    const dealsLeft = Math.floor(stock.length / 10);
    ctx.setStatus(
      completed >= 8
        ? `🎉 蜘蛛纸牌通关！共 ${moves} 步`
        : `蜘蛛纸牌 (${MODES[suitMode].name}) · 已收 ${completed}/8 组 · 步数 ${moves} · 余发牌 ${dealsLeft} 轮`
    );

    const modeBtns = Object.entries(MODES)
      .map(
        ([k, m]) =>
          `<button type="button" class="mj-rule-btn${Number(k) === suitMode ? " active" : ""}" data-smode="${k}">${m.name}</button>`
      )
      .join("");

    wrap.innerHTML = `
      <div class="mj-rule-bar">
        <span class="mj-rule-label">花色：</span>
        ${modeBtns}
        <button type="button" class="ide-btn ide-btn-primary" id="sp-deal-btn" ${dealsLeft === 0 ? "disabled" : ""}>🃏 发牌 (${dealsLeft})</button>
        <span class="ms-meta-pill">已收: <strong>${completed}/8</strong></span>
      </div>
      <div class="sp-board" id="sp-board"></div>
    `;

    wrap.querySelectorAll(".mj-rule-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (paused || destroyed) return;
        initGame(Number(btn.dataset.smode));
      });
    });
    document.getElementById("sp-deal-btn").addEventListener("click", dealFromStock);

    const boardEl = document.getElementById("sp-board");
    for (let c = 0; c < 10; c++) {
      const col = columns[c];
      const colDiv = document.createElement("div");
      colDiv.className = "sp-col";
      if (hintMove && hintMove.toCol === c) colDiv.classList.add("sp-col-hint");

      if (col.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sp-empty-slot";
        empty.textContent = "空";
        empty.addEventListener("click", () => {
          if (paused || destroyed) return;
          if (selected) moveSequence(selected.col, selected.idx, c);
        });
        colDiv.appendChild(empty);
      } else {
        let curTop = 0;
        col.forEach((card, idx) => {
          const cardEl = document.createElement("div");
          const isRed = card.suit === "♥" || card.suit === "♦";
          const isSel = selected && selected.col === c && idx >= selected.idx;
          const isHintSrc = hintMove && hintMove.fromCol === c && idx === hintMove.idx;
          cardEl.className = `sp-card${card.faceUp ? "" : " back"}${card.faceUp && isRed ? " red" : ""}${isSel ? " selected" : ""}${isHintSrc ? " hinted" : ""}`;
          cardEl.style.top = `${curTop}px`;
          curTop += card.faceUp ? 23 : 9;

          if (card.faceUp) {
            cardEl.innerHTML = `<span>${RANK_LABELS[card.rank]}</span><span>${card.suit}</span>`;
            cardEl.addEventListener("click", (e) => {
              e.stopPropagation();
              handleCardClick(c, idx);
            });
          }
          colDiv.appendChild(cardEl);
        });
        colDiv.style.minHeight = `${Math.max(220, curTop + 68)}px`;
      }
      boardEl.appendChild(colDiv);
    }
  }

  ctx.setExtraButton("💡 提示一步", () => {
    if (paused || destroyed) return;
    hintMove = findHint();
    if (!hintMove) {
      ctx.log("spider.hint -> 当前暂无推荐移动，可点击「🃏 发牌」。", "warn");
    }
    render();
  });

  // 本局为纯点击单机纸牌（无定时器/拖拽/键盘监听），暂停时统一拦截交互
  initGame();

  return {
    undo() {
      if (paused || destroyed || undoStack.length === 0) return;
      const snap = undoStack.pop();
      columns = snap.columns;
      stock = snap.stock;
      completed = snap.completed;
      moves = snap.moves;
      selected = null;
      hintMove = null;
      render();
      ctx.log("spider.undo() executed.", "warn");
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
    },
    destroy() {
      destroyed = true;
    },
  };
};
