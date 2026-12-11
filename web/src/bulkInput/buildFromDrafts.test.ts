import { describe, expect, it } from 'vitest'
import { draftRowProblem, draftsToTransactions } from './buildFromDrafts'
import { emptyDraftRow, type BulkDraftRow } from './draftRow'

const row = (p: Partial<BulkDraftRow>): BulkDraftRow => ({ ...emptyDraftRow(), ...p })

describe('draftsToTransactions', () => {
  it('카드사가 없는 카드 지출도 장부에서 지우지 않고 「카드(미입력)」으로 둔다', () => {
    const { ok, cardMissing } = draftsToTransactions(2026, 11, [
      row({ day: '3', amount: '12000', paymentMethod: 'card', cardBrand: '' }),
    ])
    expect(ok).toHaveLength(1)
    expect(ok[0]).toMatchObject({ date: '2026-12-03', paymentMethod: 'card', amount: 12000 })
    expect(ok[0]!.cardBrand).toBeUndefined()
    expect(cardMissing).toBe(1)
  })

  it('그 달에 없는 날은 빼고 센다', () => {
    const { ok, skippedDay } = draftsToTransactions(2026, 1, [
      row({ day: '30', amount: '1000', paymentMethod: 'cash' }),
    ])
    expect(ok).toHaveLength(0)
    expect(skippedDay).toBe(1)
  })
})

describe('draftRowProblem — 확인 전에 줄 검사', () => {
  it('카드인데 카드사를 안 고르면 막는다', () => {
    expect(draftRowProblem(2026, 11, row({ day: '1', amount: '5000' }))).toBe('카드사를 골라 주세요.')
  })
  it('2월 30일은 막는다', () => {
    expect(draftRowProblem(2026, 1, row({ day: '30', amount: '5000', paymentMethod: 'cash' }))).toBe(
      '2월은 1일부터 28일까지 있어요.',
    )
  })
  it('금액이 비면 막는다', () => {
    expect(draftRowProblem(2026, 11, row({ day: '1', paymentMethod: 'cash' }))).toBe('금액을 입력해 주세요.')
  })
  it('수입은 카드사가 없어도 된다', () => {
    expect(draftRowProblem(2026, 11, row({ day: '25', amount: '3000000', kind: 'income', paymentMethod: 'card' }))).toBeNull()
  })
})
