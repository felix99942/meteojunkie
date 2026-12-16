// Preset-Verwaltung in der TopBar (Ensemble, Soundings, Punktprognosen) — je
// Bereich getrennt (`Preset.section`).
// Seit 2026-12-16 auf Wunsch so schlicht wie die Presets der Modellkarten
// (`GlobeMultiPanel`): Auswahl lädt, Name + „Speichern" (gleicher Name =
// überschreiben nach Rückfrage), „Löschen" für das gewählte, „Export" lädt alle
// eigenen als JSON herunter, „Import" nimmt eine solche Datei (oder ein einzelnes
// Preset) mit Strukturprüfung. Entfallen: Neuladen ↺, „geändert"-Markierung,
// Umbenennen, Einzel-Export und der Haken „Standort mitspeichern" (der Ort wird
// nicht gespeichert — wie bisher die Vorgabe).

import { useRef, useState } from 'react'
import { activePanelSection, useAppView } from '../state/appView'
import { applyPreset, createPresetFromState, exportAllPresets, presetSection, usePresets } from '../state/presets'

export function PresetBar() {
  // Nur die Presets DIESES Bereichs (2026-12-16): sonst stand im Ensemble ein
  // Preset der Punktprognosen zur Wahl
  useAppView((s) => s.view) // neu rendern beim Bereichswechsel
  const section = activePanelSection()
  const all = usePresets((s) => s.presets)
  const presets = all.filter((p) => p.builtin || presetSection(p) === section)
  const storedActiveId = usePresets((s) => s.activePresetId)
  const activePresetId = presets.some((p) => p.id === storedActiveId) ? storedActiveId : null
  const addPreset = usePresets((s) => s.addPreset)
  const overwritePreset = usePresets((s) => s.overwritePreset)
  const deletePreset = usePresets((s) => s.deletePreset)
  const setActivePresetId = usePresets((s) => s.setActivePresetId)
  const importPresets = usePresets((s) => s.importPresets)

  const [name, setName] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const active = presets.find((p) => p.id === activePresetId) ?? null
  const own = presets.filter((p) => !p.builtin)

  function load(id: string) {
    const preset = presets.find((p) => p.id === id)
    if (!preset) return
    applyPreset(preset)
    setActivePresetId(id)
    setName(preset.builtin ? '' : preset.name)
  }

  function save() {
    const n = name.trim()
    if (!n) return
    const same = presets.find((p) => p.name === n)
    if (same?.builtin) {
      alert(`„${n}" ist ein festes Preset — bitte einen anderen Namen wählen.`)
      return
    }
    if (same) {
      if (!confirm(`Preset „${n}" überschreiben?`)) return
      overwritePreset(same.id)
      setActivePresetId(same.id)
    } else {
      addPreset(createPresetFromState(n, false))
    }
  }

  function remove() {
    if (!active || active.builtin || !confirm(`Preset „${active.name}" löschen?`)) return
    deletePreset(active.id)
    setName('')
  }

  async function onImportFile(file: File) {
    try {
      const result = importPresets(JSON.parse(await file.text()), section)
      if (result.imported === 0) {
        alert('Import fehlgeschlagen: die Datei enthält keine Presets.' + (result.errors.length ? `\n\n${result.errors.join('\n')}` : ''))
      } else if (result.errors.length) {
        alert(`${result.imported} Preset(s) importiert, übersprungen:\n${result.errors.join('\n')}`)
      }
    } catch {
      alert('Import fehlgeschlagen: die Datei ist kein gültiges JSON.')
    }
  }

  return (
    <span className="preset-bar" role="group" aria-label="Presets">
      <select
        value={activePresetId ?? ''}
        title="Gespeicherte Einstellung laden: Panels, Modelle, Größen, Layout und Kopplung"
        onChange={(e) => {
          load(e.target.value)
          e.currentTarget.blur()
        }}
      >
        <option value="" disabled>
          {presets.length ? 'Preset laden …' : 'keine Presets'}
        </option>
        {presets.map((p) => (
          <option key={p.id} value={p.id}>
            {p.builtin ? '★ ' : ''}
            {p.name}
          </option>
        ))}
      </select>
      <input
        type="text"
        value={name}
        placeholder="Name"
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
      <button type="button" onClick={save} disabled={!name.trim()} title="Aktuelle Einstellung unter diesem Namen speichern">
        Speichern
      </button>
      {active && !active.builtin && (
        <button type="button" onClick={remove} title={`Preset „${active.name}" löschen`}>
          Löschen
        </button>
      )}
      <button
        type="button"
        onClick={() => exportAllPresets(section)}
        disabled={!own.length}
        title="Alle eigenen Presets dieses Bereichs als JSON-Datei herunterladen — zum Sichern oder für einen anderen Rechner"
      >
        Export
      </button>
      <button type="button" onClick={() => fileRef.current?.click()} title="Presets aus einer exportierten JSON-Datei übernehmen">
        Import
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void onImportFile(f)
        }}
      />
    </span>
  )
}
