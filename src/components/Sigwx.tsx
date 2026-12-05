// Signifikantes Wetter (Modellkarten, `kind: 'sigwx'`): Werteanzeige und Legende,
// gemeinsam für die Einzelkarte (`GlobePanel`) und die Kartenpanels (`GlobeMapPanel`).
import type { ReactNode } from 'react'
import { SIGWX_CLASSES, SIGWX_HAZARDS, type SigwxEntry } from '../config/globe'

/** Gefahren am Zeiger: farbiger Punkt je Stufe, „—" wenn nichts Signifikantes. */
export function SigwxReadout({ entries }: { entries: SigwxEntry[] | null }): ReactNode {
  if (entries == null) return 'außerhalb'
  if (!entries.length) return 'nichts Signifikantes'
  return entries.map((e) => (
    <span key={e.hazard} className="sigwx-read">
      <i style={{ background: SIGWX_CLASSES[e.level].color }} />
      {e.label}: {e.text}
    </span>
  ))
}

/** Legende: vier Stufen als Farbe, darunter die Symbole der Gefahren. */
export function SigwxLegend() {
  return (
    <div className="gmp-legend-cats sigwx-legend">
      {SIGWX_CLASSES.slice(1).map((c) => (
        <span key={c.label} className="gmp-legend-cat">
          <i style={{ background: c.color }} />
          {c.label}
        </span>
      ))}
      <span className="sigwx-legend-break" />
      {SIGWX_HAZARDS.map((h) => (
        <span key={h.id} className="gmp-legend-cat">
          <svg className="sigwx-legend-icon" viewBox="0 0 16 16" width="12" height="12">
            <path d={h.icon} />
          </svg>
          {h.label}
        </span>
      ))}
    </div>
  )
}
