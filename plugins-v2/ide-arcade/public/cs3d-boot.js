(() => {
  const OPTS_KEY = 'cs3d_launch_opts';
  const SETTINGS_KEY = 'cs3d_settings';
  const LS_SETTINGS = 'saltline.settings.v1';
  const QUALITY_LIST = [
    { id: 'ultra', label: '极高' },
    { id: 'high', label: '高' },
    { id: 'medium', label: '中' }
  ];

  const plugin = window.opsdeckPlugin;
  const origSetItem = Storage.prototype.setItem;
  let flushTimer = null;

  async function winControl(op) {
    try {
      if (plugin && plugin.window && typeof plugin.window.control === 'function') {
        await plugin.window.control(op);
      } else if (op === 'close') {
        window.close();
      }
    } catch {
      if (op === 'close') window.close();
    }
  }

  function installSettingsBridge() {
    Storage.prototype.setItem = function (key, value) {
      origSetItem.call(this, key, value);
      if (key === LS_SETTINGS && plugin && plugin.storage) {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => {
          try {
            plugin.storage.set(SETTINGS_KEY, JSON.parse(String(value))).catch(() => {});
          } catch { /* ignore invalid json */ }
        }, 200);
      }
    };
  }

  function buildQuery(opts) {
    const p = new URLSearchParams();
    p.set('window', 'cs3d');
    p.set('q', opts.q || 'ultra');
    p.set('dynres', '0');
    if (opts.muted) p.set('noaudio', '1');
    if (opts.autostart) p.set('autostart', '1');
    return './cs3d.html?' + p.toString();
  }

  async function readOpts() {
    const urlParams = new URLSearchParams(location.search);
    let opts = {
      q: urlParams.get('q') || 'ultra',
      muted: urlParams.get('noaudio') === '1',
      autostart: urlParams.get('autostart') === '1'
    };
    if (plugin && plugin.storage) {
      try {
        const stored = await plugin.storage.get(OPTS_KEY);
        if (stored && typeof stored === 'object' && !urlParams.get('override')) {
          if (['ultra', 'high', 'medium'].includes(stored.q)) opts.q = stored.q;
          if (typeof stored.muted === 'boolean') opts.muted = stored.muted;
          if (typeof stored.autostart === 'boolean') opts.autostart = stored.autostart;
        }
      } catch { /* fallback to defaults */ }
      try {
        const settings = await plugin.storage.get(SETTINGS_KEY);
        if (settings && typeof settings === 'object') {
          origSetItem.call(localStorage, LS_SETTINGS, JSON.stringify(settings));
        }
      } catch { /* ignore */ }
    } else if (!urlParams.has('noaudio')) {
      // Browser preview default: office mute on unless explicitly turned off
      opts.muted = true;
    }
    return opts;
  }

  async function saveOptsAndReload(opts) {
    if (plugin && plugin.storage) {
      try {
        await plugin.storage.set(OPTS_KEY, opts);
      } catch { /* ignore */ }
    }
    location.replace(buildQuery(opts) + '&override=1');
  }

  function wireBar(opts) {
    const drag = document.getElementById('cs3d-drag');
    const btnQual = document.getElementById('cs3d-qual');
    const btnMute = document.getElementById('cs3d-mute');
    const btnReload = document.getElementById('cs3d-reload');
    const btnFs = document.getElementById('cs3d-fs');
    const btnMin = document.getElementById('cs3d-min');
    const btnMax = document.getElementById('cs3d-max');
    const btnClose = document.getElementById('cs3d-close');
    const status = document.getElementById('cs3d-status');

    const qInfo = QUALITY_LIST.find((x) => x.id === opts.q) || QUALITY_LIST[0];
    if (btnQual) btnQual.textContent = '画质: ' + qInfo.label;
    if (btnMute) btnMute.textContent = opts.muted ? '🔇 静音' : '🔊 音效';
    if (status) {
      status.textContent = '画质 ' + qInfo.label + ' · ' + (opts.muted ? '办公静音' : '音效开启') + ' · Esc 暂停';
    }

    if (drag) {
      drag.addEventListener('pointerdown', (e) => {
        if (e.button === 0) void winControl('drag');
      });
      drag.addEventListener('dblclick', () => void winControl('maximize'));
    }
    if (btnMin) btnMin.addEventListener('click', () => void winControl('minimize'));
    if (btnMax) btnMax.addEventListener('click', () => void winControl('maximize'));
    if (btnClose) btnClose.addEventListener('click', () => void winControl('close'));
    if (btnReload) btnReload.addEventListener('click', () => void saveOptsAndReload(opts));
    if (btnQual) {
      btnQual.addEventListener('click', () => {
        const idx = Math.max(0, QUALITY_LIST.findIndex((x) => x.id === opts.q));
        const next = QUALITY_LIST[(idx + 1) % QUALITY_LIST.length];
        void saveOptsAndReload({ ...opts, q: next.id });
      });
    }
    if (btnMute) {
      btnMute.addEventListener('click', () => {
        void saveOptsAndReload({ ...opts, muted: !opts.muted });
      });
    }
    if (btnFs) {
      btnFs.addEventListener('click', () => {
        try {
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          } else {
            document.documentElement.requestFullscreen().catch(() => {});
          }
        } catch { /* ignore */ }
      });
    }
    const syncFs = () => {
      document.documentElement.classList.toggle('cs3d-fs', Boolean(document.fullscreenElement));
      if (btnFs) btnFs.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
    };
    document.addEventListener('fullscreenchange', syncFs);
  }

  async function boot() {
    installSettingsBridge();
    const opts = await readOpts();
    // Rewrite location.search synchronously (same origin) before loading engine so it sees q/noaudio/autostart
    try {
      history.replaceState(null, '', buildQuery(opts));
    } catch { /* ignore */ }
    wireBar(opts);

    const script = document.createElement('script');
    script.src = './cs3d-engine.js';
    script.async = false;
    document.body.appendChild(script);
  }

  void boot();
})();
