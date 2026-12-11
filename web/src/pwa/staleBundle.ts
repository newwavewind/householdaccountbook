/** 새 배포 뒤 옛 화면 조각(js·css)을 못 받아 생기는 오류인지 */
export function isStaleBundleError(error: unknown): boolean {
  const msg =
    error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '')
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Loading chunk [\w-]+ failed/i.test(msg) ||
    /ChunkLoadError/i.test(msg) ||
    /Unable to preload CSS/i.test(msg) ||
    /Expected a JavaScript(-or-Wasm)? module script/i.test(msg)
  )
}

/**
 * 같은 탭에서 자동 복구(캐시 비우고 새로고침)를 너무 자주 하지 않게 한다.
 * 예전에는 탭마다 한 번뿐이라, 하루 두 번 배포하면 두 번째에는 하얀 화면에 머물렀다.
 * 마지막 복구에서 `minGapMs` 가 지났으면 다시 허락한다(같은 오류로 무한 새로고침은 막음).
 */
export function shouldAttemptRecovery(
  lastAttemptAt: number | null,
  now: number,
  minGapMs = 60_000,
): boolean {
  if (lastAttemptAt === null || !Number.isFinite(lastAttemptAt)) return true
  return now - lastAttemptAt >= minGapMs
}

/** 입력 중인 칸이 있으면 화면을 새로 고치지 않는다(쓰던 글이 날아가지 않게). */
export function isEditingSomething(doc: Document | undefined): boolean {
  if (!doc) return false
  const el = doc.activeElement as HTMLElement | null
  if (!el || el === doc.body) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA') return true
  if (tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file'].includes(type)
  }
  return el.isContentEditable === true
}
