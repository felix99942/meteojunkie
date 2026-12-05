// Niederschlagsart (`kind: 'category'`): Klassen als gewichtete Mehrheit der Nachbarn
// abgetastet, nie interpoliert — zwischen Schnee (7) und Regen (1) darf keine
// erfundene Zwischenklasse (4 = gefrierend) entstehen.
import { describe, expect, it } from 'vitest'
import { colorizeCategoryTile } from './globeTiles'
import { categoryAt, PTYPE_CLASSES, sampleCategory, type GlobeField } from '../config/globe'

const SIZE = 16
// Kachel z=0: ganze Welt; 2 Spalten, linke Regen, rechte Schnee
const grid = { ni: 2, nj: 2, lon0: -180, lat0: -85, dlon: 360, dlat: 170, global: false }
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))

function field(classes: number[]): GlobeField {
  // Kodierung wie `encode`: code = Klasse + 1, 0 = kein Wert
  return { grid, lo: 0, step: 1, codes: Uint16Array.from(classes, (k) => (k < 0 ? 0 : k + 1)) }
}

describe('sampleCategory', () => {
  const f = field([1, 7, 1, 7])
  it('gewinnt die nähere Klasse, kein Mittelwert', () => {
    expect(sampleCategory(f, 0, -100)).toBe(1)
    expect(sampleCategory(f, 0, 100)).toBe(7)
    // knapp neben der Mitte: weder 4 noch ein Bruch
    expect(sampleCategory(f, 0, 1)).toBe(7)
  })
  it('NaN ohne Wert und außerhalb', () => {
    expect(sampleCategory(field([-1, -1, -1, -1]), 0, 0)).toBeNaN()
    expect(sampleCategory(f, 88, 0)).toBeNaN()
  })
})

describe('colorizeCategoryTile', () => {
  const rgba = colorizeCategoryTile(field([1, 7, 0, 0]), PTYPE_CLASSES, 0, 0, 0, SIZE)
  const px = (x: number, y: number) => Array.from(rgba.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4))
  it('Regen links, Schnee rechts, ohne Zwischenfarbe', () => {
    const [r, g, b] = hex(PTYPE_CLASSES[1].color)
    const [sr, sg, sb] = hex(PTYPE_CLASSES[7].color)
    // Kachelzeilen wachsen nach Süden: unten liegt Gitterzeile 0 (lat0 = −85)
    const south = SIZE - 2
    expect(px(1, south).slice(0, 3)).toEqual([r, g, b])
    expect(px(SIZE - 2, south).slice(0, 3)).toEqual([sr, sg, sb])
    // gefrierend kommt nirgends vor
    const [fr, fg, fb] = hex(PTYPE_CLASSES[4].color)
    for (let i = 0; i < SIZE * SIZE; i++)
      expect([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]).not.toEqual([fr, fg, fb])
  })
  it('kein Niederschlag ist durchsichtig', () => {
    expect(px(1, 1)[3]).toBe(0)
  })
})

describe('categoryAt (gewichtete Mehrheit)', () => {
  // 3 × 3 Gitter, Glatteis (4) nur in der Mitte, sonst kein Niederschlag
  const g3 = { ni: 3, nj: 3, lon0: 0, lat0: 0, dlon: 1, dlat: 1, global: false }
  const iso: GlobeField = { grid: g3, lo: 0, step: 1, codes: Uint16Array.from([0, 0, 0, 0, 4, 0, 0, 0, 0], (k) => k + 1) }
  it('eine einzelne Zelle bleibt sichtbar, an ihrem Punkt und knapp daneben', () => {
    expect(categoryAt(iso, 1, 1)).toBe(4)
    expect(categoryAt(iso, 1.3, 1.2)).toBe(4)
    expect(categoryAt(iso, 1.8, 1.8)).toBe(-1)
  })
  it('erfindet keine Klasse, die an keiner Ecke liegt', () => {
    const mix: GlobeField = { grid: g3, lo: 0, step: 1, codes: Uint16Array.from([1, 7, 0, 7, 1, 0, 0, 0, 0], (k) => k + 1) }
    for (let gx = 0; gx <= 1; gx += 0.05)
      for (let gy = 0; gy <= 1; gy += 0.05) expect([1, 7]).toContain(categoryAt(mix, gx, gy))
  })
})

describe('colorizeCategoryTile Laufzeit', () => {
  it('eine 256er-Kachel über einem 1-km-Feld in vertretbarer Zeit', () => {
    const big = { ni: 946, nj: 611, lon0: 5.03, lat0: 44.3, dlon: 0.0135, dlat: 0.009, global: false }
    const codes = new Uint16Array(big.ni * big.nj).map((_, i) => ((i * 7919) % 13 < 2 ? 5 : 1))
    const f: GlobeField = { grid: big, lo: 0, step: 1, codes }
    const t = performance.now()
    colorizeCategoryTile(f, PTYPE_CLASSES, 8, 134, 90)
    expect(performance.now() - t).toBeLessThan(1500)
  })
})
