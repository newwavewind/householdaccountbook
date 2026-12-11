/** Error text for sync results: plain Korean for the screen, the real cause for logs.
 * Raw provider/runtime messages can carry tokens or signed URLs, so the cause is scrubbed first. */

const MAX_DETAIL = 200

/** Remove things that look like credentials before a message reaches logs or stored job results. */
export function scrubSecrets(text: string): string {
  return text
    .replace(/-----BEGIN[\s\S]*?(?:-----END[^-]*-----|$)/g, '[key]')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [token]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*)?/g, '[token]')
    .replace(/(https?:\/\/[^\s?#"']+)\?[^\s#"']*/g, '$1?…')
    .replace(/[A-Za-z0-9+_-]{32,}={0,2}/g, '[hidden]')
}

function nameAndMessage(error: unknown): string {
  if (error instanceof Error || (error && typeof error === 'object' && 'message' in error)) {
    const e = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown }
    const name = typeof e.name === 'string' && e.name ? e.name : 'Error'
    const code = typeof e.code === 'string' || typeof e.code === 'number' ? ` [${e.code}]` : ''
    const message = typeof e.message === 'string' ? e.message : ''
    const cause = e.cause && e.cause !== error ? nameAndMessage(e.cause) : ''
    return `${name}${code}: ${message}${cause ? ` (cause ${cause})` : ''}`
  }
  if (typeof error === 'string') return error
  return String(error)
}

/** "TypeError: Network connection lost" style, scrubbed and bounded. */
export function errorDetail(error: unknown): string {
  const text = scrubSecrets(nameAndMessage(error)).replace(/\s+/g, ' ').trim()
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text
}

export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { name?: unknown; message?: unknown; cause?: unknown }
  if (e.name === 'TimeoutError') return true
  const message = typeof e.message === 'string' ? e.message.toLowerCase() : ''
  if (/timed? ?out|timeout/.test(message)) return true
  return e.cause !== undefined && e.cause !== error ? isTimeoutError(e.cause) : false
}

/** Messages this server writes itself are Korean and already meant for the screen. */
export function isReadableKorean(error: unknown): error is Error {
  return error instanceof Error && /[가-힣]/.test(error.message)
}
