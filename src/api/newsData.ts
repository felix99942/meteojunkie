// Wetternews laden (news/forecast.json, gdacs.json und articles.json, erzeugt von
// scripts/news-ingest.py im Deploy, ausgeliefert aus R2). Kleine Dateien, frisch
// je Abruf. Fehlen GDACS oder Nachrichten, zeigt die Liste trotzdem die Vorhersage.

import type { NewsArticlesDoc, NewsDoc, NewsForecastDoc, NewsGdacsDoc } from '../config/news'

const BASE = `${import.meta.env.BASE_URL}news/`

async function get<T>(name: string): Promise<T> {
  const r = await fetch(BASE + name, { cache: 'no-cache' })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return (await r.json()) as T
}

export async function loadNews(): Promise<NewsDoc> {
  const [forecast, gdacs, articles] = await Promise.all([
    get<NewsForecastDoc>('forecast.json'),
    get<NewsGdacsDoc>('gdacs.json').catch(() => null),
    get<NewsArticlesDoc>('articles.json').catch(() => null),
  ])
  return { forecast, gdacs, articles }
}
