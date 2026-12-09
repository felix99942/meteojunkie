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

describe('Anzeige am Zeiger', () => {
  it('stuft Turbulenz, Vereisung und CB ein', async () => {
    const { wxClass } = await import('./aviationLayers')
    expect(wxClass('cat', 3)?.label).toBe('keine')
    expect(wxClass('cat', 8)?.label).toBe('leicht')
    expect(wxClass('cat', 14)?.label).toBe('mäßig')
    expect(wxClass('cat', 25)?.label).toBe('schwer')
    expect(wxClass('icing', 90)?.label).toBe('stark')
    expect(wxClass('cb', 800)?.label).toBe('CB wahrscheinlich')
    expect(wxClass('wind250', 100)).toBeNull()
    expect(wxClass('cat', NaN)).toBeNull()
  })

  it('schreibt Wind in Knoten mit Richtung', async () => {
    const { windFrom, wxReadout } = await import('./aviationLayers')
    expect(windFrom(0, -10)).toBe(360) // Wind aus Norden
    expect(windFrom(-10, 0)).toBe(90) // aus Osten
    expect(windFrom(10, 0)).toBe(270) // Westwind
    expect(wxReadout('wind250', 185.2, [51.44, 0])).toBe('270° / 100 kt (185 km/h)')
    expect(wxReadout('hzerocl', 1100)).toBe('1.100 m (3.600 ft)')
    expect(wxReadout('hzerocl', 0)).toBe('Frost bis zum Boden')
  })
})
