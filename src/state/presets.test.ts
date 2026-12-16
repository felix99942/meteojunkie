import { describe, expect, it } from 'vitest'
import { presetSection } from './presets'

describe('presetSection', () => {
  it('ordnet Presets ohne Bereich den Punktprognosen zu', () => {
    expect(presetSection({})).toBe('workbench')
  })
  it('behält einen gültigen Bereich', () => {
    expect(presetSection({ section: 'ensemble' })).toBe('ensemble')
    expect(presetSection({ section: 'profile' })).toBe('profile')
  })
  it('fällt bei unbekanntem Bereich (z. B. aus einer fremden Datei) auf die Punktprognosen zurück', () => {
    expect(presetSection({ section: 'globe' as never })).toBe('workbench')
  })
})
