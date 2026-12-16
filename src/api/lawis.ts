// Lawinenstationen (config/lawis.ts) aus R2, von worker/avalanche.ts alle 10 Minuten
// geschrieben. Lokal: `npm run ingest:lawis` legt dieselbe Datei nach public/tawes/.

import { LAWIS_KEY, LAWIS_SOURCES, type LawisFile, type LawisSpan, type LawisStation } from '../config/lawis'
import { parseSmet, type SmetSeries } from '../config/smet'

export async function loadLawis(force = false): Promise<LawisFile | null> {
  const r = await fetch(`${import.meta.env.BASE_URL}${LAWIS_KEY}`, { cache: force ? 'no-cache' : 'default' }).catch(() => null)
  if (!r?.ok) return null
  try {
    const f = (await r.json()) as LawisFile
    return Array.isArray(f.stations) ? f : null
  } catch {
    return null
  }
}

/** Gibt es für die Station eine Zeitreihe? */
export function lawisSeriesUrl(s: LawisStation, span: LawisSpan): string | null {
  const src = LAWIS_SOURCES.find((x) => x.id === s.src)
  if (!src?.series) return null
  return src.series(s.id.slice(s.src.length + 1), span)
}

/** Je URL einmal je Sitzung (die Wochendatei erneuert sich alle 10 Minuten, nach 10 Minuten neu) */
const seriesCache = new Map<string, { at: number; p: Promise<SmetSeries | null> }>()
const SERIES_TTL_MS = 10 * 60_000

/** SMET-Datei laden. Der Server liefert rohes gzip OHNE Content-Encoding — selbst entpacken. */
export function loadLawisSeries(url: string): Promise<SmetSeries | null> {
  const hit = seriesCache.get(url)
  if (hit && Date.now() - hit.at < SERIES_TTL_MS) return hit.p
  const p = (async () => {
    const r = await fetch(url).catch(() => null)
    if (!r?.ok) return null
    const buf = new Uint8Array(await r.arrayBuffer())
    let text: string
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
      text = await new Response(stream).text()
    } else text = new TextDecoder().decode(buf)
    const s = parseSmet(text)
    return s.t.length ? s : null
  })().catch(() => null)
  seriesCache.set(url, { at: Date.now(), p })
  p.then((s) => {
    if (!s) seriesCache.delete(url)
  })
  return p
}
