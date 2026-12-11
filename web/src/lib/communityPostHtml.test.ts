import { describe, expect, it } from 'vitest'
import {
  filterCommunityClass,
  filterCommunityStyle,
  isYoutubeVideoId,
} from './communityPostHtml'
import { detectPostContentFlags } from './communityPostContentFlags'

describe('filterCommunityStyle', () => {
  it('편집기가 만드는 글자색·크기·글꼴은 남긴다', () => {
    expect(filterCommunityStyle('color: #ff0000; font-size: 18px')).toBe(
      'color: #ff0000; font-size: 18px',
    )
    expect(
      filterCommunityStyle('font-family: Georgia, "Apple SD Gothic Neo", serif; font-size: 14px'),
    ).toBe('font-family: Georgia, "Apple SD Gothic Neo", serif; font-size: 14px')
    expect(filterCommunityStyle('max-width:100%;border-radius:8px;')).toBe(
      'max-width: 100%; border-radius: 8px',
    )
  })

  it('화면을 덮는 위치 지정·배경 그림은 지운다', () => {
    expect(
      filterCommunityStyle('position:fixed; inset:0; z-index:9999; background:url(https://x/y.png)'),
    ).toBe('')
    expect(filterCommunityStyle('color: red; position: absolute; top: 0')).toBe('color: red')
    expect(filterCommunityStyle('background-color: url(javascript:alert(1))')).toBe('')
    expect(filterCommunityStyle('color: expression(alert(1))')).toBe('')
  })

  it('빈 값·이상한 값은 빈 문자열', () => {
    expect(filterCommunityStyle(null)).toBe('')
    expect(filterCommunityStyle(';;;')).toBe('')
    expect(filterCommunityStyle('color')).toBe('')
  })
})

describe('filterCommunityClass', () => {
  it('편집기·코드 블록 class 만 남긴다', () => {
    expect(filterCommunityClass('community-poll-embed')).toBe('community-poll-embed')
    expect(filterCommunityClass('language-bash')).toBe('language-bash')
    expect(filterCommunityClass('fixed inset-0 z-50 community-guide')).toBe('community-guide')
    expect(filterCommunityClass('fixed inset-0')).toBe('')
  })
})

describe('isYoutubeVideoId', () => {
  it('11자 ID 만 받는다', () => {
    expect(isYoutubeVideoId('dQw4w9WgXcQ')).toBe(true)
    expect(isYoutubeVideoId('dQw4w9WgXcQ/../../x')).toBe(false)
    expect(isYoutubeVideoId('')).toBe(false)
    expect(isYoutubeVideoId(null)).toBe(false)
  })
})

describe('detectPostContentFlags', () => {
  it('HTML 을 해석하지 않고 태그 이름으로만 찾는다', () => {
    expect(detectPostContentFlags('<p>a</p><img src="x" onerror="alert(1)">')).toEqual({
      hasImage: true,
      hasVideo: false,
      hasYoutube: false,
      hasPoll: false,
    })
    expect(
      detectPostContentFlags('<div data-community-poll="" data-poll="{}"></div><video src="a">'),
    ).toEqual({ hasImage: false, hasVideo: true, hasYoutube: false, hasPoll: true })
    expect(detectPostContentFlags('그냥 글 <3')).toEqual({
      hasImage: false,
      hasVideo: false,
      hasYoutube: false,
      hasPoll: false,
    })
  })
})
