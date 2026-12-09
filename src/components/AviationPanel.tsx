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
          <AviationGlobe points={all} sigmets={activeSigmets} selectedId={selected} onSelect={(id) => choose(id, false)} focus={focus} />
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
          (gemeinfrei), weitergereicht über den Server dieser Seite. Karte: Natural Earth.
        </span>
      </div>
    </div>
  )
}
