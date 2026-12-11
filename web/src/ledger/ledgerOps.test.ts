import { describe, expect, it } from 'vitest'
import type { Transaction } from '../types/transaction'
import { applyLedgerOp, replayLedgerOps, type LedgerOp } from './ledgerOps'

const tx = (id: string, date: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id,
  type: 'expense',
  amount,
  date,
  paymentMethod: 'cash',
  ...extra,
})

describe('replayLedgerOps — 원격을 새로 받았을 때 못 올린 변경 다시 얹기', () => {
  it('다른 기기가 넣은 줄과 이 기기에서 넣은 줄이 둘 다 남는다', () => {
    const remote = [tx('other', '2026-12-01', 5000), tx('a', '2026-12-01', 1000)]
    const ops: LedgerOp[] = [{ kind: 'add', txs: [tx('mine', '2026-12-02', 3000)] }]
    const out = replayLedgerOps(remote, ops)
    expect(out.map((t) => t.id).sort()).toEqual(['a', 'mine', 'other'])
  })

  it('이미 원격에 있는 줄은 두 번 넣지 않는다 (내가 올린 것이 되돌아온 경우)', () => {
    const remote = [tx('mine', '2026-12-02', 3000)]
    const out = replayLedgerOps(remote, [{ kind: 'add', txs: [tx('mine', '2026-12-02', 3000)] }])
    expect(out).toHaveLength(1)
  })

  it('수정·삭제도 다시 적용되고, 원격에 없는 줄의 수정은 무시한다', () => {
    const remote = [tx('a', '2026-12-01', 1000), tx('b', '2026-12-01', 2000)]
    const out = replayLedgerOps(remote, [
      { kind: 'update', id: 'a', patch: { amount: 1500, memo: '점심' } },
      { kind: 'remove', id: 'b' },
      { kind: 'update', id: 'gone', patch: { amount: 1 } },
    ])
    expect(out).toEqual([tx('a', '2026-12-01', 1500, { memo: '점심' })])
  })

  it('수정 patch 에 id 가 들어 있어도 id 는 바뀌지 않는다', () => {
    const out = applyLedgerOp([tx('a', '2026-12-01', 1)], {
      kind: 'update',
      id: 'a',
      patch: { id: 'b' } as Partial<Transaction>,
    })
    expect(out[0]!.id).toBe('a')
  })

  it('한 달 바꾸기는 그 달만 바꾸고 다른 달은 남긴다', () => {
    const remote = [tx('nov', '2026-11-30', 1), tx('dec-old', '2026-12-05', 2)]
    const out = replayLedgerOps(remote, [
      { kind: 'replaceMonth', calendarYear: 2026, monthIndex: 11, txs: [tx('dec-new', '2026-12-06', 3)] },
    ])
    expect(out.map((t) => t.id)).toEqual(['dec-new', 'nov'])
  })

  it('바뀐 것이 없으면 같은 배열을 돌려준다', () => {
    const list = [tx('a', '2026-12-01', 1)]
    expect(applyLedgerOp(list, { kind: 'remove', id: 'zzz' })).toBe(list)
    expect(applyLedgerOp(list, { kind: 'add', txs: [tx('a', '2026-12-01', 1)] })).toBe(list)
  })
})
