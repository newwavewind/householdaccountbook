import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { NavLink, useSearchParams } from 'react-router-dom'
import { Button } from './components/ui/Button'
import { Card } from './components/ui/Card'
import { Fab } from './components/ui/Fab'
import { CalendarMonthHeading } from './calendar/CalendarMonthHeading'
import { LedgerCalendar } from './components/LedgerCalendar'
import { NoSpendChallengeBanner } from './components/NoSpendChallengeBanner'
import { burstNoSpendConfetti } from './lib/noSpendConfetti'
import { CalendarHoverTooltip } from './components/CalendarHoverTooltip'
import { TransactionFormModal } from './components/TransactionFormModal'
import { BulkRowManageIcon } from './bulkInput/BulkRowManageIcon'
import { CategoryLabel } from './components/CategoryLabel'
import { DayDetailModal } from './components/DayDetailModal'
import { ExpenseCategoryBreakdown } from './components/ExpenseCategoryBreakdown'
import { LedgerStatisticsPanel } from './components/LedgerStatisticsPanel'
import { useLedger } from './hooks/useLedger'
import { rollupByDate } from './lib/dayTotals'
import { ledgerStartIso, monthNoSpendStats } from './lib/noSpendChallenge'
import { cardBrandLabel } from './constants/cardBrands'
import type { PaymentMethod, Transaction } from './types/transaction'
import HouseholdSetupModal from './components/HouseholdSetupModal'
import { getSupabase } from './lib/supabaseClient'
import { ledgerBackendMode } from './lib/ledgerBackend'
import { useThemePreference } from './theme/ThemeContext'

type TxListSort = {
  /** 현재 사용자가 선택한 우선 정렬 기준 */
  primary: 'amount' | 'date'
  amountDir: 'desc' | 'asc'
  dateDir: 'desc' | 'asc'
}

function compareTransactions(a: Transaction, b: Transaction, cfg: TxListSort) {
  const amtCmp =
    cfg.amountDir === 'desc'
      ? b.amount - a.amount
      : a.amount - b.amount
  const dateCmp =
    cfg.dateDir === 'desc'
      ? b.date.localeCompare(a.date)
      : a.date.localeCompare(b.date)
  if (cfg.primary === 'amount') {
    if (amtCmp !== 0) return amtCmp
    return dateCmp
  }
  if (dateCmp !== 0) return dateCmp
  return amtCmp
}

const LEGACY_CARD_BRAND_SENTINEL = '__legacy_card__'
type ExpensePayFilter = 'all' | 'cash' | 'ieum' | 'card'
type TxListTab = 'all' | 'income' | 'expense'
type TxListPageSize = 5 | 10 | 30 | 'all'

const TX_LIST_PAGE_SIZE_OPTIONS: { value: TxListPageSize; label: string }[] = [
  { value: 5, label: '5개씩 보기' },
  { value: 10, label: '10개씩 보기' },
  { value: 30, label: '30개씩 보기' },
  { value: 'all', label: '전체 보기' },
]

function txListPageCount(rowCount: number, pageSize: TxListPageSize): number {
  if (pageSize === 'all' || rowCount === 0) return 1
  return Math.max(1, Math.ceil(rowCount / pageSize))
}

type LedgerDetailPanel = 'transactions' | 'category' | 'stats'

const LEDGER_DETAIL_PANELS: { id: LedgerDetailPanel; label: string }[] = [
  { id: 'transactions', label: '거래 내역' },
  { id: 'category', label: '분류별 지출' },
  { id: 'stats', label: '통계' },
]

function LedgerPanelNavButton({
  direction,
  label,
  onClick,
}: {
  direction: 'prev' | 'next'
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-starbucks-green/15 bg-surface-raised/90 text-starbucks-green shadow-[var(--shadow-frap-base)] backdrop-blur-sm transition-all hover:border-starbucks-green/35 hover:bg-house-green/10 active:scale-[0.97]"
      onClick={onClick}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {direction === 'prev' ? (
          <path d="M15 18l-6-6 6-6" />
        ) : (
          <path d="M9 18l6-6-6-6" />
        )}
      </svg>
    </button>
  )
}

function LedgerDetailPanelHeader({
  detailPanel,
  onSelect,
  onPrev,
  onNext,
  prevLabel,
  nextLabel,
}: {
  detailPanel: LedgerDetailPanel
  onSelect: (id: LedgerDetailPanel) => void
  onPrev: () => void
  onNext: () => void
  prevLabel: string
  nextLabel: string
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-border-subtle/80 bg-gradient-to-br from-house-green/[0.07] via-ceramic/50 to-surface-raised p-2 shadow-[var(--shadow-card)]">
      <div
        className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-starbucks-green/10 blur-2xl"
        aria-hidden
      />
      <div className="relative flex items-center gap-2">
        <LedgerPanelNavButton direction="prev" label={prevLabel} onClick={onPrev} />
        <div
          role="tablist"
          aria-label="화면 전환"
          className="grid min-w-0 flex-1 grid-cols-3 gap-1 rounded-xl bg-black/[0.04] p-1 theme2:bg-neutral-cool/50"
        >
          {LEDGER_DETAIL_PANELS.map((panel) => {
            const active = detailPanel === panel.id
            return (
              <button
                key={panel.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`rounded-lg px-1.5 py-2.5 text-xs font-semibold transition-all duration-200 sm:px-2 sm:text-sm ${
                  active
                    ? 'bg-surface-raised text-starbucks-green shadow-[var(--shadow-frap-base)] ring-1 ring-starbucks-green/20'
                    : 'text-text-soft hover:bg-surface-raised/60 hover:text-text-primary'
                }`}
                onClick={() => onSelect(panel.id)}
              >
                {panel.label}
              </button>
            )
          })}
        </div>
        <LedgerPanelNavButton direction="next" label={nextLabel} onClick={onNext} />
      </div>
    </div>
  )
}

function PaymentFilterIcon({ id }: { id: ExpensePayFilter }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  if (id === 'all') {
    return (
      <svg {...common}>
        <path d="M4 6h16M4 12h10M4 18h6" />
      </svg>
    )
  }
  if (id === 'cash') {
    return (
      <svg {...common}>
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.5" />
      </svg>
    )
  }
  if (id === 'ieum') {
    return (
      <svg {...common}>
        <path d="M3 10h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8z" />
        <path d="M3 10l2-4h14l2 4" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M2 10h20" />
    </svg>
  )
}

const EXPENSE_PAY_FILTERS: { id: ExpensePayFilter; label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'cash', label: '현금' },
  { id: 'ieum', label: '이음카드' },
  { id: 'card', label: '신용카드' },
]

function ExpensePayFilterBar({
  value,
  cardBrandFilter,
  cardRows,
  legacyCount,
  selectedTotal,
  fmtKrw,
  onChange,
  onCardBrandChange,
}: {
  value: ExpensePayFilter
  cardBrandFilter: string | null
  cardRows: { id: string; label: string; sum: number }[]
  legacyCount: number
  selectedTotal: number
  fmtKrw: Intl.NumberFormat
  onChange: (id: ExpensePayFilter) => void
  onCardBrandChange: (id: string | null) => void
}) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {EXPENSE_PAY_FILTERS.map((chip) => {
          const active = value === chip.id
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={active}
              aria-label={
                active
                  ? `${chip.label} 합계 ${fmtKrw.format(selectedTotal)}`
                  : chip.label
              }
              onClick={() => onChange(chip.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-all duration-200 ${
                active
                  ? 'border-starbucks-green/35 bg-starbucks-green/10 text-starbucks-green ring-1 ring-starbucks-green/20'
                  : 'border-border-subtle/80 bg-surface-raised text-text-secondary hover:border-starbucks-green/25 hover:text-starbucks-green'
              }`}
            >
              <PaymentFilterIcon id={chip.id} />
              <span>{chip.label}</span>
              {active ? (
                <span className="tabular-nums text-semantic-expense">
                  −{fmtKrw.format(selectedTotal)}
                </span>
              ) : null}
            </button>
          )
        })}
        {value === 'card' ? (
          <label className="inline-flex items-center gap-2 rounded-lg border border-border-subtle/80 bg-surface-raised px-3 py-2">
            <span className="text-xs text-text-soft">카드사</span>
            <select
              className="cursor-pointer bg-transparent text-xs font-semibold text-text-primary outline-none"
              aria-label="신용 카드사 선택"
              value={cardBrandFilter ?? ''}
              onChange={(e) =>
                onCardBrandChange(e.target.value ? e.target.value : null)
              }
            >
              <option value="">전체</option>
              {cardRows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.label}
                </option>
              ))}
              {legacyCount > 0 ? (
                <option value={LEGACY_CARD_BRAND_SENTINEL}>미입력</option>
              ) : null}
            </select>
          </label>
        ) : null}
      </div>
    </div>
  )
}

function filterExpenseTransactions(
  base: Transaction[],
  payFilter: ExpensePayFilter,
  cardBrandFilter: string | null,
): Transaction[] {
  if (payFilter === 'all') return base
  if (payFilter === 'cash') return base.filter((t) => t.paymentMethod === 'cash')
  if (payFilter === 'ieum') return base.filter((t) => t.paymentMethod === 'ieum')
  const list = base.filter((t) => t.paymentMethod === 'card')
  if (cardBrandFilter === null) return list
  if (cardBrandFilter === LEGACY_CARD_BRAND_SENTINEL) {
    return list.filter((t) => !t.cardBrand)
  }
  return list.filter((t) => t.cardBrand === cardBrandFilter)
}

function expensePaymentLabel(t: Transaction): string {
  if (t.paymentMethod === 'cash') return '현금'
  if (t.paymentMethod === 'ieum') return '이음카드'
  if (t.paymentMethod === 'card') {
    return t.cardBrand
      ? (cardBrandLabel(t.cardBrand) ?? t.cardBrand)
      : '신용카드(미입력)'
  }
  return '미입력'
}

function TransactionLedgerRow({
  t,
  fmtKrw,
  onSelectDate,
}: {
  t: Transaction
  fmtKrw: Intl.NumberFormat
  onSelectDate: (iso: string) => void
}) {
  const isIncome = t.type === 'income'
  return (
    <li className="flex items-start gap-3 py-3">
      <button
        type="button"
        className="min-w-0 flex-1 rounded-lg py-0.5 text-left transition-colors hover:bg-neutral-cool/40"
        onClick={() => onSelectDate(t.date)}
      >
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-text-soft">
          <span className="tabular-nums">{t.date}</span>
          {t.category ? (
            <CategoryLabel
              name={t.category}
              textClassName="text-text-primary/80"
            />
          ) : null}
        </span>
        {t.memo ? (
          <span className="mt-0.5 block truncate text-sm font-medium text-text-primary">
            {t.memo}
          </span>
        ) : null}
      </button>
      <div className="flex shrink-0 flex-col items-end gap-0.5 self-center">
        {!isIncome ? (
          <span className="max-w-[8.5rem] truncate text-[0.7rem] text-text-soft">
            {expensePaymentLabel(t)}
          </span>
        ) : null}
        <span
          className={`text-sm font-semibold tabular-nums tracking-tight ${
            isIncome ? 'text-semantic-income' : 'text-semantic-expense'
          }`}
        >
          {isIncome ? '+' : '−'}
          {fmtKrw.format(t.amount)}
        </span>
      </div>
    </li>
  )
}

function SortToggleRow({
  value,
  onToggleAmount,
  onToggleDate,
}: {
  value: TxListSort
  onToggleAmount: () => void
  onToggleDate: () => void
}) {
  const amountSubs =
    value.amountDir === 'desc' ? '높은순' : '낮은순'
  const dateSubs =
    value.dateDir === 'desc' ? '내림차순' : '오름차순'

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        aria-pressed={value.primary === 'amount'}
        variant={value.primary === 'amount' ? 'primary' : 'outlined'}
        className="!px-3 !py-1 !text-xs"
        onClick={onToggleAmount}
      >
        금액순{' '}
        <span className="tabular-nums">{amountSubs}</span>
      </Button>
      <Button
        type="button"
        aria-pressed={value.primary === 'date'}
        variant={value.primary === 'date' ? 'primary' : 'outlined'}
        className="!px-3 !py-1 !text-xs"
        onClick={onToggleDate}
      >
        날짜순{' '}
        <span className="tabular-nums">{dateSubs}</span>
      </Button>
    </div>
  )
}

function formatMonthLabel(year: number, monthIndex: number) {
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: 'long',
  }).format(new Date(year, monthIndex))
}

function monthPrefix(year: number, monthIndex: number) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`
}

function isInMonth(dateIso: string, year: number, monthIndex: number) {
  return dateIso.startsWith(monthPrefix(year, monthIndex))
}

function isInYear(dateIso: string, year: number) {
  return dateIso.startsWith(`${year}-`)
}

function todayIso() {
  const n = new Date()
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
}

/** `?ledgerDay=YYYY-MM-DD` 검사 — 달력에 없는 날(2월 30일 등)이면 null */
function parseLedgerDayParam(raw: string | null): { y: number; m: number } | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const [y, mo, dd] = raw.split('-').map(Number)
  const dt = new Date(y, mo - 1, dd)
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== mo - 1 ||
    dt.getDate() !== dd
  ) {
    return null
  }
  return { y, m: mo - 1 }
}

function monthKey(y: number, m: number) {
  return `${y}-${m}`
}

/** 열려 있는 동안 Esc 키로 닫기 */
function useEscapeKey(active: boolean, onEscape: () => void) {
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, onEscape])
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 아래 예전 방식으로 */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

export default function LedgerApp() {
  const {
    transactions,
    add,
    update,
    remove,
    syncState,
    retrySync,
    userId,
    householdId,
    householdStatus,
    householdError,
    retryHousehold,
    cloudMembers,
    setCloudMembers,
  } = useLedger()

  const { preference: uiTheme } = useThemePreference()

  const isSupabase = ledgerBackendMode() === 'supabase'
  // 가구 조회가 끝나고 「가구 없음」이 확인됐을 때만 설정 창을 띄움
  // (예전엔 조회 중·조회 실패에도 떠서, 가구가 있는 사람이 새 가구를 만들 수 있었다)
  const showHouseholdSetup =
    isSupabase && !!userId && householdStatus === 'ready' && !householdId

  const [householdCodeState, setHouseholdCodeState] = useState<{
    id: string
    code: string
  } | null>(null)
  useEffect(() => {
    if (!householdId) return
    const sb = getSupabase()
    if (!sb) return
    let cancelled = false
    void sb.from('households').select('code').eq('id', householdId).maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        const code = (data as { code?: unknown } | null)?.code
        if (typeof code === 'string' && code) {
          setHouseholdCodeState({ id: householdId, code })
        }
      })
    return () => { cancelled = true }
  }, [householdId])
  const householdCode =
    householdCodeState && householdCodeState.id === householdId
      ? householdCodeState.code
      : null
  const now = useMemo(() => new Date(), [])
  const [cursor, setCursor] = useState({
    y: now.getFullYear(),
    m: now.getMonth(),
  })
  const [detailPanel, setDetailPanel] = useState<LedgerDetailPanel>('transactions')
  const [txListTab, setTxListTab] = useState<TxListTab>('all')
  const [txListPageSize, setTxListPageSize] = useState<TxListPageSize>(10)
  const [txSort, setTxSort] = useState<TxListSort>({
    primary: 'amount',
    amountDir: 'desc',
    dateDir: 'desc',
  })
  const [selectedIso, setSelectedIso] = useState<string | null>(null)
  const [hover, setHover] = useState<{
    iso: string
    clientX: number
    clientY: number
  } | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const [dayModalIso, setDayModalIso] = useState<string | null>(null)
  const [expensePayFilter, setExpensePayFilter] =
    useState<ExpensePayFilter>('all')
  const [expenseCardBrandFilterRaw, setExpenseCardBrandFilter] = useState<
    string | null
  >(null)
  const [formOpen, setFormOpen] = useState(false)
  /** 열 때마다 바꿔 거래 입력 창을 새 값으로 시작하게 함 */
  const [formSession, setFormSession] = useState(0)
  const [formInitial, setFormInitial] = useState<Transaction | null>(null)
  const [formDefaultDate, setFormDefaultDate] = useState<string | undefined>()
  const [selectedMember, setSelectedMember] = useState<string | null>(null)
  const [newMemberName, setNewMemberName] = useState('')
  const [deleteConfirm, setDeleteConfirm] = useState<{ member: string; step: 1 | 2 } | null>(null)
  const [memberManageOpen, setMemberManageOpen] = useState(false)
  const [copyNotice, setCopyNotice] = useState<string | null>(null)
  /** 무지출 축하를 켠 달. 다른 달로 옮기면 꺼짐 */
  const [celebrateMonthKey, setCelebrateMonthKey] = useState<string | null>(null)
  const cursorKey = monthKey(cursor.y, cursor.m)
  if (celebrateMonthKey !== null && celebrateMonthKey !== cursorKey) {
    setCelebrateMonthKey(null)
  }
  const noSpendCelebrate = celebrateMonthKey === cursorKey

  /** 배너를 누르면 이번 달로 옮겨 축하를 켜고 끔.
   *  예전엔 다른 달을 보다가 누르면 달이 바뀌며 축하가 바로 꺼졌다. */
  const toggleNoSpendCelebrate = () => {
    const n = new Date()
    const key = monthKey(n.getFullYear(), n.getMonth())
    setCursor({ y: n.getFullYear(), m: n.getMonth() })
    if (celebrateMonthKey === key) {
      setCelebrateMonthKey(null)
    } else {
      burstNoSpendConfetti()
      setCelebrateMonthKey(key)
    }
  }

  const closeMemberManage = useCallback(() => setMemberManageOpen(false), [])
  const closeDeleteConfirm = useCallback(() => setDeleteConfirm(null), [])
  useEscapeKey(memberManageOpen, closeMemberManage)
  useEscapeKey(deleteConfirm !== null, closeDeleteConfirm)

  const moveMember = useCallback(
    (index: number, dir: -1 | 1) => {
      setCloudMembers((prev) => {
        const j = index + dir
        if (j < 0 || j >= prev.length) return prev
        const next = [...prev]
        ;[next[index], next[j]] = [next[j]!, next[index]!]
        return next
      })
    },
    [setCloudMembers],
  )

  const fmtKrw = useMemo(
    () =>
      new Intl.NumberFormat('ko-KR', {
        style: 'currency',
        currency: 'KRW',
        maximumFractionDigits: 0,
      }),
    [],
  )

  const filteredTransactions = useMemo(
    () =>
      selectedMember
        ? transactions.filter(t => t.memberName === selectedMember)
        : transactions,
    [transactions, selectedMember],
  )

  const rollups = useMemo(
    () => rollupByDate(filteredTransactions),
    [filteredTransactions],
  )

  const noSpendStats = useMemo(
    () =>
      monthNoSpendStats(
        cursor.y,
        cursor.m,
        rollups,
        todayIso(),
        ledgerStartIso(filteredTransactions),
      ),
    [rollups, cursor.y, cursor.m, filteredTransactions],
  )

  const yearFiltered = useMemo(
    () => filteredTransactions.filter((t) => isInYear(t.date, cursor.y)),
    [filteredTransactions, cursor.y],
  )

  const yearIncomeTotal = useMemo(
    () =>
      yearFiltered
        .filter((t) => t.type === 'income')
        .reduce((s, t) => s + t.amount, 0),
    [yearFiltered],
  )

  const yearExpenseTotal = useMemo(
    () =>
      yearFiltered
        .filter((t) => t.type === 'expense')
        .reduce((s, t) => s + t.amount, 0),
    [yearFiltered],
  )

  const yearTxCount = yearFiltered.length

  const yearIncomeCount = useMemo(
    () => yearFiltered.filter((t) => t.type === 'income').length,
    [yearFiltered],
  )

  const yearExpenseCount = useMemo(
    () => yearFiltered.filter((t) => t.type === 'expense').length,
    [yearFiltered],
  )

  const yearNetTotal = yearIncomeTotal - yearExpenseTotal

  const filtered = useMemo(
    () =>
      transactions.filter(
        (t) =>
          isInMonth(t.date, cursor.y, cursor.m) &&
          (selectedMember === null || t.memberName === selectedMember),
      ),
    [transactions, cursor.y, cursor.m, selectedMember],
  )

  const incomeTotal = useMemo(
    () =>
      filtered
        .filter((t) => t.type === 'income')
        .reduce((s, t) => s + t.amount, 0),
    [filtered],
  )

  const expenseTotal = useMemo(
    () =>
      filtered
        .filter((t) => t.type === 'expense')
        .reduce((s, t) => s + t.amount, 0),
    [filtered],
  )

  const monthExpenseTransactions = useMemo(
    () => filtered.filter((t) => t.type === 'expense'),
    [filtered],
  )

  const expensePaymentBreakdown = useMemo(() => {
    let cash = 0
    let ieum = 0
    let legacy = 0
    /** 카드인데 카드사를 안 고른 지출 건수 (「미입력」 고르기용) */
    let cardLegacy = 0
    const cardMap = new Map<string, number>()
    for (const t of filtered) {
      if (t.type !== 'expense') continue
      if (t.paymentMethod === 'cash') cash += t.amount
      else if (t.paymentMethod === 'ieum') ieum += t.amount
      else if (t.paymentMethod === 'card') {
        if (t.cardBrand) {
          cardMap.set(
            t.cardBrand,
            (cardMap.get(t.cardBrand) ?? 0) + t.amount,
          )
        } else {
          legacy += t.amount
          cardLegacy += 1
        }
      } else {
        legacy += t.amount
      }
    }
    const cardRows = [...cardMap.entries()]
      .map(([id, sum]) => ({
        id,
        label: cardBrandLabel(id) ?? id,
        sum,
      }))
      .filter((r) => r.sum > 0)
      .sort((a, b) => b.sum - a.sum)
    return { cash, ieum, legacy, cardLegacy, cardRows }
  }, [filtered])

  /** 고른 카드사가 이 달 목록에 없으면 「전체」로 봄 */
  const expenseCardBrandFilter = useMemo(() => {
    if (expensePayFilter !== 'card' || expenseCardBrandFilterRaw === null) {
      return expenseCardBrandFilterRaw
    }
    if (expenseCardBrandFilterRaw === LEGACY_CARD_BRAND_SENTINEL) {
      return expensePaymentBreakdown.cardLegacy > 0
        ? expenseCardBrandFilterRaw
        : null
    }
    return expensePaymentBreakdown.cardRows.some(
      (r) => r.id === expenseCardBrandFilterRaw,
    )
      ? expenseCardBrandFilterRaw
      : null
  }, [expensePayFilter, expenseCardBrandFilterRaw, expensePaymentBreakdown])

  const toggleTxAmount = useCallback(() => {
    setTxSort((prev) => ({
      ...prev,
      primary: 'amount',
      amountDir: prev.amountDir === 'desc' ? 'asc' : 'desc',
    }))
  }, [])

  const toggleTxDate = useCallback(() => {
    setTxSort((prev) => ({
      ...prev,
      primary: 'date',
      dateDir: prev.dateDir === 'desc' ? 'asc' : 'desc',
    }))
  }, [])

  const monthIncomeTransactions = useMemo(
    () => filtered.filter((t) => t.type === 'income'),
    [filtered],
  )

  const incomesSorted = useMemo(() => {
    const next = [...monthIncomeTransactions]
    next.sort((a, b) => compareTransactions(a, b, txSort))
    return next
  }, [monthIncomeTransactions, txSort])

  const expensesFilteredSorted = useMemo(() => {
    const list = filterExpenseTransactions(
      monthExpenseTransactions,
      expensePayFilter,
      expenseCardBrandFilter,
    )
    const next = [...list]
    next.sort((a, b) => compareTransactions(a, b, txSort))
    return next
  }, [
    monthExpenseTransactions,
    expensePayFilter,
    expenseCardBrandFilter,
    txSort,
  ])

  const displayedTransactions = useMemo(() => {
    if (txListTab === 'income') return incomesSorted
    if (txListTab === 'expense') return expensesFilteredSorted
    const combined = [
      ...monthIncomeTransactions,
      ...filterExpenseTransactions(
        monthExpenseTransactions,
        expensePayFilter,
        expenseCardBrandFilter,
      ),
    ]
    const next = [...combined]
    next.sort((a, b) => compareTransactions(a, b, txSort))
    return next
  }, [
    txListTab,
    incomesSorted,
    expensesFilteredSorted,
    monthIncomeTransactions,
    monthExpenseTransactions,
    expensePayFilter,
    expenseCardBrandFilter,
    txSort,
  ])

  const txListPageCountValue = useMemo(
    () => txListPageCount(displayedTransactions.length, txListPageSize),
    [displayedTransactions.length, txListPageSize],
  )

  /** 탭·정렬·필터·달이 바뀌면 1쪽부터 */
  const txListResetKey = [
    txListTab,
    txSort.primary,
    txSort.amountDir,
    txSort.dateDir,
    expensePayFilter,
    expenseCardBrandFilter ?? '',
    selectedMember ?? '',
    cursor.y,
    cursor.m,
  ].join('|')
  const [txListPageState, setTxListPageState] = useState({
    key: txListResetKey,
    page: 1,
  })
  const txListPage = Math.min(
    Math.max(1, txListPageState.key === txListResetKey ? txListPageState.page : 1),
    txListPageCountValue,
  )
  const setTxListPage = (next: number | ((p: number) => number)) => {
    setTxListPageState({
      key: txListResetKey,
      page: typeof next === 'function' ? next(txListPage) : next,
    })
  }

  const visibleTransactions = useMemo(() => {
    if (txListPageSize === 'all') return displayedTransactions
    const start = (txListPage - 1) * txListPageSize
    return displayedTransactions.slice(start, start + txListPageSize)
  }, [displayedTransactions, txListPageSize, txListPage])

  const monthNetTotal = incomeTotal - expenseTotal

  const expenseFilteredTotal = useMemo(
    () => expensesFilteredSorted.reduce((s, t) => s + t.amount, 0),
    [expensesFilteredSorted],
  )

  const detailPanelIndex = LEDGER_DETAIL_PANELS.findIndex((p) => p.id === detailPanel)
  const shiftDetailPanel = useCallback((delta: -1 | 1) => {
    const next =
      (detailPanelIndex + delta + LEDGER_DETAIL_PANELS.length) %
      LEDGER_DETAIL_PANELS.length
    setDetailPanel(LEDGER_DETAIL_PANELS[next].id)
  }, [detailPanelIndex])

  const dayModalTxs = useMemo(
    () =>
      dayModalIso
        ? transactions.filter((t) => t.date === dayModalIso)
        : [],
    [transactions, dayModalIso],
  )

  const onCalendarHover = useCallback(
    (detail: null | { iso: string; clientX: number; clientY: number }) => {
      if (!detail) {
        setHover(null)
        return
      }
      if (
        !detail.iso.startsWith(monthPrefix(cursor.y, cursor.m))
      ) {
        setHover(null)
        return
      }
      setHover(detail)
    },
    [cursor.y, cursor.m],
  )

  const onSelectDay = useCallback((iso: string) => {
    const [ys, ms] = iso.split('-')
    const y = Number(ys)
    const m = Number(ms) - 1
    if (!Number.isFinite(y) || !Number.isFinite(m)) return
    setCursor({ y, m })
    setSelectedIso(iso)
    setDayModalIso(iso)
  }, [])

  // 달력 화면에서 `/ledger?ledgerDay=YYYY-MM-DD` 로 오면 그 날을 열어 줌
  const ledgerDayParam = searchParams.get('ledgerDay')
  const [handledLedgerDay, setHandledLedgerDay] = useState<string | null>(null)
  if (ledgerDayParam !== handledLedgerDay) {
    setHandledLedgerDay(ledgerDayParam)
    const parsed = parseLedgerDayParam(ledgerDayParam)
    if (parsed && ledgerDayParam) {
      setCursor(parsed)
      setSelectedIso(ledgerDayParam)
      setDayModalIso(ledgerDayParam)
    }
  }
  useEffect(() => {
    if (ledgerDayParam == null) return
    // 다른 주소 값은 남기고 ledgerDay 만 지움
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('ledgerDay')
        return next
      },
      { replace: true },
    )
  }, [ledgerDayParam, setSearchParams])

  function goPrevMonth() {
    setCursor(({ y, m }) => {
      if (m === 0) return { y: y - 1, m: 11 }
      return { y, m: m - 1 }
    })
  }

  function goNextMonth() {
    setCursor(({ y, m }) => {
      if (m === 11) return { y: y + 1, m: 0 }
      return { y, m: m + 1 }
    })
  }

  function openAddForm(iso?: string) {
    setFormInitial(null)
    setFormDefaultDate(iso ?? selectedIso ?? todayIso())
    setFormSession((n) => n + 1)
    setFormOpen(true)
  }

  function handleFormSubmit(payload: {
    id?: string
    type: 'income' | 'expense'
    amount: number
    date: string
    category?: string
    memo?: string
    paymentMethod?: PaymentMethod
    cardBrand?: string
    memberName?: string
  }) {
    const common = {
      type: payload.type,
      amount: payload.amount,
      date: payload.date,
      category: payload.category,
      memo: payload.memo,
      memberName: payload.memberName,
    }
    const pay =
      payload.type === 'expense'
        ? {
            paymentMethod: payload.paymentMethod ?? 'cash',
            cardBrand:
              payload.paymentMethod === 'card' && payload.cardBrand
                ? payload.cardBrand
                : undefined,
          }
        : {
            paymentMethod: undefined,
            cardBrand: undefined,
          }

    if (payload.id) {
      update(payload.id, { ...common, ...pay })
    } else {
      add({ ...common, ...pay })
    }
  }

  return (
    <>
      {showHouseholdSetup && <HouseholdSetupModal />}
      <div className="min-h-dvh bg-neutral-warm pb-28">
      {syncState.mode === 'cloud' && syncState.status === 'loading' ? (
        <div
          className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top,0px))] z-[55] flex justify-center px-4"
          aria-busy
          aria-live="polite"
        >
          <p className="rounded-full border border-border-subtle bg-surface-raised/95 px-3.5 py-1.5 text-xs text-text-primary shadow-[var(--shadow-card)]">
            서버와 동기화하는 중…
          </p>
        </div>
      ) : null}
      {syncState.mode === 'cloud' && syncState.status === 'error' ? (
        <div className="mx-auto max-w-5xl px-4 pt-3 md:px-6" role="alert">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <p className="min-w-0 flex-1 leading-relaxed">
              <span className="font-semibold">서버와 동기화하지 못했어요.</span>{' '}
              이 기기에서 적은 내용은 남아 있고, 연결되면 다시 올립니다.
              {syncState.errorMessage ? (
                <span className="mt-0.5 block text-[11px] text-amber-900/70">
                  {syncState.errorMessage}
                </span>
              ) : null}
            </p>
            <button
              type="button"
              className="shrink-0 rounded-lg border border-amber-400/80 bg-white/80 px-3 py-1.5 font-semibold text-amber-950 hover:bg-white"
              onClick={retrySync}
            >
              다시 시도
            </button>
          </div>
        </div>
      ) : null}
      {isSupabase && householdStatus === 'error' ? (
        <div className="mx-auto max-w-5xl px-4 pt-3 md:px-6" role="alert">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <p className="min-w-0 flex-1 leading-relaxed">
              <span className="font-semibold">가족 장부 정보를 불러오지 못했어요.</span>{' '}
              인터넷 연결을 확인한 뒤 다시 시도해 주세요.
              {householdError ? (
                <span className="mt-0.5 block text-[11px] text-amber-900/70">
                  {householdError}
                </span>
              ) : null}
            </p>
            <button
              type="button"
              className="shrink-0 rounded-lg border border-amber-400/80 bg-white/80 px-3 py-1.5 font-semibold text-amber-950 hover:bg-white"
              onClick={retryHousehold}
            >
              다시 시도
            </button>
          </div>
        </div>
      ) : null}
      <header className="relative z-10 bg-transparent">
        <div className="mx-auto flex min-h-16 max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2 md:h-[4.5rem] md:flex-nowrap md:gap-3 md:py-0 md:px-6 lg:h-[5.2rem]">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <p className="truncate text-xl font-bold tracking-tight text-starbucks-green">
              가계부
            </p>
            <NavLink
              to="/input"
              className={({ isActive }) =>
                uiTheme === 'theme3'
                  ? `shrink-0 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors active:scale-[0.98] md:px-3 md:py-1.5 md:text-sm ${
                      isActive
                        ? 'border-green-accent bg-green-accent text-on-accent'
                        : 'border-border-strong bg-surface-raised text-midnight-ink hover:bg-neutral-cool'
                    }`
                  : `shrink-0 rounded-full border border-green-accent px-2.5 py-1 text-xs font-semibold transition-colors active:scale-[0.98] theme2:rounded-md md:px-3 md:py-1.5 md:text-sm ${
                      isActive
                        ? 'bg-green-accent text-on-accent theme2:border-charcoal-border theme2:shadow-[var(--shadow-frap-base)]'
                        : 'text-green-accent hover:bg-green-light/60 theme2:hover:bg-green-light/70'
                    }`
              }
            >
              PC입력
            </NavLink>
          </div>
          <NoSpendChallengeBanner
            compact
            className="max-w-[min(100%,14rem)] shrink sm:max-w-[18rem]"
            count={noSpendStats.count}
            eligibleDayCount={noSpendStats.eligibleDayCount}
            monthLabel={formatMonthLabel(cursor.y, cursor.m)}
            active={noSpendCelebrate}
            onToggleCelebrate={toggleNoSpendCelebrate}
          />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 md:px-6 lg:py-8">

        {/* 가족 구성원 관리 + 필터 */}
        <section aria-label="가족 구성원">
          <Card className="overflow-hidden !p-2.5 md:!p-3">
            <div className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
                <h2 className="m-0 shrink-0 text-sm font-bold tracking-tight text-starbucks-green">
                  가족 구성원
                </h2>
                <button
                  type="button"
                  onClick={() => setSelectedMember(null)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    selectedMember === null
                      ? 'border-starbucks-green/40 bg-starbucks-green/10 text-starbucks-green ring-1 ring-starbucks-green/25'
                      : 'border-border-pill bg-surface-raised text-text-soft hover:bg-neutral-cool/60'
                  }`}
                >
                  전체
                </button>
                {cloudMembers.map((m) => {
                  const active = selectedMember === m
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSelectedMember(active ? null : m)}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'border-starbucks-green/40 bg-starbucks-green/10 text-starbucks-green ring-1 ring-starbucks-green/25'
                          : 'border-border-pill bg-surface-raised text-text-primary hover:bg-neutral-cool/60'
                      }`}
                    >
                      {m}
                    </button>
                  )
                })}
              </div>
              <Button
                type="button"
                variant="outlined"
                className="!inline-flex !h-7 !min-h-0 shrink-0 !items-center !gap-1 !rounded-full !px-2.5 !py-0 !text-[11px]"
                onClick={() => {
                  setCopyNotice(null)
                  setMemberManageOpen(true)
                }}
              >
                <BulkRowManageIcon className="size-3" />
                관리
              </Button>
            </div>

          </Card>
        </section>

        {/* 구성원 관리 모달 — 순서·삭제 */}
        {memberManageOpen ? (
          <div
            className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4"
            role="presentation"
            onClick={() => setMemberManageOpen(false)}
          >
            <div
              role="dialog"
              aria-modal
              aria-labelledby="member-manage-title"
              className="flex max-h-[min(85dvh,32rem)] w-full max-w-md flex-col rounded-[var(--radius-card)] bg-surface-raised shadow-[var(--shadow-card)]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="border-b border-border-muted px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    id="member-manage-title"
                    className="text-base font-semibold text-starbucks-green"
                  >
                    구성원 관리
                  </h3>
                  {syncState.mode === 'cloud' ? (
                    <span
                      title={
                        syncState.status === 'error' && syncState.errorMessage
                          ? syncState.errorMessage
                          : syncState.status === 'loading'
                            ? '서버에서 데이터를 불러오는 중입니다.'
                            : syncState.cloudBackend === 'prisma'
                              ? '로컬 SQLite API와 연결되어 있어요. 같은 API를 쓰는 브라우저와 장부를 맞출 수 있어요.'
                              : '내 계정(Supabase)에 저장됩니다. 어떤 기기에서 로그인해도 같은 장부를 볼 수 있어요.'
                      }
                      className={
                        syncState.status === 'error'
                          ? 'shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-800'
                          : syncState.status === 'loading'
                            ? 'shrink-0 rounded-full bg-neutral-cool px-2 py-0.5 text-[11px] font-medium text-text-soft'
                            : 'shrink-0 rounded-full bg-starbucks-green/15 px-2 py-0.5 text-[11px] font-medium text-starbucks-green'
                      }
                    >
                      {syncState.status === 'error'
                        ? '동기화 오류'
                        : syncState.status === 'loading'
                          ? '연결 중…'
                          : '공유됨'}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-text-soft">
                  구성원 추가·공유코드·순서 변경·삭제를 한곳에서 할 수 있어요.
                </p>
              </div>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <form
                  className="flex gap-2 rounded-2xl border border-border-subtle/70 bg-ceramic/40 p-1.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const trimmed = newMemberName.trim()
                    if (!trimmed) return
                    if (cloudMembers.includes(trimmed)) return
                    setCloudMembers((prev) =>
                      prev.includes(trimmed) ? prev : [...prev, trimmed],
                    )
                    setNewMemberName('')
                  }}
                >
                  <input
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    placeholder="이름 입력"
                    maxLength={20}
                    className="min-w-0 flex-1 rounded-full border border-input-border px-3 py-1 text-sm outline-none focus:border-green-accent"
                  />
                  <Button
                    type="submit"
                    variant="outlined"
                    className="!shrink-0 !rounded-full !px-3 !py-1 !text-sm"
                  >
                    추가
                  </Button>
                </form>
                {householdCode ? (
                  <div className="rounded-xl border border-border-subtle/80 bg-ceramic/30 p-3">
                    <p className="text-sm font-semibold text-starbucks-green">
                      가족 공유코드
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                      같은 코드로 가입한 가족과 장부·일정을 함께 봅니다.
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <span className="flex-1 rounded-lg bg-emerald-50 px-3 py-2 text-center text-base font-bold tracking-[0.25em] text-emerald-700">
                        {householdCode}
                      </span>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-border-subtle px-3 py-2 text-xs font-medium text-text-secondary hover:bg-neutral-cool"
                        onClick={() => {
                          void copyText(householdCode).then((ok) => {
                            setCopyNotice(
                              ok
                                ? '복사했어요. 카톡 등으로 가족에게 보내 주세요.'
                                : '복사하지 못했어요. 코드를 길게 눌러 직접 복사해 주세요.',
                            )
                          })
                        }}
                      >
                        복사
                      </button>
                    </div>
                    {copyNotice ? (
                      <p className="mt-1.5 text-xs text-text-soft" role="status">
                        {copyNotice}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {cloudMembers.length > 0 ? (
                  <ul className="divide-y divide-border-subtle/80 rounded-xl border border-border-subtle/60">
                {cloudMembers.map((m, index) => (
                  <li
                    key={m}
                    className="flex items-center gap-1.5 py-2.5 first:pt-1"
                  >
                    <div className="flex shrink-0 flex-col gap-0.5">
                      <button
                        type="button"
                        disabled={index === 0}
                        aria-label={`${m} 위로`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-subtle bg-surface-raised text-xs font-semibold text-text-secondary outline-none transition-colors hover:bg-green-light/40 disabled:opacity-35"
                        onClick={() => moveMember(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={index === cloudMembers.length - 1}
                        aria-label={`${m} 아래로`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-subtle bg-surface-raised text-xs font-semibold text-text-secondary outline-none transition-colors hover:bg-green-light/40 disabled:opacity-35"
                        onClick={() => moveMember(index, 1)}
                      >
                        ↓
                      </button>
                    </div>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">
                      {m}
                    </span>
                    <Button
                      type="button"
                      variant="darkOutlined"
                      className="!shrink-0 !rounded-full !border-danger !px-3 !py-1 !text-xs !text-danger"
                      onClick={() => {
                        setMemberManageOpen(false)
                        setDeleteConfirm({ member: m, step: 1 })
                      }}
                    >
                      삭제
                    </Button>
                  </li>
                ))}
                  </ul>
                ) : (
                  <p className="text-center text-xs text-text-soft">
                    이름을 입력해 구성원을 추가해 보세요.
                  </p>
                )}
              </div>
              <div className="border-t border-border-muted p-4">
                <Button
                  type="button"
                  variant="outlined"
                  className="w-full"
                  onClick={() => setMemberManageOpen(false)}
                >
                  닫기
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {/* 구성원 삭제 확인 모달 */}
        {deleteConfirm && (
          <div
            className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4"
            role="presentation"
            onClick={() => setDeleteConfirm(null)}
          >
            <div
              role="alertdialog"
              aria-modal
              aria-labelledby="member-delete-title"
              className="w-full max-w-[18rem] rounded-[var(--radius-card)] bg-surface-raised p-6 shadow-[var(--shadow-card)]"
              onClick={(e) => e.stopPropagation()}
            >
              {deleteConfirm.step === 1 ? (
                <>
                  <p id="member-delete-title" className="text-center text-base font-semibold text-text-primary">
                    「{deleteConfirm.member}」을(를)<br />삭제하시겠습니까?
                  </p>
                  <div className="mt-5 flex gap-3">
                    <Button type="button" variant="outlined" className="flex-1" onClick={() => setDeleteConfirm(null)}>아니오</Button>
                    <Button type="button" variant="primary" className="flex-1" onClick={() => setDeleteConfirm({ ...deleteConfirm, step: 2 })}>네</Button>
                  </div>
                </>
              ) : (
                <>
                  <p id="member-delete-title" className="text-center text-base font-semibold text-danger">
                    정말 삭제하시겠습니까?
                  </p>
                  <p className="mt-1 text-center text-xs text-text-soft">
                    구성원 이름만 목록에서 빠지고, 이미 적은 거래는 그대로 남습니다.
                  </p>
                  <div className="mt-5 flex gap-3">
                    <Button type="button" variant="outlined" className="flex-1" onClick={() => setDeleteConfirm(null)}>아니오</Button>
                    <Button
                      type="button"
                      variant="primary"
                      className="flex-1 !bg-danger !border-danger"
                      onClick={() => {
                        setCloudMembers((prev) => prev.filter((m) => m !== deleteConfirm.member))
                        if (selectedMember === deleteConfirm.member) setSelectedMember(null)
                        setDeleteConfirm(null)
                      }}
                    >
                      네, 삭제
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <section aria-label="달력">
          <Card className="overflow-hidden">
            <div className="relative mb-4 flex min-h-[5rem] items-center gap-2 rounded-2xl border border-border-subtle/60 bg-gradient-to-r from-ceramic/70 via-surface-raised to-ceramic/40 p-2 shadow-[var(--shadow-frap-base)] md:min-h-[5.25rem] md:p-3">
              <Button
                variant="outlined"
                className="relative z-[1] !min-h-11 !min-w-11 shrink-0 !rounded-xl !px-0"
                aria-label="이전 달"
                type="button"
                onClick={goPrevMonth}
              >
                ‹
              </Button>
              <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
                <CalendarMonthHeading year={cursor.y} monthIndex={cursor.m} />
              </div>
              <Button
                variant="outlined"
                className="relative z-[1] ml-auto !min-h-11 !min-w-11 shrink-0 !rounded-xl !px-0"
                aria-label="다음 달"
                type="button"
                onClick={goNextMonth}
              >
                ›
              </Button>
            </div>

            <LedgerCalendar
              year={cursor.y}
              monthIndex={cursor.m}
              todayIso={todayIso()}
              selectedIso={selectedIso}
              rollups={rollups}
              noSpendDays={noSpendStats.noSpendDays}
              celebrateNoSpend={noSpendCelebrate}
              onSelectDay={onSelectDay}
              onHover={onCalendarHover}
            />
          </Card>
        </section>

        <section aria-label="거래·분류 상세">
          <Card>
            <LedgerDetailPanelHeader
              detailPanel={detailPanel}
              onSelect={setDetailPanel}
              onPrev={() => shiftDetailPanel(-1)}
              onNext={() => shiftDetailPanel(1)}
              prevLabel={`${LEDGER_DETAIL_PANELS[(detailPanelIndex - 1 + LEDGER_DETAIL_PANELS.length) % LEDGER_DETAIL_PANELS.length].label} 보기`}
              nextLabel={`${LEDGER_DETAIL_PANELS[(detailPanelIndex + 1) % LEDGER_DETAIL_PANELS.length].label} 보기`}
            />

            {detailPanel === 'transactions' ? (
              <>
            <div className="mt-5 flex justify-end">
              <div
                role="tablist"
                aria-label="거래 유형"
                className="inline-flex w-full max-w-md rounded-xl border border-border-subtle/60 bg-black/[0.03] p-1 sm:w-auto theme2:bg-neutral-cool/40"
              >
                {(
                  [
                    { id: 'all' as const, label: '전체' },
                    { id: 'income' as const, label: '수입' },
                    { id: 'expense' as const, label: '지출' },
                  ] as const
                ).map((tab) => {
                  const active = txListTab === tab.id
                  const tone =
                    tab.id === 'income'
                      ? active
                        ? 'bg-emerald-600 text-white shadow-sm ring-1 ring-emerald-700/20'
                        : 'text-emerald-800/70 hover:bg-emerald-50'
                      : tab.id === 'expense'
                        ? active
                          ? 'bg-rose-600 text-white shadow-sm ring-1 ring-rose-700/20'
                          : 'text-rose-800/70 hover:bg-rose-50'
                        : active
                          ? 'bg-starbucks-green text-white shadow-sm'
                          : 'text-text-soft hover:bg-surface-raised/70'
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold transition-all duration-200 ${tone}`}
                      onClick={() => setTxListTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-3">
              <div className="rounded-xl border border-emerald-200/50 bg-gradient-to-b from-emerald-50/80 to-transparent px-3 py-2.5">
                <p className="flex flex-wrap items-baseline gap-x-1.5 text-base font-semibold tabular-nums text-semantic-income sm:text-lg">
                  <span className="min-w-[3rem] shrink-0 text-[0.65rem] font-semibold uppercase tracking-wider text-emerald-900/55">
                    수입
                  </span>
                  <span>+{fmtKrw.format(incomeTotal)}</span>
                  <span className="text-xs font-normal text-text-soft">
                    {monthIncomeTransactions.length}건
                  </span>
                </p>
                <div
                  className="my-1 border-t border-black/[0.05] dark:border-white/[0.06]"
                  aria-hidden
                />
                <p className="flex flex-wrap items-baseline gap-x-1 text-[0.65rem] font-medium leading-tight tabular-nums text-semantic-income">
                  <span className="min-w-[3rem] shrink-0 text-[0.55rem] leading-none text-text-soft">
                    {cursor.y}년
                  </span>
                  <span className="truncate pl-1.5">+{fmtKrw.format(yearIncomeTotal)}</span>
                  <span className="text-[0.55rem] font-normal text-text-soft">
                    {yearIncomeCount}건
                  </span>
                </p>
              </div>
              <div className="rounded-xl border border-rose-200/50 bg-gradient-to-b from-rose-50/70 to-transparent px-3 py-2.5">
                <p className="flex flex-wrap items-baseline gap-x-1.5 text-base font-semibold tabular-nums text-semantic-expense sm:text-lg">
                  <span className="min-w-[3rem] shrink-0 text-[0.65rem] font-semibold uppercase tracking-wider text-rose-900/55">
                    지출
                  </span>
                  <span>−{fmtKrw.format(expenseTotal)}</span>
                  <span className="text-xs font-normal text-text-soft">
                    {monthExpenseTransactions.length}건
                  </span>
                </p>
                <div
                  className="my-1 border-t border-black/[0.05] dark:border-white/[0.06]"
                  aria-hidden
                />
                <p className="flex flex-wrap items-baseline gap-x-1 text-[0.65rem] font-medium leading-tight tabular-nums text-semantic-expense">
                  <span className="min-w-[3rem] shrink-0 text-[0.55rem] leading-none text-text-soft">
                    {cursor.y}년
                  </span>
                  <span className="truncate pl-1.5">−{fmtKrw.format(yearExpenseTotal)}</span>
                  <span className="text-[0.55rem] font-normal text-text-soft">
                    {yearExpenseCount}건
                  </span>
                </p>
              </div>
              <div className="rounded-xl border border-border-subtle bg-ceramic/40 px-3 py-2.5">
                <p
                  className={`flex flex-wrap items-baseline gap-x-1.5 text-base font-semibold tabular-nums sm:text-lg ${
                    monthNetTotal >= 0
                      ? 'text-semantic-income'
                      : 'text-semantic-expense'
                  }`}
                >
                  <span className="min-w-[3rem] shrink-0 text-[0.65rem] font-semibold uppercase tracking-wider text-text-soft">
                    순액
                  </span>
                  <span>
                    {monthNetTotal >= 0 ? '+' : '−'}
                    {fmtKrw.format(Math.abs(monthNetTotal))}
                  </span>
                  <span className="text-xs font-normal text-text-soft">
                    {filtered.length}건
                  </span>
                </p>
                <div
                  className="my-1 border-t border-black/[0.05] dark:border-white/[0.06]"
                  aria-hidden
                />
                <p
                  className={`flex flex-wrap items-baseline gap-x-1 text-[0.65rem] font-medium leading-tight tabular-nums ${
                    yearNetTotal >= 0
                      ? 'text-semantic-income'
                      : 'text-semantic-expense'
                  }`}
                >
                  <span className="min-w-[3rem] shrink-0 text-[0.55rem] leading-none text-text-soft">
                    {cursor.y}년
                  </span>
                  <span className="truncate pl-1.5">
                    {yearNetTotal >= 0 ? '+' : '−'}
                    {fmtKrw.format(Math.abs(yearNetTotal))}
                  </span>
                  <span className="text-[0.55rem] font-normal text-text-soft">
                    {yearTxCount}건
                  </span>
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-3 border-t border-border-subtle/80 pt-4 lg:flex-row lg:items-stretch lg:justify-between">
              {txListTab !== 'income' ? (
                <ExpensePayFilterBar
                  value={expensePayFilter}
                  cardBrandFilter={expenseCardBrandFilter}
                  cardRows={expensePaymentBreakdown.cardRows}
                  legacyCount={expensePaymentBreakdown.cardLegacy}
                  selectedTotal={expenseFilteredTotal}
                  fmtKrw={fmtKrw}
                  onChange={(id) => {
                    setExpensePayFilter(id)
                    if (id !== 'card') setExpenseCardBrandFilter(null)
                  }}
                  onCardBrandChange={setExpenseCardBrandFilter}
                />
              ) : (
                <div className="flex-1" />
              )}
              <div className="flex shrink-0 items-center lg:pl-2">
                <SortToggleRow
                  value={txSort}
                  onToggleAmount={toggleTxAmount}
                  onToggleDate={toggleTxDate}
                />
              </div>
            </div>

            {displayedTransactions.length === 0 ? (
              <p className="py-10 text-center text-sm text-text-soft">
                {txListTab === 'income' && monthIncomeTransactions.length === 0
                  ? `${cursor.m + 1}월 수입 기록이 없습니다.`
                  : txListTab === 'expense' && monthExpenseTransactions.length === 0
                    ? `${cursor.m + 1}월 지출 기록이 없습니다.`
                    : txListTab === 'expense'
                      ? '선택한 수단에 해당하는 지출이 없습니다.'
                      : filtered.length === 0
                        ? `${cursor.m + 1}월 거래 기록이 없습니다.`
                        : '선택한 수단에 해당하는 거래가 없습니다.'}
              </p>
            ) : (
              <>
                <div className="mt-3 flex flex-col gap-2 border-t border-border-subtle/80 pt-3 sm:flex-row sm:items-center sm:justify-between">
                  <label className="flex items-center gap-1.5 text-xs text-text-soft">
                    <span className="font-medium text-text-muted">목록 개수</span>
                    <select
                      aria-label="거래 내역 목록 개수"
                      value={txListPageSize}
                      onChange={(e) => {
                        const v = e.target.value
                        const next: TxListPageSize =
                          v === 'all' ? 'all' : (Number(v) as 5 | 10 | 30)
                        setTxListPageSize(next)
                        setTxListPage(1)
                      }}
                      className="h-8 rounded-lg border border-border-subtle bg-surface-raised px-2 text-xs font-semibold text-text-secondary outline-none focus:border-green-accent"
                    >
                      {TX_LIST_PAGE_SIZE_OPTIONS.map((opt) => (
                        <option key={String(opt.value)} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {txListPageSize !== 'all' ? (
                    <nav
                      className="flex items-center justify-center gap-2"
                      aria-label="거래 내역 페이지"
                    >
                      <button
                        type="button"
                        disabled={txListPage <= 1}
                        onClick={() => setTxListPage((p) => Math.max(1, p - 1))}
                        className="flex h-8 min-w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-raised text-xs font-semibold text-text-secondary outline-none transition-colors hover:bg-green-light/30 disabled:opacity-40 focus:border-green-accent"
                        aria-label="이전 페이지"
                      >
                        ◀
                      </button>
                      <span className="min-w-[3.5rem] text-center text-xs font-semibold tabular-nums text-text-secondary">
                        {txListPage} / {txListPageCountValue}
                      </span>
                      <button
                        type="button"
                        disabled={txListPage >= txListPageCountValue}
                        onClick={() =>
                          setTxListPage((p) =>
                            Math.min(txListPageCountValue, p + 1),
                          )
                        }
                        className="flex h-8 min-w-8 items-center justify-center rounded-lg border border-border-subtle bg-surface-raised text-xs font-semibold text-text-secondary outline-none transition-colors hover:bg-green-light/30 disabled:opacity-40 focus:border-green-accent"
                        aria-label="다음 페이지"
                      >
                        ▶
                      </button>
                    </nav>
                  ) : null}
                  <p className="text-center text-xs text-text-soft sm:text-right">
                    {txListPageSize === 'all'
                      ? `전체 ${displayedTransactions.length}건`
                      : `${(txListPage - 1) * txListPageSize + 1}–${Math.min(txListPage * txListPageSize, displayedTransactions.length)} / ${displayedTransactions.length}건`}
                  </p>
                </div>
                <ul className="mt-1 divide-y divide-border-subtle/70">
                  {visibleTransactions.map((t) => (
                    <TransactionLedgerRow
                      key={t.id}
                      t={t}
                      fmtKrw={fmtKrw}
                      onSelectDate={(iso) => {
                        setDayModalIso(iso)
                        setSelectedIso(iso)
                      }}
                    />
                  ))}
                </ul>
              </>
            )}
              </>
            ) : detailPanel === 'category' ? (
              <div className="mt-5">
                <ExpenseCategoryBreakdown
                  expenses={monthExpenseTransactions}
                  fmtKrw={fmtKrw}
                  periodLabel={`${cursor.m + 1}월`}
                />
              </div>
            ) : (
              <LedgerStatisticsPanel
                transactions={filtered}
                year={cursor.y}
                monthIndex={cursor.m}
                fmtKrw={fmtKrw}
              />
            )}
          </Card>
        </section>
      </main>
      </div>

      {createPortal(
        <>
          <CalendarHoverTooltip
            show={hover !== null}
            x={hover?.clientX ?? 0}
            y={hover?.clientY ?? 0}
            iso={hover?.iso ?? null}
            rollup={hover ? rollups.get(hover.iso) : undefined}
            fmt={fmtKrw}
          />

          <DayDetailModal
            open={dayModalIso !== null}
            iso={dayModalIso}
            transactions={dayModalTxs}
            fmt={fmtKrw}
            onClose={() => setDayModalIso(null)}
            onDelete={(id) => {
              if (dayModalTxs.length <= 1) setDayModalIso(null)
              remove(id)
            }}
            onEdit={(t) => {
              setDayModalIso(null)
              setFormInitial(t)
              setFormDefaultDate(t.date)
              setFormSession((n) => n + 1)
              setFormOpen(true)
            }}
            onAddForDay={() => {
              const d = dayModalIso
              setDayModalIso(null)
              if (d) openAddForm(d)
            }}
          />

          <TransactionFormModal
            key={formSession}
            open={formOpen}
            initial={formInitial}
            defaultDate={formDefaultDate}
            members={cloudMembers}
            onClose={() => {
              setFormOpen(false)
              setFormInitial(null)
            }}
            onSubmit={handleFormSubmit}
          />

          <Fab
            label="거래 추가"
            type="button"
            onClick={() => openAddForm()}
          />
        </>,
        document.body,
      )}
    </>
  )
}
