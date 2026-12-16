// Klick auf eine Station im Bereich LAWIS: ihre aktuellen Werte als Tabelle. Eine
// Zeitreihe gäbe es nur als SMET-Datei je Station — noch nicht eingebaut.

import { LAWIS_MAX_AGE_MS, LAWIS_SOURCES, type LawisStation, type LawisValues } from '../config/lawis'

const ROWS: { key: keyof LawisValues; label: string; unit: string; decimals: number; signed?: true }[] = [
  { key: 'hs', label: 'Schneehöhe', unit: 'cm', decimals: 0 },
  { key: 'hsd24', label: 'Neuschnee 24 h', unit: 'cm', decimals: 0, signed: true },
  { key: 'hsd48', label: 'Neuschnee 48 h', unit: 'cm', decimals: 0, signed: true },
  { key: 'hsd72', label: 'Neuschnee 72 h', unit: 'cm', decimals: 0, signed: true },
  { key: 'tss', label: 'Schneeoberfläche', unit: '°C', decimals: 1 },
  { key: 'ta', label: 'Lufttemperatur', unit: '°C', decimals: 1 },
  { key: 'rh', label: 'Relative Feuchte', unit: '%', decimals: 0 },
  { key: 'vw', label: 'Wind', unit: 'km/h', decimals: 0 },
  { key: 'vwx', label: 'Böe', unit: 'km/h', decimals: 0 },
  { key: 'dw', label: 'Windrichtung', unit: '°', decimals: 0 },
  { key: 'rr24', label: 'Niederschlag 24 h', unit: 'mm', decimals: 1 },
  { key: 'rr48', label: 'Niederschlag 48 h', unit: 'mm', decimals: 1 },
  { key: 'rr72', label: 'Niederschlag 72 h', unit: 'mm', decimals: 1 },
]

const fmtTime = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Vienna',
  weekday: 'short',
  day: 'numeric',
  month: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

export function LawisStationCard({ station, onClose }: { station: LawisStation; onClose: () => void }) {
  const src = LAWIS_SOURCES.find((x) => x.id === station.src)
  const old = Date.now() - station.t > LAWIS_MAX_AGE_MS
  const rows = ROWS.filter((r) => station.v[r.key] != null)
  return (
    <div className="atdetail lawis-card">
      <div className="atdetail-head">
        <div>
          <strong>{station.name}</strong>
          {station.z != null && <span className="label-muted"> · {station.z} m</span>}
        </div>
        <button type="button" className="atdetail-close" onClick={onClose} title="Schließen">
          ✕
        </button>
      </div>
      <div className="atdetail-sub">
        {station.op}
        {src && src.label !== station.op ? ` · Liste ${src.label}` : ''} · gemessen {fmtTime.format(new Date(station.t))}
        {old && <span className="atclima-stale"> ⚠ älter als 3 h, in der Karte ausgeblendet</span>}
      </div>
      <table className="lawis-table">
        <tbody>
          {rows.map((r) => {
            const v = station.v[r.key]!
            const text = v.toLocaleString('de-DE', { minimumFractionDigits: r.decimals, maximumFractionDigits: r.decimals })
            return (
              <tr key={r.key}>
                <th>{r.label}</th>
                <td>
                  {r.signed && v > 0 ? '+' : ''}
                  {text} {r.unit}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="atdetail-sub">Letzte Messung aus der Stationsliste des Warndienstes, ungeprüft. Eine Zeitreihe gibt es hier noch nicht.</div>
    </div>
  )
}
