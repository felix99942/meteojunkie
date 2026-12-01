import { describe, expect, it } from 'vitest'
import { levelLabel, mapNote, peakMs, splitNews, whenLabel, type NewsDoc, type NewsEvent } from './news'

const base: NewsEvent = {
  id: 'x',
  source: 'ecmwf',
  hazard: 'rain',
  kind: 'Starkregen',
  level: 2,
  score: 2.1,
  headline: 'Da Nang (Vietnam): bis 233 mm Regen in 24 Stunden',
  value: 233,
  unit: 'mm',
  lat: 16,
  lon: 108,
  place: 'Da Nang',
  country: 'Vietnam',
  layer: 'precipsum',
  valid: '2026-12-03T06:00Z',
  from: '2026-12-03T00:00Z',
  to: '2026-12-04T00:00Z',
  days: [{ date: '2026-12-03', value: 233 }],
}

describe('whenLabel', () => {
  it('nennt einen Vorhersagetag mit Wochentag', () => {
    expect(whenLabel(base)).toBe('Do 03.12.')
  })
  it('fasst mehrere Tage im selben Monat zusammen', () => {
    expect(whenLabel({ ...base, days: [{ date: '2026-12-03', value: 1 }, { date: '2026-12-05', value: 2 }] })).toBe('Do 03.–Sa 05.12.')
  })
  it('schreibt über den Monatswechsel beide Monate aus', () => {
    expect(whenLabel({ ...base, days: [{ date: '2026-11-30', value: 1 }, { date: '2026-12-01', value: 2 }] })).toBe('Mo 30.11.–Di 01.12.')
  })
  it('zeigt eine laufende GDACS-Meldung als „seit"', () => {
    expect(whenLabel({ ...base, source: 'gdacs', days: undefined, current: true, from: '2026-11-22T01:00Z' })).toBe('seit 22.11.')
  })
  it('zeigt eine beendete GDACS-Meldung als Zeitraum', () => {
    expect(whenLabel({ ...base, source: 'gdacs', days: undefined, current: false, from: '2026-11-22T01:00Z', to: '2026-11-30T01:00Z' })).toBe('22.11.–30.11.')
  })
})

describe('levelLabel / peakMs / splitNews', () => {
  it('benennt die Stufe je Quelle', () => {
    expect(levelLabel(base)).toBe('stark')
    expect(levelLabel({ ...base, source: 'gdacs', level: 3 })).toBe('GDACS rot')
  })
  it('liest die Gültigkeit im Format der Datei (ohne Sekunden)', () => {
    expect(peakMs(base)).toBe(Date.UTC(2026, 11, 3, 6))
    expect(peakMs({ ...base, valid: undefined })).toBeNull()
  })
  it('trennt Vorhersage und Meldungen und behält die Reihenfolge', () => {
    const doc = {
      events: [
        { ...base, id: 'a', source: 'gdacs' },
        { ...base, id: 'b' },
        { ...base, id: 'c', source: 'gdacs' },
      ],
    } as NewsDoc
    const s = splitNews(doc)
    expect(s.forecast.map((e) => e.id)).toEqual(['b'])
    expect(s.reports.map((e) => e.id)).toEqual(['a', 'c'])
  })
})

describe('mapNote', () => {
  it('sagt bei Summen, dass die Karte seit Laufbeginn zählt', () => {
    expect(mapNote(base)).toMatch(/seit Laufbeginn/)
  })
  it('schweigt bei GDACS', () => {
    expect(mapNote({ ...base, source: 'gdacs' })).toBeNull()
  })
})
