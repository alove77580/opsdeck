import { GAMES_BY_KEY, type GameManifestItem } from "./games";

export interface LegacyGameInstance {
  destroy?: () => void;
  undo?: () => void;
  onThemeChange?: (theme: string) => void;
  onRemoteAction?: (payload: unknown, actionType?: string) => void;
  onEconomyChange?: () => void;
  setPaused?: (paused: boolean) => void;
}

export type LegacyGamesRegistry = Record<string, ((...args: unknown[]) => unknown) | undefined>;

declare global {
  interface Window {
    Games?: LegacyGamesRegistry;
  }
}

const loadedScripts = new Map<string, Promise<void>>();
const loadedStyles = new Map<string, Promise<void>>();

function loadScriptOnce(src: string, errLabel: string, gameKey?: string): Promise<void> {
  let pending = loadedScripts.get(src);
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      if (gameKey) script.dataset.gameKey = gameKey;
      script.onload = () => resolve();
      script.onerror = () => {
        loadedScripts.delete(src);
        script.remove();
        reject(new Error(`${errLabel}: ${src}`));
      };
      document.head.appendChild(script);
    });
    loadedScripts.set(src, pending);
  }
  return pending;
}

function loadStyleOnce(href: string, gameKey?: string): Promise<void> {
  let pending = loadedStyles.get(href);
  if (!pending) {
    pending = new Promise<void>((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      if (gameKey) link.dataset.gameKey = gameKey;
      link.onload = () => resolve();
      link.onerror = () => {
        // 样式加载失败不阻断游戏启动，仅允许后续重试
        loadedStyles.delete(href);
        link.remove();
        resolve();
      };
      document.head.appendChild(link);
    });
    loadedStyles.set(href, pending);
  }
  return pending;
}

export function loadGameScript(gameKey: string): Promise<GameManifestItem> {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta) {
    return Promise.reject(new Error(`Unknown game: ${gameKey}`));
  }
  if (meta.packOnly || !meta.script || !meta.factoryName) {
    return Promise.reject(new Error(`该游戏由离线资源包提供（${meta.title}）`));
  }

  const factoryName = meta.factoryName;
  const scriptFile = meta.script;
  window.Games = window.Games || {};

  // 公共音效模块允许失败降级，不阻断任何游戏加载（不打 gameKey 标签，保持全局共享）
  const sfxReady = loadScriptOnce("./games/shared/gameSfx.js", "加载公共音效模块失败").catch(() => undefined);
  const styleReady = meta.style ? loadStyleOnce(`./games/styles/${meta.style}`, gameKey) : Promise.resolve();

  const gameReady =
    typeof window.Games[factoryName] === "function"
      ? Promise.resolve()
      : loadScriptOnce(`./games/${scriptFile}`, "加载游戏模块失败", gameKey);

  return Promise.all([sfxReady, styleReady, gameReady]).then(() => {
    if (typeof window.Games?.[factoryName] !== "function") {
      throw new Error(`游戏工厂函数缺失: window.Games.${factoryName}`);
    }
    return meta;
  });
}

export function unloadGame(gameKey: string): void {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta) return;

  const nodes = document.head.querySelectorAll("script[data-game-key], link[data-game-key]");
  for (const node of nodes) {
    if (node.getAttribute("data-game-key") === gameKey) {
      node.remove();
    }
  }

  if (meta.script) {
    loadedScripts.delete(`./games/${meta.script}`);
  }
  if (meta.style) {
    loadedStyles.delete(`./games/styles/${meta.style}`);
  }

  if (window.Games) {
    if (meta.factoryName) {
      delete window.Games[meta.factoryName];
    }
    if (meta.initGenerator) {
      delete window.Games[meta.initGenerator];
    }
  }
}

export function unloadOtherGames(keepKey: string | null): void {
  for (const gameKey of Object.keys(GAMES_BY_KEY)) {
    if (gameKey === keepKey) continue;
    const meta = GAMES_BY_KEY[gameKey];
    const hasScript = meta.script ? loadedScripts.has(`./games/${meta.script}`) : false;
    const hasStyle = meta.style ? loadedStyles.has(`./games/styles/${meta.style}`) : false;
    const hasFactory = Boolean(
      window.Games &&
        ((meta.factoryName && meta.factoryName in window.Games) ||
          (meta.initGenerator && meta.initGenerator in window.Games))
    );
    if (hasScript || hasStyle || hasFactory) {
      unloadGame(gameKey);
    }
  }

  // 兜底清理可能残留的 tagged 节点
  const tagged = document.head.querySelectorAll("script[data-game-key], link[data-game-key]");
  for (const node of tagged) {
    const key = node.getAttribute("data-game-key");
    if (key && key !== keepKey) {
      node.remove();
    }
  }
}

export function generateGameInitData(gameKey: string): unknown {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta?.initGenerator) return null;
  const fn = window.Games?.[meta.initGenerator];
  return typeof fn === "function" ? fn() : null;
}
