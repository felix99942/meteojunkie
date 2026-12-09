#!/usr/bin/env python3
"""ECMWF IFS 0,25° (Open Data) → Wertebilder für die Modellkarten (Globus).

Warum nicht über Open-Meteo: ein Gitter kostet dort ~Punktzahl Calls, ein
globales 1°-Feld also ~65.000 — das Tagesbudget sind 10.000. ECMWF Open Data
(CC BY 4.0) hat kein solches Limit, liefert aber GRIB2 mit CCSDS-Kompression,
das man im Browser nicht dekodieren will. Deshalb läuft dieser Schritt im
Deploy (wie MOSMIX und die Radiosonden), und der Browser bekommt fertige
Wertebilder same-origin.

Gemessen 2026-10-05:
  * je Lauf und Schritt eine GRIB-Datei (~146 MB) plus `.index` (JSON-Zeilen
    mit `_offset`/`_length`) — geholt wird je Feld nur sein Byte-Bereich
    (0,5–0,9 MB). Ein Abruf ~0,4 s.
  * 00/12 UTC: 85 Schritte (3 h bis +144, 6 h bis +360). 06/18 UTC reichten
    damals nur bis +90 h (seit spätestens 12/2026 bis +144 h) und werden für
    den Globus NICHT genommen — eine Zeitachse, die je nach Tageszeit zwischen
    6 und 15 Tagen springt, wäre verwirrender als ein sechs Stunden älterer
    Lauf. Der 0,1°-Ausschnitt nimmt sie (s. `RES`).
  * Verzug ~7,5 h nach Init.
  * Raster 1440×721, Zeile 0 = 90° N, Spalte 0 = 180° W (gemeldet als 180),
    nach Osten.
  * Böen-Intervall wechselt (stepRange, gemessen): bis +90 h die LETZTE
    Stunde vor dem Termin (`2-3`), +93…+144 drei Stunden (`10fg3`), ab +150
    sechs. Es wird je Schritt aus dem GRIB übernommen und in meta.json
    abgelegt; bei +0 (stepRange „0") gibt es keine Böe.

Ausgabe, Kodierung und Pipeline: `nwp_common.py` → public/nwp/ecmwf-ifs/.

`--res 0p1` (seit 2026-10-28) holt dasselbe Modell mit 0,1° → ecmwf-hres/,
gemessen 2026-10-28:
  * Boden- und Druckflächen in GETRENNTEN Dateien (`…-fc-sfc`, `…-fc-pl`),
    Wellen unter `0p1/wave/…-wave-fc-sfc`, sonst dasselbe Index-Format.
  * 3600×1801, ~37 MB je Schritt für die 20 Felder, ein Feld 1,4 MB in
    0,6–3 s (die 8-s-Frist der 0,25°-Abrufe ist dafür zu knapp → 25 s).
  * Gespeichert werden nur EUROPA (Fläche von ICON-EU, 861×411 → ecmwf-hres)
    und SÜDOSTASIEN (Himawari-Fläche, 411×331 → ecmwf-hres-asia), beide nur
    bis +144 h (49 Schritte, ~1,8 GB Abruf je Lauf für beide zusammen):
    global wären es ~1,7 GB Bilder je Lauf, und jenseits von sechs Tagen
    trägt die feinere Auflösung nichts mehr — dort bleibt IFS 0,25° bis +360 h.

Aufruf (aus dem Repo-Wurzelverzeichnis):
  python3 scripts/ecmwf-ingest.py            neuesten vollständigen Lauf holen
  python3 scripts/ecmwf-ingest.py --latest   nur die Lauf-Kennung ausgeben (für den Actions-Cache)
  python3 scripts/ecmwf-ingest.py --run 2026100500   genau diesen Lauf holen

Abhängigkeiten: scripts/requirements-nwp.txt (eccodes bringt die Bibliothek
im pip-Paket mit, kein Systempaket nötig).
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from nwp_common import Missing, decode_grib, http_get, ingest, run_id, url_exists

# QUELLEN, in dieser Reihenfolge (seit 2026-12-08): zuerst der Google-Cloud-
# Spiegel von ECMWF Open Data, dann data.ecmwf.int. Ausgewertet 02.–08.12.2026:
# der Abruf direkt zur Freigabe (Dispatch 07:35 UTC) scheiterte an JEDEM Tag nach
# 10–25 min im Gedränge bei data.ecmwf.int, der zweite Versuch ~08:55 lief in
# 7–9 min durch — live war der 00-UTC-Lauf so erst ~09:10. Gemessen 08.12.:
#   * Google Cloud (`storage.googleapis.com/ecmwf-open-data`): Lauf um 07:36:27
#     (2,5 min nach ECMWF, der Deploy holt ab ~07:38), gleiche Pfade und
#     .index-Dateien, Range-Abrufe; 10 von 10 Feldern in ~0,65 s.
#   * AWS (`ecmwf-forecasts.s3.eu-central-1.amazonaws.com`): 33 s nach ECMWF,
#     aber 503 SlowDown bei 7 von 10 Abrufen (auch einzeln, nicht nur unter
#     unserer Last); im Ingest-Test 238 Neuversuche in 2 Schritten — NICHT nehmen.
#   * Azure (`ai4edataeuwest`): „Public access is not permitted" (409).
# Scheitert ein Feld am Spiegel (auch 404: Spiegel noch nicht nachgezogen),
# kommt es von data.ecmwf.int.
MIRRORS = [
    'https://storage.googleapis.com/ecmwf-open-data',
    'https://data.ecmwf.int/forecasts',
]
#: Versuche am Spiegel, bevor ein Feld zu ECMWF wechselt (Pausen 1+2+4+8 s)
MIRROR_TRIES = 5


def fetch(path: str, rng: tuple[int, int] | None = None, deadline: float = 8) -> bytes:
    """Datei (Pfad ab dem Datumsverzeichnis) vom ersten Spiegel, der sie liefert."""
    for i, base in enumerate(MIRRORS):
        last = i == len(MIRRORS) - 1
        try:
            return http_get(f'{base}/{path}', rng, deadline=deadline, **({} if last else {'tries': MIRROR_TRIES}))
        except Exception as e:
            if last:
                raise
            print(f'    {base.split("/")[2]} gibt {path.rsplit("/", 1)[-1]} nicht her ({type(e).__name__}), weiter bei der nächsten Quelle',
                  file=sys.stderr, flush=True)
    raise RuntimeError('unreachable')


class Res:
    """Auflösungsvariante: Verzeichnis, Dateinamen, Schritte, Ausschnitt."""

    def __init__(self, tag: str, model: str, label: str, steps: list[int],
                 split: bool, crops: dict[str, tuple[float, float, float, float]] | None, deadline: float,
                 cycle_h: int = 12, main_only: tuple[str, ...] = ()):
        self.tag, self.model, self.label, self.steps = tag, model, label, steps
        self.split, self.crops, self.deadline = split, crops, deadline
        #: Abstand der genommenen Läufe (12: 00/12 UTC, 6: auch 06/18 UTC)
        self.cycle_h = cycle_h
        #: Ausschnitte, die NUR aus 00/12-UTC-Läufen entstehen
        self.main_only = main_only

    def crops_for(self, run: datetime) -> dict[str, tuple[float, float, float, float]] | None:
        if not self.crops or run.hour % 12 == 0:
            return self.crops
        return {m: box for m, box in self.crops.items() if m not in self.main_only}


RES = {
    '0p25': Res('0p25', 'ecmwf-ifs', 'ECMWF IFS', list(range(0, 145, 3)) + list(range(150, 361, 6)),
                split=False, crops=None, deadline=8),
    # ZWEI Ausschnitte aus EINEM Abruf (das Feld kommt ohnehin global):
    # Europa = Fläche von ICON-EU (29,5–70,5° N / 23,5° W–62,5° O), damit
    # beide Europa-Modelle denselben Ausschnitt zeigen; Südostasien = Fläche
    # der Himawari-Bilder (84–125° O / 5° S–28° N, `HIMAWARI_AREA`) für die
    # Thailand-Ansicht. Der zweite kostet keinen Download, nur ~25 MB je Lauf.
    #
    # AUCH 06/18 UTC (seit 2026-12-08, auf Wunsch): die reichen inzwischen wie
    # 00/12 bis +144 h in 3-h-Schritten (gemessen am 06-UTC-Lauf vom 07.12.:
    # 49 Schritte, Freigabe 0,25° 12:27, 0,1° 14:27 UTC; dieselben Pfade und
    # Ströme `oper`/`wave`) — für den 0,1°-Ausschnitt, der ohnehin bei +144 h
    # endet, also gleichwertig. Der 9-km-Lauf ist damit höchstens ~12 h alt
    # statt ~18. Südostasien NUR aus 00/12 UTC (`main_only`): ~2.250
    # R2-Schreibvorgänge je Lauf, und R2 liegt über dem Freikontingent. Der
    # Globus (0,25°, bis +360 h) bleibt bei 00/12 — mit 06/18 spränge seine
    # Zeitachse mehrmals am Tag zwischen sechs und fünfzehn Tagen.
    '0p1': Res('0p1', 'ecmwf-hres', 'ECMWF IFS 0,1°', list(range(0, 145, 3)),
               split=True, deadline=25, crops={
                   'ecmwf-hres': (-23.5, 29.5, 62.5, 70.5),
                   'ecmwf-hres-asia': (84.0, -5.0, 125.0, 28.0),
               }, cycle_h=6, main_only=('ecmwf-hres-asia',)),
}
R = RES['0p25']  # in main() gesetzt

# GRIB-Felder (param, levelist) → einheitlicher Name aus nwp_common
FIELDS = {
    ('2t', None): 't2m',
    ('t', '850'): 't850',
    ('msl', None): 'msl',
    ('tp', None): 'tp',
    ('10u', None): 'u10',
    ('10v', None): 'v10',
    ('u', '300'): 'u300',
    ('v', '300'): 'v300',
    ('10fg', None): 'gust',
    ('gh', '500'): 'gh500',
    ('gh', '300'): 'gh300',
    ('gh', '1000'): 'gh1000',
    ('tcc', None): 'tcc',
    # Wolkenschichten tief/mittel/hoch — seit 2026-11-02 im Index (0,25° UND
    # 0,1°); am 2026-10-05 führte Open Data nur `tcc`. Wie `tcc` als ANTEIL
    # 0–1 gemessen (lcc Mittel 0,44, mcc 0,26, hcc 0,32), unter den Namen der
    # ICON-Schichten abgelegt — die Größe `clouds` entsteht daraus von selbst
    ('lcc', None): 'clcl',
    ('mcc', None): 'clcm',
    ('hcc', None): 'clch',
    ('skt', None): 'skt',
    # seit 2026-10-27, im Index geprüft (alle Schritte +0 … +360)
    ('mucape', None): 'cape',
    ('2d', None): 'td2m',
    ('r', '700'): 'rh700',
    ('tcwv', None): 'tcwv',
    ('sd', None): 'sd',
    # Schneefall seit Laufbeginn, Wasserwert in m (im Index geprüft 2026-11-02,
    # 0,25° und 0,1°)
    ('sf', None): 'sf',
    ('rsn', None): 'rsn',
    # θe 850 hPa (seit 2026-11-15, im Index geprüft 0,25° und 0,1°)
    ('r', '850'): 'rh850',
}
# Temperatur und Wind auf den Standardflächen (seit 2026-11-15). Open Data führt 14 Flächen
# 1000–10 hPa (im Index geprüft 2026-11-15, 0,25° und 0,1°), genommen werden auf Wunsch nur
# die Standardflächen; 950 hPa gibt es bei ECMWF nicht
PL_LEVELS = ('1000', '925', '850', '700', '500', '300', '250', '200')
for _lev in PL_LEVELS:
    for _par in ('t', 'u', 'v'):
        FIELDS.setdefault((_par, _lev), f'{_par}{_lev}')

# Zusätzlich NUR für IFS 0,25° (global): Eingänge der Flugwetter-Größen (`aviation_fields.py`)
# — Vereisung braucht die Feuchte auch auf 600 und 500 hPa, die Nullgradgrenze die Temperatur
# auf 600 hPa. Drei kleine Felder mehr je Schritt; die 0,1°-Ausschnitte bekommen sie nicht
# (R2-Schreibvorgänge, und die Größen werden nur auf der Flugwetter-Kugel gebraucht).
AVIATION_FIELDS = {
    ('t', '600'): 't600',
    ('r', '600'): 'rh600',
    ('r', '500'): 'rh500',
}

# Wellenmodell (WAM): eigener Strom `wave` im selben Verzeichnis, gleiches
# 0,25°-Gitter, gleiche Schritte (gemessen 2026-10-08, +0 bis +360 h); über
# Land kein Wert (36 % der Punkte). Je Feld ~0,8–1 MB Abruf.
WAVE_FIELDS = {
    ('swh', None): 'swh',
    ('pp1d', None): 'pp1d',
}

# Dieselbe Größe unter wechselndem Namen — gemessen 2026-10-05: die Böe heißt
# bis +90 und ab +150 `10fg`, von +93 bis +144 aber `10fg3`. Ohne die Zuordnung
# fehlten Böen-Schritte still.
PARAM_ALIASES = {'10fg3': '10fg', '10fg6': '10fg'}


def step_files(run: datetime, step: int, stream: str = 'oper') -> list[str]:
    """Dateien (ohne Endung, Pfad ohne Quelle) eines Schritts — bei 0,1° Boden und Druckflächen getrennt."""
    base = f"{run:%Y%m%d}/{run:%H}z/ifs/{R.tag}/{stream}/{run:%Y%m%d%H}0000-{step}h-{stream}-fc"
    if not R.split:
        return [base]
    return [base + '-sfc'] if stream == 'wave' else [base + '-sfc', base + '-pl']


def run_complete(run: datetime) -> bool:
    """Vollständig = der LETZTE Schritt ist da (die Dateien erscheinen der Reihe nach).
    Gefragt wird zuerst ECMWF selbst (dieselbe Regel wie der Deploy-Auslöser im Worker,
    der Spiegel hinkt 2–5 min nach), und wenn ECMWF unter Last nicht antwortet, der
    Spiegel — hat ER den Lauf, ist er bei ECMWF erst recht vollständig."""
    last = step_files(run, R.steps[-1])
    for base in reversed(MIRRORS):
        try:
            if all(url_exists(f'{base}/{f}.index') for f in last):
                return True
        except Exception as e:
            print(f'    {base.split("/")[2]} antwortet nicht ({type(e).__name__}), frage die nächste Quelle',
                  file=sys.stderr, flush=True)
    return False


def latest_run(now: datetime) -> datetime:
    base = now.replace(minute=0, second=0, microsecond=0)
    base = base.replace(hour=base.hour - base.hour % R.cycle_h)
    for i in range(72 // R.cycle_h):  # bis drei Tage zurück
        run = base - timedelta(hours=R.cycle_h * i)
        if run_complete(run):
            return run
    raise SystemExit('kein vollständiger ECMWF-Lauf in den letzten drei Tagen gefunden')


def fetch_step(run: datetime, step: int, pool: ThreadPoolExecutor) -> dict:
    """Alle Felder eines Schritts unter einheitlichen Namen, plus `_grid`."""
    import numpy as np

    futures = {}
    oper = {**FIELDS, **AVIATION_FIELDS} if R.tag == '0p25' else FIELDS
    for stream, fields in (('oper', oper), ('wave', WAVE_FIELDS)):
        for url in step_files(run, step, stream):
            try:
                index = [json.loads(line) for line in fetch(url + '.index').decode().splitlines() if line.strip()]
            except Missing:
                if stream == 'oper':
                    raise
                continue  # Wellen fehlen zu diesem Schritt — die übrigen Größen bleiben
            rows = {}
            for row in index:
                key = (PARAM_ALIASES.get(row['param'], row['param']), row.get('levelist'))
                if key in fields and key not in rows and fields[key] not in futures:
                    rows[key] = row
            for key, row in rows.items():
                futures[fields[key]] = pool.submit(
                    fetch, url + '.grib2', (row['_offset'], row['_length']), deadline=R.deadline)
    out: dict = {}
    for name, fut in futures.items():
        try:
            vals, grid, hours = decode_grib(fut.result())
        except Missing:
            continue
        out['_grid'] = grid
        if name == 'tp':
            out[name] = vals * 1000.0  # m → mm, doppelt genau (wird differenziert)
        elif name == 'sf':
            out[name] = (vals * 1000.0).astype(np.float32)  # m Wasserwert → mm
        elif name in ('tcc', 'clcl', 'clcm', 'clch'):
            # ECMWF Open Data führt die Bedeckung als ANTEIL 0–1, nicht in %
            # (gemessen 2026-10-08: min 0, max 1, Mittel 0,66). Ohne den Faktor
            # rundete die 5-%-Kodierung alles auf 0 — die IFS-Bewölkung stand
            # überall auf wolkenlos.
            out[name] = (vals * 100.0).astype(np.float32)
        else:
            out[name] = vals.astype(np.float32)
        if name == 'gust':
            out['gust_hours'] = hours
    if R.tag == '0p25':
        aviation(out)
    # Schneehöhe: Open Data führt nur das WASSERÄQUIVALENT `sd` (m) und die
    # Dichte `rsn` (kg/m³); Höhe = sd · 1000 / rsn. Ohne Schnee ist sd = 0,
    # die Dichte dort ein Vorgabewert — das Ergebnis bleibt 0.
    sd, rsn = out.pop('sd', None), out.pop('rsn', None)
    if sd is not None and rsn is not None:
        with np.errstate(divide='ignore', invalid='ignore'):
            out['hsnow'] = np.where((sd > 0) & (rsn > 0), sd * 1000.0 / rsn, 0.0).astype(np.float32)
    return out


def aviation(out: dict) -> None:
    """Flugwetter-Größen aus den Druckflächen (`aviation_fields.py`), in `out` ergänzt.
    Fehlt ein Eingang, fehlt nur die betroffene Größe."""
    from aviation_fields import ellrod, freezing_level, icing_index, level_heights

    grid = out.get('_grid')
    has = lambda *k: grid is not None and all(x in out for x in k)  # noqa: E731
    if has('u300', 'v300', 't300', 'u250', 'v250', 't250', 'u200', 'v200', 't200'):
        out['cat'] = ellrod([(p, out[f'u{p}'], out[f'v{p}'], out[f't{p}']) for p in (300, 250, 200)], grid)
    icing = [(out[f't{p}'], out[f'rh{p}']) for p in (850, 700, 600, 500) if has(f't{p}', f'rh{p}')]
    if len(icing) == 4:
        out['icing'] = icing_index(icing)
    plev = (1000, 925, 850, 700, 600, 500, 300)
    if has(*(f't{p}' for p in plev), 'gh1000', 'gh500', 'gh300'):
        temps = [(float(p), out[f't{p}']) for p in plev]
        z = level_heights(temps, {1000.0: out['gh1000'], 500.0: out['gh500'], 300.0: out['gh300']})
        out['hzerocl'] = freezing_level(temps, z)
    if 'cape' in out:
        # eigener Name: `cb` gibt es nur für IFS 0,25° (sonst rechnete jedes Modell mit CAPE
        # und Niederschlag die Größe mit, und jedes kostete R2-Schreibvorgänge)
        out['cape_avn'] = out['cape']
    for k in ('t600', 'rh600', 'rh500'):
        out.pop(k, None)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--latest', action='store_true', help='nur die Kennung des neuesten Laufs ausgeben')
    ap.add_argument('--run', help='Lauf YYYYMMDDHH statt des neuesten (der Deploy gibt die Kennung weiter, die er schon als Cache-Schlüssel benutzt)')
    ap.add_argument('--steps', type=int, help='nur die ersten N Schritte (Entwicklung)')
    ap.add_argument('--res', choices=sorted(RES), default='0p25', help='Auflösung: 0p25 global, 0p1 Europa')
    args = ap.parse_args()
    global R
    R = RES[args.res]

    if args.run:
        run = datetime.strptime(args.run, '%Y%m%d%H').replace(tzinfo=timezone.utc)
        if run.hour % R.cycle_h:
            raise SystemExit(f'{R.label}: Lauf {args.run} wird nicht genommen (nur alle {R.cycle_h} h)')
    else:
        run = latest_run(datetime.now(timezone.utc))
    if args.latest:
        print(run_id(run))
        return
    ingest(R.model, R.label, run, R.steps[: args.steps], lambda s, pool: fetch_step(run, s, pool), crops=R.crops_for(run))


if __name__ == '__main__':
    main()
