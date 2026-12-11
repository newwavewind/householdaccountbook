import { describe, expect, it } from 'vitest'
import type { Transaction } from '../types/transaction'
import { emptyDraftRow, type BulkDraftRow } from './draftRow'
import { reconcileYearsFromLedger } from './ledgerToDraftProjection'

const months = (dec: BulkDraftRow[]): BulkDraftRow[][] =>
  Array.from({ length: 12 }, (_, i) => (i === 11 ? dec : [emptyDraftRow()]))

describe('reconcileYearsFromLedger', () => {
  it('장부가 바뀌어 달을 다시 채워도 적던 입력 줄은 남긴다', () => {
    const working: BulkDraftRow = { ...emptyDraftRow(), day: '9', amount: '4500', memo: '커피' }
    const prev = { year: 2026, years: { 2026: months([working]) } }
    const ledger: Transaction[] = [
      { id: 'n', type: 'expense', amount: 7000, date: '2026-12-03', paymentMethod: 'cash' },
    ]
    const next = reconcileYearsFromLedger(prev, ledger, true)
    const dec = next.years[2026]![11]!
    expect(dec[0]).toEqual(working)
    expect(dec.slice(1).map((r) => r.localKey)).toEqual(['n'])
  })

  it('확인된 줄이 장부와 같으면 입력 줄이 차 있어도 건드리지 않는다', () => {
    const working: BulkDraftRow = { ...emptyDraftRow(), day: '9', amount: '4500' }
    const confirmed: BulkDraftRow = {
      ...emptyDraftRow(),
      localKey: 'n',
      day: '3',
      amount: '7000',
      paymentMethod: 'cash',
    }
    const prev = { year: 2026, years: { 2026: months([working, confirmed]) } }
    const ledger: Transaction[] = [
      { id: 'n', type: 'expense', amount: 7000, date: '2026-12-03', paymentMethod: 'cash' },
    ]
    expect(reconcileYearsFromLedger(prev, ledger, true)).toBe(prev)
  })
})
