import { describe, expect, it } from 'vitest'
import { candidateRuns, decide, deployFinished, MAX_TRIES, RETRY_MS, runId } from './deployTrigger'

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

describe('Wiederholung, sobald der Deploy fertig ist', () => {
  const now = T('2026-12-08T07:35:00Z')
  const state = { key: 'ecmwf-ifs=2026120800', tries: 1, last: now }
  const min = 60 * 1000

  it('wiederholt sofort, wenn der ausgelöste Deploy durch ist (nicht erst nach RETRY_MS)', () => {
    expect(decide(['ecmwf-ifs=2026120800'], state, now + 40 * min, true)).toEqual({
      dispatch: true,
      state: { key: 'ecmwf-ifs=2026120800', tries: 2, last: now + 40 * min },
    })
  })
  it('auch fertig nicht über MAX_TRIES hinaus', () => {
    expect(decide(['ecmwf-ifs=2026120800'], { ...state, tries: MAX_TRIES }, now + 40 * min, true).dispatch).toBe(false)
  })
  it('deployFinished: abgeschlossener Lauf nach dem Auslösen, keiner offen', () => {
    const runs = [
      { status: 'completed', created_at: '2026-12-08T07:35:56Z' },
      { status: 'completed', created_at: '2026-12-08T06:46:05Z' },
    ]
    expect(deployFinished(runs, now)).toBe(true)
  })
  it('deployFinished: nicht, solange ein Lauf wartet oder läuft', () => {
    expect(deployFinished([{ status: 'in_progress', created_at: '2026-12-08T07:35:56Z' }], now)).toBe(false)
    expect(
      deployFinished(
        [
          { status: 'queued', created_at: '2026-12-08T07:36:00Z' },
          { status: 'completed', created_at: '2026-12-08T07:30:00Z' },
        ],
        now,
      ),
    ).toBe(false)
  })
  it('deployFinished: Läufe von VOR dem Auslösen zählen nicht', () => {
    expect(deployFinished([{ status: 'completed', created_at: '2026-12-08T07:20:00Z' }], now)).toBe(false)
  })
})

describe('candidateRuns im 6-h-Takt (0,1° mit 06/18 UTC)', () => {
  it('nimmt nachmittags den 06-UTC-Lauf, davor den 00-UTC-Lauf', () => {
    expect(candidateRuns(T('2026-12-08T14:35:00Z'), 6).map(runId)).toEqual(['2026120812', '2026120806'])
    expect(candidateRuns(T('2026-12-08T03:00:00Z'), 6).map(runId)).toEqual(['2026120800', '2026120718'])
  })
})
