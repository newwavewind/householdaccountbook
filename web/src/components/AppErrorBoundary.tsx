import { Component, type ErrorInfo, type ReactNode } from 'react'
import { isStaleBundleError } from '../pwa/staleBundle'

type Props = {
  children: ReactNode
  /**
   * 값이 바뀌면 오류 화면을 걷고 다시 그린다(예: 주소). 화면 안쪽 경계에서 쓰면
   * 한 화면이 깨져도 다른 탭으로 옮겨 가면 바로 다시 쓸 수 있다.
   */
  resetKey?: string
  /** 'page': 상단 메뉴·하단 탭은 그대로 두고 본문 자리에만 안내를 띄운다 */
  variant?: 'app' | 'page'
}
type State = { error: Error | null; resetKey?: string }

const LAST_ERROR_KEY = 'mj-gaegyeobu-last-render-error-v1'

async function clearAppCaches(): Promise<void> {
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
    if (regs) await Promise.all(regs.map((r) => r.unregister()))
  } catch {
    /* ignore */
  }
}

/**
 * 렌더 중 예외가 나도 빈(하얀) 화면만 남지 않게 복구 UI를 보여 줍니다.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.resetKey) {
      return { resetKey: props.resetKey, error: null }
    }
    return null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[AppErrorBoundary]', error, info.componentStack)
    try {
      localStorage.setItem(
        LAST_ERROR_KEY,
        JSON.stringify({
          message: error.message,
          stack: (error.stack || '').slice(0, 1500),
          componentStack: (info.componentStack || '').slice(0, 1500),
          at: new Date().toISOString(),
        }),
      )
    } catch {
      /* ignore */
    }
  }

  private handleReload = () => {
    window.location.reload()
  }

  private handleReset = () => {
    void clearAppCaches().finally(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('_recover', String(Date.now()))
      window.location.replace(url.toString())
    })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    const stale = isStaleBundleError(error)
    const message = error.message || '알 수 없는 오류'
    const page = this.props.variant === 'page'

    return (
      <div
        role="alert"
        className={
          page
            ? 'mx-auto flex max-w-md flex-col items-center justify-center gap-4 px-6 py-16 text-center'
            : 'flex min-h-dvh flex-col items-center justify-center gap-4 bg-neutral-warm px-6 text-center'
        }
      >
        <p className="text-base font-semibold text-text-primary">
          {stale ? '새 버전이 나왔습니다' : '화면을 불러오지 못했습니다'}
        </p>
        <p className="max-w-sm text-sm text-text-soft">
          {stale
            ? '「다시 시도」를 누르면 새 버전으로 바뀝니다. 입력해 둔 가계부·일정은 그대로 남아 있습니다.'
            : '잠시 생긴 오류일 수 있습니다. 「다시 시도」를 누르고, 그래도 같으면 「캐시 지우고 복구」를 눌러 주세요. 저장된 가계부·일정은 지워지지 않습니다.'}
        </p>
        {!stale ? (
          <p className="max-w-sm break-words rounded-xl border border-border-subtle bg-surface-raised px-3 py-2 text-left text-[11px] leading-snug text-text-soft">
            {message}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={this.handleReload}
            className="rounded-full bg-green-accent px-5 py-2.5 text-sm font-semibold text-on-accent"
          >
            다시 시도
          </button>
          <button
            type="button"
            onClick={this.handleReset}
            className="rounded-full border border-border-strong bg-surface-raised px-5 py-2.5 text-sm font-semibold text-text-primary"
          >
            캐시 지우고 복구
          </button>
        </div>
      </div>
    )
  }
}
