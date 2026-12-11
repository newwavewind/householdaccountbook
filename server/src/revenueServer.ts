import { fetchProviderReport } from "./revenue/providerRetry.js"
import { signRefreshResult } from './revenue/refreshProof.js'
import { reportingApiErrorHint } from "./revenue/providerErrors.js"
import { errorDetail, isReadableKorean, isTimeoutError } from './revenue/errorText.js'
/** Private desktop connector. Never bind this service to a public interface. */
import express from 'express'
import { config } from 'dotenv'
import jwt from 'jsonwebtoken'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { authenticateRevenueRequest, type RevenueAuth } from './revenue/auth.js'
import { forgetMemoryJob, getJobStore, persistJobProgress, setHeldJobSource, type HeldJobSource, type RevenueJob } from './revenue/jobs.js'
import { envPem, googleServiceAccount, isCloudRuntime, isWorkersRuntime } from './revenue/credentials.js'
import { calendarDailyReportDates, appleMonthlyRetentionFrom, collectApplePeriods, currentMonth, partitionMissingReportMonths, revenueHistoryFrom, syncMonths } from './revenue/reportPolicy.js'
import { collectGoogleInstalls } from './revenue/googleInstalls.js'
import { collectGoogleReports, pushGoogleZipDocuments } from './revenue/googleReports.js'
import { enrichGoogleOrderProceeds } from './revenue/googleOrders.js'
import { appleDailyReportDates, appleFinancialReportRange, downloadAppleFinanceReport, downloadAppleSalesReport } from './revenue/appleReports.js'

function rebuildGoogleReportBundleFromCache(): { files: number; sales: number; earnings: number } {
  mkdirSync(googleImportDir, { recursive: true, mode: 0o700 })
  const bundle: Record<string, string> = {}
  let sales = 0
  let earnings = 0
  for (const name of readdirSync(googleImportDir)) {
    if (!name.endsWith('.zip')) continue
    const buf = readFileSync(join(googleImportDir, name))
    if (!(buf[0] === 0x50 && buf[1] === 0x4b)) continue
    bundle[name] = buf.toString('base64')
    if (/sales/i.test(name)) sales++
    else if (/earning/i.test(name)) earnings++
  }
  const json = JSON.stringify(bundle)
  for (const p of [
    resolve(root, '.revenue-cache/google-report-bundle.json'),
    resolve(root, 'server/data/google-report-bundle.json'),
  ]) {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, json, { mode: 0o600 })
  }
  return { files: Object.keys(bundle).length, sales, earnings }
}

function runNodeScript(scriptPath: string): Promise<{ ok: boolean; saved?: number; error?: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: root,
      env: { ...process.env, CHROME_CDP_URL: process.env.CHROME_CDP_URL || 'http://127.0.0.1:9222' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout?.on('data', (c) => { out += String(c) })
    child.stderr?.on('data', (c) => { err += String(c) })
    child.on('error', reject)
    child.on('close', (code) => {
      const line = out.trim().split('\n').filter(Boolean).pop() || ''
      try {
        const parsed = JSON.parse(line) as { ok: boolean; saved?: number; error?: string }
        if (code === 0 && parsed.ok) resolvePromise(parsed)
        else reject(new Error(parsed.error || err.trim() || `스크립트 종료 코드 ${code}`))
      } catch {
        reject(new Error(err.trim() || out.trim() || `스크립트 종료 코드 ${code}`))
      }
    })
  })
}

function resolveModuleDir(): string {
  try { return dirname(fileURLToPath(import.meta.url)) } catch { return '/bundle/server/dist' }
}
const moduleDir = resolveModuleDir()
// src/ → repo root is ../.. ; dist/ → repo root is ../..
const root = resolve(moduleDir, '../..')
const startedAt = Date.now()
const cloudFs = isCloudRuntime()
config({ path: resolve(root, '.env.revenue.local'), override: true, quiet: true } as Parameters<typeof config>[0])
if (!process.env.VERCEL) config({ path: resolve(root, 'web/.env.local'), quiet: true } as Parameters<typeof config>[0])
for (const key of [
  'ASC_KEY_PATH',
  'ASC_FINANCE_KEY_PATH',
  'ASC_APPS_KEY_PATH',
  'GOOGLE_PLAY_SA_JSON',
  'ASC_PRIVATE_KEY_PATH',
]) {
  const raw = process.env[key]
  if (raw && raw.length >= 2 && ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))) {
    process.env[key] = raw.slice(1, -1)
  }
}
const tokenFile = resolve(root, '.revenue-local-token')
// Lazy: Cloudflare Workers forbid random values and file I/O in global scope.
let localTokenValue: string | null = null
/** Desktop connector token. Cloud hosts accept signed-in users only, so no file is written there. */
function localToken(): string {
  if (cloudFs) return ''
  if (localTokenValue) return localTokenValue
  if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  localTokenValue = readFileSync(tokenFile, 'utf8').trim()
  return localTokenValue
}
const cacheDir = cloudFs ? '/tmp/revenue-cache' : resolve(root, '.revenue-cache')
const configFile = resolve(cacheDir, 'settings.json')
type Settings = { vendor: string; bucket: string; packages: string[] }
// Cloud hosts have no lasting disk (Workers /tmp ends with the request); found values live for this isolate only.
let cloudSettings: Partial<Settings> = {}
function settings(): Settings {
  let saved: Partial<Settings> = {}
  if (cloudFs) saved = cloudSettings
  else try { saved = JSON.parse(readFileSync(configFile, 'utf8')) } catch { /* first run */ }
  return { vendor: saved.vendor || process.env.ASC_VENDOR_NUMBER || '', bucket: saved.bucket || process.env.GOOGLE_PLAY_BUCKET || '', packages: saved.packages || (process.env.GOOGLE_PLAY_PACKAGES || '').split(',').filter(Boolean) }
}
const salesKeyPem = () => envPem('ASC_KEY_PEM', 'ASC_KEY_PATH')
const financeKeyPem = () => envPem('ASC_FINANCE_KEY_PEM', 'ASC_FINANCE_KEY_PATH') || salesKeyPem()
const appsKeyPem = () => envPem('ASC_APPS_KEY_PEM', 'ASC_APPS_KEY_PATH') || salesKeyPem()
// Read when used: a module-scope copy would miss values a host fills in after the module loads.
const financeKeyId = () => process.env.ASC_FINANCE_KEY_ID || process.env.ASC_KEY_ID || ''
const appsKeyId = () => process.env.ASC_APPS_KEY_ID || process.env.ASC_KEY_ID || ''
const googleSa = () => googleServiceAccount()
function connectionStatus() {
  const s = settings()
  const a = [!process.env.ASC_KEY_ID && 'Apple Key ID', !process.env.ASC_ISSUER_ID && 'Apple Issuer ID', !salesKeyPem() && 'Apple API 키'].filter(Boolean) as string[]
  const g = [!googleSa() && 'Google 서비스 계정'].filter(Boolean) as string[]
  return {
    apple: { configured: a.length === 0, reports: a.length === 0 && !!s.vendor, missing: [...a, ...(!s.vendor ? ['Apple 판매자 번호'] : [])] },
    google: { configured: g.length === 0, reports: g.length === 0 && !!s.bucket, missing: [...g, ...(!s.bucket ? ['Google 보고서 버킷 ID'] : [])] },
    settings: s,
    connector: { online: true, uptimeMs: Date.now() - startedAt, port: Number(process.env.REVENUE_PORT) || 4001, apiVersion: 2, syncScopes: ['month', 'range', 'all'], currentMonth: currentMonth(), historyFrom: historyFromMonth() },
  }
}
function saveSettings(next: Settings) {
  if (cloudFs) { cloudSettings = next; return }
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
  writeFileSync(configFile, JSON.stringify(next), { mode: 0o600 })
}
/** Play 재무 버킷·패키지, Apple 판매자 번호를 가능한 범위에서 자동 찾는다. */
async function discoverConnections(): Promise<{ vendor: string; bucket: string; packages: string[]; notes: string[] }> {
  const notes: string[] = []
  let vendor = settings().vendor
  let bucket = settings().bucket
  let packages = [...settings().packages]
  if (googleSa()) {
    try {
      const key = googleSa() as { project_id?: string; client_email: string; private_key: string }
      const token = await googleToken([
        'https://www.googleapis.com/auth/devstorage.read_only',
        'https://www.googleapis.com/auth/playdeveloperreporting',
        'https://www.googleapis.com/auth/androidpublisher',
      ])
      if (!bucket && key.project_id) {
        const listed = await (await request(
          `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(key.project_id)}&maxResults=200`,
          token,
        )).json() as { items?: { name: string }[] }
        const buckets = (listed.items || []).map(i => i.name).filter(n => /^pubsite_prod_(?:rev_)?[a-zA-Z0-9_-]+$/.test(n))
        if (buckets.length === 1) {
          bucket = buckets[0]
          notes.push(`Google 버킷 자동 감지: ${bucket}`)
        } else if (buckets.length > 1) {
          notes.push(`Google 버킷 후보 ${buckets.length}개: ${buckets.join(', ')} · 연결 설정에서 하나 선택해 주세요.`)
        } else {
          notes.push('Google pubsite 버킷을 찾지 못했습니다. Play Console → 수익 보고서의 Cloud Storage 버킷 ID를 입력해 주세요.')
        }
      }
      if (!packages.length) {
        try {
          let pageToken = ''
          const found: string[] = []
          do {
            const page = await (await request(
              `https://playdeveloperreporting.googleapis.com/v1beta1/apps:search?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
              token,
            )).json() as { apps?: { packageName: string }[]; nextPageToken?: string }
            for (const app of page.apps || []) found.push(app.packageName)
            pageToken = page.nextPageToken || ''
          } while (pageToken)
          if (found.length) {
            packages = found
            notes.push(`Google 앱 ${found.length}개 자동 감지`)
          }
        } catch (e) {
          notes.push(`Google 앱 목록 자동 검색 실패: ${message(e)}`)
        }
      }
    } catch (e) {
      notes.push(`Google 자동 감지 실패: ${message(e)}`)
    }
  }
  if (!vendor && salesKeyPem() && process.env.ASC_KEY_ID && process.env.ASC_ISSUER_ID) {
    // ASC API 에는 판매자 번호 목록이 없다. 환경변수만 받고, 없으면 안내한다.
    if (process.env.ASC_VENDOR_NUMBER && /^\d{4,20}$/.test(process.env.ASC_VENDOR_NUMBER)) {
      vendor = process.env.ASC_VENDOR_NUMBER
      notes.push('Apple 판매자 번호를 환경변수에서 읽었습니다.')
    } else {
      notes.push('Apple 판매자 번호는 App Store Connect → 지불 및 재무 보고서 상단에 있습니다. 한 번만 연결 설정에 저장하면 됩니다.')
    }
  }
  if ((vendor && vendor !== settings().vendor) || (bucket && bucket !== settings().bucket) || (packages.length && packages.join() !== settings().packages.join())) {
    saveSettings({ vendor: vendor || settings().vendor, bucket: bucket || settings().bucket, packages: packages.length ? packages : settings().packages })
  }
  return { vendor: settings().vendor, bucket: settings().bucket, packages: settings().packages, notes }
}
function providerHint(code: number): string {
  if (code === 403) return ' · 계정의 보고서 조회 권한을 확인해 주세요.'
  if (code === 401) return ' · 인증 설정을 확인해 주세요.'
  if (code === 429) return ' · 요청이 많아 스토어가 잠시 막았습니다. 몇 분 뒤 다시 동기화해 주세요.'
  if (code >= 500) return ' · 스토어 서버가 잠시 응답하지 않습니다. 잠시 뒤 다시 동기화해 주세요.'
  return ''
}
class ProviderError extends Error { constructor(public code: number, label: string, hint?: string) { super(`${label} (${code})${hint ? ` · ${hint}` : providerHint(code)}`); this.name = 'ProviderError' } }
type RequestLimits = { timeoutMs?: number; attempts?: number }
async function request(url: string, token: string, init: RequestInit = {}, limits: RequestLimits = {}) {
  const response = await fetchProviderReport(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers }, signal: init.signal, redirect: 'error' }, limits)
  if (!response.ok) {
    const hostname = new URL(url).hostname
    const payload: unknown = hostname === 'playdeveloperreporting.googleapis.com' && response.status === 403
      ? await response.json().catch(() => null) : null
    // 읽지 않은 본문은 연결을 붙잡는다. Workers 는 동시 연결이 6개라, 404 가 쌓이면 다음 요청이 줄을 서다 시간 초과로 끝난다(12-11).
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {})
    throw new ProviderError(response.status, hostname.includes('apple') ? 'Apple 요청 실패' : 'Google 요청 실패', reportingApiErrorHint(hostname, response.status, payload))
  }
  const size = Number(response.headers.get('content-length') || '0')
  if (size > 25 * 1024 * 1024) {
    await response.body?.cancel().catch(() => {})
    throw new Error('보고서가 25MB를 초과합니다. 기간을 줄여 주세요.')
  }
  return response
}
function appleToken(id = process.env.ASC_KEY_ID || '', pem = salesKeyPem()) {
  if (!id || !pem) throw new Error('Apple API 키 설정이 없습니다.')
  return jwt.sign({}, pem, { algorithm: 'ES256', keyid: id, issuer: process.env.ASC_ISSUER_ID, audience: 'appstoreconnect-v1', expiresIn: '15m' })
}
function appleFinanceToken() {
  return appleToken(financeKeyId(), financeKeyPem())
}
async function googleToken(scopes: string[]) {
  const key = googleSa()
  if (!key) throw new Error('Google 서비스 계정 설정이 없습니다.')
  const assertion = jwt.sign({ scope: scopes.join(' ') }, key.private_key, { algorithm: 'RS256', issuer: key.client_email, audience: 'https://oauth2.googleapis.com/token', expiresIn: '50m' })
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(25000) })
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new ProviderError(res.status, 'Google 인증 실패', res.status === 400 || res.status === 401 ? '서비스 계정 키가 맞는지 확인해 주세요.' : undefined) }
  return (await res.json() as { access_token: string }).access_token
}
type App = RevenueJob['apps'][number]
type Document = RevenueJob['documents'][number]
type Job = RevenueJob
const MAX_DIAGNOSTICS = 60
/** Screen text in plain Korean. The real cause (name and message, secrets removed) goes to the log
 * and to job.diagnostics so a failure can be traced without guessing. */
function message(e: unknown, job?: Pick<Job, 'diagnostics'>, context = ''): string {
  if (e instanceof ProviderError) return e.message
  const timedOut = isTimeoutError(e)
  if (!timedOut && isReadableKorean(e)) return e.message
  const detail = errorDetail(e)
  console.error('revenue sync error', context || '-', detail)
  if (job) {
    const list = (job.diagnostics ??= [])
    const line = `${context ? `${context}: ` : ''}${detail}`
    if (list.length < MAX_DIAGNOSTICS && !list.includes(line)) list.push(line)
  }
  if (timedOut) return '스토어 응답이 늦어 이번에는 가져오지 못했습니다. 저장된 자료는 그대로 두며, 잠시 뒤 다시 동기화해 주세요.'
  return '스토어에 연결하지 못했습니다. 잠시 뒤 다시 동기화해 주세요. 계속되면 연결 설정을 확인해 주세요.'
}
async function appleApps(job: Job, token: string) {
  let url: string | undefined = 'https://api.appstoreconnect.apple.com/v1/apps?limit=200'
  type Resource = { id: string; attributes: Record<string, string> }
  while (url) {
    if (!url.startsWith('https://api.appstoreconnect.apple.com/')) throw new Error('Unexpected pagination host')
    const page = await (await request(url, token)).json() as { data: Resource[]; links?: { next?: string } }
    for (const item of page.data) {
      const app: App = { id: `apple:${item.id}`, name: item.attributes.name, platform: 'apple', bundleId: item.attributes.bundleId, sku: item.attributes.sku, version: '', build: '', status: '상태 조회 중', updatedAt: new Date().toISOString(), source: 'api' }
      // One at a time: Workers keep six connections per run and the report downloads need them more.
      try {
        const versions = ((await (await request(`https://api.appstoreconnect.apple.com/v1/apps/${item.id}/appStoreVersions?limit=10&filter[platform]=IOS`, token)).json()) as { data?: Resource[] }).data || []
        versions.sort((a, b) => String(b.attributes?.createdDate || '').localeCompare(String(a.attributes?.createdDate || '')))
        app.version = versions[0]?.attributes?.versionString || ''
        app.status = versions[0]?.attributes?.appStoreState || '버전 없음'
      } catch (e) { app.status = '상태 확인 필요'; job.errors.push(`${app.name}: 버전 상태 조회 실패 · ${message(e, job, `Apple 버전 ${item.id}`)}`) }
      try {
        const builds = (await (await request(`https://api.appstoreconnect.apple.com/v1/builds?filter[app]=${item.id}&sort=-uploadedDate&limit=1`, token)).json()) as { data?: Resource[] }
        app.build = builds.data?.[0]?.attributes?.version || ''
      } catch (e) { job.errors.push(`${app.name}: 빌드 조회 실패 · ${message(e, job, `Apple 빌드 ${item.id}`)}`) }
      job.apps.push(app)
    }
    url = page.links?.next
  }
  job.completed.push('Apple 앱·빌드 목록')
}

function historyFromMonth(): string {
  return revenueHistoryFrom(process.env.REVENUE_HISTORY_FROM)
}
function monthFromYyyymm(yyyymm: string): string | null {
  const m = /^(\d{4})(\d{2})$/.exec(yyyymm)
  if (!m) return null
  const month = `${m[1]}-${m[2]}`
  return /^20\d{2}-(0[1-9]|1[0-2])$/.test(month) ? month : null
}

async function appleMonthlySales(job: Job, token: string, vendor: string, month: string) {
  job.progress = `Apple ${month} 월별 판매 보고서 확인 중`
  const text = await downloadAppleSalesReport({
    frequency: 'MONTHLY', date: month, vendor,
    request: url => request(url, token, { headers: { Accept: 'application/a-gzip' } }),
  })
  job.documents.push({ key: `apple-sales-month:${month}`, name: `Apple 월별 판매 ${month}`, text, period: month, source: 'api', fetchedAt: new Date().toISOString(), periodKind: 'calendar' })
}

async function appleDailySales(job: Job, token: string, vendor: string, month: string) {
  const today = new Date().toISOString().slice(0, 10)
  const financialRanges = job.documents.filter(document => document.key.startsWith('apple-finance:')).flatMap(document => {
    const range = appleFinancialReportRange(document.text)
    return range ? [range] : []
  })
  const plan = appleDailyReportDates({ month, today, financialRanges })
  if (plan.omitted) job.errors.push(`Apple 일별 보충 ${plan.omitted.start}~${plan.omitted.end}: 최신 확정 보고서 이후 기간이 길어 이번 조회는 최근 62일로 제한했습니다. 이전 기간은 미집계 상태입니다.`)
  let count = 0, unavailable = 0
  for (const date of plan.dates) {
    job.progress = `Apple ${date} 일별 판매 보고서 확인 중`
    try {
      const text = await downloadAppleSalesReport({
        frequency: 'DAILY', date, vendor,
        request: url => request(url, token, { headers: { Accept: 'application/a-gzip' } }),
      })
      job.documents.push({ key: `apple-sales:${date}`, name: `Apple 판매 ${date}`, text, period: date.slice(0, 7), source: 'api', fetchedAt: new Date().toISOString(), periodKind: 'calendar' }); count++
    } catch (e) {
      if (e instanceof ProviderError && e.code === 404) unavailable++
      else if (e instanceof ProviderError && e.code === 403) {
        job.errors.push('Apple 판매: API 키에 「매출 및 보고서」 권한이 없습니다. App Store Connect → 사용자 및 액세스 → 키 권한을 확인해 주세요.')
        return { count, unavailable, fatal: true as const }
      } else { job.errors.push(`Apple 일별 판매 ${date}: ${message(e, job, `Apple 일별 ${date}`)}`); return { count, unavailable, fatal: true as const } }
    }
  }
  return { count, unavailable, fatal: false as const }
}

async function appleCalendarDailySales(job: Job, token: string, month: string) {
  const vendor = settings().vendor
  if (!vendor) return
  const existing = new Set(job.documents.map(document => document.key))
  const dates = calendarDailyReportDates(month, new Date().toISOString().slice(0, 10))
  let collected = 0, missing = 0
  for (const date of dates) {
    if (existing.has(`apple-sales:${date}`)) continue
    job.progress = `Apple ${date} 일별 현황 가져오는 중`
    try {
      const text = await downloadAppleSalesReport({ frequency: 'DAILY', date, vendor,
        request: url => request(url, token, { headers: { Accept: 'application/a-gzip' } }),
      })
      job.documents.push({ key: `apple-sales:${date}`, name: `Apple 판매 ${date}`, text, period: month, source: 'api', fetchedAt: new Date().toISOString(), periodKind: 'calendar' })
      collected++
    } catch (error) {
      if (error instanceof ProviderError && error.code === 404) missing++
      else { job.errors.push(`Apple 일별 현황 ${date}: ${message(error, job, `Apple 일별 현황 ${date}`)}`); break }
    }
  }
  if (collected) job.completed.push(`Apple ${month} 일별 자료 ${collected}개 추가`)
  if (missing) job.errors.push(`Apple ${month} 일별 보고서 ${missing}일 미제공 · 무매출 또는 생성 지연일 수 있으며 0원으로 확정하지 않습니다.`)
}

/** Apple builds the finance file on request and can take well over the usual 25 seconds.
 * First pass: 50s, one more try. Months that still time out get one long try (2 min) later,
 * while the run still has time left. A miss never deletes the copy already saved in the app. */
const APPLE_FINANCE_LIMITS: RequestLimits = { timeoutMs: 50_000, attempts: 2 }
const APPLE_FINANCE_SLOW_LIMITS: RequestLimits = { timeoutMs: 120_000, attempts: 1 }
async function appleFinanceMonth(job: Job, token: string, vendor: string, month: string, limits: RequestLimits = APPLE_FINANCE_LIMITS) {
  const financeToken = financeKeyId() && financeKeyPem() ? appleFinanceToken() : token
  job.progress = `Apple ${month} 확정 재무 보고서 확인 중`
  const text = await downloadAppleFinanceReport({
    calendarMonth: month, vendor,
    request: url => request(url, financeToken, { headers: { Accept: 'application/a-gzip' } }, limits),
  })
  job.documents.push({ key: `apple-finance:${month}`, name: `Apple 확정 재무 ${month} (Apple 회계기간)`, text, period: month, source: 'api', fetchedAt: new Date().toISOString(), periodKind: 'fiscal' })
}

async function appleReports(job: Job, token: string, months: string[], deadlineAt = Infinity) {
  const vendor = settings().vendor
  if (!vendor) { job.errors.push('Apple 매출: 판매자 번호를 연결 설정에 입력해 주세요.'); return }
  const todayMonth = currentMonth()
  let monthlyOk = 0, financeOk = 0, expiredSales = 0
  const monthlyMiss: string[] = [], financeMiss: string[] = [], slowFinance: string[] = []
  const financeFailed = (month: string, error: unknown) => {
    if (error instanceof ProviderError && error.code === 404) financeMiss.push(month)
    else job.errors.push(`Apple 확정 재무 ${month}: ${message(error, job, `Apple 확정 재무 ${month}`)}`)
  }
  // Runs before the daily step (it needs the latest closed fiscal end) and again at the end.
  const retrySlowFinance = async () => {
    while (slowFinance.length) {
      const month = slowFinance.shift()!
      if (Date.now() + (APPLE_FINANCE_SLOW_LIMITS.timeoutMs ?? 0) + 30_000 > deadlineAt) {
        job.errors.push(`Apple 확정 재무 ${month}: Apple 응답이 늦어 이번에는 가져오지 못했습니다. 저장된 자료는 그대로 두며, 다시 동기화하면 다시 가져옵니다.`)
        continue
      }
      job.progress = `Apple ${month} 확정 재무 보고서 다시 확인 중(응답이 늦은 달)`
      try { await appleFinanceMonth(job, token, vendor, month, APPLE_FINANCE_SLOW_LIMITS); financeOk++ }
      catch (error) { financeFailed(month, error) }
    }
  }
  await collectApplePeriods({
    months, todayMonth, oldestSalesMonth: appleMonthlyRetentionFrom(todayMonth), includePreviousFinanceForCurrent: true,
    skippedSales: () => { expiredSales++ },
    monthly: async month => { await appleMonthlySales(job, token, vendor, month); monthlyOk++ },
    finance: async month => { await appleFinanceMonth(job, token, vendor, month); financeOk++ },
    daily: async month => {
      await retrySlowFinance()
      const daily = await appleDailySales(job, token, vendor, month)
      if (daily.count) job.completed.push(`Apple 일별 판매(미정산 기간 보충) ${daily.count}개`)
      if (daily.unavailable) job.errors.push(`Apple 일별 보고서 ${daily.unavailable}일 미제공 · 무매출 또는 생성 지연일 수 있으며 0원으로 확정하지 않습니다.`)
    },
    failed: (kind, month, error) => {
      if (kind === 'finance' && isTimeoutError(error)) {
        message(error, job, `Apple 확정 재무 ${month} 1차`)
        slowFinance.push(month)
      } else if (kind === 'finance') financeFailed(month, error)
      else if (error instanceof ProviderError && error.code === 404) monthlyMiss.push(month)
      else job.errors.push(`Apple 월별 판매 ${month}: ${message(error, job, `Apple 월별 판매 ${month}`)}`)
    },
    denied: error => error instanceof ProviderError && (error.code === 401 || error.code === 403),
  })
  await retrySlowFinance()
  if (expiredSales) job.completed.push(`안내 · Apple 오래된 월별 판매 ${expiredSales}개월은 1년 보존기간을 지나 API 재조회에서 제외했습니다. 기존 저장 자료는 유지하며 보관한 보고서를 가져올 수 있습니다.`)
  if (monthlyOk) job.completed.push(`Apple 월별 판매 ${monthlyOk}개월`)
  if (financeOk) job.completed.push(`Apple 확정 재무 ${financeOk}개월(Apple 회계월)`)
  for (const [prefix, title, missing] of [
    ['apple-sales', '월별 판매', monthlyMiss],
    ['apple-finance:', '확정 재무', financeMiss],
  ] as const) {
    const observed = job.documents.filter(document => document.key.startsWith(prefix)).map(document => document.period)
    const { beforeFirst, gaps } = partitionMissingReportMonths(missing, observed)
    if (beforeFirst.length) job.completed.push(`안내 · Apple ${title} ${beforeFirst[0]}~${beforeFirst[beforeFirst.length - 1]} 보고서는 확인되지 않았습니다. 최초 확인 기간 이전 자료를 0원으로 확정하지 않습니다.`)
    if (gaps.length) job.errors.push(`Apple ${title} ${gaps.length}개월 미제공 (${gaps.slice(0, 4).join(', ')}${gaps.length > 4 ? ' 외' : ''}) · 생성 지연·무매출 여부를 확인해 주세요. 0원으로 확정하지 않습니다.`)
  }
}
const GOOGLE_PACKAGE_LABELS: Record<string, string> = {
  'com.sanghyun.civillaw': '봄기출 공인중개사',
  'com.sanghyun.english': '봄기출 공무원영어',
  'com.sanghyun.gugeo': '봄기출 공무원국어',
  'com.sanghyun.publicofficial': '봄기출 공무원',
  'com.sanghyun.police': '봄기출 경찰공무원',
  'com.sanghyun.firefighter': '봄기출 소방공무원',
  'com.sanghyun.housing': '봄기출 주택관리사',
  'com.sanghyun.socialworker': '봄기출 사회복지사1급',
  'com.sanghyun.haengjeongsa': '봄기출 행정사',
  'com.sanghyun.semusa': '봄기출 세무사',
  'com.sanghyun.nomusa': '봄기출 공인노무사',
  'com.sanghyun.sonhae': '봄기출 손해평가사',
}
async function googleApps(job: Job, token: string) {
  const packages = new Map(settings().packages.map(p => [p, GOOGLE_PACKAGE_LABELS[p] || p]))
  try {
    let pageToken = ''
    do {
      const page = await (await request(`https://playdeveloperreporting.googleapis.com/v1beta1/apps:search?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, token)).json() as { apps?: { packageName: string; displayName: string }[]; nextPageToken?: string }
      for (const app of page.apps || []) packages.set(app.packageName, (app.displayName && app.displayName !== app.packageName ? app.displayName : GOOGLE_PACKAGE_LABELS[app.packageName]) || app.displayName || GOOGLE_PACKAGE_LABELS[app.packageName] || app.packageName)
      pageToken = page.nextPageToken || ''
    } while (pageToken)
  } catch (e) { job.errors.push(`Google 앱 검색: ${message(e, job, 'Google 앱 검색')}${packages.size ? ' · 등록된 패키지를 조회합니다.' : ' 연결 설정에 패키지명을 입력할 수 있습니다.'}`) }
  for (const [pkg, name] of packages) {
    if (!/^[A-Za-z0-9_.]+$/.test(pkg)) continue
    // Tracks require a temporary edit. It is discarded and NEVER committed.
    const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(pkg)}/edits`
    let edit = ''
    const app: App = { id: `google:${pkg}`, name, platform: 'google', bundleId: pkg, version: '', build: '', status: '상태 확인 필요', updatedAt: new Date().toISOString(), source: 'api' }
    try {
      edit = (await (await request(base, token, { method: 'POST', body: '{}' })).json() as { id: string }).id
      const tracks = await (await request(`${base}/${edit}/tracks`, token)).json() as { tracks?: { track: string; releases?: { name?: string; versionCodes?: string[]; status: string }[] }[] }
      const releases = (tracks.tracks || []).flatMap(t => (t.releases || []).map(r => ({ ...r, track: t.track }))).sort((a,b) => Math.max(...(b.versionCodes || ['0']).map(Number)) - Math.max(...(a.versionCodes || ['0']).map(Number)))
      const latest = releases[0]
      if (latest) { app.version = latest.name || ''; app.build = (latest.versionCodes || []).join(', '); app.status = `${latest.track} · ${latest.status}` }
      else app.status = '출시 트랙 없음'
    } catch (e) { job.errors.push(`${name}: ${message(e, job, `Google 트랙 ${pkg}`)}`) }
    finally {
      if (edit) {
        try {
          const done = await request(`${base}/${edit}`, token, { method: 'DELETE' })
          await done.body?.cancel().catch(() => {})
        } catch { job.errors.push(`${name}: 임시 조회 세션이 자동 만료될 예정입니다.`) }
      }
    }
    job.apps.push(app)
  }
  if (packages.size) job.completed.push('Google 앱·출시 트랙 목록')
}
const googleImportDir = resolve(cacheDir, 'imports/google')
function loadGoogleBundledReports(job: Job, months: string[]) {
  const candidates = [
    (process.env.GOOGLE_PLAY_REPORT_BUNDLE || '').trim(),
    // Cloudflare Worker: server/data/google-report-bundle.json is bundled as text (no includeFiles there).
    String((globalThis as Record<string, unknown>).__REVENUE_REPORT_BUNDLE__ || '').trim(),
    resolve(root, '.revenue-cache/google-report-bundle.json'),
    resolve(root, 'server/data/google-report-bundle.json'),
    resolve(moduleDir, '../data/google-report-bundle.json'),
  ].filter(Boolean)
  let bundle: Record<string, string> | null = null
  for (const raw of candidates) {
    try {
      const text = raw.startsWith('{') ? raw : existsSync(raw) ? readFileSync(raw, 'utf8') : ''
      if (!text) continue
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const entries = Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      bundle = { ...entries, ...(bundle || {}) }
    } catch {
      // One corrupt or incomplete bundle must not hide other available reports.
    }
  }
  if (!bundle || !Object.keys(bundle).length) return { sales: 0, earnings: 0 }
  const wanted = new Set(months.map((m) => m.replace('-', '')))
  let sales = 0, earnings = 0
  for (const [file, b64] of Object.entries(bundle)) {
    const match = /^(salesreport|earnings)_(\d{6})/.exec(file)
    if (!match) continue
    if (wanted.size && !wanted.has(match[2])) continue
    const month = monthFromYyyymm(match[2])
    if (!month) continue
    try {
      const bytes = new Uint8Array(Buffer.from(b64, 'base64'))
      if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) continue
      const kind = match[1] === 'salesreport' ? 'sales' as const : 'earnings' as const
      const n = pushGoogleZipDocuments(job, month, kind, `bundle/${file}`, bytes, 'cache')
      if (kind === 'sales') sales += n
      else earnings += n
    } catch (e) {
      job.errors.push(`Google 번들 ${file}: ${message(e, job, `Google 번들 ${file}`)}`)
    }
  }
  if (sales) job.completed.push(`Google 예상 매출 ${sales}개(캐시 번들)`)
  if (earnings) job.completed.push(`Google 확정 수익 ${earnings}개(캐시 번들)`)
  return { sales, earnings }
}

function loadGoogleLocalReports(job: Job, months: string[]) {
  // Cloud hosts have no Chrome download folder; touching the disk there only risks an error.
  if (cloudFs) return { sales: 0, earnings: 0 }
  let names: string[]
  try {
    mkdirSync(googleImportDir, { recursive: true, mode: 0o700 })
    names = readdirSync(googleImportDir)
  } catch (e) {
    message(e, job, 'Google 로컬 보고서 폴더')
    return { sales: 0, earnings: 0 }
  }
  const wanted = new Set(months.map((m) => m.replace('-', '')))
  let sales = 0, earnings = 0
  for (const file of names) {
    if (!file.endsWith('.zip')) continue
    const match = /^(salesreport|earnings)_(\d{6})/.exec(file)
    if (!match) continue
    if (wanted.size && !wanted.has(match[2])) continue
    const month = monthFromYyyymm(match[2])
    if (!month) continue
    const kind = match[1] === 'salesreport' ? 'sales' as const : 'earnings' as const
    try {
      const bytes = new Uint8Array(readFileSync(join(googleImportDir, file)))
      if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) continue
      const n = pushGoogleZipDocuments(job, month, kind, `local/${file}`, bytes, 'cache')
      if (kind === 'sales') sales += n
      else earnings += n
    } catch (e) {
      job.errors.push(`Google 로컬 보고서 ${file}: ${message(e, job, `Google 로컬 ${file}`)}`)
    }
  }
  if (sales) job.completed.push(`Google 예상 매출 ${sales}개(로컬·Chrome)`)
  if (earnings) job.completed.push(`Google 확정 수익 ${earnings}개(로컬·Chrome)`)
  return { sales, earnings }
}
async function googleReports(job: Job, token: string, months: string[]) {
  await collectGoogleReports({
    job, months, bucket: settings().bucket,
    request: url => request(url, token),
    loadCaches: () => { loadGoogleLocalReports(job, months); loadGoogleBundledReports(job, months) },
    errorMessage: e => message(e, job, 'Google 보고서'),
  })
  await enrichGoogleOrderProceeds({ job, month: new Date().toISOString().slice(0, 7), request: (url, signal) => request(url, token, { signal }) })
}
async function run(job: Job, months: string[], dailyMonth?: string, deadlineAt = Infinity) {
  const status = connectionStatus()
  const tasks: Promise<unknown>[] = []
  const fail = (context: string) => (e: unknown) => { job.errors.push(message(e, job, context)) }
  job.progress = `전체 ${months.length}개월(${months[0]}~${months[months.length - 1]}) 동기화 중`
  if (status.apple.configured) tasks.push((async () => {
    const salesToken = appleToken()
    const appsToken = (appsKeyId() && appsKeyPem()) ? appleToken(appsKeyId(), appsKeyPem()) : salesToken
    await Promise.allSettled([
      appleApps(job, appsToken).catch(fail('Apple 앱 목록')),
      (async () => { await appleReports(job, salesToken, months, deadlineAt); if (dailyMonth) await appleCalendarDailySales(job, salesToken, dailyMonth) })().catch(fail('Apple 보고서')),
    ])
  })().catch(fail('Apple 연결')))
  else job.errors.push('Apple API 키 설정이 필요합니다.')
  if (status.google.configured) tasks.push((async () => {
    const token = await googleToken(['https://www.googleapis.com/auth/androidpublisher', 'https://www.googleapis.com/auth/playdeveloperreporting', 'https://www.googleapis.com/auth/devstorage.read_only'])
    await Promise.allSettled([
      googleApps(job, token).catch(fail('Google 앱 목록')),
      googleReports(job, token, months).catch(fail('Google 보고서')),
      collectGoogleInstalls({ job, bucket:settings().bucket, packages:settings().packages, month:dailyMonth || months[months.length-1], request:url=>request(url,token), errorMessage:e => message(e, job, 'Google 설치 통계') }),
    ])
  })().catch(fail('Google 연결')))
  else job.errors.push('Google 서비스 계정 설정이 필요합니다.')
  await Promise.allSettled(tasks)
  job.state = 'done'
  job.progress = finishedProgress(job, months)
}
function finishedProgress(job: Job, months: string[]) {
  const live = job.documents.filter(document => document.source !== 'cache').length
  const cached = job.documents.filter(document => document.source === 'cache').length
  return `${months[0]}~${months[months.length - 1]} (${months.length}개월) · 스토어 보고서 ${live}개${cached ? ` · 저장본 ${cached}개` : ''}${job.errors.length ? ` · 확인할 항목 ${job.errors.length}개` : ' · 동기화 완료'}`
}
export type RevenueSyncTask = { job: Job; auth: RevenueAuth; months: string[]; dailyMonth?: string }
export type RevenueSyncOutcome = { job: Job; persisted: boolean }
/** Wall-clock budget for one sync, leaving time to save before the host stops the work:
 * Vercel maxDuration 300s, Durable Object alarm 15 min, and the 20-minute stale cut-off everywhere. */
function defaultJobBudgetMs(): number {
  const configured = Number(process.env.REVENUE_JOB_BUDGET_MS)
  if (Number.isFinite(configured) && configured >= 60_000) return configured
  if (process.env.VERCEL) return 270_000
  if (isWorkersRuntime()) return 13 * 60_000
  return 18 * 60_000
}
const JOB_DEADLINE_ERROR = '동기화 시간이 길어져 여기까지 가져온 자료만 저장했습니다. 빠진 보고서는 다음 동기화에서 다시 가져오며, 저장된 자료는 그대로 둡니다.'
async function saveFinished(job: Job, auth: RevenueAuth): Promise<boolean> {
  const store = getJobStore(auth)
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await store.set(job, auth)) return true
    await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)))
  }
  return false
}
function sealForSharing(job: Job) {
  if (!job.sharedOwnerId) return
  try { job.refreshProof = signRefreshResult(job) }
  catch (e) { job.refreshProof = undefined; job.errors.push(message(e, job, '공유 새로고침 서명')) }
}
/** Body of one sync. Vercel runs it in waitUntil; the Cloudflare Worker runs it in a Durable Object alarm.
 * Always ends with one final save; `persisted` is false when that save failed (the caller may hold the result). */
export async function executeSyncJob({ job, auth, months, dailyMonth }: RevenueSyncTask, options: { budgetMs?: number } = {}): Promise<RevenueSyncOutcome> {
  const deadlineAt = Math.min(Date.now() + (options.budgetMs ?? defaultJobBudgetMs()), job.started + 18 * 60_000)
  // One progress write at a time: a slow "running" write must never land after the final "done" write.
  let progressWrite: Promise<unknown> | null = null
  const writeProgress = () => {
    if (!progressWrite) progressWrite = persistJobProgress(job, auth).catch(() => {}).finally(() => { progressWrite = null })
    return progressWrite
  }
  let finished: Job = job
  const progressTimer = setInterval(() => { void writeProgress() }, 4000)
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  try {
    const work = (async () => {
      const s = settings()
      if (!s.vendor || !s.bucket || !s.packages.length) {
        job.progress = '연결 정보 자동 감지 중…'
        await writeProgress()
        try {
          const discovered = await discoverConnections()
          job.errors.push(...discovered.notes.filter(n => /실패|찾지|입력|후보|판매자/.test(n)))
        } catch (e) {
          job.errors.push(message(e, job, '연결 정보 자동 감지'))
        }
      }
      await run(job, months, dailyMonth, deadlineAt)
      return 'done' as const
    })()
    const outOfTime = new Promise<'deadline'>(resolve => { deadlineTimer = setTimeout(() => resolve('deadline'), Math.max(0, deadlineAt - Date.now())) })
    if (await Promise.race([work, outOfTime]) === 'deadline') {
      // Unfinished requests keep running but can no longer change what is saved.
      work.catch(() => {})
      console.error('revenue sync hit its time budget', job.id, job.progress)
      finished = structuredClone(job)
      finished.errors.push(JOB_DEADLINE_ERROR)
      finished.state = 'done'
      finished.progress = finishedProgress(finished, months)
    }
  } catch (e) {
    job.errors.push(message(e, job, '동기화'))
    job.state = 'done'
    job.progress = '확인할 항목이 있습니다.'
  } finally {
    clearInterval(progressTimer)
    clearTimeout(deadlineTimer)
  }
  if (progressWrite) await progressWrite
  sealForSharing(finished)
  const persisted = await saveFinished(finished, auth)
  if (!persisted) console.error('revenue sync result not saved', finished.id)
  return { job: finished, persisted }
}
export const INTERRUPTED_JOB_ERROR = '동기화 도중 서버가 다시 시작돼 멈췄습니다. 저장된 자료는 그대로 있습니다. 다시 동기화해 주세요.'
/** A run that was cut off (deploy or restart while working). Close it so polling never waits on it. */
export async function finalizeInterruptedJob({ job, auth }: RevenueSyncTask): Promise<RevenueSyncOutcome> {
  const closed: Job = { ...job, state: 'done', progress: '확인할 항목이 있습니다.', errors: [...job.errors, INTERRUPTED_JOB_ERROR] }
  const persisted = await saveFinished(closed, auth)
  return { job: closed, persisted }
}
export { forgetMemoryJob }
/** Cloudflare Worker: results a Durable Object kept because it could not save them. */
export function setRevenueHeldJobSource(source: HeldJobSource | null) { setHeldJobSource(source) }
export type { RevenueJob, HeldJobSource }
type SyncScheduler = (task: RevenueSyncTask) => Promise<void>
let syncScheduler: SyncScheduler | null = null
/** Hosts without a long-lived waitUntil (Cloudflare Workers) hand the job to durable background work. */
export function setRevenueSyncScheduler(next: SyncScheduler | null) { syncScheduler = next }
type Handler = (req: express.Request, res: express.Response, next: express.NextFunction) => unknown
/** Express 4 does not catch rejected promises; without this a failed await leaves the request hanging. */
const route = (handler: Handler): express.RequestHandler => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next)
}
const DEFAULT_ALLOWED_ORIGINS = 'http://127.0.0.1:5174,http://localhost:5174,http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4180,http://localhost:4180,https://householdaccountbook.vercel.app,https://mj.bomgichul.com,https://newwavewind.github.io'
/** Vercel previews of this project only (householdaccountbook-<hash>-<team>.vercel.app), not every vercel.app site. */
const PROJECT_PREVIEW_ORIGIN = /^https:\/\/householdaccountbook(?:-[a-z0-9-]+)?\.vercel\.app$/i
const app = express()
app.disable('x-powered-by')
app.use(route(async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const origin = req.headers.origin
  const allowed = (process.env.REVENUE_ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS).split(',').map(s => s.trim()).filter(Boolean)
  const sameOrigin = Boolean(origin && req.headers.host && origin === `https://${req.headers.host}`)
  const originAllowed = !origin || sameOrigin || allowed.includes('*') || allowed.includes(origin) || PROJECT_PREVIEW_ORIGIN.test(origin || '')
  if (origin && originAllowed) {
    res.set('Access-Control-Allow-Origin', origin)
    res.set('Access-Control-Allow-Credentials', 'true')
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Revenue-Local-Token, X-Revenue-Shared')
    res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS')
    res.set('Access-Control-Max-Age', '600')
  }
  res.set('Vary', 'Origin')
  if (req.method === 'OPTIONS') {
    if (!originAllowed) return res.status(403).json({ error: '허용되지 않은 요청입니다.' })
    return res.status(204).end()
  }
  if (origin && !originAllowed) {
    return res.status(403).json({ error: '허용되지 않은 요청입니다.' })
  }
  const authResult = await authenticateRevenueRequest(req, localToken())
  if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error })
  ;(req as express.Request & { revenueAuth?: RevenueAuth }).revenueAuth = authResult.auth
  next()
}))
app.use(express.json({ limit: '16kb' }))
function reqAuth(req: express.Request): RevenueAuth {
  return (req as express.Request & { revenueAuth: RevenueAuth }).revenueAuth
}
app.get('/api/app-revenue/status', (_req, res) => res.json(connectionStatus()))
app.post('/api/app-revenue/discover', route(async (_req, res) => {
  try {
    const discovered = await discoverConnections()
    res.json({ ...connectionStatus(), discovered })
  } catch (e) {
    res.status(500).json({ error: message(e, undefined, '연결 정보 자동 감지') })
  }
}))
app.put('/api/app-revenue/settings', (req, res) => {
  const { vendor, bucket, packages } = req.body || {}
  if (typeof vendor !== 'string' || (vendor && !/^\d{4,20}$/.test(vendor)) || typeof bucket !== 'string' || (bucket && !/^pubsite_prod_(?:rev_)?[a-zA-Z0-9_-]+$/.test(bucket)) || !Array.isArray(packages) || packages.length > 100 || packages.some((p: unknown) => typeof p !== 'string' || !/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/.test(p as string))) return res.status(400).json({ error: '판매자 번호·버킷 ID·패키지명 형식을 확인해 주세요.' })
  // The cloud server has no lasting disk and syncs run in a separate worker, so a value saved here would be silently lost.
  if (cloudFs) return res.status(409).json({ error: '웹 서버의 연결 설정은 여기서 바꿀 수 없습니다. 판매자 번호·버킷·패키지는 서버 환경 설정(ASC_VENDOR_NUMBER·GOOGLE_PLAY_BUCKET·GOOGLE_PLAY_PACKAGES)에서 바꿔 주세요.' })
  saveSettings({ vendor, bucket, packages })
  res.json(connectionStatus())
})
function syncResponse(job: Job, months: string[]) {
  return { id: job.id, range: { from: months[0], to: months[months.length - 1], months: months.length } }
}
app.post('/api/app-revenue/sync', route(async (req, res) => {
  const todayMonth = currentMonth()
  let months: string[]
  try {
    months = syncMonths(req.body, todayMonth, historyFromMonth())
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : '동기화할 기간을 확인해 주세요.' })
  }
  const dailyMonth = req.body?.dailyMonth ?? (months.includes(todayMonth) ? todayMonth : undefined)
  if (dailyMonth !== undefined && (typeof dailyMonth !== 'string' || !months.includes(dailyMonth))) return res.status(400).json({ error: '일별 자료 조회 월을 확인해 주세요.' })
  const auth = reqAuth(req)
  if (auth.mode === 'user' && auth.sharedOwnerId && !process.env.REVENUE_REFRESH_SIGNING_KEY) return res.status(503).json({ error: '공유 새로고침 설정을 확인해 주세요.' })
  const store = getJobStore(auth)
  const active = await store.findRunning(auth)
  // Reattach after a reload/HMR instead of rejecting the caller or starting duplicate work.
  if (active) return res.json({ id: active.id, reused: true })
  const job: Job = {
    id: randomUUID(),
    state: 'running',
    progress: months.length > 1
      ? `전체 ${months.length}개월(${months[0]}~${months[months.length - 1]}) 연결 중`
      : '스토어에 연결 중',
    apps: [],
    documents: [],
    errors: [],
    completed: [],
    started: Date.now(),
    userId: auth.mode === 'user' ? auth.user.id : undefined,
    sharedOwnerId: auth.mode === 'user' ? auth.sharedOwnerId : undefined,
  }
  // Pollers read the job from this store; starting work they cannot see would look like an expired record.
  if (!await store.set(job, auth)) {
    forgetMemoryJob(job.id)
    return res.status(503).json({ error: '동기화 기록을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' })
  }
  const task: RevenueSyncTask = { job, auth, months, dailyMonth }
  if (syncScheduler) {
    try {
      await syncScheduler(task)
      forgetMemoryJob(job.id)
    } catch (e) {
      job.errors.push(message(e, job, '동기화 예약'))
      job.state = 'done'
      job.progress = '확인할 항목이 있습니다.'
      await store.set(job, auth)
    }
    return res.json(syncResponse(job, months))
  }
  const work = executeSyncJob(task).catch(e => { console.error('revenue sync crashed', job.id, errorDetail(e)) })
  try {
    const { waitUntil } = await import('@vercel/functions')
    waitUntil(work)
  } catch {
    void work
  }
  res.json(syncResponse(job, months))
}))
async function sendJob(id: string, req: express.Request, res: express.Response) {
  const auth = reqAuth(req)
  const job = await getJobStore(auth).get(id, auth)
  if (!job) return res.status(404).json({ error: '동기화 기록이 만료되었습니다.' })
  res.json(job.state === 'running' ? { ...job, documents: [], apps: [] } : job)
}
app.get('/api/app-revenue/sync/:id', route((req, res) => sendJob(req.params.id, req, res)))
// Vercel catch-all under /api/app-revenue only matches a single segment, so polling uses /job?id=
app.get('/api/app-revenue/job', route((req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id : ''
  if (!id) return res.status(400).json({ error: '동기화 ID가 필요합니다.' })
  return sendJob(id, req, res)
}))
app.get('/api/app-revenue/google-setup', (_req, res) => {
  const sa = googleSa()
  const s = settings()
  const status = connectionStatus()
  const missing = status.google.missing ?? []
  res.json({
    saEmail: sa?.client_email || '',
    bucket: s.bucket,
    google: status.google,
    steps: [
      {
        id: 'api',
        title: 'Play Developer Reporting API',
        body: 'Cloud에서 API를 사용 설정합니다.',
        done: !missing.some((m) => /Reporting API|SERVICE_DISABLED/i.test(m)),
        link: 'https://console.cloud.google.com/apis/library/playdeveloperreporting.googleapis.com',
      },
      {
        id: 'sa',
        title: '서비스 계정 Play Console 권한',
        body: sa?.client_email ? `${sa.client_email} 에 재무·앱 조회 권한` : '서비스 계정 이메일 확인',
        done: Boolean(status.google.configured),
      },
      {
        id: 'bucket',
        title: 'GCS 버킷 ACL',
        body: s.bucket ? `${s.bucket} 읽기 권한` : '버킷 ID 입력',
        done: Boolean(status.google.reports && !missing.some((m) => /GCS|403|ACL/.test(m))),
      },
      {
        id: 'bundle',
        title: 'PC Chrome 번들(임시)',
        body: 'GCS 불가 시 PC에서 zip 갱신 후 배포',
        done: Boolean(status.google.reports),
      },
    ],
  })
})
app.post('/api/app-revenue/refresh-play-bundle', route(async (_req, res) => {
  if (isCloudRuntime()) {
    return res.status(403).json({ error: 'PC Chrome 번들 갱신은 로컬 커넥터에서만 실행할 수 있습니다.' })
  }
  try {
    const script = resolve(root, 'server/scripts/fetchPlayReportsCdp.mjs')
    if (!existsSync(script)) return res.status(500).json({ error: 'Play fetch 스크립트를 찾지 못했습니다.' })
    await runNodeScript(script)
    const rebuilt = rebuildGoogleReportBundleFromCache()
    res.json({ ok: true, ...rebuilt })
  } catch (e) {
    res.status(500).json({ error: message(e, undefined, 'Play 번들 갱신') })
  }
}))

// Last stop for thrown errors: a readable answer for the screen, the real cause in the log.
app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  void _next
  const status = typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 500
  if (status >= 400 && status < 500) {
    // body-parser: malformed JSON or a body over the limit.
    return res.status(status).json({ error: '요청 형식을 확인해 주세요.' })
  }
  console.error('revenue api error', req.method, (req.url || '').split('?')[0], errorDetail(error))
  if (res.headersSent) return
  res.status(500).json({ error: isReadableKorean(error) ? error.message : '수익 동기화 서버에서 오류가 났습니다. 잠시 뒤 다시 시도해 주세요.' })
})

export { app as revenueApp }

if (!process.env.VERCEL && process.env.REVENUE_EXPORT_ONLY !== '1') {
  const host = process.env.REVENUE_BIND || '127.0.0.1'
  const port = Number(process.env.REVENUE_PORT) || 4001
  app.listen(port, host, () => console.log(`Private revenue connector ready on ${host}:${port}`))
}
