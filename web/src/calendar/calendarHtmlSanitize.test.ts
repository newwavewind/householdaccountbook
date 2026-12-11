import { describe, expect, it } from 'vitest'
import { extractFirstImageSrc, filterClassList, filterInlineStyle } from './calendarHtmlSanitize'

describe('달력 HTML 스타일 거르기', () => {
  it('글꼴·색은 남기고 화면을 덮는 속성은 뺌', () => {
    expect(
      filterInlineStyle(
        'color: red; position: fixed; inset: 0; z-index: 9999; font-family: "Nanum Pen Script", cursive',
        false,
      ),
    ).toBe('color: red; font-family: "Nanum Pen Script", cursive')
  })
  it('url()·expression 은 뺌', () => {
    expect(filterInlineStyle('background-color: url(https://x.test/a.png)', false)).toBe('')
    expect(filterInlineStyle('color: expression(alert(1))', false)).toBe('')
  })
  it('그림에만 크기 허용', () => {
    expect(filterInlineStyle('max-width: 100%; border-radius: 8px', true)).toBe(
      'max-width: 100%; border-radius: 8px',
    )
    expect(filterInlineStyle('width: 3000px', false)).toBe('')
  })
  it('편집기가 붙이는 class 만 남김', () => {
    expect(filterClassList('list-disc pl-5 fixed inset-0 z-[999]')).toBe('list-disc pl-5')
  })
  it('그림 주소는 http(s)·data:image 만', () => {
    expect(extractFirstImageSrc('<img src="javascript:alert(1)">')).toBeNull()
    expect(extractFirstImageSrc('<img src="https://a.test/x.png">')).toBe('https://a.test/x.png')
  })
})
