import { describe, expect, it } from 'vitest'
import { sanitizeReturnPath } from './appUrls'

describe('sanitizeReturnPath', () => {
  it('앱 안 경로만 받는다', () => {
    expect(sanitizeReturnPath('/calendar')).toBe('/calendar')
    expect(sanitizeReturnPath('/community?tab=notice&page=2')).toBe('/community?tab=notice&page=2')
  })

  it('다른 사이트·로그인 화면·이상한 값은 거절', () => {
    expect(sanitizeReturnPath('//evil.example')).toBeNull()
    expect(sanitizeReturnPath('/\\evil.example')).toBeNull()
    expect(sanitizeReturnPath('https://evil.example/')).toBeNull()
    expect(sanitizeReturnPath('/auth/setup')).toBeNull()
    expect(sanitizeReturnPath('/auth/callback?code=1')).toBeNull()
    expect(sanitizeReturnPath('/a\nb')).toBeNull()
    expect(sanitizeReturnPath('')).toBeNull()
    expect(sanitizeReturnPath(42)).toBeNull()
    expect(sanitizeReturnPath(`/${'a'.repeat(600)}`)).toBeNull()
  })

  it('/authors 같은 경로는 로그인 화면이 아니다', () => {
    expect(sanitizeReturnPath('/authors')).toBe('/authors')
  })
})
