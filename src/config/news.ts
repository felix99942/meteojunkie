// Wetternews der Modellkarten: Extremereignisse aus dem ECMWF-Lauf und
// GDACS-Meldungen. Erzeugt von scripts/news-ingest.py → news/events.json; hier
// nur Typen, Darstellung und reine Hilfsfunktionen (Tests in news.test.ts).

import type { GlobeVarId } from './globe'

export type NewsHazard = 'rain' | 'snow' | 'wind' | 'heat' | 'cold' | 'low' | 'cyclone' | 'flood' | 'drought' | 'fire'

export interface NewsEvent {
  id: string
  source: 'ecmwf' | 'gdacs'
  hazard: NewsHazard
  /** Kategorie auf Deutsch („Starkregen") */
  kind: string
  /** 1–3: Stufe der Schwelle bzw. GDACS grün/orange/rot */
  level: number
  score: number
  headline: string
  value: number | null
  unit: string | null
  lat: number
  lon: number
  place: string | null
  country: string | null
  offshore?: boolean
  /** Größe der Modellkarten, die zum Ereignis passt */
  layer: GlobeVarId | null
  /** Gültigkeit des Spitzenwerts (nur Vorhersage), ISO UTC */
  valid?: string
  from: string
  to: string
  days?: { date: string; value: number }[]
  /** nur GDACS */
  current?: boolean
  url?: string | null
  detail?: string | null
}

/** news/forecast.json */
export interface NewsForecastDoc {
  generated: string
  forecast: { model: string; runId: string; run: string; thresholds: Record<string, number[]> }
  events: NewsEvent[]
}

/** news/gdacs.json — nur bei erfolgreichem Abruf geschrieben, kann also älter sein */
export interface NewsGdacsDoc {
  generated: string
  events: NewsEvent[]
}

/** Eine Schlagzeile aus einem RSS-Feed — nur Titel, Quelle, Zeit und Link */
export interface NewsArticle {
  title: string
  url: string
  source: string
  lang: 'de' | 'en'
  /** ISO UTC ohne Sekunden */
  date: string
  cats: string[]
  /** Ids der Ereignisse, zu denen die Schlagzeile passt (Ort/Region, sonst eindeutiges Land) */
  events: string[]
  /** Anreißtext aus dem Feed (~300 Zeichen), leer wenn der Feed keinen hat; fehlt in älteren Dateien */
  summary?: string
}

/** news/articles.json — nur geschrieben, wenn mindestens ein Feed erreichbar war */
export interface NewsArticlesDoc {
  generated: string
  feeds: string[]
  articles: NewsArticle[]
}

/** Was die Liste zeigt: alle Dateien, GDACS und Nachrichten dürfen fehlen */
export interface NewsDoc {
  forecast: NewsForecastDoc
  gdacs: NewsGdacsDoc | null
  articles: NewsArticlesDoc | null
}

/**
 * Schlagzeilen je Ereignis, neueste zuerst. Nur Ereignisse, die es im geladenen Stand gibt —
 * articles.json kann aus einem anderen Lauf stammen als forecast.json.
 */
export function articlesByEvent(doc: NewsDoc): Map<string, NewsArticle[]> {
  const known = new Set(allNews(doc).map((e) => e.id))
  const out = new Map<string, NewsArticle[]>()
  for (const a of doc.articles?.articles ?? []) {
    for (const id of a.events) {
      if (!known.has(id)) continue
      const list = out.get(id) ?? []
      list.push(a)
      out.set(id, list)
    }
  }
  for (const list of out.values()) list.sort((x, y) => y.date.localeCompare(x.date))
  return out
}

/** „vor 40 min", „vor 5 h", „vor 3 Tagen" — Schlagzeilen liest man nach ihrem Alter. */
export function agoLabel(iso: string, now: number): string {
  const t = Date.parse(iso.length === 17 ? iso.replace('Z', ':00Z') : iso)
  const min = Math.max(0, Math.round((now - t) / 60000))
  if (min < 60) return `vor ${min} min`
  const h = Math.round(min / 60)
  if (h < 36) return `vor ${h} h`
  const d = Math.round(h / 24)
  return `vor ${d} Tagen`
}

/** Alle Ereignisse für die Karte: Stufe zuerst, dann wie weit über der Schwelle. */
export function allNews(doc: NewsDoc): NewsEvent[] {
  return [...(doc.gdacs?.events ?? []), ...doc.forecast.events].sort((a, b) => b.level - a.level || b.score - a.score)
}

/** Farbe und Kurzzeichen je Art — Farbe trägt die Art, die Stufe der Ring. */
export const HAZARD_STYLE: Record<NewsHazard, { color: string; glyph: string }> = {
  rain: { color: '#4aa3ff', glyph: 'R' },
  snow: { color: '#d8ecff', glyph: 'S' },
  wind: { color: '#b38cff', glyph: 'W' },
  heat: { color: '#ff6a3d', glyph: 'H' },
  cold: { color: '#58d0e6', glyph: 'K' },
  low: { color: '#a7adb8', glyph: 'T' },
  cyclone: { color: '#ff4f9a', glyph: '@' },
  flood: { color: '#3478e0', glyph: 'Ü' },
  drought: { color: '#c9a24a', glyph: 'D' },
  fire: { color: '#ff9a1f', glyph: 'F' },
}

export const LEVEL_LABEL = ['', 'auffällig', 'stark', 'extrem'] as const
export const GDACS_LEVEL_LABEL = ['', 'grün', 'orange', 'rot'] as const

const WEEKDAY = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']

function dayLabel(iso: string): { wd: string; d: string; m: string } {
  const t = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso)
  return {
    wd: WEEKDAY[t.getUTCDay()],
    d: String(t.getUTCDate()).padStart(2, '0'),
    m: String(t.getUTCMonth() + 1).padStart(2, '0'),
  }
}

/**
 * Wann: bei der Vorhersage die betroffenen Tage („Mi 03.12." bzw. „Mi 03.–Fr 05.12."),
 * bei GDACS der Zeitraum („seit 22.11." solange aktiv, sonst „22.11.–30.11.").
 */
export function whenLabel(e: NewsEvent): string {
  if (e.source === 'ecmwf' && e.days?.length) {
    const a = dayLabel(e.days[0].date)
    const b = dayLabel(e.days[e.days.length - 1].date)
    if (e.days.length === 1) return `${a.wd} ${a.d}.${a.m}.`
    return a.m === b.m ? `${a.wd} ${a.d}.–${b.wd} ${b.d}.${b.m}.` : `${a.wd} ${a.d}.${a.m}.–${b.wd} ${b.d}.${b.m}.`
  }
  const a = dayLabel(e.from)
  if (e.current) return `seit ${a.d}.${a.m}.`
  const b = dayLabel(e.to)
  return `${a.d}.${a.m}.–${b.d}.${b.m}.`
}

/** Stufe als Wort — bei GDACS die Ampel des Warnsystems, sonst die eigene Schwelle. */
export function levelLabel(e: NewsEvent): string {
  return e.source === 'gdacs' ? `GDACS ${GDACS_LEVEL_LABEL[e.level] ?? ''}` : LEVEL_LABEL[e.level] ?? ''
}

/** Gültigkeit des Spitzenwerts in ms, oder null (GDACS, ältere Dateien). */
export function peakMs(e: NewsEvent): number | null {
  if (!e.valid) return null
  const t = Date.parse(e.valid.endsWith('Z') && e.valid.length === 17 ? e.valid.replace('Z', ':00Z') : e.valid)
  return Number.isFinite(t) ? t : null
}


/**
 * Hinweis zur Karte beim gewählten Ereignis: die Modellkarten führen keine 24-h-Summe,
 * gezeigt wird die Summe SEIT LAUFBEGINN bis zum Ende des Tages — sie ist also mindestens
 * so groß wie die gemeldete Tagesmenge. Ohne den Satz sähe die Karte nach Widerspruch aus.
 */
export function mapNote(e: NewsEvent): string | null {
  if (e.source !== 'ecmwf') return null
  if (e.hazard === 'rain') return 'Karte: Niederschlag seit Laufbeginn bis Tagesende (enthält die Tagesmenge)'
  if (e.hazard === 'snow') return 'Karte: Neuschnee seit Laufbeginn bis Tagesende (enthält die Tagesmenge)'
  if (e.hazard === 'wind' || e.hazard === 'heat' || e.hazard === 'cold' || e.hazard === 'low') return 'Karte: Termin des Spitzenwerts'
  return null
}
