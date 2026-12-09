// Kachelprotokoll `avsat://{z}/{x}/{y}?t=…` für die Flugwetter-Kugel: setzt je Kachel
// das Infrarotbild der fünf geostationären Satelliten zusammen (`config/aviationSatellite.ts`).
// Jede Bildspalte nimmt den Satelliten, der ihrer Länge am nächsten steht und dort
// Daten hat; fehlt er (außerhalb der Erdscheibe, zu hohe Breite), springt der nächste ein.
// Die Spalte genügt als Einheit: der Abstand hängt nur von der Länge ab.

import maplibregl from 'maplibre-gl'
import {
  buildGreyLut,
  GEO_SATS,
  IR_COLORMAP_URL,
  lonDistance,
  satLatWeight,
  satOrder,
  satTileUrl,
  seamWeight,
  tileColumnLon,
  tileNeedsSat,
  tileRowLat,
} from '../config/aviationSatellite'
import { parseGibsColormap } from '../config/gibsReadout'

export const AVSAT_PROTOCOL = 'avsat'
const SIZE = 256

/** Termine je Satellit (ISO), von außen gesetzt; ohne Termin bleibt ein GIBS-Satellit leer. */
let times: Record<string, string | undefined> = {}

export function setSatTimes(next: Record<string, string | undefined>): void {
  times = next
}

/** Kachelvorlage; `key` wechselt mit den Terminen, damit MapLibre neu lädt. */
export function avsatTemplate(key: string): string {
  return `${AVSAT_PROTOCOL}://{z}/{x}/{y}?t=${encodeURIComponent(key)}`
}

/**
 * Grau → NASA-Farbe für die Meteosat-Bilder (EUMETView), einmal je Seite geladen.
 * Fehlt die Farbtabelle, bleibt Meteosat grau — lieber uneinheitlich als leer.
 */
let lutPromise: Promise<Uint8Array | null> | null = null
function greyLut(): Promise<Uint8Array | null> {
  lutPromise ??= fetch(IR_COLORMAP_URL)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((xml) => buildGreyLut(parseGibsColormap(xml)))
    .catch((err: unknown) => {
      console.error('[avsat] Farbtabelle', err)
      lutPromise = null
      return null
    })
  return lutPromise
}

async function loadPixels(url: string, signal: AbortSignal): Promise<Uint8ClampedArray | null> {
  try {
    const r = await fetch(url, { signal })
    if (!r.ok) return null
    const bmp = await createImageBitmap(await r.blob())
    const c = new OffscreenCanvas(SIZE, SIZE)
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bmp, 0, 0, SIZE, SIZE)
    bmp.close()
    return ctx.getImageData(0, 0, SIZE, SIZE).data
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e
    // Eine fehlende Quelle (Wartung, Zeitüberschreitung) lässt nur ihren Teil leer
    return null
  }
}

async function compose(z: number, x: number, y: number, signal: AbortSignal): Promise<ImageBitmap> {
  const lut = await greyLut()
  const sources = await Promise.all(
    GEO_SATS.map((sat) => {
      if (!tileNeedsSat(z, x, sat)) return null
      const url = satTileUrl(sat, z, x, y, times[sat.id])
      return url ? loadPixels(url, signal) : null
    }),
  )
  const out = new ImageData(SIZE, SIZE)
  const dst = out.data
  const rowWeight = new Float32Array(SIZE)
  for (let py = 0; py < SIZE; py++) rowWeight[py] = satLatWeight(tileRowLat(z, y, py, SIZE))
  const rgb = (i: number, o: number, c: number): number => {
    const src = sources[i] as Uint8ClampedArray
    // Graustufe (R = G = B) der Meteosat-Bilder in die Farbtabelle der GIBS-Bilder
    return lut && GEO_SATS[i].source === 'eumetview' ? lut[src[o] * 3 + c] : src[o + c]
  }
  for (let px = 0; px < SIZE; px++) {
    const lon = tileColumnLon(z, x, px, SIZE)
    const order = satOrder(lon).filter((i) => sources[i])
    if (!order.length) continue
    const dist = order.map((i) => lonDistance(lon, GEO_SATS[i].lon))
    for (let py = 0; py < SIZE; py++) {
      const fade = rowWeight[py]
      if (fade <= 0) continue
      const o = (py * SIZE + px) * 4
      // die ersten beiden Satelliten mit Daten an diesem Pixel
      let a = -1
      let b = -1
      for (let k = 0; k < order.length && b < 0; k++) {
        if ((sources[order[k]] as Uint8ClampedArray)[o + 3] < 8) continue
        if (a < 0) a = k
        else b = k
      }
      if (a < 0) continue
      // Mischen nur, wenn der nächste Satellit selbst Daten hat — sonst gilt der Vertreter ganz
      const w = a === 0 && b >= 0 ? seamWeight(dist[a], dist[b]) : 1
      const ia = order[a]
      const ib = b >= 0 ? order[b] : ia
      for (let c = 0; c < 3; c++) dst[o + c] = w * rgb(ia, o, c) + (1 - w) * rgb(ib, o, c)
      dst[o + 3] = (sources[ia] as Uint8ClampedArray)[o + 3] * fade
    }
  }
  return createImageBitmap(out)
}

let registered = false

/** Einmal je Seite (MapLibre hält Protokolle global). */
export function registerAvsatProtocol(): void {
  if (registered) return
  registered = true
  maplibregl.addProtocol(AVSAT_PROTOCOL, async (params: { url: string }, ac: AbortController | undefined) => {
    // MapLibre-Fehler (siehe render/globeProtocol.ts): ohne Controller als abgebrochen beantworten
    if (!ac) throw new DOMException('Kachel bereits abgebrochen', 'AbortError')
    const m = /^avsat:\/\/(\d+)\/(\d+)\/(\d+)/.exec(params.url)
    if (!m) throw new Error(`Satellitenkachel: unbekannte URL ${params.url}`)
    return { data: await compose(+m[1], +m[2], +m[3], ac.signal) }
  })
}
