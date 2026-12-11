import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { KakaoTalkShareIconButton } from '../components/KakaoTalkShareIconButton'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import {
  getDayEvents,
  setCalendarDayEvents,
  type CalendarDayEvent,
  type CalendarDayMemo,
} from '../calendar/calendarMemoStorage'
import { lunarCellInfo } from '../calendar/lunarDisplay'
import {
  CalendarDecoOverlay,
  CalendarDetailDecoBand,
} from '../calendar/CalendarDecoOverlay'
import { calendarDecoHostClass } from '../calendar/calendarDecorationStyles'
import { useCalendarDecoration } from '../calendar/calendarDecorationContextObject'
import { CalendarMonthHeading } from '../calendar/CalendarMonthHeading'
import CalendarStickyNotesBoard from '../calendar/CalendarStickyNotesBoard'
import { useHouseholdCalendarMemos } from '../calendar/useHouseholdCalendarMemos'
import { useHouseholdCalendarStickers } from '../calendar/useHouseholdCalendarStickers'
import { useDiaryCloudMigration } from '../hooks/useDiaryCloudMigration'
import { buildDdaySummaryLines, eventsOnCalendarDay } from '../dday/ddayCompute'
import { DdaySummaryTicker } from '../dday/DdaySummaryTicker'
import { useHouseholdDDays } from '../dday/useHouseholdDDays'
import { useLedger } from '../hooks/useLedger'
import {
  calendarLabelTextClass,
  ensureOfficialHolidaysRemote,
  getCalendarDayLabels,
  holidayLabel,
  invalidateHolidayLabelCaches,
  isRedCalendarDay,
} from '../lib/holidays'
import { CalendarDayLabelsInline } from '../components/CalendarDayLabelsInline'
import { MarqueeTicker, type MarqueeSegment } from '../components/MarqueeTicker'
import { MarqueeTickerRows, type MarqueeTickerRow } from '../components/MarqueeTickerRows'
import { isCloudSyncEnabled } from '../lib/supabaseClient'
import { ledgerBackendMode } from '../lib/ledgerBackend'
import {
  calendarEventInkTextClass,
  calendarEventInkTextStyle,
  resolveCalendarEventMemoInk,
  type CalendarEventInkId,
} from '../calendar/calendarEventInk'
import { CalendarEventMemoTintPicker } from '../calendar/CalendarEventMemoTintPicker'
import { CalendarEventRichField } from '../calendar/CalendarEventRichField'
import type { StickyTint } from '../calendar/calendarStickyNotesStorage'
import {
  STICKY_THEMES,
  calendarDecoDayCellBgClass,
  stickyTintCalendarCellBg,
  stickyTintCardChrome,
  stickyTintDetailEventChrome,
} from '../calendar/stickyNoteTheme'
import {
  extractFirstImageSrc,
  extractHtmlPreviewTypography,
  htmlToPlain,
  htmlWithoutImages,
  sanitizeCalendarEventHtml,
} from '../calendar/calendarHtmlSanitize'
import type { DdayEvent } from '../dday/ddayTypes'
import { stableStringify } from '../calendar/diarySyncMerge'

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

const CALENDAR_DAY_CELL =
  'calendar-day-cell relative flex min-h-[5.75rem] w-full cursor-pointer flex-col overflow-hidden rounded-none border-0 px-1 py-1.5 text-left transition-colors active:scale-[0.98] md:min-h-[7rem] md:px-1.5 md:py-2'

function onCalendarDayCellKeyDown(
  e: ReactKeyboardEvent,
  onActivate: () => void,
) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    onActivate()
  }
}

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

function todayIso() {
  const n = new Date()
  return `${n.getFullYear()}-${pad2(n.getMonth() + 1)}-${pad2(n.getDate())}`
}

function toIso(y: number, m: number, d: number) {
  return `${y}-${pad2(m + 1)}-${pad2(d)}`
}

function buildGrid(year: number, monthIndex: number) {
  const start = new Date(year, monthIndex, 1)
  const pad = start.getDay()
  const cells: { iso: string; day: number; inMonth: boolean }[] = []
  const gridStart = new Date(year, monthIndex, 1 - pad)
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart)
    d.setDate(gridStart.getDate() + i)
    cells.push({
      iso: toIso(d.getFullYear(), d.getMonth(), d.getDate()),
      day: d.getDate(),
      inMonth: d.getMonth() === monthIndex,
    })
  }
  return cells
}

function parseValidIsoDay(raw: string): { y: number; m: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const [y, mo, dd] = raw.split('-').map(Number) as [number, number, number]
  const dt = new Date(y, mo - 1, dd)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== dd) {
    return null
  }
  return { y, m: mo - 1 }
}

function formatSelectedHeading(iso: string) {
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date(`${iso}T12:00:00`))
}

/** 요약 모달 제목 줄: 본문(연월일)과 요일 토큰 분리 */
function splitSelectedHeadingForPeek(iso: string): { main: string; weekday: string } {
  const full = formatSelectedHeading(iso).trim()
  const tokens = full.split(/\s+/).filter(Boolean)
  if (tokens.length < 2) return { main: full, weekday: '' }
  const weekday = tokens[tokens.length - 1]!
  const main = tokens.slice(0, -1).join(' ')
  return { main, weekday }
}

function memoHasContent(memo: CalendarDayMemo | undefined): boolean {
  return getDayEvents(memo).length > 0
}

/** 달력 칸 색 — 첫 번째 일정의 메모지 색과 동일하게 */
function firstEventPaperTint(memo: CalendarDayMemo | undefined): StickyTint {
  return getDayEvents(memo)[0]?.memoTint ?? 'white'
}

function formatTimeKo(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
  if (!m) return hhmm
  return `${m[1]}:${m[2]}`
}

function mergeCalendarEventToUnifiedMemo(e: CalendarDayEvent): CalendarDayEvent {
  const lhRaw = e.labelHtml?.trim()
  const nhRaw = e.noteHtml?.trim()
  const lh = lhRaw ? sanitizeCalendarEventHtml(lhRaw) : ''
  const nh = nhRaw ? sanitizeCalendarEventHtml(nhRaw) : ''
  const lp = typeof e.label === 'string' ? e.label.trim() : ''
  const np = typeof e.note === 'string' ? e.note.trim() : ''

  const hasLh = !!(lh && htmlToPlain(lh))
  const hasNh = !!(nh && htmlToPlain(nh))
  const hasLp = !!lp
  const hasNp = !!np

  let noteHtml: string | undefined
  let notePlain: string | undefined

  if (hasLh && hasNh) {
    noteHtml = sanitizeCalendarEventHtml(`${lh}${nh}`)
    notePlain = htmlToPlain(noteHtml) || undefined
  } else if (hasLh) {
    noteHtml = lh
    notePlain = htmlToPlain(lh) || undefined
  } else if (hasNh) {
    noteHtml = nh
    notePlain = htmlToPlain(nh) || undefined
  } else if (hasLp && hasNp) {
    notePlain = `${lp}\n\n${np}`
  } else if (hasLp) {
    notePlain = lp
  } else if (hasNp) {
    notePlain = np
  }

  const memoInk = resolveCalendarEventMemoInk(e)

  return {
    ...e,
    label: '',
    labelHtml: undefined,
    labelInk: undefined,
    note: notePlain,
    noteHtml: noteHtml?.trim() ? noteHtml : undefined,
    noteInk: memoInk && memoInk !== 'default' ? memoInk : undefined,
  }
}

function calendarCellBackgroundImage(
  memo: CalendarDayMemo | undefined,
): string | null {
  for (const e of getDayEvents(memo)) {
    const merged = mergeCalendarEventToUnifiedMemo(e)
    const src =
      extractFirstImageSrc(merged.noteHtml) ??
      extractFirstImageSrc(e.noteHtml) ??
      extractFirstImageSrc(e.labelHtml)
    if (src) return src
  }
  return null
}

type CalendarCellPreview = {
  text: string
  ink: CalendarEventInkId | undefined
  fontFamily?: string
  fontSize?: string
}

function calendarCellPreviewContent(e: CalendarDayEvent): CalendarCellPreview | null {
  const ink = resolveCalendarEventMemoInk(e)
  const noteSan =
    e.noteHtml?.trim() ? sanitizeCalendarEventHtml(e.noteHtml) : ''
  if (noteSan) {
    const plain = htmlToPlain(htmlWithoutImages(noteSan))
    if (plain) {
      const typo = extractHtmlPreviewTypography(noteSan)
      return { text: plain, ink, ...typo }
    }
  }
  const nt = e.note?.trim()
  if (nt) return { text: nt, ink }

  const labelSan =
    e.labelHtml?.trim() ? sanitizeCalendarEventHtml(e.labelHtml) : ''
  if (labelSan) {
    const plain = htmlToPlain(htmlWithoutImages(labelSan))
    if (plain) {
      const typo = extractHtmlPreviewTypography(labelSan)
      return { text: plain, ink, ...typo }
    }
  }
  const lt = typeof e.label === 'string' ? e.label.trim() : ''
  if (lt) return { text: lt, ink }

  const t = typeof e.time === 'string' ? e.time.trim() : ''
  if (t) return { text: formatTimeKo(t), ink }

  return null
}

type DayMemoPanelProps = {
  iso: string
  initial: CalendarDayMemo | undefined
  onPersist: (iso: string, events: CalendarDayEvent[]) => void
}

function emptyEventRow(): CalendarDayEvent {
  return { id: crypto.randomUUID(), label: '' }
}

/** 저장할 내용만 비교하려고 만든 문자열 (id·수정 시각 제외) */
function serializeDayEventsForCompare(iso: string, events: CalendarDayEvent[]): string {
  const saved = setCalendarDayEvents({}, iso, events)[iso]?.events ?? []
  return stableStringify(
    saved.map((e) =>
      Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'id')),
    ),
  )
}

function initialPanelEvents(initial: CalendarDayMemo | undefined): CalendarDayEvent[] {
  const list = getDayEvents(initial).map(mergeCalendarEventToUnifiedMemo)
  return list.length > 0 ? list : [emptyEventRow()]
}

/**
 * 날짜별 일정 편집 칸. 부모가 key(날짜·수정 시각)로 다시 만들므로 초기값은 처음 한 번만 읽습니다.
 * 저장을 누르지 않고 다른 날을 고르거나 화면을 떠나도 쓴 내용을 저장합니다.
 */
function DayMemoPanel({
  iso,
  initial,
  onPersist,
}: DayMemoPanelProps) {
  const [events, setEvents] = useState<CalendarDayEvent[]>(() =>
    initialPanelEvents(initial),
  )
  const [baseline] = useState(() =>
    serializeDayEventsForCompare(iso, initialPanelEvents(initial)),
  )
  const [pendingDeleteIndex, setPendingDeleteIndex] = useState<number | null>(null)
  const eventsRef = useRef(events)
  const savedRef = useRef(baseline)
  const onPersistRef = useRef(onPersist)
  useEffect(() => {
    eventsRef.current = events
    onPersistRef.current = onPersist
  }, [events, onPersist])
  useEffect(
    () => () => {
      const cur = eventsRef.current
      const ser = serializeDayEventsForCompare(iso, cur)
      if (ser !== baseline && ser !== savedRef.current) onPersistRef.current(iso, cur)
    },
    [iso, baseline],
  )
  const saveNow = () => {
    savedRef.current = serializeDayEventsForCompare(iso, events)
    onPersist(iso, events)
  }

  const hol = holidayLabel(iso)
  const lunar = lunarCellInfo(iso, hol)
  const { zonePhotoActive } = useCalendarDecoration()
  const detailPhoto = zonePhotoActive('detail')
  const detailHostClass = calendarDecoHostClass(detailPhoto)
  const pendingDeleteLabel =
    pendingDeleteIndex != null ? events[pendingDeleteIndex] : undefined

  return (
    <Card
      id="calendar-day-detail"
      className={`calendar-detail-shell scroll-mt-24 !p-0 ${detailHostClass}${detailPhoto ? ' !bg-transparent' : ''}`}
    >
      {detailPhoto ? (
        <CalendarDecoOverlay
          zone="detail"
          strength="card"
          className="rounded-[calc(var(--radius-card)-1px)]"
        />
      ) : null}
      <div
        className={`calendar-detail-panel relative z-[1] flex min-w-0 flex-col overflow-hidden ${detailPhoto ? 'rounded-[calc(var(--radius-card)-1px)]' : ''}`}
      >
        <div
          className={`calendar-detail-body space-y-3 px-4 py-3 md:px-5${detailPhoto ? ' rounded-[calc(var(--radius-card)-1px)]' : ''}`}
        >
          <div className="space-y-3">
          {events.map((ev, i) => {
            const paper: StickyTint = ev.memoTint ?? 'white'
            const stickyTheme = STICKY_THEMES[paper]
            return (
              <div
                key={ev.id}
                className={`calendar-detail-event flex min-h-[18rem] flex-col overflow-hidden rounded-md border ${stickyTintCardChrome(paper)}${detailPhoto ? ' bg-transparent' : ''}`}
              >
                <CalendarDetailDecoBand
                  className={`flex shrink-0 flex-col gap-1.5 px-1.5 py-1 ${stickyTintDetailEventChrome(paper, 'header', detailPhoto)}`}
                >
                  {i === 0 ? (
                    <div className="calendar-detail-date-row flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-black/[0.08] pb-2.5 dark:border-white/10">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                        <p className="text-sm font-semibold tracking-tight text-starbucks-green md:text-[0.95rem]">
                          {formatSelectedHeading(iso)}
                        </p>
                        {lunar ? (
                          <>
                            <span
                              className="hidden text-text-soft/60 sm:inline"
                              aria-hidden
                            >
                              ·
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[0.65rem] font-medium tabular-nums ${
                                lunar.emphasize
                                  ? 'bg-green-light/55 text-starbucks-green dark:bg-green-accent/20'
                                  : 'bg-black/[0.04] text-text-soft dark:bg-white/8'
                              }`}
                            >
                              음력 {lunar.label}
                            </span>
                          </>
                        ) : null}
                        <CalendarDayLabelsInline iso={iso} variant="detail" />
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          className={[
                            'calendar-detail-add-btn inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[0.7rem] font-semibold tracking-tight transition-colors touch-manipulation',
                            detailPhoto
                              ? 'border-green-accent/30 bg-surface-raised/78 text-starbucks-green hover:border-green-accent/45 hover:bg-green-light/40'
                              : 'border-green-accent/35 bg-green-light/45 text-starbucks-green hover:border-green-accent/50 hover:bg-green-light/55',
                          ].join(' ')}
                          aria-label="일정 추가"
                          onClick={() =>
                            setEvents((prev) => [...prev, emptyEventRow()])
                          }
                        >
                          <span
                            className="flex size-4 shrink-0 items-center justify-center rounded-full bg-green-accent text-[0.8rem] font-light leading-none text-on-accent"
                            aria-hidden
                          >
                            +
                          </span>
                          추가
                        </button>
                        <Button
                          type="button"
                          variant="primary"
                          className="calendar-detail-save-btn !min-h-0 shrink-0 !px-3.5 !py-1 !text-xs"
                          onClick={saveNow}
                        >
                          저장
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  <div className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 md:gap-x-3">
                    <span className="text-[0.72rem] font-semibold tabular-nums text-text-secondary">
                      일정 {i + 1}
                    </span>
                    <label className="flex cursor-pointer items-center gap-1 text-[0.65rem] font-medium text-text-secondary">
                      <input
                        type="checkbox"
                        checked={ev.important === true}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setEvents((prev) => {
                            const next = [...prev]
                            next[i] = { ...ev, important: checked }
                            return next
                          })
                        }}
                        className="size-3.5 rounded border-black/25 text-text-primary dark:border-white/30"
                      />
                      중요
                    </label>
                    <div
                      className={`calendar-detail-time-field relative flex h-7 w-[7.25rem] max-w-[42vw] shrink-0 items-stretch overflow-hidden rounded border border-black/20 sm:max-w-none dark:border-white/15 ${
                        detailPhoto ? '' : 'bg-white/90 dark:bg-surface-raised'
                      }`}
                      title={ev.time?.trim() ? undefined : '시간 미지정'}
                    >
                      <input
                        type="time"
                        value={ev.time ?? ''}
                        onChange={(e) => {
                          const v = e.target.value
                          setEvents((prev) => {
                            const next = [...prev]
                            next[i] = { ...ev, time: v || undefined }
                            return next
                          })
                        }}
                        className={`h-full min-w-0 flex-1 border-0 bg-transparent text-xs text-text-primary outline-none focus-visible:ring-0 ${
                          ev.time?.trim() ? 'pl-1.5 pr-5' : 'px-1.5'
                        }`}
                        aria-label={`일정 ${i + 1} 시간`}
                      />
                      {ev.time?.trim() ? (
                        <button
                          type="button"
                          className="absolute right-0 top-0 flex h-full w-6 shrink-0 items-center justify-center border-l border-black/15 bg-white/95 text-[0.95rem] leading-none text-text-muted hover:bg-black/[0.06] dark:border-white/12 dark:bg-surface-raised dark:hover:bg-white/8"
                          aria-label={`일정 ${i + 1} 시간 없음`}
                          title="시간 지정 안 함"
                          onClick={() => {
                            setEvents((prev) => {
                              const next = [...prev]
                              next[i] = { ...ev, time: undefined }
                              return next
                            })
                          }}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <CalendarEventMemoTintPicker
                      value={paper}
                      aria-label={`일정 ${i + 1} 배경 색`}
                      menuAlign="right"
                      onPick={(t) => {
                        setEvents((prev) => {
                          const next = [...prev]
                          const row: CalendarDayEvent = { ...ev }
                          if (t === 'white') delete row.memoTint
                          else row.memoTint = t
                          next[i] = row
                          return next
                        })
                      }}
                    />
                    <KakaoTalkShareIconButton
                      className={stickyTheme.headerBtnClass}
                      titlePrefix={`${formatSelectedHeading(iso)} · 일정 ${i + 1}`}
                      text={
                        htmlToPlain(
                          ev.noteHtml?.trim()
                            ? sanitizeCalendarEventHtml(ev.noteHtml)
                            : '',
                        ) ||
                        ev.note?.trim() ||
                        '(메모 없음)'
                      }
                    />
                    <button
                      type="button"
                      className={stickyTheme.headerBtnClass}
                      aria-label={`일정 ${i + 1} 삭제`}
                      onClick={() => setPendingDeleteIndex(i)}
                    >
                      <span className="px-1 text-sm leading-none">×</span>
                    </button>
                  </div>
                  </div>
                </CalendarDetailDecoBand>
                <CalendarDetailDecoBand
                  className={`calendar-detail-event-body flex min-h-0 flex-1 flex-col overflow-hidden ${stickyTintDetailEventChrome(paper, 'body', detailPhoto)}`}
                >
                  <div
                    className={`flex min-h-0 flex-1 flex-col ${calendarEventInkTextClass(
                      resolveCalendarEventMemoInk(ev),
                    )}`}
                    style={calendarEventInkTextStyle(resolveCalendarEventMemoInk(ev))}
                  >
                    <CalendarEventRichField
                      variant="sticky"
                      paperTint={paper}
                      memoInk={ev.noteInk}
                      inkControlId={`cal-ink-toolbar-${ev.id}`}
                      onMemoInkChange={(next) => {
                        setEvents((prev) => {
                          const nextRows = [...prev]
                          nextRows[i] = { ...ev, noteInk: next }
                          return nextRows
                        })
                      }}
                      aria-label={`일정 ${i + 1} 메모`}
                      placeholder="메모를 작성하세요…"
                      key={`${ev.id}-memo`}
                      html={ev.noteHtml}
                      plain={ev.note ?? ''}
                      minHeightClass="min-h-0"
                      onChange={({ html, plain }) => {
                        setEvents((prev) => {
                          const next = [...prev]
                          next[i] = {
                            ...ev,
                            label: '',
                            labelHtml: undefined,
                            labelInk: undefined,
                            note: plain,
                            noteHtml: html.trim() ? html : undefined,
                          }
                          return next
                        })
                      }}
                    />
                  </div>
                </CalendarDetailDecoBand>
              </div>
            )
          })}
          </div>
        </div>
      </div>
      {pendingDeleteIndex != null && pendingDeleteLabel && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4"
              role="presentation"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setPendingDeleteIndex(null)
              }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="일정 삭제 확인"
                className="w-full max-w-xs rounded-xl border border-border-subtle bg-surface-raised p-4 shadow-2xl"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <p className="text-sm font-semibold text-text-primary">
                  삭제 하시겠습니까?
                </p>
                <p className="mt-1 text-xs text-text-soft">
                  {pendingDeleteIndex + 1}번 일정이 삭제됩니다.
                </p>
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    className="rounded-md border border-border-muted px-3 py-1.5 text-xs text-text-secondary transition-colors hover:bg-well"
                    onClick={() => setPendingDeleteIndex(null)}
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    className="rounded-md bg-red-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-600"
                    onClick={() => {
                      const idx = pendingDeleteIndex
                      setEvents((prev) => {
                        const next = prev.filter((_, j) => j !== idx)
                        return next.length > 0 ? next : [emptyEventRow()]
                      })
                      setPendingDeleteIndex(null)
                    }}
                  >
                    삭제
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </Card>
  )
}

function CalendarDayPeekSheet({
  iso,
  memo,
  ledgerTxCount,
  ddaysThisDay,
  onClose,
  onGoToMemoEdit,
  onGoToLedger,
  onToggleEventImportant,
}: {
  iso: string
  memo: CalendarDayMemo | undefined
  ledgerTxCount: number
  ddaysThisDay: DdayEvent[]
  onClose: () => void
  onGoToMemoEdit: () => void
  onGoToLedger: () => void
  /** 모달에서 일정 중요 표시를 바로 저장할 때 */
  onToggleEventImportant?: (eventId: string, important: boolean) => void
}) {
  const hol = holidayLabel(iso)
  const lunar = lunarCellInfo(iso, hol)
  const events = getDayEvents(memo)
  const { main: headingMain, weekday: headingWeekday } =
    splitSelectedHeadingForPeek(iso)

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="calendar-peek-heading"
        className="mx-auto max-h-[min(85dvh,36rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-border-strong bg-ceramic/95 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-[1] border-b border-border-subtle bg-ceramic/95 px-4 py-3 backdrop-blur-[6px]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p
                id="calendar-peek-heading"
                className="font-serif-display flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold text-starbucks-green"
              >
                <span>{headingMain}</span>
                {headingWeekday ? (
                  <span className="shrink-0 whitespace-nowrap">
                    {headingWeekday}
                  </span>
                ) : null}
                {onToggleEventImportant && events.length > 0 ? (
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium">
                    {events.map((ev, idx) => (
                      <label
                        key={ev.id}
                        className="inline-flex cursor-pointer items-center gap-1 text-text-secondary"
                      >
                        <input
                          type="checkbox"
                          checked={ev.important === true}
                          onChange={(e) =>
                            onToggleEventImportant(ev.id, e.target.checked)
                          }
                          className="size-3.5 rounded border-black/25 text-amber-600 dark:border-white/30"
                        />
                        <span className="text-amber-800">
                          {events.length > 1 ? `일정 ${idx + 1} 중요` : '중요'}
                        </span>
                      </label>
                    ))}
                  </span>
                ) : null}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-soft">
                <CalendarDayLabelsInline iso={iso} variant="detail" />
                {lunar ? (
                  <span
                    className={
                      lunar.emphasize ? 'font-semibold text-starbucks-green' : ''
                    }
                  >
                    음력 {lunar.label}
                  </span>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              aria-label="닫기"
              className="shrink-0 rounded-full border border-border-default bg-surface-raised px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-green-light/50"
              onClick={onClose}
            >
              닫기
            </button>
          </div>
        </div>

        <div className="space-y-4 px-4 py-4 text-sm">
          <section aria-label="이 날 일정">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-text-soft">
                일정
              </p>
              <Button
                type="button"
                variant="outlined"
                className="!min-h-0 shrink-0 !px-2.5 !py-1 !text-xs"
                onClick={onGoToMemoEdit}
              >
                입력
              </Button>
            </div>
            {events.length > 0 ? (
              <ul className="mt-2 space-y-3">
                {events.map((e) => {
                  const u = mergeCalendarEventToUnifiedMemo(e)
                  return (
                  <li
                    key={e.id}
                    className="rounded-lg border border-border-subtle bg-surface-raised px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {e.time?.trim() ? (
                        <span className="rounded bg-green-accent/12 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-green-accent">
                          {formatTimeKo(e.time.trim())}
                        </span>
                      ) : null}
                      {!onToggleEventImportant && e.important === true ? (
                        <span className="text-xs font-semibold text-amber-600">
                          중요
                        </span>
                      ) : null}
                    </div>
                    <div
                      className={`mt-1 text-[0.95rem] [&_*]:leading-snug [&_strong]:font-semibold ${calendarEventInkTextClass(
                        resolveCalendarEventMemoInk(u),
                      )}`}
                      style={calendarEventInkTextStyle(resolveCalendarEventMemoInk(u))}
                    >
                      {u.noteHtml?.trim() ? (
                        <span
                          dangerouslySetInnerHTML={{
                            __html: sanitizeCalendarEventHtml(u.noteHtml ?? ''),
                          }}
                        />
                      ) : (
                        <span className="font-medium">
                          {u.note?.trim() || '메모 없음'}
                        </span>
                      )}
                    </div>
                  </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-2 text-text-soft">등록된 일정이 없어요.</p>
            )}
          </section>

          {ddaysThisDay.length > 0 ? (
            <section aria-label="이 날 디데이">
              <p className="text-xs font-semibold uppercase tracking-wide text-text-soft">
                디데이
              </p>
              <ul className="mt-2 space-y-1 rounded-lg border border-amber-200/70 bg-amber-50/50 px-3 py-2 text-xs font-semibold text-gold md:text-sm">
                {ddaysThisDay.map((d) => (
                  <li key={d.id}>{d.title}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <section>
            <p className="text-xs font-semibold uppercase tracking-wide text-text-soft">
              장부
            </p>
            {ledgerTxCount > 0 ? (
              <button
                type="button"
                className="mt-1 text-left text-text-primary underline-offset-2 transition-colors hover:text-starbucks-green hover:underline"
                onClick={onGoToLedger}
              >
                이 날 거래{' '}
                <span className="font-semibold tabular-nums">{ledgerTxCount}</span>건
              </button>
            ) : (
              <p className="mt-1 text-text-soft">이 날 거래 없음</p>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

export default function CalendarPage() {
  const now = useMemo(() => new Date(), [])
  const nav = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const detailRef = useRef<HTMLDivElement | null>(null)
  const [cursorY, setCursorY] = useState(now.getFullYear())
  const [cursorM, setCursorM] = useState(now.getMonth())
  const [selectedIso, setSelectedIso] = useState<string>(() => todayIso())
  const [peekIso, setPeekIso] = useState<string | null>(null)
  const [holidaysRevision, setHolidaysRevision] = useState(0)
  const { transactions, userId, householdId } = useLedger()
  const { zonePhotoActive, hostStyle } = useCalendarDecoration()
  const calendarPhoto = zonePhotoActive('calendar')
  const { memos, patchMemos, cloudStatus, cloudMessage } =
    useHouseholdCalendarMemos()

  const {
    events: ddayEvents,
    cloudStatus: ddayCloudStatus,
    cloudMessage: ddayCloudMessage,
  } = useHouseholdDDays()
  const {
    notes: stickyNotes,
    patchNotes: patchStickyNotes,
    cloudStatus: stickerCloudStatus,
    cloudMessage: stickerCloudMessage,
  } = useHouseholdCalendarStickers()

  useDiaryCloudMigration(householdId, {
    memos: cloudStatus,
    ddays: ddayCloudStatus,
    stickers: stickerCloudStatus,
  })
  const ddaySummaryLines = useMemo(
    () => buildDdaySummaryLines(ddayEvents),
    [ddayEvents],
  )

  const diarySyncError =
    cloudStatus === 'error'
      ? { what: '일정 메모', message: cloudMessage ?? '' }
      : stickerCloudStatus === 'error'
        ? { what: '스티커 메모', message: stickerCloudMessage ?? '' }
        : ddayCloudStatus === 'error'
          ? { what: '디데이', message: ddayCloudMessage ?? '' }
          : null

  const backend = ledgerBackendMode()
  const cloudConfigured = isCloudSyncEnabled()

  const txCountByDate = useMemo(() => {
    const m = new Map<string, number>()
    for (const t of transactions) {
      m.set(t.date, (m.get(t.date) ?? 0) + 1)
    }
    return m
  }, [transactions])

  const cells = useMemo(
    () => buildGrid(cursorY, cursorM),
    [cursorY, cursorM],
  )

  const today = todayIso()

  useEffect(() => {
    let cancelled = false
    void ensureOfficialHolidaysRemote().then((ok) => {
      if (cancelled || !ok) return
      invalidateHolidayLabelCaches()
      setHolidaysRevision((n) => n + 1)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!peekIso) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPeekIso(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [peekIso])

  const goPrevMonth = useCallback(() => {
    setPeekIso(null)
    if (cursorM <= 0) {
      setCursorY(cursorY - 1)
      setCursorM(11)
    } else {
      setCursorM(cursorM - 1)
    }
  }, [cursorM, cursorY])

  const goNextMonth = useCallback(() => {
    setPeekIso(null)
    if (cursorM >= 11) {
      setCursorY(cursorY + 1)
      setCursorM(0)
    } else {
      setCursorM(cursorM + 1)
    }
  }, [cursorM, cursorY])

  const scrollDetailIntoView = useCallback(() => {
    requestAnimationFrame(() => {
      detailRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      })
    })
  }, [])

  // ?day=YYYY-MM-DD 로 들어오면 그 날을 고르고 아래 편집 칸으로 내려감
  const dayParam = searchParams.get('day')
  const [handledDayParam, setHandledDayParam] = useState<string | null>(null)
  const [deepLinkDay, setDeepLinkDay] = useState<string | null>(null)
  if (dayParam !== handledDayParam) {
    setHandledDayParam(dayParam)
    if (dayParam) {
      const valid = parseValidIsoDay(dayParam)
      if (valid) {
        setDeepLinkDay(dayParam)
        setPeekIso(null)
        setCursorY(valid.y)
        setCursorM(valid.m)
        setSelectedIso(dayParam)
      }
    }
  }

  useEffect(() => {
    if (dayParam) setSearchParams({}, { replace: true })
  }, [dayParam, setSearchParams])

  useEffect(() => {
    if (!deepLinkDay) return
    if (cloudStatus === 'loading') return
    const id = requestAnimationFrame(() => {
      if (selectedIso === deepLinkDay) {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
      setDeepLinkDay(null)
    })
    return () => cancelAnimationFrame(id)
  }, [deepLinkDay, selectedIso, cloudStatus])

  const onPickDay = useCallback((iso: string) => {
    setSelectedIso(iso)
    setPeekIso(iso)
  }, [])

  const patchPeekDayEventImportant = useCallback(
    (eventId: string, important: boolean) => {
      if (!peekIso) return
      patchMemos((prev) => {
        const list = getDayEvents(prev[peekIso])
        const next = list.map((row) =>
          row.id === eventId ? { ...row, important } : row,
        )
        return setCalendarDayEvents(prev, peekIso, next)
      })
    },
    [patchMemos, peekIso],
  )

  const persistMemo = useCallback(
    (iso: string, nextEvents: CalendarDayEvent[]) => {
      patchMemos((prev) => {
        const cur = getDayEvents(prev[iso]).map(mergeCalendarEventToUnifiedMemo)
        // 내용이 같으면 수정 시각도 바꾸지 않음(다른 기기 수정과 괜히 겹치지 않게)
        if (
          prev[iso] &&
          serializeDayEventsForCompare(iso, cur) ===
            serializeDayEventsForCompare(iso, nextEvents)
        ) {
          return prev
        }
        if (!prev[iso] && serializeDayEventsForCompare(iso, nextEvents) === '[]') {
          return prev
        }
        return setCalendarDayEvents(prev, iso, nextEvents)
      })
    },
    [patchMemos],
  )

  const selectedMemo = memos[selectedIso]

  return (
    <main
      className="mx-auto w-full max-w-5xl px-4 py-6 md:px-6"
      style={calendarPhoto ? hostStyle : undefined}
    >
      <div className="mb-6 w-full min-w-0">
        <DdaySummaryTicker lines={ddaySummaryLines} />
        {backend === 'supabase' && cloudConfigured ? (
          <div className="mt-4 space-y-2">
            {!userId ? null : !householdId ? (
              <div className="rounded-[var(--radius-card)] border border-amber-200/70 bg-alert-surface px-4 py-3 text-sm text-text-primary">
                아직 가구에 연결되지 않았어요. 장부 화면에서 가구를 만들거나
                공유코드를 입력하면 일정도 함께 공유돼요.
                <Button
                  type="button"
                  variant="primary"
                  className="mt-2 w-full min-h-11 sm:w-auto"
                  onClick={() => nav('/ledger')}
                >
                  장부에서 가구 설정
                </Button>
              </div>
            ) : diarySyncError ? (
              <div
                role="status"
                className="rounded-[var(--radius-card)] border border-red-200 bg-red-50/80 px-4 py-3 text-sm text-danger"
              >
                <p className="font-medium">
                  {diarySyncError.what}를 클라우드와 맞추지 못했어요.
                </p>
                <p className="mt-1 text-xs text-text-muted">
                  {diarySyncError.message ? `${diarySyncError.message} ` : ''}
                  고친 내용은 이 기기에 보관해 두었다가 연결되면 자동으로 다시 올려요.
                </p>
              </div>
            ) : cloudStatus === 'loading' ||
              ddayCloudStatus === 'loading' ||
              stickerCloudStatus === 'loading' ? (
              <p className="text-sm text-text-soft" role="status">
                가구 다이어리를 불러오는 중…
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-6">
        <CalendarStickyNotesBoard notes={stickyNotes} patchNotes={patchStickyNotes} />

        <Card
          className={[
            'relative min-w-0 overflow-hidden p-1.5 md:p-2',
            calendarPhoto ? 'calendar-card--decorated calendar-card--photo-page' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {calendarPhoto ? (
            <CalendarDecoOverlay
              zone="calendar"
              strength="card"
              className="rounded-[calc(var(--radius-card)-1px)]"
            />
          ) : null}
          <div className="relative z-[1] min-w-0">
          <div
            className={[
              'calendar-month-toolbar mb-2 flex flex-col gap-2 rounded-[var(--radius-card)] p-2 md:flex-row md:items-center md:justify-between md:p-3',
              calendarPhoto ? '' : 'bg-ceramic/80',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <div className="flex flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-2 md:justify-start">
              <Button
                variant="outlined"
                className="calendar-toolbar-btn !min-h-11 min-w-11 !px-3"
                aria-label="이전 달"
                type="button"
                onClick={goPrevMonth}
              >
                ‹
              </Button>
              <div className="flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1">
                <CalendarMonthHeading year={cursorY} monthIndex={cursorM} />
              </div>
              <Button
                variant="outlined"
                className="calendar-toolbar-btn !min-h-11 min-w-11 !px-3"
                aria-label="다음 달"
                type="button"
                onClick={goNextMonth}
              >
                ›
              </Button>
            </div>
          </div>

          <div
            className={[
              'calendar-weekday-row relative mb-1.5',
              calendarPhoto ? 'overflow-hidden rounded-t-[calc(var(--radius-card)-2px)]' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <div
              className={[
                'relative z-[1] grid grid-cols-7 text-center text-sm font-medium md:text-base',
                calendarPhoto ? 'calendar-weekday-grid' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {WEEK.map((d, i) => {
                const labelClass =
                  i === 0
                    ? 'text-red-500'
                    : i === 6
                      ? 'text-blue-500'
                      : 'text-text-soft'
                return (
                  <div
                    key={d}
                    className={[
                      'flex items-center justify-center',
                      calendarPhoto
                        ? 'calendar-weekday-cell py-0.5'
                        : 'py-0.5',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <span
                      className={
                        calendarPhoto
                          ? `calendar-weekday-label ${labelClass}`
                          : labelClass
                      }
                    >
                      {d}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="calendar-days-frame relative">
            <div
              className="calendar-days-grid relative z-[1]"
              key={holidaysRevision}
            >
            {cells.map(({ iso, day, inMonth }, cellIdx) => {
              const isSel = iso === selectedIso

              if (!inMonth) {
                return (
                  <button
                    key={iso}
                    type="button"
                    onClick={() => onPickDay(iso)}
                    aria-pressed={isSel}
                    aria-label={iso}
                    className={[
                      CALENDAR_DAY_CELL,
                      calendarPhoto
                        ? `${calendarDecoDayCellBgClass()} hover:bg-green-light/30`
                        : 'bg-surface-raised hover:bg-green-light/25',
                      isSel ? 'calendar-day-cell--selected' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  />
                )
              }

              const dayLabels = getCalendarDayLabels(iso)
              const holText = holidayLabel(iso)
              const lunar = lunarCellInfo(iso, holText)
              const memo = memos[iso]
              const hasMemo = memoHasContent(memo)
              const cellBgImage = hasMemo
                ? calendarCellBackgroundImage(memo)
                : null
              const txCount = txCountByDate.get(iso) ?? 0
              const hasLedger = txCount > 0
              const isToday = iso === today
              const isSunday = cellIdx % 7 === 0
              const isSaturday = inMonth && cellIdx % 7 === 6
              const isRedDay =
                inMonth &&
                (isSunday || isRedCalendarDay(dayLabels?.primaryKind))
              const starImportant =
                  getDayEvents(memo).some((e) => e.important === true) && hasMemo
              const ddaysThisDay = eventsOnCalendarDay(iso, ddayEvents)
              const cellTextShadow = cellBgImage
                ? 'font-semibold drop-shadow-[0_0_4px_rgba(255,255,255,0.95)]'
                : ''
              const cellTickerRows: MarqueeTickerRow[] = []
              const labelFooterSegments: MarqueeSegment[] = []
              if (dayLabels && inMonth) {
                for (const e of dayLabels.entries) {
                  labelFooterSegments.push({
                    id: `label-${e.kind}-${e.name}`,
                    node: (
                      <span
                        className={`text-[0.58rem] font-medium leading-none md:text-[0.62rem] ${calendarLabelTextClass(e.kind)} ${cellTextShadow}`}
                      >
                        {e.name}
                      </span>
                    ),
                  })
                }
              }
              if (hasMemo && inMonth) {
                for (const e of getDayEvents(memo)) {
                  const preview = calendarCellPreviewContent(e)
                  if (!preview) continue
                  cellTickerRows.push({
                    id: `event-${e.id}`,
                    ariaLabel: preview.text,
                    forceMarquee: preview.text.length >= 6,
                    node: (
                      <span
                        className={[
                          preview.fontSize
                            ? 'leading-snug'
                            : 'text-[0.65rem] leading-snug md:text-[0.7rem]',
                          cellTextShadow,
                          calendarEventInkTextClass(preview.ink),
                        ].join(' ')}
                        style={{
                          ...calendarEventInkTextStyle(preview.ink),
                          fontFamily: preview.fontFamily,
                          fontSize: preview.fontSize,
                        }}
                      >
                        {preview.text}
                      </span>
                    ),
                  })
                }
              }
              if (inMonth) {
                for (const d of ddaysThisDay) {
                cellTickerRows.push({
                  id: `dday-${d.id}`,
                  ariaLabel: d.title,
                  forceMarquee: d.title.length >= 6,
                  node: (
                    <span
                      className={`text-[0.58rem] font-semibold leading-tight text-gold md:text-[0.62rem] ${cellTextShadow}`}
                    >
                      D {d.title}
                    </span>
                  ),
                })
                }
              }
              const hasCellTicker = cellTickerRows.length > 0
              const hasLabelFooter = labelFooterSegments.length > 0
              const labelFooterText = dayLabels?.text ?? ''

              const inMonthBase = hasMemo
                ? cellBgImage
                  ? calendarPhoto
                    ? 'bg-surface-raised/26 hover:bg-green-light/25'
                    : 'bg-surface-raised/30 hover:bg-green-light/20'
                  : `${stickyTintCalendarCellBg(
                      firstEventPaperTint(memo),
                      true,
                      calendarPhoto,
                    )} hover:bg-green-light/30`
                : calendarPhoto
                  ? `${calendarDecoDayCellBgClass()} hover:bg-green-light/35`
                  : 'bg-surface-raised hover:bg-green-light/35'

              const accentBorderClass = isSel
                ? 'calendar-day-cell--selected'
                : isToday
                  ? 'calendar-day-cell--today'
                  : ''
              const selectedFillClass =
                isSel && !hasMemo
                  ? calendarPhoto
                    ? 'bg-green-light/45'
                    : 'bg-green-light/50'
                  : ''

              const centerDayText = String(day)
              const centerDayClass = isRedDay
                ? 'text-red-500/[0.11]'
                : isSaturday
                  ? 'text-blue-500/[0.11]'
                  : 'text-text-primary/[0.08]'
              const lunarDayClass = isRedDay
                ? lunar?.emphasize
                  ? 'font-semibold text-red-500/[0.18]'
                  : 'text-red-500/[0.14]'
                : lunar?.emphasize
                  ? 'font-semibold text-starbucks-green/[0.22]'
                  : isSaturday
                    ? 'text-blue-500/[0.14]'
                    : 'text-text-primary/[0.12]'

              const labelsSuffix = dayLabels?.text ? `, ${dayLabels.text}` : ''
              const dayAriaLabel = starImportant
                ? lunar
                  ? `${iso} 양력 ${day}일, 음력 ${lunar.label}${labelsSuffix}, 중요 일정 있음`
                  : `${iso} 메모·일정${labelsSuffix}, 중요 일정 있음`
                : lunar
                  ? `${iso} 양력 ${day}일, 음력 ${lunar.label}${labelsSuffix}`
                  : `${iso} 메모·일정${labelsSuffix}`

              return (
                <div
                  key={iso}
                  role="button"
                  tabIndex={0}
                  onClick={() => onPickDay(iso)}
                  onKeyDown={(e) => onCalendarDayCellKeyDown(e, () => onPickDay(iso))}
                  aria-pressed={isSel}
                  aria-label={dayAriaLabel}
                  className={[
                    CALENDAR_DAY_CELL,
                    inMonthBase,
                    accentBorderClass,
                    selectedFillClass,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {cellBgImage ? (
                    <>
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-0 z-0 bg-cover bg-center"
                        style={{
                          backgroundImage: `url(${JSON.stringify(cellBgImage)})`,
                        }}
                      />
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-b from-white/50 via-white/15 to-black/30"
                      />
                    </>
                  ) : null}
                  {starImportant ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-1/2 top-[42%] z-0 -translate-x-1/2 -translate-y-1/2 select-none text-[3.75rem] font-normal leading-none text-amber-500/[0.32] drop-shadow-[0_0_10px_rgba(245,158,11,0.45)] md:top-[44%] md:text-[4.5rem]"
                    >
                      ★
                    </span>
                  ) : null}
                  <div
                    aria-hidden
                    className="pointer-events-none absolute left-1/2 top-[42%] z-[1] flex -translate-x-1/2 -translate-y-1/2 select-none flex-col items-center gap-0 md:top-[44%]"
                  >
                    <span
                      className={[
                        'text-[2.6rem] font-semibold leading-none tabular-nums md:text-[3.1rem]',
                        centerDayClass,
                      ].join(' ')}
                    >
                      {centerDayText}
                    </span>
                    {lunar ? (
                      <span
                        className={[
                          '-mt-0.5 text-[0.62rem] font-medium leading-none tabular-nums md:text-[0.68rem]',
                          lunarDayClass,
                        ].join(' ')}
                      >
                        {lunar.label}
                      </span>
                    ) : null}
                  </div>

                  <div className="relative z-[1] flex min-h-0 flex-1 flex-col gap-0.5 pt-0.5">
                    {hasCellTicker ? (
                      <MarqueeTickerRows
                        rows={cellTickerRows}
                        staggerKeyPrefix={iso}
                        className="w-full shrink-0"
                      />
                    ) : null}
                  </div>
                  <div className="relative z-[1] mt-auto flex w-full shrink-0 min-h-[1.125rem] items-center border-t border-black/10 dark:border-white/10 md:min-h-[1.25rem]">
                    {hasLabelFooter ? (
                      <MarqueeTicker
                        variant="cell"
                        segments={labelFooterSegments}
                        ariaLabel={labelFooterText}
                        staggerKey={`${iso}-labels`}
                        forceMarquee={
                          labelFooterSegments.length > 1 ||
                          labelFooterText.length >= 6
                        }
                        pauseOnHover={false}
                        className="!min-h-0 h-[1.05rem] w-full !flex-none md:h-[1.125rem]"
                      />
                    ) : null}
                  </div>
                  {hasLedger ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute bottom-1.5 right-1.5 z-[3] h-1.5 w-1.5 rounded-full bg-green-accent shadow-[0_0_0_1px_rgba(255,255,255,0.6)] md:bottom-2 md:right-2 md:h-2 md:w-2"
                      title={`이 날 장부 거래 ${txCount}건`}
                    />
                  ) : null}
                </div>
              )
            })}
            </div>
          </div>
          </div>
        </Card>

        <div ref={detailRef}>
          <DayMemoPanel
            key={`${selectedIso}|${selectedMemo?.updatedAt ?? ''}`}
            iso={selectedIso}
            initial={selectedMemo}
            onPersist={persistMemo}
          />
        </div>
      </div>

      {peekIso
        ? createPortal(
            <CalendarDayPeekSheet
              iso={peekIso}
              memo={memos[peekIso]}
              ledgerTxCount={txCountByDate.get(peekIso) ?? 0}
              ddaysThisDay={eventsOnCalendarDay(peekIso, ddayEvents)}
              onClose={() => setPeekIso(null)}
              onGoToMemoEdit={() => {
                const iso = peekIso
                setPeekIso(null)
                if (!iso) return
                const [y, mo] = iso.split('-').map(Number)
                setCursorY(y)
                setCursorM(mo - 1)
                setSelectedIso(iso)
                scrollDetailIntoView()
              }}
              onGoToLedger={() => {
                const iso = peekIso
                setPeekIso(null)
                if (!iso) return
                nav(`/ledger?ledgerDay=${encodeURIComponent(iso)}`)
              }}
              onToggleEventImportant={patchPeekDayEventImportant}
            />,
            document.body,
          )
        : null}
    </main>
  )
}
