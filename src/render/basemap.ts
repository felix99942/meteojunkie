// Gemeinsamer Kartenhintergrund für alle MapLibre-Karten der Seite
// (Feld-Karte der Punktprognosen, Radar).
//
// Basemap ist komplett LOKAL — bewusst kein externer Tile-Dienst: kein
// API-Key, kein fremdes Rate-Limit, und MapLibres `load`-Event hängt nicht an
// Requests, die uns nicht gehören. Unter einem eingefärbten Feld oder einem
// Radarbild wäre eine volle Basemap ohnehin visuelles Rauschen.
//
// Herausgezogen aus `components/MapPanel.tsx`, damit Radar und Feld-Karte
// NICHT zwei Fassungen derselben Linienfarben pflegen — der Style ist eine
// gestalterische Entscheidung (Casing-Paare, Strichart als Hierarchie), keine
// Panel-Eigenschaft.

import type { FeatureCollection } from 'geojson'
import type maplibregl from 'maplibre-gl'
import type { StyleSpecification } from 'maplibre-gl'
import europeBasemapUrl from '../mapdata/europe.basemap.json?url'
import austriaBasemapUrl from '../mapdata/austria.basemap.json?url'
import dachBasemapUrl from '../mapdata/dach.basemap.json?url'
import worldBasemapUrl from '../mapdata/world.basemap.json?url'

export const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] }

// Lokaler Style: nur Hintergrund + GeoJSON-Linien, keine externen Ressourcen.
//
// Grenzen als CASING-Paare (breite dunkle Linie unten, schmaler heller Kern
// darüber): eine einzelne Linienfarbe funktioniert gegen eine divergierende
// Farbskala nie überall — mit dunkler UND heller Kante bleibt jede Grenze
// über hellen wie dunklen Feldbereichen lesbar (gleiches Prinzip wie der
// Label-Halo). Hierarchie über STRICHART, nicht über Helligkeit:
// Staatsgrenzen/Küsten durchgezogen, Bundeslandgrenzen gestrichelt.
//
// Achtung: line-dasharray skaliert mit line-width — Casing und Kern brauchen
// unterschiedliche dasharray-Werte, damit die Strichelung physisch deckungs-
// gleich bleibt (Ziel ~3 px Strich / 2 px Lücke).
//
// Reihenfolge bottom→top: Hintergrund → Feld (vor 'graticule' eingefügt) →
// Gradnetz → Bundeslandgrenzen → Küsten → Staatsgrenzen; Städte/Labels sind
// DOM-Marker und liegen immer zuoberst.
const CASING_COLOR = '#0c0d0f'
const CORE_COLOR = '#b4b9c2'

export const BASE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    coast: { type: 'geojson', data: EMPTY_FC },
    borders: { type: 'geojson', data: EMPTY_FC },
    admin1: { type: 'geojson', data: EMPTY_FC },
    graticule: { type: 'geojson', data: EMPTY_FC },
    land: { type: 'geojson', data: EMPTY_FC },
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#131418' } },
    // Landfläche: nur der Globus füllt sie (Welt-Bündel), die übrigen Karten
    // lassen die Quelle leer. Liegt UNTER dem Feld — sichtbar ist sie nur, wo
    // das Feld durchsichtig ist (kein Niederschlag, klarer Himmel, außerhalb
    // der Regionalmodelle). Bewusst knapp über dem Meer: Land und Wasser
    // sollen unterscheidbar sein, ohne mit den Farbskalen zu konkurrieren.
    { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#22252b', 'fill-antialias': false } },
    {
      id: 'graticule',
      type: 'line',
      source: 'graticule',
      paint: { 'line-color': '#585c66', 'line-width': 0.6, 'line-opacity': 0.35 },
    },
    // Bundeslandgrenzen: gestrichelt, Casing ~2 px / Kern ~0.8 px
    {
      id: 'admin1-casing',
      type: 'line',
      source: 'admin1',
      paint: {
        'line-color': CASING_COLOR,
        'line-width': 2,
        'line-opacity': 0.85,
        'line-dasharray': [1.5, 1], // ×2 px = 3 px Strich / 2 px Lücke
      },
    },
    {
      id: 'admin1',
      type: 'line',
      source: 'admin1',
      paint: {
        'line-color': CORE_COLOR,
        'line-width': 0.8,
        'line-opacity': 0.9,
        'line-dasharray': [3.75, 2.5], // ×0.8 px = 3 px Strich / 2 px Lücke
      },
    },
    // Küsten und Staatsgrenzen: durchgezogen, Casing ~3 px / Kern ~1.5 px
    {
      id: 'coast-casing',
      type: 'line',
      source: 'coast',
      paint: { 'line-color': CASING_COLOR, 'line-width': 3, 'line-opacity': 0.85 },
    },
    {
      id: 'coast',
      type: 'line',
      source: 'coast',
      paint: { 'line-color': CORE_COLOR, 'line-width': 1.5 },
    },
    {
      id: 'borders-casing',
      type: 'line',
      source: 'borders',
      paint: { 'line-color': CASING_COLOR, 'line-width': 3, 'line-opacity': 0.85 },
    },
    {
      id: 'borders',
      type: 'line',
      source: 'borders',
      paint: { 'line-color': CORE_COLOR, 'line-width': 1.5 },
    },
  ],
}

/** Ein Overlay (Feld, Radarbild) liegt unter Gradnetz und allen Grenz-Layern. */
export const OVERLAY_INSERT_BEFORE = 'graticule'

// --- Basemap-Daten (gebündelt, lazy geladen und gecacht) -------------------

export interface BasemapData {
  /** Fehlt im 'dach'-Bündel, das nur admin1 nachliefert. */
  coast?: FeatureCollection
  borders?: FeatureCollection
  /** Bundesland-/Regionsgrenzen — nur in der Österreich- und der Radar-Fläche. */
  admin1?: FeatureCollection
  /** Landflächen (Polygone) — nur im Welt-Bündel. */
  land?: FeatureCollection
}

const BASEMAP_URLS: Record<string, string> = {
  europe: europeBasemapUrl,
  austria: austriaBasemapUrl,
  // Nur admin1 (Bundesländer/Kantone von D, A, CH) über der Radarfläche.
  // Küsten und Staatsgrenzen holt die Radarkarte aus dem Europa-Bündel — die
  // beiden Bündel ergänzen sich, deshalb trägt dieses die anderen Ebenen
  // nicht doppelt. `BasemapData.coast`/`borders` sind dafür optional.
  dach: dachBasemapUrl,
  // Ganze Erde für den Globus (1:50m, auf 0,01° gerundet, ~350 KB gzip) —
  // als eigenes Bündel, damit die übrigen Karten es nicht mitladen.
  world: worldBasemapUrl,
}

const basemapCache = new Map<string, Promise<BasemapData>>()

export function loadBasemap(domainId: string): Promise<BasemapData> {
  let cached = basemapCache.get(domainId)
  if (!cached) {
    cached = fetch(BASEMAP_URLS[domainId]).then((r) => {
      if (!r.ok) throw new Error(`Basemap ${domainId}: HTTP ${r.status}`)
      return r.json() as Promise<BasemapData>
    })
    basemapCache.set(domainId, cached)
  }
  return cached
}


/**
 * Gradnetz über eine BBox (+ Rand). Der Rand ist bewusst grosszügig: beim
 * Verschieben der Karte soll das Netz nicht an der Datenkante aufhören.
 */
export function buildGraticuleBox(
  bbox: { latMin: number; latMax: number; lonMin: number; lonMax: number },
  step: number,
): FeatureCollection {
  const ext = 2 * step
  const { latMin, latMax, lonMin, lonMax } = bbox
  const features: FeatureCollection['features'] = []
  for (let lon = Math.ceil((lonMin - ext) / step) * step; lon <= lonMax + ext; lon += step) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon, Math.max(latMin - ext, -85)],
          [lon, Math.min(latMax + ext, 85)],
        ],
      },
    })
  }
  for (let lat = Math.ceil((latMin - ext) / step) * step; lat <= latMax + ext; lat += step) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [lonMin - ext, lat],
          [lonMax + ext, lat],
        ],
      },
    })
  }
  return { type: 'FeatureCollection', features }
}

/**
 * Grundkarte der MODELLKARTEN (Globus und Panels): Küsten, Staats- und
 * Landesgrenzen FEINER als in `BASE_STYLE` (auf Wunsch 2026-12-08: „die
 * Landesgrenzen müssten nicht so fett sein"). Über großen Farbflächen und
 * weit herausgezoomt wurde das Casing-Paar (3 + 1,5 px) zu einem weißen
 * Gewirr; jetzt wächst die Breite mit dem Zoom, Europa-Übersicht ~1 px Kern.
 * Die übrigen Karten der Seite behalten `BASE_STYLE`.
 */
const zoomWidth = (far: number, near: number) =>
  ['interpolate', ['linear'], ['zoom'], 2, far, 7, near] as unknown as number
const THIN_PAINT: Record<string, Record<string, unknown>> = {
  'coast-casing': { 'line-width': zoomWidth(1.2, 2.2), 'line-opacity': 0.6 },
  coast: { 'line-width': zoomWidth(0.5, 1.1) },
  // Staatsgrenzen kräftiger als die Küsten (2026-12-16, auf Wunsch: die
  // österreichische Grenze war in den Farbkarten schlecht zu sehen)
  'borders-casing': { 'line-width': zoomWidth(2.6, 4.6), 'line-opacity': 0.9 },
  borders: { 'line-width': zoomWidth(1.2, 2.2) },
  // Bundesländer: feste Breiten, weil die Strichelung mit der Breite skaliert —
  // beide Paare ergeben weiter 3 px Strich / 2 px Lücke
  'admin1-casing': { 'line-width': 1.4, 'line-opacity': 0.6, 'line-dasharray': [3 / 1.4, 2 / 1.4] },
  admin1: { 'line-width': 0.6, 'line-dasharray': [5, 10 / 3] },
}
export const MODEL_MAP_STYLE: StyleSpecification = {
  ...BASE_STYLE,
  layers: BASE_STYLE.layers.map((l) =>
    THIN_PAINT[l.id] ? ({ ...l, paint: { ...(l as { paint?: object }).paint, ...THIN_PAINT[l.id] } } as typeof l) : l,
  ),
}

/**
 * HELLER UNTERGRUND für halbdurchsichtige Felder (2026-12-16, auf Wunsch): die
 * Wolkenschichten decken höchstens 80 %, auf dem fast schwarzen Grund wurden alle
 * Farbtöne trüb. Deckende Felder brauchen das nicht — dort scheint der Grund nie
 * durch. Land hell, Meer graublau, damit die Küsten lesbar bleiben.
 */
export const LIGHT_BASE_VARS: ReadonlySet<string> = new Set(['clouds'])
export function setBaseTone(map: maplibregl.Map, light: boolean): void {
  if (!map.getLayer('background') || !map.getLayer('land')) return
  map.setPaintProperty('background', 'background-color', light ? '#aebac6' : '#131418')
  map.setPaintProperty('land', 'fill-color', light ? '#e6e6e1' : '#22252b')
}
