/**
 * Cloudflare Worker for MJ가계부 (replaces the Vercel project householdaccountbook).
 *
 * - Static files: Workers static assets from web/dist, SPA fallback (same as the Vercel rewrite to /index.html).
 * - /api/app-revenue[/<one segment>]: the same Express app Vercel runs (server/dist/revenueServer.js),
 *   served through cloudflare:node so request/response formats stay identical.
 * - POST /api/app-revenue/sync: the long store sync no longer runs in waitUntil (Workers stop it ~30s after
 *   the response). It runs in a Durable Object alarm instead (15 min wall clock, limits.cpu_ms CPU),
 *   writing progress to Supabase app_revenue_jobs exactly as on Vercel; polling reads it from there.
 * - Every other /api/* path answers 404 text, as Vercel does today (no function there).
 */
import { DurableObject, env } from 'cloudflare:workers'
import { handleAsNodeRequest } from 'cloudflare:node'
import reportBundle from '../server/data/google-report-bundle.json'
import {
  executeSyncJob,
  finalizeInterruptedJob,
  forgetMemoryJob,
  revenueApp,
  setRevenueHeldJobSource,
  setRevenueSyncScheduler,
  type RevenueJob,
  type RevenueSyncOutcome,
  type RevenueSyncTask,
} from '../server/dist/revenueServer.js'

type Env = {
  ASSETS: Fetcher
  REVENUE_JOBS: DurableObjectNamespace<RevenueSyncJob>
}

// Vercel shipped server/data via includeFiles; here it is bundled into the script.
;(globalThis as Record<string, unknown>).__REVENUE_REPORT_BUNDLE__ = JSON.stringify(reportBundle)

const PORT = 8080
revenueApp.listen(PORT)

/** The alarm may run 15 minutes; stop collecting at 13 so the result is saved before the host cuts it off. */
const JOB_BUDGET_MS = 13 * 60_000
/** A result the alarm could not save waits this long for a poll to pick it up. */
const HELD_TTL_MS = 2 * 60 * 60_000
/** Keep each stored value well under the per-value limit; report text can be several MB. */
const HELD_CHUNK_CHARS = 256 * 1024

function jobStub(id: string) {
  const ns = (env as unknown as Env).REVENUE_JOBS
  return ns.get(ns.idFromName(id))
}

function errorText(e: unknown) {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e)
}

setRevenueSyncScheduler(async (task) => {
  await jobStub(task.job.id).start(JSON.parse(JSON.stringify(task)) as RevenueSyncTask)
})

setRevenueHeldJobSource({
  async read(id) {
    const text = await jobStub(id).heldResult()
    return text ? (JSON.parse(text) as RevenueJob) : null
  },
  async drop(id) {
    await jobStub(id).dropHeldResult()
  },
})

export class RevenueSyncJob extends DurableObject {
  async start(task: RevenueSyncTask): Promise<void> {
    await this.ctx.storage.put('task', task)
    await this.ctx.storage.setAlarm(Date.now())
  }

  /** Finished result whose Supabase write failed (for example the user's session expired mid-run). */
  async heldResult(): Promise<string | null> {
    const count = await this.ctx.storage.get<number>('held:count')
    if (!count) return null
    const keys = Array.from({ length: count }, (_, i) => `held:${i}`)
    const parts = new Map<string, string>()
    // get() takes at most 128 keys per call.
    for (let i = 0; i < keys.length; i += 120) {
      for (const [key, value] of await this.ctx.storage.get<string>(keys.slice(i, i + 120))) parts.set(key, value)
    }
    if (parts.size !== count) return null
    return keys.map((key) => parts.get(key) ?? '').join('')
  }

  async dropHeldResult(): Promise<void> {
    if (await this.ctx.storage.get('task')) return
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }

  private async holdResult(outcome: RevenueSyncOutcome) {
    const text = JSON.stringify(outcome.job)
    const names: string[] = []
    const entries: Record<string, string> = {}
    for (let i = 0; i < text.length; i += HELD_CHUNK_CHARS) {
      const name = `held:${names.length}`
      names.push(name)
      entries[name] = text.slice(i, i + HELD_CHUNK_CHARS)
    }
    // put() takes at most 128 keys per call.
    for (let i = 0; i < names.length; i += 120) {
      await this.ctx.storage.put(Object.fromEntries(names.slice(i, i + 120).map((name) => [name, entries[name]])))
    }
    await this.ctx.storage.put({ 'held:count': names.length, 'held:at': Date.now() })
    await this.ctx.storage.setAlarm(Date.now() + HELD_TTL_MS)
    console.error('revenue sync result held for polling', outcome.job.id, `chunks=${names.length}`)
  }

  async alarm(info?: { retryCount: number; isRetry: boolean }): Promise<void> {
    const storage = this.ctx.storage
    const task = await storage.get<RevenueSyncTask>('task')
    if (!task) {
      // Cleanup alarm for a held result nobody picked up.
      const heldAt = await storage.get<number>('held:at')
      if (heldAt && Date.now() - heldAt < HELD_TTL_MS) await storage.setAlarm(heldAt + HELD_TTL_MS)
      else await storage.deleteAll()
      return
    }
    // The marker is written only once a run has really started. Finding it means that run was cut off
    // (deploy, restart, crash) and Cloudflare is retrying the alarm: close the job so polling never
    // waits on it, instead of starting the whole sync again.
    const interrupted = Boolean(await storage.get('running'))
    let outcome: RevenueSyncOutcome | null = null
    try {
      if (interrupted) {
        console.error('revenue sync interrupted, closing', task.job.id, `retry=${info?.retryCount ?? 0}`)
        outcome = await finalizeInterruptedJob(task)
      } else {
        await storage.put('running', Date.now())
        outcome = await executeSyncJob(task, { budgetMs: JOB_BUDGET_MS })
        console.log('revenue sync finished', task.job.id, outcome.job.state, `errors=${outcome.job.errors.length}`, `saved=${outcome.persisted}`)
      }
    } catch (e) {
      console.error('revenue sync failed', task.job.id, errorText(e))
    }
    try {
      await storage.delete(['task', 'running'])
      if (outcome && !outcome.persisted) await this.holdResult(outcome)
    } catch (e) {
      console.error('revenue sync cleanup failed', task.job.id, errorText(e))
    } finally {
      forgetMemoryJob(task.job.id)
    }
  }
}

const NOT_FOUND_BODY = 'The page could not be found\n\nNOT_FOUND\n'

async function revenueApi(request: Request): Promise<Response> {
  try {
    return await handleAsNodeRequest(PORT, request)
  } catch (e) {
    console.error('revenue api bridge failed', new URL(request.url).pathname, errorText(e))
    return Response.json(
      { error: '수익 동기화 서버에서 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}

export default {
  async fetch(request: Request, workerEnv: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/app-revenue') {
        // vercel.json rewrite: /api/app-revenue -> /api/app-revenue/status
        url.pathname = '/api/app-revenue/status'
        return revenueApi(new Request(url, request))
      }
      if (/^\/api\/app-revenue\/[^/]+$/.test(url.pathname)) {
        return revenueApi(request)
      }
      return new Response(NOT_FOUND_BODY, {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-vercel-error': 'NOT_FOUND' },
      })
    }
    return workerEnv.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>
