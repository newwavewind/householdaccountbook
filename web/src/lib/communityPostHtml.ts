import DOMPurify from 'dompurify'

/**
 * 커뮤니티 글 본문 HTML 정화.
 *
 * - 앱의 다른 곳(달력 메모 등)이 쓰는 기본 DOMPurify 에 훅이 번지지 않도록 전용 인스턴스를 쓴다.
 * - style 은 편집기가 실제로 만드는 속성(글자색·크기·글꼴 등)만 남긴다. position·배경 그림 등으로
 *   화면 전체를 덮는 글(가짜 로그인 창 등)을 막는다.
 * - class 는 편집기·코드 블록이 쓰는 이름만 남긴다(앱의 Tailwind 클래스로 화면을 덮지 못하게).
 */

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'code', 'pre', 'span', 'div',
  'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'a',
  'img', 'video', 'source', 'iframe',
]

const ALLOWED_ATTR = [
  'href', 'target', 'rel', 'src', 'alt', 'style', 'controls', 'type',
  'data-community-poll', 'data-poll', 'data-community-youtube', 'data-video-id',
  'class', 'allow', 'allowfullscreen', 'title', 'frameborder',
]

/** 편집기가 만드는 style 속성만 */
const ALLOWED_STYLE_PROPS = new Set([
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-align',
  'text-decoration',
  'max-width',
  'border-radius',
])

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_EMBED_SRC_RE = /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}(?:[?#][^\s"'<>]*)?$/

export function isYoutubeVideoId(id: string | null | undefined): id is string {
  return typeof id === 'string' && YOUTUBE_ID_RE.test(id)
}

/** `a; b` 를 따옴표·괄호 안의 `;` 는 건너뛰며 나눈다. */
function splitDeclarations(style: string): string[] {
  const out: string[] = []
  let buf = ''
  let quote: string | null = null
  let depth = 0
  for (const ch of style) {
    if (quote) {
      buf += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      buf += ch
      continue
    }
    if (ch === '(') depth += 1
    if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ';' && depth === 0) {
      out.push(buf)
      buf = ''
      continue
    }
    buf += ch
  }
  out.push(buf)
  return out
}

/** 허용한 CSS 속성만 남긴 style 문자열. 남는 것이 없으면 빈 문자열. */
export function filterCommunityStyle(style: string | null | undefined): string {
  if (!style) return ''
  const kept: string[] = []
  for (const decl of splitDeclarations(style)) {
    const i = decl.indexOf(':')
    if (i <= 0) continue
    const prop = decl.slice(0, i).trim().toLowerCase()
    const value = decl.slice(i + 1).trim()
    if (!value || !ALLOWED_STYLE_PROPS.has(prop)) continue
    if (/url\s*\(|expression\s*\(|javascript:|@import|\\/i.test(value)) continue
    if (value.length > 200) continue
    kept.push(`${prop}: ${value}`)
  }
  return kept.join('; ')
}

/** 편집기·코드 블록이 쓰는 class 만 남긴다. */
export function filterCommunityClass(cls: string | null | undefined): string {
  if (!cls) return ''
  return cls
    .split(/\s+/)
    .filter((c) => /^(community-[a-z0-9-]+|language-[A-Za-z0-9_+-]+)$/.test(c))
    .join(' ')
}

type Purifier = ReturnType<typeof DOMPurify>

let purifier: Purifier | null = null

function getPurifier(): Purifier | null {
  if (purifier) return purifier
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  const p = DOMPurify(window)
  p.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element
    if (typeof el.getAttribute !== 'function') return
    if (el.hasAttribute('style')) {
      const next = filterCommunityStyle(el.getAttribute('style'))
      if (next) el.setAttribute('style', next)
      else el.removeAttribute('style')
    }
    if (el.hasAttribute('class')) {
      const next = filterCommunityClass(el.getAttribute('class'))
      if (next) el.setAttribute('class', next)
      else el.removeAttribute('class')
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer')
      return
    }
    if (el.tagName === 'IFRAME') {
      const src = el.getAttribute('src') ?? ''
      if (!YOUTUBE_EMBED_SRC_RE.test(src)) {
        el.remove()
      }
      return
    }
    if (el.hasAttribute('data-video-id') && !isYoutubeVideoId(el.getAttribute('data-video-id'))) {
      el.removeAttribute('data-video-id')
    }
  })
  purifier = p
  return p
}

/** 본문 저장·표시용 HTML 정화 (XSS 완화) */
export function sanitizeCommunityPostHtml(html: string): string {
  const raw = html ?? ''
  const p = getPurifier()
  if (!p) {
    // DOM 이 없는 환경(서버·시험)에서는 태그를 모두 지운 글자만 돌려준다.
    return raw.replace(/<[^>]*>/g, ' ')
  }
  return String(p.sanitize(raw, { ALLOWED_TAGS, ALLOWED_ATTR }))
}

/**
 * 이미지·스크립트가 실행되지 않는 조각으로 HTML 을 읽는다.
 * (`document.createElement('div').innerHTML = …` 은 화면에 붙이지 않아도 <img onerror> 가 실행된다.)
 */
export function parseInertHtml(html: string): DocumentFragment | null {
  if (typeof document === 'undefined') return null
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  return tpl.content
}

export function isProbablyRichHtml(body: string): boolean {
  const t = body.trim()
  return t.startsWith('<') && /<\/[a-z][\s>]|<br\s*\/?>|<hr\s*\/?>|<img[\s>]/i.test(t)
}

/** 본문 HTML에서 첫 번째 이미지 src 추출 (목록 썸네일용) */
export function extractFirstImageSrc(body: string): string | null {
  const raw = (body ?? '').trim()
  if (!raw) return null
  const frag = parseInertHtml(sanitizeCommunityPostHtml(raw))
  const img = frag?.querySelector('img')
  return img?.getAttribute('src') ?? null
}

/** 목록 미리보기 등용 평문 (스크립트는 sanitize 후 추출) */
export function postBodyToPlainText(body: string): string {
  const raw = (body ?? '').trim()
  if (!raw) return ''
  if (!isProbablyRichHtml(raw)) return raw.replace(/\s+/g, ' ').trim()
  const frag = parseInertHtml(sanitizeCommunityPostHtml(raw))
  if (!frag) {
    return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
  return (frag.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** 글자가 없어도 사진·동영상·투표·유튜브가 있으면 내용이 있는 글로 본다. */
export function postBodyHasContent(body: string): boolean {
  if (postBodyToPlainText(body)) return true
  const raw = (body ?? '').trim()
  if (!raw) return false
  const frag = parseInertHtml(sanitizeCommunityPostHtml(raw))
  if (frag) {
    return Boolean(
      frag.querySelector('img, video, iframe, [data-community-poll], [data-community-youtube]'),
    )
  }
  return /<(img|video|iframe)[\s>]|data-community-(poll|youtube)/i.test(raw)
}
