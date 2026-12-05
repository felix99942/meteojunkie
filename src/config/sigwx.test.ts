// Signifikantes Wetter: Bitfeld des Ingests (3 Bit je Gefahr) → Stufen und Texte.
import { describe, expect, it } from 'vitest'
import { decodeSigwx, SIGWX_HAZARDS, sigwxDayLabel, sigwxEntries, sigwxLevel, sigwxMaxLevel } from './globe'

const bit = (hazard: string, v: number) => v << (3 * SIGWX_HAZARDS.findIndex((h) => h.id === hazard))

describe('sigwx', () => {
  it('liest je Gefahr ihre Stufe, die höchste zählt', () => {
    const b = bit('gust', 3) | bit('snowday', 2)
    expect(sigwxLevel(b, 0)).toBe(3)
    expect(sigwxMaxLevel(b)).toBe(3)
    const e = sigwxEntries(b)
    expect(e.map((x) => [x.label, x.level])).toEqual([['Böen', 3], ['Neuschnee', 2]])
    expect(e[0].text).toContain('Orkan')
  })
  it('Kälte steckt im Temperaturfeld mit Bit 2, Stufe ohne das Bit', () => {
    const e = sigwxEntries(bit('temp', 6))
    expect(e).toHaveLength(1)
    expect(e[0]).toMatchObject({ label: 'Kälte', level: 2 })
    expect(sigwxMaxLevel(bit('temp', 5))).toBe(1)
  })
  it('dekodiert RGB in Bits und Codes (höchste Stufe + 1)', () => {
    const b = bit('freezing', 3)
    const rgba = [(b >> 16) & 255, (b >> 8) & 255, b & 255, 255, 0, 0, 0, 255]
    const d = decodeSigwx(rgba, 2)
    expect(d.bits[0]).toBe(b)
    expect(Array.from(d.codes)).toEqual([4, 1])
  })
})

describe('sigwxDayLabel', () => {
  // Lauf 05.12. 15 UTC, stündlich bis +60 h; 15 UTC = 16 Uhr Wien
  const meta = {
    run: '2026-12-05T15:00:00Z',
    variables: { sigwx: { steps: Array.from({ length: 61 }, (_, i) => i) } },
  } as unknown as Parameters<typeof sigwxDayLabel>[0]
  it('angebrochener erster Tag mit Uhrzeit, voller Tag ohne', () => {
    expect(sigwxDayLabel(meta, 0)).toMatch(/05\.12\..*16–24 Uhr/)
    expect(sigwxDayLabel(meta, 20)).toMatch(/06\.12\.$/)
    expect(sigwxDayLabel(meta, 60)).toMatch(/08\.12\..*0–4 Uhr/)
    // der Termin 00 Uhr gehört noch zum Vortag (Stunde 23–24)
    expect(sigwxDayLabel(meta, 8)).toMatch(/05\.12\..*16–24 Uhr/)
  })
})
