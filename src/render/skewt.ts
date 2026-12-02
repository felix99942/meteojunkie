// Skew-T-log-P-Diagramm: Koordinatensystem + thermodynamischer Hintergrund.
// Getrennt von der React-Komponente (SkewTPanel), damit die Geometrie offline
// prüfbar ist. Zeichnet auf einen 2D-Canvas-Context.
//
// Koordinaten: y logarithmisch im Druck (pMax unten, pMin oben); x linear in T,
// aber „skewed" — Isothermen kippen mit der Höhe nach rechts (klassische 45°
// im Pixelraum, skew = 1 px/px). Datenkurven (T/Td) nutzen denselben Transform.

import { dryAdiabatTemp, moistAdiabatTemp, tempFromSaturationMixingRatio } from '../lib/thermo'
import type {
  DowndraftResult,
  ParcelResult,
  StratificationKind,
  ThetaELayer,
  ThetaEProfile,
} from '../lib/sounding'

export interface SkewTGeometry {
  /** Plotfläche in Pixeln (ohne Achsenränder). */
  left: number
  top: number
  width: number
  height: number
  /** Druckbereich (hPa): pMax unten, pMin oben. */
  pMin: number
  pMax: number
  /** Temperaturbereich (°C) am unteren Rand. */
  tMin: number
  tMax: number
  /** Skew in Pixel pro Pixel Höhe (1 = 45°). */
  skew: number
}

export function makeGeometry(
  left: number,
  top: number,
  width: number,
  height: number,
): SkewTGeometry {
  return { left, top, width, height, pMin: 100, pMax: 1050, tMin: -40, tMax: 45, skew: 1 }
}

/**
 * Ausschnitt des Skew-T: Vergrösserung `k` (1 = ganzes Diagramm) und die
 * Bildmitte als ANTEIL der vollen Plotfläche (0–1, `fy` 0 = oben). Anteile
 * statt Pixel, damit der Ausschnitt eine Größenänderung des Panels übersteht.
 */
export interface SkewTZoom {
  k: number
  fx: number
  fy: number
}

export const ZOOM_NONE: SkewTZoom = { k: 1, fx: 0.5, fy: 0.5 }
export const ZOOM_MAX = 8

/** Mitte so begrenzen, dass der Ausschnitt nie über das volle Diagramm hinausragt. */
export function clampZoom(z: SkewTZoom): SkewTZoom {
  const k = Math.min(ZOOM_MAX, Math.max(1, z.k))
  const half = 0.5 / k
  const c = (f: number) => Math.min(1 - half, Math.max(half, f))
  return { k, fx: c(z.fx), fy: c(z.fy) }
}

/**
 * Geometrie des Ausschnitts. Das Skew-T ist in (T, ln p) AFFIN — ein echter
 * Zoom (alles gleichmässig vergrössert, Isothermen behalten ihre 45°) ist
 * deshalb nur ein kleinerer Druck- und Temperaturbereich bei UNVERÄNDERTER
 * Schräge `skew`. Würde man nur pMin/pMax verkleinern, kippten die Isothermen
 * und Adiabaten gegeneinander.
 */
export function zoomGeometry(base: SkewTGeometry, zoom: SkewTZoom): SkewTGeometry {
  const z = clampZoom(zoom)
  if (z.k === 1) return base
  const cx = base.left + z.fx * base.width
  const cy = base.top + z.fy * base.height
  const pMin = pFromY(base, cy - base.height / (2 * z.k))
  const pMax = pFromY(base, cy + base.height / (2 * z.k))
  // Temperatur in der linken unteren Ecke des Ausschnitts (Umkehrung von xFromTP)
  const xL = cx - base.width / (2 * z.k)
  const yB = cy + base.height / (2 * z.k)
  const span = base.tMax - base.tMin
  const tMin = base.tMin + ((xL - base.left - base.skew * (base.top + base.height - yB)) * span) / base.width
  return { ...base, pMin, pMax, tMin, tMax: tMin + span / z.k }
}

/** Liegt der Druck im sichtbaren Ausschnitt? */
export function pInView(g: SkewTGeometry, p: number): boolean {
  return p >= g.pMin - 1e-6 && p <= g.pMax + 1e-6
}

/** Druck (hPa) → y-Pixel. pMax → unten (top+height), pMin → oben (top). */
export function yFromP(g: SkewTGeometry, p: number): number {
  const f = (Math.log(p) - Math.log(g.pMin)) / (Math.log(g.pMax) - Math.log(g.pMin))
  return g.top + f * g.height
}

/** y-Pixel → Druck (hPa) — Umkehrung, für Hover/Achsen. */
export function pFromY(g: SkewTGeometry, y: number): number {
  const f = (y - g.top) / g.height
  return Math.exp(f * (Math.log(g.pMax) - Math.log(g.pMin)) + Math.log(g.pMin))
}

/** Temperatur (°C) bei Druck p → x-Pixel (skewed). */
export function xFromTP(g: SkewTGeometry, tC: number, p: number): number {
  const yb = g.top + g.height // unterer Rand
  const y = yFromP(g, p)
  const baseX = g.left + ((tC - g.tMin) / (g.tMax - g.tMin)) * g.width
  return baseX + g.skew * (yb - y)
}

/** Ein Polylinienzug (p → T) im Skew-T zeichnen; nur Punkte innerhalb des Druckbereichs. */
function strokeProfile(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  tempAt: (p: number) => number,
  pStart: number,
  pEnd: number,
  pStep: number,
): void {
  ctx.beginPath()
  let first = true
  const dir = pEnd < pStart ? -1 : 1
  for (let p = pStart; dir < 0 ? p >= pEnd : p <= pEnd; p += dir * pStep) {
    const x = xFromTP(g, tempAt(p), p)
    const y = yFromP(g, p)
    if (first) {
      ctx.moveTo(x, y)
      first = false
    } else {
      ctx.lineTo(x, y)
    }
  }
  ctx.stroke()
}

export interface SkewTTheme {
  isobar: string
  isotherm: string
  isothermZero: string
  dryAdiabat: string
  moistAdiabat: string
  mixingRatio: string
  axis: string
  label: string
}

export const DEFAULT_SKEWT_THEME: SkewTTheme = {
  isobar: '#3a3b40',
  isotherm: '#4a4a46',
  isothermZero: '#6a6a64',
  dryAdiabat: '#5a4a2e',
  moistAdiabat: '#2e5a42',
  mixingRatio: '#4a3a2e',
  axis: '#585c66',
  label: '#898781',
}

/**
 * Standard-Windbarbe an (x, y). speedKt in Knoten, dirFrom = meteorologische
 * Richtung (woher der Wind weht). Halbe Barbe 5 kt, ganze 10 kt, Wimpel 50 kt;
 * Windstille (< 2.5 kt) als kleiner Kreis. Schaft zeigt in die Herkunftsrichtung.
 */
export function drawWindBarb(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  speedKt: number,
  dirFrom: number,
  color: string,
  /**
   * Schaftlänge in px. Muss mitskalieren, wenn die Fahnen dichter stehen —
   * sonst laufen Schaft und Fiedern der Nachbarn ineinander und die Spalte
   * wird unlesbar. Fahnen und Abstände darauf folgen proportional.
   */
  len = 30,
): void {
  ctx.save()
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = 1.2
  if (speedKt < 2.5) {
    ctx.beginPath()
    ctx.arc(x, y, len * 0.1, 0, 2 * Math.PI)
    ctx.stroke()
    ctx.restore()
    return
  }
  const L = len
  const ang = (dirFrom * Math.PI) / 180
  const ux = Math.sin(ang) // Einheitsvektor zur Herkunft (Nord oben)
  const uy = -Math.cos(ang)
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + ux * L, y + uy * L)
  ctx.stroke()
  const bx = uy // senkrecht zum Schaft (Barbenseite)
  const by = -ux
  const BARB = len * 0.37
  let rem = Math.round(speedKt / 5) * 5
  let pos = L
  const step = len * 0.2
  while (rem >= 50) {
    const ax = x + ux * pos
    const ay = y + uy * pos
    const cx = x + ux * (pos - step * 1.6)
    const cy = y + uy * (pos - step * 1.6)
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(ax + bx * BARB, ay + by * BARB)
    ctx.lineTo(cx, cy)
    ctx.closePath()
    ctx.fill()
    pos -= step * 1.6
    rem -= 50
  }
  while (rem >= 10) {
    const ax = x + ux * pos
    const ay = y + uy * pos
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(ax + bx * BARB, ay + by * BARB)
    ctx.stroke()
    pos -= step
    rem -= 10
  }
  if (rem >= 5) {
    if (pos === L) pos -= step // einzelne Halbbarbe nicht ganz an die Spitze
    const ax = x + ux * pos
    const ay = y + uy * pos
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(ax + bx * BARB * 0.5, ay + by * BARB * 0.5)
    ctx.stroke()
  }
  ctx.restore()
}

// Farben für die CAPE/CIN-Flächen (nach Nutzerwunsch: CAPE rot, CIN blau)
const CAPE_FILL = 'rgba(214, 58, 43, 0.30)'
const CIN_FILL = 'rgba(74, 147, 232, 0.30)'
const PARCEL_LINE = 'rgba(232, 228, 220, 0.9)'
/**
 * FEUCHTKUGELKURVE: eigenes LILA statt der Modellfarbe.
 *
 * Sie lag als dritte Kurve desselben Modells in dessen Farbe zwischen T und
 * Td und ging dort unter — man fand sie nur, wenn man wusste, wo sie liegt.
 * Mit einer eigenen Farbe ist sie sofort da, und die Zuordnung bleibt
 * trotzdem lesbar: Tw verläuft immer ZWISCHEN T und Td desselben Modells.
 * Der Preis steht dazu: bei mehreren Modellen sind die Tw-Kurven nicht mehr
 * nach Modell zu unterscheiden.
 *
 * Kräftiges Magenta-Lila, bewusst gesättigter als das blasse Violett des
 * Abwindwegs — beide sind violett, aber der eine ist gestrichelt und blass,
 * der andere gepunktet und kräftig.
 */
export const WETBULB_LINE = '#b15be0'

/**
 * Abwind: violett, weil Rot und Blau hier CAPE und CIN gehören — aber ins
 * BLAUE gezogen, seit die Feuchtkugelkurve lila ist. Die beiden laufen
 * unweigerlich nebeneinander (der Abwind startet GENAU auf der Tw-Kurve),
 * und zwei gleich warme Violetts wären dort nicht zu trennen.
 */
const DCAPE_FILL = 'rgba(118, 104, 224, 0.30)'
const DCAPE_LINE = 'rgba(158, 150, 246, 0.95)'

/** Fläche zwischen zwei T-Kurven (aT, bT) über den Indexbereich füllen. */
function fillBetween(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  fineP: number[],
  aT: number[],
  bT: number[],
  iStart: number,
  iEnd: number,
  fill: string,
): void {
  if (iEnd <= iStart) return
  ctx.beginPath()
  for (let i = iStart; i <= iEnd; i++) {
    const x = xFromTP(g, aT[i], fineP[i])
    const y = yFromP(g, fineP[i])
    if (i === iStart) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  for (let i = iEnd; i >= iStart; i--) {
    ctx.lineTo(xFromTP(g, bT[i], fineP[i]), yFromP(g, fineP[i]))
  }
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
}

/**
 * Fläche zwischen zwei Kurven füllen, ABER nur dort, wo das Paket wirklich
 * auf der erwarteten Seite liegt.
 *
 * **Warum das nötig ist.** Gerechnet wird der Auftrieb über die
 * VIRTUALtemperatur (so gehört es sich — feuchte Luft ist bei gleicher
 * Temperatur leichter), gezeichnet werden aber die ECHTEN Temperaturen, weil
 * das die Kurven sind, die man im Skew-T abliest. Beide Kriterien kippen an
 * leicht verschiedenen Stellen: gemessen (Montpellier, 30.09.2026, ECMWF
 * IFS) liegt das LFC aus der Virtualtemperatur bei 803 hPa, die Kurven
 * kreuzen sich erst bei 763 hPa.
 *
 * Ohne diese Prüfung malte der Füller den Streifen dazwischen trotzdem — und
 * zwar auf der FALSCHEN Seite: rot eingefärbt, obwohl das Paket dort sichtbar
 * links (kälter) der Umgebung liegt. Dasselbe am Boden, wo das ML-Paket
 * wärmer startet als die Bodentemperatur und die blaue CIN-Fläche über einen
 * Bereich lief, in dem das Paket wärmer ist.
 *
 * Die Zahl bleibt davon unberührt: sie kommt weiter aus der
 * Virtualtemperatur. Die Fläche ist ihr Bild, nicht ihre Definition.
 */
function fillRuns(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  fineP: number[],
  parcelT: number[],
  envT: number[],
  iStart: number,
  iEnd: number,
  fill: string,
  wantWarmer: boolean,
): void {
  let run = -1
  for (let i = iStart; i <= iEnd; i++) {
    const ok = wantWarmer ? parcelT[i] > envT[i] : parcelT[i] < envT[i]
    if (ok && run < 0) run = i
    if (run >= 0 && (!ok || i === iEnd)) {
      // Ein Schritt über das Ende hinaus schließt die Fläche an der
      // Kreuzung, statt sie einen Gitterpunkt davor abzuschneiden.
      const last = ok ? i : Math.min(i, iEnd)
      if (last > run) fillBetween(ctx, g, fineP, parcelT, envT, run, last, fill)
      run = -1
    }
  }
}

function levelMarker(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  p: number,
  label: string,
): void {
  if (!pInView(g, p)) return
  const y = yFromP(g, p)
  ctx.beginPath()
  ctx.moveTo(g.left, y)
  ctx.lineTo(g.left + 16, y)
  ctx.stroke()
  ctx.fillText(label, g.left + 19, y)
}

/**
 * ABWIND ins Skew-T zeichnen: die DCAPE-Fläche zwischen dem absinkenden
 * Paket und der Umgebung, dazu der Absinkweg und eine Marke am Startniveau.
 *
 * Eigene Farbe, und zwar VIOLETT: Rot und Blau sind hier schon vergeben
 * (CAPE, CIN), und die DCAPE-Fläche liegt regelmäßig genau über dem
 * CIN-Bereich — in derselben Familie eingefärbt wären die beiden nicht mehr
 * auseinanderzuhalten. Gestrichelt statt gepunktet, damit der Weg nicht mit
 * dem gepunkteten Aufstiegsweg des ML-Pakets verwechselt wird.
 *
 * Gefüllt wird NUR, wo das Paket kälter ist als die Umgebung — dieselbe
 * Einschränkung wie in der Rechnung: ein wärmerer Abschnitt bremst den
 * Abwind und gehört nicht zur Energie, die ihn treibt.
 */
export function drawDowndraft(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  r: DowndraftResult,
): void {
  ctx.save()
  ctx.beginPath()
  ctx.rect(g.left, g.top, g.width, g.height)
  ctx.clip()

  // Abschnittsweise füllen: zusammenhängende Stücke mit kälterem Paket.
  fillRuns(ctx, g, r.fineP, r.parcelT, r.envT, 0, r.fineP.length - 1, DCAPE_FILL, false)

  ctx.strokeStyle = DCAPE_LINE
  ctx.lineWidth = 1.5
  ctx.setLineDash([5, 3])
  ctx.beginPath()
  for (let i = 0; i < r.fineP.length; i++) {
    const x = xFromTP(g, r.parcelT[i], r.fineP[i])
    const y = yFromP(g, r.fineP[i])
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  ctx.save()
  ctx.strokeStyle = DCAPE_LINE
  ctx.fillStyle = DCAPE_LINE
  ctx.lineWidth = 1
  ctx.font = '9px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  levelMarker(ctx, g, r.sourceP, 'DCAPE')
  ctx.restore()
}

/**
 * Gehobenes Paket ins Skew-T zeichnen: CAPE (rot) und CIN (blau) schattiert,
 * Parzellenweg gepunktet, LCL/LFC/EL markiert. Für EIN Bezugsmodell.
 */
export function drawParcel(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  r: ParcelResult,
  /** Welche Schichten gezeichnet werden — die Legende schaltet sie einzeln. */
  show: { path?: boolean; cape?: boolean; cin?: boolean } = {},
): void {
  const { path = true, cape = true, cin = true } = show
  const lfcIdx = r.lfcP != null ? r.fineP.indexOf(r.lfcP) : -1
  const elIdx = r.elP != null ? r.fineP.indexOf(r.elP) : -1

  ctx.save()
  ctx.beginPath()
  ctx.rect(g.left, g.top, g.width, g.height)
  ctx.clip()

  // CIN unterhalb LFC (Paket kälter), CAPE zwischen LFC und EL (Paket wärmer)
  // — jeweils NUR dort, wo das auch für die gezeichneten Kurven gilt
  // (Begründung bei `fillRuns`).
  if (cin && lfcIdx > 0) {
    fillRuns(ctx, g, r.fineP, r.parcelT, r.envT, 0, lfcIdx, CIN_FILL, false)
  }
  if (cape && lfcIdx >= 0 && elIdx > lfcIdx) {
    fillRuns(ctx, g, r.fineP, r.parcelT, r.envT, lfcIdx, elIdx, CAPE_FILL, true)
  }
  if (!path) {
    ctx.restore()
    return
  }

  // Parzellenweg (gepunktet)
  ctx.strokeStyle = PARCEL_LINE
  ctx.lineWidth = 1.5
  ctx.setLineDash([2, 3])
  ctx.beginPath()
  for (let i = 0; i < r.fineP.length; i++) {
    const x = xFromTP(g, r.parcelT[i], r.fineP[i])
    const y = yFromP(g, r.fineP[i])
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  // Marker (außerhalb des Clips, am linken Rand)
  ctx.save()
  ctx.strokeStyle = PARCEL_LINE
  ctx.fillStyle = '#c8c9cc'
  ctx.lineWidth = 1
  ctx.font = '9px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  if (r.lclP != null) levelMarker(ctx, g, r.lclP, 'LCL')
  if (r.lfcP != null) levelMarker(ctx, g, r.lfcP, 'LFC')
  if (r.elP != null) levelMarker(ctx, g, r.elP, 'EL')
  ctx.restore()
}

// --- Hodograf --------------------------------------------------------------

export interface HodoPoint {
  /** Höhe über Grund (m). */
  zAgl: number
  u: number // kt (Ost)
  v: number // kt (Nord)
}

// Höhengefärbte Segmente (Standard-Hodograf): 0–1 / 1–3 / 3–6 / 6–9 / >9 km
const HODO_LAYERS: { max: number; color: string; label: string }[] = [
  { max: 1000, color: '#e0524f', label: '0–1' },
  { max: 3000, color: '#f0a53a', label: '1–3' },
  { max: 6000, color: '#5cc36a', label: '3–6' },
  { max: 9000, color: '#4a93e8', label: '6–9' },
  { max: Infinity, color: '#9a7fe0', label: '9+' },
]

function hodoColor(zAgl: number): string {
  for (const l of HODO_LAYERS) if (zAgl <= l.max) return l.color
  return HODO_LAYERS[HODO_LAYERS.length - 1].color
}

/**
 * Hodograf in einen (w×h)-Canvas zeichnen: Geschwindigkeitsringe (kt),
 * u/v-Achsen, Windvektor-Kurve höhengefärbt (Boden → Höhe). points nach zAgl
 * aufsteigend.
 */
export function drawHodograph(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  points: HodoPoint[],
): void {
  const cx = w / 2
  const cy = h / 2
  const R = Math.min(w, h) / 2 - 16
  if (R < 20 || points.length < 2) return

  const maxSpd = Math.max(20, ...points.map((p) => Math.hypot(p.u, p.v)))
  const ringStep = maxSpd <= 40 ? 10 : maxSpd <= 90 ? 20 : 40
  const maxRing = Math.ceil(maxSpd / ringStep) * ringStep
  const scale = R / maxRing
  const X = (u: number) => cx + u * scale
  const Y = (v: number) => cy - v * scale // Nord oben

  ctx.save()
  ctx.font = '9px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  // Ringe + Beschriftung
  ctx.strokeStyle = '#3a3b40'
  ctx.fillStyle = '#898781'
  for (let s = ringStep; s <= maxRing; s += ringStep) {
    ctx.beginPath()
    ctx.arc(cx, cy, s * scale, 0, 2 * Math.PI)
    ctx.stroke()
    ctx.fillText(String(s), cx + s * scale, cy - 6)
  }

  // Achsenkreuz + Himmelsrichtungen
  ctx.strokeStyle = '#4a4a46'
  ctx.beginPath()
  ctx.moveTo(cx - R, cy)
  ctx.lineTo(cx + R, cy)
  ctx.moveTo(cx, cy - R)
  ctx.lineTo(cx, cy + R)
  ctx.stroke()
  ctx.fillStyle = '#898781'
  ctx.fillText('N', cx, cy - R - 8)
  ctx.fillText('S', cx, cy + R + 8)
  ctx.fillText('O', cx + R + 8, cy)
  ctx.fillText('W', cx - R - 8, cy)

  // Windvektor-Kurve, höhengefärbt
  ctx.lineWidth = 2
  for (let i = 1; i < points.length; i++) {
    ctx.strokeStyle = hodoColor(points[i].zAgl)
    ctx.beginPath()
    ctx.moveTo(X(points[i - 1].u), Y(points[i - 1].v))
    ctx.lineTo(X(points[i].u), Y(points[i].v))
    ctx.stroke()
  }
  // Bodenpunkt markieren
  ctx.fillStyle = '#f2f2ef'
  ctx.beginPath()
  ctx.arc(X(points[0].u), Y(points[0].v), 3, 0, 2 * Math.PI)
  ctx.fill()

  // Höhen-Legende
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  let ly = 4
  for (const l of HODO_LAYERS) {
    ctx.fillStyle = l.color
    ctx.fillRect(4, ly + 2, 8, 3)
    ctx.fillStyle = '#898781'
    ctx.fillText(`${l.label} km`, 15, ly)
    ly += 12
  }
  ctx.restore()
}

const ISOBARS = [1000, 850, 700, 500, 400, 300, 250, 200, 150, 100]
/** Unterer Rand des VOLLEN Diagramms — Startpunkt der Feuchtadiabaten, auch im Ausschnitt. */
const P_BOTTOM = 1050

/**
 * Gitterdichte nach Ausschnitt: im Zoom würden 10-K-Isothermen und die
 * Standard-Isobaren weit auseinanderliegen, und genau dort will man ablesen.
 */
function gridSteps(g: SkewTGeometry) {
  const span = g.tMax - g.tMin
  const pSpan = g.pMax - g.pMin
  const isotherm = span >= 40 ? 10 : span >= 16 ? 5 : 2
  const isobars =
    pSpan >= 500
      ? ISOBARS
      : (() => {
          const d = pSpan >= 200 ? 50 : pSpan >= 80 ? 25 : 10
          const out: number[] = []
          for (let p = Math.ceil(g.pMin / d) * d; p <= g.pMax; p += d) out.push(p)
          return out
        })()
  return {
    isotherm,
    isobars,
    dryAdiabat: span >= 40 ? 10 : 5,
    moistAdiabat: span >= 30 ? 4 : 2,
    // Stützstellen der gekrümmten Linien: im Zoom feiner, sonst werden sie eckig
    pStep: Math.min(25, Math.max(2, pSpan / 60)),
  }
}
const MIXING_RATIOS = [0.4, 1, 2, 4, 7, 10, 16, 24, 32]

/** Thermodynamischen Hintergrund zeichnen (Isobaren, Isothermen, Adiabaten, Mischungsverhältnis). */
export function drawSkewTBackground(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  theme: SkewTTheme = DEFAULT_SKEWT_THEME,
): void {
  const yb = g.top + g.height
  const steps = gridSteps(g)
  ctx.save()
  ctx.font = '10px system-ui, sans-serif'
  ctx.lineWidth = 1

  // Clip auf die Plotfläche (skewed Linien laufen sonst über den Rand)
  ctx.save()
  ctx.beginPath()
  ctx.rect(g.left, g.top, g.width, g.height)
  ctx.clip()

  // Trockenadiabaten (gekrümmt): θ von -30 bis +200 °C alle 10 °C
  ctx.strokeStyle = theme.dryAdiabat
  for (let thetaC = -30; thetaC <= 200; thetaC += steps.dryAdiabat) {
    const thetaK = thetaC + 273.15
    strokeProfile(ctx, g, (p) => dryAdiabatTemp(thetaK, p), g.pMax, g.pMin - steps.pStep, steps.pStep)
  }

  // Feuchtadiabaten (gekrümmt, gestrichelt): Start-T am Boden -20…+36 °C
  ctx.strokeStyle = theme.moistAdiabat
  ctx.setLineDash([3, 3])
  // Start-T gilt bei P_BOTTOM, NICHT am unteren Rand des Ausschnitts — sonst
  // wären es im Zoom andere Feuchtadiabaten als im vollen Diagramm.
  for (let tStart = -20; tStart <= 36; tStart += steps.moistAdiabat) {
    let tPrev = tStart
    let pPrev = P_BOTTOM
    ctx.beginPath()
    ctx.moveTo(xFromTP(g, tStart, P_BOTTOM), yFromP(g, P_BOTTOM))
    for (let p = P_BOTTOM - steps.pStep; p >= g.pMin - steps.pStep; p -= steps.pStep) {
      const t = moistAdiabatTemp(tPrev, pPrev, p)
      ctx.lineTo(xFromTP(g, t, p), yFromP(g, p))
      tPrev = t
      pPrev = p
    }
    ctx.stroke()
  }
  ctx.setLineDash([])

  // Mischungsverhältnis-Linien (gestrichelt, nur untere Troposphäre bis 600 hPa)
  ctx.strokeStyle = theme.mixingRatio
  ctx.setLineDash([1, 3])
  for (const w of MIXING_RATIOS) {
    if (g.pMax > 600) strokeProfile(ctx, g, (p) => tempFromSaturationMixingRatio(w, p), g.pMax, Math.max(600, g.pMin), steps.pStep)
  }
  ctx.setLineDash([])

  // Isothermen (schräge Geraden) alle 10 °C
  for (let t = -100; t <= 50; t += steps.isotherm) {
    ctx.strokeStyle = t === 0 ? theme.isothermZero : theme.isotherm
    ctx.beginPath()
    ctx.moveTo(xFromTP(g, t, g.pMax), yb)
    ctx.lineTo(xFromTP(g, t, g.pMin), g.top)
    ctx.stroke()
  }

  ctx.restore() // Clip aufheben

  // Isobaren (horizontal) + Drucklabel links
  ctx.strokeStyle = theme.isobar
  ctx.fillStyle = theme.label
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (const p of steps.isobars) {
    if (!pInView(g, p)) continue
    const y = yFromP(g, p)
    ctx.beginPath()
    ctx.moveTo(g.left, y)
    ctx.lineTo(g.left + g.width, y)
    ctx.stroke()
    ctx.fillText(String(p), g.left - 4, y)
  }

  // Temperaturlabel am unteren Rand
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (let t = Math.ceil(g.tMin / steps.isotherm) * steps.isotherm; t <= g.tMax; t += steps.isotherm) {
    const x = xFromTP(g, t, g.pMax)
    if (x >= g.left && x <= g.left + g.width) ctx.fillText(`${t}`, x, yb + 3)
  }

  // Rahmen
  ctx.strokeStyle = theme.axis
  ctx.strokeRect(g.left, g.top, g.width, g.height)
  ctx.restore()
}

// --- θe-Spalte -------------------------------------------------------------
//
// θe passt NICHT in die Temperaturachse des Skew-T: 320–350 K sind 47–77 °C,
// also weit rechts außerhalb (die Achse endet bei 45 °C), und die Scherung
// schöbe die Kurve noch weiter hinaus. Eine zweite, versteckte x-Skala im
// selben Feld wäre die schlechtere Lösung — man läse die Kurve unweigerlich
// gegen das Isothermen-Gitter, das für sie nicht gilt. Deshalb eine eigene
// schmale Spalte neben dem Diagramm, mit DERSELBEN Druckachse: senkrecht
// vergleichbar, waagrecht getrennt.

/** Farben der Schichtungsklassen — dieselbe Lesart wie überall: warm = labil. */
export const STRATIFICATION_COLORS: Record<StratificationKind, string> = {
  unstable: 'rgba(214, 90, 58, 0.55)',
  neutral: 'rgba(150, 150, 150, 0.22)',
  stable: 'rgba(74, 130, 200, 0.30)',
}

const THETAE_LINE = '#c98ae0'
/** Über diesem Niveau geht die Skala nicht mit (Begründung in `drawThetaEColumn`). */
const THETAE_SCALE_TOP_HPA = 300
const THETAE_MIN_SPAN_K = 25

/**
 * θe-Spalte zeichnen: Schichtungsbänder als Hintergrund, darüber die Kurve(n).
 *
 * `x`/`width` sind die Spalte in Pixeln, die Druckachse kommt aus `g` — die
 * Bänder liegen damit auf derselben Höhe wie die Schicht im Skew-T daneben.
 * Die Skala ist AUTOMATISCH (auf 5 K gerundet) und wird beschriftet: θe
 * schwankt je nach Luftmasse zwischen 290 und 360 K, eine feste Skala wäre
 * im Winter leer und im Sommer am Anschlag.
 */
export function drawThetaEColumn(
  ctx: CanvasRenderingContext2D,
  g: SkewTGeometry,
  x: number,
  width: number,
  curves: { profile: ThetaEProfile; color: string }[],
  /** Schichtungsbänder — nur vom Bezugsmodell, sonst überlagern sie sich. */
  layers: ThetaELayer[] | null,
  theme: SkewTTheme = DEFAULT_SKEWT_THEME,
): void {
  if (curves.length === 0) return
  const yb = g.top + g.height
  /**
   * DIE SKALA NIMMT NUR DIE TROPOSPHÄRE. θe wächst nach oben unaufhaltsam —
   * über der Tropopause ist es praktisch θ, und das sind bei 100 hPa über
   * 500 K. Auto-skaliert über die ganze Säule lag der interessante Bereich
   * (300–340 K, wo die Schichtung entschieden wird) in den linken 15 % der
   * Spalte, plattgedrückt von der Stratosphäre. Oberhalb läuft die Kurve
   * deshalb aus dem Rahmen — sie ist dort keine Aussage über Labilität mehr.
   */
  let lo = Infinity
  let hi = -Infinity
  for (const c of curves) {
    for (let i = 0; i < c.profile.p.length; i++) {
      if (c.profile.p[i] < THETAE_SCALE_TOP_HPA) continue
      lo = Math.min(lo, c.profile.thetaE[i])
      hi = Math.max(hi, c.profile.thetaE[i])
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return
  lo = Math.floor(lo / 5) * 5
  hi = Math.ceil(hi / 5) * 5
  // Mindestspanne: bei einer gut durchmischten Luftmasse steht θe fast
  // senkrecht, und ohne Boden zappelte die Kurve über die volle Breite.
  if (hi - lo < THETAE_MIN_SPAN_K) hi = lo + THETAE_MIN_SPAN_K
  const xOf = (te: number) => x + ((te - lo) / (hi - lo)) * width

  ctx.save()

  // Bänder zuerst — sie sind der Hintergrund, auf dem die Kurve liegt.
  // Auf die Spalte begrenzt: im Zoom reichen sie über den Ausschnitt hinaus.
  if (layers) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, g.top, width, g.height)
    ctx.clip()
    for (const l of layers) {
      const y1 = yFromP(g, l.pBot)
      const y2 = yFromP(g, l.pTop)
      ctx.fillStyle = STRATIFICATION_COLORS[l.kind]
      ctx.fillRect(x, Math.min(y1, y2), width, Math.max(1, Math.abs(y2 - y1)))
    }
    ctx.restore()
  }

  // Rahmen und Beschriftung der eigenen Skala.
  ctx.strokeStyle = theme.axis
  ctx.lineWidth = 1
  ctx.strokeRect(x + 0.5, g.top + 0.5, width - 1, g.height - 1)
  ctx.font = '10px system-ui, sans-serif'
  // Die Überschrift steht IM Feld, nicht darüber: über dem Diagramm liegen
  // die Umschalter des Panels, und dort war sie halb verdeckt.
  ctx.fillStyle = 'rgba(16,17,19,0.85)'
  ctx.fillRect(x + 1, g.top + 1, width - 2, 13)
  ctx.fillStyle = theme.label
  ctx.textAlign = 'center'
  ctx.fillText('θe K', x + width / 2, g.top + 11)
  ctx.textAlign = 'left'
  ctx.fillText(String(lo), x + 1, yb + 11)
  ctx.textAlign = 'right'
  ctx.fillText(String(hi), x + width - 1, yb + 11)

  ctx.save()
  ctx.beginPath()
  ctx.rect(x, g.top, width, g.height)
  ctx.clip()
  for (const { profile, color } of curves) {
    // ZWEIMAL gezeichnet: dunkel unterlegt, dann in der Modellfarbe. Die
    // Bänder darunter sind selbst farbig — eine blaue Kurve auf dem blauen
    // „stabil"-Band wäre sonst kaum zu sehen, und die Modellfarbe muss
    // bleiben, weil sie das Modell benennt.
    ctx.beginPath()
    for (let i = 0; i < profile.p.length; i++) {
      const px = xOf(profile.thetaE[i])
      const py = yFromP(g, profile.p[i])
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.strokeStyle = 'rgba(12,13,15,0.85)'
    ctx.lineWidth = 3.4
    ctx.stroke()
    ctx.strokeStyle = color
    ctx.lineWidth = 1.6
    ctx.stroke()
  }
  ctx.restore()
  ctx.restore()
}

export { THETAE_LINE }
