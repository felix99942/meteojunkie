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
  **LIZENZ** (Stand 2026-12-16): Tirol CC BY 4.0 (data.gv.at), Salzburg CC BY 4.0 LAUT AUSKUNFT an
  den Betreiber der Seite (kein Katalogeintrag gefunden). Für Steiermark, NÖ, OÖ, Vorarlberg und
  Kärnten keine Angabe gefunden — weder auf den Portalen noch auf data.gv.at. Die Quellenzeile nennt alle
  Betreiber; vor einer Ausweitung (ÖBB, Bayern, Südtirol, Slowenien, SLF) klären.
