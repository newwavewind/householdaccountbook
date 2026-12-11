import { describe, expect, it } from 'vitest'
import { isEditingSomething, isStaleBundleError, shouldAttemptRecovery } from './staleBundle'

describe('isStaleBundleError', () => {
  it('브라우저별 옛 조각 오류 문구를 알아본다', () => {
    expect(
      isStaleBundleError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js')),
    ).toBe(true)
    expect(isStaleBundleError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isStaleBundleError('error loading dynamically imported module')).toBe(true)
    expect(isStaleBundleError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isStaleBundleError(null)).toBe(false)
  })
})

describe('shouldAttemptRecovery', () => {
  it('처음이거나 1분이 지났으면 다시 복구한다(하루 두 번 배포해도 복구)', () => {
    expect(shouldAttemptRecovery(null, 1000)).toBe(true)
    expect(shouldAttemptRecovery(0, 60_000)).toBe(true)
    expect(shouldAttemptRecovery(10_000, 30_000)).toBe(false)
    expect(shouldAttemptRecovery(Number.NaN, 30_000)).toBe(true)
  })
})

describe('isEditingSomething', () => {
  const docWith = (el: Partial<HTMLElement> & { tagName: string; type?: string }) => {
    const body = { tagName: 'BODY' }
    return { body, activeElement: el } as unknown as Document
  }

  it('글 입력 칸을 쓰는 중이면 새로고침을 미룬다', () => {
    expect(isEditingSomething(docWith({ tagName: 'TEXTAREA' }))).toBe(true)
    expect(isEditingSomething(docWith({ tagName: 'INPUT', type: 'text' } as never))).toBe(true)
    expect(isEditingSomething(docWith({ tagName: 'DIV', isContentEditable: true }))).toBe(true)
  })

  it('버튼·체크 상자·아무것도 안 고른 상태는 바로 새로고침해도 된다', () => {
    expect(isEditingSomething(docWith({ tagName: 'BUTTON' }))).toBe(false)
    expect(isEditingSomething(docWith({ tagName: 'INPUT', type: 'checkbox' } as never))).toBe(false)
    expect(isEditingSomething(undefined)).toBe(false)
    const d = { body: {}, activeElement: null } as unknown as Document
    expect(isEditingSomething(d)).toBe(false)
  })
})
