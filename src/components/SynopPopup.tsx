// Die ganze Meldung einer SYNOP-Station am Zeiger (Stationsebene im Globus).
import type { SynopStation } from '../config/synop'
import { synopWxLabel } from '../config/synop'
import { toOcta } from '../config/wmo'

function hhmm(iso: string): string {
  return `${iso.slice(11, 16)} UTC`
}

function dayHhmm(iso: string, ref: string): string {
  return iso.slice(0, 10) === ref.slice(0, 10) ? hhmm(iso) : `${iso.slice(8, 10)}.${iso.slice(5, 7)}. ${hhmm(iso)}`
}

function periodText(h: number): string {
  return h < 1 ? `${Math.round(h * 60)} min` : `${Math.round(h)} h`
}

const DIRS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']

function nice(name: string): string {
  // GTS-Namen kommen oft in Großbuchstaben („WIEN/HOHE WARTE")
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s/(-])\p{L}/gu, (m) => m.toUpperCase()) : name
}

export function SynopPopup({ s, x, y, width, height, model }: { s: SynopStation; x: number; y: number; width: number; height: number; model?: string }) {
  const rows: [string, string][] = []
  if (s.T != null) rows.push(['Temperatur', `${s.T.toFixed(1)} °C`])
  if (s.Td != null) rows.push(['Taupunkt', `${s.Td.toFixed(1)} °C`])
  if (s.p != null) rows.push(['Luftdruck', `${s.p.toFixed(1)} hPa`])
  if (s.ff != null)
    rows.push([
      'Wind',
      s.ff < 0.5 ? 'still' : `${s.dd != null ? `${DIRS[Math.round(s.dd / 22.5) % 16]} ` : ''}${Math.round(s.ff * 3.6)} km/h`,
    ])
  if (s.fx != null) rows.push([`Böe (${periodText(s.fxh ?? 1)})`, `${Math.round(s.fx * 3.6)} km/h`])
  if (s.ww != null) rows.push(['Wetter', synopWxLabel(s.ww)])
  if (s.N != null) rows.push(['Bedeckung', `${toOcta(s.N)}/8`])
  if (s.vv != null) rows.push(['Sicht', s.vv < 1000 ? `${s.vv} m` : `${(s.vv / 1000).toFixed(s.vv < 10000 ? 1 : 0)} km`])
  if (s.sd != null) rows.push(['Schneehöhe', `${s.sd} cm`])
  for (const [h, [v, t]] of Object.entries(s.rr ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]))) {
    rows.push([`Niederschlag ${h} h`, `${v.toFixed(1)} mm${t !== s.t ? ` (bis ${dayHhmm(t, s.t)})` : ''}`])
  }
  const left = x > width - 260 ? x - 250 : x + 16
  const top = y > height - 40 - rows.length * 17 ? Math.max(4, y - 30 - rows.length * 17) : y + 14
  return (
    <div className="cloudtop-tip synop-popup" style={{ left, top }}>
      <span className="synop-popup-head">
        <strong>{s.name ? nice(s.name) : `Station ${s.id}`}</strong>
        <span>
          {s.src === 'metar' ? `METAR ${s.id}` : `SYNOP ${s.id}`}
          {s.z != null ? ` · ${s.z} m` : ''} · Meldung {hhmm(s.t)}
        </span>
      </span>
      <table>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {model && <span className="synop-popup-model">Modell darunter — {model}</span>}
    </div>
  )
}
