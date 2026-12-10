"""METAR → Stationsmeldungen in der Form der SYNOP-Ebene (`synop-ingest.py`).

WARUM: die USA und Kanada melden praktisch KEIN SYNOP (gemessen 2026-12-10:
~20 Stationen in ganz Nordamerika), ihre Wetterbeobachtung läuft über die
METAR der Flugplätze. Für die Stationsebene im Globus werden deshalb die
METAR dazugenommen — überall dort, wo keine SYNOP-Station in der Nähe steht.

QUELLE: Aviation Weather Center (NOAA), `data/cache/metars.cache.csv.gz` —
je Station die NEUESTE Meldung weltweit (~5.300 Stationen, ~1,5 h Fenster,
bereits zerlegt), Namen aus `stations.cache.json.gz`. Die Daten-API taugt
dafür nicht: sie gibt höchstens 400 Meldungen je Abruf zurück.

NIEDERSCHLAG steht nur in den Bemerkungen (RMK) der nordamerikanischen
METAR und nur zu bestimmten Terminen: `Prrrr` stündlich, `6RRRR` um
03/09/15/21 UTC über 3 h und um 00/06/12/18 über 6 h, `7RRRR` um 12 UTC über
24 h, `4/sss` die Schneehöhe — jeweils in Hundertstel Zoll bzw. Zoll. Weil die
Sammeldatei nur die neueste Meldung hält, merkt sich der Ingest diese Werte
von Lauf zu Lauf (`state`), sonst wären die 6- und 24-h-Summen eine Stunde
nach dem Termin wieder weg. Die Meldung zur vollen Stunde geht in den USA
um :51–:56 der Vorstunde hinaus und gilt für die volle Stunde danach.
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import math
import re
from datetime import datetime, timedelta, timezone

METAR_URL = 'https://aviationweather.gov/data/cache/metars.cache.csv.gz'
STATIONS_URL = 'https://aviationweather.gov/data/cache/stations.cache.json.gz'

KT = 0.514444
SM = 1609.344
INCH_MM = 25.4

# Bedeckung je Schicht in % — die höchste Schicht zählt (wie SYNOP N)
COVER = {'SKC': 0, 'CLR': 0, 'NCD': 0, 'NSC': 0, 'CAVOK': 0, 'FEW': 25, 'SCT': 50, 'BKN': 75, 'OVC': 100, 'OVX': 100, 'VV': 100}


def _f(v: str | None) -> float | None:
    if v is None:
        return None
    v = v.strip().rstrip('+')
    if not v:
        return None
    try:
        return float(v)
    except ValueError:
        return None


def iso(dt: datetime) -> str:
    return dt.strftime('%Y-%m-%dT%H:%MZ')


def nominal_hour(t: datetime) -> datetime:
    """Termin der Meldung: ab Minute 45 die nächste volle Stunde (US-Routine um :53)."""
    base = t.replace(minute=0, second=0, microsecond=0)
    return base + timedelta(hours=1) if t.minute >= 45 else base


def metar_ww(wx: str) -> int | None:
    """METAR-Wettergruppe → Wetterschlüssel nach Tafel 4677 (Beobachter)."""
    if not wx:
        return None
    groups = wx.split()
    here = [g for g in groups if not g.startswith('VC')]
    vic = [g for g in groups if g.startswith('VC')]
    s = ' '.join(here)

    def inten(g: str, light: int, mod: int, heavy: int) -> int:
        return heavy if g.startswith('+') else light if g.startswith('-') else mod

    for g in here:
        if 'TS' in g:
            hail = 'GR' in g or 'GS' in g
            heavy = g.startswith('+')
            return (99 if heavy else 96) if hail else (97 if heavy else 95)
    for g in here:
        if 'FZRA' in g:
            return inten(g, 66, 67, 67)
        if 'FZDZ' in g:
            return inten(g, 56, 57, 57)
    for g in here:
        if g.lstrip('+-').startswith('SH'):
            if 'GR' in g or 'GS' in g:
                return 87 if 'GS' in g else 89
            if 'SN' in g and 'RA' in g:
                return inten(g, 83, 84, 84)
            if 'SN' in g:
                return inten(g, 85, 86, 86)
            return inten(g, 80, 81, 82)
    for g in here:
        core = g.lstrip('+-')
        if 'RA' in core and 'SN' in core:
            return inten(g, 68, 69, 69)
        if core.startswith('BLSN') or core.startswith('DRSN'):
            return 38 if core.startswith('BLSN') else 36
        if 'SN' in core:
            return inten(g, 71, 73, 75)
        if 'RA' in core:
            return inten(g, 61, 63, 65)
        if 'DZ' in core:
            return inten(g, 51, 53, 55)
        if 'PL' in core:
            return 79
        if 'SG' in core:
            return 77
        if 'IC' in core:
            return 76
        if 'GR' in core or 'GS' in core:
            return 89
        if 'UP' in core:
            return 61
    if 'FC' in s:
        return 19
    if 'SQ' in s:
        return 18
    if 'FZFG' in s:
        return 49
    if 'FG' in s:
        return 45
    if 'DS' in s or 'SS' in s:
        return 31
    if 'DU' in s or 'SA' in s:
        return 6
    if 'BR' in s:
        return 10
    if 'FU' in s:
        return 4
    if 'HZ' in s:
        return 5
    if any('TS' in g for g in vic):
        return 17
    if any('SH' in g for g in vic):
        return 16
    return None


def rmk_values(raw: str, t: datetime) -> dict:
    """Niederschlag (mm, je Zeitraum mit Endtermin) und Schneehöhe (cm) aus den Bemerkungen."""
    out: dict = {}
    if ' RMK ' not in raw:
        return out
    rmk = raw.split(' RMK ', 1)[1].rstrip('=').split()
    h = nominal_hour(t)
    end = iso(h)
    rr: dict[int, list] = {}
    for g in rmk:
        if m := re.fullmatch(r'P(\d{4})', g):
            rr[1] = [round(int(m[1]) * 0.01 * INCH_MM, 1), end]
        elif m := re.fullmatch(r'6(\d{4})', g):
            if h.hour % 3 == 0:
                rr[6 if h.hour % 6 == 0 else 3] = [round(int(m[1]) * 0.01 * INCH_MM, 1), end]
        elif m := re.fullmatch(r'7(\d{4})', g):
            rr[24] = [round(int(m[1]) * 0.01 * INCH_MM, 1), end]
        elif m := re.fullmatch(r'4/(\d{3})', g):
            out['sd'] = [round(int(m[1]) * 2.54), end]
    if rr:
        out['rr'] = rr
    return out


def parse_metars(csv_bytes: bytes) -> list[tuple[dict, dict]]:
    """CSV der Sammeldatei → (Stationsmeldung, Bemerkungswerte) je Station."""
    text = gzip.decompress(csv_bytes).decode('utf-8', 'replace')
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return []
    head = rows[0]
    ix = {n: i for i, n in reversed(list(enumerate(head)))}  # erstes Vorkommen
    sky_idx = [i for i, n in enumerate(head) if n == 'sky_cover']

    def col(r, name):
        i = ix.get(name)
        return r[i] if i is not None and i < len(r) else ''

    out = []
    for r in rows[1:]:
        if len(r) < 10:
            continue
        sid = col(r, 'station_id').strip()
        lat, lon = _f(col(r, 'latitude')), _f(col(r, 'longitude'))
        try:
            t = datetime.strptime(col(r, 'observation_time')[:16], '%Y-%m-%dT%H:%M').replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if not sid or lat is None or lon is None:
            continue
        s: dict = {'id': sid, 't': iso(t), 'lat': round(lat, 3), 'lon': round(lon, 3), 'src': 'metar'}
        z = _f(col(r, 'elevation_m'))
        if z is not None:
            s['z'] = round(z)
        T, Td = _f(col(r, 'temp_c')), _f(col(r, 'dewpoint_c'))
        if T is not None and -90 < T < 60:
            s['T'] = round(T, 1)
        if Td is not None and -90 < Td < 40:
            s['Td'] = round(Td, 1)
        p = _f(col(r, 'sea_level_pressure_mb'))
        if p is not None and 850 < p < 1100:
            s['p'] = round(p, 1)
        ff = _f(col(r, 'wind_speed_kt'))
        if ff is not None and ff < 200:
            s['ff'] = round(ff * KT, 1)
            dd = _f(col(r, 'wind_dir_degrees'))  # „VRB" ergibt None
            if dd is not None and 0 <= dd <= 360 and ff > 0:
                s['dd'] = round(dd)
        fx = _f(col(r, 'wind_gust_kt'))
        if fx is not None and fx < 250:
            s['fx'] = round(fx * KT, 1)
            s['fxh'] = 0.17  # METAR-Böe: die letzten 10 Minuten
        vv = _f(col(r, 'visibility_statute_mi'))
        if vv is not None:
            s['vv'] = round(min(vv * SM, 100000))
        ww = metar_ww(col(r, 'wx_string'))
        if ww is not None:
            s['ww'] = ww
        covers = [COVER.get(r[i].strip()) for i in sky_idx if i < len(r) and r[i].strip()]
        covers = [c for c in covers if c is not None]
        raw = col(r, 'raw_text')
        if 'CAVOK' in raw:
            covers.append(0)
        if covers:
            s['N'] = max(covers)
        out.append((s, rmk_values(raw, t)))
    return out


def merge_state(state: dict, parsed: list[tuple[dict, dict]], now: datetime, keep_h: float = 26) -> dict:
    """Bemerkungswerte über die Läufe sammeln: je Station und Zeitraum der neueste, nicht älter als `keep_h`."""
    cutoff = iso(now - timedelta(hours=keep_h))
    new: dict = {}
    for sid, e in state.items():
        rr = {k: v for k, v in (e.get('rr') or {}).items() if v[1] >= cutoff}
        sd = e.get('sd') if e.get('sd') and e['sd'][1] >= cutoff else None
        if rr or sd:
            new[sid] = {**({'rr': rr} if rr else {}), **({'sd': sd} if sd else {})}
    for s, extra in parsed:
        if not extra:
            continue
        e = new.setdefault(s['id'], {})
        for k, v in (extra.get('rr') or {}).items():
            k = str(k)
            old = (e.get('rr') or {}).get(k)
            if old is None or v[1] >= old[1]:
                e.setdefault('rr', {})[k] = v
        if extra.get('sd') and (not e.get('sd') or extra['sd'][1] >= e['sd'][1]):
            e['sd'] = extra['sd']
    return new


def station_names(json_gz: bytes) -> dict[str, tuple[str, str | None]]:
    """ICAO → (Name, WMO-Kennung)."""
    out = {}
    for st in json.loads(gzip.decompress(json_gz)):
        icao = st.get('icaoId')
        if icao:
            out[icao] = ((st.get('site') or '').strip(), st.get('wmoId'))
    return out


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = math.pi / 180
    a = math.sin((lat2 - lat1) * r / 2) ** 2 + math.cos(lat1 * r) * math.cos(lat2 * r) * math.sin((lon2 - lon1) * r / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(a)))


def without_synop_neighbour(metars: list[dict], synop: list[dict], radius_km: float = 15) -> list[dict]:
    """Nur METAR-Stationen ohne SYNOP-Station im Umkreis — sonst stünde derselbe Ort doppelt da."""
    cells: dict[tuple[int, int], list[dict]] = {}
    for s in synop:
        cells.setdefault((math.floor(s['lat']), math.floor(s['lon'])), []).append(s)
    out = []
    for m in metars:
        ci, cj = math.floor(m['lat']), math.floor(m['lon'])
        near = False
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for s in cells.get((ci + di, (cj + dj + 180) % 360 - 180), ()):
                    if km(m['lat'], m['lon'], s['lat'], s['lon']) < radius_km:
                        near = True
                        break
                if near:
                    break
            if near:
                break
        if not near:
            out.append(m)
    return out
