import { describe, expect, it } from 'vitest'
import { IDLE_MIN, MAX_AGE_H, MIN_GAP_MIN, quietNow, staleReason } from './staleReload'

const H = 3_600_000
const MIN = 60_000
// 10.12.2026 08:00 UTC
const T0 = Date.UTC(2026, 11, 10, 8)

describe('staleReason', () => {
  const base = { loadedAt: T0, now: T0 + MIN, builtCommit: 'abc1234', deployedCommit: 'abc1234' }

  it('frische Seite mit gleichem Stand ist nicht veraltet', () => {
    expect(staleReason(base)).toBeNull()
  })

  it('neuer ausgelieferter Stand', () => {
    expect(staleReason({ ...base, deployedCommit: 'def5678' })).toBe('build')
  })

  it('ohne Antwort von build.json wird kein neuer Stand angenommen', () => {
    expect(staleReason({ ...base, deployedCommit: null })).toBeNull()
  })

  it('ein Build ohne Git-Kennung lädt nicht wegen des Stands neu (sonst immer)', () => {
    expect(staleReason({ ...base, builtCommit: 'unbekannt', deployedCommit: 'def5678' })).toBeNull()
  })

  it('UTC-Tageswechsel, auch nach nur wenigen Stunden', () => {
    const late = Date.UTC(2026, 11, 10, 23, 30)
    expect(staleReason({ ...base, loadedAt: late, now: late + 1 * H })).toBe('day')
  })

  it(`älter als ${MAX_AGE_H} h am selben Tag`, () => {
    const early = Date.UTC(2026, 11, 10, 1)
    expect(staleReason({ ...base, loadedAt: early, now: early + MAX_AGE_H * H - MIN })).toBeNull()
    expect(staleReason({ ...base, loadedAt: early, now: early + MAX_AGE_H * H })).toBe('age')
  })
})

describe('quietNow', () => {
  const now = T0 + 12 * H

  it('Tab im Hintergrund: sofort', () => {
    expect(quietNow({ hidden: true, now, lastInput: now, lastReload: null })).toBe(true)
  })

  it('sichtbar und gerade bedient: nicht', () => {
    expect(quietNow({ hidden: false, now, lastInput: now - MIN, lastReload: null })).toBe(false)
  })

  it(`sichtbar, aber ${IDLE_MIN} min ohne Eingabe: ja`, () => {
    expect(quietNow({ hidden: false, now, lastInput: now - IDLE_MIN * MIN, lastReload: null })).toBe(true)
  })

  it(`nie zweimal innerhalb von ${MIN_GAP_MIN} min — gegen eine Neulade-Schleife`, () => {
    expect(quietNow({ hidden: true, now, lastInput: 0, lastReload: now - 5 * MIN })).toBe(false)
    expect(quietNow({ hidden: true, now, lastInput: 0, lastReload: now - MIN_GAP_MIN * MIN })).toBe(true)
  })
})
