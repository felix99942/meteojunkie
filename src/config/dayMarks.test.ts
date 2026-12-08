import { describe, expect, it } from 'vitest'
import { dayMarks, nearestTimeIndex } from './dayMarks'

const H = 3_600_000
const t0 = Date.UTC(2026, 11, 8, 0) // Di 08.12.

describe('dayMarks', () => {
  it('stündlich: Mitternacht fällt auf den Index', () => {
    const times = Array.from({ length: 49 }, (_, i) => t0 + i * H)
    const m = dayMarks(times)
    expect(m.map((x) => x.label)).toEqual(['Mi 09.'])
    expect(m[0].frac).toBeCloseTo(24 / 48)
  })

  it('ungleiche Schritte: Tage bleiben gleich breit (Lage nach Zeit, nicht Index)', () => {
    // 1-h-Schritte am ersten Tag, danach 6-h-Schritte bis Tag 4
    const times = [
      ...Array.from({ length: 24 }, (_, i) => t0 + i * H),
      ...Array.from({ length: 13 }, (_, i) => t0 + 24 * H + i * 6 * H),
    ]
    const m = dayMarks(times)
    expect(m.map((x) => x.label)).toEqual(['Mi 09.', 'Do 10.', 'Fr 11.'])
    expect(m[0].frac).toBeCloseTo(1 / 4)
    expect(m[1].frac - m[0].frac).toBeCloseTo(m[2].frac - m[1].frac)
  })

  it('nearestTimeIndex rastet auf den nächsten Schritt', () => {
    const times = [t0, t0 + 3 * H, t0 + 9 * H]
    expect(nearestTimeIndex(times, t0 + 1 * H)).toBe(0)
    expect(nearestTimeIndex(times, t0 + 7 * H)).toBe(2)
  })

  it('Ränder bekommen keine Marke, zu kurze Reihen keine', () => {
    expect(dayMarks([t0, t0 + 24 * H])).toEqual([])
    expect(dayMarks([t0])).toEqual([])
  })
})
