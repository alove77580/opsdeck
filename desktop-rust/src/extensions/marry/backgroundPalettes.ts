// 作者：Lethe；创建日期：2026-12-31。
// 扩展背景配色纯计算助手：不包含任何内置配色清单，仅消费已安装配色包提供的 palettes 数据。
import type { CSSProperties } from 'vue'

export interface BackgroundPalette {
  id: string
  name: string
  mode: 'light' | 'dark'
  colors: readonly string[]
}

// Shared geometry keeps the picker, CSS fallback and refracted backdrop aligned.
export const backgroundEdgeStops = [
  { color: 0, position: 0, light: 0.54, dark: 0.56 },
  { color: 1, position: 0.24, light: 0.42, dark: 0.42 },
  { color: 2, position: 0.48, light: 0.28, dark: 0.2 },
  { color: 3, position: 0.74, light: 0.12, dark: 0.06 },
  { color: 4, position: 1, light: 0, dark: 0 },
] as const

// Three-color palettes retain their swatches and use a softly tinted center.
function materialColors(palette: BackgroundPalette): readonly [string, string, string, string, string] {
  const colors = palette.colors
  if (colors.length >= 5) return [colors[0], colors[1], colors[2], colors[3], colors[4]]
  const base = colors[2] || colors[0] || '#ffffff'
  const center = '#' + [1, 3, 5].map(offset => {
    const channel = parseInt(base.slice(offset, offset + 2), 16) || 255
    return Math.round(255 * 0.88 + channel * 0.12).toString(16).padStart(2, '0')
  }).join('')
  return [colors[0] || base, colors[1] || base, base, base, center]
}

export function backgroundGradient(palette: BackgroundPalette): string {
  const colors = materialColors(palette)
  const base = palette.mode === 'dark'
    ? `color-mix(in srgb, ${colors[0]} 70%, ${colors[1]})`
    : `color-mix(in srgb, ${colors[4]} 68%, ${colors[1]})`
  const stops = backgroundEdgeStops.map(stop => {
    const alpha = Math.round(stop[palette.mode] * 255).toString(16).padStart(2, '0')
    return `${colors[stop.color]}${alpha} calc(var(--background-inset, 46%) * ${stop.position})`
  })
  const edges = ['bottom', 'left', 'top', 'right'].map(direction => `linear-gradient(to ${direction}, ${stops.join(', ')})`)
  return [...edges, `linear-gradient(${base}, ${base})`].join(', ')
}

export function backgroundPaletteStyle(palette?: BackgroundPalette): CSSProperties {
  if (!palette) return {}
  const colors = materialColors(palette)
  const rgb = (hex: string) => [1, 3, 5].map(offset => (parseInt(hex.slice(offset, offset + 2), 16) || 0) / 255).join(' ')
  return {
    '--desktop-background': backgroundGradient(palette),
    '--background-chart-start': palette.mode === 'dark' ? colors[2] : colors[0],
    '--background-chart-end': palette.mode === 'dark' ? colors[3] : colors[2],
    '--background-chart-mid': palette.mode === 'dark'
      ? `color-mix(in srgb, ${colors[2]} 60%, ${colors[3]})`
      : colors[1],
    '--background-chart-glow': colors[3],
    '--background-inset': 'min(46vw, 46vh)',
    '--liquid-environment-aqua': rgb(colors[0]),
    '--liquid-environment-lilac': rgb(colors[1]),
    '--liquid-palette-mid': rgb(colors[2]),
    '--liquid-environment-warm': rgb(colors[3]),
    '--liquid-environment-base': rgb(colors[4]),
  }
}
