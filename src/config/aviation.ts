// Flugwetter (seit 2026-12-09): METAR, TAF und SIGMET weltweit vom Aviation Weather
// Center der NOAA, über den eigenen Proxy (`/api/avwx/…`, worker/aviation.ts).
// Hier stehen Typen, Farben und die reinen Rechenkerne (mit Tests); das Laden steht
// in `api/aviation.ts`, die Anzeige in `components/AviationPanel.tsx`.
//
// Zwei Quellen, live geprüft am 09.12.2026:
// - die SAMMELDATEI aller METAR (CSV, ~5.200 Stationen) für die Punkte der Kugel —
//   die API kappt eine weltweite Abfrage bei ~160 Meldungen;
// - die API je Station (JSON) für den gewählten Platz: METAR und TAF dort schon
//   ZERLEGT (TAF samt Änderungsgruppen), daraus entsteht der Klartext.

/** Vorgewählter Flugplatz: Salzburg, wie der Vorgabe-Ort der übrigen Bereiche. */
export const DEFAULT_AIRPORT = 'LOWS'

export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR'

export interface CloudLayer {
  cover: string
  /** Wolkenbasis in ft über Grund */
  base: number | null
  type?: string | null
}

/** Ein Punkt der Kugel, aus der Sammeldatei. */
export interface MetarPoint {
  id: string
  lat: number
  lon: number
  cat: FlightCategory | null
  /** Beobachtungszeit, Unix-Sekunden */
  obsTime: number
  raw: string
}

/** METAR je Station aus der API (JSON). */
export interface Metar {
  icaoId: string
  name: string
  lat: number
  lon: number
  /** Platzhöhe in m */
  elev: number | null
  /** Beobachtungszeit, Unix-Sekunden */
  obsTime: number
  rawOb: string
  temp: number | null
  dewp: number | null
  /** Grad oder 'VRB' */
  wdir: number | string | null
  wspd: number | null
  wgst?: number | null
  /** Statute Miles; '6+' = mindestens 6 SM (in Europa: 10 km oder mehr) */
  visib: number | string | null
  /** QNH in hPa */
  altim: number | null
  wxString?: string | null
  clouds: CloudLayer[]
  fltCat?: string | null
}

/** Eine Gruppe des TAF, vom AWC zerlegt. */
export interface TafForecast {
  timeFrom: number
  timeTo: number
  /** Bei BECMG: Ende des Übergangs */
  timeBec: number | null
  /** null = Grundvorhersage; sonst FM, BECMG, TEMPO oder PROB */
  fcstChange: string | null
  probability: number | null
  wdir: number | string | null
  wspd: number | null
  wgst: number | null
  wshearHgt: number | null
  wshearDir: number | null
  wshearSpd: number | null
  visib: number | string | null
  vertVis: number | null
  wxString: string | null
  notDecoded: string | null
  clouds: CloudLayer[]
  icgTurb: { impactVar: string; intensity: number; minAlt: number; maxAlt: number }[]
  temp: { validTime: number; surfaceTemp: number; maxOrMin: string }[]
}

export interface Taf {
  icaoId: string
  name: string
  rawTAF: string
  issueTime: string
  validTimeFrom: number
  validTimeTo: number
  fcsts: TafForecast[]
}

export interface Sigmet {
  icaoId: string
  firId: string
  firName: string
  validTimeFrom: number
  validTimeTo: number
  /** laufende Nummer der Meldung in ihrer FIR */
  seriesId?: string | null
  hazard: string
  qualifier: string | null
  /** ft; 0 = Boden */
  base: number | null
  /** ft */
  top: number | null
  geom: string
  coords: { lat: number; lon: number }[]
  dir?: string | null
  spd?: string | null
  chng?: string | null
  rawSigmet: string
}

/**
 * Farben der Flugwetterkategorien nach der üblichen Konvention der
 * Flugwetterdienste (grün/blau/rot/magenta) — wer METAR-Karten kennt, liest sie
 * ohne Legende. Aufgehellt für den dunklen Hintergrund.
 */
export const CATEGORY_COLORS: Record<FlightCategory, string> = {
  VFR: '#4cc76a',
  MVFR: '#5a9bf0',
  IFR: '#ef5d50',
  LIFR: '#d866d8',
}
/** Stationen ohne Kategorie (fehlende Sicht/Wolken in der Meldung) */
export const NO_CATEGORY_COLOR = '#80838a'

export const CATEGORY_TEXT: Record<FlightCategory, string> = {
  VFR: 'Wolkenuntergrenze über 3000 ft und Sicht über 5 SM (8 km)',
  MVFR: 'Wolkenuntergrenze 1000–3000 ft oder Sicht 3–5 SM (5–8 km)',
  IFR: 'Wolkenuntergrenze 500–999 ft oder Sicht 1–3 SM (1,6–5 km)',
  LIFR: 'Wolkenuntergrenze unter 500 ft oder Sicht unter 1 SM (1,6 km)',
}

/** SIGMET-Gefahren: deutsche Bezeichnung und Farbe der Fläche. */
export const HAZARDS: Record<string, { label: string; color: string }> = {
  TS: { label: 'Gewitter', color: '#ff6b5b' },
  TURB: { label: 'Turbulenz', color: '#f0a030' },
  ICE: { label: 'Vereisung', color: '#5ec8f0' },
  MTW: { label: 'Leewellen', color: '#b48cf0' },
  VA: { label: 'Vulkanasche', color: '#c8c8c8' },
  TC: { label: 'Tropischer Wirbelsturm', color: '#ff6b5b' },
  DS: { label: 'Staubsturm', color: '#d8b070' },
  SS: { label: 'Sandsturm', color: '#d8b070' },
  RDOACT: { label: 'Radioaktive Wolke', color: '#e8e070' },
}

export function hazardInfo(hazard: string): { label: string; color: string } {
  return HAZARDS[hazard] ?? { label: hazard, color: '#e8e070' }
}

const SM_TO_KM = 1.609344

/** Sicht in Statute Miles; '6+' zählt als 6 (= „mindestens"). */
export function visibilitySm(v: Metar['visib']): number | null {
  if (v == null) return null
  if (typeof v === 'number') return v
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : null
}

/** Wolkenuntergrenze (Ceiling): unterste Schicht BKN, OVC oder vertikale Sicht, in ft. */
export function ceilingFt(clouds: CloudLayer[]): number | null {
  let min: number | null = null
  for (const c of clouds) {
    if (!['BKN', 'OVC', 'OVX', 'VV'].includes(c.cover) || c.base == null) continue
    if (min == null || c.base < min) min = c.base
  }
  return min
}

function asCategory(v: string | null | undefined): FlightCategory | null {
  return v === 'VFR' || v === 'MVFR' || v === 'IFR' || v === 'LIFR' ? v : null
}

/**
 * Flugwetterkategorie. Bevorzugt die des AWC; fehlt sie (~9 % der Meldungen),
 * wird sie aus Wolkenuntergrenze und Sicht nachgerechnet. Ohne beides: null —
 * lieber keine Farbe als eine geratene.
 */
export function flightCategory(m: Pick<Metar, 'fltCat' | 'clouds' | 'visib'>): FlightCategory | null {
  const given = asCategory(m.fltCat)
  if (given) return given
  const ceil = ceilingFt(m.clouds ?? [])
  const vis = visibilitySm(m.visib)
  if (ceil == null && vis == null) return null
  const c = ceil ?? Infinity
  const v = vis ?? Infinity
  if (c < 500 || v < 1) return 'LIFR'
  if (c < 1000 || v < 3) return 'IFR'
  if (c <= 3000 || v <= 5) return 'MVFR'
  return 'VFR'
}

/**
 * Sammeldatei `metars.cache.csv` lesen. Nur das erste Feld (Rohtext) steht in
 * Anführungszeichen, der Rest enthält keine Kommas (geprüft an 5.176 Zeilen) —
 * deshalb genügt ein Schnitt nach dem schließenden Anführungszeichen. Die Spalten
 * werden über den KOPF gesucht, nicht über feste Positionen. Je Station bleibt die
 * jüngste Meldung; Zeilen ohne Koordinaten fallen weg.
 */
export function parseMetarCsv(text: string): MetarPoint[] {
  const lines = text.split('\n')
  const head = lines[0]?.split(',') ?? []
  const col = (name: string) => head.indexOf(name)
  const iId = col('station_id'), iTime = col('observation_time'), iLat = col('latitude'), iLon = col('longitude')
  const iCat = col('flight_category')
  if (iId < 0 || iLat < 0 || iLon < 0) return []
  const byId = new Map<string, MetarPoint>()
  for (let n = 1; n < lines.length; n++) {
    const line = lines[n]
    if (!line) continue
    let raw: string
    let rest: string
    if (line.startsWith('"')) {
      const end = line.indexOf('",', 1)
      if (end < 0) continue
      raw = line.slice(1, end).replace(/""/g, '"')
      rest = line.slice(end + 2)
    } else {
      const end = line.indexOf(',')
      raw = line.slice(0, end)
      rest = line.slice(end + 1)
    }
    // Spalte 0 ist der Rohtext — die übrigen Indizes verschieben sich um eins
    const f = rest.split(',')
    const at = (i: number) => (i > 0 ? f[i - 1] : undefined)
    const lat = parseFloat(at(iLat) ?? '')
    const lon = parseFloat(at(iLon) ?? '')
    const id = at(iId)
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const obsTime = Date.parse(at(iTime) ?? '') / 1000
    const p: MetarPoint = { id, lat, lon, cat: asCategory(at(iCat)), obsTime: Number.isFinite(obsTime) ? obsTime : 0, raw }
    const prev = byId.get(id)
    if (!prev || p.obsTime > prev.obsTime) byId.set(id, p)
  }
  return [...byId.values()]
}

// --- Klartext ---------------------------------------------------------------

/** Wolkenmenge in Achteln, wie sie im Wetterbericht steht. */
const COVER_TEXT: Record<string, string> = {
  FEW: 'wenige Wolken (1–2/8)',
  SCT: 'aufgelockert (3–4/8)',
  BKN: 'durchbrochen (5–7/8)',
  OVC: 'bedeckt (8/8)',
  OVX: 'Himmel nicht erkennbar',
  VV: 'vertikale Sicht',
  SKC: 'wolkenlos',
  CLR: 'keine Wolken unter 12.000 ft (automatisch)',
  NSC: 'keine signifikanten Wolken',
  NCD: 'keine Wolken erkannt (automatisch)',
  CAVOK: 'CAVOK — Sicht ≥ 10 km, keine Wolken unter 5000 ft, kein CB, kein Wetter',
}
const CLOUD_TYPE: Record<string, string> = { CB: 'Cumulonimbus (Gewitterwolke)', TCU: 'aufgetürmte Cumuli' }

export function describeCloud(c: CloudLayer): string {
  const cover = COVER_TEXT[c.cover] ?? c.cover
  if (c.base == null) return cover
  const type = c.type && CLOUD_TYPE[c.type] ? `, ${CLOUD_TYPE[c.type]}` : ''
  return `${cover} in ${c.base.toLocaleString('de-DE')} ft (${Math.round(c.base * 0.3048).toLocaleString('de-DE')} m)${type}`
}

const WX_INTENSITY: Record<string, string> = { '-': 'leichter', '+': 'starker' }
const WX_DESCRIPTOR: Record<string, string> = {
  MI: 'flacher',
  BC: 'schwadenförmiger',
  PR: 'teilweiser',
  DR: 'fegender',
  BL: 'treibender',
  SH: 'Schauer:',
  TS: 'Gewitter',
  FZ: 'gefrierender',
}
const WX_PHENOMENON: Record<string, string> = {
  DZ: 'Sprühregen',
  RA: 'Regen',
  SN: 'Schnee',
  SG: 'Schneegriesel',
  PL: 'Eiskörner',
  GR: 'Hagel',
  GS: 'Graupel',
  IC: 'Eisnadeln',
  UP: 'unbekannter Niederschlag',
  BR: 'feuchter Dunst',
  FG: 'Nebel',
  FU: 'Rauch',
  VA: 'Vulkanasche',
  DU: 'Staub',
  SA: 'Sand',
  HZ: 'trockener Dunst',
  PO: 'Staubwirbel',
  SQ: 'Böenwalze',
  FC: 'Trichterwolke (Tornado/Wasserhose)',
  SS: 'Sandsturm',
  DS: 'Staubsturm',
}

/** Eine Wettergruppe („-SHRA", „+TSRAGR", „VCFG", „FZFG") in Worte. */
export function describeWxGroup(group: string): string {
  let g = group
  const parts: string[] = []
  let vicinity = false
  if (g.startsWith('VC')) {
    vicinity = true
    g = g.slice(2)
  }
  const intensity = WX_INTENSITY[g[0]]
  if (intensity) {
    parts.push(intensity)
    g = g.slice(1)
  }
  const desc = WX_DESCRIPTOR[g.slice(0, 2)]
  if (desc) {
    parts.push(desc)
    g = g.slice(2)
  }
  const phen: string[] = []
  while (g.length >= 2) {
    const p = WX_PHENOMENON[g.slice(0, 2)]
    if (!p) return group
    phen.push(p)
    g = g.slice(2)
  }
  if (g.length) return group
  if (phen.length) parts.push(phen.join(' und '))
  const text = parts.join(' ').replace(/ :/, ':')
  return vicinity ? `${text} in der Umgebung` : text
}

/** Wetter-Zeichenkette (mehrere Gruppen, durch Leerzeichen) in Worte. */
export function describeWx(wx: string | null | undefined): string | null {
  if (!wx) return null
  const groups = wx.trim().split(/\s+/).filter(Boolean)
  if (groups.includes('NSW')) return 'kein signifikantes Wetter mehr'
  return groups.map(describeWxGroup).join(', ')
}

/** Sicht für die Anzeige in km (Europa meldet in Metern). */
export function formatVisibility(v: Metar['visib']): string {
  if (v === '6+') return '≥ 10 km'
  const sm = visibilitySm(v)
  if (sm == null) return '—'
  const km = sm * SM_TO_KM
  return km < 5 ? `${km.toFixed(1).replace('.', ',')} km` : `${Math.round(km)} km`
}

export function formatWind(m: Pick<Metar, 'wdir' | 'wspd' | 'wgst'>, withKmh = false): string {
  if (m.wspd == null) return '—'
  if (m.wspd === 0) return 'Windstille'
  const dir = m.wdir === 'VRB' ? 'umlaufend' : m.wdir == null ? '' : `${String(m.wdir).padStart(3, '0')}°`
  const kmh = (kt: number) => (withKmh ? ` (${Math.round(kt * 1.852)} km/h)` : '')
  const gust = m.wgst ? `, Böen ${m.wgst} kt${kmh(m.wgst)}` : ''
  return `${dir} ${m.wspd} kt${kmh(m.wspd)}${gust}`.trim()
}

export function formatClouds(clouds: CloudLayer[]): string {
  if (!clouds?.length) return '—'
  return clouds
    .map((c) => (c.base == null ? c.cover : `${c.cover} ${c.base} ft${c.type ? ` ${c.type}` : ''}`))
    .join(' · ')
}

/** Relative Feuchte aus Temperatur und Taupunkt (Magnus-Formel), in %. */
export function relativeHumidity(t: number, td: number): number {
  const e = (x: number) => Math.exp((17.62 * x) / (243.12 + x))
  return Math.round((100 * e(td)) / e(t))
}

/**
 * Trend am Ende des METAR (NOSIG, BECMG …, TEMPO …) und die Bemerkungen (RMK).
 * Die zerlegte API-Antwort führt beide nicht, sie stehen nur im Rohtext.
 */
export function metarTail(raw: string): { trend: string | null; remarks: string | null } {
  const rmkAt = raw.search(/ RMK /)
  const body = rmkAt >= 0 ? raw.slice(0, rmkAt) : raw
  const remarks = rmkAt >= 0 ? raw.slice(rmkAt + 5).replace(/=$/, '').trim() : null
  const m = body.match(/ ((?:NOSIG|BECMG|TEMPO)\b.*)$/)
  return { trend: m ? m[1].replace(/=$/, '').trim() : null, remarks }
}

/** Höhe einer SIGMET-Grenze: Boden, Flugfläche ab 10.000 ft (wie im Original), sonst ft. */
export function formatLevel(ft: number | null): string {
  if (ft == null) return '?'
  if (ft === 0) return 'Boden'
  return ft >= 10000 ? `FL${String(Math.round(ft / 100)).padStart(3, '0')}` : `${ft} ft`
}

/** Uhrzeit in UTC, wie in der Luftfahrt üblich: „09.12. 14:50 UTC". */
export function formatUtc(unixSec: number, withDate = true): string {
  const d = new Date(unixSec * 1000)
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  if (!withDate) return `${hm} UTC`
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}. ${hm} UTC`
}

/** Zeitraum kompakt: am selben Tag „09.12. 18:00–21:00 UTC", bis Mitternacht „…–24:00 UTC". */
export function formatPeriod(from: number, to: number): string {
  const day = (sec: number) => formatUtc(sec).slice(0, 6)
  if (day(from) === day(to)) return `${formatUtc(from)}–${formatUtc(to, false)}`
  const endsAtMidnight = to % 86400 === 0 && to - from <= 86400
  if (endsAtMidnight) return `${formatUtc(from)}–24:00 UTC`
  return `${formatUtc(from)} – ${formatUtc(to)}`
}

/** Alter einer Meldung in Minuten. */
export function ageMinutes(unixSec: number, nowMs: number): number {
  return Math.max(0, Math.round((nowMs - unixSec * 1000) / 60000))
}

/**
 * TAF in Zeilen umbrechen, wie man ihn liest: eine Zeile je Änderungsgruppe
 * (BECMG, TEMPO, FMddhhmm, PROBnn — PROBnn TEMPO bleibt beisammen).
 */
export function tafLines(raw: string): string[] {
  const text = raw.replace(/\s+/g, ' ').trim()
  const parts = text.split(/ (?=(?:BECMG|TEMPO|FM\d{6}|PROB\d{2})\b)/)
  const out: string[] = []
  for (const p of parts) {
    // „PROB40" allein vor „TEMPO …" gehört zur nächsten Zeile
    if (out.length && /^PROB\d{2}$/.test(out[out.length - 1])) out[out.length - 1] += ` ${p}`
    else out.push(p)
  }
  return out
}

/** Überschrift einer TAF-Gruppe: was für eine Änderung, wann, wie wahrscheinlich. */
export function tafGroupTitle(f: Pick<TafForecast, 'fcstChange' | 'probability' | 'timeFrom' | 'timeTo' | 'timeBec'>): string {
  const prob = f.probability ? `${f.probability} % Wahrscheinlichkeit` : ''
  const period = formatPeriod(f.timeFrom, f.timeTo)
  switch (f.fcstChange) {
    case null:
      return `Grundvorhersage ${period}`
    case 'FM':
      return `Ab ${formatUtc(f.timeFrom)}`
    case 'BECMG':
      return `Allmählicher Übergang ${formatPeriod(f.timeFrom, f.timeBec ?? f.timeTo)}`
    case 'TEMPO':
      return `Zeitweise ${period}${prob ? ` · ${prob}` : ''}`
    case 'PROB':
      return `${prob || 'Wahrscheinlich'} ${period}`
    default:
      return `${f.fcstChange} ${period}`
  }
}

const IMPACT: Record<string, string> = { ICE: 'Vereisung', TURB: 'Turbulenz' }

/** Inhalt einer TAF-Gruppe als Zeilen „Größe: Wert" — nur was die Gruppe ändert. */
export function tafGroupItems(f: TafForecast): [string, string][] {
  const out: [string, string][] = []
  if (f.wspd != null) out.push(['Wind', formatWind({ wdir: f.wdir, wspd: f.wspd, wgst: f.wgst }, true)])
  if (f.wshearHgt != null)
    out.push(['Windscherung', `in ${f.wshearHgt} ft: ${String(f.wshearDir ?? '').padStart(3, '0')}° ${f.wshearSpd ?? '?'} kt`])
  if (f.visib != null) out.push(['Sicht', formatVisibility(f.visib)])
  const wx = describeWx(f.wxString)
  if (wx) out.push(['Wetter', wx])
  if (f.vertVis != null) out.push(['Vertikale Sicht', `${f.vertVis} ft`])
  if (f.clouds?.length) out.push(['Wolken', f.clouds.map(describeCloud).join('; ')])
  for (const it of f.icgTurb ?? [])
    out.push([IMPACT[it.impactVar] ?? it.impactVar, `Stufe ${it.intensity}, ${it.minAlt}–${it.maxAlt} ft`])
  for (const t of f.temp ?? [])
    out.push([t.maxOrMin === 'MAX' ? 'Höchsttemperatur' : 'Tiefsttemperatur', `${t.surfaceTemp} °C um ${formatUtc(t.validTime)}`])
  if (f.notDecoded) out.push(['Nicht entschlüsselt', f.notDecoded])
  return out
}

/** Gilt die Meldung jetzt oder später noch? */
export function sigmetActive(s: Pick<Sigmet, 'validTimeTo'>, nowMs: number): boolean {
  return s.validTimeTo * 1000 > nowMs
}

/** Kennung eingegeben? Vier Zeichen, Buchstaben/Ziffern (ICAO). */
export function normalizeIcao(input: string): string | null {
  const v = input.trim().toUpperCase()
  return /^[A-Z0-9]{4}$/.test(v) ? v : null
}

/** Österreich zuerst (LO…), dann nach Kennung. */
export function airportOrder(a: { id: string }, b: { id: string }): number {
  const at = (x: string) => (x.startsWith('LO') ? 0 : 1)
  return at(a.id) - at(b.id) || a.id.localeCompare(b.id)
}
