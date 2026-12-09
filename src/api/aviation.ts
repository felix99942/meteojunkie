// Flugwetter laden über den eigenen Proxy (`/api/avwx/…`, im Worker
// `worker/aviation.ts`, lokal der Vite-Dev-Server). Keine Open-Meteo-Abfragen, also
// nichts fürs Budget — der Proxy hält die Antworten ein paar Minuten im Cache.
//
// - `useMetarPoints`: alle METAR weltweit aus der Sammeldatei, für die Kugel
// - `useStationMetar` / `useStationTaf`: der gewählte Platz, zerlegt (für den Klartext)
// - `useSigmets`: alle internationalen SIGMET

import { useQuery } from '@tanstack/react-query'
import { parseMetarCsv, type Metar, type MetarPoint, type Sigmet, type Taf } from '../config/aviation'
import { eumetviewCapsUrl, GEO_SATS, gibsDomainUrl, parseEumetviewLatest, parseGibsLatest } from '../config/aviationSatellite'

const BASE = `${import.meta.env.BASE_URL}api/avwx/`

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path)
  if (!r.ok) throw new Error(`Flugwetter: HTTP ${r.status}`)
  // 204 = keine Meldungen (lokal kommt das AWC-Original durch, ohne den Proxy)
  if (r.status === 204) return [] as T
  const text = await r.text()
  return (text ? JSON.parse(text) : []) as T
}

/**
 * Sammeldatei als Text. Im Worker kommt sie entpackt an; lokal reicht der
 * Dev-Server die gzip-Bytes des AWC unverändert durch — dann entpackt der Browser.
 */
async function getBulkCsv(path: string): Promise<string> {
  const r = await fetch(BASE + path)
  if (!r.ok || !r.body) throw new Error(`Flugwetter: HTTP ${r.status}`)
  const type = r.headers.get('content-type') ?? ''
  if (type.includes('csv') || type.includes('text')) return r.text()
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text()
}

/** METAR kommen halbstündlich — alle 5 Minuten nachsehen reicht. */
const REFRESH_MS = 5 * 60_000

const opts = { staleTime: 2 * 60_000, refetchInterval: REFRESH_MS, retry: 1 } as const

/** ~5.200 Stationen weltweit, ~1 MB Text (über die Leitung ~270 KB gepackt). */
export function useMetarPoints() {
  return useQuery<MetarPoint[]>({
    queryKey: ['avwx', 'metars-all'],
    queryFn: async () => parseMetarCsv(await getBulkCsv('metars-all')),
    ...opts,
  })
}

export function useStationMetar(id: string | null) {
  return useQuery<Metar | null>({
    queryKey: ['avwx', 'metar', id],
    enabled: !!id,
    queryFn: async () => {
      const list = await getJson<Metar[]>(`metar?ids=${id}`)
      const m = list.find((x) => x.icaoId === id) ?? null
      // Ohne gemeldete Wolken (CAVOK, NSC, AUTO ohne Ceilometer) fehlt das Feld ganz
      return m && { ...m, clouds: m.clouds ?? [] }
    },
    ...opts,
  })
}

export function useStationTaf(id: string | null) {
  return useQuery<Taf | null>({
    queryKey: ['avwx', 'taf', id],
    enabled: !!id,
    queryFn: async () => (await getJson<Taf[]>(`taf?ids=${id}`)).find((x) => x.icaoId === id) ?? null,
    ...opts,
    // TAF kommen alle 3–6 h, ein Nachfragen alle 15 min genügt
    refetchInterval: 15 * 60_000,
  })
}

/** Alle internationalen SIGMET weltweit (~140). */
export function useSigmets() {
  return useQuery<Sigmet[]>({ queryKey: ['avwx', 'isigmet'], queryFn: () => getJson<Sigmet[]>('isigmet'), ...opts })
}

/**
 * Neueste Termine der fünf Satelliten fürs Infrarotbild der Kugel
 * (`config/aviationSatellite.ts`): GIBS über DescribeDomains, EUMETView über das
 * layer-eigene Capabilities. Ein ausgefallener Dienst lässt nur seinen Satelliten leer.
 */
export function useSatTimes(enabled: boolean) {
  return useQuery<Record<string, string | undefined>>({
    queryKey: ['avwx', 'sat-times'],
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
