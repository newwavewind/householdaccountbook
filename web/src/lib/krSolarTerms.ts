import type { CalendarLabelEntry, CalendarLabelKind } from './calendarLabelTypes'

const TERM_NAMES = [
  '소한',
  '대한',
  '입춘',
  '우수',
  '경칩',
  '춘분',
  '청명',
  '곡우',
  '입하',
  '소만',
  '망종',
  '하지',
  '소서',
  '대서',
  '입추',
  '처서',
  '백로',
  '추분',
  '한로',
  '상강',
  '입동',
  '소설',
  '대설',
  '동지',
] as const

/** 옛 근사식(1900년 기준 고정 간격) — 찾기 시작점으로만 씀 */
const TERM_INFO_MIN = [
  0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551,
  218072, 240693, 263343, 285989, 308563, 331033, 353350, 375494, 397447,
  419210, 440795, 462224, 483532, 504758,
]

const MS_PER_YEAR = 31556925974.7
const BASE_UTC = Date.UTC(1900, 0, 6, 2, 5)
const MS_PER_DAY = 86_400_000
/** 1970-01-01T00:00Z 의 율리우스일 */
const JD_UNIX_EPOCH = 2440587.5
/** 지구 자전 보정(ΔT) 대략 69초 */
const DELTA_T_DAYS = 69 / 86_400

const solarCache = new Map<number, Map<string, CalendarLabelEntry[]>>()

function isoInSeoul(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

const rad = (deg: number) => (deg * Math.PI) / 180

/** 태양 겉보기 황경(도) — Meeus 『Astronomical Algorithms』 25장 저정밀식(오차 약 0.01°, 15분 안팎) */
export function sunApparentLongitudeDeg(utcMs: number): number {
  const jd = utcMs / MS_PER_DAY + JD_UNIX_EPOCH + DELTA_T_DAYS
  const t = (jd - 2451545.0) / 36525
  const l0 = 280.46646 + 36000.76983 * t + 0.0003032 * t * t
  const m = 357.52911 + 35999.05029 * t - 0.0001537 * t * t
  const c =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(rad(m)) +
    (0.019993 - 0.000101 * t) * Math.sin(rad(2 * m)) +
    0.000289 * Math.sin(rad(3 * m))
  const omega = 125.04 - 1934.136 * t
  const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(rad(omega))
  return ((lambda % 360) + 360) % 360
}

/** target 황경까지 남은 각도 (-180~180) */
function angleDiff(lon: number, target: number): number {
  return ((lon - target + 540) % 360) - 180
}

/** i번째 절기(0=소한) 시각(UTC ms) — 근사식 날짜 앞뒤 4일 안에서 반으로 나눠 찾음 */
function solarTermInstant(year: number, i: number): number {
  const target = (285 + 15 * i) % 360
  const guess = BASE_UTC + MS_PER_YEAR * (year - 1900) + TERM_INFO_MIN[i]! * 60_000
  let lo = guess - 4 * MS_PER_DAY
  let hi = guess + 4 * MS_PER_DAY
  if (angleDiff(sunApparentLongitudeDeg(lo), target) > 0) return guess
  if (angleDiff(sunApparentLongitudeDeg(hi), target) < 0) return guess
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2
    if (angleDiff(sunApparentLongitudeDeg(mid), target) < 0) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** 해당 연도 24절기 (kind=solar), 날짜는 한국 시각 기준 */
export function getSolarTermMapForYear(
  year: number,
): Map<string, CalendarLabelEntry[]> {
  let m = solarCache.get(year)
  if (m) return m
  m = new Map()

  for (let i = 0; i < 24; i++) {
    const iso = isoInSeoul(new Date(solarTermInstant(year, i)))
    m.set(iso, [{ name: TERM_NAMES[i]!, kind: 'solar' as CalendarLabelKind }])
  }

  solarCache.set(year, m)
  return m
}
