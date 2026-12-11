import { createContext, useContext, type CSSProperties } from 'react'
import type { CalendarDecoration, CalendarPhotoZone } from './calendarDecorationStorage'
import type { CalendarDecoStrength } from './calendarDecorationStyles'

/** 컨텍스트 객체와 훅 — Provider 컴포넌트 파일과 떼어 둔다(fast refresh) */
export type CalendarDecorationContextValue = {
  /** 저장·적용된 설정 */
  decoration: CalendarDecoration
  /** 패널 미리보기(저장 전) */
  preview: CalendarDecoration
  setPreview: (next: CalendarDecoration) => void
  /** 저장 실패(저장 공간 부족)면 false */
  applyDecoration: (next: CalendarDecoration) => boolean
  revertPreview: () => void
  decorated: boolean
  hostStyle: CSSProperties | undefined
  zoneLayerStyle: (
    zone: CalendarPhotoZone,
    strength?: CalendarDecoStrength,
  ) => CSSProperties | undefined
  zonePhotoActive: (zone: CalendarPhotoZone) => boolean
}

export const CalendarDecorationContext =
  createContext<CalendarDecorationContextValue | null>(null)

export function useCalendarDecoration(): CalendarDecorationContextValue {
  const ctx = useContext(CalendarDecorationContext)
  if (!ctx) {
    throw new Error('useCalendarDecoration requires CalendarDecorationProvider')
  }
  return ctx
}
