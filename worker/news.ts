// Wetternews: GDACS-Meldungen und Nachrichten-Schlagzeilen im Cron des Workers
// (alle 10 Minuten) → R2 news/gdacs.json und news/articles.json.
//
// Warum hier und nicht mehr im Deploy: der Deploy läuft nur, wenn GitHub ihn startet,
// und GitHub lässt geplante Läufe stundenlang aus (gemessen 02.12.2026: 00:11 → 05:00
// UTC kein Lauf). Die Meldungen waren deshalb meist 1–2 h, in den Lücken 5 h und mehr
// alt. Die Modell-Extreme (news/forecast.json) bleiben im Deploy — sie werden aus den
// Wertebildern des ECMWF-Laufs gerechnet und ändern sich nur mit dem Lauf.
//
// PORTIERT AUS scripts/news-ingest.py (dort steht die Begründung jeder Regel: Filter,
// Wortgrenzen, Zuordnung). Das Skript kann lokal weiter alles erzeugen; im Deploy läuft
// es mit --no-gdacs --no-articles, sonst überschriebe es die frischeren Dateien hier.
// Ändert sich eine Regel, müssen BEIDE Fassungen mit.
//
// Ländernamen: worker/newsNames.json ist der Auszug `countries`/`aliases` aus
// scripts/data/news-places.json (der Test prüft, dass beide übereinstimmen).

import type { R2BucketLike } from './r2'
import NAMES from './newsNames.json'

const UA = 'meteojunkie-news/1.0' // der Guardian liefert 403 mit Browser-Kennung, 200 ohne
const GDACS_RSS = 'https://www.gdacs.org/xml/rss.xml'

type Aliases = Record<string, string[]>
const ALIASES: Aliases = NAMES.aliases
const COUNTRIES: Record<string, string> = NAMES.countries

// --- Minimaler XML-Leser ----------------------------------------------------
// Im Worker gibt es keinen DOMParser. Die Feeds sind flach (item/entry mit
// Kindelementen), dafür reicht ein Leser über reguläre Ausdrücke. Namensräume werden
// wie in Python (`tag.rsplit('}')`) ignoriert: `gdacs:eventtype` heisst `eventtype`.

const XML_ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const HTML_ENT: Record<string, string> = {
  ...XML_ENT,
  nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“',
  rdquo: '”', lsquo: '‘', rsquo: '’', sbquo: '‚', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä',
  Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á',
  ccedil: 'ç', deg: '°', euro: '€', shy: '',
}

function decodeEntities(s: string, table: Record<string, string>): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : m
    }
    return table[e] ?? m
  })
}

/** Textinhalt eines Elements: CDATA ausgepackt, XML-Entities aufgelöst. */
function xmlText(raw: string): string {
  const parts: string[] = []
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g
  let last = 0
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    parts.push(decodeEntities(raw.slice(last, m.index), XML_ENT), m[1])
    last = m.index + m[0].length
  }
  parts.push(decodeEntities(raw.slice(last), XML_ENT))
  return parts.join('')
}

interface XmlChild {
  attrs: string
  text: string | null
}

/** Direkte und verschachtelte Kindelemente eines Eintrags, nach lokalem Namen. */
function children(block: string): Map<string, XmlChild[]> {
  const out = new Map<string, XmlChild[]>()
  const re = /<([\w.-]+:)?([\w.-]+)(\s[^>]*?)?(\/>|>([\s\S]*?)<\/\1?\2\s*>)/g
  for (let m = re.exec(block); m; m = re.exec(block)) {
    const name = m[2]
    const list = out.get(name) ?? []
    list.push({ attrs: m[3] ?? '', text: m[4] === '/>' ? null : xmlText(m[5] ?? '') })
    out.set(name, list)
    // Verschachteltes (geo:Point → geo:lat) ebenfalls aufnehmen
    if (m[5] && m[5].includes('<') && !m[5].trimStart().startsWith('<![CDATA[')) {
      for (const [k, v] of children(m[5])) out.set(k, [...(out.get(k) ?? []), ...v])
    }
  }
  return out
}

function entries(xml: string): Map<string, XmlChild[]>[] {
  const out: Map<string, XmlChild[]>[] = []
  const re = /<(?:[\w.-]+:)?(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?\1>/g
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(children(m[2]))
  return out
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(attrs)
  return m ? decodeEntities(m[2] ?? m[3] ?? '', XML_ENT) : null
}

// --- Zeit ---------------------------------------------------------------------

const isoMinute = (t: number) => new Date(t).toISOString().slice(0, 16) + 'Z'

function parseDate(s: string): number | null {
  const t = Date.parse(s.trim())
  return Number.isFinite(t) ? t : null
}

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

// --- GDACS ----------------------------------------------------------------------

export interface NewsEventLite {
  id: string
  source: string
  hazard: string
  place?: string | null
  offshore?: boolean
  region?: string | null
  iso3?: string[]
  [k: string]: unknown
}

const GDACS_HAZARD: Record<string, string> = { TC: 'cyclone', FL: 'flood', DR: 'drought', WF: 'fire' }
const GDACS_LEVEL: Record<string, number> = { Green: 1, Orange: 2, Red: 3 }
const GDACS_KIND: Record<string, string> = { cyclone: 'Wirbelsturm', flood: 'Überschwemmung', drought: 'Dürre', fire: 'Waldbrand' }

/** Python `str.title()`: jedes Wort gross, der Rest klein. */
function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())
}

export function gdacsEvents(xml: string, now: number): NewsEventLite[] {
  const byName = new Map<string, string>()
  for (const [iso, names] of Object.entries(ALIASES)) for (const n of names) byName.set(n.toLowerCase(), iso)
  const out: NewsEventLite[] = []
  const seen = new Set<string>()
  for (const c of entries(xml)) {
    const txt = (k: string) => (c.get(k)?.[0]?.text ?? '').trim()
    const type = txt('eventtype')
    const latS = txt('lat')
    const lonS = txt('long')
    if (!type || !latS || !lonS) continue
    const hz = GDACS_HAZARD[type]
    const level = GDACS_LEVEL[txt('alertlevel')] ?? 1
    const key = `${type}-${txt('eventid')}`
    if (!hz || seen.has(key)) continue
    seen.add(key)
    const from = parseDate(txt('fromdate'))
    const to = parseDate(txt('todate'))
    const current = txt('iscurrent').toLowerCase() === 'true'
    // Abgelaufenes nur bis drei Tage danach; grüne Brände und Dürren sind Alltag
    if (!current && (to == null || to < now - 3 * 86400e3)) continue
    if (level === 1 && (hz === 'fire' || hz === 'drought')) continue
    // Englische Ländernamen des Feeds → ISO3, für die deutschen Namen
    const names = txt('country').split(',').map((n) => n.trim()).filter(Boolean)
    const isos: string[] = []
    for (const n of names) {
      const i = byName.get(n.toLowerCase())
      if (i && !isos.includes(i)) isos.push(i)
    }
    for (const x of txt('iso3').split(',')) {
      const i = x.trim()
      if (i && !isos.includes(i)) isos.push(i)
    }
    let countries = [...new Set(isos.map((i) => COUNTRIES[i] ?? i))]
    if (countries.length === 0 && txt('country')) countries = [txt('country')]
    const sevText = txt('severity')
    let km: number | null = null
    if (hz === 'cyclone') {
      const m = /(\d+)\s*km\/h/.exec(sevText)
      km = m ? parseInt(m[1], 10) : null
    }
    const land = countries.slice(0, 3).join(', ') + (countries.length > 3 ? ` und ${countries.length - 3} weitere` : '')
    const name = txt('eventname')
    let title: string
    if (hz === 'cyclone')
      title =
        `Tropischer Wirbelsturm ${name ? titleCase(name) : ''}`.trim() +
        (km ? `: Wind bis ${km} km/h` : '') +
        (land ? ` — ${land}` : '')
    else if (hz === 'flood') title = land ? `Überschwemmung: ${land}` : 'Überschwemmung'
    else if (hz === 'drought') title = land ? `Dürre: ${land}` : 'Dürre'
    else title = land ? `Waldbrand: ${land}` : 'Waldbrand'
    const r2 = (v: number) => Math.round(v * 100) / 100
    out.push({
      id: `gdacs-${key}`,
      source: 'gdacs',
      hazard: hz,
      kind: GDACS_KIND[hz],
      level,
      score: level + (km ?? 0) / 1000,
      headline: title,
      value: km,
      unit: km ? 'km/h' : null,
      lat: r2(parseFloat(latS)),
      lon: r2(parseFloat(lonS)),
      place: name || null,
      country: land || null,
      iso3: isos,
      layer: hz === 'cyclone' ? 'gust' : hz === 'flood' ? 'precipsum' : null,
      from: from != null ? isoMinute(from) : 'Z',
      to: to != null ? isoMinute(to) : 'Z',
      current,
      url: txt('link') || null,
      detail: sevText || null,
    })
  }
  out.sort((a, b) => (b.level as number) - (a.level as number) || (b.score as number) - (a.score as number))
  return out
}

// --- Nachrichten ------------------------------------------------------------------

export const FEEDS: [source: string, url: string, lang: 'de' | 'en', mode: 'all' | 'kw' | 'relief'][] = [
  ['The Guardian', 'https://www.theguardian.com/world/extreme-weather/rss', 'en', 'all'],
  ['BBC News', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'en', 'kw'],
  ['ReliefWeb', 'https://reliefweb.int/disasters/rss.xml', 'en', 'relief'],
  ['tagesschau', 'https://www.tagesschau.de/xml/rss2/', 'de', 'kw'],
  ['ORF', 'https://rss.orf.at/news.xml', 'de', 'kw'],
  ['SRF', 'https://www.srf.ch/news/bnf/rss/1646', 'de', 'kw'],
  ['ZDF', 'https://www.zdf.de/rss/zdf/nachrichten', 'de', 'kw'],
  ['Der Standard', 'https://www.derstandard.at/rss/wissenschaft', 'de', 'kw'],
  ['Der Spiegel', 'https://www.spiegel.de/wissenschaft/natur/index.rss', 'de', 'kw'],
]
const ARTICLE_DAYS = 4
const MAX_ARTICLES = 40
const SUMMARY_CHARS = 300

// JS kennt `\b`/`\w` nur für ASCII — „überschwemm" begänne dann nie an einer
// Wortgrenze. Deshalb Unicode-Buchstaben als Wortzeichen und Umschauen statt `\b`.
const W = '[\\p{L}\\p{N}_]'
const uword = (p: string) => new RegExp(`(?<!${W})(?:${p.replaceAll('\\w', W)})(?!${W})`, 'iu')

// Wörter: siehe ART_KW in scripts/news-ingest.py (Begründungen dort)
const ART_KW: Record<string, string> = {
  wet:
    'unwetter\\w*|hochwasser\\w*|überschwemm\\w*|überflut\\w*|flutkatastrophe|sturzflut\\w*|starkregen|dauerregen|' +
    'regenfälle|erdrutsch\\w*|mure|muren|murenabg\\w*|monsun\\w*|' +
    'floods?|flooding|flash floods?|heavy rain|torrential|downpours?|landslides?|mudslides?|monsoon\\w*|rainfall',
  storm:
    'orkan\\w*|sturmtief\\w*|sturmflut\\w*|sturmböen|sturmwarnung\\w*|sturmschäden|stürme|schwere[rn]? sturm|' +
    'sturm (?:in|über|an|sorgt|fegt|trifft|wütet|zieht)|hurrikan\\w*|taifun\\w*|zyklon\\w*|wirbelsturm\\w*|tornado\\w*|' +
    'gewitter\\w*|hagel\\w*|storms?|hurricanes?|typhoons?|cyclones?|tornado(?:es|s)?|gales?|windstorm',
  heat:
    'hitze\\w*|dürre\\w*|waldbr[aä]nd\\w*|buschfeuer\\w*|' +
    'heatwaves?|heat waves?|extreme heat|droughts?|wildfires?|bushfires?|forest fires?',
  cold:
    'kältewelle|kälteeinbruch|schneechaos|schneefall\\w*|schneesturm\\w*|blizzard\\w*|lawine\\w*|glätte|blitzeis|' +
    'frost\\w*|wintereinbruch|cold (?:snap|wave|spell)|heavy snow|snowfall|snowstorms?|blizzards?|avalanches?|freezing',
}
const ART_RE = Object.entries(ART_KW).map(([k, v]) => [k, uword(v)] as const)
const HAZARD_CATS: Record<string, string[]> = {
  rain: ['wet', 'storm'], flood: ['wet', 'storm'], snow: ['cold'], cold: ['cold'],
  heat: ['heat'], fire: ['heat'], drought: ['heat'],
  wind: ['storm'], low: ['storm', 'wet'], cyclone: ['storm', 'wet'],
}
const RELIEF_OK = /flood|drought|cyclone|storm|cold wave|heat wave|wild ?fire|landslide|snow|avalanche|tsunami/i
const COUNTRY_EXTRA: Record<string, string[]> = {
  USA: ['USA', 'US', 'U.S.', 'US-'], GBR: ['UK', 'Britain', 'Großbritannien'], RUS: ['Russia', 'Russland'],
}
const REGION_DE: Record<string, string[]> = {
  California: ['Kalifornien'], Bavaria: ['Bayern'], Bayern: ['Bavaria'], 'Lower Saxony': ['Niedersachsen'],
  Sicily: ['Sizilien'], Sardinia: ['Sardinien'], Tuscany: ['Toskana'], Catalonia: ['Katalonien'],
  Andalusia: ['Andalusien'], Brittany: ['Bretagne'], Normandy: ['Normandie'],
  Tyrol: ['Tirol'], Tirol: ['Tyrol'], Carinthia: ['Kärnten'], Styria: ['Steiermark'],
  'New South Wales': ['Neusüdwales'], Siberia: ['Sibirien'],
  Lombardy: ['Lombardei'], Piedmont: ['Piemont'], Crete: ['Kreta'],
}
const GENERIC_REGION =
  /^(?:(?:north|south|east|west|central|northern|southern|eastern|western|upper|lower|coast|capital|region|province|district|territory|islands?|new|great|greater|federal)\b[\s-]*)+$/i

export function articleCats(text: string): string[] {
  return ART_RE.filter(([, r]) => r.test(text)).map(([k]) => k)
}

export function teaser(desc: string): string {
  const t = decodeEntities(desc, HTML_ENT).replace(/\s+/g, ' ').trim()
  if (t.length <= SUMMARY_CHARS) return t
  const cut = t.slice(0, SUMMARY_CHARS)
  const sp = cut.lastIndexOf(' ')
  return (sp > 0 ? cut.slice(0, sp) : cut).replace(/[,;:–\- ]+$/, '') + ' …'
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const isUpper = (s: string) => s === s.toUpperCase() && s !== s.toLowerCase()

/** Siehe word_in in scripts/news-ingest.py. */
export function wordIn(name: string, text: string): boolean {
  if (isUpper(name) && name.length <= 4) return new RegExp(`(?<![\\p{L}\\p{N}_-])${esc(name)}(?!${W})`, 'u').test(text)
  if (name.length < 4) return false
  if (name.length >= 6) return text.includes(name) || text.includes(name[0].toLowerCase() + name.slice(1))
  return new RegExp(`(?<!${W})${esc(name)}(?!${W})`, 'u').test(text)
}

function eventNames(e: NewsEventLite): [string[], string[]] {
  const exact: string[] = []
  if (e.place && !e.offshore && e.place !== 'Landesinneres' && e.source === 'ecmwf') exact.push(e.place)
  if (e.region && !GENERIC_REGION.test(e.region)) exact.push(e.region, ...(REGION_DE[e.region] ?? []))
  const country: string[] = []
  for (const iso of e.iso3 ?? []) country.push(...(ALIASES[iso] ?? []), ...(COUNTRY_EXTRA[iso] ?? []))
  return [exact, country]
}

/** Siehe match_events in scripts/news-ingest.py. */
export function matchEvents(text: string, title: string, cats: string[], events: NewsEventLite[]): string[] {
  const want = new Set(cats.length ? cats : ['wet', 'storm', 'heat', 'cold'])
  const exact: string[] = []
  const byCountry: string[] = []
  for (const e of events) {
    if (!(HAZARD_CATS[e.hazard] ?? []).some((c) => want.has(c))) continue
    const [ex, co] = eventNames(e)
    if (ex.some((n) => wordIn(n, text))) exact.push(e.id)
    else if (co.some((n) => wordIn(n, title))) byCountry.push(e.id)
  }
  if (exact.length) return exact
  if (byCountry.length === 1) return byCountry
  const reported = byCountry.filter((i) => i.startsWith('gdacs-'))
  return reported.length === 1 ? reported : []
}

export interface FeedItem {
  title: string
  url: string
  date: number | null
  text: string
  summary: string
}

/** RSS 2.0, RSS 1.0/RDF (ORF) und Atom → Einträge. */
export function parseFeed(xml: string): FeedItem[] {
  const out: FeedItem[] = []
  for (const c of entries(xml)) {
    const title = (c.get('title')?.[0]?.text ?? '').trim()
    const link = c.get('link')
    let url = ''
    if (link) {
      const alt = link.find((l) => (attr(l.attrs, 'rel') ?? 'alternate') === 'alternate') ?? link[0]
      url = ((alt.text ?? '').trim() || attr(alt.attrs, 'href') || '').trim()
    }
    let desc = ''
    for (const k of ['description', 'summary', 'encoded']) {
      const t = c.get(k)?.[0]?.text
      if (t) {
        desc = t.replace(/<[^>]+>/g, ' ')
        break
      }
    }
    let date: number | null = null
    for (const k of ['pubDate', 'date', 'updated', 'published']) {
      const t = c.get(k)?.[0]?.text
      if (t) {
        date = parseDate(t)
        break
      }
    }
    if (title && url) out.push({ title, url, date, text: `${title} ${desc}`, summary: teaser(desc) })
  }
  return out
}

export interface Article {
  title: string
  url: string
  source: string
  lang: string
  date: string
  cats: string[]
  summary: string
  events: string[]
}

export function selectArticles(
  feeds: { source: string; lang: string; mode: string; items: FeedItem[] }[],
  events: NewsEventLite[],
  now: number,
): Article[] {
  const found: (Article & { t: number; text: string })[] = []
  for (const { source, lang, mode, items } of feeds) {
    const days = mode === 'relief' ? 21 : ARTICLE_DAYS
    for (const it of items) {
      if (it.date == null || it.date < now - days * 86400e3) continue
      // Gefiltert wird am TITEL (Begründung im Python-Skript)
      let cats = articleCats(it.title)
      if (mode === 'relief') {
        if (!RELIEF_OK.test(it.title)) continue
        if (!cats.length) cats = articleCats(it.title.replace('Flash Floods', 'floods'))
      } else if (mode === 'kw' && !cats.length) continue
      found.push({
        title: it.title, url: it.url, source, lang, date: isoMinute(it.date), cats,
        summary: it.summary, events: [], t: it.date, text: it.text,
      })
    }
  }
  // Dieselbe Meldung kommt über mehrere Feeds — nach Link entdoppeln (die neueste gewinnt)
  const uniq = new Map<string, (typeof found)[number]>()
  for (const a of found.sort((x, y) => x.t - y.t)) uniq.set(a.url, a)
  return [...uniq.values()]
    .sort((x, y) => y.t - x.t)
    .slice(0, MAX_ARTICLES)
    .map(({ t: _t, text, ...a }) => ({ ...a, events: matchEvents(text, a.title, a.cats, events) }))
}

// --- Lauf -------------------------------------------------------------------------

async function readJson<T>(bucket: R2BucketLike, key: string): Promise<T | null> {
  const obj = await bucket.get(key)
  if (!obj || !('text' in obj)) return null
  try {
    return JSON.parse(await obj.text()) as T
  } catch {
    return null
  }
}

const put = (bucket: R2BucketLike, key: string, doc: unknown) =>
  bucket.put(key, JSON.stringify(doc), { httpMetadata: { contentType: 'application/json' } })

export async function updateNews(bucket: R2BucketLike, now = Date.now()): Promise<string> {
  const stamp = new Date(now).toISOString().slice(0, 19) + 'Z'
  // GDACS antwortet mal in 1 s, mal in einer Minute — Wartezeit kostet hier keine CPU
  const [gdacsXml, forecast, oldGdacs, ...feedRes] = await Promise.all([
    fetchText(GDACS_RSS, 60_000).catch(() => fetchText(GDACS_RSS, 60_000)).catch((e: unknown) => e as Error),
    readJson<{ events: NewsEventLite[] }>(bucket, 'news/forecast.json'),
    readJson<{ events: NewsEventLite[] }>(bucket, 'news/gdacs.json'),
    ...FEEDS.map(([, url]) => fetchText(url, 30_000).catch((e: unknown) => e as Error)),
  ])
  const log: string[] = []

  // gdacs.json NUR bei Erfolg — sonst bleibt der letzte Stand stehen
  let gdacs = oldGdacs?.events ?? []
  if (typeof gdacsXml === 'string') {
    gdacs = gdacsEvents(gdacsXml, now)
    await put(bucket, 'news/gdacs.json', { generated: stamp, events: gdacs })
    log.push(`GDACS ${gdacs.length}`)
  } else log.push(`GDACS nicht erreichbar (${gdacsXml.message}), alter Stand bleibt`)

  const feeds: { source: string; lang: string; mode: string; items: FeedItem[] }[] = []
  const failed: string[] = []
  FEEDS.forEach(([source, , lang, mode], i) => {
    const r = feedRes[i]
    if (typeof r !== 'string') return failed.push(`${source}: ${r.message}`)
    try {
      feeds.push({ source, lang, mode, items: parseFeed(r) })
    } catch (e) {
      failed.push(`${source}: ${e}`)
    }
  })
  if (feeds.length === 0) {
    log.push('kein Feed erreichbar, articles.json bleibt')
  } else {
    const arts = selectArticles(feeds, [...(forecast?.events ?? []), ...gdacs], now)
    await put(bucket, 'news/articles.json', { generated: stamp, feeds: FEEDS.map((f) => f[0]), articles: arts })
    log.push(`Nachrichten ${arts.length} aus ${feeds.length}/${FEEDS.length} Feeds, ${arts.filter((a) => a.events.length).length} zugeordnet`)
  }
  if (failed.length) log.push(`Feeds gescheitert: ${failed.join('; ')}`)
  return `Wetternews: ${log.join(' · ')}`
}
