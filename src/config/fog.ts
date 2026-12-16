/**
 * Hochnebelmonitor (2026-12-16, auf Wunsch): wo liegt die Nebelobergrenze, wie stark ist die
 * Inversion? Reiner Rechenkern, Tests in `fog.test.ts`; Daten aus dem TAWES-Speicher.
 *
 * Grundgedanke: Hochnebel ist ein HÖHENphänomen — unten feucht, grau und kalt, oben sonnig,
 * trocken und wärmer. Jede Station wird deshalb einzeln eingestuft (`classify`), und je Becken
 * wird die Höhe gesucht, die Nebel unten und Sonne oben am besten trennt (`estimateTop`).
 *
 * JE BECKEN, nicht österreichweit — gemessen am 16.12.2026, 12 UTC: das Wiener Becken lag bis über
 * 450 m im Nebel, Salzburger Becken und Innviertel waren sonnig. Ein gemeinsamer Wert für ganz
 * Österreich hätte beides verwischt.
 */

export type FogState = 'fog' | 'clear' | 'unclear'

/** Feuchte ab der eine Station ohne Sonne als „im Nebel/Hochnebel" gilt (%). */
export const FOG_RH = 93
/** Feuchte bis zu der eine Station als „über dem Nebel / frei" gilt, auch nachts (%). */
export const CLEAR_RH = 75
/** Sonnenschein der letzten Stunde, ab dem eine Station frei ist (min). */
export const CLEAR_SUN_MIN = 30
/** Höchstens so viel Sonne der letzten Stunde verträgt eine Nebelstation (min). */
export const FOG_SUN_MAX_MIN = 5

/**
 * Eine Station zum Termin. Tagsüber trennt die SONNE am schärfsten (Hochnebel = keine Minute
 * Sonne, darüber die volle Stunde); nachts bleibt nur die Feuchte. Dazwischen „unklar" — lieber
 * keine Aussage als eine geratene (Dunst, Wolkenlücken, eine Station am Nebelrand).
 */
export function classify(rh: number | null, sunMin: number | null): FogState {
  if (rh == null) return 'unclear'
  if (sunMin != null && sunMin >= CLEAR_SUN_MIN) return 'clear'
  if (rh <= CLEAR_RH) return 'clear'
  if (rh >= FOG_RH && (sunMin == null || sunMin <= FOG_SUN_MAX_MIN)) return 'fog'
  return 'unclear'
}

export interface FogRegion {
  id: string
  label: string
  /** latMin, latMax, lonMin, lonMax — das Becken samt der Berge, die herausragen */
  box: [number, number, number, number]
  /** Tieflandpunkt für die Modellprognose der tiefen Wolken */
  point: { lat: number; lon: number; name: string }
}

/**
 * Die Becken, in denen sich Hochnebel in Österreich typisch sammelt, jeweils MIT den Bergen
 * daneben — ohne Station über dem Nebel lässt sich keine Obergrenze angeben, nur „bis über …".
 * Die Kästen dürfen sich überlappen; geprüft ist, dass jedes Becken Stationen unten UND oben hat.
 */
export const FOG_REGIONS: FogRegion[] = [
  { id: 'wien', label: 'Wiener Becken und Weinviertel', box: [47.6, 48.9, 15.7, 17.2], point: { lat: 48.21, lon: 16.37, name: 'Wien' } },
  { id: 'mostviertel', label: 'Donauraum und Mostviertel', box: [47.75, 48.45, 14.6, 15.75], point: { lat: 48.2, lon: 15.62, name: 'St. Pölten' } },
  { id: 'ooe', label: 'Oberösterreichischer Zentralraum', box: [47.8, 48.45, 13.6, 14.7], point: { lat: 48.16, lon: 14.03, name: 'Wels' } },
  { id: 'salzburg', label: 'Innviertel und Salzburger Becken', box: [47.7, 48.4, 12.8, 13.6], point: { lat: 47.8, lon: 13.04, name: 'Salzburg' } },
  { id: 'nordwald', label: 'Mühl- und Waldviertel', box: [48.35, 49.0, 13.7, 15.8], point: { lat: 48.6, lon: 15.17, name: 'Zwettl' } },
  { id: 'graz', label: 'Grazer Becken', box: [46.6, 47.35, 15.1, 16.2], point: { lat: 47.07, lon: 15.44, name: 'Graz' } },
  { id: 'klagenfurt', label: 'Klagenfurter Becken', box: [46.45, 46.9, 13.6, 14.95], point: { lat: 46.62, lon: 14.31, name: 'Klagenfurt' } },
  { id: 'inntal', label: 'Inntal', box: [47.15, 47.5, 10.9, 12.3], point: { lat: 47.27, lon: 11.39, name: 'Innsbruck' } },
  { id: 'rheintal', label: 'Rheintal und Bodensee', box: [47.1, 47.6, 9.5, 9.95], point: { lat: 47.41, lon: 9.74, name: 'Dornbirn' } },
]

export const inRegion = (r: FogRegion, lat: number, lon: number): boolean =>
  lat >= r.box[0] && lat <= r.box[1] && lon >= r.box[2] && lon <= r.box[3]

export interface FogPoint {
  id: number
  name: string
  alt: number
  /** Lage für die Übersichtskarte (fehlt in reinen Rechentests) */
  lat?: number
  lon?: number
  t: number | null
  rh: number | null
  sun: number | null
  state: FogState
}

export type FogEstimate =
  /** Kein Hochnebel: höchstens eine Station im Nebel */
  | { kind: 'none'; fog: number; clear: number }
  /** Nebel bis zur höchsten Station — die Obergrenze liegt darüber oder es sind Wolken */
  | { kind: 'above'; min: number; fog: number }
  /**
   * Unten grau, oben frei, aber oben NICHT wärmer: tiefe Wolken einer Luftmasse, kein Hochnebel
   * unter einer Inversion (gemessen: Inntal 15.12., 15 UTC, oben 1,7 K kälter)
   */
  | { kind: 'cloud'; lower: number; upper: number; fog: number; inversion: number }
  /** Obergrenze zwischen `lower` (höchste Nebelstation) und `upper` (tiefste freie darüber) */
  | {
      kind: 'top'
      lower: number
      upper: number
      fog: number
      clear: number
      /** Stationen auf der falschen Seite der Grenze (Nebel oben, Sonne unten) */
      misfits: number
      /** Median-Temperatur über minus unter dem Nebel (K); null ohne Werte */
      inversion: number | null
    }

/**
 * Mindestens so viel muss es über dem Nebel wärmer sein, damit es Hochnebel heißt. Bei normaler
 * Schichtung wäre es oben um gut 0,5 K je 100 m KÄLTER — schon „gleich warm" ist also eine
 * Inversion; 0,5 K hält Messrauschen heraus.
 */
export const MIN_INVERSION_K = 0.5

const median = (v: number[]): number | null => {
  if (!v.length) return null
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * Obergrenze schätzen: über alle Höhen zwischen zwei Stationen die Grenze, unter der möglichst
 * viele Nebel- und über der möglichst viele freie Stationen liegen (Fehleinordnungen minimal; bei
 * Gleichstand die tiefere — der Nebelrand ist meist unscharf, die Berge darüber nicht). Unklare
 * Stationen zählen nicht. Eine einzelne Nebelstation ist Talnebel, kein Hochnebel.
 */
export function estimateTop(points: FogPoint[]): FogEstimate {
  const fogs = points.filter((p) => p.state === 'fog')
  const clears = points.filter((p) => p.state === 'clear')
  if (fogs.length < 2) return { kind: 'none', fog: fogs.length, clear: clears.length }
  const maxFog = Math.max(...fogs.map((p) => p.alt))
  const minFog = Math.min(...fogs.map((p) => p.alt))
  // Keine freie Station über dem tiefsten Nebel → keine Grenze bestimmbar
  if (!clears.some((p) => p.alt > minFog)) return { kind: 'above', min: maxFog, fog: fogs.length }
  const alts = [...new Set([...fogs, ...clears].map((p) => p.alt))].sort((a, b) => a - b)
  let best = { h: Number.POSITIVE_INFINITY, miss: Number.POSITIVE_INFINITY }
  for (let i = 0; i < alts.length - 1; i++) {
    const h = (alts[i] + alts[i + 1]) / 2
    const miss = fogs.filter((p) => p.alt > h).length + clears.filter((p) => p.alt < h).length
    if (miss < best.miss) best = { h, miss }
  }
  const below = fogs.filter((p) => p.alt < best.h)
  const above = clears.filter((p) => p.alt > best.h)
  // Grenze über allen Stationen (nur Nebel unten, nichts Freies darüber)
  if (!above.length) return { kind: 'above', min: maxFog, fog: fogs.length }
  if (below.length < 2) return { kind: 'none', fog: fogs.length, clear: clears.length }
  const tAbove = median(above.map((p) => p.t).filter((t): t is number => t != null))
  const tBelow = median(below.map((p) => p.t).filter((t): t is number => t != null))
  const lower = Math.max(...below.map((p) => p.alt))
  const upper = Math.min(...above.map((p) => p.alt))
  const inversion = tAbove != null && tBelow != null ? tAbove - tBelow : null
  if (inversion != null && inversion < MIN_INVERSION_K) return { kind: 'cloud', lower, upper, fog: fogs.length, inversion }
  return {
    kind: 'top',
    lower,
    upper,
    fog: fogs.length,
    clear: clears.length,
    misfits: best.miss,
    inversion,
  }
}

/** Kurzer Satz zur Schätzung, wie er in der Übersicht steht. */
export function describe(e: FogEstimate): string {
  if (e.kind === 'none') return e.fog === 1 ? 'kein Hochnebel (eine Station im Nebel)' : 'kein Hochnebel'
  if (e.kind === 'above') return `Nebel oder Wolken bis über ${roundTo50(e.min)} m`
  if (e.kind === 'cloud') return 'tiefe Wolken, keine Inversion'
  return `Obergrenze ${rangeLabel(e.lower, e.upper)}`
}

export const roundTo50 = (m: number): number => Math.round(m / 50) * 50

/** „~450 m" bei gleichen gerundeten Grenzen, sonst „450–700 m" */
export function rangeLabel(lower: number, upper: number): string {
  const a = roundTo50(lower)
  const b = roundTo50(upper)
  return a === b ? `~${a} m` : `${a}–${b} m`
}

/** Erste Stunde ab `fromMs`, in der die tiefe Bewölkung unter `belowPct` fällt — „lockert auf". */
export function firstBreak(times: number[], low: (number | null)[], fromMs: number, belowPct = 50): number | null {
  for (let i = 0; i < times.length; i++) {
    if (times[i] < fromMs) continue
    const v = low[i]
    if (v != null && v < belowPct) return times[i]
  }
  return null
}
