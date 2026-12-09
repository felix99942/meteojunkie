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

/** Stufe einer Gefahr, mit Farbe für die Anzeige. */
export interface WxClass {
  label: string
  color: string
}

const NONE: WxClass = { label: 'keine', color: '#8a8f98' }
const LIGHT: WxClass = { label: 'leicht', color: '#f2e15a' }
const MOD: WxClass = { label: 'mäßig', color: '#ee7a2e' }
const SEV: WxClass = { label: 'schwer', color: '#dc3a2c' }

/**
 * Einstufung für die Anzeige am Zeiger. Die Grenzen sind die der Farbskalen
 * (`config/globe.ts`), also KEINE geeichten Schwellen — ein grober Anhalt:
 *   - CAT (Ellrod TI1, 1e-7 s⁻², auf 0,25°): < 6 keine, < 12 leicht, < 20 mäßig, sonst schwer
 *   - Vereisung (Potential 0–100): < 30 keine, < 60 leicht, < 85 mäßig, sonst stark
 *   - CB (MU-CAPE mit Niederschlag): < 100 keine, < 500 einzelne CB möglich,
 *     < 1500 CB wahrscheinlich, sonst kräftige Gewitter
 */
export function wxClass(varId: GlobeVarId, value: number): WxClass | null {
  if (!Number.isFinite(value)) return null
  if (varId === 'cat') return value < 6 ? NONE : value < 12 ? LIGHT : value < 20 ? MOD : SEV
  if (varId === 'icing')
    return value < 30 ? NONE : value < 60 ? LIGHT : value < 85 ? MOD : { label: 'stark', color: SEV.color }
  if (varId === 'cb') {
    if (value < 100) return NONE
    if (value < 500) return { label: 'einzelne CB möglich', color: LIGHT.color }
    if (value < 1500) return { label: 'CB wahrscheinlich', color: MOD.color }
    return { label: 'kräftige Gewitter', color: SEV.color }
  }
  return null
}

const FT_PER_M = 3.28084
const KT_PER_MS = 1.943844

/** Richtung, aus der der Wind weht (Grad, 360 statt 0 wie in der Luftfahrt üblich). */
export function windFrom(u: number, v: number): number {
  const d = Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360)
  return d === 0 ? 360 : d
}

/** Wert am Zeiger als Text: Hauptwert und Zusatz (Stufe, Fuß, Knoten). */
export function wxReadout(varId: GlobeVarId, value: number, uv?: [number, number] | null): string | null {
  if (!Number.isFinite(value)) return null
  const n = (x: number) => Math.round(x).toLocaleString('de-DE')
  if (varId === 'hzerocl') {
    if (value <= 0) return 'Frost bis zum Boden'
    return `${n(value)} m (${n(Math.round((value * FT_PER_M) / 100) * 100)} ft)`
  }
  if (varId.startsWith('wind')) {
    const kt = value / 3.6 * KT_PER_MS
    const dir = uv ? `${String(windFrom(uv[0], uv[1])).padStart(3, '0')}° / ` : ''
    return `${dir}${n(kt)} kt (${n(value)} km/h)`
  }
  if (varId === 'cat') return `TI ${n(value)}`
  if (varId === 'icing') return `Potential ${n(value)}`
  if (varId === 'cb') return `${n(value)} J/kg`
  return n(value)
}
