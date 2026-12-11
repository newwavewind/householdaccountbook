import type { Transaction } from '../types/transaction'

/**
 * 장부를 바꾼 동작 한 건. 클라우드에 아직 올라가지 않은 변경을 기억해 두었다가,
 * 원격 장부를 새로 받았을 때(첫 불러오기·다른 기기의 변경·연결 오류 뒤 다시 불러오기)
 * 그 위에 다시 적용해 이 기기에서 한 입력이 사라지지 않게 합니다.
 */
export type LedgerOp =
  | { kind: 'add'; txs: Transaction[] }
  | { kind: 'update'; id: string; patch: Partial<Transaction> }
  | { kind: 'remove'; id: string }
  | {
      kind: 'replaceMonth'
      calendarYear: number
      monthIndex: number
      txs: Transaction[]
    }
  | { kind: 'replaceAll'; txs: Transaction[] }

export function txInCalendarMonth(
  tx: Transaction,
  calendarYear: number,
  monthIndex: number,
): boolean {
  const parts = tx.date.split('-').map(Number)
  return parts[0] === calendarYear && parts[1] === monthIndex + 1
}

export function applyLedgerOp(
  list: Transaction[],
  op: LedgerOp,
): Transaction[] {
  switch (op.kind) {
    case 'add': {
      const have = new Set(list.map((t) => t.id))
      const additions = op.txs.filter((t) => !have.has(t.id))
      if (additions.length === 0) return list
      return [...additions, ...list]
    }
    case 'update': {
      let hit = false
      const next = list.map((t) => {
        if (t.id !== op.id) return t
        hit = true
        return { ...t, ...op.patch, id: t.id }
      })
      return hit ? next : list
    }
    case 'remove': {
      const next = list.filter((t) => t.id !== op.id)
      return next.length === list.length ? list : next
    }
    case 'replaceMonth':
      return [
        ...op.txs,
        ...list.filter(
          (t) => !txInCalendarMonth(t, op.calendarYear, op.monthIndex),
        ),
      ]
    case 'replaceAll':
      return op.txs
  }
}

export function replayLedgerOps(
  base: Transaction[],
  ops: readonly LedgerOp[],
): Transaction[] {
  let out = base
  for (const op of ops) out = applyLedgerOp(out, op)
  return out
}
