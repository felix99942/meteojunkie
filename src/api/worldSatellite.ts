// Weltweites Infrarotbild aus fünf geostationären Satelliten (`config/aviationSatellite.ts`):
// Termine je Satellit und die Temperatur am Mauszeiger. Gebraucht auf der Flugwetter-Kugel
// und im Satellitenbereich („Wolkenobergrenzen weltweit").

import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  EUMETVIEW_IR_MAX,
  EUMETVIEW_IR_MIN,
  eumetviewCapsUrl,
  GEO_SATS,
  gibsDomainUrl,
  greyToCelsius,
  IR_COLORMAP_URL,
  parseEumetviewLatest,
  parseGibsLatest,
  satTileUrl,
  SAT_FADE_END,
  satOrder,
  type GeoSat,
} from '../config/aviationSatellite'
import { loadGibsColormap } from './gibsReadout'
import { tilePixel, valueAtPixel, type ColorStop } from '../config/gibsReadout'
import { cachedIrValue } from '../render/aviationSatTiles'

export type SatTimes = Record<string, string | undefined>

/**
 * Neueste Termine der fünf Satelliten: GIBS über DescribeDomains, EUMETView über das
 * layer-eigene Capabilities. Ein ausgefallener Dienst lässt nur seinen Satelliten leer.
 */
export function useSatTimes(enabled: boolean) {
  return useQuery<SatTimes>({
    queryKey: ['world-ir', 'sat-times'],
    enabled,
    queryFn: async () => {
      const now = Date.now()
      const entries = await Promise.all(
        GEO_SATS.map(async (s) => {
          try {
            const url = s.source === 'gibs' ? gibsDomainUrl(s, now) : eumetviewCapsUrl(s)
            const r = await fetch(url)
            if (!r.ok) return [s.id, undefined] as const
            const xml = await r.text()
            return [s.id, (s.source === 'gibs' ? parseGibsLatest(xml) : parseEumetviewLatest(xml)) ?? undefined] as const
          } catch {
            return [s.id, undefined] as const
          }
        }),
      )
      return Object.fromEntries(entries)
    },
    staleTime: 5 * 60_000,
    // Die Satelliten liefern alle 10–15 min
    refetchInterval: 10 * 60_000,
  })
}

export type WorldIrReadout =
  | { kind: 'value'; value: number; sat: GeoSat; time: string; clipped?: 'warm' | 'cold' }
  | { kind: 'ambiguous'; sat: GeoSat; time: string }
  | { kind: 'nodata' }

/**
 * WERT AM ZEIGER AUS FEINEN KACHELN (seit 2026-12-10, vorher je Punkt ein Netzabruf mit
 * 0,3–1,5 s Wartezeit): je Satellit die Kachel der Stufe 6 (~600 km, Pixel ~2–4 km), die das
 * Bild ohnehin liefert — einmal geladen, liest jede Mausbewegung darin ohne Netz, wie bei
 * den Modellfeldern. GIBS über die NASA-Farbtabelle (`valueAtPixel`), EUMETView über das
 * angezeigte Grau und die lineare Eichung. Gegen die frühere Einzelabfrage gemessen (180
 * Punkte): GOES/Himawari identisch, Meteosat im Median 0,4–0,7 K, an scharfen Wolkenrändern
 * einzelne Pixel mehr — innerhalb der ohnehin genannten ±3–5 K.
 */
const READ_ZOOM = 6
const READ_TILES_MAX = 48
/** Gleichzeitige Kachelabrufe fürs Ablesen — ein schneller Wisch über die Kugel lädt sonst Dutzende */
const READ_LOADS_MAX = 4
const readTiles = new Map<string, Uint8ClampedArray | null | Promise<void>>()
let readLoads = 0
let irStops: ColorStop[] | null = null

function readTile(url: string, onLoad: () => void): Uint8ClampedArray | null | undefined {
  const hit = readTiles.get(url)
  if (hit instanceof Promise) {
    void hit.then(onLoad)
    return undefined
  }
  if (hit !== undefined) {
    readTiles.delete(url)
    readTiles.set(url, hit)
    return hit
  }
  if (readLoads >= READ_LOADS_MAX) return undefined
  readLoads++
  const p = (async () => {
    try {
      const r = await fetch(url)
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      // ohne Farbraumumrechnung und Vormultiplikation — sonst sind es nicht mehr die Tabellenfarben
      const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
      const c = new OffscreenCanvas(256, 256)
      const ctx = c.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(bmp, 0, 0, 256, 256)
      bmp.close()
      readTiles.set(url, ctx.getImageData(0, 0, 256, 256).data)
    } catch {
      readTiles.set(url, null)
    } finally {
      readLoads--
      while (readTiles.size > READ_TILES_MAX) readTiles.delete(readTiles.keys().next().value!)
    }
  })()
  readTiles.set(url, p)
  void p.then(onLoad)
  return undefined
}

/**
 * Temperatur der Wolkenobergrenze am Punkt, vom selben Satelliten, den das Bild dort zeigt
 * (der nächste mit Daten, `satOrder`). undefined = die nötige Kachel lädt noch; `onLoad`
 * meldet, wenn sie da ist.
 */
export function worldIrValue(times: SatTimes, lat: number, lon: number, onLoad: () => void): WorldIrReadout | undefined {
  // polwärts ausgeblendet (`satLatWeight`) — dort gibt es auch keinen Wert
  if (Math.abs(lat) >= SAT_FADE_END) return { kind: 'nodata' }
  if (!irStops) {
    void loadGibsColormap(IR_COLORMAP_URL).then((st) => {
      irStops = st
      onLoad()
    })
    return undefined
  }
  const { x, y, px, py } = tilePixel(lat, lon, READ_ZOOM)
  for (const i of satOrder(lon)) {
    const sat = GEO_SATS[i]
    const time = times[sat.id]
    if (!time) continue
    const url = satTileUrl(sat, READ_ZOOM, x, y, time)
    if (!url) continue
    const d = readTile(url, onLoad)
    if (d === undefined) return undefined
    if (d === null) continue
    const o = (py * 256 + px) * 4
    if (d[o + 3] < 8) continue
    if (sat.source === 'gibs') {
      const v = valueAtPixel(d, 256, px, py, irStops)
      if (v === 'none') continue
      return v == null ? { kind: 'ambiguous', sat, time } : { kind: 'value', value: v, sat, time }
    }
    const v = greyToCelsius(d[o])
    const clipped = v >= EUMETVIEW_IR_MAX - 0.01 ? 'warm' : v <= EUMETVIEW_IR_MIN + 0.01 ? 'cold' : undefined
    return { kind: 'value', value: v, sat, time, ...(clipped ? { clipped } : {}) }
  }
  return { kind: 'nodata' }
}

/**
 * Liegt der Zeiger auf der Kugel? Neben ihr gibt MapLibre den nächsten Punkt am Horizont
 * zurück; zurückprojiziert landet der dann woanders als der Zeiger.
 */
export function onGlobe(
  map: { project: (ll: { lng: number; lat: number }) => { x: number; y: number } },
  e: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } },
): boolean {
  const back = map.project(e.lngLat)
  return Math.hypot(back.x - e.point.x, back.y - e.point.y) < 3
}

/** Zeigerposition: geografisch für die Abfrage, in Pixeln der Karte für die Anzeige. */
export interface MapPointer {
  lat: number
  lon: number
  x: number
  y: number
}

/**
 * Wert am Zeiger, bei jeder Mausbewegung neu und OHNE Wartezeit gelesen (`worldIrValue`).
 * Lädt die feine Kachel der Gegend noch (einmal je ~600 km), steht bis dahin der Wert aus
 * dem gerade sichtbaren Bild da (`cachedIrValue`), sonst null.
 *
 * Vorher je Punkt ein Netzabruf, 120 ms entprellt und an die auf 0,01° gerundete Lage
 * gebunden — herausgezoomt weniger als ein Pixel, jedes Zittern der ruhenden Hand verwarf
 * die Abfrage, und es stand dauerhaft „…" da (gemeldet 2026-12-10).
 */
export function useWorldIrAt(times: SatTimes | undefined, pointer: { lat: number; lon: number } | null): WorldIrReadout | null {
  const [, setTick] = useState(0)
  const bump = useCallback(() => setTick((t) => t + 1), [])
  if (!pointer || !times) return null
  return worldIrValue(times, pointer.lat, pointer.lon, bump) ?? cachedIrValue(times, pointer.lat, pointer.lon) ?? null
}
