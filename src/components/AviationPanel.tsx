// Flugwetter (seit 2026-12-09): METAR, TAF und SIGMET weltweit auf einer
// minimalistischen Kugel. Vorerst NICHT in der Navigation der veröffentlichten Seite
// (`AVIATION_NAV_ENABLED`), erreichbar über den Link `/flugwetter`; lokal steht der
// Knopf in der Leiste.
//
// Links die Kugel (`AviationGlobe`): alle ~5.200 METAR-Stationen in der Farbe ihrer
// Flugwetterkategorie, die SIGMET als Flächen. Rechts Suche und Schnellwahl
// Österreich, der gewählte Platz (METAR und TAF roh, je mit aufklappbarem Klartext)
// und die Liste der SIGMET.
//
// Daten: NOAA Aviation Weather Center über den eigenen Proxy (api/aviation.ts).

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useMetarPoints, useSigmets, useStationMetar, useStationTaf } from '../api/aviation'
import { useSatTimes } from '../api/worldSatellite'
import { GEO_SATS } from '../config/aviationSatellite'
import { setSatTimes } from '../render/aviationSatTiles'
import { useQuery } from '@tanstack/react-query'
import { loadGlobeMeta, setGlobeMeta } from '../api/globeData'
import { getGlobeModel, GLOBE_VARIABLES, runMs, type GlobeVarId } from '../config/globe'
import { globeTileUrl } from '../render/globeTiles'
import { nearestStepIndex, WX_LAYERS, wxClass, wxReadout } from '../config/aviationLayers'
import { loadGlobeField } from '../api/globeData'
import { sampleField, sampleWind, type GlobeField } from '../config/globe'
import type { ProbeResult } from './AviationGlobe'
import type { WindSampler } from '../render/windBarbs'
import {
  CATEGORY_COLORS,
  CATEGORY_TEXT,
  DEFAULT_AIRPORT,
  ageMinutes,
  airportOrder,
  describeCloud,
  describeWx,
  flightCategory,
  formatLevel,
  formatUtc,
  formatVisibility,
  formatWind,
  hazardInfo,
  metarTail,
  normalizeIcao,
  relativeHumidity,
  sigmetActive,
  tafGroupItems,
  tafGroupTitle,
  tafLines,
  type FlightCategory,
  type Metar,
  type Taf,
} from '../config/aviation'
import { AviationGlobe } from './AviationGlobe'

const CATEGORIES: FlightCategory[] = ['VFR', 'MVFR', 'IFR', 'LIFR']
/** Ab diesem Alter gilt eine METAR als veraltet (sie kommen halbstündlich bis stündlich). */
const OLD_MIN = 75

function CategoryBadge({ cat }: { cat: FlightCategory | null }) {
  if (!cat) return <span className="avwx-cat is-none">—</span>
  return (
    <span className="avwx-cat" style={{ background: CATEGORY_COLORS[cat] }} title={CATEGORY_TEXT[cat]}>
      {cat}
    </span>
  )
}

/** Zeilen „Größe: Wert" als Raster. */
function Items({ items }: { items: [string, string][] }) {
  return (
    <dl className="avwx-decoded">
      {items.map(([k, v], i) => (
        <div key={i} className="avwx-decoded-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function metarItems(m: Metar, now: number): [string, string][] {
  const age = ageMinutes(m.obsTime, now)
  const cat = flightCategory(m)
  const { trend, remarks } = metarTail(m.rawOb)
  const items: [string, string][] = [
    ['Beobachtet', `${formatUtc(m.obsTime)} · vor ${age} min${age > OLD_MIN ? ' — veraltet' : ''}`],
    ['Kategorie', cat ? `${cat}: ${CATEGORY_TEXT[cat]}` : 'nicht bestimmbar'],
    ['Wind', formatWind(m, true)],
    ['Sicht', formatVisibility(m.visib)],
  ]
  const wx = describeWx(m.wxString)
  if (wx) items.push(['Wetter', wx])
  items.push(['Wolken', m.clouds.length ? m.clouds.map(describeCloud).join('; ') : '—'])
  if (m.temp != null) {
    const rh = m.dewp != null ? ` · rel. Feuchte ${relativeHumidity(m.temp, m.dewp)} %` : ''
    items.push(['Temperatur', `${m.temp} °C, Taupunkt ${m.dewp ?? '—'} °C${rh}`])
  }
  if (m.altim != null) items.push(['QNH', `${Math.round(m.altim)} hPa`])
  if (trend) items.push(['Trend (2 h)', trend === 'NOSIG' ? 'keine wesentliche Änderung erwartet' : trend])
  if (remarks) items.push(['Bemerkungen', remarks])
  return items
}

function MetarBlock({ m, now, open, onToggle }: { m: Metar; now: number; open: boolean; onToggle: (o: boolean) => void }) {
  return (
    <>
      <div className="avwx-raw-label">METAR</div>
      <pre className="avwx-raw">{m.rawOb}</pre>
      <details className="avwx-explain" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
        <summary>Entschlüsselt</summary>
        <Items items={metarItems(m, now)} />
      </details>
    </>
  )
}

function TafBlock({ taf, open, onToggle }: { taf: Taf; open: boolean; onToggle: (o: boolean) => void }) {
  return (
    <>
      <div className="avwx-raw-label">
        TAF <span className="avwx-muted">· gültig {formatUtc(taf.validTimeFrom)} – {formatUtc(taf.validTimeTo)}</span>
      </div>
      <pre className="avwx-raw">{tafLines(taf.rawTAF).join('\n')}</pre>
      <details className="avwx-explain" open={open} onToggle={(e) => onToggle((e.target as HTMLDetailsElement).open)}>
        <summary>Entschlüsselt</summary>
        {taf.fcsts.map((f, i) => (
          <div key={i} className={`avwx-taf-group${f.fcstChange ? ' is-change' : ''}`}>
            <div className="avwx-taf-title">{tafGroupTitle(f)}</div>
            <Items items={tafGroupItems(f)} />
          </div>
        ))}
      </details>
    </>
  )
}

export function AviationPanel() {
  const points = useMetarPoints()
  const sigmets = useSigmets()
  const [selected, setSelected] = useState<string>(DEFAULT_AIRPORT)
  const metar = useStationMetar(selected)
  const taf = useStationTaf(selected)
  const [search, setSearch] = useState('')
  const [searchMsg, setSearchMsg] = useState<string | null>(null)
  const [focus, setFocus] = useState<{ lon: number; lat: number; key: number } | null>(null)
  // Klartext offen/zu bleibt beim Wechsel des Platzes erhalten
  const [metarOpen, setMetarOpen] = useState(false)
  const [tafOpen, setTafOpen] = useState(false)
  // Kartenebenen
  const [showSat, setShowSat] = useState(true)
  const satTimes = useSatTimes(showSat)
  const satKey = useMemo(() => {
    if (!showSat || !satTimes.data) return null
    // Termine vor dem Kachelabruf hinterlegen — die Kennung in der Adresse lässt MapLibre neu laden
    setSatTimes(satTimes.data)
    return GEO_SATS.map((s) => satTimes.data[s.id] ?? '-').join('|')
  }, [showSat, satTimes.data])
  // Wetterkarte aus ECMWF IFS (Kachel-Pipeline der Modellkarten)
  const [wx, setWx] = useState<GlobeVarId | ''>('')
  const [wxStep, setWxStep] = useState<number | null>(null) // null = Termin nächst jetzt
  const ifsMeta = useQuery({
    queryKey: ['avwx', 'ifs-meta'],
    enabled: wx !== '',
    queryFn: async () => {
      const m = await loadGlobeMeta('ecmwf-ifs')
      // vor dem ersten Kachelabruf: das Kachelprotokoll liest Raster und Kodierung von dort
      setGlobeMeta(m)
      return m
    },
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
  })
  const wxSteps = (wx && ifsMeta.data?.variables[wx]?.steps) || []
  const wxIdx = ifsMeta.data
    ? Math.min(wxStep ?? nearestStepIndex(wxSteps, runMs(ifsMeta.data), Date.now()), Math.max(0, wxSteps.length - 1))
    : 0
  const fieldUrl = wx && ifsMeta.data && wxSteps.length ? globeTileUrl('ecmwf-ifs', ifsMeta.data.runId, wx, wxSteps[wxIdx]) : null
  const wxVar = wx ? GLOBE_VARIABLES.find((v) => v.id === wx) : undefined
  // Werte am Zeiger und Windfiedern: dieselben Felder auf dem Hauptthread (die Kacheln
  // rechnet der Worker-Pool). Wind: die Komponenten derselben Fläche zum selben Termin.
  const wxRun = ifsMeta.data?.runId
  const wxHour = wxSteps.length ? wxSteps[wxIdx] : undefined
  const uvId = wx.startsWith('wind') ? (`uv${wx.slice(4)}` as GlobeVarId) : null
  const [wxFields, setWxFields] = useState<{ key: string; f: GlobeField; uv: GlobeField | null } | null>(null)
  const wxKey = wx && wxRun && wxHour != null ? `${wxRun}/${wx}/${wxHour}` : ''
  useEffect(() => {
    if (!wxKey || !wxRun || wxHour == null || !wx) return
    let live = true
    const hasUv = uvId && ifsMeta.data?.variables[uvId]?.steps.includes(wxHour)
    Promise.all([
      loadGlobeField('ecmwf-ifs', wxRun, wx, wxHour),
      hasUv ? loadGlobeField('ecmwf-ifs', wxRun, uvId, wxHour) : Promise.resolve(null),
    ])
      .then(([f, uv]) => live && setWxFields({ key: wxKey, f, uv }))
      .catch((err: unknown) => console.error('[avwx] Feld', err))
    return () => {
      live = false
    }
  }, [wxKey, wxRun, wx, wxHour, uvId, ifsMeta.data])
  const fields = wxFields?.key === wxKey ? wxFields : null
  const probe = useMemo(() => {
    if (!fields || !wx) return null
    return (lat: number, lon: number): ProbeResult | null => {
      const v = sampleField(fields.f, lat, lon)
      const uv = fields.uv ? sampleWind(fields.uv, lat, lon) : null
      const text = wxReadout(wx, v, uv)
      return text ? { text, cls: wxClass(wx, v) } : null
    }
  }, [fields, wx])
  const windSampler = useMemo<WindSampler | null>(() => {
    const uv = fields?.uv
    return uv ? (lat, lon) => sampleWind(uv, lat, lon) : null
  }, [fields])
  // Bezugszeit für Alter und Gültigkeit: der letzte Abruf, nicht jeder Render
  const now = points.dataUpdatedAt || Date.now()

  const all = useMemo(() => points.data ?? [], [points.data])
  const austria = useMemo(() => all.filter((p) => p.id.startsWith('LO')).sort(airportOrder), [all])
  const activeSigmets = useMemo(() => (sigmets.data ?? []).filter((s) => sigmetActive(s, now)), [sigmets.data, now])
  const counts = useMemo(() => {
    const c: Record<FlightCategory, number> = { VFR: 0, MVFR: 0, IFR: 0, LIFR: 0 }
    for (const p of all) if (p.cat) c[p.cat]++
    return c
  }, [all])

  const choose = (id: string, fly: boolean) => {
    setSelected(id)
    const p = all.find((x) => x.id === id)
    if (fly && p) setFocus({ lon: p.lon, lat: p.lat, key: Date.now() })
  }
  const onSearch = (e: FormEvent) => {
    e.preventDefault()
    const id = normalizeIcao(search)
    if (!id) return setSearchMsg('Bitte eine vierstellige ICAO-Kennung eingeben, z. B. LOWW.')
    setSearchMsg(all.some((p) => p.id === id) ? null : `${id}: keine aktuelle METAR in der Sammeldatei — TAF wird trotzdem gesucht.`)
    choose(id, true)
  }

  const m = metar.data
  /**
   * Die Einzelabfrage lieferte einmal eine drei Stunden alte METAR (LOWS 18:20Z),
   * während die Sammeldatei schon 20:50Z hatte — offenbar ein veralteter Stand an
   * einem AWC-Knoten. Ist die Sammeldatei neuer, wird EINMAL je Platz nachgeladen.
   */
  const point = all.find((p) => p.id === selected)
  const behind = !!(m && point && point.obsTime > m.obsTime)
  const retried = useRef(new Set<string>())
  useEffect(() => {
    if (behind && !retried.current.has(selected)) {
      retried.current.add(selected)
      void metar.refetch()
    }
  }, [behind, selected, metar])
  const error = points.error ?? sigmets.error

  return (
    <div className="avwx">
      <div className="avwx-bar">
        <h1>Flugwetter</h1>
        <span className="avwx-muted">
          {points.dataUpdatedAt ? `${all.length.toLocaleString('de-DE')} Stationen weltweit · abgerufen ${formatUtc(points.dataUpdatedAt / 1000, false)}` : 'lädt …'}
        </span>
        <span className="avwx-legend">
          {CATEGORIES.map((c) => (
            <span key={c} title={CATEGORY_TEXT[c]}>
              <i style={{ background: CATEGORY_COLORS[c] }} />
              {c} {counts[c].toLocaleString('de-DE')}
            </span>
          ))}
        </span>
        <span className="avwx-disclaimer">
          Keine amtliche Flugwetterberatung — für die Flugvorbereitung gelten Austro Control bzw. DWD.
        </span>
      </div>
      {error && <div className="avwx-error">Flugwetter nicht abrufbar: {String((error as Error).message ?? error)}</div>}
      <div className="avwx-body">
        <div className="avwx-map">
          <AviationGlobe
            points={all}
            sigmets={activeSigmets}
            selectedId={selected}
            onSelect={(id) => choose(id, false)}
            focus={focus}
            satelliteKey={satKey}
            fieldUrl={fieldUrl}
            fieldMaxZoom={getGlobeModel('ecmwf-ifs').maxzoom}
            probe={probe}
            windSampler={windSampler}
            satTimes={showSat ? satTimes.data : undefined}
          />
          <div className="avwx-layers">
            <label title="Infrarot 10,3–10,8 µm von fünf geostationären Satelliten: je Länge der nächste. Farben der NASA-Tabelle: grau = warm/tief, bunt ab etwa −30 °C = hohe, kalte Wolkenobergrenzen (Gewittertürme rot bis weiß).">
              <input type="checkbox" checked={showSat} onChange={(e) => setShowSat(e.target.checked)} /> Satellit Infrarot
            </label>
            <label title="Aus ECMWF IFS 0,25° gerechnet — Diagnose aus dem Modell, keine amtliche Vorhersage (WAFS-Karten sind nicht frei verfügbar)">
              <select
                value={wx}
                onChange={(e) => {
                  setWx(e.target.value as GlobeVarId | '')
                  setWxStep(null)
                }}
              >
                <option value="">Wetterkarte: aus</option>
                {WX_LAYERS.map((l) => (
                  <option key={l.varId} value={l.varId}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            {wx && ifsMeta.data && wxSteps.length > 0 && (
              <div className="avwx-wx-time">
                <input
                  type="range"
                  min={0}
                  max={wxSteps.length - 1}
                  value={wxIdx}
                  onChange={(e) => setWxStep(Number(e.target.value))}
                  aria-label="Termin der Wetterkarte"
                />
                <span>
                  {formatUtc((runMs(ifsMeta.data) + wxSteps[wxIdx] * 3_600_000) / 1000)} · +{wxSteps[wxIdx]} h
                </span>
                <span className="avwx-layer-info">ECMWF IFS, Lauf {formatUtc(runMs(ifsMeta.data) / 1000)}</span>
              </div>
            )}
            {wx && ifsMeta.isError && <span className="avwx-layer-info">Modelldaten nicht erreichbar</span>}
            {wx && ifsMeta.data && !wxSteps.length && <span className="avwx-layer-info">Im aktuellen Lauf nicht vorhanden</span>}
            {showSat && satTimes.data && (
              <div className="avwx-layer-info">
                {GEO_SATS.map((s) => (
                  <span key={s.id} className={satTimes.data[s.id] ? undefined : 'is-old'}>
                    {s.label} {satTimes.data[s.id] ? formatUtc(Date.parse(satTimes.data[s.id] as string) / 1000, false) : 'fehlt'}
                  </span>
                ))}
              </div>
            )}
          </div>
          {wxVar && fieldUrl && (
            <div className="radar-legend avwx-wx-legend" title={wxVar.title}>
              <span className="radar-legend-cap">
                {WX_LAYERS.find((l) => l.varId === wxVar.id)?.label ?? wxVar.label}
                {ifsMeta.data?.variables[wxVar.id]?.unit ? ` (${ifsMeta.data.variables[wxVar.id]?.unit})` : ''}
              </span>
              <div className="radar-legend-scale">
                {wxVar.scale.stops.map((s, i) => (
                  <span key={i} className="radar-legend-step">
                    <i style={{ background: s.color }} />
                    <em>{i % wxVar.legendEvery === 0 ? s.value : ''}</em>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
        <aside className="avwx-side">
          <form className="avwx-search" onSubmit={onSearch}>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ICAO-Kennung, z. B. EGLL" maxLength={4} spellCheck={false} />
            <button type="submit">Suchen</button>
          </form>
          {searchMsg && <p className="avwx-muted">{searchMsg}</p>}

          <section className="avwx-detail">
            {m ? (
              <>
                <header>
                  <CategoryBadge cat={flightCategory(m)} />
                  <strong>{m.icaoId}</strong>
                  <span className="avwx-name">{m.name}</span>
                  {m.elev != null && <span className="avwx-muted">{Math.round(m.elev)} m</span>}
                  {ageMinutes(m.obsTime, now) > OLD_MIN && <span className="is-old">veraltet</span>}
                </header>
                {behind && point && (
                  <p className="is-old">
                    Die Einzelabfrage liefert eine ältere Meldung als die Gesamtliste ({formatUtc(point.obsTime, false)}):
                    <br />
                    <code>{point.raw}</code>
                  </p>
                )}
                <MetarBlock m={m} now={now} open={metarOpen} onToggle={setMetarOpen} />
              </>
            ) : (
              <header>
                <strong>{selected}</strong>
                <span className="avwx-muted">{metar.isLoading ? 'lädt …' : 'keine aktuelle METAR'}</span>
              </header>
            )}
            {taf.data ? (
              <TafBlock taf={taf.data} open={tafOpen} onToggle={setTafOpen} />
            ) : (
              taf.isSuccess && <p className="avwx-muted">Für diesen Platz liegt kein TAF vor.</p>
            )}
          </section>

          <section>
            <h2>
              Österreich <span className="avwx-muted">({austria.length})</span>
            </h2>
            <div className="avwx-chips">
              {austria.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={p.id === selected ? 'is-active' : undefined}
                  style={{ borderColor: p.cat ? CATEGORY_COLORS[p.cat] : undefined }}
                  title={p.raw}
                  onClick={() => choose(p.id, true)}
                >
                  {p.id}
                </button>
              ))}
            </div>
          </section>

          <section>
            <h2>
              SIGMET weltweit <span className="avwx-muted">({activeSigmets.length})</span>
            </h2>
            {sigmets.isSuccess && activeSigmets.length === 0 && <p className="avwx-muted">Zurzeit keine gültige SIGMET-Meldung.</p>}
            {activeSigmets.map((s, i) => {
              const h = hazardInfo(s.hazard)
              const c = s.coords?.[0]
              return (
                <details key={`${s.firId}-${s.seriesId ?? i}-${s.validTimeFrom}`} className="avwx-sigmet">
                  <summary
                    onClick={() => {
                      if (c) setFocus({ lon: c.lon, lat: c.lat, key: Date.now() })
                    }}
                  >
                    <i style={{ background: h.color }} />
                    <strong>{h.label}</strong>
                    {s.qualifier && <span> {s.qualifier}</span>}
                    <span className="avwx-muted">
                      {' '}
                      · {s.firName || s.firId} · {formatLevel(s.base)}–{formatLevel(s.top)} · bis {formatUtc(s.validTimeTo, false)}
                    </span>
                  </summary>
                  <pre className="avwx-raw">{s.rawSigmet}</pre>
                </details>
              )
            })}
          </section>
        </aside>
      </div>
      <div className="app-attribution">
        <span className="attribution">
          METAR, TAF und SIGMET:{' '}
          <a href="https://aviationweather.gov/data/api/" target="_blank" rel="noreferrer">
            NOAA Aviation Weather Center
          </a>{' '}
          (gemeinfrei), weitergereicht über den Server dieser Seite. Satellit: NOAA GOES und JMA Himawari über{' '}
          <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noreferrer">
            NASA GIBS
          </a>
          , Meteosat ©{' '}
          <a href="https://view.eumetsat.int" target="_blank" rel="noreferrer">
            EUMETSAT
          </a>
          . Karte: Natural Earth.
        </span>
      </div>
    </div>
  )
}
