import {
  clearDiaryLocalKey,
  clearDiaryPending,
  loadDiaryPending,
  readDiaryLocalRaw,
  saveDiaryPending,
} from '../lib/diaryLocalStorage'
import {
  sameDiaryContent,
  threeWayMergeDiary,
  type DiaryCollectionAdapter,
} from './diarySyncMerge'

export type HouseholdCloudStatus = 'off' | 'loading' | 'ready' | 'error'

export type HouseholdJsonTable =
  | 'household_calendar_memos'
  | 'household_ddays'
  | 'household_calendar_stickers'

export type DiarySyncConfig<T, I> = {
  table: HouseholdJsonTable
  channelPrefix: string
  /** 로그인 전(이 기기만) 저장 키 — 다른 탭 변경 감지·첫 동기화 때 합치기 */
  storageKey: string
  loadLocal: () => T
  saveLocal: (value: T) => void
  parseRemotePayload: (raw: unknown) => T
  toRemotePayload: (value: T) => unknown
  adapter: DiaryCollectionAdapter<T, I>
  empty: () => T
}

export type DiarySyncRow = { payload: unknown; updated_at: string | null }

/** Supabase 와 주고받는 부분만 떼어 둔 것 (시험에서는 가짜로 바꿔 끼움) */
export type DiarySyncBackend = {
  fetchRow: (
    table: HouseholdJsonTable,
    id: string,
  ) => Promise<{ row: DiarySyncRow | null; error: string | null }>
  /** 읽은 뒤 아무도 안 고쳤을 때만 덮어씀. ok=false 면 그사이 다른 기기가 저장한 것 */
  updateIfUnchanged: (
    table: HouseholdJsonTable,
    id: string,
    payload: unknown,
    prevUpdatedAt: string | null,
    nextUpdatedAt: string,
  ) => Promise<{ ok: boolean; error: string | null }>
  insertRow: (
    table: HouseholdJsonTable,
    id: string,
    payload: unknown,
    updatedAt: string,
  ) => Promise<{ ok: boolean; conflict: boolean; error: string | null }>
  subscribe: (table: HouseholdJsonTable, id: string, onChange: () => void) => () => void
}

export type DiarySyncSnapshot<T> = {
  value: T
  cloudStatus: HouseholdCloudStatus
  cloudMessage: string | undefined
  cloudEnabled: boolean
}

const EDIT_DEBOUNCE_MS = 550
const REMOTE_DEBOUNCE_MS = 300
const RETRY_DELAYS_MS = [2000, 5000, 15000, 30000, 60000]
const MAX_WRITE_ATTEMPTS = 6

export function friendlyDiarySyncError(raw: string): string {
  const m = raw.trim()
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(m)) {
    return '인터넷 연결을 확인해 주세요.'
  }
  if (/jwt|expired|invalid token|not authenticated/i.test(m)) {
    return '로그인이 끝났어요. 다시 로그인해 주세요.'
  }
  if (/schema cache|could not find the table/i.test(m)) {
    return '서버가 준비 중이에요.'
  }
  return m || '알 수 없는 오류'
}

type TimerHandle = ReturnType<typeof setTimeout>

/**
 * 가구 단위 다이어리 JSON(일정 메모·디데이·스티커) ↔ Supabase.
 *
 * - 저장할 때마다 클라우드의 지금 값을 다시 읽어 3자 병합한 뒤,
 *   읽은 뒤 아무도 안 고쳤을 때만 씁니다(updated_at 비교). 다른 기기 내용을 덮어쓰지 않습니다.
 * - 못 올린 내용은 가구별로 localStorage 에 보관했다가 연결되면 다시 올립니다.
 * - 실시간 알림·창 다시 보기·인터넷 복구 때 다시 읽습니다.
 */
export class DiarySyncController<T, I> {
  private snap: DiarySyncSnapshot<T>
  private readonly listeners = new Set<() => void>()
  /** undefined: 아직 정하지 않음, null: 이 기기만, 문자열: 가구 id */
  private target: string | null | undefined = undefined
  /** 화면을 떠난 뒤 늦게 들어온 수정도 그 가구에 보관·업로드하려고 기억 */
  private lastCloudHid: string | null = null
  private gen = 0
  /** 마지막으로 확인한 클라우드 값 (null 이면 아직 못 읽음) */
  private base: T | null = null
  /** 첫 동기화에 합친 로그인 전 로컬 원문 (올린 뒤 지움) */
  private legacyRawAtStart: string | null = null
  private syncing = false
  private syncAgain = false
  private debounceTimer: TimerHandle | null = null
  private retryTimer: TimerHandle | null = null
  private retryIndex = 0
  private unsubscribeRemote: (() => void) | null = null
  private removeWindowListeners: (() => void) | null = null
  private readonly cfg: DiarySyncConfig<T, I>
  private readonly getBackend: () => DiarySyncBackend | null

  constructor(cfg: DiarySyncConfig<T, I>, getBackend: () => DiarySyncBackend | null) {
    this.cfg = cfg
    this.getBackend = getBackend
    this.snap = {
      value: safeLoad(cfg),
      cloudStatus: 'off',
      cloudMessage: undefined,
      cloudEnabled: false,
    }
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getSnapshot = (): DiarySyncSnapshot<T> => this.snap

  private emit(partial: Partial<DiarySyncSnapshot<T>>): void {
    this.snap = { ...this.snap, ...partial }
    for (const fn of this.listeners) fn()
  }

  start(): void {
    if (this.removeWindowListeners || typeof window === 'undefined') return
    const onOnline = () => this.requestSync(0)
    const onVisible = () => {
      if (document.visibilityState === 'visible') this.requestSync(0)
    }
    const onStorage = (e: StorageEvent) => {
      if (this.target !== null || e.key !== this.cfg.storageKey) return
      this.emit({ value: safeLoad(this.cfg) })
    }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('storage', onStorage)
    this.removeWindowListeners = () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('storage', onStorage)
    }
  }

  /** 화면을 떠날 때. 못 올린 내용이 있으면 마지막으로 한 번 올려 봅니다. */
  stop(): void {
    this.removeWindowListeners?.()
    this.removeWindowListeners = null
    const flush = typeof this.target === 'string' && this.isDirty()
    this.clearTimers()
    this.unsubscribeRemote?.()
    this.unsubscribeRemote = null
    const hid = this.target
    this.target = undefined
    if (flush && typeof hid === 'string') void this.runSync(hid)
  }

  setTarget(next: string | null): void {
    if (next === this.target) return
    this.gen++
    this.clearTimers()
    this.unsubscribeRemote?.()
    this.unsubscribeRemote = null
    this.retryIndex = 0
    this.target = next
    this.lastCloudHid = next
    this.base = null
    if (next === null) {
      this.legacyRawAtStart = null
      this.emit({
        value: safeLoad(this.cfg),
        cloudStatus: 'off',
        cloudMessage: undefined,
        cloudEnabled: false,
      })
      return
    }
    const { adapter } = this.cfg
    this.legacyRawAtStart = readDiaryLocalRaw(this.cfg.storageKey)
    const legacy = safeLoad(this.cfg)
    const pendingRaw = loadDiaryPending(this.cfg.table, next)
    const pending =
      pendingRaw != null ? this.cfg.parseRemotePayload(pendingRaw) : this.cfg.empty()
    const initial = threeWayMergeDiary(adapter, null, legacy, pending)
    this.emit({
      value: initial,
      cloudStatus: 'loading',
      cloudMessage: undefined,
      cloudEnabled: true,
    })
    const backend = this.getBackend()
    if (backend) {
      try {
        this.unsubscribeRemote = backend.subscribe(this.cfg.table, next, () =>
          this.requestSync(REMOTE_DEBOUNCE_MS),
        )
      } catch {
        this.unsubscribeRemote = null
      }
    }
    this.requestSync(0)
  }

  patch(fn: (prev: T) => T): void {
    const prev = this.snap.value
    const next = fn(prev)
    if (next === prev) return
    this.applyLocalEdit(next)
  }

  setValue(next: T | ((prev: T) => T)): void {
    if (typeof next === 'function') this.patch(next as (prev: T) => T)
    else if (next !== this.snap.value) this.applyLocalEdit(next)
  }

  private applyLocalEdit(next: T): void {
    this.emit({ value: next })
    if (this.target === undefined && this.lastCloudHid) {
      // stop() 뒤(화면을 떠나며 저장한 경우): 그 가구 몫으로 보관하고 바로 올려 봄
      const hid = this.lastCloudHid
      saveDiaryPending(this.cfg.table, hid, this.cfg.toRemotePayload(next))
      void this.runSync(hid)
      return
    }
    const hid = this.target
    if (typeof hid !== 'string') {
      try {
        this.cfg.saveLocal(next)
      } catch {
        /* 저장 공간 부족 등 — 화면은 그대로 둠 */
      }
      return
    }
    saveDiaryPending(this.cfg.table, hid, this.cfg.toRemotePayload(next))
    this.requestSync(EDIT_DEBOUNCE_MS)
  }

  private isDirty(): boolean {
    const { adapter } = this.cfg
    if (this.base === null) return adapter.toMap(this.snap.value).size > 0
    return !sameDiaryContent(adapter, this.snap.value, this.base)
  }

  private clearTimers(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.debounceTimer = null
    this.retryTimer = null
  }

  requestSync(delayMs: number): void {
    const hid = this.target
    if (typeof hid !== 'string') return
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.runSync(hid)
    }, delayMs)
  }

  private scheduleRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    const delay =
      RETRY_DELAYS_MS[Math.min(this.retryIndex, RETRY_DELAYS_MS.length - 1)]!
    this.retryIndex++
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.requestSync(0)
    }, delay)
  }

  /** 시험용: 대기 중인 동기화를 바로 돌리고 끝날 때까지 기다림 */
  async syncNow(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    const hid = this.target
    if (typeof hid === 'string') await this.runSync(hid)
  }

  private async runSync(hid: string): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true
      return
    }
    const backend = this.getBackend()
    const gen = this.gen
    const { adapter, table } = this.cfg
    if (!backend) {
      if (gen === this.gen && this.target === hid) {
        this.emit({
          cloudStatus: 'error',
          cloudMessage: 'Supabase 연결을 만들 수 없어요.',
        })
      }
      return
    }
    this.syncing = true
    try {
      for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
        if (attempt > 0) await sleep(150 * attempt)
        const fetched = await backend.fetchRow(table, hid)
        if (fetched.error) throw new Error(fetched.error)
        if (gen !== this.gen) return
        const row = fetched.row
        const remote =
          row && row.payload != null
            ? this.cfg.parseRemotePayload(row.payload)
            : this.cfg.empty()
        const localSnap = this.snap.value
        const merged = this.normalizeKeepingRefs(
          threeWayMergeDiary(adapter, this.base, localSnap, remote),
        )
        let written = remote
        if (!sameDiaryContent(adapter, merged, remote)) {
          const payload = this.cfg.toRemotePayload(merged)
          const now = new Date().toISOString()
          if (row) {
            const res = await backend.updateIfUnchanged(
              table,
              hid,
              payload,
              row.updated_at,
              now,
            )
            if (res.error) throw new Error(res.error)
            if (!res.ok) continue
          } else {
            const res = await backend.insertRow(table, hid, payload, now)
            if (res.error) throw new Error(res.error)
            if (res.conflict || !res.ok) continue
          }
          written = merged
        }

        this.afterWritten(hid, localSnap, written)
        if (gen !== this.gen) return

        const current = this.snap.value
        let next =
          current === localSnap
            ? merged
            : threeWayMergeDiary(adapter, localSnap, current, merged)
        if (sameDiaryContent(adapter, next, current)) next = current
        this.base = written
        this.retryIndex = 0
        if (this.retryTimer) clearTimeout(this.retryTimer)
        this.retryTimer = null
        if (
          next !== current ||
          this.snap.cloudStatus !== 'ready' ||
          this.snap.cloudMessage !== undefined
        ) {
          this.emit({ value: next, cloudStatus: 'ready', cloudMessage: undefined })
        }
        if (!sameDiaryContent(adapter, next, written)) {
          saveDiaryPending(table, hid, this.cfg.toRemotePayload(next))
          this.requestSync(EDIT_DEBOUNCE_MS)
        }
        return
      }
      throw new Error(
        '다른 기기에서 동시에 저장하고 있거나 저장 권한이 없어요.',
      )
    } catch (e) {
      if (gen === this.gen && this.target === hid) {
        const raw = e instanceof Error ? e.message : String(e)
        if (this.isDirty()) {
          saveDiaryPending(table, hid, this.cfg.toRemotePayload(this.snap.value))
        }
        this.emit({ cloudStatus: 'error', cloudMessage: friendlyDiarySyncError(raw) })
        this.scheduleRetry()
      }
    } finally {
      this.syncing = false
      if (this.syncAgain) {
        this.syncAgain = false
        this.requestSync(0)
      }
    }
  }

  /**
   * 클라우드에서 읽을 때와 같은 꼴로 맞춤(읽을 때 버려지는 잘못된 항목은 빠짐).
   * 이렇게 해야 「써도 읽으면 다른 값」이 되어 끝없이 다시 쓰는 일이 없습니다.
   * 내용이 같은 항목은 원래 객체를 그대로 씁니다.
   */
  private normalizeKeepingRefs(v: T): T {
    const { adapter } = this.cfg
    let normalized: T
    try {
      normalized = this.cfg.parseRemotePayload(
        JSON.parse(JSON.stringify(this.cfg.toRemotePayload(v))) as unknown,
      )
    } catch {
      return v
    }
    const orig = adapter.toMap(v)
    const out = adapter.toMap(normalized)
    let changed = orig.size !== out.size
    for (const [k, item] of out) {
      const o = orig.get(k)
      if (o !== undefined && adapter.fingerprint(o, k) === adapter.fingerprint(item, k)) {
        out.set(k, o)
      } else {
        changed = true
      }
    }
    return changed ? adapter.fromMap(out) : v
  }

  /** 클라우드에 들어간 것이 확인되면 보관해 둔 사본을 지움 */
  private afterWritten(hid: string, localSnap: T, written: T): void {
    const { adapter, table } = this.cfg
    const pendingRaw = loadDiaryPending(table, hid)
    if (pendingRaw != null) {
      const pending = this.cfg.parseRemotePayload(pendingRaw)
      if (sameDiaryContent(adapter, pending, localSnap) || sameDiaryContent(adapter, pending, written)) {
        clearDiaryPending(table, hid)
      }
    }
    // 로그인 전 이 기기에만 있던 내용은 첫 동기화에서 클라우드에 합쳐 올렸으므로 지움
    // (그 사이 로컬 원문이 바뀌었으면 남겨 둠)
    if (this.legacyRawAtStart != null) {
      if (readDiaryLocalRaw(this.cfg.storageKey) === this.legacyRawAtStart) {
        clearDiaryLocalKey(this.cfg.storageKey)
      }
      this.legacyRawAtStart = null
    }
  }
}

function safeLoad<T, I>(cfg: DiarySyncConfig<T, I>): T {
  try {
    return cfg.loadLocal()
  } catch {
    return cfg.empty()
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
