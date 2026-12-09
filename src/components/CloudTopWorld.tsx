// Satellitenbereich, Produkt „Wolkenobergrenzen weltweit" (seit 2026-12-09): das Infrarotbild
// aus fünf geostationären Satelliten (`config/aviationSatellite.ts`, Kacheln aus
// `render/aviationSatTiles.ts`, dieselben wie auf der Flugwetter-Kugel) auf einer Kugel, mit
// der Temperatur der Wolkenobergrenze am Mauszeiger in °C (`api/worldSatellite.ts`).
// Ohne Zeitschleife: die fünf Satelliten liefern zu verschiedenen Terminen (10 bzw. 15 min),
// eine gemeinsame Zeitachse gibt es nicht — gezeigt wird je Satellit der neueste.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { EMPTY_FC, loadBasemap, MODEL_MAP_STYLE, OVERLAY_INSERT_BEFORE } from '../render/basemap'
import { GEO_SATS, IR_COLORMAP_URL, SAT_MAX_ZOOM } from '../config/aviationSatellite'
import { avsatTemplate, registerAvsatProtocol, setSatTimes } from '../render/aviationSatTiles'
import { useSatTimes, worldIrReadout, type WorldIrReadout } from '../api/worldSatellite'
import { loadGibsColormap } from '../api/gibsReadout'
import type { ColorStop } from '../config/gibsReadout'

export const WORLD_IR_ID = 'world_ir'

const SKY: maplibregl.SkySpecification = { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.8, 6, 0] }

function hhmm(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`
}

const minus = (n: number) => String(Math.round(n)).replace('-', '−')

/** Legende: Farbe je 10 K aus der NASA-Tabelle (−90 … +50 °C). */
function legendStops(stops: ColorStop[]): { value: number; color: string }[] {
  const out: { value: number; color: string }[] = []
  for (let t = -90; t <= 50; t += 10) {
    let best = stops[0]
    for (const s of stops) if (Math.abs(s.value - t) < Math.abs(best.value - t)) best = s
    out.push({ value: t, color: `rgb(${best.rgb.join(',')})` })
  }
  return out
}

export function CloudTopWorld({ select }: { select: ReactNode }) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [ready, setReady] = useState(false)
  const times = useSatTimes(true)
  const [pointer, setPointer] = useState<{ lat: number; lon: number } | null>(null)
  const [readout, setReadout] = useState<{ key: string; r: WorldIrReadout } | null>(null)
  const [stops, setStops] = useState<ColorStop[]>([])

  useEffect(() => {
    loadGibsColormap(IR_COLORMAP_URL).then(setStops).catch(() => setStops([]))
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    registerAvsatProtocol()
    const map = new maplibregl.Map({
      container: el,
      style: { ...MODEL_MAP_STYLE, projection: { type: 'globe' }, sky: SKY },
      center: [15, 30],
      zoom: 1.6,
      attributionControl: false,
      maxZoom: 9,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    mapRef.current = map
    map.on('load', () => {
      loadBasemap('world')
        .then((bm) => {
          if (mapRef.current !== map) return
          ;(map.getSource('coast') as maplibregl.GeoJSONSource).setData(bm.coast ?? EMPTY_FC)
          ;(map.getSource('borders') as maplibregl.GeoJSONSource).setData(bm.borders ?? EMPTY_FC)
          ;(map.getSource('land') as maplibregl.GeoJSONSource).setData(bm.land ?? EMPTY_FC)
        })
        .catch((err: unknown) => console.error('[basemap world]', err))
      setReady(true)
    })
    map.on('mousemove', (e) => setPointer({ lat: e.lngLat.lat, lon: e.lngLat.wrap().lng }))
    map.on('mouseout', () => setPointer(null))
    return () => {
      map.remove()
      mapRef.current = null
      setReady(false)
    }
  }, [])

  const key = useMemo(() => (times.data ? GEO_SATS.map((s) => times.data[s.id] ?? '-').join('|') : null), [times.data])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !key || !times.data) return
    setSatTimes(times.data)
    if (map.getLayer('avsat')) map.removeLayer('avsat')
    if (map.getSource('avsat')) map.removeSource('avsat')
    map.addSource('avsat', { type: 'raster', tiles: [avsatTemplate(key)], tileSize: 256, maxzoom: SAT_MAX_ZOOM })
    map.addLayer({ id: 'avsat', type: 'raster', source: 'avsat', paint: { 'raster-fade-duration': 0 } }, OVERLAY_INSERT_BEFORE)
  }, [ready, key, times.data])

  // Wert am Zeiger: auf ~0,05° gerundet und kurz entprellt — jede Abfrage bei EUMETView
  // ist ein Netzabruf, bei GIBS liest sie aus einer zwischengespeicherten Kachel
  const rKey = pointer && key ? `${key}/${pointer.lat.toFixed(2)}/${pointer.lon.toFixed(2)}` : null
  useEffect(() => {
    if (!rKey || !pointer || !times.data) return
    let live = true
    const t = setTimeout(() => {
      worldIrReadout(times.data, pointer.lat, pointer.lon)
        .then((r) => live && setReadout({ key: rKey, r }))
        .catch(() => live && setReadout({ key: rKey, r: { kind: 'nodata' } }))
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [rKey, pointer, times.data])
  const shown = readout && readout.key === rKey ? readout.r : null

  const legend = useMemo(() => (stops.length ? legendStops(stops) : []), [stops])

  return (
    <div className="radar satellite">
      <div className="radar-bar">
        <span className="radar-title">Satellit</span>
        {select}
        <span className="avwx-layer-info cloudtop-times">
          {times.data
            ? GEO_SATS.map((s) => (
                <span key={s.id} className={times.data[s.id] ? undefined : 'is-old'}>
                  {s.label} {times.data[s.id] ? hhmm(times.data[s.id] as string) : 'fehlt'}
                </span>
              ))
            : times.isError
              ? 'Termine nicht abrufbar'
              : 'lade Termine …'}
        </span>
      </div>
      <div className="radar-body">
        <div className="radar-container" ref={containerRef} />
        <div className="globe-readout satellite-readout">
          {!pointer ? (
            <span className="globe-readout-pos">Zeiger auf das Bild: Temperatur der Wolkenobergrenze ablesen</span>
          ) : shown?.kind === 'value' ? (
            <>
              <span>
                Wolkenobergrenze{' '}
                <b>
                  {shown.clipped === 'warm' ? '≥ ' : shown.clipped === 'cold' ? '≤ ' : ''}
                  {minus(shown.value)} °C
                </b>
              </span>
              <span className="globe-readout-pos">
                {shown.sat.label} {hhmm(shown.time)}
                {shown.sat.source === 'eumetview' ? ' · aus Grauwert geeicht, ±3–5 K' : ''}
              </span>
            </>
          ) : shown?.kind === 'ambiguous' ? (
            <span>Wolkenrand — kein eindeutiger Wert</span>
          ) : shown ? (
            <span>kein Wert (außerhalb der Satellitenbilder)</span>
          ) : (
            <span className="globe-readout-pos">…</span>
          )}
        </div>
        {legend.length > 0 && (
          <div className="radar-legend" title="Helligkeitstemperatur im Infrarotfenster ≈ Temperatur der Wolkenobergrenze; ohne Wolken die des Bodens bzw. Meeres">
            <span className="radar-legend-cap">Wolkenobergrenze (°C) — je kälter, desto höher</span>
            <div className="radar-legend-scale">
              {legend.map((s) => (
                <span key={s.value} className="radar-legend-step">
                  <i style={{ background: s.color }} />
                  <em>{s.value % 20 === 0 ? minus(s.value) : ''}</em>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
      <span className="attribution radar-attribution">
        Infrarot ~10,4 µm aus fünf Satelliten, je Ort der nächste: NOAA GOES-West und GOES-East und JMA Himawari über{' '}
        <a href="https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api" target="_blank" rel="noreferrer">
          NASA GIBS
        </a>
        , MTG und Meteosat IODC ©{' '}
        <a href="https://view.eumetsat.int/productviewer" target="_blank" rel="noreferrer">
          EUMETSAT
        </a>{' '}
        (Graustufen, in NASAs Farbtabelle übersetzt). Polwärts von 62° ausgeblendet, über 72° kein Bild (dort sehen geostationäre Satelliten nur noch streifend). Kartenlinien: Natural Earth.
      </span>
    </div>
  )
}
