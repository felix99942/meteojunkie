import { describe as group, expect, it } from 'vitest'
import { classify, describe, estimateTop, firstBreak, rangeLabel, type FogPoint, type FogState } from './fog'

const pt = (alt: number, state: FogState, t: number | null = null): FogPoint => ({
  id: alt,
  name: `S${alt}`,
  alt,
  t,
  rh: null,
  sun: null,
  state,
})

group('classify', () => {
  it('Sonne macht frei, auch bei hoher Feuchte', () => expect(classify(96, 45)).toBe('clear'))
  it('feucht ohne Sonne ist Nebel', () => expect(classify(97, 0)).toBe('fog'))
  it('nachts entscheidet die Feuchte allein', () => {
    expect(classify(95, null)).toBe('fog')
    expect(classify(60, null)).toBe('clear')
  })
  it('dazwischen keine Aussage', () => {
    expect(classify(88, 0)).toBe('unclear')
    expect(classify(96, 15)).toBe('unclear')
    expect(classify(null, 60)).toBe('unclear')
  })
})

group('estimateTop', () => {
  it('findet die Grenze zwischen Nebel unten und Sonne oben samt Inversion', () => {
    const e = estimateTop([pt(200, 'fog', 1), pt(300, 'fog', 0), pt(450, 'fog', 1), pt(700, 'clear', 7), pt(1100, 'clear', 6)])
    expect(e).toMatchObject({ kind: 'top', lower: 450, upper: 700, misfits: 0 })
    expect(e.kind === 'top' && e.inversion).toBeCloseTo(5.5)
  })
  it('verträgt einzelne Ausreißer', () => {
    const e = estimateTop([pt(200, 'fog', 1), pt(250, 'clear', 8), pt(300, 'fog', 1), pt(400, 'fog', 0), pt(800, 'clear', 7), pt(900, 'fog', 2), pt(1200, 'clear', 6)])
    expect(e).toMatchObject({ kind: 'top', lower: 400, upper: 800, misfits: 2 })
  })
  it('ohne freie Station darüber: bis über die höchste', () => {
    expect(estimateTop([pt(200, 'fog'), pt(600, 'fog'), pt(150, 'clear')])).toEqual({ kind: 'above', min: 600, fog: 2 })
  })
  it('oben frei, aber kälter: tiefe Wolken, kein Hochnebel', () => {
    expect(estimateTop([pt(500, 'fog', 3), pt(700, 'fog', 2), pt(1500, 'clear', -2)]).kind).toBe('cloud')
  })
  it('eine Nebelstation ist kein Hochnebel', () => {
    expect(estimateTop([pt(200, 'fog'), pt(500, 'clear')])).toEqual({ kind: 'none', fog: 1, clear: 1 })
  })
})

group('Texte', () => {
  it('Grenzen auf 50 m, gleiche als ~', () => {
    expect(rangeLabel(448, 452)).toBe('~450 m')
    expect(rangeLabel(437, 712)).toBe('450–700 m')
    expect(describe({ kind: 'above', min: 988, fog: 30 })).toBe('Nebel oder Wolken bis über 1000 m')
  })
  it('erste Auflockerung ab einem Zeitpunkt', () => {
    expect(firstBreak([1, 2, 3, 4], [90, 40, 100, 30], 3)).toBe(4)
    expect(firstBreak([1, 2], [90, 95], 0)).toBeNull()
  })
})
