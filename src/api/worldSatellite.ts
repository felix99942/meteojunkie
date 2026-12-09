// Weltweites Infrarotbild aus fünf geostationären Satelliten (`config/aviationSatellite.ts`):
// Termine je Satellit und die Temperatur am Mauszeiger. Gebraucht auf der Flugwetter-Kugel
// und im Satellitenbereich („Wolkenobergrenzen weltweit").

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
