// LAWINENSTATIONEN, Bereich LAWIS (seit 2026-12-16, auf Wunsch; zuerst als Ebene in TAWES gebaut).
//
// Die automatischen Stationen der Lawinenwarndienste (LWD) und Hydrografischen Dienste stehen
// dort, wo der Schnee liegt — TAWES misst die Schneehöhe fast nur in Tal- und Ortslagen.
// Gefunden über LINEA (gitlab.com/albina-euregio/linea, die Stationsgrafik von
// avalanche.report), das die Listen der Warndienste pflegt. Jede Liste trägt schon die LETZTEN
// Messwerte mit Zeitstempel; eine Zeitreihe gibt es nur je Station als SMET-Datei (nicht genutzt).
//
// Der Worker-Cron (`worker/avalanche.ts`) holt alle Listen, wirft die Stationen von GeoSphere
// (= TAWES, schon im Bereich) und ÖBB (auf Wunsch vorerst nicht) heraus und schreibt EINE
// kompakte Datei nach R2. Zwei Listen haben kein CORS (Kärnten), und so lädt der Browser eine
// Datei statt sechs.
//
// EINHEITEN: lawinen.at und Kärnten liefern SMET-Einheiten (SI: m, K, m/s, Anteil 0–1), die
// Tiroler OGD-Datei Anzeigeeinheiten (cm, °C, km/h, %). Gemessen 2026-12-16 an denselben
// Stationen in beiden Formaten (HS 58,9 cm ↔ 0,589 m, Wind 8,5 km/h ↔ 2,36 m/s).
// Gespeichert wird in Anzeigeeinheiten: cm, °C, %, km/h, mm.
//
// LIZENZ: Tirol ist auf data.gv.at als CC BY 4.0 veröffentlicht („Wetterstationsdaten Tirol",
// Land Tirol). Für lawinen.at (Salzburg, Steiermark, NÖ, OÖ, Vorarlberg) und Kärnten war am
// 2026-12-16 keine Lizenz zu finden — in Klärung, siehe docs/tawes.md.

export const LAWIS_KEY = 'tawes/lawis.json'

/** Werte einer Station, in Anzeigeeinheiten */
export interface LawisValues {
  /** Schneehöhe, cm */
  hs?: number
  /** Schneehöhendifferenz 24/48/72 h, cm (positiv = Neuschnee, negativ = Setzung/Schmelze) */
  hsd24?: number
  hsd48?: number
  hsd72?: number
  /** Lufttemperatur, °C */
  ta?: number
  /** Relative Feuchte, % */
  rh?: number
  /** Wind (Mittel) und Böe, km/h; Richtung in Grad */
  vw?: number
  vwx?: number
  dw?: number
  /** Schneeoberflächentemperatur, °C */
  tss?: number
  /** Niederschlag 24/48/72 h, mm */
  rr24?: number
  rr48?: number
  rr72?: number
}
export type LawisField = keyof LawisValues

export interface LawisStation {
  /** Kennung der Quelle, eindeutig über alle Quellen */
  id: string
  name: string
  /** Betreiber (LWD Salzburg, HD Tirol …) */
  op: string
  /** Quelle (`LAWIS_SOURCES[].id`) */
  src: string
  lat: number
  lon: number
  /** Seehöhe in m */
  z: number | null
  /** Zeitpunkt der Messung, Epoch-ms */
  t: number
  v: LawisValues
}

export interface LawisFile {
  generated: string
  stations: LawisStation[]
  /** Je Quelle: übernommene Stationen oder der Fehler (eine ausgefallene Quelle legt die übrigen nicht lahm) */
  sources: Record<string, number | string>
}

export interface LawisSource {
  id: string
  label: string
  url: string
  /** `si` = SMET-Einheiten (lawinen.at, Kärnten), `ogd` = Tiroler OGD-Datei */
  units: 'si' | 'ogd'
  /** Link für die Quellenzeile */
  home: string
  /** Lizenz, soweit geklärt */
  license?: { name: string; url: string }
  /**
   * Zeitreihe je Station als SMET-Datei (`config/smet.ts`), geladen erst beim Klick vom Browser
   * aus. Nur, wo die Lizenz geklärt ist und der Server CORS erlaubt. `key` = Kennung ohne Präfix.
   */
  series?: (key: string, span: LawisSpan) => string
}

/** Zeitraum der Verlaufsdiagramme: die Wochendatei (~17 KB) oder das ganze Jahr (~0,9 MB) */
export type LawisSpan = 'woche' | 'winter'

/**
 * Österreich, ohne GeoSphere (= TAWES) und ohne ÖBB. Die lawinen.at-Listen für Tirol und
 * Kärnten bestehen NUR aus GeoSphere-Stationen und fehlen deshalb: Tirol kommt aus der OGD-Datei
 * des Landes, Kärnten aus der Hydrografie-Liste des LWD.
 */
export const LAWIS_SOURCES: LawisSource[] = [
  {
    id: 'tir',
    label: 'Land Tirol (LWD, HD)',
    url: 'https://wiski.tirol.gv.at/lawine/produkte/ogd.geojson',
    units: 'ogd',
    home: 'https://www.data.gv.at/katalog/dataset/wetterstationsdaten-tirol',
    license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/deed.de' },
    // gemessen 2026-12-16: für alle 219 Stationen (LWD-Nummer bzw. HD-UUID), CORS *, rohes gzip
    series: (key, span) => `https://wiski.tirol.gv.at/lawine/grafiken/smet/${span}/${key}.smet.gz`,
  },
  {
    id: 'sbg',
    label: 'LWD Salzburg',
    url: 'https://lawinen.at/smet/sbg/stations_sbg.geojson',
    units: 'si',
    home: 'https://lawinen.at',
    // laut Auskunft (2026-12-16) CC BY 4.0 — ein Katalogeintrag dazu ist auf data.gv.at nicht zu finden
    license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/deed.de' },
  },
  { id: 'stm', label: 'LWD Steiermark', url: 'https://lawinen.at/smet/stm/stations_stm.geojson', units: 'si', home: 'https://lawinen.at' },
  {
    id: 'ktn',
    // Namensnennung im Wortlaut, den der LWD auf seiner Open-Data-Seite verlangt
    label: 'Lawinenwarndienst Kärnten, Amt der Kärntner Landesregierung',
    url: 'https://smet.hydrographie.info/stations_ktn_destiny.geojson',
    units: 'si',
    home: 'https://lawinenwarndienst.ktn.gv.at/info/opendata',
    license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/deed.de' },
  },
  { id: 'noe', label: 'LWD Niederösterreich', url: 'https://lawinen.at/smet/noe/stations_noe.geojson', units: 'si', home: 'https://lawinen.at' },
  { id: 'ooe', label: 'LWD Oberösterreich', url: 'https://lawinen.at/smet/ooe/stations_ooe.geojson', units: 'si', home: 'https://lawinen.at' },
  { id: 'vor', label: 'LWD Vorarlberg', url: 'https://lawinen.at/smet/vor/stations_vor.geojson', units: 'si', home: 'https://lawinen.at' },
]

/** Betreiber, deren Stationen NICHT übernommen werden */
const EXCLUDED_OPERATOR = /geosphere|zamg|öbb|oebb|bundesbahn/i

/** Gültige Bereiche in Anzeigeeinheiten; außerhalb (z. B. SMET-Fehlwert −777) = kein Wert */
const VALID: Record<LawisField, [number, number]> = {
  hs: [0, 1500],
  hsd24: [-300, 300],
  hsd48: [-300, 300],
  hsd72: [-300, 300],
  ta: [-50, 45],
  rh: [0, 100],
  vw: [0, 300],
  vwx: [0, 350],
  dw: [0, 360],
  tss: [-60, 5],
  rr24: [0, 500],
  rr48: [0, 700],
  rr72: [0, 900],
}

type Conv = (x: number) => number
const id: Conv = (x) => x
const mToCm: Conv = (x) => x * 100
const kToC: Conv = (x) => x - 273.15
const frac: Conv = (x) => x * 100
const msToKmh: Conv = (x) => x * 3.6

/** Feldname der Quelle → [unser Feld, Umrechnung] */
const MAP_SI: Record<string, [LawisField, Conv]> = {
  HS: ['hs', mToCm],
  HSD_24: ['hsd24', mToCm],
  HSD_48: ['hsd48', mToCm],
  HSD_72: ['hsd72', mToCm],
  TA: ['ta', kToC],
  RH: ['rh', frac],
  VW: ['vw', msToKmh],
  VW_MAX: ['vwx', msToKmh],
  DW: ['dw', id],
  TSS: ['tss', kToC],
  PSUM_24: ['rr24', id],
  PSUM_48: ['rr48', id],
  PSUM_72: ['rr72', id],
}
const MAP_OGD: Record<string, [LawisField, Conv]> = {
  HS: ['hs', id],
  HSD24: ['hsd24', id],
  HSD48: ['hsd48', id],
  HSD72: ['hsd72', id],
  LT: ['ta', id],
  RH: ['rh', id],
  WG: ['vw', id],
  WG_BOE: ['vwx', id],
  WR: ['dw', id],
  OFT: ['tss', id],
  N24: ['rr24', id],
  N48: ['rr48', id],
  N72: ['rr72', id],
}

interface GeoFeature {
  id?: string | number
  geometry?: { coordinates?: number[] }
  properties?: Record<string, unknown>
}

/** Ein Eintrag einer Quellliste → Station, oder null (ausgeschlossen, ohne Ort, ohne Zeit) */
export function normalizeLawisFeature(f: GeoFeature, src: LawisSource): LawisStation | null {
  const p = f.properties ?? {}
  const op = typeof p.operator === 'string' ? p.operator : ''
  if (EXCLUDED_OPERATOR.test(op)) return null
  const c = f.geometry?.coordinates
  if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null
  const t = typeof p.date === 'string' ? Date.parse(p.date.replace(' ', 'T')) : NaN
  if (!Number.isFinite(t)) return null
  const map = src.units === 'si' ? MAP_SI : MAP_OGD
  const v: LawisValues = {}
  for (const [k, [field, conv]] of Object.entries(map)) {
    const raw = p[k]
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    const x = conv(raw)
    const [lo, hi] = VALID[field]
    if (x < lo || x > hi) continue
    v[field] = Math.round(x * 10) / 10
  }
  const name = typeof p.name === 'string' ? p.name : String(f.id ?? '?')
  const key = (typeof p.shortName === 'string' && p.shortName) || (typeof p['LWD-Nummer'] === 'string' && p['LWD-Nummer']) || String(f.id ?? name)
  const z = c.length > 2 && Number.isFinite(c[2]) ? Math.round(c[2]) : typeof p.altitude === 'number' ? Math.round(p.altitude) : null
  return { id: `${src.id}:${key}`, name, op, src: src.id, lat: c[1], lon: c[0], z, t, v }
}

/**
 * Alle Quellen zusammenführen. Doppelte (dieselbe Station in zwei Listen, ~100 m) fallen
 * heraus — die zuerst genannte Quelle gewinnt. Stationen ganz ohne Werte bleiben weg.
 */
export function mergeLawis(lists: LawisStation[][]): LawisStation[] {
  const seen = new Set<string>()
  const out: LawisStation[] = []
  for (const list of lists)
    for (const s of list) {
      if (Object.keys(s.v).length === 0) continue
      const k = `${s.lat.toFixed(3)},${s.lon.toFixed(3)}`
      if (seen.has(k)) continue
      seen.add(k)
      out.push(s)
    }
  return out
}

/** Älter als das: die Station zeigt keinen Wert (Sensor ausgefallen, Liste steht) */
export const LAWIS_MAX_AGE_MS = 3 * 3_600_000
