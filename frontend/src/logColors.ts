// 作者：Lethe；创建日期：2026-10-16。
export type LogPart = { text: string; style: Record<string, string> }
export type LogLine = { parts: LogPart[]; level: string; newline: boolean }
type AnsiStyle = { foreground?: string; background?: string; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean; inverse?: boolean }

const palette = ['#22352e', '#f07878', '#84ce9c', '#e8c777', '#87b8f0', '#d9a1e8', '#85d1d1', '#dce8e3', '#9aaea3', '#ff9a9a', '#a0e8b2', '#ffe09a', '#a2cbff', '#edbbfa', '#a2ece7', '#ffffff']
function indexedColor(index: number): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return
  if (index < 16) return palette[index]
  if (index >= 232) { const gray = 8 + (index - 232) * 10; return `rgb(${gray},${gray},${gray})` }
  const value = index - 16
  const levels = [0, 95, 135, 175, 215, 255]
  return `rgb(${levels[Math.floor(value / 36)]},${levels[Math.floor(value / 6) % 6]},${levels[value % 6]})`
}
function updateStyle(style: AnsiStyle, parameters: string): AnsiStyle {
  const codes = parameters.split(';').map(value => value === '' ? 0 : Number(value))
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!
    if (code === 0) style = {}
    else if (code === 1) style.bold = true
    else if (code === 2) style.dim = true
    else if (code === 3) style.italic = true
    else if (code === 4) style.underline = true
    else if (code === 7) style.inverse = true
    else if (code === 22) { delete style.bold; delete style.dim }
    else if (code === 23) delete style.italic
    else if (code === 24) delete style.underline
    else if (code === 27) delete style.inverse
    else if (code === 39) delete style.foreground
    else if (code === 49) delete style.background
    else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) style.foreground = palette[code >= 90 ? code - 90 + 8 : code - 30]
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) style.background = palette[code >= 100 ? code - 100 + 8 : code - 40]
    else if (code === 38 || code === 48) {
      const key = code === 38 ? 'foreground' : 'background'
      const mode = codes[++i]
      if (mode === 5) { const color = indexedColor(codes[++i]!); if (color) style[key] = color }
      else if (mode === 2) {
        const rgb = codes.slice(i + 1, i + 4); i += 3
        if (rgb.length === 3 && rgb.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) style[key] = `rgb(${rgb.join(',')})`
      }
    }
  }
  return style
}
function cssStyle(style: AnsiStyle): Record<string, string> {
  const result: Record<string, string> = {}
  if (style.foreground) result.color = style.foreground
  if (style.background) result.backgroundColor = style.background
  if (style.inverse) { result.color = style.background || '#172921'; result.backgroundColor = style.foreground || '#d6e5df' }
  if (style.bold) result.fontWeight = '700'
  if (style.dim) result.opacity = '.65'
  if (style.italic) result.fontStyle = 'italic'
  if (style.underline) result.textDecoration = 'underline'
  return result
}

// 仅解释 ANSI 的颜色和文字样式；光标、清屏、超链接等控制序列不执行。
// 输出始终交给 Vue 文本插值，日志中的 HTML、脚本和链接不能变成可执行内容。
export function colorizeLogs(source: string, colored = true): LogLine[] {
  const text = source.replace(/\r\n?/g, '\n')
  const lines: LogLine[] = []
  let parts: LogPart[] = []
  let buffer = ''
  let style: AnsiStyle = {}
  const csi = /\x1b\[([0-?]*)([ -/]*)([@-~])/y
  function flush() {
    if (buffer) parts.push({ text: buffer, style: colored ? cssStyle(style) : {} })
    buffer = ''
  }
  function finishLine(newline: boolean) {
    flush()
    const header = parts.map(part => part.text).join('').slice(0, 300)
    const level = colored ? header.match(/\b(ERROR|FATAL|SEVERE|WARN|WARNING|INFO|DEBUG|TRACE)\b/)?.[1] || '' : ''
    lines.push({ parts, level: /ERROR|FATAL|SEVERE/.test(level) ? 'error' : /WARN/.test(level) ? 'warn' : level.toLowerCase(), newline })
    parts = []
  }
  for (let i = 0; i < text.length;) {
    const char = text[i]!
    if (char === '\x1b') {
      flush()
      if (text[i + 1] === '[') {
        csi.lastIndex = i
        const match = csi.exec(text)
        // 流式数据的末尾可能只有半条控制序列，下次收到完整内容时重新解析。
        if (!match) { if (/^\x1b\[[0-?]*[ -/]*$/.test(text.slice(i))) break; i += 2; continue }
        if (match[3] === 'm' && /^[\d;]*$/.test(match[1]!)) style = updateStyle(style, match[1]!)
        i = csi.lastIndex
      } else if (text[i + 1] === ']') {
        const bell = text.indexOf('\x07', i + 2)
        const terminator = text.indexOf('\x1b\\', i + 2)
        const end = bell < 0 ? terminator : terminator < 0 ? bell : Math.min(bell, terminator)
        if (end < 0) break
        i = end + (end === terminator ? 2 : 1)
      } else i += /[()#%]/.test(text[i + 1] || '') ? 3 : 2
    } else if (char === '\n') { finishLine(true); i++ }
    else { if (char === '\t' || char.charCodeAt(0) >= 32 && char !== '\x7f') buffer += char; i++ }
  }
  finishLine(false)
  return lines
}
