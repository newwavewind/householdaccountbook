import { describe, expect, it } from 'vitest'
import { mergeMemberNamesWithTransactions, sanitizeMemberNames } from './memberNames'

describe('sanitizeMemberNames', () => {
  it('문자열·객체가 섞여도 이름만 순서대로, 중복 없이 남긴다', () => {
    expect(sanitizeMemberNames([' 엄마 ', { name: '아빠' }, { memberName: '엄마' }, 3, null, ''])).toEqual(['엄마', '아빠'])
  })
  it('배열이 아니면 빈 목록', () => {
    expect(sanitizeMemberNames('엄마')).toEqual([])
  })
})

describe('mergeMemberNamesWithTransactions', () => {
  it('저장된 순서를 지키고 거래에만 있는 이름을 뒤에 붙인다', () => {
    expect(
      mergeMemberNamesWithTransactions(['아빠'], [
        { id: '1', type: 'expense', amount: 1, date: '2026-12-01', memberName: '엄마' },
        { id: '2', type: 'expense', amount: 1, date: '2026-12-01', memberName: '아빠' },
      ]),
    ).toEqual(['아빠', '엄마'])
  })
})
