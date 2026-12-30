import { GAMES_BY_KEY, type GameManifestItem } from "./games";

export interface LegacyGameInstance {
  destroy?: () => void;
  undo?: () => void;
  onThemeChange?: (theme: string) => void;
  onRemoteAction?: (payload: unknown, actionType?: string) => void;
  setPaused?: (paused: boolean) => void;
}

export type LegacyGamesRegistry = Record<string, ((...args: unknown[]) => unknown) | undefined>;

declare global {
  interface Window {
    Games?: LegacyGamesRegistry;
  }
}

const loadedScripts = new Map<string, Promise<void>>();

export function loadGameScript(gameKey: string): Promise<GameManifestItem> {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta) {
    return Promise.reject(new Error(`Unknown game: ${gameKey}`));
  }

  window.Games = window.Games || {};
  if (typeof window.Games[meta.factoryName] === "function") {
    return Promise.resolve(meta);
  }

  const src = `./games/${meta.script}`;
  let pending = loadedScripts.get(src);
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        loadedScripts.delete(src);
        reject(new Error(`加载游戏模块失败: ${src}`));
      };
      document.head.appendChild(script);
    });
    loadedScripts.set(src, pending);
  }

  return pending.then(() => {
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
