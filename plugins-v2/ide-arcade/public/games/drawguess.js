window.Games = window.Games || {};

// 联机/本地双人词库
const DG_WORDS = [
  { word: "西瓜", cat: "水果" }, { word: "大象", cat: "动物" }, { word: "熊猫", cat: "动物" },
  { word: "火箭", cat: "交通" }, { word: "雨伞", cat: "日常" }, { word: "咖啡", cat: "饮品" },
  { word: "奶茶", cat: "饮品" }, { word: "汉堡", cat: "食物" }, { word: "火锅", cat: "食物" },
  { word: "吉他", cat: "乐器" }, { word: "自行车", cat: "交通" }, { word: "键盘", cat: "职场" },
  { word: "加班", cat: "职场" }, { word: "摸鱼", cat: "职场" }, { word: "老板", cat: "职场" },
  { word: "太阳", cat: "自然" }, { word: "彩虹", cat: "自然" }, { word: "雪人", cat: "自然" },
  { word: "眼镜", cat: "日常" }, { word: "时钟", cat: "日常" }, { word: "房子", cat: "建筑" },
  { word: "帆船", cat: "交通" }, { word: "飞机", cat: "交通" }, { word: "蛋糕", cat: "食物" },
  { word: "冰淇淋", cat: "食物" }, { word: "仙人掌", cat: "植物" }, { word: "向日葵", cat: "植物" },
  { word: "篮球", cat: "运动" }, { word: "足球", cat: "运动" }, { word: "耳机", cat: "数码" },
  { word: "手机", cat: "数码" }, { word: "电脑", cat: "数码" }, { word: "小猫", cat: "动物" },
  { word: "企鹅", cat: "动物" }, { word: "章鱼", cat: "动物" }, { word: "长颈鹿", cat: "动物" },
];

// AI 灵魂画手矢量步骤库（每项为一系列笔画步骤，AI 一笔一划实时画出来让你猜！）
const AI_SKETCHES = [
  {
    word: "太阳", aliases: ["太阳", "阳光", "日出"], cat: "自然",
    steps: [
      { kind: "circle", x: 270, y: 190, r: 58, color: "#f59e0b", w: 5 },
      { kind: "line", x0: 270, y0: 112, x1: 270, y1: 72, color: "#f59e0b", w: 5 },
      { kind: "line", x0: 270, y0: 268, x1: 270, y1: 308, color: "#f59e0b", w: 5 },
      { kind: "line", x0: 192, y0: 190, x1: 152, y1: 190, color: "#f59e0b", w: 5 },
      { kind: "line", x0: 348, y0: 190, x1: 388, y1: 190, color: "#f59e0b", w: 5 },
      { kind: "line", x0: 215, y0: 135, x1: 185, y1: 105, color: "#f97316", w: 4 },
      { kind: "line", x0: 325, y0: 135, x1: 355, y1: 105, color: "#f97316", w: 4 },
      { kind: "line", x0: 215, y0: 245, x1: 185, y1: 275, color: "#f97316", w: 4 },
      { kind: "line", x0: 325, y0: 245, x1: 355, y1: 275, color: "#f97316", w: 4 },
    ],
  },
  {
    word: "房子", aliases: ["房子", "屋子", "家", "小屋"], cat: "建筑",
    steps: [
      { kind: "rect", x: 185, y: 185, w: 170, h: 135, color: "#334155", lw: 4 },
      { kind: "poly", pts: [[165, 185], [270, 95], [375, 185]], color: "#dc2626", lw: 5 },
      { kind: "rect", x: 245, y: 245, w: 48, h: 75, color: "#92400e", lw: 4 },
      { kind: "rect", x: 202, y: 208, w: 34, h: 34, color: "#0ea5e9", lw: 3 },
      { kind: "rect", x: 304, y: 208, w: 34, h: 34, color: "#0ea5e9", lw: 3 },
      { kind: "rect", x: 315, y: 112, w: 22, h: 42, color: "#64748b", lw: 3 },
    ],
  },
  {
    word: "雨伞", aliases: ["雨伞", "伞"], cat: "日常",
    steps: [
      { kind: "arc", x: 270, y: 185, r: 105, a0: Math.PI, a1: 0, color: "#2563eb", w: 5 },
      { kind: "line", x0: 165, y0: 185, x1: 375, y1: 185, color: "#2563eb", w: 4 },
      { kind: "line", x0: 270, y0: 80, x1: 270, y1: 285, color: "#334155", w: 5 },
      { kind: "arc", x: 254, y: 285, r: 16, a0: 0, a1: Math.PI, color: "#334155", w: 5 },
      { kind: "line", x0: 220, y0: 105, x1: 235, y1: 185, color: "#60a5fa", w: 3 },
      { kind: "line", x0: 320, y0: 105, x1: 305, y1: 185, color: "#60a5fa", w: 3 },
    ],
  },
  {
    word: "雪人", aliases: ["雪人"], cat: "自然",
    steps: [
      { kind: "circle", x: 270, y: 255, r: 62, color: "#0ea5e9", w: 4 },
      { kind: "circle", x: 270, y: 155, r: 42, color: "#0ea5e9", w: 4 },
      { kind: "circle", x: 256, y: 145, r: 4, color: "#111827", w: 4 },
      { kind: "circle", x: 284, y: 145, r: 4, color: "#111827", w: 4 },
      { kind: "poly", pts: [[270, 155], [308, 162], [270, 168]], color: "#f97316", lw: 4 },
      { kind: "line", x0: 235, y0: 118, x1: 305, y1: 118, color: "#dc2626", w: 5 },
      { kind: "rect", x: 248, y: 80, w: 44, h: 38, color: "#1e293b", lw: 4 },
      { kind: "line", x0: 208, y0: 230, x1: 155, y1: 195, color: "#78350f", w: 4 },
      { kind: "line", x0: 332, y0: 230, x1: 385, y1: 195, color: "#78350f", w: 4 },
    ],
  },
  {
    word: "火箭", aliases: ["火箭", "飞船"], cat: "交通",
    steps: [
      { kind: "poly", pts: [[235, 250], [235, 140], [270, 75], [305, 140], [305, 250], [235, 250]], color: "#334155", lw: 4 },
      { kind: "circle", x: 270, y: 165, r: 18, color: "#0ea5e9", w: 4 },
      { kind: "poly", pts: [[235, 210], [198, 260], [235, 250]], color: "#ef4444", lw: 4 },
      { kind: "poly", pts: [[305, 210], [342, 260], [305, 250]], color: "#ef4444", lw: 4 },
      { kind: "poly", pts: [[248, 255], [270, 315], [292, 255]], color: "#f97316", lw: 5 },
    ],
  },
  {
    word: "小鱼", aliases: ["小鱼", "鱼", "金鱼", "摸鱼"], cat: "动物",
    steps: [
      { kind: "arc", x: 255, y: 225, r: 95, a0: -Math.PI * 0.78, a1: -Math.PI * 0.22, color: "#0284c7", w: 5 },
      { kind: "arc", x: 255, y: 155, r: 95, a0: Math.PI * 0.22, a1: Math.PI * 0.78, color: "#0284c7", w: 5 },
      { kind: "poly", pts: [[326, 190], [385, 145], [385, 235], [326, 190]], color: "#0ea5e9", lw: 4 },
      { kind: "circle", x: 215, y: 182, r: 6, color: "#111827", w: 4 },
      { kind: "circle", x: 150, y: 155, r: 8, color: "#38bdf8", w: 3 },
      { kind: "circle", x: 135, y: 125, r: 11, color: "#38bdf8", w: 3 },
    ],
  },
  {
    word: "眼镜", aliases: ["眼镜", "墨镜"], cat: "日常",
    steps: [
      { kind: "circle", x: 195, y: 195, r: 52, color: "#1e293b", w: 5 },
      { kind: "circle", x: 345, y: 195, r: 52, color: "#1e293b", w: 5 },
      { kind: "line", x0: 247, y0: 190, x1: 293, y1: 190, color: "#1e293b", w: 5 },
      { kind: "line", x0: 143, y0: 185, x1: 105, y1: 155, color: "#475569", w: 4 },
      { kind: "line", x0: 397, y0: 185, x1: 435, y1: 155, color: "#475569", w: 4 },
    ],
  },
  {
    word: "帆船", aliases: ["帆船", "小船", "船"], cat: "交通",
    steps: [
      { kind: "poly", pts: [[160, 245], [380, 245], [345, 295], [195, 295], [160, 245]], color: "#92400e", lw: 5 },
      { kind: "line", x0: 268, y0: 245, x1: 268, y1: 95, color: "#334155", w: 5 },
      { kind: "poly", pts: [[268, 100], [358, 228], [268, 228]], color: "#ef4444", lw: 4 },
      { kind: "poly", pts: [[262, 125], [192, 228], [262, 228]], color: "#0ea5e9", lw: 4 },
      { kind: "line", x0: 120, y0: 305, x1: 420, y1: 305, color: "#38bdf8", w: 4 },
    ],
  },
  {
    word: "时钟", aliases: ["时钟", "钟表", "闹钟", "手表"], cat: "日常",
    steps: [
      { kind: "circle", x: 270, y: 190, r: 95, color: "#1e293b", w: 5 },
      { kind: "line", x0: 270, y0: 105, x1: 270, y1: 120, color: "#64748b", w: 4 },
      { kind: "line", x0: 270, y0: 260, x1: 270, y1: 275, color: "#64748b", w: 4 },
      { kind: "line", x0: 185, y0: 190, x1: 200, y1: 190, color: "#64748b", w: 4 },
      { kind: "line", x0: 340, y0: 190, x1: 355, y1: 190, color: "#64748b", w: 4 },
      { kind: "line", x0: 270, y0: 190, x1: 270, y1: 132, color: "#ef4444", w: 4 },
      { kind: "line", x0: 270, y0: 190, x1: 322, y1: 215, color: "#1e293b", w: 5 },
      { kind: "circle", x: 270, y: 190, r: 5, color: "#1e293b", w: 4 },
    ],
  },
  {
    word: "电脑", aliases: ["电脑", "笔记本", "笔记本电脑", "显示器"], cat: "职场",
    steps: [
      { kind: "rect", x: 165, y: 105, w: 210, h: 135, color: "#1e293b", lw: 5 },
      { kind: "rect", x: 180, y: 120, w: 180, h: 105, color: "#38bdf8", lw: 3 },
      { kind: "poly", pts: [[165, 240], [130, 285], [410, 285], [375, 240]], color: "#475569", lw: 4 },
      { kind: "line", x0: 230, y0: 268, x1: 310, y1: 268, color: "#94a3b8", w: 4 },
      { kind: "line", x0: 200, y0: 150, x1: 290, y1: 150, color: "#0284c7", w: 3 },
      { kind: "line", x0: 200, y0: 175, x1: 330, y1: 175, color: "#0284c7", w: 3 },
    ],
  },
  {
    word: "蛋糕", aliases: ["蛋糕", "生日蛋糕"], cat: "食物",
    steps: [
      { kind: "rect", x: 175, y: 210, w: 190, h: 95, color: "#f59e0b", lw: 4 },
      { kind: "rect", x: 205, y: 155, w: 130, h: 55, color: "#fb7185", lw: 4 },
      { kind: "line", x0: 240, y0: 155, x1: 240, y1: 118, color: "#3b82f6", w: 5 },
      { kind: "line", x0: 270, y0: 155, x1: 270, y1: 112, color: "#22c55e", w: 5 },
      { kind: "line", x0: 300, y0: 155, x1: 300, y1: 118, color: "#a855f7", w: 5 },
      { kind: "circle", x: 240, y: 108, r: 6, color: "#f97316", w: 4 },
      { kind: "circle", x: 270, y: 102, r: 6, color: "#f97316", w: 4 },
      { kind: "circle", x: 300, y: 108, r: 6, color: "#f97316", w: 4 },
    ],
  },
  {
    word: "大树", aliases: ["大树", "树", "树木"], cat: "植物",
    steps: [
      { kind: "rect", x: 248, y: 215, w: 44, h: 105, color: "#92400e", lw: 5 },
      { kind: "circle", x: 270, y: 145, r: 58, color: "#16a34a", w: 5 },
      { kind: "circle", x: 215, y: 185, r: 46, color: "#22c55e", w: 5 },
      { kind: "circle", x: 325, y: 185, r: 46, color: "#22c55e", w: 5 },
      { kind: "circle", x: 250, y: 150, r: 7, color: "#ef4444", w: 4 },
      { kind: "circle", x: 305, y: 175, r: 7, color: "#ef4444", w: 4 },
    ],
  },
];

window.Games.generateDrawGuessInit = function () {
  const item = DG_WORDS[Math.floor(Math.random() * DG_WORDS.length)];
  return { drawerSeat: 0, word: item.word, cat: item.cat, round: 1 };
};

window.Games.createDrawGuess = function (ctx) {
  const W = 540;
  const H = 370;

  let round = ctx.initData?.round || 1;
  let drawerSeat = ctx.initData?.drawerSeat ?? 0;
  let currentWord = ctx.initData?.word || DG_WORDS[0].word;
  let currentCat = ctx.initData?.cat || DG_WORDS[0].cat;
  let aiSketchIdx = Math.floor(Math.random() * AI_SKETCHES.length);
  let soloFreeDraw = false;
  let localPeek = false;

  let myScore = 0;
  let streak = 0;
  const scoreBoard = {}; // name -> score

  let brushColor = "#1e293b";
  let brushSize = 4;
  let isEraser = false;
  let drawing = false;
  let lastPt = null;
  let managedTimers = []; // 统一管理 AI 绘图与回合切换定时器：{ id, kind, fn, remainingMs, startedAt }
  let roundAdvanced = false;
  let resultReported = false;
  let paused = false;
  let destroyed = false;

  function reportRoundResult(outcome, score) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      ctx.reportResult(outcome, Math.max(0, Math.round(score || 0)));
    }
  }

  const myRole = ctx.myRole || ctx.role || (ctx.seat === 0 ? "host" : "guest");
  const isHost = myRole === "host";
  const mySeat = ctx.mode === "online"
    ? (Number.isInteger(ctx.seat) && ctx.seat >= 0 ? ctx.seat : (isHost ? 0 : 1))
    : 0;

  // 暂停或销毁期间统一拦截出站联机消息
  function safeSendAction(payload, actionType) {
    if (paused || destroyed || typeof ctx.sendAction !== "function") return;
    ctx.sendAction(payload, actionType);
  }

  function clearTimersByKind(kind = null) {
    const keep = [];
    for (const entry of managedTimers) {
      if (kind === null || entry.kind === kind) {
        if (entry.id !== null) {
          clearTimeout(entry.id);
          entry.id = null;
        }
      } else {
        keep.push(entry);
      }
    }
    managedTimers = keep;
  }

  function clearAiTimers() {
    clearTimersByKind(null);
  }

  function clearNextRoundTimers() {
    clearTimersByKind("nextRound");
  }

  function armTimerEntry(entry) {
    if (paused || destroyed || entry.id !== null) return;
    entry.startedAt = Date.now();
    const waitMs = Math.max(0, entry.remainingMs);
    entry.id = setTimeout(() => {
      entry.id = null;
      const idx = managedTimers.indexOf(entry);
      if (idx !== -1) managedTimers.splice(idx, 1);
      if (paused || destroyed) return;
      entry.fn();
    }, waitMs);
  }

  function scheduleManagedTimer(kind, fn, delayMs) {
    if (destroyed) return;
    const entry = {
      id: null,
      kind,
      fn,
      remainingMs: Math.max(0, delayMs),
      startedAt: null,
    };
    managedTimers.push(entry);
    if (!paused) armTimerEntry(entry);
  }

  function pauseManagedTimers() {
    const now = Date.now();
    for (const entry of managedTimers) {
      if (entry.id !== null) {
        clearTimeout(entry.id);
        entry.id = null;
      }
      if (entry.startedAt !== null) {
        entry.remainingMs = Math.max(0, entry.remainingMs - (now - entry.startedAt));
        entry.startedAt = null;
      }
    }
  }

  function resumeManagedTimers() {
    if (paused || destroyed) return;
    // 复制快照，避免回调中同步增删定时器数组影响遍历
    const snapshot = managedTimers.slice();
    for (const entry of snapshot) {
      if (managedTimers.includes(entry)) {
        armTimerEntry(entry);
      }
    }
  }

  function isDrawer() {
    if (ctx.mode === "ai") return soloFreeDraw;
    if (ctx.mode === "local") return true;
    return mySeat === drawerSeat;
  }

  // ================= UI 搭建 =================
  const wrap = document.createElement("div");
  wrap.className = "dg-layout";

  const leftCol = document.createElement("div");
  leftCol.className = "dg-canvas-col";

  const toolbar = document.createElement("div");
  toolbar.className = "dg-toolbar";
  toolbar.innerHTML = `
    <div class="dg-prompt-pill" id="dg-prompt-pill">题目加载中...</div>
    <div class="dg-tools-right">
      <div class="dg-colors" id="dg-colors">
        <button type="button" class="dg-color active" data-c="#1e293b" style="background:#1e293b;"></button>
        <button type="button" class="dg-color" data-c="#ef4444" style="background:#ef4444;"></button>
        <button type="button" class="dg-color" data-c="#f59e0b" style="background:#f59e0b;"></button>
        <button type="button" class="dg-color" data-c="#16a34a" style="background:#16a34a;"></button>
        <button type="button" class="dg-color" data-c="#0d99ff" style="background:#0d99ff;"></button>
        <button type="button" class="dg-color" data-c="#9333ea" style="background:#9333ea;"></button>
      </div>
      <select id="dg-size" class="dg-mini-select" title="画笔粗细">
        <option value="3">细</option>
        <option value="5" selected>中</option>
        <option value="10">粗</option>
      </select>
      <button type="button" class="ide-btn" id="dg-eraser">橡皮</button>
      <button type="button" class="ide-btn" id="dg-clear">清空</button>
      <button type="button" class="ide-btn ide-btn-primary" id="dg-next">换题</button>
    </div>
  `;

  const canvas = document.createElement("canvas");
  canvas.className = "dg-canvas";
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");

  leftCol.appendChild(toolbar);
  leftCol.appendChild(canvas);

  const rightCol = document.createElement("div");
  rightCol.className = "dg-chat-col";
  rightCol.innerHTML = `
    <div class="dg-chat-header">
      <span>💬 猜词与积分榜</span>
      <strong id="dg-score-badge">得分: 0</strong>
    </div>
    <div class="dg-messages" id="dg-messages"></div>
    <form class="dg-guess-form" id="dg-guess-form">
      <input type="text" id="dg-guess-input" class="ide-input" placeholder="输入你猜的词，回车提交..." autocomplete="off" />
      <button type="submit" class="ide-btn ide-btn-primary">猜</button>
    </form>
  `;

  wrap.appendChild(leftCol);
  wrap.appendChild(rightCol);
  ctx.container.appendChild(wrap);

  const promptPill = document.getElementById("dg-prompt-pill");
  const msgBox = document.getElementById("dg-messages");
  const guessForm = document.getElementById("dg-guess-form");
  const guessInput = document.getElementById("dg-guess-input");
  const scoreBadge = document.getElementById("dg-score-badge");

  function addChat(sender, text, cls = "") {
    const div = document.createElement("div");
    div.className = `dg-msg ${cls}`;
    const strong = document.createElement("strong");
    strong.textContent = `${String(sender ?? "")}：`;
    div.appendChild(strong);
    div.appendChild(document.createTextNode(String(text ?? "")));
    msgBox.appendChild(div);
    msgBox.scrollTop = msgBox.scrollHeight;
    while (msgBox.children.length > 40) msgBox.firstElementChild.remove();
  }

  function clearCanvas() {
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, W, H);
  }

  function drawStrokeSegment(x0, y0, x1, y1, color, size) {
    g.strokeStyle = color;
    g.lineWidth = size;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  }

  function renderAiStep(step) {
    g.strokeStyle = step.color || "#1e293b";
    g.lineWidth = step.w || step.lw || 4;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.beginPath();
    if (step.kind === "circle") {
      g.arc(step.x, step.y, step.r, 0, Math.PI * 2);
    } else if (step.kind === "arc") {
      g.arc(step.x, step.y, step.r, step.a0, step.a1);
    } else if (step.kind === "line") {
      g.moveTo(step.x0, step.y0);
      g.lineTo(step.x1, step.y1);
    } else if (step.kind === "rect") {
      g.rect(step.x, step.y, step.w, step.h);
    } else if (step.kind === "poly" && step.pts?.length) {
      g.moveTo(step.pts[0][0], step.pts[0][1]);
      for (let i = 1; i < step.pts.length; i++) g.lineTo(step.pts[i][0], step.pts[i][1]);
    }
    g.stroke();
  }

  function updatePromptUi() {
    scoreBadge.textContent = `得分: ${myScore}${streak > 1 ? ` · 连对x${streak}` : ""}`;
    if (ctx.mode === "ai") {
      if (soloFreeDraw) {
        promptPill.textContent = "🎨 自由涂鸦画板（点右上角可切回 AI 画我猜）";
        ctx.setStatus("你画我猜 · 自由涂鸦模式");
      } else {
        promptPill.textContent = `🤖 AI 正在作画 · 提示：${currentWord.length}个字 · 类别【${currentCat}】`;
        ctx.setStatus(`AI 灵魂画手出题中 · ${currentWord.length}字 (${currentCat}) · 得分 ${myScore}`);
      }
    } else if (ctx.mode === "local") {
      promptPill.textContent = localPeek
        ? `🤫 当前题目：【${currentWord}】(${currentCat})`
        : `👥 本地双人 · ${currentWord.length}个字 (${currentCat}) · 点「偷看题目」`;
      ctx.setStatus(`你画我猜 · 本地双人 · 第 ${round} 轮`);
    } else {
      if (isDrawer()) {
        promptPill.textContent = `🖌️ 你是画手！请画：【${currentWord}】(${currentCat})`;
        ctx.setStatus(`你画我猜 联机第 ${round} 轮 · 你正在画【${currentWord}】`);
      } else {
        promptPill.textContent = `🔍 猜词中 · 提示：${currentWord.length}个字 · 类别【${currentCat}】`;
        ctx.setStatus(`你画我猜 联机第 ${round} 轮 · 正在猜词 (${currentWord.length}字)`);
      }
    }
  }

  function startAiRound() {
    clearAiTimers();
    clearCanvas();
    resultReported = false;
    aiSketchIdx = (aiSketchIdx + 1) % AI_SKETCHES.length;
    const sketch = AI_SKETCHES[aiSketchIdx];
    currentWord = sketch.word;
    currentCat = sketch.cat;
    updatePromptUi();
    addChat("系统", `第 ${round} 题开始！提示：${currentWord.length}个字，类别【${currentCat}】`, "sys");

    sketch.steps.forEach((step, idx) => {
      scheduleManagedTimer("ai", () => {
        if (!soloFreeDraw) renderAiStep(step);
      }, 450 + idx * 550);
    });
  }

  function startNextOnlineRound() {
    if (paused || destroyed) return;
    const item = DG_WORDS[Math.floor(Math.random() * DG_WORDS.length)];
    const humans = Array.isArray(ctx.players)
      ? ctx.players.filter((p) => p && !p.isAi && p.connected !== false)
      : [];
    const seatPool = humans
      .map((p) => p.seat)
      .filter((s) => Number.isInteger(s) && s >= 0);
    let nextDrawer;
    if (seatPool.length > 0) {
      const curIdx = seatPool.indexOf(drawerSeat);
      nextDrawer = seatPool[(curIdx + 1) % seatPool.length];
    } else {
      const playerCount = Math.max(2, (Array.isArray(ctx.players) && ctx.players.length) || 2);
      nextDrawer = (drawerSeat + 1) % playerCount;
    }
    const nextPayload = {
      type: "new_round",
      drawerSeat: nextDrawer,
      word: item.word,
      cat: item.cat,
      round: round + 1,
    };
    applyRemoteRound(nextPayload);
    safeSendAction(nextPayload, "move");
  }

  function applyRemoteRound(p) {
    clearNextRoundTimers();
    roundAdvanced = false;
    resultReported = false;
    round = Number.isInteger(p.round) ? p.round : round + 1;
    drawerSeat = Number.isInteger(p.drawerSeat) ? p.drawerSeat : 0;
    currentWord = p.word;
    currentCat = typeof p.cat === "string" ? p.cat : "";
    clearCanvas();
    updatePromptUi();
    addChat("系统", `进入第 ${round} 轮！提示：${currentWord.length}个字【${currentCat}】`, "sys");
  }

  // 鼠标绘制事件
  function canvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * W) / rect.width,
      y: ((e.clientY - rect.top) * H) / rect.height,
    };
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (paused || destroyed || !isDrawer()) return;
    drawing = true;
    lastPt = canvasPos(e);
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (paused || destroyed || !drawing || !lastPt || !isDrawer()) return;
    const pt = canvasPos(e);
    if (Math.hypot(pt.x - lastPt.x, pt.y - lastPt.y) < 1.5) return;
    const color = isEraser ? "#ffffff" : brushColor;
    const size = isEraser ? brushSize * 3 : brushSize;
    drawStrokeSegment(lastPt.x, lastPt.y, pt.x, pt.y, color, size);
    if (ctx.mode === "online") {
      safeSendAction(
        { x0: +lastPt.x.toFixed(1), y0: +lastPt.y.toFixed(1), x1: +pt.x.toFixed(1), y1: +pt.y.toFixed(1), color, size },
        "draw_stroke"
      );
    }
    lastPt = pt;
  });

  const endDraw = () => {
    drawing = false;
    lastPt = null;
  };
  canvas.addEventListener("pointerup", endDraw);
  canvas.addEventListener("pointercancel", endDraw);

  // 工具栏交互
  toolbar.querySelectorAll(".dg-color").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (paused || destroyed) return;
      toolbar.querySelectorAll(".dg-color").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      brushColor = btn.dataset.c;
      isEraser = false;
      document.getElementById("dg-eraser").classList.remove("ide-btn-primary");
    });
  });

  document.getElementById("dg-size").addEventListener("change", (e) => {
    if (paused || destroyed) return;
    brushSize = Number(e.target.value) || 5;
  });

  document.getElementById("dg-eraser").addEventListener("click", (e) => {
    if (paused || destroyed) return;
    isEraser = !isEraser;
    e.currentTarget.classList.toggle("ide-btn-primary", isEraser);
  });

  document.getElementById("dg-clear").addEventListener("click", () => {
    if (paused || destroyed || !isDrawer()) return;
    clearCanvas();
    if (ctx.mode === "online") safeSendAction({ type: "clear" }, "move");
  });

  document.getElementById("dg-next").addEventListener("click", () => {
    if (paused || destroyed) return;
    if (ctx.mode === "ai") {
      if (!soloFreeDraw) addChat("系统", `已跳过，上题答案是【${currentWord}】`, "warn");
      streak = 0;
      round += 1;
      if (soloFreeDraw) clearCanvas();
      else startAiRound();
    } else if (ctx.mode === "local") {
      const item = DG_WORDS[Math.floor(Math.random() * DG_WORDS.length)];
      currentWord = item.word;
      currentCat = item.cat;
      localPeek = false;
      round += 1;
      clearCanvas();
      updatePromptUi();
    } else if (isDrawer() || isHost) {
      startNextOnlineRound();
    }
  });

  // 顶部扩展按钮
  if (ctx.mode === "ai") {
    const toggleSoloDrawMode = () => {
      if (paused || destroyed) return;
      soloFreeDraw = !soloFreeDraw;
      clearAiTimers();
      clearCanvas();
      ctx.setExtraButton(soloFreeDraw ? "🤖 切回 AI 画我猜" : "🎨 切到自由涂鸦", toggleSoloDrawMode);
      if (!soloFreeDraw) startAiRound();
      else updatePromptUi();
    };
    ctx.setExtraButton("🎨 切到自由涂鸦", toggleSoloDrawMode);
  } else if (ctx.mode === "local") {
    ctx.setExtraButton("👁 偷看/隐藏题目", () => {
      if (paused || destroyed) return;
      localPeek = !localPeek;
      updatePromptUi();
    });
  }

  // 猜词提交
  guessForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (paused || destroyed) return;
    const val = guessInput.value.trim();
    if (!val) return;
    guessInput.value = "";

    const myName = ctx.myName || localStorage.getItem("ide_arcade_nickname_v1") || "我";

    if (ctx.mode === "ai") {
      if (soloFreeDraw) {
        addChat(myName, val);
        return;
      }
      const sketch = AI_SKETCHES[aiSketchIdx];
      const matched = val === currentWord || (sketch.aliases && sketch.aliases.includes(val));
      if (matched) {
        streak += 1;
        const pts = 10 + Math.min(streak - 1, 5) * 2;
        myScore += pts;
        addChat("🎉 猜对了", `${myName} 猜中【${currentWord}】(+${pts}分)！`, "ok");
        ctx.log(`drawguess.hit -> 猜中【${currentWord}】(+${pts}分)`, "ok");
        reportRoundResult("win", myScore);
        round += 1;
        updatePromptUi();
        scheduleManagedTimer("ai", () => startAiRound(), 1100);
      } else {
        addChat(myName, val);
      }
      return;
    }

    if (ctx.mode === "local") {
      if (val === currentWord) {
        myScore += 10;
        addChat("🎉 猜对了", `答案正是【${currentWord}】！(+10分)`, "ok");
        round += 1;
        const item = DG_WORDS[Math.floor(Math.random() * DG_WORDS.length)];
        currentWord = item.word;
        currentCat = item.cat;
        localPeek = false;
        clearCanvas();
        updatePromptUi();
      } else {
        addChat("猜词", val);
      }
      return;
    }

    // 联机模式
    if (isDrawer()) {
      addChat("系统", "画手不能自己猜词哦~", "warn");
      return;
    }
    if (val === currentWord) {
      myScore += 10;
      addChat("🎉 猜对了", `${myName} 猜中【${currentWord}】！(+10分)`, "ok");
      reportRoundResult("win", myScore);
      safeSendAction({ type: "correct", name: myName, word: currentWord }, "move");
      updatePromptUi();
    } else {
      addChat(myName, val);
      safeSendAction({ type: "chat", name: myName, text: val }, "move");
    }
  });

  // 初始化
  clearCanvas();
  if (ctx.mode === "ai") {
    startAiRound();
  } else {
    updatePromptUi();
    addChat("系统", ctx.mode === "online" ? "联机画板已就绪！支持 2~6 人同房轮流作画。" : "本地双人模式：画手点「偷看题目」后作画。", "sys");
  }

  return {
    undo() {
      if (paused || destroyed) return;
      ctx.log("你画我猜可使用「橡皮」或「清空」重画。", "info");
    },
    onRemoteAction(payload, actionType) {
      if (destroyed || !payload) return;
      // 暂停状态下仍应用权威远端笔画、聊天与回合结束状态，仅挂起切回合定时器
      if (actionType === "draw_stroke") {
        if (
          Number.isFinite(payload.x0) && Number.isFinite(payload.y0) &&
          Number.isFinite(payload.x1) && Number.isFinite(payload.y1) &&
          Number.isFinite(payload.size) && typeof payload.color === "string"
        ) {
          drawStrokeSegment(
            payload.x0,
            payload.y0,
            payload.x1,
            payload.y1,
            payload.color,
            Math.max(1, Math.min(40, payload.size))
          );
        }
        return;
      }
      if (actionType && actionType !== "move") return;
      if (payload.type === "clear") {
        clearCanvas();
      } else if (payload.type === "chat" && typeof payload.text === "string") {
        addChat(payload.name || "同事", payload.text);
      } else if (payload.type === "correct" && typeof payload.name === "string") {
        scoreBoard[payload.name] = (scoreBoard[payload.name] || 0) + 10;
        if (isDrawer()) myScore += 5;
        reportRoundResult(isDrawer() ? "win" : "loss", myScore);
        addChat("🎉 猜对了", `${payload.name} 猜中了【${payload.word || currentWord}】！`, "ok");
        updatePromptUi();
        if (isHost && !roundAdvanced) {
          roundAdvanced = true;
          scheduleManagedTimer("nextRound", () => startNextOnlineRound(), 1400);
        }
      } else if (payload.type === "new_round" && typeof payload.word === "string" && payload.word.length > 0) {
        applyRemoteRound(payload);
      }
    },
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        drawing = false;
        lastPt = null;
        pauseManagedTimers();
      } else {
        resumeManagedTimers();
      }
    },
    destroy() {
      destroyed = true;
      drawing = false;
      lastPt = null;
      clearAiTimers();
    },
  };
};
