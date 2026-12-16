// Speicherbare Panel-Presets — der Mechanismus für die Wetterlagen-Presets
// aus SPEC §13: mitgelieferte Vorlagen passen später als builtin-Presets
// (nicht löschbar) ohne Umbau daneben (BUILTIN_PRESETS unten befüllen).
//
// Gespeichert: Domain, pro Panel Modus/Modellauswahl/Parameter/Sync-Flag,
// parSyncSource, Zoom-Sync-Flag, optional lockedLocation.
// NICHT gespeichert: cursorTime und panel-lokale Zeiten (absolute Zeitpunkte
// sind beim Laden wertlos — die aktuelle Zeit bleibt stehen), runInit,
// Kartenausschnitt (folgt der Domain).
//
// Ablage: localStorage unter eigenem Prefix, getrennt vom IndexedDB-Cache —
// Presets sind klein, IndexedDB wäre Overhead. Zusätzlich Export/Import als
// JSON-Datei (einzeln und als Sammlung): versionierbar im Projektordner,
// überlebt gelöschte Browserdaten, weitergebbar.

import { create } from 'zustand'
import { DOMAIN_PRESETS } from '../config/domains'
import { getModel, isDomainInCoverage, MODELS } from '../config/models'
import { HOURLY_VARIABLES, type AccumView } from '../config/variables'
import {
  ENSEMBLE_MODELS,
  ENSEMBLE_VARIABLES,
  type EnsembleAccumView,
} from '../config/ensemble'
import { activePanelSection, type PanelSection } from './appView'
import {
  DEFAULT_LAYOUT,
  FIXED_PANEL_COUNT,
  useWorkbench,
  visiblePanelIndices,
  type LatLon,
  type PanelConfig,
  type PanelLayout,
  type PanelMode,
} from './workbench'
import { downloadText } from '../lib/download'

export const PRESET_SCHEMA_VERSION = 1
const STORAGE_KEY = 'meteo-workbench:presets' // eigener Prefix, getrennt vom IDB-Cache

export interface PresetPanel {
  mode: PanelMode
  models: string[]
  modelSlots: Record<string, number>
  mapModel: string
  variable: string
  /** Seit dem Ensemble-Modus; ältere Presets haben sie nicht (siehe restorePanel). */
  ensembleModel?: string
  ensembleVariable?: string
  /** Seit dem Rate/Summe-Umschalter; fehlt in älteren Presets → 'rate'. */
  accumView?: AccumView
  /** Ensemble: Summe ↔ 6-h-Mengen; fehlt in älteren Presets → 'sum'. */
  ensembleAccumView?: EnsembleAccumView
  /** Ansichtsschalter des Ensembles — fehlen sie, gilt die Vorgabe (beide an). */
  ensembleBars?: boolean
  ensembleMembers?: boolean
  sync: boolean
}

export interface Preset {
  id: string
  name: string
  builtin: boolean
  createdAt: string
  /** für spätere Migrationen */
  schemaVersion: number
  domain: string // DomainPreset-ID
  panels: PresetPanel[]
  parSyncSource: number | null
  /**
   * Zoom-Sync-Flag. Es gibt keinen separaten globalen Zoom-Schalter —
   * Kamera-Sync hängt an den per-Panel-sync-Flags, die mitgespeichert
   * werden. Das Feld wird als Ableitung (irgendein Panel synct) gespeichert
   * und beim Laden von den Panel-Flags abgedeckt.
   */
  zoomSync: boolean
  /**
   * Sichtbares Layout JE BEREICH (6/4/2/1). Alle sechs Panel-Configs stehen
   * unabhängig davon in `panels` — das Layout blendet nur aus, es löscht nichts.
   */
  layouts?: Record<PanelSection, PanelLayout>
  /**
   * Vorgänger von `layouts`, als es nur einen Bereich gab. Wird beim Laden als
   * Meteogramm-Layout übernommen; fehlt auch das, gilt das 6er-Vollraster —
   * so sah die Workbench aus, als solche Presets entstanden.
   */
  layout?: PanelLayout
  lockedLocation?: LatLon
  /**
   * Bereich, in dem das Preset gespeichert wurde (seit 2026-12-16, auf Wunsch):
   * Ensemble, Soundings und Punktprognosen zeigen je nur ihre eigenen Presets.
   * Ältere Presets ohne Angabe gehören zu den Punktprognosen (`presetSection`).
   */
  section?: PanelSection
}

const SECTIONS: readonly PanelSection[] = ['workbench', 'ensemble', 'profile']
/** Bereich eines Presets; ohne (gültige) Angabe die Punktprognosen, wo alle älteren entstanden. */
export function presetSection(p: Pick<Preset, 'section'>): PanelSection {
  return p.section && SECTIONS.includes(p.section) ? p.section : 'workbench'
}

/** Mitgelieferte Wetterlagen-Vorlagen (SPEC §13) — hier ergänzen, nicht löschbar. */
const BUILTIN_PRESETS: Preset[] = []

// --- Validierung -----------------------------------------------------------

const PANEL_MODES: PanelMode[] = ['map', 'meteogram']
/**
 * Modi, die es als Panel-Modus nicht mehr gibt — Ensemble und Vertikalprofil
 * sind eigene BEREICHE geworden (state/appView.ts). Sie bleiben hier gültig,
 * damit ältere Presets nicht komplett verworfen werden; restorePanel setzt sie
 * auf 'meteogram' und sagt im presetWarning, wo die Ansicht jetzt lebt.
 */
const LEGACY_PANEL_MODES = ['profile', 'ensemble']
const VALID_LAYOUTS: PanelLayout[] = [6, 4, 2, 1]

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

/** Strukturvalidierung vor jeder Übernahme (Import/localStorage). null = ok. */
export function validatePresetStructure(u: unknown): string | null {
  if (typeof u !== 'object' || u === null) return 'kein Objekt'
  const p = u as Record<string, unknown>
  if (typeof p.id !== 'string' || !p.id) return 'id fehlt'
  if (typeof p.name !== 'string' || !p.name) return 'name fehlt'
  if (typeof p.schemaVersion !== 'number') return 'schemaVersion fehlt'
  if (p.schemaVersion > PRESET_SCHEMA_VERSION)
    return `schemaVersion ${p.schemaVersion} ist neuer als unterstützt (${PRESET_SCHEMA_VERSION})`
  if (typeof p.domain !== 'string') return 'domain fehlt'
  if (!Array.isArray(p.panels)) return 'panels fehlt'
  for (const [i, pp] of (p.panels as unknown[]).entries()) {
    if (typeof pp !== 'object' || pp === null) return `Panel ${i + 1}: kein Objekt`
    const q = pp as Record<string, unknown>
    if (
      !PANEL_MODES.includes(q.mode as PanelMode) &&
      !LEGACY_PANEL_MODES.includes(q.mode as string)
    )
      return `Panel ${i + 1}: ungültiger Modus`
    if (!isStringArray(q.models)) return `Panel ${i + 1}: models ungültig`
    if (typeof q.mapModel !== 'string') return `Panel ${i + 1}: mapModel fehlt`
    if (typeof q.variable !== 'string') return `Panel ${i + 1}: variable fehlt`
    if (typeof q.sync !== 'boolean') return `Panel ${i + 1}: sync fehlt`
    if (typeof q.modelSlots !== 'object' || q.modelSlots === null)
      return `Panel ${i + 1}: modelSlots fehlt`
  }
  if (p.parSyncSource !== null && typeof p.parSyncSource !== 'number')
    return 'parSyncSource ungültig'
  if (p.layout !== undefined && !VALID_LAYOUTS.includes(p.layout as PanelLayout))
    return 'layout ungültig'
  if (p.layouts !== undefined && (typeof p.layouts !== 'object' || p.layouts === null))
    return 'layouts ungültig'
  return null
}

// --- Snapshot (Speichern) ---------------------------------------------------

/** Effektive Panel-Configs einfrieren (WYSIWYG: sync-Panels lesen shared). */
function snapshotPanels(): PresetPanel[] {
  const s = useWorkbench.getState()
  return s.panels.map((p) => ({
    mode: p.mode,
    models: p.sync ? [...s.sharedModels] : [...p.models],
    modelSlots: { ...(p.sync ? s.sharedModelSlots : p.modelSlots) },
    mapModel: p.sync ? s.sharedMapModel : p.mapModel,
    variable: p.variable,
    ensembleModel: p.ensembleModel,
    ensembleVariable: p.ensembleVariable,
    accumView: p.accumView,
    ensembleAccumView: p.ensembleAccumView,
    ensembleBars: p.ensembleBars,
    ensembleMembers: p.ensembleMembers,
    sync: p.sync,
  }))
}

export function createPresetFromState(name: string, includeLocation: boolean): Preset {
  const s = useWorkbench.getState()
  return {
    id: crypto.randomUUID(),
    name,
    builtin: false,
    createdAt: new Date().toISOString(),
    schemaVersion: PRESET_SCHEMA_VERSION,
    domain: s.domain.id,
    panels: snapshotPanels(),
    parSyncSource: s.parSyncSource,
    zoomSync: s.panels.some((p) => p.sync),
    layouts: { ...s.layouts },
    section: activePanelSection(),
    ...(includeLocation && s.lockedLocation ? { lockedLocation: s.lockedLocation } : {}),
  }
}

// --- Laden mit Panel-weiser Validierung -------------------------------------

const modelExists = (id: string) => MODELS.some((m) => m.id === id)
const variableExists = (id: string) => HOURLY_VARIABLES.some((v) => v.id === id)

/**
 * Ein Preset-Panel wiederherstellen. Ungültige Einträge werden weder still
 * verworfen noch durch Defaults ersetzt: das Panel lädt, soweit möglich
 * (fehlende Teile behalten den bisherigen Wert), und `presetWarning` sagt
 * deutlich, was fehlte. Ein ungültiges Panel bricht das Laden nie ab.
 */
function restorePanel(pp: PresetPanel, current: PanelConfig, now: number): PanelConfig {
  const issues: string[] = []

  // Ensemble/Vertikalprofil waren früher Panel-Modi und sind heute eigene
  // Bereiche. Das Panel lädt als Meteogramm — seine Ensemble- und
  // Profil-Einstellungen sind nicht verloren, sie leben in den jeweiligen
  // Bereichen weiter; nur die Modusangabe hat dort keine Bedeutung mehr.
  let mode: PanelMode = pp.mode
  if (!PANEL_MODES.includes(mode)) {
    const where = (pp.mode as string) === 'ensemble' ? 'Ensemble' : 'Vertikalprofil'
    issues.push(`„${where}" ist jetzt ein eigener Bereich — Panel lädt als Meteogramm`)
    mode = 'meteogram'
  }

  const models = pp.models.filter((id) => {
    if (modelExists(id)) return true
    issues.push(`Modell „${id}“ existiert nicht mehr`)
    return false
  })
  const modelSlots: Record<string, number> = {}
  for (const id of models) {
    if (typeof pp.modelSlots[id] === 'number') modelSlots[id] = pp.modelSlots[id]
  }

  let mapModel = pp.mapModel
  if (!modelExists(mapModel)) {
    issues.push(`Kartenmodell „${pp.mapModel}“ existiert nicht mehr — bisheriges beibehalten`)
    mapModel = current.mapModel
  }

  let variable = pp.variable
  if (!variableExists(variable)) {
    issues.push(`Parameter „${pp.variable}“ unbekannt — bisheriger beibehalten`)
    variable = current.variable
  }

  // Ensemble-Felder gibt es erst seit dem Ensemble-Modus. Fehlen sie, ist das
  // KEIN unvollständiges Preset (es ist schlicht älter als die Funktion) —
  // deshalb still auf den bisherigen Wert zurückfallen, ohne Warnung. Ein
  // unbekannter Eintrag dagegen wird gemeldet, wie bei den übrigen Feldern.
  let ensembleModel = current.ensembleModel
  if (pp.ensembleModel != null) {
    if (ENSEMBLE_MODELS.some((m) => m.id === pp.ensembleModel)) ensembleModel = pp.ensembleModel
    else issues.push(`Ensemble-Modell „${pp.ensembleModel}“ unbekannt — bisheriges beibehalten`)
  }
  let ensembleVariable = current.ensembleVariable
  if (pp.ensembleVariable != null) {
    if (ENSEMBLE_VARIABLES.some((v) => v.id === pp.ensembleVariable))
      ensembleVariable = pp.ensembleVariable
    else issues.push(`Ensemble-Parameter „${pp.ensembleVariable}“ unbekannt — bisheriger beibehalten`)
  }

  return {
    mode,
    models,
    modelSlots,
    mapModel,
    variable,
    ensembleModel,
    ensembleVariable,
    // Unbekannter Wert oder fehlend → Rate: das ist die Standardansicht, und
    // eine stillschweigend kumulierte Kurve wäre die verwirrendere Überraschung
    accumView: pp.accumView === 'sum' ? 'sum' : 'rate',
    ensembleAccumView: pp.ensembleAccumView === '6h' ? '6h' : 'sum',
    // Nur ein ausdrückliches `false` schaltet ab — ein älteres Preset ohne
    // die Felder lädt damit wie bisher, mit beiden Ansichten an.
    ensembleBars: pp.ensembleBars !== false,
    ensembleMembers: pp.ensembleMembers !== false,
    sync: pp.sync,
    localTime: now, // Zeiten werden nicht persistiert — aktuelle Zeit bleibt
    presetWarning: issues.length > 0 ? issues.join(' · ') : undefined,
  }
}

/**
 * Layouts eines Presets auf die heutige Form bringen. Drei Generationen:
 * gar nichts (vor dem Umschalter → Vollraster, so sah es damals aus), das alte
 * Einzelfeld `layout` (galt für den einzigen Bereich = Meteogramm) und das
 * heutige `layouts` je Bereich. Unbekannte Werte fallen auf den Standard
 * zurück, statt ein leeres Raster zu erzeugen.
 */
function presetLayouts(p: Preset): Record<PanelSection, PanelLayout> {
  const valid = (v: unknown, fallback: PanelLayout): PanelLayout =>
    VALID_LAYOUTS.includes(v as PanelLayout) ? (v as PanelLayout) : fallback
  const legacy = p.layout !== undefined ? valid(p.layout, 6) : undefined
  return {
    workbench: valid(p.layouts?.workbench, legacy ?? 6),
    ensemble: valid(p.layouts?.ensemble, DEFAULT_LAYOUT.ensemble),
    // Das Profil hat eine FESTE Panelzahl (siehe FIXED_PANEL_COUNT) — ein
    // älteres Preset mit zwei Profil-Panels wird deshalb nicht übernommen,
    // sondern auf den festen Wert gezogen.
    profile: FIXED_PANEL_COUNT.profile ?? valid(p.layouts?.profile, DEFAULT_LAYOUT.profile),
  }
}

/**
 * Preset in den Workbench-State übernehmen. Die dadurch ausgelösten
 * Gitterabrufe laufen automatisch durch Queue + Cache (fetchGridField);
 * jedes Panel zeigt seinen eigenen Ladezustand.
 */
export function applyPreset(preset: Preset): void {
  const s = useWorkbench.getState()
  const now = s.cursorTime

  const domain = DOMAIN_PRESETS.find((d) => d.id === preset.domain)
  const panels = s.panels.map((current, i) => {
    const pp = preset.panels[i]
    if (!pp) return current // Preset hat weniger Panels → Rest unangetastet
    const restored = restorePanel(pp, current, now)
    if (!domain) {
      restored.presetWarning = [
        `Domain „${preset.domain}“ existiert nicht mehr — aktuelle beibehalten`,
        restored.presetWarning,
      ]
        .filter(Boolean)
        .join(' · ')
    } else if (
      restored.mode === 'map' &&
      !isDomainInCoverage(getModel(restored.mapModel), domain.bbox)
    ) {
      // Coverage-Hinweis zeigt das MapPanel selbst — hier nur laden
    }
    return restored
  })

  // shared-Zustand aus dem ersten sync-aktiven Panel rekonstruieren
  // (beim Speichern waren die effektiven Werte aller sync-Panels identisch)
  const firstSync = panels.find((p) => p.sync)
  const parSyncSource =
    preset.parSyncSource !== null &&
    preset.parSyncSource >= 0 &&
    preset.parSyncSource < panels.length
      ? preset.parSyncSource
      : null

  const layouts = presetLayouts(preset)

  useWorkbench.setState({
    ...(domain ? { domain } : {}),
    panels,
    layouts,
    // Quelle darf nicht hinter einem reduzierten Layout verschwinden — sonst
    // bleiben die übrigen Parameter-Dropdowns gesperrt (siehe workbench.ts).
    // Geprüft wird gegen den Meteogramm-Bereich: nur dort gibt es parsync.
    parSyncSource: visiblePanelIndices(layouts.workbench).includes(parSyncSource ?? -1)
      ? parSyncSource
      : null,
    ...(firstSync
      ? {
          sharedModels: [...firstSync.models],
          sharedModelSlots: { ...firstSync.modelSlots },
          sharedMapModel: firstSync.mapModel,
        }
      : {}),
    sharedView: null, // Kartenausschnitt folgt der Domain (fitBounds)
    ...(preset.lockedLocation ? { lockedLocation: preset.lockedLocation } : {}),
  })
}

// --- Vergleich für die „geändert“-Markierung --------------------------------

function comparableOfPreset(p: Preset): string {
  return JSON.stringify({
    domain: p.domain,
    panels: p.panels,
    parSyncSource: p.parSyncSource,
    // Layout-Default wie in applyPreset — sonst gälte jedes ältere Preset
    // allein wegen des fehlenden Feldes sofort als „geändert“
    layouts: presetLayouts(p),
    lockedLocation: p.lockedLocation ?? null,
  })
}

/** Aktuellen Zustand in dieselbe Vergleichsform bringen wie das Preset. */
export function comparableOfCurrentState(preset: Preset): string {
  const s = useWorkbench.getState()
  return JSON.stringify({
    domain: s.domain.id,
    panels: snapshotPanels(),
    parSyncSource: s.parSyncSource,
    layouts: s.layouts,
    lockedLocation: preset.lockedLocation ? s.lockedLocation : null,
  })
}

export function isPresetDirty(preset: Preset): boolean {
  return comparableOfPreset(preset) !== comparableOfCurrentState(preset)
}

// --- Store + localStorage ---------------------------------------------------

function loadStored(): Preset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const arr: unknown = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.filter((p): p is Preset => validatePresetStructure(p) === null)
  } catch {
    return []
  }
}

function persist(presets: Preset[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets.filter((p) => !p.builtin)))
  } catch {
    // Speicher voll/blockiert — Presets leben dann nur in der Session
  }
}

export interface ImportResult {
  imported: number
  errors: string[]
}

interface PresetStore {
  presets: Preset[]
  activePresetId: string | null
  addPreset: (preset: Preset) => void
  overwritePreset: (id: string) => void
  renamePreset: (id: string, name: string) => void
  deletePreset: (id: string) => void
  setActivePresetId: (id: string | null) => void
  /** `section`: Bereich für importierte Presets, die selbst keinen nennen */
  importPresets: (data: unknown, section?: PanelSection) => ImportResult
}

export const usePresets = create<PresetStore>((set) => ({
  presets: [...BUILTIN_PRESETS, ...loadStored()],
  activePresetId: null,

  addPreset: (preset) =>
    set((s) => {
      const presets = [...s.presets, preset]
      persist(presets)
      return { presets, activePresetId: preset.id }
    }),

  overwritePreset: (id) =>
    set((s) => {
      const existing = s.presets.find((p) => p.id === id)
      if (!existing || existing.builtin) return s
      const updated: Preset = {
        ...createPresetFromState(existing.name, existing.lockedLocation !== undefined),
        section: presetSection(existing),
        id: existing.id,
        createdAt: existing.createdAt,
      }
      const presets = s.presets.map((p) => (p.id === id ? updated : p))
      persist(presets)
      return { presets }
    }),

  renamePreset: (id, name) =>
    set((s) => {
      const presets = s.presets.map((p) =>
        p.id === id && !p.builtin ? { ...p, name } : p,
      )
      persist(presets)
      return { presets }
    }),

  deletePreset: (id) =>
    set((s) => {
      // builtin-Presets sind nicht löschbar
      const target = s.presets.find((p) => p.id === id)
      if (!target || target.builtin) return s
      const presets = s.presets.filter((p) => p.id !== id)
      persist(presets)
      return {
        presets,
        activePresetId: s.activePresetId === id ? null : s.activePresetId,
      }
    }),

  setActivePresetId: (activePresetId) => set({ activePresetId }),

  importPresets: (data, section) => {
    // Einzel-Preset, Array oder Sammlung { presets: [...] }
    const list: unknown[] = Array.isArray(data)
      ? data
      : typeof data === 'object' && data !== null && Array.isArray((data as { presets?: unknown[] }).presets)
        ? (data as { presets: unknown[] }).presets
        : [data]

    const errors: string[] = []
    const valid: Preset[] = []
    for (const [i, raw] of list.entries()) {
      const err = validatePresetStructure(raw)
      if (err) {
        errors.push(`Eintrag ${i + 1}: ${err}`)
        continue
      }
      // importierte Presets sind nie builtin (sonst unlöschbar)
      const q = raw as Preset
      valid.push({ ...q, builtin: false, ...(section && !q.section ? { section } : {}) })
    }

    if (valid.length > 0) {
      set((s) => {
        const presets = [...s.presets]
        for (const p of valid) {
          const idx = presets.findIndex((x) => x.id === p.id && !x.builtin)
          if (idx >= 0) presets[idx] = p // Re-Import aktualisiert
          else presets.push(presets.some((x) => x.id === p.id) ? { ...p, id: crypto.randomUUID() } : p)
        }
        persist(presets)
        return { presets }
      })
    }
    return { imported: valid.length, errors }
  },
}))

// --- Export als Datei -------------------------------------------------------

const download = downloadText

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöüß]+/gi, '-').replace(/^-|-$/g, '')

export function exportPreset(preset: Preset): void {
  download(`preset-${slug(preset.name)}.json`, JSON.stringify(preset, null, 2))
}

/** Alle eigenen Presets EINES Bereichs als Sammlung herunterladen. */
export function exportAllPresets(section: PanelSection): void {
  const presets = usePresets.getState().presets.filter((p) => !p.builtin && presetSection(p) === section)
  download(
    `meteojunkie-presets-${section}.json`,
    JSON.stringify({ schemaVersion: PRESET_SCHEMA_VERSION, presets }, null, 2),
  )
}
