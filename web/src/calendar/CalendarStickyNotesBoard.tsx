import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDecoOverlay } from './CalendarDecoOverlay'
import { calendarDecoHostClass } from './calendarDecorationStyles'
import { useCalendarDecoration } from './calendarDecorationContextObject'
import { CalendarStickyMemoCard, type StickyPatchFn } from './CalendarStickyMemoCard'
import { StickyNoteDraggable } from './StickyNoteDraggable'
import {
  type CalendarStickyNote,
  nextTint,
} from './calendarStickyNotesStorage'
import {
  clampStickyNotePosition,
  computeStickyBoardHeight,
  nextStickyNotePosition,
  resolveStickyNotePosition,
  stickyNoteFootprint,
} from './stickyMemoLayout'

type Props = {
  notes: CalendarStickyNote[]
  patchNotes: (fn: (prev: CalendarStickyNote[]) => CalendarStickyNote[]) => void
}

export default function CalendarStickyNotesBoard({ notes, patchNotes }: Props) {
  const { zonePhotoActive } = useCalendarDecoration()
  const stickyPhoto = zonePhotoActive('sticky')
  const hostClass = calendarDecoHostClass(stickyPhoto)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const noteCountRef = useRef(0)
  const canvasRef = useRef<HTMLDivElement>(null)
  const [canvasWidth, setCanvasWidth] = useState(0)

  useEffect(() => {
    noteCountRef.current = notes.length
  }, [notes.length])

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w != null) setCanvasWidth(w)
    })
    ro.observe(el)
    setCanvasWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [notes.length])

  const boardHeight = useMemo(
    () => computeStickyBoardHeight(notes, expandedIds),
    [notes, expandedIds],
  )

  const addNote = (afterId?: string) => {
    const anchorExpanded = afterId ? expandedIds.has(afterId) : false
    const pos = nextStickyNotePosition(notes, afterId, {
      anchorExpanded,
      canvasWidth: canvasWidth || undefined,
    })
    const n: CalendarStickyNote = {
      id: crypto.randomUUID(),
      body: '',
      bodyHtml: undefined,
      tint: nextTint(noteCountRef.current),
      xPx: pos.xPx,
      yPx: pos.yPx,
      updatedAt: new Date().toISOString(),
    }
    patchNotes((prev) => {
      if (!afterId) return [...prev, n]
      const i = prev.findIndex((x) => x.id === afterId)
      return i < 0 ? [...prev, n] : [...prev.slice(0, i + 1), n, ...prev.slice(i + 1)]
    })
    if (afterId) {
      setExpandedIds((prev) => {
        const next = new Set(prev)
        next.add(n.id)
        return next
      })
    }
  }

  const patchNote: StickyPatchFn = (id, patch, opts) => {
    const touch = opts?.touch !== false
    patchNotes((prev) => {
      let changed = false
      const next = prev.map((x) => {
        if (x.id !== id) return x
        const merged = { ...x, ...patch }
        const same = (Object.keys(patch) as (keyof CalendarStickyNote)[]).every(
          (k) => merged[k] === x[k],
        )
        if (same) return x
        changed = true
        return touch ? { ...merged, updatedAt: new Date().toISOString() } : merged
      })
      return changed ? next : prev
    })
  }

  const removeNote = (id: string) => {
    patchNotes((prev) => prev.filter((x) => x.id !== id))
    setExpandedIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const moveNote = (id: string, xPx: number, yPx: number) => {
    const note = notes.find((n) => n.id === id)
    if (!note) return
    const expanded = expandedIds.has(id)
    const { width, height } = stickyNoteFootprint(note, expanded)
    const clamped = clampStickyNotePosition(
      xPx,
      yPx,
      width,
      height,
      canvasWidth || 900,
    )
    patchNote(id, clamped)
  }

  const hasNotes = notes.length > 0

  return (
    <section
      aria-label="스티커 메모"
      className={`calendar-sticky-shell rounded-[var(--radius-card)] border border-border-subtle bg-gradient-to-b from-ceramic/60 to-surface-raised px-3 md:px-5 ${hostClass} overflow-visible ${
        hasNotes ? 'py-2 md:py-2.5' : 'py-3 md:py-4'
      }`}
    >
      <CalendarDecoOverlay zone="sticky" strength="card" />
      <div className="relative z-[1] min-w-0">
      {!hasNotes ? (
        <p className="text-center text-[11px] leading-snug text-text-soft sm:text-sm">
          <button
            type="button"
            className="inline font-semibold text-green-accent underline-offset-2 hover:underline focus-visible:outline focus-visible:ring-2 focus-visible:ring-green-accent/40"
            onClick={() => addNote()}
          >
            + 메모
          </button>
          를 눌러 스티커 메모를 추가해 보세요.
        </p>
      ) : null}

      {hasNotes ? (
        <div
          ref={canvasRef}
          className="relative w-full max-w-full touch-pan-y overflow-x-auto overflow-y-visible"
          style={{ height: boardHeight, minHeight: 0 }}
        >
          {notes.map((n, index) => {
            const expanded = expandedIds.has(n.id)
            const { xPx, yPx } = resolveStickyNotePosition(n, index)
            return (
              <StickyNoteDraggable
                key={n.id}
                x={xPx}
                y={yPx}
                zIndex={expanded ? 20 : 10 + index}
                dragEnabled
                onMove={(x, y) => moveNote(n.id, x, y)}
                onTap={() => {
                  if (!expanded) toggleExpand(n.id)
                }}
              >
                <CalendarStickyMemoCard
                  note={n}
                  expanded={expanded}
                  onToggleExpand={() => toggleExpand(n.id)}
                  onPatch={patchNote}
                  onRemove={removeNote}
                  onAddAfter={(id) => addNote(id)}
                />
              </StickyNoteDraggable>
            )
          })}
        </div>
      ) : null}
      </div>
    </section>
  )
}
