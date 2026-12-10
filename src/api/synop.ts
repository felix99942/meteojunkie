// Weltweite SYNOP-Meldungen (statisches Asset aus `scripts/synop-ingest.py`).
import type { SynopData } from '../config/synop'

export async function loadSynop(): Promise<SynopData | null> {
  const res = await fetch(`${import.meta.env.BASE_URL}synop/latest.json`, { cache: 'no-cache' })
  // Lokal ohne Ingest liefert Vite index.html — „keine Meldungen", kein Fehler
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null
  return (await res.json()) as SynopData
}
