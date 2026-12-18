// 作者：Lethe；创建日期：2026-12-12。
// 通用展示格式，时间默认保留浏览器当前时区。
export function bytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}
export function time(value?: string, empty = '—', options: Intl.DateTimeFormatOptions = {}) {
  if (!value || value.startsWith('0001')) return empty
  return new Date(value).toLocaleString('zh-CN', { hour12: false, ...options })
}
