// Wetternews laden (news/events.json, erzeugt von scripts/news-ingest.py im
// Deploy, ausgeliefert aus R2). Eine kleine Datei (~20 KB), frisch je Abruf.

import type { NewsDoc } from '../config/news'

const URL = `${import.meta.env.BASE_URL}news/events.json`

export async function loadNews(): Promise<NewsDoc> {
  const r = await fetch(URL, { cache: 'no-cache' })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return (await r.json()) as NewsDoc
}
