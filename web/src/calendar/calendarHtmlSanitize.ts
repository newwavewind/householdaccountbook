import DOMPurify from 'dompurify'

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'span',
  'mark',
  'ul',
  'ol',
  'li',
  'img',
]
const ALLOWED_ATTR = ['style', 'class', 'data-color', 'color', 'src', 'alt']

/** 편집기가 만드는 글꼴·색·크기만 남김 (position·z-index·배경 그림 등으로 화면을 덮는 것 차단) */
const TEXT_STYLE_PROPS = new Set([
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'text-align',
])
const IMG_STYLE_PROPS = new Set(['max-width', 'width', 'height', 'border-radius'])
/** 편집기가 붙이는 class 만 허용 */
const ALLOWED_CLASSES = new Set(['list-disc', 'pl-5', 'space-y-0.5'])

export function filterInlineStyle(style: string, isImg: boolean): string {
  const out: string[] = []
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':')
    if (i <= 0) continue
    const prop = decl.slice(0, i).trim().toLowerCase()
    const value = decl.slice(i + 1).trim()
    if (!value) continue
    if (!TEXT_STYLE_PROPS.has(prop) && !(isImg && IMG_STYLE_PROPS.has(prop))) continue
    if (/url\s*\(|expression\s*\(|@import|\\|[<>]/i.test(value)) continue
    out.push(`${prop}: ${value}`)
  }
  return out.join('; ')
}

export function filterClassList(cls: string): string {
  return cls
    .split(/\s+/)
    .filter((c) => ALLOWED_CLASSES.has(c))
    .join(' ')
}

type Purifier = ReturnType<typeof DOMPurify>
let purifier: Purifier | null | undefined

function getPurifier(): Purifier | null {
  if (purifier !== undefined) return purifier
  if (typeof window === 'undefined') {
    purifier = null
    return purifier
  }
  // 전역 DOMPurify(커뮤니티 글 등)에 영향을 주지 않도록 따로 만든 것에만 걸어 둠
  const p = DOMPurify(window)
  p.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'style') {
      const v = filterInlineStyle(data.attrValue, node.nodeName === 'IMG')
      if (v) data.attrValue = v
      else data.keepAttr = false
    } else if (data.attrName === 'class') {
      const v = filterClassList(data.attrValue)
      if (v) data.attrValue = v
      else data.keepAttr = false
    }
  })
  purifier = p
  return purifier
}

function sanitizeRich(raw: string): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return ''
  try {
    const p = getPurifier()
    if (!p) throw new Error('no DOM')
    return p.sanitize(s, { ALLOWED_TAGS, ALLOWED_ATTR })
  } catch {
    return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  }
}

/** 일정 제목·메모 HTML (Tiptap 출력) — 허용 태그만 남김 */
export function sanitizeCalendarEventHtml(raw: string): string {
  return sanitizeRich(raw)
}

/** 스티커 메모 (리스트·이미지 data URL 허용) */
export function sanitizeStickyNoteHtml(raw: string): string {
  return sanitizeRich(raw)
}

/**
 * 스크립트·그림 불러오기가 일어나지 않는 문서에서 HTML 을 읽음.
 * (document.createElement('div').innerHTML 은 <img onerror> 가 실행될 수 있음)
 */
function inertBody(html: string): HTMLElement | null {
  if (typeof DOMParser === 'undefined') return null
  try {
    return new DOMParser().parseFromString(html, 'text/html').body
  } catch {
    return null
  }
}

/** 달력 칸·목록용 미리보기(짧게) */
export function htmlToPlainLine(html: string | undefined): string {
  const t = htmlToPlain(html)
  if (!t) return ''
  return t.length > 80 ? `${t.slice(0, 79)}…` : t
}

export function htmlToPlain(html: string | undefined): string {
  if (!html?.trim()) return ''
  const body = inertBody(html)
  if (body) return body.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 달력 칸 배경용 — 첫 번째 img src (http(s) 또는 data:image만) */
export function extractFirstImageSrc(html: string | undefined): string | null {
  if (!html?.trim()) return null
  const m = /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(html)
  const src = m?.[1]?.trim()
  if (!src) return null
  if (!/^https?:\/\//i.test(src) && !/^data:image\//i.test(src)) return null
  return src
}

/** 미리보기·오버레이 텍스트용 — img 태그 제거 */
export function htmlWithoutImages(html: string): string {
  return html.replace(/<img\b[^>]*>/gi, '').trim()
}

export type HtmlPreviewTypography = {
  fontFamily?: string
  fontSize?: string
}

function parseInlineTypography(style: string): HtmlPreviewTypography {
  const fontFamily = /font-family:\s*([^;]+)/i
    .exec(style)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '')
  const fontSize = /font-size:\s*([^;]+)/i.exec(style)?.[1]?.trim()
  const out: HtmlPreviewTypography = {}
  if (fontFamily) out.fontFamily = fontFamily
  if (fontSize) out.fontSize = fontSize
  return out
}

/** 일정 HTML에서 첫 글꼴·글자 크기 (달력 칸 미리보기용) */
export function extractHtmlPreviewTypography(
  html: string | undefined,
): HtmlPreviewTypography {
  const raw = html?.trim()
  if (!raw) return {}

  const safe = sanitizeCalendarEventHtml(raw)

  const root = inertBody(safe)
  if (root) {
    const styled = root.querySelectorAll('[style]')
    for (const el of styled) {
      const attr = el.getAttribute('style')
      if (!attr) continue
      const parsed = parseInlineTypography(attr)
      if (parsed.fontFamily || parsed.fontSize) return parsed
    }
  }

  const fromAttr = parseInlineTypography(safe)
  if (fromAttr.fontFamily || fromAttr.fontSize) return fromAttr

  return {}
}
