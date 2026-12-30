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

function loadScriptOnce(src: string, errLabel: string): Promise<void> {
  let pending = loadedScripts.get(src);
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        loadedScripts.delete(src);
        reject(new Error(`${errLabel}: ${src}`));
      };
      document.head.appendChild(script);
    });
    loadedScripts.set(src, pending);
  }
  return pending;
}

function loadStyleOnce(href: string): Promise<void> {
  let pending = loadedStyles.get(href);
  if (!pending) {
    pending = new Promise<void>((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = () => resolve();
      link.onerror = () => {
        // 样式加载失败不阻断游戏启动，仅允许后续重试
        loadedStyles.delete(href);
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

  window.Games = window.Games || {};

  // 公共音效模块允许失败降级，不阻断任何游戏加载
  const sfxReady = loadScriptOnce("./games/shared/gameSfx.js", "加载公共音效模块失败").catch(() => undefined);
  const styleReady = meta.style ? loadStyleOnce(`./games/styles/${meta.style}`) : Promise.resolve();

  const gameReady =
    typeof window.Games[meta.factoryName] === "function"
      ? Promise.resolve()
      : loadScriptOnce(`./games/${meta.script}`, "加载游戏模块失败");

  return Promise.all([sfxReady, styleReady, gameReady]).then(() => {
    if (typeof window.Games?.[meta.factoryName] !== "function") {
      throw new Error(`游戏工厂函数缺失: window.Games.${meta.factoryName}`);
    }
    return meta;
  });
}

export function generateGameInitData(gameKey: string): unknown {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta?.initGenerator) return null;
  const fn = window.Games?.[meta.initGenerator];
  return typeof fn === "function" ? fn() : null;
}
