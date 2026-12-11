import {
  y2018,
  y2019,
  y2020,
  y2021,
  y2022,
  y2023,
  y2024,
  y2025,
  y2026,
} from '@hyunbinseo/holidays-kr'
import type { CalendarLabelKind } from './calendarLabelTypes'
import provisionalJson from '../data/krOfficialHolidaysProvisional.json'

/** 연도별 ISO → 공휴일 명칭 (우주항공청·관보 기준, @hyunbinseo/holidays-kr) */
export type OfficialHolidayYearMap = Record<string, readonly string[]>

const OFFICIAL_BASIC_URL = 'https://holidays.hyunbin.page/basic.json'

const bundledByYear: Record<number, OfficialHolidayYearMap> = {
  2018: y2018,
  2019: y2019,
  2020: y2020,
  2021: y2021,
  2022: y2022,
  2023: y2023,
  2024: y2024,
  2025: y2025,
  2026: y2026,
}

const provisionalByYear = provisionalJson as Record<
  string,
  OfficialHolidayYearMap
>

/** 관보 JSON 원격 로드 결과 (연도 추가 시 자동 반영) */
let remoteByYear: Record<string, OfficialHolidayYearMap> | null = null
let remoteLoadPromise: Promise<void> | null = null
let remoteLoadFailed = false

export const OFFICIAL_HOLIDAY_YEAR_MIN = 2018

export function officialHolidayKind(name: string): CalendarLabelKind {
  if (name.includes('대체공휴일')) return 'substitute'
  if (name.includes('선거')) return 'election'
  return 'public'
}

/**
 * 원격 JSON 중 「연도 → { YYYY-MM-DD: [이름…] }」 꼴만 남김.
 * 모양이 다르면 달력 그리기에서 오류가 나거나 글자가 한 자씩 라벨로 찍히므로 걸러 냄.
 */
export function sanitizeRemoteHolidayJson(raw: unknown): Record<string, OfficialHolidayYearMap> {
  const out: Record<string, OfficialHolidayYearMap> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [y, map] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}$/.test(y) || !map || typeof map !== 'object' || Array.isArray(map)) continue
    const yearMap: Record<string, string[]> = {}
    for (const [iso, names] of Object.entries(map as Record<string, unknown>)) {
      if (!iso.startsWith(`${y}-`) || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue
      if (!Array.isArray(names)) continue
      const list = names.filter((n): n is string => typeof n === 'string' && n.trim() !== '')
      if (list.length > 0) yearMap[iso] = list
    }
    if (Object.keys(yearMap).length > 0) out[y] = yearMap
  }
  return out
}

/** 우주항공청 holidays.hyunbin.page — 신규 연도가 올라오면 앱 재배포 없이 반영 */
export async function ensureOfficialHolidaysRemote(): Promise<boolean> {
  if (remoteByYear) return true
  if (remoteLoadFailed) return false
  if (!remoteLoadPromise) {
    remoteLoadPromise = fetch(OFFICIAL_BASIC_URL)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const json = sanitizeRemoteHolidayJson((await res.json()) as unknown)
        remoteByYear = json
        for (const [y, map] of Object.entries(json)) {
          const year = Number(y)
          if (Number.isFinite(year)) bundledByYear[year] = map
        }
      })
      .catch(() => {
        remoteLoadFailed = true
        remoteByYear = {}
      })
  }
  await remoteLoadPromise
  return !remoteLoadFailed
}

export function getOfficialHolidayYearMap(
  year: number,
): OfficialHolidayYearMap | undefined {
  return (
    bundledByYear[year] ??
    remoteByYear?.[String(year)] ??
    provisionalByYear[String(year)]
  )
}

/** 관보 데이터 갱신 후 달력 캐시 무효화용 */
export function getOfficialHolidayYearMax(): number {
  const years = [
    ...Object.keys(bundledByYear).map(Number),
    ...Object.keys(provisionalByYear).map(Number),
    ...(remoteByYear ? Object.keys(remoteByYear).map(Number) : []),
  ].filter(Number.isFinite)
  return years.length > 0 ? Math.max(...years) : OFFICIAL_HOLIDAY_YEAR_MIN
}

export function isProvisionalOfficialYear(year: number): boolean {
  return (
    !bundledByYear[year] &&
    !!provisionalByYear[String(year)] &&
    !remoteByYear?.[String(year)]
  )
}
