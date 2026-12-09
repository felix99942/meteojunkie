// Wetterkarten der Flugwetter-Kugel (seit 2026-12-09): Größen aus ECMWF IFS 0,25°, gerechnet
// im Ingest der Modellkarten (`scripts/aviation_fields.py`, Wind direkt aus den Druckflächen)
// und mit derselben Kachel-Pipeline eingefärbt. Flugfläche ≈ Druckfläche der Standardatmosphäre.

import type { GlobeVarId } from './globe'

export interface WxLayer {
  varId: GlobeVarId
  label: string
}

export const WX_LAYERS: WxLayer[] = [
  { varId: 'cat', label: 'Turbulenz (CAT) FL300–390' },
  { varId: 'icing', label: 'Vereisung FL050–180' },
  { varId: 'cb', label: 'Gewitter / CB' },
  { varId: 'hzerocl', label: 'Nullgradgrenze' },
  { varId: 'wind700', label: 'Wind FL100 (700 hPa)' },
  { varId: 'wind500', label: 'Wind FL180 (500 hPa)' },
  { varId: 'wind300', label: 'Wind FL300 (300 hPa)' },
  { varId: 'wind250', label: 'Wind FL340 (250 hPa)' },
  { varId: 'wind200', label: 'Wind FL390 (200 hPa)' },
]

/** Index des Schritts, dessen Termin `now` am nächsten liegt (Schritte in Stunden ab Lauf). */
export function nearestStepIndex(steps: readonly number[], runMs: number, now: number): number {
  let best = 0
  for (let i = 1; i < steps.length; i++) {
    if (Math.abs(runMs + steps[i] * 3_600_000 - now) < Math.abs(runMs + steps[best] * 3_600_000 - now)) best = i
  }
  return best
}
