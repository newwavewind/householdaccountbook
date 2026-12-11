import { describe, expect, it } from 'vitest'
import type { Transaction } from '../types/transaction'
import { transactionFingerprintNormalized } from './compareMonthDraftLedger'
import { draftsToTransactions } from './buildFromDrafts'
import { transactionToBulkDraftRow } from './ledgerToDraftProjection'

const base: Transaction = { id: 'x', type: 'expense', amount: 1000, date: '2026-12-01', paymentMethod: 'cash' }

describe('transactionFingerprintNormalized', () => {
  it('구성원이 다르면 다른 거래로 본다', () => {
    expect(transactionFingerprintNormalized({ ...base, memberName: '엄마' })).not.toBe(
      transactionFingerprintNormalized({ ...base, memberName: '아빠' }),
    )
  })

  it('장부 거래를 표로 옮겼다 되돌려도 같은 지문 (공백 메모·결제 수단 없는 옛 지출·카드사 없는 카드)', () => {
    const ledger: Transaction[] = [
      { ...base, id: '1', memo: ' 점심 ', category: '식비 ' },
      { ...base, id: '2', paymentMethod: undefined },
      { ...base, id: '3', paymentMethod: 'card', cardBrand: undefined, memberName: '엄마' },
      { id: '4', type: 'income', amount: 500000, date: '2026-12-25' },
    ]
    const rows = ledger.map(transactionToBulkDraftRow)
    const back = draftsToTransactions(2026, 11, rows).ok
    expect(back.map(transactionFingerprintNormalized).sort()).toEqual(
      ledger.map(transactionFingerprintNormalized).sort(),
    )
  })
})
