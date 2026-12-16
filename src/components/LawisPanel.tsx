// Bereich LAWIS: die automatischen Stationen der Lawinenwarndienste in Österreich, aktueller
// Stand (seit 2026-12-16, auf Wunsch eigener Menüpunkt statt Ebene in TAWES). Daten und Quellen
// in `config/lawis.ts`, Größen in `config/lawisParams.ts`, geschrieben vom Worker-Cron
// (`worker/avalanche.ts`) alle 10 Minuten.

import { useEffect, useMemo, useState } from 'react'
import type { AtStation } from '../api/geosphere'
import { loadLawis } from '../api/lawis'
import { colorForValue } from '../config/colorscales'
import { LAWIS_SOURCES, type LawisFile, type LawisStation } from '../config/lawis'
import { DEFAULT_LAWIS_PARAM, getLawisParam, LAWIS_GROUPS, LAWIS_PARAMS, lawisValue } from '../config/lawisParams'
import { AtClimateMap } from './AtClimateMap'
import { AtRankList } from './AtRankList'
import { LawisStationCard } from './LawisStationCard'

const fmtClock = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Vienna',
  weekday: 'short',
  day: 'numeric',
  month: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
/** Nachladen, solange der Bereich offen ist — der Cron schreibt alle 10 Minuten */
const RELOAD_MS = 5 * 60_000
/** Datei älter als das: der Cron steht */
const STALE_MS = 60 * 60_000

/** Für Karte und Rangliste: die Station in der Form der Klimakarte, Betreiber in der Bundesland-Spalte */
const asAtStation = (s: LawisStation, i: number): AtStation => ({
  id: i,
  name: s.name,
  state: s.op,
  lat: s.lat,
  lon: s.lon,
  altitude: s.z,
  validFrom: null,
  validTo: null,
  isActive: true,
  hasSunshine: false,
  hasRadiation: false,
  has10min: false,
})

export function LawisPanel() {
  const [file, setFile] = useState<LawisFile | null>(null)
  const [error, setError] = useState(false)
  const [paramKey, setParamKey] = useState(DEFAULT_LAWIS_PARAM)
  const [barbs, setBarbs] = useState(true)
  const [selected, setSelected] = useState<LawisStation | null>(null)
  const [showRank, setShowRank] = useState(false)
  const [rankHover, setRankHover] = useState<number | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    loadLawis(reload > 0).then((f) => {
      if (cancelled) return
      if (f) setFile(f)
      setError(!f)
    })
    return () => {
      cancelled = true
    }
  }, [reload])
  useEffect(() => {
    const t = window.setInterval(() => setReload((n) => n + 1), RELOAD_MS)
    return () => window.clearInterval(t)
  }, [])

  const param = getLawisParam(paramKey)
  const withBarbs = barbs && !!param.barbs
  const list = useMemo(() => file?.stations ?? [], [file])
  const stations = useMemo(() => list.map(asAtStation), [list])

  const { values, colors, dirs, covered } = useMemo(() => {
    const now = Date.now()
    const values: (number | null)[] = []
    const colors: (string | null)[] = []
    const dirs: (number | null)[] = []
    let covered = 0
    for (const s of list) {
      const raw = lawisValue(param, s, now)
      const v = raw == null ? null : Number(raw.toFixed(param.decimals))
      values.push(v)
      colors.push(v == null ? null : colorForValue(param.scale, v))
      dirs.push(s.v.dw ?? null)
      if (v != null) covered++
    }
    return { values, colors, dirs, covered }
    // `reload` rechnet das Alter der Messungen neu, auch wenn die Datei gleich bleibt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, param, reload])

  const generated = file ? Date.parse(file.generated) : null
  const stale = generated != null && Date.now() - generated > STALE_MS
  const failed = file ? Object.entries(file.sources).filter(([, v]) => typeof v === 'string') : []
  const selectedIdx = selected ? list.indexOf(selected) : -1

  return (
    <div className="atclima tawes">
      <div className="atclima-bar">
        <span className="atclima-title">LAWIS · Lawinenstationen Österreich</span>
        <label className="atclima-ctrl">
          <span className="label-muted">Größe</span>
          <select
            value={paramKey}
            onChange={(e) => {
              setParamKey(e.target.value)
              e.currentTarget.blur()
            }}
          >
            {LAWIS_GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {LAWIS_PARAMS.filter((p) => p.group === g).map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {param.barbs && (
          <label className="atclima-ctrl" title="Richtung und Stärke als Windfiedern statt als Zahl">
            <input type="checkbox" checked={barbs} onChange={(e) => setBarbs(e.target.checked)} /> Windfiedern
          </label>
        )}
        <span className="atclima-sub">
          {error && !file ? (
            '⚠ Stationen nicht ladbar'
          ) : !file ? (
            'lädt …'
          ) : (
            <>
              {covered} von {list.length} Stationen · Werte in {param.unit}
              {stale && generated != null && (
                <span className="atclima-stale" title="Die Datei wird alle 10 Minuten erneuert. Älter als eine Stunde heißt: der Cron steht.">
                  {' '}
                  ⚠ Stand {fmtClock.format(new Date(generated))}
                </span>
              )}
              {failed.length > 0 && (
                <span className="label-muted lawis-missing" title={failed.map(([k, v]) => `${k}: ${v}`).join('\n')}>
                  {' '}
                  · noch nicht verfügbar:{' '}
                  {failed.map(([k]) => (LAWIS_SOURCES.find((x) => x.id === k)?.label ?? k).replace(/^LWD /, '')).join(', ')}
                </span>
              )}
            </>
          )}
        </span>
      </div>
      <div className="atclima-body">
        {!file ? (
          <div className="panel-placeholder">{error ? 'Stationen nicht ladbar' : 'Lade Stationen …'}</div>
        ) : (
          <>
            <AtClimateMap
              stations={stations}
              colors={colors}
              values={values}
              unit={param.unit}
              barbDirs={withBarbs ? dirs : undefined}
              onSelect={(i) => setSelected(list[i])}
              highlightIdx={rankHover}
              markedIdx={selectedIdx >= 0 ? selectedIdx : null}
            />
            {!showRank && (
              <div className="atmap-tools">
                <button
                  type="button"
                  className="atmap-toolbtn"
                  onClick={() => setShowRank(true)}
                  title="Alle Stationen durchsuchen und nach Wert reihen — Hover markiert die Station, Klick öffnet ihre Werte"
                >
                  <span aria-hidden="true">🔍</span> Rangliste &amp; Stationssuche
                </button>
              </div>
            )}
            {showRank && (
              <AtRankList
                stations={stations}
                values={values}
                unit={param.unit}
                title={`${param.label} · ${generated != null ? fmtClock.format(new Date(generated)) : ''}`}
                description={param.description}
                signed={!!param.signed}
                onSelect={(i) => setSelected(list[i])}
                onHover={setRankHover}
                onClose={() => {
                  setShowRank(false)
                  setRankHover(null)
                }}
              />
            )}
            <div className="atmap-headline">
              <span className="atmap-headline-main" title={param.description}>
                {param.label} · Stand {generated != null ? fmtClock.format(new Date(generated)) : '—'}
              </span>
              <span className="atmap-headline-sub">
                {param.unit} · letzte Messung je Station (höchstens 3 h alt), ungeprüft
              </span>
            </div>
            {selected && <LawisStationCard station={selected} onClose={() => setSelected(null)} />}
          </>
        )}
      </div>
      <span className="attribution atclima-attribution">
        Datenquellen:{' '}
        {LAWIS_SOURCES.map((src, i) => (
          <span key={src.id}>
            {i > 0 && ', '}
            <a href={src.home} target="_blank" rel="noreferrer">
              {src.label}
            </a>
            {src.license && (
              <>
                {' '}(
                <a href={src.license.url} target="_blank" rel="noreferrer">
                  {src.license.name}
                </a>
                )
              </>
            )}
          </span>
        ))}
        . Stationslisten gefunden über{' '}
        <a href="https://gitlab.com/albina-euregio/linea" target="_blank" rel="noreferrer">
          LINEA
        </a>{' '}
        (avalanche.report). Stationen von GeoSphere stehen unter TAWES.
      </span>
    </div>
  )
}
