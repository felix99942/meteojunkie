// Modellkarten: ECMWF IFS, DWD ICON-EU und ICON-D2 als Globus oder flache
// Karte (Europa, Alpen). Intern heißt der Bereich weiter „globe" — dort hat er
// angefangen, und das Datenformat ist dasselbe geblieben.
//
// Die Daten kommen NICHT von Open-Meteo — ein Gitter kostet dort ~Punktzahl
// Calls (global 1° = 65.000, Tagesbudget 10.000; ICON-D2 nativ ~900.000
// Punkte je Feld). Sie kommen direkt von ECMWF und vom DWD, geholt im Deploy
// (`scripts/ecmwf-ingest.py`, `scripts/icon-ingest.py`, gemeinsamer Kern
// `scripts/nwp_common.py`) und als Wertebilder same-origin ausgeliefert:
// verlustfreies WebP, je Pixel ein 16-Bit-Code in R (hoch) und G (tief),
// Wert = lo + (code − 1) · step, code 0 = kein Wert. Das Raster ist je Modell
// das native Gitter (`GlobeGrid`, aus dem GRIB übernommen); ECMWF ist global
// und tastet von Nord nach Süd, ICON regional und von Süd nach Nord.
//
// Hier liegen die Registry und die reinen Rechenkerne (Dekodieren, Abtasten,
// Kachelgeometrie, Laufalter) — getestet in `globe.test.ts`. Das Einfärben
// der Kacheln steht in `render/globeTiles.ts`, das Laden in `api/globeData.ts`.

import { alternateShade, bands, COLOR_SCALES, lerpRamp, PRECIP_1H, PRECIP_6H, precipScale, saturate, TEMP_ANCHORS, type ColorScale } from './colorscales'

/**
 * `uv10` und `uv300` sind keine wählbaren Größen, sondern die Datenquellen
 * der Windpartikel (`encoding: 'uv8'`) — sie stehen deshalb nicht in
 * `GLOBE_VARIABLES`.
 */
export type GlobeVarId =
  | 't2m' | 't850' | 'msl' | 'precip' | 'wind10' | 'gust' | 'wind300' | 'gh500' | 'gh300' | 'reltop' | 'tcc' | 'clouds'
  | 'uv10' | 'uv300' | 'uv850' | 'uv700'
  | `t${PressureLevel}` | `wind${PressureLevel}` | `uv${PressureLevel}` | 'thetae850'
  | 'swh' | 'pp1d' | 'sst'
  | 'precipsum' | 'cape' | 'td2m' | 'rh700' | 'tcwv' | 'snow' | 'hzerocl' | 'newsnow' | 'thetae' | 'precipphase'
  | 'ptype' | 'sigwx'
  | 'precip6' | 'precip12' | 'precip24'
  | 'cat' | 'icing' | 'cb'

/**
 * Druckflächen für Temperatur und Wind (seit 2026-11-15, auf Wunsch die
 * STANDARDflächen — welche davon ein Modell hat, steht in seiner meta.json):
 * ECMWF und ICON-EU 1000/925/850/700/500/300/250/200, ICON-D2 950 statt 925
 * (es führt kein 925), Varda wie ECMWF.
 */
export const PRESSURE_LEVELS = [1000, 950, 925, 850, 700, 500, 300, 250, 200] as const
export type PressureLevel = (typeof PRESSURE_LEVELS)[number]

/** Druckfläche einer Level-Größe (`t500`, `wind250`, `uv925`), sonst null. */
export function levelOf(varId: string): PressureLevel | null {
  const m = /^(?:t|wind|uv)(\d{3,4})$/.exec(varId)
  const p = m ? Number(m[1]) : NaN
  return (PRESSURE_LEVELS as readonly number[]).includes(p) ? (p as PressureLevel) : null
}

/**
 * Gruppen der Auswahlliste (`<optgroup>`) — bei über zwanzig Größen ist eine
 * flache Liste eine, die man jedes Mal neu liest.
 */
export const GLOBE_GROUPS = [
  'Temperatur & Luftmasse',
  'Druck & Höhe',
  'Niederschlag & Feuchte',
  'Wind',
  'Wolken & Gewitter',
  'Luftfahrt',
  'Meer',
] as const
export type GlobeGroup = (typeof GLOBE_GROUPS)[number]

/**
 * Klassen der Niederschlagsart (`ptype`, Wert = Index; 0 = kein Niederschlag, durchsichtig).
 * Die Zuordnung der GeoSphere-Codes steht in `PTYPE_CLASS` (scripts/nwp_common.py).
 * „zeitweise" in derselben Farbe, aber blasser. Gefrierend in Magenta: es ist die Klasse,
 * für die man die Karte aufmacht, und sie darf mit nichts verwechselbar sein.
 */
export interface PtypeClass {
  label: string
  color: string
  alpha: number
}
export const PTYPE_CLASSES: PtypeClass[] = [
  { label: 'kein Niederschlag', color: '#000000', alpha: 0 },
  { label: 'Regen', color: '#2f7fd8', alpha: 0.9 },
  { label: 'Regen, zeitweise', color: '#2f7fd8', alpha: 0.45 },
  { label: 'Niesel', color: '#7cc6e8', alpha: 0.85 },
  { label: 'gefrierender Regen/Niesel', color: '#e83cd6', alpha: 1 },
  { label: 'Schneeregen', color: '#3cc2a0', alpha: 0.9 },
  { label: 'Schneeregen, zeitweise', color: '#3cc2a0', alpha: 0.45 },
  { label: 'Schnee', color: '#f4f4fa', alpha: 0.95 },
  { label: 'Schnee, zeitweise', color: '#f4f4fa', alpha: 0.5 },
  { label: 'Graupel/Eiskörner', color: '#f0a030', alpha: 1 },
  { label: 'Hagel', color: '#ff3030', alpha: 1 },
]
/** Die Legende: je Farbe EIN Eintrag (zeitweise steckt in der Blässe). */
export const PTYPE_LEGEND: number[] = [1, 3, 4, 5, 7, 9, 10]

/**
 * Klasse an der Gitterstelle (gx, gy) — GEWICHTETE MEHRHEIT der vier Nachbarn, nicht
 * interpoliert: jede Klasse bekommt die bilinearen Gewichte der Ecken, an denen sie
 * liegt, es gewinnt das größte. So laufen die Grenzen rund durch die Zellen statt als
 * 1-km-Treppe (gemeldet: „super pixelig"), aber es erscheint NUR eine Klasse, die an
 * einer der vier Ecken wirklich vorkommt — zwischen Schnee (7) und Regen (1) nie
 * „gefrierend" (4), wie es ein interpolierter Wert ergäbe. Eine Ecke ohne Wert zählt
 * als „kein Niederschlag". Rückgabe −1 = durchsichtig (0 gewinnt oder außerhalb).
 */
export function categoryAt(f: GlobeField, gx: number, gy: number): number {
  const { ni, nj } = f.grid
  const i0 = Math.min(f.grid.global ? ni - 1 : ni - 2, Math.floor(gx))
  const i1 = i0 + 1 === ni ? 0 : i0 + 1
  const j0 = Math.min(nj - 2, Math.floor(gy))
  const fx = gx - i0
  const fy = gy - j0
  const r0 = j0 * ni
  const r1 = r0 + ni
  const c = f.codes
  const cls = (code: number) => (code === 0 ? 0 : Math.round(f.lo + (code - 1) * f.step))
  const k0 = cls(c[r0 + i0])
  const k1 = cls(c[r0 + i1])
  const k2 = cls(c[r1 + i0])
  const k3 = cls(c[r1 + i1])
  // häufigster Fall: alle vier gleich (Fläche ohne Grenze)
  if (k0 === k1 && k0 === k2 && k0 === k3) return k0 <= 0 ? -1 : k0
  const w0 = (1 - fx) * (1 - fy)
  const w1 = fx * (1 - fy)
  const w2 = (1 - fx) * fy
  const w3 = fx * fy
  const weight = (k: number) => (k0 === k ? w0 : 0) + (k1 === k ? w1 : 0) + (k2 === k ? w2 : 0) + (k3 === k ? w3 : 0)
  let best = -1
  let bestW = -1
  for (const k of [k0, k1, k2, k3]) {
    const sum = weight(k)
    // Gleichstand: die schwerere Art (höhere Klasse) — eine einzelne Glatteis-Zelle
    // soll nicht von „kein Niederschlag" verschluckt werden
    if (sum > bestW + 1e-9 || (Math.abs(sum - bestW) <= 1e-9 && k > best)) {
      best = k
      bestW = sum
    }
  }
  return best <= 0 ? -1 : best
}

/** Klasse an (lat, lon) nach `categoryAt` — dasselbe, was gezeichnet wird; NaN = keine. */
export function sampleCategory(f: GlobeField, lat: number, lon: number): number {
  const gx = gridX(f.grid, lon)
  const gy = gridY(f.grid, lat)
  if (gx == null || gy == null) return NaN
  const k = categoryAt(f, gx, gy)
  return k < 0 ? NaN : k
}

/**
 * Signifikantes Wetter (`sigwx`, nur C-LAEF): je Ortstag die höchste Warnstufe je Gefahr.
 * Reihenfolge = Bit-Reihenfolge des Ingests (`SIGWX_HAZARDS` in scripts/nwp_common.py),
 * dort stehen auch die Schwellen. `levels[k-1]` beschreibt Stufe k; null = gibt es nicht.
 * Temperatur trägt Hitze in Stufe 1/2 und Kälte mit gesetztem Bit 2 (Wert 5/6).
 */
export interface SigwxHazard {
  id: string
  label: string
  /** Symbol auf der Karte und in der Legende (SVG-Pfad, Ansicht 0 0 16 16, nur Strich). */
  icon: string
  levels: (string | null)[]
}
export const SIGWX_HAZARDS: SigwxHazard[] = [
  { id: 'gust', label: 'Böen', icon: 'M2 5h8a2 2 0 1 0-2-2M2 8h11a2 2 0 1 1-2 2M2 11h6', levels: ['≥ 75 km/h', '≥ 100 km/h', 'Orkan ≥ 118 km/h', '≥ 140 km/h'] },
  { id: 'rain1h', label: 'Starkregen', icon: 'M8 2C6 6 4.5 8 4.5 10a3.5 3.5 0 0 0 7 0C11.5 8 10 6 8 2z', levels: ['≥ 10 mm/h', '≥ 20 mm/h', '≥ 35 mm/h', '≥ 50 mm/h'] },
  { id: 'rainday', label: 'Dauerregen', icon: 'M5 3C4 5 3 6 3 7.5a2 2 0 0 0 4 0C7 6 6 5 5 3zM11 7c-1 2-2 3-2 4.5a2 2 0 0 0 4 0c0-1.5-1-2.5-2-4.5z', levels: ['≥ 40 mm/Tag', '≥ 70 mm/Tag', '≥ 100 mm/Tag', '≥ 150 mm/Tag'] },
  { id: 'snowday', label: 'Neuschnee', icon: 'M8 1.5v13M2.4 4.75l11.2 6.5M2.4 11.25l11.2-6.5M6.5 2.5 8 4l1.5-1.5M6.5 13.5 8 12l1.5 1.5', levels: ['≥ 15 cm', '≥ 30 cm', '≥ 50 cm', '≥ 80 cm'] },
  { id: 'freezing', label: 'Glatteis', icon: 'M8 1.5C6.5 4.5 5 6 5 7.8a3 3 0 0 0 6 0C11 6 9.5 4.5 8 1.5zM2 13.5h12M4 13.5l-1.5 1.5M8 13.5 6.5 15M12 13.5 10.5 15', levels: [null, 'gefrierender Regen', 'gefrierender Regen ≥ 3 h', null] },
  { id: 'hail', label: 'Graupel/Hagel', icon: 'M5 5.5a2 2 0 1 0 0 .01M11 5.5a2 2 0 1 0 0 .01M8 11a2 2 0 1 0 0 .01', levels: ['Graupel/Eiskörner', null, 'Hagel', null] },
  { id: 'thunder', label: 'Gewitterpotenzial', icon: 'M9.5 1.5 4 9h4l-1.5 5.5L12 7H8z', levels: ['CAPE ≥ 500 J/kg mit Regen', 'CAPE ≥ 1000 J/kg mit Regen', 'CAPE ≥ 2000 J/kg mit Regen', null] },
  { id: 'temp', label: 'Hitze/Kälte', icon: 'M8 2v8M6.5 3.5v6.6a2.6 2.6 0 1 0 3 0V3.5a1.5 1.5 0 0 0-3 0z', levels: ['Hitze ≥ 30 °C', 'Hitze ≥ 35 °C', null, null] },
]
const SIGWX_COLD_LEVELS = ['Kälte ≤ −15 °C', 'Kälte ≤ −20 °C']

/** Farben der Warnstufen (Meteoalarm-Reihe), Index = Stufe; 0 durchsichtig. */
export const SIGWX_CLASSES: PtypeClass[] = [
  { label: 'keine', color: '#000000', alpha: 0 },
  // Gelb kräftiger: halbtransparent über der dunklen Grundkarte wurde es olivbraun
  { label: 'gelb', color: '#ffe01a', alpha: 0.72 },
  { label: 'orange', color: '#ff8a1f', alpha: 0.75 },
  { label: 'rot', color: '#ee2a32', alpha: 0.8 },
  { label: 'violett', color: '#b04ae6', alpha: 0.85 },
]

/** Stufe 0–4 einer Gefahr aus dem Bitfeld (Kälte-Bit herausgerechnet). */
export function sigwxLevel(bits: number, hazard: number): number {
  const v = (bits >>> (3 * hazard)) & 7
  return hazard === SIGWX_TEMP ? v & 3 : v
}
const SIGWX_TEMP = 7

/** Höchste Stufe aller Gefahren. */
export function sigwxMaxLevel(bits: number): number {
  let m = 0
  for (let h = 0; h < SIGWX_HAZARDS.length; h++) m = Math.max(m, sigwxLevel(bits, h))
  return m
}

export interface SigwxEntry {
  hazard: number
  level: number
  label: string
  text: string
}

/** Alle Gefahren eines Bitfelds, die schwerste zuerst. */
export function sigwxEntries(bits: number): SigwxEntry[] {
  const out: SigwxEntry[] = []
  SIGWX_HAZARDS.forEach((h, i) => {
    const level = sigwxLevel(bits, i)
    if (!level) return
    const cold = i === SIGWX_TEMP && ((bits >>> (3 * i)) & 4) !== 0
    const text = (cold ? SIGWX_COLD_LEVELS[level - 1] : h.levels[level - 1]) ?? ''
    out.push({ hazard: i, level, label: cold ? 'Kälte' : h.id === 'temp' ? 'Hitze' : h.label, text })
  })
  return out.sort((a, b) => b.level - a.level || a.hazard - b.hazard)
}

/** Gefahren am Punkt (nächster Gitterpunkt), leer ohne Feld/außerhalb. */
export function sampleSigwx(f: GlobeField, lat: number, lon: number): SigwxEntry[] | null {
  if (!f.bits) return null
  const gx = gridX(f.grid, lon)
  const gy = gridY(f.grid, lat)
  if (gx == null || gy == null) return null
  const i = Math.round(gx) % f.grid.ni
  const j = Math.min(f.grid.nj - 1, Math.round(gy))
  return sigwxEntries(f.bits[j * f.grid.ni + i])
}

/** Ortstag (Europe/Vienna) eines Termins als Schlüssel „JJJJ-MM-TT". */
export function viennaDay(ms: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
}

export interface GlobeVariable {
  id: GlobeVarId
  label: string
  /** Erklärung im Tooltip der Auswahl. */
  title: string
  scale: ColorScale
  /** Nachkommastellen der Werteanzeige am Zeiger. */
  /**
   * Nachkommastellen der WERTEANZEIGE. Ganze Zahlen überall (auf Wunsch —
   * 12,3 °C täuscht eine Genauigkeit vor, die ein Modellgitter nicht hat),
   * außer Niederschlag (0,3 mm/h ist eine andere Aussage als „0") und
   * Wellenhöhe (0,4 m gegen 1,4 m).
   */
  decimals: number
  /** Jede wievielte Stufe der Legende beschriftet wird. */
  legendEvery: number
  /**
   * Statt jedes n-ten Bands die WERTE beschriften, die ein Vielfaches davon
   * sind — bei Bändern, die nicht auf einer runden Zahl beginnen (Temperatur
   * ab −56 °C), stünde sonst −56, −51, −46 … in der Legende.
   */
  legendMultiple?: number
  group: GlobeGroup
  /**
   * 'rgb3': drei Größen in einem Bild (Wolkenschichten), eigene Einfärbung
   * und Legende — `scale` gilt dann nicht.
   * 'phase': Niederschlagssumme, je Pixel als Regen (`scale`) oder Schnee
   * (`PHASE_SNOW_SCALE`) gefärbt, je nachdem ob das ECHTE Gelände über der
   * Höhe liegt, über der die Summe überwiegend Schnee war (`encoding: 'phase'`).
   * 'category': Klassen statt Messwert (Niederschlagsart), Farben aus
   * `PTYPE_CLASSES`, abgetastet am NÄCHSTEN Gitterpunkt — `scale` gilt nicht.
   */
  kind?: 'rgb3' | 'phase' | 'category' | 'sigwx'
}

/**
 * Temperatur GLOBAL, in 1-K-BÄNDERN mit Ankerfarben alle 4 K (−56 … 52 °C).
 *
 * Vorher waren es 2-K-Bänder aus Ankern im 8-K-Abstand (die der Feld-Karte):
 * zwei benachbarte Bänder unterschieden sich nur um ein Viertel zweier Anker,
 * und eine normale europäische 850-hPa-Lage (−8 … +15 °C) stand fast
 * vollständig in EINEM Türkis-Grün (gemeldet, im Bild nachgestellt). Jetzt
 * wechselt der Farbton doppelt so schnell und die Bänder sind halb so
 * breit. Am Nullpunkt kippt die Farbe von Cyan nach Grün. Das kalte Ende
 * wird HELLER (Eis statt noch mehr Violett), das warme dunkler.
 * Gilt für T2m UND T850 — dieselbe Farbe heißt in beiden dieselbe
 * Temperatur.
 */
/** Abdunkeln jedes zweiten 1-K-Bands (siehe `alternateShade`). NICHT senken: 0,05 (2026-12-16 probiert) unterschreitet den Mindestabstand benachbarter Bänder im Test. */
const TEMP_SHADE = 0.1
/** Sättigung der Temperaturrampe ×1,2 — „eine Spur knalliger" (auf Wunsch). */
const TEMP_VIVID = 1.2
const TEMP_FINE_ANCHORS = [
  '#fbf8fe', // −56
  '#f0e7f8', // −52
  '#e2d2f0', // −48
  '#d1bae6', // −44
  '#bea0db', // −40
  '#a985cf', // −36
  '#936bc1', // −32
  '#7c52b1', // −28
  '#663e9f', // −24
  '#4f3fae', // −20
  '#3c54c6', // −16
  '#2e71dc', // −12
  '#2d92e7', // −8
  '#39b4de', // −4
  '#2fae80', //  0
  '#5cc35a', //  4
  '#9bd34e', //  8
  '#d2de48', // 12
  '#f5d840', // 16
  '#f7b237', // 20
  '#f38a2f', // 24
  '#e85f29', // 28
  '#d4332b', // 32
  '#a8203c', // 36
  '#7c1752', // 40
  '#5a145e', // 44
  '#3d1150', // 48
  '#2a0a38', // 52
]
const GLOBAL_TEMP: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  // 28 Anker im 4-K-Abstand von −56 bis 52 → 109 Bänder à 1 K; jedes zweite
  // leicht abgedunkelt, damit jedes Grad als Stufe zu sehen ist
  stops: bands(-56, 1, alternateShade(saturate(lerpRamp(TEMP_FINE_ANCHORS, 109), TEMP_VIVID), TEMP_SHADE)),
}

/**
 * T850 MIT GESTAUCHTEM KALTEN ENDE (auf Wunsch, 2026-11-23): in 850 hPa ist
 * −10 °C für Mitteleuropa schon sehr kalt, −20 °C eine Ausnahmelage. Mit der
 * Bodenrampe lag beides noch im Blau, Lila begann erst bei −24. Hier bleibt
 * es bis −8 BLAU (−8 … −6 dunkelblau), ab −9 kippt es ins Lila, −10 ist
 * Lila, −20 hellviolett, darunter verblasst es gegen Weiß. Die Anker stehen
 * je GRAD (nicht im 4-K-Raster), damit der Farbwechsel genau dort liegt — die
 * erste Fassung mit 4-K-Ankern mischte −7/−6 schon violett ein (gemeldet).
 * Ab 0 °C identisch mit `GLOBAL_TEMP`.
 */
const T850_COLD_ANCHORS: [number, string][] = [
  [-56, '#fdfbff'],
  [-40, '#ece0f6'],
  [-30, '#d9c4ec'],
  [-20, '#b08cd3'], // hellviolett
  [-14, '#9068c2'],
  [-10, '#7448b2'], // Lila
  [-9, '#5a3fa8'],
  [-8, '#22339a'], // dunkelblau
  [-7, '#3150c8'],
  [-6, '#2c56c2'],
  [-5, '#3576e8'],
  [-4, '#2b84e4'],
  [-2, '#2d9be6'],
  [-1, '#35acdf'],
]
const T850_TEMP: ColorScale = {
  ...GLOBAL_TEMP,
  stops: bands(
    -56,
    1,
    alternateShade(
      saturate(
        lerpRamp(TEMP_FINE_ANCHORS, 109).map((c, i) => {
          const v = -56 + i
          if (v >= 0) return c
          const k = T850_COLD_ANCHORS.findIndex(([av]) => av > v)
          if (k < 0) return T850_COLD_ANCHORS[T850_COLD_ANCHORS.length - 1][1]
          const [v0, c0] = T850_COLD_ANCHORS[k - 1]
          const [v1, c1] = T850_COLD_ANCHORS[k]
          return lerpRamp([c0, c1], v1 - v0 + 1)[v - v0]
        }),
        TEMP_VIVID,
      ),
      TEMP_SHADE,
    ),
  ),
}

/** 500-hPa-Geopotential: 480 … 600 gpdm in 4-gpdm-Bändern, kalt (Trog) → warm (Rücken). */
/**
 * Gesamtbewölkung in GRAUSTUFEN, wolkenlos HELL, bedeckt DUNKEL — dieselbe
 * Leserichtung wie im klassischen Meteogramm („SONNIG = HELL, BEDECKT =
 * DUNKEL"): die Fläche zeigt, wie der Himmel aussieht. Die vorherige Skala
 * (bedeckt weiß, wolkenlos durchsichtig) las sich umgekehrt. Das dunkle Ende
 * bleibt ÜBER der Kartenfarbe (#131418), sonst wäre „bedeckt" von „außerhalb
 * des Modellgebiets" nicht zu unterscheiden.
 */
const TCC_GREY: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(0, 10, lerpRamp(['#e4e5e7', '#2e3033'], 11)),
}

/**
 * MEER (nur ECMWF, Wellenmodell WAM). Über Land gibt es keinen Wert, dort
 * bleibt die Karte durchsichtig — Land und Meer trennen sich von selbst.
 * Wellenhöhe: ruhige See dunkelblau, ab ~2,5 m warm, Sturmsee magenta; die
 * Stufen sind unten fein (25 cm), weil dort entschieden wird, ob man baden
 * oder segeln kann.
 */
const WAVE_STEPS = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 12]
const WAVE_COLORS = lerpRamp(
  ['#123a6e', '#1f6fb0', '#2fa6c4', '#5cc8a8', '#b5df6a', '#f2d24b', '#f39a35', '#e0532a', '#b9265a', '#7c1a7a'],
  WAVE_STEPS.length,
)
const WAVE_HEIGHT: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: WAVE_STEPS.map((value, i) => ({ value, color: WAVE_COLORS[i] })),
}
/** Peak-Periode: kurze Windsee violett/blau, lange Dünung gelb/orange. */
const WAVE_PERIOD: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(0, 2, lerpRamp(['#2b1a4f', '#3c3f9a', '#2f7fb8', '#35b0a0', '#9fd36a', '#f2d24b', '#f08a3a'], 11)),
}
/**
 * Wassertemperatur von −2 bis 32 °C, UNGLEICH gestuft: kalt in 2 K, mittel in
 * 1 K, ab 26 °C in 0,5 K. Mit gleichmäßigen 1-K-Bändern lagen die ganzen
 * Tropen in zwei, drei Rottönen — ob das Meer vor Phuket 28 oder 30 °C hat,
 * war nicht ablesbar, und genau das fragt man beim Badeurlaub. Die Farbe
 * folgt dem RANG der Stufe, nicht dem Wert: so bekommt der warme Bereich
 * einen großen Teil der Rampe.
 */
const SEA_TEMP_STEPS = [
  ...Array.from({ length: 9 }, (_, i) => -2 + 2 * i), // −2 … 14
  ...Array.from({ length: 10 }, (_, i) => 16 + i), // 16 … 25
  ...Array.from({ length: 13 }, (_, i) => 26 + 0.5 * i), // 26 … 32
]
const SEA_TEMP_COLORS = lerpRamp(
  ['#3b2d7a', '#2f5fae', '#2d9cc0', '#3fbf9c', '#a6d65c', '#f2d24b', '#f39a35', '#e0532a', '#c22a4a', '#8e1a5e', '#5a1060'],
  SEA_TEMP_STEPS.length,
)
const SEA_TEMP: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: SEA_TEMP_STEPS.map((value, i) => ({ value, color: SEA_TEMP_COLORS[i] })),
}

/**
 * Höhenwind 300 hPa (Strahlstrom) in km/h. Unter 50 km/h DURCHSICHTIG — in
 * der Höhe ist das schwacher Wind, und eine durchgehend gefärbte Kugel
 * verdeckte genau das Band, um das es geht (bis 2026-11-02 ab 70 km/h, auf
 * Wunsch tiefer: über Mitteleuropa liegen die Randbereiche des Strahlstroms
 * oft zwischen 50 und 70). Eigene kühle Rampe (hellblau →
 * violett → magenta → gelb im Kern), damit die Karte nicht mit dem 10-m-Wind
 * verwechselt wird, dessen Skala bei 130 km/h schon endet.
 */
const JET_STEPS = [50, 70, 90, 110, 130, 150, 170, 190, 210, 240, 270, 300, 340]
const JET_COLORS = lerpRamp(
  ['#cfe9f3', '#9fd3ea', '#5aa7dd', '#3b6fd0', '#5a46c0', '#8a3bb5', '#b8379e', '#d8457a', '#ea7458', '#f2a646', '#f6d84c'],
  JET_STEPS.length,
)
const JET: ColorScale = {
  kind: 'stepped',
  belowMin: 'transparent',
  stops: JET_STEPS.map((value, i) => ({ value, color: JET_COLORS[i] })),
}

const GH500: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(480, 4, lerpRamp(TEMP_ANCHORS, 31)),
}

/**
 * Relative Topografie 500/1000 hPa: die Farbtabelle von wetter3.de (auf
 * Wunsch 2026-12-08, Farben Pixel für Pixel aus deren Legende gelesen):
 * 4-gpdm-Stufen von 480 bis 600, darunter dunkles Violett, darüber Weinrot —
 * kalt violett/blau, warm gelb/rot, wie man es von dort gewohnt ist. Die
 * Schichtdicke IST ein Maß für die Mitteltemperatur der unteren
 * Troposphäre (4 gpdm ≈ 2 K). Von `MAP_VIVID` ausgenommen (`VIVID_EXEMPT`),
 * sonst stimmten die Farben nicht mehr.
 */
const RELTOP_W3 = [
  '#640064', // < 480
  '#820082', '#a000a0', '#c800c8', '#fa00fe', '#d200fe', '#aa00fe', '#8200fe', '#5a00fe', // 480 … 508
  '#0032fe', '#0064fe', '#0096fe', '#00c8fe', '#0ae6f0', '#28e6a0', '#46e678', '#64e650', // 512 … 540
  '#82f028', '#a0fa00', '#fefe00', '#fee100', '#fec800', '#feaf00', '#fe9600', '#e67d00', // 544 … 572
  '#e66400', '#dc4b1e', '#c8321e', '#b4191e', '#aa001e', '#b40032', // 576 … 596
  '#c80064', // ≥ 600
]
const RELTOP: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(476, 4, RELTOP_W3),
}

/** θe 2 m (K): 2-K-Bänder auf der Temperaturrampe, jedes zweite abgedunkelt wie bei T2m */
const THETAE: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(270, 2, alternateShade(saturate(lerpRamp(TEMP_FINE_ANCHORS.slice(6, 26), 40), TEMP_VIVID), TEMP_SHADE)),
}

/**
 * Niederschlagssumme seit Laufbeginn (mm): dieselbe Leserichtung wie die
 * Rate (blau → grün → gelb → rot → violett), aber Stufen für Summen über
 * Tage. Unter 1 mm durchsichtig — sonst färbte jeder Nieselhauch der
 * letzten zwei Wochen die ganze Kugel.
 *
 * DIE ERSTEN 15 mm IN SIEBEN DEUTLICH GETRENNTEN STUFEN, von Hand gesetzt
 * (auf Wunsch): vorher lagen 1, 2 und 5 mm auf einer interpolierten Rampe in
 * drei kaum unterscheidbaren Blautönen — genau der Bereich, in dem ein
 * gewöhnlicher Regentag liegt. Jetzt hellblau → dunkelblau bis 7 mm, Grün ab
 * 10, Gelb ab 20; darüber die bisherige Folge.
 */
const PRECIP_SUM_STEPS = [1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200, 300, 500]
const PRECIP_SUM_COLORS = [
  '#c6e6fb', '#8ec9f2', '#57a6e6', '#2b7bd6', '#1d4fae',
  '#2f9e5c', '#86c544',
  '#ecd94a', '#f3a63b', '#e9682d', '#cf2f2c', '#a01d55', '#7c1a7a', '#a35ccc', '#c9a3e6', '#e3d0f4', '#ffffff',
]
/** 12/24-h-Summen: dieselben 20 Farben wie der Niederschlag, gröbere Stufen */
const PRECIP_24H = precipScale([0.1, 0.3, 0.6, 1, 2, 3, 5, 7, 10, 15, 20, 25, 30, 40, 50, 70, 100, 150, 200, 300])

const PRECIP_SUM: ColorScale = {
  kind: 'stepped',
  stops: PRECIP_SUM_STEPS.map((value, i) => ({ value, color: PRECIP_SUM_COLORS[i] })),
}

/**
 * CAPE (J/kg): die Skala der Feld-Karte endet bei 3000, in den Tropen und
 * im Mittleren Westen stehen 4000–6000 — dort oben zwei Stufen mehr. Unter
 * 100 J/kg durchsichtig: das ist keine Labilität, über die man spricht.
 */
const CAPE: ColorScale = {
  kind: 'stepped',
  stops: [...COLOR_SCALES.cape.stops, { value: 4000, color: '#ffc8e2' }, { value: 5000, color: '#fff0f7' }],
}

/**
 * Relative Feuchte 700 hPa in der Manier der Höhenwetterkarten: erst ab
 * 50 % eingefärbt, ab 70 % kräftig — die feuchten Bänder sind Fronten und
 * Aufgleitbewölkung, die trockenen (durchsichtig) Absinkzonen hinter dem Trog.
 */
const RH700_COLORS = ['#2b4a3a', '#2f6b4a', '#2f8f57', '#3fb36a', '#7fd37f', '#c4ecb0']
const RH700: ColorScale = {
  kind: 'stepped',
  stops: [50, 60, 70, 80, 90, 95].map((value, i) => ({ value, color: RH700_COLORS[i] })),
}

/** Niederschlagbares Wasser (mm): trocken ocker → feucht blau → tropisch violett, 5-mm-Bänder. */
const TCWV: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(
    0,
    5,
    lerpRamp(['#5a4326', '#a07a3c', '#d6c27a', '#8fcf8a', '#3fb3a3', '#2f86c6', '#3a52b5', '#6a3aa8', '#a63aa0'], 15),
  ),
}

/** Schneehöhe (cm): unter 1 cm durchsichtig, dann weiß-bläulich bis tiefblau — Atlas-Manier. */
const SNOW_STEPS = [1, 5, 10, 20, 30, 50, 75, 100, 150, 200, 300, 500]
const SNOW_COLORS = lerpRamp(['#eef4fb', '#c6dcf2', '#93bde6', '#5e98d6', '#3a6fc0', '#3a4aa0', '#5a2f8a'], SNOW_STEPS.length)
const SNOW: ColorScale = {
  kind: 'stepped',
  stops: SNOW_STEPS.map((value, i) => ({ value, color: SNOW_COLORS[i] })),
}

/**
 * Neuschnee seit Laufbeginn (cm): unter 1 cm durchsichtig, die ersten 20 cm
 * in getrennten Stufen (dort fällt die Entscheidung „liegen bleiben,
 * Räumdienst, Verkehr"), darüber gröber bis 150 cm. Eigene Rampe von Weiß
 * über Hellblau nach Violett, damit sie sich von der Schneehöhe absetzt.
 */
const NEWSNOW_STEPS = [1, 2, 5, 10, 15, 20, 30, 50, 75, 100, 150]
const NEWSNOW_COLORS = lerpRamp(['#f4f8fd', '#bfe0f5', '#7cc0ec', '#3d8fdb', '#4f5fc8', '#7a3fb4', '#a8329a'], NEWSNOW_STEPS.length)
const NEWSNOW: ColorScale = {
  kind: 'stepped',
  stops: NEWSNOW_STEPS.map((value, i) => ({ value, color: NEWSNOW_COLORS[i] })),
}

/** Nur damit `scale` gesetzt ist: die Niederschlagsart färbt über `PTYPE_CLASSES` (`kind: 'category'`). */
const PTYPE_DUMMY_SCALE: ColorScale = {
  kind: 'stepped',
  stops: PTYPE_CLASSES.slice(1).map((c, i) => ({ value: i + 1, color: c.color })),
}

/** Nullgradgrenze (m über NN): 0 … 5000 in 250-m-Bändern, tief = kalt (blau), hoch = warm (rot). */
const HZEROCL: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(0, 250, lerpRamp(TEMP_ANCHORS.slice(1), 21)),
}

/**
 * Temperatur der OBEREN Troposphäre (300/250/200 hPa): −84 … −20 °C in 1-K-Bändern auf
 * derselben Rampe. Mit `GLOBAL_TEMP` (ab −56 °C) lägen diese Flächen fast ganz im
 * untersten, geklemmten Band — dieselbe Farbe heißt hier deshalb NICHT dieselbe
 * Temperatur wie am Boden, die Legende sagt welche.
 */
const UPPER_TEMP: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(-84, 1, alternateShade(saturate(lerpRamp(TEMP_FINE_ANCHORS.slice(0, 22), 65), TEMP_VIVID), TEMP_SHADE)),
}

/**
 * Clear-Air-Turbulenz, Ellrod-Index TI1 (1e-7 s⁻²). Ellrods Schwellen (4/8/12 für leicht/
 * mäßig/schwer) gelten für grobe Gitter; auf 0,25° liegen die Werte höher (gemessen am
 * 12-UTC-Lauf vom 09.12.2026: Median 2, 9 % der Erde ≥ 8, 1 % ≥ 20). Deshalb ab 6
 * eingefärbt, gelb → orange → rot → violett. NICHT gegen Pilotenmeldungen geeicht.
 */
const CAT_SCALE: ColorScale = {
  kind: 'stepped',
  stops: [
    { value: 6, color: '#f2e15a' },
    { value: 9, color: '#f4b23e' },
    { value: 12, color: '#ee7a2e' },
    { value: 16, color: '#dc3a2c' },
    { value: 20, color: '#b01e5c' },
    { value: 28, color: '#8a2a9e' },
  ],
}

/**
 * Vereisungspotential 0–100: ab 30 eingefärbt, hell- → tiefblau. Bewusst OHNE Signalfarbe am
 * oberen Ende: in jeder Wolke bei −2 … −12 °C steht der Index auf 100, im Winter also über
 * halben Kontinenten (12-UTC-Lauf 09.12.2026: 30 % der Erde ≥ 50) — violett schrie das
 * ganze Osteuropa an.
 */
const ICING_SCALE: ColorScale = {
  kind: 'stepped',
  stops: [
    { value: 30, color: '#cde8f5' },
    { value: 50, color: '#94cbe9' },
    { value: 70, color: '#5aa3dc' },
    { value: 85, color: '#3672c4' },
    { value: 95, color: '#2a4ea6' },
  ],
}

/** Ungefähre Höhe der Druckflächen in der Standardatmosphäre, für die Erklärungen. */
const LEVEL_HEIGHT: Record<PressureLevel, string> = {
  1000: '~100 m', 950: '~500 m', 925: '~750 m', 850: '~1500 m', 700: '~3000 m',
  500: '~5500 m', 300: '~9000 m', 250: '~10.500 m', 200: '~12.000 m',
}
const LEVEL_NOTE: Partial<Record<PressureLevel, string>> = {
  1000: ' Liegt über Land oft UNTER dem Gelände und ist dort vom Modell extrapoliert.',
  950: ' Über den Alpen und Hochland unter dem Gelände, dort extrapoliert.',
  925: ' Über den Alpen und Hochland unter dem Gelände, dort extrapoliert.',
  850: ' Die Luftmasse ohne die bodennahe Grenzschicht. Über Hochland (Tibet, Anden, Antarktis) liegt die Fläche UNTER dem Gelände und ist vom Modell extrapoliert.',
  700: ' Über den Alpen die Luftmasse oberhalb der Täler.',
  500: ' Mittlere Troposphäre, Höhenkaltluft und Tröge.',
}

/**
 * Temperatur auf den Druckflächen (die Liste der Modelle steht in deren meta.json — welche
 * Fläche ein Modell nicht hat, ist in der Auswahl gesperrt bzw. in den Panels ausgeblendet).
 */
const TEMP_LEVEL_VARS: GlobeVariable[] = PRESSURE_LEVELS.map((p) => ({
  id: `t${p}` as GlobeVarId,
  group: 'Temperatur & Luftmasse',
  label: `Temperatur ${p} hPa`,
  title:
    `Temperatur auf ${p} hPa (${LEVEL_HEIGHT[p]}).${LEVEL_NOTE[p] ?? ''}` +
    (p <= 300 ? ' Eigene Farbskala −84 … −20 °C (die Bodenskala endet bei −56 °C).' : ''),
  scale: p <= 300 ? UPPER_TEMP : p === 850 ? T850_TEMP : GLOBAL_TEMP,
  decimals: 0,
  legendEvery: 5,
  legendMultiple: 10,
}))

/**
 * θe 850 IN °C (auf Wunsch, 2026-11-23): dieselben Farben wie `THETAE`, nur
 * auf der Celsius-Achse (270 K ≈ −3 °C → Bänder ab −4 °C, die Verschiebung um
 * 0,85 K ist unsichtbar). Die Daten bleiben im Ingest und in R2 in K;
 * umgerechnet wird beim Laden der Meta (`metaToDisplayUnits`).
 */
const THETAE850_C: ColorScale = {
  kind: 'stepped',
  belowMin: 'clamp',
  stops: bands(-4, 2, alternateShade(saturate(lerpRamp(TEMP_FINE_ANCHORS.slice(6, 26), 40), TEMP_VIVID), TEMP_SHADE)),
}

/** Größen, die in K gespeichert und in °C angezeigt werden. */
const SHOW_IN_CELSIUS: ReadonlySet<string> = new Set(['thetae850'])

/**
 * Meta auf die ANZEIGE-Einheit umstellen: bei K → °C nur den Basiswert `lo`
 * verschieben — Kacheln, Isolinien und Werteanzeige rechnen alle mit
 * `lo + code · step`, damit stimmen sie ohne weitere Stelle.
 */
export function metaToDisplayUnits(meta: GlobeMeta): GlobeMeta {
  const variables = { ...meta.variables }
  for (const id of SHOW_IN_CELSIUS) {
    const vm = variables[id as GlobeVarId]
    if (vm?.unit === 'K') variables[id as GlobeVarId] = { ...vm, lo: vm.lo - 273.15, unit: '°C' }
  }
  const precip = variables.precip
  if (precip?.intervals) {
    for (const [id, hours] of Object.entries(PRECIP_ACCUM) as [GlobeVarId, number][]) {
      const steps = precip.steps.filter((s) => precipAccumParts(precip, s, hours) != null)
      if (steps.length) variables[id] = { lo: 0, step: ACCUM_CODE_STEP, unit: 'mm', steps, intervals: steps.map(() => hours) }
    }
  }
  return { ...meta, variables }
}

/**
 * NIEDERSCHLAG ÜBER 6/12/24 STUNDEN, abgeleitet (seit 2026-12-10, für den
 * Vergleich mit den SYNOP-Meldungen): die Modelle liefern den Niederschlag
 * nur je Intervall (IFS 3 h, ab +144 h 6 h; ICON 1 h). Die Summe bis zum
 * Termin entsteht im Kachel-Worker aus den Intervallen, die den Zeitraum
 * LÜCKENLOS füllen (`precipAccumParts`) — es gibt sie nur zu Terminen, an
 * denen das geht, also nicht vor Laufbeginn + Zeitraum und nicht über
 * Stichproben-Lücken (ICON-EU ab +78 h). Höchstens `ACCUM_MAX_PARTS` Felder,
 * sonst würde eine 24-h-Summe aus 24 Stundenfeldern zusammengesetzt.
 */
export const PRECIP_ACCUM: Partial<Record<GlobeVarId, number>> = { precip6: 6, precip12: 12, precip24: 24 }
const ACCUM_MAX_PARTS = 8
/** Speicherstufe der Summe (mm) — 65.535 Codes reichen damit bis ~3.000 mm */
export const ACCUM_CODE_STEP = 0.05

export function isPrecipAccum(id: string): boolean {
  return (PRECIP_ACCUM as Record<string, number | undefined>)[id] != null
}

/** Schritte der Niederschlagsintervalle, die (T − hours, T] genau füllen, oder null. */
export function precipAccumParts(vm: GlobeVarMeta, step: number, hours: number): number[] | null {
  if (!vm.intervals) return null
  const parts: number[] = []
  let boundary = step
  while (boundary > step - hours) {
    const i = vm.steps.indexOf(boundary)
    if (i < 0) return null
    parts.push(boundary)
    if (parts.length > ACCUM_MAX_PARTS) return null
    boundary -= vm.intervals[i]
  }
  return boundary === step - hours ? parts : null
}

/** θe 850 hPa — die klassische Höhenkarte der Luftmassen (seit 2026-11-15, alle Modelle). */
const THETAE850_VAR: GlobeVariable = {
  id: 'thetae850',
  group: 'Temperatur & Luftmasse',
  label: 'θe 850 hPa',
  title:
    'Äquivalentpotentielle Temperatur auf 850 hPa (~1500 m) in °C, aus Temperatur und relativer Feuchte der Fläche (Bolton 1980): warm UND feucht ergibt hohe Werte. θe bleibt bei trockener wie feuchter Hebung erhalten und markiert deshalb Luftmassen — enge Abstände der Farbstufen sind Luftmassengrenzen (Fronten), Zungen hoher Werte feuchtwarme Zufuhr. Über Hochland liegt die Fläche unter dem Gelände und ist extrapoliert.',
  scale: THETAE850_C,
  decimals: 0,
  legendEvery: 5,
}

const WIND_LEVEL_TITLE: Partial<Record<PressureLevel, string>> = {
  850: 'oberhalb der Reibung am Boden; die Strömung, mit der die Luftmassen ziehen.',
  700: 'Anströmung des Alpenkamms.',
  500: 'Steuerungsströmung der Tiefs und Gewitter.',
  300: 'der Strahlstrom (Jetstream), darüber das Geopotential derselben Fläche als Linien (statt 500 hPa).',
  250: 'Höhe des Strahlstroms (Jetstream) in den mittleren Breiten.',
  200: 'Strahlstrom, vor allem der subtropische.',
}

/**
 * Wind auf den Druckflächen. Bis 700 hPa auf der Skala des Bodenwinds, ab 500 hPa auf
 * der Strahlstromskala (unter 50 km/h durchsichtig) — dort ist der Wind ein Vielfaches.
 */
const WIND_LEVEL_VARS: GlobeVariable[] = PRESSURE_LEVELS.map((p) => ({
  id: `wind${p}` as GlobeVarId,
  group: 'Wind',
  label: p === 300 ? 'Höhenwind + Geopotential 300 hPa' : `Wind ${p} hPa`,
  title:
    `Windgeschwindigkeit auf ${p} hPa (${LEVEL_HEIGHT[p]}) in km/h${WIND_LEVEL_TITLE[p] ? ' — ' + WIND_LEVEL_TITLE[p] : '.'}` +
    (p <= 500 ? ' Unter 50 km/h nicht eingefärbt.' : '') +
    (p >= 925 ? ' Über Land oft unter dem Gelände und dort extrapoliert.' : '') +
    ' Windpartikel und Windfiedern zeigen die Strömung DIESER Fläche, nicht den Bodenwind.',
  scale: p <= 500 ? JET : COLOR_SCALES.wind_speed_10m,
  decimals: 0,
  legendEvery: p <= 500 ? 2 : 3,
}))

/**
 * Flugwetter-Größen (seit 2026-12-09, nur IFS 0,25°, `scripts/aviation_fields.py`) — eine
 * DIAGNOSE aus den Druckflächen, keine amtliche Vorhersage (WAFS-Gitter sind nicht frei).
 */
const AVIATION_VARS: GlobeVariable[] = [
  {
    id: 'cat',
    group: 'Luftfahrt',
    label: 'Turbulenz CAT FL300–390 (nur IFS)',
    title:
      'Clear-Air-Turbulenz nach Ellrod (TI1, 1e-7 s⁻²): vertikale Windscherung mal Deformation plus Konvergenz, größter Wert der Schichten 300/250 und 250/200 hPa. Ein Hinweis auf Scherzonen am Strahlstrom, KEINE geeichte Turbulenzvorhersage. Unter 6 nicht eingefärbt.',
    scale: CAT_SCALE,
    decimals: 0,
    legendEvery: 1,
  },
  {
    id: 'icing',
    group: 'Luftfahrt',
    label: 'Vereisung FL050–180 (nur IFS)',
    title:
      'Vereisungspotential 0–100 aus Temperatur und relativer Feuchte auf 850/700/600/500 hPa, größter Wert: voll bei −2 bis −12 °C und ≥ 95 % rF, 0 bei 0 °C, unter −20 °C oder unter 65 % rF. Feuchte als Wolkenanzeiger, kein Flüssigwassergehalt — eine Diagnose, keine Vereisungsvorhersage. Unter 30 nicht eingefärbt.',
    scale: ICING_SCALE,
    decimals: 0,
    legendEvery: 1,
  },
  {
    id: 'cb',
    group: 'Luftfahrt',
    label: 'Gewitter / CB (nur IFS)',
    title:
      'MU-CAPE (J/kg) nur dort, wo es im Zeitschritt auch regnet (≥ 0,3 mm/h) — Labilität, die tatsächlich in Konvektion umgesetzt wird; Anzeiger für Cumulonimben. Unter 100 J/kg nicht eingefärbt.',
    scale: CAPE,
    decimals: 0,
    legendEvery: 2,
  },
]

export const GLOBE_VARIABLES: GlobeVariable[] = [
  {
    id: 't2m',
    group: 'Temperatur & Luftmasse',
    label: 'Temperatur 2 m',
    title: 'Lufttemperatur in 2 m Höhe (°C)',
    scale: GLOBAL_TEMP,
    decimals: 0,
    legendEvery: 5,
    legendMultiple: 10,
  },
  ...TEMP_LEVEL_VARS,
  THETAE850_VAR,
  {
    id: 'gh500',
    group: 'Druck & Höhe',
    label: 'Geopotential 500 hPa',
    title: 'Höhe der 500-hPa-Fläche in geopotentiellen Dekametern — Tröge (niedrig) und Rücken (hoch) der Höhenströmung',
    scale: GH500,
    decimals: 0,
    legendEvery: 5,
  },
  {
    id: 'reltop',
    group: 'Temperatur & Luftmasse',
    label: 'Relative Topografie 500/1000 hPa',
    title:
      'Schichtdicke zwischen 1000 und 500 hPa in gpdm — proportional zur Mitteltemperatur der unteren Troposphäre (1 gpdm ≈ 0,5 K): zeigt Kalt- und Warmluftmassen ohne die bodennahe Grenzschicht. Über Hochland liegt 1000 hPa unter dem Gelände und ist vom Modell extrapoliert.',
    scale: RELTOP,
    decimals: 0,
    legendEvery: 4,
    legendMultiple: 16,
  },
  {
    id: 'msl',
    group: 'Druck & Höhe',
    label: 'Luftdruck (MSL)',
    title: 'Auf Meereshöhe reduzierter Luftdruck (hPa)',
    scale: COLOR_SCALES.pressure_msl,
    decimals: 0,
    legendEvery: 1,
  },
  {
    id: 'precip',
    group: 'Niederschlag & Feuchte',
    label: 'Niederschlag',
    title:
      'Niederschlagsmenge im Intervall bis zum gezeigten Termin (mm). ICON-D2: 1 Stunde; ICON-EU: 1 Stunde, ab +78 h 3 Stunden; IFS: 3 Stunden, ab +144 h 6 Stunden — das jeweilige Intervall steht im Namen, die Farbstufen gelten je Intervall. Bei +0 h gibt es kein Intervall.',
    scale: COLOR_SCALES.precipitation,
    decimals: 1,
    legendEvery: 3,
  },
  ...([6, 12, 24] as const).map(
    (h): GlobeVariable => ({
      id: `precip${h}` as GlobeVarId,
      group: 'Niederschlag & Feuchte',
      label: `Niederschlag ${h} h`,
      title: `Niederschlagsmenge der ${h} Stunden bis zum gezeigten Termin (mm), aus den Intervallen des Modells zusammengezählt — wie die ${h}-stündigen Summen der Wetterstationen. Nur zu Terminen, die der Lauf lückenlos abdeckt (frühestens ${h} h nach Laufbeginn).`,
      scale: h === 6 ? PRECIP_6H : PRECIP_24H,
      decimals: 1,
      legendEvery: 3,
    }),
  ),
  {
    id: 'wind10',
    group: 'Wind',
    label: 'Wind 10 m',
    title: 'Mittlere Windgeschwindigkeit in 10 m Höhe zum Termin (km/h)',
    scale: COLOR_SCALES.wind_speed_10m,
    decimals: 0,
    legendEvery: 2, // jede zweite Stufe: mit der größeren Legendenschrift liefen die Zahlen ineinander
  },
  {
    id: 'gust',
    group: 'Wind',
    label: 'Böen 10 m',
    title:
      'Spitzenböe in 10 m (km/h): der höchste 3-Sekunden-Mittelwert des Winds (WMO-Definition) im Intervall vor dem Termin. ICON-EU/-D2: immer die letzte Stunde. IFS: bis +90 h die letzte Stunde, bis +144 h die letzten 3 Stunden, danach 6 Stunden — das jeweilige Intervall steht in der Legende. Ein längeres Intervall fängt mehr Spitzen ein, die Werte fallen dort tendenziell höher aus.',
    scale: COLOR_SCALES.wind_gusts_10m,
    decimals: 0,
    legendEvery: 2,
  },
  ...WIND_LEVEL_VARS,
  ...AVIATION_VARS,
  {
    id: 'tcc',
    group: 'Wolken & Gewitter',
    label: 'Bewölkung gesamt',
    title: 'Gesamtbedeckung (%) — hell = wolkenlos, dunkel = bedeckt',
    scale: TCC_GREY,
    decimals: 0,
    legendEvery: 2,
  },
  {
    id: 'clouds',
    group: 'Wolken & Gewitter',
    label: 'Wolkenschichten',
    title:
      'Bedeckung je Höhe in Achteln als drei halbtransparente Flächen: hoch = orange/rot, mittel = grün, tief = blau — je mehr Achtel, desto dunkler und deckender (hohe Bewölkung bleibt ein durchsichtiger Schleier). Übereinander gestapelt wie von oben gesehen (tief unten, hoch oben); dünne Schichten bleiben durchscheinend, und auch eine geschlossene Schicht lässt Karte und tiefere Schichten durchscheinen.',
    scale: TCC_GREY,
    decimals: 0,
    legendEvery: 1,
    kind: 'rgb3',
  },
  {
    id: 'td2m',
    group: 'Temperatur & Luftmasse',
    label: 'Taupunkt 2 m',
    title: 'Taupunkt in 2 m (°C) — die Feuchte der Luft als Temperatur: ab ~16 °C schwül, Grundzutat für Gewitter',
    scale: COLOR_SCALES.dew_point_2m,
    decimals: 0,
    legendEvery: 4,
  },
  {
    id: 'hzerocl',
    group: 'Temperatur & Luftmasse',
    label: 'Nullgradgrenze',
    title:
      'Höhe der 0-°C-Fläche in Metern über NN; bei Varda und IFS aus den Druckflächen gerechnet (IFS: oberste Nulldurchquerung, 0 m = Frost bis zum Boden — ECMWF Open Data führt die Größe nicht). Keine Schneefallgrenze — die liegt bei Niederschlag meist einige hundert Meter tiefer.',
    scale: HZEROCL,
    decimals: 0,
    legendEvery: 4,
  },
  {
    id: 'precipsum',
    group: 'Niederschlag & Feuchte',
    label: 'Niederschlag Summe',
    title: 'Aufsummierter Niederschlag seit Laufbeginn bis zum gewählten Termin (mm) — Regen und Schnee als Wasser; unter 1 mm als 0 gespeichert und nicht eingefärbt',
    scale: PRECIP_SUM,
    decimals: 0,
    // jede Stufe beschriftet: die feinen unteren Stufen sind der Grund der Skala
    legendEvery: 1,
  },
  {
    id: 'snow',
    group: 'Niederschlag & Feuchte',
    label: 'Schneehöhe',
    title:
      'Gesamtschneehöhe am Boden (cm). IFS: aus Wasseräquivalent und Schneedichte gerechnet — über Gletschern und Inlandeis führt das Modell eine Rechengröße, keine messbare Schneedecke.',
    scale: SNOW,
    decimals: 0,
    legendEvery: 2,
  },
  {
    id: 'newsnow',
    group: 'Niederschlag & Feuchte',
    label: 'Neuschnee Summe',
    title:
      'Neuschnee seit Laufbeginn bis zum gewählten Termin (cm) — aus dem Schneefall des Modells als Wasserwert, mit der Faustregel 1 mm Wasser ≈ 1 cm Schnee. Bei nassem Schnee liegt real weniger, bei trockenem Pulver mehr; Setzen und Schmelzen am Boden sind nicht abgezogen. Varda führt die Größe nicht.',
    scale: NEWSNOW,
    decimals: 0,
    legendEvery: 1,
  },
  {
    id: 'ptype',
    group: 'Niederschlag & Feuchte',
    label: 'Niederschlagsart',
    title:
      'Schwerste Niederschlagsart der letzten Stunde laut Modell: Regen, Niesel, gefrierender Regen/Niesel (Glatteis), Schneeregen, Schnee, Graupel/Eiskörner, Hagel; blasser = nur zeitweise. Kategorien, nicht interpoliert — jede Zelle zeigt ihre eigene Art. Nur C-LAEF (GeoSphere `pt`).',
    scale: PTYPE_DUMMY_SCALE,
    decimals: 0,
    legendEvery: 1,
    kind: 'category',
  },
  {
    id: 'sigwx',
    group: 'Niederschlag & Feuchte',
    label: 'Signifikantes Wetter (Tag)',
    title:
      'Höchste Warnstufe des ORTSTAGS über alle Gefahren: Böen, Starkregen, Dauerregen, Neuschnee, Glatteis, Graupel/Hagel, Gewitterpotenzial, Hitze/Kälte. Farbe = Stufe (gelb, orange, rot, violett), Symbol = Gefahr, am Zeiger alle Gefahren des Orts. Feste Schwellen, nicht höhenabhängig — Orkanböen am Gipfel zählen. Der Zeitschieber wählt den Tag; am ersten und letzten Tag nur der Teil, den der Lauf abdeckt. Nur C-LAEF.',
    scale: PTYPE_DUMMY_SCALE,
    decimals: 0,
    legendEvery: 1,
    kind: 'sigwx',
  },
  {
    id: 'rh700',
    group: 'Niederschlag & Feuchte',
    label: 'Relative Feuchte 700 hPa',
    title:
      'Relative Feuchte auf 700 hPa (~3 km), erst ab 50 % eingefärbt: feuchte Bänder zeigen Fronten und Aufgleitbewölkung, durchsichtige Flächen trockene Absinkluft',
    scale: RH700,
    decimals: 0,
    legendEvery: 1,
  },
  {
    id: 'tcwv',
    group: 'Niederschlag & Feuchte',
    label: 'Niederschlagbares Wasser',
    title:
      'Wasserdampf der ganzen Luftsäule (mm, = kg/m²) — so viel Wasser käme herunter, kondensierte alles. Zeigt feuchte Luftströme („atmosphärische Flüsse"); über ~40 mm ist Starkregen möglich.',
    scale: TCWV,
    decimals: 0,
    legendEvery: 2,
  },
  {
    id: 'cape',
    group: 'Wolken & Gewitter',
    label: 'CAPE',
    title:
      'Konvektiv verfügbare potentielle Energie (J/kg) — Labilität, kein Gewitter: ohne Auslösung bleibt es ruhig. IFS rechnet das labilste Paket (MU-CAPE), ICON ein Mischschichtpaket (ML-CAPE); IFS-Werte liegen deshalb höher. Unter 100 J/kg nicht eingefärbt, unter 50 J/kg als 0 gespeichert.',
    scale: CAPE,
    decimals: 0,
    legendEvery: 2,
  },
  {
    id: 'swh',
    group: 'Meer',
    label: 'Wellenhöhe (nur IFS)',
    title:
      'Signifikante Wellenhöhe (m) aus dem ECMWF-Wellenmodell — das Mittel des höchsten Drittels der Wellen, Windsee und Dünung zusammen. Einzelne Wellen werden bis etwa doppelt so hoch.',
    scale: WAVE_HEIGHT,
    decimals: 1,
    legendEvery: 2,
  },
  {
    id: 'pp1d',
    group: 'Meer',
    label: 'Wellenperiode (nur IFS)',
    title:
      'Peak-Periode (s): Abstand der energiereichsten Wellen. Unter ~8 s kurze, steile Windsee, über ~12 s lange Dünung aus fernen Sturmgebieten.',
    scale: WAVE_PERIOD,
    decimals: 0,
    legendEvery: 1,
  },
  {
    id: 'sst',
    group: 'Meer',
    label: 'Wassertemperatur (nur IFS)',
    title:
      'Temperatur der Meeresoberfläche (°C) — die Hauttemperatur des Modells über dem Meer, also die oberste Schicht, nicht die Temperatur in Badetiefe. Über Meereis kein Wert.',
    scale: SEA_TEMP,
    decimals: 0,
    legendEvery: 3,
  },
]

/**
 * Größen, bei denen Isobaren, 500-hPa-Linien und Windpartikel beim Wechsel
 * AUSgehen (auf Wunsch): Temperatur-, Niederschlags- und Feuchtefelder sowie
 * CAPE liest man als Fläche, die Liniennetze und die Bewegung darüber lenken
 * nur ab. Wieder einschalten bleibt möglich. Die Relative Topografie bleibt
 * ausgenommen — sie liest man klassisch MIT den 500-hPa-Linien.
 */
export function overlaysOffFor(v: GlobeVariable): boolean {
  if (v.id === 'reltop') return false
  return v.group === 'Temperatur & Luftmasse' || v.group === 'Niederschlag & Feuchte' || v.id === 'cape'
}

/** Vorgabe ist die Relative Topografie (auf Wunsch) — mit Isobaren und 500-hPa-Linien darüber. */
export const DEFAULT_GLOBE_VARIABLE: GlobeVarId = 'reltop'

// --- Modelle und Ansichten -------------------------------------------------

export type GlobeModelId = 'ecmwf-ifs' | 'ecmwf-hres' | 'ecmwf-hres-asia' | 'icon-eu' | 'icon-d2' | 'varda' | 'arome-at'

export interface GlobeModel {
  id: GlobeModelId
  label: string
  resolution: string
  /** Wer die Daten liefert — steht in der Quellenzeile (Lizenzbedingung). */
  provider: 'ECMWF' | 'DWD' | 'MeteoSwiss' | 'GeoSphere'
  /**
   * Ab diesem Alter des Laufs warnt die Leiste. Normalalter = Takt +
   * Bereitstellung + Abstand des Deploy-Crons (3 h), gemessen 2026-10-05:
   * IFS 12 + 7,5 + 3 ≈ 22,5 h · ICON-EU 6 + 3,7 + 3 ≈ 13 h · ICON-D2
   * 3 + 1,3 + 3 ≈ 7,5 h. Darüber ist mindestens ein Lauf ausgefallen.
   */
  staleHours: number
  /**
   * Höchste Zoomstufe, auf der Kacheln NEU abgetastet werden — darüber nur
   * gestreckt. Grob dort, wo ein Kachelpixel die Gitterweite unterschreitet:
   * 25 km → 6, 7 km → 7, 2,2 km → 8.
   */
  maxzoom: number
  title: string
  /** Nur in „Alpen 3D" wählbar (`RELIEF_MODELS`), in den übrigen Ansichten und Panels nicht. */
  reliefOnly?: true
}

const ALL_GLOBE_MODELS: GlobeModel[] = [
  {
    id: 'ecmwf-ifs',
    label: 'ECMWF IFS',
    resolution: '25 km',
    provider: 'ECMWF',
    staleHours: 30,
    maxzoom: 6,
    title: 'ECMWF IFS 0,25° — weltweit, bis +15 Tage (Läufe 00/12 UTC)',
  },
  {
    // Dasselbe Modell mit 0,1° statt 0,25°, aber nur EUROPA (Fläche von
    // ICON-EU) und nur bis +144 h — global wären es ~1,7 GB je Lauf, und
    // jenseits von sechs Tagen trägt die feinere Auflösung nichts mehr
    // (scripts/ecmwf-ingest.py --res 0p1). Erscheint ~2 h nach 0,25°.
    id: 'ecmwf-hres',
    label: 'ECMWF IFS Europa',
    resolution: '9 km',
    provider: 'ECMWF',
    // Seit 2026-12-08 auch 06/18 UTC: Takt 6 + Freigabe 9,5 + Deploy ~0,5 h ≈ 16 h
    // Normalalter; ab 20 h ist mindestens ein Lauf ausgefallen
    staleHours: 20,
    maxzoom: 7,
    title: 'ECMWF IFS 0,1° (natives Modell ~9 km) — Europa, bis +144 h (Läufe 00/06/12/18 UTC)',
  },
  {
    // Derselbe Abruf wie `ecmwf-hres`, nur ein zweiter Ausschnitt: die
    // Himawari-Fläche (84–125° O / 5° S–28° N) für die Thailand-Ansicht —
    // kostet keinen Download, nur ~25 MB je Lauf.
    id: 'ecmwf-hres-asia',
    label: 'ECMWF IFS Asien',
    resolution: '9 km',
    provider: 'ECMWF',
    staleHours: 32,
    maxzoom: 7,
    title: 'ECMWF IFS 0,1° (natives Modell ~9 km) — Südostasien, bis +144 h (Läufe 00/12 UTC)',
  },
  {
    id: 'icon-eu',
    label: 'ICON-EU',
    resolution: '7 km',
    provider: 'DWD',
    staleHours: 15,
    maxzoom: 7,
    title: 'DWD ICON-EU 0,0625° — Europa, bis +120 h (Läufe 00/06/12/18 UTC)',
  },
  {
    id: 'icon-d2',
    label: 'ICON-D2',
    resolution: '2,2 km',
    provider: 'DWD',
    staleHours: 9,
    maxzoom: 8,
    title: 'DWD ICON-D2 0,02° — Deutschland, Alpen, Österreich, bis +48 h (Läufe alle 3 h)',
  },
  {
    // Das einzige Modell, das hier GERECHNET statt geholt wird: MeteoSwiss'
    // datengetriebenes Varda-single-1.0 (Anemoi, Stretched Grid, 1 km über
    // dem ICON-CH1-Gebiet), lokal auf einer GPU per Timer, nicht im Deploy
    // (scripts/varda-ingest.py). Läufe 00/06/12/18 UTC, ~3,5 h nach dem Termin auf
    // der Seite; 12 + 3,5 + Reserve, weil der Laptop nicht immer läuft.
    // Keine Bewölkung, Böen, CAPE, Schnee — die Auswahl sperrt sie über meta.json.
    id: 'varda',
    label: 'Varda (KI)',
    resolution: '1 km',
    provider: 'MeteoSwiss',
    staleHours: 18,
    maxzoom: 9,
    title:
      'MeteoSwiss Varda-single-1.0 — datengetriebenes Modell (KI, Anemoi), 1 km über Alpen, Schweiz und Österreich, bis +120 h, stündlich. Gerechnet auf eigener Hardware aus MeteoSwiss- und ECMWF-Startwerten.',
  },
  {
    // GeoSphere Data Hub `nwp-v2-1h-1km` (scripts/arome-ingest.py): C-LAEF-AA, der
    // Nachfolger von AROME Austria. Seit 2026-11-23 alle Bodengrößen über das ganze
    // Gebiet und in allen Ansichten (vorher nur Niederschlag in „Alpen 3D"); die ID
    // bleibt `arome-at` (Pfade in R2). Keine Druckflächen, Bewölkung nur gesamt.
    // Läufe alle 3 h; Bereitstellung ~5–7 h nach Init, dazu der stündliche Deploy-Cron.
    id: 'arome-at',
    label: 'C-LAEF',
    resolution: '1 km',
    provider: 'GeoSphere',
    staleHours: 12,
    maxzoom: 9,
    title:
      'GeoSphere Austria C-LAEF 1 km (C-LAEF-AA, Nachfolger von AROME Austria) — Alpenraum 44,3–49,8° N / 5–17,8° O, bis +60 h, stündlich (Läufe alle 3 h). Nur Bodengrößen, keine Druckflächen.',
  },
]

// Südostasien steht seit 2026-10-28 auch in der veröffentlichten Seite (auf
// Wunsch, mit IFS 0,1° Asien) — nur die Thailand-Orte der Schnellwahl hängen
// weiter an `THAILAND_ENABLED`.
export const GLOBE_MODELS: GlobeModel[] = ALL_GLOBE_MODELS

export const DEFAULT_GLOBE_MODEL: GlobeModelId = 'ecmwf-ifs'

export function getGlobeModel(id: string): GlobeModel {
  return GLOBE_MODELS.find((m) => m.id === id) ?? GLOBE_MODELS[0]
}

// --- Isolinien ---------------------------------------------------------------

export type ContourId = 'msl' | 'gh500' | 'gh300' | 'wind300'

export interface ContourDef {
  id: ContourId
  label: string
  title: string
  /** Linienabstand in der Einheit der Größe (auf der ganzen Kugel verdoppelt). */
  interval: number
  /**
   * Glättung vor dem Linienzeichnen in Gitterzellen (Kastenfilter ±r), je
   * Modell. Reduzierter BODENDRUCK ist über Gebirge verrauscht, und das umso
   * mehr, je feiner das Gitter: ICON-D2 zog mit ±4 Zellen (~18 km)
   * geschlossene 1025er-Kringel um jedes Alpental, mit ±8 noch große Schleifen
   * (beides im Browser gesehen); ±12 sind ~50 km — die Skala, auf der eine
   * Isobare eine Wetterlage beschreibt. Das 500-hPa-Feld ist von sich aus
   * glatt; ±1 nimmt beim IFS nur winzige Inseln, die bilinear als kantige
   * Kästchen erschienen. Die Farbfläche bleibt in jedem Fall ungeglättet.
   */
  smooth: Record<GlobeModelId, number>
  /** Linien erst ab diesem Wert (Isotachen: nicht im schwachen Wind) */
  min?: number
}

/**
 * Abstände nach der Praxis der Wetterdienste: Isobaren alle 5 hPa (DWD-
 * Bodenanalyse), 500 hPa alle 4 gpdm.
 */
export const CONTOURS: ContourDef[] = [
  {
    id: 'msl',
    label: 'Isobaren',
    title: 'Bodendruck (MSL) alle 5 hPa, beschriftet — geglättet, damit Gebirgsrauschen keine Kringel zieht',
    interval: 5,
    smooth: { 'ecmwf-ifs': 1, 'ecmwf-hres': 2, 'ecmwf-hres-asia': 2, 'icon-eu': 3, 'icon-d2': 12, varda: 24, 'arome-at': 24 },
  },
  {
    id: 'gh500',
    label: '500 hPa',
    title: 'Geopotential 500 hPa alle 4 gpdm, beschriftet',
    interval: 4,
    smooth: { 'ecmwf-ifs': 1, 'ecmwf-hres': 1, 'ecmwf-hres-asia': 1, 'icon-eu': 1, 'icon-d2': 3, varda: 6, 'arome-at': 6 },
  },
  {
    id: 'gh300',
    label: '300 hPa',
    title: 'Geopotential 300 hPa alle 8 gpdm, beschriftet — die Fläche des Höhenwinds',
    // Das 300-hPa-Feld ist steiler als das 500er (Tröge reichen über ~120
    // gpdm statt ~80); mit 4 gpdm stünden die Linien im Jet zu dicht
    interval: 8,
    smooth: { 'ecmwf-ifs': 1, 'ecmwf-hres': 1, 'ecmwf-hres-asia': 1, 'icon-eu': 1, 'icon-d2': 3, varda: 6, 'arome-at': 6 },
  },
  {
    id: 'wind300',
    label: 'Isotachen',
    title: 'Isotachen 300 hPa: Linien gleicher Windgeschwindigkeit alle 20 km/h ab 60 km/h — der Kern des Strahlstroms',
    // Linien gleicher Geschwindigkeit, auf Wunsch statt der 300-hPa-Höhenlinien
    // bei den Regionalmodellen. Erst ab 60 km/h: darunter ist die Fläche
    // durchsichtig, und Linien im schwachen Wind wären nur Rauschen.
    interval: 20,
    min: 60,
    smooth: { 'ecmwf-ifs': 1, 'ecmwf-hres': 2, 'ecmwf-hres-asia': 2, 'icon-eu': 2, 'icon-d2': 4, varda: 8, 'arome-at': 8 },
  },
]

/**
 * Welche Isolinien zur Größe gehören: über dem Höhenwind das Geopotential
 * DERSELBEN Fläche (300 hPa) statt 500 hPa — Wind und Linien beschreiben dann
 * dieselbe Höhe, der Wind weht entlang der Linien. Sonst Isobaren und 500 hPa.
 */
export function contoursFor(varId: GlobeVarId, regional = false): ContourDef[] {
  // Höhenwind der REGIONALmodelle: Isotachen statt 300-hPa-Höhenlinien (auf
  // Wunsch, zusammen mit Windfiedern statt Partikeln) — über einem feinen
  // Gitter will man die Stärke ablesen, die Strömungsrichtung tragen die Fiedern
  // 250/200 hPa: die nächstgelegenen Höhenlinien sind die von 300 hPa (eigene Isotachen
  // gibt es nur für 300 hPa)
  const upper: ContourId =
    varId === 'wind300' ? (regional ? 'wind300' : 'gh300') : varId === 'wind250' || varId === 'wind200' ? 'gh300' : 'gh500'
  return CONTOURS.filter((c) => c.id === 'msl' || c.id === upper)
}

export type GlobeViewId = 'globe' | 'europe' | 'alps' | 'alps3d' | 'thailand'

export interface GlobeView {
  id: GlobeViewId
  label: string
  projection: 'globe' | 'mercator'
  /** [[W, S], [O, N]] für die flachen Ansichten */
  bounds?: [[number, number], [number, number]]
}

const ALL_GLOBE_VIEWS: GlobeView[] = [
  { id: 'globe', label: 'Globus', projection: 'globe' },
  // Europa: das ICON-EU-Gebiet ohne Nordafrika und Ural-Rand — die synoptische Übersicht
  { id: 'europe', label: 'Europa', projection: 'mercator', bounds: [[-25, 34], [42, 71]] },
  // Alpen: der Raum, in dem ICON-D2 seine 2,2 km ausspielt
  { id: 'alps', label: 'Alpen', projection: 'mercator', bounds: [[4.5, 44.3], [17.8, 49.8]] },
  // Alpen 3D: die Karte liegt auf dem Gelände und lässt sich kippen. Eine eigene Ansicht,
  // weil das Relief vorab geladen wird und die übrigen Ansichten flach bleiben sollen
  { id: 'alps3d', label: 'Alpen 3D', projection: 'mercator', bounds: [[5.3, 44.5], [16.9, 48.7]] },
  // Thailand (Tropendienst): Andamanensee UND Golf von Thailand — die beiden
  // Küsten haben ihre Regenzeit zu verschiedenen Monsunphasen. Nur das IFS
  // deckt es ab (ICON-EU/-D2 sind europäisch).
  { id: 'thailand', label: 'Thailand', projection: 'mercator', bounds: [[96.3, 5.2], [106.2, 20.6]] },
]
export const GLOBE_VIEWS: GlobeView[] = ALL_GLOBE_VIEWS

/** „Alpen 3D" zeigt nur dieses Modell: es allein hat ein Windvolumen mit echtem Vertikalwind */
export const WIND3D_MODEL: GlobeModelId = 'icon-d2'

/** Modelle in „Alpen 3D": ICON-D2 mit allem, C-LAEF (`arome-at`) mit T2m und der Regen/Schnee-Summe. */
export const RELIEF_MODELS: GlobeModelId[] = ['icon-d2', 'arome-at']

/**
 * Das einzige Farbfeld von „Alpen 3D", und nur dort wählbar: steht deshalb nicht in
 * `GLOBE_VARIABLES`, sonst läge es in den Auswahllisten aller übrigen Ansichten.
 */
export const THETAE_VARIABLE: GlobeVariable = {
  id: 'thetae',
  group: 'Temperatur & Luftmasse',
  label: 'θe 2 m',
  title:
    'Äquivalentpotentielle Temperatur in 2 m Höhe (K) am Modellgelände, aus T, Taupunkt und Bodendruck: warm und feucht ergibt hohe Werte. θe bleibt bei trockener wie feuchter Hebung erhalten und markiert deshalb Luftmassen.',
  scale: THETAE,
  decimals: 0,
  legendEvery: 5,
}

/**
 * Niederschlagssumme REGEN/SCHNEE, das zweite Farbfeld von „Alpen 3D" (seit 2026-11-10).
 * Gleiche Stufen wie die Summe, aber zwei Rampen: Regen grün → blau, Schnee hellrosa →
 * dunkelviolett. Welche gilt, entscheidet je Pixel das echte Gelände gegen die Höhe, über
 * der die Summe überwiegend als Schnee fiel (Ingest: `phase_step` in scripts/nwp_common.py,
 * aus der Schneefallgrenze `snowlmt` je Stunde, gewichtet mit dem Niederschlag der Stunde).
 */
const PHASE_STEPS = [1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200]
const PHASE_RAIN_COLORS = [
  '#dff3c8', '#bfe6a0', '#9bd57c', '#73c35f', '#4fae55', '#33975a', '#1f8063', '#1a6f78',
  '#1e5f8f', '#2350a6', '#263fb5', '#2b2fa8', '#26238a', '#1c186b', '#120f4c',
]
const PHASE_SNOW_COLORS = [
  '#fde6f3', '#f9cde8', '#f3b2dc', '#eb96d0', '#e07bc5', '#d061bb', '#bd4bb2', '#a73aa7',
  '#90309c', '#7a278f', '#661f82', '#531873', '#421263', '#320c52', '#240840',
]
/** Sättigungsfaktor aller Farbskalen der Modellkarten — Begründung bei `vivid()` */
export const MAP_VIVID = 1.35
// Die Phasen-Skalen gehen nicht über `displayScale`, deshalb hier gesättigt
export const PHASE_RAIN_SCALE: ColorScale = {
  kind: 'stepped',
  stops: saturate(PHASE_RAIN_COLORS, MAP_VIVID).map((color, i) => ({ value: PHASE_STEPS[i], color })),
}
export const PHASE_SNOW_SCALE: ColorScale = {
  kind: 'stepped',
  stops: saturate(PHASE_SNOW_COLORS, MAP_VIVID).map((color, i) => ({ value: PHASE_STEPS[i], color })),
}

/** B-Kanal der Phasen-Summe → Höhe in m (wie `encode_phase`: 20-m-Stufen ab −200 m). */
export function phaseLineM(b: number): number {
  return b * 20 - 200
}

export const PRECIPPHASE_VARIABLE: GlobeVariable = {
  id: 'precipphase',
  group: 'Niederschlag & Feuchte',
  label: 'Niederschlag Summe Regen/Schnee',
  title:
    'Aufsummierter Niederschlag seit Laufbeginn (mm Wasser), grün bis blau als Regen, hellrosa bis dunkelviolett als Schnee. Die Phase entscheidet je Bildpunkt das ECHTE Gelände: Schnee, wo es über der Höhe liegt, über der mehr als die Hälfte der Summe als Schnee fiel. Gerechnet aus der Schneefallgrenze des Modells je Stunde, gewichtet mit dem Niederschlag dieser Stunde; wo das Modell keine Grenze führt, gilt seine eigene Phase. Unter 1 mm nicht eingefärbt.',
  scale: PHASE_RAIN_SCALE,
  decimals: 1,
  legendEvery: 1,
  kind: 'phase',
}

/** Die Farbfelder von „Alpen 3D", in der Reihenfolge der Auswahl. T2m seit 2026-12-05 (auf Wunsch,
 *  vor allem für C-LAEF, dem θe fehlt): im Relief liest man Inversionen direkt ab. */
export const RELIEF_VARIABLES: GlobeVariable[] = [
  THETAE_VARIABLE,
  GLOBE_VARIABLES.find((v) => v.id === 't2m')!,
  PRECIPPHASE_VARIABLE,
]

export function getGlobeVariable(id: string): GlobeVariable {
  if (id === THETAE_VARIABLE.id) return THETAE_VARIABLE
  if (id === PRECIPPHASE_VARIABLE.id) return PRECIPPHASE_VARIABLE
  return GLOBE_VARIABLES.find((v) => v.id === id) ?? GLOBE_VARIABLES[0]
}

// --- meta.json -------------------------------------------------------------

export interface GlobeGrid {
  ni: number
  nj: number
  lon0: number
  lat0: number
  dlon: number
  /** negativ: Zeile 0 ist der Nordrand (ECMWF), positiv: der Südrand (ICON) */
  dlat: number
  /**
   * Schließt sich die Länge (Spalte ni−1 grenzt an Spalte 0)? Nur dann wird
   * über die Datumsgrenze gewickelt; ein regionales Gitter endet an seinem
   * Rand, außerhalb gibt es keinen Wert.
   */
  global: boolean
}

export interface GlobeVarMeta {
  lo: number
  step: number
  unit: string
  /** Vorhandene Schritte in Stunden ab Init (Niederschlag und Böe ohne +0). */
  steps: number[]
  /**
   * Nur Niederschlag und Böe: Länge des Intervalls VOR dem Termin, für das
   * der Wert gilt (h), parallel zu `steps`. Aus dem GRIB übernommen, nicht
   * angenommen — gemessen wechselt es: der Niederschlag gilt bis zum vorigen
   * Schritt (1, 3 oder 6 h), die Böe bei ICON IMMER der letzten Stunde, bei
   * IFS bis +90 h der letzten Stunde, dann 3 bzw. 6 h.
   */
  intervals?: number[]
  /**
   * 'rgb3' = Wolkenschichten, drei Kanäle in % statt eines Codes;
   * 'uv8' = Windkomponenten, R = u, G = v, je (code − 128) · step m/s, 0 = kein Wert
   *   (`uv10` 0,5 m/s, `uv300` 1 m/s — der Strahlstrom reicht über 63,5 m/s)
   * 'phase' = Code in R+G wie sonst, dazu in B die Schnee-Höhe (`phaseLineM`)
   */
  encoding?: 'rgb3' | 'uv8' | 'phase' | 'category' | 'sigwx'
}

/** Intervall (h) des Werts zum Schritt, oder undefined für Termingrößen. */
export function intervalHours(vm: GlobeVarMeta | undefined, step: number): number | undefined {
  if (!vm?.intervals) return undefined
  const i = vm.steps.indexOf(step)
  return i < 0 ? undefined : vm.intervals[i]
}

/**
 * Niederschlag ist als RATE gespeichert (mm/h, ein Lauf aus dem Ingest), gezeigt wird
 * die MENGE im Intervall: mm/3 h ist die gewohnte Lesart auf Modellkarten, und ein
 * 3-h-Mittel täuscht Dauerregen vor, wo ein 40-Minuten-Schauer fiel. Umgerechnet wird
 * beim Laden über die Speicherstufe, damit Fläche, Werteanzeige und Höchstwerte
 * dieselbe Zahl sehen. Fehlt das Intervall, bleibt es bei der Rate.
 */
export function displayCodeStep(varId: GlobeVarId, vm: GlobeVarMeta, step: number): number {
  return varId === 'precip' ? vm.step * (intervalHours(vm, step) ?? 1) : vm.step
}

/**
 * Farbskala für den gezeigten Schritt: beim Niederschlag hängt sie am Intervall,
 * weil dieselbe Menge in kürzerer Zeit stärkerer Regen ist (`PRECIP_1H`). Ohne
 * Intervall ist der Wert eine Rate in mm/h, also die 1-Stunden-Tabelle.
 */
export function displayScale(v: Pick<GlobeVariable, 'id' | 'scale'>, interval: number | undefined): ColorScale {
  if (v.id !== 'precip') return vivid(v.scale)
  if (interval == null || interval <= 1) return vivid(PRECIP_1H)
  return vivid(interval <= 3 ? v.scale : PRECIP_6H)
}

/**
 * KNALLIGER (auf Wunsch, 2026-12-08: „nicht so gedeckte Farben"): jede
 * Farbskala der Modellkarten wird beim Zeichnen um diesen Faktor gesättigt
 * (HSL, Farbton und Helligkeit bleiben, die Stufenfolge also auch; Grau
 * bleibt grau). Zentral hier statt in jeder Skala, weil `colorizeTile`,
 * Polkappe und Legenden alle über `displayScale` gehen — Kachel und Legende
 * können so nicht auseinanderlaufen. Die Temperaturrampen tragen dazu schon
 * `TEMP_VIVID`; die gemeinsamen Skalen aus `colorscales.ts` (Punktkarten,
 * Klima) bleiben unberührt. Kategorien (Niederschlagsart, Signifikantes
 * Wetter) sind von Hand gesetzt und nicht betroffen. Faktor: `MAP_VIVID`.
 */
const vividCache = new WeakMap<ColorScale, ColorScale>()
/** Skalen, deren Farben einer Vorlage folgen und deshalb NICHT gesättigt werden */
const VIVID_EXEMPT = new WeakSet<ColorScale>([RELTOP])
export function vivid(scale: ColorScale): ColorScale {
  if (VIVID_EXEMPT.has(scale)) return scale
  const hit = vividCache.get(scale)
  if (hit) return hit
  const out: ColorScale = {
    ...scale,
    stops: scale.stops.map((st) =>
      /^#[0-9a-f]{6}/i.test(st.color) ? { ...st, color: saturate([st.color.slice(0, 7)], MAP_VIVID)[0] + st.color.slice(7) } : st,
    ),
  }
  vividCache.set(scale, out)
  return out
}

/** Einheit des Niederschlags in der Legende: `mm/3 h`, ohne Intervall `mm/h`. */
export function precipUnit(interval: number | undefined): string {
  return interval ? `mm/${interval} h` : 'mm/h'
}

/**
 * Name einer Größe in Auswahl und Legende — beim Niederschlag MIT dem
 * Intervall des gezeigten Schritts (auf Wunsch, 2026-11-03): „Niederschlag
 * 3 h" bei IFS, „1 h" bei ICON-D2 und Varda. Das Intervall wechselt je Modell
 * und Vorhersagestunde (IFS ab +144 h 6 h, ICON-EU ab +78 h 3 h); klein in der
 * Legende wurde es übersehen.
 */
export function variableLabel(v: Pick<GlobeVariable, 'id' | 'label'>, interval?: number): string {
  return v.id === 'precip' && interval ? `${v.label} ${interval} h` : v.label
}

/** Wert am Zeiger beim Niederschlag: die Menge im Intervall („2,4 mm in 3 h"). */
export function precipReadout(amount: number, interval: number | undefined, fmt: (v: number) => string): string {
  return interval ? `${fmt(amount)} mm in ${interval} h` : `${fmt(amount)} mm/h`
}

/**
 * Abstand zum vorigen Schritt (h), wenn das Intervall des Werts KÜRZER ist —
 * dann ist die Größe nur eine STICHPROBE, die Stunden dazwischen fehlen.
 * Gemessen trifft das die Böe zweimal: IFS bis +90 h (Schritte alle 3 h, die
 * Böe `10fg` gilt nur der letzten Stunde; stündliche Schritte und eine
 * 3-h-Böe gibt es in Open Data dort nicht, geprüft 2026-10-27) und ICON-EU
 * ab +78 h (Dateien alle 3 h, `vmax_10m` weiter nur die letzte Stunde).
 * Sonst undefined.
 */
export function sampledGapHours(vm: GlobeVarMeta | undefined, step: number): number | undefined {
  const hours = intervalHours(vm, step)
  if (hours == null || !vm) return undefined
  const i = vm.steps.indexOf(step)
  if (i <= 0) return undefined
  const gap = step - vm.steps[i - 1]
  return hours < gap ? gap : undefined
}

export interface GlobeMeta {
  model: GlobeModelId
  runId: string
  /** Init-Zeit, ISO UTC */
  run: string
  generated: string
  grid: GlobeGrid
  variables: Partial<Record<GlobeVarId, GlobeVarMeta>>
}

/** Ein dekodiertes Feld: Codes statt Werte (halber Speicher, 2 MB je Feld). */
export interface GlobeField {
  grid: GlobeGrid
  lo: number
  step: number
  codes: Uint16Array
  /** Nur Wolkenschichten: je Zelle [mittel, hoch, tief] in %, 255 = kein Wert. */
  rgb?: Uint8Array
  /** Nur Windkomponenten: je Zelle [u, v] als Code, (code − 128) · step m/s, 0 = kein Wert. */
  uv?: Uint8Array
  /** Nur Phasen-Summe: je Zelle die Schnee-Höhe als B-Kanal (`phaseLineM`). */
  zline?: Uint8Array
  /** Nur Signifikantes Wetter: je Zelle 3 Bit Warnstufe je Gefahr (`SIGWX_HAZARDS`). */
  bits?: Uint32Array
}

/**
 * RGBA eines Bilds „Signifikantes Wetter" → Bits je Zelle und als Codes die HÖCHSTE
 * Stufe aller Gefahren + 1 (gezeichnet wie eine Kategorie, `SIGWX_CLASSES`).
 */
export function decodeSigwx(rgba: ArrayLike<number>, count: number): { bits: Uint32Array; codes: Uint16Array } {
  const bits = new Uint32Array(count)
  const codes = new Uint16Array(count)
  for (let i = 0; i < count; i++) {
    const b = (rgba[4 * i] << 16) | (rgba[4 * i + 1] << 8) | rgba[4 * i + 2]
    bits[i] = b
    codes[i] = sigwxMaxLevel(b) + 1
  }
  return { bits, codes }
}

/** RGBA eines Phasenbilds → B-Kanal je Zelle (die Codes kommen über `decodeCodes`). */
export function decodePhaseLine(rgba: ArrayLike<number>, count: number): Uint8Array {
  const out = new Uint8Array(count)
  for (let i = 0; i < count; i++) out[i] = rgba[4 * i + 2]
  return out
}

/** Schnee-Höhe am Punkt (nächster Gitterpunkt), m, oder null. */
export function samplePhaseLine(f: GlobeField, lat: number, lon: number): number | null {
  if (!f.zline) return null
  const gx = gridX(f.grid, lon)
  const gy = gridY(f.grid, lat)
  if (gx == null || gy == null) return null
  const i = Math.round(gy) * f.grid.ni + Math.round(gx) % f.grid.ni
  if (f.codes[i] === 0) return null
  return phaseLineM(f.zline[i])
}

/** RGBA-Pixel eines Windbilds → je Zelle [u, v] als 8-Bit-Code (R = u, G = v). */
export function decodeUv8(rgba: ArrayLike<number>, count: number): Uint8Array {
  const out = new Uint8Array(count * 2)
  for (let i = 0; i < count; i++) {
    out[2 * i] = rgba[4 * i]
    out[2 * i + 1] = rgba[4 * i + 1]
  }
  return out
}

/**
 * Windpartikel: welches Komponentenfeld zur gewählten Größe gehört, und mit
 * welchem Bezugstempo (m/s) es läuft. Über dem Höhenwind zeigen sie die
 * Höhenströmung — mit dem Bezug 10 m/s rasten die Partikel im Strahlstrom
 * (80 m/s) achtmal so schnell wie am Boden; mit 40 m/s laufen sie in beiden
 * Fällen in einem ähnlichen, lesbaren Tempo.
 */
/**
 * Größen mit Windfiedern (auf Wunsch): Bodenwind, Böen, Höhenwind. Bei den
 * Böen zeigen die Fiedern den MITTLEREN 10-m-Wind — Böenkomponenten führt
 * kein Modell, die Böe ist die Farbfläche darunter.
 */
export const BARB_VARS: ReadonlySet<GlobeVarId> = new Set<GlobeVarId>([
  'wind10',
  'gust',
  ...PRESSURE_LEVELS.map((p) => `wind${p}` as GlobeVarId),
])

/** Druckfläche der Windkomponenten, oder null beim 10-m-Wind. */
export function uvLevel(uv: GlobeVarId): PressureLevel | null {
  return uv.startsWith('uv') ? levelOf(uv) : null
}

/**
 * Bezugstempo der Partikel je Fläche (m/s, so schnell wie 10 m/s am Boden): in der Höhe
 * ist der Wind ein Vielfaches, maßstäblich rasten die Partikel im Strahlstrom.
 */
function particleRefSpeed(p: PressureLevel): number {
  return p >= 925 ? 12 : p === 850 ? 15 : p === 700 ? 20 : p === 500 ? 30 : 40
}

export function particleSource(varId: GlobeVarId, meta: GlobeMeta | null): { var: GlobeVarId; refSpeed: number } {
  const p = varId.startsWith('wind') ? levelOf(varId) : null
  const uv = p ? (`uv${p}` as GlobeVarId) : null
  if (p && uv && meta?.variables[uv]) return { var: uv, refSpeed: particleRefSpeed(p) }
  return { var: 'uv10', refSpeed: 10 }
}

/**
 * Wind (u nach Osten, v nach Norden, m/s) an (lat, lon), bilinear, oder null
 * außerhalb des Gitters bzw. sobald ein Nachbar keinen Wert hat — dieselbe
 * Regel wie `sampleField`.
 */
export function sampleWind(f: GlobeField, lat: number, lon: number): [number, number] | null {
  const uv = f.uv
  if (!uv) return null
  const { ni, nj } = f.grid
  const gx = gridX(f.grid, lon)
  const gy = gridY(f.grid, lat)
  if (gx == null || gy == null) return null
  const ix0 = Math.min(f.grid.global ? ni - 1 : ni - 2, Math.floor(gx))
  const ix1 = ix0 + 1 === ni ? 0 : ix0 + 1
  const iy0 = Math.min(nj - 2, Math.floor(gy))
  const fx = gx - ix0
  const fy = gy - iy0
  const i00 = 2 * (iy0 * ni + ix0)
  const i01 = 2 * (iy0 * ni + ix1)
  const i10 = 2 * ((iy0 + 1) * ni + ix0)
  const i11 = 2 * ((iy0 + 1) * ni + ix1)
  if (uv[i00] === 0 || uv[i01] === 0 || uv[i10] === 0 || uv[i11] === 0) return null
  const w00 = (1 - fx) * (1 - fy)
  const w01 = fx * (1 - fy)
  const w10 = (1 - fx) * fy
  const w11 = fx * fy
  const u = uv[i00] * w00 + uv[i01] * w01 + uv[i10] * w10 + uv[i11] * w11
  const v = uv[i00 + 1] * w00 + uv[i01 + 1] * w01 + uv[i10 + 1] * w10 + uv[i11 + 1] * w11
  return [(u - 128) * f.step, (v - 128) * f.step]
}

/** RGBA-Pixel eines Schichtenbilds → je Zelle drei Bedeckungen (R mittel, G hoch, B tief). */
export function decodeRgb3(rgba: ArrayLike<number>, count: number): Uint8Array {
  const out = new Uint8Array(count * 3)
  for (let i = 0; i < count; i++) {
    out[3 * i] = rgba[4 * i]
    out[3 * i + 1] = rgba[4 * i + 1]
    out[3 * i + 2] = rgba[4 * i + 2]
  }
  return out
}

/** Wolkenschichten am Punkt (nächster Gitterpunkt — die Werte sind 5-%-Stufen), oder null. */
export function sampleRgb3(f: GlobeField, lat: number, lon: number): { high: number; mid: number; low: number } | null {
  if (!f.rgb) return null
  const gx = gridX(f.grid, lon)
  const gy = gridY(f.grid, lat)
  if (gx == null || gy == null) return null
  const i = Math.round(gy) * f.grid.ni + (Math.round(gx) % f.grid.ni)
  const mid = f.rgb[3 * i]
  if (mid === 255) return null
  return { mid, high: f.rgb[3 * i + 1], low: f.rgb[3 * i + 2] }
}

/** RGBA-Pixel eines Wertebilds → 16-Bit-Codes (R hoch, G tief). */
export function decodeCodes(rgba: ArrayLike<number>, count: number): Uint16Array {
  const out = new Uint16Array(count)
  for (let i = 0; i < count; i++) out[i] = (rgba[4 * i] << 8) | rgba[4 * i + 1]
  return out
}

/**
 * Gitterspalte (in Zellen, gebrochen) zur Länge, oder null außerhalb eines
 * regionalen Gitters. Global wird über die Datumsgrenze gewickelt (Spalte
 * ni−1 grenzt an Spalte 0 — 179,75° O an 180° W). Länge und Breite sind
 * getrennt, weil die Kacheln Zeilen und Spalten je einmal vorberechnen.
 */
export function gridX(g: GlobeGrid, lon: number): number | null {
  let gx = (lon - g.lon0) / g.dlon
  if (g.global) return ((gx % g.ni) + g.ni) % g.ni
  // regional: Länge auf den Bereich des Gitters falten (−180…180 gegen 0…360)
  if (gx < 0) gx += 360 / g.dlon
  if (gx > g.ni - 1) gx -= 360 / g.dlon
  return gx < 0 || gx > g.ni - 1 ? null : gx
}

/** Gitterzeile zur Breite; global an den Polen geklemmt, regional null außerhalb. */
export function gridY(g: GlobeGrid, lat: number): number | null {
  const gy = (lat - g.lat0) / g.dlat
  if (g.global) return Math.min(g.nj - 1, Math.max(0, gy))
  return gy < 0 || gy > g.nj - 1 ? null : gy
}

/**
 * Bilinearer Wert an (lat, lon). NaN außerhalb eines regionalen Gitters und
 * sobald einer der vier Nachbarn keinen Wert hat: ein halber Mittelwert wäre
 * eine erfundene Zahl.
 */
export function sampleField(f: GlobeField, lat: number, lon: number): number {
  const { ni, nj } = f.grid
  const gx = gridX(f.grid, lon)
  const gy = gridY(f.grid, lat)
  if (gx == null || gy == null) return NaN
  const ix0 = Math.min(f.grid.global ? ni - 1 : ni - 2, Math.floor(gx))
  const ix1 = ix0 + 1 === ni ? 0 : ix0 + 1
  const iy0 = Math.min(nj - 2, Math.floor(gy))
  const fx = gx - ix0
  const fy = gy - iy0
  const c = f.codes
  const r0 = iy0 * ni
  const r1 = r0 + ni
  const c00 = c[r0 + ix0]
  const c01 = c[r0 + ix1]
  const c10 = c[r1 + ix0]
  const c11 = c[r1 + ix1]
  if (c00 === 0 || c01 === 0 || c10 === 0 || c11 === 0) return NaN
  const code = (c00 * (1 - fx) + c01 * fx) * (1 - fy) + (c10 * (1 - fx) + c11 * fx) * fy
  return f.lo + (code - 1) * f.step
}

// --- Kachelgeometrie (Web-Mercator, XYZ) -----------------------------------

/** Länge der Pixelmitte `px` in Kachel x der Stufe z. */
export function tilePixelLon(z: number, x: number, px: number, size: number): number {
  return ((x * size + px + 0.5) / (size * 2 ** z)) * 360 - 180
}

/**
 * Kachelzeilen am Polrand, die MapLibre im Globus bis an den Pol streckt. Über
 * 85,05° zeigt es nur die Randzeile der Kachel; was sie kreuzt, läuft als Strahl
 * zum Pol. Mehr als eine Zeile, weil zum Pol hin immer gröbere Mipmaps greifen und
 * die über mehrere Zeilen mitteln. 16 Zeilen sind ab Stufe 3 kaum 0,3° Breite.
 */
export const POLE_ROWS = 16
export const POLE_RING_LAT = 85.0511

/** Liegt die Pixelzeile im gestreckten Polrand? 1 = Nordrand, −1 = Südrand, 0 = nein. */
export function poleSide(z: number, y: number, py: number, size: number): 1 | -1 | 0 {
  if (y === 0 && py < POLE_ROWS) return 1
  if (y === 2 ** z - 1 && py >= size - POLE_ROWS) return -1
  return 0
}

/** Breite der Pixelmitte `py` in Kachel y der Stufe z (inverse Mercator). */
export function tilePixelLat(z: number, y: number, py: number, size: number): number {
  const m = Math.PI * (1 - (2 * (y * size + py + 0.5)) / (size * 2 ** z))
  return (Math.atan(Math.sinh(m)) * 180) / Math.PI
}

// --- Zeit und Laufalter ----------------------------------------------------

const HOUR = 3_600_000

export function runMs(meta: GlobeMeta): number {
  return Date.parse(meta.run)
}

export function validMs(meta: GlobeMeta, step: number): number {
  return runMs(meta) + step * HOUR
}

/** Index des Schritts, dessen Gültigkeitszeit `targetMs` am nächsten liegt. */
export function nearestStepIndex(steps: number[], run: number, targetMs: number): number {
  let best = 0
  let bestD = Infinity
  steps.forEach((s, i) => {
    const d = Math.abs(run + s * HOUR - targetMs)
    if (d < bestD) {
      bestD = d
      best = i
    }
  })
  return best
}

export type GlobeFreshness = 'ok' | 'old' | 'spent'

/**
 * 'spent' schlägt 'old': liegt der letzte Termin in der Vergangenheit, ist es
 * keine Vorhersage mehr. Die Schwelle hängt am Modell (`staleHours`) — die
 * 12 h der MOS-Vorhersage wären bei IFS ein Dauerfehlalarm, bei ICON-D2 zu spät.
 */
export function globeFreshness(run: number, lastValid: number, now: number, staleHours: number): GlobeFreshness {
  if (Number.isFinite(lastValid) && lastValid < now) return 'spent'
  if (Number.isFinite(run) && now - run > staleHours * HOUR) return 'old'
  return 'ok'
}

/**
 * Wert der Werteanzeige: auf `decimals` gerundet, deutsch formatiert. Eine
 * gerundete Null hat KEIN Vorzeichen — aus −0,3 °C würde sonst „−0 °C".
 */
export function formatReadout(value: number, decimals: number): string {
  const f = 10 ** decimals
  const r = Math.round(value * f) / f
  return (r === 0 ? 0 : r).toLocaleString('de-DE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

/**
 * Welcher Ortstag die Karte „Signifikantes Wetter" zum Schritt zeigt, z. B.
 * „Sa 05.12." oder „Sa 05.12., 16–24 Uhr", wenn der Lauf den Tag nur zum Teil
 * abdeckt (erster und letzter Tag) — eine Tageskarte ohne diese Angabe sähe am
 * ersten Tag harmloser aus, als der Tag ist.
 */
export function sigwxDayLabel(meta: GlobeMeta, step: number): string {
  const steps = meta.variables.sigwx?.steps ?? []
  const day = sigwxDay(meta, step)
  const same = steps.filter((s) => sigwxDay(meta, s) === day)
  // Name aus der Mitte der abgedeckten Stunde, nicht aus dem Termin (00 Uhr = Vortag)
  const ms = validMs(meta, step) - (step ? HOUR / 2 : 0)
  const name = new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', weekday: 'short', day: '2-digit', month: '2-digit' }).format(ms)
  if (!same.length) return name
  // `formatToParts`: `format` liefert in de-AT „16 Uhr", als Zahl NaN
  const hourFmt = new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', hour: 'numeric', hourCycle: 'h23' })
  const hour = (s: number) => Number(hourFmt.formatToParts(validMs(meta, s)).find((p) => p.type === 'hour')?.value)
  const first = same[0]
  const last = same[same.length - 1]
  const from = first === 0 ? hour(0) : hour(first) - 1
  const to = hour(last) || 24
  return from <= 0 && to >= 24 ? name : `${name}, ${from}–${to} Uhr`
}

/** Ortstag eines Schritts der Tageskarte — Stundenwerte zählen zur Stunde davor (wie `sigwx_step`). */
function sigwxDay(meta: GlobeMeta, step: number): string {
  return viennaDay(validMs(meta, step) - (step ? HOUR : 0))
}
