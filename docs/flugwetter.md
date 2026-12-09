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
  R2-Schreibvorgänge je Lauf, vorher rechnen.

- **Pflichthinweis** in der Kopfzeile: keine amtliche Flugwetterberatung.
