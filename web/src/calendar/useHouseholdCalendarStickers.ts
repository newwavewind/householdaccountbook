import { useMemo } from 'react'
import {
  CALENDAR_STICKY_NOTES_KEY,
  loadStickyNotes,
  parseStickyNotesPayload,
  saveStickyNotes,
  type CalendarStickyNote,
} from './calendarStickyNotesStorage'
import { listAdapter } from './diarySyncMerge'
import type { DiarySyncConfig } from './diarySyncController'
import { useHouseholdJsonPayloadSync } from '../hooks/useHouseholdJsonPayloadSync'

export type StickerCloudStatus = 'off' | 'loading' | 'ready' | 'error'

export function parseStickerRemotePayload(raw: unknown): CalendarStickyNote[] {
  if (raw == null) return []
  if (Array.isArray(raw)) return parseStickyNotesPayload(raw)
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>
    if (Array.isArray(o.notes)) return parseStickyNotesPayload(o.notes)
  }
  return parseStickyNotesPayload(raw)
}

export const stickerSyncConfig: DiarySyncConfig<CalendarStickyNote[], CalendarStickyNote> = {
  table: 'household_calendar_stickers',
  channelPrefix: 'calendar-stickers',
  storageKey: CALENDAR_STICKY_NOTES_KEY,
  loadLocal: loadStickyNotes,
  saveLocal: saveStickyNotes,
  parseRemotePayload: parseStickerRemotePayload,
  toRemotePayload: (notes: CalendarStickyNote[]) => notes,
  adapter: listAdapter<CalendarStickyNote>(
    (item) => parseStickyNotesPayload([item])[0] ?? item,
  ),
  empty: () => [],
}

export function useHouseholdCalendarStickers() {
  const sync = useHouseholdJsonPayloadSync(stickerSyncConfig)

  return useMemo(
    () => ({
      notes: sync.value,
      patchNotes: sync.patch,
      setNotes: sync.setValue,
      cloudStatus: sync.cloudStatus as StickerCloudStatus,
      cloudMessage: sync.cloudMessage,
      cloudEnabled: sync.cloudEnabled,
    }),
    [sync],
  )
}
