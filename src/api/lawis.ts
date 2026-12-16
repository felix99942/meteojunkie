// Lawinenstationen (config/lawis.ts) aus R2, von worker/avalanche.ts alle 10 Minuten
// geschrieben. Lokal: `npm run ingest:lawis` legt dieselbe Datei nach public/tawes/.

import { LAWIS_KEY, type LawisFile } from '../config/lawis'

export async function loadLawis(force = false): Promise<LawisFile | null> {
  const r = await fetch(`${import.meta.env.BASE_URL}${LAWIS_KEY}`, { cache: force ? 'no-cache' : 'default' }).catch(() => null)
  if (!r?.ok) return null
  try {
    const f = (await r.json()) as LawisFile
    return Array.isArray(f.stations) ? f : null
  } catch {
    return null
  }
}
