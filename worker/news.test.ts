import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import NAMES from './newsNames.json'
import { articleCats, gdacsEvents, matchEvents, parseFeed, teaser, wordIn } from './news'

// Die Regeln sind aus scripts/news-ingest.py portiert; beim Umzug (2026-12-02) lieferten
// beide Fassungen auf denselben live geholten Feeds Feld für Feld dasselbe.

describe('Wetternews im Worker', () => {
  it('Ländernamen stimmen mit scripts/data/news-places.json überein', () => {
    const src = JSON.parse(readFileSync(new URL('../scripts/data/news-places.json', import.meta.url), 'utf8'))
    expect(NAMES.countries).toEqual(src.countries)
    expect(NAMES.aliases).toEqual(src.aliases)
  })

  it('Wetterwörter mit UNICODE-Wortgrenzen', () => {
    expect(articleCats('Überschwemmungen in Spanien')).toEqual(['wet'])
    expect(articleCats('Hochwasserschäden in Kärnten')).toEqual(['wet'])
    // ohne Grenzen fand „rain" die Ukraine und „regen" den Regenwald
    expect(articleCats('Ukraine: Gespräche gehen weiter')).toEqual([])
    expect(articleCats('Der Regenwald schrumpft')).toEqual([])
    expect(articleCats('Politiker Sturm tritt zurück')).toEqual([])
  })

  it('Ortsnamen: Kürzel nur gross, lange Namen auch im Kompositum', () => {
    expect(wordIn('USA', 'Sturm über der USA-Ostküste')).toBe(true)
    expect(wordIn('US', 'let us go')).toBe(false)
    expect(wordIn('Peru', 'Regen in Perugia')).toBe(false)
    expect(wordIn('Peru', 'Floods in Peru')).toBe(true)
    expect(wordIn('Kalifornien', 'Südkalifornien wappnet sich')).toBe(true)
  })

  it('Zuordnung: eindeutiges Land, bei Mehrdeutigkeit gewinnt die GDACS-Meldung', () => {
    const ev = [
      { id: 'ecmwf-rain-1', source: 'ecmwf', hazard: 'rain', place: 'Cusco', iso3: ['PER'] },
      { id: 'gdacs-FL-2', source: 'gdacs', hazard: 'flood', place: null, iso3: ['PER'] },
    ]
    expect(matchEvents('Rivers overflow in Peru', 'Rivers overflow in Peru', ['wet'], ev)).toEqual(['gdacs-FL-2'])
    expect(matchEvents('Heavy rain near Cusco', 'Heavy rain near Cusco', ['wet'], ev)).toEqual(['ecmwf-rain-1'])
  })

  it('liest RSS mit CDATA und Atom-Links', () => {
    const rss = `<rss><channel><item><title><![CDATA[Hochwasser & Sturm]]></title><link>https://a.example/1</link>
      <description>&lt;p&gt;Text&amp;nbsp;hier&lt;/p&gt;</description><pubDate>Wed, 02 Dec 2026 07:31:12 GMT</pubDate></item></channel></rss>`
    expect(parseFeed(rss)).toEqual([
      { title: 'Hochwasser & Sturm', url: 'https://a.example/1', date: Date.parse('2026-12-02T07:31:12Z'), text: 'Hochwasser & Sturm  Text&nbsp;hier ', summary: 'Text hier' },
    ])
    const atom = `<feed><entry><title>Flood</title><link rel="enclosure" href="x.jpg"/><link href="https://b.example/2"/><updated>2026-12-02T08:00:00Z</updated></entry></feed>`
    expect(parseFeed(atom)[0].url).toBe('https://b.example/2')
    expect(teaser('a '.repeat(200)).endsWith(' …')).toBe(true)
  })

  it('GDACS: Länder deutsch, grüne Brände weg, Abgelaufenes nur drei Tage', () => {
    const item = (type: string, id: string, level: string, current: string, to: string) => `<item>
      <link>http://www.gdacs.org/report.aspx?eventtype=${type}&amp;eventid=${id}</link>
      <gdacs:iscurrent>${current}</gdacs:iscurrent><gdacs:eventtype>${type}</gdacs:eventtype><gdacs:eventid>${id}</gdacs:eventid>
      <gdacs:alertlevel>${level}</gdacs:alertlevel><gdacs:eventname>FUNG-WONG</gdacs:eventname>
      <gdacs:fromdate>Mon, 30 Nov 2026 00:00:00 GMT</gdacs:fromdate><gdacs:todate>${to}</gdacs:todate>
      <gdacs:country>Philippines</gdacs:country><gdacs:iso3>PHL</gdacs:iso3>
      <gdacs:severity unit="km/h" value="150">Typhoon (maximum wind speed of 150 km/h)</gdacs:severity>
      <geo:Point><geo:lat>14.123</geo:lat><geo:long>121.456</geo:long></geo:Point></item>`
    const now = Date.parse('2026-12-02T12:00:00Z')
    const xml = `<rss><channel>${item('TC', '1', 'Orange', 'true', 'Wed, 02 Dec 2026 00:00:00 GMT')}${item('WF', '2', 'Green', 'true', 'Wed, 02 Dec 2026 00:00:00 GMT')}${item('FL', '3', 'Red', 'false', 'Wed, 25 Nov 2026 00:00:00 GMT')}</channel></rss>`
    const ev = gdacsEvents(xml, now)
    expect(ev.map((e) => e.id)).toEqual(['gdacs-TC-1'])
    expect(ev[0]).toMatchObject({
      headline: 'Tropischer Wirbelsturm Fung-Wong: Wind bis 150 km/h — Philippinen',
      lat: 14.12, lon: 121.46, iso3: ['PHL'], level: 2, value: 150, from: '2026-11-30T00:00Z',
      url: 'http://www.gdacs.org/report.aspx?eventtype=TC&eventid=1',
    })
  })
})
