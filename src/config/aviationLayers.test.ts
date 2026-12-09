import { describe, expect, it } from 'vitest'
import { nearestStepIndex, WX_LAYERS } from './aviationLayers'
import { GLOBE_VARIABLES } from './globe'

describe('Wetterkarten der Flugwetter-Kugel', () => {
  it('nimmt den Schritt, der jetzt am nächsten liegt', () => {
    const run = Date.UTC(2026, 11, 9, 12)
    expect(nearestStepIndex([0, 3, 6, 9], run, Date.UTC(2026, 11, 9, 16))).toBe(1)
    expect(nearestStepIndex([0, 3, 6, 9], run, Date.UTC(2026, 11, 9, 17, 31))).toBe(2)
    expect(nearestStepIndex([0, 3, 6], run, Date.UTC(2026, 11, 12))).toBe(2)
    expect(nearestStepIndex([], run, run)).toBe(0)
  })

  it('kennt jede Größe in der Registry der Modellkarten', () => {
    for (const l of WX_LAYERS) expect(GLOBE_VARIABLES.some((v) => v.id === l.varId), l.varId).toBe(true)
  })
})
