// Schriftzug „meteojunkie" für Leiste und Startseite. In der Weihnachtszeit
// (1. Dezember bis 6. Januar, auf Wunsch) sitzt eine Zipfelmütze auf dem „ie".
// Der Zeitraum steht im Code, damit die Mütze von selbst verschwindet; die
// Seite lädt nach einem Tageswechsel ohnehin neu (`lib/staleReload.ts`).

import { isChristmasSeason } from '../lib/christmas'

// Die Mütze sitzt auf dem i-Punkt (Krempe dort mittig), der Zipfel kippt
// nach rechts über das „e" und baumelt (`.brand-hat-tail` schwingt um den Knick).
function SantaHat() {
  return (
    <svg className="brand-hat" viewBox="0 0 100 100" aria-hidden="true">
      {/* außen Windlage (Startseite, `--hat-lean`), dann der Zipfel in zwei
          Gliedern: der Ansatz pendelt, das Ende mit dem Bommel pendelt im
          selben Takt VERZÖGERT mit — so läuft eine Welle zur Spitze hin */}
      <g className="brand-hat-wind">
        <g className="brand-hat-tail">
          <path d="M38 22 Q 56 12 70 20 L 64 31 Q 56 26 44 34 Z" fill="#c42426" />
          <g className="brand-hat-tip">
            <path d="M64 18 Q 78 24 82 40 Q 84 48 82 54 L 74 52 Q 74 40 60 30 Z" fill="#c42426" />
            <circle cx="79" cy="60" r="8" fill="#f4f6f8" />
          </g>
        </g>
      </g>
      <path d="M12 84 Q 20 44 36 22 Q 44 20 48 30 Q 50 58 50 84 Z" fill="#d42a2a" />
      <path d="M34 84 Q 40 52 46 30 Q 50 58 50 84 Z" fill="#a81d22" opacity="0.5" />
      <rect x="6" y="78" width="50" height="14" rx="7" fill="#f4f6f8" />
    </svg>
  )
}

export function BrandName() {
  if (!isChristmasSeason()) return <>meteojunkie</>
  return (
    <>
      meteojunk
      <span className="brand-ie">
        ie
        <SantaHat />
      </span>
    </>
  )
}
