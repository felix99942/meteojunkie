import { describe, expect, it } from 'vitest'
import { LAWIS_SOURCES, mergeLawis, normalizeLawisFeature, type LawisStation } from './lawis'
import { getLawisParam, lawisValue } from './lawisParams'

const si = LAWIS_SOURCES.find((s) => s.units === 'si')!
const ogd = LAWIS_SOURCES.find((s) => s.units === 'ogd')!
const feature = (props: Record<string, unknown>, coords = [12.9, 47.3, 1790]) => ({
  geometry: { coordinates: coords },
  properties: { name: 'Test', date: '2026-12-16 10:30:00+00:00', operator: 'LWD Salzburg', shortName: 'TEST1', ...props },
})

describe('normalizeLawisFeature', () => {
  it('rechnet SMET-Einheiten in Anzeigeeinheiten um', () => {
    const s = normalizeLawisFeature(feature({ HS: 0.589, HSD_24: -0.036, TA: 278.25, RH: 0.85, VW: 2.36, VW_MAX: 6.86, TSS: 272.15, PSUM_24: 3.2 }), si)!
    expect(s.v).toEqual({ hs: 58.9, hsd24: -3.6, ta: 5.1, rh: 85, vw: 8.5, vwx: 24.7, tss: -1, rr24: 3.2 })
    expect(s.z).toBe(1790)
    expect(s.t).toBe(Date.parse('2026-12-16T10:30:00Z'))
  })
  it('übernimmt die Tiroler OGD-Datei unverändert (dort schon cm, °C, km/h)', () => {
    const s = normalizeLawisFeature(feature({ HS: 58.9, HSD24: -3.65, LT: 5.1, WG: 8.495, WG_BOE: 24.696, OFT: -1, date: '2026-12-16T11:40:00+01:00' }), ogd)!
    expect(s.v).toEqual({ hs: 58.9, hsd24: -3.6, ta: 5.1, vw: 8.5, vwx: 24.7, tss: -1 })
  })
  it('verwirft SMET-Fehlwerte (−777) statt sie umzurechnen', () => {
    const s = normalizeLawisFeature(feature({ HS: -777, TA: -777, RH: 0.5 }), si)!
    expect(s.v).toEqual({ rh: 50 })
  })
  it('lässt GeoSphere (= TAWES) und ÖBB weg', () => {
    expect(normalizeLawisFeature(feature({ operator: 'GeoSphere Austria', HS: 1 }), si)).toBeNull()
    expect(normalizeLawisFeature(feature({ operator: 'ÖBB Infrastruktur AG Salzburg', HS: 1 }), si)).toBeNull()
    expect(normalizeLawisFeature(feature({ operator: 'LWD Tirol/ÖBB', HS: 1 }), ogd)).toBeNull()
  })
})

describe('mergeLawis', () => {
  const st = (id: string, lat: number, v = { hs: 10 }): LawisStation => ({ id, name: id, op: '', src: 'x', lat, lon: 12, z: null, t: 0, v })
  it('entfernt Doppelte (erste Quelle gewinnt) und Stationen ohne Werte', () => {
    const out = mergeLawis([[st('a', 47.1)], [st('b', 47.1), st('c', 47.2, {} as never), st('d', 47.3)]])
    expect(out.map((s) => s.id)).toEqual(['a', 'd'])
  })
})

describe('lawisValue', () => {
  const now = Date.parse('2026-12-16T11:00:00Z')
  const s: LawisStation = { id: 'x', name: 'x', op: '', src: 'sbg', lat: 47, lon: 12, z: 2000, t: now - 3_600_000, v: { hs: 80, hsd24: 12, ta: -4, rh: 90, rr24: 5 } }
  const val = (k: string, st = s) => lawisValue(getLawisParam(k), st, now)
  it('liest die Felder der Station', () => {
    expect(val('hs')).toBe(80)
    expect(val('hn24')).toBe(12)
    expect(val('ta')).toBe(-4)
    expect(val('rr24')).toBe(5)
  })
  it('rechnet den Taupunkt aus Temperatur und Feuchte', () => {
    expect(val('td')).toBeCloseTo(-5.4, 1)
  })
  it('kein Wert, wenn die Station die Größe nicht misst oder die Messung zu alt ist', () => {
    expect(val('tss')).toBeNull()
    expect(val('hs', { ...s, t: now - 4 * 3_600_000 })).toBeNull()
  })
})
