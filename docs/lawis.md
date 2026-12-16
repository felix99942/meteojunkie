# LAWIS — Lawinenstationen

- **Bereich LAWIS** (seit 2026-12-16, auf Wunsch). Zuerst als zweite Ebene (Dreiecke) in TAWES
  gebaut, dann auf Wunsch eigener Menüpunkt „LAWIS" — der Name des früheren Lawinen-
  Informationssystems, auch wenn es so nicht mehr heißt. `LawisPanel`, `config/lawis.ts` (Daten)
  und `config/lawisParams.ts` (Größen, Skalen) mit Tests, Worker `worker/avalanche.ts` im TAWES-Cron, Datei `tawes/lawis.json`,
  lokal `npm run ingest:lawis`). Die automatischen Stationen der Lawinenwarndienste und
  Hydrografischen Dienste stehen DORT, WO DER SCHNEE LIEGT — TAWES misst die Schneehöhe fast nur
  in Tal- und Ortslagen. Gefunden über LINEA (gitlab.com/albina-euregio/linea, die
  Stationsgrafik von avalanche.report), das die Listen aller Warndienste im Alpenraum pflegt
  (~1.300 Stationen). **Jede Liste trägt schon die LETZTEN Messwerte mit Zeitstempel** (gemessen
  2026-12-16: 98 % jünger als 3 h) — eine Datei je Quelle reicht, Zeitreihen gäbe es nur je
  Station als SMET-Datei (nicht eingebaut). Deshalb **nur der aktuelle Stand**, ohne Zeitschieber; der Bereich lädt alle 5 Minuten nach.
  **Quellen (Österreich, auf Wunsch ohne ÖBB):** Tirol aus der OGD-Datei des Landes
  (`wiski.tirol.gv.at/lawine/produkte/ogd.geojson`, LWD + HD Tirol, **CC BY 4.0** auf data.gv.at
  „Wetterstationsdaten Tirol"), Salzburg/Steiermark/NÖ/OÖ/Vorarlberg aus `lawinen.at/smet/<land>/`,
  Kärnten aus `smet.hydrographie.info` (KEIN CORS — einer der Gründe für den Worker). Die
  lawinen.at-Listen für Tirol und Kärnten bestehen NUR aus GeoSphere-Stationen und fehlen.
  **GeoSphere fliegt überall raus** (= TAWES, sonst doppelt), ÖBB ebenso, auch Mischbetreiber
  wie „LWD Tirol/ÖBB". Ergebnis 2026-12-16: 444 Stationen (Tirol 220, Steiermark 73, Salzburg
  60, NÖ 29, Vorarlberg 28, OÖ 21, Kärnten 23), 252 mit Schneehöhe, ~97 KB.
  **EINHEITEN sind je Quelle verschieden**: lawinen.at und Kärnten liefern SMET (m, K, m/s, RH als
  Anteil), die Tiroler OGD-Datei Anzeigeeinheiten (cm, °C, km/h, %) — an denselben Stationen
  verglichen (HS 58,9 cm ↔ 0,589 m, Wind 8,5 km/h ↔ 2,36 m/s). SMET-Fehlwert −777 fällt über
  die Gültigkeitsbereiche heraus (Kärnten meldete 4 Stationen ganz mit −777).
  **Größen** (`LAWIS_PARAMS`): Schneehöhe, Neuschnee 24/48/72 h (Schneehöhendifferenz, negativ =
  Setzung, braun/grau/blau-violette Skala), Schneeoberflächentemperatur, Temperatur, Taupunkt
  (Magnus), Feuchte, Wind (mit Fiedern), Böe, Niederschlag 24/48/72 h. Farbskalen von TAWES bzw.
  den Modellkarten geliehen, damit gleiche Werte gleich aussehen. Klick auf eine Station: alle aktuellen Werte als Tabelle
  (`LawisStationCard`). Fällt eine Quelle aus, hält der Worker ihre Stationen aus dem letzten
  Stand (bis 3 h); antwortet keine, bleibt die Datei unberührt.
  **LIZENZ** (Stand 2026-12-16, alle Seiten selbst gelesen):
  - **Tirol: CC BY 4.0**, data.gv.at „Wetterstationsdaten Tirol".
  - **Kärnten: CC BY 4.0**, ausdrücklich für „produzierte Wetterstationsdaten"
    (`lawinenwarndienst.ktn.gv.at/info/opendata`), Namensnennung „Daten bereitgestellt vom
    Lawinenwarndienst Kärnten, Amt der Kärntner Landesregierung" — so steht es jetzt im Label.
    Das IMPRESSUM derselben Seite verlangt dagegen für jede Weiterverwendung eine schriftliche
    Genehmigung; die spezifische Open-Data-Aussage hat Vorrang, eine Bestätigung schadet nicht.
  - **Salzburg: CC BY 4.0 laut Auskunft** an den Betreiber, kein Katalogeintrag gefunden.
  - **Oberösterreich: unklar.** Die Nutzungsbedingungen des Landes geben Daten „kostenlos zur
    Weiterverwendung", ausgenommen ausdrücklich Daten „auf externen Internetseiten" — die
    Stationsdaten liegen auf lawinen.at/LAWIS. Open OÖ (CC BY 4.0) führt keinen Stationsdatensatz.
  - **Steiermark: eher NEIN ohne Anfrage.** Nutzungsbedingungen von lawine-steiermark.at
    (verwaltung.steiermark.at): urheberrechtlich geschützt, keine Speicherung in Datenbanken,
    keine kommerzielle Nutzung ohne Zustimmung.
  - **Niederösterreich, Vorarlberg: keine Angabe** (NÖ ohne Impressum-Seite, Vorarlberg leitet
    auf das eingestellte LAWIS um).
  - lawinen.at selbst: Impressum-Link zeigt auf „#". LINEA ist LGPL — gilt für den Code, nicht
    die Daten. Kontakt laut LINEA: lawine@salzburg.gv.at.
  Auf data.gv.at hat KEIN Land außer Tirol einen Datensatz mit Stationsdaten (die Treffer
  „Lawinenwarndienst NÖ" sind IFG-Vertragsunterlagen).
- **VERLAUFSDIAGRAMME, bisher nur TIROL** (seit 2026-12-16, auf Wunsch): Klick auf eine Station
  zeigt unter den aktuellen Werten Schneehöhe, Temperatur (Luft, Taupunkt, Schneeoberfläche),
  Wind mit Richtung, Feuchte und Niederschlag je Messintervall. Quelle ist die SMET-Datei JE
  STATION (`wiski.tirol.gv.at/lawine/grafiken/smet/{woche|winter}/<Kennung>.smet.gz`, gemessen:
  alle 219 Tiroler Stationen, LWD-Nummer wie HD-UUID, CORS `*`). Umschalter „7 Tage" (~17 KB)
  und „1 Jahr" (~0,9 MB, 52.000 Zeilen; der Name „winter" täuscht, es sind gleitende 365 Tage).
  **Der BROWSER lädt sie erst beim Klick**, nicht der Worker: eine Datei je angeklickter Station
  statt 440 je Cron-Lauf, und vom Anschluss des Besuchers aus. Der Server liefert ROHES gzip als
  `application/x-gzip` ohne `Content-Encoding` — `loadLawisSeries` entpackt selbst
  (`DecompressionStream`), erkennt aber auch schon entpackte Antworten an den Magic Bytes.
  Parser `config/smet.ts` (mit Tests) liest die Feldreihenfolge aus dem Kopf, rechnet SI in
  Anzeigeeinheiten und verwirft −777 und Unplausibles. Freigeschaltet je Quelle über
  `LawisSource.series`; für die lawinen.at-Länder erst nach geklärter Lizenz (dieselben Dateien
  lägen dort unter `lawinen.at/smet/<land>/`, ungeprüft). Daten ungeprüft: die Tiroler
  Schneehöhen zeigen im Sommer teils 10–20 cm (Bewuchs unter dem Pegel).
  **Vergrößern und Zoom** (auf Wunsch — im Jahresdiagramm sah man in der kleinen Karte fast
  nichts): ⛶ legt die Stationskarte über die ganze Karte und macht die Diagramme 170 px hoch;
  waagrechtes Ziehen zoomt ALLE Diagramme gemeinsam, Doppelklick oder „ganzer Zeitraum" setzt
  zurück. Dafür hat `ChartRow` die optionale Angabe `zoom` (Bereich gehört dem Aufrufer, damit der
  Stapel gemeinsam zoomt; ohne die Angabe bleibt Ziehen aus wie überall sonst).
  **Werte am Mauszeiger** wie im Meteogramm (`readoutTime`/`onHoverTime`, Zeitpunkt in der
  obersten Zeile). Der `readoutPlugin` rechnete den Index aus einem GLEICHMÄSSIGEN Raster; die
  SMET-Reihen haben Lücken, deshalb sucht er jetzt den nächsten Termin, wenn der gerechnete nicht
  passt (bei regelmäßigen Rastern unverändert).
  **Hinweis „noch nicht verfügbar"** (grau, klein, auf Wunsch): in der Kopfzeile die Länder, deren
  Liste gerade fehlt (live seit dem Start: lawinen.at weist den Cloudflare-Worker mit HTTP 403 ab,
  vom Laptop aus nicht — bewusst NICHT umgangen), in der Stationskarte der übrigen Länder
  „Verlauf: Daten noch nicht verfügbar".
- **SCHNEEHÖHE hat in LAWIS eigene Farbstufen über 1 m** (`LAWIS_SNOW_DEPTH`, 2026-12-16 auf
  Wunsch): unter 1 m wie TAWES (Lilatöne), ab 1 m orange, ab 1,5 m rot, ab 2 m dunkelviolett,
  ab 3 m helllila. Die TAWES-Skala unterschied oben nur noch helle Lilatöne — im Tal reicht das,
  an den Gebirgsstationen nicht. TAWES selbst bleibt unverändert.
