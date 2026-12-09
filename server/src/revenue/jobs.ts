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
}

type JobStore = {
  get(id: string, auth: RevenueAuth): Promise<RevenueJob | null>
  set(job: RevenueJob, auth: RevenueAuth): Promise<void>
  findRunning(auth: RevenueAuth): Promise<RevenueJob | null>
}

const memory = new Map<string, RevenueJob>()
/** Cloud/local sync jobs stuck after a poll/route crash must not block forever. */
const STALE_MS = 20 * 60 * 1000

function isFreshRunning(job: RevenueJob) {
  return job.state === 'running' && Date.now() - job.started < STALE_MS
}

function ownsJob(job: RevenueJob, auth: RevenueAuth): boolean {
  return auth.mode === 'user' ? job.userId === auth.user.id : !job.userId
}

const memoryStore: JobStore = {
  async get(id, auth) {
    const job = memory.get(id)
    return job && ownsJob(job, auth) ? job : null
  },
  async set(job) {
    memory.set(job.id, job)
    for (const [id, j] of memory) {
      if (Date.now() - j.started > 30 * 60 * 1000) memory.delete(id)
    }
  },
  async findRunning(auth) {
    const hit = [...memory.values()].find(
      (j) => j.state === 'running' && ownsJob(j, auth),
    )
    if (!hit) return null
    if (isFreshRunning(hit)) return hit
    hit.state = 'done'
    hit.progress = '시간 초과로 종료됨'
    hit.errors = [
      ...(hit.errors || []),
      '이전 동기화가 응답 없이 남아 자동 종료했습니다. 다시 동기화해 주세요.',
    ]
    memory.set(hit.id, hit)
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
  }
}

const supabaseStore: JobStore = {
  async get(id, auth) {
    if (auth.mode !== 'user') return memoryStore.get(id, auth)
    const mem = memory.get(id)
    if (mem) return ownsJob(mem, auth) ? mem : null
    const sb = userSupabase(auth.accessToken)
    const { data, error } = await sb
      .from('app_revenue_jobs')
      .select('id,state,progress,result,created_at')
      .eq('id', id)
      .maybeSingle()
    if (error || !data) return null
    const result = (data.result || {}) as Partial<RevenueJob>
    return {
      id: data.id,
      state: data.state as 'running' | 'done',
      progress: data.progress || '',
      apps: result.apps || [],
      documents: result.documents || [],
      errors: result.errors || [],
      completed: result.completed || [],
      started: Date.parse(data.created_at) || Date.now(),
      userId: auth.user.id,
      sharedOwnerId: result.sharedOwnerId,
      refreshProof: result.refreshProof,
    }
  },
  async set(job, auth) {
    memory.set(job.id, job)
    if (auth.mode !== 'user') return
    const sb = userSupabase(auth.accessToken)
    const row = {
      id: job.id,
      user_id: auth.user.id,
      state: job.state,
      progress: job.progress,
      result: job.state === 'done' ? serializeResult(job) : { errors: job.errors, completed: job.completed },
      updated_at: new Date().toISOString(),
    }
    const { error } = await sb.from('app_revenue_jobs').upsert(row)
    if (error) {
      // Keep memory copy; surface later via job.errors when possible.
      job.errors.push(`동기화 상태 저장 실패: ${error.message}`)
    }
  },
  async findRunning(auth) {
    const local = await memoryStore.findRunning(auth)
    if (local) return local
    if (auth.mode !== 'user') return null
    const sb = userSupabase(auth.accessToken)
    const { data } = await sb
      .from('app_revenue_jobs')
      .select('id,state,progress,result,created_at')
      .eq('state', 'running')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!data) return null
    const started = Date.parse(data.created_at) || Date.now()
    if (Date.now() - started >= STALE_MS) {
      await sb
        .from('app_revenue_jobs')
        .update({
          state: 'done',
          progress: '시간 초과로 종료됨',
          result: {
            apps: [],
            documents: [],
            errors: ['이전 동기화가 응답 없이 남아 자동 종료했습니다. 다시 동기화해 주세요.'],
            completed: [],
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', data.id)
      return null
    }
    return {
      id: data.id,
      state: 'running',
      progress: data.progress || '',
      apps: [],
      documents: [],
      errors: [],
      completed: [],
      started,
      userId: auth.user.id,
    }
  },
}

/** The job now runs in another isolate (Cloudflare Durable Object); read it from Supabase, not a stale copy. */
export function forgetMemoryJob(id: string) {
  memory.delete(id)
}

export function getJobStore(auth?: RevenueAuth): JobStore {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  if (url.startsWith('http') && (process.env.VERCEL || process.env.REVENUE_JOB_BACKEND === 'supabase' || (auth?.mode === 'user' && auth.sharedOwnerId))) {
    return supabaseStore
  }
  return memoryStore
}

export async function persistJobProgress(job: RevenueJob, auth: RevenueAuth) {
  // Throttle cloud writes while running: every ~4s or on done.
  const store = getJobStore(auth)
  const key = `__lastPersist:${job.id}`
  const g = globalThis as unknown as Record<string, number>
  const now = Date.now()
  if (job.state !== 'done' && g[key] && now - g[key] < 4000) return
  g[key] = now
  await store.set(job, auth)
}
