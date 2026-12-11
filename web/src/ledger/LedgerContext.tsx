import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import type { Transaction } from '../types/transaction'
import { isValidTx, parseTransactionsPayload } from '../lib/ledgerValidation'
import { getSupabase, isCloudSyncEnabled, ledgerId } from '../lib/supabaseClient'
import { ledgerBackendMode } from '../lib/ledgerBackend'
import { applyLedgerOp, replayLedgerOps, type LedgerOp } from './ledgerOps'
import {
  mergeMemberNamesWithTransactions,
  sanitizeMemberNames,
} from './memberNames'

const STORAGE_KEY = 'gaegyeobu-ledger-v1'
const PENDING_IMPORT_KEY = 'gaegyeobu-pending-import-v1'
/** PC입력·가져오기 직후, 클라우드/다른 탭의 옛 payload가 줄을 지우지 못하게 잠시 지문 보관 */
const IMPORT_GUARD_KEY = 'gaegyeobu-import-guard-v1'
const IMPORT_GUARD_TTL_MS = 15 * 60 * 1000
const LS_MEMBERS_KEY = 'household-members-v1'

/** 변경 뒤 클라우드에 올리기까지 기다리는 시간 */
const PUSH_DELAY_MS = 550
/** 올리기에 실패한 뒤 다시 시도하기까지 기다리는 시간 (연결이 끊겼을 때 0.5초마다 두드리지 않게) */
const PUSH_RETRY_DELAY_MS = 5000
/** 처음 불러오기에 실패했을 때 저절로 다시 불러오기까지 기다리는 시간 */
const LOAD_RETRY_DELAY_MS = 15_000
const FETCH_TIMEOUT_MS = 12_000

function txFingerprint(t: Transaction): string {
  return `${t.date}|${t.amount}|${t.memo ?? ''}|${t.memberName ?? ''}|${t.cardBrand ?? ''}`
}

function peekPendingImport(): Transaction[] {
  try {
    const raw = localStorage.getItem(PENDING_IMPORT_KEY)
    if (!raw) return []
    return parseTransactionsPayload(JSON.parse(raw))
  } catch {
    return []
  }
}

function hasPendingImport(): boolean {
  try {
    return localStorage.getItem(PENDING_IMPORT_KEY) != null
  } catch {
    return false
  }
}

function removePendingImport() {
  try {
    localStorage.removeItem(PENDING_IMPORT_KEY)
  } catch {
    /* ignore */
  }
}

function peekImportGuard(): Transaction[] {
  try {
    const raw = localStorage.getItem(IMPORT_GUARD_KEY)
    if (!raw) return []
    const g = JSON.parse(raw) as { until?: unknown; txs?: unknown }
    if (typeof g.until !== 'number' || Date.now() > g.until) {
      localStorage.removeItem(IMPORT_GUARD_KEY)
      return []
    }
    return parseTransactionsPayload(g.txs)
  } catch {
    return []
  }
}

function setImportGuard(txs: Transaction[]) {
  if (txs.length === 0) return
  try {
    const byFp = new Map<string, Transaction>()
    for (const t of [...peekImportGuard(), ...txs]) {
      if (!isValidTx(t)) continue
      byFp.set(txFingerprint(t), t)
    }
    localStorage.setItem(
      IMPORT_GUARD_KEY,
      JSON.stringify({
        until: Date.now() + IMPORT_GUARD_TTL_MS,
        txs: [...byFp.values()],
      }),
    )
  } catch {
    /* quota */
  }
}

function mergeFingerprintAdditions(
  base: Transaction[],
  extras: Transaction[],
): Transaction[] {
  if (extras.length === 0) return base
  const existing = new Set(base.map(txFingerprint))
  const additions = extras.filter((t) => !existing.has(txFingerprint(t)))
  if (additions.length === 0) return base
  return [...additions, ...base]
}

/** pending·import-guard 줄을 base에 합칩니다. clear=true 일 때만 pending 키를 제거합니다. */
function mergeWithPending(base: Transaction[], clear: boolean): Transaction[] {
  const pending = peekPendingImport()
  if (clear) removePendingImport()
  return mergeFingerprintAdditions(
    mergeFingerprintAdditions(base, pending),
    peekImportGuard(),
  )
}

function loadFromStorage(): Transaction[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidTx)
  } catch {
    return []
  }
}

function saveToStorage(json: string) {
  try {
    localStorage.setItem(STORAGE_KEY, json)
  } catch {
    /* quota */
  }
}

function saveMembersToStorage(members: string[]) {
  try {
    localStorage.setItem(LS_MEMBERS_KEY, JSON.stringify(members))
  } catch {
    /* ignore */
  }
}

function loadMembersFromStorage(): string[] {
  try {
    const raw = localStorage.getItem(LS_MEMBERS_KEY)
    if (!raw) return []
    return sanitizeMemberNames(JSON.parse(raw))
  } catch {
    return []
  }
}

function errorText(e: unknown, fallback: string): string {
  if (e instanceof Error && e.message) return e.message
  return fallback
}

export type LedgerSyncState =
  | { mode: 'local'; status: 'ready' }
  | { mode: 'local'; status: 'ready'; hint: 'login_required' }
  | {
      mode: 'cloud'
      cloudBackend: 'supabase' | 'prisma'
      status: 'loading' | 'ready' | 'error'
      errorMessage?: string
    }

/** 로그인한 사용자의 가구(household) 조회 상태 */
export type HouseholdStatus = 'idle' | 'loading' | 'ready' | 'error'

type LedgerContextValue = {
  transactions: Transaction[]
  add: (tx: Omit<Transaction, 'id'> & { id?: string }) => void
  bulkAdd: (items: Omit<Transaction, 'id'>[]) => void
  replaceCalendarMonth: (
    calendarYear: number,
    monthIndex: number,
    replacements: Transaction[],
  ) => void
  update: (id: string, patch: Partial<Transaction>) => void
  remove: (id: string) => void
  replaceAll: (list: Transaction[]) => void
  clear: () => void
  syncState: LedgerSyncState
  /** 동기화 오류 뒤 다시 시도 (불러오기 전이면 다시 불러오고, 불러온 뒤면 다시 올림) */
  retrySync: () => void
  /** Supabase Auth UID — 클라이언트·세션이 있으면 장부 백엔드와 무관하게 채움(구성원 동기화용) */
  userId: string | null
  /** 소속 가구 ID. null이면 가구 미설정(또는 아직 조회 중) */
  householdId: string | null
  /** 가구 조회 상태. 'ready' 이면서 householdId가 null일 때만 가구가 없는 것 */
  householdStatus: HouseholdStatus
  householdError: string | null
  retryHousehold: () => void
  /** 가구 설정 완료 후 householdId를 갱신 */
  setHouseholdId: (id: string | null) => void
  /** 가족 구성원 이름 목록 (Supabase에 저장, 크로스 디바이스 동기화) */
  cloudMembers: string[]
  setCloudMembers: Dispatch<SetStateAction<string[]>>
}

const LedgerContext = createContext<LedgerContextValue | null>(null)

type CloudLoad = {
  lid: string
  status: 'loading' | 'ready' | 'error'
  errorMessage?: string
}

type HouseholdLookup = {
  uid: string
  status: 'ready' | 'error'
  errorMessage?: string
}

export function LedgerProvider({ children }: { children: ReactNode }) {
  const backend = ledgerBackendMode()

  /** Supabase 로그인 사용자 UID. null = 비로그인 */
  const [userId, setUserId] = useState<string | null>(null)
  /** 가구 ID (household_members에서 조회). null = 가구 미설정 */
  const [householdId, setHouseholdIdState] = useState<string | null>(null)
  const [householdLookup, setHouseholdLookup] = useState<HouseholdLookup | null>(null)
  const [householdNonce, setHouseholdNonce] = useState(0)
  /** supabase 모드에서 auth 초기 확인이 끝났는지 (클라이언트가 없으면 확인할 것이 없음) */
  const [authReady, setAuthReady] = useState(
    () => backend !== 'supabase' || getSupabase() == null,
  )

  const [transactions, setTransactions] = useState<Transaction[]>(() =>
    // pending 키는 여기서 지우지 않음 — 클라우드 첫 반영(applyPayload) 때 지움
    mergeWithPending(loadFromStorage(), false),
  )
  const transactionsRef = useRef<Transaction[]>(transactions)

  /** 클라우드 불러오기 상태 (supabase: lid=가구 ID, prisma: lid=장부 ID) */
  const [cloudLoad, setCloudLoad] = useState<CloudLoad | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [pushNonce, setPushNonce] = useState(0)

  /** 마지막으로 받은(또는 올린) 원격 장부 JSON */
  const lastRemoteJsonRef = useRef<string | null>(null)
  /** 원격 장부를 한 번이라도 받아 기준이 선 장부 ID. 기준 없이 올리면 남의 기기 데이터를 덮어씀 */
  const baselineLidRef = useRef<string | null>(null)
  /** 아직 클라우드에 올라가지 않은 변경 (원격을 새로 받으면 그 위에 다시 적용) */
  const opsRef = useRef<{ seq: number; op: LedgerOp }[]>([])
  const opSeqRef = useRef(0)
  const opsLidRef = useRef<string | null>(null)
  const recordOpsRef = useRef(backend === 'prisma')
  /** 올리기를 한 줄로 세워, 늦게 끝난 옛 요청이 새 내용을 덮어쓰지 않게 함 */
  const pushChainRef = useRef<Promise<void>>(Promise.resolve())

  const cloudLid: string | null =
    backend === 'prisma'
      ? ledgerId()
      : backend === 'supabase' && authReady && isCloudSyncEnabled() && userId
        ? householdId
        : null

  // ── 바깥에 보여 줄 동기화 상태 (상태값에서 계산) ─────────────────────────
  const syncState = useMemo((): LedgerSyncState => {
    if (backend === 'prisma') {
      const lid = cloudLid ?? ''
      if (cloudLoad?.lid === lid) {
        return {
          mode: 'cloud',
          cloudBackend: 'prisma',
          status: cloudLoad.status,
          errorMessage: cloudLoad.errorMessage,
        }
      }
      return { mode: 'cloud', cloudBackend: 'prisma', status: 'loading' }
    }
    if (backend !== 'supabase' || !authReady || !isCloudSyncEnabled()) {
      return { mode: 'local', status: 'ready' }
    }
    if (!userId || !householdId) {
      return { mode: 'local', status: 'ready', hint: 'login_required' }
    }
    if (cloudLoad?.lid === householdId) {
      return {
        mode: 'cloud',
        cloudBackend: 'supabase',
        status: cloudLoad.status,
        errorMessage: cloudLoad.errorMessage,
      }
    }
    return { mode: 'cloud', cloudBackend: 'supabase', status: 'loading' }
  }, [backend, authReady, userId, householdId, cloudLoad, cloudLid])

  useEffect(() => {
    transactionsRef.current = transactions
  }, [transactions])

  // ── 로그인 사용자가 있을 때(또는 prisma)만 변경을 기록 — 로그아웃하면 버림 ──
  useEffect(() => {
    const record = backend === 'prisma' || (backend === 'supabase' && userId != null)
    recordOpsRef.current = record
    if (!record) opsRef.current = []
  }, [backend, userId])

  // ── 가구가 바뀌면 다른 가구에서 한 변경을 옮기지 않음 ─────────────────────
  useEffect(() => {
    if (!cloudLid) return
    if (opsLidRef.current !== null && opsLidRef.current !== cloudLid) {
      opsRef.current = []
    }
    opsLidRef.current = cloudLid
  }, [cloudLid])

  const commit = useCallback((op: LedgerOp) => {
    if (recordOpsRef.current) {
      opSeqRef.current += 1
      opsRef.current = [...opsRef.current, { seq: opSeqRef.current, op }]
    }
    setTransactions((prev) => applyLedgerOp(prev, op))
  }, [])

  /** 원격 장부를 받아 반영: pending·가져오기 지문을 합치고, 아직 못 올린 변경을 다시 얹음 */
  const applyRemote = useCallback((lid: string, raw: unknown) => {
    const remoteParsed = parseTransactionsPayload(raw)
    const remoteJ = JSON.stringify(remoteParsed)
    const merged = mergeWithPending(remoteParsed, true)
    const next = replayLedgerOps(merged, opsRef.current.map((o) => o.op))
    // 원격 원문 기준 → merge·재적용으로 줄이 바뀌면 push effect가 클라우드에 다시 올림
    lastRemoteJsonRef.current = remoteJ
    baselineLidRef.current = lid
    setTransactions(next)
    saveToStorage(JSON.stringify(next))
  }, [])

  // ── Supabase Auth 세션 — 커뮤니티(Google) 로그인과 동일 클라이언트.
  //    예전에는 VITE_LEDGER_BACKEND=supabase 일 때만 userId 를 넣어, 로컬/Prisma 장부 +
  //    Supabase 로그인 조합에서 userId 가 항상 null → user_family_members 저장/로드가
  //    전부 스킵되고, 로그아웃 시 지운 로컬 캐시만 남아 구성원이 비는 문제가 있었다.
  useEffect(() => {
    const sb = getSupabase()
    if (!sb) return

    let authReadyMarked = false
    const markAuthReady = () => {
      if (authReadyMarked) return
      authReadyMarked = true
      if (backend === 'supabase') setAuthReady(true)
    }

    // iOS Safari 등에서 getSession이 IndexedDB에서 멈추면 authReady가 안 열려
    // 클라우드 동기화 effect가 영구 대기 → 예전엔 전면 흰 오버레이만 남았음
    const AUTH_TIMEOUT_MS = 4000
    const timeoutId = window.setTimeout(() => {
      markAuthReady()
    }, AUTH_TIMEOUT_MS)

    void sb.auth.getSession()
      .then(({ data: { session } }) => {
        window.clearTimeout(timeoutId)
        setUserId(session?.user?.id ?? null)
        markAuthReady()
      })
      .catch(() => {
        window.clearTimeout(timeoutId)
        markAuthReady()
      })

    const { data: { subscription } } = sb.auth.onAuthStateChange((_evt, session) => {
      window.clearTimeout(timeoutId)
      setUserId(session?.user?.id ?? null)
      if (!session) {
        setHouseholdIdState(null)
        if (backend === 'supabase') {
          // 로그아웃: 클라우드 기준을 버리고, 이 브라우저에 남은 장부(로그아웃 때 지워졌으면 빈 장부)로
          lastRemoteJsonRef.current = null
          baselineLidRef.current = null
          setTransactions(loadFromStorage())
        }
      }
      markAuthReady()
    })

    return () => {
      window.clearTimeout(timeoutId)
      subscription.unsubscribe()
    }
  }, [backend])

  // ── userId 확정 후 household_id 조회 ─────────────────────────────────────
  //    예전엔 조회가 끝나기 전·조회가 실패했을 때도 householdId=null 이라
  //    「가구 만들기」 창이 떠서, 이미 가구가 있는 사람이 새 가구를 만들 수 있었다.
  useEffect(() => {
    if (!userId) return
    const sb = getSupabase()
    if (!sb) return
    if (backend === 'supabase' && !authReady) return
    let cancelled = false
    void (async () => {
      try {
        const { data, error } = await sb
          .from('household_members')
          .select('household_id')
          .eq('user_id', userId)
          .order('joined_at', { ascending: true })
          .limit(1)
        if (cancelled) return
        if (error) {
          setHouseholdLookup({ uid: userId, status: 'error', errorMessage: error.message })
          return
        }
        const row = Array.isArray(data) ? (data[0] as { household_id?: unknown } | undefined) : undefined
        const hid = typeof row?.household_id === 'string' ? row.household_id : null
        setHouseholdIdState(hid)
        setHouseholdLookup({ uid: userId, status: 'ready' })
      } catch (e) {
        if (cancelled) return
        setHouseholdLookup({
          uid: userId,
          status: 'error',
          errorMessage: errorText(e, '가구 정보를 불러오지 못했습니다.'),
        })
      }
    })()
    return () => { cancelled = true }
  }, [backend, authReady, userId, householdNonce])

  const householdStatus: HouseholdStatus = !userId
    ? 'idle'
    : householdLookup?.uid === userId
      ? householdLookup.status
      : 'loading'
  const householdError =
    householdStatus === 'error' ? (householdLookup?.errorMessage ?? null) : null

  const retryHousehold = useCallback(() => {
    setHouseholdLookup(null)
    setHouseholdNonce((n) => n + 1)
  }, [])

  const setHouseholdId = useCallback(
    (id: string | null) => {
      setHouseholdIdState(id)
      if (userId) setHouseholdLookup({ uid: userId, status: 'ready' })
    },
    [userId],
  )

  // ── supabase 모드: householdId 확정 후 DB 동기화 ────────────────────────────
  useEffect(() => {
    if (backend !== 'supabase' || !cloudLid) return
    const sb = getSupabase()
    if (!sb) return

    let cancelled = false
    const lid = cloudLid
    let retryTimer: number | undefined
    let fetchTimer: number | undefined

    const fail = (message: string) => {
      setCloudLoad({ lid, status: 'error', errorMessage: message })
      // 불러오기 전 실패: 저절로 다시 불러옴 (그동안 이 기기에서 한 변경은 opsRef에 남아 있음)
      if (baselineLidRef.current !== lid) {
        retryTimer = window.setTimeout(() => {
          if (!cancelled) setReloadNonce((n) => n + 1)
        }, LOAD_RETRY_DELAY_MS)
      }
    }

    void (async () => {
      try {
        const fetchResult = await Promise.race([
          sb.from('household_ledgers').select('payload').eq('id', lid).maybeSingle(),
          new Promise<never>((_, reject) => {
            fetchTimer = window.setTimeout(
              () => reject(new Error('장부를 불러오는 데 시간이 너무 오래 걸립니다.')),
              FETCH_TIMEOUT_MS,
            )
          }),
        ])
        window.clearTimeout(fetchTimer)
        if (cancelled) return

        const { data, error } = fetchResult
        if (error) {
          fail(error.message)
          return
        }

        if (data?.payload != null) {
          const remoteParsed = parseTransactionsPayload(data.payload)
          const localParsed = loadFromStorage()
          // 원격이 비어 있고 로컬에 데이터가 있으면 → 로컬을 원격에 업로드
          if (remoteParsed.length === 0 && localParsed.length > 0) {
            const { error: upErr } = await sb.from('household_ledgers').upsert(
              { id: lid, payload: localParsed, updated_at: new Date().toISOString() },
              { onConflict: 'id' },
            )
            if (cancelled) return
            if (upErr) {
              fail(upErr.message)
              return
            }
            applyRemote(lid, localParsed)
          } else {
            applyRemote(lid, data.payload)
          }
          setCloudLoad({ lid, status: 'ready' })
          return
        }

        // 원격에 행 없음 → 로컬 데이터로 첫 행 생성
        const initial = loadFromStorage()
        const { error: upErr } = await sb.from('household_ledgers').upsert(
          { id: lid, payload: initial, updated_at: new Date().toISOString() },
          { onConflict: 'id' },
        )
        if (cancelled) return
        if (upErr) {
          fail(upErr.message)
          return
        }
        applyRemote(lid, initial)
        setCloudLoad({ lid, status: 'ready' })
      } catch (e) {
        window.clearTimeout(fetchTimer)
        if (cancelled) return
        // 동기화 실패해도 로컬 장부는 그대로 보이게 — 모바일 흰 화면 방지.
        // 기준(baseline)이 없으므로 push effect는 로컬을 클라우드에 올리지 않는다.
        fail(errorText(e, '장부 동기화에 실패했습니다.'))
      }
    })()

    const channel = sb
      .channel(`ledger-${lid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'household_ledgers', filter: `id=eq.${lid}` },
        (payload) => {
          const row = payload.new as { payload?: unknown } | undefined
          if (row?.payload == null) return
          const remoteJ = JSON.stringify(parseTransactionsPayload(row.payload))
          // 이미 받은(또는 내가 올린) 내용이면 무시
          if (remoteJ === lastRemoteJsonRef.current) return
          applyRemote(lid, row.payload)
          setCloudLoad({ lid, status: 'ready' })
        },
      )
      .subscribe()

    // 연결이 돌아오면 바로 다시 불러오기 (불러오기 전 실패 상태일 때만)
    const onOnline = () => {
      if (cancelled || baselineLidRef.current === lid) return
      setCloudLoad({ lid, status: 'loading' })
      setReloadNonce((n) => n + 1)
    }
    window.addEventListener('online', onOnline)

    return () => {
      cancelled = true
      window.clearTimeout(retryTimer)
      window.clearTimeout(fetchTimer)
      window.removeEventListener('online', onOnline)
      void sb.removeChannel(channel)
    }
  }, [backend, cloudLid, reloadNonce, applyRemote])

  // ── prisma 모드: 폴링 동기화 ─────────────────────────────────────────────
  const prismaPollSyncRef = useRef<'loading' | 'ready' | 'error'>('loading')
  useEffect(() => {
    if (syncState.mode === 'cloud' && syncState.cloudBackend === 'prisma') {
      prismaPollSyncRef.current = syncState.status
    }
  }, [syncState])

  useEffect(() => {
    if (backend !== 'prisma' || !cloudLid) return
    let cancelled = false
    const lid = cloudLid

    const pushLocalToServer = async (initial: Transaction[]) => {
      const res = await fetch(`/api/ledgers/${encodeURIComponent(lid)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: initial }),
      })
      if (!res.ok) {
        const t = await res.text().catch(() => '')
        throw new Error(t || res.statusText)
      }
    }

    const fail = (message: string) => {
      if (!cancelled) setCloudLoad({ lid, status: 'error', errorMessage: message })
    }

    void (async () => {
      try {
        const res = await fetch(`/api/ledgers/${encodeURIComponent(lid)}`)
        if (cancelled) return
        if (res.status === 404) {
          const initial = loadFromStorage()
          try { await pushLocalToServer(initial) } catch (e) {
            fail(errorText(e, '장부를 만들지 못했습니다.'))
            return
          }
          if (cancelled) return
          applyRemote(lid, initial)
          setCloudLoad({ lid, status: 'ready' })
          return
        }
        if (!res.ok) {
          const t = await res.text().catch(() => '')
          fail(t || res.statusText)
          return
        }
        const data = (await res.json()) as { payload?: unknown }
        if (cancelled) return
        const remoteParsed = parseTransactionsPayload(data.payload)
        const localParsed = loadFromStorage()
        if (remoteParsed.length === 0 && localParsed.length > 0) {
          try { await pushLocalToServer(localParsed) } catch (e) {
            fail(errorText(e, '동기화에 실패했습니다.'))
            return
          }
          if (cancelled) return
          applyRemote(lid, localParsed)
        } else {
          applyRemote(lid, data.payload ?? [])
        }
        setCloudLoad({ lid, status: 'ready' })
      } catch (e) {
        fail(errorText(e, '서버에 연결하지 못했습니다.'))
      }
    })()

    const poll = async () => {
      if (cancelled || document.visibilityState !== 'visible') return
      if (prismaPollSyncRef.current !== 'ready') return
      try {
        const res = await fetch(`/api/ledgers/${encodeURIComponent(lid)}`)
        if (!res.ok || res.status === 404) return
        const data = (await res.json()) as { payload?: unknown }
        if (cancelled || data.payload == null) return
        const j = JSON.stringify(parseTransactionsPayload(data.payload))
        if (j === lastRemoteJsonRef.current) return
        applyRemote(lid, data.payload)
      } catch { /* 네트워크 일시 오류 무시 */ }
    }

    const iv = setInterval(() => { void poll() }, 2800)
    const onVis = () => { void poll() }
    document.addEventListener('visibilitychange', onVis)

    return () => {
      cancelled = true
      clearInterval(iv)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [backend, cloudLid, reloadNonce, applyRemote])

  // ── 로컬 캐시 저장 ────────────────────────────────────────────────────────
  useEffect(() => {
    saveToStorage(JSON.stringify(transactions))
  }, [transactions])

  // ── 변경 시 원격에 push ────────────────────────────────────────────────────
  useEffect(() => {
    if (!cloudLid) return
    if (syncState.mode !== 'cloud' || syncState.status === 'loading') return
    // 원격 장부를 아직 한 번도 받지 못했으면(첫 불러오기 실패) 올리지 않는다.
    // 예전엔 이때 로컬 캐시(새 기기면 빈 장부)를 그대로 올려 가구 장부 전체를 지울 수 있었다.
    if (baselineLidRef.current !== cloudLid) return
    const j = JSON.stringify(transactions)
    if (j === lastRemoteJsonRef.current) return

    const lid = cloudLid
    const payload = transactions
    const seqAtSchedule = opSeqRef.current
    const delay = syncState.status === 'error' ? PUSH_RETRY_DELAY_MS : PUSH_DELAY_MS

    const doPush = async () => {
      if (baselineLidRef.current !== lid) return
      if (j === lastRemoteJsonRef.current) return
      try {
        if (backend === 'supabase') {
          const sb = getSupabase()
          if (!sb) return
          const { error } = await sb.from('household_ledgers').upsert(
            { id: lid, payload, updated_at: new Date().toISOString() },
            { onConflict: 'id' },
          )
          if (error) throw new Error(error.message)
        } else {
          const res = await fetch(`/api/ledgers/${encodeURIComponent(lid)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ payload }),
          })
          if (!res.ok) {
            const t = await res.text().catch(() => '')
            throw new Error(t || res.statusText)
          }
        }
        if (baselineLidRef.current !== lid) return
        lastRemoteJsonRef.current = j
        opsRef.current = opsRef.current.filter((o) => o.seq > seqAtSchedule)
        setCloudLoad({ lid, status: 'ready' })
      } catch (e) {
        if (baselineLidRef.current !== lid) return
        setCloudLoad({
          lid,
          status: 'error',
          errorMessage: errorText(e, '동기화에 실패했습니다.'),
        })
      }
    }

    const timer = window.setTimeout(() => {
      pushChainRef.current = pushChainRef.current.then(doPush, doPush)
    }, delay)

    return () => window.clearTimeout(timer)
  }, [transactions, backend, cloudLid, syncState, pushNonce])

  const retrySync = useCallback(() => {
    if (!cloudLid) return
    if (baselineLidRef.current === cloudLid) {
      // 이미 불러온 뒤: 지금 장부를 다시 올림
      setPushNonce((n) => n + 1)
      return
    }
    setCloudLoad({ lid: cloudLid, status: 'loading' })
    setReloadNonce((n) => n + 1)
  }, [cloudLid])

  const add = useCallback((tx: Omit<Transaction, 'id'> & { id?: string }) => {
    commit({ kind: 'add', txs: [{ ...tx, id: tx.id ?? crypto.randomUUID() }] })
  }, [commit])

  const bulkAdd = useCallback((items: Omit<Transaction, 'id'>[]) => {
    if (items.length === 0) return
    commit({
      kind: 'add',
      txs: items.map((tx) => ({ ...tx, id: crypto.randomUUID() })),
    })
  }, [commit])

  /** 로컬 전용 모드에서만 pending 키를 지움 (클라우드는 applyRemote가 합친 뒤 지움) */
  useEffect(() => {
    const localOnly =
      backend === 'local' || (backend === 'supabase' && authReady && !userId)
    if (localOnly && hasPendingImport()) removePendingImport()
  }, [backend, authReady, userId])

  /** PC입력·에이전트용: pending을 즉시 React 장부에 합칩니다. */
  useEffect(() => {
    const apply = () => {
      const pending = peekPendingImport()
      removePendingImport()
      if (pending.length === 0) return
      setTransactions((prev) => {
        const next = mergeFingerprintAdditions(prev, pending)
        if (next !== prev && recordOpsRef.current) {
          const have = new Set(prev.map((t) => t.id))
          opSeqRef.current += 1
          opsRef.current = [
            ...opsRef.current,
            { seq: opSeqRef.current, op: { kind: 'add', txs: next.filter((t) => !have.has(t.id)) } },
          ]
        }
        return next
      })
    }
    window.addEventListener('gaegyeobu-apply-pending-import', apply)
    return () => window.removeEventListener('gaegyeobu-apply-pending-import', apply)
  }, [])

  const replaceCalendarMonth = useCallback(
    (calendarYear: number, monthIndex: number, replacements: Transaction[]) => {
      const next = replacements.filter(isValidTx)
      setImportGuard(next)
      commit({ kind: 'replaceMonth', calendarYear, monthIndex, txs: next })
    },
    [commit],
  )

  const update = useCallback((id: string, patch: Partial<Transaction>) => {
    commit({ kind: 'update', id, patch })
  }, [commit])

  const remove = useCallback((id: string) => {
    commit({ kind: 'remove', id })
  }, [commit])

  const replaceAll = useCallback((list: Transaction[]) => {
    commit({ kind: 'replaceAll', txs: list.filter(isValidTx) })
  }, [commit])

  const clear = useCallback(() => {
    commit({ kind: 'replaceAll', txs: [] })
  }, [commit])

  // ── 가족 구성원 ─────────────────────────────────────────────────────────────
  /** 가족 구성원 이름 목록 — localStorage 초기값, Supabase 유저 메타·가구 동기화 */
  const [storedMembers, setStoredMembers] = useState<string[]>(loadMembersFromStorage)

  /** 클라우드 장부 준비 후에도 구성원 목록이 비면 거래의 memberName 으로 보여 줌
   *  (동기화 타이밍·로컬 캐시 삭제 직후). 사용자가 고치면 그때 저장된다. */
  const recoverFromTransactions =
    backend === 'supabase' &&
    !!userId &&
    !!householdId &&
    syncState.mode === 'cloud' &&
    syncState.status === 'ready' &&
    storedMembers.length === 0

  const cloudMembers = useMemo(
    () =>
      recoverFromTransactions
        ? mergeMemberNamesWithTransactions([], transactions)
        : storedMembers,
    [recoverFromTransactions, transactions, storedMembers],
  )

  const membersRef = useRef<string[]>(cloudMembers)
  useEffect(() => {
    membersRef.current = cloudMembers
  }, [cloudMembers])

  const setCloudMembers = useCallback((update: SetStateAction<string[]>) => {
    const prev = membersRef.current
    const next = sanitizeMemberNames(
      typeof update === 'function' ? update(prev) : update,
    )
    membersRef.current = next
    setStoredMembers(next)
    saveMembersToStorage(next)
    const sb = getSupabase()
    if (!sb || !userId) return
    void sb
      .from('user_family_members')
      .upsert(
        { user_id: userId, members: next, updated_at: new Date().toISOString() },
        { onConflict: 'user_id' },
      )
      .then(({ error }) => {
        if (error) console.warn('[ledger] 구성원 저장 실패', error.message)
      })
    if (householdId) {
      void sb
        .rpc('set_household_members', {
          p_household_id: householdId,
          p_members: next,
        })
        .then(({ error }) => {
          if (error) console.warn('[ledger] 가구 구성원 저장 실패', error.message)
        })
    }
  }, [userId, householdId])

  /** Supabase에서 구성원 로드. 재로그인 직후 householdId가 잠시 null인 동안 DB만 보고 []로 덮어쓰면
   *  로컬 캐시가 비어 구성원이 사라진 것처럼 보임 → 가구 ID 확정 전에는 빈 결과로 덮어쓰지 않음.
   *  households.members 가 비어 있어도 거래의 memberName 으로 복구·병합. */
  useEffect(() => {
    if (!userId) return
    const sb = getSupabase()
    if (!sb) return
    const uid = userId
    const hidSnap = householdId
    let cancelled = false

    void (async () => {
      try {
        const userQ = sb
          .from('user_family_members')
          .select('members')
          .eq('user_id', uid)
          .maybeSingle()
        const householdQ =
          hidSnap != null
            ? sb
                .from('households')
                .select('members')
                .eq('id', hidSnap)
                .maybeSingle()
            : Promise.resolve({ data: null as { members?: unknown } | null, error: null })

        const [uRes, hRes] = await Promise.all([userQ, householdQ])
        if (cancelled) return
        // 조회 실패를 「구성원 없음」으로 보고 덮어쓰지 않음
        if (uRes.error || hRes.error) return

        const userMembers = sanitizeMemberNames(uRes.data?.members)
        const householdMembers = sanitizeMemberNames(hRes.data?.members)
        const txs = transactionsRef.current

        let base: string[]
        if (hidSnap == null) {
          if (userMembers.length === 0) {
            const txOnly = mergeMemberNamesWithTransactions([], txs)
            if (txOnly.length === 0) return
            setCloudMembers(txOnly)
            return
          }
          base = userMembers
        } else if (householdMembers.length > 0) {
          base = householdMembers
        } else if (userMembers.length > 0) {
          base = userMembers
        } else {
          base = []
        }

        setCloudMembers(mergeMemberNamesWithTransactions(base, txs))
      } catch {
        /* 네트워크 오류: 로컬 목록 유지 */
      }
    })()

    return () => {
      cancelled = true
    }
  }, [userId, householdId, setCloudMembers])

  const value = useMemo(
    (): LedgerContextValue => ({
      transactions, add, bulkAdd, replaceCalendarMonth, update, remove, replaceAll, clear,
      syncState, retrySync,
      userId, householdId, householdStatus, householdError, retryHousehold, setHouseholdId,
      cloudMembers, setCloudMembers,
    }),
    [
      transactions, add, bulkAdd, replaceCalendarMonth, update, remove, replaceAll, clear,
      syncState, retrySync,
      userId, householdId, householdStatus, householdError, retryHousehold, setHouseholdId,
      cloudMembers, setCloudMembers,
    ],
  )

  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>
}

/* eslint-disable react-refresh/only-export-components -- Provider와 훅 동일 파일 */
export function useLedger(): LedgerContextValue {
  const ctx = useContext(LedgerContext)
  if (!ctx) throw new Error('useLedger는 LedgerProvider 안에서만 사용하세요.')
  return ctx
}
