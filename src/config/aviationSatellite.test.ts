import { describe, expect, it } from 'vitest'
import {
  GEO_SATS,
  buildGreyLut,
  greyToCelsius,
  rawToCelsius,
  satLatWeight,
  seamWeight,
  tileRowLat,
  lonDistance,
  parseEumetviewLatest,
  parseGibsLatest,
  satOrder,
  satTileUrl,
  tileBbox3857,
  tileColumnLon,
  tileNeedsSat,
} from './aviationSatellite'

const ids = (lon: number) => satOrder(lon).map((i) => GEO_SATS[i].id)

describe('Zuordnung der Satelliten', () => {
  it('rechnet Abstände über die Datumsgrenze', () => {
    expect(lonDistance(170, -170)).toBe(20)
    expect(lonDistance(-137.2, 140.7)).toBeCloseTo(82.1, 1)
  })

  it('nimmt den nächsten Satelliten zuerst', () => {
    expect(ids(13)[0]).toBe('mtg') // Salzburg
    expect(ids(-74)[0]).toBe('goes-east') // New York
    expect(ids(100)[0]).toBe('himawari') // Bangkok
    expect(ids(30)[0]).toBe('iodc') // Kairo
    expect(ids(-160)[0]).toBe('goes-west') // Hawaii
    expect(ids(180)[0]).toBe('himawari') // Datumsgrenze: 39,3° gegen 42,8°
  })

  it('lässt ferne Satelliten weg und hat überall einen', () => {
    expect(ids(13)).not.toContain('himawari')
    for (let lon = -180; lon <= 180; lon += 5) expect(ids(lon).length, String(lon)).toBeGreaterThan(0)
  })
})

describe('Kacheln', () => {
  it('rechnet Länge und Ausdehnung', () => {
    expect(tileColumnLon(0, 0, 0)).toBeCloseTo(-179.3, 1)
    expect(tileColumnLon(1, 1, 0)).toBeCloseTo(0.35, 1)
    const [minx, miny, maxx, maxy] = tileBbox3857(1, 1, 0)
    expect(minx).toBeCloseTo(0, 3)
    expect(maxy).toBeCloseTo(20037508.34, 1)
    expect(maxx - minx).toBeCloseTo(maxy - miny, 3)
  })

  it('fragt nur Satelliten, die die Kachel erreichen', () => {
    const him = GEO_SATS.find((s) => s.id === 'himawari')!
    expect(tileNeedsSat(4, 8, him)).toBe(false) // 0° … 22,5° O
    expect(tileNeedsSat(0, 0, him)).toBe(true)
  })

  it('baut WMTS- und WMS-Adressen', () => {
    const goes = GEO_SATS.find((s) => s.id === 'goes-east')!
    expect(satTileUrl(goes, 3, 2, 3, '2026-12-09T20:40:00Z')).toBe(
      'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_Band13_Clean_Infrared/default/2026-12-09T20:40:00Z/GoogleMapsCompatible_Level6/3/3/2.png',
    )
    expect(satTileUrl(goes, 3, 2, 3, undefined)).toBeNull()
    const mtg = GEO_SATS.find((s) => s.id === 'mtg')!
    const u = new URL(satTileUrl(mtg, 1, 1, 0, undefined)!)
    expect(u.searchParams.get('layers')).toBe('mtg_fd:ir105_hrfi')
    expect(u.searchParams.get('transparent')).toBe('true')
    expect(u.searchParams.has('time')).toBe(false)
  })
})

describe('Termine', () => {
  it('nimmt bei GIBS den drittjüngsten Termin und überspringt Lücken', () => {
    const xml = '<Domain>2026-12-08T19:40:00Z/2026-12-09T14:30:00Z/PT10M,2026-12-09T14:50:00Z/2026-12-09T21:00:00Z/PT10M</Domain>'
    expect(parseGibsLatest(xml)).toBe('2026-12-09T20:40:00Z')
    const gap = '<Domain>2026-12-09T10:00:00Z/2026-12-09T14:30:00Z/PT10M,2026-12-09T14:50:00Z/2026-12-09T15:00:00Z/PT10M</Domain>'
    expect(parseGibsLatest(gap)).toBe('2026-12-09T14:30:00Z') // 14:40 fehlt
    expect(parseGibsLatest('<x/>')).toBeNull()
  })

  it('liest bei EUMETView den Vorgabetermin', () => {
    const xml = '<Dimension name="time" default="2026-12-09T21:15:00Z" units="ISO8601" nearestValue="1">…</Dimension>'
    expect(parseEumetviewLatest(xml)).toBe('2026-12-09T21:15:00Z')
  })
})

describe('Einfärbung der Meteosat-Graustufen', () => {
  it('rechnet Grau linear in Temperatur', () => {
    expect(rawToCelsius(112)).toBeCloseTo(-30.4, 1) // Einfärbeschwelle des EUMETView-Stils
    expect(greyToCelsius(255 - 112)).toBeCloseTo(-30.4, 1)
    expect(greyToCelsius(0)).toBeCloseTo(24.8, 1)
    for (let g = 1; g < 256; g++) expect(greyToCelsius(g)).toBeLessThan(greyToCelsius(g - 1))
  })

  it('wählt die Farbe mit der nächstgelegenen Temperatur', () => {
    const stops = [
      { rgb: [10, 10, 10] as [number, number, number], value: 20 },
      { rgb: [200, 200, 200] as [number, number, number], value: -30 },
      { rgb: [0, 255, 0] as [number, number, number], value: -60 },
    ]
    const lut = buildGreyLut(stops)
    expect([...lut.slice(0, 3)]).toEqual([10, 10, 10]) // +26 °C
    expect([...lut.slice(140 * 3, 140 * 3 + 3)]).toEqual([200, 200, 200]) // ≈ −30 °C
    expect([...lut.slice(250 * 3, 250 * 3 + 3)]).toEqual([0, 255, 0]) // ≈ −71 °C
  })
})

describe('Pole und Nähte', () => {
  it('blendet polwärts aus', () => {
    expect(satLatWeight(50)).toBe(1)
    expect(satLatWeight(-67)).toBeCloseTo(0.5, 5)
    expect(satLatWeight(80)).toBe(0)
  })

  it('mischt an der Naht', () => {
    expect(seamWeight(40, 40)).toBe(0.5)
    expect(seamWeight(38, 44)).toBe(1)
    expect(seamWeight(39, 41)).toBeCloseTo(0.833, 2)
  })

  it('rechnet die Breite einer Kachelzeile', () => {
    expect(tileRowLat(0, 0, 128)).toBeCloseTo(-0.7, 0)
    expect(tileRowLat(0, 0, 0)).toBeGreaterThan(84)
  })
})
