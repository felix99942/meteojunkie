import { describe, expect, it } from 'vitest'
import { parseSmet, smetHas } from './smet'

const FILE = `SMET 1.2 ASCII
[HEADER]
station_id = TLAE2
nodata = -777
fields = timestamp HS TA RH TD TSS VW VW_MAX DW PSUM
#units = ISO8601 m K 1 K K
[DATA]
2026-12-16T12:10:00Z 0.581 280.35 0.524 271.27 280.15 2.36 6.86 300.6 0.2
2026-12-16T12:20:00Z -777 272.15 -777 -777 -777 -777 -777 -777 -777
kaputt
`

describe('parseSmet', () => {
  it('liest Kopf und Daten und rechnet SI in Anzeigeeinheiten um', () => {
    const s = parseSmet(FILE)
    expect(s.t).toEqual([Date.parse('2026-12-16T12:10:00Z'), Date.parse('2026-12-16T12:20:00Z')])
    expect(s.hs).toEqual([58.1, null])
    expect(s.ta).toEqual([7.2, -1])
    expect(s.rh[0]).toBe(52.4)
    expect(s.td[0]).toBe(-1.9)
    expect(s.vw[0]).toBe(8.5)
    expect(s.vwx[0]).toBe(24.7)
    expect(s.dw[0]).toBe(301)
    expect(s.psum[0]).toBe(0.2)
  })
  it('verwirft Fehlwerte und Unplausibles (Schneeoberfläche über 5 °C)', () => {
    const s = parseSmet(FILE)
    expect(s.tss).toEqual([null, null])
    expect(smetHas(s, 'tss')).toBe(false)
    expect(smetHas(s, 'hs')).toBe(true)
  })
  it('richtet sich nach der Feldreihenfolge des Kopfes', () => {
    const s = parseSmet('fields = timestamp PSUM TA\n[DATA]\n2026-12-16T12:00:00Z 1.5 263.15\n')
    expect(s.psum).toEqual([1.5])
    expect(s.ta).toEqual([-10])
  })
})
