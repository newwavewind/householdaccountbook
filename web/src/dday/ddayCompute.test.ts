import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  babyAgeDetail,
  buildDdaySummaryLines,
  calendarDayMatchesEvent,
  daysUntilBabyBirthday,
} from './ddayCompute'
import { lunarAnnualToSolar, solarIsoMatchesLunarAnnual } from './ddayLunar'
import type { DdayEvent } from './ddayTypes'

afterEach(() => {
  vi.useRealTimers()
})

describe('babyAgeDetail', () => {
  it('태어난 날은 출생 전이 아님', () => {
    expect(babyAgeDetail('2026-12-11', new Date(2026, 11, 11, 9)).label).toBe('0개월 0일')
  })
  it('31일생이 짧은 달을 지나도 일수가 음수가 되지 않음', () => {
    const r = babyAgeDetail('2026-01-31', new Date(2026, 2, 1, 9))
    expect(r.days).toBeGreaterThanOrEqual(0)
    expect(r.label).toBe('1개월 1일')
  })
  it('보통 경우', () => {
    expect(babyAgeDetail('2026-01-15', new Date(2026, 3, 20)).label).toBe('3개월 5일')
    expect(babyAgeDetail('2026-01-15', new Date(2026, 3, 10)).label).toBe('2개월 26일')
  })
})

describe('아기 생일 줄', () => {
  it('돌이 아닌 생일에 「돌」이라 쓰지 않음', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 10))
    const ev: DdayEvent = {
      id: 'b',
      title: '하늘',
      updatedAt: '1',
      kind: 'baby',
      birthBasis: 'solar',
      birthDate: '2023-12-11',
    }
    expect(buildDdaySummaryLines([ev])[0]!.text).toContain('3번째 생일')
    expect(buildDdaySummaryLines([{ ...ev, birthDate: '2025-12-11' }])[0]!.text).toContain('돌')
  })
  it('출생 예정일이 먼 미래면 그날까지 센다', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 11, 10))
    expect(daysUntilBabyBirthday('2027-12-20')).toBe(374)
  })
})

describe('달력 칸 표시', () => {
  it('2월 29일 생일은 평년 2월 28일 칸에 나옴', () => {
    const ev: DdayEvent = {
      id: 'x',
      title: '윤일',
      updatedAt: '1',
      kind: 'birthday',
      dateBasis: 'solar',
      month: 2,
      day: 29,
    }
    expect(calendarDayMatchesEvent('2027-02-28', ev)).toBe(true)
    expect(calendarDayMatchesEvent('2028-02-28', ev)).toBe(false)
    expect(calendarDayMatchesEvent('2028-02-29', ev)).toBe(true)
  })
  it('음력 30일 기념일은 작은달이면 29일로', () => {
    // 2026년 음력 4월은 29일까지
    const s = lunarAnnualToSolar(2026, 4, 30, false)
    expect(s).not.toBeNull()
    const iso = `${s!.year}-${String(s!.month).padStart(2, '0')}-${String(s!.day).padStart(2, '0')}`
    expect(solarIsoMatchesLunarAnnual(iso, 4, 30, false)).toBe(true)
  })
})
