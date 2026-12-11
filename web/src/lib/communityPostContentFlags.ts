export type PostContentFlags = {
  hasImage: boolean
  hasVideo: boolean
  hasYoutube: boolean
  hasPoll: boolean
}

const NONE: PostContentFlags = { hasImage: false, hasVideo: false, hasYoutube: false, hasPoll: false }

/**
 * 목록 제목 옆 아이콘용 — 본문 HTML/임베드 여부.
 *
 * 12-11: 예전에는 정화하지 않은 본문을 `div.innerHTML` 에 넣었다. 화면에 붙이지 않아도
 * `<img src=x onerror=…>` 가 목록을 연 모든 사람의 브라우저에서 실행되는 XSS 였다.
 * 지금은 태그 이름만 글자로 찾는다(HTML 을 해석하지 않음).
 */
export function detectPostContentFlags(body: string): PostContentFlags {
  const raw = (body ?? '').trim()
  if (!raw || !raw.includes('<')) return NONE
  return {
    hasImage: /<img[\s>/]/i.test(raw),
    hasVideo: /<video[\s>/]/i.test(raw),
    hasYoutube:
      /data-community-youtube/i.test(raw) ||
      /youtube-nocookie\.com\/embed/i.test(raw) ||
      /youtube\.com\/embed/i.test(raw),
    hasPoll: /data-community-poll/i.test(raw),
  }
}
