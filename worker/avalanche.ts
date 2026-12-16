// Lawinenstationen (src/config/lawis.ts): alle Stationslisten der Warndienste holen,
// zusammenführen und als EINE Datei nach R2 schreiben. Läuft im TAWES-Cron alle 10 Minuten —
// die Listen erneuern sich alle 10–60 Minuten. ~4.300 R2-Schreibvorgänge im Monat.
//
// Fällt eine Quelle aus, bleiben ihre Stationen aus dem letzten Stand stehen, solange er
// jünger als drei Stunden ist; danach zeigt die Karte sie ohnehin nicht mehr
// (`LAWIS_MAX_AGE_MS`). Liefert KEINE Quelle etwas, bleibt die alte Datei unberührt.

import {
  LAWIS_KEY,
  LAWIS_MAX_AGE_MS,
  LAWIS_SOURCES,
  mergeLawis,
  normalizeLawisFeature,
  type LawisFile,
  type LawisSource,
  type LawisStation,
} from '../src/config/lawis'
import type { R2BucketLike } from './r2'

async function fetchSource(src: LawisSource): Promise<LawisStation[]> {
  const res = await fetch(src.url, { headers: { accept: 'application/geo+json, application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = (await res.json()) as { features?: unknown[] }
  if (!Array.isArray(data.features)) throw new Error('keine features')
  return data.features.map((f) => normalizeLawisFeature(f as never, src)).filter((s): s is LawisStation => s != null)
}

async function readOld(bucket: R2BucketLike): Promise<LawisFile | null> {
  const obj = await bucket.get(LAWIS_KEY)
  if (!obj || !('text' in obj)) return null
  try {
    return JSON.parse(await obj.text()) as LawisFile
  } catch {
    return null
  }
}

export async function updateAvalancheStations(bucket: R2BucketLike, now = Date.now()): Promise<string> {
  const results = await Promise.allSettled(LAWIS_SOURCES.map(fetchSource))
  const sources: LawisFile['sources'] = {}
  const lists: LawisStation[][] = []
  let old: LawisFile | null | undefined
  for (const [i, r] of results.entries()) {
    const src = LAWIS_SOURCES[i]
    if (r.status === 'fulfilled') {
      lists.push(r.value)
      sources[src.id] = r.value.length
      continue
    }
    sources[src.id] = String(r.reason instanceof Error ? r.reason.message : r.reason)
    old ??= await readOld(bucket)
    lists.push((old?.stations ?? []).filter((s) => s.src === src.id && now - s.t < LAWIS_MAX_AGE_MS))
  }
  if (results.every((r) => r.status === 'rejected')) throw new Error(`keine Quelle erreichbar (${JSON.stringify(sources)})`)
  const stations = mergeLawis(lists)
  const file: LawisFile = { generated: new Date(now).toISOString(), stations, sources }
  await bucket.put(LAWIS_KEY, JSON.stringify(file), { httpMetadata: { contentType: 'application/json' } })
  return `Lawinenstationen: ${stations.length} (${Object.entries(sources)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')})`
}
