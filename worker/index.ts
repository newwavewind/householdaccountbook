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
import { executeSyncJob, revenueApp, setRevenueSyncScheduler, type RevenueSyncTask } from '../server/dist/revenueServer.js'

type Env = {
  ASSETS: Fetcher
  REVENUE_JOBS: DurableObjectNamespace<RevenueSyncJob>
}

// Vercel shipped server/data via includeFiles; here it is bundled into the script.
;(globalThis as Record<string, unknown>).__REVENUE_REPORT_BUNDLE__ = JSON.stringify(reportBundle)

const PORT = 8080
revenueApp.listen(PORT)

setRevenueSyncScheduler(async (task) => {
  const ns = (env as unknown as Env).REVENUE_JOBS
  const stub = ns.get(ns.idFromName(task.job.id))
  await stub.start(JSON.parse(JSON.stringify(task)) as RevenueSyncTask)
})

export class RevenueSyncJob extends DurableObject {
  async start(task: RevenueSyncTask): Promise<void> {
    await this.ctx.storage.put('task', task)
    await this.ctx.storage.setAlarm(Date.now())
  }

  async alarm(): Promise<void> {
    const task = await this.ctx.storage.get<RevenueSyncTask>('task')
    // Remove first: like Vercel's single run, a killed job is not retried (it goes stale after 20 min).
    await this.ctx.storage.deleteAll()
    if (!task) return
    try {
      await executeSyncJob(task)
      console.log('revenue sync finished', task.job.id, task.job.state, `errors=${task.job.errors.length}`)
    } catch (e) {
      console.error('revenue sync failed', task.job.id, e instanceof Error ? e.message : e)
    }
  }
}

const NOT_FOUND_BODY = 'The page could not be found\n\nNOT_FOUND\n'

export default {
  async fetch(request: Request, workerEnv: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/app-revenue') {
        // vercel.json rewrite: /api/app-revenue -> /api/app-revenue/status
        url.pathname = '/api/app-revenue/status'
        return handleAsNodeRequest(PORT, new Request(url, request))
      }
      if (/^\/api\/app-revenue\/[^/]+$/.test(url.pathname)) {
        return handleAsNodeRequest(PORT, request)
      }
      return new Response(NOT_FOUND_BODY, {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-vercel-error': 'NOT_FOUND' },
      })
    }
    return workerEnv.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>
