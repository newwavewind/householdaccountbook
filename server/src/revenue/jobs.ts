import type { SupabaseClient } from '@supabase/supabase-js'
import { userSupabase, type RevenueAuth } from './auth.js'

export type RevenueApp = {
  id: string
  name: string
  platform: 'apple' | 'google'
  bundleId: string
  sku?: string
  version: string
  build: string
  status: string
  updatedAt: string
  source: 'api'
}

export type RevenueDocument = {
  key: string
  name: string
  text: string
  period: string
  source?: 'api' | 'cache'
  fetchedAt?: string
  sourceUpdatedAt?: string
  periodKind?: 'calendar' | 'fiscal'
  googleOrderProceeds?: Array<{ rowIndex: number; proceeds: number; currency: string; fetchedAt: string }>
}

export type RevenueJob = {
  id: string
  state: 'running' | 'done'
  progress: string
  apps: RevenueApp[]
  documents: RevenueDocument[]
  errors: string[]
  completed: string[]
  started: number
  userId?: string
  sharedOwnerId?: string
  refreshProof?: string
  /** Technical causes (error name and message, secrets removed) for whoever reads the stored job. Not shown on screen. */
  diagnostics?: string[]
}

type JobStore = {
  get(id: string, auth: RevenueAuth): Promise<RevenueJob | null>
  /** Resolves false when the job could not be saved where pollers read it. */
  set(job: RevenueJob, auth: RevenueAuth): Promise<boolean>
  findRunning(auth: RevenueAuth): Promise<RevenueJob | null>
}

/** A finished job whose final database write failed (for example the user's session expired during the run). */
export type HeldJobSource = {
  read(id: string): Promise<RevenueJob | null>
  drop(id: string): Promise<void>
}

const memory = new Map<string, RevenueJob>()
/** Cloud/local sync jobs stuck after a poll/route crash must not block forever. */
export const STALE_MS = 20 * 60 * 1000
const MEMORY_TTL_MS = 30 * 60 * 1000
const MEMORY_MAX_JOBS = 20
/** Running rows not updated for this long may have finished without being able to save. */
const QUIET_MS = 20 * 1000
export const STALE_JOB_ERROR = '이전 동기화가 끝을 알리지 못하고 멈춰 자동으로 닫았습니다. 저장된 자료는 그대로 있습니다. 다시 동기화해 주세요.'

let heldJobs: HeldJobSource | null = null
/** Cloudflare Worker: lets pollers pick up a result the background run could not save. */
export function setHeldJobSource(source: HeldJobSource | null) { heldJobs = source }

function isFreshRunning(job: RevenueJob, now = Date.now()) {
  return job.state === 'running' && now - job.started < STALE_MS
}

function ownsJob(job: RevenueJob, auth: RevenueAuth): boolean {
  return auth.mode === 'user' ? job.userId === auth.user.id : !job.userId
}

/** Keep the in-memory copy small: report text can be several MB and a Worker isolate has 128MB. */
function remember(job: RevenueJob, now = Date.now()) {
  memory.delete(job.id)
  memory.set(job.id, job)
  for (const [id, j] of memory) {
    if (now - j.started > MEMORY_TTL_MS) memory.delete(id)
  }
  while (memory.size > MEMORY_MAX_JOBS) {
    const oldest = memory.keys().next().value
    if (oldest === undefined) break
    memory.delete(oldest)
  }
}

export function closeStaleJob(job: RevenueJob): RevenueJob {
  return {
    ...job,
    state: 'done',
    progress: '시간 초과로 종료됨',
    errors: [...(job.errors || []), STALE_JOB_ERROR],
  }
}

const memoryStore: JobStore = {
  async get(id, auth) {
    const job = memory.get(id)
    if (!job || !ownsJob(job, auth)) return null
    if (job.state === 'running' && !isFreshRunning(job)) {
      const closed = closeStaleJob(job)
      memory.set(id, closed)
      return closed
    }
    return job
  },
  async set(job) {
    remember(job)
    return true
  },
  async findRunning(auth) {
    const hit = [...memory.values()].find(
      (j) => j.state === 'running' && ownsJob(j, auth),
    )
    if (!hit) return null
    if (isFreshRunning(hit)) return hit
    memory.set(hit.id, closeStaleJob(hit))
    return null
  },
}

function serializeResult(job: RevenueJob) {
  return {
    sharedOwnerId: job.sharedOwnerId,
    refreshProof: job.refreshProof,
    apps: job.apps,
    documents: job.documents,
    errors: job.errors,
    completed: job.completed,
    ...(job.diagnostics?.length ? { diagnostics: job.diagnostics } : {}),
  }
}

/** One client per sign-in instead of one per progress write. */
const clients = new WeakMap<RevenueAuth, SupabaseClient>()
function clientFor(auth: Extract<RevenueAuth, { mode: 'user' }>): SupabaseClient {
  let client = clients.get(auth)
  if (!client) {
    client = userSupabase(auth.accessToken)
    clients.set(auth, client)
  }
  return client
}

type JobRow = { id: string; user_id?: string; state: string; progress: string | null; result: unknown; created_at: string; updated_at?: string | null }

function jobFromRow(row: JobRow, userId: string): RevenueJob {
  const result = (row.result || {}) as Partial<RevenueJob>
  return {
    id: row.id,
    state: row.state === 'done' ? 'done' : 'running',
    progress: row.progress || '',
    apps: result.apps || [],
    documents: result.documents || [],
    errors: result.errors || [],
    completed: result.completed || [],
    started: Date.parse(row.created_at) || Date.now(),
    userId,
    sharedOwnerId: result.sharedOwnerId,
    refreshProof: result.refreshProof,
    ...(result.diagnostics ? { diagnostics: result.diagnostics } : {}),
  }
}

const loggedWriteFailures = new Set<string>()

const supabaseStore: JobStore = {
  async get(id, auth) {
    if (auth.mode !== 'user') return memoryStore.get(id, auth)
    const mem = memory.get(id)
    if (mem && (mem.state === 'done' || isFreshRunning(mem))) return ownsJob(mem, auth) ? mem : null
    const sb = clientFor(auth)
    const { data, error } = await sb
      .from('app_revenue_jobs')
      .select('id,user_id,state,progress,result,created_at,updated_at')
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .maybeSingle()
    if (error) {
      console.error('revenue job read failed', id, error.code || '', error.message)
      throw new Error('동기화 기록을 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
    }
    if (!data) return null
    const row = data as JobRow
    if (row.user_id && row.user_id !== auth.user.id) return null
    const job = jobFromRow(row, auth.user.id)
    if (job.state === 'done') return job
    const now = Date.now()
    const lastWrite = Date.parse(row.updated_at || '') || job.started
    if (heldJobs && now - lastWrite > QUIET_MS) {
      try {
        const held = await heldJobs.read(id)
        if (held && held.id === id && held.userId === auth.user.id && held.state === 'done') {
          // This poller's session is fresh: save the finished result for good, then free the holder.
          if (await supabaseStore.set(held, auth)) await heldJobs.drop(id).catch(() => {})
          return held
        }
      } catch (e) {
        console.error('revenue held job read failed', id, e instanceof Error ? `${e.name}: ${e.message}` : String(e))
      }
    }
    if (isFreshRunning(job, now)) return job
    const closed = closeStaleJob(job)
    await supabaseStore.set(closed, auth)
    return closed
  },
  async set(job, auth) {
    remember(job)
    if (auth.mode !== 'user') return true
    const sb = clientFor(auth)
    const row = {
      id: job.id,
      user_id: auth.user.id,
      state: job.state,
      progress: job.progress,
      result: job.state === 'done' ? serializeResult(job) : { errors: job.errors, completed: job.completed },
      updated_at: new Date().toISOString(),
    }
    const { error } = await sb.from('app_revenue_jobs').upsert(row)
    if (!error) return true
    // Log once per job and state; repeated progress failures would flood the log.
    const key = `${job.id}:${job.state}`
    if (!loggedWriteFailures.has(key)) {
      if (loggedWriteFailures.size > 200) loggedWriteFailures.clear()
      loggedWriteFailures.add(key)
      console.error('revenue job write failed', job.id, job.state, error.code || '', error.message)
    }
    return false
  },
  async findRunning(auth) {
    const local = await memoryStore.findRunning(auth)
    if (local) return local
    if (auth.mode !== 'user') return null
    const sb = clientFor(auth)
    const { data, error } = await sb
      .from('app_revenue_jobs')
      .select('id,state,progress,result,created_at,updated_at')
      .eq('user_id', auth.user.id)
      .eq('state', 'running')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) console.error('revenue running job lookup failed', error.code || '', error.message)
    if (!data) return null
    const job = jobFromRow(data as JobRow, auth.user.id)
    if (Date.now() - job.started < STALE_MS) return { ...job, apps: [], documents: [], errors: [], completed: [] }
    // get() first takes a result the background run held back, then closes a dead row.
    await supabaseStore.get(job.id, auth)
    return null
  },
}

/** The job now runs in another isolate (Cloudflare Durable Object); read it from Supabase, not a stale copy. */
export function forgetMemoryJob(id: string) {
  memory.delete(id)
  lastPersist.delete(id)
  loggedWriteFailures.delete(`${id}:running`)
  loggedWriteFailures.delete(`${id}:done`)
}

export function getJobStore(auth?: RevenueAuth): JobStore {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  if (url.startsWith('http') && (process.env.VERCEL || process.env.REVENUE_JOB_BACKEND === 'supabase' || (auth?.mode === 'user' && auth.sharedOwnerId))) {
    return supabaseStore
  }
  return memoryStore
}

const lastPersist = new Map<string, number>()
export async function persistJobProgress(job: RevenueJob, auth: RevenueAuth): Promise<boolean> {
  // Throttle cloud writes while running: every ~4s or on done.
  const now = Date.now()
  const last = lastPersist.get(job.id)
  if (job.state !== 'done' && last && now - last < 3500) return true
  if (job.state === 'done') lastPersist.delete(job.id)
  else lastPersist.set(job.id, now)
  return getJobStore(auth).set(job, auth)
}
