import { useMemo } from 'react'
import {
  CALENDAR_MEMO_STORAGE_KEY,
  loadCalendarMemos,
  parseMemoMapPayload,
  saveCalendarMemos,
  type CalendarDayMemo,
} from './calendarMemoStorage'
import { recordAdapter } from './diarySyncMerge'
import type { DiarySyncConfig } from './diarySyncController'
import { useHouseholdJsonPayloadSync } from '../hooks/useHouseholdJsonPayloadSync'

export type CalendarCloudStatus = 'off' | 'loading' | 'ready' | 'error'

type MemoMap = Record<string, CalendarDayMemo>

export const memoSyncConfig: DiarySyncConfig<MemoMap, CalendarDayMemo> = {
  table: 'household_calendar_memos',
  channelPrefix: 'calendar-memos',
  storageKey: CALENDAR_MEMO_STORAGE_KEY,
  loadLocal: loadCalendarMemos,
  saveLocal: saveCalendarMemos,
  parseRemotePayload: (raw: unknown) => parseMemoMapPayload(raw),
  toRemotePayload: (v: MemoMap) => v,
  adapter: recordAdapter<CalendarDayMemo>(
    (item, key) => parseMemoMapPayload({ [key]: item })[key] ?? item,
  ),
  empty: () => ({}),
}

export function useHouseholdCalendarMemos() {
  const sync = useHouseholdJsonPayloadSync(memoSyncConfig)

  return useMemo(
    () => ({
      memos: sync.value,
      patchMemos: sync.patch,
      cloudStatus: sync.cloudStatus as CalendarCloudStatus,
      cloudMessage: sync.cloudMessage,
      cloudEnabled: sync.cloudEnabled,
    }),
    [sync],
  )
}
