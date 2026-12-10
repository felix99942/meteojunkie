// Minimalistische Weltkugel des Flugwetters: Land, Küsten und Grenzen aus dem lokalen
// Welt-Bündel (wie der Globus der Modellkarten, `MODEL_MAP_STYLE`), darauf alle METAR
// als Punkte in der Farbe ihrer Flugwetterkategorie und die SIGMET als Flächen.
// Keine Kacheln, keine Schrift auf der Karte (MapLibre-Schrift bräuchte eine externe
// Glyphenquelle) — Kennung und Meldung zeigt der Tooltip beim Überfahren.

import { useEffect, useRef, useState } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Feature, FeatureCollection } from 'geojson'
import { EMPTY_FC, loadBasemap, MODEL_MAP_STYLE, OVERLAY_INSERT_BEFORE } from '../render/basemap'
import { SAT_MAX_ZOOM } from '../config/aviationSatellite'
import { avsatTemplate, registerAvsatProtocol } from '../render/aviationSatTiles'
import { registerGlobeProtocol } from '../render/globeProtocol'
import { GLOBE_TILE_SIZE } from '../render/globeTiles'
import { globeFieldSource } from '../api/globeData'
import { WindBarbs, type WindSampler } from '../render/windBarbs'
import { onGlobe, pointerTolerance, useWorldIrAt, type MapPointer, type SatTimes } from '../api/worldSatellite'
import { CloudTopTip } from './CloudTopTip'
import {
  CATEGORY_COLORS,
  NO_CATEGORY_COLOR,
  formatLevel,
  formatUtc,
  hazardInfo,
  type MetarPoint,
  type Sigmet,
} from '../config/aviation'

export interface ProbeResult {
  text: string
  cls?: { label: string; color: string } | null
}

function formatLatLon(lat: number, lon: number): string {
  const f = (v: number, p: string, n: string) => `${Math.abs(v).toFixed(1).replace('.', ',')}° ${v >= 0 ? p : n}`
  return `${f(lat, 'N', 'S')} ${f(lon, 'O', 'W')}`
}

/** Atmosphärenschein am Kugelrand, beim Hineinzoomen ausgeblendet (wie in den Modellkarten). */
const SKY: maplibregl.SkySpecification = { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.8, 6, 0] }

/** Start über Mitteleuropa, nah genug, dass die Alpenplätze einzeln zu sehen sind. */
const START = { center: [12, 46] as [number, number], zoom: 3.2 }

function metarFeatures(points: MetarPoint[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: points.map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { id: p.id, color: p.cat ? CATEGORY_COLORS[p.cat] : NO_CATEGORY_COLOR },
    })),
  }
}

/**
 * SIGMET als Polygone. Über die Datumsgrenze laufende Flächen (Pazifik) bekämen
 * sonst eine Kante quer über die Erde: liegen die Längen mehr als 180° auseinander,
 * werden die westlichen um 360° verschoben.
 */
function sigmetFeatures(sigmets: Sigmet[]): FeatureCollection {
  const features: Feature[] = []
  sigmets.forEach((s, idx) => {
    if (!s.coords || s.coords.length < 3) return
    const lons = s.coords.map((c) => c.lon)
    const wrap = Math.max(...lons) - Math.min(...lons) > 180
    const ring = s.coords.map((c) => [wrap && c.lon < 0 ? c.lon + 360 : c.lon, c.lat])
    const [f, l] = [ring[0], ring[ring.length - 1]]
    if (f[0] !== l[0] || f[1] !== l[1]) ring.push([...f])
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { idx, color: hazardInfo(s.hazard).color },
    })
  })
  return { type: 'FeatureCollection', features }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

export function AviationGlobe({
  points,
  sigmets,
  selectedId,
  onSelect,
  focus,
  satelliteKey,
  fieldUrl,
  fieldMaxZoom,
  probe,
  windSampler,
  satTimes,
}: {
  /**
   * Termine der fünf Satelliten, solange das Infrarotbild an ist: dann steht die Temperatur
   * der Wolkenobergrenze als Schild am Mauszeiger (`CloudTopTip`). Sonst undefined.
   */
  satTimes?: SatTimes
  /** Wert der Wetterkarte am Zeiger (Text und Stufe), oder null ohne Karte. */
  probe: ((lat: number, lon: number) => ProbeResult | null) | null
  /** Windfiedern der gewählten Fläche, oder null. */
  windSampler: WindSampler | null
  /**
   * Kachelvorlage einer Modellgröße (`globeTileUrl`, gerechnet von der Kachel-Pipeline der
   * Modellkarten) oder null. Liegt ÜBER dem Satellitenbild und unter Küsten und Meldungen.
   */
  fieldUrl: string | null
  fieldMaxZoom: number
  /**
   * Infrarotbild ein (Kennung der aktuellen Termine, wechselt mit ihnen) oder aus (null).
   * Liegt UNTER Küsten, Grenzen, SIGMET und Stationen.
   */
  satelliteKey: string | null
  points: MetarPoint[]
  sigmets: Sigmet[]
  selectedId: string | null
  onSelect: (id: string) => void
  /** Wechselt der Wert, fliegt die Kugel dorthin (Suche, Klick in eine Liste). */
  focus: { lon: number; lat: number; key: number } | null
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const readyRef = useRef(false)
  // Aktuelle Daten für die Ereignisse der Karte (die nur einmal angehängt werden)
  const [probeAt, setProbeAt] = useState<MapPointer | null>(null)
  // Über einer Station oder SIGMET-Fläche steht deren Tooltip — das Wolkenschild weicht dann
  const [overFeature, setOverFeature] = useState(false)
  const barbsRef = useRef<WindBarbs | null>(null)
  const pointsRef = useRef(points)
  const sigmetsRef = useRef(sigmets)
  const onSelectRef = useRef(onSelect)
  pointsRef.current = points
  sigmetsRef.current = sigmets
  onSelectRef.current = onSelect

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    registerAvsatProtocol()
    registerGlobeProtocol(globeFieldSource)
    const map = new maplibregl.Map({
      container: el,
      style: { ...MODEL_MAP_STYLE, projection: { type: 'globe' }, sky: SKY },
      center: START.center,
      zoom: START.zoom,
      attributionControl: false,
      maxZoom: 10,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    mapRef.current = map
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'avwx-popup', maxWidth: '420px' })

    map.on('load', () => {
      loadBasemap('world')
        .then((bm) => {
          if (mapRef.current !== map) return
          ;(map.getSource('coast') as maplibregl.GeoJSONSource).setData(bm.coast ?? EMPTY_FC)
          ;(map.getSource('borders') as maplibregl.GeoJSONSource).setData(bm.borders ?? EMPTY_FC)
          ;(map.getSource('land') as maplibregl.GeoJSONSource).setData(bm.land ?? EMPTY_FC)
        })
        .catch((err: unknown) => console.error('[basemap world]', err))

      map.addSource('sigmets', { type: 'geojson', data: EMPTY_FC })
      map.addSource('metars', { type: 'geojson', data: EMPTY_FC })
      map.addSource('selected', { type: 'geojson', data: EMPTY_FC })
      map.addLayer({ id: 'sigmet-fill', type: 'fill', source: 'sigmets', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.16 } })
      map.addLayer({ id: 'sigmet-line', type: 'line', source: 'sigmets', paint: { 'line-color': ['get', 'color'], 'line-width': 1.4 } })
      map.addLayer({
        id: 'metars',
        type: 'circle',
        source: 'metars',
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 1.4, 4, 2.8, 7, 5, 10, 7],
          'circle-stroke-color': '#0c0d0f',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 2, 0, 5, 0.8],
        },
      })
      map.addLayer({
        id: 'selected',
        type: 'circle',
        source: 'selected',
        paint: {
          'circle-color': 'rgba(0,0,0,0)',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 5, 7, 10],
          'circle-stroke-color': '#ffd24a',
          'circle-stroke-width': 2,
        },
      })
      readyRef.current = true
      // Daten, die vor dem Laden kamen
      ;(map.getSource('metars') as maplibregl.GeoJSONSource).setData(metarFeatures(pointsRef.current))
      ;(map.getSource('sigmets') as maplibregl.GeoJSONSource).setData(sigmetFeatures(sigmetsRef.current))
      map.fire('avwx:ready')
    })

    // Überfahren: Station hat Vorrang vor der SIGMET-Fläche darunter
    map.on('mousemove', (e) => {
      if (!readyRef.current) return
      // neben der Kugel (im All) kein Wert, weder Wetterkarte noch Wolkenobergrenze
      setProbeAt(
        onGlobe(map, e)
          ? { lat: e.lngLat.lat, lon: e.lngLat.wrap().lng, x: e.point.x, y: e.point.y, tol: pointerTolerance(map, e) }
          : null,
      )
      const hit = map.queryRenderedFeatures(e.point, { layers: ['metars'] })[0]
      if (hit) {
        const p = pointsRef.current.find((x) => x.id === hit.properties?.id)
        map.getCanvas().style.cursor = 'pointer'
        if (p) {
          popup
            .setLngLat([p.lon, p.lat])
            .setHTML(`<strong>${esc(p.id)}</strong> ${p.cat ?? ''}<br><code>${esc(p.raw)}</code>`)
            .addTo(map)
        }
        setOverFeature(true)
        return
      }
      map.getCanvas().style.cursor = ''
      const area = map.queryRenderedFeatures(e.point, { layers: ['sigmet-fill'] })[0]
      const s = area ? sigmetsRef.current[area.properties?.idx as number] : undefined
      if (s) {
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<strong>SIGMET ${esc(hazardInfo(s.hazard).label)}</strong> ${esc(s.qualifier ?? '')}<br>` +
              `${esc(s.firName || s.firId)} · ${formatLevel(s.base)}–${formatLevel(s.top)} · bis ${formatUtc(s.validTimeTo, false)}`,
          )
          .addTo(map)
      } else popup.remove()
      setOverFeature(!!s)
    })
    map.on('mouseout', () => {
      popup.remove()
      setProbeAt(null)
    })
    barbsRef.current = new WindBarbs(map)
    map.on('click', 'metars', (e) => {
      const id = e.features?.[0]?.properties?.id
      if (typeof id === 'string') onSelectRef.current(id)
    })

    return () => {
      readyRef.current = false
      barbsRef.current?.destroy()
      barbsRef.current = null
      popup.remove()
      map.remove()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (map && readyRef.current) (map.getSource('metars') as maplibregl.GeoJSONSource).setData(metarFeatures(points))
  }, [points])

  useEffect(() => {
    const map = mapRef.current
    if (map && readyRef.current) (map.getSource('sigmets') as maplibregl.GeoJSONSource).setData(sigmetFeatures(sigmets))
  }, [sigmets])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const apply = () => {
      const p = points.find((x) => x.id === selectedId)
      ;(map.getSource('selected') as maplibregl.GeoJSONSource | undefined)?.setData(
        p ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: {} }] } : EMPTY_FC,
      )
    }
    if (readyRef.current) apply()
    else map.once('avwx:ready', apply)
  }, [selectedId, points])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const apply = () => {
      if (map.getLayer('avsat')) map.removeLayer('avsat')
      if (map.getSource('avsat')) map.removeSource('avsat')
      if (!satelliteKey) return
      map.addSource('avsat', { type: 'raster', tiles: [avsatTemplate(satelliteKey)], tileSize: 256, maxzoom: SAT_MAX_ZOOM })
      map.addLayer(
        { id: 'avsat', type: 'raster', source: 'avsat', paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0 } },
        map.getLayer('avfield') ? 'avfield' : OVERLAY_INSERT_BEFORE,
      )
    }
    if (readyRef.current) apply()
    else map.once('avwx:ready', apply)
  }, [satelliteKey])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const apply = () => {
      const src = map.getSource('avfield') as maplibregl.RasterTileSource | undefined
      if (!fieldUrl) {
        if (map.getLayer('avfield')) map.removeLayer('avfield')
        if (src) map.removeSource('avfield')
        return
      }
      // Zeitschritt oder Größe gewechselt: nur die Vorlage tauschen, die Ebene bleibt
      if (src) {
        src.setTiles([fieldUrl])
        return
      }
      map.addSource('avfield', { type: 'raster', tiles: [fieldUrl], tileSize: GLOBE_TILE_SIZE, maxzoom: fieldMaxZoom })
      map.addLayer(
        { id: 'avfield', type: 'raster', source: 'avfield', paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0 } },
        OVERLAY_INSERT_BEFORE,
      )
    }
    if (readyRef.current) apply()
    else map.once('avwx:ready', apply)
  }, [fieldUrl, fieldMaxZoom])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !focus) return
    map.flyTo({ center: [focus.lon, focus.lat], zoom: Math.max(map.getZoom(), 5), duration: 1200 })
  }, [focus])

  useEffect(() => {
    barbsRef.current?.set(windSampler)
  }, [windSampler])

  const shown = probe && probeAt ? probe(probeAt.lat, probeAt.lon) : null
  const irAt = useWorldIrAt(satTimes, satTimes ? probeAt : null)
  return (
    <>
      <div ref={containerRef} className="avwx-globe" />
      {satTimes && probeAt && !overFeature && (
        <CloudTopTip
          pointer={probeAt}
          readout={irAt}
          width={containerRef.current?.clientWidth ?? 0}
          height={containerRef.current?.clientHeight ?? 0}
        />
      )}
      {probe && (
        <div className="avwx-probe">
          {shown ? (
            <>
              <strong>{shown.text}</strong>
              {shown.cls && (
                <span className="avwx-probe-cls" style={{ borderColor: shown.cls.color }}>
                  {shown.cls.label}
                </span>
              )}
              {probeAt && (
                <span className="avwx-muted">
                  {formatLatLon(probeAt.lat, probeAt.lon)}
                </span>
              )}
            </>
          ) : (
            <span className="avwx-muted">{probeAt ? 'kein Wert' : 'Zeiger auf die Karte: Wert ablesen'}</span>
          )}
        </div>
      )}
    </>
  )
}
