// 作者：Lethe；创建日期：2026-11-30。
import { Marked } from 'marked'
import DOMPurify from 'dompurify'

export type DocumentEntry = { name: string; path: string; directory: boolean; size: number; modified: string }
export type DocumentContent = { name: string; path: string; size: number; modified: string; content: string }
const markdown = new Marked({ async: false, gfm: true })
export const documentRoute = (mode: 'directory' | 'read', path = '') => path ? `documents/${mode}/${encodeURIComponent(path)}` : 'documents'

// 相对链接以当前文档所在目录为基准，允许返回父目录，但不能越过文档根目录。
export function localDocumentLink(href: string, current: string) {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//') || href.includes('\\')) return undefined
  const hashAt = href.indexOf('#')
  const raw = (hashAt < 0 ? href : href.slice(0, hashAt)).split('?')[0] || ''
  try {
    const decoded = decodeURIComponent(raw)
    if (decoded.includes('\\') || decoded.includes(':') || decoded.includes('\0')) return undefined
    const parts = decoded.startsWith('/') ? [] : current.split('/').slice(0, -1)
    if (!decoded) return { path: current, anchor: hashAt < 0 ? '' : decodeURIComponent(href.slice(hashAt + 1)) }
    for (const part of decoded.split('/')) {
      if (!part || part === '.') continue
      if (part === '..') { if (!parts.length) return undefined; parts.pop() }
      else parts.push(part)
    }
    return { path: parts.join('/'), anchor: hashAt < 0 ? '' : decodeURIComponent(href.slice(hashAt + 1)) }
  } catch { return undefined }
}

export function renderDocument(content: string, current: string) {
  const safe = DOMPurify.sanitize(markdown.parse(content, { async: false }) as string, {
    ALLOWED_TAGS: ['h1','h2','h3','h4','h5','h6','p','br','hr','strong','em','del','blockquote','ul','ol','li','pre','code','a','img','table','thead','tbody','tr','th','td','input'],
    ALLOWED_ATTR: ['href','title','src','alt','align','start','type','checked','disabled'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  })
  const body = new DOMParser().parseFromString(safe, 'text/html').body
  const headings: { id: string; title: string; depth: number }[] = [], counts = new Map<string, number>()
  body.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(node => {
    const title = node.textContent || ''
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').trim().replace(/\s/g, '-') || 'section'
    const count = counts.get(slug) || 0; counts.set(slug, count + 1)
    node.id = count ? `${slug}-${count}` : slug
    headings.push({ id: node.id, title, depth: Number(node.tagName[1]) })
  })
  body.querySelectorAll('input').forEach(node => { node.type = 'checkbox'; node.disabled = true })
  body.querySelectorAll('a').forEach(node => {
    const href = node.getAttribute('href') || ''
    if (/^(https?:|mailto:)/i.test(href)) { node.target = '_blank'; node.rel = 'noopener noreferrer'; return }
    const link = localDocumentLink(href, current)
    node.removeAttribute('href')
    if (!link || (!/\.md$/i.test(link.path) && link.path !== current)) return
    node.href = '#' + (link.path === current && link.anchor ? encodeURIComponent(link.anchor) : documentRoute('read', link.path))
    node.dataset.document = link.path; node.dataset.anchor = link.anchor
  })
  body.querySelectorAll('img').forEach(node => {
    const src = node.getAttribute('src') || ''
    const local = localDocumentLink(src, current)
    if (local && /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(local.path)) node.src = '/api/documents/asset?path=' + encodeURIComponent(local.path)
    else if (!/^https?:\/\//i.test(src)) { node.remove(); return }
    node.loading = 'lazy'; node.referrerPolicy = 'no-referrer'
  })
  return { html: body.innerHTML, headings }
}
