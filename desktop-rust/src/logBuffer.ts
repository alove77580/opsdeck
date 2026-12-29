// 作者：Lethe；创建日期：2026-11-30。
export const MAX_LOG_CHARACTERS = 200000
export const MAX_LOG_LINES = 2000

// 同时限制字符和行数，避免大量短行把有限文本扩展成数十万个 DOM 节点。
export function limitLogText(text: string, characters = MAX_LOG_CHARACTERS, lines = MAX_LOG_LINES): string {
  let result = text.slice(-characters)
  if (result.charCodeAt(0) >= 0xdc00 && result.charCodeAt(0) <= 0xdfff) result = result.slice(1)
  let end = result.length - (result.endsWith('\n') ? 2 : 1)
  for (let count = 0; count < lines; count++) {
    if (end < 0) return result
    const newline = result.lastIndexOf('\n', end)
    if (newline < 0) return result
    if (count === lines - 1) return result.slice(newline + 1)
    end = newline - 1
  }
  return result
}
