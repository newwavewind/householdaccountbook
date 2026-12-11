import { describe, expect, it } from 'vitest'
import { parseLedgerCsv } from './importCsv'

describe('parseLedgerCsv', () => {
  it('엑셀 UTF-8 CSV 의 BOM 이 있어도 머리줄을 알아본다', () => {
    const r = parseLedgerCsv('﻿날짜,금액,카드사\n2026-12-01,"12,000",현대카드\n')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.rows[0]).toMatchObject({ date: '2026-12-01', amount: 12000, paymentMethod: 'card', cardBrand: 'hyundai' })
    }
  })

  it('달력에 없는 날짜는 오류로 알린다', () => {
    const r = parseLedgerCsv('날짜,금액\n2026-02-30,1000\n')
    expect(r.ok).toBe(false)
  })

  it('0원 줄은 오류로 알린다', () => {
    const r = parseLedgerCsv('날짜,금액\n2026.12.1,0\n')
    expect(r.ok).toBe(false)
  })

  it('2026.12.1 같은 점 표기를 받는다', () => {
    const r = parseLedgerCsv('날짜,금액,구분\n2026.12.1.,5000,수입\n')
    expect(r.ok && r.rows[0]).toMatchObject({ date: '2026-12-01', type: 'income' })
  })
})
