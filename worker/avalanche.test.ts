import { afterEach, describe, expect, it, vi } from 'vitest'
import { updateAvalancheStations } from './avalanche'
import { LAWIS_KEY, LAWIS_SOURCES, type LawisFile } from '../src/config/lawis'
import type { R2BucketLike } from './r2'

const NOW = Date.parse('2026-12-16T11:00:00Z')
const feat = (name: string, lon: number) => ({
  geometry: { coordinates: [lon, 47, 2000] },
  properties: { name, shortName: name, operator: 'LWD', date: '2026-12-16T10:30:00Z', HS: 0.5 },
})

function bucket(initial?: LawisFile) {
  const store = new Map<string, string>(initial ? [[LAWIS_KEY, JSON.stringify(initial)]] : [])
  const b = {
    get: async (k: string) => (store.has(k) ? { text: async () => store.get(k)! } : null),
    put: async (k: string, v: string) => void store.set(k, v),
  } as unknown as R2BucketLike
  return { b, read: () => JSON.parse(store.get(LAWIS_KEY) ?? 'null') as LawisFile | null }
}

afterEach(() => vi.unstubAllGlobals())

describe('updateAvalancheStations', () => {
  it('führt alle Quellen zusammen und hält eine ausgefallene mit ihrem letzten Stand', async () => {
    const failing = LAWIS_SOURCES[1]
    const old: LawisFile = {
      generated: '',
      sources: {},
      stations: [{ id: `${failing.id}:ALT`, name: 'Alt', op: 'LWD', src: failing.id, lat: 46, lon: 10, z: 1, t: NOW - 3_600_000, v: { hs: 40 } }],
    }
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === failing.url) return new Response('', { status: 503 })
      const i = LAWIS_SOURCES.findIndex((s) => s.url === url)
      return Response.json({ features: [feat(`S${i}`, 11 + i * 0.1)] })
    })
    const { b, read } = bucket(old)
    await updateAvalancheStations(b, NOW)
    const f = read()!
    expect(f.stations).toHaveLength(LAWIS_SOURCES.length)
    expect(f.stations.find((s) => s.name === 'Alt')?.v.hs).toBe(40)
    expect(f.sources[failing.id]).toBe('HTTP 503')
  })
  it('lässt die Datei stehen, wenn keine Quelle antwortet', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
    const { b, read } = bucket()
    await expect(updateAvalancheStations(b, NOW)).rejects.toThrow('keine Quelle')
    expect(read()).toBeNull()
  })
})
