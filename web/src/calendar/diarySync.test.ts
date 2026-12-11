import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  listAdapter,
  recordAdapter,
  sameDiaryContent,
  stableStringify,
  threeWayMergeDiary,
} from './diarySyncMerge'
import {
  DiarySyncController,
  type DiarySyncBackend,
  type DiarySyncConfig,
  type HouseholdJsonTable,
} from './diarySyncController'
import { diaryPendingKey } from '../lib/diaryLocalStorage'

type Note = { id: string; text: string; updatedAt: string }

const adapter = listAdapter<Note>((n) => ({ id: n.id, text: n.text, updatedAt: n.updatedAt }))
const n = (id: string, text: string, updatedAt: string): Note => ({ id, text, updatedAt })
const ids = (list: Note[]) => list.map((x) => `${x.id}:${x.text}`).sort()

describe('threeWayMergeDiary', () => {
  it('첫 동기화(base 없음)는 합집합', () => {
    const out = threeWayMergeDiary(adapter, null, [n('a', 'A', '1')], [n('b', 'B', '1')])
    expect(ids(out)).toEqual(['a:A', 'b:B'])
  })

  it('다른 기기가 지운 항목은 이 기기에서 안 고쳤으면 지움', () => {
    const base = [n('a', 'A', '1'), n('b', 'B', '1')]
    const out = threeWayMergeDiary(adapter, base, [n('a', 'A', '1'), n('b', 'B', '1')], [n('a', 'A', '1')])
    expect(ids(out)).toEqual(['a:A'])
  })

  it('이 기기가 지운 항목은 클라우드에서 되살리지 않음', () => {
    const base = [n('a', 'A', '1'), n('b', 'B', '1')]
    const out = threeWayMergeDiary(adapter, base, [n('a', 'A', '1')], base)
    expect(ids(out)).toEqual(['a:A'])
  })

  it('지웠어도 상대가 그 뒤 고쳤으면 고친 것을 남김', () => {
    const base = [n('a', 'A', '1')]
    const out = threeWayMergeDiary(adapter, base, [], [n('a', 'A2', '2')])
    expect(ids(out)).toEqual(['a:A2'])
  })

  it('한쪽만 고쳤으면 시계와 상관없이 고친 쪽', () => {
    const base = [n('a', 'A', '5')]
    // 이 기기 시계가 늦어 updatedAt 이 더 작아도 고친 내용이 남아야 함
    const out = threeWayMergeDiary(adapter, base, [n('a', 'mine', '3')], base)
    expect(ids(out)).toEqual(['a:mine'])
  })

  it('둘 다 고쳤으면 늦은 쪽', () => {
    const base = [n('a', 'A', '1')]
    const out = threeWayMergeDiary(adapter, base, [n('a', 'L', '2')], [n('a', 'R', '3')])
    expect(ids(out)).toEqual(['a:R'])
  })

  it('내용이 같으면 이 기기 객체를 그대로 씀(입력 중인 화면이 초기화되지 않게)', () => {
    const local = n('a', 'A', '1')
    const out = threeWayMergeDiary(adapter, null, [local], [n('a', 'A', '1')])
    expect(out[0]).toBe(local)
  })

  it('날짜 키 객체도 같은 규칙', () => {
    type M = { title: string; updatedAt: string }
    const ra = recordAdapter<M>((m) => m)
    const base = { '2026-01-01': { title: 'x', updatedAt: '1' }, '2026-01-02': { title: 'y', updatedAt: '1' } }
    const out = threeWayMergeDiary(ra, base, { '2026-01-01': base['2026-01-01'] }, base)
    expect(Object.keys(out)).toEqual(['2026-01-01'])
  })

  it('stableStringify 는 키 순서·undefined 무시', () => {
    expect(stableStringify({ b: 1, a: undefined, c: [1, { y: 2, x: 1 }] })).toBe(
      stableStringify({ c: [1, { x: 1, y: 2 }], b: 1 }),
    )
    expect(sameDiaryContent(adapter, [n('a', 'A', '1'), n('b', 'B', '1')], [n('b', 'B', '1'), n('a', 'A', '1')])).toBe(true)
  })
})

/** 메모리 localStorage */
function installMemoryStorage() {
  const m = new Map<string, string>()
  const ls = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
    clear: () => m.clear(),
  }
  vi.stubGlobal('localStorage', ls)
  return m
}

/** 클라우드 표 하나를 흉내 냄 */
class FakeTable {
  row: { payload: unknown; updated_at: string | null } | null = null
  tick = 0
  writes = 0
  failNext = 0
  listeners = new Set<() => void>()
  backend: DiarySyncBackend = {
    fetchRow: async () => {
      if (this.failNext > 0) {
        this.failNext--
        return { row: null, error: 'Failed to fetch' }
      }
      return { row: this.row ? { ...this.row } : null, error: null }
    },
    updateIfUnchanged: async (_t, _id, payload, prev) => {
      if (!this.row || this.row.updated_at !== prev) return { ok: false, error: null }
      this.write(payload)
      return { ok: true, error: null }
    },
    insertRow: async (_t, _id, payload) => {
      if (this.row) return { ok: false, conflict: true, error: null }
      this.write(payload)
      return { ok: true, conflict: false, error: null }
    },
    subscribe: (_t: HouseholdJsonTable, _id: string, fn: () => void) => {
      this.listeners.add(fn)
      return () => this.listeners.delete(fn)
    },
  }
  write(payload: unknown) {
    this.tick++
    this.writes++
    this.row = { payload: JSON.parse(JSON.stringify(payload)), updated_at: `t${this.tick}` }
  }
  /** 옛 앱처럼 그냥 덮어쓰기(다른 기기) */
  external(payload: Note[]) {
    this.write(payload)
  }
  notes(): Note[] {
    return (this.row?.payload as Note[]) ?? []
  }
}

const LOCAL_KEY = 'test-local-notes'
const cfg: DiarySyncConfig<Note[], Note> = {
  table: 'household_calendar_stickers',
  channelPrefix: 'test',
  storageKey: LOCAL_KEY,
  loadLocal: () => {
    const raw = localStorage.getItem(LOCAL_KEY)
    return raw ? (JSON.parse(raw) as Note[]) : []
  },
  saveLocal: (v) => localStorage.setItem(LOCAL_KEY, JSON.stringify(v)),
  parseRemotePayload: (raw) => (Array.isArray(raw) ? (raw as Note[]) : []),
  toRemotePayload: (v) => v,
  adapter,
  empty: () => [],
}

describe('DiarySyncController', () => {
  let store: Map<string, string>
  beforeEach(() => {
    store = installMemoryStorage()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function ready(c: DiarySyncController<Note[], Note>, hid = 'h1') {
    c.setTarget(hid)
    await c.syncNow()
  }

  it('클라우드에 이미 내용이 있어도 로그인 전 로컬 내용을 올리고 로컬 사본을 지움', async () => {
    store.set(LOCAL_KEY, JSON.stringify([n('local', 'L', '1')]))
    const t = new FakeTable()
    t.external([n('remote', 'R', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    expect(ids(t.notes())).toEqual(['local:L', 'remote:R'])
    expect(store.has(LOCAL_KEY)).toBe(false)
    expect(c.getSnapshot().cloudStatus).toBe('ready')
  })

  it('다른 기기가 그사이 저장한 내용을 덮어쓰지 않음', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    // 실시간 알림을 놓친 채 다른 기기가 b 를 더함
    t.external([n('a', 'A', '1'), n('b', 'B', '2')])
    c.patch((prev) => [...prev, n('c', 'C', '3')])
    await c.syncNow()
    expect(ids(t.notes())).toEqual(['a:A', 'b:B', 'c:C'])
    expect(ids(c.getSnapshot().value)).toEqual(['a:A', 'b:B', 'c:C'])
  })

  it('읽고 쓰는 사이에 다른 기기가 쓰면 다시 읽어 합침', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    const realFetch = t.backend.fetchRow
    let once = true
    t.backend.fetchRow = async (...args) => {
      const r = await realFetch(...args)
      if (once) {
        once = false
        t.external([n('a', 'A', '1'), n('x', 'X', '5')])
      }
      return r
    }
    c.patch((prev) => [...prev, n('c', 'C', '3')])
    const p = c.syncNow()
    await vi.runAllTimersAsync()
    await p
    expect(ids(t.notes())).toEqual(['a:A', 'c:C', 'x:X'])
  })

  it('다른 기기에서 지운 것은 이 기기에서 다시 올리지 않음', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1'), n('b', 'B', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    t.external([n('a', 'A', '1')])
    c.patch((prev) => [...prev, n('c', 'C', '2')])
    await c.syncNow()
    expect(ids(t.notes())).toEqual(['a:A', 'c:C'])
    expect(ids(c.getSnapshot().value)).toEqual(['a:A', 'c:C'])
  })

  it('올리기 실패해도 고친 내용을 보관했다가 다시 올림', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    t.failNext = 1
    c.patch((prev) => [...prev, n('c', 'C', '2')])
    await c.syncNow()
    expect(c.getSnapshot().cloudStatus).toBe('error')
    expect(store.has(diaryPendingKey(cfg.table, 'h1'))).toBe(true)
    // 다시 시도(오류 뒤에도 멈추지 않음)
    await vi.advanceTimersByTimeAsync(2100)
    expect(ids(t.notes())).toEqual(['a:A', 'c:C'])
    expect(c.getSnapshot().cloudStatus).toBe('ready')
    expect(store.has(diaryPendingKey(cfg.table, 'h1'))).toBe(false)
  })

  it('창을 닫아 못 올린 내용은 다음에 열 때 올림', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c1 = new DiarySyncController(cfg, () => t.backend)
    await ready(c1)
    c1.patch((prev) => [...prev, n('c', 'C', '2')])
    // 올리기 전에 닫힘(타이머가 돌지 않음)
    const c2 = new DiarySyncController(cfg, () => t.backend)
    await ready(c2)
    expect(ids(t.notes())).toEqual(['a:A', 'c:C'])
  })

  it('다른 가구로 바꾸면 앞 가구 내용이 섞이지 않음', async () => {
    const t1 = new FakeTable()
    const t2 = new FakeTable()
    t1.external([n('a', 'A', '1')])
    t2.external([n('z', 'Z', '1')])
    const c = new DiarySyncController(cfg, () => (current === 'h1' ? t1 : t2).backend)
    let current = 'h1'
    await ready(c, 'h1')
    current = 'h2'
    await ready(c, 'h2')
    expect(ids(c.getSnapshot().value)).toEqual(['z:Z'])
    expect(ids(t2.notes())).toEqual(['z:Z'])
  })

  it('입력 중 실시간 알림이 와도 고친 내용이 올라감', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    c.patch((prev) => [...prev, n('b', 'B', '2')])
    await c.syncNow()
    c.patch((prev) => [...prev, n('c', 'C', '3')])
    // 앞서 올린 것의 실시간 알림
    for (const fn of t.listeners) fn()
    await vi.runAllTimersAsync()
    expect(ids(t.notes())).toEqual(['a:A', 'b:B', 'c:C'])
  })

  it('변경이 없으면 쓰지 않음', async () => {
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c = new DiarySyncController(cfg, () => t.backend)
    await ready(c)
    const before = t.writes
    await c.syncNow()
    c.requestSync(0)
    await vi.runAllTimersAsync()
    expect(t.writes).toBe(before)
  })
})

describe('DiarySyncController 잘못된 항목', () => {
  beforeEach(() => {
    installMemoryStorage()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('읽을 때 버려지는 항목이 있어도 끝없이 다시 쓰지 않음', async () => {
    const strictCfg: DiarySyncConfig<Note[], Note> = {
      ...cfg,
      parseRemotePayload: (raw) =>
        Array.isArray(raw) ? (raw as Note[]).filter((x) => x.text !== '') : [],
    }
    const t = new FakeTable()
    t.external([n('a', 'A', '1')])
    const c = new DiarySyncController(strictCfg, () => t.backend)
    c.setTarget('h1')
    await c.syncNow()
    c.patch((prev) => [...prev, n('bad', '', '2')])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.writes).toBe(1)
    expect(ids(c.getSnapshot().value)).toEqual(['a:A'])
  })
})
