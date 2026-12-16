/**
 * Hochnebelmonitor (2026-12-16, auf Wunsch): je Becken die Nebelobergrenze aus den TAWES-Stationen
 * (Rechenkern `config/fog.ts`), das Höhenprofil zum gewählten Termin, der Verlauf der letzten
 * 72 Stunden und die tiefe Bewölkung laut ICON-D2 für die nächsten 36 Stunden.
 * Doku: docs/hochnebel.md.
 */
import { useEffect, useMemo, useState } from 'react'
import { activeStations, loadStations, type AtStation } from '../api/geosphere'
import { useMeteogramSeries } from '../api/queries'
import { loadTawesCode } from '../api/tawesRecent'
import {
  classify,
  describe,
  estimateTop,
  FOG_REGIONS,
  inRegion,
  rangeLabel,
  type FogEstimate,
  type FogPoint,
  type FogRegion,
} from '../config/fog'
import { mergeTawesStores, tawesSeries, tawesStepMs, TAWES_NT, type TawesStore } from '../config/tawesStore'
import { useIsPhone } from '../lib/useIsPhone'
import { CITIES } from '../config/cities'
import { loadBasemap, type BasemapData } from '../render/basemap'

const RELOAD_MS = 5 * 60_000
const HOURS = 72
const FORECAST_H = 36
const FORECAST_MODEL = 'icon_d2'

const fmtTime = new Intl.DateTimeFormat('de-AT', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})
const fmtHour = new Intl.DateTimeFormat('de-AT', { weekday: 'short', hour: '2-digit', timeZone: 'UTC' })
const fmt1 = (v: number) => v.toFixed(1).replace('.', ',')

interface Snapshot {
  ms: number
  byRegion: Map<string, { points: FogPoint[]; estimate: FogEstimate }>
}

/** Ein Termin → je Becken die eingestuften Stationen und die Schätzung */
function snapshot(
  at: number,
  store: TawesStore,
  series: { tl: Map<number, (number | null)[]>; rf: Map<number, (number | null)[]>; so: Map<number, (number | null)[]> },
  stations: AtStation[],
): Snapshot {
  const byRegion = new Map<string, { points: FogPoint[]; estimate: FogEstimate }>()
  for (const r of FOG_REGIONS) {
    const points: FogPoint[] = []
    for (const s of stations) {
      if (s.altitude == null || !inRegion(r, s.lat, s.lon)) continue
      const rh = series.rf.get(s.id)?.[at] ?? null
      // Sonnenschein der letzten Stunde (sechs Zehnminutenwerte, Sekunden → Minuten)
      let sun = 0
      let n = 0
      for (let i = at - 5; i <= at; i++) {
        const v = series.so.get(s.id)?.[i]
        if (v != null) {
          sun += v
          n++
        }
      }
      const sunMin = n >= 4 ? sun / 60 : null
      points.push({
        id: s.id,
        name: s.name,
        alt: s.altitude,
        lat: s.lat,
        lon: s.lon,
        t: series.tl.get(s.id)?.[at] ?? null,
        rh,
        sun: sunMin,
        state: classify(rh, sunMin),
      })
    }
    byRegion.set(r.id, { points, estimate: estimateTop(points) })
  }
  return { ms: tawesStepMs(store, at), byRegion }
}

export function FogPanel() {
  const phone = useIsPhone()
  const [stations, setStations] = useState<AtStation[] | null>(null)
  const [store, setStore] = useState<TawesStore | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [regionId, setRegionId] = useState(FOG_REGIONS[0].id)
  /** Stunden zurück vom jüngsten Termin; 0 = jetzt */
  const [back, setBack] = useState(0)
  /** Station unter Zeiger/Finger — in Becken, Karte und Liste gleichzeitig hervorgehoben */
  const [hoverId, setHoverId] = useState<number | null>(null)
  const [basemap, setBasemap] = useState<BasemapData | null>(null)
  useEffect(() => {
    loadBasemap('austria').then(setBasemap).catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    loadStations()
      .then((s) => !cancelled && setStations(activeStations(s).filter((x) => x.has10min)))
      .catch((e) => !cancelled && setError(e?.message ?? 'Stationen nicht ladbar'))
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    Promise.all((['tl', 'rf', 'so'] as const).map((c) => loadTawesCode(c, reload > 0))).then((parts) => {
      if (cancelled) return
      if (parts.some((p) => !p)) {
        setError('Messdaten gerade nicht verfügbar')
        return
      }
      setError(null)
      setStore(mergeTawesStores(parts as TawesStore[]))
    })
    return () => {
      cancelled = true
    }
  }, [reload])

  useEffect(() => {
    const t = window.setInterval(() => setReload((n) => n + 1), RELOAD_MS)
    return () => window.clearInterval(t)
  }, [])

  // Jüngster Termin, an dem die Mehrheit der Stationen schon Feuchte gemeldet hat — der letzte
  // ist oft erst halb gefüllt
  const prepared = useMemo(() => {
    if (!store || !stations) return null
    const series = { tl: tawesSeries(store, 'tl'), rf: tawesSeries(store, 'rf'), so: tawesSeries(store, 'so') }
    let last = TAWES_NT - 1
    for (; last > TAWES_NT - 13; last--) {
      let n = 0
      for (const s of stations) if (series.rf.get(s.id)?.[last] != null) n++
      if (n >= stations.length * 0.5) break
    }
    const snaps: Snapshot[] = []
    for (let h = 0; h <= HOURS; h++) snaps.push(snapshot(last - h * 6, store, series, stations))
    return snaps
  }, [store, stations])

  const region = FOG_REGIONS.find((r) => r.id === regionId) ?? FOG_REGIONS[0]
  const snap = prepared?.[Math.min(back, HOURS)]
  const cur = snap?.byRegion.get(region.id)

  return (
    <div className="fog">
      <div className="fog-head">
        <h2>
          Hochnebel <span className="fog-beta">Experimental</span>
        </h2>
        <span className="label-muted">
          {snap ? `${fmtTime.format(new Date(snap.ms))} UTC${back === 0 ? ' · neuester Stand' : ''}` : 'lädt …'}
          {back > 0 && (
            <button type="button" className="fog-now" onClick={() => setBack(0)}>
              zu jetzt
            </button>
          )}
        </span>
        <span className="fog-legend">
          <i className="is-fog" /> im Nebel <i className="is-clear" /> frei <i className="is-unclear" /> unklar
        </span>
      </div>
      {error && <div className="atdetail-note">{error}</div>}
      <div className="fog-body">
        <ul className="fog-regions">
          {FOG_REGIONS.map((r) => {
            const e = snap?.byRegion.get(r.id)?.estimate
            return (
              <li key={r.id}>
                <button
                  type="button"
                  className={`fog-region${r.id === region.id ? ' is-active' : ''}${e ? ` is-${e.kind}` : ''}`}
                  onClick={() => {
                    setRegionId(r.id)
                    setHoverId(null)
                  }}
                >
                  <span className="fog-region-name">{r.label}</span>
                  <span className="fog-region-est">{e ? describe(e) : '…'}</span>
                  {e?.kind === 'top' && e.inversion != null && (
                    <span className="fog-region-inv">oben {fmt1(e.inversion)} K wärmer</span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
        <section className="fog-detail">
          <h3>{region.label}</h3>
          {cur && <Summary estimate={cur.estimate} points={cur.points} />}
          {cur && (
            <Profile points={cur.points} estimate={cur.estimate} compact={phone} hoverId={hoverId} onHover={setHoverId} />
          )}
          {cur && <StationInfo points={cur.points} hoverId={hoverId} />}
          {cur && (
            <div className="fog-where">
              <MiniMap region={region} points={cur.points} basemap={basemap} hoverId={hoverId} onHover={setHoverId} />
              <StationList points={cur.points} estimate={cur.estimate} hoverId={hoverId} onHover={setHoverId} />
            </div>
          )}
          {prepared && (
            <Timeline
              snaps={prepared}
              regionId={region.id}
              points={cur?.points ?? []}
              back={back}
              onPick={setBack}
              compact={phone}
            />
          )}
          <Forecast region={region} />
        </section>
      </div>
      <span className="attribution atclima-attribution">
        Datenquelle:{' '}
        <a href="https://data.hub.geosphere.at/dataset/klima-v2-10min" target="_blank" rel="noreferrer">
          GeoSphere Austria — Messstationen 10-Minuten-Daten
        </a>{' '}
        (TAWES, vorläufig und ungeprüft), Lizenz{' '}
        <a href="https://creativecommons.org/licenses/by/4.0/deed.de" target="_blank" rel="noreferrer">
          CC BY 4.0
        </a>
        ; Prognose der tiefen Wolken: ICON-D2 des{' '}
        <a href="https://www.dwd.de/" target="_blank" rel="noreferrer">
          Deutschen Wetterdienstes
        </a>{' '}
        über{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
          Open-Meteo
        </a>{' '}
        (CC BY 4.0). Die Nebelobergrenze ist aus Feuchte, Sonnenschein und Temperatur der Stationen
        geschätzt, keine Messung.
      </span>
    </div>
  )
}

function Summary({ estimate: e, points }: { estimate: FogEstimate; points: FogPoint[] }) {
  const n = points.length
  if (e.kind === 'top') {
    return (
      <p className="fog-summary">
        <strong>Hochnebel, Obergrenze {rangeLabel(e.lower, e.upper)}.</strong> {e.fog} von {n} Stationen im Nebel
        {e.inversion != null && <>, darüber im Mittel {fmt1(e.inversion)} K wärmer</>}.
        {e.misfits > 0 && ` ${e.misfits} Station${e.misfits > 1 ? 'en passen' : ' passt'} nicht ins Bild (Talnebel oder Lücken).`}
      </p>
    )
  }
  if (e.kind === 'above') {
    return (
      <p className="fog-summary">
        <strong>Nebel oder tiefe Wolken bis über {rangeLabel(e.min, e.min).replace('~', '')}.</strong> Keine Station
        ragt heraus — die Obergrenze liegt höher oder es ist eine geschlossene Wolkendecke.
      </p>
    )
  }
  if (e.kind === 'cloud') {
    return (
      <p className="fog-summary">
        <strong>Tiefe Wolken, aber kein Hochnebel:</strong> oben ist es {fmt1(-e.inversion)} K kälter, also keine
        Inversion.
      </p>
    )
  }
  return (
    <p className="fog-summary">
      <strong>Kein Hochnebel.</strong>{' '}
      {e.fog === 1 ? 'Eine Station meldet Nebel — eher örtlicher Talnebel.' : 'Die Stationen melden keinen Nebel.'}
    </p>
  )
}

const STATE_COLOR = { fog: '#8a9bb0', clear: '#f0c04a', unclear: '#555a62' } as const

/**
 * Blick ins Becken (auf Wunsch statt Temperatur gegen Höhe — „wie man in ein Tal schaut"): die
 * Stationen nach Höhe geordnet, die tiefste in der Mitte, die höheren abwechselnd links und rechts
 * als Hänge. Das ist KEIN echter Geländeschnitt (die Stationen liegen über das ganze Becken
 * verstreut), sondern ein schematisches Becken aus den gemessenen Höhen — genau das, was man zum
 * Ablesen braucht: wie weit der Nebel hinaufreicht und welche Gipfel herausragen.
 */
function Profile({
  points,
  estimate,
  compact,
  hoverId,
  onHover,
}: {
  points: FogPoint[]
  estimate: FogEstimate
  compact: boolean
  hoverId: number | null
  onHover: (id: number | null) => void
}) {
  const W = compact ? 380 : 560
  const H = compact ? 300 : 330
  const pad = { l: 40, r: 10, t: 16, b: 10 }
  if (!points.length) return <div className="fog-empty">keine Stationen</div>
  // Tiefste in die Mitte, dann abwechselnd links und rechts nach außen
  const sorted = [...points].sort((a, b) => a.alt - b.alt)
  const slots: FogPoint[] = []
  sorted.forEach((p, i) => (i % 2 ? slots.unshift(p) : slots.push(p)))
  const aMax = Math.max(1000, Math.ceil((Math.max(...points.map((p) => p.alt)) + 150) / 250) * 250)
  const aMin = Math.max(0, Math.floor((sorted[0].alt - 150) / 100) * 100)
  const n = slots.length
  const innerW = W - pad.l - pad.r
  const x = (i: number) => pad.l + ((i + 0.5) / n) * innerW
  const y = (a: number) => H - pad.b - ((a - aMin) / (aMax - aMin)) * (H - pad.t - pad.b)

  // Boden als weiche Linie durch die Stationen (Catmull-Rom → Bézier), an den Rändern nach unten
  const pts = slots.map((p, i) => [x(i), y(p.alt)] as const)
  let ground = `M ${pad.l} ${pts[0][1]} L ${pts[0][0]} ${pts[0][1]}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    ground += ` C ${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p2[0]} ${p2[1]}`
  }
  const last = pts[pts.length - 1]
  ground += ` L ${W - pad.r} ${last[1]}`
  const groundFill = `${ground} L ${W - pad.r} ${H - pad.b} L ${pad.l} ${H - pad.b} Z`

  const top = estimate.kind === 'top' ? (estimate.lower + estimate.upper) / 2 : estimate.kind === 'above' ? aMax : null
  const median = (v: number[]) => {
    if (!v.length) return null
    const s2 = [...v].sort((a, b) => a - b)
    return s2[s2.length >> 1]
  }
  const tFog = top != null ? median(points.filter((p) => p.state === 'fog' && p.alt < top && p.t != null).map((p) => p.t!)) : null
  const tSun =
    top != null && estimate.kind === 'top'
      ? median(points.filter((p) => p.state === 'clear' && p.alt > top && p.t != null).map((p) => p.t!))
      : null

  // Temperatur nur an Stationen mit genug Abstand zur vorigen beschriftet; Mitte und Ränder zuerst
  const minGap = compact ? 30 : 34
  const labelled = new Set<number>()
  const order = [...slots.keys()].sort((a, b) => slots[b].alt - slots[a].alt)
  for (const i of order) {
    if ([...labelled].every((j) => Math.abs(x(j) - x(i)) >= minGap || Math.abs(y(slots[j].alt) - y(slots[i].alt)) >= 26)) labelled.add(i)
  }
  // Namen an den drei höchsten Stationen — die Gipfel, an denen man sich orientiert
  const named = new Set([...points].sort((a, b) => b.alt - a.alt).slice(0, 3).map((p) => p.id))
  const anyClearAbove = points.some((p) => p.state === 'clear' && (top == null || p.alt > top))

  return (
    <svg className="fog-profile" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Blick ins Becken: Stationen nach Höhe, Nebel bis zur Obergrenze">
      <defs>
        <linearGradient id="fog-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1d3550" />
          <stop offset="1" stopColor="#16202b" />
        </linearGradient>
        <linearGradient id="fog-mist" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="rgba(190, 200, 212, 0.55)" />
          <stop offset="0.15" stopColor="rgba(170, 180, 194, 0.75)" />
          <stop offset="1" stopColor="rgba(150, 160, 174, 0.85)" />
        </linearGradient>
        <linearGradient id="fog-ground" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a4436" />
          <stop offset="1" stopColor="#24221c" />
        </linearGradient>
        <clipPath id="fog-clip">
          <rect x={pad.l} y={pad.t - 8} width={innerW} height={H - pad.t - pad.b + 8} />
        </clipPath>
      </defs>
      <rect x={pad.l} y={pad.t - 8} width={innerW} height={H - pad.t - pad.b + 8} fill="url(#fog-sky)" />
      {anyClearAbove && (
        <g className="fog-sun" transform={`translate(${W - pad.r - 26}, ${pad.t + 14})`}>
          <circle r="8" />
          {Array.from({ length: 8 }, (_, k) => (
            <line key={k} x1="0" y1="-12" x2="0" y2="-16" transform={`rotate(${k * 45})`} />
          ))}
        </g>
      )}
      {[...Array(Math.floor((aMax - aMin) / 250) + 1)]
        .map((_, k) => Math.ceil(aMin / 250) * 250 + k * 250)
        .filter((a) => a <= aMax && a % 500 === 0)
        .map((a) => (
          <g key={a}>
            <line x1={pad.l} x2={W - pad.r} y1={y(a)} y2={y(a)} className="fog-grid" />
            <text x={pad.l - 5} y={y(a) + 4} className="fog-axis" textAnchor="end">
              {a}
            </text>
          </g>
        ))}
      <text x={4} y={pad.t} className="fog-axis">
        m
      </text>
      <g clipPath="url(#fog-clip)">
        {top != null && <rect x={pad.l} y={y(top)} width={innerW} height={y(aMin) - y(top)} fill="url(#fog-mist)" />}
        <path d={groundFill} fill="url(#fog-ground)" />
        <path d={ground} className="fog-ridge" />
      </g>
      {top != null && estimate.kind === 'top' && (
        <>
          <line x1={pad.l} x2={W - pad.r} y1={y(top)} y2={y(top)} className="fog-topline" />
          <text x={W / 2} y={y(top) - 6} className="fog-toplabel" textAnchor="middle">
            Obergrenze {rangeLabel(estimate.lower, estimate.upper)}
          </text>
        </>
      )}
      {tFog != null && top != null && (
        <text x={W / 2} y={Math.min(y(top) + 18, H - pad.b - 6)} className="fog-inlabel" textAnchor="middle">
          im Nebel {fmt1(tFog)} °C
        </text>
      )}
      {tSun != null && top != null && (
        <text x={W / 2} y={Math.max(pad.t + 12, y(top) - 24)} className="fog-sunlabel" textAnchor="middle">
          darüber {fmt1(tSun)} °C
        </text>
      )}
      {slots.map((p, i) => (
        <g
          key={p.id}
          className="fog-station"
          onMouseEnter={() => onHover(p.id)}
          onMouseLeave={() => onHover(null)}
          onClick={() => onHover(p.id)}
        >
          {/* großzügige Trefferfläche für den Finger */}
          <circle cx={x(i)} cy={y(p.alt)} r={Math.max(6, innerW / n / 2)} className="fog-hitdot" />
          <circle
            cx={x(i)}
            cy={y(p.alt)}
            r={p.id === hoverId ? 7 : compact ? 3.8 : 4.2}
            fill={STATE_COLOR[p.state]}
            className={`fog-dot${p.id === hoverId ? ' is-hover' : ''}`}
          />
          {named.has(p.id) && (
            <text
              x={x(i) + (x(i) > W / 2 ? -9 : 9)}
              y={y(p.alt) + 4}
              className="fog-name"
              textAnchor={x(i) > W / 2 ? 'end' : 'start'}
            >
              {shortName(p.name)} {Math.round(p.alt)} m
            </text>
          )}
          {labelled.has(i) && p.t != null && (
            <text x={x(i)} y={y(p.alt) - 8} className={`fog-tlabel is-${p.state}`} textAnchor="middle">
              {Math.round(p.t)}°
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}

/** Verlauf der Obergrenze über 72 h: graues „Nebelmeer" bis zur Grenze, Klick wählt den Termin */
function Timeline({
  snaps,
  regionId,
  points,
  back,
  onPick,
  compact,
}: {
  snaps: Snapshot[]
  regionId: string
  points: FogPoint[]
  back: number
  onPick: (h: number) => void
  compact: boolean
}) {
  const W = compact ? 380 : 560
  const H = 120
  const pad = { l: 46, r: 12, t: 8, b: 22 }
  const aMax = Math.max(1000, Math.ceil(Math.max(0, ...points.map((p) => p.alt)) / 250) * 250)
  const n = snaps.length
  const bw = (W - pad.l - pad.r) / n
  const x = (h: number) => W - pad.r - (h + 1) * bw
  const y = (a: number) => H - pad.b - (a / aMax) * (H - pad.t - pad.b)
  return (
    <div className="fog-timeline-wrap">
      <div className="fog-sub">Verlauf 72 h — Antippen wählt den Termin</div>
      <svg className="fog-timeline" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Verlauf der Nebelobergrenze">
        <defs>
          <pattern id="fog-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="rgba(138, 155, 176, 0.18)" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="rgba(138, 155, 176, 0.6)" strokeWidth="1.6" />
          </pattern>
        </defs>
        {[0, 500, 1000, 1500, 2000, 2500].filter((a) => a <= aMax).map((a) => (
          <g key={a}>
            <line x1={pad.l} x2={W - pad.r} y1={y(a)} y2={y(a)} className="fog-grid" />
            <text x={pad.l - 6} y={y(a) + 4} className="fog-axis" textAnchor="end">
              {a}
            </text>
          </g>
        ))}
        {snaps.map((s, h) => {
          const e = s.byRegion.get(regionId)?.estimate
          const top = e?.kind === 'top' ? (e.lower + e.upper) / 2 : e?.kind === 'above' ? e.min : null
          return (
            <g key={h} onClick={() => onPick(h)} className="fog-col">
              <rect x={x(h)} y={pad.t} width={bw} height={H - pad.t - pad.b} className="fog-hit" />
              {top != null && (
                <rect
                  x={x(h)}
                  y={y(top)}
                  width={bw + 0.3}
                  height={y(0) - y(top)}
                  className={e?.kind === 'above' ? 'fog-bar is-above' : 'fog-bar'}
                />
              )}
              {new Date(s.ms).getUTCHours() === 0 && (
                <>
                  <line x1={x(h) + bw} x2={x(h) + bw} y1={pad.t} y2={H - pad.b} className="fog-day" />
                  <text x={x(h) + bw + 3} y={H - 6} className="fog-axis">
                    {fmtHour.format(new Date(s.ms)).split(',')[0]}
                  </text>
                </>
              )}
            </g>
          )
        })}
        <rect x={x(back)} y={pad.t} width={bw} height={H - pad.t - pad.b} className="fog-cursor" />
      </svg>
      <div className="fog-tl-legend">
        <span>
          <i className="is-bar" /> Hochnebel bis zur Obergrenze
        </span>
        <span>
          <i className="is-above" /> Nebel oder Wolken, keine Station darüber frei
        </span>
      </div>
    </div>
  )
}

/** Tiefe Bewölkung laut ICON-D2 am Tieflandpunkt des Beckens, die nächsten 36 Stunden */
function Forecast({ region }: { region: FogRegion }) {
  const loc = useMemo(() => ({ lat: region.point.lat, lon: region.point.lon }), [region])
  const [q] = useMeteogramSeries(loc, [FORECAST_MODEL], 'cloud_cover_low')
  const now = Date.now()
  const cells = useMemo(() => {
    const d = q?.data
    if (!d) return []
    const out: { t: number; v: number | null }[] = []
    d.times.forEach((t, i) => {
      if (t >= now - 3_600_000 && t <= now + FORECAST_H * 3_600_000) out.push({ t, v: d.values[i] })
    })
    return out
    // `now` bewusst nicht: neu gerechnet wird mit neuen Daten
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q?.data])
  const nowLow = cells.find((c) => c.v != null)?.v ?? null
  let sentence = ''
  if (cells.length && nowLow != null) {
    const covered = nowLow >= 50
    const change = cells.find((c) => c.v != null && (covered ? c.v < 50 : c.v >= 50))
    sentence = covered
      ? change
        ? `ICON-D2: tiefe Wolken lockern ab ${fmtHour.format(new Date(change.t))} UTC auf.`
        : `ICON-D2: tiefe Wolken bleiben die nächsten ${FORECAST_H} Stunden.`
      : change
        ? `ICON-D2: ab ${fmtHour.format(new Date(change.t))} UTC tiefe Wolken.`
        : `ICON-D2: keine geschlossenen tiefen Wolken in den nächsten ${FORECAST_H} Stunden.`
  }
  return (
    <div className="fog-forecast">
      <div className="fog-sub">
        Prognose tiefe Bewölkung, {region.point.name} (ICON-D2, 2 km)
      </div>
      {q?.isLoading && <div className="fog-empty">lädt …</div>}
      {q?.isError && <div className="fog-empty">Prognose gerade nicht verfügbar</div>}
      {cells.length > 0 && (
        <>
          <div className="fog-strip">
            {cells.map((c) => (
              <span
                key={c.t}
                className="fog-cell"
                style={{ opacity: c.v == null ? 0.1 : 0.15 + (0.85 * c.v) / 100 }}
                title={`${fmtHour.format(new Date(c.t))} UTC: ${c.v == null ? '—' : `${Math.round(c.v)} %`}`}
              />
            ))}
          </div>
          <div className="fog-strip-axis">
            {cells
              .filter((c) => new Date(c.t).getUTCHours() % 6 === 0)
              .map((c) => (
                <span key={c.t} style={{ left: `${(cells.indexOf(c) / cells.length) * 100}%` }}>
                  {new Date(c.t).getUTCHours() === 0 ? fmtHour.format(new Date(c.t)).split(',')[0] : `${new Date(c.t).getUTCHours()}`}
                </span>
              ))}
          </div>
          <p className="fog-summary">{sentence} Das Modell sagt nichts über die Höhe der Obergrenze.</p>
        </>
      )}
    </div>
  )
}

/** „Rax Seilbahnbergstation" → „Rax", „Hohe Wand/Hochkogelhaus" → „Hohe Wand" — fürs Beschriften im Bild */
function shortName(name: string): string {
  return name.split(/[/(,]/)[0].replace(/\s+(Seilbahnbergstation|Bergstation|Flughafen|Stadt)$/, '').trim()
}

const STATE_LABEL = { fog: 'im Nebel', clear: 'frei', unclear: 'unklar' } as const

/** Werte der Station unter Zeiger/Finger, sonst ein Hinweis */
function StationInfo({ points, hoverId }: { points: FogPoint[]; hoverId: number | null }) {
  const p = points.find((q) => q.id === hoverId)
  if (!p) return <div className="fog-info is-hint">Station antippen oder überfahren: Name, Höhe und Werte — auch in Karte und Liste darunter.</div>
  return (
    <div className="fog-info">
      <i style={{ background: STATE_COLOR[p.state] }} />
      <span>
        <strong>{p.name}</strong>, {Math.round(p.alt)} m — {STATE_LABEL[p.state]}
        {p.t != null && ` · ${fmt1(p.t)} °C`}
        {p.rh != null && ` · ${Math.round(p.rh)} % Feuchte`}
        {p.sun != null && ` · ${Math.round(p.sun)} min Sonne in der letzten Stunde`}
      </span>
    </div>
  )
}

/**
 * Kleine Karte des Beckens zur Orientierung: Staats- und Landesgrenzen aus dem gebündelten
 * Österreich-Basemap, die größeren Städte, die Stationen in denselben Farben wie im Becken.
 * Plattkarte mit cos(Breite) — über ein Becken von 1–2° reicht das.
 */
function MiniMap({
  region,
  points,
  basemap,
  hoverId,
  onHover,
}: {
  region: FogRegion
  points: FogPoint[]
  basemap: BasemapData | null
  hoverId: number | null
  onHover: (id: number | null) => void
}) {
  const [latMin, latMax, lonMin, lonMax] = region.box
  const k = Math.cos((((latMin + latMax) / 2) * Math.PI) / 180)
  const W = 300
  const H = Math.max(140, Math.min(300, Math.round((W * (latMax - latMin)) / ((lonMax - lonMin) * k))))
  const x = (lon: number) => ((lon - lonMin) / (lonMax - lonMin)) * W
  const y = (lat: number) => H - ((lat - latMin) / (latMax - latMin)) * H
  const lines = (fc: BasemapData['borders']) =>
    (fc?.features ?? []).flatMap((f, i) => {
      const g = f.geometry
      const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []
      return parts.map((c, j) => (
        <polyline key={`${i}-${j}`} points={c.map(([lo, la]) => `${x(lo).toFixed(1)},${y(la).toFixed(1)}`).join(' ')} />
      ))
    })
  const cities = CITIES.filter((c) => c.priority <= 3 && c.lat >= latMin && c.lat <= latMax && c.lon >= lonMin && c.lon <= lonMax)
  return (
    <svg className="fog-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Karte: ${region.label}`}>
      <rect width={W} height={H} className="fog-map-bg" />
      <g className="fog-map-admin">{lines(basemap?.admin1)}</g>
      <g className="fog-map-border">{lines(basemap?.borders)}</g>
      {cities.map((c) => (
        <g key={c.name}>
          <rect x={x(c.lon) - 2} y={y(c.lat) - 2} width="4" height="4" className="fog-map-city" />
          {/* am rechten Rand nach links beschriften, sonst schneidet der Kartenrand den Namen */}
          <text
            x={x(c.lon) + (x(c.lon) > W - 70 ? -5 : 5)}
            y={y(c.lat) - 4}
            className="fog-map-label"
            textAnchor={x(c.lon) > W - 70 ? 'end' : 'start'}
          >
            {c.name}
          </text>
        </g>
      ))}
      {points.filter((p) => p.lat != null && p.lon != null).map((p) => (
        <circle
          key={p.id}
          cx={x(p.lon!)}
          cy={y(p.lat!)}
          r={p.id === hoverId ? 6 : 3.6}
          fill={STATE_COLOR[p.state]}
          className={`fog-dot${p.id === hoverId ? ' is-hover' : ''}`}
          onMouseEnter={() => onHover(p.id)}
          onMouseLeave={() => onHover(null)}
          onClick={() => onHover(p.id)}
        />
      ))}
    </svg>
  )
}

/** Alle Stationen des Beckens, von oben nach unten — wie man vom Gipfel ins Tal schaut */
function StationList({
  points,
  estimate,
  hoverId,
  onHover,
}: {
  points: FogPoint[]
  estimate: FogEstimate
  hoverId: number | null
  onHover: (id: number | null) => void
}) {
  const rows = [...points].sort((a, b) => b.alt - a.alt)
  const top = estimate.kind === 'top' ? (estimate.lower + estimate.upper) / 2 : null
  return (
    <div className="fog-list">
      <table>
        <thead>
          <tr>
            <th>Station</th>
            <th>Höhe</th>
            <th>°C</th>
            <th>Feuchte</th>
            <th>Sonne</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p, i) => (
            <tr
              key={p.id}
              className={`${p.id === hoverId ? 'is-hover' : ''}${top != null && i > 0 && rows[i - 1].alt > top && p.alt <= top ? ' is-edge' : ''}`}
              onMouseEnter={() => onHover(p.id)}
              onMouseLeave={() => onHover(null)}
              onClick={() => onHover(p.id)}
            >
              <td>
                <i style={{ background: STATE_COLOR[p.state] }} />
                {p.name}
              </td>
              <td>{Math.round(p.alt)} m</td>
              <td>{p.t != null ? fmt1(p.t) : '—'}</td>
              <td>{p.rh != null ? `${Math.round(p.rh)} %` : '—'}</td>
              <td>{p.sun != null ? `${Math.round(p.sun)} min` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
