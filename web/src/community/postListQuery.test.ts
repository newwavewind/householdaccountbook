import { describe, expect, it } from 'vitest'
import { buildTitleBodySearchFilter, escapeIlike, quotePostgrestValue } from './postListQuery'

describe('커뮤니티 검색 필터', () => {
  it('ILIKE 특수 글자를 글자 그대로 찾는다', () => {
    expect(escapeIlike('50%_a\\b')).toBe('50\\%\\_a\\\\b')
  })

  it('쉼표·괄호·따옴표가 든 검색어도 필터 문법을 깨지 않는다', () => {
    expect(buildTitleBodySearchFilter('1,000원 (공지)')).toBe(
      'title.ilike."%1,000원 (공지)%",body.ilike."%1,000원 (공지)%"',
    )
    expect(quotePostgrestValue('a"b')).toBe('"a\\"b"')
  })

  it('퍼센트 검색은 백슬래시까지 한 번 더 감싼다', () => {
    expect(buildTitleBodySearchFilter('50%')).toBe(
      'title.ilike."%50\\\\%%",body.ilike."%50\\\\%%"',
    )
  })
})
