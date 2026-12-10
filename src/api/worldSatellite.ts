// Weltweites Infrarotbild aus fünf geostationären Satelliten (`config/aviationSatellite.ts`):
// Termine je Satellit und die Temperatur am Mauszeiger. Gebraucht auf der Flugwetter-Kugel
// und im Satellitenbereich („Wolkenobergrenzen weltweit").

import { useEffect, useRef, useState } from 'react'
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
  rawToCelsius,
  SAT_FADE_END,
  satOrder,
  type GeoSat,
} from '../config/aviationSatellite'
import { gibsLayerReadout } from './gibsReadout'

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

const GIBS_SPEC = { colormap: IR_COLORMAP_URL, tileMatrix: 'GoogleMapsCompatible_Level6', zoom: 6 }

/** Rohwert per GetFeatureInfo (MTG `GRAY_INDEX` = Rohwert, IODC `RED_BAND` = angezeigtes Grau). */
async function eumetviewValue(sat: GeoSat, time: string, lat: number, lon: number): Promise<number | null> {
  const d = 0.02
  const q = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetFeatureInfo',
    layers: sat.layer,
    query_layers: sat.layer,
    styles: '',
    crs: 'EPSG:4326',
    // WMS 1.3.0 + EPSG:4326: Achsen in Breite, Länge
    bbox: [lat - d, lon - d, lat + d, lon + d].map((v) => v.toFixed(4)).join(','),
    width: '3',
    height: '3',
    i: '1',
    j: '1',
    info_format: 'application/json',
    time,
  })
  const r = await fetch(`https://view.eumetsat.int/geoserver/wms?${q.toString()}`)
  if (!r.ok) throw new Error(`EUMETView: HTTP ${r.status}`)
  const j = (await r.json()) as { features?: { properties?: Record<string, number> }[] }
  const p = j.features?.[0]?.properties
  if (!p) return null
  if (typeof p.GRAY_INDEX === 'number') return p.GRAY_INDEX > 0 ? rawToCelsius(p.GRAY_INDEX) : null
  if (typeof p.RED_BAND === 'number') return p.RED_BAND > 0 ? greyToCelsius(p.RED_BAND) : null
  return null
}

/**
 * Wolkenobergrenzen-Temperatur am Punkt — vom selben Satelliten, den das Bild dort zeigt
 * (der nächste mit Daten, `satOrder`). GIBS über die Farbtabelle, EUMETView über den Rohwert.
 */
export async function worldIrReadout(times: SatTimes, lat: number, lon: number): Promise<WorldIrReadout> {
  // polwärts ausgeblendet (`satLatWeight`) — dort gibt es auch keinen Wert
  if (Math.abs(lat) >= SAT_FADE_END) return { kind: 'nodata' }
  for (const i of satOrder(lon)) {
    const sat = GEO_SATS[i]
    const time = times[sat.id]
    if (!time) continue
    if (sat.source === 'gibs') {
      const r = await gibsLayerReadout(sat.layer, GIBS_SPEC, Date.parse(time), lat, lon)
      if (r.kind === 'nodata') continue
      return r.kind === 'value' ? { kind: 'value', value: r.value, sat, time } : { kind: 'ambiguous', sat, time }
    }
    const v = await eumetviewValue(sat, time, lat, lon)
    if (v == null) continue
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
  /** Wie viel Grad wenige Bildschirmpixel hier ausmachen (`pointerTolerance`). */
  tol?: number
}

/** Abstand zweier Punkte in Grad (Länge mit cos φ verkürzt, über die Datumsgrenze). */
export function geoDistDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  let dLon = Math.abs(a.lon - b.lon) % 360
  if (dLon > 180) dLon = 360 - dLon
  return Math.hypot(a.lat - b.lat, dLon * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180))
}

/** Grad für `px` Bildschirmpixel am Zeiger — je nach Zoom 0,005° bis 2°. */
export function pointerTolerance(
  map: { unproject: (p: [number, number]) => { lng: number; lat: number } },
  e: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } },
  px = 4,
): number {
  const o = map.unproject([e.point.x + px, e.point.y])
  const d = geoDistDeg({ lat: e.lngLat.lat, lon: e.lngLat.lng }, { lat: o.lat, lon: o.lng })
  return Math.min(2, Math.max(0.005, Number.isFinite(d) ? d : 0.05))
}

/**
 * Wert am Zeiger. Eine NEUE Abfrage erst, wenn sich der Zeiger um mehr als `tol` (wenige
 * Pixel) vom zuletzt abgefragten Punkt entfernt hat, dann 120 ms entprellt — jede Abfrage
 * bei EUMETView ist ein Netzabruf. Ein Ergebnis wird gezeigt, solange der Zeiger nahe an
 * seinem Punkt ist; sonst null (nie der Wert einer anderen Stelle).
 *
 * Vorher hing beides an der auf 0,01° gerundeten Lage: bei herausgezoomter Kugel ist das
 * weniger als ein Pixel, jedes Zittern der ruhenden Hand verwarf die laufende Abfrage, und
 * es stand dauerhaft „…" da (gemeldet 2026-12-10, gemessen 72 Abrufe in 3 s ohne Wert).
 */
export function useWorldIrAt(times: SatTimes | undefined, pointer: { lat: number; lon: number; tol?: number } | null): WorldIrReadout | null {
  const timesKey = times ? Object.values(times).join('|') : null
  const [res, setRes] = useState<{ lat: number; lon: number; timesKey: string; r: WorldIrReadout } | null>(null)
  const queried = useRef<{ lat: number; lon: number; timesKey: string } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const timesRef = useRef(times)
  useEffect(() => {
    timesRef.current = times
  }, [times])
  const lat = pointer?.lat
  const lon = pointer?.lon
  const tol = pointer?.tol ?? 0.05
  useEffect(() => {
    if (lat == null || lon == null || !timesKey) return
    const q = queried.current
    // dieselbe Stelle: die laufende bzw. fertige Abfrage gilt weiter
    if (q && q.timesKey === timesKey && geoDistDeg(q, { lat, lon }) <= tol) return
    const next = { lat, lon, timesKey }
    queried.current = next
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const t = timesRef.current
      if (!t) return
      worldIrReadout(t, next.lat, next.lon)
        .then((r) => setRes({ ...next, r }))
        .catch(() => setRes({ ...next, r: { kind: 'nodata' } }))
    }, 120)
  }, [lat, lon, tol, timesKey])
  useEffect(() => () => clearTimeout(timer.current), [])
  if (!res || lat == null || lon == null || res.timesKey !== timesKey) return null
  return geoDistDeg(res, { lat, lon }) <= 2 * tol ? res.r : null
}
