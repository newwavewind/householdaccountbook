import { useEffect, useState, type FormEvent } from 'react'
import { Button } from './ui/Button'
import { CARD_BRANDS } from '../constants/cardBrands'
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
} from '../constants/categories'
import type { PaymentMethod, Transaction } from '../types/transaction'

function todayIso() {
  const n = new Date()
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
}

export interface TransactionFormModalProps {
  open: boolean
  onClose: () => void
  onSubmit: (payload: {
    id?: string
    type: 'income' | 'expense'
    amount: number
    date: string
    category?: string
    memo?: string
    paymentMethod?: PaymentMethod
    cardBrand?: string
    memberName?: string
  }) => void
  initial?: Transaction | null
  defaultDate?: string
  members?: string[]
}

/**
 * 거래 추가·수정 창. 처음 값은 열릴 때의 `initial`·`defaultDate` 로 정해지므로,
 * 부모가 열 때마다 `key` 를 바꿔 새로 그리게 한다.
 * (예전엔 effect 에서 값을 넣어, 열리는 순간 직전 거래 값이 잠깐 보였다)
 */
export function TransactionFormModal({
  open,
  onClose,
  onSubmit,
  initial,
  defaultDate,
  members = [],
}: TransactionFormModalProps) {
  const [type, setType] = useState<'income' | 'expense'>(
    () => initial?.type ?? 'expense',
  )
  const [amount, setAmount] = useState(() =>
    initial ? String(Math.round(initial.amount)) : '',
  )
  const [date, setDate] = useState(
    () => initial?.date ?? defaultDate ?? todayIso(),
  )
  const [category, setCategory] = useState(() => initial?.category ?? '')
  const [memo, setMemo] = useState(() => initial?.memo ?? '')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    () => initial?.paymentMethod ?? 'cash',
  )
  const [cardBrand, setCardBrand] = useState(() => initial?.cardBrand ?? '')
  const [memberName, setMemberName] = useState(() => initial?.memberName ?? '')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const cats: readonly string[] =
    type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES

  /** 수입↔지출을 바꾸면 그쪽 목록에 없는 분류는 비움 (예전엔 「급여」가 지출로 저장됐다) */
  function changeType(next: 'income' | 'expense') {
    setType(next)
    const nextCats: readonly string[] =
      next === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES
    if (category && !nextCats.includes(category)) setCategory('')
    setFormError(null)
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const n = Number(amount.replace(/,/g, '').replace(/\s/g, ''))
    if (!Number.isFinite(n) || n <= 0) {
      setFormError('금액을 1원 이상 입력해 주세요.')
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setFormError('날짜를 골라 주세요.')
      return
    }

    if (type === 'expense' && paymentMethod === 'card' && !cardBrand) {
      setFormError('카드사를 골라 주세요.')
      return
    }

    onSubmit({
      id: initial?.id,
      type,
      amount: Math.round(n),
      date,
      category: category || undefined,
      memo: memo.trim() || undefined,
      memberName: memberName.trim() || undefined,
      ...(type === 'expense'
        ? {
            paymentMethod,
            cardBrand:
              paymentMethod === 'card' && cardBrand ? cardBrand : undefined,
          }
        : {}),
    })
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4 pb-[max(1rem,env(safe-area-inset-bottom,0px))]"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal
        aria-labelledby="tx-form-title"
        className="max-h-[min(90dvh,calc(100dvh-2rem))] w-full max-w-md overflow-y-auto rounded-[var(--radius-card)] bg-surface-raised p-6 shadow-[var(--shadow-frap-stack)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="tx-form-title"
          className="!m-0 !text-lg font-semibold text-starbucks-green"
        >
          {initial ? '거래 수정' : '거래 추가'}
        </h2>

        <form className="mt-4 flex flex-col gap-4" onSubmit={handleSubmit}>
          <fieldset className="flex gap-2 border-0 p-0">
            <legend className="sr-only">유형</legend>
            <Button
              type="button"
              aria-pressed={type === 'income'}
              variant={type === 'income' ? 'primary' : 'outlined'}
              className="flex-1"
              onClick={() => changeType('income')}
            >
              수입
            </Button>
            <Button
              type="button"
              aria-pressed={type === 'expense'}
              variant={type === 'expense' ? 'primary' : 'outlined'}
              className="flex-1"
              onClick={() => changeType('expense')}
            >
              지출
            </Button>
          </fieldset>

          <label className="flex flex-col gap-1 text-sm font-medium text-text-primary">
            금액 (원)
            <input
              required
              inputMode="numeric"
              className="rounded-lg border border-input-border px-3 py-2.5 text-base outline-none focus:border-green-accent"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value.replace(/[^\d]/g, ''))
                setFormError(null)
              }}
              placeholder="0"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm font-medium text-text-primary">
            날짜
            <input
              required
              type="date"
              className="rounded-lg border border-input-border px-3 py-2.5 text-base outline-none focus:border-green-accent"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm font-medium text-text-primary">
            분류
            <select
              className="rounded-lg border border-input-border bg-surface-raised px-3 py-2.5 text-base outline-none focus:border-green-accent"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">선택</option>
              {cats.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          {type === 'expense' ? (
            <>
              <fieldset className="flex flex-col gap-2 border-0 p-0">
                <legend className="text-sm font-medium text-text-primary">
                  지불 수단
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Button
                    type="button"
                    variant={paymentMethod === 'cash' ? 'primary' : 'outlined'}
                    className="flex-1"
                    onClick={() => {
                      setPaymentMethod('cash')
                      setCardBrand('')
                    }}
                  >
                    현금
                  </Button>
                  <Button
                    type="button"
                    variant={paymentMethod === 'ieum' ? 'primary' : 'outlined'}
                    className="flex-1"
                    onClick={() => {
                      setPaymentMethod('ieum')
                      setCardBrand('')
                    }}
                  >
                    이음카드
                  </Button>
                  <Button
                    type="button"
                    variant={paymentMethod === 'card' ? 'primary' : 'outlined'}
                    className="flex-1"
                    onClick={() => setPaymentMethod('card')}
                  >
                    카드
                  </Button>
                </div>
              </fieldset>

              {paymentMethod === 'card' ? (
                <label className="flex flex-col gap-1 text-sm font-medium text-text-primary">
                  카드사
                  <select
                    required
                    className="rounded-lg border border-input-border bg-surface-raised px-3 py-2.5 text-base outline-none focus:border-green-accent"
                    value={cardBrand}
                    onChange={(e) => {
                      setCardBrand(e.target.value)
                      setFormError(null)
                    }}
                  >
                    <option value="">카드사 선택</option>
                    {CARD_BRANDS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}

          {members.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium text-text-primary">구성원 (선택)</span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  aria-pressed={memberName === ''}
                  onClick={() => setMemberName('')}
                  className={`rounded-full border px-3 py-1 text-sm transition-colors ${memberName === '' ? 'border-starbucks-green bg-starbucks-green text-white' : 'border-border-pill text-text-soft hover:bg-neutral-cool'}`}
                >
                  안 정함
                </button>
                {members.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={memberName === m}
                    onClick={() => setMemberName(m === memberName ? '' : m)}
                    className={`rounded-full border px-3 py-1 text-sm transition-colors ${memberName === m ? 'border-starbucks-green bg-starbucks-green text-white' : 'border-border-pill text-text-soft hover:bg-neutral-cool'}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="flex flex-col gap-1 text-sm font-medium text-text-primary">
            메모 (선택)
            <textarea
              rows={2}
              className="resize-none rounded-lg border border-input-border px-3 py-2 text-base outline-none focus:border-green-accent"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
            />
          </label>

          {formError ? (
            <p className="text-sm font-medium text-danger" role="alert">
              {formError}
            </p>
          ) : null}

          <div className="flex gap-2 pt-2">
            <Button
              type="button"
              variant="outlined"
              className="flex-1"
              onClick={onClose}
            >
              취소
            </Button>
            <Button type="submit" variant="primary" className="flex-1">
              저장
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
