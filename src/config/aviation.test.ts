import { describe, expect, it } from 'vitest'
import {
  airportOrder,
  ceilingFt,
  describeCloud,
  describeWx,
  flightCategory,
  formatLevel,
  formatPeriod,
  formatVisibility,
  formatWind,
  metarTail,
  normalizeIcao,
  parseMetarCsv,
  relativeHumidity,
  sigmetActive,
  tafGroupItems,
  tafGroupTitle,
  tafLines,
  type TafForecast,
} from './aviation'

describe('Flugwetterkategorie', () => {
  it('übernimmt die des AWC', () => {
    expect(flightCategory({ fltCat: 'IFR', clouds: [], visib: '6+' })).toBe('IFR')
  })

  it('rechnet sie aus Wolkenuntergrenze und Sicht nach, wenn sie fehlt', () => {
    const c = (cover: string, base: number) => ({ cover, base })
    expect(flightCategory({ clouds: [c('FEW', 900), c('SCT', 2400)], visib: '6+' })).toBe('VFR')
    expect(flightCategory({ clouds: [c('BKN', 3000)], visib: '6+' })).toBe('MVFR')
    expect(flightCategory({ clouds: [c('OVC', 800)], visib: 6 })).toBe('IFR')
    expect(flightCategory({ clouds: [c('VV', 200)], visib: 0.25 })).toBe('LIFR')
    expect(flightCategory({ clouds: [], visib: 2.49 })).toBe('IFR')
    expect(flightCategory({ clouds: [], visib: null })).toBeNull()
  })

  it('nimmt als Untergrenze nur BKN, OVC und vertikale Sicht', () => {
    expect(ceilingFt([{ cover: 'FEW', base: 500 }, { cover: 'SCT', base: 800 }, { cover: 'BKN', base: 1200 }, { cover: 'OVC', base: 900 }])).toBe(900)
    expect(ceilingFt([{ cover: 'SCT', base: 800 }])).toBeNull()
  })
})

describe('Sammeldatei', () => {
  // Kopf und Zeilen wie in metars.cache.csv (gekürzt auf die nötigen Spalten plus Füller)
  const head = 'raw_text,station_id,observation_time,latitude,longitude,temp_c,sky_cover,sky_cover,flight_category,elevation_m'
  const csv = [
    head,
    '"METAR LOWS 092050Z 27006KT 9999 -RA FEW009 BKN032 03/02 Q1016 NOSIG",LOWS,2026-12-09T20:50:00.000Z,47.79,13.0,3,FEW,BKN,VFR,427',
    '"METAR LOWS 092020Z 27005KT 9999 BKN030 03/02 Q1016",LOWS,2026-12-09T20:20:00.000Z,47.79,13.0,3,BKN,,MVFR,427',
    '"METAR KXYZ 092050Z AUTO 00000KT",KXYZ,2026-12-09T20:50:00.000Z,40.1,-100.2,,,,null,300',
    '"METAR XXXX 092050Z",XXXX,2026-12-09T20:50:00.000Z,,,,,,VFR,1',
    '',
  ].join('\n')

  it('liest Punkte, behält je Station die jüngste Meldung und verwirft Zeilen ohne Ort', () => {
    const pts = parseMetarCsv(csv)
    expect(pts.map((p) => p.id).sort()).toEqual(['KXYZ', 'LOWS'])
    const lows = pts.find((p) => p.id === 'LOWS')!
    expect(lows).toMatchObject({ lat: 47.79, lon: 13, cat: 'VFR', obsTime: Date.UTC(2026, 11, 9, 20, 50) / 1000 })
    expect(lows.raw).toContain('NOSIG')
    expect(pts.find((p) => p.id === 'KXYZ')!.cat).toBeNull() // „null" in der Datei
  })

  it('findet die Spalten über den Kopf, nicht über feste Positionen', () => {
    expect(parseMetarCsv('foo,bar\n1,2')).toEqual([])
  })
})

describe('Klartext', () => {
  it('rechnet die Sicht in km um, „6+" ist 10 km oder mehr', () => {
    expect(formatVisibility('6+')).toBe('≥ 10 km')
    expect(formatVisibility(5.59)).toBe('9 km')
    expect(formatVisibility(2.49)).toBe('4,0 km')
    expect(formatVisibility(null)).toBe('—')
  })

  it('schreibt Wind mit Richtung, umlaufend, Böen und auf Wunsch km/h', () => {
    expect(formatWind({ wdir: 90, wspd: 6 })).toBe('090° 6 kt')
    expect(formatWind({ wdir: 'VRB', wspd: 3 })).toBe('umlaufend 3 kt')
    expect(formatWind({ wdir: 290, wspd: 15, wgst: 25 }, true)).toBe('290° 15 kt (28 km/h), Böen 25 kt (46 km/h)')
    expect(formatWind({ wdir: 0, wspd: 0 })).toBe('Windstille')
  })

  it('übersetzt Wettergruppen', () => {
    expect(describeWx('-RA BR')).toBe('leichter Regen, feuchter Dunst')
    expect(describeWx('+TSRAGR')).toBe('starker Gewitter Regen und Hagel')
    expect(describeWx('-SHSN')).toBe('leichter Schauer: Schnee')
    expect(describeWx('FZFG')).toBe('gefrierender Nebel')
    expect(describeWx('VCSH')).toBe('Schauer: in der Umgebung')
    expect(describeWx('NSW')).toBe('kein signifikantes Wetter mehr')
    expect(describeWx('XYZQ')).toBe('XYZQ') // Unbekanntes bleibt stehen, statt falsch übersetzt
    expect(describeWx(null)).toBeNull()
  })

  it('beschreibt Wolkenschichten mit Menge, Höhe in ft und m und Typ', () => {
    expect(describeCloud({ cover: 'BKN', base: 3200 })).toBe('durchbrochen (5–7/8) in 3.200 ft (975 m)')
    expect(describeCloud({ cover: 'FEW', base: 2500, type: 'CB' })).toBe('wenige Wolken (1–2/8) in 2.500 ft (762 m), Cumulonimbus (Gewitterwolke)')
    expect(describeCloud({ cover: 'NSC', base: null })).toBe('keine signifikanten Wolken')
  })

  it('rechnet die relative Feuchte', () => {
    expect(relativeHumidity(3, 2)).toBe(93)
    expect(relativeHumidity(20, 20)).toBe(100)
  })

  it('trennt Trend und Bemerkungen vom METAR', () => {
    expect(metarTail('METAR LOWI 092050Z VRB01KT 5000 -RA BKN030 01/M00 Q1018 TEMPO 28007KT 4000 BR BKN012')).toEqual({
      trend: 'TEMPO 28007KT 4000 BR BKN012',
      remarks: null,
    })
    expect(metarTail('METAR KCPK 092115Z AUTO 00000KT 10SM SCT120 11/04 A3010 RMK AO2 T01100039')).toEqual({ trend: null, remarks: 'AO2 T01100039' })
    expect(metarTail('METAR LOWS 092050Z 27006KT 9999 FEW009 03/02 Q1016 NOSIG=').trend).toBe('NOSIG')
  })

  it('schreibt SIGMET-Grenzen wie im Original', () => {
    expect(formatLevel(0)).toBe('Boden')
    expect(formatLevel(15000)).toBe('FL150')
    expect(formatLevel(6000)).toBe('6000 ft')
  })

  it('schreibt Zeiträume kompakt', () => {
    const t = (d: number, h: number) => Date.UTC(2026, 11, d, h) / 1000
    expect(formatPeriod(t(9, 18), t(9, 21))).toBe('09.12. 18:00 UTC–21:00 UTC')
    expect(formatPeriod(t(9, 18), t(10, 0))).toBe('09.12. 18:00 UTC–24:00 UTC')
    expect(formatPeriod(t(9, 18), t(10, 18))).toBe('09.12. 18:00 UTC – 10.12. 18:00 UTC')
  })
})

describe('TAF', () => {
  it('bricht je Änderungsgruppe um und hält PROB40 TEMPO zusammen', () => {
    const raw =
      'TAF LOWS 091715Z 0918/1018 VRB05KT 8000 RA FEW010 BKN030\n  TEMPO 0918/1002 4000 -RA BKN014 BECMG 0920/0922 29010KT PROB40 TEMPO 0920/1002 29015G25KT FM101200 30008KT CAVOK'
    expect(tafLines(raw)).toEqual([
      'TAF LOWS 091715Z 0918/1018 VRB05KT 8000 RA FEW010 BKN030',
      'TEMPO 0918/1002 4000 -RA BKN014',
      'BECMG 0920/0922 29010KT',
      'PROB40 TEMPO 0920/1002 29015G25KT',
      'FM101200 30008KT CAVOK',
    ])
  })

  const group = (over: Partial<TafForecast>): TafForecast => ({
    timeFrom: Date.UTC(2026, 11, 9, 20) / 1000,
    timeTo: Date.UTC(2026, 11, 10, 2) / 1000,
    timeBec: null,
    fcstChange: null,
    probability: null,
    wdir: null,
    wspd: null,
    wgst: null,
    wshearHgt: null,
    wshearDir: null,
    wshearSpd: null,
    visib: null,
    vertVis: null,
    wxString: null,
    notDecoded: null,
    clouds: [],
    icgTurb: [],
    temp: [],
    ...over,
  })

  it('benennt die Gruppen', () => {
    expect(tafGroupTitle(group({}))).toBe('Grundvorhersage 09.12. 20:00 UTC – 10.12. 02:00 UTC')
    expect(tafGroupTitle(group({ fcstChange: 'TEMPO', probability: 40 }))).toContain('Zeitweise')
    expect(tafGroupTitle(group({ fcstChange: 'TEMPO', probability: 40 }))).toContain('40 % Wahrscheinlichkeit')
    expect(tafGroupTitle(group({ fcstChange: 'BECMG', timeBec: Date.UTC(2026, 11, 9, 22) / 1000 }))).toBe(
      'Allmählicher Übergang 09.12. 20:00 UTC–22:00 UTC',
    )
    expect(tafGroupTitle(group({ fcstChange: 'FM' }))).toBe('Ab 09.12. 20:00 UTC')
  })

  it('führt nur auf, was die Gruppe ändert', () => {
    const items = tafGroupItems(
      group({
        fcstChange: 'TEMPO',
        visib: 2.49,
        wxString: '-RA BR',
        clouds: [{ cover: 'BKN', base: 1200 }],
        icgTurb: [{ impactVar: 'ICE', intensity: 2, minAlt: 5000, maxAlt: 7000 }],
      }),
    )
    expect(items.map(([k]) => k)).toEqual(['Sicht', 'Wetter', 'Wolken', 'Vereisung'])
    expect(items[1][1]).toBe('leichter Regen, feuchter Dunst')
  })
})

describe('Sonstiges', () => {
  it('verwirft abgelaufene SIGMET', () => {
    const now = Date.UTC(2026, 11, 9, 12)
    expect(sigmetActive({ validTimeTo: now / 1000 + 60 }, now)).toBe(true)
    expect(sigmetActive({ validTimeTo: now / 1000 - 60 }, now)).toBe(false)
  })

  it('erkennt ICAO-Kennungen', () => {
    expect(normalizeIcao(' lows ')).toBe('LOWS')
    expect(normalizeIcao('LOW')).toBeNull()
    expect(normalizeIcao('Salzburg')).toBeNull()
  })

  it('sortiert österreichische Flugplätze nach vorn', () => {
    const ids = ['EDDM', 'LOWW', 'LIPZ', 'LOWS'].map((id) => ({ id }))
    expect(ids.sort(airportOrder).map((x) => x.id)).toEqual(['LOWS', 'LOWW', 'EDDM', 'LIPZ'])
  })
})
