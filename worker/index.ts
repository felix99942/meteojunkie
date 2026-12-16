// Cloudflare-Worker der Seite: prüft die Anmeldung (`auth.ts`) und liefert die gebaute
// App als statische Dateien (`dist/`, über die ASSETS-Bindung; `run_worker_first` lässt
// auch sie durch dieses Skript laufen) und die im Deploy erzeugten DATEN aus
// R2, unter DENSELBEN Pfaden wie bisher auf GitHub Pages (`/nwp/…`, `/de/…`,
// `/mos/forecast/…`, `/sondes/…`). Das Frontend merkt vom Umzug nichts: kein
// zweiter Host, kein CORS, keine Basis-URL.
//
// Warum die Daten nicht mehr im Asset-Paket liegen: GitHub Pages deckelt bei
// 1 GB (die Seite lag bei ~980 MB), und ein Worker-Deploy erlaubt 20.000
// Dateien — die Modellkarten allein haben ~5.000 je Lauf. Ausserdem wechseln
// die Daten stündlich, die App nur bei einem Push; getrennt muss nicht jede
// Stunde die ganze Seite neu deployt werden (scripts/upload-data.sh).
//
// Bewusst ohne @cloudflare/workers-types: die paar Typen stehen unten, und
// das Projekt bekommt keine zweite Typwelt neben DOM/Node.

import { authGate, type AuthEnv } from './auth'
import { aviationProxy, AVWX_PREFIX } from './aviation'
import { triggerDeploy, type DispatchEnv } from './deployTrigger'
import { updateFlashes, type EumetsatCreds } from './flashes'
import { updateNews } from './news'
import { updateOpera } from './opera'
import { updateVerifyArchive } from './verifyArchive'
import { updateRadar } from './radar'
import { updateRadar3d } from './radar3d'
import { mirrorSatellite } from './satellite'
import { satelliteTile } from './satTiles'
import { withSecurityHeaders } from './securityHeaders'
import { updateTawes } from './tawes'
import { updateAvalancheStations } from './avalanche'
import type { R2BucketLike } from './r2'

interface Env extends AuthEnv, EumetsatCreds, DispatchEnv {
  ASSETS: { fetch(req: Request): Promise<Response> }
  DATA: R2BucketLike
}
interface Ctx {
  waitUntil(p: Promise<unknown>): void
}
interface ScheduledEvent {
  scheduledTime: number
  cron: string
}

/** Cron des 3D-Radars — muss mit wrangler.jsonc übereinstimmen */
const R3D_CRON = '2-59/5 * * * *'
/** Cron des TAWES-Speichers — muss mit wrangler.jsonc übereinstimmen */
const TAWES_CRON = '7-59/10 * * * *'

/** Pfade, die aus R2 kommen — alles andere ist die App selbst. */
const DATA_PREFIXES = ['nwp/', 'de/', 'mos/forecast/', 'sondes/', 'synop/', 'sat/', 'radar/', 'topo/', 'tawes/', 'verify/', 'news/']

// Ein Modelllauf liegt unter seiner Kennung und ändert sich nie mehr
// (nwp/<modell>/<lauf>/<größe>/<schritt>.webp, Lauf = 10 Ziffern).
// Dasselbe gilt für Satelliten- und Radarbilder, die unter ihrem Termin liegen,
// und für das Relief (topo/, scripts/topo-mirror.mjs).
const IMMUTABLE = /^(nwp\/[^/]+\/\d{10}\/|sat\/[^/]+\/(lo|hi)\/|radar\/[^/]+\/\d{8}T\d{4}Z|topo\/)/

// Eine fehlende Reliefkachel ist fast immer Meer, kann aber auch eine sein, die beim
// Upload noch nicht da war. Mit `immutable` bliebe die Lücke ein Jahr im Browser, wo
// sie niemand mehr löschen kann; so geht sie nach einer Stunde (Edge nach einer Woche).
const TOPO_MISSING_CACHE = 'public, max-age=3600, s-maxage=604800'

/** Cache-Dauer je Pfad. Alles ausser den Laufdateien wechselt stündlich. */
function cacheControl(key: string): string {
  if (IMMUTABLE.test(key)) return 'public, max-age=31536000, immutable'
  if (key.endsWith('/meta.json') || key.endsWith('/latest.json') || key.startsWith('radar/') || key.startsWith('tawes/')) return 'public, max-age=60'
  return 'public, max-age=300'
}

// Der Cache wirkt nur auf einer eigenen Domain; unter workers.dev ist
// `caches.default` ein No-op — dort geht jeder Abruf an R2, was bei privater
// Nutzung weit im Freikontingent bleibt.
declare const caches: { default: Cache }

async function handle(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  // Vor jedem Cache-Zugriff: sonst käme eine gespeicherte Datei ohne Anmeldung heraus
  const denied = await authGate(req, env)
  if (denied) return denied
  const url = new URL(req.url)
  const key = decodeURIComponent(url.pathname.slice(1))
  // Flugwetter-Unterseite (vorerst ohne Eintrag in der Navigation, nur über den
  // Link): dieselbe App, sie liest den Bereich aus dem Pfad (state/appView.ts)
  if (url.pathname === '/flugwetter' || url.pathname === '/flugwetter/') {
    return env.ASSETS.fetch(new Request(url.origin + '/', { headers: req.headers }))
  }
  // METAR/TAF/SIGMET vom AWC, das selbst kein CORS sendet (worker/aviation.ts)
  if (key.startsWith(AVWX_PREFIX)) return aviationProxy(req, caches.default, (p) => ctx.waitUntil(p))
  if (key.startsWith('sat-tiles/') && req.method === 'GET') {
    // Detailkacheln: aus R2 oder einmal von EUMETView (worker/satTiles.ts)
    const cacheKey = new Request(url.origin + url.pathname)
    const cached = await caches.default.match(cacheKey)
    if (cached) return cached
    const res = await satelliteTile(key, env.DATA, (p) => ctx.waitUntil(p))
    if (res.ok) ctx.waitUntil(caches.default.put(cacheKey, res.clone()))
    return res
  }
  if (!DATA_PREFIXES.some((p) => key.startsWith(p))) return env.ASSETS.fetch(req)
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  // Nur der Pfad zählt — Abfrageparameter würden sonst den Cache zerteilen
  const cacheKey = new Request(url.origin + url.pathname)
  const conditional = req.headers.has('if-none-match') || req.headers.has('if-modified-since')
  if (!conditional) {
    const hit = await caches.default.match(cacheKey)
    if (hit) return req.method === 'HEAD' ? new Response(null, hit) : hit
  }

  const obj = await env.DATA.get(key, { onlyIf: req.headers })
  if (!obj) {
    if (!key.startsWith('topo/')) return new Response('Not Found', { status: 404 })
    // Im Relief-Spiegel fehlt das Meer absichtlich, und das bleibt so: ungecacht
    // kostete jede Meereskachel jedes Mal einen R2-Abruf
    const missing = new Response('Not Found', { status: 404, headers: { 'cache-control': TOPO_MISSING_CACHE } })
    ctx.waitUntil(caches.default.put(cacheKey, missing.clone()))
    return missing
  }
  const headers = new Headers()
  obj.writeHttpMetadata(headers)
  // rclone setzt den Typ aus der Endung; fehlt er doch, liefe die Datei als
  // application/octet-stream, und MapLibre/fetch().json() kämen ins Stolpern
  if (!headers.has('content-type')) {
    const ext = key.slice(key.lastIndexOf('.') + 1)
    const type = { webp: 'image/webp', json: 'application/json', png: 'image/png' }[ext]
    if (type) headers.set('content-type', type)
  }
  headers.set('etag', obj.httpEtag)
  headers.set('cache-control', cacheControl(key))
  // Vorbedingung erfüllt (If-None-Match passt) → R2 liefert das Objekt ohne Body
  if (!('body' in obj)) return new Response(null, { status: 304, headers })

  if (req.method === 'HEAD') return new Response(null, { headers })
  const res = new Response(obj.body, { headers })
  ctx.waitUntil(caches.default.put(cacheKey, res.clone()))
  return res
}

export default {
  // Jede Antwort bekommt die Sicherheitsheader (worker/securityHeaders.ts) — auch
  // Login-Seite, 401 und Fehler, deshalb hier außen und nicht je Zweig
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    return withSecurityHeaders(await handle(req, env, ctx))
  },

  // Cron (wrangler.jsonc, alle 5 Minuten): Radar und MTG-Blitze jedes Mal, der Satellit
  // jedes zweite Mal — EUMETView schiebt nur alle 10 bzw. 15 Minuten nach.
  async scheduled(event: ScheduledEvent, env: Env): Promise<void> {
    // 3D-Radar im EIGENEN Cron (2 min versetzt): eigenes CPU-Budget von 30 s,
    // ein Fehler dort reisst Radar und Satellit nicht mit — und das Volumen
    // ist beim DWD dann vollständig (letzte Elevation ~4 min nach dem Termin)
    if (event.cron === R3D_CRON) {
      console.log(await updateRadar3d(env.DATA).catch((err) => `3D-Radar: Fehler ${err}`))
      return
    }
    if (event.cron === TAWES_CRON) {
      // Wetternews (GDACS + Nachrichten-Feeds, worker/news.ts) im selben 10-Minuten-Takt,
      // nebenher: sie wartet vor allem auf GDACS (bis zu einer Minute), rechnet kaum
      const news = updateNews(env.DATA).catch((err) => `Wetternews: Fehler ${err}`)
      // Lawinenstationen (worker/avalanche.ts) ebenfalls nebenher: sechs kleine Listen
      const lawis = updateAvalancheStations(env.DATA).catch((err) => `Lawinenstationen: Fehler ${err}`)
      const res = await env.ASSETS.fetch(new Request('https://assets.local/at/stations.json'))
      const { stations } = (await res.json()) as { stations: { id: number; has10min?: boolean }[] }
      const ids = stations.filter((s) => s.has10min).map((s) => s.id)
      console.log(await updateTawes(env.DATA, ids).catch((err) => `TAWES: Fehler ${err}`))
      console.log(await news)
      console.log(await lawis)
      // Einmal je Stunde (der erste TAWES-Lauf der Stunde, :07): Punktwerte der
      // eigenen Modelle ins Verifikationsarchiv (worker/verifyArchive.ts)
      if (new Date(event.scheduledTime).getUTCMinutes() < 10)
        console.log(await updateVerifyArchive(env.DATA).catch((err) => `Verifikationsarchiv: Fehler ${err}`))
      return
    }
    const minute = new Date(event.scheduledTime).getUTCMinutes()
    // OPERA (ganz Österreich) neben den DWD-Kompositen: ~2,6 MB Abruf und
    // ~70 ms CPU je Termin, entpackt wird nur der Alpenausschnitt
    const jobs: Promise<string>[] = [updateRadar(env.DATA), updateOpera(env.DATA)]
    if (minute % 10 < 5) jobs.push(mirrorSatellite(env.DATA))
    // Neuer ECMWF-Lauf → Deploy anstossen (worker/deployTrigger.ts): GitHub lässt
    // geplante Läufe stundenlang aus. Im anderen 5-Minuten-Takt als der Satellit,
    // alle 10 min reicht — ein Deploy braucht ohnehin ~25 min bis zu den Karten
    else jobs.push(triggerDeploy(env.DATA, env))
    // MTG-Einzelblitze: jedes Mal nachsehen — die Datei kommt ~2¾ min nach
    // ihrem 10-Minuten-Fenster, ein fester Takt verlöre sonst bis zu 5 Minuten
    jobs.push(updateFlashes(env.DATA, env))
    // Abgewartet statt waitUntil: ein Cron-Lauf darf bis zu 15 Minuten
    // dauern, solange sein Promise offen ist
    const results = await Promise.allSettled(jobs)
    for (const r of results) console.log(r.status === 'fulfilled' ? r.value : `Fehler: ${r.reason}`)
  },
}
