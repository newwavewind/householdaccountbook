import type { Transaction } from '../types/transaction'

/** DB·로컬에 객체가 섞여 있어도 문자열 이름만 남김 (객체면 렌더 시 앱이 죽음) */
export function sanitizeMemberNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    let s = ''
    if (typeof item === 'string') s = item.trim()
    else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>
      if (typeof o.name === 'string') s = o.name.trim()
      else if (typeof o.memberName === 'string') s = o.memberName.trim()
    }
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

/** 저장된 순서를 유지하고, 거래에만 있는 이름은 맨 뒤에 추가 */
export function mergeMemberNamesWithTransactions(
  base: unknown,
  transactions: readonly Transaction[],
): string[] {
  const out = sanitizeMemberNames(base)
  const seen = new Set(out)
  for (const t of transactions) {
    const m = typeof t.memberName === 'string' ? t.memberName.trim() : ''
    if (m && !seen.has(m)) {
      seen.add(m)
      out.push(m)
    }
  }
  return out
}

export function sameMemberList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}
