import { describe, expect, it } from 'vitest'
import { candidateRuns, decide, MAX_TRIES, RETRY_MS, runId } from './deployTrigger'

const T = (s: string) => Date.parse(s)

describe('runId / candidateRuns', () => {
  it('nimmt vormittags den 00-UTC-Lauf und davor den 12-UTC-Lauf von gestern', () => {
    expect(candidateRuns(T('2026-11-30T07:40:00Z')).map(runId)).toEqual(['2026113000', '2026112912'])
  })
  it('wechselt um 12 UTC auf den Lauf des Mittags', () => {
    expect(candidateRuns(T('2026-11-30T12:00:00Z')).map(runId)).toEqual(['2026113012', '2026113000'])
  })
})

describe('decide', () => {
  const now = T('2026-11-30T07:40:00Z')

  it('tut nichts ohne Rückstand', () => {
    expect(decide([], null, now)).toEqual({ dispatch: false, state: null })
  })
  it('löst einen neuen Rückstand sofort aus', () => {
    expect(decide(['ecmwf-ifs=2026113000'], null, now)).toEqual({
      dispatch: true,
      state: { key: 'ecmwf-ifs=2026113000', tries: 1, last: now },
    })
  })
  it('löst denselben Rückstand nicht im nächsten Cron erneut aus', () => {
    const state = { key: 'ecmwf-ifs=2026113000', tries: 1, last: now }
    expect(decide(['ecmwf-ifs=2026113000'], state, now + 10 * 60 * 1000).dispatch).toBe(false)
  })
  it('wiederholt nach RETRY_MS, wenn der Deploy den Rückstand nicht behoben hat', () => {
    const state = { key: 'ecmwf-ifs=2026113000', tries: 1, last: now }
    expect(decide(['ecmwf-ifs=2026113000'], state, now + RETRY_MS)).toEqual({
      dispatch: true,
      state: { key: 'ecmwf-ifs=2026113000', tries: 2, last: now + RETRY_MS },
    })
  })
  it('gibt nach MAX_TRIES auf', () => {
    const state = { key: 'ecmwf-ifs=2026113000', tries: MAX_TRIES, last: now }
    expect(decide(['ecmwf-ifs=2026113000'], state, now + 10 * RETRY_MS).dispatch).toBe(false)
  })
  it('löst sofort aus, wenn ein weiterer Rückstand dazukommt (0,1° rund 2 h später)', () => {
    const state = { key: 'ecmwf-ifs=2026113000', tries: 1, last: now }
    expect(decide(['ecmwf-ifs=2026113000', 'ecmwf-hres=2026113000'], state, now + 5 * 60 * 1000).dispatch).toBe(true)
  })
})
