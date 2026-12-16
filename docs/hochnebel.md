# Hochnebel

> Bereichsdokumentation (siehe Tabelle in `CLAUDE.md`).

- **Hochnebelmonitor** (seit 2026-12-16, auf Wunsch; AppView `nebel`, Gruppe Beobachtung;
  `FogPanel.tsx`, Kern `config/fog.ts` mit Tests): je Becken die Nebelobergrenze und die
  Inversion aus den TAWES-Stationen (`tl`, `rf`, `so` aus dem rollenden Speicher, siehe
  `docs/tawes.md`), ein Blick ins Becken zum gewählten Termin, Verlauf der letzten 72 h (stündlich,
  Antippen wählt den Termin) und die tiefe Bewölkung laut ICON-D2 am Tieflandpunkt des Beckens
  für die nächsten 36 h. Alle 5 min neu. Kein Open-Meteo-Budget außer EINER Punktreihe je
  gewähltem Becken.
  **Je Becken, nicht österreichweit** (`FOG_REGIONS`): gemessen 16.12.2026, 12 UTC lag das
  Wiener Becken bis ~450 m im Nebel (5 K Inversion), Salzburger Becken und Innviertel waren
  sonnig. Jedes Becken enthält die Berge daneben — ohne freie Station darüber gibt es keine
  Obergrenze, nur „bis über …". Kästen dürfen sich überlappen.
  **Einstufung je Station** (`classify`): frei bei ≥ 30 min Sonne in der letzten Stunde oder
  ≤ 75 % Feuchte; Nebel bei ≥ 93 % Feuchte und ≤ 5 min Sonne; sonst unklar (zählt nicht). Nachts
  scheint keine Sonne, dann entscheidet die Feuchte allein.
  **Obergrenze** (`estimateTop`): die Höhe zwischen zwei Stationen mit den wenigsten
  Fehleinordnungen (Nebel oben, Sonne unten); Angabe als Spanne höchste Nebelstation –
  tiefste freie Station darüber, auf 50 m gerundet. Eine einzelne Nebelstation ist Talnebel,
  kein Hochnebel. **Ohne Inversion ist es kein Hochnebel** (`MIN_INVERSION_K` = 0,5 K, Median
  oben minus unten): gemessen Inntal 15.12., 15 UTC — unten grau, oben frei, aber 1,7 K KÄLTER,
  also tiefe Wolken einer Luftmasse (`kind: 'cloud'`).
  Gegen die echten Daten vom 15./16.12. geprüft: morgens Obergrenzen 450–1000 m mit 5–8 K
  Inversion in allen Becken, mittags nur noch Wiener Becken, OÖ-Zentralraum und Waldviertel.
  **Grenzen:** die Spanne ist so breit wie die Lücke zwischen den Stationshöhen (oft mehrere
  hundert Meter); Stationen am Beckenrand und Talnebel in Seitentälern stehen als „passt nicht
  ins Bild" in der Zusammenfassung. ICON-D2 sagt nur, OB tiefe Wolken bleiben, nicht wie hoch.
  **Darstellung als Blick ins Becken** (auf Wunsch — die erste Fassung mit der Temperatur auf
  der x-Achse war nicht intuitiv): die Stationen nach Höhe geordnet, die tiefste in der Mitte, die
  höheren abwechselnd links und rechts als Hänge, Boden als weiche Linie durch die Stationen,
  Nebel als Fläche bis zur Obergrenze, Temperaturen als Zahlen an den Stationen (ausgedünnt), in
  der Mitte „darüber … °C" / „im Nebel … °C" (Mediane). Bewusst SCHEMATISCH, kein echter
  Geländeschnitt: die Stationen liegen über das ganze Becken verstreut, abgelesen wird nur, wie
  weit der Nebel hinaufreicht und welche Gipfel herausragen.
  **Orientierung** (auf Wunsch — „was für Stationen das sind, ist unklar"): Namen an den drei
  höchsten Stationen im Becken; darunter eine kleine Karte des Beckens (Staats- und Landesgrenzen
  aus `austria.basemap.json`, Städte aus `config/cities.ts`, Stationen in denselben Farben) und
  die Stationsliste von oben nach unten mit gestrichelter Linie an der Obergrenze. Eine Station
  unter Zeiger oder Finger ist in Becken, Karte und Liste zugleich hervorgehoben, ihre Werte
  stehen in einer Zeile unter dem Becken.
