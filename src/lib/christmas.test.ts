import { describe, expect, it } from 'vitest'
import { hatWindPose, isChristmasSeason } from './christmas'

describe('isChristmasSeason', () => {
  it('1.12. bis 6.1.', () => {
    expect(isChristmasSeason(new Date(2026, 10, 30))).toBe(false)
    expect(isChristmasSeason(new Date(2026, 11, 1))).toBe(true)
    expect(isChristmasSeason(new Date(2027, 0, 6))).toBe(true)
    expect(isChristmasSeason(new Date(2027, 0, 7))).toBe(false)
  })
})

describe('hatWindPose', () => {
  // Bildschirmrichtung Knick → Bommel = Lage (54° hängend, 29° gestreckt) + lean
  const dir = (u: number, v: number) => {
    const p = hatWindPose(u, v)
    return (((54 - 25 * p.flap + p.lean) % 360) + 360) % 360
  }

  it('Flaute: Zipfel hängt in Ruhelage', () => {
    expect(hatWindPose(1, -1)).toMatchObject({ lean: 0, flutter: 1, flap: 0 })
  })
  it('starker Südwestwind: Bommel zeigt genau nach Nordosten (oben rechts = 315°)', () => {
    expect(dir(15, 15)).toBeCloseTo(315)
    expect(hatWindPose(15, 15).flap).toBe(1)
  })
  it('starker Nordwind zeigt nach unten, Ostwind nach links', () => {
    expect(dir(0, -20)).toBeCloseTo(90)
    expect(dir(-20, 0)).toBeCloseTo(180)
  })
  it('halbe Stärke, halber Weg in den Wind', () => {
    expect(dir(8, 0)).toBeCloseTo((54 - 12.5) * 0.5)
    expect(hatWindPose(8, 0).flap).toBeCloseTo(0.5)
  })
})
