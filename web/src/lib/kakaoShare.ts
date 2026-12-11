/** https://developers.kakao.com/docs/latest/ko/javascript/getting-started */
declare global {
  interface Window {
    Kakao?: {
      init: (key: string) => void
      isInitialized: () => boolean
      Share: { sendDefault: (options: Record<string, unknown>) => void }
    }
  }
}

const SDK_SRC = 'https://t1.kakaocdn.net/kakao_js_sdk/2.7.4/kakao.min.js'

let sdkPromise: Promise<void> | null = null

function loadKakaoSdk(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('no window'))
  }
  if (window.Kakao) return Promise.resolve()
  if (sdkPromise) return sdkPromise
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = SDK_SRC
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => {
      s.remove()
      reject(new Error('카카오 SDK를 불러오지 못했습니다.'))
    }
    document.head.appendChild(s)
  }).catch((e: unknown) => {
    // 실패한 약속을 남겨 두면 네트워크가 돌아와도 다시 시도하지 못한다
    sdkPromise = null
    throw e
  })
  sdkPromise = p
  return p
}

function appSiteUrl(): string {
  if (typeof window === 'undefined') return 'https://localhost'
  return window.location.origin || 'https://localhost'
}

const TEXT_MAX = 2000

/**
 * 카카오톡 공유(텍스트 템플릿). `VITE_KAKAO_JAVASCRIPT_KEY` 없으면 Web Share → 클립보드 순.
 * 카카오 콘솔(앱키 → JavaScript 키)에 현재 사이트 도메인을 등록해야 합니다.
 */
export async function shareTextToKakaoOrFallback(raw: string): Promise<void> {
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text) {
    window.alert('공유할 내용이 없습니다.')
    return
  }

  const clipped = text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text
  const jsKey = (import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY as string | undefined)?.trim()

  if (jsKey) {
    try {
      await loadKakaoSdk()
      const K = window.Kakao
      if (!K) throw new Error('Kakao SDK 없음')
      if (!K.isInitialized()) K.init(jsKey)
      const linkUrl = appSiteUrl()
      K.Share.sendDefault({
        objectType: 'text',
        text: clipped,
        link: {
          mobileWebUrl: linkUrl,
          webUrl: linkUrl,
        },
      })
      return
    } catch {
      // 카카오 SDK 를 못 받으면(광고 차단·네트워크) 아래 휴대폰 공유·복사로 넘어간다
    }
  }

  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({
        title: '가계부 메모',
        text: clipped,
      })
      return
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return
    }
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(clipped)
      window.alert('내용을 복사했습니다. 카카오톡 대화방에 붙여 넣어 보내 주세요.')
      return
    }
  } catch {
    /* fall through */
  }

  window.prompt('이 브라우저에서는 바로 공유할 수 없습니다. 아래 내용을 복사해 보내 주세요.', clipped)
}
