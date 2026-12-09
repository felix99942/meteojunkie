import { describe, expect, it } from 'vitest'
import { aviationProxy, upstreamUrl } from './aviation'

const q = (s: string) => new URLSearchParams(s)

describe('upstreamUrl', () => {
  it('bildet die erlaubten Endpunkte ab und erzwingt JSON', () => {
    expect(upstreamUrl('api/avwx/metar', q('bbox=45,5,51,18'))).toBe(
      'https://aviationweather.gov/api/data/metar?bbox=45%2C5%2C51%2C18&format=json',
    )
    expect(upstreamUrl('api/avwx/isigmet', q('format=xml'))).toBe('https://aviationweather.gov/api/data/isigmet?format=json')
  })

  it('sortiert die Parameter, damit dieselbe Abfrage denselben Cache trifft', () => {
    expect(upstreamUrl('api/avwx/metar', q('ids=LOWS&bbox=1,2,3,4'))).toBe(upstreamUrl('api/avwx/metar', q('bbox=1,2,3,4&ids=LOWS')))
  })

  it('lässt fremde Endpunkte, Parameter und Zeichen nicht durch', () => {
    expect(upstreamUrl('api/avwx/pirep', q(''))).toBeNull()
    expect(upstreamUrl('api/avwx/../metar', q(''))).toBeNull()
    expect(upstreamUrl('api/avwx/constructor', q(''))).toBeNull()
    expect(upstreamUrl('api/avwx/metar', q('ids=LOWS&evil=1'))).toBe('https://aviationweather.gov/api/data/metar?ids=LOWS&format=json')
    expect(upstreamUrl('api/avwx/metar', q('ids=LOWS%26x%3D1'))).toBeNull()
  })
})

describe('aviationProxy', () => {
  const memCache = () => {
    const m = new Map<string, Response>()
    return {
      m,
      match: async (r: Request) => m.get(r.url)?.clone(),
      put: async (r: Request, res: Response) => void m.set(r.url, res),
    }
  }

  it('holt einmal und beantwortet die Wiederholung aus dem Cache', async () => {
    const cache = memCache()
    let calls = 0
    const fetchFn = (async () => {
      calls++
      return new Response('[{"icaoId":"LOWS"}]', { status: 200 })
    }) as unknown as typeof fetch
    const pending: Promise<unknown>[] = []
    const r1 = await aviationProxy(new Request('https://x/api/avwx/metar?ids=LOWS'), cache, (p) => pending.push(p), fetchFn)
    await Promise.all(pending)
    const r2 = await aviationProxy(new Request('https://x/api/avwx/metar?ids=LOWS'), cache, () => {}, fetchFn)
    expect(await r1.json()).toEqual([{ icaoId: 'LOWS' }])
    expect(await r2.json()).toEqual([{ icaoId: 'LOWS' }])
    expect(calls).toBe(1)
  })

  it('gibt „keine Meldungen" (204) als leere Liste weiter und cacht Fehler nicht', async () => {
    const cache = memCache()
    const empty = await aviationProxy(new Request('https://x/api/avwx/isigmet'), cache, () => {}, (async () =>
      new Response(null, { status: 204 })) as unknown as typeof fetch)
    expect(await empty.json()).toEqual([])
    const err = await aviationProxy(new Request('https://x/api/avwx/taf?ids=LOWW'), cache, () => {}, (async () =>
      new Response('x', { status: 500 })) as unknown as typeof fetch)
    expect(err.status).toBe(502)
    expect([...cache.m.keys()].some((k) => k.includes('taf'))).toBe(false)
  })

  it('entpackt die weltweite METAR-Sammeldatei', async () => {
    const csv = 'raw_text,station_id\n"METAR LOWS 091650Z 27006KT CAVOK 05/01 Q1016",LOWS\n'
    const gz = await new Response(new Blob([csv]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
    let asked = ''
    const res = await aviationProxy(new Request('https://x/api/avwx/metars-all'), memCache(), () => {}, (async (u: string) => {
      asked = u
      return new Response(gz, { headers: { 'content-type': 'application/octet-stream' } })
    }) as unknown as typeof fetch)
    expect(asked).toBe('https://aviationweather.gov/data/cache/metars.cache.csv.gz')
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(await res.text()).toBe(csv)
  })
})
