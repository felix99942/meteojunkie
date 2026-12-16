// Größen des Bereichs LAWIS (Lawinenstationen, `config/lawis.ts`). Getrennt von den Daten,
// damit der Worker keine Farbskalen mitzieht.

import { COLOR_SCALES, type ColorScale } from './colorscales'
import { LAWIS_MAX_AGE_MS, type LawisStation, type LawisValues } from './lawis'
import { precipScaleFor, SNOW_DEPTH } from './tawesParameters'

/**
 * Schneehöhendifferenz (cm): Neuschnee blau → violett, Setzung/Schmelze braun. Um null grau —
 * ±1 cm ist Messrauschen des Pegels.
 */
const SNOW_CHANGE: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: [
    { value: -40, color: '#7a5636' },
    { value: -20, color: '#a07a52' },
    { value: -8, color: '#c4a882' },
    { value: -2, color: '#d9cdb8' },
    { value: -1, color: '#d6d6d6' },
    { value: 1, color: '#cfe4f7' },
    { value: 5, color: '#9ccaf0' },
    { value: 10, color: '#5aa2e0' },
    { value: 20, color: '#3468cc' },
    { value: 30, color: '#4b3fb8' },
    { value: 50, color: '#8330b0' },
    { value: 80, color: '#c02a8a' },
  ],
}

/**
 * Schneehöhe (cm) in LAWIS, auf Wunsch (2026-12-16) eigene Stufen über 1 m: die Stationen stehen
 * im Gebirge, wo die TAWES-Skala oben nur noch helle Lilatöne unterscheidet. Unter 1 m wie TAWES,
 * ab 1 m orange, ab 1,5 m rot, ab 2 m dunkelviolett, ab 3 m helllila.
 */
const LAWIS_SNOW_DEPTH: ColorScale = {
  kind: 'stepped',
  stops: [
    ...SNOW_DEPTH.stops.filter((s) => s.value < 100),
    { value: 100, color: '#f08a24' },
    { value: 150, color: '#e2342b' },
    { value: 200, color: '#8b35c9' },
    { value: 300, color: '#dcb8ff' },
  ],
}

/** Schneeoberflächentemperatur (°C): je kälter, desto lockerer; nahe 0 °C ist der Schnee nass */
const SNOW_SURFACE: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: [
    { value: -30, color: '#3b1f7a' },
    { value: -20, color: '#4a3aa7' },
    { value: -15, color: '#3c63c8' },
    { value: -10, color: '#3f91dd' },
    { value: -6, color: '#59b8e0' },
    { value: -3, color: '#8fd6d0' },
    { value: -1, color: '#d8e6a0' },
    { value: -0.3, color: '#f2b84b' },
  ],
}

export type LawisGroup = 'Schnee' | 'Luft' | 'Wind' | 'Niederschlag'
export const LAWIS_GROUPS: LawisGroup[] = ['Schnee', 'Luft', 'Wind', 'Niederschlag']

export interface LawisParam {
  key: string
  label: string
  group: LawisGroup
  /** Stationsfeld oder eine daraus gerechnete Größe */
  value: keyof LawisValues | ((v: LawisValues) => number | null)
  unit: string
  decimals: number
  scale: ColorScale
  /** Vorzeichen zeigen (+12 cm Neuschnee, −8 cm Setzung) */
  signed?: true
  /** Windfiedern mit dieser Richtung */
  barbs?: true
  description: string
}

/** Magnus-Formel (wie `lib/thermo`) */
function dewpoint(v: LawisValues): number | null {
  if (v.ta == null || v.rh == null) return null
  const e = (Math.max(0.1, Math.min(100, v.rh)) / 100) * 6.112 * Math.exp((17.67 * v.ta) / (v.ta + 243.5))
  const ln = Math.log(e / 6.112)
  return Math.round(((243.5 * ln) / (17.67 - ln)) * 10) / 10
}

const newSnow = (h: 24 | 48 | 72): LawisParam => ({
  key: `hn${h}`,
  label: `Neuschnee ${h} h`,
  group: 'Schnee',
  value: `hsd${h}`,
  unit: 'cm',
  decimals: 0,
  scale: SNOW_CHANGE,
  signed: true,
  description: `Änderung der Schneehöhe über ${h} Stunden: positiv = Neuschnee, negativ = Setzung oder Schmelze. Wind kann Schnee am Pegel auch verfrachten.`,
})
const precip = (h: 24 | 48 | 72): LawisParam => ({
  key: `rr${h}`,
  label: `Niederschlag ${h} h`,
  group: 'Niederschlag',
  value: `rr${h}`,
  unit: 'mm',
  decimals: 1,
  scale: precipScaleFor(h * 6),
  description: `Niederschlagssumme der letzten ${h} Stunden, soweit die Station ihn misst (beheizte Waagen; bei Schneefall oft zu wenig).`,
})

export const LAWIS_PARAMS: LawisParam[] = [
  { key: 'hs', label: 'Schneehöhe', group: 'Schnee', value: 'hs', unit: 'cm', decimals: 0, scale: LAWIS_SNOW_DEPTH, description: 'Gesamtschneehöhe am Schneepegel.' },
  newSnow(24),
  newSnow(48),
  newSnow(72),
  { key: 'tss', label: 'Schneeoberflächentemperatur', group: 'Schnee', value: 'tss', unit: '°C', decimals: 1, scale: SNOW_SURFACE, description: 'Temperatur der Schneeoberfläche (Infrarot) — nahe 0 °C ist der Schnee nass.' },
  { key: 'ta', label: 'Lufttemperatur', group: 'Luft', value: 'ta', unit: '°C', decimals: 1, scale: COLOR_SCALES.temperature_2m, description: 'Lufttemperatur an der Station.' },
  { key: 'td', label: 'Taupunkt', group: 'Luft', value: dewpoint, unit: '°C', decimals: 1, scale: COLOR_SCALES.dew_point_2m, description: 'Aus Temperatur und Feuchte gerechnet (Magnus-Formel).' },
  { key: 'rh', label: 'Relative Feuchte', group: 'Luft', value: 'rh', unit: '%', decimals: 0, scale: COLOR_SCALES.relative_humidity_2m, description: 'Relative Luftfeuchte an der Station.' },
  { key: 'vw', label: 'Wind', group: 'Wind', value: 'vw', unit: 'km/h', decimals: 0, scale: COLOR_SCALES.wind_speed_10m, barbs: true, description: 'Mittlerer Wind. Viele Stationen stehen auf Graten und Gipfeln — der Wind dort ist der, der den Schnee verfrachtet.' },
  { key: 'vwx', label: 'Böe', group: 'Wind', value: 'vwx', unit: 'km/h', decimals: 0, scale: COLOR_SCALES.wind_gusts_10m, description: 'Stärkste Böe der letzten Messperiode.' },
  precip(24),
  precip(48),
  precip(72),
]
export const DEFAULT_LAWIS_PARAM = 'hs'

export const getLawisParam = (key: string): LawisParam => LAWIS_PARAMS.find((p) => p.key === key) ?? LAWIS_PARAMS[0]

/** Wert einer Station für eine Größe — null, wenn sie sie nicht misst oder die Messung zu alt ist */
export function lawisValue(p: LawisParam, s: LawisStation, nowMs: number): number | null {
  if (nowMs - s.t > LAWIS_MAX_AGE_MS) return null
  return typeof p.value === 'function' ? p.value(s.v) : (s.v[p.value] ?? null)
}
