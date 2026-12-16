// Satellitenbilder (AppView `satellite`) — eigener Bereich, dasselbe schlanke
// Gerüst wie das Radar.
//
// Woher die Bilder kommen, welche Fläche gezeigt wird und warum genau diese
// vier Produkte, steht in `config/satellite.ts`; der Abruf in
// `api/eumetsat.ts`. Hier ist nur die Bedienung: Karte, Zeitschieber über die
// 10- bzw. 15-Minuten-Bilder, Schleife.
//
// GETEILT MIT DEM RADAR ist die ganze Zeit- und Bildmechanik
// (`config/wmsTime.ts`: Dimension parsen, Zeitraster bilden, Mercator-Fläche,
// Bildecken) — zwei Bereiche, ein Kern. Verschieden sind nur drei Dinge, und
// jedes davon aus einem Grund:
//
//   1. Die FLÄCHE gibt hier die Seite vor, nicht der Dienst: ein
//      Satellitenlayer meldet die ganze sichtbare Halbkugel.
//   2. Kein Canvas: am Satellitenbild ist nichts zu korrigieren, die Bilder
//      kommen als Blob-URL auf die Karte (und werden wieder freigegeben).
//   3. Kein Vorhersageteil am Ende der Zeitdimension — gezeigt wird ohnehin
//      nur Gemessenes.
//
// **DER BEREICH RÜCKT VON SELBST NACH**, wie das Radar: jede Minute wird die
// Zeitdimension nachgefragt; steht der Zeiger auf dem neuesten Bild (oder
// läuft die Schleife), wird der neue Stand sofort übernommen — das kostet
// genau ein Bild, weil die übrigen über ihre ZEIT weiter gültig sind. Deshalb
// liegen die Bilder in einer Map über den Zeitstempel und nicht in einem Array
// über den Index. Wer ein älteres Bild ansieht, wird nicht weggerissen.

import { CloudTopWorld, WORLD_IR_ID } from './CloudTopWorld'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { fetchSatelliteExtent, loadSatelliteImage } from '../api/eumetsat'
import { gibsReadout, type Readout } from '../api/gibsReadout'
import { CITIES } from '../config/cities'
import {
  isMirrored,
  DEFAULT_SATELLITE_PRODUCT,
  HI_MAX,
  LOOP_SPAN_MS,
  concurrencyFor,
  slotLimit,
  SATELLITE_GROUPS,
  getSatelliteProduct,
  hiEvictions,
  isAsia,
  loadPlan,
  productArea,
  productCenter,
  resamplingSwitchZoom,
  retryAt,
  satelliteImageCoordinates,
  satelliteTimes,
  type ImageTier,
  type SatelliteProduct,
  SAT_TILE_SIZE,
  TILE_MIN_ZOOM,
  satelliteTilePath,
  SATELLITE_PRODUCTS,
} from '../config/satellite'
import { SAT_TILE_PROTOCOL, registerSatTileProtocol } from '../render/satTileProtocol'
import { nearestFrame, type TimeExtent } from '../config/wmsTime'
import { globalKeyAllowed } from '../lib/globalKeys'
import { hasDaylight, solarElevationDeg } from '../lib/solar'
import {
  BASE_STYLE,
  buildGraticuleBox,
  EMPTY_FC,
  loadBasemap,
  OVERLAY_INSERT_BEFORE,
} from '../render/basemap'
import { addWorldLabels } from '../render/worldLabels'
import { GroundAttribution } from './Attribution'
import { takeResume, useResume } from '../lib/resume'

const isProductId = (v: unknown): v is string =>
  typeof v === 'string' && (v === WORLD_IR_ID || SATELLITE_PRODUCTS.some((p) => p.id === v))

const SAT_SOURCE_ID = 'satellite'
const SAT_LAYER_ID = 'satellite'
const DETAIL_SOURCE_ID = 'satellite-detail'
const DETAIL_LAYER_ID = 'satellite-detail'

interface View {
  id: string
  label: string
  bounds: [[number, number], [number, number]]
}

/**
 * Ansichten, auf die man beim Satelliten wirklich springt. Die beiden festen
 * liegen in JEDER Produktfläche (ein Test hält das fest) — „ganzer Ausschnitt"
 * dagegen meint das BILD und wechselt deshalb mit dem Produkt: die beiden
 * HRFI-Kanäle zeigen die engere Fläche (`SATELLITE_DETAIL_AREA`), und auf die
 * Vollfläche zu springen hieße, auf leere Ränder zu zoomen.
 */
const FIXED_VIEWS: View[] = [
  { id: 'dach', label: 'D-A-CH', bounds: [[5.4, 45.8], [17.4, 55.3]] },
  { id: 'alpen', label: 'Alpen', bounds: [[5.8, 44.8], [17.2, 49.3]] },
]

/** Himawari (Südostasien): Thailand statt D-A-CH/Alpen. */
const ASIA_VIEWS: View[] = [{ id: 'thailand', label: 'Thailand', bounds: [[96.3, 5.2], [106.2, 20.6]] }]

function viewsFor(product: SatelliteProduct): View[] {
  const area = productArea(product)
  return [
    ...(isAsia(product) ? ASIA_VIEWS : FIXED_VIEWS),
    {
      id: 'gesamt',
      label: 'ganzer Ausschnitt',
      bounds: [
        [area.west, area.south],
        [area.east, area.north],
      ],
    },
  ]
}

/**
 * Die Ziehleiste umfasst IMMER 24 Stunden — keine Auswahl davor. Eine
 * Wetterlage liest man über einen Tag, nicht über zwei Stunden, und jede
 * Auswahl davor ist ein Handgriff, bevor man etwas sieht.
 *
 * Das geht nur mit ZWEI STUFEN (siehe `loadPlan`): der ganze Tag als
 * Vorschau (~160 KB je Bild) und das scharfe Bild (~530 KB) nur dort, wo man
 * hinsieht. Scharf für den ganzen Tag wären 77 MB je Produkt.
 */
const HISTORY_MS = 24 * 3_600_000

// Die SCHLEIFE kreist über `LOOP_SPAN_MS` (3 h, in `config/satellite.ts`,
// weil `loadPlan` sie kennen muss). Bewusst kürzer als die Ziehleiste: wer
// weiter zurück will, zieht dorthin — die Schleife spielt von dort vorwärts,
// bevor sie sich in diesen Abschnitt einpendelt.

/** Bildwechsel der Schleife und Standzeit am letzten (neuesten) Bild. */
const FRAME_MS = 320
const END_DWELL_MS = 1400
/** Wartezeit, wenn das nächste Bild noch nicht geladen ist. */
const WAIT_MS = 250
/** Ruhe am Zeiger, bevor nachgeladen wird (siehe `settledIdx`). */
const SETTLE_MS = 120
/** Takt, in dem die Zeitdimension nachgefragt wird (Quelle: 10 bzw. 15 min). */
const POLL_MS = 60_000

const fmtClock = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'UTC',
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

const fmtTime = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
})

/** Ein Zeitschritt in bis zu zwei Stufen (siehe `loadPlan`). */
interface Frame {
  lo?: string
  hi?: string
}

function frameLabel(time: number, latest: number): string {
  const clock = `${fmtClock.format(new Date(time))} UTC`
  const offMin = Math.round((latest - time) / 60_000)
  if (offMin <= 0) return `${clock} · neuester Stand`
  const rel =
    offMin >= 60
      ? `${Math.floor(offMin / 60)} h ${String(offMin % 60).padStart(2, '0')} min`
      : `${offMin} min`
  return `${clock} · −${rel}`
}

/**
 * Weiche: „Wolkenobergrenzen weltweit" (seit 2026-12-09) ist ein eigenes Gebilde — eine
 * Kugel aus Kacheln von fünf Satelliten, ohne Zeitschleife — und hat deshalb eine eigene
 * Ansicht (`CloudTopWorld`). Alle übrigen Produkte sind ein Bild über eine feste Fläche.
 */
export function SatellitePanel() {
  // Produkt übersteht ein automatisches Neuladen (`lib/resume.ts`); unbekannte Kennungen fallen zurück
  const [productId, setProductId] = useState(() => takeResume('satellite.product', isProductId) ?? DEFAULT_SATELLITE_PRODUCT.id)
  useResume('satellite.product', productId)
  if (productId === WORLD_IR_ID) return <CloudTopWorld select={<ProductSelect value={productId} onChange={setProductId} />} />
  return <RegionalSatellite productId={productId} setProductId={setProductId} />
}

/** Produktauswahl, nach Satellit gruppiert, dazu „Weltweit". */
function ProductSelect({ value, onChange, title }: { value: string; onChange: (id: string) => void; title?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} title={title}>
      {/* Nach Satellit gruppiert: bei fünfzehn Einträgen ist eine flache
          Liste eine Liste, die man jedes Mal neu liest. Die Mission steht
          damit in der Gruppenüberschrift und nicht mehr an jedem Eintrag. */}
      {SATELLITE_GROUPS.map((g) => (
        <optgroup key={g.mission} label={g.label}>
          {g.items.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
              {p.dayOnly ? ' (Tag)' : ''}
            </option>
          ))}
        </optgroup>
      ))}
      <optgroup label="Weltweit (fünf Satelliten)">
        <option value={WORLD_IR_ID}>Wolkenobergrenzen (Infrarot)</option>
      </optgroup>
    </select>
  )
}

function RegionalSatellite({ productId, setProductId }: { productId: string; setProductId: (id: string) => void }) {
  const [notesOpen, setNotesOpen] = useState(false)
  const product = getSatelliteProduct(productId)
  const views = useMemo(() => viewsFor(product), [product])
  /** Himawari zeigt Südostasien — Karte, Ortsnamen und Bezugspunkt wechseln mit. */
  const asia = isAsia(product)

  const [extent, setExtent] = useState<TimeExtent | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Neuerer Stand, den der Nutzer noch nicht sehen wollte (er sieht Älteres an). */
  const [pending, setPending] = useState<TimeExtent | null>(null)

  /**
   * Blob-URLs über ihren ZEITSTEMPEL (siehe Kopfkommentar), je Zeitschritt
   * bis zu zwei: Vorschau und scharf. Angezeigt wird das schärfste, das da ist.
   */
  const [images, setImages] = useState<Record<number, Frame>>({})
  const [failed, setFailed] = useState(0)
  const [idx, setIdx] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [waitTick, setWaitTick] = useState(0)

  const times = useMemo(
    () => (extent ? satelliteTimes(extent, HISTORY_MS) : []),
    [extent],
  )
  const latest = times.length ? times[times.length - 1] : 0
  const current = times[Math.min(idx, times.length - 1)]
  const currentUrl = current ? (images[current]?.hi ?? images[current]?.lo) : undefined
  /** Steht der Zeiger auf dem neuesten Bild? Dann darf automatisch nachgerückt werden. */
  const atLiveEdge = times.length === 0 || idx >= times.length - 1

  // --- Zeitdimension --------------------------------------------------------
  useEffect(() => {
    let alive = true
    const ac = new AbortController()
    fetchSatelliteExtent(product, { signal: ac.signal })
      .then((e) => {
        if (!alive) return
        setExtent(e)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!alive || ac.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      alive = false
      ac.abort()
    }
  }, [product])

  const followRef = useRef(true)
  followRef.current = atLiveEdge || playing
  useEffect(() => {
    if (!extent) return
    const id = setInterval(() => {
      fetchSatelliteExtent(product, { force: true })
        .then((e) => {
          if (e.end <= extent.end) return
          if (followRef.current) setExtent(e)
          else setPending(e)
        })
        .catch(() => {
          /* Aussetzer beim Nachsehen ist kein Fehlerzustand des Bereichs */
        })
    }, POLL_MS)
    return () => clearInterval(id)
  }, [extent, product])

  // --- Bilder ---------------------------------------------------------------
  //
  // Blob-URLs müssen freigegeben werden, sonst hält jeder Produktwechsel seine
  // alte Schleife im Speicher fest (13 Bilder à bis zu 210 KB). Der Ref führt die
  // Liste mit, weil das Aufräumen außerhalb des Renderzyklus passiert.
  const urlsRef = useRef<string[]>([])
  /** Laufende Abrufe (Schlüssel `tier|time`) — nur ein Produktwechsel bricht sie ab. */
  const inFlightRef = useRef<Map<string, AbortController>>(new Map())
  /** Was schon da ist, SYNCHRON geführt (der State kommt erst mit dem nächsten Render). */
  const haveRef = useRef<Set<string>>(new Set())
  /** Fehlschläge je Schlüssel: Anzahl und frühester nächster Versuch. */
  const failsRef = useRef<Map<string, { n: number; at: number }>>(new Map())
  const dropImages = useCallback(() => {
    for (const ac of inFlightRef.current.values()) ac.abort()
    inFlightRef.current = new Map()
    haveRef.current = new Set()
    failsRef.current = new Map()
    for (const url of urlsRef.current) URL.revokeObjectURL(url)
    urlsRef.current = []
    setImages({})
    setFailed(0)
  }, [])

  // Produktwechsel verwirft alles: zwei Darstellungen dürfen nie in einer
  // Schleife stehen.
  //
  // **Erst die Ebene von der Karte nehmen, DANN die Blob-URLs freigeben.**
  // In der anderen Reihenfolge zeigt die image-Source für einen Moment auf
  // einen Blob, den es nicht mehr gibt.
  //
  // ACHTUNG, das behebt NICHT die `ERR_FILE_NOT_FOUND`/`AJAXError`-Meldungen
  // auf blob-URLs, die beim schnellen Durchschalten in der Konsole stehen —
  // gegengeprüft (2026-09-29): sie treten mit den ursprünglichen fünf
  // Produkten genauso auf, die Ursache liegt woanders (vermutlich ein Rennen
  // zwischen `updateImage` und der Verdrängung, MapLibre fordert das Bild
  // asynchron nach). Die Anzeige bleibt dabei richtig. Diese Reihenfolge ist
  // trotzdem die richtige und bleibt.
  useEffect(() => {
    const map = mapRef.current
    if (map) {
      if (map.getLayer(SAT_LAYER_ID)) map.removeLayer(SAT_LAYER_ID)
      if (map.getSource(SAT_SOURCE_ID)) map.removeSource(SAT_SOURCE_ID)
    }
    dropImages()
  }, [product, dropImages])
  useEffect(() => dropImages, [dropImages])

  /**
   * Beim ZIEHEN läuft der Zeiger über Dutzende Stellungen. Ohne Bremse würde
   * jede davon ihr eigenes Ladefenster anfordern und das vorherige abbrechen —
   * eine Salve halbfertiger Abrufe bei einem fremden Dienst, und die Anzeige
   * flackert zwischen „lädt" und „da". Geladen wird deshalb erst, wenn der
   * Zeiger kurz steht; beim Abspielen sofort, dort ist jede Stellung gewollt.
   */
  const [settledIdx, setSettledIdx] = useState(-1)
  useEffect(() => {
    if (playing) {
      setSettledIdx(idx)
      return
    }
    const t = setTimeout(() => setSettledIdx(idx), SETTLE_MS)
    return () => clearTimeout(t)
  }, [idx, playing])

  /**
   * WARTESCHLANGE statt Ladefenster mit Abbruch.
   *
   * Vorher hing das Laden an einem Effekt über den Zeiger, dessen Aufräumen
   * `abort()` rief: jedes Weiterziehen verwarf alle halbfertigen Bilder — bei
   * 1–3 s Renderzeit des Dienstes je Bild kam beim Durchziehen fast nichts
   * an, und 24 Stunden bekam man nie zusammen. Jetzt ORDNET eine Bewegung nur
   * neu (`loadPlan`), was als Nächstes geholt wird; was läuft, läuft zu Ende.
   * Abgebrochen wird allein beim Produktwechsel (`dropImages`).
   *
   * Gescheiterte Abrufe werden nach 10 s und 60 s erneut versucht
   * (`retryAt`) — EUMETView antwortet unter Last sporadisch mit HTTP 500/502,
   * und die frühere Regel „einmal gescheitert, für die Sitzung gemerkt" liess
   * diese Stellen als dauerhafte Lücken stehen. Danach bleibt es dabei, sonst
   * liefe eine Dauerschleife gegen einen fremden Dienst.
   */
  const plan = useMemo(
    () => loadPlan(times, settledIdx < 0 ? -1 : settledIdx, playing, { sharpFirst: isMirrored(product) }),
    [times, settledIdx, playing, product],
  )
  const planRef = useRef(plan)
  planRef.current = plan
  const productRef = useRef(product)
  productRef.current = product
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const pump = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
    const now = Date.now()
    let nextRetry = Infinity
    const jobs = planRef.current
    const base = concurrencyFor(productRef.current)
    for (let j = 0; j < jobs.length; j++) {
      const job = jobs[j]
      // Der erste Auftrag darf als scharfes Zeigerbild den reservierten Platz
      // nehmen; alle übrigen warten auf einen regulären
      if (inFlightRef.current.size >= slotLimit(j, job.tier, base)) {
        if (j === 0) continue
        break
      }
      const key = `${job.tier}|${job.time}`
      if (haveRef.current.has(key) || inFlightRef.current.has(key)) continue
      const fail = failsRef.current.get(key)
      if (fail && fail.at > now) {
        nextRetry = Math.min(nextRetry, fail.at)
        continue
      }
      startJob(job.time, job.tier, key)
    }
    if (Number.isFinite(nextRetry)) {
      retryTimerRef.current = setTimeout(() => pumpRef.current(), nextRetry - now + 50)
    }
    // Bewusst ohne Abhängigkeiten: `startJob` liest nur Refs, und ein
    // stabiles `pump` hält den Effekt unten auf „Plan hat sich geändert".
  }, [])
  const pumpRef = useRef(pump)

  const startJob = (time: number, tier: ImageTier, key: string) => {
    const p = productRef.current
    const ac = new AbortController()
    inFlightRef.current.set(key, ac)
    loadSatelliteImage(p, time, tier, ac.signal)
      .then((url) => {
        if (ac.signal.aborted || productRef.current !== p) {
          URL.revokeObjectURL(url)
          return
        }
        urlsRef.current.push(url)
        haveRef.current.add(key)
        failsRef.current.delete(key)
        setImages((prev) => ({ ...prev, [time]: { ...prev[time], [tier]: url } }))
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return
        const n = (failsRef.current.get(key)?.n ?? 0) + 1
        const at = retryAt(n, Date.now())
        failsRef.current.set(key, { n, at })
        console.error('[satellit]', tier, new Date(time).toISOString(), err)
        if (!Number.isFinite(at)) setFailed((f) => f + 1)
      })
      .finally(() => {
        if (inFlightRef.current.get(key) !== ac) return
        inFlightRef.current.delete(key)
        pumpRef.current()
      })
  }

  // Neuer Plan (Zeiger, Schleife, neuer Stand) → Reihenfolge neu, nichts abbrechen.
  useEffect(() => {
    if (!extent) return
    pump()
  }, [plan, extent, pump])
  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    },
    [],
  )

  /**
   * VERDRÄNGUNG nur der SCHARFEN Bilder (Vorschauen bleiben für den ganzen
   * Tag). Nie eines, das der Plan gerade will — sonst Laden und Wegwerfen im
   * Kreis; die Regel und ihr Test stehen in `hiEvictions`. Freigegebene
   * scharfe Bilder kommen beim nächsten Mal aus dem HTTP-Cache (7 Tage).
   */
  useEffect(() => {
    const hiTimes = Object.keys(images)
      .map(Number)
      .filter((t) => images[t]?.hi)
    const drop = hiEvictions(hiTimes, plan, current ?? times[times.length - 1] ?? 0)
    if (drop.length === 0) return
    for (const t of drop) {
      const dead = images[t]?.hi
      haveRef.current.delete(`hi|${t}`)
      if (!dead) continue
      URL.revokeObjectURL(dead)
      urlsRef.current = urlsRef.current.filter((u) => u !== dead)
    }
    setImages((prev) => {
      const next = { ...prev }
      for (const t of drop) next[t] = { lo: prev[t]?.lo }
      return next
    })
  }, [images, plan, current, times])

  // Zeiger auf dem neuesten Bild halten, solange er dort war. Beim ersten
  // Laden und nach jedem Nachrücken springt er mit, sonst bleibt seine ZEIT.
  const wantTimeRef = useRef<number | null>(null)
  useEffect(() => {
    if (times.length === 0) return
    const want = followRef.current ? times[times.length - 1] : wantTimeRef.current
    setIdx(want == null ? times.length - 1 : nearestFrame(times, want))
  }, [times])
  useEffect(() => {
    if (current) wantTimeRef.current = current
  }, [current])

  // ←/→ ein Bild, mit Shift sechs (bei 10-Minuten-Takt eine Stunde) — ohne
  // den Schieber erst anklicken zu müssen. Die Regel, wann die Tasten der
  // Zeit gehören, ist dieselbe wie in den übrigen Bereichen
  // (`globalKeyAllowed`): ist der Schieber selbst fokussiert, bewegt ihn der
  // Browser nativ, und ein Eingabefeld oder eine Auswahlliste behält ihre Tasten.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (!globalKeyAllowed(e) || times.length === 0) return
      e.preventDefault()
      const d = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 6 : 1)
      setPlaying(false)
      setIdx((i) => Math.max(0, Math.min(times.length - 1, i + d)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [times.length])

  const loadedLo = times.filter((t) => images[t]?.lo || images[t]?.hi).length
  const loadedHi = times.filter((t) => images[t]?.hi).length

  /**
   * TAGESLICHT über der Fläche. Der sichtbare Kanal misst reflektiertes
   * Sonnenlicht — nachts ist sein Bild schwarz, und zwar zu Recht. Ohne diese
   * Rechnung sieht das aus wie ein Fehler (so wurde es auch gemeldet): die
   * Karte zeigt nur noch Grenzlinien, und niemand kommt darauf, dass das Bild
   * in Ordnung ist. Jetzt sagt der Bereich es und bietet den Sprung zum
   * letzten Tageslicht an.
   */
  // Bezugspunkt je Produkt: Mitteleuropa bzw. Zentralthailand
  const sun = productCenter(product)
  const daylight = useMemo(() => times.map((t) => hasDaylight(t, sun.lat, sun.lon)), [times, sun])
  const darkNow = product.dayOnly && current != null && daylight[Math.min(idx, times.length - 1)] === false
  const lastDaylightIdx = useMemo(() => daylight.lastIndexOf(true), [daylight])
  /** Wie tief die Sonne gerade steht — die Zahl macht aus „schwarz" eine Aussage. */
  const solarDepth = current == null ? 0 : solarElevationDeg(current, sun.lat, sun.lon)

  // --- Schleife -------------------------------------------------------------
  useEffect(() => {
    if (!playing || times.length === 0) return
    const atEnd = idx >= times.length - 1
    // Zurück an den Anfang des SCHLEIFENabschnitts, nicht an den Anfang der
    // Ziehleiste (siehe LOOP_SPAN_MS).
    const loopStart = nearestFrame(times, times[times.length - 1] - LOOP_SPAN_MS)
    const nextIdx = atEnd ? loopStart : idx + 1
    const next = images[times[nextIdx]]
    const ready = next?.lo !== undefined || next?.hi !== undefined
    const delay = !ready ? WAIT_MS : atEnd ? END_DWELL_MS : FRAME_MS
    const t = setTimeout(() => {
      if (ready) setIdx(nextIdx)
      else setWaitTick((n) => n + 1)
    }, delay)
    return () => clearTimeout(t)
  }, [playing, idx, images, times, waitTick])

  // --- Karte ----------------------------------------------------------------
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [mapReady, setMapReady] = useState(false)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const map = new maplibregl.Map({
      container: el,
      style: BASE_STYLE,
      bounds: FIXED_VIEWS[0].bounds,
      fitBoundsOptions: { padding: 8 },
      attributionControl: false,
      // Über ~1,5 km je Pixel hinaus zeigt das Bild keine Details mehr —
      // weiter hineinzoomen darf man, es wird nur weich.
      maxZoom: 10,
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    map.on('load', () => setMapReady(true))
    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = null
      setMapReady(false)
    }
  }, [])

  // Kartenhintergrund: wie beim Radar aus ZWEI Bündeln — Küsten und
  // Staatsgrenzen aus `europe`, die Bundesländer/Kantone aus `dach`.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // KEIN Untergrund neben dem Satellitenbild — auf Wunsch, seit 2026-09-30.
    // Bis dahin lag hier das Blue-Marble-Bild als Kartenhintergrund, weil das
    // Satellitenbild damals nur Mitteleuropa abdeckte und in einer leeren
    // Fläche zu schweben schien. Seit es GANZ EUROPA zeigt, ist der Rand
    // schmal, und ausserhalb der Satellitenfläche soll nichts stehen, was man
    // für Bildinhalt halten könnte — dort ist schlicht nichts gemessen.
    // Das Bild selbst gibt es weiter: als Untergrund UNTER den Wolken IM
    // Komposit (`render/cloudComposite.ts`, `config/ground.ts`).
    const area = productArea(product)
    ;(map.getSource('graticule') as maplibregl.GeoJSONSource).setData(
      buildGraticuleBox({ latMin: area.south, latMax: area.north, lonMin: area.west, lonMax: area.east }, 5),
    )
    let cancelled = false
    // Südostasien liegt nicht im Europa-Bündel — dort das Welt-Bündel
    // (Küsten und Staatsgrenzen 1:50m), ohne Bundesländer
    if (asia) {
      loadBasemap('world')
        .then((bm) => {
          if (cancelled || mapRef.current !== map) return
          ;(map.getSource('coast') as maplibregl.GeoJSONSource).setData(bm.coast ?? EMPTY_FC)
          ;(map.getSource('borders') as maplibregl.GeoJSONSource).setData(bm.borders ?? EMPTY_FC)
          ;(map.getSource('admin1') as maplibregl.GeoJSONSource).setData(EMPTY_FC)
        })
        .catch((err: unknown) => console.error('[basemap world]', err))
      return () => {
        cancelled = true
      }
    }
    loadBasemap('europe')
      .then((bm) => {
        if (cancelled || mapRef.current !== map) return
        ;(map.getSource('coast') as maplibregl.GeoJSONSource).setData(bm.coast ?? EMPTY_FC)
        ;(map.getSource('borders') as maplibregl.GeoJSONSource).setData(bm.borders ?? EMPTY_FC)
      })
      .catch((err: unknown) => console.error('[basemap]', err))
    loadBasemap('dach')
      .then((bm) => {
        if (cancelled || mapRef.current !== map) return
        ;(map.getSource('admin1') as maplibregl.GeoJSONSource).setData(bm.admin1 ?? EMPTY_FC)
      })
      .catch((err: unknown) => console.error('[basemap dach]', err))
    return () => {
      cancelled = true
    }
  }, [mapReady, asia, product])

  // Städte als DOM-Marker — dieselbe Pseudo-Domain `'imagery'` wie beim Radar
  // (`config/cities.ts`): die Flächen überschneiden sich weitgehend, und ein
  // zweites Städteverzeichnis wäre schlechter als eine geteilte Liste. Ein
  // paar Einträge liegen außerhalb der Radarfläche (Mailand, Venedig, Turin)
  // und tragen nur hier.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // Südostasien: die weltweite Beschriftung der Modellkarten (Natural Earth
    // plus die Thai-Urlaubsorte), ausgedünnt nach Platz — die Bildkarten-Liste
    // ist europäisch
    if (asia) return addWorldLabels(map, '.radar-legend, .maplibregl-ctrl-top-right')
    const cities = CITIES.filter((c) => c.domains.includes('imagery'))
    const markers = cities.map((c) => {
      const el = document.createElement('div')
      el.className = 'city-marker'
      const dot = document.createElement('span')
      dot.className = 'city-dot'
      const label = document.createElement('span')
      label.className = 'city-label'
      label.textContent = c.name
      el.append(dot, label)
      return new maplibregl.Marker({ element: el, anchor: 'left', offset: [-4, 0] })
        .setLngLat([c.lon, c.lat])
        .addTo(map)
    })
    // Ausdünnung nach ZOOM. Zwei Dinge sind hier anders als in den
    // Panel-Karten: es verschwindet der GANZE Marker (ein Punkt ohne Namen ist
    // über einem Bild nur ein Fleck mehr, kein Hinweis), und die Leiter reicht
    // bis Stufe 5 — beim Hineinzoomen sollen mehr Orte kommen, nicht immer
    // dieselben vierzig. Die Schwellen sind an der Kartenbreite nachgestellt:
    // in der D-A-CH-Übersicht (z ≈ 5) stehen die Großstädte, ab z 7 die
    // Regionalzentren, ab z 8 Alpenorte und Grenzstädte.
    const thin = () => {
      const z = map.getZoom()
      const maxPriority = z < 4.8 ? 1 : z < 6 ? 2 : z < 7 ? 3 : z < 8 ? 4 : 5
      markers.forEach((m, i) => {
        m.getElement().classList.toggle('city-hidden', cities[i].priority > maxPriority)
      })
    }
    thin()
    map.on('zoom', thin)
    return () => {
      map.off('zoom', thin)
      markers.forEach((m) => m.remove())
    }
  }, [mapReady, asia])

  // Satellitenbild einhängen bzw. austauschen
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const source = map.getSource(SAT_SOURCE_ID) as maplibregl.ImageSource | undefined
    if (!currentUrl) {
      // Noch kein Bild für diesen Zeitschritt: das VORHERIGE stehen zu lassen
      // wäre eine falsche Zeitangabe — lieber nichts zeigen.
      if (map.getLayer(SAT_LAYER_ID)) map.removeLayer(SAT_LAYER_ID)
      if (source) map.removeSource(SAT_SOURCE_ID)
      return
    }
    // Die Ecken hängen am PRODUKT — ein Wechsel zwischen den beiden Flächen
    // muss sie mit umsetzen, sonst spannt die Karte das neue Bild über die
    // alte Fläche und alles liegt verschoben.
    const coordinates = satelliteImageCoordinates(product)
    if (source) {
      source.updateImage({ url: currentUrl, coordinates })
    } else {
      map.addSource(SAT_SOURCE_ID, { type: 'image', url: currentUrl, coordinates })
      // Unter die Detailkacheln, falls die schon liegen (die Übersicht wird
      // neu eingehängt, wenn ein Termin noch kein Bild hat)
      const before = map.getLayer(DETAIL_LAYER_ID) ? DETAIL_LAYER_ID : OVERLAY_INSERT_BEFORE
      map.addLayer(
        {
          id: SAT_LAYER_ID,
          type: 'raster',
          source: SAT_SOURCE_ID,
          // Deckend: das Bild IST die Karte. Grenzen, Gradnetz und Städte
          // liegen darüber (`OVERLAY_INSERT_BEFORE`).
          paint: {
            'raster-opacity': 1,
            'raster-fade-duration': 0,
            // GESTUFT STATT WEICHGEZEICHNET, sobald vergrössert wird: das
            // Bild ist im nativen Raster des Produkts angefordert (siehe
            // `config/satellite.ts`), mehr Bildinhalt gibt es nicht — jede
            // weitere Vergrösserung ist Erfindung. Bilinear macht daraus
            // Matsch, nearest zeigt die Messpixel; genau der Unterschied, den
            // man gegen sat24 & Co. sieht. Unterhalb der Grenze bleibt es bei
            // linear, sonst flimmert das stark verkleinerte Bild beim
            // Verschieben (Grenze und Begründung: `resamplingSwitchZoom`).
            // Der Geräte-Pixelfaktor steckt in der Grenze und wird beim
            // Anlegen der Ebene gelesen; zieht jemand das Fenster auf einen
            // Schirm mit anderer Dichte, stimmt sie bis zum nächsten
            // Produktwechsel eine Zoomstufe daneben — das ist der Preis
            // dafür, ihn nicht bei jedem Frame nachzufragen.
            'raster-resampling': [
              'step',
              ['zoom'],
              'linear',
              resamplingSwitchZoom(product, window.devicePixelRatio || 1),
              'nearest',
            ],
          },
        },
        before,
      )
    }
  }, [currentUrl, product, mapReady])

  // --- Detailkacheln (nur angehalten, nur hineingezoomt) --------------------
  // Über dem Europabild (~4 km je Pixel) Kacheln im nativen Raster, sobald
  // man anhält — beim Abspielen wechselt der Termin alle 320 ms, dafür
  // Kacheln zu holen wäre ein Sturm auf den Dienst und sähe nichts. Der
  // Termin ist der GEBREMSTE (`settledIdx`), sonst holte jedes Ziehen am
  // Schieber Kacheln für jede Zwischenstellung.
  const detailTime =
    !playing && product.tileMaxZoom && settledIdx === idx && times.length
      ? times[Math.min(idx, times.length - 1)]
      : null
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const remove = () => {
      if (map.getLayer(DETAIL_LAYER_ID)) map.removeLayer(DETAIL_LAYER_ID)
      if (map.getSource(DETAIL_SOURCE_ID)) map.removeSource(DETAIL_SOURCE_ID)
    }
    if (detailTime === null || !product.tileMaxZoom) {
      remove()
      return
    }
    registerSatTileProtocol()
    const tilePath = satelliteTilePath(product, detailTime, 0, 0, 0).replace(/\/0\/0\/0\.jpg$/, '')
    const url = `${SAT_TILE_PROTOCOL}://${tilePath.replace(/^sat-tiles\//, '')}/{z}/{x}/{y}`
    // Je Termin eine neue Quelle: `setTiles` behielte die Kacheln des vorigen
    // Termins stehen, bis die neuen da sind — ein Detail zur falschen Zeit
    remove()
    const a = product.tileBounds ?? productArea(product)
    map.addSource(DETAIL_SOURCE_ID, {
      type: 'raster',
      tiles: [url],
      tileSize: SAT_TILE_SIZE,
      minzoom: TILE_MIN_ZOOM,
      maxzoom: product.tileMaxZoom,
      bounds: [a.west, a.south, a.east, a.north],
    })
    map.addLayer(
      {
        id: DETAIL_LAYER_ID,
        type: 'raster',
        source: DETAIL_SOURCE_ID,
        minzoom: TILE_MIN_ZOOM,
        paint: { 'raster-opacity': 1, 'raster-fade-duration': 0 },
      },
      OVERLAY_INSERT_BEFORE,
    )
  }, [detailTime, product, mapReady])

  const applyPending = useCallback(() => {
    if (!pending) return
    setExtent(pending)
    setPending(null)
  }, [pending])

  // --- Wert am Zeiger (nur Produkte mit `readout`: Himawari-Infrarot) ------
  const [pointer, setPointer] = useState<{ lat: number; lon: number } | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const move = (e: maplibregl.MapMouseEvent) => setPointer({ lat: e.lngLat.lat, lon: e.lngLat.lng })
    const leave = () => setPointer(null)
    map.on('mousemove', move)
    map.getCanvas().addEventListener('mouseleave', leave)
    return () => {
      map.off('mousemove', move)
      map.getCanvas().removeEventListener('mouseleave', leave)
    }
  }, [mapReady])
  /**
   * Ergebnis MIT seinem Schlüssel (Produkt, Termin, Ort): beim Weiterziehen
   * der Zeit oder der Maus stünde sonst bis zum Eintreffen des neuen Werts
   * der alte da — eine Zahl, die zu etwas anderem gehört.
   */
  const [readout, setReadout] = useState<{ key: string; r: Readout } | null>(null)
  const readoutKey =
    product.readout && pointer && current != null
      ? `${product.id}|${current}|${pointer.lat.toFixed(3)}|${pointer.lon.toFixed(3)}`
      : ''
  useEffect(() => {
    if (!readoutKey || !pointer || current == null) return
    let cancelled = false
    gibsReadout(product, current, pointer.lat, pointer.lon)
      .then((r) => !cancelled && setReadout({ key: readoutKey, r }))
      .catch(() => !cancelled && setReadout({ key: readoutKey, r: { kind: 'nodata' } }))
    return () => {
      cancelled = true
    }
  }, [readoutKey, product, current, pointer])
  const shownReadout = readout?.key === readoutKey ? readout.r : null

  const jumpToView = useCallback((bounds: [[number, number], [number, number]]) => {
    mapRef.current?.fitBounds(bounds, { padding: 8, duration: 400 })
  }, [])

  // Wechsel zwischen Europa (Meteosat) und Südostasien (Himawari): die Karte
  // springt auf das erste Sprungziel der neuen Region — sonst stünde man nach
  // dem Wechsel auf Himawari über Deutschland vor einer leeren Fläche
  const regionRef = useRef(asia)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || regionRef.current === asia) return
    regionRef.current = asia
    map.fitBounds(views[0].bounds, { padding: 8, duration: 0 })
  }, [asia, mapReady, views])

  const stepMin = extent ? Math.round(extent.stepMs / 60_000) : 0
  /**
   * Die Statuszeile hat ein FESTES Skelett, und das ist kein Stil, sondern ein
   * Fehler von vorher: sie wechselte beim Ziehen zwischen „lädt Bild …" und
   * dem langen Text, und weil sie mit dem Schieber in derselben
   * umbruchfähigen Zeile steht, änderte sich dabei dessen Breite — die Leiste
   * zuckte und die Angaben rechts sprangen in die nächste Zeile. Jetzt steht
   * immer derselbe Satz; der Ladezustand ist ein Punkt in einem Platz, der
   * auch dann reserviert bleibt, wenn nichts lädt, und die Zahl der geladenen
   * Bilder sitzt in einem Feld fester Breite.
   */
  const loading = currentUrl === undefined
  const stand = extent ? `${fmtTime.format(new Date(latest))} UTC` : '—'

  return (
    <div className="radar satellite">
      <div className="radar-bar">
        <span className="radar-title">Satellit</span>
        <ProductSelect value={productId} onChange={setProductId} title={product.note} />
        <button
          type="button"
          className="radar-play"
          onClick={() => setPlaying((p) => !p)}
          disabled={times.length === 0}
          title={playing ? 'Schleife anhalten' : 'Schleife abspielen'}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <div className="radar-slider">
          <input
            type="range"
            min={0}
            max={Math.max(0, times.length - 1)}
            value={Math.min(idx, Math.max(0, times.length - 1))}
            onChange={(e) => {
              setPlaying(false)
              setIdx(Number(e.target.value))
            }}
            disabled={times.length === 0}
          />
          {/* 145 Marken statt 13: dichter gesetzt, und die aktuelle bekommt
              eine Mindestbreite, sonst ist sie bei ~1 px nicht zu finden. */}
          <div className="radar-ticks is-dense" aria-hidden="true">
            {times.map((t, i) => (
              <span
                key={t}
                className={`radar-tick${images[t]?.lo || images[t]?.hi ? ' is-loaded' : ''}${
                  i === idx ? ' is-current' : ''
                }${product.dayOnly && !daylight[i] ? ' is-night' : ''}`}
              />
            ))}
          </div>
        </div>
        <span className="radar-step">{current ? frameLabel(current, latest) : '—'}</span>
        <span
          className={`radar-sub${error ? ' is-error' : ''}`}
          title={
            error
              ? error
              : `MTG liefert alle 10 Minuten, MSG alle 15; das fertige Bild steht unter 10 Minuten nach der Aufnahme bereit (gemessen). Der Bereich fragt jede Minute nach und rückt selbst nach, solange der Zeiger auf dem neuesten Bild steht.\n\nGeladen wird in zwei Stufen: der ganze Tag als Vorschau (Übersicht), scharf nur das Bild unter dem Zeiger, seine Nachbarn und die Schleife der letzten 3 Stunden — höchstens ${HI_MAX} scharfe Bilder gleichzeitig. Scharf heisst hier: in voller Auflösung, nicht verlustfrei. Gescheiterte Bilder werden nach 10 s und 60 s erneut versucht.${
                  failed ? `\n\n${failed} Bild(er) konnten auch nach zwei Versuchen nicht geladen werden.` : ''
                }`
          }
        >
          {error ? (
            `⚠ ${error}`
          ) : !extent ? (
            'lädt Zeitschritte …'
          ) : (
            <>
              {/* Platz bleibt reserviert, auch wenn nichts lädt — sonst
                  wandert bei jedem Bildwechsel die halbe Leiste. */}
              <span className="radar-load" data-on={loading || failed > 0}>
                {failed > 0 && !loading ? '⚠' : '●'}
              </span>
              24 h · {times.length} Bilder à {stepMin} min ·{' '}
              <span className="radar-num">{loadedLo}</span> Übersicht ·{' '}
              <span className="radar-num">{loadedHi}</span> scharf · Stand {stand}
            </>
          )}
        </span>
        {pending && (
          <button
            type="button"
            className="radar-fresh"
            onClick={applyPending}
            title="Der Dienst hat ein neueres Bild. Anzeige nachrücken."
          >
            ● neuer Stand
          </button>
        )}
      </div>

      <div className="radar-body">
        <div className="radar-container" ref={containerRef} />
        {/* Nacht ist kein Fehler, sieht aber wie einer aus — deshalb steht es
            MITTEN im Bild und nicht klein in der Legende. */}
        {darkNow && (
          <div className="satellite-night">
            <strong>Nacht über dem Gebiet</strong>
            <span>
              {product.label} misst reflektiertes Sonnenlicht — um{' '}
              {fmtTime.format(new Date(current))} UTC steht die Sonne hier{' '}
              {Math.round(-solarDepth)}° unter dem Horizont, das Bild ist deshalb schwarz.
            </span>
            <span className="satellite-night-actions">
              {lastDaylightIdx >= 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false)
                    setIdx(lastDaylightIdx)
                  }}
                >
                  ↦ letztes Tageslicht ({fmtTime.format(new Date(times[lastDaylightIdx]))} UTC)
                </button>
              )}
              <button type="button" onClick={() => setProductId(DEFAULT_SATELLITE_PRODUCT.id)}>
                ↦ Geocolour (zeigt die Nacht)
              </button>
            </span>
          </div>
        )}
        <div className="radar-views">
          {views.map((v) => (
            <button key={v.id} type="button" onClick={() => jumpToView(v.bounds)}>
              {v.label}
            </button>
          ))}
        </div>
        {product.readout && (
          <div
            className="globe-readout satellite-readout"
            aria-live="polite"
            title="Aus NASAs Farbtabelle zurückgerechnet, gelesen aus der verlustfreien GIBS-Kachel (nicht aus dem angezeigten Bild). Wo sich am Wolkenrand Farben nicht benachbarter Stufen mischen, gibt es keine Zahl."
          >
            {!pointer ? (
              <span className="globe-readout-pos">Zeiger auf das Bild: {product.readout.label} ablesen</span>
            ) : (
              <>
                <span>
                  {product.readout.label}{' '}
                  {shownReadout == null ? (
                    <strong>…</strong>
                  ) : shownReadout.kind === 'value' ? (
                    <strong>
                      {Math.round(shownReadout.value).toLocaleString('de-DE').replace('-', '−')} {product.readout.unit}
                    </strong>
                  ) : shownReadout.kind === 'ambiguous' ? (
                    <strong>—</strong>
                  ) : (
                    <strong>kein Wert</strong>
                  )}
                </span>
                <span className="globe-readout-pos">
                  {shownReadout?.kind === 'ambiguous'
                    ? 'Wolkenrand: Farbe nicht eindeutig'
                    : `${Math.abs(pointer.lat).toFixed(2)}° ${pointer.lat >= 0 ? 'N' : 'S'} ${pointer.lon.toFixed(2)}° O`}
                  {/* Der Kanal misst die Temperatur der obersten Fläche, die er
                      sieht — ohne Wolke ist das Boden oder Meer. Über 0 °C
                      ist es keine hohe Wolke mehr. */}
                  {shownReadout?.kind === 'value' && shownReadout.value > 0 && ' · warm: Boden, Meer oder tiefe Wolke'}
                </span>
              </>
            )}
          </div>
        )}
        {/* Handy: die Erklärtexte deckten fast das ganze Bild ab — dort nur die Kennung, ein Tipp
            darauf blendet sie ein (`.is-notes-open`, im Handy-CSS) */}
        <div
          className={`radar-legend satellite-legend${notesOpen ? ' is-notes-open' : ''}`}
          onClick={() => setNotesOpen((o) => !o)}
        >
          <span className="radar-legend-cap">
            {product.mission === 'HIM' ? 'Himawari-9' : product.mission}
            {product.dayOnly && <span className="satellite-dayonly"> · nur tagsüber</span>}
          </span>
          <span className="satellite-note">{product.note}</span>
          {/* Ein schwarzes Bild sieht nach einem Fehler aus und ist keiner —
              der sichtbare Kanal misst Sonnenlicht. Das gehört in die
              Legende, nicht in einen Tooltip. */}
          {product.dayOnly && (
            <span className="satellite-note">
              Nachts bleibt das Bild schwarz: dieser Kanal misst reflektiertes Sonnenlicht.
              Für die Nacht taugen Geocolour oder Infrarot.
            </span>
          )}
        </div>
      </div>

      {asia ? (
        <span className="attribution radar-attribution">
          Datenquelle: Himawari-9 (AHI) der{' '}
          <a href="https://www.jma.go.jp/jma/indexe.html" target="_blank" rel="noreferrer">
            Japan Meteorological Agency
          </a>
          , bereitgestellt über{' '}
          <a href="https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api" target="_blank" rel="noreferrer">
            NASA GIBS
          </a>{' '}
          (Global Imagery Browse Services, Teil von NASAs ESDIS). Kartenlinien und Namen: Natural Earth.
        </span>
      ) : (
      <span className="attribution radar-attribution">
          Datenquelle:{' '}
          <a
            href="https://www.eumetsat.int/"
            target="_blank"
            rel="noreferrer"
            title={product.note}
          >
            EUMETSAT
          </a>{' '}
          {/* Das geschärfte Produkt stammt aus ZWEI Satelliten — Farbe von
              MSG, Struktur von MTG. Beide gehören EUMETSAT, die Lizenz ist
              also so oder so erfüllt; genannt gehören sie trotzdem, sonst
              steht unter einem Bild aus zwei Quellen nur eine. */}
          — {product.sharpen
            ? 'Meteosat Second Generation (SEVIRI, Farbe) und Third Generation (FCI, Schärfe)'
            : product.mission === 'MTG'
              ? 'Meteosat Third Generation (FCI)'
              : 'Meteosat Second Generation (SEVIRI)'}{' '}
          {product.source === 'own' ? (
            <>
              aus den Level-1C-Rohdaten (
              <a href="https://data.eumetsat.int/" target="_blank" rel="noreferrer">
                EUMETSAT Data Store
              </a>
              ), selbst gerechnet mit Satpy
            </>
          ) : (
            <>
              über{' '}
              <a href="https://view.eumetsat.int/productviewer" target="_blank" rel="noreferrer">
                EUMETView
              </a>
            </>
          )}
          . Kartenlinien: Natural Earth.{' '}
          {/* Der Untergrund liegt seit 2026-09-30 nur noch UNTER den Wolken im
              Komposit, also bei den beiden Graustufen-Kanälen — genannt wird er
              deshalb auch nur dort. Attribution ist Lizenzbedingung, aber eine
              Nennung für ein Bild, das gar nicht gezeigt wird, ist keine
              Auskunft, sondern Rauschen. */}
          {product.cloudMask && <GroundAttribution />}
        </span>
      )}
    </div>
  )
}
