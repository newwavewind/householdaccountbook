import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { User } from '@supabase/supabase-js'
import type { RevenueAuth } from './auth.js'
import { getJobStore, setHeldJobSource, STALE_JOB_ERROR, STALE_MS, type RevenueJob } from './jobs.js'

const user = (id: string): RevenueAuth => ({ mode: 'user', user: { id } as User, accessToken: 'test-token-not-sent' })
const local: RevenueAuth = { mode: 'local' }
function job(userId?: string): RevenueJob {
  return { id: randomUUID(), state: 'running', progress: 'fixture', apps: [], documents: [], errors: [], completed: [], started: Date.now(), userId }
}

test('memory and cloud warm-cache reads preserve job ownership without bypassing database RLS', async () => {
  const keys = ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'REVENUE_JOB_BACKEND', 'VERCEL']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  try {
    for (const key of keys) delete process.env[key]
    const store = getJobStore(), owner = user('fixture-owner'), other = user('fixture-other')
    const owned = job('fixture-owner'), desktop = job()
    await store.set(owned, owner)
    await store.set(desktop, local)
    assert.equal((await store.get(owned.id, owner))?.id, owned.id)
    assert.equal(await store.get(owned.id, other), null)
    assert.equal(await store.get(owned.id, local), null)
    assert.equal(await store.get(desktop.id, owner), null)
    assert.equal((await store.get(desktop.id, local))?.id, desktop.id)
    assert.equal((await store.findRunning(owner))?.id, owned.id)
    assert.equal(await store.findRunning(other), null)
    assert.equal((await store.findRunning(local))?.id, desktop.id)
    // Select the cloud store without credentials: cached requests must resolve
    // locally after their ownership check and must never need a network call.
    process.env.SUPABASE_URL = 'https://fixture.invalid'
    process.env.REVENUE_JOB_BACKEND = 'supabase'
    const cloud = getJobStore()
    assert.equal((await cloud.get(owned.id, owner))?.id, owned.id)
    assert.equal(await cloud.get(owned.id, other), null)
    assert.equal(await cloud.get(desktop.id, owner), null)
    assert.equal(await cloud.get(owned.id, local), null)
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
})

type Row = { id: string; user_id: string; state: string; progress: string; result: unknown; created_at: string; updated_at: string }
async function withCloudStore(rows: Map<string, Row>, run: (writes: Row[], failWrites: (fail: boolean) => void) => Promise<void>) {
  const keys = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'REVENUE_JOB_BACKEND', 'VERCEL']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  const writes: Row[] = []
  let failing = false
  try {
    Object.assign(process.env, { SUPABASE_URL: 'https://fixture.supabase.invalid', SUPABASE_ANON_KEY: 'fixture', REVENUE_JOB_BACKEND: 'supabase' })
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      const method = init?.method || (input instanceof Request ? input.method : 'GET')
      if (method === 'POST' || method === 'PATCH') {
        if (failing) return new Response(JSON.stringify({ code: 'PGRST301', message: 'JWT expired' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
        const body = JSON.parse(String(init?.body)) as Row
        writes.push(body)
        rows.set(body.id, { ...rows.get(body.id)!, ...body })
        return new Response(null, { status: 201 })
      }
      const id = url.searchParams.get('id')?.replace(/^eq\./, '')
      const user = url.searchParams.get('user_id')?.replace(/^eq\./, '')
      const found = [...rows.values()].filter(row => (!id || row.id === id) && (!user || row.user_id === user))
      const accept = new Headers(init?.headers).get('Accept') || ''
      const body = accept.includes('vnd.pgrst.object') ? (found[0] ?? null) : found
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch
    await run(writes, fail => { failing = fail })
  } finally {
    globalThis.fetch = originalFetch
    setHeldJobSource(null)
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
}

test('a running row that stopped reporting is closed on the next poll instead of staying running forever', async () => {
  const id = randomUUID(), owner = user('fixture-owner')
  const old = new Date(Date.now() - STALE_MS - 60_000).toISOString()
  const rows = new Map<string, Row>([[id, { id, user_id: 'fixture-owner', state: 'running', progress: 'Apple 2026-06 확정 재무 보고서 확인 중', result: { errors: [], completed: [] }, created_at: old, updated_at: old }]])
  await withCloudStore(rows, async writes => {
    const job = await getJobStore(owner).get(id, owner)
    assert.equal(job?.state, 'done')
    assert.ok(job?.errors.includes(STALE_JOB_ERROR))
    assert.equal(writes.at(-1)?.state, 'done')
    assert.equal(await getJobStore(owner).get(id, user('fixture-other')), null)
  })
})

test('a finished result the background run could not save is picked up and saved by the next poll', async () => {
  const id = randomUUID(), owner = user('fixture-owner')
  const quiet = new Date(Date.now() - 60_000).toISOString()
  const rows = new Map<string, Row>([[id, { id, user_id: 'fixture-owner', state: 'running', progress: '진행 중', result: { errors: [], completed: [] }, created_at: quiet, updated_at: quiet }]])
  const held: RevenueJob = { ...job('fixture-owner'), id, state: 'done', progress: '완료', completed: ['Apple 확정 재무 11개월'] }
  let dropped = 0
  setHeldJobSource({ read: async readId => readId === id ? held : null, drop: async () => { dropped++ } })
  await withCloudStore(rows, async writes => {
    // Someone else's poll never sees or saves it.
    setHeldJobSource({ read: async () => ({ ...held, userId: 'fixture-other' }), drop: async () => { dropped++ } })
    assert.equal((await getJobStore(owner).get(id, owner))?.state, 'running')
    assert.equal(writes.length, 0)
    setHeldJobSource({ read: async readId => readId === id ? held : null, drop: async () => { dropped++ } })
    const result = await getJobStore(owner).get(id, owner)
    assert.equal(result?.state, 'done')
    assert.deepEqual(result?.completed, ['Apple 확정 재무 11개월'])
    assert.equal(writes.at(-1)?.state, 'done')
    assert.equal(dropped, 1)
  })
})

test('a failed save is reported to the caller instead of being hidden in the job', async () => {
  const owner = user('fixture-owner'), running = job('fixture-owner')
  await withCloudStore(new Map(), async (_writes, failWrites) => {
    failWrites(true)
    assert.equal(await getJobStore(owner).set(running, owner), false)
    assert.deepEqual(running.errors, [])
    failWrites(false)
    assert.equal(await getJobStore(owner).set(running, owner), true)
  })
})
