import { describe, expect, it } from 'vitest'
import { sanitizeRemoteHolidayJson } from './krOfficialHolidays'

describe('원격 공휴일 자료 거르기', () => {
  it('모양이 맞는 것만 남김', () => {
    const out = sanitizeRemoteHolidayJson({
      '2028': { '2028-01-01': ['1월 1일'], '2028-01-02': '글자', bad: ['x'], '2027-12-31': ['다른 해'] },
      xx: {},
      '2029': 5,
    })
    expect(out).toEqual({ '2028': { '2028-01-01': ['1월 1일'] } })
  })
  it('배열·null 은 빈 값', () => {
    expect(sanitizeRemoteHolidayJson([])).toEqual({})
    expect(sanitizeRemoteHolidayJson(null)).toEqual({})
  })
})
