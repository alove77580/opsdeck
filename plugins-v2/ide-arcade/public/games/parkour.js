window.Games = window.Games || {};

// 仿腾讯《天天酷跑》（纯单机）：
// 角色+坐骑 · 二段跳+滑铲 · 断崖/浮空平台/弹簧 · 导弹预警 · 巨人/磁铁/护盾/冲刺 · 云端超级奖励关（彻底修复无限冲刺Bug）
window.Games.createParkour = function (ctx) {
  const BEST_KEY = "ide_parkour_best_v2";
  const BG_KEY = "ide_parkour_bg_v1";
  const BG_THEMES = [
    { id: "sakura", name: "🌸 樱花古风" },
    { id: "sunset", name: "🌅 阳光海岛" },
    { id: "cyber", name: "🌆 赛博霓虹" },
  ];
  let bgIdx = Math.max(0, BG_THEMES.findIndex((b) => b.id === (localStorage.getItem(BG_KEY) || "sakura")));
  const W = 680;
  const H = 350;
  const GROUND_Y = 286;

  // 环境漂浮物（樱花瓣 / 星空 / 云朵）
  const ambientDots = Array.from({ length: 24 }, () => ({
    x: Math.random() * W,
    y: Math.random() * (GROUND_Y - 20),
    r: 1.5 + Math.random() * 2.5,
    spd: 18 + Math.random() * 32,
    drift: (Math.random() - 0.5) * 16,
  }));

  let best = Number(localStorage.getItem(BEST_KEY) || 0);
  let running = true;
  let gameOver = false;
  let resultReported = false;

  function reportRoundResult(finalScore) {
    if (!resultReported && typeof ctx.reportResult === "function") {
      resultReported = true;
      const clamped = Math.max(0, Math.round(finalScore || 0));
      ctx.reportResult(clamped >= 500 ? "win" : "loss", clamped);
    }
  }
  let distance = 0;
  let perfScore = 0; // 表现分（金币+飞星+撞碎障碍）
  let totalScore = 0;
  let speed = 300;

  // 超级奖励关（Bonus Time）
  let bonusEnergy = 0; // 0..100（奖励关或冲刺期间不涨，彻底杜绝无限冲刺）
  let bonusTime = 0;   // > 0 时处于云端超级奖励关

  const player = {
    x: 118,
    y: GROUND_Y,
    vy: 0,
    w: 38,
    h: 46,
    jumpsLeft: 2,
    sliding: false,
    slideTimer: 0,
    shield: 0,
    magnet: 0,
    dash: 0,
    giant: 0,
    invincible: 0, // 冲刺/奖励关结束后的落地保护无敌
    anim: 0,
  };

  // 世界实体
  let gaps = [];       // 断崖 { x, w }
  let platforms = [];  // 高空浮空平台 { x, y, w }
  let springs = [];    // 弹簧垫 { x, y }
  let obstacles = [];  // 障碍 { kind: 'spike'|'block'|'beam', x, y, w, h }
  let missiles = [];   // 预警导弹 { y, warnTimer, x, active }
  let coins = [];      // 金币/飞星 { x, y, r, star }
  let powerups = [];   // 道具 { kind: 'magnet'|'shield'|'dash'|'giant', x, y }
  let particles = [];

  let terrainTimer = 1.2;
  let missileTimer = 4.2;
  let powerupTimer = 7.0;
  let bonusCoinTimer = 0;
  let rafId = null;
  let lastTs = 0;
  let paused = false;
  let destroyed = false;

  const wrap = document.createElement("div");
  wrap.className = "pk-wrap";
  wrap.innerHTML = `
    <div class="pk-hud">
      <span>米数: <strong id="pk-dist">0m</strong></span>
      <span>表现分: <strong id="pk-coins" style="color:#facc15;">0</strong></span>
      <span>总分: <strong id="pk-score" style="color:#38bdf8;">0</strong></span>
      <span>最高: <strong id="pk-best">${best}</strong></span>
      <span id="pk-buffs" class="pk-buffs"></span>
    </div>
    <canvas class="pk-canvas" id="pk-canvas" width="${W}" height="${H}"></canvas>
    <div class="pk-controls">
      <button type="button" class="ide-btn ide-btn-primary" id="pk-btn-jump">⬆ 跳跃 / 二段跳 (Space / W)</button>
      <button type="button" class="ide-btn" id="pk-btn-slide">⬇ 下滑 / 速降 (S / ↓)</button>
      <button type="button" class="ide-btn" id="pk-btn-bg">🖼️ 背景: ${BG_THEMES[bgIdx].name}</button>
    </div>
  `;
  ctx.container.appendChild(wrap);

  const canvas = document.getElementById("pk-canvas");
  const g = canvas.getContext("2d");

  function spawnParticles(x, y, color, n = 8) {
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 60 + Math.random() * 150;
      particles.push({ x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 45, color, life: 0.45, maxLife: 0.45 });
    }
  }

  function doJump() {
    if (paused || destroyed || gameOver) return;
    if (player.jumpsLeft > 0) {
      player.sliding = false;
      player.vy = player.jumpsLeft === 2 ? -535 : -485;
      player.jumpsLeft--;
      spawnParticles(player.x + 18, player.y, "#38bdf8", 7);
    }
  }

  function doSlide(active) {
    if (paused || destroyed || gameOver) return;
    if (active) {
      player.sliding = true;
      player.slideTimer = 0.6;
      if (player.y < GROUND_Y) player.vy = Math.max(player.vy, 420);
    } else {
      player.sliding = false;
    }
  }

  function isOverGap(px) {
    if (bonusTime > 0) return false;
    return gaps.some((gp) => px > gp.x + 10 && px < gp.x + gp.w - 10);
  }

  // 生成腾讯天天酷跑风格组合地形块
  function spawnTerrainPattern() {
    const roll = Math.random();
    const startX = W + 40;

    if (roll < 0.28) {
      // 组合1：断崖 + 弧形金币桥
      const gw = 108 + Math.random() * 44;
      gaps.push({ x: startX, w: gw });
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        coins.push({ x: startX + t * gw, y: GROUND_Y - 38 - Math.sin(t * Math.PI) * 65, r: 9, star: i === 2 });
      }
    } else if (roll < 0.56) {
      // 组合2：弹簧 + 高空浮空平台 + 飞星金币排
      springs.push({ x: startX, y: GROUND_Y - 14 });
      const platY = GROUND_Y - 120;
      const platW = 210;
      platforms.push({ x: startX + 75, y: platY, w: platW });
      for (let i = 0; i < 6; i++) {
        coins.push({ x: startX + 90 + i * 32, y: platY - 24, r: 9, star: i % 2 === 0 });
      }
      // 平台下方放一个地面尖刺增加选择性
      obstacles.push({ kind: "spike", x: startX + 150, y: GROUND_Y - 34, w: 32, h: 34 });
    } else if (roll < 0.80) {
      // 组合3：低空悬梁（滑铲钻过）+ 贴地金币
      obstacles.push({ kind: "beam", x: startX + 20, y: GROUND_Y - 68, w: 72, h: 30 });
      for (let i = 0; i < 4; i++) {
        coins.push({ x: startX + 10 + i * 28, y: GROUND_Y - 16, r: 9, star: false });
      }
    } else {
      // 组合4：连续小阶梯障碍 + 跳跃金币
      obstacles.push({ kind: "block", x: startX, y: GROUND_Y - 46, w: 36, h: 46 });
      obstacles.push({ kind: "spike", x: startX + 135, y: GROUND_Y - 34, w: 30, h: 34 });
      for (let i = 0; i < 4; i++) {
        coins.push({ x: startX + 45 + i * 26, y: GROUND_Y - 82, r: 9, star: i === 3 });
      }
    }
  }

  // 云端超级奖励关：刷出波浪/心形高分金币与飞星
  function spawnBonusWave() {
    const startX = W + 30;
    const centerY = 148 + (Math.random() - 0.5) * 40;
    for (let i = 0; i < 7; i++) {
      const y = centerY + Math.sin(i * 0.9) * 46;
      coins.push({ x: startX + i * 34, y, r: 10, star: i % 2 === 1 });
    }
  }

  function enterBonusMode() {
    bonusEnergy = 0;
    bonusTime = 5.5;
    player.dash = 0;
    // 清空当前障碍与导弹，进入安全云端奖励关
    obstacles = [];
    missiles = [];
    gaps = [];
    platforms = [];
    springs = [];
    player.y = Math.min(player.y, GROUND_Y);
    player.vy = 0;
    bonusCoinTimer = 0.1;
    ctx.log("parkour.bonus -> ✨ 进入云端【超级奖励关】5.5秒！尽情吃飞星！", "ok");
  }

  function update(dt) {
    if (!running || gameOver || ctx.isStealth()) return;

    const inSpecial = bonusTime > 0 || player.dash > 0;
    speed = Math.min(520, 300 + distance * 0.12);
    const effSpeed = bonusTime > 0 ? speed * 1.45 : player.dash > 0 ? speed * 1.85 : speed;

    distance += (effSpeed * dt) / 26;
    totalScore = Math.floor(distance * 10 + perfScore);
    if (totalScore > best) {
      best = totalScore;
      localStorage.setItem(BEST_KEY, String(best));
    }

    // 状态计时衰减（彻底修复：结束时给予 1.8s 落地保护无敌，绝不会无限续杯）
    if (player.invincible > 0) player.invincible = Math.max(0, player.invincible - dt);
    if (player.magnet > 0) player.magnet = Math.max(0, player.magnet - dt);
    if (player.giant > 0) player.giant = Math.max(0, player.giant - dt);

    if (player.dash > 0) {
      player.dash = Math.max(0, player.dash - dt);
      if (player.dash === 0) {
        player.invincible = 1.8;
        ctx.log("parkour.dash -> 极速冲刺结束（1.8s护体保护）", "info");
      }
    }

    if (bonusTime > 0) {
      bonusTime = Math.max(0, bonusTime - dt);
      bonusCoinTimer -= dt;
      if (bonusCoinTimer <= 0) {
        spawnBonusWave();
        bonusCoinTimer = 0.72;
      }
      if (bonusTime === 0) {
        player.invincible = 1.8;
        terrainTimer = 1.0;
        ctx.log("parkour.bonus -> 超级奖励关结束，返回主赛道（1.8s护体保护）", "info");
      }
    }

    // 角色物理与平台/地面碰撞
    player.anim += dt * (inSpecial ? 18 : 11);
    if (player.sliding) {
      player.slideTimer -= dt;
      if (player.slideTimer <= 0) player.sliding = false;
    }

    const scale = player.giant > 0 ? 1.55 : 1;
    const pW = player.w * scale;
    const pH = (player.sliding && player.giant <= 0 ? 24 : player.h) * scale;
    const prevY = player.y;

    if (player.dash > 0) {
      // 冲刺时悬浮平稳飞行
      player.y += (GROUND_Y - 56 - player.y) * Math.min(1, dt * 8);
      player.vy = 0;
      player.jumpsLeft = 2;
    } else {
      player.vy += 1420 * dt;
      player.y += player.vy * dt;

      // 浮空平台落脚判定
      let landed = false;
      if (player.vy >= 0) {
        for (const pl of platforms) {
          if (player.x + pW - 6 > pl.x && player.x + 6 < pl.x + pl.w) {
            if (prevY <= pl.y + 8 && player.y >= pl.y) {
              player.y = pl.y;
              player.vy = 0;
              player.jumpsLeft = 2;
              landed = true;
              break;
            }
          }
        }
      }

      // 主地面判定（非断崖处可落脚）
      if (!landed && player.y >= GROUND_Y && !isOverGap(player.x + pW * 0.5)) {
        player.y = GROUND_Y;
        player.vy = 0;
        player.jumpsLeft = 2;
      }

      // 掉入断崖判定
      if (player.y > H + 40) {
        if (player.shield > 0 || player.invincible > 0) {
          if (player.invincible <= 0) player.shield = 0;
          player.y = GROUND_Y - 90;
          player.vy = -380;
          player.invincible = 1.6;
          ctx.log("parkour.save -> 🛡️ 护盾救起！免于掉崖！", "ok");
        } else {
          gameOver = true;
          ctx.log(`parkour.fall -> 掉入悬崖！总分 ${totalScore} (${Math.floor(distance)}m)`, "warn");
          reportRoundResult(totalScore);
        }
      }
    }

    const pBox = { x: player.x + 5, y: player.y - pH + 4, w: pW - 10, h: pH - 6 };

    // 正常赛道生成逻辑
    if (bonusTime <= 0) {
      terrainTimer -= dt;
      if (terrainTimer <= 0) {
        if (player.dash <= 0) spawnTerrainPattern();
        terrainTimer = Math.max(1.0, 1.85 - distance * 0.0004) + Math.random() * 0.45;
      }

      missileTimer -= dt;
      if (missileTimer <= 0) {
        if (player.dash <= 0 && distance > 40) {
          const my = Math.random() < 0.5 ? GROUND_Y - 36 : GROUND_Y - 92;
          missiles.push({ y: my, warnTimer: 0.9, x: W + 40, active: false });
        }
        missileTimer = Math.max(2.6, 5.2 - distance * 0.001) + Math.random() * 2;
      }

      powerupTimer -= dt;
      if (powerupTimer <= 0) {
        const kinds = ["magnet", "shield", "dash", "giant"];
        powerups.push({ kind: kinds[Math.floor(Math.random() * kinds.length)], x: W + 30, y: GROUND_Y - 82 });
        powerupTimer = 9.0 + Math.random() * 4.5;
      }
    }

    // 移动地形、弹簧、平台
    for (let i = gaps.length - 1; i >= 0; i--) {
      gaps[i].x -= effSpeed * dt;
      if (gaps[i].x + gaps[i].w < -40) gaps.splice(i, 1);
    }
    for (let i = platforms.length - 1; i >= 0; i--) {
      platforms[i].x -= effSpeed * dt;
      if (platforms[i].x + platforms[i].w < -40) platforms.splice(i, 1);
    }
    for (let i = springs.length - 1; i >= 0; i--) {
      const sp = springs[i];
      sp.x -= effSpeed * dt;
      if (sp.x < -40) { springs.splice(i, 1); continue; }
      if (Math.hypot(player.x + pW / 2 - sp.x, player.y - sp.y) < 32 && player.vy >= 0) {
        player.vy = -680;
        player.jumpsLeft = 1;
        spawnParticles(sp.x, sp.y, "#4ade80", 10);
      }
    }

    // 障碍碰撞
    for (let i = obstacles.length - 1; i >= 0; i--) {
      const o = obstacles[i];
      o.x -= effSpeed * dt;
      if (o.x + o.w < -40) { obstacles.splice(i, 1); continue; }

      const hit = pBox.x < o.x + o.w && pBox.x + pBox.w > o.x && pBox.y < o.y + o.h && pBox.y + pBox.h > o.y;
      if (hit) {
        if (player.dash > 0 || player.giant > 0 || player.invincible > 0) {
          perfScore += 80;
          spawnParticles(o.x + o.w / 2, o.y + o.h / 2, "#f97316", 14);
          obstacles.splice(i, 1);
        } else if (player.shield > 0) {
          player.shield = 0;
          player.invincible = 1.2;
          spawnParticles(o.x + o.w / 2, o.y + o.h / 2, "#38bdf8", 14);
          obstacles.splice(i, 1);
          ctx.log("parkour.shield -> 🛡️ 护盾震碎了障碍物！", "ok");
        } else {
          gameOver = true;
          spawnParticles(player.x + 18, player.y - 20, "#ef4444", 18);
          ctx.log(`parkour.end -> 撞到障碍！总分 ${totalScore} (${Math.floor(distance)}m)`, "warn");
          reportRoundResult(totalScore);
        }
      }
    }

    // 预警导弹更新
    for (let i = missiles.length - 1; i >= 0; i--) {
      const m = missiles[i];
      if (!m.active) {
        m.warnTimer -= dt;
        if (m.warnTimer <= 0) m.active = true;
      } else {
        m.x -= effSpeed * 1.55 * dt;
        if (m.x < -60) { missiles.splice(i, 1); continue; }
        const hit = pBox.x < m.x + 44 && pBox.x + pBox.w > m.x && pBox.y < m.y + 18 && pBox.y + pBox.h > m.y - 8;
        if (hit) {
          if (player.dash > 0 || player.giant > 0 || player.invincible > 0) {
            perfScore += 120;
            spawnParticles(m.x + 20, m.y, "#f97316", 14);
            missiles.splice(i, 1);
          } else if (player.shield > 0) {
            player.shield = 0;
            player.invincible = 1.2;
            spawnParticles(m.x + 20, m.y, "#38bdf8", 14);
            missiles.splice(i, 1);
          } else {
            gameOver = true;
            ctx.log(`parkour.missile -> 被导弹击中！总分 ${totalScore}`, "warn");
            reportRoundResult(totalScore);
          }
        }
      }
    }

    // 金币与飞星（奖励关/冲刺期间绝不给 bonusEnergy 充能！）
    for (let i = coins.length - 1; i >= 0; i--) {
      const c = coins[i];
      if (player.magnet > 0 || bonusTime > 0 || player.dash > 0) {
        const dx = player.x + pW / 2 - c.x;
        const dy = player.y - pH / 2 - c.y;
        const d = Math.hypot(dx, dy);
        if (d < 230) {
          c.x += (dx / Math.max(1, d)) * 560 * dt;
          c.y += (dy / Math.max(1, d)) * 560 * dt;
        } else {
          c.x -= effSpeed * dt;
        }
      } else {
        c.x -= effSpeed * dt;
      }
      if (c.x < -30) { coins.splice(i, 1); continue; }

      if (Math.hypot(player.x + pW / 2 - c.x, player.y - pH / 2 - c.y) < 28 * scale) {
        perfScore += c.star ? 60 : 25;
        // 只有在普通赛道（非奖励关且非冲刺）才积累超级奖励能量！
        if (bonusTime <= 0 && player.dash <= 0) {
          bonusEnergy = Math.min(100, bonusEnergy + (c.star ? 5 : 2.5));
          if (bonusEnergy >= 100) enterBonusMode();
        }
        spawnParticles(c.x, c.y, c.star ? "#f472b6" : "#facc15", 5);
        coins.splice(i, 1);
      }
    }

    // 道具拾取
    for (let i = powerups.length - 1; i >= 0; i--) {
      const p = powerups[i];
      p.x -= effSpeed * dt;
      if (p.x < -30) { powerups.splice(i, 1); continue; }
      if (Math.hypot(player.x + pW / 2 - p.x, player.y - pH / 2 - p.y) < 34 * scale) {
        if (p.kind === "magnet") {
          player.magnet = 8.0;
          ctx.log("parkour.item -> 拾取【🧲 磁铁】吸金 8 秒！", "ok");
        } else if (p.kind === "shield") {
          player.shield = 1;
          ctx.log("parkour.item -> 拾取【🛡️ 护盾】抵挡撞击或掉崖！", "ok");
        } else if (p.kind === "giant") {
          player.giant = 6.0;
          ctx.log("parkour.item -> 拾取【⭐ 巨人变大】撞碎一切障碍 6 秒！", "ok");
        } else {
          player.dash = 4.0;
          ctx.log("parkour.item -> 拾取【🚀 极速冲刺】无敌冲锋 4 秒！", "ok");
        }
        spawnParticles(p.x, p.y, "#4ade80", 12);
        powerups.splice(i, 1);
      }
    }

    // 粒子更新
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.life -= dt;
      if (pt.life <= 0) { particles.splice(i, 1); continue; }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vy += 420 * dt;
    }

    // 背景环境漂浮物（花瓣 / 霓虹星光）
    for (const d of ambientDots) {
      d.x -= (d.spd + effSpeed * 0.12) * dt;
      d.y += d.drift * dt;
      if (d.x < -10) { d.x = W + 10; d.y = Math.random() * (GROUND_Y - 30); }
      if (d.y < 10) d.y = GROUND_Y - 30;
      if (d.y > GROUND_Y - 15) d.y = 15;
    }

    updateHud();
  }

  function updateHud() {
    document.getElementById("pk-dist").textContent = `${Math.floor(distance)}m`;
    document.getElementById("pk-coins").textContent = String(perfScore);
    document.getElementById("pk-score").textContent = String(totalScore);
    document.getElementById("pk-best").textContent = String(best);

    const buffs = [];
    if (bonusTime > 0) buffs.push(`✨超级奖励 ${bonusTime.toFixed(1)}s`);
    if (player.dash > 0) buffs.push(`🚀冲刺 ${player.dash.toFixed(1)}s`);
    if (player.giant > 0) buffs.push(`⭐巨人 ${player.giant.toFixed(1)}s`);
    if (player.magnet > 0) buffs.push(`🧲磁铁 ${player.magnet.toFixed(1)}s`);
    if (player.shield > 0) buffs.push(`🛡️护盾`);
    document.getElementById("pk-buffs").textContent = buffs.join(" · ");

    ctx.setStatus(
      gameOver
        ? `天天酷跑结束 · ${Math.floor(distance)}m · 总分 ${totalScore}`
        : bonusTime > 0
        ? `✨ 云端超级奖励关 · 剩余 ${bonusTime.toFixed(1)}s`
        : `天天酷跑 · ${Math.floor(distance)}m · 超级奖励能量 ${Math.floor(bonusEnergy)}%`
    );
  }

  function draw() {
    g.clearRect(0, 0, W, H);
    const bgId = BG_THEMES[bgIdx].id;

    // 1. 天空渐变
    const sky = g.createLinearGradient(0, 0, 0, H);
    if (bonusTime > 0) {
      sky.addColorStop(0, "#4c1d95");
      sky.addColorStop(0.55, "#be185d");
      sky.addColorStop(1, "#fbbf24");
    } else if (bgId === "sakura") {
      sky.addColorStop(0, "#3b2f63");
      sky.addColorStop(0.52, "#9d5c8c");
      sky.addColorStop(1, "#fbcfe8");
    } else if (bgId === "sunset") {
      sky.addColorStop(0, "#1e3a5f");
      sky.addColorStop(0.48, "#ea580c");
      sky.addColorStop(1, "#fde68a");
    } else {
      sky.addColorStop(0, "#090d1f");
      sky.addColorStop(0.6, "#1e1b4b");
      sky.addColorStop(1, "#312e81");
    }
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);

    // 2. 太阳 / 月亮 & 飘动白云
    if (bonusTime > 0) {
      g.fillStyle = "rgba(255, 255, 255, 0.2)";
      for (let i = 0; i < 6; i++) {
        const cx = ((i * 150 - distance * 3) % (W + 140) + W + 140) % (W + 140) - 70;
        const cy = 62 + (i % 3) * 32;
        g.beginPath();
        g.arc(cx, cy, 24, 0, Math.PI * 2);
        g.arc(cx + 22, cy - 6, 20, 0, Math.PI * 2);
        g.arc(cx + 42, cy + 2, 18, 0, Math.PI * 2);
        g.fill();
      }
    } else if (bgId === "sakura") {
      // 柔和满月
      g.beginPath();
      g.arc(540, 76, 34, 0, Math.PI * 2);
      g.fillStyle = "rgba(255, 241, 242, 0.85)";
      g.fill();
      // 远山层叠
      g.fillStyle = "rgba(76, 29, 89, 0.35)";
      g.beginPath();
      g.moveTo(0, GROUND_Y);
      for (let x = 0; x <= W; x += 40) {
        const mh = 55 + Math.sin((x + distance * 1.4) * 0.012) * 28;
        g.lineTo(x, GROUND_Y - mh);
      }
      g.lineTo(W, GROUND_Y);
      g.closePath();
      g.fill();
      // 飘落樱花花瓣
      g.fillStyle = "rgba(255, 228, 230, 0.85)";
      for (const d of ambientDots) {
        g.beginPath();
        g.ellipse(d.x, d.y, d.r * 1.4, d.r * 0.7, d.x * 0.04, 0, Math.PI * 2);
        g.fill();
      }
    } else if (bgId === "sunset") {
      // 日落大太阳
      g.beginPath();
      g.arc(510, 148, 48, 0, Math.PI * 2);
      g.fillStyle = "rgba(254, 240, 138, 0.9)";
      g.fill();
      // 远山与海面反光
      g.fillStyle = "rgba(154, 52, 18, 0.32)";
      g.beginPath();
      g.moveTo(0, GROUND_Y);
      for (let x = 0; x <= W; x += 50) {
        const mh = 34 + Math.cos((x + distance * 1.8) * 0.015) * 18;
        g.lineTo(x, GROUND_Y - mh);
      }
      g.lineTo(W, GROUND_Y);
      g.closePath();
      g.fill();
      // 椰树剪影
      const palmOff = (distance * 3.5) % 190;
      g.strokeStyle = "rgba(67, 20, 7, 0.45)";
      g.lineWidth = 4;
      for (let x = -palmOff; x < W + 190; x += 190) {
        g.beginPath();
        g.moveTo(x, GROUND_Y);
        g.quadraticCurveTo(x + 12, GROUND_Y - 45, x + 20, GROUND_Y - 78);
        g.stroke();
      }
    } else {
      // 赛博霓虹星空 + 亮灯高楼
      g.fillStyle = "rgba(224, 231, 255, 0.75)";
      for (const d of ambientDots) {
        g.fillRect(d.x, d.y, d.r, d.r);
      }
      const offset = (distance * 5) % 120;
      for (let x = -offset; x < W + 120; x += 60) {
        const idx = Math.floor((x + offset) / 60);
        const bh = 52 + ((idx * 43) % 86);
        g.fillStyle = "rgba(15, 23, 42, 0.78)";
        g.fillRect(x, GROUND_Y - bh, 48, bh);
        g.strokeStyle = "rgba(56, 189, 248, 0.32)";
        g.lineWidth = 1;
        g.strokeRect(x, GROUND_Y - bh, 48, bh);
        g.fillStyle = idx % 2 === 0 ? "rgba(56, 189, 248, 0.45)" : "rgba(244, 114, 182, 0.45)";
        for (let wy = GROUND_Y - bh + 10; wy < GROUND_Y - 12; wy += 16) {
          g.fillRect(x + 8, wy, 10, 6);
          g.fillRect(x + 28, wy, 10, 6);
        }
      }
    }

    // 3. 地面跑道（随背景配色变化）
    const groundFill = bonusTime > 0 ? "#fde047" : bgId === "sakura" ? "#3b2f4a" : bgId === "sunset" ? "#78350f" : "#0f172a";
    const groundTop = bonusTime > 0 ? "#f43f5e" : bgId === "sakura" ? "#f472b6" : bgId === "sunset" ? "#f59e0b" : "#38bdf8";
    g.fillStyle = groundFill;
    g.fillRect(0, GROUND_Y, W, H - GROUND_Y);
    g.fillStyle = groundTop;
    g.fillRect(0, GROUND_Y, W, 6);

    if (bonusTime <= 0) {
      gaps.forEach((gp) => {
        g.fillStyle = "#020617";
        g.fillRect(gp.x, GROUND_Y, gp.w, H - GROUND_Y);
      });
    }

    // 浮空平台
    platforms.forEach((pl) => {
      g.fillStyle = "#334155";
      g.fillRect(pl.x, pl.y, pl.w, 12);
      g.fillStyle = "#38bdf8";
      g.fillRect(pl.x, pl.y, pl.w, 3);
    });

    // 弹簧垫
    springs.forEach((sp) => {
      g.fillStyle = "#ef4444";
      g.fillRect(sp.x - 14, sp.y, 28, 14);
      g.fillStyle = "#facc15";
      g.fillRect(sp.x - 16, sp.y - 4, 32, 5);
    });

    // SUPER BONUS 能量条
    g.fillStyle = "rgba(15, 23, 42, 0.72)";
    g.fillRect(14, 12, 180, 12);
    const barPct = bonusTime > 0 ? (bonusTime / 5.5) * 100 : bonusEnergy;
    g.fillStyle = bonusTime > 0 ? "#f43f5e" : "#facc15";
    g.fillRect(14, 12, (180 * barPct) / 100, 12);
    g.fillStyle = "#ffffff";
    g.font = "bold 10px Consolas, sans-serif";
    g.textAlign = "left";
    g.fillText(bonusTime > 0 ? `SUPER BONUS ${bonusTime.toFixed(1)}s` : `SUPER BONUS ${Math.floor(bonusEnergy)}%`, 200, 22);

    // 金币与飞星
    coins.forEach((c) => {
      g.beginPath();
      g.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      g.fillStyle = c.star ? "#f472b6" : "#facc15";
      g.fill();
      g.strokeStyle = c.star ? "#fff" : "#ca8a04";
      g.lineWidth = 2;
      g.stroke();
    });

    // 道具
    g.font = "19px sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    powerups.forEach((p) => {
      g.beginPath();
      g.arc(p.x, p.y, 16, 0, Math.PI * 2);
      g.fillStyle = "rgba(255, 255, 255, 0.28)";
      g.fill();
      const icon = p.kind === "magnet" ? "🧲" : p.kind === "shield" ? "🛡️" : p.kind === "giant" ? "⭐" : "🚀";
      g.fillText(icon, p.x, p.y + 1);
    });

    // 障碍物
    obstacles.forEach((o) => {
      if (o.kind === "spike") {
        g.fillStyle = "#ef4444";
        g.beginPath();
        g.moveTo(o.x, o.y + o.h);
        g.lineTo(o.x + o.w / 2, o.y);
        g.lineTo(o.x + o.w, o.y + o.h);
        g.closePath();
        g.fill();
      } else if (o.kind === "beam") {
        g.fillStyle = "#f97316";
        g.fillRect(o.x, o.y, o.w, o.h);
        g.strokeStyle = "#fef08a";
        g.strokeRect(o.x, o.y, o.w, o.h);
      } else {
        g.fillStyle = "#475569";
        g.fillRect(o.x, o.y, o.w, o.h);
        g.strokeStyle = "#cbd5e1";
        g.strokeRect(o.x, o.y, o.w, o.h);
      }
    });

    // 导弹预警线 & 飞弹
    missiles.forEach((m) => {
      if (!m.active) {
        g.strokeStyle = "rgba(239, 68, 68, 0.65)";
        g.setLineDash([6, 6]);
        g.beginPath();
        g.moveTo(0, m.y);
        g.lineTo(W, m.y);
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = "#ef4444";
        g.font = "bold 18px sans-serif";
        g.fillText("⚠️", W - 24, m.y);
      } else {
        g.fillStyle = "#ef4444";
        g.fillRect(m.x, m.y - 10, 44, 20);
        g.fillStyle = "#fde047";
        g.fillRect(m.x + 44, m.y - 6, 12, 12);
      }
    });

    // 腾讯酷跑风角色 + 坐骑
    const blinkHide = player.invincible > 0 && Math.floor(player.invincible * 14) % 2 === 0;
    if (!blinkHide) {
      const scale = player.giant > 0 ? 1.55 : 1;
      const pW = player.w * scale;
      const pH = (player.sliding && player.giant <= 0 ? 24 : player.h) * scale;
      const py = player.y - pH;
      const bob = Math.sin(player.anim) * 3;

      if (player.shield > 0) {
        g.beginPath();
        g.arc(player.x + pW / 2, py + pH / 2, pW * 0.85, 0, Math.PI * 2);
        g.strokeStyle = "#7dd3fc";
        g.lineWidth = 3;
        g.stroke();
      }

      // 飘动红围巾
      g.strokeStyle = "#f43f5e";
      g.lineWidth = 5 * scale;
      g.beginPath();
      g.moveTo(player.x + 6, py + pH * 0.35);
      g.lineTo(player.x - 16 * scale, py + pH * 0.35 + bob * 1.5);
      g.stroke();

      // 坐骑（闪电豹）+ 角色主体
      g.fillStyle = player.dash > 0 ? "#facc15" : "#f8fafc";
      g.fillRect(player.x, py + pH * 0.45 + bob * 0.5, pW, pH * 0.55);
      g.fillStyle = "#0ea5e9";
      g.fillRect(player.x + pW * 0.22, py + bob * 0.5, pW * 0.55, pH * 0.5);
      g.fillStyle = "#fde047";
      g.fillRect(player.x + pW * 0.52, py + 5 * scale + bob * 0.5, 8 * scale, 5 * scale);
    }

    // 粒子
    particles.forEach((pt) => {
      g.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      g.fillStyle = pt.color;
      g.fillRect(pt.x, pt.y, 4, 4);
    });
    g.globalAlpha = 1;

    if (gameOver) {
      g.fillStyle = "rgba(2, 6, 23, 0.74)";
      g.fillRect(0, 0, W, H);
      g.fillStyle = "#ffffff";
      g.font = "bold 26px 'Microsoft YaHei', sans-serif";
      g.fillText(`本局结束 · 总分 ${totalScore}`, W / 2, H / 2 - 14);
      g.fillStyle = "#cbd5e1";
      g.font = "14px 'Microsoft YaHei', sans-serif";
      g.fillText(`奔跑距离 ${Math.floor(distance)}m · 表现分 ${perfScore} · 按 Enter 或点「重开本局」再来`, W / 2, H / 2 + 22);
    }
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startLoop() {
    if (destroyed || paused || !running || rafId !== null) return;
    lastTs = 0;
    rafId = requestAnimationFrame(loop);
  }

  function loop(ts) {
    if (destroyed || paused || !running) {
      rafId = null;
      return;
    }
    if (!lastTs) lastTs = ts;
    const dt = Math.min((ts - lastTs) / 1000, 0.05);
    lastTs = ts;
    update(dt);
    draw();
    if (!destroyed && !paused && running) rafId = requestAnimationFrame(loop);
    else rafId = null;
  }
  startLoop();

  document.getElementById("pk-btn-jump").addEventListener("click", doJump);
  const slideBtn = document.getElementById("pk-btn-slide");
  slideBtn.addEventListener("pointerdown", () => doSlide(true));
  slideBtn.addEventListener("pointerup", () => doSlide(false));
  const bgBtn = document.getElementById("pk-btn-bg");
  bgBtn.addEventListener("click", () => {
    if (paused || destroyed) return;
    bgIdx = (bgIdx + 1) % BG_THEMES.length;
    localStorage.setItem(BG_KEY, BG_THEMES[bgIdx].id);
    bgBtn.textContent = `🖼️ 背景: ${BG_THEMES[bgIdx].name}`;
  });

  function onKeyDown(e) {
    if (paused || destroyed || ctx.isStealth()) return;
    if (e.code === "Space" || e.code === "ArrowUp" || e.code === "KeyW") {
      e.preventDefault();
      doJump();
    } else if (e.code === "ArrowDown" || e.code === "KeyS") {
      e.preventDefault();
      doSlide(true);
    } else if (e.code === "Enter" && gameOver) {
      document.getElementById("btn-restart")?.click();
    }
  }
  function onKeyUp(e) {
    if (e.code === "ArrowDown" || e.code === "KeyS") doSlide(false);
  }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  return {
    undo() {},
    setPaused(nextPaused) {
      const next = Boolean(nextPaused);
      if (destroyed || next === paused) return;
      paused = next;
      if (paused) {
        player.sliding = false;
        stopLoop();
      } else {
        lastTs = 0;
        if (running && !gameOver) startLoop();
      }
    },
    destroy() {
      destroyed = true;
      paused = true;
      running = false;
      stopLoop();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    },
  };
};
