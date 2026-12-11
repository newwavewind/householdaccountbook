import { registerSW } from 'virtual:pwa-register'
import { isEditingSomething, isStaleBundleError, shouldAttemptRecovery } from './staleBundle'

const SW_RECOVERY_KEY = 'mj-gaegyeobu-sw-recovery-v1'

async function clearCachesAndUnregister(): Promise<void> {
  try {
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((k) => caches.delete(k)))
    }
  } catch {
    /* ignore */
  }
  try {
    const regs = await navigator.serviceWorker?.getRegistrations()
    if (regs) {
      await Promise.all(regs.map((r) => r.unregister()))
    }
  } catch {
    /* ignore */
  }
}

function readLastRecovery(): number | null {
  try {
    const raw = sessionStorage.getItem(SW_RECOVERY_KEY)
    if (!raw) return null
    // 예전 값 '1' (탭마다 한 번) 도 읽는다 → 시각을 모르므로 지금 막 한 것으로 본다
    if (raw === '1') return Date.now()
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

/**
 * 배포 직후 옛 화면이 지워진 조각(js)을 부르면 모듈 로드 실패 → 빈(하얀) 화면.
 * 캐시·SW 를 비우고 새로고침한다. 같은 탭에서 1분 안에 다시 실패하면 오류 화면에 맡긴다.
 */
function recoverBrokenAssets(): void {
  const now = Date.now()
  if (!shouldAttemptRecovery(readLastRecovery(), now)) return
  try {
    sessionStorage.setItem(SW_RECOVERY_KEY, String(now))
  } catch {
    /* private mode 등 */
  }
  void clearCachesAndUnregister().finally(() => {
    window.location.reload()
  })
}

let reloadPending = false

/**
 * 새 SW 가 켜진 뒤 화면을 새 판으로 바꾼다.
 * 예전에는 vite-plugin-pwa 기본 동작으로 곧바로 새로고침해, 앱으로 돌아오자마자 쓰던 글·입력이
 * 날아갈 수 있었다. 지금은 입력 칸을 쓰는 중이면 앱을 잠시 떠났을 때(화면 숨김) 새로고침한다.
 */
function reloadWhenSafe(): void {
  if (reloadPending) return
  if (document.visibilityState === 'hidden' || !isEditingSomething(document)) {
    window.location.reload()
    return
  }
  reloadPending = true
  const onHidden = () => {
    if (document.visibilityState !== 'hidden') return
    document.removeEventListener('visibilitychange', onHidden)
    window.location.reload()
  }
  document.addEventListener('visibilitychange', onHidden)
}

/**
 * 프로덕션 SW 등록.
 * - autoUpdate: 새 SW 자동 활성화(skipWaiting·clientsClaim)
 * - HTML 은 workbox NetworkOnly (vite.config) 로 늘 최신 index 를 받는다
 * - 앱으로 돌아올 때마다 SW 갱신 확인 → 새 판이 있으면 안전할 때 새로고침
 * - chunk 로드 실패 시 캐시·SW 복구
 */
export function registerAppServiceWorker() {
  if (!import.meta.env.PROD) return

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault()
    recoverBrokenAssets()
  })

  window.addEventListener('unhandledrejection', (event) => {
    if (isStaleBundleError(event.reason)) {
      event.preventDefault()
      recoverBrokenAssets()
    }
  })

  if (!('serviceWorker' in navigator)) return

  registerSW({
    immediate: true,
    onNeedReload: reloadWhenSafe,
    onRegistered(registration) {
      if (!registration) return

      if ('caches' in window) void caches.delete('pages-cache').catch(() => {})

      let lastCheck = 0
      const check = () => {
        // 너무 자주 묻지 않게(탭 전환을 여러 번 해도 1분에 한 번)
        const now = Date.now()
        if (now - lastCheck < 60_000) return
        lastCheck = now
        void registration.update().catch(() => {})
      }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check()
      })
      // 켜 둔 채 오래 쓰는 데스크톱 탭도 새 판을 받도록 한 시간마다 확인
      window.setInterval(check, 60 * 60 * 1000)
    },
  })
}
