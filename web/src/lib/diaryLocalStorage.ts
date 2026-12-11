import { CALENDAR_MEMO_STORAGE_KEY } from '../calendar/calendarMemoStorage'
import {
  CALENDAR_STICKY_NOTES_KEY,
  CALENDAR_STICKY_VIEW_KEY,
} from '../calendar/calendarStickyNotesStorage'
import { DDAYS_STORAGE_KEY } from '../dday/ddayStorage'

const MIGRATION_FLAG_PREFIX = 'gaegyeobu-diary-cloud-migrated-'

export function diaryMigrationFlagKey(householdId: string): string {
  return `${MIGRATION_FLAG_PREFIX}${householdId}`
}

export function isDiaryMigratedForHousehold(householdId: string): boolean {
  return readDiaryLocalRaw(diaryMigrationFlagKey(householdId)) === '1'
}

export function markDiaryMigratedForHousehold(householdId: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(diaryMigrationFlagKey(householdId), '1')
  } catch {
    /* ignore */
  }
}

/** 일정·디데이·스티커 본문이 localStorage 에 남아 있는지 */
export function hasDiaryLocalPayload(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    const memo = localStorage.getItem(CALENDAR_MEMO_STORAGE_KEY)
    if (memo && memo !== '{}' && memo.trim().length > 2) return true
    const dday = localStorage.getItem(DDAYS_STORAGE_KEY)
    if (dday && !dday.includes('"events":[]') && dday.trim().length > 20) return true
    const sticky = localStorage.getItem(CALENDAR_STICKY_NOTES_KEY)
    if (sticky && sticky !== '[]' && sticky.trim().length > 2) return true
  } catch {
    return false
  }
  return false
}

/** 클라우드 마이그레이션 후 본문 키만 제거 (보기 모드 설정은 유지) */
export function clearDiaryLocalPayload(): void {
  if (typeof localStorage === 'undefined') return
  const keys = [CALENDAR_MEMO_STORAGE_KEY, DDAYS_STORAGE_KEY, CALENDAR_STICKY_NOTES_KEY]
  for (const k of keys) {
    try {
      localStorage.removeItem(k)
    } catch {
      /* ignore */
    }
  }
}

/** 다이어리 하나의 로컬 본문 키만 지움 (클라우드에 올린 뒤) */
export function clearDiaryLocalKey(key: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

export function readDiaryLocalRaw(key: string): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/**
 * 클라우드에 아직 못 올린 다이어리 내용(가구·표별).
 * 올리기 전에 창을 닫거나 인터넷이 끊겨도 다음에 열면 이어서 올립니다.
 */
const PENDING_PREFIX = 'gaegyeobu-diary-pending-v1:'

export function diaryPendingKey(table: string, householdId: string): string {
  return `${PENDING_PREFIX}${table}:${householdId}`
}

export function loadDiaryPending(table: string, householdId: string): unknown {
  const raw = readDiaryLocalRaw(diaryPendingKey(table, householdId))
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

export function saveDiaryPending(
  table: string,
  householdId: string,
  payload: unknown,
): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(diaryPendingKey(table, householdId), JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export function clearDiaryPending(table: string, householdId: string): void {
  clearDiaryLocalKey(diaryPendingKey(table, householdId))
}

/** 이 기기에 남은 「못 올린 다이어리」 키 목록 (백업 내보내기용) */
export function listDiaryPendingKeys(): string[] {
  if (typeof localStorage === 'undefined') return []
  const out: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(PENDING_PREFIX)) out.push(k)
    }
  } catch {
    return out
  }
  return out
}

export { CALENDAR_STICKY_VIEW_KEY }
