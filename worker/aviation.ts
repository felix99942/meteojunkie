// Flugwetter-Proxy (seit 2026-12-09): METAR, TAF und SIGMET vom Aviation Weather
// Center der NOAA (aviationweather.gov, US-Regierung, gemeinfrei, ohne Schlüssel).
//
// Warum ein Proxy: die AWC-API sendet KEINEN CORS-Header (live geprüft), der
// Browser darf die Antworten also nicht lesen. Der Worker holt sie und hält
// sie kurz im Edge-Cache. Das kostet KEINE R2-Schreibvorgänge (die sind
// knapp, siehe CLAUDE.md), nur Worker-Aufrufe.
//
// Bewusst ENG gefasst: nur drei Endpunkte und je Endpunkt eine feste Liste
// erlaubter Parameter. Ein Durchreichen beliebiger Pfade und Parameter machte
// den Worker zu einem offenen Relais auf eine fremde API.
//
// Lokal leitet der Vite-Dev-Server denselben Pfad weiter (vite.config.ts),
// das Frontend kennt nur `/api/avwx/…`.

export const AVWX_PREFIX = 'api/avwx/'
const UPSTREAM = 'https://aviationweather.gov/api/data/'

/** Erlaubte Parameter je Endpunkt. `format` wird immer auf json gesetzt. */
const ENDPOINTS: Record<string, readonly string[]> = {
  metar: ['bbox', 'ids', 'hours'],
  taf: ['bbox', 'ids'],
  isigmet: ['hazard', 'level'],
}

/**
 * Sammeldateien: ALLE aktuellen Meldungen weltweit in einer Datei. Die API kappt
 * eine weltweite bbox-Abfrage bei ~160 Meldungen (gemessen 09.12.), die Datei hat
 * ~5.200 METAR, gzip 270 KB. Das AWC liefert sie als rohe gzip-Bytes
 * (application/octet-stream, OHNE Content-Encoding) — der Worker entpackt, die
 * Auslieferung packt Cloudflare dann selbst wieder.
 */
const BULK: Record<string, string> = {
  'metars-all': 'https://aviationweather.gov/data/cache/metars.cache.csv.gz',
}

/** METAR kommen halbstündlich, SIGMET unregelmäßig — wenige Minuten Cache reichen und schonen das AWC. */
export const AVWX_CACHE_SECONDS = 180

/**
 * Pfad + Abfrage der App → URL beim AWC, oder `null`, wenn die Anfrage nicht
 * erlaubt ist. Die Parameter werden SORTIERT übernommen: dieselbe Abfrage in
 * anderer Reihenfolge trifft so denselben Cache-Eintrag.
 */
export function upstreamUrl(key: string, search: URLSearchParams): string | null {
  if (!key.startsWith(AVWX_PREFIX)) return null
  const endpoint = key.slice(AVWX_PREFIX.length)
  // hasOwn: sonst gälte z. B. „constructor" aus dem Objekt-Prototyp als Endpunkt
  if (!Object.hasOwn(ENDPOINTS, endpoint)) return null
  const allowed = ENDPOINTS[endpoint]
  const out = new URLSearchParams()
  for (const name of [...allowed].sort()) {
    const v = search.get(name)
    if (v == null || v === '') continue
    // Nur harmlose Zeichen: Kennungen, Zahlen, Kommas, Punkte, Minus
    if (v.length > 200 || !/^[A-Za-z0-9,.\- ]+$/.test(v)) return null
    out.set(name, v)
  }
  out.set('format', 'json')
  return `${UPSTREAM}${endpoint}?${out.toString()}`
}

interface CacheLike {
  match(req: Request): Promise<Response | undefined>
  put(req: Request, res: Response): Promise<void>
}

/** Eine Anfrage unter `/api/avwx/` beantworten. */
export async function aviationProxy(
  req: Request,
  cache: CacheLike,
  waitUntil: (p: Promise<unknown>) => void,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET' } })
  const url = new URL(req.url)
  const key = url.pathname.slice(1)
  const bulk = key.startsWith(AVWX_PREFIX) ? key.slice(AVWX_PREFIX.length) : ''
  if (Object.hasOwn(BULK, bulk)) return bulkFile(BULK[bulk], cache, waitUntil, fetchFn)
  const target = upstreamUrl(key, url.searchParams)
  if (!target) return new Response('Not Found', { status: 404 })

  const cacheKey = new Request(target)
  const hit = await cache.match(cacheKey)
  if (hit) return hit

  let upstream: Response
  try {
    upstream = await fetchFn(target, { headers: { accept: 'application/json' } })
  } catch (err) {
    return new Response(`AWC nicht erreichbar: ${err}`, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  // 204 = keine Meldungen im Gebiet: als leere Liste weitergeben, das ist ein gültiges Ergebnis
  const body = upstream.status === 204 ? '[]' : await upstream.text()
  if (!upstream.ok) {
    return new Response(`AWC antwortet ${upstream.status}`, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  const res = new Response(body, {
    headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${AVWX_CACHE_SECONDS}` },
  })
  waitUntil(cache.put(cacheKey, res.clone()))
  return res
}

/** Sammeldatei holen, entpacken, als CSV ausliefern und kurz cachen. */
async function bulkFile(
  target: string,
  cache: CacheLike,
  waitUntil: (p: Promise<unknown>) => void,
  fetchFn: typeof fetch,
): Promise<Response> {
  const cacheKey = new Request(target)
  const hit = await cache.match(cacheKey)
  if (hit) return hit
  let upstream: Response
  try {
    upstream = await fetchFn(target)
  } catch (err) {
    return new Response(`AWC nicht erreichbar: ${err}`, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  if (!upstream.ok || !upstream.body) {
    return new Response(`AWC antwortet ${upstream.status}`, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  let text: string
  try {
    text = await new Response(upstream.body.pipeThrough(new DecompressionStream('gzip'))).text()
  } catch (err) {
    return new Response(`Sammeldatei nicht lesbar: ${err}`, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  const res = new Response(text, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': `public, max-age=${AVWX_CACHE_SECONDS}` },
  })
  waitUntil(cache.put(cacheKey, res.clone()))
  return res
}
