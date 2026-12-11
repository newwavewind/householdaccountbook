/**
 * 다이어리(일정 메모·디데이·스티커) 동기화용 3자 병합.
 *
 * - base   : 마지막으로 확인한 클라우드 상태 (없으면 빈 값 = 첫 동기화, 합집합)
 * - local  : 이 기기에서 보고 있는 값 (base 이후 이 기기에서 고친 것 포함)
 * - remote : 지금 클라우드에 있는 값
 *
 * 항목마다
 * - 양쪽에 다 있으면: 한쪽만 바뀌었으면 바뀐 쪽, 둘 다 바뀌었으면 updatedAt 이 늦은 쪽(같으면 이 기기)
 * - 이 기기에만 있으면: base 에 있었고 이 기기에서 안 바뀌었으면 다른 기기가 지운 것 → 지움, 아니면 남김
 * - 클라우드에만 있으면: base 에 있었고 클라우드에서 안 바뀌었으면 이 기기가 지운 것 → 지움, 아니면 남김
 *
 * 「바뀌었는지」는 updatedAt 이 아니라 내용(정규화한 지문)으로 봅니다.
 * 기기마다 시계가 달라도 지운 것이 되살아나거나 고친 것이 사라지지 않게 하려는 것입니다.
 */
export type DiaryCollectionAdapter<T, I> = {
  toMap: (value: T) => Map<string, I>
  fromMap: (map: Map<string, I>) => T
  /** 최근 수정 시각(ISO) */
  stamp: (item: I) => string
  /** 정규화한 내용 지문 — 같은 내용이면 객체가 달라도 같은 문자열 */
  fingerprint: (item: I, key: string) => string
}

/** 키 순서와 상관없는 JSON 문자열 (undefined 는 빠짐) */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    return JSON.stringify(v) ?? 'null'
  }
  if (Array.isArray(v)) {
    return `[${v.map((x) => (x === undefined ? 'null' : stableStringify(x))).join(',')}]`
  }
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
}

export function threeWayMergeDiary<T, I>(
  adapter: DiaryCollectionAdapter<T, I>,
  base: T | null,
  local: T,
  remote: T,
): T {
  const b = base ? adapter.toMap(base) : new Map<string, I>()
  const l = adapter.toMap(local)
  const r = adapter.toMap(remote)
  const out = new Map<string, I>()
  const keys = new Set<string>([...l.keys(), ...r.keys()])
  for (const k of keys) {
    const li = l.get(k)
    const ri = r.get(k)
    const bi = b.get(k)
    const fpB = bi !== undefined ? adapter.fingerprint(bi, k) : null
    if (li !== undefined && ri !== undefined) {
      const fpL = adapter.fingerprint(li, k)
      const fpR = adapter.fingerprint(ri, k)
      if (fpL === fpR) {
        out.set(k, li)
        continue
      }
      const localChanged = fpB === null || fpL !== fpB
      const remoteChanged = fpB === null || fpR !== fpB
      if (!localChanged) out.set(k, ri)
      else if (!remoteChanged) out.set(k, li)
      else out.set(k, adapter.stamp(ri) > adapter.stamp(li) ? ri : li)
      continue
    }
    if (li !== undefined) {
      const removedRemotely = fpB !== null && adapter.fingerprint(li, k) === fpB
      if (!removedRemotely) out.set(k, li)
      continue
    }
    if (ri !== undefined) {
      const removedLocally = fpB !== null && adapter.fingerprint(ri, k) === fpB
      if (!removedLocally) out.set(k, ri)
    }
  }
  return adapter.fromMap(out)
}

/** 두 값이 내용상 같은지 (순서 무시) */
export function sameDiaryContent<T, I>(
  adapter: DiaryCollectionAdapter<T, I>,
  a: T,
  b: T,
): boolean {
  if (a === b) return true
  const ma = adapter.toMap(a)
  const mb = adapter.toMap(b)
  if (ma.size !== mb.size) return false
  for (const [k, x] of ma) {
    const y = mb.get(k)
    if (y === undefined) return false
    if (x === y) continue
    if (adapter.fingerprint(x, k) !== adapter.fingerprint(y, k)) return false
  }
  return true
}

/** id 를 가진 목록(디데이·스티커)용 어댑터 */
export function listAdapter<I extends { id: string; updatedAt: string }>(
  normalize: (item: I) => unknown,
): DiaryCollectionAdapter<I[], I> {
  return {
    toMap: (list) => {
      const m = new Map<string, I>()
      for (const it of list) {
        const prev = m.get(it.id)
        if (!prev || it.updatedAt >= prev.updatedAt) m.set(it.id, it)
      }
      return m
    },
    fromMap: (m) =>
      [...m.values()].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)),
    stamp: (it) => it.updatedAt,
    fingerprint: (it) => stableStringify(normalize(it)),
  }
}

/** 날짜 키 객체(일정 메모)용 어댑터 */
export function recordAdapter<I extends { updatedAt: string }>(
  normalize: (item: I, key: string) => unknown,
): DiaryCollectionAdapter<Record<string, I>, I> {
  return {
    toMap: (rec) => new Map(Object.entries(rec)),
    fromMap: (m) => {
      const out: Record<string, I> = {}
      for (const k of [...m.keys()].sort()) out[k] = m.get(k)!
      return out
    },
    stamp: (it) => it.updatedAt,
    fingerprint: (it, key) => stableStringify(normalize(it, key)),
  }
}
