import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import {
  parseMemoMapPayload,
  saveCalendarMemos,
  loadCalendarMemos,
  CALENDAR_MEMO_STORAGE_KEY,
  type CalendarDayMemo,
} from '../calendar/calendarMemoStorage'
import { mergeMemoMaps } from '../calendar/calendarMemoMerge'
import {
  CALENDAR_STICKY_NOTES_KEY,
  loadStickyNotes,
  parseStickyNotesPayload,
  saveStickyNotes,
  type CalendarStickyNote,
} from '../calendar/calendarStickyNotesStorage'
import { mergeDdayLists } from '../dday/ddayMerge'
import {
  DDAYS_STORAGE_KEY,
  loadDdays,
  parseDdaysPayload,
  saveDdays,
} from '../dday/ddayStorage'
import type { DdayEvent } from '../dday/ddayTypes'
import { useLedger } from '../hooks/useLedger'
import { getSupabase, isCloudSyncEnabled } from '../lib/supabaseClient'
import { ledgerBackendMode } from '../lib/ledgerBackend'
import { loadDiaryPending } from '../lib/diaryLocalStorage'
import { parseStickerRemotePayload } from '../calendar/useHouseholdCalendarStickers'

type DiaryBackupData = {
  memos: Record<string, CalendarDayMemo>
  ddays: DdayEvent[]
  stickers: CalendarStickyNote[]
}

/** 이 기기(로그인 전 저장분 + 아직 못 올린 것) + 클라우드 내용을 모아 백업 */
async function collectDiaryBackup(
  householdId: string | null,
): Promise<{ data: DiaryBackupData; cloudError: string | null }> {
  let memos = loadCalendarMemos()
  let ddays = loadDdays()
  let stickers = loadStickyNotes()
  let cloudError: string | null = null
  if (householdId) {
    const pm = loadDiaryPending('household_calendar_memos', householdId)
    if (pm != null) memos = mergeMemoMaps(memos, parseMemoMapPayload(pm))
    const pd = loadDiaryPending('household_ddays', householdId)
    if (pd != null) ddays = mergeDdayLists(ddays, parseDdaysPayload(pd))
    const ps = loadDiaryPending('household_calendar_stickers', householdId)
    if (ps != null) stickers = mergeStickyNotes(stickers, parseStickerRemotePayload(ps))

    const sb = getSupabase()
    if (!sb) {
      cloudError = 'Supabase 연결을 만들 수 없어요.'
    } else {
      const [m, d, st] = await Promise.all([
        sb.from('household_calendar_memos').select('payload').eq('id', householdId).maybeSingle(),
        sb.from('household_ddays').select('payload').eq('id', householdId).maybeSingle(),
        sb
          .from('household_calendar_stickers')
          .select('payload')
          .eq('id', householdId)
          .maybeSingle(),
      ])
      const err = m.error ?? d.error ?? st.error
      if (err) cloudError = err.message
      if (!m.error && m.data) memos = mergeMemoMaps(memos, parseMemoMapPayload(m.data.payload))
      if (!d.error && d.data) ddays = mergeDdayLists(ddays, parseDdaysPayload(d.data.payload))
      if (!st.error && st.data) {
        stickers = mergeStickyNotes(stickers, parseStickerRemotePayload(st.data.payload))
      }
    }
  }
  return { data: { memos, ddays, stickers }, cloudError }
}

function mergeStickyNotes(
  a: CalendarStickyNote[],
  b: CalendarStickyNote[],
): CalendarStickyNote[] {
  const map = new Map<string, CalendarStickyNote>()
  for (const n of a) map.set(n.id, n)
  for (const n of b) {
    const p = map.get(n.id)
    if (!p || n.updatedAt >= p.updatedAt) map.set(n.id, n)
  }
  return [...map.values()].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))
}

function parseCalendarSlice(v: unknown): Record<string, CalendarDayMemo> {
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return {}
    return parseMemoMapPayload(JSON.parse(t) as unknown)
  }
  return parseMemoMapPayload(v)
}

function parseDdaySlice(v: unknown): DdayEvent[] {
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return []
    const j = JSON.parse(t) as unknown
    if (Array.isArray(j)) return parseDdaysPayload({ events: j })
    return parseDdaysPayload(j)
  }
  if (Array.isArray(v)) return parseDdaysPayload({ events: v })
  return parseDdaysPayload(v)
}

function parseStickySlice(v: unknown): CalendarStickyNote[] {
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return []
    return parseStickyNotesPayload(JSON.parse(t) as unknown)
  }
  return parseStickyNotesPayload(v)
}

/** 내보내기 파일(v:1) */
function applyBundleV1(data: unknown, merge: boolean): string[] {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('통합 JSON은 객체여야 합니다.')
  }
  const r = data as Record<string, unknown>
  if (r.v !== 1) {
    throw new Error('통합 칸에는 「내보내기」로 받은 파일만 넣어 주세요. (맨 위에 "v": 1)')
  }

  const parts: string[] = []

  const calRaw = r[CALENDAR_MEMO_STORAGE_KEY]
  if (calRaw !== undefined && calRaw !== null && String(calRaw).trim() !== '') {
    let next = parseCalendarSlice(calRaw)
    if (merge) next = mergeMemoMaps(loadCalendarMemos(), next)
    saveCalendarMemos(next)
    parts.push(`날짜 일정 메모 ${Object.keys(next).length}일`)
  }

  const ddayRaw = r[DDAYS_STORAGE_KEY]
  if (ddayRaw !== undefined && ddayRaw !== null && String(ddayRaw).trim() !== '') {
    let next = parseDdaySlice(ddayRaw)
    if (merge) next = mergeDdayLists(loadDdays(), next)
    saveDdays(next)
    parts.push(`디데이 ${next.length}건`)
  }

  const stickyRaw = r[CALENDAR_STICKY_NOTES_KEY]
  if (stickyRaw !== undefined && stickyRaw !== null && String(stickyRaw).trim() !== '') {
    let next = parseStickySlice(stickyRaw)
    if (merge) next = mergeStickyNotes(loadStickyNotes(), next)
    saveStickyNotes(next)
    parts.push(`스티커 ${next.length}장`)
  }

  if (parts.length === 0) {
    throw new Error('백업 파일에 비어 있지 않은 항목이 없습니다.')
  }

  return parts
}

export default function DiaryRecoveryPage() {
  const [bundleText, setBundleText] = useState('')
  const [calendarText, setCalendarText] = useState('')
  const [ddayText, setDdayText] = useState('')
  const [stickyText, setStickyText] = useState('')
  const [merge, setMerge] = useState(true)
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  const { userId, householdId } = useLedger()
  const cloudHouseholdId =
    ledgerBackendMode() === 'supabase' && isCloudSyncEnabled() && userId && householdId
      ? householdId
      : null
  const [exporting, setExporting] = useState(false)

  const exportBackup = useCallback(async () => {
    setBanner(null)
    setExporting(true)
    try {
      const { data, cloudError } = await collectDiaryBackup(cloudHouseholdId)
      const bundle = {
        v: 1,
        exportedAt: new Date().toISOString(),
        [CALENDAR_MEMO_STORAGE_KEY]: JSON.stringify(data.memos),
        [DDAYS_STORAGE_KEY]: JSON.stringify({ events: data.ddays }),
        [CALENDAR_STICKY_NOTES_KEY]: JSON.stringify(data.stickers),
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `mj-diary-backup-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      // 바로 해제하면 일부 브라우저(사파리)에서 내려받기가 취소됨
      setTimeout(() => URL.revokeObjectURL(url), 30_000)
      const counts = `일정 ${Object.keys(data.memos).length}일 · 디데이 ${data.ddays.length}건 · 스티커 ${data.stickers.length}장`
      setBanner(
        cloudError
          ? {
              type: 'err',
              text: `클라우드 내용을 받지 못해 이 기기에 있는 것만 저장했어요(${counts}). 인터넷을 확인하고 다시 내보내 주세요. (${cloudError})`,
            }
          : {
              type: 'ok',
              text: `파일을 저장했어요(${counts}). 안전한 곳에 보관해 두세요.`,
            },
      )
    } catch (e) {
      setBanner({
        type: 'err',
        text: `내보내지 못했어요: ${e instanceof Error ? e.message : String(e)}`,
      })
    } finally {
      setExporting(false)
    }
  }, [cloudHouseholdId])

  const applyAll = useCallback(() => {
    setBanner(null)
    try {
      const parts: string[] = []

      if (bundleText.trim()) {
        const data = JSON.parse(bundleText) as unknown
        const ok = applyBundleV1(data, merge)
        parts.push(...ok)
      }

      if (calendarText.trim()) {
        let next = parseCalendarSlice(calendarText)
        if (merge) next = mergeMemoMaps(loadCalendarMemos(), next)
        saveCalendarMemos(next)
        parts.push(`날짜 일정(개별) ${Object.keys(next).length}일`)
      }

      if (ddayText.trim()) {
        let next = parseDdaySlice(ddayText)
        if (merge) next = mergeDdayLists(loadDdays(), next)
        saveDdays(next)
        parts.push(`디데이(개별) ${next.length}건`)
      }

      if (stickyText.trim()) {
        let next = parseStickySlice(stickyText)
        if (merge) next = mergeStickyNotes(loadStickyNotes(), next)
        saveStickyNotes(next)
        parts.push(`스티커(개별) ${next.length}장`)
      }

      if (parts.length === 0) {
        setBanner({ type: 'err', text: '붙여넣은 내용이 없습니다.' })
        return
      }

      setBanner({
        type: 'ok',
        text: `저장했습니다: ${parts.join(' · ')} → 다이어리에서 확인하세요.${
          cloudHouseholdId ? ' 다이어리 화면을 열면 가구 다이어리에 합쳐 올라갑니다.' : ''
        }`,
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setBanner({
        type: 'err',
        text: `JSON 형식 오류: ${msg}`,
      })
    }
  }, [bundleText, calendarText, ddayText, stickyText, merge, cloudHouseholdId])

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 md:px-6">
      <h1 className="font-serif-display text-xl font-semibold text-starbucks-green md:text-2xl">
        다이어리 데이터 복구
      </h1>
      <p className="mt-2 text-sm text-text-soft">
        내보내기는 이 기기와 {cloudHouseholdId ? '클라우드(가구 다이어리)' : '이 브라우저'}에 있는
        일정·디데이·스티커를 한 파일로 저장합니다. 적용하기는 이 브라우저의{' '}
        <strong className="text-text-primary">localStorage</strong>에 씁니다. 로그인해 가구에
        연결되어 있으면 다이어리 화면을 열 때 클라우드 내용과 합쳐 올라갑니다(클라우드에 있는 것은
        지우지 않습니다). 다른 PC·브라우저에 있던 값은 DevTools → Application → Local Storage에서
        복사해 아래에 붙여 주세요.
      </p>

      <Card className="mt-6 space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="primary"
            disabled={exporting}
            onClick={() => void exportBackup()}
          >
            {exporting
              ? '모으는 중…'
              : cloudHouseholdId
                ? '다이어리 전체 내보내기 (.json)'
                : '지금 이 기기 데이터 내보내기 (.json)'}
          </Button>
          <Link
            to="/calendar"
            className="text-sm font-medium text-green-accent underline underline-offset-2"
          >
            다이어리로 돌아가기
          </Link>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            checked={merge}
            onChange={(e) => setMerge(e.target.checked)}
            className="rounded border-border-strong"
          />
          기존 이 기기 데이터와 합치기 (같은 날·같은 id면 더 최근 수정이 우선)
        </label>
      </Card>

      {banner ? (
        <div
          className={`mt-4 rounded-[var(--radius-card)] border px-4 py-3 text-sm ${
            banner.type === 'ok'
              ? 'border-green-accent/40 bg-green-light/30 text-text-primary'
              : 'border-danger/40 bg-red-50/90 text-danger'
          }`}
        >
          {banner.text}
        </div>
      ) : null}

      <Card className="mt-6 space-y-3 p-5">
        <h2 className="text-sm font-semibold text-starbucks-green">1) 통합 백업 파일</h2>
        <p className="text-xs text-text-soft">
          「내보내기」로 받은 <code className="rounded bg-ceramic px-1">v: 1</code> JSON 전체를
          붙여 넣으세요.
        </p>
        <textarea
          className="min-h-[8rem] w-full rounded-md border border-border-default bg-surface-raised p-3 font-mono text-[11px] text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-green-accent/30"
          value={bundleText}
          onChange={(e) => setBundleText(e.target.value)}
          placeholder={'{\n  "v": 1,\n  "exportedAt": "...",\n  "gaegyeobu-calendar-v1": "...",\n  ...\n}'}
          spellCheck={false}
        />
      </Card>

      <Card className="mt-6 space-y-4 p-5">
        <h2 className="text-sm font-semibold text-starbucks-green">2) 개별 붙여넣기 (선택)</h2>
        <p className="text-xs text-text-soft">
          Application → Local Storage 에서 키 이름 그대로 복사합니다.{' '}
          <code className="rounded bg-ceramic px-1">{CALENDAR_MEMO_STORAGE_KEY}</code> 등.
        </p>

        <div>
          <label className="text-xs font-medium text-text-muted">날짜 일정 메모 (객체 JSON)</label>
          <textarea
            className="mt-1 min-h-[6rem] w-full rounded-md border border-border-default bg-surface-raised p-3 font-mono text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-green-accent/30"
            value={calendarText}
            onChange={(e) => setCalendarText(e.target.value)}
            spellCheck={false}
          />
        </div>
        <div>
          <label className="text-xs font-medium text-text-muted">
            디데이 (<code className="rounded bg-ceramic px-0.5">{'{ "events": [...] }'}</code> 또는
            배열)
          </label>
          <textarea
            className="mt-1 min-h-[6rem] w-full rounded-md border border-border-default bg-surface-raised p-3 font-mono text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-green-accent/30"
            value={ddayText}
            onChange={(e) => setDdayText(e.target.value)}
            spellCheck={false}
          />
        </div>
        <div>
          <label className="text-xs font-medium text-text-muted">스티커 (배열 JSON)</label>
          <textarea
            className="mt-1 min-h-[6rem] w-full rounded-md border border-border-default bg-surface-raised p-3 font-mono text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-green-accent/30"
            value={stickyText}
            onChange={(e) => setStickyText(e.target.value)}
            spellCheck={false}
          />
        </div>
      </Card>

      <div className="mt-6 flex flex-wrap gap-3">
        <Button type="button" variant="primary" onClick={applyAll}>
          위 내용 localStorage에 적용
        </Button>
        <Button
          type="button"
          variant="outlined"
          onClick={() => {
            setBundleText('')
            setCalendarText('')
            setDdayText('')
            setStickyText('')
            setBanner(null)
          }}
        >
          입력 비우기
        </Button>
      </div>
    </main>
  )
}
