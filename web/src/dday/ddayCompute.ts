import {
  formatLunarMd,
  nextLunarAnniversarySolar,
  solarIsoMatchesLunarAnnual,
} from './ddayLunar'
import type { DdayEvent } from './ddayTypes'

function atNoon(iso: string): Date {
  return new Date(`${iso}T12:00:00`)
}

/** 오늘 0시 기준 일 차이 (목표일 - 오늘) */
export function diffCalendarDaysFromToday(targetIso: string): number {
  const now = new Date()
  const t0 = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const [y, m, d] = targetIso.split('-').map(Number)
  const t1 = Date.UTC(y, m - 1, d)
  return Math.round((t1 - t0) / 86_400_000)
}

/** 다음 양력 기념일 (2/29 → 평년 2/28) */
export function nextAnnualDate(
  month: number,
  day: number,
  from: Date = new Date(),
): Date {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  const y = from.getFullYear()
  const clamp = (yy: number) => {
    const last = new Date(yy, month, 0).getDate()
    const safe = Math.min(day, last)
    return new Date(yy, month - 1, safe, 12, 0, 0)
  }
  let t = clamp(y)
  if (t < start) t = clamp(y + 1)
  return t
}

export function daysUntilAnnual(month: number, day: number): number {
  const n = nextAnnualDate(month, day)
  const iso = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
  return diffCalendarDaysFromToday(iso)
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/** birth 에서 n개월 뒤 같은 날 (없는 날이면 그달 말일) */
function addMonthsClamped(birth: Date, months: number): Date {
  const y = birth.getFullYear()
  const m = birth.getMonth() + months
  const last = new Date(y, m + 1, 0).getDate()
  return new Date(y, m, Math.min(birth.getDate(), last))
}

/** 그해 month/day 가 없으면(2월 29일·4월 31일 등) 그달 말일 */
function clampedDayInYear(year: number, month: number, day: number): number {
  return Math.min(day, new Date(year, month, 0).getDate())
}

export function babyAgeDetail(birthIso: string, from: Date = new Date()) {
  const birth = startOfDay(atNoon(birthIso))
  const today = startOfDay(from)
  if (birth > today) {
    return { months: 0, days: 0, label: '출생 전' }
  }
  let months =
    (today.getFullYear() - birth.getFullYear()) * 12 +
    (today.getMonth() - birth.getMonth())
  let anchor = addMonthsClamped(birth, months)
  if (anchor > today) {
    months -= 1
    anchor = addMonthsClamped(birth, months)
  }
  const days = Math.round((today.getTime() - anchor.getTime()) / 86_400_000)
  return {
    months,
    days,
    label: `${months}개월 ${days}일`,
  }
}

/** 다음 생일까지 일수 (아직 태어나기 전이면 태어날 날까지) */
export function daysUntilBabyBirthday(birthIso: string): number {
  const toBirth = diffCalendarDaysFromToday(birthIso)
  if (toBirth >= 0) return toBirth
  const birth = atNoon(birthIso)
  const m = birth.getMonth() + 1
  const d = birth.getDate()
  return daysUntilAnnual(m, d)
}

/** 생일 당일 문구: 태어난 날 · 돌 · N번째 생일 */
function babyBirthdayWord(birthIso: string): string {
  const birth = atNoon(birthIso)
  const now = new Date()
  const years = now.getFullYear() - birth.getFullYear()
  if (years <= 0) return '태어난 날'
  if (years === 1) return '돌'
  return `${years}번째 생일`
}

export type DdaySummaryLine = {
  id: string
  title: string
  kind: DdayEvent['kind']
  /** 표시용 한 줄 */
  text: string
  /** 정렬용 (오름차순: 가까운 미래 우선) */
  sortKey: number
}

function sortKeyForDays(days: number): number {
  if (days >= 0) return days
  return 10_000 - days
}

export function buildDdaySummaryLines(events: DdayEvent[]): DdaySummaryLine[] {
  const lines: DdaySummaryLine[] = []
  for (const e of events) {
    if (e.kind === 'birthday' || e.kind === 'couple') {
      if (e.dateBasis === 'lunar') {
        const nextS = nextLunarAnniversarySolar(
          e.lunarMonth,
          e.lunarDay,
          e.lunarLeap,
        )
        if (!nextS) continue
        const iso = `${nextS.getFullYear()}-${String(nextS.getMonth() + 1).padStart(2, '0')}-${String(nextS.getDate()).padStart(2, '0')}`
        const days = diffCalendarDaysFromToday(iso)
        const lm = formatLunarMd(e.lunarMonth, e.lunarDay, e.lunarLeap)
        const sm = `${nextS.getMonth() + 1}/${nextS.getDate()}`
        lines.push({
          id: e.id,
          title: e.title,
          kind: e.kind,
          text:
            days === 0
              ? `${e.title} 오늘 (음력 ${lm})`
              : `${e.title} ${formatDdayShort(days)} · 음력 ${lm} → ${sm}`,
          sortKey: sortKeyForDays(days),
        })
      } else {
        const days = daysUntilAnnual(e.month, e.day)
        const dm = `${e.month}.${e.day}`
        lines.push({
          id: e.id,
          title: e.title,
          kind: e.kind,
          text:
            days === 0
              ? `${e.title} 오늘`
              : days > 0
                ? `${e.title} ${formatDdayShort(days)} (${dm})`
                : `${e.title} ${formatDdayShort(days)} · ${dm}`,
          sortKey: sortKeyForDays(days),
        })
      }
    } else if (e.kind === 'baby') {
      const age = babyAgeDetail(e.birthDate)
      const untilBirth = daysUntilBabyBirthday(e.birthDate)
      lines.push({
        id: e.id,
        title: e.title,
        kind: e.kind,
        text:
          untilBirth === 0
            ? `${e.title} ${babyBirthdayWord(e.birthDate)} · ${age.label}`
            : age.label === '출생 전'
              ? `${e.title} 출생 예정 ${formatDdayShort(untilBirth)}`
              : `${e.title} ${age.label} · 생일 ${formatDdayShort(untilBirth)}`,
        sortKey: sortKeyForDays(untilBirth),
      })
    } else if (e.kind === 'exam' || e.kind === 'custom') {
      const days = diffCalendarDaysFromToday(e.targetDate)
      lines.push({
        id: e.id,
        title: e.title,
        kind: e.kind,
        text:
          days === 0
            ? `${e.title} D-Day`
            : `${e.title} ${formatDdayShort(days)}`,
        sortKey: sortKeyForDays(days),
      })
    }
  }
  lines.sort((a, b) => a.sortKey - b.sortKey)
  return lines
}

export function formatDdayShort(days: number): string {
  if (days === 0) return 'D-Day'
  if (days > 0) return `D-${days}`
  return `D+${Math.abs(days)}`
}

export function calendarDayMatchesEvent(iso: string, e: DdayEvent): boolean {
  const [iy, im, id] = iso.split('-').map(Number) as [number, number, number]
  if (e.kind === 'birthday' || e.kind === 'couple') {
    if (e.dateBasis === 'lunar') {
      return solarIsoMatchesLunarAnnual(
        iso,
        e.lunarMonth,
        e.lunarDay,
        e.lunarLeap,
      )
    }
    // 2월 29일 기념일은 평년에 2월 28일로 (요약 줄과 같은 날)
    return im === e.month && id === clampedDayInYear(iy, e.month, e.day)
  }
  if (e.kind === 'baby') {
    if (iso < e.birthDate) return false
    const b = atNoon(e.birthDate)
    const bm = b.getMonth() + 1
    return im === bm && id === clampedDayInYear(iy, bm, b.getDate())
  }
  if (e.kind === 'exam' || e.kind === 'custom') {
    return e.targetDate === iso
  }
  return false
}

export function eventsOnCalendarDay(
  iso: string,
  events: DdayEvent[],
): DdayEvent[] {
  return events.filter((e) => calendarDayMatchesEvent(iso, e))
}
