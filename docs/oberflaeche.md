# Oberfläche und Navigation

> Ausgelagert aus `CLAUDE.md` (dort steht, was bereichsübergreifend gilt).

- **„Punktprognosen" ist in der veröffentlichten Version AUSGEBLENDET**
  (`POINT_FORECASTS_ENABLED` in `config/features.ts`, gesetzt über
  `VITE_ENABLE_POINT_FORECASTS=false` in `npm run build:web`): der Bereich hat
  sich neben klassischem Meteogramm, Ensemble, Vertikalprofil und Verifikation
  nicht als eigener Nutzen gezeigt — dieselben Punktabfragen, nur mit mehr
  Bedienung davor. **NICHT gelöscht, sondern abgeschaltet**, und das ist
  wichtig: Ensemble und Vertikalprofil teilen sich seine sechs
  `PanelConfig`s, die gespeicherten Presets und das Layout je Bereich hängen
  daran, und die KARTE ist nur von hier aus erreichbar. Ein Entfernen hätte
  all das mitgerissen. Anders als bei der Karte (`MAP_ENABLED`, dort ein
  ausgegrauter Eintrag mit Hinweis) fällt er VOLLSTÄNDIG aus der Navigation —
  ein deaktivierter Menüpunkt wirft die Frage auf, was da fehlt. Im Web-Build
  ist die Bedingung wegoptimiert, dort steht unbedingt
  `TABS.filter((t) => t.id !== 'workbench')` (im Bundle verifiziert); der
  volle Build behält den Eintrag. Dazu zwei Folgeänderungen: der
  **Startbereich ist jetzt `classic`** statt `workbench` — sonst startete die
  Seite in einem Bereich, den ihre Navigation nicht zeigt —, und `App.tsx`
  hat einen Rückfall, falls `workbench` trotzdem im Zustand steht.
  Wiedereinschalten ist das Entfernen einer Umgebungsvariable aus
  `build:web`.
- **STARTSEITE UND MENÜ NACH DER FRAGE** (seit 2026-11-02, auf Wunsch;
  `LandingPage.tsx`, Animation `render/heroWind.ts` mit Tests, Registry
  `config/navigation.ts` — EINE Liste für Navigation UND Kacheln). Start ist
  die Startseite (`AppView 'home'`), das Logo „meteojunkie" links in der
  Leiste führt dorthin. Gruppen: **Vorhersage** (Meteogramm, Modellkarten,
  Ensemble, Soundings, Föhn, MOS) · **Beobachtung** (Radar, Satellit,
  Klima, Luftqualität) · **Auswertung** (Verifikation). Dafür sind **Klima
  und MOS zwei Bereiche** (`at-klima`, `mos`, gemeinsames Gerüst
  `AtSection mode=…`) statt eines mit Umschalter. Oben auf der Startseite
  der 10-m-Wind des AKTUELLEN IFS-Laufs als Partikel über Europa — eigenes
  Canvas ohne MapLibre (die Seite soll sofort stehen), Mercator füllend,
  Bewegung über die Zeit, eingefärbt nach Tempo; ein Windfeld (~0,3 MB) über
  denselben Lader wie die Modellkarten. Ohne Lauf ein Ersatzfeld OHNE
  Laufangabe (es ist keine Vorhersage) — NUR beim Ladefehler, bis zum
  Laden stehen nur Küsten und Grenzen da, die Partikel blenden danach ein
  (als Platzhalter zeigte die Liveseite erst ein Sturmtief, das dann in die
  echte Lage umsprang), bei `prefers-reduced-motion` ruhende
  Stromlinien.
  **UNTERGRUND: DAS AKTUELLE GEOCOLOUR-BILD** (seit 2026-11-02, auf
  Wunsch; `render/heroBase.ts` mit Tests): unter der Strömung das neueste
  MTG-Geocolour aus dem R2-Vorrat, alle 10 min neu. **Der Termin kommt aus
  `sat/geocolour/latest.json`**, das der Satelliten-Cron schreibt (neuester
  Termin mit BEIDEN Stufen im Vorrat), erst die Vorschau, dann das scharfe
  Bild — gemessen ~0,5 s bei leerem Cache, drei Abrufe same-origin. Vorher
  kam der Termin aus dem Capabilities von EUMETView: das nannte oft einen
  Termin, den der Vorrat noch nicht hatte, und EUMETView renderte das
  scharfe Bild dann auf Anfrage (1 bis über 10 s, „lädt manchmal sehr
  langsam"). Nur ohne `latest.json` noch der alte Weg (`loadSatelliteImage`,
  jüngster Termin, sonst bis zu zwei ältere). Geocolour bringt Tag UND Nacht selbst mit — tags
  Echtfarben samt Schnee, wo es wolkenfrei ist, nachts Infrarotwolken über
  den Stadtlichtern — und liegt auf genau dieser Fläche (`SATELLITE_AREA` =
  `GROUND_BOUNDS`). Abgedunkelt um 0,4, sonst stehen die weißen Partikel auf
  weißen Wolken. Quellenzeile nennt EUMETSAT samt Termin.
  **RÜCKFALL nach 6 s ohne Satellitenbild**: Blue Marble (Tag) und Black
  Marble 2016 (Nacht, `src/mapdata/europe-night.jpg`, 449 KB,
  `build:ground`, deckungsgleich) mit der Dämmerungslinie je Bildpunkt nach
  dem Sonnenstand (−6° … +4°); Bilder nur, wenn die Ansicht sie braucht.
  Die Wartezeit, damit er beim normalen Laden nicht kurz aufblitzt.
  **Eine Vorstufe (verworfen) legte auf Blue Marble den aktuellen Schnee**:
  Blue Marble gibt es in GIBS nur in EINER Fassung (Jänner/Juli/November
  byte-gleich, Sommerstand), und MODIS-NDSI allein taugt nicht — Wolken sind
  dort durchsichtig, über sechs Tage Terra + Aqua stand Anfang November ganz
  Süd-Schweden weiß, wo IFS und ICON-EU 0 cm führten. Mit ICON-EU als Maske
  ging es (IFS 0,25° nicht: Alpen 2,4 % gegen 26,7 % Schnee), mit Geocolour
  vorn war es überflüssig. Im Dev-Build: `?base=fallback`, `?t=…`.
  **Auf der Startseite KEINE Navigationsleiste** (auf Wunsch):
  darunter stehen DREI SÄULEN (Vorhersage · Beobachtung · Auswertung), deren
  Bereiche bis 2026-12-16 beim Überfahren/Antippen NACH OBEN über das Windbild aufpoppten
  (halbtransparent, zweispaltig) — eine erste Fassung klappte nach unten auf
  und schob die Hälfte unter den Fensterrand; auf dem Handy (Säulen
  untereinander) klappen sie im Fluss nach unten. Seit 2026-12-11 (auf
  Wunsch) OHNE Beschreibungstexte: die Säule zeigt nur den Gruppennamen groß
  und darunter grau ihre Bereiche, die aufgepoppten Einträge nur den Namen
  (die `blurb`-Felder in `config/navigation.ts` bleiben stehen, falls die Texte zurück sollen).
  **Seit 2026-12-16 EINE SYMBOLREIHE statt Säulen** (auf Wunsch „intuitiver",
  dann „zu viele Elemente, zu unsymmetrisch"): alle Bereiche als GLEICH GROSSE
  Kacheln (Strich-Symbol aus `NavIcon.tsx` über dem Namen) in einer Reihe, ein
  Klick führt hinein. Die Gruppe trägt nur die Farbe und einen kleinen Namen
  über einer Linie; jede Gruppe ist so breit wie ihre Kachelzahl (`flexGrow`),
  damit alle Kacheln gleich breit sind. Live 12 Kacheln (6/5/1), bei 1280 und
  1920 px wird kein Name gekürzt (Schrift `clamp` an der Fensterbreite). Eine
  Zwischenfassung mit Kacheln IN den drei Säulen war zu unruhig (7/6/1 Einträge,
  ungleich hohe Kästen). Die Gruppenbeschreibung steht im Tooltip des
  Gruppennamens, die Läufe der Modellkarten im Tooltip ihrer Kachel. Handy:
  Gruppen untereinander, drei Kacheln je Reihe. **Das Impressum steht dort
  unten als Link** (§ 18 MStV: aus jeder Seite erreichbar). Der Eintrag
  „Modellkarten" nennt die aktuellen Läufe von IFS, ICON-D2 und Varda.
- **Eigene Bereiche statt Panel-Modi** (`state/appView.ts`, `AppNav`).
  **Die Reihe ist GRUPPIERT, und die Farbe trägt die Gruppe** — bei acht
  Bereichen ist eine gleichförmige Knopfreihe eine Liste, die man jedes Mal neu
  liest:
  **mint** Meteogramm (`classic`) · Modellkarten (`globe`) · Klima + MOS
  (`at-klima`) · Ensemble · Soundings (`profile`) · Föhn — Zahlenwerke aus
  Modell- und Messreihen;
  **ocker** Radar · Satellit — fertige Karten fremder Dienste, Zeitschleife
  statt Zeitraster, kein Open-Meteo-Budget;
  **rot** Verifikation — der einzige Bereich, der ZURÜCKschaut und die übrigen
  bewertet;
  **lila** Luftqualität (`air`) — ein anderes Thema (Schadstoffe statt
  Wettergrößen), mit Modell UND Messung, deshalb abgesetzt rechts neben der
  Verifikation (auf Wunsch; #b48cf0, Kontrast nachgerechnet 4,9/5,4/5,1:1).
  **Die Gruppen sind AUFKLAPPBAR** (seit 2026-10-19, auf Wunsch): je Gruppe
  ein Kategorieknopf — „Vorhersage + Klima" (Meteogramm, Modellkarten,
  Klima + MOS, Ensemble, Soundings, Föhn) und „Analyse" (Radar, Satellit);
  Verifikation und Luftqualität stehen EINZELN (eine Gruppe mit nur einem
  Bereich ist einfach ihr Knopf). Die Bereiche klappen in DERSELBEN Zeile
  auf, der Rest rutscht nach rechts — ANIMIERT über ein Gitter mit einer
  Spalte 0fr ↔ 1fr (`.appnav-items`; animiert auf die echte Inhaltsbreite,
  ohne zu messen; zugeklappt `inert`, damit Tab die unsichtbaren Knöpfe nicht
  erreicht; `prefers-reduced-motion` schaltet ab). **Aufgeklappt wird beim
  Überfahren UND per Klick/Tipp, ZUGEKLAPPT NUR per Klick auf den
  Kategorieknopf** (auf Wunsch — zwei Vorstufen klappten beim Verlassen zu:
  fuhr man Richtung „Analyse", fiel „Vorhersage + Klima" hinter einem
  zusammen und alles rutschte). Mehrere Gruppen dürfen gleichzeitig offen
  sein. Touch löst vor dem Klick ein `mouseenter` aus — ein Klick binnen
  `HOVER_CLICK_GRACE_MS` nach dem Öffnen zählt deshalb nicht als Zuklappen,
  geprüft IM State-Updater (im gerenderten Stand ist das Öffnen beim Tipp noch
  nicht angekommen; so war es zuerst falsch). Zugeklappt nennt der
  Kategorieknopf den offenen Bereich („Vorhersage + Klima | Meteogramm").
  14 px Abstand (`.appnav-group.is-group-start`). Sind beide Gruppen offen,
  bricht die Reihe auf schmalen Fenstern um.
  `NavGroup` setzt nur `--nav`, alles Weitere leitet sich daraus ab.
  **Die Farbe liegt auf JEDEM Tab, nicht nur auf dem aktiven** — sie ordnet die
  Reihe in Blöcke, und das tut sie nur, wenn man sie durchgehend sieht. Die
  Zustände unterscheiden sich deshalb über die INTENSITÄT: ruhig gefärbt →
  beim Überfahren deutlich kräftiger (Text ins Helle, volle Unterkante) →
  aktiv am kräftigsten plus Schein nach innen. Der aktive Tab trägt DREI
  Merkmale (Farbe, getönte Fläche, Unterkante), damit die Reihe auch ohne
  Farbunterscheidung benutzbar bleibt; die transparente Unterkante der übrigen
  hält die Reihe beim Wechseln ruhig. **Die Mischungen sind nachgerechnet,
  nicht geschätzt**: der Textkontrast liegt bei 4,6–5,5:1 (Ruhe) und
  5,0–5,4:1 (hover/aktiv). Zwei Werte fielen durch und wurden korrigiert — das
  Rot der Fehlermeldungen (#e0645a) kam ruhend nur auf 4,0:1 und ist hier
  deshalb heller (#e8776c), und der aktive Text musste weiter ins Weiß, weil
  die kräftigere Fläche ihn sonst auf 3,7:1 drückte. `color-mix` trägt überall
  einen Rückfall auf die volle Gruppenfarbe: fällt es aus, ist die Farbe
  lieber zu kräftig als weg.
  Punktprognosen (`workbench` — der frühere „Meteogramm"-Bereich, nur
  umbenannt) steht am ENDE der Registry: in der veröffentlichten Version fällt
  es ohnehin heraus (`POINT_FORECASTS_ENABLED`), im vollen Build ist es der
  Werkzeugkasten hinter den fertigen Bereichen. Die Tabs sind bewusst GRÖSSER
  als der Rest der Leiste (7/16 px, 14 px fett) — sie sind das meistbenutzte
  Bedienelement der Seite und waren kleiner als jeder Dropdown daneben; die
  Leiste darf dafür umbrechen. Ensemble und Profil waren früher Panel-MODI und sind jetzt
  eigene Bereiche — `PanelMode` kennt nur noch `'meteogram' | 'map'` (Panel
  zeigt Linienchart vs. Feld-Karte — ACHTUNG, andere Bedeutung als die
  AppView-Id `classic`; deshalb bewusst NICHT `'meteogram'` als AppView-Id
  benutzt, das wäre mit `PanelMode` verwechselbar gewesen). Die drei
  Panel-Bereiche teilen sich DIESELBEN sechs
  `PanelConfig`s: die Felder für Meteogramm (`models`/`variable`), Ensemble
  (`ensembleModel`/`ensembleVariable`) und Profil (`models`) sind ohnehin
  getrennt, ein Bereichswechsel verliert also nichts. Was gezeichnet wird,
  entscheidet `Panel.tsx` am Bereich, nicht mehr am Modus. Ältere Presets mit
  `mode: 'ensemble'|'profile'` werden NICHT verworfen: `restorePanel` lädt sie
  als Meteogramm und sagt es im `presetWarning`.

- **Automatisches Neuladen einer veralteten Seite** (seit 2026-12-10, auf Wunsch:
  Laptops bleiben mit meteojunkie offen stehen; `lib/staleReload.ts` mit Tests,
  `lib/resume.ts`). Veraltet ist die Seite bei (1) neuem ausgeliefertem Stand —
  `build.json` (vom Vite-Plugin `buildJsonPlugin` neben die App gelegt, alle
  10 min mit `no-store` abgefragt) nennt einen anderen Commit als den eingebauten;
  (2) neuem UTC-Tag — das Zeitraster ist beim Laden fixiert (SPEC §10); (3) Alter
  über 6 h, fängt alles, was eigene Abfrage-Takte nach einer Bereitschaft
  verpassen. **Neu geladen wird nur im ruhigen Moment**: Tab im Hintergrund oder
  10 min ohne Eingabe (Zeiger, Tasten, Rad) — wer daran arbeitet, wird nie
  unterbrochen. Höchstens einmal je 30 min (Schutz vor einer Schleife, falls ein
  gecachter alter Stand ankommt). Im Entwicklungsserver aus.
  **Einstellungen überstehen es**: unmittelbar vor dem Neuladen schreibt
  `saveResume()` alle angemeldeten Werte in den `sessionStorage` (nur dieser
  Tab), der Start liest sie EINMAL und löscht sie. Ein Neuladen von Hand fängt
  bewusst weiter frisch an. Gerettet werden: Bereich (`view`), aus dem
  Workbench-Store Ort, Domain, Panels, Layouts und Sync-Stand (NICHT die Zeit —
  der Cursor steht danach auf „jetzt"), auf der Modellkarte die Ansicht
  (Globus/4/6 Panels), im Globus Modell, Ausschnitt, Größe, Isolinien,
  Partikel, Fiedern, Topografie, in der Panel-Ansicht Panels, Kopplung,
  Region, Ausschnitt je Panel, „Zahlen" und das aktive Preset (gerettet wie ein
  Preset über `makePreset`/`parsePresets`, seit 2026-12-10 nachgerüstet — vorher
  sprang ein 4er-Bildschirm nach dem Neuladen auf den Globus zurück), im
  Satellitenbereich das Produkt. Andere Bereiche fangen nach dem Neuladen mit ihren Vorgaben an;
  nachrüsten mit `useState(() => takeResume(key, prüfer) ?? VORGABE)` plus
  `useResume(key, wert)` — der Prüfer verwirft Kennungen, die es im neuen Stand
  nicht mehr gibt. Geprüft im gebauten Stand mit vorgespulter Uhr: gleicher
  Stand → kein Neuladen; neuer Stand → Neuladen beim nächsten Takt, Modellkarte
  danach unverändert (IFS 9 km, T 500 hPa).

## Weihnachtsdeko (2026-12-10, auf Wunsch)

Vom 1. Dezember bis einschließlich 6. Januar (Ortszeit des Besuchers,
`lib/christmas.ts`) sitzt eine Zipfelmütze auf dem i-Punkt des „ie" im
Schriftzug (`BrandName.tsx`, Startseite UND Leiste): sie fällt beim Laden von
oben auf, der Zipfel kippt nach rechts über das „e" ab und baumelt weiter.
Über das Startbild fährt alle 34 s ein Nikolaus im Schlitten mit sechs
Rentieren (drei Paare) von links nach rechts hinaus (`ChristmasSleigh.tsx`),
dahinter ein Schweif funkelnder Schneeflocken: jede Flocke treibt relativ
zum Schlitten etwa mit Fahrgeschwindigkeit nach hinten und sinkt, steht
dadurch scheinbar in der Luft. Beides verschwindet von selbst; bei
`prefers-reduced-motion` Mütze ohne Bewegung und kein Schlitten. CSS in
`index.css` (`.brand-hat*`, `.xmas-*`).

**Der Bommel weht mit dem Wind der Startseite** (`hatWindPose` in
`lib/christmas.ts`, Tests daneben): `LandingPage` liest am „ie" den 10-m-Wind
des IFS-Felds ab, das darunter als Strömung läuft (`HeroWind.windAtClient`),
und setzt `--hat-lean`/`--hat-flutter`/`--hat-period` am `h1`. Unter 3 m/s
hängt der Zipfel in Ruhelage, bis 13 m/s dreht er anteilig in die Richtung,
in die der Wind WEHT — ab 13 m/s GENAU dorthin (starker Südwest → Bommel
nach Nordost; die Ruhelage 54° enthält die 10° Neigung der ganzen Mütze;
im Sturm streckt sich der sonst hakenförmig hängende Zipfel, gestreckt
liegt er bei 29° — sonst zeigte der Haken nicht in den Wind),
und schwingt symmetrisch um diese Achse, weiter und schneller (Sturm 1,1 s
je Schwingung, wie eine weich schlagende Fahne). Der Zipfel hat zwei
Glieder: das Ende mit dem Bommel (`.brand-hat-tip`) schwingt im selben Takt
eine Vierteldrehung verzögert und weiter aus — eine fließende Welle zur
Spitze. Ein erster Versuch mit schnellem, unregelmäßigem Flattern wurde als
unnatürliches Zucken verworfen (gemeldet): Stoff mit schwerem Bommel
schwingt weich, nie zappelig. Nur mit echtem Modellfeld — das Ersatzfeld
ist keine Vorhersage. Lokal fehlt `public/nwp/ecmwf-ifs`; geprüft per
Playwright-Umleitung auf den lokalen `ecmwf-hres`-Lauf (dessen `meta.json`
heißt intern `ecmwf-hres` und muss dafür umbenannt werden).

## Handy-Ansicht der übrigen Bereiche (2026-12-16)

Bestandsaufnahme aller Bereiche bei 390 × 844 px: **Ensemble (1.093 px) und Soundings (1.035 px)
waren breiter als der Bildschirm**, Satellit um 18 px. Ursache war die obere Leiste (`TopBar`):
Preset-Leiste (446 px), Layoutwahl und API-Zähler in einer Zeile, dazu der Zeitschieber mit
190 px fester Zeitbreite und der Maus-Hinweis im Ensemble. Behoben im letzten
`@media (max-width: 760px)`-Block von `index.css`:
- obere Leiste bricht um; Titel, API-Zähler und Layoutwahl sind auf dem Handy weg. Dafür zeigt
  das Handy IMMER EIN Panel (`useVisiblePanels`, `PanelGrid`) — ein vom Desktop mitgebrachtes
  4er-Raster wäre sonst ohne Ausweg.
- Zeitschieber: Knöpfe und Zeit oben, Regler darunter über die volle Breite.
- Soundings: Bereich scrollt, Skew-T mindestens 620 px hoch, Karte 190 px, Kennzahlentabelle
  beim Öffnen zu (vorher blieben dem Diagramm ~200 px).
- Kartenbereiche (TAWES, LAWIS, Klima): Titel als schmaler Streifen oben über die volle Breite
  ohne Unterzeile, Suche/Rangliste darunter, Rangliste und Stationsdetail volle Breite.
Desktop per Pixelvergleich bei Pixeldichte 1 gegen den vorigen Commit geprüft: identisch bis
auf Logo-Animation und Uhrzeit (weichen auch zwischen zwei Aufnahmen desselben Stands ab).
**Noch offen:** Ebenenauswahl der Modellkarten deckt die halbe Karte ab, Erklärkasten des
Satelliten groß, Radar-Legende hoch.
- **Navigation auf dem Handy: Menü hinter dem Logo** (`PhoneNav` in `AppNav.tsx`, auf Wunsch).
  Die seitlich wischbare Reihe zeigte immer nur zwei, drei Einträge, der Rest lag unsichtbar
  rechts. Jetzt: Logo + aktueller Bereich (in Gruppenfarbe) + ▾; ein Tipp klappt ein Menü über
  die volle Breite auf — Startseite, je Gruppe Symbolkacheln (drei je Reihe, `NavIcon` wie auf
  der Startseite), Impressum. Schließt bei Auswahl, Tipp daneben, Esc. Gerendert nur unter
  760 px (`useIsPhone`), der Desktop rendert die alte Leiste unverändert.
- **Startseite am Handy:** Schriftzug „meteojunkie" in EINER Zeile (`nowrap`, `clamp(28px, 11vw,
  46px)`) — das „ie" mit der Mütze brach vorher in die zweite Zeile.
- **Modellkarten am Handy nur als Globus** (auf Wunsch): `ModelMapsSection` zeigt unter 760 px
  immer `GlobePanel`, der Umschalter Globusansicht/4/6 Panels (`.globe-mode-seg`) ist aus. Die
  gespeicherte Wahl bleibt für den Desktop. Achtung: `.globe-seg` tragen auch die Ausschnitte
  (Globus/Europa/…) und die Nachrichtenreiter — nie die ganze Klasse ausblenden.
- **Quer gehaltenes Handy zählt als Handy** (`PHONE_QUERY` in `lib/useIsPhone.ts`, dieselbe
  Bedingung an JEDEM Handy-Block im CSS: `(max-width: 760px), (max-height: 500px) and (pointer:
  coarse)`). 844 × 390 lag über der Breitengrenze und bekam die Desktop-Ansicht. Die
  Touch-Bedingung hält den Desktop heraus (Pixelvergleich: unverändert).
- **Meteogramm: Drehen-Knopf** rechts neben der Zeitraumwahl (auf Wunsch). Android/Chrome:
  Vollbild + `screen.orientation.lock('landscape')`; Safari auf dem iPhone kann das nicht — dann
  ein Hinweis, das Handy selbst zu drehen. QUER gibt es 3/7/16 Tage (Vorgabe 7), hochkant
  weiter 2/3/7; beide Wahlen getrennt gemerkt. Der Bereich scrollt samt Leisten.
- **Globus: Ebenenliste einklappbar** (Knopf „Ebenen", am Handy zu Beginn zu), Wetternews
  klappt mit.
- **Satellit am Handy: Erklärtexte nur auf Tipp** (auf Wunsch — sie deckten fast das ganze Bild
  ab). Die Legende zeigt nur die Kennung mit ⓘ („MTG ⓘ"), ein Tipp blendet die Texte ein
  (`.is-notes-open`). Dafür ist die Legende am Handy antippbar (`pointer-events: auto`).
- **Soundings am Handy, zweiter Durchgang** (auf Wunsch): Info/Kennzahlen, Moduswahl (ohne
  Untertitel), Zeitzeile, Legende und θe/Hodograf stehen ÜBER dem Diagramm statt als Kästen
  darin (`position: static` im Handy-Block, `.skewt` als Spalte); das Skew-T ist mindestens
  470 px hoch und frei. θe-Spalte am Handy zu Beginn aus (ein Viertel der Breite), Kennzahlen
  aufgeklappt über die volle Breite mit deckendem Hintergrund. Die Preset-Leiste ist am Handy
  in allen Panel-Bereichen aus.
- **Quellenzeilen am Handy eingeklappt** (auf Wunsch, `lib/attributionFold.ts` + Handy-CSS):
  je Quelle EINE Zeile mit ▾, ein Tipp klappt alle Zeilen des Blocks auf. Bewusst nicht ganz
  hinter „Datenquellen" versteckt: Namensnennung ist Lizenzbedingung (CC BY 4.0, GeoNutzV), der
  Anbieter steht so immer sichtbar da. Ein Listener am Dokument für alle Bereiche, gemeinsam
  ist nur die Klasse `.attribution`.
- **Radarlegende am Handy eingeklappt** (auf Wunsch): sichtbar bleibt die Farbskala mit
  „dBZ · Blitze ▾" (`.radar-legend-more`, am Desktop `display: none`); ein Tipp blendet die
  Blitz-Zeilen und „keine Radardaten" ein (`.is-notes-open`, wie beim Satellit).
- **Standort-Knopf am Handy** (⌖ neben der Ortssuche, `LocationPicker`, auf Wunsch): setzt
  `lockedLocation` auf den Gerätestandort, auf 0,01° (~1 km) gerundet — feiner löst kein Modell
  auf, und die Koordinate geht als Punktabfrage an Open-Meteo. Name „Mein Standort", weil
  Open-Meteo kein Reverse-Geocoding hat. Nur am Handy gerendert; braucht HTTPS (live gegeben)
  und die Freigabe im Browser, sonst eine Meldung statt eines stillen Fehlers.
