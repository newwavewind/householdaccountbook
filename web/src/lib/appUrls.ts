/**
 * GitHub Pages 등 `import.meta.env.BASE_URL` 서브패스 배포 시
 * 브라우저 경로·OAuth redirect_to 가 항상 맞도록 URL 조합.
 */

const viteBase = import.meta.env.BASE_URL

/** React Router basename (예: `/householdaccountbook`). 루트 배포면 `undefined`. */
export function routerBasename(): string | undefined {
  const trimmed = viteBase.replace(/\/$/, '')
  return trimmed === '' ? undefined : trimmed
}

/**
 * 라우팅되는 절대 경로 (항상 선행 `/`).
 * @param relativeSlug `auth/callback`, `/foo` 등
 */
export function appPath(relativeSlug: string): string {
  const slug = relativeSlug.replace(/^\//, '')
  const root = viteBase.endsWith('/') ? viteBase : `${viteBase}/`
  if (root === '/') return `/${slug}`
  return `${root.replace(/\/$/, '')}/${slug}`
}

/** 현재 오리진 + vite base 기준 풀 URL (OAuth `redirect_to` 용) */
export function appPublicUrl(relativeSlug: string): string {
  const path = appPath(relativeSlug)
  if (typeof window === 'undefined') return path
  return `${window.location.origin}${path}`
}

/** Supabase Google OAuth 가 돌아올 앱 콜백 주소 */
export function oauthCallbackFullUrl(): string {
  return appPublicUrl('auth/callback')
}

const AUTH_RETURN_KEY = 'mj-gaegyeobu-auth-return-v1'

/**
 * 로그인 뒤 돌아갈 앱 안 경로만 받는다(다른 사이트·로그인 화면 자체는 거절).
 * `/calendar?d=1` 처럼 라우터 기준 경로(베이스 경로 제외)를 쓴다.
 */
export function sanitizeReturnPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim()
  if (!t || t.length > 500) return null
  if (!t.startsWith('/') || t.startsWith('//') || t.startsWith('/\\')) return null
  for (let i = 0; i < t.length; i += 1) {
    if (t.charCodeAt(i) < 0x20) return null
  }
  if (t === '/auth' || t.startsWith('/auth/') || t.startsWith('/auth?')) return null
  return t
}

/** 로그인 버튼을 누른 화면을 기억한다(구글 로그인 왕복 뒤 그 화면으로 돌아가기). */
export function rememberAuthReturnPath(path: unknown): void {
  const safe = sanitizeReturnPath(path)
  try {
    if (safe) sessionStorage.setItem(AUTH_RETURN_KEY, safe)
    else sessionStorage.removeItem(AUTH_RETURN_KEY)
  } catch {
    /* private mode 등 */
  }
}

/** 기억해 둔 경로를 꺼내고 지운다. */
export function takeAuthReturnPath(): string | null {
  try {
    const v = sessionStorage.getItem(AUTH_RETURN_KEY)
    sessionStorage.removeItem(AUTH_RETURN_KEY)
    return sanitizeReturnPath(v)
  } catch {
    return null
  }
}
