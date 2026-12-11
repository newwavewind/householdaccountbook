import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { useLedger } from './useLedger'
import { getSupabase, isCloudSyncEnabled } from '../lib/supabaseClient'
import { ledgerBackendMode } from '../lib/ledgerBackend'
import {
  DiarySyncController,
  type DiarySyncBackend,
  type DiarySyncConfig,
  type HouseholdCloudStatus,
  type HouseholdJsonTable,
} from '../calendar/diarySyncController'

export type { HouseholdCloudStatus, HouseholdJsonTable }

function channelSuffix(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID().slice(0, 8)
  }
  return Math.random().toString(36).slice(2, 10)
}

/** Supabase 표 하나(id = 가구 id, payload jsonb, updated_at) */
export function supabaseDiaryBackend(
  sb: SupabaseClient,
  channelPrefix: string,
): DiarySyncBackend {
  return {
    async fetchRow(table, id) {
      const { data, error } = await sb
        .from(table)
        .select('payload, updated_at')
        .eq('id', id)
        .maybeSingle()
      if (error) return { row: null, error: error.message }
      if (!data) return { row: null, error: null }
      const d = data as { payload: unknown; updated_at: string | null }
      return { row: { payload: d.payload, updated_at: d.updated_at ?? null }, error: null }
    },
    async updateIfUnchanged(table, id, payload, prevUpdatedAt, nextUpdatedAt) {
      const base = sb
        .from(table)
        .update({ payload, updated_at: nextUpdatedAt })
        .eq('id', id)
      const q =
        prevUpdatedAt == null
          ? base.is('updated_at', null)
          : base.eq('updated_at', prevUpdatedAt)
      const { data, error } = await q.select('id')
      if (error) return { ok: false, error: error.message }
      return { ok: Array.isArray(data) && data.length > 0, error: null }
    },
    async insertRow(table, id, payload, updatedAt) {
      const { error } = await sb
        .from(table)
        .insert({ id, payload, updated_at: updatedAt })
      if (!error) return { ok: true, conflict: false, error: null }
      if (error.code === '23505') return { ok: false, conflict: true, error: null }
      return { ok: false, conflict: false, error: error.message }
    },
    subscribe(table, id, onChange) {
      // 같은 이름 채널은 supabase-js 가 재사용하므로, 화면을 빨리 오갈 때 겹치지 않게 이름을 따로 붙임
      const channel = sb
        .channel(`${channelPrefix}-${id}-${channelSuffix()}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table, filter: `id=eq.${id}` },
          () => onChange(),
        )
        .subscribe()
      return () => {
        void sb.removeChannel(channel)
      }
    },
  }
}

/**
 * 가구(household) 단위 다이어리 JSON ↔ Supabase.
 * 로그인·가구·supabase 장부 모드일 때만 클라우드 동기화, 아니면 이 기기(localStorage)만.
 */
export function useHouseholdJsonPayloadSync<T, I>(cfg: DiarySyncConfig<T, I>) {
  const { userId, householdId } = useLedger()
  const makeController = (c: DiarySyncConfig<T, I>) =>
    new DiarySyncController<T, I>(c, () => {
      const sb = getSupabase()
      return sb ? supabaseDiaryBackend(sb, c.channelPrefix) : null
    })
  const [holder, setHolder] = useState(() => ({ cfg, ctrl: makeController(cfg) }))
  // 설정 객체는 모듈 상수라 보통 그대로지만, 개발 중 코드 교체(HMR)로 바뀌면 새로 만든다
  if (holder.cfg !== cfg) setHolder({ cfg, ctrl: makeController(cfg) })
  const ctrl = holder.ctrl

  const canSync =
    ledgerBackendMode() === 'supabase' &&
    isCloudSyncEnabled() &&
    !!userId &&
    !!householdId
  const target = canSync && householdId ? householdId : null

  useEffect(() => {
    ctrl.start()
    return () => ctrl.stop()
  }, [ctrl])

  useEffect(() => {
    ctrl.setTarget(target)
  }, [ctrl, target])

  const snap = useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot)

  const patch = useCallback((fn: (prev: T) => T) => ctrl.patch(fn), [ctrl])
  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => ctrl.setValue(next),
    [ctrl],
  )

  return useMemo(
    () => ({
      value: snap.value,
      setValue,
      patch,
      cloudStatus: snap.cloudStatus,
      cloudMessage: snap.cloudMessage,
      cloudEnabled: snap.cloudEnabled,
    }),
    [snap, setValue, patch],
  )
}
