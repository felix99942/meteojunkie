import { lazy, Suspense } from 'react'
import { TopBar } from './components/TopBar'
import { PanelGrid } from './components/PanelGrid'
import { ProfileSplit } from './components/ProfileSplit'
import { TimeScrubber } from './components/TimeScrubber'
import { AppNav, LegalCorner } from './components/AppNav'
import { AtSection } from './components/AtSection'
import { TawesPanel } from './components/TawesPanel'
import { LawisPanel } from './components/LawisPanel'
import { FogPanel } from './components/FogPanel'
import { ClassicMeteogram } from './components/ClassicMeteogram'
import { AirQualityPanel } from './components/AirQualityPanel'
import { VerifyPanel } from './components/VerifyPanel'
import { FoehnPanel } from './components/FoehnPanel'
import { Impressum } from './components/Impressum'
import { OpenMeteoAttribution, ReliefAttribution, SondeAttribution } from './components/Attribution'
import { POINT_FORECASTS_ENABLED } from './config/features'
import { isPanelSection, useAppView } from './state/appView'

// Der Radarbereich zieht MapLibre nach — wie die Feld-Karte per `lazy`
// abgetrennt, damit das Hauptbündel der übrigen Bereiche davon frei bleibt.
const RadarPanel = lazy(() => import('./components/RadarPanel').then((m) => ({ default: m.RadarPanel })))
const SatellitePanel = lazy(() =>
  import('./components/SatellitePanel').then((m) => ({ default: m.SatellitePanel })),
)
const ModelMapsSection = lazy(() => import('./components/ModelMapsSection').then((m) => ({ default: m.ModelMapsSection })))
// Startseite: holt ein Windfeld über den Worker-Pool der Modellkarten — abgetrennt
// wie diese, damit das Hauptbündel davon frei bleibt
// Flugwetter zieht nur die Canvas-Karte nach, ist aber selten benutzt — abgetrennt
const AviationPanel = lazy(() => import('./components/AviationPanel').then((m) => ({ default: m.AviationPanel })))
const LandingPage = lazy(() => import('./components/LandingPage').then((m) => ({ default: m.LandingPage })))


// Panel-Bereiche (Punktprognosen/Ensemble/Profil) teilen dasselbe Gerüst
// (TopBar, Panel-Raster, Zeit-Scrubber) und dieselben Panel-Configs — sie
// unterscheiden sich nur darin, WAS die Panels zeichnen (siehe
// state/appView.ts). Das klassische Meteogramm und die Klimakarte bringen
// ihr eigenes, schlankeres Gerüst mit.
export default function App() {
  const stored = useAppView((s) => s.view)
  /**
   * Sicherheitsnetz: steht der Bereich „Punktprognosen" trotz abgeschalteter
   * Navigation im Zustand (alter Zustand, direkter `setView`-Aufruf), wird
   * das klassische Meteogramm gezeigt statt eines Bereichs, den es in dieser
   * Version nicht gibt.
   */
  const view = !POINT_FORECASTS_ENABLED && stored === 'workbench' ? 'classic' : stored
  return (
    <div className="app">
      {/* Auf der Startseite KEINE Leiste (auf Wunsch): die drei Säulen dort
          SIND das Menü. Das Impressum bleibt erreichbar — unten auf der Seite */}
      {view !== 'home' && <AppNav />}
      {isPanelSection(view) ? (
        <>
          <TopBar />
          {/* Soundings: Ortswahl-Karte NEBEN dem Diagramm (nicht darüber —
              das nähme dem Skew-T die Höhe), mit ziehbarem Trenner. Die
              Karte zieht MapLibre nach und wird dort lazy geladen. */}
          {view === 'profile' ? <ProfileSplit /> : <PanelGrid />}
          <TimeScrubber />
          <div className="app-attribution">
            <OpenMeteoAttribution />
            {/* Das Relief gehört nur zum Soundings-Bereich — in den übrigen
                Panel-Bereichen gibt es keine Ortswahl-Karte. */}
            {view === 'profile' && <ReliefAttribution />}
            {view === 'profile' && <SondeAttribution />}
          </div>
        </>
      ) : view === 'classic' ? (
        <ClassicMeteogram />
      ) : view === 'air' ? (
        <AirQualityPanel />
      ) : view === 'verify' ? (
        <VerifyPanel />
      ) : view === 'foehn' ? (
        <FoehnPanel />
      ) : view === 'radar' ? (
        <Suspense fallback={<div className="panel-placeholder">Lade Radar…</div>}>
          <RadarPanel />
        </Suspense>
      ) : view === 'satellite' ? (
        <Suspense fallback={<div className="panel-placeholder">Lade Satellit…</div>}>
          <SatellitePanel />
        </Suspense>
      ) : view === 'globe' ? (
        <Suspense fallback={<div className="panel-placeholder">Lade Modellkarten…</div>}>
          <ModelMapsSection />
        </Suspense>
      ) : view === 'impressum' ? (
        <Impressum />
      ) : view === 'home' ? (
        <Suspense fallback={<div className="panel-placeholder">Lade …</div>}>
          <LandingPage />
        </Suspense>
      ) : view === 'aviation' ? (
        <Suspense fallback={<div className="panel-placeholder">Lade Flugwetter…</div>}>
          <AviationPanel />
        </Suspense>
      ) : view === 'mos' ? (
        <AtSection mode="vorhersage" />
      ) : view === 'tawes' ? (
        <div className="atsection">
          <TawesPanel />
        </div>
      ) : view === 'nebel' ? (
        <div className="atsection">
          <FogPanel />
        </div>
      ) : view === 'lawis' ? (
        <div className="atsection">
          <LawisPanel />
        </div>
      ) : (
        <AtSection mode="klima" />
      )}
      {view !== 'home' && <LegalCorner />}
    </div>
  )
}
