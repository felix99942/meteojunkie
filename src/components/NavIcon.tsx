// Kleine Strich-Symbole je Bereich (Startseite, 2026-12-16 auf Wunsch): ein
// Symbol erkennt man schneller als ein Wort. 24er-Raster, Strich in der
// aktuellen Textfarbe — die Säule färbt sie über `color` ein.

import type { AppView } from '../state/appView'

const PATHS: Partial<Record<AppView, string[]>> = {
  // Meteogramm: Kurve über einer Zeitachse
  classic: ['M3 20h18', 'M3 4v16', 'M5 15l4-5 3 3 4-6 4 4'],
  // Modellkarten: Globus mit Längen- und Breitenkreisen
  globe: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M3 12h18', 'M12 3c3 3 3 15 0 18', 'M12 3c-3 3-3 15 0 18'],
  // Ensemble: Fächer auseinanderlaufender Linien
  ensemble: ['M3 12c6 0 9-7 18-8', 'M3 12c6 0 10-2 18-3', 'M3 12c6 0 10 2 18 3', 'M3 12c6 0 9 7 18 8'],
  // Soundings: schräge Isothermen und Temperaturkurve
  profile: ['M4 20L12 4', 'M10 20L18 4', 'M16 20l4-8', 'M8 20c1-5 6-7 4-11s3-4 3-5'],
  // Föhn: Gebirge, Wind fällt auf der Leeseite herab
  foehn: ['M2 20l7-11 4 6 3-4 6 9z', 'M3 7h6c2 0 3 1 4 3', 'M14 4h3c2 0 3 2 4 5'],
  // MOS: Messpunkt mit Prognosekurve
  mos: ['M12 21s-6-6-6-10a6 6 0 1 1 12 0c0 4-6 10-6 10z', 'M12 8.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5'],
  // TAWES: Thermometer
  tawes: ['M10 14V5a2 2 0 1 1 4 0v9', 'M12 13a4 4 0 1 0 0 8a4 4 0 1 0 0-8', 'M16 7h3', 'M16 10h2'],
  // LAWIS: Berg mit Schneekappe und Pegel
  lawis: ['M2 20l7-12 4 6 3-4 6 10z', 'M7 11.4l2-3.4 2.3 3.4-1.3-.4-1 .9-1-.9z', 'M19 4v6', 'M18 6h2', 'M18 8h2'],
  // Hochnebel: Gipfel über einer Nebeldecke, Sonne darüber
  nebel: ['M5 15l5-7 3 4 2-2 4 5', 'M2 15h20', 'M3 18h18', 'M5 21h14', 'M18 3.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3'],
  // Radar: Kreise mit Strahl
  radar: ['M12 3a9 9 0 1 0 9 9', 'M12 7a5 5 0 1 0 5 5', 'M12 12l7-7', 'M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2'],
  // Satellit: Körper mit zwei Solarflügeln
  satellite: ['M9 9l6 6', 'M10 6l8 8-2 2-8-8z', 'M5 3l4 4-2 2-4-4z', 'M17 15l4 4-2 2-4-4z', 'M4 14a6 6 0 0 0 6 6'],
  // Klima: Balken über die Jahre
  'at-klima': ['M3 21h18', 'M6 21v-6', 'M10 21v-9', 'M14 21v-5', 'M18 21v-12'],
  // Luftqualität: Partikel in der Luft
  air: ['M3 9h10a3 3 0 1 0-3-3', 'M3 15h14a3 3 0 1 1-3 3', 'M19 6.5a.5.5 0 1 0 0 1a.5.5 0 1 0 0-1', 'M16 11a.5.5 0 1 0 0 1a.5.5 0 1 0 0-1'],
  // Verifikation: Zielscheibe
  verify: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M12 7.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9', 'M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2'],
  // Flugwetter: Flugzeug
  aviation: ['M10.5 3.5c0-1 3-1 3 0V9l7 4v2l-7-2v5l2 1.5V21l-3.5-1-3.5 1v-1.5l2-1.5v-5l-7 2v-2l7-4z'],
  // Punktprognosen: Panelraster
  workbench: ['M3 4h8v7H3z', 'M13 4h8v7h-8z', 'M3 13h8v7H3z', 'M13 13h8v7h-8z'],
}

export function NavIcon({ view, size = 20 }: { view: AppView; size?: number }) {
  const paths = PATHS[view]
  if (!paths) return null
  return (
    <svg
      className="nav-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
