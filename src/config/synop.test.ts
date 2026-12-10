import { describe, expect, it } from 'vitest'
import { quantizeCell, synopTerm, synopWxCode, synopWxLabel, thinStations } from './synop'
import type { SynopStation } from './synop'
import { wxClass } from './wmo'

describe('synopWxCode', () => {
  it('trennt Beobachter- (4677) und Automatenschlüssel (4680)', () => {
    expect(wxClass(synopWxCode(95)!)).toBe('thunder')
    expect(wxClass(synopWxCode(195)!)).toBe('thunder')
    // 61 und 161 sind beide leichter Regen, 71 und 171 Schnee
    expect(wxClass(synopWxCode(61)!)).toBe('rain')
    expect(wxClass(synopWxCode(161)!)).toBe('rain')
    expect(wxClass(synopWxCode(171)!)).toBe('snow')
    // 4677: 45 ist Nebel; 4680: 145 ist fester Niederschlag (Schnee)
    expect(wxClass(synopWxCode(45)!)).toBe('fog')
    expect(wxClass(synopWxCode(145)!)).toBe('snow')
    expect(wxClass(synopWxCode(85)!)).toBe('snowshowers')
    expect(wxClass(synopWxCode(181)!)).toBe('showers')
  })

  it('gibt für Erscheinungen ohne Symbol null', () => {
    for (const ww of [0, 1, 2, 3, 5, 18, 31, 100, 103, 104, 118]) expect(synopWxCode(ww)).toBeNull()
  })

  it('liefert für jeden Schlüssel 0–199 einen Code oder null, nie undefined', () => {
    for (let ww = 0; ww <= 199; ww++) {
      const c = synopWxCode(ww)
      expect(c === null || Number.isFinite(c)).toBe(true)
      expect(synopWxLabel(ww)).toBeTruthy()
    }
  })

  it('kennzeichnet Wetter der letzten Stunde', () => {
    expect(synopWxLabel(25)).toContain('letzten Stunde')
    expect(synopWxLabel(80)).not.toContain('letzten Stunde')
  })
})

describe('thinStations', () => {
  const st = (id: string, lat: number, lon: number): SynopStation => ({ id, t: '2026-12-10T12:00Z', lat, lon })

  it('stuft die Zellgröße in Zweierpotenzen', () => {
    expect(quantizeCell(1)).toBe(1)
    expect(quantizeCell(1.1)).toBe(1)
    expect(quantizeCell(1.5)).toBe(2)
    expect(quantizeCell(0.3)).toBe(0.25)
  })

  it('wählt je Zelle unabhängig von der Reihenfolge dieselbe Station', () => {
    const list = [st('11035', 48.25, 16.36), st('11034', 48.2, 16.4), st('11036', 48.1, 16.6), st('10865', 48.16, 11.54)]
    const a = thinStations(list, 1.2, () => true).map((s) => s.id).sort()
    const b = thinStations([...list].reverse(), 1.2, () => true).map((s) => s.id).sort()
    expect(a).toEqual(b)
    expect(a).toHaveLength(2)
  })

  it('lässt Stationen ohne Wert aus', () => {
    const list = [st('1', 10, 10), st('2', 10.1, 10.1)]
    expect(thinStations(list, 1, (s) => s.id === '2').map((s) => s.id)).toEqual(['2'])
  })
})

describe('synopTerm', () => {
  const st = (id: string, t: string, extra: Partial<SynopStation> = {}): SynopStation => ({ id, t, lat: 0, lon: 0, T: 1, ...extra })
  it('nimmt den jüngsten Termin mit genug Stationen, nicht den häufigsten', () => {
    const list = [
      ...Array.from({ length: 20 }, (_, i) => st(`a${i}`, '2026-12-10T12:00Z')),
      ...Array.from({ length: 8 }, (_, i) => st(`b${i}`, '2026-12-10T15:00Z')),
      st('c', '2026-12-10T16:00Z'),
    ]
    expect(new Date(synopTerm(list, 'T')!).toISOString()).toBe('2026-12-10T15:00:00.000Z')
  })
  it('beim Niederschlag zählt das Ende der Summe', () => {
    const list = [st('a', '2026-12-10T15:00Z', { rr: { '6': [1, '2026-12-10T12:00Z'] } })]
    expect(new Date(synopTerm(list, 'rr6')!).toISOString()).toBe('2026-12-10T12:00:00.000Z')
    expect(synopTerm(list, 'rr24')).toBeNull()
  })
})
