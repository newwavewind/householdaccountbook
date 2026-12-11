import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useLedger } from '../hooks/useLedger'
import { CalendarDecorationContext } from './calendarDecorationContextObject'
import {
  CALENDAR_DECO_CHANGED_EVENT,
  cloneCalendarDecoration,
  loadCalendarDecoration,
  saveCalendarDecoration,
  type CalendarDecoration,
  type CalendarPhotoZone,
} from './calendarDecorationStorage'
import { hasCalendarPhoto } from './calendarDecorationStorage'
import {
  calendarDecorationHostStyle,
  isCalendarDecorated,
  zoneLayerStyle,
  zonePhotoActive,
  type CalendarDecoStrength,
} from './calendarDecorationStyles'


export function CalendarDecorationProvider({ children }: { children: ReactNode }) {
  const { householdId } = useLedger()
  const [decoration, setDecorationState] = useState(() =>
    loadCalendarDecoration(householdId),
  )
  const [preview, setPreviewState] = useState(() =>
    cloneCalendarDecoration(loadCalendarDecoration(householdId)),
  )
  // 가구가 바뀌면(로그인·가구 연결) 그 가구의 꾸미기를 읽음 — 렌더 중 맞춤
  const [loadedFor, setLoadedFor] = useState(householdId)
  if (loadedFor !== householdId) {
    setLoadedFor(householdId)
    const next = loadCalendarDecoration(householdId)
    setDecorationState(next)
    setPreviewState(cloneCalendarDecoration(next))
  }

  const reload = useCallback(() => {
    const next = loadCalendarDecoration(householdId)
    setDecorationState(next)
    setPreviewState(cloneCalendarDecoration(next))
  }, [householdId])

  useEffect(() => {
    const onChange = () => reload()
    window.addEventListener(CALENDAR_DECO_CHANGED_EVENT, onChange)
    return () => window.removeEventListener(CALENDAR_DECO_CHANGED_EVENT, onChange)
  }, [reload])

  const applyDecoration = useCallback(
    (next: CalendarDecoration) => {
      const cloned = cloneCalendarDecoration(next)
      setDecorationState(cloned)
      setPreviewState(cloneCalendarDecoration(cloned))
      return saveCalendarDecoration(cloned, householdId)
    },
    [householdId],
  )

  const setPreview = useCallback((next: CalendarDecoration) => {
    setPreviewState(cloneCalendarDecoration(next))
  }, [])

  const revertPreview = useCallback(() => {
    setPreviewState(cloneCalendarDecoration(decoration))
  }, [decoration])

  const decorated = isCalendarDecorated(preview)
  const hostStyle = useMemo(() => calendarDecorationHostStyle(), [])

  const zoneLayer = useCallback(
    (zone: CalendarPhotoZone, strength: CalendarDecoStrength = 'card') =>
      zoneLayerStyle(preview, zone, strength),
    [preview],
  )

  const zoneActive = useCallback(
    (zone: CalendarPhotoZone) => zonePhotoActive(preview, zone),
    [preview],
  )

  const value = useMemo(
    () => ({
      decoration,
      preview,
      setPreview,
      applyDecoration,
      revertPreview,
      decorated: decorated || hasCalendarPhoto(decoration),
      hostStyle,
      zoneLayerStyle: zoneLayer,
      zonePhotoActive: zoneActive,
    }),
    [
      decoration,
      preview,
      setPreview,
      applyDecoration,
      revertPreview,
      decorated,
      hostStyle,
      zoneLayer,
      zoneActive,
    ],
  )

  return (
    <CalendarDecorationContext.Provider value={value}>
      {children}
    </CalendarDecorationContext.Provider>
  )
}
