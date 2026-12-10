"""Ingest WELTWEITER SYNOP-Meldungen → public/synop/latest.json
(Stationsebene im Globus der Modellkarten).

QUELLE: DWD Open Data, `weather/weather_reports/synoptic/international/` —
der GTS-Eingang des DWD als BUFR, alle fünf Minuten eine Datei, vorgehalten
rund 20 h. Gemessen (2026-12-10): zum Haupttermin 12 UTC ~3.900 Stationen
(Europa 1.750, Asien 1.560, Südamerika 250, Afrika 180, Ozeanien 70,
Nordamerika nur ~20 — die USA und Kanada melden kaum SYNOP, dort stehen die
METAR im Flugwetter), stündlich dazwischen ~1.950.

GENOMMEN WIRD JE STATION DIE NEUESTE MELDUNG der letzten `WINDOW_H` Stunden.
Niederschlag ist die Ausnahme: 6-, 12- und 24-stündige Summen meldet kaum
eine Station stündlich, sie stehen nur in den Hauptterminen. Je Summenzeitraum
gilt deshalb die NEUESTE Meldung, die ihn enthält — mit ihrer eigenen Zeit,
damit die Anzeige „24 h bis 06 UTC" sagen kann statt eine 13-UTC-Summe
vorzutäuschen.

DREI FALLEN, alle gemessen:
  * DIE VORLAGEN WECHSELN (je Wetterdienst andere Abfolgen, ~65 Varianten):
    Ränge wie `#2#totalPrecipitation…` bedeuten in jeder Vorlage etwas anderes.
    Gelesen wird deshalb der Reihe nach, und der Zeitraum einer Summe oder
    Böe ist der unmittelbar VORANGEHENDE `timePeriod` — in Stunden ODER
    Minuten, die Einheit steht am Schlüssel.
  * MEHRERE STATIONEN JE MELDUNG (Subsets), unkomprimiert hintereinander oder
    komprimiert als Feld je Schlüssel: beide Formen werden gelesen.
  * ~0,2 % der Meldungen sind kaputt (`WrongLengthError`) — die Datei wird
    danach nicht abgebrochen, nur die Meldung übersprungen. Eine kaputte
    Meldung, an der der Leser die Spur verliert, beendet die Datei.

Dekodierte Dateien landen in `.cache/synop/` (im Deploy über den
Actions-Cache): ein stündlicher Lauf dekodiert nur die neuen.

  python3 scripts/synop-ingest.py
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from nwp_common import http_get  # noqa: E402
import metar_obs  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'public' / 'synop'
CACHE_DIR = ROOT / '.cache' / 'synop'
BASE = 'https://opendata.dwd.de/weather/weather_reports/synoptic/international/'

WINDOW_H = 6        # neueste Meldung je Station aus diesem Fenster
RR_WINDOW_H = 26    # Niederschlagssummen dürfen älter sein (24-h-Summe von 06 UTC)
FILES_H = 27        # so weit zurück werden Dateien geholt
RR_PERIODS = (1, 3, 6, 12, 24)
MISSING_INT = 2147483647


def ok(v):
    """Fehlwert → None (eccodes meldet -1e100 bzw. 2^31-1)."""
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or abs(f) > 1e90 or v == MISSING_INT:
        return None
    return f


def iso(dt: datetime) -> str:
    return dt.strftime('%Y-%m-%dT%H:%MZ')


def decode_message(h, eccodes) -> list[dict]:
    """Eine BUFR-Meldung → Liste von Stationsmeldungen (eine je Subset)."""
    n = int(eccodes.codes_get(h, 'numberOfSubsets'))
    compressed = int(eccodes.codes_get(h, 'compressedData')) == 1
    eccodes.codes_set(h, 'unpack', 1)

    # Komprimiert: EIN Durchlauf, jeder Wert ist ein Feld über die Subsets.
    # Unkomprimiert: die Subsets stehen hintereinander, ein neues beginnt mit
    # `blockNumber`.
    states = [dict() for _ in range(n)] if compressed else []
    period = [None] * (n if compressed else 1)  # letzter timePeriod (h)
    cur = -1

    def values(name):
        try:
            a = eccodes.codes_get_array(h, name)
        except Exception:
            return None
        a = list(a)
        if compressed:
            return a if len(a) == n else [a[0]] * n
        return a[:1]

    it = eccodes.codes_bufr_keys_iterator_new(h)
    try:
        while eccodes.codes_bufr_keys_iterator_next(it):
            name = eccodes.codes_bufr_keys_iterator_get_name(it)
            base = name.split('#')[-1]
            if base not in WANTED:
                continue
            if not compressed and base == 'blockNumber':
                states.append({})
                cur = len(states) - 1
                period[0] = None
            if not compressed and cur < 0:
                continue
            vals = values(name)
            if vals is None:
                continue
            if base == 'timePeriod':
                try:
                    unit = eccodes.codes_get(h, name + '->units')
                except Exception:
                    unit = 'h'
                scale = 1 / 60 if unit.startswith('min') else 1 / 3600 if unit == 's' else 1
                for i, v in enumerate(vals):
                    f = ok(v)
                    period[i] = None if f is None else abs(f) * scale
                continue
            targets = range(n) if compressed else [cur]
            for i, v in zip(targets, vals):
                s = states[i]
                p = period[i if compressed else 0]
                if base == 'stationOrSiteName':
                    if 'name' not in s and isinstance(v, str) and v.strip():
                        s['name'] = v.strip()
                    continue
                f = ok(v)
                if f is None:
                    continue
                if base == 'totalPrecipitationOrTotalWaterEquivalent':
                    if p and round(p) in RR_PERIODS and abs(p - round(p)) < 0.01:
                        s.setdefault('rr', {}).setdefault(int(round(p)), f)
                elif base == 'totalPrecipitationPast24Hours':
                    s.setdefault('rr', {}).setdefault(24, f)
                elif base == 'maximumWindGustSpeed':
                    if p:
                        s.setdefault('gusts', []).append((p, f))
                elif base not in s:
                    s[base] = f
    finally:
        eccodes.codes_bufr_keys_iterator_delete(it)

    out = []
    for s in states:
        try:
            blk, st = int(s['blockNumber']), int(s['stationNumber'])
            t = datetime(int(s['year']), int(s['month']), int(s['day']), int(s['hour']),
                         int(s.get('minute', 0)), tzinfo=timezone.utc)
            lat, lon = s['latitude'], s['longitude']
        except (KeyError, ValueError):
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        r: dict = {'id': f'{blk:02d}{st:03d}', 't': iso(t), 'lat': round(lat, 3), 'lon': round(lon, 3)}
        if 'name' in s:
            r['name'] = s['name']
        z = s.get('heightOfStationGroundAboveMeanSeaLevel', s.get('heightOfStation'))
        if z is not None:
            r['z'] = round(z)
        T = s.get('airTemperature')
        if T is not None and 190 < T < 340:
            r['T'] = round(T - 273.15, 1)
        Td = s.get('dewpointTemperature')
        if Td is not None and 180 < Td < 320:
            r['Td'] = round(Td - 273.15, 1)
        p = s.get('pressureReducedToMeanSeaLevel')
        if p is not None and 85000 < p < 110000:
            r['p'] = round(p / 100, 1)
        if s.get('windSpeed') is not None and s['windSpeed'] < 100:
            r['ff'] = round(s['windSpeed'], 1)
            if s.get('windDirection') is not None and 0 <= s['windDirection'] <= 360:
                r['dd'] = round(s['windDirection'])
        if s.get('gusts'):
            # Böe der LETZTEN STUNDE bevorzugt (sonst der Zeitraum, der einer
            # Stunde am nächsten kommt): 10-min-Böen sind kleiner, 6-h-Böen
            # sagen über den Moment nichts.
            gp, gv = min(s['gusts'], key=lambda g: abs(g[0] - 1))
            if gv < 120:
                r['fx'] = round(gv, 1)
                r['fxh'] = round(gp, 2)
        ww = s.get('presentWeather')
        if ww is not None and 0 <= ww <= 199:
            r['ww'] = int(ww)
        n_ = s.get('cloudCoverTotal')
        if n_ is not None and 0 <= n_ <= 100:
            r['N'] = round(n_)
        vv = s.get('horizontalVisibility')
        if vv is not None and 0 <= vv <= 100000:
            r['vv'] = round(vv)
        sd = s.get('totalSnowDepth')
        if sd is not None and 0 <= sd <= 30:
            r['sd'] = round(sd * 100)
        rr = s.get('rr')
        if rr:
            # Negativ = „Spuren" (Code -0.1 kg/m²) → 0
            r['rr'] = {k: max(0.0, round(v, 1)) for k, v in rr.items() if v < 2000}
        out.append(r)
    return out


WANTED = {
    'blockNumber', 'stationNumber', 'stationOrSiteName', 'latitude', 'longitude',
    'heightOfStationGroundAboveMeanSeaLevel', 'heightOfStation',
    'year', 'month', 'day', 'hour', 'minute',
    'airTemperature', 'dewpointTemperature', 'pressureReducedToMeanSeaLevel',
    'windDirection', 'windSpeed', 'maximumWindGustSpeed', 'timePeriod',
    'presentWeather', 'cloudCoverTotal', 'horizontalVisibility', 'totalSnowDepth',
    'totalPrecipitationOrTotalWaterEquivalent', 'totalPrecipitationPast24Hours',
}


def decode_file(path: str) -> list[dict]:
    import eccodes

    found: list[dict] = []
    with open(path, 'rb') as fh:
        while True:
            try:
                h = eccodes.codes_bufr_new_from_file(fh)
            except Exception:
                break  # Spur verloren — Rest der Datei ist nicht lesbar
            if h is None:
                break
            try:
                found.extend(decode_message(h, eccodes))
            except Exception:
                pass  # kaputte Meldung (WrongLengthError u. ä.)
            finally:
                eccodes.codes_release(h)
    return found


def file_time(name: str) -> datetime | None:
    m = re.search(r'_C_EDZW_(\d{14})_', name)
    return datetime.strptime(m[1], '%Y%m%d%H%M%S').replace(tzinfo=timezone.utc) if m else None


METAR_STATE = ROOT / '.cache' / 'metar-rr' / 'state.json'
METAR_MAX_AGE_H = 3


def add_metars(stations: list[dict], now: datetime) -> int:
    """METAR-Stationen dort ergänzen, wo keine SYNOP-Station steht (`metar_obs`).
    Ein Ausfall des AWC kostet nur die METAR, nie die SYNOP-Ebene."""
    try:
        parsed = metar_obs.parse_metars(http_get(metar_obs.METAR_URL))
    except Exception as e:  # noqa: BLE001
        print(f'METAR: nicht ladbar ({e}) — nur SYNOP', file=sys.stderr)
        return 0
    try:
        names = metar_obs.station_names(http_get(metar_obs.STATIONS_URL))
    except Exception:  # noqa: BLE001
        names = {}
    state = json.loads(METAR_STATE.read_text()) if METAR_STATE.exists() else {}
    state = metar_obs.merge_state(state, parsed, now)
    METAR_STATE.parent.mkdir(parents=True, exist_ok=True)
    METAR_STATE.write_text(json.dumps(state, separators=(',', ':')))

    cutoff = iso(now - timedelta(hours=METAR_MAX_AGE_H))
    synop_ids = {s['id'] for s in stations}
    fresh = []
    for s, _ in parsed:
        if s['t'] < cutoff:
            continue
        name, wmo = names.get(s['id'], ('', None))
        if wmo and wmo in synop_ids:
            continue  # dieselbe Station meldet auch SYNOP
        if name:
            s['name'] = name
        e = state.get(s['id'], {})
        if e.get('rr'):
            s['rr'] = e['rr']
        if e.get('sd') and 'sd' not in s:
            s['sd'] = e['sd'][0]
        fresh.append(s)
    extra = metar_obs.without_synop_neighbour(fresh, stations)
    stations.extend(extra)
    return len(extra)


def main() -> int:
    now = datetime.now(timezone.utc)
    listing = http_get(BASE).decode('utf-8', 'replace')
    names = sorted(set(re.findall(r'href="(Z__C_EDZW_[^"]+\.bin)"', listing)))
    names = [n for n in names if (ft := file_time(n)) and ft > now - timedelta(hours=FILES_H)]
    if not names:
        print('SYNOP: Verzeichnis beim DWD leer oder unlesbar.', file=sys.stderr)
        return 1
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    have = {f.stem for f in CACHE_DIR.glob('*.json')}
    new = [n for n in names if n[:-4] not in have]

    tmp = CACHE_DIR / 'bufr-tmp'
    tmp.mkdir(exist_ok=True)

    def fetch(name: str) -> Path | None:
        try:
            target = tmp / name
            target.write_bytes(http_get(BASE + name))
            return target
        except Exception:
            return None

    with ThreadPoolExecutor(8) as ex:
        paths = [x for x in ex.map(fetch, new) if x]
    failed = len(new) - len(paths)
    with ProcessPoolExecutor(os.cpu_count() or 2) as ex:
        for path, found in zip(paths, ex.map(decode_file, map(str, paths), chunksize=4)):
            (CACHE_DIR / (path.stem + '.json')).write_text(json.dumps(found, separators=(',', ':')))
    shutil.rmtree(tmp, ignore_errors=True)

    keep = {n[:-4] for n in names}
    for f in CACHE_DIR.glob('*.json'):
        if f.stem not in keep:
            f.unlink()

    cutoff = iso(now - timedelta(hours=WINDOW_H))
    rr_cutoff = iso(now - timedelta(hours=RR_WINDOW_H))
    future = iso(now + timedelta(minutes=30))
    latest: dict[str, dict] = {}
    rr: dict[str, dict[int, tuple[str, float]]] = {}
    meta: dict[str, dict] = {}
    for f in sorted(CACHE_DIR.glob('*.json')):
        for r in json.loads(f.read_text()):
            t = r['t']
            if t > future:
                continue  # falsche Zeit in der Meldung
            sid = r['id']
            if 'name' in r or 'z' in r:
                m = meta.setdefault(sid, {})
                m.setdefault('name', r.get('name'))
                m.setdefault('z', r.get('z'))
            if t >= rr_cutoff:
                for k, v in (r.get('rr') or {}).items():
                    k = int(k)
                    old = rr.setdefault(sid, {}).get(k)
                    if old is None or t > old[0]:
                        rr[sid][k] = (t, v)
            if t < cutoff:
                continue
            # Neuere Meldung gewinnt; bei gleicher Zeit die mit mehr Werten
            # (Korrekturen und Teilmeldungen desselben Termins)
            old = latest.get(sid)
            if old is None or t > old['t'] or (t == old['t'] and len(r) > len(old)):
                latest[sid] = r

    stations = []
    for sid, r in latest.items():
        s = {k: v for k, v in r.items() if k != 'rr'}
        m = meta.get(sid, {})
        if 'name' not in s and m.get('name'):
            s['name'] = m['name']
        if 'z' not in s and m.get('z') is not None:
            s['z'] = m['z']
        if sid in rr:
            s['rr'] = {str(k): [v, t] for k, (t, v) in sorted(rr[sid].items())}
        stations.append(s)
    n_synop = len(stations)
    n_metar = add_metars(stations, now)
    stations.sort(key=lambda s: s['id'])

    if n_synop < 300:
        print(f'SYNOP: nur {n_synop} Stationen — Quelle prüfen, nichts geschrieben.', file=sys.stderr)
        return 1
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = {
        'generated': iso(now),
        'source': 'Deutscher Wetterdienst, Open Data (GTS-SYNOP-Meldungen, BUFR); METAR: NOAA Aviation Weather Center',
        'stations': stations,
    }
    (OUT_DIR / 'latest.json').write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')))
    newest = max(s['t'] for s in stations)
    print(f'SYNOP: {n_synop} Stationen + {n_metar} METAR-Stationen ohne SYNOP in der Nähe, neueste Meldung {newest} '
          f'({len(new)} neue BUFR-Dateien, {failed} nicht ladbar, {len(names)} im Fenster)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
