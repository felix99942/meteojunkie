// Modellkarten: ECMWF IFS, DWD ICON-EU und ICON-D2 als drehbarer Globus oder
// als flache Karte (Europa, Alpen) — MapLibre, Projektion je Ansicht.
//
// Daten direkt von ECMWF und vom DWD, im Deploy zu Wertebildern verarbeitet
// (`scripts/ecmwf-ingest.py`, `scripts/icon-ingest.py`; Kodierung, Modelle und
// Ansichten in `config/globe.ts`). Der Browser holt je Zeitschritt EIN Bild
// (~0,05–0,3 MB) und rechnet daraus die Kacheln selbst (`render/globeTiles.ts`)
// — warum Kacheln und nicht ein Bild über die Erde, steht dort (Pole).
// Kein Open-Meteo-Budget, und die Kosten hängen nicht an der Nutzerzahl.
//
// Bedienung wie Radar und Satellit: Auswahl, Abspielen, Zeitschieber; ←/→
// über `globalKeyAllowed`. Der Wert am Zeiger kommt aus dem geladenen Feld,
// nicht aus der Farbe. Gewählt wird eine GÜLTIGKEITSZEIT, kein Index — beim
// Wechsel auf ein Modell mit anderen Schritten bleibt der Termin stehen.

import { ALPS_TOWNS } from '../config/alpsTowns'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { MODEL_MAP_STYLE, buildGraticuleBox, EMPTY_FC, LIGHT_BASE_VARS, loadBasemap, OVERLAY_INSERT_BEFORE, setBaseTone } from '../render/basemap'
import {
  addReliefTerrain,
  addTopoLayer,
  clearPreloadedRelief,
  GLOBE_TOPO_LAYER,
  preloadRelief,
  RELIEF_BOUNDS,
  RELIEF_EXAGGERATION,
  removeReliefTerrain,
  removeTopoLayer,
} from '../render/globeTopo'
import { createTileQueue, type TileQueue } from '../render/tileQueue'
import { CLOUD_LAYER_ALPHA, CLOUD_LAYER_RAMPS, CLOUD_OCTA_ALPHA, globeTileSize, globeTileUrl, GLOBE_TILE_SIZE, toOcta } from '../render/globeTiles'
import { globeIsoUrl, prefetchVisibleTiles, registerGlobeProtocol } from '../render/globeProtocol'
import { addWorldLabels } from '../render/worldLabels'
import { CAP_LAT, capFillRaster, capValueRaster, PolarCapLayer } from '../render/polarCap'
import { CONTOUR_STYLES, smoothField } from '../render/globeContours'
import { Wind3dLayer, WIND3D_LAYER } from '../render/wind3dLayer'
import { nearestWind3dStep, sampleWind3dAtHeight, speedColor } from '../config/wind3d'
import { loadWind3dField, loadWind3dMeta, type Wind3dMeta } from '../api/wind3d'
import { addFieldMaxima, SIGWX_MAXIMA } from '../render/fieldMaxima'
import { SigwxLegend, SigwxReadout } from './Sigwx'
import { MAXIMA_OPTIONS } from '../config/globeMaxima'
import { runLabel, validLabel } from '../config/globeFormat'
import { TimeSlider } from './TimeSlider'
import { WindParticles } from '../render/windParticles'
import { WindBarbs } from '../render/windBarbs'
import { SynopLayer } from '../render/synopLayer'
import { SynopPopup } from './SynopPopup'
import { isPrecipAccum } from '../config/globe'
import { isSynopParamId, synopParam as synopParamDef, SYNOP_PARAMS, synopTerm } from '../config/synop'
import type { SynopParamId, SynopStation } from '../config/synop'
import { useSynop } from '../api/queries'
import { starTileDataUrl } from '../render/starfield'
import { globeFieldSource, loadGlobeField, loadGlobeMeta, prefetchGlobeField, setGlobeMeta } from '../api/globeData'
import {
  BARB_VARS,
  CONTOURS,
  contoursFor,
  DEFAULT_GLOBE_MODEL,
  DEFAULT_GLOBE_VARIABLE,
  THETAE_VARIABLE,
  RELIEF_VARIABLES,
  RELIEF_MODELS,
  PHASE_RAIN_SCALE,
  PHASE_SNOW_SCALE,
  PTYPE_CLASSES,
  PTYPE_LEGEND,
  sampleCategory,
  sampleSigwx,
  sigwxDayLabel,
  samplePhaseLine,
  WIND3D_MODEL,
  getGlobeModel,
  getGlobeVariable,
  overlaysOffFor,
  globeFreshness,
  formatReadout,
  precipReadout,
  displayScale,
  uvLevel,
  variableLabel,
  GLOBE_MODELS,
  GLOBE_GROUPS,
  GLOBE_VARIABLES,
  GLOBE_VIEWS,
  intervalHours,
  sampledGapHours,
  nearestStepIndex,
  runMs,
  sampleField,
  sampleRgb3,
  particleSource,
  sampleWind,
  validMs,
  type ContourId,
  type GlobeField,
  type GlobeMeta,
  type GlobeModelId,
  type GlobeVarId,
  type GlobeViewId,
} from '../config/globe'
import { globalKeyAllowed } from '../lib/globalKeys'
import { loadNews } from '../api/newsData'
import { allNews, peakMs, type NewsDoc, type NewsEvent } from '../config/news'
import { NewsTicker, WeatherNewsPanel } from './WeatherNews'
import { useNewsMarkers } from './useNewsMarkers'
import { isBoolean, takeResume, useResume } from '../lib/resume'
import { useIsPhone } from '../lib/useIsPhone'

const isGlobeModelId = (v: unknown): v is GlobeModelId => typeof v === 'string' && GLOBE_MODELS.some((m) => m.id === v)
const isGlobeViewId = (v: unknown): v is GlobeViewId => typeof v === 'string' && GLOBE_VIEWS.some((w) => w.id === v)
const isGlobeVarId = (v: unknown): v is GlobeVarId => typeof v === 'string' && GLOBE_VARIABLES.some((g) => g.id === v)
const isContours = (v: unknown): v is Record<ContourId, boolean> =>
  !!v && typeof v === 'object' && (['msl', 'gh500', 'gh300', 'wind300'] as const).every((k) => typeof (v as Record<string, unknown>)[k] === 'boolean')

const FIELD_SOURCE = 'globe-field'
const FIELD_LAYER = 'globe-field'
const CAP_FILL_LAYER = 'globe-cap-fill'
const CAP_LINE_LAYER = 'globe-cap-lines'
/** Werte der Kappe für die Isolinien: 16° Durchmesser auf 512 Texel ≈ 3,5 km, das Gitter hat 28 km */
const CAP_VALUE_SIZE = 512
const isoId = (c: ContourId) => `globe-iso-${c}`

/** Kachelstufe von Feld, Isolinien und Relief an den Blick anpassen (siehe `globeTileSize`); flach gilt die echte Größe. */
/** Auch beim ANLEGEN einer Quelle nehmen: im Stillstand am Pol kamen die ersten Kacheln sonst
 * in der Standardgröße (fette, unscharfe Linien), bis die nächste Bewegung sie korrigierte. */
function currentTileSize(map: maplibregl.Map): number {
  const box = map.getContainer()
  return map.getProjection()?.type === 'globe'
    ? globeTileSize(map.getCenter().lat, map.getZoom(), box.clientWidth, box.clientHeight)
    : GLOBE_TILE_SIZE
}
function applyTileSize(map: maplibregl.Map) {
  const size = currentTileSize(map)
  for (const id of [FIELD_SOURCE, GLOBE_TOPO_LAYER, ...CONTOURS.map((c) => isoId(c.id))]) {
    const src = map.getSource(id) as maplibregl.RasterTileSource | undefined
    if (src) src.tileSize = size
  }
}
/**
 * Isolinien werden zwei Zoomstufen ÜBER der Feldgrenze noch neu gerechnet:
 * eine gestreckte Linie wird breit und unscharf, eine gestreckte Farbfläche
 * fällt dagegen nicht auf.
 */
const ISO_EXTRA_ZOOM = 2
/** Abspieltempo: so lange steht ein Schritt, NACHDEM sein Feld geladen ist. */
const PLAY_MS = 450
/** Vorladen: so viele Schritte voraus (beim Abspielen und beim Ziehen). */
const PREFETCH_AHEAD = 3
/**
 * Für welche Nachbarschritte die SICHTBAREN Kacheln vorgerechnet werden. Zwei
 * vorwärts (Blättern und Abspielen gehen vorwärts), einer zurück; Gesehenes
 * liegt ohnehin im Kachelspeicher (`globeProtocol.ts`).
 */
const TILE_PREFETCH_AHEAD = [1, 2, -1]
/** Gradnetz je Ansicht: grob auf der Kugel, fein über den Alpen. */
const GLOBE_SKY: maplibregl.SkySpecification = { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.8, 6, 0] }
/** Gekippt sieht man den Himmel: dunkel wie die Seite statt des hellen Standards */
const RELIEF_SKY: maplibregl.SkySpecification = {
  'sky-color': '#0b0e12',
  'horizon-color': '#1b2430',
  'fog-color': '#12161c',
  'sky-horizon-blend': 0.6,
  'horizon-fog-blend': 0.5,
  'fog-ground-blend': 0.85,
  'atmosphere-blend': 0,
}

const GRATICULE_STEP: Record<GlobeViewId, number> = { globe: 30, europe: 10, alps: 2, alps3d: 2, thailand: 5 }

/** Kantenlänge der Sternkachel in CSS-Pixeln (muss zur Parallaxe passen). */
const STAR_TILE = 768

/**
 * Obergrenze der Zeichendichte der Karte. Bei Pixeldichte 2 zeichnet die
 * Grafikkarte JEDEN Frame viermal so viele Pixel wie bei 1 — Kugel, Kacheln,
 * Isolinien, Atmosphäre —, und auf schwächeren Grafikchips ist genau das der
 * Engpass beim Drehen. Die Daten geben die Schärfe ohnehin nicht her (IFS
 * 25 km, ICON-D2 2 km), weicher werden nur Linienkanten; Beschriftung und
 * Bedienelemente sind DOM und bleiben gestochen. Die KACHELZAHL hängt NICHT
 * daran (gemessen 2026-10-08: 68 Kacheln bei Pixeldichte 1 wie bei 2) — es
 * geht allein um die Füllarbeit. 1,5 spart bei Pixeldichte 2 gut 40 % der
 * Pixel.
 */
const GLOBE_MAX_PIXEL_RATIO = 1.5

type MetaState = { meta: GlobeMeta } | { error: string }

/**
 * Ablesung der Phasen-Summe, IMMER mit Zahlen (auf Wunsch — in Hochtälern und an Pässen
 * zählt die Höhe): Seehöhe unter dem Zeiger, die Phase dort und die Höhe, über der die
 * Summe überwiegend Schnee war. `ground` = echtes Gelände in m (null ohne Relief).
 */
function phaseReadout(mm: string, line: number | null, ground: number | null): string {
  const m = (v: number) => `${(Math.round(v / 10) * 10).toLocaleString('de-DE')} m`
  const parts = [`${mm} mm`]
  if (line != null && ground != null) parts[0] += ground > line ? ' Schnee' : ' Regen'
  if (ground != null) parts.push(`Gelände ${m(ground)}`)
  // B = 0 bzw. 255 sind die Ränder der Kodierung (−200 m / 4900 m): dort gibt es keine
  // genauere Zahl — die Summe war bis auf Meereshöhe Schnee bzw. bis in die Gipfel Regen
  if (line != null)
    parts.push(line <= -200 ? 'Schnee ab 0 m' : line >= 4900 ? 'Schnee erst über 4.900 m' : `Schnee ab ~${m(Math.max(0, line))}`)
  return parts.join(' · ')
}

export function GlobePanel({ modeSwitch }: { modeSwitch?: ReactNode } = {}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const starsRef = useRef<HTMLDivElement>(null)
  const tilePrefetchRef = useRef<() => void>(() => {})
  /** Sternkachel einmal je Sitzung, in der Auflösung des Schirms */
  const stars = useMemo(() => starTileDataUrl(STAR_TILE, 900, Math.min(2, window.devicePixelRatio || 1)), [])
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [mapReady, setMapReady] = useState(false)
  // Handy: Ebenenliste einklappbar und zu Beginn zu — offen deckte sie die halbe Karte ab
  const phone = useIsPhone()
  const [layersOpen, setLayersOpen] = useState(false)
  const layersShown = !phone || layersOpen

  // Modell, Ausschnitt, Größe und Ebenen überstehen ein automatisches Neuladen (`lib/resume.ts`)
  const [modelId, setModelId] = useState<GlobeModelId>(() => takeResume('globe.model', isGlobeModelId) ?? DEFAULT_GLOBE_MODEL)
  const [viewId, setViewId] = useState<GlobeViewId>(() => takeResume('globe.view', isGlobeViewId) ?? 'globe')
  const [metas, setMetas] = useState<Partial<Record<GlobeModelId, MetaState>>>({})
  const [varId, setVarId] = useState<GlobeVarId>(() => takeResume('globe.var', isGlobeVarId) ?? DEFAULT_GLOBE_VARIABLE)
  /** Gewählte GÜLTIGKEITSZEIT, nicht der Index — überlebt Modell- und Größenwechsel. */
  const [targetMs, setTargetMs] = useState<number>(() => Date.now())
  const [playing, setPlaying] = useState(false)
  /**
   * Feld MIT seinem Schlüssel: beim Modell- oder Größenwechsel rechnete die
   * Werteanzeige sonst bis zum Eintreffen des neuen Felds mit dem alten — eine
   * Zahl, die zu etwas anderem gehört (dasselbe Muster wie `dataKey` in der
   * Verifikation).
   */
  const [loaded, setLoaded] = useState<{ key: string; field: GlobeField } | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [readout, setReadout] = useState<{ lat: number; lon: number } | null>(null)
  /** Isolinien als eigene Ebenen über JEDER Größe — Isobaren sind die Vorgabe. */
  const [contours, setContours] = useState<Record<ContourId, boolean>>(
    () => takeResume('globe.contours', isContours) ?? { msl: true, gh500: false, gh300: true, wind300: true },
  )
  /** Die Linienarten, die zur gewählten Größe gehören (Höhenwind: 300 statt 500 hPa) */
  /**
   * Windpartikel (10-m-Wind `uv10` als Bewegung) — eingeschaltet, sobald Wind
   * oder Böen gewählt werden. IMMER der Wind, auch über den Wellengrößen: ein
   * eigener Wellenlauf (Gruppengeschwindigkeit) war auf Wunsch wieder raus.
   */
  const [particles, setParticles] = useState(() => takeResume('globe.particles', isBoolean) ?? false)
  /** Windfiedern 300 hPa (Regionalmodelle) — Vorgabe beim Wechsel auf den Höhenwind */
  const [barbs, setBarbs] = useState(() => takeResume('globe.barbs', isBoolean) ?? false)
  /** Topografie als Schummerung über dem Feld, zum Abschalten */
  const [topo, setTopo] = useState(() => takeResume('globe.topo', isBoolean) ?? true)

  useResume('globe.model', modelId)
  useResume('globe.view', viewId)
  useResume('globe.var', varId)
  useResume('globe.contours', contours)
  useResume('globe.particles', particles)
  useResume('globe.barbs', barbs)
  useResume('globe.topo', topo)
  // Stationsebene: weltweite SYNOP-Meldungen
  const [synopOn, setSynopOn] = useState(() => takeResume('globe.synop', isBoolean) ?? false)
  const [synopParam, setSynopParam] = useState<SynopParamId>(() => takeResume('globe.synopParam', isSynopParamId) ?? 'model')
  useResume('globe.synop', synopOn)
  useResume('globe.synopParam', synopParam)
  const synop = useSynop(synopOn)

  const model = getGlobeModel(modelId)
  const view = GLOBE_VIEWS.find((v) => v.id === viewId) ?? GLOBE_VIEWS[0]
  const metaState = metas[modelId]
  const meta = metaState && 'meta' in metaState ? metaState.meta : null
  const metaError = metaState && 'error' in metaState ? metaState.error : null
  /** Regionalmodell (ICON-D2/-EU, IFS 9 km, Varda): beim Höhenwind Fiedern und Isotachen */
  const regional = meta ? !meta.grid.global : false
  const relief = viewId === 'alps3d'
  /** Stand des Vorladens; null = fertig bzw. nicht in „Alpen 3D" */
  const [reliefLoading, setReliefLoading] = useState<{ done: number; total: number } | null>(null)
  const [reliefTilesReady, setReliefTilesReady] = useState(false)
  const roseRef = useRef<SVGSVGElement>(null)
  const [wind3dOn, setWind3dOn] = useState(true)
  const [wind3dMeta, setWind3dMeta] = useState<Wind3dMeta | null>(null)
  const wind3dRef = useRef<Wind3dLayer | null>(null)
  // --- Wetternews (components/WeatherNews.tsx, scripts/news-ingest.py) ---
  const [newsOpen, setNewsOpen] = useState(false)
  const [news, setNews] = useState<NewsDoc | null>(null)
  const [newsError, setNewsError] = useState<string | null>(null)
  const [newsSel, setNewsSel] = useState<string | null>(null)
  // Ziel eines Flugs zum gewählten Ereignis — ausgeführt NACH dem Ansichtswechsel (s. u.)
  const [flyTarget, setFlyTarget] = useState<{ lon: number; lat: number } | null>(null)
  const showRose = relief && !reliefLoading
  // Auf dem Relief keine Isolinien (auf Wunsch)
  const shownContours = useMemo(() => (relief ? [] : contoursFor(varId, regional)), [varId, regional, relief])
  const variable = getGlobeVariable(varId)
  const vm = meta?.variables[varId]
  const steps = useMemo(() => vm?.steps ?? [], [vm])
  const stepTimes = useMemo(() => (meta ? steps.map((s) => validMs(meta, s)) : []), [meta, steps])
  const run = meta ? runMs(meta) : NaN
  const idx = steps.length ? nearestStepIndex(steps, run, targetMs) : 0
  const step = steps[idx]
  const fieldKey = meta && step != null ? `${modelId}/${meta.runId}/${varId}/${step}` : ''
  const field = loaded?.key === fieldKey ? loaded.field : null

  // Stationsebene ↔ Modellfeld (auf Wunsch, 2026-12-10): beim Einschalten und
  // beim Wechsel der Messgröße springt die Karte auf das passende Feld von
  // ECMWF IFS 0,25° zum TERMIN der Meldungen (`synopTerm`) — beim
  // Niederschlag auf die Summe über denselben Zeitraum bis zu dessen Ende.
  // Danach ist alles wieder frei; die Anzeige unter der Auswahl sagt, ob
  // Feld und Messung noch zusammenpassen.
  const [synopSync, setSynopSync] = useState(false)
  const synopData = synop.data
  useEffect(() => {
    if (!synopSync || !synopData) return
    setSynopSync(false)
    const def = synopParamDef(synopParam)
    if (def.modelVar) {
      setModelId('ecmwf-ifs')
      setVarId(def.modelVar)
    }
    const term = synopTerm(synopData.stations, synopParam)
    if (term != null) {
      setPlaying(false)
      setTargetMs(term)
    }
  }, [synopSync, synopData, synopParam])
  const synopDef = synopParamDef(synopParam)
  const synopTermMs = useMemo(() => (synopData ? synopTerm(synopData.stations, synopParam) : null), [synopData, synopParam])
  const synopMatched = synopOn && !relief && modelId === 'ecmwf-ifs' && synopDef.modelVar === varId
  const shownMs = meta && step != null ? validMs(meta, step) : null

  // --- Meta des gewählten Modells (einmal je Modell und Sitzung) ----------
  useEffect(() => {
    if (metas[modelId]) return
    let cancelled = false
    loadGlobeMeta(modelId)
      .then((m) => {
        if (cancelled) return
        setGlobeMeta(m)
        setMetas((prev) => ({ ...prev, [modelId]: { meta: m } }))
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setMetas((prev) => ({ ...prev, [modelId]: { error: e instanceof Error ? e.message : String(e) } }))
      })
    return () => {
      cancelled = true
    }
  }, [modelId, metas])

  // Wer Bodendruck oder 500 hPa wählt, will die Linien dazu — einmal beim
  // Wechsel eingeschaltet, abschalten bleibt danach möglich. Die Relative
  // Topografie liest man klassisch mit den 500-hPa-Linien darüber.
  useEffect(() => {
    const line =
      varId === 'reltop'
        ? 'gh500'
        : varId === 'wind300'
          ? regional
            ? 'wind300'
            : 'gh300'
          : varId === 'wind250' || varId === 'wind200'
            ? 'gh300'
            : varId
    if (line === 'msl' || line === 'gh500' || line === 'gh300' || line === 'wind300')
      setContours((c) => (c[line] ? c : { ...c, [line]: true }))
  }, [varId, regional])

  // Beim Höhenwind die Isobaren AUS (auf Wunsch): Bodendruck und 300-hPa-Linien
  // zusammen sind zwei Liniennetze übereinander, und gefragt ist die Höhe. Wer
  // die Größe wieder verlässt, bekommt sie zurück — aber nur, wenn sie hier
  // abgeschaltet wurden, nicht wenn man sie vorher selbst ausgemacht hatte.
  const mslAutoOff = useRef(false)
  useEffect(() => {
    if (varId === 'wind300' || varId === 'wind250' || varId === 'wind200') {
      setContours((c) => {
        if (!c.msl) return c
        mslAutoOff.current = true
        return { ...c, msl: false }
      })
    } else if (mslAutoOff.current) {
      mslAutoOff.current = false
      setContours((c) => (c.msl ? c : { ...c, msl: true }))
    }
  }, [varId])

  // Temperatur, Niederschlag, Feuchte und CAPE liest man als Fläche: beim
  // Wechsel dorthin Linien und Partikel AUS (auf Wunsch). Steht NACH dem
  // Zurückholen der Isobaren oben, sonst schaltete das sie gleich wieder an.
  useEffect(() => {
    if (!overlaysOffFor(getGlobeVariable(varId))) return
    mslAutoOff.current = false
    setContours((c) => (c.msl || c.gh500 ? { ...c, msl: false, gh500: false } : c))
    setParticles(false)
  }, [varId])

  // Wer Wind oder Böen wählt, will Richtung und Stärke sehen — einmal beim Wechsel
  // eingeschaltet, umschalten bleibt danach möglich: Fiedern über dem feinen Gitter der
  // Regionalmodelle (dort will man die Stärke ablesen), die Strömung beim globalen IFS
  useEffect(() => {
    if (!BARB_VARS.has(varId)) return
    setBarbs(regional)
    setParticles(!regional)
  }, [varId, regional])

  // Hat das Modell die gewählte Größe nicht, auf die Vorgabe zurück — und
  // fehlt AUCH die (ein Lauf von vor der Relativen Topografie), auf T2m,
  // die jedes Modell führt
  useEffect(() => {
    if (meta && !meta.variables[varId]) {
      setVarId(meta.variables[DEFAULT_GLOBE_VARIABLE] ? DEFAULT_GLOBE_VARIABLE : 't2m')
    }
  }, [meta, varId])

  // --- Karte -------------------------------------------------------------
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    registerGlobeProtocol(globeFieldSource)
    const map = new maplibregl.Map({
      container: el,
      style: {
        ...MODEL_MAP_STYLE,
        projection: { type: 'globe' },
        // Atmosphärenschein am Kugelrand — auf der ganzen Kugel voll, beim
        // Hineinzoomen ausgeblendet (in den flachen Ansichten stört er nur)
        sky: GLOBE_SKY,
      },
      center: [11, 38],
      zoom: 2,
      attributionControl: false,
      // Feld und Linien werden darüber nur gestreckt (`GlobeModel.maxzoom`); so weit
      // geht es wegen der Topografie, die über den Alpen bis Stufe 12 reicht
      maxZoom: 12,
      // Die Pfeiltasten gehören der ZEIT. MapLibre verschiebt mit ihnen sonst
      // die Karte, sobald sie den Fokus hat, und verbraucht das Ereignis
      // (`preventDefault`) — gemessen: nach einem Klick in die Karte schalteten
      // zehn Tastendrücke keinen einzigen Zeitschritt weiter.
      keyboard: false,
      pixelRatio: Math.min(window.devicePixelRatio || 1, GLOBE_MAX_PIXEL_RATIO),
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    map.on('load', () => setMapReady(true))
    map.on('move', () => applyTileSize(map))
    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = null
      setMapReady(false)
    }
  }, [])

  // Ansicht: Projektion umstellen und den Ausschnitt anfahren
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    map.setProjection({ type: view.projection })
    applyTileSize(map)
    // Jede Ansicht beginnt flach, sonst bliebe die Neigung der vorigen stehen
    map.jumpTo({ pitch: 0, bearing: 0 })
    if (view.bounds) map.fitBounds(view.bounds, { padding: 16, duration: 0 })
    else map.jumpTo({ center: [11, 38], zoom: 2 })
  }, [mapReady, view])

  // Wetternews: beim ersten Öffnen laden, danach alle 10 Minuten nach, solange sie offen
  // sind — GDACS und Nachrichten erneuert der Worker in diesem Takt (worker/news.ts).
  // Ein gescheitertes Nachladen lässt den letzten Stand stehen.
  const newsLoaded = news !== null
  useEffect(() => {
    if (!newsOpen) return
    let cancelled = false
    const load = (first: boolean) => {
      if (first) setNewsError(null)
      loadNews()
        .then((d) => !cancelled && setNews(d))
        .catch((e: unknown) => first && !cancelled && setNewsError(e instanceof Error ? e.message : String(e)))
    }
    if (!newsLoaded) load(true)
    const timer = setInterval(() => load(false), 10 * 60 * 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [newsOpen, newsLoaded])

  // Gewähltes Ereignis: auf den Globus (die flachen Ansichten zeigen nur ihren Ausschnitt),
  // IFS 0,25° (das einzige globale Modell), die passende Größe und der Termin des Spitzenwerts
  const selectNews = useCallback(
    (e: NewsEvent) => {
      setNewsSel(e.id)
      if (viewId !== 'globe') setViewId('globe')
      setModelId('ecmwf-ifs')
      if (e.layer) setVarId(e.layer)
      const t = peakMs(e)
      if (t != null) {
        setPlaying(false)
        setTargetMs(t)
      }
      setFlyTarget({ lon: e.lon, lat: e.lat })
    },
    [viewId],
  )

  // Steht NACH dem Ansichts-Effekt: wechselt die Ansicht im selben Zug, springt die Karte
  // zuerst auf deren Ausgangslage und fliegt dann zum Ereignis — nicht umgekehrt
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !flyTarget) return
    map.flyTo({ center: [flyTarget.lon, flyTarget.lat], zoom: Math.max(map.getZoom(), 3.6), duration: 1800, essential: true })
    setFlyTarget(null)
  }, [flyTarget, mapReady])

  const newsEvents = useMemo(() => (news ? allNews(news) : null), [news])
  useNewsMarkers(mapReady && newsOpen ? mapRef.current : null, newsEvents, newsSel, selectNews)

  // Hintergrund: Landflächen, Weltküsten und Staatsgrenzen; Bundesländer/Kantone nur in
  // den flachen Ansichten (auf der Kugel wären sie bei Zoom 2 nur ein Fleck)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    ;(map.getSource('graticule') as maplibregl.GeoJSONSource).setData(
      buildGraticuleBox({ latMin: -80, latMax: 80, lonMin: -180, lonMax: 180 }, GRATICULE_STEP[view.id]),
    )
    let cancelled = false
    loadBasemap('world')
      .then((bm) => {
        if (cancelled || mapRef.current !== map) return
        ;(map.getSource('coast') as maplibregl.GeoJSONSource).setData(bm.coast ?? EMPTY_FC)
        ;(map.getSource('borders') as maplibregl.GeoJSONSource).setData(bm.borders ?? EMPTY_FC)
        ;(map.getSource('land') as maplibregl.GeoJSONSource).setData(bm.land ?? EMPTY_FC)
      })
      .catch((err: unknown) => console.error('[basemap world]', err))
    const admin1 = map.getSource('admin1') as maplibregl.GeoJSONSource
    // Bundesländer/Kantone gibt es nur für D-A-CH — auf der Kugel und über
    // Thailand blieben sie unsichtbar bzw. außer Sicht
    if (view.id !== 'europe' && view.id !== 'alps' && view.id !== 'alps3d') admin1.setData(EMPTY_FC)
    else
      loadBasemap('dach')
        .then((bm) => !cancelled && mapRef.current === map && admin1.setData(bm.admin1 ?? EMPTY_FC))
        .catch((err: unknown) => console.error('[basemap dach]', err))
    return () => {
      cancelled = true
    }
  }, [mapReady, view])

  // Sterne ziehen beim Drehen der Kugel leicht mit (Parallaxe) — weit
  // langsamer als die Kugel, so wirkt der Himmel unendlich weit weg. Direkt am
  // Element gesetzt, nicht über React: das läuft bei jeder Kamerabewegung.
  // Über `transform` einer EIGENEN Ebene, nicht über `background-position`:
  // die zwang den Browser bei jedem Frame, die ganze Fläche neu zu malen
  // (gemessen 2–3 ms Stilberechnung je Frame, bei Pixeldichte 2 ~7 ms, das
  // Malen noch obendrauf) — ein Transform verschiebt nur die fertige Ebene im
  // Compositor. Modulo eine Kachel; die Ebene ragt dafür links und oben eine Kachel hinaus.
  useEffect(() => {
    const map = mapRef.current
    const sky = starsRef.current
    if (!map || !mapReady || !sky || view.id !== 'globe') return
    const wrap = (v: number) => ((v % STAR_TILE) + STAR_TILE) % STAR_TILE
    const move = () => {
      const c = map.getCenter()
      const x = wrap((-c.lng / 360) * STAR_TILE * 0.6)
      const y = wrap((c.lat / 180) * STAR_TILE * 0.6)
      sky.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
    }
    move()
    map.on('move', move)
    return () => {
      map.off('move', move)
    }
  }, [mapReady, view.id])

  // Beschriftung (Städte, Länder, Meere) in allen Ansichten — ausgedünnt nach
  // Zoom und Platz, auf der Kugel nur die zugewandte Seite
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // Auf dem Gelände muss MapLibre jeden Marker je Bild neu auf das Relief setzen — deshalb
    // gedeckelt; 80 statt anfangs 40, seit die Talorte dazukommen (`ALPS_TOWNS`)
    return addWorldLabels(
      map,
      '.globe-arrows, .globe-legend, .globe-corner, .globe-readout, .globe-compass, .maplibregl-ctrl-top-right',
      relief ? 80 : undefined,
      relief ? RELIEF_BOUNDS : undefined,
      relief ? ALPS_TOWNS : undefined,
    )
  }, [mapReady, relief])

  // NEUESTER STAND GEWINNT (`createTileQueue`): solange Kacheln laden, wird der
  // nächste Schritt nur vorgemerkt. Vorher bekam jeder Tastendruck ein eigenes
  // `setTiles`, und beim schnellen Durchblättern liefen die Zwischenschritte als
  // Rückstau nach. Das Zeitlabel folgt sofort, nur die Karte überspringt, was sie
  // nicht rechtzeitig zeigen könnte.
  const tilesRef = useRef<TileQueue | null>(null)
  const queueTiles = useCallback((id: string, url: string) => tilesRef.current?.queue(id, url), [])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const q = createTileQueue(map)
    tilesRef.current = q
    // Nach Drehen/Zoomen sind andere Kacheln sichtbar — für die nächsten
    // Schritte nachziehen (schon Gerechnetes wird übersprungen)
    const onIdle = () => tilePrefetchRef.current()
    map.on('idle', onIdle)
    return () => {
      map.off('idle', onIdle)
      q.destroy()
      tilesRef.current = null
    }
  }, [mapReady])

  // Feld-Ebene: je Modell eine eigene Quelle (die Zoomgrenze der Kacheln hängt
  // am Modell und lässt sich an einer bestehenden Quelle nicht ändern), ein
  // Zeitschritt ist danach nur noch ein `setTiles`.
  const sourceModelRef = useRef<GlobeModelId | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !meta || step == null) return
    const url = globeTileUrl(modelId, meta.runId, varId, step)
    const src = map.getSource(FIELD_SOURCE) as maplibregl.RasterTileSource | undefined
    if (src && sourceModelRef.current === modelId) {
      queueTiles(FIELD_SOURCE, url)
      return
    }
    if (map.getLayer(FIELD_LAYER)) map.removeLayer(FIELD_LAYER)
    if (src) map.removeSource(FIELD_SOURCE)
    map.addSource(FIELD_SOURCE, { type: 'raster', tiles: [url], tileSize: currentTileSize(map), maxzoom: model.maxzoom })
    map.addLayer(
      {
        id: FIELD_LAYER,
        type: 'raster',
        source: FIELD_SOURCE,
        // Voll deckend: mit 0,92 graute die dunkle Grundkarte jede Farbe ab
        paint: { 'raster-fade-duration': 0, 'raster-opacity': 1 },
      },
      // Unter Polkappe und Relief bleiben, auch wenn das Feld beim Modellwechsel neu entsteht
      map.getLayer(CAP_FILL_LAYER) ? CAP_FILL_LAYER : map.getLayer(GLOBE_TOPO_LAYER) ? GLOBE_TOPO_LAYER : OVERLAY_INSERT_BEFORE,
    )
    applyTileSize(map)
    sourceModelRef.current = modelId
    tilesRef.current?.init(FIELD_SOURCE, url)
  }, [mapReady, meta, modelId, model.maxzoom, varId, step, queueTiles])

  // Ansicht „Alpen 3D": erst das Relief komplett laden, dann aufs Gelände legen. Solange
  // liegt die Ladeanzeige über der Karte. Bereich, Zoom und Pixeldichte sind hier begrenzt,
  // weil jedes Bild das ganze Gelände neu zeichnet
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !relief) return
    const ac = new AbortController()
    let onIdle: (() => void) | null = null
    let safety = 0
    setReliefLoading({ done: 0, total: 0 })
    preloadRelief((done, total) => setReliefLoading({ done, total }), ac.signal)
      .then(() => {
        if (ac.signal.aborted) return
        setReliefTilesReady(true)
        map.setMaxBounds(RELIEF_BOUNDS)
        map.setMinZoom(5)
        map.setMaxPitch(70)
        map.setPixelRatio(1)
        map.setSky(RELIEF_SKY)
        addReliefTerrain(map)
        map.fitBounds(view.bounds!, { padding: 16, pitch: 58, duration: 0 })
        // Die Anzeige bleibt, bis auch das Farbfeld auf dem Gelände liegt
        const reveal = () => setReliefLoading(null)
        onIdle = reveal
        map.once('idle', reveal)
        safety = window.setTimeout(reveal, 8000)
      })
      .catch((e) => {
        if (!ac.signal.aborted) console.warn('Alpen 3D:', e)
        setReliefLoading(null)
      })
    return () => {
      ac.abort()
      window.clearTimeout(safety)
      if (onIdle) map.off('idle', onIdle)
      setReliefLoading(null)
      setReliefTilesReady(false)
      clearPreloadedRelief()
      // Beim Verlassen des Bereichs ist die Karte zu diesem Zeitpunkt schon entfernt
      if (mapRef.current !== map) return
      removeReliefTerrain(map)
      map.setMaxBounds(null)
      map.setMinZoom(0)
      map.setMaxPitch(60)
      map.setSky(GLOBE_SKY)
      map.setPixelRatio(Math.min(window.devicePixelRatio || 1, GLOBE_MAX_PIXEL_RATIO))
    }
  }, [mapReady, relief, view.bounds])

  // 3D-Windpartikel: das Windvolumen von ICON-D2 samt Vertikalwind (Querschnitt-Ingest)
  useEffect(() => {
    if (!relief || wind3dMeta) return
    let live = true
    void loadWind3dMeta().then((m) => live && setWind3dMeta(m))
    return () => {
      live = false
    }
  }, [relief, wind3dMeta])
  const wind3dAvailable = modelId === WIND3D_MODEL && !!wind3dMeta?.wind3d
  const wind3dActive = showRose && wind3dOn && wind3dAvailable
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !wind3dActive) return
    const layer = new Wind3dLayer()
    wind3dRef.current = layer
    map.addLayer(layer)
    return () => {
      wind3dRef.current = null
      if (mapRef.current === map && map.getLayer(WIND3D_LAYER)) map.removeLayer(WIND3D_LAYER)
    }
  }, [mapReady, wind3dActive])
  // Das Volumen ist ab +24 h nur noch 3-stündlich: gezeigt wird das zeitlich nächste
  const wind3dStep = useMemo(() => {
    if (!wind3dMeta || !meta || step == null) return undefined
    const i = nearestWind3dStep(Date.parse(wind3dMeta.run), wind3dMeta.steps, validMs(meta, step))
    return i < 0 ? undefined : wind3dMeta.steps[i]
  }, [wind3dMeta, meta, step])
  useEffect(() => {
    const layer = wind3dRef.current
    if (!layer || !wind3dActive || !wind3dMeta?.wind3d) return
    if (wind3dStep == null) {
      layer.setSampler(null)
      return
    }
    let live = true
    loadWind3dField(wind3dMeta, wind3dMeta.wind3d, wind3dStep)
      .then((f) => live && layer.setSampler((lon, lat, z) => sampleWind3dAtHeight(f, lon, lat, z)))
      .catch(() => live && layer.setSampler(null))
    return () => {
      live = false
    }
  }, [wind3dActive, wind3dMeta, wind3dStep])

  // Windrose: dreht direkt am Element mit, ohne React-Durchlauf je Bild
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !showRose) return
    const sync = () => {
      if (roseRef.current) roseRef.current.style.transform = `rotate(${-map.getBearing()}deg)`
    }
    sync()
    map.on('rotate', sync)
    return () => {
      map.off('rotate', sync)
    }
  }, [mapReady, showRose])

  // Topografie: über dem Feld, unter Gradnetz und Grenzen, in 3D genauso fein wie in 2D
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    removeTopoLayer(map)
    // In 3D erst nach dem Vorladen, sonst holte die Schummerung dieselben Kacheln ein zweites Mal
    if (!topo || (relief && !reliefTilesReady)) return
    addTopoLayer(map, OVERLAY_INSERT_BEFORE)
    applyTileSize(map)
  }, [mapReady, topo, relief, reliefTilesReady])

  // Heller Untergrund unter halbdurchsichtigen Feldern (Wolkenschichten)
  useEffect(() => {
    const map = mapRef.current
    if (map && mapReady) setBaseTone(map, LIGHT_BASE_VARS.has(varId))
  }, [mapReady, varId])

  // Isolinien-Ebenen: je Linienart eine Quelle über allem (auch über den
  // Grenzen — die Linien sind der Inhalt, die Grenzen nur Orientierung).
  // Der Schritt ist der zur selben Gültigkeitszeit, nicht derselbe Index.
  const isoModelRef = useRef<GlobeModelId | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const rebuild = isoModelRef.current !== modelId
    for (const c of CONTOURS) {
      const id = isoId(c.id)
      const cvm = meta?.variables[c.id]
      const on = contours[c.id] && shownContours.includes(c) && meta && cvm && cvm.steps.length > 0 && step != null
      const src = map.getSource(id) as maplibregl.RasterTileSource | undefined
      if (!on || rebuild) {
        if (map.getLayer(id)) map.removeLayer(id)
        if (src) map.removeSource(id)
        tilesRef.current?.forget(id)
      }
      if (!on) continue
      const cstep = cvm.steps[nearestStepIndex(cvm.steps, run, validMs(meta, step))]
      const url = globeIsoUrl(modelId, meta.runId, c.id, cstep)
      const existing = map.getSource(id) as maplibregl.RasterTileSource | undefined
      if (existing) queueTiles(id, url)
      else {
        map.addSource(id, { type: 'raster', tiles: [url], tileSize: currentTileSize(map), maxzoom: model.maxzoom + ISO_EXTRA_ZOOM })
        map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } })
        applyTileSize(map)
        tilesRef.current?.init(id, url)
      }
    }
    isoModelRef.current = modelId
  }, [mapReady, meta, modelId, model.maxzoom, contours, shownContours, step, run, queueTiles])

  // Windpartikel: eine Animation über der Karte, gespeist aus den
  // Windkomponenten (`uv10`) zur selben Gültigkeitszeit wie das Feld
  const particlesRef = useRef<WindParticles | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const wp = new WindParticles(map)
    particlesRef.current = wp
    return () => {
      wp.destroy()
      particlesRef.current = null
    }
  }, [mapReady])
  const { var: particleVar, refSpeed } = particleSource(varId, meta)
  const uvMeta = meta?.variables[particleVar]
  const uvStep = meta && uvMeta && step != null ? uvMeta.steps[nearestStepIndex(uvMeta.steps, run, validMs(meta, step))] : undefined
  useEffect(() => {
    const wp = particlesRef.current
    if (!wp) return
    // Die Partikel rechnen auf der flachen Karte und lägen auf dem Relief daneben
    if (!particles || relief || !meta || uvStep == null) {
      wp.setSampler(null)
      return
    }
    let cancelled = false
    loadGlobeField(modelId, meta.runId, particleVar, uvStep)
      .then((f) => !cancelled && wp.setSampler((lat, lon) => sampleWind(f, lat, lon), refSpeed))
      .catch(() => !cancelled && wp.setSampler(null))
    return () => {
      cancelled = true
    }
  }, [mapReady, particles, relief, meta, modelId, particleVar, uvStep, refSpeed])

  // Windfiedern aus denselben Windkomponenten — bei den Windgrößen
  const barbsRef = useRef<WindBarbs | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const wb = new WindBarbs(map)
    barbsRef.current = wb
    return () => {
      wb.destroy()
      barbsRef.current = null
    }
  }, [mapReady])
  const showBarbs = barbs && BARB_VARS.has(varId) && !relief
  useEffect(() => {
    const wb = barbsRef.current
    if (!wb) return
    if (!showBarbs || !meta || uvStep == null) {
      wb.set(null)
      return
    }
    let cancelled = false
    loadGlobeField(modelId, meta.runId, particleVar, uvStep)
      .then((f) => !cancelled && wb.set((lat, lon) => sampleWind(f, lat, lon)))
      .catch(() => !cancelled && wb.set(null))
    return () => {
      cancelled = true
    }
  }, [mapReady, showBarbs, meta, modelId, particleVar, uvStep])

  // Stationsebene (SYNOP)
  const synopRef = useRef<SynopLayer | null>(null)
  const [synopHover, setSynopHover] = useState<{ s: SynopStation; x: number; y: number } | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const layer = new SynopLayer(map)
    synopRef.current = layer
    const move = (e: maplibregl.MapMouseEvent) => {
      const s = layer.stationAt(e.point.x, e.point.y)
      setSynopHover(s ? { s, x: e.point.x, y: e.point.y } : null)
    }
    const leave = () => setSynopHover(null)
    map.on('mousemove', move)
    map.on('movestart', leave)
    map.getCanvas().addEventListener('mouseleave', leave)
    return () => {
      map.off('mousemove', move)
      map.off('movestart', leave)
      map.getCanvas().removeEventListener('mouseleave', leave)
      layer.destroy()
      synopRef.current = null
    }
  }, [mapReady])
  const synopStations = synopOn && !relief ? (synop.data?.stations ?? null) : null
  useEffect(() => {
    synopRef.current?.set(synopStations, synopParam)
    if (!synopStations) setSynopHover(null)
  }, [mapReady, synopStations, synopParam])

  // Aktuelles Feld für die Werteanzeige + Vorladen der nächsten Schritte
  useEffect(() => {
    if (!meta || step == null) return
    let cancelled = false
    setFieldError(null)
    const key = `${modelId}/${meta.runId}/${varId}/${step}`
    loadGlobeField(modelId, meta.runId, varId, step)
      .then((f) => !cancelled && setLoaded({ key, field: f }))
      .catch((e: unknown) => {
        if (cancelled) return
        setFieldError(e instanceof Error ? e.message : String(e))
      })
    // Vorladen: die nächsten Schritte vorwärts, einen rückwärts — und die
    // Felder der eingeschalteten Isolinien gleich mit, die laden sonst erst,
    // wenn ihre Kacheln gefragt werden
    const ahead = [1, 2, 3, -1].slice(0, PREFETCH_AHEAD + 1)
    const vars: GlobeVarId[] = [varId, ...shownContours.filter((c) => contours[c.id] && meta.variables[c.id]).map((c) => c.id)]
    const pv = particleSource(varId, meta).var
    if (particles && meta.variables[pv]) vars.push(pv)
    for (const v of vars) {
      const vsteps = meta.variables[v]?.steps ?? []
      const base = nearestStepIndex(vsteps, run, validMs(meta, step))
      for (const k of ahead) {
        const s = vsteps[base + k]
        if (s != null && !(v === varId && k === 0)) prefetchGlobeField(modelId, meta.runId, v, s)
      }
    }
    // Und die sichtbaren KACHELN der nächsten Schritte gleich mit — sonst
    // wartet jeder neue Schritt erst auf seine Rechnung. Fläche und
    // eingeschaltete Isolinien, je mit den Schritten ihrer eigenen Größe.
    const strip = (u: string) => u.replace('/{z}/{x}/{y}', '')
    const templates: string[] = []
    for (const k of TILE_PREFETCH_AHEAD) {
      const s = steps[idx + k]
      if (s != null) templates.push(strip(globeTileUrl(modelId, meta.runId, varId, s)))
      for (const c of shownContours) {
        if (!contours[c.id] || !meta.variables[c.id]) continue
        const cs = meta.variables[c.id]!.steps
        const t = cs[nearestStepIndex(cs, run, validMs(meta, step)) + k]
        if (t != null) templates.push(strip(globeIsoUrl(modelId, meta.runId, c.id, t)))
      }
    }
    tilePrefetchRef.current = () => prefetchVisibleTiles(templates)
    tilePrefetchRef.current()
    return () => {
      cancelled = true
    }
  }, [meta, modelId, varId, step, idx, steps, contours, shownContours, particles, run])

  // Abspielen: weiter, sobald das AKTUELLE Feld da ist — so überholt die
  // Schleife nie die Daten, und bei langsamem Netz wird sie langsamer statt leer.
  useEffect(() => {
    if (!playing || !meta || step == null || field == null) return
    const t = window.setTimeout(() => {
      const next = steps[(idx + 1) % steps.length]
      setTargetMs(validMs(meta, next))
    }, PLAY_MS)
    return () => window.clearTimeout(t)
  }, [playing, meta, field, idx, step, steps])

  const goTo = useCallback(
    (i: number) => {
      if (!meta || !steps.length) return
      const j = Math.max(0, Math.min(steps.length - 1, i))
      setTargetMs(validMs(meta, steps[j]))
    },
    [meta, steps],
  )

  // Sichtbare Rückmeldung der Pfeiltasten: der passende Pfeil unten in der
  // Karte leuchtet kurz grün — man sieht, dass die Tasten ankommen
  const [flash, setFlash] = useState<'left' | 'right' | null>(null)
  const flashTimer = useRef(0)
  const pulse = useCallback((dir: 'left' | 'right') => {
    setFlash(dir)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlash(null), 220)
  }, [])
  const stepBy = useCallback(
    (d: number) => {
      setPlaying(false)
      goTo(idx + d)
      pulse(d > 0 ? 'right' : 'left')
    },
    [goTo, idx, pulse],
  )

  // ←/→ ein Schritt, mit Shift vier
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const dir = e.key === 'ArrowRight' ? 1 : -1
      // Auf dem Zeitschieber selbst bewegt der Browser ihn nativ — dort nur
      // die Rückmeldung, sonst wäre es ein Tastendruck mit zwei Schritten
      const t = e.target as HTMLInputElement | null
      if (t?.tagName === 'INPUT' && t.type === 'range' && t.closest('.globe')) {
        pulse(dir > 0 ? 'right' : 'left')
        return
      }
      if (!globalKeyAllowed(e)) return
      e.preventDefault()
      stepBy(dir * (e.shiftKey ? 4 : 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stepBy, pulse])

  // Wert am Zeiger
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const move = (e: maplibregl.MapMouseEvent) => setReadout({ lat: e.lngLat.lat, lon: e.lngLat.lng })
    const leave = () => setReadout(null)
    map.on('mousemove', move)
    map.getCanvas().addEventListener('mouseleave', leave)
    return () => {
      map.off('mousemove', move)
      map.getCanvas().removeEventListener('mouseleave', leave)
    }
  }, [mapReady])

  // Örtliche Höchstwerte als Zahlen im Niederschlagsfeld — dieselben
  // Bedienelemente wie bei der Beschriftung sind tabu
  const maximaRef = useRef<ReturnType<typeof addFieldMaxima> | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const mx = addFieldMaxima(map, '.globe-arrows, .globe-legend, .globe-corner, .globe-readout, .maplibregl-ctrl-top-right')
    maximaRef.current = mx
    return () => {
      mx.destroy()
      maximaRef.current = null
    }
  }, [mapReady])
  const maximaOpts = MAXIMA_OPTIONS[varId]
  const interval = step != null ? intervalHours(vm, step) : undefined
  /** Modellwert an einer Station für das Popup („ECMWF IFS 15 UTC: 7,3 °C") */
  const synopModelLine = (st: SynopStation): string | undefined => {
    if (!field || shownMs == null) return undefined
    const v = sampleField(field, st.lat, st.lon)
    if (!Number.isFinite(v)) return undefined
    const unit = varId === 'precip' ? 'mm' : (vm?.unit ?? '')
    const line = `ECMWF IFS ${interval ? `${interval} h bis ` : ''}${utcHour(shownMs)}: ${formatReadout(v, variable.decimals)} ${unit}`.trim()
    // Niederschlag: die Station kann ihre Summe zu einem anderen Termin melden
    // (24 h bis 06 UTC in Europa, bis 00/12 UTC anderswo) — dann ist es kein
    // Vergleich desselben Zeitraums, und das muss dastehen
    const end = synopDef.rrHours ? st.rr?.[String(synopDef.rrHours)]?.[1] : undefined
    const mismatch = (end && Date.parse(end) !== shownMs) || (synopDef.rrHours != null && interval != null && synopDef.rrHours !== interval)
    return mismatch ? `${line} ⚠ anderer Zeitraum als die Messung` : line
  }
  const sigwxOn = variable.kind === 'sigwx'
  useEffect(() => {
    maximaRef.current?.set(
      // IMMER an, ohne Haken (auf Wunsch, 2026-11-03); Signifikantes Wetter mit Symbolen
      (maximaOpts || sigwxOn) && field ? field : null,
      sigwxOn
        ? SIGWX_MAXIMA
        : maximaOpts && {
            min: maximaOpts.min,
            decimals: maximaOpts.decimals,
            fillMin: maximaOpts.fillMin,
          },
    )
  }, [mapReady, maximaOpts, field, sigwxOn])

  const readValue =
    readout && field && !field.rgb
      ? variable.kind === 'category'
        ? sampleCategory(field, readout.lat, readout.lon)
        : sampleField(field, readout.lat, readout.lon)
      : NaN
  const readLayers = readout && field?.rgb ? sampleRgb3(field, readout.lat, readout.lon) : null
  const readLine = readout && field?.zline ? samplePhaseLine(field, readout.lat, readout.lon) : null
  // Geländehöhe unter dem Zeiger: MapLibre liefert sie MIT der Überhöhung
  const groundRaw = readout && field?.zline && relief ? mapRef.current?.queryTerrainElevation([readout.lon, readout.lat]) : null
  const readGround = groundRaw != null ? Math.max(0, groundRaw / RELIEF_EXAGGERATION) : null
  const lastValid = meta && steps.length ? validMs(meta, steps[steps.length - 1]) : NaN
  const freshness = meta ? globeFreshness(run, lastValid, Date.now(), model.staleHours) : 'ok'
  // Termin weicht deutlich von der Wahl ab — das Modell reicht nicht so weit
  const offTarget = meta && step != null && Math.abs(validMs(meta, step) - targetMs) > 3 * 3_600_000

  const legend = useMemo(() => {
    const stops = displayScale(variable, interval).stops
    return stops.map((s, i) => ({
      color: s.color,
      label: (
        variable.legendMultiple ? Math.abs(s.value % variable.legendMultiple) < 1e-9 : i % variable.legendEvery === 0
      )
        ? String(s.value)
        : '',
    }))
  }, [variable, interval])

  // --- Polkappe (render/polarCap.ts): Fläche und Linien nördlich von 82° als eigene Scheibe,
  // statt der gestreckten, einfarbigen Kachelzeile. Zwei Ebenen: die Fläche direkt über dem
  // Feld, die Linien über allem wie die Isolinien-Kacheln.
  const capFillRef = useRef<PolarCapLayer | null>(null)
  const isoMaxZoomRef = useRef(model.maxzoom + ISO_EXTRA_ZOOM)
  isoMaxZoomRef.current = model.maxzoom + ISO_EXTRA_ZOOM
  const capLineRef = useRef<PolarCapLayer | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const fill = new PolarCapLayer(CAP_FILL_LAYER, 'fill')
    // Kachelstufe der Isolinien, wie MapLibre sie für eine Rasterquelle wählt (gerundet),
    // in JEDEM Bild — daran hängen Abstandsverdopplung und Übergabegrenze
    const line = new PolarCapLayer(CAP_LINE_LAYER, 'lines', () =>
      Math.min(
        isoMaxZoomRef.current,
        Math.max(0, Math.round(map.getZoom() + Math.log2(512 / currentTileSize(map)))),
      ),
    )
    map.addLayer(fill, map.getLayer(GLOBE_TOPO_LAYER) ? GLOBE_TOPO_LAYER : OVERLAY_INSERT_BEFORE)
    map.addLayer(line)
    capFillRef.current = fill
    capLineRef.current = line
    return () => {
      capFillRef.current = capLineRef.current = null
      if (mapRef.current !== map) return
      if (map.getLayer(CAP_FILL_LAYER)) map.removeLayer(CAP_FILL_LAYER)
      if (map.getLayer(CAP_LINE_LAYER)) map.removeLayer(CAP_LINE_LAYER)
    }
  }, [mapReady])

  // Auflösung der FLÄCHEN-Textur folgt dem Kappendurchmesser auf dem Schirm — nachgerechnet
  // nach einer Bewegung und nur, wenn sich die Stufe ändert. Die Linien brauchen das nicht,
  // sie zeichnet der Shader je Bildschirmpixel.
  const [capSize, setCapSize] = useState<number | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const update = () => {
      if (map.getProjection()?.type !== 'globe') return setCapSize(null)
      const a = map.project([0, CAP_LAT])
      const b = map.project([180, CAP_LAT])
      const diam = Math.hypot(a.x - b.x, a.y - b.y) * map.getPixelRatio()
      setCapSize(Math.min(1024, Math.max(128, 2 ** Math.ceil(Math.log2(Math.max(1, diam))))))
    }
    update()
    map.on('moveend', update)
    return () => {
      map.off('moveend', update)
    }
  }, [mapReady, view])

  const capOn = capSize != null && (meta?.grid.global ?? false) && !relief
  useEffect(() => {
    const fillLayer = capFillRef.current
    if (!fillLayer) return
    // Fläche: nur einfache Wertefelder — Wolkenschichten und Regen/Schnee färben eigen,
    // dort bleibt es beim Ringmittel der Kacheln
    if (capOn && capSize && field && !variable.kind && field.grid.global)
      fillLayer.setImage(capFillRaster(field, displayScale(variable, interval), capSize), capSize)
    else fillLayer.setImage(null, 1)
  }, [capOn, capSize, field, variable, interval])

  useEffect(() => {
    const lineLayer = capLineRef.current
    if (!lineLayer) return
    // Linien: je eingeschalteter Linienart das Feld zur selben Gültigkeitszeit
    const on = capOn && meta && step != null ? shownContours.filter((c) => contours[c.id] && meta.variables[c.id]?.steps.length) : []
    if (!on.length || !meta || step == null) {
      lineLayer.setContours([])
      return
    }
    let cancelled = false
    Promise.all(
      on.map((c) => {
        const cs = meta.variables[c.id]!.steps
        return loadGlobeField(modelId, meta.runId, c.id, cs[nearestStepIndex(cs, run, validMs(meta, step))]).then((f) => ({ c, f }))
      }),
    )
      .then((list) => {
        if (cancelled) return
        lineLayer.setContours(
          list.map(({ c, f }) => ({
            values: capValueRaster(f, smoothField(f, c.smooth[modelId] ?? 0), CAP_VALUE_SIZE),
            size: CAP_VALUE_SIZE,
            interval: c.interval,
            shift: f.step / 2,
            min: c.min,
            style: CONTOUR_STYLES[c.id],
          })),
        )
      })
      .catch(() => !cancelled && lineLayer.setContours([]))
    return () => {
      cancelled = true
    }
  }, [capOn, meta, step, run, modelId, contours, shownContours])


  // Nur die letzte Stunde von mehreren: Spitzen dazwischen sind nicht in den Daten
  const gapHours = step != null ? sampledGapHours(vm, step) : undefined

  const intervalText =
    interval == null
      ? null
      : varId === 'gust'
        ? `Spitzenböe (3-s-Wert), höchste der ${interval === 1 ? 'letzten Stunde' : `letzten ${interval} h`} vor dem Termin`
        : isPrecipAccum(varId)
          ? `Summe der letzten ${interval} h bis zum Termin`
          : `Mittel der ${interval === 1 ? 'letzten Stunde' : `letzten ${interval} h`} vor dem Termin`

  return (
    <div className="radar globe">
      <div className="radar-bar">
        <span className="radar-title">Modellkarten</span>
        {modeSwitch}
        <span className="globe-seg" role="group" aria-label="Ansicht">
          {GLOBE_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className={v.id === viewId ? 'is-active' : ''}
              aria-pressed={v.id === viewId}
              onClick={() => {
                setViewId(v.id)
                // Über Thailand IMMER mit IFS 0,1° Asien beginnen (auf Wunsch) —
                // die feinste Wahl dort; ICON und IFS Europa blieben ohnehin leer.
                // IFS 0,25° lässt sich danach von Hand wählen. Umgekehrt deckt
                // der Asien-Ausschnitt Europa nicht ab.
                if (v.id === 'thailand') setModelId('ecmwf-hres-asia')
                // „Alpen 3D": ICON-D2 (θe, T2m, Regen/Schnee) oder C-LAEF (T2m, Regen/Schnee)
                if (v.id === 'alps3d') {
                  setModelId(WIND3D_MODEL)
                  setVarId(THETAE_VARIABLE.id)
                } else if (relief) {
                  setVarId(DEFAULT_GLOBE_VARIABLE)
                  if (model.reliefOnly) setModelId(WIND3D_MODEL)
                }
                if ((v.id === 'europe' || v.id === 'alps') && modelId === 'ecmwf-hres-asia') setModelId('ecmwf-hres')
              }}
            >
              {v.label}
            </button>
          ))}
        </span>
        <select
          value={modelId}
          onChange={(e) => {
            const id = e.target.value as GlobeModelId
            setModelId(id)
            // C-LAEF führt in „Alpen 3D" kein θe (es fehlt der Bodendruck): dort auf T2m
            if (relief && id !== WIND3D_MODEL && varId === THETAE_VARIABLE.id) setVarId('t2m')
            // Fokus abgeben: sonst blättern die Pfeiltasten danach in der Liste statt in der Zeit
            e.currentTarget.blur()
          }}
          title={model.title}
        >
          {GLOBE_MODELS.filter((m) => (relief ? RELIEF_MODELS.includes(m.id) : !m.reliefOnly)).map((m) => (
            <option key={m.id} value={m.id} title={m.title}>
              {m.label} · {m.resolution}
            </option>
          ))}
        </select>
        <select
          value={varId}
          onChange={(e) => {
            setVarId(e.target.value as GlobeVarId)
            e.currentTarget.blur()
          }}
          title={variable.title}
        >
          {relief ? (
            RELIEF_VARIABLES.map((v) => (
              <option key={v.id} value={v.id} disabled={!meta?.variables[v.id]} title={v.title}>
                {v.label}
              </option>
            ))
          ) : (
            GLOBE_GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {GLOBE_VARIABLES.filter((v) => v.group === g).map((v) => (
                  <option key={v.id} value={v.id} disabled={!meta?.variables[v.id]} title={v.title}>
                    {variableLabel(v, v.id === varId ? interval : undefined)}
                  </option>
                ))}
              </optgroup>
            ))
          )}
        </select>
        <button
          type="button"
          className="radar-play"
          onClick={() => setPlaying((p) => !p)}
          disabled={!steps.length}
          title={playing ? 'Anhalten' : 'Abspielen'}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <TimeSlider
          times={stepTimes}
          index={idx}
          onIndex={(i) => {
            setPlaying(false)
            goTo(i)
          }}
        />
        <span
          className="radar-step globe-step"
          title={offTarget ? `${model.label} reicht nicht bis zum gewählten Termin — gezeigt ist der nächstgelegene.` : undefined}
        >
          {meta && step != null ? (
            <>
              {validLabel(validMs(meta, step))} <em>+{step} h</em>
              {offTarget && <span className="globe-warn"> ⚠</span>}
            </>
          ) : (
            '—'
          )}
        </span>
        {meta && (
          <span
            className="radar-sub"
            title={`Init-Zeit des Laufs — anders als in den Open-Meteo-Bereichen GEMELDET, nicht geschätzt (sie steht im Dateinamen beim Anbieter). Warnung ab ${model.staleHours} h Laufalter.`}
          >
            Lauf {runLabel(run)}
            {freshness === 'old' && <span className="globe-warn"> ⚠ alter Lauf</span>}
            {freshness === 'spent' && <span className="globe-warn"> ⚠ Stand verbraucht</span>}
          </span>
        )}
      </div>


      <div
        className={`radar-body${view.id === 'globe' ? ' globe-space' : ''}${newsOpen && news?.articles?.articles.length ? ' has-ticker' : ''}`}
        style={{ '--star-tile': `${STAR_TILE}px` } as CSSProperties}
      >
        {view.id === 'globe' && (
          <>
            <div className="globe-stars" ref={starsRef} style={{ backgroundImage: `url(${stars})` }} />
            <div className="globe-vignette" />
          </>
        )}
        <div className="radar-container" ref={containerRef} />
        {synopHover && (
          <SynopPopup
            model={synopMatched && field && shownMs != null ? synopModelLine(synopHover.s) : undefined}
            s={synopHover.s}
            x={synopHover.x}
            y={synopHover.y}
            width={containerRef.current?.clientWidth ?? 0}
            height={containerRef.current?.clientHeight ?? 0}
          />
        )}
        {newsOpen && news && <NewsTicker doc={news} onShowEvent={selectNews} />}
        {newsOpen && (
          <WeatherNewsPanel
            doc={news}
            error={newsError}
            selectedId={newsSel}
            onSelect={selectNews}
            onClose={() => setNewsOpen(false)}
          />
        )}
        {(metaError || fieldError) && (
          <div className="globe-msg">
            {metaError
              ? import.meta.env.DEV
                ? `Keine Daten für ${model.label} (${metaError}). Lokal erzeugen mit „npm run ingest:${modelId === 'ecmwf-ifs' ? 'ecmwf' : modelId.startsWith('ecmwf-hres') ? 'ecmwf-hres' : modelId}" (braucht Python mit scripts/requirements-nwp.txt).`
                : `Die Daten für ${model.label} sind gerade nicht verfügbar.`
              : `Feld nicht ladbar: ${fieldError}`}
          </div>
        )}
        <div className="globe-arrows">
          <button
            type="button"
            className={flash === 'left' ? 'is-on' : ''}
            onClick={() => stepBy(-1)}
            disabled={!steps.length || idx <= 0}
            aria-label="Einen Zeitschritt zurück (Pfeiltaste links)"
            title="Einen Zeitschritt zurück — Pfeiltaste ←, mit Umschalt vier"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 8 12l7 7" /></svg>
          </button>
          <button
            type="button"
            className={flash === 'right' ? 'is-on' : ''}
            onClick={() => stepBy(1)}
            disabled={!steps.length || idx >= steps.length - 1}
            aria-label="Einen Zeitschritt vor (Pfeiltaste rechts)"
            title="Einen Zeitschritt vor — Pfeiltaste →, mit Umschalt vier"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>
        {showRose && (
          <div className="globe-compass">
            <button
              type="button"
              className="globe-rose"
              title="Karte nach Norden ausrichten"
              aria-label="Karte nach Norden ausrichten"
              onClick={() => mapRef.current?.easeTo({ bearing: 0, duration: 500 })}
            >
              <svg ref={roseRef} viewBox="-50 -50 100 100" aria-hidden="true">
                <circle r="47" className="globe-rose-ring" />
                <path d="M0 -30 L7 0 L0 30 L-7 0 Z M-30 0 L0 -7 L30 0 L0 7 Z" className="globe-rose-star" />
                <path d="M0 -32 L8 0 L-8 0 Z" className="globe-rose-north" />
                <text y="-35" className="globe-rose-n">N</text>
                <text x="35" className="globe-rose-l">O</text>
                <text y="35" className="globe-rose-l">S</text>
                <text x="-35" className="globe-rose-l">W</text>
              </svg>
            </button>
            <p>Kippen und drehen: rechte Maustaste halten und ziehen (Mac: ctrl + ziehen)</p>
          </div>
        )}
        {reliefLoading && (
          <div className="globe-relief-loading" role="status">
            <div className="globe-relief-spinner">
              <span>{reliefLoading.total ? Math.round((reliefLoading.done / reliefLoading.total) * 100) : 0}&nbsp;%</span>
            </div>
            <strong>Alpen 3D wird vorbereitet</strong>
            <p>
              {reliefLoading.total > 0 && reliefLoading.done >= reliefLoading.total
                ? 'Gelände wird aufgebaut …'
                : `Hochaufgelöste Topografie: ${reliefLoading.done.toLocaleString('de-DE')} von ${reliefLoading.total.toLocaleString('de-DE')} Kacheln`}
            </p>
            <div className="globe-relief-bar">
              <i style={{ width: `${reliefLoading.total ? (reliefLoading.done / reliefLoading.total) * 100 : 0}%` }} />
            </div>
          </div>
        )}
        {/* Oben links: die Ebenen zum Anhaken (groß — sie werden ständig
            umgeschaltet), darunter der Wert am Zeiger */}
        <div className="globe-corner">
          {phone && (
            <button
              type="button"
              className={`globe-layers-toggle${layersOpen ? ' is-active' : ''}`}
              aria-expanded={layersOpen}
              onClick={() => setLayersOpen((o) => !o)}
            >
              Ebenen {layersOpen ? '▴' : '▾'}
            </button>
          )}
          {layersShown && (
          <div className="globe-layers" role="group" aria-label="Ebenen über der Karte">
            {shownContours.map((c) => (
              <label key={c.id} className="globe-layer" title={c.title}>
                <input
                  type="checkbox"
                  checked={contours[c.id]}
                  disabled={!meta?.variables[c.id]}
                  onChange={(e) => setContours((prev) => ({ ...prev, [c.id]: e.target.checked }))}
                />{' '}
                {c.label}
              </label>
            ))}
            <label
              className="globe-layer"
              title={
                relief
                  ? wind3dAvailable
                    ? '3D-Wind von ICON-D2 bis 1 km über Grund als Partikel über dem Relief: u, v und der echte Vertikalwind w. Richtung und Steigung sind maßstäblich (samt Überhöhung des Geländes), das Tempo auf dem Schirm ist gerafft.'
                    : 'Für diesen Lauf liegt noch kein Windvolumen vor.'
                  : meta && !uvMeta
                  ? 'Dieser Lauf enthält noch keine Windkomponenten — ab dem nächsten Ingest verfügbar.'
                  : uvLevel(particleVar)
                    ? `Strömung auf ${uvLevel(particleVar)} hPa als bewegte Spuren, nicht der Bodenwind. Richtung und Tempo-VERHÄLTNIS sind maßstäblich, das Tempo auf dem Schirm nicht (in der Höhe gegenüber dem Boden gebremst).`
                    : 'Strömung des 10-m-Winds als bewegte Spuren über jeder Größe. Richtung und Tempo-VERHÄLTNIS sind maßstäblich, das Tempo auf dem Schirm ist nicht maßstäblich (auf der ganzen Kugel ruhiger) — den Betrag zeigt die Größe „Wind 10 m".'
              }
            >
              <input
                type="checkbox"
                checked={relief ? wind3dOn && wind3dAvailable : particles}
                disabled={relief ? !wind3dAvailable : !uvMeta}
                onChange={(e) => {
                  if (relief) {
                    setWind3dOn(e.target.checked)
                    return
                  }
                  setParticles(e.target.checked)
                  // Fiedern oder Strömung: beides zusammen ist nicht lesbar
                  if (e.target.checked) setBarbs(false)
                }}
              />{' '}
              {relief ? 'Wind bis 1 km über Grund' : uvLevel(particleVar) ? `Windpartikel ${uvLevel(particleVar)} hPa` : 'Windpartikel'}
            </label>
            {wind3dActive && (
              <div className="globe-wind3d" title="Die Partikel laufen durch das Windfeld von ICON-D2 (2,2 km) und steigen und sinken mit dem Vertikalwind des Modells. Das Tempo ist gerafft. Gezeigt wird der Wind bis 1 km über Grund.">
                <span className="globe-wind3d-key" title="Farbe der Spuren: Windgeschwindigkeit">
                  {[10, 20, 30, 45, 65, 90, 120].map((kmh) => (
                    <span key={kmh}>
                      <i style={{ background: `rgb(${speedColor(kmh).map((c) => Math.round(c * 255)).join(',')})` }} />
                      {kmh}
                    </span>
                  ))}
                  <span className="globe-wind3d-unit">km/h</span>
                </span>
              </div>
            )}
            {BARB_VARS.has(varId) && (
              <label
                className="globe-layer"
                title={`Windfiedern ${uvLevel(particleVar) ? `${uvLevel(particleVar)} hPa` : '10 m (bei den Böen der mittlere Wind)'}: Richtung und Stärke je Rasterpunkt (Wimpel 50 kt, ganze Fieder 10 kt, halbe 5 kt). Im Wechsel mit den Windpartikeln.`}
              >
                <input
                  type="checkbox"
                  checked={barbs && !relief}
                  disabled={!uvMeta || relief}
                  onChange={(e) => {
                    setBarbs(e.target.checked)
                    if (e.target.checked) setParticles(false)
                  }}
                />{' '}
                Windfiedern
              </label>
            )}
            <label
              className="globe-layer"
              title="Gemessene Werte der Wetterstationen weltweit (SYNOP, über das GTS beim Deutschen Wetterdienst; wo keine SYNOP-Station steht — USA, Kanada und andere Lücken — die METAR der Flugplätze): je Station die neueste Meldung der letzten sechs Stunden, ältere als 2½ h blasser. Unabhängig von der Zeit des Modellfelds. Zeiger auf eine Station zeigt die ganze Meldung."
            >
              <input
                type="checkbox"
                checked={synopOn && !relief}
                disabled={relief}
                onChange={(e) => {
                  setSynopOn(e.target.checked)
                  if (e.target.checked) setSynopSync(true)
                }}
              />{' '}
              Stationen
            </label>
            {synopOn && !relief && (
              <div className="globe-synop">
                <select
                  value={synopParam}
                  onChange={(e) => {
                    setSynopParam(e.target.value as SynopParamId)
                    setSynopSync(true)
                  }}
                  aria-label="Messgröße der Stationen"
                >
                  {SYNOP_PARAMS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <span>
                  {synop.isLoading
                    ? 'Meldungen werden geladen …'
                    : synop.data
                      ? `${synop.data.stations.length.toLocaleString('de-DE')} Stationen · Stand ${synop.data.generated.slice(11, 16)} UTC`
                      : synop.isError
                        ? 'Meldungen nicht ladbar'
                        : 'keine Meldungen vorhanden'}
                </span>
                {synopMatched && shownMs != null && (
                  <span title="Darunter liegt das passende Feld von ECMWF IFS 0,25° — beim Einschalten und beim Wechsel der Größe auf den Termin der Meldungen gestellt.">
                    Darunter: ECMWF IFS, {variableLabel(variable, interval)} · {utcHour(shownMs)}
                    {synopTermMs != null && synopTermMs !== shownMs && (
                      <span className="globe-warn"> ⚠ Messung {utcHour(synopTermMs)}</span>
                    )}
                    {synopDef.rrHours === 1 && <span className="globe-warn"> ⚠ Modell nur in 3-h-Mengen</span>}
                  </span>
                )}
              </div>
            )}
            <label
              className="globe-layer"
              title="Gelände als Schummerung über dem Feld, zur Orientierung: das reale Relief, nicht die geglättete Topografie des Modells. Quelle: Terrain Tiles (AWS Open Data)."
            >
              <input type="checkbox" checked={topo} onChange={(e) => setTopo(e.target.checked)} /> Topografie
            </label>
          </div>
          )}
          {/* Wetternews unter den Ebenen, in der Karte statt in der Kopfleiste (Wunsch) */}
          {layersShown && (
          <button
            type="button"
            className={`news-toggle${newsOpen ? ' is-active' : ''}`}
            aria-pressed={newsOpen}
            onClick={() => setNewsOpen((o) => !o)}
            title="Aktuelle Extremereignisse weltweit: Vorhersage-Extreme aus dem ECMWF-Lauf und Meldungen des Katastrophenwarnsystems GDACS"
          >
            <span className="news-toggle-dot" aria-hidden="true" />
            Wetternews{newsEvents ? <span className="news-toggle-n">{newsEvents.length}</span> : null}
          </button>
          )}
        </div>
          <div className="globe-readout globe-readout-top" aria-live="polite">
            {readout ? (
              <>
                <span className="globe-readout-pos">
                  {Math.abs(readout.lat).toFixed(2)}° {readout.lat >= 0 ? 'N' : 'S'} ·{' '}
                  {Math.abs(((readout.lon + 540) % 360) - 180).toFixed(2)}° {((readout.lon + 540) % 360) - 180 >= 0 ? 'O' : 'W'}
                </span>
                <strong>
                  {variable.kind === 'sigwx' && field
                    ? <SigwxReadout entries={sampleSigwx(field, readout.lat, readout.lon)} />
                    : variable.kind === 'rgb3'
                    ? readLayers
                      ? `hoch ${toOcta(readLayers.high)}/8 · mittel ${toOcta(readLayers.mid)}/8 · tief ${toOcta(readLayers.low)}/8`
                      : field ? `außerhalb ${model.label}` : '—'
                    : Number.isFinite(readValue) && variable.kind === 'category'
                    ? (PTYPE_CLASSES[readValue]?.label ?? '—')
                    : Number.isFinite(readValue) && variable.kind === 'phase'
                    ? phaseReadout(formatReadout(readValue, variable.decimals), readValue >= 1 ? readLine : null, readGround)
                    : Number.isFinite(readValue)
                    ? varId === 'precip'
                      ? precipReadout(readValue, interval, (v) => formatReadout(v, variable.decimals))
                      : `${formatReadout(readValue, variable.decimals)} ${vm?.unit ?? ''}`
                    : field && !field.grid.global
                      ? `außerhalb ${model.label}`
                      : '—'}
                </strong>
              </>
            ) : (
              <span className="globe-readout-pos">Zeiger auf die Karte: Wert ablesen</span>
            )}
          </div>
        <div className="radar-legend globe-legend" title={variable.title}>
          <span className="radar-legend-cap">
            {model.label} · {variableLabel(variable, interval)}
            {/* beim Niederschlag nur mm: das Intervall steht schon im Namen */}
            {` · ${varId === 'precip' ? (interval ? 'mm' : 'mm/h') : variable.kind === 'rgb3' ? 'Achtel' : (vm?.unit ?? '')}`}
            {varId !== 'precip' && intervalText && ` · ${intervalText}`}
            {maximaOpts && (
              <>
                {' · '}
                <b className="globe-legend-max">Zahlen = örtliche Höchstwerte in mm</b>
              </>
            )}
          </span>
          {gapHours != null && interval != null && (
            <span
              className="globe-warn globe-gap"
              title="Der Anbieter gibt diese Größe hier nur zu jedem Zeitschritt für die letzte Stunde heraus — was in den Stunden davor geschah, steht in keinem Bild. Lückenlos ist ICON-D2 (stündlich); IFS ab +93 h und ICON-EU bis +78 h decken das Intervall vollständig ab."
            >
              ⚠ Stichprobe: nur {interval === 1 ? 'die letzte Stunde' : `die letzten ${interval} h`} von {gapHours} h — Böen dazwischen fehlen
            </span>
          )}
          {variable.kind === 'rgb3' ? (
            <div className="globe-legend-octas">
              {([
                ['high', 'hoch'],
                ['mid', 'mittel'],
                ['low', 'tief'],
              ] as const).map(([k, t]) => (
                <div key={k} className="globe-legend-octa-row">
                  <span className="globe-legend-octa-name">{t}</span>
                  {CLOUD_LAYER_RAMPS[k].map((c, i) => (
                    // Mit der echten Deckkraft: die Legende zeigt so, dass 1/8 und 2/8 kaum zu sehen sind
                    <i
                      key={i}
                      style={{ background: `rgba(${c.join(',')},${(CLOUD_OCTA_ALPHA[i] * CLOUD_LAYER_ALPHA[k]).toFixed(2)})` }}
                      title={`${i + 1}/8`}
                    />
                  ))}
                </div>
              ))}
              <div className="globe-legend-octa-row globe-legend-octa-scale">
                <span className="globe-legend-octa-name">Achtel</span>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <em key={n}>{n}</em>
                ))}
              </div>
            </div>
          ) : variable.kind === 'sigwx' ? (
            <>
              <span className="sigwx-day">{meta && step != null ? sigwxDayLabel(meta, step) : ''}</span>
              <SigwxLegend />
            </>
          ) : variable.kind === 'category' ? (
            <div className="gmp-legend-cats">
              {PTYPE_LEGEND.map((k) => (
                <span key={k} className="gmp-legend-cat">
                  <i style={{ background: PTYPE_CLASSES[k].color }} />
                  {PTYPE_CLASSES[k].label}
                </span>
              ))}
              <span className="gmp-legend-cat">blasser = zeitweise</span>
            </div>
          ) : variable.kind === 'phase' ? (
            <div className="globe-legend-octas globe-legend-phase">
              {([
                ['Regen', PHASE_RAIN_SCALE],
                ['Schnee', PHASE_SNOW_SCALE],
              ] as const).map(([name, sc]) => (
                <div key={name} className="globe-legend-octa-row">
                  <span className="globe-legend-octa-name">{name}</span>
                  {sc.stops.map((st) => (
                    <i key={st.value} style={{ background: st.color }} title={`ab ${st.value} mm`} />
                  ))}
                </div>
              ))}
              <div className="globe-legend-octa-row globe-legend-octa-scale">
                <span className="globe-legend-octa-name">mm</span>
                {PHASE_RAIN_SCALE.stops.map((st) => (
                  <em key={st.value}>{st.value}</em>
                ))}
              </div>
            </div>
          ) : (
            <div className="globe-legend-bar">
              {legend.map((s, i) => (
                <span key={i} className="globe-legend-step">
                  <i style={{ background: s.color }} />
                  <em>{s.label}</em>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <span className="attribution radar-attribution">
        {newsOpen && (
          <>
            Wetternews:{' '}
            <a href="https://www.gdacs.org/" target="_blank" rel="noreferrer">
              GDACS
            </a>{' '}
            (UN/Europäische Kommission), Schlagzeilen der verlinkten Redaktionen, Orte{' '}
            <a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">
              Natural Earth
            </a>
            .{' '}
          </>
        )}
        Datenquelle:{' '}
        {model.provider === 'ECMWF' ? (
          <>
            <a href="https://www.ecmwf.int/en/forecasts/datasets/open-data" target="_blank" rel="noreferrer">
              ECMWF Open Data
            </a>{' '}
            (IFS {modelId.startsWith('ecmwf-hres') ? '0,1°' : '0,25°'},{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
              CC BY 4.0
            </a>
            )
          </>
        ) : model.provider === 'GeoSphere' ? (
          <>
            <a href="https://data.hub.geosphere.at/dataset/nwp-v2-1h-1km" target="_blank" rel="noreferrer">
              GeoSphere Austria
            </a>{' '}
            (C-LAEF 1 km,{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
              CC BY 4.0
            </a>
            )
          </>
        ) : model.provider === 'MeteoSwiss' ? (
          <>
            Modell{' '}
            <a href="https://huggingface.co/MeteoSwiss/Varda-single-1.0" target="_blank" rel="noreferrer">
              MeteoSwiss Varda-single-1.0
            </a>{' '}
            (
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
              CC BY 4.0
            </a>
            ), Startwerte{' '}
            <a href="https://opendatadocs.meteoswiss.ch/" target="_blank" rel="noreferrer">
              MeteoSwiss Open Data
            </a>{' '}
            (KENDA-CH1) und{' '}
            <a href="https://www.ecmwf.int/en/forecasts/datasets/open-data" target="_blank" rel="noreferrer">
              ECMWF Open Data
            </a>
            , gerechnet auf eigener Hardware — keine offizielle MeteoSwiss-Vorhersage
          </>
        ) : (
          <>
            <a href="https://www.dwd.de/DE/leistungen/opendata/opendata.html" target="_blank" rel="noreferrer">
              Deutscher Wetterdienst
            </a>{' '}
            ({model.label}, Nutzung nach{' '}
            <a
              href="https://www.dwd.de/DE/service/rechtliche_hinweise/rechtliche_hinweise_node.html"
              target="_blank"
              rel="noreferrer"
            >
              GeoNutzV
            </a>
            )
          </>
        )}
        {model.provider !== 'MeteoSwiss' && ', beim Bauen der Seite übernommen'} · Küsten, Grenzen und Namen: Natural Earth.
        {topo && (
          <>
            {' '}
            Relief:{' '}
            <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noreferrer">
              Terrain Tiles
            </a>{' '}
            (AWS Open Data;{' '}
            <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">
              SRTM, GMTED2010, ETOPO1 u. a.
            </a>
            ).
          </>
        )}
        {synopStations && (
          <>
            {' '}
            Stationen: SYNOP-Meldungen der Wetterdienste über das GTS, bezogen von{' '}
            <a href="https://opendata.dwd.de/weather/weather_reports/synoptic/international/" target="_blank" rel="noreferrer">
              DWD Open Data
            </a>{' '}
            (Deutscher Wetterdienst); wo keine SYNOP-Station steht (USA, Kanada u. a.), METAR vom{' '}
            <a href="https://aviationweather.gov/data/api/" target="_blank" rel="noreferrer">
              NOAA Aviation Weather Center
            </a>
            .
          </>
        )}{' '}
        Rohe Modellausgabe, kein Warndienst. Zeiten in UTC.
      </span>
    </div>
  )
}

/** „15 UTC", mit Tag, wenn nicht heute */
function utcHour(ms: number): string {
  const d = new Date(ms)
  const hh = `${String(d.getUTCHours()).padStart(2, '0')}${d.getUTCMinutes() ? `:${String(d.getUTCMinutes()).padStart(2, '0')}` : ''} UTC`
  return d.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10) ? hh : `${d.getUTCDate()}.${d.getUTCMonth() + 1}. ${hh}`
}
