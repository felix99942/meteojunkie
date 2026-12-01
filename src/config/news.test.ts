import { describe, expect, it } from 'vitest'
import { agoLabel, allNews, articlesByEvent, levelLabel, mapNote, peakMs, whenLabel, type NewsDoc, type NewsEvent } from './news'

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
  it('mischt beide Quellen nach Stufe und Stärke, GDACS darf fehlen', () => {
    const doc = {
      forecast: { events: [{ ...base, id: 'f1', level: 1, score: 1.5 }, { ...base, id: 'f3', level: 3, score: 3 }] },
      gdacs: { events: [{ ...base, id: 'g2', source: 'gdacs', level: 2, score: 2 }] },
    } as unknown as NewsDoc
    expect(allNews(doc).map((e) => e.id)).toEqual(['f3', 'g2', 'f1'])
    expect(allNews({ ...doc, gdacs: null }).map((e) => e.id)).toEqual(['f3', 'f1'])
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

describe('articlesByEvent / agoLabel', () => {
  const art = (title: string, date: string, events: string[]) => ({ title, url: title, source: 'X', lang: 'de' as const, date, cats: [], events })
  it('hängt Schlagzeilen an bekannte Ereignisse, neueste zuerst, und übergeht unbekannte Ids', () => {
    const doc = {
      forecast: { events: [{ ...base, id: 'a' }] },
      gdacs: null,
      articles: { articles: [art('alt', '2026-12-01T08:00Z', ['a']), art('neu', '2026-12-01T12:00Z', ['a', 'weg'])] },
    } as unknown as NewsDoc
    const m = articlesByEvent(doc)
    expect(m.get('a')?.map((x) => x.title)).toEqual(['neu', 'alt'])
    expect(m.has('weg')).toBe(false)
  })
  it('nennt das Alter in Minuten, Stunden oder Tagen', () => {
    const now = Date.UTC(2026, 11, 1, 12)
    expect(agoLabel('2026-12-01T11:20Z', now)).toBe('vor 40 min')
    expect(agoLabel('2026-12-01T07:00Z', now)).toBe('vor 5 h')
    expect(agoLabel('2026-11-28T12:00Z', now)).toBe('vor 3 Tagen')
  })
})
