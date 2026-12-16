// Niederschlagsradar (AppView `radar`) — eigener Bereich, eigenes schlankes
// Gerüst wie das klassische Meteogramm und die Klimakarte.
//
// Woher die Bilder kommen, was sie zeigen und wo die Abdeckung endet, steht in
// `config/radar.ts`; der Abruf in `api/dwdRadar.ts`. Hier ist nur die
// Bedienung: Karte, Zeitschieber über die 5-Minuten-Bilder, Schleife.
//
// **GEZEIGT WIRD NUR GEMESSENES.** Der Dienst liefert am Ende der
// Zeitdimension 2 Stunden Verlagerungsrechnung mit; die schneidet
// `analysisTime()` ab (auf Wunsch — Begründung in `config/radar.ts`).
//
// **DER BEREICH RÜCKT VON SELBST NACH.** Das war die eigentliche Lücke: die
// Quelle ist alle 5 Minuten neu und rund 3 Minuten alt (gemessen), die Seite
// blieb aber auf dem Stand des Seitenaufrufs stehen und sah dadurch alt aus.
// Jetzt fragt sie jede Minute die Zeitdimension nach und holt beim neuen Stand
// GENAU DAS EINE fehlende Bild nach — deshalb liegen die Bilder in einer Map
// über den ZEITSTEMPEL und nicht in einem Array über den Index: beim
// Nachrücken bleibt alles Geladene gültig. Wer gerade ein älteres Bild
// ansieht, wird nicht weggerissen (siehe `atLiveEdge`).
//
// AUFBAU der Karte (unten → oben): lokaler Kartenhintergrund → RADARBILD →
// OVERLAYS (Blitze, MTG-Blitze) → Gradnetz/Grenzen → Städte als
// DOM-Marker. Das Radarbild liegt also UNTER den Grenzlinien: ein Echo über
// der Grenze soll die Grenze nicht verschlucken (dieselbe Reihenfolge wie beim
// Feld in `MapPanel`).
//
// **JEDES OVERLAY HAT SEINE EIGENE FLÄCHE UND SEINE EIGENEN ZEITSCHRITTE**
// (Registry und gemessene Abdeckungen in `config/radar.ts`) — deshalb je
// Overlay eine eigene `RadarMeta`, eigene Bildecken und eine eigene
// Bild-Map. Angefragt werden nur Zeiten, die im jeweiligen Capabilities auch
// stehen: die Blitzdichte hängt einen Schritt hinter dem Radar zurück, und
// eine Zeit abseits der Dimension beantwortet der Dienst mit einer
// ServiceException.
//
// Das Bild ist eine MapLibre-image-Source über die ganze Produktfläche, in
// **Web-Mercator angefordert** — MapLibre spannt eine image-Source linear im
// Mercator-Raum auf, deshalb braucht es hier KEINE Vorverzerrung wie in
// `render/fieldImage.ts`: das Bild kommt schon in der Projektion, in der es
// gezeichnet wird.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { fetchRadarMeta, loadLightningCells, loadRadarImages } from '../api/dwdRadar'
import { loadR3dIndex, loadR3dStack, pruneR3d } from '../api/radar3d'
import { R3D_DEFAULT_LEVEL_M, r3dLevelLabel, r3dSection, type R3dIndex, type R3dSection } from '../config/radar3d'
import { RadarSection } from './RadarSection'
import { CITIES } from '../config/cities'
import {
  analysisTime,
  classifyRadarPixel,
  DEFAULT_RADAR_PRODUCT,
  OPERA_AREA,
  LIGHTNING_AGES,
  MASK_COLOR,
  nearestFrame,
  RADAR_IMAGE_WIDTH,
  RADAR_OVERLAYS,
  RADAR_PRODUCTS,
  radarImageCoordinates,
  radarImageHeight,
  radarPixelAt,
  radarTimes,
  sourceImageWidth,
  supportsOverlays,
  type RadarMeta,
  type RadarOverlay,
} from '../config/radar'
import { drawFlashDots, drawFlashRings, drawLightningCrosses, type LightningCell } from '../render/lightning'
import {
  BASE_STYLE,
  buildGraticuleBox,
  EMPTY_FC,
  loadBasemap,
  OVERLAY_INSERT_BEFORE,
} from '../render/basemap'

// Die Produkt-IDs sind bewusst die DWD-Produktnamen in Kleinschreibung
// (`wn`, `rv`) — so steht in der Quellenzeile ohne zweites Feld der Name, unter
// dem der Dienst das Komposit selbst führt.
const RADAR_SOURCE_ID = 'radar'
const RADAR_LAYER_ID = 'radar'
/** Kräftig, aber nicht deckend — Grenzen und Städte bleiben lesbar. */
const RADAR_OPACITY = 0.82

/** Ansichten, auf die man beim Radar wirklich springt. */
const VIEWS: { id: string; label: string; bounds: [[number, number], [number, number]] }[] = [
  { id: 'at', label: 'Österreich', bounds: [[OPERA_AREA.west, OPERA_AREA.south], [OPERA_AREA.east, OPERA_AREA.north]] },
  { id: 'dach', label: 'D-A-CH', bounds: [[5.4, 45.8], [17.4, 55.3]] },
  { id: 'de', label: 'Deutschland', bounds: [[5.6, 47.1], [15.3, 55.2]] },
  { id: 'alpen', label: 'Alpen', bounds: [[8.8, 45.8], [17.2, 49.3]] },
]

/** Fensterlängen der Schleife. Jedes Bild ist ein Abruf — deshalb wählbar. */
const HISTORY_OPTIONS = [
  { min: 30, label: '30 min' },
  { min: 60, label: '1 h' },
  { min: 120, label: '2 h' },
  { min: 180, label: '3 h' },
]

/** Bildwechsel der Schleife und Standzeit am letzten (neuesten) Bild. */
const FRAME_MS = 280
const END_DWELL_MS = 1400
/** Wartezeit, wenn das nächste Bild noch nicht geladen ist. */
const WAIT_MS = 250
/** Takt, in dem die Zeitdimension nachgefragt wird (Quelle: 5 min). */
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

interface OverlayState {
  meta?: RadarMeta
  /** Symbol-Overlays: fertige Bild-URL je Zeitschritt. */
  images: Record<number, string>
  /**
   * Blitzquellen: Zellen je Zeitschritt — daraus wird das Symbolbild
   * gezeichnet (Kreuze beim DWD, Ringe bei MTG).
   */
  cells: Record<number, LightningCell[]>
  error?: string
}

/**
 * Overlays mit eigener Symbolzeichnung — beide Blitzquellen. Erkannt am
 * Registry-Feld `cells`, nicht an der Id: der MTG-Layer kam als zweiter dazu,
 * und ein fest verdrahtetes `id === 'blitze'` hätte ihn stillschweigend als
 * rohes Bild auf die Karte gelegt.
 */
const cellOverlays = () => RADAR_OVERLAYS.filter((o) => o.cells)

/**
 * Metadaten und Bilder aller EINGESCHALTETEN Overlays.
 *
 * Bewusst EIN Hook mit einem Zustandsobjekt über alle Overlays statt ein Hook
 * je Overlay: die Zahl der Overlays ist eine Registry-Frage, und Hooks in
 * einer Schleife aufzurufen ist genau der Weg, auf dem die Reihenfolge der
 * Hooks kippt, sobald jemand die Registry erweitert.
 *
 * Gescheiterte Zeiten werden GEMERKT (`failedRef`) und nicht erneut versucht —
 * sonst läuft der Nachlade-Effekt bei jedem Zustandswechsel wieder auf
 * dieselbe Zeit, die es dort nicht gibt.
 */
function useOverlays(active: RadarOverlay[], times: number[]): Record<string, OverlayState> {
  const [state, setState] = useState<Record<string, OverlayState>>({})
  const stateRef = useRef(state)
  stateRef.current = state
  const failedRef = useRef<Set<string>>(new Set())
  const activeKey = active.map((o) => o.id).join(',')

  // Zeitdimension und Fläche je Overlay — einmal je Overlay, danach aus dem
  // TTL-Cache des API-Layers.
  useEffect(() => {
    const ac = new AbortController()
    for (const overlay of active) {
      if (stateRef.current[overlay.id]?.meta) continue
      fetchRadarMeta(overlay, { signal: ac.signal })
        .then((meta) =>
          setState((prev) => ({
            ...prev,
            [overlay.id]: {
              images: prev[overlay.id]?.images ?? {},
              cells: prev[overlay.id]?.cells ?? {},
              meta,
              error: undefined,
            },
          })),
        )
        .catch((err: unknown) => {
          if (ac.signal.aborted) return
          setState((prev) => ({
            ...prev,
            [overlay.id]: {
              images: prev[overlay.id]?.images ?? {},
              cells: prev[overlay.id]?.cells ?? {},
              meta: prev[overlay.id]?.meta,
              error: err instanceof Error ? err.message : String(err),
            },
          }))
        })
    }
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])

  // Fehlende Bilder nachladen, je Overlay nur innerhalb SEINER Zeitdimension.
  useEffect(() => {
    if (times.length === 0) return
    const ac = new AbortController()
    for (const overlay of active) {
      const st = stateRef.current[overlay.id]
      const meta = st?.meta
      if (!meta) continue
      const last = analysisTime(meta, overlay)
      const symbols = overlay.cells
      const have = symbols ? st.cells : st.images
      const missing = times.filter(
        (t) =>
          t >= meta.extent.start &&
          t <= last &&
          have[t] === undefined &&
          !failedRef.current.has(`${overlay.id}|${t}`),
      )
      if (missing.length === 0) continue
      // Fläche und Seitenverhältnis kommen aus DER META DES OVERLAYS — jedes
      // hat eine andere Fläche, mit der Radar-Höhe wäre das Bild verzerrt.
      const width = sourceImageWidth(overlay)
      const size = { width, height: radarImageHeight(meta, width) }
      const onError = (time: number, err: unknown) => {
        failedRef.current.add(`${overlay.id}|${time}`)
        console.error('[radar]', overlay.id, new Date(time).toISOString(), err)
      }
      if (symbols) {
        loadLightningCells(overlay, symbols, meta, missing, {
          ...size,
          signal: ac.signal,
          onLoaded: (time, cells) =>
            setState((prev) => ({
              ...prev,
              [overlay.id]: {
                ...prev[overlay.id],
                cells: { ...prev[overlay.id]?.cells, [time]: cells },
              },
            })),
          onError,
        }).catch((err: unknown) => console.error('[radar]', overlay.id, err))
      } else {
        loadRadarImages(overlay, meta, missing, {
          ...size,
          concurrency: 3,
          signal: ac.signal,
          onLoaded: (time, url) =>
            setState((prev) => ({
              ...prev,
              [overlay.id]: {
                ...prev[overlay.id],
                images: { ...prev[overlay.id]?.images, [time]: url },
              },
            })),
          onError,
        }).catch((err: unknown) => console.error('[radar]', overlay.id, err))
      }
    }
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, times, state])

  return state
}

/**
 * Welches Overlay-Bild gehört zum angezeigten Zeitpunkt? Genau dieses — und
 * wenn es fehlt, das letzte davor, aber höchstens zwei Schritte zurück.
 *
 * Grund ist die Blitzdichte: sie hängt einen 5-Minuten-Schritt hinter dem
 * Radar zurück, das neueste Radarbild hätte also nie Blitze, und beim
 * Abspielen blinkte das Overlay am Ende der Schleife weg. Zwei Schritte
 * Toleranz sind vertretbar, weil das Produkt selbst die Blitze der letzten
 * 15 Minuten zusammenfasst — angezeigt wird die tatsächlich benutzte Zeit
 * aber trotzdem (in der Legendenzeile), sonst wäre es eine falsche
 * Zeitangabe.
 */
function pickOverlayTime(
  images: Record<number, string>,
  time: number,
  stepMs: number,
): number | null {
  for (let k = 0; k <= 2; k++) {
    const t = time - k * stepMs
    if (images[t] !== undefined) return t
  }
  return null
}

export function RadarPanel() {
  // Handy: Blitz-Zeilen und Abdeckungshinweis der Legende erst auf Tipp (Handy-CSS)
  const [legendOpen, setLegendOpen] = useState(false)
  const [productId, setProductId] = useState(DEFAULT_RADAR_PRODUCT.id)
  const product = RADAR_PRODUCTS.find((p) => p.id === productId) ?? DEFAULT_RADAR_PRODUCT

  const [meta, setMeta] = useState<RadarMeta | null>(null)
  /**
   * Zu WELCHEM Produkt `meta` gehört. Nach einem Produktwechsel läuft eine
   * Renderrunde mit der neuen Auswahl und der ALTEN Zeitdimension, bevor
   * `setMeta(null)` greift — und in genau dieser Runde startete der
   * Ladeeffekt Abrufe zu Zeiten, die das neue Produkt nicht hat (gesehen:
   * fünf 404 je Umschaltung auf ein eigenes Produkt, bei WMS-Produkten zwei
   * ServiceExceptions). Ein Ref reicht: er wird nur zusammen mit `setMeta`
   * gesetzt, und die Renderrunde danach liest ihn.
   */
  const metaOwnerRef = useRef<string | null>(null)
  const metaFits = meta !== null && metaOwnerRef.current === product.id
  const [error, setError] = useState<string | null>(null)
  /** Neuerer Stand, den der Nutzer noch nicht sehen wollte (er sieht Älteres an). */
  const [pending, setPending] = useState<RadarMeta | null>(null)

  const [historyMin, setHistoryMin] = useState(60)

  // --- 3D-Radar: Höhe und Querschnitt -----------------------------------------
  const [r3dIndex, setR3dIndex] = useState<R3dIndex | null>(null)
  const [levelIdx, setLevelIdx] = useState<number | null>(null)
  useEffect(() => {
    if (!product.levels) return
    let alive = true
    // mit dem Nachsehen (`meta`) neu holen — sonst kennte die Kennzeile die
    // Radarzahl der neuen Termine nicht
    loadR3dIndex(meta != null)
      .then((ix) => {
        if (!alive) return
        setR3dIndex(ix)
        setLevelIdx((cur) => cur ?? Math.max(0, ix.levels.indexOf(R3D_DEFAULT_LEVEL_M)))
      })
      .catch((err: unknown) => console.error('[radar 3d]', err))
    return () => {
      alive = false
    }
  }, [product, meta])
  /** Querschnitt: Zeichnen läuft (Klicks in die Karte setzen A und B) */
  const [sectionMode, setSectionMode] = useState(false)
  const [sectionPts, setSectionPts] = useState<[number, number][]>([])
  const [overlayOn, setOverlayOn] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(RADAR_OVERLAYS.map((o) => [o.id, o.defaultOn])),
  )

  /**
   * Bilder über ihren ZEITSTEMPEL, nicht über den Index: beim Nachrücken auf
   * einen neuen Stand verschieben sich alle Indizes, die Zeiten nicht.
   */
  const [images, setImages] = useState<Record<number, string>>({})
  const [failed, setFailed] = useState(0)
  const [idx, setIdx] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [waitTick, setWaitTick] = useState(0)

  /**
   * Fensterlängen DIESES Produkts. Die Summenprodukte laufen im Tagestakt:
   * mit „1 h" bestünde ihre Schleife aus einem einzigen Bild.
   */
  const historyOptions = product.historyOptions ?? HISTORY_OPTIONS
  /**
   * Korrektur beim Produktwechsel — dasselbe Muster wie die
   * Schwellen-Korrektur in `VerifyPanel` und die Variablen-Korrektur in
   * `PanelHeader`: steht der Zustand auf einem Wert, den die neue Auswahl
   * gar nicht kennt, zeigt das Auswahlfeld leer und die Schleife rechnet mit
   * einer Länge, die niemand eingestellt hat.
   */
  useEffect(() => {
    if (!historyOptions.some((o) => o.min === historyMin)) setHistoryMin(historyOptions[0].min)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id])

  const times = useMemo(
    () => (meta && metaFits ? radarTimes(meta, product, historyMin * 60_000) : []),
    [meta, metaFits, product, historyMin],
  )
  const latest = times.length ? times[times.length - 1] : 0
  const current = times[Math.min(idx, times.length - 1)]
  const currentUrl = current ? images[current] : undefined
  // --- Wert am Zeiger: Klasse aus der Farbe des angezeigten Bilds -------------
  // Kein Abruf beim DWD (GetFeatureInfo hieße einen je Zeigerbewegung); das
  // Bild liegt ohnehin geladen vor. Dekodiert wird erst, wenn der Zeiger auf
  // der Karte ist, und nur das gerade gezeigte Bild.
  const [hover, setHover] = useState<{ lat: number; lon: number } | null>(null)
  const [pixels, setPixels] = useState<{ url: string; data: ImageData } | null>(null)
  // NUR daran hängen, OB der Zeiger auf der Karte ist — mit der Position als
  // Abhängigkeit brach jede Mausbewegung das Dekodieren ab, und die Anzeige
  // blieb bei „…" stehen, solange man die Maus bewegte (so war es zuerst)
  const hovering = hover != null
  useEffect(() => {
    if (!hovering || !currentUrl || pixels?.url === currentUrl) return
    let cancelled = false
    const img = new Image()
    // WMS-Bilder ohne Nachbearbeitung kommen direkt vom DWD (CORS offen) —
    // ohne crossOrigin wäre die Leinwand danach gesperrt
    if (!currentUrl.startsWith('data:') && !currentUrl.startsWith('blob:')) img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled) return
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.drawImage(img, 0, 0)
      setPixels({ url: currentUrl, data: ctx.getImageData(0, 0, c.width, c.height) })
    }
    img.src = currentUrl
    return () => {
      cancelled = true
    }
  }, [hovering, currentUrl, pixels])
  const reading = useMemo(() => {
    if (!hover || !meta || !pixels || pixels.url !== currentUrl) return null
    const { data } = pixels
    const px = radarPixelAt(meta.geo, data.width, data.height, hover.lon, hover.lat)
    if (!px) return { kind: 'outside' as const }
    const o = 4 * (px.y * data.width + px.x)
    return classifyRadarPixel(data.data[o], data.data[o + 1], data.data[o + 2], data.data[o + 3], product.legend)
  }, [hover, meta, pixels, currentUrl, product.legend])

  /** Steht der Zeiger auf dem neuesten Bild? Dann darf automatisch nachgerückt werden. */
  const atLiveEdge = times.length === 0 || idx >= times.length - 1

  // --- Zeitdimension --------------------------------------------------------
  useEffect(() => {
    let alive = true
    const ac = new AbortController()
    fetchRadarMeta(product, { signal: ac.signal })
      .then((m) => {
        if (!alive) return
        metaOwnerRef.current = product.id
        setMeta(m)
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

  // Jede Minute nachsehen. Ist der Zeiger am neuesten Bild (oder läuft die
  // Schleife), wird der neue Stand SOFORT übernommen — das kostet genau ein
  // Bild, weil die übrigen über ihre Zeit weiter gültig sind. Sieht der Nutzer
  // ein älteres Bild an, wartet der neue Stand hinter einem Knopf.
  const followRef = useRef(true)
  followRef.current = atLiveEdge || playing
  useEffect(() => {
    if (!meta) return
    const id = setInterval(() => {
      fetchRadarMeta(product, { force: true })
        .then((m) => {
          if (m.extent.end <= meta.extent.end) return
          if (followRef.current) setMeta(m)
          else setPending(m)
        })
        .catch(() => {
          /* Aussetzer beim Nachsehen ist kein Fehlerzustand des Bereichs */
        })
    }, POLL_MS)
    return () => clearInterval(id)
  }, [meta, product])

  // --- Bilder ---------------------------------------------------------------
  // Produktwechsel verwirft alles: zwei Skalen dürfen nie in einer Schleife
  // stehen.
  //
  // **Und auch die META**, sonst rechnet `times` für einen Augenblick mit der
  // Zeitdimension des ALTEN Produkts und dem neuen Layer. Solange alle
  // Produkte im 5-Minuten-Takt liefen, fiel das nicht auf; mit RADOLAN
  // liegen zwischen den Takten Faktoren (5 min ↔ 1 Tag), und der Dienst
  // beantwortet jede solche Zeit mit einer ServiceException (live gesehen:
  // zwei vergebliche Abrufe je Umschaltung).
  useEffect(() => {
    setMeta(null)
    setImages({})
    setFailed(0)
  }, [product])

  // Fehlende Zeiten nachladen — beim Nachrücken ist das genau eine.
  const imagesRef = useRef(images)
  imagesRef.current = images
  useEffect(() => {
    if (!meta || times.length === 0) return
    const missing = times.filter((t) => imagesRef.current[t] === undefined)
    if (missing.length === 0) return
    const ac = new AbortController()
    if (product.levels && levelIdx == null) return
    loadRadarImages(product, meta, missing, {
      width: RADAR_IMAGE_WIDTH,
      height: radarImageHeight(meta),
      level: levelIdx ?? 0,
      signal: ac.signal,
      onLoaded: (time, url) => setImages((prev) => ({ ...prev, [time]: url })),
      onError: (time, err) => {
        console.error('[radar]', new Date(time).toISOString(), err)
        setFailed((n) => n + 1)
      },
    }).catch((err: unknown) => console.error('[radar]', err))
    return () => ac.abort()
  }, [meta, product, times, levelIdx])

  // Höhe wechseln: alle Bilder gehören zur alten Höhe. Hier im HANDLER und mit
  // dem Ref zusammen geleert — über einen Effekt sähe der Ladeeffekt derselben
  // Runde noch die alten Bilder, hielte nichts für fehlend und lüde nie nach
  const changeLevel = (i: number) => {
    imagesRef.current = {}
    setImages({})
    setLevelIdx(i)
  }
  // Stapel ausserhalb der Schleife freigeben (komprimiert ~0,5–3 MB je Termin)
  useEffect(() => {
    if (product.levels) pruneR3d(times)
  }, [product, times])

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

  const loaded = times.filter((t) => images[t] !== undefined).length

  // --- Overlays -------------------------------------------------------------
  /**
   * Overlays gibt es nur zu den Nowcast-Kompositen (siehe `supportsOverlays`).
   * Das Häkchen bleibt sichtbar, aber gesperrt: verschwände es, wäre nicht
   * zu sehen, dass der Bereich es überhaupt kann.
   */
  const overlaysAllowed = supportsOverlays(product)
  const overlayLive = useCallback(
    (id: string) => overlaysAllowed && Boolean(overlayOn[id]),
    [overlaysAllowed, overlayOn],
  )
  const activeOverlays = useMemo(
    () => (overlaysAllowed ? RADAR_OVERLAYS.filter((o) => overlayOn[o.id]) : []),
    [overlayOn, overlaysAllowed],
  )
  /** Für die Quellenzeile: was unter die GeoNutzV fällt, und was nicht. */
  const dwdOverlays = useMemo(() => activeOverlays.filter((o) => !o.credit), [activeOverlays])
  const overlays = useOverlays(activeOverlays, times)

  // --- Schleife -------------------------------------------------------------
  useEffect(() => {
    if (!playing || times.length === 0) return
    const atEnd = idx >= times.length - 1
    const nextIdx = atEnd ? 0 : idx + 1
    const ready = images[times[nextIdx]] !== undefined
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
      // Start auf dem Ausschnitt der Vorgabe (OPERA: Österreich)
      bounds: DEFAULT_RADAR_PRODUCT.opera?.bounds ?? VIEWS[0].bounds,
      fitBoundsOptions: { padding: 8 },
      attributionControl: false,
      // Über ~1,1 km je Pixel hinaus zeigt das Bild keine Details mehr —
      // weiter hineinzoomen darf man, es wird nur weich.
      maxZoom: 11,
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    map.on('load', () => setMapReady(true))
    map.on('mousemove', (e) => setHover({ lat: e.lngLat.lat, lon: e.lngLat.lng }))
    map.on('click', (e) => clickRef.current(e.lngLat.lng, e.lngLat.lat))
    map.getCanvas().addEventListener('mouseleave', () => setHover(null))
    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = null
      setMapReady(false)
    }
  }, [])

  // --- Querschnitt: Linie A–B in der Karte -------------------------------------
  const clickRef = useRef<(lon: number, lat: number) => void>(() => {})
  clickRef.current = (lon, lat) => {
    if (!sectionMode) return
    setSectionPts((pts) => {
      const next: [number, number][] = pts.length >= 2 ? [[lon, lat]] : [...pts, [lon, lat]]
      if (next.length === 2) setSectionMode(false)
      return next
    })
  }
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    map.getCanvas().style.cursor = sectionMode ? 'crosshair' : ''
  }, [sectionMode, mapReady])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features:
        sectionPts.length === 2 && product.levels
          ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: sectionPts } }]
          : [],
    }
    const src = map.getSource('r3d-section') as maplibregl.GeoJSONSource | undefined
    if (src) src.setData(data)
    else {
      map.addSource('r3d-section', { type: 'geojson', data })
      map.addLayer({ id: 'r3d-section-casing', type: 'line', source: 'r3d-section', paint: { 'line-color': '#000', 'line-width': 5, 'line-opacity': 0.7 } })
      map.addLayer({ id: 'r3d-section-line', type: 'line', source: 'r3d-section', paint: { 'line-color': '#ffffff', 'line-width': 2.2 } })
    }
    // A und B als DOM-Marker — die Karte hat keine Glyphenquelle für Text
    const markers = (product.levels ? sectionPts : []).map((p, i) => {
      const el = document.createElement('div')
      el.className = 'r3d-section-pt'
      el.textContent = i === 0 ? 'A' : 'B'
      return new maplibregl.Marker({ element: el }).setLngLat(p).addTo(map)
    })
    return () => markers.forEach((m) => m.remove())
  }, [sectionPts, mapReady, product])

  // Schnitt aus dem Stapel des GEZEIGTEN Termins — läuft beim Abspielen mit
  const [section, setSection] = useState<{ time: number; data: R3dSection } | null>(null)
  useEffect(() => {
    if (!product.levels || sectionPts.length !== 2 || !current || !r3dIndex) {
      setSection(null)
      return
    }
    let alive = true
    loadR3dStack(current)
      .then((stack) => alive && setSection({ time: current, data: r3dSection(stack, r3dIndex, sectionPts[0], sectionPts[1]) }))
      .catch((err: unknown) => console.error('[radar 3d]', err))
    return () => {
      alive = false
    }
  }, [product, sectionPts, current, r3dIndex])

  // Kartenhintergrund: Europa-Bündel plus Gradnetz über die Produktfläche
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !meta) return
    ;(map.getSource('graticule') as maplibregl.GeoJSONSource).setData(
      buildGraticuleBox(
        {
          latMin: meta.geo.south,
          latMax: meta.geo.north,
          lonMin: meta.geo.west,
          lonMax: meta.geo.east,
        },
        2,
      ),
    )
    let cancelled = false
    // ZWEI Bündel: Küsten und Staatsgrenzen aus 'europe' (die Radarfläche
    // reicht bis an die Nordsee), die BUNDESLÄNDER und Kantone aus dem
    // eigenen 'dach'-Bündel. Das Europa-Bündel führt bewusst kein admin1 —
    // über ganz Europa wären Regionsgrenzen Rauschen, über der Radarfläche
    // sind sie die Orientierung, an der man eine Zugbahn festmacht.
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
  }, [mapReady, meta])

  // Städte als DOM-Marker (Pseudo-Domain 'imagery' in config/cities.ts —
  // geteilt mit der Satellitenkarte)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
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
      // Offset = halber Punktdurchmesser: der Punkt sitzt damit MITTIG auf der
      // Koordinate, obwohl der Marker links verankert ist (Label rechts davon).
      // Mit dem größeren Punkt wären die alten −3 px sichtbar daneben.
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
  }, [mapReady])

  // Radarbild einhängen bzw. austauschen
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !meta) return
    const source = map.getSource(RADAR_SOURCE_ID) as maplibregl.ImageSource | undefined
    if (!currentUrl) {
      // Noch kein Bild für diesen Zeitschritt: das VORHERIGE stehen zu lassen
      // wäre eine falsche Zeitangabe — lieber nichts zeigen.
      if (map.getLayer(RADAR_LAYER_ID)) map.removeLayer(RADAR_LAYER_ID)
      if (source) map.removeSource(RADAR_SOURCE_ID)
      return
    }
    const coordinates = radarImageCoordinates(meta)
    if (source) {
      source.updateImage({ url: currentUrl, coordinates })
    } else {
      map.addSource(RADAR_SOURCE_ID, { type: 'image', url: currentUrl, coordinates })
      map.addLayer(
        {
          id: RADAR_LAYER_ID,
          type: 'raster',
          source: RADAR_SOURCE_ID,
          paint: { 'raster-opacity': RADAR_OPACITY, 'raster-fade-duration': 0 },
        },
        OVERLAY_INSERT_BEFORE,
      )
    }
  }, [currentUrl, mapReady, meta])

  // --- Blitz-Kreuze ---------------------------------------------------------
  // Aus den Zellen mehrerer Zeitschritte wird EIN Bild: je Altersstufe eine
  // Farbe, von ALT nach NEU gezeichnet, damit das jüngste Kreuz obenliegt.
  // Gezeichnet wird in die Fläche des BLITZ-Layers (eigene Ecken!), nicht in
  // die des Radars.
  const symbolCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const symbolUrls = useMemo(() => {
    const out: Record<string, string> = {}
    if (!current) return out
    for (const overlay of cellOverlays()) {
      const st = overlays[overlay.id]
      const symbols = overlay.cells
      if (!st?.meta || !symbols || !overlayLive(overlay.id)) continue
      const buckets = LIGHTNING_AGES.map((_, k) => st.cells[current - k * overlay.stepMs] ?? [])
      if (buckets.every((b) => b.length === 0)) continue

      const width = RADAR_IMAGE_WIDTH
      const height = radarImageHeight(st.meta, width)
      // EINE Leinwand für alle Symbol-Overlays: `toDataURL()` ist synchron,
      // die Runde je Overlay läuft also in einem Block ab, bevor die nächste
      // beginnt — dieselbe Überlegung wie bei der Nachbearbeitung der
      // Radarbilder in `api/dwdRadar.ts`.
      const canvas = symbolCanvasRef.current ?? document.createElement('canvas')
      symbolCanvasRef.current = canvas
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.clearRect(0, 0, width, height)
      const size = { width, height }
      const scale = { base: symbols.base, perLevel: symbols.perLevel }
      for (let k = buckets.length - 1; k >= 0; k--) {
        const color = LIGHTNING_AGES[k].color
        if (symbols.symbol === 'rings') drawFlashRings(ctx, buckets[k], size, color, scale)
        else if (symbols.symbol === 'dots') drawFlashDots(ctx, buckets[k], size, color, scale)
        else drawLightningCrosses(ctx, buckets[k], size, color, scale)
      }
      out[overlay.id] = canvas.toDataURL('image/png')
    }
    return out
  }, [overlays, current, overlayLive])

  // Overlay-Bilder einhängen bzw. austauschen. Jedes Overlay ist eine eigene
  // image-Source mit EIGENEN Ecken (eigene Fläche!) und liegt ÜBER dem Radar,
  // aber unter Gradnetz und Grenzen — eingefügt wird deshalb jedes vor
  // `OVERLAY_INSERT_BEFORE`, in Registry-Reihenfolge.
  const overlayShown = useMemo(() => {
    const out: Record<string, number | null> = {}
    for (const o of RADAR_OVERLAYS) {
      const st = overlays[o.id]
      if (o.cells) {
        // Das BILD greift nie auf einen älteren Zeitschritt zurück — die
        // Blitze tragen ihr Alter in der Farbe, ein Rückgriff wäre dort eine
        // falsche Aussage. Diese Angabe ist aber die BESCHRIFTUNG, und die
        // muss sagen, was gerade zu sehen ist: gezeichnet wird das ganze
        // Altersfenster, also gilt der jüngste Zeitschritt DARIN, der Zellen
        // hat. Mit `st.cells[current]` allein stand „keine Blitze" unter
        // einer Karte voller Ringe — die MTG-Zeitdimension hinkt dem
        // Radarstand regelmäßig ein bis zwei Schritte hinterher.
        out[o.id] =
          st && current
            ? (LIGHTNING_AGES.map((_, k) => current - k * o.stepMs).find(
                (t) => st.cells[t] !== undefined && st.cells[t].length > 0,
              ) ?? null)
            : null
        continue
      }
      out[o.id] = st && current ? pickOverlayTime(st.images, current, o.stepMs) : null
    }
    return out
  }, [overlays, current])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    for (const o of RADAR_OVERLAYS) {
      const sourceId = `overlay-${o.id}`
      const st = overlays[o.id]
      const shownAt = overlayShown[o.id]
      const url = o.cells
        ? symbolUrls[o.id]
        : st && shownAt != null
          ? st.images[shownAt]
          : undefined
      const source = map.getSource(sourceId) as maplibregl.ImageSource | undefined
      if (!url || !st?.meta || !overlayLive(o.id)) {
        if (map.getLayer(sourceId)) map.removeLayer(sourceId)
        if (source) map.removeSource(sourceId)
        continue
      }
      const coordinates = radarImageCoordinates(st.meta)
      if (source) {
        source.updateImage({ url, coordinates })
      } else {
        map.addSource(sourceId, { type: 'image', url, coordinates })
        map.addLayer(
          {
            id: sourceId,
            type: 'raster',
            source: sourceId,
            paint: { 'raster-opacity': o.opacity, 'raster-fade-duration': 0 },
          },
          OVERLAY_INSERT_BEFORE,
        )
      }
    }
  }, [overlays, overlayShown, overlayLive, symbolUrls, mapReady])

  const applyPending = useCallback(() => {
    if (!pending) return
    setMeta(pending)
    setPending(null)
  }, [pending])

  const jumpToView = useCallback((bounds: [[number, number], [number, number]]) => {
    mapRef.current?.fitBounds(bounds, { padding: 8, duration: 400 })
  }, [])

  // OPERA-Bilder decken nur den Alpenraum ab: beim Wählen dorthin springen
  // (zurück zu einem DWD-Produkt bleibt die Karte, wo sie ist)
  const operaBounds = product.opera?.bounds
  useEffect(() => {
    if (operaBounds && mapReady) jumpToView(operaBounds)
  }, [operaBounds, mapReady, jumpToView])

  const status = error
    ? `⚠ ${error}`
    : !meta
      ? 'lädt Zeitschritte …'
      : loaded < times.length
        ? `lädt Bilder ${loaded}/${times.length}${failed ? ` · ${failed} fehlgeschlagen` : ''}`
        : `${times.length} Bilder · neuester Stand ${fmtTime.format(new Date(latest))} UTC`

  return (
    <div className="radar">
      <div className="radar-bar">
        <span className="radar-title">Niederschlagsradar</span>
        {RADAR_PRODUCTS.length > 1 && (
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            title={product.note}
          >
            {RADAR_PRODUCTS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        )}
        {product.levels && r3dIndex && levelIdx != null && (
          <>
            <label
              className="radar-opt radar-level"
              title="Höhe über NN. Die Schichten liegen 500 m auseinander; zwischen den Elevationen der Radare wird in der Höhe interpoliert. Tief über dem Gebirge und weit weg von jedem Radar gibt es keine Werte — die Strahlen gehen dort über die Höhe hinweg."
            >
              Höhe{' '}
              <input
                type="range"
                min={0}
                max={r3dIndex.levels.length - 1}
                value={levelIdx}
                onChange={(e) => changeLevel(Number(e.target.value))}
              />{' '}
              <strong>{r3dLevelLabel(r3dIndex.levels[levelIdx])}</strong>
            </label>
            <button
              type="button"
              className={`radar-section-btn${sectionMode ? ' is-active' : ''}`}
              onClick={() => {
                setSectionMode((m) => !m)
                if (!sectionMode) setSectionPts([])
              }}
              title="Senkrechter Schnitt durch das Radarvolumen: zwei Punkte in die Karte klicken (A und B)"
            >
              {sectionMode ? (sectionPts.length === 0 ? 'Punkt A klicken …' : 'Punkt B klicken …') : 'Querschnitt'}
            </button>
          </>
        )}
        <label
          className="radar-opt"
          title="Wie weit die Schleife zurückreicht. Jedes Bild ist ein eigener Abruf beim DWD."
        >
          Rückblick{' '}
          <select value={historyMin} onChange={(e) => setHistoryMin(Number(e.target.value))}>
            {historyOptions.map((o) => (
              <option key={o.min} value={o.min}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {/* Overlays: jedes mit eigener Fläche und eigenem Takt. Die
            DWD-Blitze sind an, die MTG-Blitze (Abdeckung Österreich) auf
            Wunsch; Cluster und KONRAD sind seit 2026-11-02 raus (Registry). */}
        <span className="radar-overlays">
          {RADAR_OVERLAYS.map((o) => (
            <label
              key={o.id}
              className="radar-opt"
              title={
                overlaysAllowed
                  ? o.note
                  : `Overlays gibt es nur zu den Nowcast-Kompositen — über „${product.label}" wäre „${o.label}" der letzten Minuten eine Aussage über einen ganz anderen Zeitraum.`
              }
            >
              <input
                type="checkbox"
                disabled={!overlaysAllowed}
                checked={overlayLive(o.id)}
                onChange={(e) => setOverlayOn((prev) => ({ ...prev, [o.id]: e.target.checked }))}
              />{' '}
              {o.label}
            </label>
          ))}
        </span>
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
          {/* Ladebalken UNTER dem Regler: zeigt, welcher Teil der Schleife
              schon steht — ein Prozentwert allein sagt nicht, ob das gefragte
              Bild dabei ist. */}
          <div className="radar-ticks" aria-hidden="true">
            {times.map((t, i) => (
              <span
                key={t}
                className={`radar-tick${images[t] ? ' is-loaded' : ''}${i === idx ? ' is-current' : ''}`}
              />
            ))}
          </div>
        </div>
        <span className="radar-step">{current ? frameLabel(current, latest) : '—'}</span>
        <span className={`radar-sub${error ? ' is-error' : ''}`} title="Die Quelle ist alle 5 Minuten neu und rund 3 Minuten alt (gemessen). Der Bereich fragt jede Minute nach und rückt selbst nach, solange der Zeiger auf dem neuesten Bild steht.">
          {status}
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
        <div className="globe-readout globe-readout-top" aria-live="polite">
          {hover ? (
            <>
              <span className="globe-readout-pos">
                {hover.lat.toFixed(2)}° N · {hover.lon.toFixed(2)}° O
              </span>
              <strong>
                {!currentUrl
                  ? 'kein Bild für diesen Zeitpunkt'
                  : !reading
                  ? '…'
                  : reading.kind === 'echo'
                    ? `${reading.from}${reading.to ? `–${reading.to}` : '+'} ${product.unit}`
                    : reading.kind === 'nodata'
                      ? 'keine Radardaten'
                      : reading.kind === 'outside'
                        ? 'außerhalb des Bilds'
                        : 'kein Echo'}
              </strong>
            </>
          ) : (
            <span className="globe-readout-pos">Zeiger auf die Karte: Wert ablesen</span>
          )}
        </div>
        <div className="radar-views">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" onClick={() => jumpToView(v.bounds)}>
              {v.label}
            </button>
          ))}
        </div>
        <div
          className={`radar-legend${legendOpen ? ' is-notes-open' : ''}`}
          onClick={() => setLegendOpen((o) => !o)}
        >
          <span className="radar-legend-cap">
            {product.unit}
            {/* nur am Handy sichtbar: zeigt, dass sich darunter mehr aufklappen lässt */}
            {(RADAR_OVERLAYS.some((o) => overlayLive(o.id)) || product.maskOpacity != null) && (
              <span className="radar-legend-more">
                {' · '}
                {RADAR_OVERLAYS.some((o) => overlayLive(o.id)) ? 'Blitze' : 'mehr'} {legendOpen ? '▴' : '▾'}
              </span>
            )}
          </span>
          <div className="radar-legend-scale">
            {product.legend.map((step) => (
              <span key={step.color} className="radar-legend-step">
                <i style={{ background: step.color }} />
                <em>{step.label}</em>
              </span>
            ))}
          </div>
          {/* Je eingeschaltetes Overlay eine kompakte Zeile — MIT der Zeit, die
              wirklich gezeigt wird, sobald sie von der Bildzeit abweicht
              (die Blitzdichte hängt einen Schritt zurück, siehe
              `pickOverlayTime`). */}
          {RADAR_OVERLAYS.filter((o) => overlayLive(o.id)).map((o) => {
            const shownAt = overlayShown[o.id]
            const st = overlays[o.id]
            const lag = shownAt != null && current != null && shownAt !== current
            return (
              <span key={o.id} className="radar-legend-overlay" title={o.note}>
                {o.legend.kind === 'crosses' ? (
                  <>
                    {o.legend.items.map((it) => (
                      <span key={it.color} className="radar-legend-age">
                        <i className="is-cross" style={{ color: it.color }}>
                          +
                        </i>
                        <em>{it.label}</em>
                      </span>
                    ))}
                    <em>{o.legend.caption}</em>
                  </>
                ) : (
                  <>
                    {o.legend.items.map((it) => (
                      <i
                        key={it.color}
                        className={o.legend.kind === 'rings' ? 'is-ring' : 'is-dot'}
                        style={
                          o.legend.kind === 'rings'
                            ? { borderColor: it.color }
                            : { background: it.color }
                        }
                        title={it.label}
                      />
                    ))}
                    <em>{o.legend.caption}</em>
                  </>
                )}
                {st?.error ? (
                  <em className="is-error">⚠ {st.error}</em>
                ) : shownAt == null ? (
                  // Bei den Symbol-Overlays fehlt der Zeitschritt in der
                  // Dimension, wenn GAR NICHTS erkannt wurde — der Dienst
                  // antwortet dann mit „InvalidDimensionValue" statt mit einem
                  // leeren Bild. „Nichts gemeldet" ist deshalb die richtige
                  // Auskunft, nicht „Fehler".
                  <em>{o.cells ? 'keine Blitze' : 'nichts gemeldet'}</em>
                ) : lag ? (
                  <em>{fmtTime.format(new Date(shownAt))} UTC</em>
                ) : null}
              </span>
            )
          })}
          {/* Die Maske ist die ABDECKUNGSGRENZE und braucht diesen Satz: ohne
              ihn liest man das Grau als „kein Niederschlag". Die
              RADOLAN-Summenprodukte zeichnen sie gar nicht — dort hätte die
              Zeile nichts zu erklären. */}
          {product.maskOpacity != null && (
            <span
              className="radar-legend-nodata"
              title={
                product.opera
                  ? 'Reichweite der OPERA-Radare. Österreich ist gemessen lückenlos abgedeckt — von den Radaren der Nachbarländer, österreichische Radare sind nicht eingespeist. Grau erscheint nur, wo im gezeigten Termin kein beteiligtes Radar hinreicht.'
                  : product.id === 'rw' || product.id === 'ry'
                  ? 'Reichweite der deutschen Radare. RADOLAN liefert Daten NUR über Deutschland (Angabe des DWD) — von Österreich liegt hier nichts Brauchbares.'
                  : 'Reichweite der deutschen Radare. Gemessen 2026-09-16: die Maske beginnt je nach Breite zwischen 13,2 °O (47 °N) und 14,4 °O (49 °N) — Vorarlberg, Tirol und das Land Salzburg sind erfasst, Linz, Wien, Graz und Klagenfurt nicht.'
              }
            >
              <i style={{ background: MASK_COLOR, opacity: product.maskOpacity }} />
              {product.opera
                ? 'keine Radardaten'
                : product.id === 'rw' || product.id === 'ry'
                ? 'keine Radardaten — RADOLAN deckt nur Deutschland ab'
                : 'keine Radardaten — die Abdeckung endet im Osten Österreichs'}
            </span>
          )}
        </div>
      </div>

      {product.levels && section && (
        <RadarSection
          section={section.data}
          title={`${fmtTime.format(new Date(section.time))} UTC${
            r3dIndex ? ` · ${r3dIndex.stations[r3dIndex.times.indexOf(section.time)] ?? '?'} von 17 Radaren` : ''
          }`}
          onClose={() => {
            setSectionPts([])
            setSectionMode(false)
          }}
        />
      )}
      <span className="attribution radar-attribution">
        {product.opera && (
          // OPERA ist KEIN DWD-Produkt: eigene Nennung samt Lizenz (CC BY 4.0
          // verlangt sie), die GeoNutzV-Zeile dahinter gilt nur noch für die
          // DWD-Overlays
          <>
            Datenquelle:{' '}
            <a href="https://www.eumetnet.eu/observations/weather-radar-network/" target="_blank" rel="noreferrer" title={product.note}>
              EUMETNET OPERA
            </a>{' '}
            — europäisches Radarkomposit (Radare der nationalen Wetterdienste) über{' '}
            <a href="https://devportal.meteogate.eu/" target="_blank" rel="noreferrer">
              MeteoGate
            </a>
            , Lizenz{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
              CC BY 4.0
            </a>
            , eigene Darstellung.{' '}
          </>
        )}
        {!product.opera && (<>
        Datenquelle:{' '}
        <a
          href="https://www.dwd.de/DE/leistungen/opendata/opendata.html"
          target="_blank"
          rel="noreferrer"
          title={product.note}
        >
          Deutscher Wetterdienst
        </a>
        {' '}— {product.levels ? 'Volumenscans der 17 Radare (eigene Höhenschichten)' : `Radarkomposit ${product.id.toUpperCase()}`} über{' '}
        {product.own ? (
          // Eigene Bilder aus den HDF5-Dateien des Open-Data-Servers
          // (worker/radar.ts), nicht aus dem WMS
          <a href={`https://opendata.dwd.de/weather/radar/`} target="_blank" rel="noreferrer">
            opendata.dwd.de
          </a>
        ) : (
          <a
            href="https://maps.dwd.de/geoserver/dwd/wms?service=WMS&version=1.3.0&request=GetCapabilities"
            target="_blank"
            rel="noreferrer"
          >
            maps.dwd.de
          </a>
        )}
        </>)}
        {/* NUR die DWD-Overlays hier — die GeoNutzV gilt für den DWD, nicht
            für einen fremden Dienst. */}
        {(!product.opera || dwdOverlays.length > 0) && (<>
        {product.opera ? (
          <>Overlays: Deutscher Wetterdienst ({dwdOverlays.map((o) => o.note.split(':')[0]).join(', ')})</>
        ) : dwdOverlays.length > 0 && (
          <> · Overlays: {dwdOverlays.map((o) => o.note.split(':')[0]).join(', ')}</>
        )}
        , Nutzung nach{' '}
        <a
          href="https://www.dwd.de/DE/service/rechtliche_hinweise/rechtliche_hinweise_node.html"
          target="_blank"
          rel="noreferrer"
        >
          GeoNutzV
        </a>
        .
        </>)}
        {/* Fremde Quellen bekommen ihren EIGENEN Satz samt Nennung — ein
            pauschales „Nutzung nach GeoNutzV" darüber wäre falsch. */}
        {activeOverlays
          .filter((o) => o.credit)
          .map((o) => (
            <span key={o.id}>
              {' '}
              <a href={o.credit!.href} target="_blank" rel="noreferrer" title={o.note}>
                {o.credit!.name}
              </a>{' '}
              — {o.note.split(':')[0]} über{' '}
              <a href="https://view.eumetsat.int/productviewer" target="_blank" rel="noreferrer">
                EUMETView
              </a>
              .
            </span>
          ))}{' '}
        Nur Messung, keine Vorhersage. Zeiten in UTC.
      </span>
    </div>
  )
}
