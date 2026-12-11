import type { Transaction } from '../types/transaction'
import type { BulkDraftRow } from './draftRow'
import { daysInMonth } from './monthUtils'

/**
 * 표의 줄 → 장부 거래.
 * - 일·금액이 비었거나 잘못된 줄은 건너뜀(skippedDay 는 날짜가 그 달에 없는 줄 수).
 * - 카드인데 카드사를 안 고른 줄은 「카드(미입력)」으로 그대로 둔다.
 *   예전엔 이런 줄을 건너뛰어, 장부에 있던 카드사 없는 카드 지출이
 *   PC입력에서 아무 줄이나 확인·저장하면 그 달 장부에서 조용히 지워졌다.
 *   새로 적는 줄은 확인 전에 draftRowProblem 으로 카드사를 고르게 한다.
 */
export function draftsToTransactions(
  year: number,
  monthIndex: number,
  rows: BulkDraftRow[],
): { ok: Omit<Transaction, 'id'>[]; cardMissing: number; skippedDay: number } {
  const maxDay = daysInMonth(year, monthIndex)
  const ok: Omit<Transaction, 'id'>[] = []
  let cardMissing = 0
  let skippedDay = 0

  for (const r of rows) {
    if (!String(r.day).trim()) continue
    const d = Number(r.day)
    if (!Number.isInteger(d) || d < 1 || d > maxDay) {
      skippedDay++
      continue
    }
    const amt = Number(
      String(r.amount).replace(/,/g, '').replace(/\s/g, ''),
    )
    if (!Number.isFinite(amt) || amt <= 0) continue

    const mm = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`

    const tx: Omit<Transaction, 'id'> = {
      type: r.kind,
      amount: amt,
      date: mm,
      memo: r.memo.trim() ? r.memo.trim() : undefined,
      category: r.category.trim() ? r.category.trim() : undefined,
      memberName: r.memberName.trim() ? r.memberName.trim() : undefined,
    }
    if (r.kind === 'expense') {
      tx.paymentMethod = r.paymentMethod
      if (r.paymentMethod === 'card') {
        const brand = r.cardBrand.trim()
        if (brand) tx.cardBrand = brand
        else cardMissing++
      }
    }
    ok.push(tx)
  }

  return { ok, cardMissing, skippedDay }
}

/**
 * 「확인」·「저장」 전에 줄 하나를 검사. 문제가 없으면 null.
 * (예전엔 검사 없이 확인돼, 카드사를 안 고르거나 없는 날짜(2월 30일)를 적은 줄이
 *  장부에 들어가지 못하고 표에서 말없이 사라졌다)
 */
export function draftRowProblem(
  year: number,
  monthIndex: number,
  r: BulkDraftRow,
): string | null {
  const dayRaw = String(r.day).trim()
  const amountDigits = String(r.amount).replace(/\D/g, '')
  if (!dayRaw) return '일을 입력해 주세요.'
  const d = Number(dayRaw)
  const maxDay = daysInMonth(year, monthIndex)
  if (!Number.isInteger(d) || d < 1 || d > maxDay) {
    return `${monthIndex + 1}월은 1일부터 ${maxDay}일까지 있어요.`
  }
  if (!amountDigits || Number(amountDigits) <= 0) return '금액을 입력해 주세요.'
  if (r.kind === 'expense' && r.paymentMethod === 'card' && !r.cardBrand.trim()) {
    return '카드사를 골라 주세요.'
  }
  return null
}
