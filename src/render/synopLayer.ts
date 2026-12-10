// Stationsebene im Globus: die weltweiten SYNOP-Meldungen als Zahl, Symbol,
// Fieder oder klassisches Stationsmodell.
//
// Gebaut wie die Windfiedern (`windBarbs.ts`): ein eigenes Canvas über der
// Kartenzeichenfläche, neu gezeichnet nach jeder Kamerabewegung, während der
// Bewegung leer. Die Ausdünnung hängt an der KARTE (`thinStations`), nicht am
// Schirm — sonst gewönne beim Drehen in jedem Bild eine andere Station ihre
// Zelle und die Werte flackerten (dieselbe Lehre wie bei den Klimakarten).

import type maplibregl from 'maplibre-gl'
import { hasParam, synopParam, synopWxCode, thinStations, ageMin } from '../config/synop'
import type { SynopParamId, SynopStation } from '../config/synop'
import { toOcta } from '../config/wmo'
import { solarElevationDeg } from '../lib/solar'
import { screenBearing } from './windBarbs'
import { drawOctaSymbol, drawWindBarb, drawWxSymbol } from './wxsymbols'

/** Winkelabstand vom Blickpunkt, ab dem eine Station wegfällt (Kugelrand) */
const GLOBE_MAX_ANGLE = 62
/** Ab diesem Alter wird eine Meldung blasser gezeichnet */
const OLD_MIN = 150
const HALO = 'rgba(10, 11, 13, 0.92)'
const INK = '#f4f5f7'
const FONT = '600 12px system-ui, sans-serif'

/**
 * Vergrößerung der ganzen Station mit dem Zoom: aus der Übersicht klein, beim
 * Hineinzoomen bis 1,8-fach (gemeldet: die Zahlen waren nah dran winzig).
 * Der Ausdünnungsabstand wächst mit, sonst überlappten die größeren Zahlen.
 */
export function stationScale(zoom: number): number {
  return Math.min(1.8, Math.max(1, 1 + 0.16 * (zoom - 3.5)))
}

export interface DrawnStation {
  s: SynopStation
  x: number
  y: number
}

export class SynopLayer {
  private readonly map: maplibregl.Map
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private stations: SynopStation[] | null = null
  private param: SynopParamId = 'model'
  private drawn: DrawnStation[] = []
  private k = 1

  constructor(map: maplibregl.Map) {
    this.map = map
    const c = document.createElement('canvas')
    c.className = 'wind-particles synop-layer'
    map.getCanvas().after(c)
    this.canvas = c
    this.ctx = c.getContext('2d')!
    map.on('movestart', this.clear)
    map.on('moveend', this.draw)
    map.on('resize', this.draw)
  }

  set(stations: SynopStation[] | null, param: SynopParamId): void {
    this.stations = stations
    this.param = param
    this.draw()
  }

  destroy(): void {
    this.map.off('movestart', this.clear)
    this.map.off('moveend', this.draw)
    this.map.off('resize', this.draw)
    this.canvas.remove()
  }

  /** Gezeichnete Station unter dem Zeiger (Bildschirm-px), sonst null. */
  stationAt(x: number, y: number, radius = 12): SynopStation | null {
    let best: DrawnStation | null = null
    let bestD = (radius * this.k) ** 2
    for (const d of this.drawn) {
      const dd = (d.x - x) ** 2 + (d.y - y) ** 2
      if (dd < bestD) {
        bestD = dd
        best = d
      }
    }
    return best?.s ?? null
  }

  private clear = (): void => {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0)
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    this.drawn = []
  }

  private draw = (): void => {
    const map = this.map
    const src = map.getCanvas()
    const w = src.clientWidth
    const h = src.clientHeight
    const dpr = map.getPixelRatio()
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr)
      this.canvas.height = Math.round(h * dpr)
      this.canvas.style.width = `${w}px`
      this.canvas.style.height = `${h}px`
    }
    this.clear()
    if (!this.stations) return
    const ctx = this.ctx
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const param = synopParam(this.param)
    const c = map.getCenter()
    const globe = map.getProjection()?.type === 'globe'
    // Maßstab am Blickpunkt (wie bei den Fiedern)
    const a = map.project(c)
    const pb = map.project([c.lng, c.lat + (c.lat > 0 ? -1 : 1)])
    const pxPerDeg = Math.max(1e-6, Math.hypot(pb.x - a.x, pb.y - a.y))
    const rad = Math.PI / 180
    const minCos = Math.cos(GLOBE_MAX_ANGLE * rad)
    const now = Date.now()
    const k = stationScale(map.getZoom())
    this.k = k
    const shown = thinStations(this.stations, (param.gap * k) / pxPerDeg, (s) => {
      if (!hasParam(s, param.id)) return false
      if (!globe) return true
      const cosAngle =
        Math.sin(s.lat * rad) * Math.sin(c.lat * rad) +
        Math.cos(s.lat * rad) * Math.cos(c.lat * rad) * Math.cos((s.lon - c.lng) * rad)
      return cosAngle >= minCos
    })
    ctx.font = FONT
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    for (const s of shown) {
      const p = map.project([s.lon, s.lat])
      if (p.x < 4 || p.y < 4 || p.x > w - 4 || p.y > h - 4) continue
      ctx.globalAlpha = ageMin(s, now) > OLD_MIN ? 0.55 : 1
      const north = () => screenBearing(p, map.project([s.lon, Math.min(89.9, s.lat + 0.1)]))
      // Station um ihren Punkt skaliert zeichnen: alle Abstände wachsen mit
      ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * p.x, dpr * p.y)
      this.drawStation(s, 0, 0, north)
      this.drawn.push({ s, x: p.x, y: p.y })
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
  }

  private drawStation(s: SynopStation, x: number, y: number, north: () => number): void {
    const ctx = this.ctx
    const param = synopParam(this.param)
    switch (param.id) {
      case 'model':
        this.drawModel(s, x, y, north)
        return
      case 'wind':
        this.barb(s, x, y, north, 22)
        dot(ctx, x, y, 2.2, INK)
        return
      case 'N':
        drawOctaSymbol(ctx, x, y, 6, toOcta(s.N ?? 0), '#f4f5f7', '#2b2e33')
        return
      case 'ww': {
        const code = synopWxCode(s.ww ?? 0)
        if (code == null) return
        const day = solarElevationDeg(Date.parse(s.t), s.lat, s.lon) > -3
        halo(ctx, x, y, 10)
        drawWxSymbol(ctx, x, y, 18, code, day)
        return
      }
    }
    const v = param.value?.(s)
    if (v == null || !param.format) return
    dot(ctx, x, y, 3.4, param.color?.(v) ?? '#8a8f98')
    text(ctx, param.format(v), x + 6, y, 'left')
  }

  /** Fieder AN der Station: der Schaft beginnt am Punkt und zeigt in die Herkunft. */
  private barb(s: SynopStation, x: number, y: number, north: () => number, len: number): void {
    if (s.ff == null) return
    const kmh = s.ff * 3.6
    const dir = (s.dd ?? 0) + north()
    const r = (dir * Math.PI) / 180
    const cx = x + (Math.sin(r) * len) / 2
    const cy = y - (Math.cos(r) * len) / 2
    if (kmh / 1.852 < 2.5) {
      drawWindBarb(this.ctx, x, y, kmh, dir, len, HALO, 3.4)
      drawWindBarb(this.ctx, x, y, kmh, dir, len, INK, 1.4)
      return
    }
    drawWindBarb(this.ctx, cx, cy, kmh, dir, len, HALO, 3.4)
    drawWindBarb(this.ctx, cx, cy, kmh, dir, len, INK, 1.4)
  }

  /**
   * Klassisches Stationsmodell: Bedeckung im Kreis, Fieder in die Herkunft,
   * links oben Temperatur, links unten Taupunkt, links mittig das Wetter,
   * rechts oben der Luftdruck.
   */
  private drawModel(s: SynopStation, x: number, y: number, north: () => number): void {
    const ctx = this.ctx
    this.barb(s, x, y, north, 28)
    if (s.N != null) drawOctaSymbol(ctx, x, y, 5, toOcta(s.N), '#f4f5f7', '#2b2e33')
    else dot(ctx, x, y, 2.6, INK)
    if (s.T != null) text(ctx, s.T.toFixed(0), x - 8, y - 10, 'right', '#ff9f80')
    if (s.Td != null) text(ctx, s.Td.toFixed(0), x - 8, y + 11, 'right', '#7fd6a0')
    if (s.p != null) text(ctx, s.p.toFixed(0), x + 8, y - 10, 'left', '#cfd5dd')
    const code = s.ww != null ? synopWxCode(s.ww) : null
    if (code != null) {
      const day = solarElevationDeg(Date.parse(s.t), s.lat, s.lon) > -3
      halo(ctx, x - 22, y + 1, 7)
      drawWxSymbol(ctx, x - 22, y + 1, 13, code, day)
    }
  }
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.beginPath()
  ctx.arc(x, y, r + 1.2, 0, Math.PI * 2)
  ctx.fillStyle = HALO
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function halo(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(10, 11, 13, 0.55)'
  ctx.fill()
}

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, align: CanvasTextAlign, color = INK): void {
  ctx.textAlign = align
  ctx.lineWidth = 3
  ctx.strokeStyle = HALO
  ctx.strokeText(s, x, y)
  ctx.fillStyle = color
  ctx.fillText(s, x, y)
}
