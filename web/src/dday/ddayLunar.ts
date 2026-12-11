import KoreanLunarCalendar from 'korean-lunar-calendar'

type SolarYmd = { year: number; month: number; day: number }

/**
 * 그 음력 해의 기념일 양력 날짜.
 * 30일이 없는 작은달이면 29일(그달 말일)로 셉니다. 윤달이 없는 해는 라이브러리가 평달로 돌려줍니다.
 */
export function lunarAnnualToSolar(
  lunarYear: number,
  lunarMonth: number,
  lunarDay: number,
  lunarLeap: boolean,
): SolarYmd | null {
  const tries: Array<[number, boolean]> = [[lunarDay, lunarLeap]]
  if (lunarLeap) tries.push([lunarDay, false])
  if (lunarDay === 30) {
    tries.push([29, lunarLeap])
    if (lunarLeap) tries.push([29, false])
  }
  for (const [d, leap] of tries) {
    const c = new KoreanLunarCalendar()
    if (!c.setLunarDate(lunarYear, lunarMonth, d, leap)) continue
    const s = c.getSolarCalendar()
    if (!s.year) continue
    return { year: s.year, month: s.month, day: s.day }
  }
  return null
}

/** 음력 기념일이 오늘 이후 처음 오는 양력 날짜 (못 찾으면 null) */
export function nextLunarAnniversarySolar(
  lunarMonth: number,
  lunarDay: number,
  lunarLeap: boolean,
  from: Date = new Date(),
): Date | null {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  const probe = new KoreanLunarCalendar()
  if (!probe.setSolarDate(from.getFullYear(), from.getMonth() + 1, from.getDate())) {
    return null
  }
  const baseLunarYear = probe.getLunarCalendar().year

  for (let delta = -1; delta <= 5; delta++) {
    const s = lunarAnnualToSolar(baseLunarYear + delta, lunarMonth, lunarDay, lunarLeap)
    if (!s) continue
    const dayStart = new Date(s.year, s.month - 1, s.day)
    if (dayStart >= start) return dayStart
  }
  return null
}

export function formatLunarMd(
  lunarMonth: number,
  lunarDay: number,
  lunarLeap: boolean,
): string {
  return `${lunarLeap ? '윤' : ''}${lunarMonth}.${lunarDay}`
}

/**
 * 해당 양력 하루가, 그 해의 음력 월일·윤달과 setLunarDate로 돌아오는 날과 일치하는지
 * (getLunarCalendar().intercalation 신뢰 불가 대비)
 */
export function solarIsoMatchesLunarAnnual(
  iso: string,
  lunarMonth: number,
  lunarDay: number,
  lunarLeap: boolean,
): boolean {
  const [y, sm, sd] = iso.split('-').map(Number) as [number, number, number]
  const probe = new KoreanLunarCalendar()
  if (!probe.setSolarDate(y, sm, sd)) return false
  const ly = probe.getLunarCalendar().year
  const s = lunarAnnualToSolar(ly, lunarMonth, lunarDay, lunarLeap)
  if (!s) return false
  return s.year === y && s.month === sm && s.day === sd
}

/** 아기 출생: 음력만 알 때 → 양력 생일 ISO (korean-lunar-calendar) */
export function solarIsoFromLunarBirth(
  lunarYear: number,
  lunarMonth: number,
  lunarDay: number,
  lunarLeap: boolean,
): string | null {
  const c = new KoreanLunarCalendar()
  if (!c.setLunarDate(lunarYear, lunarMonth, lunarDay, lunarLeap)) return null
  const s = c.getSolarCalendar()
  return `${s.year}-${String(s.month).padStart(2, '0')}-${String(s.day).padStart(2, '0')}`
}
