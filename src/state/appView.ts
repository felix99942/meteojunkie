// Oberste Ansichts-Navigation der Website. Bewusst ein eigener, minimaler Store
// (kein react-router, keine Kopplung an den komplexen Workbench-State).
//
// Bereiche der Tab-Reihe: das klassische Meteogramm (EIN Ort, EIN Modell, gestapelte
// Standardgrößen — `ClassicMeteogram`), Punktprognosen (der frühere
// „Meteogramm"-Bereich: freie Variable/Modellwahl, Karte, bis zu 6 Panels —
// intern weiter `workbench`, nur umbenannt), Ensemble, Vertikalprofil und die
// Österreich-Klimakarte und die Verifikation (Vorhersage gegen Messung).
// Ensemble und Profil waren früher Panel-MODI innerhalb
// der Workbench; als eigene Bereiche sind sie leichter zu finden und der
// Modus-Dropdown im Panel-Kopf bleibt auf die zwei Fälle beschränkt, zwischen
// denen man wirklich hin und her springt (Punktprognosen ↔ Karte).
//
// „workbench“/ensemble/profile teilen sich EINE Panel-Sammlung
// (state/workbench.ts): PanelConfig führt Meteogramm-, Ensemble- und
// Profil-Einstellungen ohnehin in getrennten Feldern, deshalb überlebt jede
// Einstellung den Bereichswechsel. `classic` (das klassische Meteogramm)
// braucht dieses Panel-Raster NICHT — eigenes, schlankes Gerüst wie die
// Klimakarte, nur `lockedLocation` wird geteilt (siehe ClassicMeteogram).

import { create } from 'zustand'
import { registerResume, takeResume } from '../lib/resume'

// 'classic' statt 'meteogram': PanelConfig.mode kennt bereits ein 'meteogram'
// (Panel-MODUS: Linienchart vs. Karte, siehe workbench.ts) — ein zweites,
// andersartiges 'meteogram' als AppView-Id wäre verwechselbar.
export type AppView =
  /**
   * Startseite (seit 2026-11-02): Windströmung des aktuellen IFS-Laufs über
   * Europa und je Bereich eine Kachel. Das Logo in der Navigation führt hierher.
   */
  | 'home'
  | 'classic'
  | 'workbench'
  | 'ensemble'
  | 'profile'
  | 'at-klima'
  /**
   * MOS-Punktvorhersage (DWD MOSMIX). Bis 2026-11-02 ein Umschalter INNERHALB
   * von `at-klima` („Klima + MOS") — mit der Gliederung nach Vorhersage und
   * Beobachtung gehört sie zur Vorhersage, die Klimakarte zur Beobachtung.
   */
  | 'mos'
  /**
   * TAWES (seit 2026-11-12): alle Messgrößen der österreichischen Wetterstationen im
   * 10-Minuten-Takt über die letzten 3 Tage. Getrennt von der Klimakarte, die nach dem
   * Zeitraum gegen das Normal fragt — hier geht es um „was misst das Netz jetzt".
   */
  | 'tawes'
  /**
   * LAWIS (seit 2026-12-16, auf Wunsch eigener Bereich — der Name des eingestellten
   * Lawinen-Informationssystems, „auch wenn es nicht mehr so heißt"): die automatischen
   * Stationen der Lawinenwarndienste, aktueller Stand (`config/lawis.ts`, `LawisPanel`).
   */
  | 'lawis'
  /**
   * Hochnebel (seit 2026-12-16, auf Wunsch): Nebelobergrenze und Inversion je Becken aus den
   * TAWES-Stationen (`config/fog.ts`, `FogPanel`, docs/hochnebel.md).
   */
  | 'nebel'
  /**
   * Verifikation: was wurde vorhergesagt, was ist eingetroffen. Eigener
   * Bereich, weil er als einziger BEIDE Welten der Seite zusammenbringt —
   * Open-Meteo-Modellläufe und gemessene GeoSphere-Stationswerte — und weil er
   * rückwärts blickt, während alles andere nach vorn schaut.
   */
  | 'verify'
  /**
   * Föhn-Diagnose: Druckdifferenz über den Alpenhauptkamm (Modelle und
   * Ensemble), Kammwind, Lee-Station und ein Kriterien-Streifen. Eigenes
   * Gerüst wie das klassische Meteogramm — die Punkte sind durch die
   * Föhnachse fest vorgegeben, `lockedLocation` spielt hier keine Rolle.
   */
  | 'foehn'
  /**
   * Niederschlagsradar (DWD-Komposit RV, 5-Minuten-Bilder plus 2-h-Nowcast).
   * Eigener Bereich mit eigenem Gerüst: er hängt an KEINER der übrigen
   * Datenquellen — keine Open-Meteo-Abrufe, kein Zeitraster der Workbench,
   * kein Panel-Modell —, sondern holt fertige Karten beim DWD (siehe
   * `config/radar.ts`). Dort liegt auch die gemessene Abdeckungsgrenze.
   */
  | 'radar'
  /**
   * Satellitenbilder (EUMETSAT/EUMETView): MTG alle 10 Minuten, MSG alle 15.
   * Eigener Bereich mit demselben Gerüst wie das Radar — er teilt sich dessen
   * Zeit- und Bildmechanik (`config/wmsTime.ts`), hängt aber an einer anderen
   * Quelle und zeigt eine andere Fläche (siehe `config/satellite.ts`).
   */
  | 'satellite'
  /**
   * Modellkarten (Tab „Modellkarten", Id historisch `globe`): ECMWF IFS,
   * ICON-EU und ICON-D2 als Globus oder flache Karte. Eigenes Gerüst wie Radar
   * und Satellit (Zeitschieber, MapLibre), aber Modellausgabe statt fremder
   * Karten — die Felder kommen direkt von ECMWF und vom DWD, verarbeitet im
   * Deploy, weil Gitter über Open-Meteo das Budget um Größenordnungen sprengen
   * (siehe `config/globe.ts`).
   */
  | 'globe'
  /**
   * Luftqualität am Punkt (CAMS über Open-Meteo): Europäischer
   * Luftqualitätsindex, Feinstaub, NO₂, Ozon, Wüstenstaub. Eigenes Gerüst wie
   * das klassische Meteogramm, teilt sich `lockedLocation` (siehe
   * `config/airQuality.ts`).
   */
  | 'air'
  /**
   * Impressum/Offenlegung. Kein Werkzeug-Bereich — steht nicht in der
   * Tab-Reihe, sondern hinter dem kleinen Link am rechten Rand der Navigation
   * (siehe AppNav). Als AppView geführt, weil die Anbieterkennzeichnung
   * „leicht erkennbar, unmittelbar erreichbar und ständig verfügbar" sein
   * muss: aus jedem Bereich ein Klick, ohne Router und ohne Modal, das man
   * wegklickt und nicht wiederfindet.
   */
  | 'impressum'
  /**
   * Flugwetter (seit 2026-12-09, Stufe 1: METAR, TAF, SIGMET — `AviationPanel`).
   * Vorerst NUR lokal in der Navigation (`AVIATION_NAV_ENABLED`); veröffentlicht
   * nur über den Link `/flugwetter` erreichbar (siehe `viewFromPath`).
   */
  | 'aviation'

/** Bereiche, die das Panel-Raster benutzen (Klimakarte UND klassisches Meteogramm nicht). */
export type PanelSection = 'workbench' | 'ensemble' | 'profile'

export function isPanelSection(view: AppView): view is PanelSection {
  return view === 'workbench' || view === 'ensemble' || view === 'profile'
}

/** Aktive Panel-Sektion; außerhalb des Rasters (Klimakarte) gilt 'workbench'. */
export function activePanelSection(): PanelSection {
  const v = useAppView.getState().view
  return isPanelSection(v) ? v : 'workbench'
}

/** Bereiche mit eigenem Pfad. Nur das Flugwetter — es steht live in keiner Navigation. */
const VIEW_PATHS: Partial<Record<AppView, string>> = { aviation: 'flugwetter' }

function basePath(): string {
  return import.meta.env.BASE_URL ?? '/'
}

/** Bereich aus dem aufgerufenen Pfad, sonst die Startseite. */
export function viewFromPath(pathname: string, base = '/'): AppView {
  const rest = pathname.startsWith(base) ? pathname.slice(base.length) : pathname.replace(/^\//, '')
  const clean = rest.replace(/\/+$/, '')
  for (const [view, path] of Object.entries(VIEW_PATHS)) if (path === clean) return view as AppView
  return 'home'
}

/**
 * Adresszeile nachführen: im Flugwetter `/flugwetter` (damit Neuladen und
 * Lesezeichen dort bleiben), in jedem anderen Bereich wieder die Wurzel — sonst
 * stünde nach einem Wechsel weiter `/flugwetter` da und ein Neuladen spränge zurück.
 */
function syncPath(view: AppView) {
  if (typeof window === 'undefined') return
  const target = basePath() + (VIEW_PATHS[view] ?? '')
  if (window.location.pathname !== target) window.history.replaceState(null, '', target + window.location.search)
}

interface AppViewStore {
  view: AppView
  setView: (view: AppView) => void
}

/** Nach einem automatischen Neuladen derselbe Bereich wie vorher (`lib/resume.ts`). */
const isView = (v: unknown): v is AppView => typeof v === 'string' && v !== 'impressum' && v.length < 40
function initialView(): AppView {
  if (typeof window === 'undefined') return 'home'
  return takeResume('view', isView) ?? viewFromPath(window.location.pathname, basePath())
}

export const useAppView = create<AppViewStore>((set) => ({
  /**
   * Startbereich: die Startseite (seit 2026-11-02). Davor das klassische
   * Meteogramm, noch früher `workbench` — und das
   * das wäre in der veröffentlichten Version ein Start in einem Bereich, den
   * die Navigation gar nicht mehr zeigt (`POINT_FORECASTS_ENABLED`). „Wie
   * man's kennt" ist ohnehin der bessere erste Blick.
   */
  view: initialView(),
  setView: (view) => {
    syncPath(view)
    set({ view })
  },
}))

registerResume('view', () => useAppView.getState().view)
