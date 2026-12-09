// Infrarot-Satellitenbild über die GANZE Erde für die Flugwetter-Kugel (seit 2026-12-09).
//
// Fünf geostationäre Satelliten, zusammen lückenlos bis etwa 70° Breite:
//   GOES-West (137,2° W) und GOES-East (75,2° W) sowie Himawari-9 (140,7° O)
//   über NASA GIBS (WMTS-Kacheln, Kanal 13 „clean IR" 10,3 µm, NASA-Farbtabelle),
//   MTG-I1 (0°) und Meteosat IODC (45,5° O) über EUMETView (WMS, 10,5 bzw. 10,8 µm,
//   Graustufen — eine farbige Fassung bietet der Dienst nicht an).
// Alle live geprüft 2026-12-09: CORS offen, ohne Schlüssel, PNG mit Transparenz
// außerhalb der Erdscheibe.
//
// Die Bilder ÜBERLAPPEN, und am Rand der Erdscheibe sind sie stark verzerrt (schräger
// Blick, Wolken scheinbar verschoben). Einfach übereinandergelegt sähe man genau diese
// Ränder. Deshalb setzt `render/aviationSatTiles.ts` jede Kachel selbst zusammen: jeder
// Bildpunkt kommt vom Satelliten, der dieser Länge am NÄCHSTEN steht und dort Daten hat.

import { parseTimeDomain } from './wmsTime'

export interface GeoSat {
  id: string
  label: string
  /** Länge des Subsatellitenpunkts */
  lon: number
  source: 'gibs' | 'eumetview'
  /** GIBS-Layer bzw. EUMETView `workspace:layer` */
  layer: string
}

export const GEO_SATS: GeoSat[] = [
  { id: 'goes-west', label: 'GOES-West', lon: -137.2, source: 'gibs', layer: 'GOES-West_ABI_Band13_Clean_Infrared' },
  { id: 'goes-east', label: 'GOES-East', lon: -75.2, source: 'gibs', layer: 'GOES-East_ABI_Band13_Clean_Infrared' },
  { id: 'mtg', label: 'MTG', lon: 0, source: 'eumetview', layer: 'mtg_fd:ir105_hrfi' },
  { id: 'iodc', label: 'Meteosat IODC', lon: 45.5, source: 'eumetview', layer: 'msg_iodc:ir108' },
  { id: 'himawari', label: 'Himawari', lon: 140.7, source: 'gibs', layer: 'Himawari_AHI_Band13_Clean_Infrared' },
]

/**
 * Weiter als so viele Grad Länge vom Subsatellitenpunkt nimmt ein Satellit nichts
 * bei: dort sieht er die Erde unter flachem Winkel, und der Nachbar ist ohnehin näher.
 */
export const MAX_SAT_DISTANCE = 80

/**
 * Polwärts AUSBLENDEN (seit 2026-12-09, gemeldet): über ~65° sieht jeder geostationäre
 * Satellit die Erde nur noch streifend — grobe Blockpixel, Wolken stark versetzt, und
 * jeder Satellit endet an einer anderen Breite. Auf der Kugel ergab das am Pol harte
 * Keile zwischen den Satelliten und ein gezacktes schwarzes Loch. Von `SAT_FADE_START`
 * bis `SAT_FADE_END` wird das Bild weich durchsichtig, darüber gibt es keinen Wert.
 */
export const SAT_FADE_START = 62
export const SAT_FADE_END = 72

/** Deckkraft des Satellitenbilds bei dieser Breite (1 … 0). */
export function satLatWeight(lat: number): number {
  const a = Math.abs(lat)
  return a <= SAT_FADE_START ? 1 : a >= SAT_FADE_END ? 0 : (SAT_FADE_END - a) / (SAT_FADE_END - SAT_FADE_START)
}

/**
 * Breite der ÜBERBLENDUNG an der Naht zweier Satelliten (Grad Länge): statt einer harten
 * Kante wird über diese Breite gemischt — die Bilder zweier Satelliten unterscheiden
 * sich im Blickwinkel, die Kante war sonst als Stufe zu sehen.
 */
export const SAT_BLEND_DEG = 6

/** Gewicht des näheren Satelliten bei den Abständen d1 ≤ d2 (0,5 an der Naht, 1 ab BLEND/2 davor). */
export function seamWeight(d1: number, d2: number): number {
  return Math.max(0, Math.min(1, 0.5 + (d2 - d1) / SAT_BLEND_DEG))
}

/** Breite in der Mitte der Pixelzeile `py` einer Web-Mercator-Kachel. */
export function tileRowLat(z: number, y: number, py: number, size = 256): number {
  const n = Math.PI * (1 - (2 * (y * size + py + 0.5)) / (size * 2 ** z))
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI
}

/** Kleinster Abstand zweier Längen in Grad (über die Datumsgrenze hinweg). */
export function lonDistance(a: number, b: number): number {
  const d = Math.abs(((a - b + 540) % 360) - 180)
  return d
}

/** Satelliten für diese Länge, der nächste zuerst; zu ferne fallen weg. */
export function satOrder(lon: number, sats: readonly GeoSat[] = GEO_SATS): number[] {
  return sats
    .map((s, i) => ({ i, d: lonDistance(lon, s.lon) }))
    .filter((x) => x.d <= MAX_SAT_DISTANCE)
    .sort((a, b) => a.d - b.d)
    .map((x) => x.i)
}

/** Länge in der Mitte der Pixelspalte `px` einer Web-Mercator-Kachel. */
export function tileColumnLon(z: number, x: number, px: number, size = 256): number {
  return ((x * size + px + 0.5) / (size * 2 ** z)) * 360 - 180
}

/** Längenbereich einer Kachel. */
export function tileLonRange(z: number, x: number): [number, number] {
  const n = 2 ** z
  return [(x / n) * 360 - 180, ((x + 1) / n) * 360 - 180]
}

/** Braucht die Kachel diesen Satelliten überhaupt (liegt ein Teil in seiner Reichweite)? */
export function tileNeedsSat(z: number, x: number, sat: GeoSat): boolean {
  const [w, e] = tileLonRange(z, x)
  if (e - w >= 180) return true
  // nächster Punkt des Bereichs zur Satellitenlänge
  const inside = lonDistance((w + e) / 2, sat.lon) <= (e - w) / 2
  const d = inside ? 0 : Math.min(lonDistance(w, sat.lon), lonDistance(e, sat.lon))
  return d <= MAX_SAT_DISTANCE
}

/** Web-Mercator-Ausdehnung einer Kachel in Metern (für die WMS-Abfrage). */
export function tileBbox3857(z: number, x: number, y: number): [number, number, number, number] {
  const R = 20037508.342789244
  const size = (2 * R) / 2 ** z
  const minx = -R + x * size
  const maxy = R - y * size
  return [minx, maxy - size, minx + size, maxy]
}

const GIBS_WMTS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best'
const EUMETVIEW_WMS = 'https://view.eumetsat.int/geoserver/wms'

/** Höchste Kachelstufe: GIBS führt die Infrarotbilder auf Stufe 6 (2,4 km/px). */
export const SAT_MAX_ZOOM = 6

/** Adresse der Quellkachel. `time` als ISO-Zeit; bei EUMETView optional (dann der neueste Termin). */
export function satTileUrl(sat: GeoSat, z: number, x: number, y: number, time: string | undefined): string | null {
  if (sat.source === 'gibs') {
    if (!time) return null
    return `${GIBS_WMTS}/${sat.layer}/default/${time}/GoogleMapsCompatible_Level6/${z}/${y}/${x}.png`
  }
  const [a, b, c, d] = tileBbox3857(z, x, y)
  const q = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetMap',
    layers: sat.layer,
    styles: '',
    format: 'image/png',
    transparent: 'true',
    crs: 'EPSG:3857',
    width: '256',
    height: '256',
    bbox: [a, b, c, d].map((v) => v.toFixed(2)).join(','),
  })
  if (time) q.set('time', time)
  return `${EUMETVIEW_WMS}?${q.toString()}`
}

/**
 * So viele der jüngsten gemeldeten GIBS-Termine bleiben weg: GIBS meldet einen
 * Termin, bevor sein Bild fertig ist (gemessen am Satellitenbereich, `GIBS_TRIM_STEPS`).
 */
const GIBS_TRIM = 2

/** Zeitdomäne bei GIBS: „DescribeDomains" der letzten zwei Tage (wenige hundert Bytes). */
export function gibsDomainUrl(sat: GeoSat, now: number): string {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/${sat.layer}/default/GoogleMapsCompatible_Level6/all/${day(now - 86_400_000)}T00:00:00Z--${day(now)}T23:59:59Z.xml`
}

/** Neuester fertiger GIBS-Termin aus der DescribeDomains-Antwort, als ISO-Zeit. */
export function parseGibsLatest(xml: string): string | null {
  const m = /<Domain>([^<]*)<\/Domain>/.exec(xml)
  const domain = m ? parseTimeDomain(m[1]) : null
  if (!domain) return null
  let t = domain.end - GIBS_TRIM * domain.stepMs
  // Gemeldete Lücken (Wartungsfenster) überspringen
  const missing = new Set(domain.missing ?? [])
  while (missing.has(t) && t > domain.start) t -= domain.stepMs
  return t > domain.start ? new Date(t).toISOString().replace('.000', '') : null
}

/** Layer-eigenes WMS-Capabilities bei EUMETView (klein, ~6 KB). */
export function eumetviewCapsUrl(sat: GeoSat): string {
  const [ws, name] = sat.layer.split(':')
  return `https://view.eumetsat.int/geoserver/${ws}/${name}/wms?service=WMS&version=1.3.0&request=GetCapabilities`
}

/** Neuester Termin aus dem `default` der Zeitdimension. */
export function parseEumetviewLatest(xml: string): string | null {
  const m = /<Dimension[^>]*name="time"[^>]*default="([^"]+)"/.exec(xml)
  return m ? m[1].replace('.000', '') : null
}

/**
 * GRAUWERT → TEMPERATUR der EUMETView-Infrarotbilder (MTG ir105, MSG IODC ir108).
 * EUMETView nennt die Skala nicht, und GetFeatureInfo liefert nur den 8-bit-Rohwert
 * (MTG `GRAY_INDEX` 1–255, kalt = klein; im Bild invertiert, Grau ≈ 255 − Rohwert. IODC
 * schon als angezeigtes Grau, `RED_BAND`). Die Skala ist LINEAR — GEEICHT am 09.12.2026
 * 20:40 UTC über dem Atlantik, wo MTG und GOES-East gleichzeitig hinsehen: 48.563
 * Bildpunktpaare, GOES-Temperatur über die NASA-Farbtabelle zurückgelesen, Ausgleichsgerade
 * T = 0,386 · Rohwert − 73,6 °C. Bestätigt durch EUMETViews eigenen Farbstil (`style_02`):
 * er färbt ab Rohwert 112 ein, nach der Geraden −30,4 °C — die klassische Schwelle der
 * Infrarot-Einfärbung. Gültig von −73 °C (Rohwert 1) bis +25 °C (255), was darüber oder
 * darunter liegt, ist abgeschnitten. Streuung gegen GOES bis einige K (Blickwinkel, das
 * Eichgebiet liegt für beide am Scheibenrand). IODC an sechs Punkten gegen MTG geprüft:
 * gleiche Skala im warmen Bereich.
 */
export const EUMETVIEW_IR_SLOPE = 0.386
export const EUMETVIEW_IR_OFFSET = -73.6

/** Rohwert (1–255, kalt = klein) → °C. */
export function rawToCelsius(raw: number): number {
  return EUMETVIEW_IR_SLOPE * raw + EUMETVIEW_IR_OFFSET
}

/** ANGEZEIGTER Grauwert (0–255, kalt = hell) → °C. */
export function greyToCelsius(grey: number): number {
  return rawToCelsius(255 - grey)
}

/** Grenzen der EUMETView-Skala: wärmer bzw. kälter wird abgeschnitten. */
export const EUMETVIEW_IR_MAX = rawToCelsius(255)
export const EUMETVIEW_IR_MIN = rawToCelsius(1)

/**
 * Nachschlagetabelle Grau → RGB in der NASA-Farbtabelle (`stops` aus
 * `parseGibsColormap`, nach Temperatur). 256 × 3 Bytes.
 */
export function buildGreyLut(stops: { rgb: [number, number, number]; value: number }[]): Uint8Array {
  const lut = new Uint8Array(256 * 3)
  if (!stops.length) return lut
  for (let g = 0; g < 256; g++) {
    const t = greyToCelsius(g)
    let best = stops[0]
    for (const s of stops) if (Math.abs(s.value - t) < Math.abs(best.value - t)) best = s
    lut.set(best.rgb, g * 3)
  }
  return lut
}

/** Farbtabelle der GIBS-Infrarotbilder (Kanal 13), CORS offen. */
export const IR_COLORMAP_URL = 'https://gibs.earthdata.nasa.gov/colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml'
