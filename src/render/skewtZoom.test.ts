import { describe, expect, it } from 'vitest'
import { clampZoom, makeGeometry, xFromTP, yFromP, zoomGeometry, ZOOM_NONE } from './skewt'

describe('zoomGeometry', () => {
  const base = makeGeometry(38, 8, 600, 500)

  it('ist ohne Zoom die volle Geometrie', () => {
    expect(zoomGeometry(base, ZOOM_NONE)).toBe(base)
  })

  it('vergrössert GLEICHMÄSSIG um die Bildmitte — jeder Punkt (T, p), nicht nur die Ränder', () => {
    const z = { k: 3, fx: 0.3, fy: 0.7 }
    const g = zoomGeometry(base, z)
    const cx = base.left + z.fx * base.width
    const cy = base.top + z.fy * base.height
    const mx = base.left + base.width / 2
    const my = base.top + base.height / 2
    for (const [t, p] of [[-20, 850], [5, 700], [15, 925], [-40, 500]]) {
      expect(xFromTP(g, t, p)).toBeCloseTo(mx + z.k * (xFromTP(base, t, p) - cx), 6)
      expect(yFromP(g, p)).toBeCloseTo(my + z.k * (yFromP(base, p) - cy), 6)
    }
    // Schräge bleibt — die Isothermen behalten ihren Winkel
    expect(g.skew).toBe(base.skew)
  })

  it('lässt den Ausschnitt nie über das Diagramm hinausragen', () => {
    expect(clampZoom({ k: 2, fx: 0, fy: 1 })).toEqual({ k: 2, fx: 0.25, fy: 0.75 })
    expect(clampZoom({ k: 0.5, fx: 0.1, fy: 0.9 })).toEqual(ZOOM_NONE)
    expect(clampZoom({ k: 100, fx: 0.5, fy: 0.5 }).k).toBe(8)
  })
})
