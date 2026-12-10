import { describe, expect, it } from 'vitest'
import {
  metaToDisplayUnits,
  precipAccumParts,
  getGlobeVariable,
  BARB_VARS,
  levelOf,
  PRESSURE_LEVELS,
  type GlobeVarId,
  contoursFor,
  formatReadout,
  decodeCodes,
  decodeUv8,
  GLOBE_GROUPS,
  GLOBE_VARIABLES,
  getGlobeModel,
  globeFreshness,
  GLOBE_MODELS,
  intervalHours,
  nearestStepIndex,
  overlaysOffFor,
  sampledGapHours,
  sampleField,
  particleSource,
  sampleWind,
  POLE_ROWS,
  tilePixelLat,
  tilePixelLon,
  type GlobeField,
  type GlobeGrid,
  type GlobeMeta, displayCodeStep, displayScale, precipReadout, precipUnit, variableLabel, vivid } from './globe'
import { colorizeRgbTile, colorizeTile, GLOBE_TILE_SIZE, globeTileSize } from '../render/globeTiles'
import { CONTOUR_STYLES, contourTile, smoothField } from '../render/globeContours'
import { colorForValue, type ColorScale } from './colorscales'

const GRID: GlobeGrid = { ni: 1440, nj: 721, lon0: -180, lat0: 90, dlon: 0.25, dlat: -0.25, global: true }
/** Wie ICON-D2 (gemessen): regional, Zeile 0 = SÜDrand, 0,02° */
const D2: GlobeGrid = { ni: 1215, nj: 746, lon0: -3.94, lat0: 43.18, dlon: 0.02, dlat: 0.02, global: false }
const HOUR = 3_600_000

/** Feld aus einer Wertfunktion über (lat, lon) — kodiert wie der Ingest. */
function makeField(fn: (lat: number, lon: number) => number, lo = -100, step = 0.25, grid = GRID): GlobeField {
  const codes = new Uint16Array(grid.ni * grid.nj)
  for (let j = 0; j < grid.nj; j++)
    for (let i = 0; i < grid.ni; i++) {
      const v = fn(grid.lat0 + j * grid.dlat, grid.lon0 + i * grid.dlon)
      codes[j * grid.ni + i] = Number.isFinite(v) ? Math.round((v - lo) / step) + 1 : 0
    }
  return { grid, lo, step, codes }
}

describe('decodeCodes', () => {
  it('liest R als hohes und G als tiefes Byte, B und A zählen nicht', () => {
    const px = [0x01, 0x02, 99, 255, 0xff, 0xff, 0, 255, 0, 0, 7, 3]
    expect(Array.from(decodeCodes(px, 3))).toEqual([0x0102, 0xffff, 0])
  })
})

describe('sampleField', () => {
  it('trifft Gitterpunkte exakt (Rundlauf der Kodierung)', () => {
    const f = makeField((lat, lon) => lat / 3 + lon / 7)
    expect(sampleField(f, 47.25, 11.5)).toBeCloseTo(47.25 / 3 + 11.5 / 7, 0)
    expect(Math.abs(sampleField(f, 47.25, 11.5) - (47.25 / 3 + 11.5 / 7))).toBeLessThanOrEqual(0.125)
  })

  it('interpoliert bilinear zwischen den Punkten', () => {
    const f = makeField((lat) => lat, -100, 0.01)
    expect(sampleField(f, 10.125, 0)).toBeCloseTo(10.125, 2)
  })

  it('wickelt über die Datumsgrenze: 179,875° O liegt zwischen 179,75° O und 180° W', () => {
    // Werte 0 bei 179,75° O und 10 bei 180° W (= Spalte 0)
    const f = makeField((_, lon) => (lon === -180 ? 10 : lon === 179.75 ? 0 : 5), -100, 0.01)
    expect(sampleField(f, 0, 179.875)).toBeCloseTo(5, 1)
    // und dieselbe Stelle als −180,125°
    expect(sampleField(f, 0, -180.125)).toBeCloseTo(5, 1)
    // 360° weiter ist derselbe Ort
    expect(sampleField(f, 20, 11)).toBeCloseTo(sampleField(f, 20, 371), 6)
  })

  it('klemmt an den Polen statt außerhalb zu lesen', () => {
    const f = makeField((lat) => lat, -100, 0.01)
    expect(sampleField(f, 90, 0)).toBeCloseTo(90, 2)
    expect(sampleField(f, -90, 0)).toBeCloseTo(-90, 2)
  })

  it('gibt NaN, sobald ein Nachbar keinen Wert hat — keine halbe Mittelung', () => {
    const f = makeField((lat, lon) => (lat === 10 && lon === 10 ? NaN : 1))
    expect(sampleField(f, 10.1, 10.1)).toBeNaN()
    expect(sampleField(f, 20, 20)).toBeCloseTo(1, 1)
  })
})

describe('Kachelgeometrie', () => {
  // Referenz: die Kachelformel aus dem OSM-Wiki (Slippy map tilenames),
  // unabhängig von der eigenen Umsetzung
  const tileY = (lat: number, z: number) => {
    const r = (lat * Math.PI) / 180
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z
  }
  const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z

  it('legt Pixelmitten dorthin, wo die OSM-Formel sie erwartet', () => {
    for (const [z, x, y, px, py] of [
      [0, 0, 0, 128, 128],
      [3, 4, 2, 17, 200],
      [6, 34, 22, 255, 0],
    ]) {
      const lat = tilePixelLat(z, y, py, 256)
      const lon = tilePixelLon(z, x, px, 256)
      expect(tileX(lon, z)).toBeCloseTo(x + (px + 0.5) / 256, 6)
      expect(tileY(lat, z)).toBeCloseTo(y + (py + 0.5) / 256, 6)
    }
  })

  it('reicht in Stufe 0 bis knapp an 85,05° heran', () => {
    expect(tilePixelLat(0, 0, 0, 256)).toBeGreaterThan(84.9)
    expect(tilePixelLat(0, 0, 0, 256)).toBeLessThan(85.0512)
  })
})

describe('globeTileSize', () => {
  const rad = (d: number) => (d * Math.PI) / 180
  /** Kachelstufe, die MapLibre daraus macht: Zoom + log2(512 / Kachelgröße), gerundet */
  const tileZ = (lat: number, zoom: number) => Math.round(zoom + Math.log2(512 / globeTileSize(lat, zoom, 1300, 800)))
  /** Zoom, den MapLibre bei `lat` für dieselbe Kugelgröße wie Zoom `z` am Äquator nimmt */
  const sameGlobe = (z: number, lat: number) => z + Math.log2(Math.cos(rad(lat)))

  it('lässt die Ansichten rund um Europa unverändert', () => {
    for (const lat of [0, 38, 50, 55, -40]) expect(globeTileSize(lat, 2, 1300, 800)).toBe(GLOBE_TILE_SIZE)
  })

  it('hebt die Stufe von weitem am Pol um den vollen Unterschied zu 55°', () => {
    const zoom = sameGlobe(2, 85)
    const plain = Math.max(0, Math.round(zoom + 1))
    expect(plain).toBe(0) // das war der Fehler: eine einzige Kachel über die ganze Erde
    expect(tileZ(85, zoom)).toBe(Math.round(zoom + 1 + Math.log2(Math.cos(rad(55)) / Math.cos(rad(85)))))
    expect(tileZ(-85, zoom)).toBe(tileZ(85, zoom))
  })

  it('hebt die Stufe aus der Nähe nur so weit, wie das Bild nach Süden reicht', () => {
    const near = globeTileSize(80, sameGlobe(7, 80), 1300, 800)
    const far = globeTileSize(80, sameGlobe(2, 80), 1300, 800)
    expect(near).toBeGreaterThan(far)
    expect(near).toBeLessThan(GLOBE_TILE_SIZE)
  })

  it('ändert sich stetig mit der Breite, die Kacheln springen nicht beim Drehen', () => {
    for (let lat = 50; lat < 85; lat++) {
      const a = globeTileSize(lat, sameGlobe(2, lat), 1300, 800)
      const b = globeTileSize(lat + 1, sameGlobe(2, lat + 1), 1300, 800)
      expect(Math.abs(Math.log2(b / a))).toBeLessThan(0.5)
    }
  })
})

describe('Polrand der Kacheln', () => {
  // Globales Feld, dessen Wert sich mit der Länge ändert: daraus entstehen die Strahlen
  const ni = 72
  const nj = 37
  const codes = new Uint16Array(ni * nj)
  for (let j = 0; j < nj; j++) for (let i = 0; i < ni; i++) codes[j * ni + i] = 1 + i * 10 + j
  const field = {
    grid: { ni, nj, lon0: -180, lat0: 90, dlon: 5, dlat: -5, global: true },
    codes,
    lo: 0,
    step: 1,
  } as unknown as GlobeField
  const scale: ColorScale = { kind: 'linear', stops: [{ value: 0, color: '#000000' }, { value: 800, color: '#ffffff' }] } as ColorScale
  const px = (t: Uint8ClampedArray, x: number, y: number) => [...t.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4)]

  it('färbt den Polrand aller Kacheln gleich, nur darunter folgt die Fläche dem Feld', () => {
    const a = colorizeTile(field, scale, 3, 1, 0)
    const b = colorizeTile(field, scale, 3, 6, 0)
    expect(px(a, 0, 0)).toEqual(px(b, 255, POLE_ROWS - 1))
    expect(px(a, 100, POLE_ROWS)).not.toEqual(px(b, 100, POLE_ROWS))
  })

  it('färbt Süd- und Nordrand je für sich und lässt Kacheln ohne Polrand unberührt', () => {
    const south = colorizeTile(field, scale, 3, 1, 7)
    expect(px(south, 0, 255)).toEqual(px(colorizeTile(field, scale, 3, 6, 7), 255, 256 - POLE_ROWS))
    const mid = colorizeTile(field, scale, 3, 1, 3)
    expect(px(mid, 0, 0)).not.toEqual(px(mid, 255, 0))
  })

  it('gilt auch für die Wolkenschichten', () => {
    const rgb = new Uint8Array(ni * nj * 3)
    for (let c = 0; c < rgb.length; c += 3) rgb[c] = rgb[c + 1] = rgb[c + 2] = 20 + ((c / 3) % ni)
    const clouds = { ...field, rgb } as unknown as GlobeField
    const a = colorizeRgbTile(clouds, 3, 1, 0)
    const b = colorizeRgbTile(clouds, 3, 6, 0)
    expect(px(a, 0, 0)[3]).toBeGreaterThan(0)
    expect(px(a, 0, 0)).toEqual(px(b, 255, POLE_ROWS - 1))
    expect(px(a, 100, POLE_ROWS)).not.toEqual(px(b, 100, POLE_ROWS))
  })

  it('zeichnet im Polrand keine Isolinien, darunter schon', () => {
    const { rgba } = contourTile(field, smoothField(field, 0), 20, CONTOUR_STYLES.msl, 3, 1, 0)
    const inked = (from: number, to: number) => {
      let n = 0
      for (let y = from; y < to; y++) for (let x = 0; x < 256; x++) if (rgba[(y * 256 + x) * 4 + 3] > 0) n++
      return n
    }
    expect(inked(0, POLE_ROWS)).toBe(0)
    expect(inked(POLE_ROWS, 256)).toBeGreaterThan(0)
  })
})

describe('colorizeTile', () => {
  const scale = GLOBE_VARIABLES[0].scale

  // Zoom 6, Kachel über den Alpen: ein Pixel überdeckt ~0,05 K, die
  // Kantenglättung mischt also nur Pixel, durch die eine 1-K-Grenze läuft
  it('färbt jedes Pixel abseits einer Bandgrenze in der Farbe seines Werts', () => {
    const f = makeField((lat) => lat * 0.6)
    const rgba = colorizeTile(f, scale, 6, 34, 22, 64)
    let checked = 0
    for (let py = 0; py < 64; py++)
      for (let px = 0; px < 64; px++) {
        const v = sampleField(f, tilePixelLat(6, 22, py, 64), tilePixelLon(6, 34, px, 64))
        // Bandgrenzen liegen auf ganzen Grad; im Pixel um eine Grenze ist
        // die Mischfarbe gewollt (Kantenglättung), daneben nicht
        if (Math.abs(v - Math.round(v)) < 0.1) continue
        const want = colorForValue(scale, v)!.slice(0, 7)
        const o = 4 * (py * 64 + px)
        const got = `#${[rgba[o], rgba[o + 1], rgba[o + 2]].map((c) => c.toString(16).padStart(2, '0')).join('')}`
        expect(got).toBe(want)
        expect(rgba[o + 3]).toBe(255)
        checked++
      }
    expect(checked).toBeGreaterThan(3000)
  })

  // Auf Wunsch „das Pixelige weg, aber nicht überglätten": gemischt wird
  // höchstens EIN Pixel an jeder Grenze — jedes Mischpixel liegt neben einem
  // Pixel eines anderen Bands, und seine Farbe liegt zwischen den beiden
  // Bandfarben, nicht irgendwo.
  it('glättet Bandgrenzen über genau ein Pixel', () => {
    const f = makeField((lat, lon) => 10 + 6 * Math.sin(lat / 3) + 4 * Math.cos(lon / 2))
    const n = 64
    const rgba = colorizeTile(f, scale, 6, 34, 22, n)
    const bandColors = new Set(scale.stops.map((s) => s.color.slice(0, 7)))
    const hex = (i: number) => `#${[rgba[i], rgba[i + 1], rgba[i + 2]].map((c) => c.toString(16).padStart(2, '0')).join('')}`
    let mixed = 0
    for (let py = 1; py < n - 1; py++)
      for (let px = 1; px < n - 1; px++) {
        const o = 4 * (py * n + px)
        if (bandColors.has(hex(o))) continue
        mixed++
        const around = [o - 4, o + 4, o - 4 * n, o + 4 * n].map(hex)
        expect(new Set(around).size, `Mischpixel ${px},${py} ohne Grenze daneben`).toBeGreaterThan(1)
      }
    expect(mixed).toBeGreaterThan(0)
    // Das Feld hat hier alle ~5 Pixel eine 1-K-Grenze; ein Pixel je Grenze
    // ergibt gut 15 % Mischpixel. Deutlich mehr hieße, dass über mehr als
    // ein Pixel geglättet wird
    expect(mixed).toBeLessThan(n * n * 0.25)
  })

  it('lässt Pixel ohne Wert durchsichtig', () => {
    const f = makeField(() => NaN)
    const rgba = colorizeTile(f, scale, 0, 0, 0, 16)
    expect(rgba.every((c) => c === 0)).toBe(true)
  })
})

describe('Zeit und Laufalter', () => {
  const run = Date.UTC(2026, 9, 5, 0)

  it('wählt den Schritt mit der nächsten Gültigkeitszeit', () => {
    const steps = [0, 3, 6, 9, 144, 150]
    expect(nearestStepIndex(steps, run, run + 4 * HOUR)).toBe(1)
    expect(nearestStepIndex(steps, run, run + 146 * HOUR)).toBe(4)
    expect(nearestStepIndex(steps, run, run - 50 * HOUR)).toBe(0)
  })

  it('warnt erst jenseits des Normalalters, und das hängt am Modell', () => {
    const ifs = getGlobeModel('ecmwf-ifs').staleHours
    const d2 = getGlobeModel('icon-d2').staleHours
    // IFS ist im Normalbetrieb bis ~22,5 h alt — dort darf nichts warnen
    expect(globeFreshness(run, run + 360 * HOUR, run + 22.5 * HOUR, ifs)).toBe('ok')
    expect(globeFreshness(run, run + 360 * HOUR, run + (ifs + 1) * HOUR, ifs)).toBe('old')
    // ICON-D2 läuft alle 3 h: 10 h alt heißt, mindestens zwei Läufe fehlen
    expect(globeFreshness(run, run + 48 * HOUR, run + 10 * HOUR, d2)).toBe('old')
    expect(d2).toBeLessThan(ifs)
  })

  it('„verbraucht" schlägt „alt", sobald der letzte Termin vorbei ist', () => {
    expect(globeFreshness(run, run + 360 * HOUR, run + 361 * HOUR, 30)).toBe('spent')
  })

  it('liest das Intervall eines Schritts aus den Metadaten', () => {
    const vm = { lo: 0, step: 1, unit: 'km/h', steps: [3, 93, 150], intervals: [1, 3, 6] }
    expect(intervalHours(vm, 93)).toBe(3)
    expect(intervalHours(vm, 4)).toBeUndefined()
    expect(intervalHours({ lo: 0, step: 1, unit: '°C', steps: [3] }, 3)).toBeUndefined()
  })
})

describe('regionales Gitter (ICON)', () => {
  it('liest bei Süd→Nord-Abtastung die richtige Zeile', () => {
    const f = makeField((lat) => lat, -100, 0.01, D2)
    expect(sampleField(f, 47.5, 11)).toBeCloseTo(47.5, 2)
    expect(sampleField(f, 43.18, 0)).toBeCloseTo(43.18, 2)
    expect(sampleField(f, 58.08, 20)).toBeCloseTo(58.08, 2)
  })

  it('gibt außerhalb des Gebiets NaN statt über die Datumsgrenze zu wickeln oder zu klemmen', () => {
    const f = makeField(() => 5, -100, 0.01, D2)
    expect(sampleField(f, 47, 25)).toBeNaN() // östlich
    expect(sampleField(f, 47, -10)).toBeNaN() // westlich
    expect(sampleField(f, 40, 10)).toBeNaN() // südlich
    expect(sampleField(f, 60, 10)).toBeNaN() // nördlich
    expect(sampleField(f, 47, 10)).toBeCloseTo(5, 2)
  })

  it('färbt eine Kachel, die das Gebiet nur teilweise schneidet, genau bis zum Rand', () => {
    const scale = GLOBE_VARIABLES[0].scale
    const f = makeField(() => 10, -100, 0.25, D2)
    // Kachel z=5, x=17, y=11: lon 11,25…22,5 / lat ~40,98…48,92 — der Ostrand
    // (20,34° O) und der Südrand (43,18° N) des Gebiets laufen hindurch
    const size = 64
    const rgba = colorizeTile(f, scale, 5, 17, 11, size)
    let inside = 0
    let outside = 0
    let edge = 0
    for (let py = 0; py < size; py++)
      for (let px = 0; px < size; px++) {
        const lat = tilePixelLat(5, 11, py, size)
        const lon = tilePixelLon(5, 17, px, size)
        const a = rgba[4 * (py * size + px) + 3]
        if (a > 0 && a < 255) {
          // Kantenglättung: halb deckend NUR auf der Randlinie selbst
          edge++
          continue
        }
        if (Number.isNaN(sampleField(f, lat, lon))) {
          expect(a).toBe(0)
          outside++
        } else {
          expect(a).toBe(255)
          inside++
        }
      }
    // beide Teile kommen wirklich vor — sonst prüfte der Test nichts
    expect(inside).toBeGreaterThan(500)
    expect(outside).toBeGreaterThan(500)
    // zwei Ränder (Ost, Süd) durch eine 64er-Kachel: höchstens je eine Pixelreihe
    expect(edge).toBeLessThanOrEqual(2 * size)
  })
})

describe('Registry', () => {
  it('führt jedes Modell einmal, mit Zoomgrenze passend zur Auflösung', () => {
    const ids = GLOBE_MODELS.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
    const z = (id: string) => getGlobeModel(id).maxzoom
    expect(z('ecmwf-ifs')).toBeLessThan(z('icon-eu'))
    expect(z('icon-eu')).toBeLessThan(z('icon-d2'))
    expect(z('icon-d2')).toBeLessThan(z('varda'))
  })

  it('führt jede Größe genau einmal und mit Skala', () => {
    const ids = GLOBE_VARIABLES.map((v) => v.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const v of GLOBE_VARIABLES) expect(v.scale?.stops.length).toBeGreaterThan(1)
  })

  it('ordnet jede Größe einer Gruppe zu, und keine Gruppe bleibt leer', () => {
    for (const v of GLOBE_VARIABLES) expect(GLOBE_GROUPS).toContain(v.group)
    for (const g of GLOBE_GROUPS) expect(GLOBE_VARIABLES.some((v) => v.group === g)).toBe(true)
  })

  it('schaltet Linien und Partikel nur bei Flächengrößen ab, nicht bei der Relativen Topografie', () => {
    const off = GLOBE_VARIABLES.filter(overlaysOffFor).map((v) => v.id).sort()
    expect(off).toEqual([
      'cape', 'hzerocl', 'newsnow', 'precip', 'precip12', 'precip24', 'precip6', 'precipsum', 'ptype', 'rh700', 'sigwx', 'snow',
      't1000', 't200', 't250', 't2m', 't300', 't500', 't700', 't850', 't925', 't950',
      'tcwv', 'td2m', 'thetae850',
    ])
  })

  it('erkennt Böen, die nur eine Stichprobe des Schrittabstands sind', () => {
    // IFS: Schritte alle 3 h, Böe bis +90 h nur die letzte Stunde, dann 3 h, ab +150 6 h
    const vm = { lo: 0, step: 1, unit: 'km/h', steps: [3, 6, 90, 93, 144, 150], intervals: [1, 1, 1, 3, 3, 6] }
    expect(sampledGapHours(vm, 3)).toBeUndefined() // erster Schritt: kein Vorgänger
    expect(sampledGapHours(vm, 6)).toBe(3)
    expect(sampledGapHours(vm, 93)).toBeUndefined()
    expect(sampledGapHours(vm, 150)).toBeUndefined()
    // ICON-D2: stündlich, lückenlos
    expect(sampledGapHours({ ...vm, steps: [1, 2, 3], intervals: [1, 1, 1] }, 2)).toBeUndefined()
    // Termingrößen ohne Intervall
    expect(sampledGapHours({ lo: 0, step: 1, unit: '', steps: [0, 3] }, 3)).toBeUndefined()
  })

  it('stuft die Skalen streng aufsteigend', () => {
    for (const v of GLOBE_VARIABLES) {
      const vals = v.scale.stops.map((s) => s.value)
      for (let i = 1; i < vals.length; i++) expect(vals[i], v.id).toBeGreaterThan(vals[i - 1])
    }
  })

  it('reicht mit der Temperaturskala von −56 bis 52 °C in 1-K-Bändern (global, nicht europäisch)', () => {
    const stops = GLOBE_VARIABLES.find((v) => v.id === 't2m')!.scale.stops
    expect(stops[0].value).toBe(-56)
    expect(stops[stops.length - 1].value).toBe(52)
    expect(stops[1].value - stops[0].value).toBe(1)
  })

  // Der gemeldete Fehler: eine europäische 850-hPa-Lage stand in EINER Farbe.
  // Gemessen über −20 … +30 °C: vorher 5 Bänder je 10 K, Nachbarabstand im
  // Mittel 19 (RGB) — aber benachbarte Bänder liefen weich ineinander. Jetzt
  // 10 Bänder je 10 K, und jedes zweite ist abgedunkelt: kein Nachbarpaar
  // darf mehr unter der Schwelle liegen, ab der man zwei Flächen trennt.
  it('trennt jedes 1-K-Band sichtbar vom Nachbarn (−20 … +30 °C)', () => {
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    const dist = (a: string, b: string) => Math.hypot(...rgb(a).map((x, i) => x - rgb(b)[i]))
    for (const id of ['t2m', 't850']) {
      const s = GLOBE_VARIABLES.find((v) => v.id === id)!.scale.stops.filter((x) => x.value >= -20 && x.value <= 30)
      expect(s.length, id).toBe(51)
      const minD = Math.min(...s.slice(1).map((x, i) => dist(x.color, s[i].color)))
      expect(minD, id).toBeGreaterThan(15)
    }
  })

  it('beschriftet die Temperaturlegende auf runden Werten', () => {
    const t = GLOBE_VARIABLES.find((v) => v.id === 't850')!
    const labelled = t.scale.stops.filter((s) => s.value % t.legendMultiple! === 0).map((s) => s.value)
    expect(labelled).toContain(0)
    expect(labelled.every((v) => v % 10 === 0)).toBe(true)
  })
})

describe('Windkomponenten (uv8)', () => {
  const grid: GlobeGrid = { ni: 2, nj: 2, lon0: 0, lat0: 0, dlon: 1, dlat: 1, global: false }
  // Zelle → [u, v] in m/s als Code (code − 128) · 0,5
  const code = (u: number, v: number) => [u / 0.5 + 128, v / 0.5 + 128]
  const rgba = (cells: number[][]) => cells.flatMap(([u, v]) => [u, v, 0, 255])
  it('dekodiert R = u, G = v', () => {
    expect([...decodeUv8(rgba([code(5, -3)]), 1)]).toEqual(code(5, -3))
  })
  it('interpoliert bilinear und rechnet in m/s um', () => {
    const uv = decodeUv8(rgba([code(0, 0), code(10, 0), code(0, 4), code(10, 4)]), 4)
    const f: GlobeField = { grid, lo: -63.5, step: 0.5, codes: new Uint16Array(0), uv }
    const w = sampleWind(f, 0.5, 0.5)!
    expect(w[0]).toBeCloseTo(5)
    expect(w[1]).toBeCloseTo(2)
  })
  it('Höhenwind: rechnet mit der Stufe des Felds (1 m/s), damit der Strahlstrom nicht bei 63,5 klemmt', () => {
    const c1 = (u: number, v: number) => [u + 128, v + 128]
    const uv = decodeUv8(rgba([c1(90, -20), c1(90, -20), c1(90, -20), c1(90, -20)]), 4)
    const f: GlobeField = { grid, lo: -127, step: 1, codes: new Uint16Array(0), uv }
    expect(sampleWind(f, 0.5, 0.5)).toEqual([90, -20])
  })
  it('kein Wert, sobald ein Nachbar fehlt oder der Punkt außerhalb liegt', () => {
    const uv = decodeUv8(rgba([code(0, 0), [0, 0], code(0, 4), code(10, 4)]), 4)
    const f: GlobeField = { grid, lo: -63.5, step: 0.5, codes: new Uint16Array(0), uv }
    expect(sampleWind(f, 0.5, 0.5)).toBeNull()
    expect(sampleWind(f, 5, 5)).toBeNull()
  })
})

describe('Meeresgrößen', () => {
  it('Wellenhöhe, Periode und Wassertemperatur sind wählbar, mit aufsteigenden Stufen', () => {
    for (const id of ['swh', 'pp1d', 'sst'] as const) {
      const v = GLOBE_VARIABLES.find((x) => x.id === id)
      expect(v, id).toBeDefined()
      const values = v!.scale.stops.map((s) => s.value)
      expect(values).toEqual([...values].sort((a, b) => a - b))
    }
  })
  it('über dem Höhenwind stehen die 300-hPa-Linien statt der 500er', () => {
    expect(contoursFor('wind300').map((c) => c.id)).toEqual(['msl', 'gh300'])
    expect(contoursFor('t850').map((c) => c.id)).toEqual(['msl', 'gh500'])
  })
  it('die Partikelquellen stehen nicht in der Auswahl', () => {
    expect(GLOBE_VARIABLES.some((v) => v.id === 'uv10' || v.id === 'uv300')).toBe(false)
  })
  it('über dem Höhenwind laufen die Partikel mit dem 300-hPa-Wind, sonst mit dem Bodenwind', () => {
    const vm = { lo: 0, step: 1, unit: 'm/s', steps: [0] }
    const meta = { variables: { uv10: vm, uv300: vm } } as unknown as GlobeMeta
    expect(particleSource('wind300', meta)).toEqual({ var: 'uv300', refSpeed: 40 })
    expect(particleSource('t2m', meta).var).toBe('uv10')
    // ein Lauf ohne Höhenwind fällt auf den Bodenwind zurück
    const old = { variables: { uv10: vm } } as unknown as GlobeMeta
    expect(particleSource('wind300', old).var).toBe('uv10')
  })
})

describe('Druckflächen', () => {
  it('jede Standardfläche hat Temperatur und Wind in der Auswahl, die Komponenten nicht', () => {
    for (const p of PRESSURE_LEVELS) {
      expect(GLOBE_VARIABLES.some((v) => v.id === `t${p}`), `t${p}`).toBe(true)
      expect(GLOBE_VARIABLES.some((v) => v.id === `wind${p}`), `wind${p}`).toBe(true)
      expect(GLOBE_VARIABLES.some((v) => v.id === `uv${p}`)).toBe(false)
      expect(BARB_VARS.has(`wind${p}` as GlobeVarId)).toBe(true)
    }
    expect(GLOBE_VARIABLES.some((v) => v.id === 'thetae850')).toBe(true)
  })
  it('levelOf erkennt nur Level-Größen', () => {
    expect(levelOf('t925')).toBe(925)
    expect(levelOf('wind250')).toBe(250)
    expect(levelOf('uv1000')).toBe(1000)
    expect(levelOf('t2m')).toBeNull()
    expect(levelOf('tcc')).toBeNull()
    expect(levelOf('wind10')).toBeNull()
    expect(levelOf('t600')).toBeNull() // keine Standardfläche
  })
  it('die Partikel laufen mit dem Wind der gewählten Fläche, in der Höhe schneller bezogen', () => {
    const vm = { lo: 0, step: 1, unit: 'm/s', steps: [0] }
    const meta = { variables: { uv10: vm, uv925: vm, uv500: vm, uv250: vm } } as unknown as GlobeMeta
    expect(particleSource('wind925', meta)).toEqual({ var: 'uv925', refSpeed: 12 })
    expect(particleSource('wind500', meta)).toEqual({ var: 'uv500', refSpeed: 30 })
    expect(particleSource('wind250', meta)).toEqual({ var: 'uv250', refSpeed: 40 })
    // ein Modell ohne die Fläche fällt auf den Bodenwind zurück, nicht auf eine andere Fläche
    expect(particleSource('wind950', meta).var).toBe('uv10')
  })
  it('obere Flächen haben eine eigene Skala, die ihre Temperaturen nicht klemmt', () => {
    const t200 = getGlobeVariable('t200').scale
    const t850 = getGlobeVariable('t850').scale
    // −65 und −75 °C liegen in verschiedenen Farben (mit der Bodenskala beide im untersten Band)
    expect(colorForValue(t200, -65)).not.toEqual(colorForValue(t200, -75))
    expect(colorForValue(t850, -65)).toEqual(colorForValue(t850, -75))
  })
  it('über 250/200 hPa stehen die 300-hPa-Linien, über 500 hPa die 500er', () => {
    expect(contoursFor('wind250').map((c) => c.id)).toEqual(['msl', 'gh300'])
    expect(contoursFor('wind200').map((c) => c.id)).toEqual(['msl', 'gh300'])
    expect(contoursFor('wind500').map((c) => c.id)).toEqual(['msl', 'gh500'])
    expect(contoursFor('wind300', true).map((c) => c.id)).toEqual(['msl', 'wind300'])
  })
})

describe('Wassertemperatur-Skala', () => {
  it('stuft im warmen Bereich fein: ab 26 °C in 0,5 K, darunter gröber', () => {
    const v = GLOBE_VARIABLES.find((x) => x.id === 'sst')!.scale.stops.map((s) => s.value)
    const step = (t: number) => v[v.indexOf(t) + 1] - t
    expect(step(26)).toBeCloseTo(0.5)
    expect(step(31)).toBeCloseTo(0.5)
    expect(step(20)).toBe(1)
    expect(step(4)).toBe(2)
    expect(v[0]).toBe(-2)
    expect(v[v.length - 1]).toBe(32)
    // zwischen 26 und 32 °C liegen mindestens zehn unterscheidbare Stufen
    expect(v.filter((x) => x >= 26 && x <= 32).length).toBeGreaterThanOrEqual(10)
  })
})

describe('Werteanzeige', () => {
  it('rundet auf ganze Zahlen, ohne „−0"', () => {
    expect(formatReadout(12.34, 0)).toBe('12')
    expect(formatReadout(-0.3, 0)).toBe('0')
    expect(formatReadout(-0.6, 0)).toBe('-1')
    expect(formatReadout(0.34, 1)).toBe('0,3')
  })

  it('zeigt Nachkommastellen nur bei Niederschlag und Wellenhöhe', () => {
    const mit = GLOBE_VARIABLES.filter((v) => v.decimals > 0).map((v) => v.id)
    expect(mit.sort()).toEqual(['precip', 'precip12', 'precip24', 'precip6', 'swh'])
  })
})

describe('Farbtabellen Regensumme und Höhenwind', () => {
  it('Regensumme: je Stufe eine Farbe, bis 15 mm sieben getrennte Stufen', () => {
    const s = getGlobeVariable('precipsum').scale.stops
    expect(new Set(s.map((x) => x.color)).size).toBe(s.length)
    expect(s.filter((x) => x.value <= 15).map((x) => x.value)).toEqual([1, 2, 3, 5, 7, 10, 15])
  })

  it('Höhenwind wird ab 50 km/h eingefärbt, darunter durchsichtig', () => {
    const scale = getGlobeVariable('wind300').scale
    expect(scale.stops[0].value).toBe(50)
    expect(scale.belowMin).toBe('transparent')
  })
})

describe('Niederschlag mit Intervall', () => {
  const precip = { id: 'precip' as const, label: 'Niederschlag' }
  it('nennt das Intervall im Namen, andere Größen bleiben', () => {
    expect(variableLabel(precip, 3)).toBe('Niederschlag 3 h')
    expect(variableLabel(precip, 1)).toBe('Niederschlag 1 h')
    expect(variableLabel(precip, undefined)).toBe('Niederschlag')
    expect(variableLabel({ id: 'gust', label: 'Böen 10 m' }, 3)).toBe('Böen 10 m')
  })
  it('zeigt am Zeiger die Menge im Intervall', () => {
    const f = (v: number) => v.toFixed(1)
    expect(precipReadout(2.4, 3, f)).toBe('2.4 mm in 3 h')
    expect(precipReadout(1.5, 1, f)).toBe('1.5 mm in 1 h')
    expect(precipReadout(1.5, undefined, f)).toBe('1.5 mm/h')
  })
  it('nennt das Intervall in der Einheit', () => {
    expect(precipUnit(3)).toBe('mm/3 h')
    expect(precipUnit(undefined)).toBe('mm/h')
  })
  it('macht aus der gespeicherten Rate die Menge im Intervall, je Schritt', () => {
    const vm = { lo: 0, step: 0.05, unit: 'mm/h', steps: [3, 144, 150], intervals: [3, 3, 6] }
    expect(displayCodeStep('precip', vm, 3)).toBeCloseTo(0.15)
    expect(displayCodeStep('precip', vm, 150)).toBeCloseTo(0.3)
    // Keine Angabe zum Schritt: es bleibt die Rate
    expect(displayCodeStep('precip', vm, 7)).toBe(0.05)
    // Andere Größen nie, auch wenn sie ein Intervall führen (Böen)
    expect(displayCodeStep('gust', { ...vm, unit: 'km/h' }, 150)).toBe(0.05)
  })
  it('färbt den Niederschlag je Intervall: dieselbe Menge ist in 1 h stärker als in 3 h', () => {
    const precip = getGlobeVariable('precip')
    const at = (interval: number | undefined, mm: number) => colorForValue(displayScale(precip, interval), mm)
    expect(at(1, 15)).not.toBe(at(3, 15))
    // Gleiche Farbe, wo die Intensität vergleichbar ist; Rot liegt auf der DWD-Warnstufe
    expect(at(1, 15)).toBe(at(3, 20))
    expect(at(1, 15)).toBe(at(6, 30))
    // Ohne Intervall ist der Wert eine Rate, und leichter Niederschlag bleibt überall gleich
    expect(displayScale(precip, undefined)).toBe(displayScale(precip, 1))
    expect(at(1, 0.1)).toBe(at(6, 0.1))
    for (const h of [1, 3, 6]) {
      const v = displayScale(precip, h).stops.map((s) => s.value)
      expect(v.every((x, i) => i === 0 || x > v[i - 1]), `${h} h`).toBe(true)
    }
    // Andere Größen bleiben bei ihrer Skala, auch mit Intervall (Böen)
    const gust = getGlobeVariable('gust')
    expect(displayScale(gust, 1)).toBe(vivid(gust.scale))
  })

  it('sättigt die Skalen der Modellkarten (MAP_VIVID), Werte und Stufenzahl bleiben', () => {
    const gust = getGlobeVariable('gust')
    const v = vivid(gust.scale)
    expect(vivid(gust.scale)).toBe(v) // zwischengespeichert: LUT-Cache keyt auf die Identität
    expect(v.stops.map((s) => s.value)).toEqual(gust.scale.stops.map((s) => s.value))
    expect(v.stops.map((s) => s.color)).not.toEqual(gust.scale.stops.map((s) => s.color))
    // Grau bleibt grau (Bewölkung)
    expect(vivid({ kind: 'stepped', stops: [{ value: 0, color: '#808080' }] }).stops[0].color).toBe('#808080')
  })
})

describe('Windskalen bei Windstille', () => {
  it('behalten das erste Grün statt durchsichtiger Flecken', () => {
    for (const id of ['wind10', 'gust'] as const) {
      const scale = getGlobeVariable(id).scale
      expect(colorForValue(scale, 0)).toBe(scale.stops[0].color)
    }
  })

  it('der Höhenwind bleibt unter seiner ersten Stufe durchsichtig, damit der Strahlstrom hervortritt', () => {
    expect(colorForValue(getGlobeVariable('wind300').scale, 20)).toBeNull()
  })
})

describe('θe 850 in °C', () => {
  it('verschiebt nur den Basiswert, K bleibt sonst unberührt', async () => {
    const { metaToDisplayUnits } = await import('./globe')
    const meta = {
      variables: {
        thetae850: { lo: 200, step: 0.5, unit: 'K', steps: [0] },
        thetae: { lo: 200, step: 0.5, unit: 'K', steps: [0] },
      },
    } as unknown as Parameters<typeof metaToDisplayUnits>[0]
    const out = metaToDisplayUnits(meta)
    expect(out.variables.thetae850).toMatchObject({ lo: 200 - 273.15, step: 0.5, unit: '°C' })
    expect(out.variables.thetae).toMatchObject({ lo: 200, unit: 'K' })
    // zweimal anwenden ändert nichts mehr
    expect(metaToDisplayUnits(out).variables.thetae850?.lo).toBeCloseTo(200 - 273.15)
  })
})

describe('Niederschlag über 6/12/24 h aus den Intervallen', () => {
  // IFS: alle 3 h mit 3-h-Intervallen, ab +144 alle 6 h mit 6-h-Intervallen
  const ifs = {
    lo: 0,
    step: 0.1,
    unit: 'mm/h',
    steps: [3, 6, 9, 12, 15, 18, 21, 24, 138, 141, 144, 150, 156],
    intervals: [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 6, 6],
  }
  it('setzt die Summe lückenlos aus den Intervallen zusammen', () => {
    expect(precipAccumParts(ifs, 12, 6)).toEqual([12, 9])
    expect(precipAccumParts(ifs, 24, 24)).toEqual([24, 21, 18, 15, 12, 9, 6, 3])
    expect(precipAccumParts(ifs, 150, 12)).toEqual([150, 144, 141])
  })
  it('gibt keine Summe vor Laufbeginn + Zeitraum und über Lücken', () => {
    expect(precipAccumParts(ifs, 3, 6)).toBeNull()
    expect(precipAccumParts(ifs, 21, 24)).toBeNull()
    expect(precipAccumParts(ifs, 138, 6)).toBeNull() // 132 fehlt
  })
  it('ein Intervall, das über den Zeitraum hinausreicht, passt nicht', () => {
    expect(precipAccumParts(ifs, 150, 3)).toBeNull()
  })
  it('deckelt die Zahl der Teile (24 Stundenfelder sind zu viele)', () => {
    const icon = { lo: 0, step: 0.1, unit: 'mm/h', steps: Array.from({ length: 48 }, (_, i) => i + 1), intervals: Array(48).fill(1) }
    expect(precipAccumParts(icon, 12, 6)).toHaveLength(6)
    expect(precipAccumParts(icon, 30, 24)).toBeNull()
  })
  it('ergänzt die Summen in der Meta nur zu passenden Terminen', () => {
    const meta = metaToDisplayUnits({ model: 'ecmwf-ifs', runId: 'r', run: '2026-12-10T00:00:00Z', generated: '', grid: {} as never, variables: { precip: ifs } })
    expect(meta.variables.precip6?.steps).toEqual([6, 9, 12, 15, 18, 21, 24, 141, 144, 150, 156])
    expect(meta.variables.precip24?.steps).toEqual([24])
  })
})
