// 公共游戏音效工具（纯 WebAudio 合成 + 可选本地 CC0 音频采样），零外部依赖，兼容离线 .opsp 包。
// 当主引擎 window.GameAudio 就绪时自动委托，保持单 AudioContext 并保留合成兜底配方。
(function () {
  if (window.GameSfx) return;

  let audioCtx = null;
  const bufferCache = new Map();
  const loadingMap = new Map();
  let noiseBuffer = null;
  let noiseCtx = null;

  const SAMPLE_URLS = {
    chessMove: ["./assets/sfx/chess_move.mp3"],
    chessCapture: ["./assets/sfx/chess_capture.mp3"],
  };

  function getCtx() {
    if (typeof window === "undefined") return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx || audioCtx.state === "closed") {
      try {
        audioCtx = new Ctor();
        noiseBuffer = null;
        noiseCtx = null;
      } catch {
        return null;
      }
    }
    return audioCtx;
  }

  function unlock() {
    if (window.GameAudio && typeof window.GameAudio.unlock === "function") {
      window.GameAudio.unlock();
      return;
    }
    const c = getCtx();
    if (c && c.state === "suspended") {
      c.resume().catch(() => {});
    }
  }

  function getNoiseBuffer(c) {
    if (noiseBuffer && noiseCtx === c) return noiseBuffer;
    const len = Math.floor(c.sampleRate * 0.45);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBuffer = buf;
    noiseCtx = c;
    return buf;
  }

  function tone(c, dest, gainScale, freq, start, dur, gainPeak, wave, endFreq) {
    const now = c.currentTime + start;
    const osc = c.createOscillator();
    const g = c.createGain();
    const peak = Math.max(0.0001, gainPeak * gainScale);
    osc.type = wave || "sine";
    osc.frequency.setValueAtTime(freq, now);
    if (typeof endFreq === "number") {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + dur);
    }
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  function noiseHit(c, dest, gainScale, start, dur, gainPeak, filterType, filterFreq, q) {
    const now = c.currentTime + start;
    const src = c.createBufferSource();
    src.buffer = getNoiseBuffer(c);
    const filter = c.createBiquadFilter();
    filter.type = filterType || "bandpass";
    filter.frequency.setValueAtTime(filterFreq || 1200, now);
    if (q) filter.Q.setValueAtTime(q, now);
    const g = c.createGain();
    const peak = Math.max(0.0001, gainPeak * gainScale);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  function tryLoadSample(name) {
    if (bufferCache.has(name)) return Promise.resolve(bufferCache.get(name));
    if (loadingMap.has(name)) return loadingMap.get(name);
    const urls = SAMPLE_URLS[name];
    if (!urls || !urls.length || typeof fetch !== "function") {
      bufferCache.set(name, null);
      return Promise.resolve(null);
    }
    const c = getCtx();
    if (!c) return Promise.resolve(null);

    const p = (async () => {
      for (const url of urls) {
        try {
          const resp = await fetch(url);
          if (!resp.ok) continue;
          const arr = await resp.arrayBuffer();
          const decoded = await c.decodeAudioData(arr);
          bufferCache.set(name, decoded);
          return decoded;
        } catch {
          // 尝试下一个格式，失败则回退合成音效
        }
      }
      bufferCache.set(name, null);
      return null;
    })();
    loadingMap.set(name, p);
    return p;
  }

  function playSample(c, buf, gainPeak) {
    const src = c.createBufferSource();
    src.buffer = buf;
    const g = c.createGain();
    g.gain.setValueAtTime(gainPeak || 0.45, c.currentTime);
    src.connect(g);
    g.connect(c.destination);
    src.start(c.currentTime);
  }

  function playSynth(name, c, destOverride, gainScaleOverride) {
    if (!c) return;
    const dest = destOverride || c.destination;
    const gs =
      typeof gainScaleOverride === "number" && Number.isFinite(gainScaleOverride)
        ? Math.max(0, gainScaleOverride)
        : 1;
    if (gs <= 0) return;

    switch (name) {
      case "stonePlace":
        // 清脆玉石/木板敲击声
        noiseHit(c, dest, gs, 0, 0.028, 0.24, "bandpass", 2400, 3.2);
        tone(c, dest, gs, 920, 0, 0.045, 0.09, "triangle", 360);
        tone(c, dest, gs, 220, 0, 0.055, 0.06, "sine", 110);
        break;
      case "chessMove":
        // 沉稳木棋落盘声
        noiseHit(c, dest, gs, 0, 0.045, 0.28, "lowpass", 1500, 1.5);
        tone(c, dest, gs, 260, 0, 0.075, 0.14, "triangle", 95);
        tone(c, dest, gs, 640, 0.002, 0.032, 0.07, "sine", 280);
        break;
      case "chessCapture":
        // 重击吃子双声
        noiseHit(c, dest, gs, 0, 0.055, 0.34, "bandpass", 1800, 1.8);
        tone(c, dest, gs, 320, 0, 0.09, 0.17, "triangle", 85);
        noiseHit(c, dest, gs, 0.032, 0.04, 0.18, "highpass", 1400);
        tone(c, dest, gs, 520, 0.028, 0.05, 0.09, "square", 190);
        break;
      case "chessCheck":
        // 警示“将军”低中双音
        tone(c, dest, gs, 587.33, 0, 0.14, 0.12, "triangle", 540);
        tone(c, dest, gs, 880, 0.09, 0.24, 0.11, "sine", 820);
        break;
      case "cardSelect":
        noiseHit(c, dest, gs, 0, 0.018, 0.08, "highpass", 3200);
        tone(c, dest, gs, 980, 0, 0.024, 0.035, "sine", 1220);
        break;
      case "cardDeal":
        noiseHit(c, dest, gs, 0, 0.04, 0.11, "bandpass", 2800, 1.2);
        break;
      case "cardPlay":
        noiseHit(c, dest, gs, 0, 0.055, 0.24, "bandpass", 1600, 1.4);
        tone(c, dest, gs, 340, 0, 0.06, 0.1, "triangle", 140);
        break;
      case "cardPass":
        tone(c, dest, gs, 260, 0, 0.08, 0.06, "sine", 180);
        break;
      case "cardBomb":
        noiseHit(c, dest, gs, 0, 0.28, 0.38, "lowpass", 920, 1.0);
        tone(c, dest, gs, 165, 0, 0.26, 0.24, "sawtooth", 38);
        tone(c, dest, gs, 90, 0.02, 0.28, 0.22, "sine", 28);
        break;
      case "cardRocket":
        tone(c, dest, gs, 320, 0, 0.22, 0.11, "sawtooth", 1400);
        noiseHit(c, dest, gs, 0.16, 0.32, 0.4, "lowpass", 1200, 1.0);
        tone(c, dest, gs, 190, 0.16, 0.32, 0.25, "sine", 34);
        break;
      case "cardAlert":
        tone(c, dest, gs, 880, 0, 0.08, 0.09, "triangle");
        tone(c, dest, gs, 1174.66, 0.09, 0.1, 0.09, "triangle");
        break;
      case "mjDraw":
        noiseHit(c, dest, gs, 0, 0.026, 0.14, "bandpass", 2600, 2.5);
        tone(c, dest, gs, 740, 0, 0.036, 0.06, "triangle", 480);
        break;
      case "mjDiscard":
        // 麻将清脆碰撞声
        noiseHit(c, dest, gs, 0, 0.038, 0.26, "bandpass", 3100, 2.8);
        tone(c, dest, gs, 1180, 0, 0.042, 0.1, "triangle", 620);
        tone(c, dest, gs, 380, 0, 0.048, 0.08, "sine", 180);
        break;
      case "mjClaim":
        noiseHit(c, dest, gs, 0, 0.04, 0.26, "bandpass", 2900, 2.2);
        tone(c, dest, gs, 523.25, 0, 0.1, 0.09, "triangle");
        tone(c, dest, gs, 783.99, 0.055, 0.16, 0.1, "sine");
        break;
      case "win":
      case "ddz_win":
        tone(c, dest, gs, 523.25, 0, 0.12, 0.1, "triangle");
        tone(c, dest, gs, 659.25, 0.09, 0.12, 0.1, "triangle");
        tone(c, dest, gs, 783.99, 0.18, 0.14, 0.11, "triangle");
        tone(c, dest, gs, 1046.5, 0.27, 0.28, 0.12, "sine");
        break;
      case "lose":
      case "ddz_lose":
        tone(c, dest, gs, 440, 0, 0.14, 0.08, "triangle", 392);
        tone(c, dest, gs, 349.23, 0.12, 0.24, 0.08, "sine", 261.63);
        break;
      default:
        break;
    }
  }

  function shouldSilence(opts) {
    if (!opts) return false;
    try {
      if (typeof opts.isMuted === "function" && opts.isMuted()) return true;
      if (typeof opts.isStealth === "function" && opts.isStealth()) return true;
    } catch {
      return false;
    }
    return false;
  }

  function play(name, opts) {
    if (shouldSilence(opts)) return;
    if (window.GameAudio && typeof window.GameAudio.playSfx === "function") {
      window.GameAudio.playSfx(name, opts);
      return;
    }
    try {
      const c = getCtx();
      if (!c) return;
      if (c.state === "suspended") {
        c.resume().catch(() => {});
      }
      const cached = bufferCache.get(name);
      if (cached) {
        playSample(c, cached, opts && typeof opts.gain === "number" ? opts.gain : 0.42);
        return;
      }
      if (SAMPLE_URLS[name] && !loadingMap.has(name)) {
        tryLoadSample(name);
      }
      playSynth(name, c, c.destination, opts && typeof opts.gain === "number" ? opts.gain : 1);
    } catch {
      // 静音环境或受限 WebView 静默降级
    }
  }

  function preload(names) {
    if (window.GameAudio && typeof window.GameAudio.preload === "function") {
      window.GameAudio.preload(names);
      return;
    }
    const list = Array.isArray(names) ? names : Object.keys(SAMPLE_URLS);
    for (const n of list) {
      if (SAMPLE_URLS[n]) tryLoadSample(n);
    }
  }

  window.GameSfxSynth = { playSynth };
  if (window.GameAudio) {
    window.GameAudio.__synthFallback = playSynth;
  }
  window.GameSfx = { play, unlock, preload };
})();
