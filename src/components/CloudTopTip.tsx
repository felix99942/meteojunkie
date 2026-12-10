// Temperatur der Wolkenobergrenze DIREKT AM MAUSZEIGER (2026-12-10, auf Wunsch): im
// Satellitenbereich („Wolkenobergrenzen weltweit") und auf der Flugwetter-Kugel. Der Blick
// liegt beim Ablesen auf der Wolke unter dem Zeiger — eine Anzeige am Kartenrand zwingt
// ihn jedes Mal weg. Der Wert kommt aus `worldIrReadout` (`api/worldSatellite.ts`).

import type { MapPointer, WorldIrReadout } from '../api/worldSatellite'

const minus = (n: number) => String(Math.round(n)).replace('-', '−')

function hhmm(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`
}

/**
 * Schild neben dem Zeiger. Rechts unterhalb, nahe am rechten bzw. unteren Rand auf die
 * andere Seite geklappt, damit es nicht aus der Karte läuft. Ohne Wert (außerhalb der
 * Bilder) wird nichts gezeigt — ein „kein Wert" am Zeiger flackerte über jeder Lücke.
 */
export function CloudTopTip({
  pointer,
  readout,
  width,
  height,
}: {
  pointer: MapPointer
  readout: WorldIrReadout | null
  /** Größe der Karte in Pixeln, fürs Umklappen am Rand. */
  width: number
  height: number
}) {
  if (readout?.kind === 'nodata') return null
  const left = pointer.x > width - 190
  const up = pointer.y > height - 70
  const style = {
    left: pointer.x,
    top: pointer.y,
    transform: `translate(${left ? 'calc(-100% - 14px)' : '16px'}, ${up ? 'calc(-100% - 12px)' : '16px'})`,
  }
  return (
    <div className="cloudtop-tip" style={style} aria-live="polite">
      {readout?.kind === 'value' ? (
        <>
          <strong>
            {readout.clipped === 'warm' ? '≥ ' : readout.clipped === 'cold' ? '≤ ' : ''}
            {minus(readout.value)} °C
          </strong>
          <span>
            Wolkenobergrenze · {readout.sat.label} {hhmm(readout.time)}
            {readout.sat.source === 'eumetview' ? ' · ±3–5 K' : ''}
          </span>
        </>
      ) : readout?.kind === 'ambiguous' ? (
        <span>Wolkenrand — kein eindeutiger Wert</span>
      ) : (
        <span>…</span>
      )}
    </div>
  )
}
