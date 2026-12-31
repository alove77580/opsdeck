import type { CSSProperties } from 'vue'

export const backgroundPalettes = [
  { id: 'morning-relax', name: '晨间放松', mode: 'light', colors: ['#F3D6D2', '#B8DCC8', '#C7E4EE', '#F6E7B5', '#F8FBF5'] },
  { id: 'seaside-calm', name: '海边静心', mode: 'light', colors: ['#7EC8C4', '#A8D4E8', '#F2E2B8', '#E5F4F1', '#FFFFFF'] },
  { id: 'afternoon-aroma', name: '午后香薰', mode: 'light', colors: ['#C4A8E0', '#E8D4F0', '#B7D0B0', '#F6EFE4', '#FFFFFF'] },
  { id: 'morning-bloom', name: '晨间花开', mode: 'light', colors: ['#F6B6C6', '#F3D0C0', '#C9DCC4', '#F8EFE6', '#FFFFFF'] },
  { id: 'night-rest', name: '夜间静栖', mode: 'dark', colors: ['#101614', '#1E2A26', '#8BB8A8', '#E2C48A', '#F0EBE3'] },
  { id: 'deep-sea', name: '深海静心', mode: 'dark', colors: ['#07141A', '#0E2A32', '#3D8B8A', '#7EB8B4', '#E6F2F0'] },
  { id: 'evening-calm', name: '晚间收敛', mode: 'dark', colors: ['#16120F', '#3A2A22', '#D4A574', '#E8C4B0', '#F3EDE6'] },
  { id: 'purple-night', name: '紫夜香薰', mode: 'dark', colors: ['#140E1C', '#2A1B3D', '#8B6BB5', '#C4B0E0', '#F0EAF6'] },
  { id: 'night-sakura', name: '夜樱静栖', mode: 'dark', colors: ['#1A1016', '#3D2433', '#C48B9A', '#E8C4CC', '#F3E6EA'] },
  { id: 'blue-bay', name: '蓝湾清风', mode: 'light', colors: ['#598BFD', '#9AD4CB', '#35B3C9'] },
  { id: 'berry-dream', name: '莓紫轻梦', mode: 'light', colors: ['#945FFA', '#F698B8', '#F7DFD9'] },
  { id: 'apricot-glow', name: '暖杏霞光', mode: 'light', colors: ['#BBADE6', '#FEC96D', '#E2ADB4'] },
  { id: 'clear-blue', name: '澄蓝留白', mode: 'light', colors: ['#598BFD', '#598BFD', '#598BFD'] },
] as const

export type BackgroundPalette = typeof backgroundPalettes[number]

// Shared geometry keeps the picker, CSS fallback and refracted backdrop aligned.
export const backgroundEdgeStops = [
  { color: 0, position: 0, light: 0.54, dark: 0.56 },
  { color: 1, position: 0.24, light: 0.42, dark: 0.42 },
  { color: 2, position: 0.48, light: 0.28, dark: 0.2 },
  { color: 3, position: 0.74, light: 0.12, dark: 0.06 },
  { color: 4, position: 1, light: 0, dark: 0 },
] as const

// Three-color palettes retain their swatches and use a softly tinted center.
function materialColors(palette: BackgroundPalette) {
  const colors = palette.colors
  if (colors.length === 5) return colors
  const center = '#' + [1, 3, 5].map(offset => {
    const channel = parseInt(colors[2].slice(offset, offset + 2), 16)
    return Math.round(255 * 0.88 + channel * 0.12).toString(16).padStart(2, '0')
  }).join('')
  return [colors[0], colors[1], colors[2], colors[2], center] as const
}

export function backgroundGradient(palette: BackgroundPalette) {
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
  const rgb = (hex: string) => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255).join(' ')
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
