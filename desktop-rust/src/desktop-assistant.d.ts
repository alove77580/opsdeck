// 作者：Lethe；创建日期：2026-11-17。
interface Window {
  opsdeckAssistant?: {
    role: string
    command(action: string, value?: unknown): Promise<any>
    onEvent(callback: (event: { type: string; name?: string; args?: any[]; method?: string; value?: any }) => void): () => void
  }
}
