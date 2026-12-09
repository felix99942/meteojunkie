"""Gemeinsamer Kern der Modellkarten-Ingests (ECMWF IFS, DWD ICON-D2/EU).

Jede Quelle liefert je Zeitschritt nur ihre Felder unter EINHEITLICHEN Namen
(`fetch_step` in `ecmwf-ingest.py` / `icon-ingest.py`); alles Übrige — Größen
ableiten, als Wertebild kodieren, Lauf atomar ablegen, Metadaten schreiben —
steht hier einmal.

Einheitliche Feldnamen und Einheiten:
  t2m, t850    K
  msl          Pa
  tp           mm SEIT INIT aufsummiert (ECMWF liefert m, DWD kg/m² = mm)
  u10, v10     m/s
  u300, v300   m/s, Wind auf 300 hPa (Strahlstrom)
  gust         m/s, höchste Böe im Intervall `gust_hours` vor dem Termin
  gh500        geopotentielle Höhe in m (DWD liefert Geopotential m²/s²)
  gh1000       dasselbe auf 1000 hPa — nur für die Relative Topografie
  gh300        dasselbe auf 300 hPa — Isolinien über dem Höhenwind
  tcc          %
  clch, clcm, clcl   % Bedeckung hoch/mittel/tief (ICON; ECMWF seit 2026-11-02
                     aus `hcc`/`mcc`/`lcc` — am 2026-10-05 führte Open Data
                     nur `tcc`)
  swh          m, signifikante Wellenhöhe (nur ECMWF, Wellenmodell WAM; über
               Land kein Wert)
  pp1d         s, Peak-Periode
  skt          K, Hauttemperatur — über dem Meer die Wassertemperatur
  cape         J/kg — ECMWF `mucape` (most unstable), ICON `cape_ml` (mixed layer)
  td2m         K, Taupunkt 2 m
  rh700        %, relative Feuchte auf 700 hPa
  tcwv         mm (kg/m²), niederschlagbares Wasser der Säule
  hsnow        m, Schneehöhe (ECMWF: aus Wasseräquivalent `sd` und Dichte
               `rsn` gerechnet, ICON `h_snow` direkt)
  hzerocl      m über NN, Nullgradgrenze (ICON direkt, Varda aus den Druckflächen
               gerechnet — ECMWF Open Data führt sie nicht)
  t<p>, u<p>, v<p>   K bzw. m/s auf den Druckflächen p aus `LEVELS` (seit 2026-11-15
               alle Modelle, je nachdem welche Flächen sie führen)
  rh850        %, relative Feuchte auf 850 hPa — nur für θe 850 hPa

Ausgabe (`public/nwp/<modell>/`, gitignored):
  meta.json                       Lauf, Raster, je Größe lo/step/Schritte(/Intervalle)
  <lauf>/<größe>/<schritt>.webp   verlustfreies WebP, Wert als 16-Bit-Code in R (hoch) + G (tief)

Kodierung: code = round((wert − lo) / step) + 1, 0 = kein Wert. Der Lauf steht
im PFAD — jede Datei ist unveränderlich, ein neuer Lauf hat neue URLs.
Ausnahme `clouds` (`encoding: 'rgb3'`): drei Schichten in EINEM Bild, je
Kanal die Bedeckung in % (0–100) — R = mittel, G = hoch, B = tief, 255 = kein
Wert. So liegt die Farbmischung der Anzeige (hoch grün, mittel rot, tief
blau) schon in den Kanälen.
Ausnahme `uv10` (`encoding: 'uv8'`): die WINDKOMPONENTEN für die
Partikel-Animation, R = u (nach Osten), G = v (nach Norden), je 8 Bit:
wert = (code − 128) · 0,5 m/s, 0 = kein Wert, Bereich ±63,5 m/s (darüber
geklemmt — die Animation zeigt Richtung und Tempo, die Zahl steht im Feld
`wind10`). 8 statt 16 Bit, weil 0,5 m/s für eine Strömungsbewegung reichen
und das Bild so klein bleibt.
`uv300` ist dieselbe Kodierung für den Höhenwind, aber mit 1 m/s je Stufe
(±127 m/s): im Strahlstrom über dem Atlantik stehen 90–100 m/s, mit 0,5 m/s
wären die Kerne bei 63,5 geklemmt. Die Stufe steht als `step` in meta.json.
"""

from __future__ import annotations

import http.client
import io
import json
import shutil
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

OUT_ROOT = Path(__file__).resolve().parent.parent / 'public' / 'nwp'

# Je Größe Wertebereich und Auflösung der Kodierung — für ALLE Modelle gleich,
# damit die Farbskalen im Browser modellunabhängig bleiben. Die Auflösung liegt
# unter der Stufung der Skalen (2-K-Bänder, ≥ 4-hPa-Bänder …); gemessen T2m
# 0,25 K ≈ 210–300 KB, MSL 0,5 hPa ≈ 55–160 KB je Schritt.
VARIABLES = {
    't2m': {'lo': -90.0, 'step': 0.25, 'unit': '°C'},
    't850': {'lo': -70.0, 'step': 0.25, 'unit': '°C'},
    'msl': {'lo': 880.0, 'step': 0.5, 'unit': 'hPa'},
    # mittlere Rate im Intervall seit dem vorigen Schritt; bei +0 gibt es keins
    'precip': {'lo': 0.0, 'step': 0.05, 'unit': 'mm/h'},
    # 1 km/h: die Skalen stufen ab 5 km/h, mit 0,5 waren es die größten Bilder
    'wind10': {'lo': 0.0, 'step': 1.0, 'unit': 'km/h'},
    'gust': {'lo': 0.0, 'step': 1.0, 'unit': 'km/h'},
    # Höhenwind 300 hPa (Strahlstrom, real bis ~400 km/h)
    'wind300': {'lo': 0.0, 'step': 1.0, 'unit': 'km/h'},
    'gh500': {'lo': 400.0, 'step': 0.1, 'unit': 'gpdm'},
    # 300 hPa liegt bei ~840–980 gpdm — derselbe Boden reicht (Code bis 6.900 gpdm)
    'gh300': {'lo': 400.0, 'step': 0.1, 'unit': 'gpdm'},
    # Relative Topografie 500/1000 hPa = Schichtdicke, proportional zur
    # Mitteltemperatur der Schicht (1 gpdm ≈ 0,5 K); real ~470–600 gpdm
    'reltop': {'lo': 400.0, 'step': 0.1, 'unit': 'gpdm'},
    # Bewölkung in 5-%-Stufen: die Skalen stufen in 10 %, und in 1-%-Schritten
    # ist das Feld verrauscht — gemessen ICON-D2 Schichten 639 KB je Bild
    'tcc': {'lo': 0.0, 'step': 5.0, 'unit': '%'},
    'clouds': {'lo': 0.0, 'step': 5.0, 'unit': '%', 'encoding': 'rgb3'},
    'uv10': {'lo': -63.5, 'step': 0.5, 'unit': 'm/s', 'encoding': 'uv8'},
    'uv300': {'lo': -127.0, 'step': 1.0, 'unit': 'm/s', 'encoding': 'uv8'},
    # Temperatur und Wind auf den übrigen Druckflächen: unten per Schleife (`LEVELS`)
    # Meer (nur ECMWF): Wellenhöhe in 5 cm, Periode in 0,1 s, Wasser in 0,1 K
    'swh': {'lo': 0.0, 'step': 0.05, 'unit': 'm'},
    'pp1d': {'lo': 0.0, 'step': 0.1, 'unit': 's'},
    'sst': {'lo': -5.0, 'step': 0.1, 'unit': '°C'},
    # Seit 2026-10-27. Die Stufen sind bewusst GROB (halbe Bandbreite der
    # Skala oder gröber) — die Seite darf auf Pages höchstens 1 GB haben, vor
    # diesen Größen lagen die drei Modelle schon bei ~690 MB, der Rest von
    # public/ bei ~125 MB. Gemessen IFS mit feiner Kodierung (0,5 mm / 10 J/kg
    # / 0,5 K): Summe 385, CAPE 283, Taupunkt 231 KB je Bild.
    # Niederschlagssumme seit Laufbeginn — aus `tp`, kostet keinen Abruf
    'precipsum': {'lo': 0.0, 'step': 1.0, 'unit': 'mm'},
    'cape': {'lo': 0.0, 'step': 25.0, 'unit': 'J/kg'},
    'td2m': {'lo': -90.0, 'step': 1.0, 'unit': '°C'},
    'rh700': {'lo': 0.0, 'step': 5.0, 'unit': '%'},
    'tcwv': {'lo': 0.0, 'step': 1.0, 'unit': 'mm'},
    'snow': {'lo': 0.0, 'step': 1.0, 'unit': 'cm'},
    # Neuschnee seit Laufbeginn (seit 2026-11-02): Schneefall als Wasserwert
    # (mm), mit der Faustregel 10:1 als cm — 1 mm Wasser ≈ 1 cm Neuschnee
    'newsnow': {'lo': 0.0, 'step': 1.0, 'unit': 'cm'},
    'hzerocl': {'lo': -500.0, 'step': 50.0, 'unit': 'm'},
    # Äquivalentpotentielle Temperatur 2 m, nur ICON-D2 (Farbfeld von „Alpen 3D")
    'thetae': {'lo': 200.0, 'step': 0.5, 'unit': 'K'},
    # Niederschlagssumme mit PHASE, nur ICON-D2 (Farbfeld von „Alpen 3D", seit 2026-11-10):
    # R+G = Summe als 16-Bit-Code wie sonst, B = Höhe, über der die Summe überwiegend
    # als Schnee fiel (`phase_step`), (B · 20 − 200) m. Die Anzeige vergleicht sie je
    # Pixel mit dem ECHTEN Gelände.
    'precipphase': {'lo': 0.0, 'step': 0.1, 'unit': 'mm', 'encoding': 'phase'},
    # Äquivalentpotentielle Temperatur auf 850 hPa (seit 2026-11-15, alle Modelle) aus
    # T und relativer Feuchte derselben Fläche — die klassische θe-Höhenkarte
    'thetae850': {'lo': 200.0, 'step': 0.5, 'unit': 'K'},
    # Niederschlagsart (seit 2026-12-05, nur C-LAEF `pt`): KATEGORIE statt Messwert, die
    # Klasse aus `PTYPE_CLASS` als Wert (0 = kein Niederschlag). Die Anzeige tastet den
    # nächsten Gitterpunkt ab statt zu interpolieren — zwischen Schnee (7) und Regen (1)
    # läge sonst „gefrierend" (4).
    'ptype': {'lo': 0.0, 'step': 1.0, 'unit': '', 'encoding': 'category'},
    # Signifikantes Wetter je ORTSTAG (Europe/Vienna, seit 2026-12-05, nur C-LAEF): je
    # Gefahr die höchste Warnstufe des Tages (0–4), 3 Bit je Gefahr in RGB (`encode_sigwx`,
    # Reihenfolge `SIGWX_HAZARDS`). Jeder Schritt des Tages bekommt DASSELBE Bild — der
    # Zeitschieber wählt so den Tag, ohne eigene Zeitlogik im Browser.
    'sigwx': {'lo': 0.0, 'step': 1.0, 'unit': '', 'encoding': 'sigwx'},
    # Flugwetter (seit 2026-12-09, nur IFS 0,25°, `aviation_fields.py`): Clear-Air-Turbulenz
    # nach Ellrod (TI1 in 1e-7 s⁻², FL300–FL390), Vereisungspotential (0–100, FL050–FL180)
    # und Gewitter = MU-CAPE dort, wo es auch regnet (≥ 0,3 mm/h); die Nullgradgrenze
    # rechnet derselbe Schritt und legt sie als `hzerocl` ab
    'cat': {'lo': 0.0, 'step': 0.25, 'unit': '1e-7/s²'},
    'icing': {'lo': 0.0, 'step': 5.0, 'unit': '%'},
    'cb': {'lo': 0.0, 'step': 25.0, 'unit': 'J/kg'},
}

# Gefahren in Bit-Reihenfolge (3 Bit je Gefahr, Gefahr i in Bit 3i…3i+2) — dieselbe
# Liste steht als `SIGWX_HAZARDS` in src/config/globe.ts. Schwellen fest, NICHT
# höhenabhängig (auf Wunsch: Orkanböen am Gipfel sind für Bergsteiger gefährlich,
# der Hauptkamm soll bei Sturm rot sein). Je Gefahr die Untergrenzen der Stufen
# gelb/orange/rot/violett; None = Stufe gibt es nicht.
SIGWX_HAZARDS = ('gust', 'rain1h', 'rainday', 'snowday', 'freezing', 'hail', 'thunder', 'temp')
SIGWX_THRESH = {
    'gust': (75.0, 100.0, 118.0, 140.0),      # km/h, höchste Böe des Tages
    'rain1h': (10.0, 20.0, 35.0, 50.0),       # mm in einer Stunde
    'rainday': (40.0, 70.0, 100.0, 150.0),    # mm Tagessumme (im Lauf)
    'snowday': (15.0, 30.0, 50.0, 80.0),      # cm Neuschnee (1 mm ≈ 1 cm), Tagessumme
    'thunder': (500.0, 1000.0, 2000.0, None), # J/kg CAPE in einer Stunde mit ≥ 0,5 mm
}
SIGWX_TZ = 'Europe/Vienna'

# GeoSphere-Code von `pt` („severe precipitation type", `flag_value` im NetCDF,
# gemessen 2026-12-05) → Klasse der Anzeige (`PTYPE_CLASSES` in src/config/globe.ts).
# Zusammengefasst: die drei Schneearten zu „Schnee", Eiskörner und Graupel zu einer
# Klasse, gefrierender Regen und Niesel zu „gefrierend"; „zeitweise" bleibt eigene
# Klasse (blasser gezeigt).
PTYPE_CLASS = {
    0: 0,                                   # kein Niederschlag
    1: 1, 201: 2,                           # Regen, zeitweise
    11: 3,                                  # Niesel
    3: 4, 12: 4,                            # gefrierender Regen / Niesel
    7: 5, 207: 6,                           # Schneeregen, zeitweise
    5: 7, 6: 7, 193: 7,                     # trockener / nasser / feuchter Schnee
    205: 8, 206: 8, 213: 8,                 # Schnee zeitweise
    8: 9, 9: 9,                             # Eiskörner, Graupel
    10: 10,                                 # Hagel
}

# Druckflächen für Temperatur und Wind (seit 2026-11-15, auf Wunsch die STANDARDflächen,
# nicht alle, die ein Modell führt — Speicher und R2-Schreibvorgänge). Welche ein Modell
# davon hat, entscheidet sein Ingest; 950 hPa nur ICON-D2 (das kein 925 führt).
LEVELS = (1000, 950, 925, 850, 700, 500, 300, 250, 200)
for _p in LEVELS:
    # bis −100 °C: 200 hPa über dem tropischen Pazifik liegt unter −70 °C
    VARIABLES.setdefault(f't{_p}', {'lo': -100.0, 'step': 0.25, 'unit': '°C'})
    VARIABLES.setdefault(f'wind{_p}', {'lo': 0.0, 'step': 1.0, 'unit': 'km/h'})
    # 1 m/s je Stufe wie `uv300`: im Strahlstrom über 63,5 m/s
    VARIABLES.setdefault(f'uv{_p}', {'lo': -127.0, 'step': 1.0, 'unit': 'm/s', 'encoding': 'uv8'})

# Felder, die eine Größe braucht (ohne sie fehlt der Schritt)
NEEDS = {
    't2m': ('t2m',), 't850': ('t850',), 'msl': ('msl',), 'precip': ('tp',),
    'wind10': ('u10', 'v10'), 'gust': ('gust',), 'gh500': ('gh500',), 'gh300': ('gh300',),
    'reltop': ('gh500', 'gh1000'), 'tcc': ('tcc',),
    'clouds': ('clch', 'clcm', 'clcl'), 'uv10': ('u10', 'v10'),
    'wind300': ('u300', 'v300'), 'uv300': ('u300', 'v300'),
    'swh': ('swh',), 'pp1d': ('pp1d',), 'sst': ('skt', 'swh'),
    'precipsum': ('tp',), 'cape': ('cape',), 'td2m': ('td2m',), 'rh700': ('rh700',),
    'tcwv': ('tcwv',), 'snow': ('hsnow',), 'hzerocl': ('hzerocl',),
    'newsnow': ('sf',),
    'thetae': ('t2m', 'td2m', 'ps'),
    'thetae850': ('t850', 'rh850'),
    'precipphase': ('tp', 'sf', 'snowlmt'),
    'ptype': ('ptype',),
    'sigwx': ('t2m', 'tp', 'sf', 'cape', 'ptype'),
    'cat': ('cat',), 'icing': ('icing',), 'cb': ('cape_avn', 'tp'),
}
for _p in LEVELS:
    NEEDS.setdefault(f't{_p}', (f't{_p}',))
    NEEDS[f'wind{_p}'] = NEEDS[f'uv{_p}'] = (f'u{_p}', f'v{_p}')
# Größen, die nicht jedes Modell hat — ihr Fehlen ist kein Fehler
OPTIONAL = {
    'gust', 'precip', 'precipsum', 'clouds', 'swh', 'pp1d', 'sst', 'hzerocl', 'newsnow',
    'thetae', 'thetae850', 'precipphase', 'ptype', 'sigwx', 'cat', 'icing', 'cb',
    # Druckflächen: nicht jedes Modell führt jede (850-hPa-Temperatur und 300-hPa-Wind
    # haben alle und bleiben Pflicht)
    *(v for p in LEVELS for v in (f't{p}', f'wind{p}', f'uv{p}') if v not in ('t850', 'wind300', 'uv300')),
}

# Die Abrufe bei ECMWF TRÖPFELN sporadisch (gemessen 2026-10-05: derselbe
# 8-MB-Bereich einmal mit 7,8 MB/s, einmal mit 90 KB/s = 88 s). Ein
# Socket-Timeout greift dabei nicht, es fließen ja Daten — deshalb eine
# GESAMTfrist je Abruf mit Neuversuch. Beim DWD (22–26 MB/s, 0 Fehler in 216
# Abrufen) schadet sie nicht.
DEADLINE_S = 8


class Missing(Exception):
    """Feld gibt es zu diesem Schritt nicht (HTTP 404)."""


def http_get(url: str, rng: tuple[int, int] | None = None, tries: int = 10, deadline: float = DEADLINE_S) -> bytes:
    headers = {'User-Agent': 'meteo-workbench ingest'}
    if rng:
        headers['Range'] = f'bytes={rng[0]}-{rng[0] + rng[1] - 1}'
    for attempt in range(tries):
        try:
            t0 = time.monotonic()
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=deadline) as r:
                chunks = []
                while chunk := r.read(1 << 16):
                    chunks.append(chunk)
                    if time.monotonic() - t0 > deadline:
                        raise TimeoutError('Gesamtfrist überschritten')
                return b''.join(chunks)
        # http.client.HTTPException deckt den mitten im Abruf abgerissenen Datenstrom
        # (IncompleteRead) ab — der riss vorher sofort den ganzen Ingest ab.
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException) as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 404:
                raise Missing(url) from e
            if attempt == tries - 1:
                raise
            # Wachsende Pause bis 30 s (zusammen ~90 s statt vorher ~14 s): am
            # 02.12.2026 scheiterte der 00-UTC-Lauf im Deploy um 07:40 UTC, genau als
            # ECMWF ihn freigab und alle Welt ihn abholte — lokal lief derselbe Lauf
            # eine Stunde später in 263 s durch. Ein Feld, das acht kurze Versuche
            # nicht bekam, kostete den GANZEN Lauf.
            pause = min(2 ** attempt, 30)
            if isinstance(e, urllib.error.HTTPError) and e.code in (429, 503):
                try:
                    pause = max(pause, min(float(e.headers.get('Retry-After', 0)), 60))
                except ValueError:
                    pass
            print(f'    Neuversuch {attempt + 1}/{tries - 1} in {pause:.0f} s: {type(e).__name__} {e}'[:200],
                  file=sys.stderr, flush=True)
            time.sleep(pause)
    raise RuntimeError('unreachable')


def url_exists(url: str, tries: int = 4) -> bool:
    """Gibt es die Datei? NUR 404/403 heißt nein. Überlast (429, 5xx), Zeitüberschreitung
    und Verbindungsfehler werden wiederholt und am Ende als Fehler geworfen — vorher hieß
    jeder HTTP-Fehler „gibt es nicht": am 08.12.2026 um 19:49 UTC, eine Viertelstunde
    nach der Freigabe des 12-UTC-Laufs, fand `--latest` im Deploy so KEINEN vollständigen
    Lauf, und der Abruf wurde gar nicht erst versucht."""
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': 'meteo-workbench ingest'})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=20):
                return True
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return False
            err: Exception = e
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException) as e:
            err = e
        if attempt == tries - 1:
            raise err
        pause = 2 ** (attempt + 1)
        print(f'    Prüfung {url.rsplit("/", 1)[-1]}: {type(err).__name__} {err}, neu in {pause} s'[:200],
              file=sys.stderr, flush=True)
        time.sleep(pause)
    raise RuntimeError('unreachable')


def decode_grib(raw: bytes):
    """GRIB-Nachricht → (Werte NJ×NI, Raster, Intervall in Stunden).

    Raster und Abtastrichtung kommen aus der Nachricht, nicht aus Annahmen:
    ECMWF tastet von Nord nach Süd ab, ICON von Süd nach Nord
    (`jScansPositively`) — mit fester Annahme stünde ein Modell kopf.
    """
    import eccodes
    import numpy as np

    h = eccodes.codes_new_from_message(raw)
    try:
        g = lambda k: eccodes.codes_get(h, k)  # noqa: E731
        ni, nj = g('Ni'), g('Nj')
        vals = eccodes.codes_get_values(h).reshape(nj, ni)
        if g('bitmapPresent'):
            vals = np.where(vals == g('missingValue'), np.nan, vals)
        if g('iScansNegatively'):
            raise RuntimeError('Abtastung von Ost nach West wird nicht unterstützt')
        dlon = g('iDirectionIncrementInDegrees')
        dlat = g('jDirectionIncrementInDegrees') * (1 if g('jScansPositively') else -1)
        lon0 = g('longitudeOfFirstGridPointInDegrees')
        lon0 = lon0 - 360 if lon0 >= 180 else lon0
        grid = {
            'ni': ni, 'nj': nj,
            'lon0': round(lon0, 6), 'lat0': round(g('latitudeOfFirstGridPointInDegrees'), 6),
            'dlon': dlon, 'dlat': dlat,
            # global = die Länge schließt sich (Spalte ni−1 grenzt an Spalte 0)
            'global': abs(ni * dlon - 360) < 1e-6,
        }
        rng = str(g('stepRange'))
        hours = 0
        if '-' in rng:
            a, b = rng.split('-')
            hours = int(b) - int(a)
        return vals, grid, hours
    finally:
        eccodes.codes_release(h)


def crop(vals, grid: dict, box: tuple[float, float, float, float]):
    """Ausschnitt lon_w, lat_s, lon_e, lat_n eines globalen Rasters (Nord → Süd).

    Für IFS 0,1°: GRIB lässt sich nicht räumlich zuschneiden, geholt wird das
    ganze Feld (~1,4 MB), gespeichert nur Europa — global wären es ~1,7 GB je
    Lauf und im Browser ~1,2 MB je Bild.
    """
    if grid['dlat'] >= 0 or not grid['global']:
        raise RuntimeError('crop erwartet ein globales Raster von Nord nach Süd')
    w, s, e, n = box
    i0 = round((w - grid['lon0']) / grid['dlon']) % grid['ni']
    i1 = round((e - grid['lon0']) / grid['dlon']) % grid['ni']
    j0 = round((grid['lat0'] - n) / -grid['dlat'])
    j1 = round((grid['lat0'] - s) / -grid['dlat'])
    if i1 < i0:
        raise RuntimeError('Ausschnitt über die Datumsgrenze wird nicht unterstützt')
    out = vals[j0:j1 + 1, i0:i1 + 1]
    g = {
        **grid,
        'ni': i1 - i0 + 1, 'nj': j1 - j0 + 1,
        'lon0': round(grid['lon0'] + i0 * grid['dlon'], 6),
        'lat0': round(grid['lat0'] + j0 * grid['dlat'], 6),
        'global': False,
    }
    return out, g


def dewpoint_from_rh(t, rh):
    """Taupunkt (K) aus Temperatur (K) und relativer Feuchte (%), Magnus über Wasser
    (dieselben Konstanten wie `theta_e`, die Umkehrung ist damit exakt)."""
    import numpy as np

    tc = t - 273.15
    a = np.log(np.clip(rh, 1.0, 100.0) / 100.0) + 17.67 * tc / (tc + 243.5)
    return 243.5 * a / (17.67 - a) + 273.15


def theta_e(t, td, p):
    """Äquivalentpotentielle Temperatur (K) aus T, Taupunkt (K) und Druck (hPa).

    Bolton 1980 (Gl. 15, 21, 43), wie `thetaE` in src/lib/thermo.ts.
    """
    import numpy as np

    td = np.minimum(td, t)
    tc = td - 273.15
    e = 6.112 * np.exp(17.67 * tc / (tc + 243.5))
    r = 622.0 * e / (p - e)
    t_lcl = 1.0 / (1.0 / (td - 56.0) + np.log(t / td) / 800.0) + 56.0
    return t * (1000.0 / p) ** (0.2854 * (1 - 0.28e-3 * r)) * np.exp((3.376 / t_lcl - 0.00254) * r * (1 + 0.81e-3 * r))


def derive(var: str, f: dict, prev_tp, step: int, prev_step: int | None):
    """Größe in Anzeigeeinheit, oder None, wenn sie zu diesem Schritt fehlt."""
    import numpy as np

    if var == 't2m':
        return f['t2m'] - 273.15
    if var == 't850':
        return f['t850'] - 273.15
    if var == 'msl':
        return f['msl'] / 100.0
    if var == 'precip':
        if prev_tp is None or prev_step is None:
            return None
        # die Differenz kann durch die Kompression minimal negativ werden
        return np.maximum(0.0, (f['tp'] - prev_tp) / (step - prev_step))
    if var == 'wind10':
        return np.hypot(f['u10'], f['v10']) * 3.6
    if var == 'gust':
        # Intervall 0 = Analysezeitpunkt, dort gibt es keine Böe (stepRange „0")
        return None if f.get('gust_hours', 0) <= 0 else f['gust'] * 3.6
    if var == 'gh500':
        return f['gh500'] / 10.0
    if var == 'gh300':
        return f['gh300'] / 10.0
    if var == 'reltop':
        # Über Hochland liegt 1000 hPa unter dem Gelände und ist vom Modell
        # extrapoliert — so rechnet sie jeder Dienst, die Karte sagt es
        return (f['gh500'] - f['gh1000']) / 10.0
    if var == 'tcc':
        return f['tcc']
    if var == 'clouds':
        import numpy as np
        return np.stack([f['clcm'], f['clch'], f['clcl']], axis=-1)
    if var == 'uv10':
        return np.stack([f['u10'], f['v10']], axis=-1)
    if var == 'wind300':
        return np.hypot(f['u300'], f['v300']) * 3.6
    if var == 'uv300':
        return np.stack([f['u300'], f['v300']], axis=-1)
    if var.startswith('wind') and var[4:].isdigit():
        p = var[4:]
        return np.hypot(f[f'u{p}'], f[f'v{p}']) * 3.6
    if var.startswith('uv') and var[2:].isdigit():
        p = var[2:]
        return np.stack([f[f'u{p}'], f[f'v{p}']], axis=-1)
    if var.startswith('t') and var[1:].isdigit():
        return f[var] - 273.15
    if var == 'thetae850':
        return theta_e(f['t850'], dewpoint_from_rh(f['t850'], f['rh850']), 850.0)
    if var == 'swh':
        return f['swh']
    if var == 'pp1d':
        return f['pp1d']
    if var == 'sst':
        # Wassertemperatur = Hauttemperatur, aber NUR wo das Wellenmodell
        # Meer hat — über Land wäre es die Bodentemperatur. Das Wellenmodell
        # ist damit die Land-Meer-Maske, ohne ein eigenes Feld zu laden.
        # Unter −2 °C ist es MEEREIS (Meerwasser friert bei −1,8 °C): die
        # Hauttemperatur ist dort die der Eisoberfläche, gemessen bis −32 °C
        # in der Arktis — als „Wassertemperatur" wäre das falsch, also kein Wert.
        sst = np.where(np.isfinite(f['swh']), f['skt'] - 273.15, np.nan)
        return np.where(sst < -2.0, np.nan, sst)
    if var == 'thetae':
        # mit dem Bodendruck, also am Modellgelände und nicht auf Meereshöhe reduziert
        return theta_e(f['t2m'], f['td2m'], f['ps'] / 100.0)
    if var == 'precipsum':
        # bei +0 ist die Summe überall 0 — kein Bild, der Schritt fehlt wie beim Niederschlag
        # Unter 1 mm (die Skala ist dort durchsichtig) auf 0: der Nieselhauch
        # über halben Ozeanen ist Rauschen, das sich schlecht komprimiert
        return None if step == 0 else np.where(f['tp'] < 1.0, 0.0, f['tp'])
    if var == 'newsnow':
        # wie die Niederschlagssumme: bei +0 überall 0, unter 1 cm als 0
        # (die Skala ist dort durchsichtig, das Rauschen kostete Bildgröße)
        return None if step == 0 else np.where(f['sf'] < 1.0, 0.0, f['sf'])
    if var == 'cape':
        # dasselbe unter 50 J/kg (Skala ab 100) — MU-CAPE ist global fast
        # überall ein paar J/kg, als Rauschen kostete das ein Drittel des Bilds
        return np.where(f['cape'] < 50.0, 0.0, f['cape'])
    if var == 'td2m':
        return f['td2m'] - 273.15
    if var == 'rh700':
        return np.clip(f['rh700'], 0.0, 100.0)
    if var == 'tcwv':
        return np.maximum(0.0, f['tcwv'])
    if var == 'snow':
        return np.maximum(0.0, f['hsnow']) * 100.0
    if var == 'hzerocl':
        return f['hzerocl']
    if var == 'cat':
        # unter 1 (Skala ab 2) auf 0: das Grundrauschen kostete Bildgröße
        return np.where(f['cat'] < 1.0, 0.0, f['cat'])
    if var == 'icing':
        return np.where(f['icing'] < 10.0, 0.0, f['icing'])
    if var == 'cb':
        if prev_tp is None or prev_step is None:
            return None
        rate = (f['tp'] - prev_tp) / (step - prev_step)
        return np.where((rate >= 0.3) & (f['cape_avn'] >= 100.0), f['cape_avn'], 0.0)
    if var == 'ptype':
        # bei +0 gibt es kein Intervall, `pt` fehlt überall — kein Bild
        pt = f['ptype']
        ok = np.isfinite(pt)
        if not ok.any():
            return None
        lut = np.zeros(256, np.float32)  # unbekannter Code → kein Niederschlag
        for code, cls in PTYPE_CLASS.items():
            lut[code] = cls
        idx = np.clip(np.nan_to_num(pt, nan=0.0), 0, 255).astype(np.int32)
        unknown = set(np.unique(idx[ok]).tolist()) - set(PTYPE_CLASS)
        if unknown:
            print(f'  ! ptype: unbekannte Codes {sorted(unknown)} bei +{step} h → als kein Niederschlag', file=sys.stderr)
        return np.where(ok, lut[idx], np.nan)
    raise KeyError(var)


def encode_rgb3(values) -> bytes:
    """Drei Bedeckungen (NJ×NI×3, %) → RGB-WebP in 5-%-Stufen, 255 = kein Wert."""
    import numpy as np
    from PIL import Image

    v = np.clip(np.round(values / 5) * 5, 0, 100)
    v = np.where(np.isfinite(values), v, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(v, 'RGB').save(buf, 'WEBP', lossless=True, method=4)
    return buf.getvalue()


def encode_uv8(values, step: float = 0.5) -> bytes:
    """Windkomponenten (NJ×NI×2, m/s) → RGB-WebP, R = u, G = v, je (code − 128) · step, 0 = kein Wert."""
    import numpy as np
    from PIL import Image

    code = np.clip(np.round(values / step) + 128, 1, 255)
    ok = np.isfinite(values).all(axis=-1, keepdims=True)
    code = np.where(ok, code, 0).astype(np.uint8)
    rgb = np.zeros(values.shape[:-1] + (3,), np.uint8)
    rgb[..., :2] = code
    buf = io.BytesIO()
    Image.fromarray(rgb, 'RGB').save(buf, 'WEBP', lossless=True, method=4)
    return buf.getvalue()


def encode(values, lo: float, step: float) -> bytes:
    import numpy as np
    from PIL import Image

    code = np.round((values - lo) / step) + 1
    code = np.where(np.isfinite(values), np.clip(code, 1, 65535), 0).astype(np.uint16)
    rgb = np.zeros(values.shape + (3,), np.uint8)
    rgb[..., 0] = code >> 8
    rgb[..., 1] = code & 255
    buf = io.BytesIO()
    # method 4: gemessen 0,31 s gegen 0,44 s bei method 6, für 1 % Größe
    Image.fromarray(rgb).save(buf, 'WEBP', lossless=True, method=4)
    return buf.getvalue()


# Gebiet der Phasen-Summe (lon_w, lat_s, lon_e, lat_n): „Alpen 3D" mit Rand. Nur dort
# gerechnet, außerhalb kein Wert — das ganze D2-Gitter hielte 48 Stunden × 2 Felder ×
# 906.000 Punkte im Speicher, und gezeigt wird die Größe nirgends sonst
PHASE_BOX = (4.5, 43.8, 17.7, 49.4)
# Sinnbild „überall Schnee" bzw. „überall Regen" für Stunden ohne Schneefallgrenze
PHASE_ALL_SNOW, PHASE_ALL_RAIN = -1000.0, 9000.0
PHASE_Z0, PHASE_DZ = -200.0, 20.0


def phase_step(st: dict, f: dict, step: int):
    """Summe seit Laufbeginn und die Höhe, über der sie überwiegend Schnee war (NJ×NI×2).

    Je Stunde zählt der Niederschlag dieser Stunde (`tp` differenziert) mit der
    Schneefallgrenze `snowlmt` zum Ende der Stunde: an einem Ort der Höhe z ist er
    Schnee, wenn z über der Grenze liegt. Über die Stunden summiert ist Schnee(z) die
    mit dem Niederschlag GEWICHTETE Verteilungsfunktion der Grenzen bei z — die Höhe,
    über der mehr als die Hälfte der Summe Schnee war, ist also der gewichtete MEDIAN
    der Grenzen. Genau das braucht die Anzeige: je Pixel die überwiegende Phase.

    Fehlt die Grenze (gemessen 19 % des Gebiets, zu 88 % dort, wo auch die
    Nullgradgrenze fehlt), entscheidet in dieser Stunde die Phase des Modells selbst
    (`snow_gsp + snow_con` gegen `tot_prec`).
    """
    import numpy as np

    g = st['grid']
    w, s_, e, n = PHASE_BOX
    i0 = max(0, round((w - g['lon0']) / g['dlon']))
    i1 = min(g['ni'], round((e - g['lon0']) / g['dlon']) + 1)
    j0, j1 = sorted((round((s_ - g['lat0']) / g['dlat']), round((n - g['lat0']) / g['dlat'])))
    j0, j1 = max(0, j0), min(g['nj'], j1 + 1)
    box = (slice(j0, j1), slice(i0, i1))
    tp = f['tp'][box].astype(np.float64)
    sf = f['sf'][box].astype(np.float64)
    ph = st.setdefault('phase', {'S': [], 'W': [], 'tp': None, 'sf': None})
    prev_tp, prev_sf = ph['tp'], ph['sf']
    ph['tp'], ph['sf'] = tp, sf
    if prev_tp is None:
        return None  # +0: noch keine Stunde
    dp = np.maximum(tp - prev_tp, 0.0)
    ds = np.maximum(sf - prev_sf, 0.0)
    line = f['snowlmt'][box]
    own = np.where(ds >= 0.5 * dp, PHASE_ALL_SNOW, PHASE_ALL_RAIN)
    ph['S'].append(np.where(np.isfinite(line), line, own).astype(np.float32))
    ph['W'].append(np.nan_to_num(dp).astype(np.float32))

    S = np.stack(ph['S'])
    W = np.stack(ph['W'])
    total = W.sum(0)
    order = np.argsort(S, axis=0)
    cum = np.cumsum(np.take_along_axis(W, order, 0), axis=0)
    k = np.argmax(cum >= 0.5 * total, axis=0)
    z50 = np.take_along_axis(np.take_along_axis(S, order, 0), k[None], 0)[0]

    out = np.full((g['nj'], g['ni'], 2), np.nan, np.float32)
    # unter 1 mm auf 0 wie bei der Niederschlagssumme (Skala dort durchsichtig)
    out[box + (0,)] = np.where(total < 1.0, 0.0, total)
    out[box + (1,)] = z50
    return out


def encode_phase(values, lo: float, step: float) -> bytes:
    """Summe (R+G, 16 Bit) und Schneehöhe (B, 20-m-Stufen ab −200 m) → RGB-WebP."""
    import numpy as np
    from PIL import Image

    p, z = values[..., 0], values[..., 1]
    code = np.round((p - lo) / step) + 1
    code = np.where(np.isfinite(p), np.clip(code, 1, 65535), 0).astype(np.uint16)
    rgb = np.zeros(p.shape + (3,), np.uint8)
    rgb[..., 0] = code >> 8
    rgb[..., 1] = code & 255
    zc = np.clip(np.round((np.nan_to_num(z, nan=PHASE_Z0) - PHASE_Z0) / PHASE_DZ), 0, 255)
    rgb[..., 2] = np.where(code > 0, zc, 0).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, 'WEBP', lossless=True, method=4)
    return buf.getvalue()


def run_id(run: datetime) -> str:
    return f'{run:%Y%m%d%H}'


def already_done(model: str, rid: str, step_count: int, required: list[str] | None = None) -> bool:
    meta = OUT_ROOT / model / 'meta.json'
    if not meta.exists():
        return False
    old = json.loads(meta.read_text())
    # Eine neu hinzugekommene Größe (z. B. `uv10`) fehlt einem schon
    # abgelegten Lauf — dann muss er neu erzeugt werden, sonst bliebe sie bis
    # zum nächsten Lauf weg
    if required is None:
        required = [v for v in VARIABLES if v not in OPTIONAL]
    complete = all(v in old.get('variables', {}) for v in required)
    return complete and old.get('runId') == rid and old.get('stepCount') == step_count and (OUT_ROOT / model / rid).is_dir()


# --- Punktwerte für die Verifikation --------------------------------------------
#
# Varda und C-LAEF stehen NICHT bei Open-Meteo, ihre vergangenen Läufe gibt es
# also nicht über `previous_dayN`; GeoSphere hält von C-LAEF nur die letzten
# sechs Läufe vor (gemessen 2026-11-24), Varda rechnen wir selbst. Damit die
# Verifikation sie trotzdem bewerten kann, schreibt der Ingest je Lauf die
# Werte an den aktiven GeoSphere-Klimastationen heraus
# (`public/verify/points/<modell>/<lauf>.json`); der Worker sammelt sie
# stündlich zu einem Archiv je Station (worker/verifyArchive.ts).

POINTS_ROOT = Path(__file__).resolve().parent.parent / 'public' / 'verify' / 'points'
STATIONS_FILE = Path(__file__).resolve().parent.parent / 'public' / 'at' / 'stations.json'


def verify_stations() -> list[dict]:
    """Die aktiven Klimastationen — dieselbe Liste, aus der die Verifikation wählt."""
    data = json.loads(STATIONS_FILE.read_text())
    return [s for s in data['stations'] if s.get('isActive')]


def sample_points(values, grid: dict, stations: list[dict]) -> list:
    """Bilinear an den Stationen; außerhalb des Gitters oder NaN → None."""
    import numpy as np

    out = []
    nj, ni = values.shape
    for st in stations:
        x = (st['lon'] - grid['lon0']) / grid['dlon']
        y = (st['lat'] - grid['lat0']) / grid['dlat']
        i0, j0 = int(np.floor(x)), int(np.floor(y))
        if i0 < 0 or j0 < 0 or i0 + 1 >= ni or j0 + 1 >= nj:
            out.append(None)
            continue
        fx, fy = x - i0, y - j0
        q = values[j0:j0 + 2, i0:i0 + 2]
        v = (q[0, 0] * (1 - fx) * (1 - fy) + q[0, 1] * fx * (1 - fy)
             + q[1, 0] * (1 - fx) * fy + q[1, 1] * fx * fy)
        out.append(None if not np.isfinite(v) else float(v))
    return out


def _level(values, thr):
    """Warnstufe 0–4 je Punkt aus den Untergrenzen `thr` (None = Stufe fehlt)."""
    import numpy as np

    lv = np.zeros(values.shape, np.uint32)
    v = np.nan_to_num(values, nan=-1e9)
    for k, t in enumerate(thr, start=1):
        if t is not None:
            lv[v >= t] = k
    return lv


def sigwx_step(st: dict, f: dict, step: int, run: datetime):
    """Einen Schritt in die Tageswerte einrechnen; gibt fertige Tage als [(Schritte, Bits)] zurück.

    Ein Tag ist fertig, sobald ein Schritt des NÄCHSTEN Ortstags kommt; den letzten
    schließt `sigwx_flush`. Stundenmengen aus den Summen seit Laufbeginn (`tp`/`sf`),
    der Unterschied zum vorigen Schritt — `prev` gehört zur Größe, nicht zum Tag.
    """
    import numpy as np
    from datetime import timedelta
    from zoneinfo import ZoneInfo

    sw = st.setdefault('sigwx', {'day': None, 'acc': None, 'steps': [], 'prev': None})
    # Stundenwerte (Niederschlag, Böe, Niederschlagsart) gelten für die Stunde VOR dem
    # Termin: der Schritt 00 Uhr gehört noch zum Vortag (23–24 Uhr). Nur +0 hat kein
    # Intervall und zählt zu seinem eigenen Termin. Dieselbe Regel: `sigwxDay` (globe.ts).
    day = (run + timedelta(hours=step - (1 if step else 0))).astimezone(ZoneInfo(SIGWX_TZ)).date()
    done = []
    if sw['day'] is not None and day != sw['day']:
        done.append(sigwx_flush(st))
    if sw['acc'] is None:
        shape = f['t2m'].shape
        z = lambda: np.zeros(shape, np.float32)
        sw['acc'] = {
            'gust': z(), 'rain1h': z(), 'rainday': z(), 'snowday': z(), 'frz': z(),
            'hail': np.zeros(shape, np.uint32), 'thunder': z(),
            'tmax': np.full(shape, -1e9, np.float32), 'tmin': np.full(shape, 1e9, np.float32),
        }
    sw['day'] = day
    sw['steps'].append(step)
    a = sw['acc']
    tp = np.nan_to_num(f['tp'])
    sf = np.nan_to_num(f['sf'])
    prev = sw['prev']
    if prev is not None:
        dt = max(1, step - prev[0])
        rain = np.maximum(0.0, tp - prev[1])
        a['rain1h'] = np.maximum(a['rain1h'], rain / dt)
        a['rainday'] += rain
        a['snowday'] += np.maximum(0.0, sf - prev[2])
        wet = rain / dt >= 0.5
        a['thunder'] = np.maximum(a['thunder'], np.where(wet, np.nan_to_num(f['cape']), 0.0))
    sw['prev'] = (step, tp, sf)
    if f.get('gust_hours', 0) > 0 and 'gust' in f:
        a['gust'] = np.maximum(a['gust'], np.nan_to_num(f['gust']) * 3.6)
    pt = f.get('ptype')
    if pt is not None:
        pt = np.nan_to_num(pt).astype(np.int32)
        a['frz'] += np.isin(pt, (3, 12))                        # gefrierender Regen/Niesel
        a['hail'] = np.maximum(a['hail'], np.where(pt == 10, 3, np.where(np.isin(pt, (8, 9)), 1, 0)).astype(np.uint32))
    t = f['t2m'] - 273.15
    a['tmax'] = np.maximum(a['tmax'], np.nan_to_num(t, nan=-1e9))
    a['tmin'] = np.minimum(a['tmin'], np.nan_to_num(t, nan=1e9))
    return done


def sigwx_flush(st: dict):
    """Den laufenden Tag abschließen: (Schritte, Bits NJ×NI uint32)."""
    import numpy as np

    sw = st['sigwx']
    a = sw['acc']
    lv = {
        'gust': _level(a['gust'], SIGWX_THRESH['gust']),
        'rain1h': _level(a['rain1h'], SIGWX_THRESH['rain1h']),
        'rainday': _level(a['rainday'], SIGWX_THRESH['rainday']),
        'snowday': _level(a['snowday'], SIGWX_THRESH['snowday']),
        # Glatteis: 1 Stunde orange, ab 3 Stunden rot
        'freezing': np.where(a['frz'] >= 3, 3, np.where(a['frz'] >= 1, 2, 0)).astype(np.uint32),
        'hail': a['hail'],
        'thunder': _level(a['thunder'], SIGWX_THRESH['thunder']),
        # Temperatur: Hitze 1/2 (≥ 30/35 °C), Kälte mit Bit 2 gesetzt: 5/6 (≤ −15/−20 °C)
        'temp': np.where(a['tmax'] >= 35, 2, np.where(a['tmax'] >= 30, 1,
                np.where(a['tmin'] <= -20, 6, np.where(a['tmin'] <= -15, 5, 0)))).astype(np.uint32),
    }
    bits = np.zeros(a['gust'].shape, np.uint32)
    for i, h in enumerate(SIGWX_HAZARDS):
        bits |= (lv[h] & 7) << (3 * i)
    out = (list(sw['steps']), bits)
    sw['acc'] = None
    sw['steps'] = []
    sw['day'] = None
    return out


def encode_sigwx(bits) -> bytes:
    """24 Bit Gefahrenstufen → RGB-WebP (R = Bit 16–23, G = 8–15, B = 0–7)."""
    import numpy as np
    from PIL import Image

    rgb = np.stack([(bits >> 16) & 255, (bits >> 8) & 255, bits & 255], axis=-1).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(rgb, 'RGB').save(buf, 'WEBP', lossless=True, method=4)
    return buf.getvalue()


MAX_PENDING_WRITES = 200  # offene Kodieraufträge, je ~1–4 MB (ein Feld eines Ausschnitts)


def ingest(
    model: str,
    label: str,
    run: datetime,
    steps: list[int],
    fetch_step: Callable[[int, ThreadPoolExecutor], dict],
    *,
    crops: dict[str, tuple[float, float, float, float]] | None = None,
    step_window: int = 6,
    field_workers: int = 12,
    encode_workers: int = 4,
    only: set[str] | None = None,
    optional: set[str] | None = None,
    points: bool = False,
) -> None:
    """Einen Lauf holen, kodieren und atomar unter public/nwp/<model>/ ablegen.

    `crops` {Modellname: Ausschnitt}: aus EINEM Abruf mehrere Ausschnitte
    eines globalen Rasters schreiben (IFS 0,1°: Europa und Südostasien) —
    GRIB lässt sich nicht räumlich zuschneiden, jedes Feld kommt ohnehin
    global; ein zweiter Ausschnitt kostet nur Kodieren und Speicher, keinen
    Download. Ohne `crops` eine Ausgabe `model` mit dem ganzen Raster.

    `points`: zusätzlich T2m und Niederschlagssumme an den Klimastationen
    herausschreiben (`public/verify/points/<model>/<lauf>.json`) — nur für
    Modelle, die die Verifikation nicht über Open-Meteo bekommt (Varda,
    C-LAEF). Nicht zusammen mit `crops`.

    `only`/`optional`: für ein Modell, das nur einen Teil der Größen führt
    (Varda: keine Bewölkung, kein CAPE …) — `only` grenzt die Größen ein,
    `optional` ersetzt die Liste derer, deren Fehlen keine Warnung wert ist.
    """
    rid = run_id(run)
    names = [v for v in VARIABLES if only is None or v in only]
    opt = OPTIONAL if optional is None else optional
    required = [v for v in names if v not in opt]
    outputs = crops or {model: None}
    todo = {m: box for m, box in outputs.items() if not already_done(m, rid, len(steps), required)}
    if not todo:
        print(f'{label} Lauf {rid} liegt schon vollständig vor — nichts zu tun', flush=True)
        return

    t0 = time.time()
    print(f'{label} Lauf {rid}, {len(steps)} Schritte → {", ".join(todo)}', flush=True)
    state = {}
    for m in todo:
        out = OUT_ROOT / m
        tmp = out / f'.{rid}.tmp'
        shutil.rmtree(tmp, ignore_errors=True)
        state[m] = {
            'out': out, 'tmp': tmp, 'grid': None, 'prev_tp': None,
            'have': {v: [] for v in VARIABLES},
            'intervals': {'precip': [], 'gust': []},
            'sizes': {v: 0 for v in VARIABLES},
        }

    if points and crops:
        raise ValueError('points und crops schließen sich aus')
    pts = {'st': verify_stations(), 'steps': [], 't2m': [], 'tp': []} if points else None

    def write(m: str, var: str, step: int, values) -> None:
        spec = VARIABLES[var]
        enc = spec.get('encoding')
        data = (
            encode_rgb3(values) if enc == 'rgb3'
            else encode_uv8(values, spec['step']) if enc == 'uv8'
            else encode_phase(values, spec['lo'], spec['step']) if enc == 'phase'
            else encode_sigwx(values) if enc == 'sigwx'
            # 'category' kodiert wie üblich (Klasse als Wert), nur die Anzeige ist anders
            else encode(values, spec['lo'], spec['step'])
        )
        path = state[m]['tmp'] / var / f'{step:03d}.webp'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        state[m]['sizes'][var] += len(data)

    # Gleitendes Fenster: das Netz arbeitet parallel, verarbeitet wird in
    # Reihenfolge — der Niederschlag braucht den vorigen Schritt.
    with ThreadPoolExecutor(field_workers) as fpool, ThreadPoolExecutor(step_window) as spool, \
            ThreadPoolExecutor(encode_workers) as epool:
        pending = [spool.submit(fetch_step, s, fpool) for s in steps[:step_window]]
        writes = []
        prev_step = None
        for i, step in enumerate(steps):
            # Rückstau beim Kodieren deckeln: jeder offene Auftrag hält sein Feld im
            # Speicher. Kam das Netz langsamer als das Kodieren (data.ecmwf.int),
            # fiel das nie auf; vom Google-Spiegel kommen die Felder schneller, als
            # vier Kerne des Runners sie kodieren, der Stau wuchs ohne Grenze, und
            # der Runner brach am 08.12.2026 dreimal nach ~70 Schritten ab.
            while sum(not w.done() for w in writes) > MAX_PENDING_WRITES:
                next(w for w in writes if not w.done()).result()
            full = pending[i].result()
            if i + step_window < len(steps):
                pending.append(spool.submit(fetch_step, steps[i + step_window], fpool))
            pending[i] = None  # Speicher freigeben
            g_full = full.pop('_grid')
            if pts is not None:
                t = full.get('t2m')
                tp = full.get('tp')
                pts['steps'].append(step)
                pts['t2m'].append(
                    [None if v is None else round((v - 273.15) * 10) for v in sample_points(t, g_full, pts['st'])]
                    if t is not None else [None] * len(pts['st'])
                )
                pts['tp'].append(
                    [None if v is None else round(v * 10) for v in sample_points(tp, g_full, pts['st'])]
                    if tp is not None else [None] * len(pts['st'])
                )
            for m, box in todo.items():
                st = state[m]
                if box is None:
                    f, g = full, g_full
                else:
                    # Ausschnitt je Ausgabe: alle Felder gleich zuschneiden
                    f, g = {}, None
                    for k, v in full.items():
                        if hasattr(v, 'shape'):
                            f[k], g = crop(v, g_full, box)
                        else:
                            f[k] = v
                if st['grid'] is None:
                    st['grid'] = g
                elif g != st['grid']:
                    raise RuntimeError(f'Raster wechselt bei +{step} h: {g} statt {st["grid"]}')
                for var in names:
                    if any(k not in f for k in NEEDS[var]):
                        if var not in opt and m == next(iter(todo)):
                            print(f'  ! {var} fehlt bei +{step} h', file=sys.stderr)
                        continue
                    if var == 'sigwx':
                        # Tageskarte: erst schreiben, wenn der Ortstag abgeschlossen ist
                        for day_steps, bits in sigwx_step(st, f, step, run):
                            for ds in day_steps:
                                st['have'][var].append(ds)
                                writes.append(epool.submit(write, m, var, ds, bits))
                        continue
                    values = (
                        phase_step(st, f, step) if var == 'precipphase'
                        else derive(var, f, st['prev_tp'], step, prev_step)
                    )
                    if values is None:
                        continue
                    st['have'][var].append(step)
                    if var == 'precip':
                        st['intervals']['precip'].append(step - prev_step)
                    elif var == 'gust':
                        st['intervals']['gust'].append(f['gust_hours'])
                    writes.append(epool.submit(write, m, var, step, values))
                st['prev_tp'] = f.get('tp')
            prev_step = step
            if (i + 1) % 10 == 0:
                backlog = sum(not w.done() for w in writes)
                print(f'  {i + 1}/{len(steps)} Schritte, {time.time() - t0:.0f} s, {backlog} beim Kodieren', flush=True)
        # den letzten (angebrochenen) Ortstag der Tageskarte abschließen
        for m, st in state.items():
            if st.get('sigwx', {}).get('steps'):
                day_steps, bits = sigwx_flush(st)
                for ds in day_steps:
                    st['have']['sigwx'].append(ds)
                    writes.append(epool.submit(write, m, 'sigwx', ds, bits))
        for w in writes:
            w.result()

    for m, st in state.items():
        out, tmp = st['out'], st['tmp']
        # Erst jetzt umhängen: ein abgebrochener Lauf hinterlässt nur das .tmp,
        # der vorige Stand bleibt unangetastet.
        final = out / rid
        shutil.rmtree(final, ignore_errors=True)
        tmp.rename(final)
        have, intervals, sizes = st['have'], st['intervals'], st['sizes']
        meta = {
            'model': m,
            'runId': rid,
            'run': run.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'generated': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
            'stepCount': len(steps),
            'grid': st['grid'],
            'variables': {
                v: {
                    'lo': s['lo'], 'step': s['step'], 'unit': s['unit'], 'steps': have[v],
                    **({'intervals': intervals[v]} if v in intervals else {}),
                    **({'encoding': s['encoding']} if 'encoding' in s else {}),
                }
                for v, s in VARIABLES.items()
                if have[v]  # was das Modell gar nicht führt, steht nicht in meta.json
            },
        }
        (out / 'meta.json').write_text(json.dumps(meta, separators=(',', ':')))
        for old in out.iterdir():
            if old.is_dir() and old.name != rid:
                shutil.rmtree(old, ignore_errors=True)

        total = sum(sizes.values())
        print(f'  [{m}]')
        for v in VARIABLES:
            n = max(1, len(have[v]))
            print(f'  {v:7s} {len(have[v]):3d} Schritte, {sizes[v] / 1e6:6.1f} MB ({sizes[v] / n / 1024:.0f} KB je Bild)')
        print(f'  gesamt {total / 1e6:.1f} MB in {time.time() - t0:.0f} s', flush=True)

    if pts is not None and pts['steps']:
        # Zeilen = Stationen, Spalten = Schritte: so liest es der Worker
        n = len(pts['st'])
        doc = {
            'model': model,
            'runId': rid,
            'initMs': int(run.timestamp() * 1000),
            'steps': pts['steps'],
            'stations': [s['id'] for s in pts['st']],
            # T2m in 0,1 °C, Niederschlag als SUMME seit Lauf in 0,1 mm
            't2m': [[row[k] for row in pts['t2m']] for k in range(n)],
            'tp': [[row[k] for row in pts['tp']] for k in range(n)],
        }
        dest = POINTS_ROOT / model
        dest.mkdir(parents=True, exist_ok=True)
        (dest / f'{rid}.json').write_text(json.dumps(doc, separators=(',', ':')))
        have = sum(1 for row in doc['t2m'] if any(v is not None for v in row))
        print(f'  Punktwerte: {have}/{n} Stationen im Gitter → verify/points/{model}/{rid}.json', flush=True)
