// SYNOP-Stationsmeldungen weltweit (Ingest `scripts/synop-ingest.py`, Datei
// `synop/latest.json`) — Parameter der Stationsebene im Globus und die
// Übersetzung des WETTERSCHLÜSSELS. Reine Funktionen, getestet in
// `synop.test.ts`.
//
// ZWEI SCHLÜSSEL IN EINEM FELD: die BUFR-Größe `presentWeather` trägt
// 0–99 aus der Tafel 4677 (Beobachter) und 100–199 aus der Tafel 4680
// (automatische Station, Wert + 100). Dieselbe Zahl bedeutet in beiden etwas
// anderes — 61 ist „leichter Regen", 161 auch, aber 95 ist „Gewitter" und 195
// „schweres Gewitter ohne Hagel". Übersetzt wird deshalb in die WMO-Codes,
// die die Symbole der Workbench schon zeichnen (`config/wmo.ts`).

import { colorForValue, COLOR_SCALES } from './colorscales'
import type { GlobeVarId } from './globe'

export interface SynopStation {
  id: string
  /** Meldezeit, ISO UTC */
  t: string
  lat: number
  lon: number
  name?: string
  /** Stationshöhe m */
  z?: number
  /** Temperatur, Taupunkt °C */
  T?: number
  Td?: number
  /** Luftdruck auf Meereshöhe hPa */
  p?: number
  /** Wind m/s, Richtung ° (woher) */
  ff?: number
  dd?: number
  /** Böe m/s und ihr Zeitraum in Stunden */
  fx?: number
  fxh?: number
  /** Wetterschlüssel (0–99 Beobachter, 100–199 automatisch) */
  ww?: number
  /** Gesamtbedeckung % */
  N?: number
  /** Sichtweite m */
  vv?: number
  /** Schneehöhe cm */
  sd?: number
  /** Niederschlag: Zeitraum (h) → [mm, Ende des Zeitraums] */
  rr?: Record<string, [number, string]>
  /** 'metar' = Flugplatzmeldung (USA, Kanada und andere Lücken ohne SYNOP) */
  src?: 'metar'
}

export interface SynopData {
  generated: string
  source: string
  stations: SynopStation[]
}

export type SynopParamId = 'model' | 'T' | 'Td' | 'p' | 'wind' | 'fx' | 'rr1' | 'rr3' | 'rr6' | 'rr12' | 'rr24' | 'N' | 'vv' | 'sd' | 'ww'

export interface SynopParam {
  id: SynopParamId
  label: string
  /** Zahl, die neben der Station steht (fehlt bei reinen Symbolen) */
  value?: (s: SynopStation) => number | undefined
  format?: (v: number) => string
  /** Farbe des Punkts */
  color?: (v: number) => string | null
  /** Abstand der Stationen auf dem Schirm in px — Stationsmodelle brauchen mehr Platz */
  gap: number
  /** Passendes Feld von ECMWF IFS 0,25°, das beim Wählen darunter gelegt wird */
  modelVar?: GlobeVarId
  /** Niederschlag: Summenzeitraum in Stunden (Termin = Ende der Summe) */
  rrHours?: number
}

const MS_TO_KMH = 3.6

export function rrValue(s: SynopStation, hours: number): number | undefined {
  return s.rr?.[String(hours)]?.[0]
}

const scale = (id: string) => (v: number) => {
  const sc = COLOR_SCALES[id]
  return sc ? colorForValue(sc, v) : null
}

const fmt1 = (v: number) => (Math.abs(v) < 10 && v % 1 !== 0 ? v.toFixed(1) : v.toFixed(0))

export const SYNOP_PARAMS: SynopParam[] = [
  { id: 'model', label: 'Stationsmodell', gap: 74, modelVar: 't2m' },
  { id: 'T', label: 'Temperatur', value: (s) => s.T, format: (v) => v.toFixed(0), color: scale('temperature_2m'), gap: 30, modelVar: 't2m' },
  { id: 'Td', label: 'Taupunkt', value: (s) => s.Td, format: (v) => v.toFixed(0), color: scale('dew_point_2m'), gap: 30, modelVar: 'td2m' },
  { id: 'p', label: 'Luftdruck', value: (s) => s.p, format: (v) => v.toFixed(0), color: scale('pressure_msl'), gap: 40, modelVar: 'msl' },
  { id: 'wind', label: 'Wind', gap: 34, modelVar: 'wind10' },
  {
    id: 'fx',
    label: 'Böen',
    value: (s) => (s.fx != null ? s.fx * MS_TO_KMH : undefined),
    format: (v) => v.toFixed(0),
    color: scale('wind_gusts_10m'),
    gap: 32,
    modelVar: 'gust',
  },
  // 1 h: IFS hat nur 3-h-Intervalle — darunter liegt die 3-h-Menge (die Legende sagt es)
  { id: 'rr1', label: 'Niederschlag 1 h', value: (s) => rrValue(s, 1), format: fmt1, color: rrColor, gap: 30, modelVar: 'precip', rrHours: 1 },
  { id: 'rr3', label: 'Niederschlag 3 h', value: (s) => rrValue(s, 3), format: fmt1, color: rrColor, gap: 30, modelVar: 'precip', rrHours: 3 },
  { id: 'rr6', label: 'Niederschlag 6 h', value: (s) => rrValue(s, 6), format: fmt1, color: rrColor, gap: 30, modelVar: 'precip6', rrHours: 6 },
  { id: 'rr12', label: 'Niederschlag 12 h', value: (s) => rrValue(s, 12), format: fmt1, color: rrColor, gap: 32, modelVar: 'precip12', rrHours: 12 },
  { id: 'rr24', label: 'Niederschlag 24 h', value: (s) => rrValue(s, 24), format: fmt1, color: rrColor, gap: 32, modelVar: 'precip24', rrHours: 24 },
  { id: 'N', label: 'Bedeckung', gap: 26, modelVar: 'tcc' },
  {
    id: 'vv',
    label: 'Sichtweite',
    value: (s) => (s.vv != null ? s.vv / 1000 : undefined),
    format: (v) => (v < 1 ? v.toFixed(1) : v.toFixed(0)),
    color: (v) => (v < 1 ? '#c9a0ff' : v < 5 ? '#8fb7ff' : null),
    gap: 30,
  },
  { id: 'sd', label: 'Schneehöhe', value: (s) => s.sd, format: (v) => v.toFixed(0), color: (v) => (v > 0 ? '#e8f1ff' : null), gap: 30, modelVar: 'snow' },
  { id: 'ww', label: 'Wetter', gap: 30, modelVar: 'precip' },
]

export const SYNOP_PARAM_IDS = SYNOP_PARAMS.map((p) => p.id)

export function isSynopParamId(v: unknown): v is SynopParamId {
  return typeof v === 'string' && (SYNOP_PARAM_IDS as string[]).includes(v)
}

export function synopParam(id: SynopParamId): SynopParam {
  return SYNOP_PARAMS.find((p) => p.id === id) ?? SYNOP_PARAMS[1]
}

function rrColor(v: number): string | null {
  if (v <= 0) return null
  return v < 1 ? '#7fb6ff' : v < 5 ? '#3d8cff' : v < 20 ? '#2ccf6a' : v < 50 ? '#ffb020' : '#ff4d6d'
}

/** Hat die Station einen Wert für diesen Parameter? (Auswahl bei der Ausdünnung) */
export function hasParam(s: SynopStation, id: SynopParamId): boolean {
  switch (id) {
    case 'model':
      return s.T != null || s.ff != null || s.N != null
    case 'wind':
      return s.ff != null
    case 'N':
      return s.N != null
    case 'ww':
      return s.ww != null && synopWxCode(s.ww) != null
    default:
      return synopParam(id).value?.(s) != null
  }
}

/**
 * Wetterschlüssel → WMO-Code der Symbole (`wxClass`), oder null, wenn es für
 * die Erscheinung kein Symbol gibt (kein Wetter, Dunst, Staub, Böen …).
 */
export function synopWxCode(ww: number): number | null {
  if (ww >= 100) return autoWxCode(ww - 100)
  if (ww <= 3 || (ww >= 4 && ww <= 9) || ww === 14 || ww === 15 || ww === 16 || ww === 18 || ww === 19) return null
  if (ww >= 30 && ww <= 35) return null
  if (ww >= 10 && ww <= 12) return 45
  if (ww === 13 || ww === 17) return 95
  if (ww >= 20 && ww <= 29) return [51, 61, 71, 68, 56, 80, 85, 81, 45, 95][ww - 20]
  if (ww >= 36 && ww <= 39) return 71
  if (ww >= 40 && ww <= 47) return 45
  if (ww === 48 || ww === 49) return 48
  if (ww <= 55) return ww <= 51 ? 51 : ww <= 53 ? 53 : 55
  if (ww === 56) return 56
  if (ww === 57) return 57
  if (ww === 58) return 61
  if (ww === 59) return 63
  if (ww <= 65) return ww <= 61 ? 61 : ww <= 63 ? 63 : 65
  if (ww === 66) return 66
  if (ww === 67) return 67
  if (ww === 68 || ww === 69) return 68
  if (ww <= 75) return ww <= 71 ? 71 : ww <= 73 ? 73 : 75
  if (ww <= 78) return 77
  if (ww === 79) return 68
  if (ww <= 82) return ww // 80/81/82 gleich
  if (ww === 83 || ww === 84) return 68
  if (ww === 85 || ww === 86) return ww
  if (ww <= 90) return 81
  if (ww === 91 || ww === 92) return 61
  if (ww === 93 || ww === 94) return 71
  if (ww === 96 || ww === 99) return ww
  return 95 // 95, 97, 98
}

/** Tafel 4680 (automatische Stationen, ohne die +100). */
function autoWxCode(w: number): number | null {
  if (w <= 9 || w === 18 || w === 19 || w === 99) return null
  if (w === 10) return 45
  if (w === 11) return 77
  if (w === 12) return 95
  if (w <= 19) return null
  if (w <= 26) return [45, 61, 51, 61, 71, 56, 95][w - 20]
  if (w <= 29) return 71
  if (w <= 39) return 45
  if (w <= 48) return [61, 61, 65, 61, 65, 71, 75, 66, 67][w - 40]
  if (w === 49) return 61
  if (w <= 53) return [51, 51, 53, 55][w - 50]
  if (w <= 56) return w === 56 ? 57 : 56
  if (w <= 58) return w === 57 ? 61 : 63
  if (w === 59) return 61
  if (w <= 63) return [61, 61, 63, 65][w - 60]
  if (w <= 66) return w === 66 ? 67 : 66
  if (w <= 69) return 68
  if (w <= 73) return [71, 71, 73, 75][w - 70]
  if (w <= 76) return 68
  if (w <= 79) return 77
  if (w <= 84) return [80, 80, 81, 82, 82][w - 80]
  if (w <= 88) return w === 87 ? 86 : 85
  if (w === 89) return 81
  if (w === 93) return 96
  if (w === 96) return 99
  return 95 // 90–92, 94, 95
}

/** Klartext zum Wetterschlüssel — auch für die Erscheinungen ohne Symbol. */
export function synopWxLabel(ww: number): string {
  const auto = ww >= 100
  const w = auto ? ww - 100 : ww
  const recent = auto ? w >= 20 && w <= 26 : w >= 20 && w <= 29
  if (auto) {
    if (w === 0) return 'kein signifikantes Wetter'
    if (w <= 3) return 'keine Wetteränderung'
    if (w === 4 || w === 5) return 'Dunst oder Rauch'
    if (w === 18) return 'Böen'
    if (w === 99) return 'Tornado'
  } else {
    if (w <= 3) return 'kein Wetter'
    if (w === 4) return 'Rauch'
    if (w === 5) return 'Dunst'
    if (w >= 6 && w <= 9) return 'Staub oder Sand in der Luft'
    if (w >= 14 && w <= 16) return 'Niederschlag in Sicht'
    if (w === 18) return 'Böen'
    if (w === 19) return 'Trichterwolke'
    if (w >= 30 && w <= 35) return 'Staub- oder Sandsturm'
    if (w === 10) return 'feuchter Dunst'
    if (w === 13) return 'Wetterleuchten'
  }
  const code = synopWxCode(ww)
  if (code == null) return `Schlüssel ${w}`
  const label = LABEL[code] ?? `Schlüssel ${w}`
  return recent ? `${label} (in der letzten Stunde)` : label
}

const LABEL: Record<number, string> = {
  45: 'Nebel',
  48: 'Nebel mit Reifansatz',
  51: 'leichter Sprühregen',
  53: 'Sprühregen',
  55: 'starker Sprühregen',
  56: 'gefrierender Sprühregen',
  57: 'starker gefrierender Sprühregen',
  61: 'leichter Regen',
  63: 'Regen',
  65: 'starker Regen',
  66: 'gefrierender Regen',
  67: 'starker gefrierender Regen',
  68: 'Schneeregen oder Eiskörner',
  71: 'leichter Schneefall',
  73: 'Schneefall',
  75: 'starker Schneefall',
  77: 'Schneegriesel oder Eisnadeln',
  80: 'leichte Regenschauer',
  81: 'Regenschauer',
  82: 'starke Regenschauer',
  85: 'leichte Schneeschauer',
  86: 'Schneeschauer',
  95: 'Gewitter',
  96: 'Gewitter mit Hagel',
  99: 'schweres Gewitter mit Hagel',
}

/** Alter der Meldung in Minuten. */
export function ageMin(s: SynopStation, now: number): number {
  return (now - Date.parse(s.t)) / 60_000
}

/** Kennzahl, die je Station fest ist — bestimmt bei der Ausdünnung, wer eine Zelle vertritt. */
export function stationRank(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Ausdünnung an der KARTE, nicht am Bildschirm (Flacker-Lehre aus
 * `drawStationLabels`): Zellen in festen Gradvielfachen, die Zellgröße nur in
 * Zweierpotenzen gestuft. Beim Drehen der Kugel bleibt so jede Station in
 * ihrer Zelle, die Auswahl ändert sich nur beim Zoomen. Je Zelle gewinnt die
 * Station mit Wert und dem kleinsten festen Rang.
 */
export function thinStations(stations: SynopStation[], cellDeg: number, keep: (s: SynopStation) => boolean): SynopStation[] {
  const step = quantizeCell(cellDeg)
  const best = new Map<string, SynopStation>()
  for (const s of stations) {
    if (!keep(s)) continue
    const row = Math.floor((s.lat + 90) / step)
    const latMid = -90 + (row + 0.5) * step
    // Längenzellen zum Pol hin breiter, damit die Zellen etwa quadratisch bleiben
    const lonStep = Math.min(360, step / Math.max(0.05, Math.cos((latMid * Math.PI) / 180)))
    const col = Math.floor((s.lon + 180) / lonStep)
    const key = `${row}/${col}`
    const cur = best.get(key)
    if (!cur || stationRank(s.id) < stationRank(cur.id)) best.set(key, s)
  }
  return [...best.values()]
}

/** Nächste Zellgröße aus der Reihe 2^k/16 Grad (gerundet im Logarithmus). */
export function quantizeCell(deg: number): number {
  if (!(deg > 0)) return 1 / 16
  return 2 ** Math.round(Math.log2(deg * 16)) / 16
}

/**
 * TERMIN der gezeigten Meldungen (ms) — dahin springt das Modellfeld. Je
 * Station gilt die Zeit ihrer Meldung (beim Niederschlag das ENDE der Summe),
 * auf volle Stunden gerundet. Genommen wird der JÜNGSTE Termin, den
 * mindestens ein Viertel so viele Stationen melden wie der häufigste: die
 * Haupttermine (00/06/12/18) melden weit mehr Stationen als die Stunden
 * dazwischen, der häufigste allein läge also oft Stunden zurück, obwohl die
 * meisten europäischen Stationen schon neuer sind.
 */
export function synopTerm(stations: SynopStation[], id: SynopParamId): number | null {
  const p = synopParam(id)
  const counts = new Map<number, number>()
  for (const s of stations) {
    if (!hasParam(s, id)) continue
    const iso = p.rrHours ? s.rr?.[String(p.rrHours)]?.[1] : s.t
    if (!iso) continue
    const t = Math.round(Date.parse(iso) / 3_600_000) * 3_600_000
    if (Number.isFinite(t)) counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  if (!counts.size) return null
  const max = Math.max(...counts.values())
  let best: number | null = null
  for (const [t, n] of counts) if (n * 4 >= max && (best == null || t > best)) best = t
  return best
}
