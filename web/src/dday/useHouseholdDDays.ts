import { useMemo } from 'react'
import {
  DDAYS_STORAGE_KEY,
  loadDdays,
  parseDdaysPayload,
  saveDdays,
} from './ddayStorage'
import type { DdayEvent } from './ddayTypes'
import { listAdapter } from '../calendar/diarySyncMerge'
import type { DiarySyncConfig } from '../calendar/diarySyncController'
import { useHouseholdJsonPayloadSync } from '../hooks/useHouseholdJsonPayloadSync'

export type DdayCloudStatus = 'off' | 'loading' | 'ready' | 'error'

export const ddaySyncConfig: DiarySyncConfig<DdayEvent[], DdayEvent> = {
  table: 'household_ddays',
  channelPrefix: 'household-ddays',
  storageKey: DDAYS_STORAGE_KEY,
  loadLocal: loadDdays,
  saveLocal: saveDdays,
  parseRemotePayload: (raw: unknown) => parseDdaysPayload(raw),
  toRemotePayload: (events: DdayEvent[]) => ({ events }),
  adapter: listAdapter<DdayEvent>(
    (item) => parseDdaysPayload({ events: [item] })[0] ?? item,
  ),
  empty: () => [],
}

export function useHouseholdDDays() {
  const sync = useHouseholdJsonPayloadSync(ddaySyncConfig)

  return useMemo(
    () => ({
      events: sync.value,
      patchEvents: sync.patch,
      cloudStatus: sync.cloudStatus as DdayCloudStatus,
      cloudMessage: sync.cloudMessage,
      cloudEnabled: sync.cloudEnabled,
    }),
    [sync],
  )
}
