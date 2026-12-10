# Flugwetter

> Bereichsdatei (siehe Tabelle in `CLAUDE.md`).

- **Stufe 1 seit 2026-12-09: METAR, TAF und SIGMET WELTWEIT auf einer Kugel**
  (`components/AviationPanel.tsx`, Kugel `components/AviationGlobe.tsx`, Rechenkerne
  mit Tests in `config/aviation.ts`, Laden in `api/aviation.ts`, AppView `aviation`).
  Die Kugel ist bewusst minimal: MapLibre mit Kugelprojektion, `MODEL_MAP_STYLE` und
  das lokale Welt-Bündel (Land, Küsten, Grenzen) wie der Globus der Modellkarten,
  keine Kacheln, keine Schrift (bräuchte externe Glyphen) — Kennung und Rohtext
  zeigt der Tooltip. ~5.200 Stationen als Punkte in der Farbe ihrer
  Flugwetterkategorie, alle gültigen SIGMET als Flächen (über die Datumsgrenze
  laufende werden um 360° verschoben). Start über Mitteleuropa, Vorwahl LOWS.
  Rechts: ICAO-Suche (fliegt hin), gewählter Platz mit METAR und TAF roh, JE mit
  aufklappbarem **Klartext** („Entschlüsselt", Zustand bleibt beim Platzwechsel
  offen), Schnellwahl Österreich (Rand in Kategoriefarbe), SIGMET-Liste (Klick
  fliegt hin). Die erste Fassung zeigte nur den Alpenraum auf der Canvas-Karte der
  Klimabereiche — auf Wunsch am selben Tag auf die Welt umgestellt.

- **Zwei Wege zu den Daten**: die Punkte der Kugel aus der **Sammeldatei**
  `data/cache/metars.cache.csv.gz` (alle aktuellen METAR, gzip 270 KB, CSV ~1 MB,
  `parseMetarCsv`), weil die API eine weltweite bbox-Abfrage bei ~160 Meldungen
  KAPPT (gemessen). Der gewählte Platz kommt aus der API je Station
  (`metar?ids=`, `taf?ids=`): dort sind METAR UND TAF schon zerlegt, der TAF samt
  Änderungsgruppen (`fcsts`: FM/BECMG/TEMPO/PROB, Wahrscheinlichkeit, Wind,
  Windscherung, Sicht, Wetter, Wolken, Vereisung/Turbulenz, Temperaturen) — daraus
  der Klartext (`tafGroupTitle`/`tafGroupItems`, Wettergruppen `describeWx`). Trend
  und RMK führt die zerlegte METAR nicht, sie kommen aus dem Rohtext (`metarTail`).
  **Die Einzelabfrage lieferte einmal einen drei Stunden alten Stand** (LOWS 18:20Z,
  Sammeldatei und gleich danach die API selbst: 20:50Z) — ist die Sammeldatei
  neuer, wird einmal nachgeladen und die neuere Meldung dazu angezeigt.

- **Nur über den Link veröffentlicht** (auf Wunsch): `AVIATION_NAV_ENABLED`
  (`config/features.ts`) nimmt den Knopf in Navigation und Startseite aus dem
  Web-Build (`VITE_ENABLE_AVIATION_NAV=false` in `build:web`), lokal steht er unter
  „Beobachtung". Erreichbar ist der Bereich in BEIDEN über **`/flugwetter`**:
  `viewFromPath` in `state/appView.ts` liest den Pfad beim Start, der Worker liefert
  unter dem Pfad die App aus (`worker/index.ts`), `setView` führt die Adresszeile
  nach (im Flugwetter `/flugwetter`, sonst `/`, sonst spränge ein Neuladen nach
  einem Bereichswechsel zurück ins Flugwetter). Weil der Link ohne Sitzung auf der
  Anmeldung landet, führt der Login jetzt auf die aufgerufene Seite zurück
  (`safeNext` in `worker/auth.ts`, nur Pfade dieser Seite, sonst wäre das Formular
  eine offene Weiterleitung). Freischalten: die Variable aus `build:web` nehmen.

- **Quelle: NOAA Aviation Weather Center** (`aviationweather.gov`, gemeinfrei, ohne
  Schlüssel). Live geprüft 2026-12-09: Kategorie `fltCat` bzw. `flight_category`
  fehlt bei ~7–9 % (in der Sammeldatei als Text „null"), in der Einzelabfrage wird
  sie dann aus Untergrenze BKN/OVC/VV und Sicht nachgerechnet, auf der Kugel bleibt
  der Punkt grau. `visib` ist in Statute Miles, „6+" heißt 10 km oder mehr.
  Fehlt jede Wolkenmeldung, fehlt `clouds` GANZ (nicht leere Liste) — normalisiert
  in `useStationMetar`, sonst brach die Anzeige. `isigmet` liefert die internationalen
  SIGMET WELTWEIT (~140) mit Polygon, Gefahr, Untergrenze/Obergrenze in ft;
  gezeigt werden alle noch gültigen. **Offen: kommen alle
  europäischen SIGMET an?** Am 09.12. stand nur eine in Europa drin (LIMM TURB SEV)
  — über einige Tage mit Austro Control vergleichen, bevor man sich darauf verlässt.
  Die Wind/Temp-Tabellen des AWC sind abgeschaltet (NAM-Ende), AIRMET/G-AIRMET gibt
  es nur für die USA, PIREP über den Alpen kaum (2 in 12 h).

- **Proxy statt Direktabruf**: das AWC sendet KEINEN CORS-Header. Im Worker
  `worker/aviation.ts` (`/api/avwx/{metar,taf,isigmet}` und die Sammeldatei als
  `/api/avwx/metars-all`, Tests). Die Sammeldatei kommt als rohe gzip-Bytes
  (`application/octet-stream`, KEIN Content-Encoding): der Worker entpackt mit
  `DecompressionStream`, lokal reicht Vite die Bytes durch und der Browser entpackt
  (`getBulkCsv` unterscheidet am Content-Type). Sonst: feste Endpunkte und
  Parameterlisten, Parameter sortiert (ein Cache-Eintrag je Abfrage), 3 min Edge-Cache,
  Fehler werden nicht gecacht, 204 wird zur leeren Liste. **Keine R2-Schreibvorgänge**
  (die sind knapp). Lokal leitet der Vite-Dev-Server denselben Pfad weiter
  (`server.proxy` in `vite.config.ts`). Der Client fragt alle 5 min nach.

- **Nicht frei verfügbar** (für spätere Stufen geprüft): WAFS SIGWX-Karten und die
  WAFS-Gitter (Vereisung/Turbulenz/CB) nur mit WIFS-Zugang über eine Wetterbehörde;
  GAFOR/ALPFOR, GAMET und Low-Level-SWC nur bei Austro Control MET bzw. DWD pc_met.
  **Stufe 2 aus eigenen Modelldaten**: ICON-D2 auf DWD Open Data hat CEILING,
  HZEROCL, HBAS_SC/HTOP_DC, ECHOTOP, CLCL/M/H, TKE, WW, LPI und die Druckflächen
  (T, U, V, W, QC, QI, RELHUM) — Wolkenuntergrenze, Nullgradgrenze, Vereisung und
  Turbulenz je Flugfläche lassen sich daraus rechnen. Jedes neue Feld kostet aber
  R2-Schreibvorgänge je Lauf, vorher rechnen. (Umgesetzt ist bisher die globale Fassung
  aus IFS, siehe „Wetterkarten aus ECMWF".)

- **Infrarot-Satellitenbild weltweit** (seit 2026-12-09, `config/aviationSatellite.ts`,
  `render/aviationSatTiles.ts`, Tests): eigenes Kachelprotokoll `avsat://` setzt je
  Kachel FÜNF geostationäre Satelliten zusammen — GOES-West, GOES-East, Himawari über
  NASA GIBS (WMTS, Kanal 13, bis Stufe 6), MTG (0°) und Meteosat IODC (45,5° O) über
  EUMETView (WMS `mtg_fd:ir105_hrfi`, `msg_iodc:ir108`). Alle CORS offen, ohne
  Schlüssel, transparent außerhalb der Erdscheibe. **Je Bildspalte gewinnt der
  Satellit, dessen Länge am nächsten liegt** (Abstand hängt nur von der Länge ab,
  Reichweite 80°), fehlt dort sein Bild, springt der nächste ein. Einfach
  übereinandergelegt sah man stattdessen die verzerrten Scheibenränder.
  Termine: GIBS über DescribeDomains der letzten zwei Tage, die 2 jüngsten gemeldeten
  weglassen (sind oft noch nicht fertig), gemeldete Lücken überspringen; EUMETView
  über das `default` des layer-eigenen Capabilities. Alle 10 min neu. **Keine
  R2-Schreibvorgänge**, die Kacheln kommen direkt von NASA/EUMETSAT.
  **Einheitliche Farbe**: EUMETView liefert NUR Graustufen, GIBS die NASA-Farbtabelle
  (`Clean_Longwave_Infrared_Window_Band`). Europa stand grau neben einem bunten
  Atlantik. Die Graustufen werden deshalb in Temperatur und dann in die NASA-Farbe
  übersetzt. Die Skala nennt EUMETView nicht, GetFeatureInfo liefert nur den 8-bit-Rohwert
  (MTG `GRAY_INDEX`, kalt = klein, im Bild invertiert; IODC `RED_BAND` = angezeigtes
  Grau). Sie ist LINEAR: geeicht am 09.12.2026 20:40 UTC über dem Atlantik gegen
  GOES-East (48.563 Pixelpaare) zu **T = 0,386 · Rohwert − 73,6 °C**, gültig −73 … +25 °C
  (darüber/darunter abgeschnitten). Bestätigt durch EUMETViews eigenen Farbstil
  (`GetStyles`, `style_02`): er färbt ab Rohwert 112 ein = −30,4 °C nach der Geraden, die
  klassische Schwelle. Streuung gegen GOES einige K (Blickwinkel). IODC nur an sechs
  Punkten gegen MTG geprüft (warm gleich, kalt mit Zeitversatz abweichend) — an der Naht
  IODC/Himawari bleibt ein leichter Helligkeitsunterschied.
  **Pole und Nähte** (2026-12-09, gemeldet): über ~65° sieht jeder geostationäre Satellit
  nur noch streifend; auf der Kugel gab das am Pol harte Keile zwischen den Satelliten,
  Blockpixel und ein gezacktes schwarzes Loch. Jetzt von 62° bis 72° weich ausgeblendet
  (`satLatWeight`), darüber kein Bild und kein Wert; an jeder Naht zweier Satelliten wird
  über 6° Länge gemischt (`seamWeight`) statt hart umgeschaltet. Die Modellfelder sind am
  Pol in Ordnung (CAT absichtlich erst über 80° leer: dort taugt die Längenableitung nicht).

- **Wetterkarten aus ECMWF** (seit 2026-12-09, `config/aviationLayers.ts`): Auswahl im
  Ebenenkasten — Turbulenz CAT FL300–390, Vereisung FL050–180, Gewitter/CB,
  Nullgradgrenze und Wind auf FL100/180/300/340/390 (700/500/300/250/200 hPa). Die
  Felder rechnet der IFS-Ingest (Einzelheiten und R2-Kosten in `docs/modellkarten.md`,
  „Flugwetter-Größen"), eingefärbt mit DERSELBEN Kachel-Pipeline wie die Modellkarten
  (`registerGlobeProtocol(globeFieldSource)`, `globeTileUrl`). Die Ebene liegt über dem
  Satellitenbild und unter Küsten, SIGMET und Stationen. Zeitleiste über die Schritte
  der Größe, Vorgabe ist der Termin, der JETZT am nächsten liegt; beim Wechsel der Größe
  springt sie dorthin zurück. Alles Diagnosen aus einem Modell, kein Ersatz für WAFS
  (nicht frei) — der Tooltip sagt das.

- **Wert am Zeiger und Windfiedern** (2026-12-09, auf Wunsch): unten rechts der Wert der
  gewählten Wetterkarte am Mauszeiger, mit grober Einstufung (`wxClass`,
  `config/aviationLayers.ts`, Grenzen = Farbskala, NICHT geeicht): CAT < 6 keine, < 12
  leicht, < 20 mäßig, sonst schwer; Vereisung < 30/60/85 keine/leicht/mäßig/stark; CB < 100
  keine, < 500 einzelne CB möglich, < 1500 wahrscheinlich, sonst kräftige Gewitter.
  Nullgradgrenze in m und ft, Wind als Richtung/Knoten (Luftfahrt) plus km/h. Bei den
  Windkarten Windfiedern derselben Fläche (`WindBarbs` der Modellkarten, aus `uv{p}`).
  Die Felder dafür lädt der Hauptthread (`loadGlobeField`), die Kacheln weiter der Pool.
- **Wolkenobergrenze am Zeiger** (2026-12-10, auf Wunsch): bei eingeschaltetem
  Infrarotbild steht die Temperatur der Wolkenobergrenze als Schild direkt am Mauszeiger —
  dasselbe Schild wie im Satellitenbereich (`CloudTopTip`, Wert aus `worldIrReadout`,
  Einzelheiten in `docs/satellit.md`). Über einer Station oder SIGMET-Fläche weicht es
  deren Tooltip. Neben der Kugel gibt es jetzt weder diesen noch den Wetterkarten-Wert
  (`onGlobe`).

- **Pflichthinweis** in der Kopfzeile: keine amtliche Flugwetterberatung.
