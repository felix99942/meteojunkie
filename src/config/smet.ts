// SMET-Zeitreihen (MeteoIO-Format, https://code.wsl.ch/snow-models/meteoio) der Lawinenstationen:
// je Station eine Datei, Kopf mit `fields` und `nodata`, darunter eine Zeile je Termin. Einheiten
// sind laut Spezifikation SI (m, K, Anteil, m/s) — umgerechnet wird hier auf die Anzeige.

export interface SmetSeries {
  /** Termine in ms (UTC) */
  t: number[]
  hs: (number | null)[]
  ta: (number | null)[]
  td: (number | null)[]
  tss: (number | null)[]
  rh: (number | null)[]
  vw: (number | null)[]
  vwx: (number | null)[]
  dw: (number | null)[]
  /** Niederschlag je Messintervall (mm) */
  psum: (number | null)[]
}

type Key = Exclude<keyof SmetSeries, 't'>

/** SMET-Feld → Anzeigegröße, Umrechnung, gültiger Bereich in Anzeigeeinheit */
const FIELDS: Record<string, { key: Key; conv: (x: number) => number; lo: number; hi: number }> = {
  HS: { key: 'hs', conv: (x) => Math.round(x * 1000) / 10, lo: 0, hi: 1500 },
  TA: { key: 'ta', conv: (x) => Math.round((x - 273.15) * 10) / 10, lo: -50, hi: 45 },
  TD: { key: 'td', conv: (x) => Math.round((x - 273.15) * 10) / 10, lo: -60, hi: 35 },
  TSS: { key: 'tss', conv: (x) => Math.round((x - 273.15) * 10) / 10, lo: -50, hi: 5 },
  RH: { key: 'rh', conv: (x) => Math.round(x * 1000) / 10, lo: 0, hi: 100 },
  VW: { key: 'vw', conv: (x) => Math.round(x * 36) / 10, lo: 0, hi: 300 },
  VW_MAX: { key: 'vwx', conv: (x) => Math.round(x * 36) / 10, lo: 0, hi: 400 },
  DW: { key: 'dw', conv: (x) => Math.round(x), lo: 0, hi: 360 },
  PSUM: { key: 'psum', conv: (x) => Math.round(x * 10) / 10, lo: 0, hi: 200 },
}

export function parseSmet(text: string): SmetSeries {
  const out: SmetSeries = { t: [], hs: [], ta: [], td: [], tss: [], rh: [], vw: [], vwx: [], dw: [], psum: [] }
  let fields: string[] = []
  let nodata = -777
  let inData = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (!inData) {
      if (line === '[DATA]') {
        inData = true
        continue
      }
      const m = /^(\w+)\s*=\s*(.*)$/.exec(line)
      if (m?.[1] === 'fields') fields = m[2].trim().split(/\s+/)
      else if (m?.[1] === 'nodata') nodata = Number(m[2])
      continue
    }
    const cells = line.split(/\s+/)
    const ti = fields.indexOf('timestamp')
    const t = Date.parse(ti >= 0 ? cells[ti] : cells[0])
    if (!Number.isFinite(t)) continue
    out.t.push(t)
    const row = out.t.length - 1
    for (const k of Object.keys(out) as (keyof SmetSeries)[]) if (k !== 't') out[k].push(null)
    fields.forEach((f, i) => {
      const def = FIELDS[f]
      if (!def) return
      const x = Number(cells[i])
      if (!Number.isFinite(x) || x === nodata) return
      const v = def.conv(x)
      if (v >= def.lo && v <= def.hi) out[def.key][row] = v
    })
  }
  return out
}

/** Größen, für die die Datei überhaupt einen Wert hat */
export const smetHas = (s: SmetSeries, k: Key) => s[k].some((v) => v != null)
