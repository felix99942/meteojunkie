// Tagesgrenzen auf dem Zeitregler der Modellkarten (`TimeSlider`). Der Regler
// läuft über die ZEIT, nicht über den Index der Zeitschritte — die Schritte
// sind ungleich (1 h, dann 3 h, dann 6 h), und auf einem Index-Regler rückten
// die Tage hinten eng zusammen (auf Wunsch geändert: gleiche Abstände).

const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const DAY = 86_400_000

export interface DayMark {
  /** Lage 0…1 auf dem Regler (Anteil an der Zeitspanne) */
  frac: number
  /** „Di 09." — der Tag, der an dieser Marke BEGINNT */
  label: string
}

/** Je UTC-Mitternacht innerhalb der Zeitreihe eine Marke; die Ränder selbst nicht. */
export function dayMarks(times: readonly number[]): DayMark[] {
  const n = times.length
  if (n < 2) return []
  const a = times[0]
  const b = times[n - 1]
  if (!(b > a)) return []
  const out: DayMark[] = []
  for (let m = Math.floor(a / DAY) * DAY + DAY; m < b; m += DAY) {
    const d = new Date(m)
    out.push({
      frac: (m - a) / (b - a),
      label: `${WEEKDAYS[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')}.`,
    })
  }
  return out.filter((d) => d.frac > 0)
}

/** Index des Zeitschritts, der `ms` am nächsten liegt (Einrasten des Reglers). */
export function nearestTimeIndex(times: readonly number[], ms: number): number {
  let k = 0
  for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - ms) < Math.abs(times[k] - ms)) k = i
  return k
}
