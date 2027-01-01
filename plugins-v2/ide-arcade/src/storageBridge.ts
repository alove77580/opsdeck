import type { MatchOutcome } from "./games";

const STATE_KEY = "arcade_state";
const STATS_LS_KEY = "ide_arcade_stats_v1";
const ECONOMY_LS_KEY = "ide_arcade_economy_v1";

/**
 * Keys managed authoritatively by the server economy/stats API when in cloud mode.
 * They must never be uploaded inside `arcade_state` or overwrite the server wallet.
 */
export const EXCLUDED_CLOUD_PROFILE_KEYS = new Set<string>([
  ECONOMY_LS_KEY,
  STATS_LS_KEY,
  "ide_arcade_loan_applied_v1"
]);

export interface GameStatSummary {
  wins: number;
  losses: number;
  draws: number;
  bestScore: number;
  lastPlayedAt: number;
}

export interface MatchRecord {
  id: string;
  game: string;
  title: string;
  outcome: MatchOutcome;
  score: number;
  playedAt: number;
}

export interface LocalStatsStore {
  byGame: Record<string, GameStatSummary>;
  recent: MatchRecord[];
}

let bridgeInstalled = false;
let flushTimer: number | null = null;
let cloudFlushTimer: number | null = null;
let suppressLocalFlush = false;
let cloudProfileChangeHandler: ((prefs: Record<string, string>) => void) | null = null;
const memoryKv: Record<string, string> = {};
let origSetItemRef: ((key: string, value: string) => void) | null = null;
let origRemoveItemRef: ((key: string) => void) | null = null;

/**
 * Writes directly via the unpatched Storage.prototype.setItem so callers (e.g.
 * offline pack save hydration or cloud hydration) never trigger storageBridge hooks.
 */
export function setRawLocalStorageItem(key: string, value: string): void {
  const fn = origSetItemRef ?? Storage.prototype.setItem;
  fn.call(window.localStorage, key, value);
}

/**
 * Removes directly via the unpatched Storage.prototype.removeItem so offline
 * pack switching or account switching never triggers storageBridge hooks.
 */
export function removeRawLocalStorageItem(key: string): void {
  const fn = origRemoveItemRef ?? Storage.prototype.removeItem;
  fn.call(window.localStorage, key);
}

function getPluginStorage() {
  const api = (window as unknown as {
    opsdeckPlugin?: {
      storage?: {
        get: (key: string) => Promise<unknown>;
        set: (key: string, data: unknown) => Promise<unknown>;
      };
    };
  }).opsdeckPlugin;
  return api?.storage ?? null;
}

function shouldSyncKey(key: string): boolean {
  return key.startsWith("ide_");
}

export function isCloudProfileKey(key: string): boolean {
  return shouldSyncKey(key) && !EXCLUDED_CLOUD_PROFILE_KEYS.has(key);
}

export function filterProfilePrefs(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isCloudProfileKey(k) && typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

export function exportProfilePrefs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(memoryKv)) {
    if (isCloudProfileKey(k) && typeof v === "string") {
      out[k] = v;
    }
  }
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && isCloudProfileKey(k)) {
        const v = window.localStorage.getItem(k);
        if (typeof v === "string") out[k] = v;
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function clearProfilePrefsLocal(): void {
  for (const k of Object.keys(memoryKv)) {
    if (isCloudProfileKey(k)) delete memoryKv[k];
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && isCloudProfileKey(k)) keys.push(k);
    }
    for (const k of keys) {
      removeRawLocalStorageItem(k);
    }
  } catch {
    /* ignore */
  }
}

export function applyHydratedPrefs(data: unknown, clearMissing = true): void {
  const clean = filterProfilePrefs(data);
  if (clearMissing) {
    clearProfilePrefsLocal();
  }
  for (const [k, v] of Object.entries(clean)) {
    memoryKv[k] = v;
    try {
      setRawLocalStorageItem(k, v);
    } catch {
      /* ignore */
    }
  }
}

export async function readLegacyArcadeState(): Promise<Record<string, string>> {
  const storage = getPluginStorage();
  if (storage) {
    try {
      const saved = await storage.get(STATE_KEY);
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
          if (shouldSyncKey(k) && typeof v === "string") out[k] = v;
        }
        return out;
      }
    } catch {
      /* ignore */
    }
  }
  return { ...memoryKv };
}

export async function readLegacyEconomyAndStats(): Promise<{
  economy: unknown | null;
  stats: LocalStatsStore | null;
}> {
  const rawState = await readLegacyArcadeState();
  let economy: unknown | null = null;
  let stats: LocalStatsStore | null = null;

  const ecoStr = rawState[ECONOMY_LS_KEY] ?? memoryKv[ECONOMY_LS_KEY];
  if (typeof ecoStr === "string" && ecoStr.trim()) {
    try {
      const parsed = JSON.parse(ecoStr) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        economy = parsed;
      }
    } catch {
      /* ignore invalid legacy JSON */
    }
  }

  const statsStr = rawState[STATS_LS_KEY] ?? memoryKv[STATS_LS_KEY];
  if (typeof statsStr === "string" && statsStr.trim()) {
    try {
      const parsed = JSON.parse(statsStr) as Partial<LocalStatsStore>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const byGame = parsed.byGame && typeof parsed.byGame === "object" ? parsed.byGame : {};
        const recent = Array.isArray(parsed.recent) ? parsed.recent : [];
        if (Object.keys(byGame).length > 0 || recent.length > 0) {
          stats = { byGame, recent };
        }
      }
    } catch {
      /* ignore invalid legacy JSON */
    }
  }

  return { economy, stats };
}

export function setCloudProfileBridge(opts: {
  suppressLocalFlush: boolean;
  onChange: ((prefs: Record<string, string>) => void) | null;
}): void {
  suppressLocalFlush = opts.suppressLocalFlush;
  cloudProfileChangeHandler = opts.onChange;
  if (opts.suppressLocalFlush && flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!opts.onChange && cloudFlushTimer !== null) {
    window.clearTimeout(cloudFlushTimer);
    cloudFlushTimer = null;
  }
}

export function isLocalFlushSuppressed(): boolean {
  return suppressLocalFlush;
}

function scheduleCloudProfileChange(): void {
  const handler = cloudProfileChangeHandler;
  if (!handler) return;
  if (cloudFlushTimer !== null) window.clearTimeout(cloudFlushTimer);
  cloudFlushTimer = window.setTimeout(() => {
    cloudFlushTimer = null;
    if (cloudProfileChangeHandler) {
      cloudProfileChangeHandler(exportProfilePrefs());
    }
  }, 500);
}

function scheduleFlush(): void {
  if (suppressLocalFlush) return;
  const storage = getPluginStorage();
  if (!storage) return;
  if (flushTimer !== null) window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    if (suppressLocalFlush) return;
    storage.set(STATE_KEY, { ...memoryKv }).catch(() => {
      /* ignore transient storage errors */
    });
  }, 150);
}

/**
 * Hydrates all `ide_*` keys (best scores, rules, theme, nickname, local match stats)
 * from `opsdeckPlugin.storage` into `localStorage`, and keeps them synced back across
 * ephemeral plugin origins on restart.
 */
export async function initStorageBridge(): Promise<void> {
  const origSet = Storage.prototype.setItem;
  const origRemove = Storage.prototype.removeItem;
  origSetItemRef = origSet;
  origRemoveItemRef = origRemove;

  const storage = getPluginStorage();
  if (storage) {
    try {
      const saved = await storage.get(STATE_KEY);
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
          if (shouldSyncKey(k) && typeof v === "string") {
            memoryKv[k] = v;
            try {
              origSet.call(window.localStorage, k, v);
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      /* ignore first-run or missing storage */
    }
  } else {
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (k && shouldSyncKey(k)) {
          const v = window.localStorage.getItem(k);
          if (typeof v === "string") memoryKv[k] = v;
        }
      }
    } catch {
      /* ignore */
    }
  }

  if (bridgeInstalled) return;
  bridgeInstalled = true;

  Storage.prototype.setItem = function (this: Storage, key: string, value: string): void {
    origSet.call(this, key, value);
    if (this === window.localStorage && shouldSyncKey(key)) {
      memoryKv[key] = String(value);
      if (suppressLocalFlush) {
        if (isCloudProfileKey(key)) scheduleCloudProfileChange();
      } else {
        scheduleFlush();
      }
    }
  };

  Storage.prototype.removeItem = function (this: Storage, key: string): void {
    origRemove.call(this, key);
    if (this === window.localStorage && shouldSyncKey(key)) {
      delete memoryKv[key];
      if (suppressLocalFlush) {
        if (isCloudProfileKey(key)) scheduleCloudProfileChange();
      } else {
        scheduleFlush();
      }
    }
  };
}

export function loadLocalStats(): LocalStatsStore {
  try {
    const raw = window.localStorage.getItem(STATS_LS_KEY);
    if (!raw) return { byGame: {}, recent: [] };
    const parsed = JSON.parse(raw) as Partial<LocalStatsStore>;
    return {
      byGame: parsed.byGame && typeof parsed.byGame === "object" ? parsed.byGame : {},
      recent: Array.isArray(parsed.recent) ? parsed.recent : []
    };
  } catch {
    return { byGame: {}, recent: [] };
  }
}

export function recordLocalMatch(
  gameKey: string,
  title: string,
  outcome: MatchOutcome,
  score = 0
): LocalStatsStore {
  const store = loadLocalStats();
  const prev: GameStatSummary = store.byGame[gameKey] || {
    wins: 0,
    losses: 0,
    draws: 0,
    bestScore: 0,
    lastPlayedAt: 0
  };
  if (outcome === "win") prev.wins += 1;
  else if (outcome === "loss") prev.losses += 1;
  else prev.draws += 1;
  if (score > prev.bestScore) prev.bestScore = score;
  prev.lastPlayedAt = Date.now();
  store.byGame[gameKey] = prev;

  store.recent.unshift({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    game: gameKey,
    title,
    outcome,
    score,
    playedAt: Date.now()
  });
  if (store.recent.length > 50) store.recent.length = 50;

  if (!suppressLocalFlush) {
    window.localStorage.setItem(STATS_LS_KEY, JSON.stringify(store));
  }
  return store;
}

export function clearLocalStats(): LocalStatsStore {
  const empty: LocalStatsStore = { byGame: {}, recent: [] };
  if (!suppressLocalFlush) {
    window.localStorage.setItem(STATS_LS_KEY, JSON.stringify(empty));
  }
  return empty;
}
