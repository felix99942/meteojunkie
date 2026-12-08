import { useEffect, useMemo, useRef, useState } from 'react'
import { dayMarks, nearestTimeIndex } from '../config/dayMarks'

/** Daumenbreite des Reglers — muss zu `.day-tick` in index.css passen */
const THUMB_PX = 16
/** Mindestabstand zweier Tagesbeschriftungen („Mi 09." ≈ 30 px bei 10 px Schrift) */
const LABEL_GAP_PX = 36

/**
 * Zeitregler der Modellkarten. Läuft über die ZEIT (gleich breite Tage, je
 * UTC-Mitternacht ein dünner Strich mit dem beginnenden Tag) und rastet auf
 * den vorhandenen Zeitschritten ein — im 3-h-/6-h-Takt springt der Daumen
 * also weiter. Pfeiltasten/Pos1/Ende gehen Schritt für Schritt statt um
 * eine Minute (der native `step` würde wieder auf denselben Schritt einrasten).
 */
export function TimeSlider({
  times,
  index,
  onIndex,
  disabled,
}: {
  times: readonly number[]
  index: number
  onIndex: (i: number) => void
  disabled?: boolean
}) {
  const n = times.length
  const first = n ? times[0] : 0
  const last = n ? times[n - 1] : 1
  const value = n ? times[Math.max(0, Math.min(n - 1, index))] : 0
  return (
    <div className="radar-slider has-days">
      <input
        type="range"
        min={first}
        max={Math.max(last, first + 1)}
        step={60_000}
        value={value}
        disabled={disabled || !n}
        onChange={(e) => onIndex(nearestTimeIndex(times, +e.target.value))}
        onKeyDown={(e) => {
          const k = e.key
          let to: number | null = null
          if (k === 'ArrowLeft' || k === 'ArrowDown') to = index - (e.shiftKey ? 6 : 1)
          else if (k === 'ArrowRight' || k === 'ArrowUp') to = index + (e.shiftKey ? 6 : 1)
          else if (k === 'Home') to = 0
          else if (k === 'End') to = n - 1
          if (to == null) return
          e.preventDefault()
          onIndex(Math.max(0, Math.min(n - 1, to)))
        }}
      />
      <DayTicks times={times} />
    </div>
  )
}

/** Tagesstriche über dem Regler; die Beschriftung nur, wo Platz ist. Fängt keine Klicks ab. */
function DayTicks({ times }: { times: readonly number[] }) {
  const marks = useMemo(() => dayMarks(times), [times])
  const hasMarks = marks.length > 0
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [hasMarks])

  // Gleiche Abstände: steht eine Beschriftung, dann alle mit demselben Takt
  // (jeder, jeder zweite, … Tag) statt je nach Lücke mal ja, mal nein
  const usable = Math.max(0, width - THUMB_PX)
  const dayPx = marks.length >= 2 ? (marks[1].frac - marks[0].frac) * usable : usable
  const every = dayPx > 0 ? Math.max(1, Math.ceil(LABEL_GAP_PX / dayPx)) : 1

  if (!hasMarks) return null
  return (
    <div className="day-ticks" ref={ref} aria-hidden="true">
      {marks.map((m, i) => (
        <span key={m.label + m.frac} className="day-tick" style={{ ['--f' as string]: m.frac }}>
          {i % every === 0 && usable - m.frac * usable >= LABEL_GAP_PX - 6 && (
            <span className="day-tick-label">{m.label}</span>
          )}
        </span>
      ))}
    </div>
  )
}
