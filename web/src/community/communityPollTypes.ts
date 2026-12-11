export type PollOption = {
  id: string
  label: string
}

/** 결과 공개 시점 */
export type PollResultsVisibility = 'always' | 'after_vote' | 'after_end'

export type CommunityPollSettings = {
  /** ISO datetime, null = 기한 없음 */
  endsAt: string | null
  /** 참여자 목록 숨김 (익명 투표) */
  hideVoters: boolean
  /** 항목별 누가 투표했는지 공개 (비밀투표면 false) */
  showVoterChoices: boolean
  resultsVisibility: PollResultsVisibility
  /** 투표 후 선택 변경 허용 */
  allowRevote: boolean
  /** 복수 선택 허용 */
  allowMultiple: boolean
  /** 복수 선택 시 최대 개수 (1 이상) */
  maxSelections: number
}

export type CommunityPollData = {
  pollId: string
  question: string
  options: PollOption[]
  settings: CommunityPollSettings
}

export const DEFAULT_POLL_SETTINGS: CommunityPollSettings = {
  endsAt: null,
  hideVoters: false,
  showVoterChoices: false,
  resultsVisibility: 'always',
  allowRevote: true,
  allowMultiple: false,
  maxSelections: 1,
}

export function createPollOption(label: string): PollOption {
  return { id: crypto.randomUUID(), label: label.trim() }
}

function normalizeSettings(raw: Partial<CommunityPollSettings> | undefined): CommunityPollSettings {
  const s = { ...DEFAULT_POLL_SETTINGS, ...raw }
  const max = Math.max(1, Math.min(10, Number(s.maxSelections) || 1))
  return {
    endsAt: s.endsAt && String(s.endsAt).trim() ? String(s.endsAt) : null,
    hideVoters: Boolean(s.hideVoters),
    showVoterChoices: Boolean(s.showVoterChoices),
    resultsVisibility:
      s.resultsVisibility === 'after_vote' ||
      s.resultsVisibility === 'after_end' ||
      s.resultsVisibility === 'always'
        ? s.resultsVisibility
        : 'always',
    allowRevote: s.allowRevote !== false,
    allowMultiple: Boolean(s.allowMultiple),
    maxSelections: s.allowMultiple ? max : 1,
  }
}

/**
 * 글 본문의 data-poll(JSON)을 읽는다. 본문은 누구나 쓸 수 있으므로 모양을 모두 확인한다.
 * (12-11: 항목 이름이 글자가 아니면 글 화면이 「화면을 불러오지 못했습니다」로 멈췄다.)
 */
export function parsePollData(raw: string | null | undefined): CommunityPollData | null {
  if (!raw) return null
  try {
    const p = JSON.parse(raw) as Record<string, unknown> | null
    if (!p || typeof p !== 'object') return null
    const pollId = typeof p.pollId === 'string' ? p.pollId.trim() : ''
    const question = typeof p.question === 'string' ? p.question.trim() : ''
    if (!pollId || !question || !Array.isArray(p.options)) return null
    const seen = new Set<string>()
    const options: PollOption[] = []
    for (const o of p.options as unknown[]) {
      if (!o || typeof o !== 'object') continue
      const { id, label } = o as { id?: unknown; label?: unknown }
      if (typeof id !== 'string' || !id || seen.has(id)) continue
      if (typeof label !== 'string' || !label.trim()) continue
      seen.add(id)
      options.push({ id, label: label.trim() })
    }
    if (options.length < 2) return null
    const settings =
      p.settings && typeof p.settings === 'object'
        ? (p.settings as Partial<CommunityPollSettings>)
        : undefined
    return {
      pollId,
      question,
      options,
      settings: normalizeSettings(settings),
    }
  } catch {
    return null
  }
}

export function serializePollData(data: CommunityPollData): string {
  return JSON.stringify({
    ...data,
    settings: normalizeSettings(data.settings),
  })
}

/** 마감 시각 프리셋 (시간) */
export const POLL_DURATION_PRESETS = [
  { label: '1\uC2DC\uAC04', hours: 1 },
  { label: '6\uC2DC\uAC04', hours: 6 },
  { label: '1\uC77C', hours: 24 },
  { label: '3\uC77C', hours: 72 },
  { label: '7\uC77C', hours: 168 },
] as const

export function endsAtFromHours(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
}
