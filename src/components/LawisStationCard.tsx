// Klick auf eine Station im Bereich LAWIS: ihre aktuellen Werte als Tabelle und, wo die Quelle
// eine Zeitreihe anbietet (`LawisSource.series`, bisher Tirol), Verlaufsdiagramme aus der
// SMET-Datei der Station — vom Browser erst beim Klick geladen, eine Datei je Station.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lawisSeriesUrl, loadLawisSeries } from '../api/lawis'
import { chartHasData, type ChartDef } from '../config/chartDef'
import { LAWIS_MAX_AGE_MS, LAWIS_SOURCES, type LawisSpan, type LawisStation, type LawisValues } from '../config/lawis'
import type { SmetSeries } from '../config/smet'
import { ChartRow } from './ChartStack'

const TZ = 'Europe/Vienna'
const fmtAxisWeek = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, weekday: 'short', hour: '2-digit' })
const fmtAxisYear = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: 'numeric', month: 'short' })
const fmtReadout = new Intl.DateTimeFormat('de-DE', {
  timeZone: TZ,
  weekday: 'short',
  day: 'numeric',
  month: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

function seriesCharts(s: SmetSeries): ChartDef[] {
  const charts: ChartDef[] = [
    {
      title: 'Schneehöhe',
      unit: 'cm',
      zeroBased: true,
      minTop: 10,
      curves: [{ label: 'Schnee', color: '#9085e9', type: 'line', values: s.hs, fill: 0.2 }],
    },
    {
      title: 'Temperatur',
      unit: '°C',
      readoutLabels: true,
      curves: [
        { label: 'Luft', color: '#d95926', type: 'line', values: s.ta },
        { label: 'Taupunkt', color: '#3f9fd8', type: 'line', values: s.td, width: 1.2 },
        { label: 'Schneeoberfläche', color: '#c9c3f5', type: 'line', values: s.tss, width: 1, dash: [4, 3] },
      ],
      refLines: [{ value: 0, color: 'rgba(120,170,230,0.6)', dash: [3, 3] }],
    },
    {
      title: 'Wind',
      unit: 'km/h',
      readoutLabels: true,
      zeroBased: true,
      minTop: 25,
      curves: [
        { label: 'Mittel', color: '#199e70', type: 'line', values: s.vw, direction: s.dw },
        { label: 'Böe', color: '#e9a23b', type: 'line', values: s.vwx, dash: [4, 3], width: 1.2 },
      ],
    },
    {
      title: 'Relative Feuchte',
      unit: '%',
      range: [0, 100],
      curves: [{ label: 'rF', color: '#3bb488', type: 'line', values: s.rh }],
    },
    {
      title: 'Niederschlag je Messintervall',
      unit: 'mm',
      zeroBased: true,
      minTop: 0.5,
      curves: [{ label: 'RR', color: '#3987e5', type: 'bars', values: s.psum }],
    },
  ]
  return charts.map((c) => ({ ...c, curves: c.curves.filter((k) => k.values.some((v) => v != null)) })).filter(chartHasData)
}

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
  const [span, setSpan] = useState<LawisSpan>('woche')
  const [maximized, setMaximized] = useState(false)
  /** Gemeinsamer Zoombereich aller Diagramme (Sekunden), null = ganzer Zeitraum */
  const [range, setRange] = useState<[number, number] | null>(null)
  /** Werte am Mauszeiger: der überfahrene Termin, für alle Diagramme gemeinsam (wie im Meteogramm) */
  const [readoutMs, setReadoutMs] = useState<number | null>(null)
  const hoverRef = useRef<number | null>(null)
  const onHover = useCallback((ms: number | null) => {
    if (ms === hoverRef.current) return
    hoverRef.current = ms
    setReadoutMs(ms)
  }, [])
  const url = lawisSeriesUrl(station, span)
  /** undefined = lädt, null = nicht ladbar */
  const [series, setSeries] = useState<{ url: string; s: SmetSeries | null } | undefined>(undefined)

  // Anderer Zeitraum oder andere Station: Zoom zurück
  useEffect(() => setRange(null), [url])

  useEffect(() => {
    if (!url) return
    let cancelled = false
    loadLawisSeries(url).then((s) => {
      if (!cancelled) setSeries({ url, s })
    })
    return () => {
      cancelled = true
    }
  }, [url])

  const current = series?.url === url ? series : undefined
  const { xs, charts } = useMemo(() => {
    const s = current?.s
    if (!s) return { xs: [] as number[], charts: [] as ChartDef[] }
    return { xs: s.t.map((t) => t / 1000), charts: seriesCharts(s) }
  }, [current])
  const syncKey = `lawis-${station.id}-${span}`

  return (
    <div className={url ? `atdetail${maximized ? ' is-max' : ''}` : 'atdetail lawis-card'}>
      <div className="atdetail-head">
        <div>
          <strong>{station.name}</strong>
          {station.z != null && <span className="label-muted"> · {station.z} m</span>}
        </div>
        <div className="atdetail-headbtns">
          {url && (
            <button
              type="button"
              className="atdetail-close"
              onClick={() => setMaximized((m) => !m)}
              title={maximized ? 'Zurück zur kleinen Ansicht' : 'Vergrößern — Diagramme über die ganze Karte'}
            >
              {maximized ? '❐' : '⛶'}
            </button>
          )}
          <button type="button" className="atdetail-close" onClick={onClose} title="Schließen">
            ✕
          </button>
        </div>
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
      {!url && (
        <>
          <div className="atdetail-sub">Letzte Messung aus der Stationsliste des Warndienstes, ungeprüft.</div>
          <div className="atdetail-sub label-muted lawis-missing">Verlauf: Daten noch nicht verfügbar</div>
        </>
      )}
      {url && (
        <>
          <div className="atdetail-sub lawis-span">
            <span>
              Verlauf · 10-Minuten-Werte · Ortszeit Wien ·{' '}
              <span className="label-muted">Ziehen = Zoom, Doppelklick = alles</span>
              {range && (
                <button type="button" className="lawis-unzoom" onClick={() => setRange(null)}>
                  ganzer Zeitraum
                </button>
              )}
            </span>
            <span className="lawis-span-btns">
              {(
                [
                  ['woche', '7 Tage'],
                  ['winter', '1 Jahr'],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" className={span === k ? 'active' : ''} onClick={() => setSpan(k)} title={k === 'winter' ? 'Ganzes Jahr, rund 1 MB' : undefined}>
                  {label}
                </button>
              ))}
            </span>
          </div>
          {current === undefined && <div className="panel-placeholder">Lade Verlauf …</div>}
          {current && !current.s && <div className="panel-placeholder">Verlauf nicht ladbar</div>}
          {charts.map((c, ci) => (
            <div key={c.title} className="atfc-chart">
              <div className="atfc-chartcap">
                <span>
                  {c.title} <span className="label-muted">({c.unit})</span>
                </span>
                {c.curves.length > 1 && (
                  <span className="atfc-legend">
                    {c.curves.map((k) => (
                      <span key={k.label}>
                        <i style={{ background: k.color }} /> {k.label}
                      </span>
                    ))}
                  </span>
                )}
              </div>
              <ChartRow
                xs={xs}
                chart={c}
                tz={TZ}
                axisFmt={span === 'woche' ? fmtAxisWeek : fmtAxisYear}
                syncKey={syncKey}
                zoom={{ range, onChange: setRange }}
                readoutTime={readoutMs ?? undefined}
                readoutLabel={ci === 0 && readoutMs != null ? fmtReadout.format(new Date(readoutMs)) : undefined}
                onHoverTime={onHover}
              />
            </div>
          ))}
        </>
      )}
    </div>
  )
}
