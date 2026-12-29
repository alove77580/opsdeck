declare interface OpsdeckPluginV2 {
  apiVersion: 2;
  storage?: {
    get(key: string): Promise<unknown>;
    set(key: string, data: unknown): Promise<unknown>;
    remove(key: string): Promise<unknown>;
  };
  window?: {
    control(op: 'drag' | 'minimize' | 'maximize' | 'close', extra?: Record<string, unknown>): Promise<unknown>;
    open(windowId: string): Promise<unknown>;
  };
  theme?: {
    set(theme: 'dark' | 'light'): Promise<unknown>;
  };
}

interface Window {
  opsdeckPlugin?: OpsdeckPluginV2;
}
