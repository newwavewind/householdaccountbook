/**
 * 운영 고정 도메인 (Cloudflare Worker · 북마크·문서·Supabase Redirect 등록용).
 * 12-09 Vercel → Cloudflare 이전. householdaccountbook.vercel.app 은 이 주소로 넘겨주기만 한다.
 */
export const PRODUCTION_ORIGIN = 'https://mj.bomgichul.com'

export const PRODUCTION_AUTH_CALLBACK = `${PRODUCTION_ORIGIN}/auth/callback`

/** GitHub Pages 거울 배포(.github/workflows/deploy.yml, base /householdaccountbook/) */
export const GITHUB_PAGES_AUTH_CALLBACK =
  'https://newwavewind.github.io/householdaccountbook/auth/callback'

/** Supabase → Authentication → URL Configuration 에 넣을 Redirect URL 목록 */
export const SUPABASE_REDIRECT_URLS = [
  'http://localhost:5173/auth/callback',
  PRODUCTION_AUTH_CALLBACK,
  GITHUB_PAGES_AUTH_CALLBACK,
] as const
