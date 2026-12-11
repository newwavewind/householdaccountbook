import assert from 'node:assert/strict'
import { test } from 'node:test'
import { errorDetail, isReadableKorean, isTimeoutError, scrubSecrets } from './errorText.js'

test('error detail keeps the real name and message but never tokens, keys or signed query strings', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlLWZpeHR1cmU'
  const detail = errorDetail(new TypeError(`fetch failed for https://storage.example.invalid/o/report.zip?X-Goog-Signature=abc&alt=media with Bearer ${jwt} and ${'a1'.repeat(24)}`))
  assert.match(detail, /^TypeError: fetch failed for https:\/\/storage\.example\.invalid\/o\/report\.zip\?…/)
  assert.doesNotMatch(detail, /eyJ|X-Goog-Signature|a1a1a1a1a1a1a1a1/)
  assert.equal(scrubSecrets('-----BEGIN PRIVATE KEY-----\nMIIfixture\n-----END PRIVATE KEY-----'), '[key]')
  // Paths and ordinary words stay readable.
  assert.equal(scrubSecrets('/androidpublisher/v3/applications/com.example.app/edits'), '/androidpublisher/v3/applications/com.example.app/edits')
  assert.ok(errorDetail(new Error('x'.repeat(500))).length <= 200)
})

test('causes are followed for both the detail and the timeout check', () => {
  const wrapped = new Error('request failed', { cause: new DOMException('The operation was aborted due to timeout', 'TimeoutError') })
  assert.equal(isTimeoutError(wrapped), true)
  assert.match(errorDetail(wrapped), /cause TimeoutError/)
  assert.equal(isTimeoutError(new TypeError('Network connection lost')), false)
  assert.equal(isTimeoutError(null), false)
})

test('only messages already written in Korean pass straight to the screen', () => {
  assert.equal(isReadableKorean(new Error('Apple API 키 설정이 없습니다.')), true)
  assert.equal(isReadableKorean(new Error('Unexpected token < in JSON')), false)
  assert.equal(isReadableKorean('문자열'), false)
})
