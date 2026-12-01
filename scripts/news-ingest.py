#!/usr/bin/env python3
"""Wetternews: aktuelle Extremereignisse für die Modellkarten → public/news/events.json.

Zwei Quellen, beide ohne neuen Modellabruf bzw. ohne Konto:

* VORHERSAGE — die Felder des ECMWF-IFS-0,25°-Laufs, die der Deploy ohnehin
  erzeugt (`public/nwp/ecmwf-ifs/<lauf>/<größe>/<schritt>.webp`, Wertebilder,
  dekodiert wie im Browser). Gelesen werden die FERTIGEN Bilder, nicht der
  Ingest: so geht es auch, wenn der Lauf aus dem Actions-Cache kommt. Je
  UTC-Tag der nächsten fünf Tage: Regensumme, Neuschnee, Spitzenböe, Tmax,
  Tmin, tiefster Bodendruck — gegen FESTE Schwellen (`HAZARDS`). Eine
  Einordnung gegen die Klimatologie (ERA5) ist der geplante zweite Schritt;
  bis dahin ist „extrem" absolut gemeint, und eine Kältemeldung aus Jakutien
  im Januar ist entsprechend weniger besonders, als sie klingt.
* MELDUNGEN — GDACS (UN/EU-Katastrophenwarnsystem, gdacs.org): tropische
  Wirbelstürme, Überschwemmungen, Dürren, Waldbrände. Erdbeben und Vulkane
  bleiben draussen, es sind Wetternews.

Texte sind REGELBASIERT und deutsch: Zahl, Ort, Tag — nichts, was nicht in
den Daten steht. Orte aus Natural Earth (`scripts/data/news-places.json`,
`scripts/build-news-places.py`).

  python3 scripts/news-ingest.py              Vorhersage + GDACS
  python3 scripts/news-ingest.py --no-gdacs   nur Vorhersage (offline)
"""

import argparse
import json
import math
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
NWP = ROOT / 'public' / 'nwp' / 'ecmwf-ifs'
OUT = ROOT / 'public' / 'news' / 'events.json'
PLACES = Path(__file__).resolve().parent / 'data' / 'news-places.json'
LAND = Path(__file__).resolve().parent / 'data' / 'news-land.png'

DAYS = 5  # wie weit voraus (Tage ab Laufbeginn)
MIN_WINDOW_H = 12  # kürzere Reste eines angebrochenen Tages zählen nicht
SEPARATION_KM = 700  # zwei Meldungen derselben Art liegen mindestens so weit auseinander
PER_DAY = 10  # höchstens so viele Meldungen je Art und Tag
MAX_FORECAST = 30  # höchstens so viele Vorhersage-Meldungen insgesamt
INHABITED_KM = 300  # Land-Ereignisse nur, wo im Umkreis ein Ort liegt (kein Inlandeis, keine Wüstenmitte)
LOW_KM = 1000  # Sturmtiefs nur so nah an einem grösseren Ort — sonst meldete das Südpolarmeer täglich
SOUTH_LIMIT = -60  # südlich davon nichts: Antarktis und ihre Stationen sind keine Wetternews
# Tiefs ziehen am Tag weit: derselbe Wirbel am Folgetag liegt oft >1000 km weiter
TRACK_KM = {'low': 1800}
PLACE_KM = 250  # näher als das: „bei <Ort>"

# Feste Schwellen (Stufe 1, 2, 3). `sign` −1: kleiner ist extremer.
HAZARDS = {
    'rain': {'levels': (100, 150, 250), 'sign': 1, 'unit': 'mm', 'layer': 'precipsum'},
    'snow': {'levels': (40, 70, 100), 'sign': 1, 'unit': 'cm', 'layer': 'newsnow'},
    'wind': {'levels': (110, 130, 150), 'sign': 1, 'unit': 'km/h', 'layer': 'gust'},
    'heat': {'levels': (40, 44, 48), 'sign': 1, 'unit': '°C', 'layer': 't2m'},
    'cold': {'levels': (-40, -45, -50), 'sign': -1, 'unit': '°C', 'layer': 't2m'},
    'low': {'levels': (960, 950, 940), 'sign': -1, 'unit': 'hPa', 'layer': 'msl'},
}

GDACS_URL = (
    'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH'
    '?eventlist=TC;FL;DR;WF&alertlevel=Green;Orange;Red&fromdate={fr}&todate={to}&pagesize=100&pagenumber={page}'
)
GDACS_HAZARD = {'TC': 'cyclone', 'FL': 'flood', 'DR': 'drought', 'WF': 'fire'}
GDACS_LEVEL = {'Green': 1, 'Orange': 2, 'Red': 3}


# --- Felder -------------------------------------------------------------------

def load_field(rid: str, var: str, step: int, spec: dict) -> np.ndarray:
    """Wertebild → Werte (NaN = kein Wert), wie `decodeField` im Browser."""
    rgb = np.asarray(Image.open(NWP / rid / var / f'{step:03d}.webp').convert('RGB'))
    code = rgb[..., 0].astype(np.int32) * 256 + rgb[..., 1]
    return np.where(code > 0, spec['lo'] + (code - 1) * spec['step'], np.nan).astype(np.float32)


def haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dp, dl = p2 - p1, np.radians(np.asarray(lon2) - lon1)
    a = np.sin(dp / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    return 6371.0 * 2 * np.arcsin(np.sqrt(np.clip(a, 0, 1)))


def near_mask(grid: dict, lats: np.ndarray, lons: np.ndarray, places: list, radius_km: float) -> np.ndarray:
    """Gitterzellen mit einem Ort im Umkreis (Ortsliste als Bewohnt-Maske)."""
    ni, nj, lon0, lat0, dlon, dlat = grid['ni'], grid['nj'], grid['lon0'], grid['lat0'], grid['dlon'], grid['dlat']
    mask = np.zeros((nj, ni), bool)
    rlat = radius_km / 111.0
    for _, plat, plon, _, _ in places:
        j0 = int(max(0, math.floor((plat + rlat - lat0) / dlat)))
        j1 = int(min(nj - 1, math.ceil((plat - rlat - lat0) / dlat)))
        rlon = min(180.0, rlat / max(0.05, math.cos(math.radians(plat))))
        i0 = math.floor((plon - rlon - lon0) / dlon)
        i1 = math.ceil((plon + rlon - lon0) / dlon)
        ii = np.arange(i0, i1 + 1) % ni
        jj = np.arange(j0, j1 + 1)
        d = haversine_km(plat, plon, lats[jj][:, None], lons[ii][None, :])
        sub = mask[np.ix_(jj, ii)]
        mask[np.ix_(jj, ii)] = sub | (d <= radius_km)
    return mask


def pick_maxima(values: np.ndarray, ok: np.ndarray, lats, lons, sign: int, limit: int) -> list[tuple[float, float, float]]:
    """Stärkste Zellen über der Schwelle, je SEPARATION_KM nur eine (gierig)."""
    idx = np.flatnonzero(ok)
    if idx.size == 0:
        return []
    order = idx[np.argsort(-sign * values.flat[idx])]
    ni = values.shape[1]
    picked: list[tuple[float, float, float]] = []
    for k in order:
        lat, lon = float(lats[k // ni]), float(lons[k % ni])
        if any(haversine_km(lat, lon, a, b) < SEPARATION_KM for _, a, b in picked):
            continue
        picked.append((float(values.flat[k]), lat, lon))
        if len(picked) >= limit:
            break
    return picked


# --- Orte ---------------------------------------------------------------------

def ocean_name(lat: float, lon: float) -> str:
    """Grobe Meeresnamen für Ereignisse fern jedes Ortes."""
    if 30 <= lat <= 46 and -6 <= lon <= 36:
        return 'Mittelmeer'
    if lat >= 66:
        return 'Nordpolarmeer'
    if lat <= -55:
        return 'Südpolarmeer'
    north = lat >= 0
    if -70 <= lon <= 20 or (north and -100 <= lon < -70 and lat >= 15):
        return 'Nordatlantik' if north else 'Südatlantik'
    if 20 < lon < 120 and lat < 30:
        return 'Indischer Ozean'
    return 'Nordpazifik' if north else 'Südpazifik'


class Namer:
    def __init__(self, data: dict):
        self.places = [p for p in data['places'] if p[1] >= SOUTH_LIMIT]
        self.countries = data['countries']
        self.plat = np.array([p[1] for p in self.places])
        self.plon = np.array([p[2] for p in self.places])
        # Grössere Orte gewinnen gegen ein Dorf direkt daneben: Distanz in km
        # minus ein Bonus nach Einwohnern (bis 120 km bei Millionenstädten)
        self.bonus = np.array([min(120.0, 25.0 * math.log10(max(p[3], 1000) / 1000)) for p in self.places])

    def country(self, iso3: str) -> str:
        return self.countries.get(iso3, iso3)

    def name(self, lat: float, lon: float, land: bool) -> dict:
        d = haversine_km(lat, lon, self.plat, self.plon)
        near = int(np.argmin(d))
        dist = float(d[near])
        country = self.country(self.places[near][4])
        if dist <= PLACE_KM:
            best = int(np.argmin(np.where(d <= PLACE_KM, d - self.bonus, np.inf)))
            p = self.places[best]
            return {'place': p[0], 'country': self.country(p[4]), 'distKm': round(float(d[best]))}
        if land:
            # Ohne Ort in der Nähe, aber an Land: nicht „Südpazifik" für das australische Outback
            return {'place': 'Landesinneres', 'country': country, 'distKm': round(dist)}
        if dist <= 800:
            return {'place': ocean_name(lat, lon), 'country': country, 'offshore': True, 'distKm': round(dist)}
        return {'place': ocean_name(lat, lon), 'country': None, 'offshore': True, 'distKm': round(dist)}


# --- Texte --------------------------------------------------------------------

def fmt(v: float, unit: str) -> str:
    n = f'{v:.0f}'.replace('-', '−')
    return f'{n} {unit}' if unit != '°C' else f'{n} °C'


def where(loc: dict) -> str:
    if loc.get('offshore'):
        return f"{loc['place']} vor {loc['country']}" if loc['country'] else loc['place']
    return f"{loc['place']} ({loc['country']})"


def wind_word(v: float) -> str:
    return 'Orkanböen' if v >= 118 else 'orkanartige Böen' if v >= 103 else 'schwere Sturmböen'


def headline(hazard: str, v: float, loc: dict) -> tuple[str, str]:
    """(Schlagzeile, Kategorie)"""
    w = where(loc)
    if hazard == 'rain':
        return f'{w}: bis {fmt(v, "mm")} Regen in 24 Stunden', 'Starkregen'
    if hazard == 'snow':
        return f'{w}: bis {fmt(v, "cm")} Neuschnee in 24 Stunden', 'Schnee'
    if hazard == 'wind':
        return f'{w}: {wind_word(v)} bis {fmt(v, "km/h")}', 'Sturm'
    if hazard == 'heat':
        return f'{w}: Hitze bis {fmt(v, "°C")}', 'Hitze'
    if hazard == 'cold':
        return f'{w}: Kälte bis {fmt(v, "°C")}', 'Kälte'
    if hazard == 'low':
        return f'Sturmtief {w}: Kerndruck {fmt(v, "hPa")}', 'Sturmtief'
    raise ValueError(hazard)


def level_of(hazard: str, v: float) -> int:
    h = HAZARDS[hazard]
    return sum(1 for t in h['levels'] if h['sign'] * v >= h['sign'] * t)


def score_of(hazard: str, v: float) -> float:
    """Wie weit über Stufe 1, in Stufen gemessen — vergleichbar über die Arten."""
    a, b, _ = HAZARDS[hazard]['levels']
    return 1.0 + (v - a) / (b - a)


# --- Vorhersage ---------------------------------------------------------------

def forecast_events(namer: Namer) -> tuple[list[dict], dict]:
    meta = json.loads((NWP / 'meta.json').read_text())
    rid, grid, V = meta['runId'], meta['grid'], meta['variables']
    run = datetime.strptime(meta['run'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    lats = grid['lat0'] + grid['dlat'] * np.arange(grid['nj'])
    lons = grid['lon0'] + grid['dlon'] * np.arange(grid['ni'])
    if not grid.get('global'):
        raise SystemExit('erwartet das globale IFS-Gitter')

    def steps(var):
        return set(V[var]['steps']) if var in V else set()

    cache: dict = {}

    def field(var, step):
        if step == 0 and var in ('precipsum', 'newsnow'):
            return np.zeros((grid['nj'], grid['ni']), np.float32)
        key = (var, step)
        if key not in cache:
            cache[key] = load_field(rid, var, step, V[var])
        return cache[key]

    land = np.asarray(Image.open(LAND)).astype(bool)
    if land.shape != (grid['nj'], grid['ni']):
        raise SystemExit(f'Landmaske {land.shape} passt nicht zum Gitter — build-news-places.py anpassen')
    south = (lats >= SOUTH_LIMIT)[:, None]
    inhabited = near_mask(grid, lats, lons, namer.places, INHABITED_KM) & south
    coastal = near_mask(grid, lats, lons, namer.places, 150)
    big = [p for p in namer.places if p[3] >= 100_000]
    allowed = {
        'rain': inhabited & land,
        'snow': inhabited & land,
        'heat': inhabited & land,
        'cold': inhabited & land,
        # Sturm auch auf See, aber nur nahe einer Küste mit Ort
        'wind': inhabited & (land | coastal),
        'low': near_mask(grid, lats, lons, big, LOW_KM) & south,
    }

    picks: dict[str, list[dict]] = {h: [] for h in HAZARDS}
    day0 = run.replace(hour=0)
    for d in range(DAYS + 1):
        start = max(run, day0 + timedelta(days=d))
        end = day0 + timedelta(days=d + 1)
        h0 = int((start - run).total_seconds() // 3600)
        h1 = int((end - run).total_seconds() // 3600)
        if h1 - h0 < MIN_WINDOW_H or h1 > DAYS * 24:
            continue
        win = {
            'date': (day0 + timedelta(days=d)).strftime('%Y-%m-%d'),
            'from': start.strftime('%Y-%m-%dT%H:%MZ'),
            'to': end.strftime('%Y-%m-%dT%H:%MZ'),
        }
        day: dict[str, tuple[np.ndarray, int]] = {}
        if h1 in steps('precipsum'):
            day['rain'] = (field('precipsum', h1) - field('precipsum', h0), h1)
        if h1 in steps('newsnow'):
            day['snow'] = (field('newsnow', h1) - field('newsnow', h0), h1)
        for var, hz, red in (('gust', 'wind', np.fmax), ('t2m', 'heat', np.fmax), ('t2m', 'cold', np.fmin), ('msl', 'low', np.fmin)):
            ss = sorted(s for s in steps(var) if h0 < s <= h1 or (var != 'gust' and s == h0))
            if not ss:
                continue
            acc = field(var, ss[0]).copy()
            peak = np.full(acc.shape, ss[0], np.int16)
            for s in ss[1:]:
                f = field(var, s)
                better = (f > acc) if red is np.fmax else (f < acc)
                better &= np.isfinite(f)
                acc = np.where(better, f, acc)
                peak = np.where(better, s, peak)
            day[hz] = (acc, peak)
        for hz, (vals, peak) in day.items():
            h = HAZARDS[hz]
            ok = np.isfinite(vals) & (h['sign'] * vals >= h['sign'] * h['levels'][0]) & allowed[hz]
            ni = vals.shape[1]
            for v, lat, lon in pick_maxima(vals, ok, lats, lons, h['sign'], PER_DAY):
                j = int(round((lat - grid['lat0']) / grid['dlat']))
                i = int(round((lon - grid['lon0']) / grid['dlon']))
                pstep = int(peak if isinstance(peak, int) else peak[j, i])
                picks[hz].append({**win, 'value': v, 'lat': lat, 'lon': lon, 'step': pstep})
        cache.clear()

    # Tage zu einem Ereignis zusammenfassen: dieselbe Art, nahe beieinander, aufeinanderfolgend
    events = []
    for hz, items in picks.items():
        h = HAZARDS[hz]
        groups: list[list[dict]] = []
        for it in sorted(items, key=lambda x: x['date']):
            for g in groups:
                last = g[-1]
                prev = (datetime.fromisoformat(it['date']) - datetime.fromisoformat(last['date'])).days
                if prev in (0, 1) and haversine_km(it['lat'], it['lon'], last['lat'], last['lon']) < TRACK_KM.get(hz, SEPARATION_KM):
                    g.append(it)
                    break
            else:
                groups.append([it])
        for g in groups:
            top = max(g, key=lambda x: h['sign'] * x['value'])
            v = round(top['value'], 1 if h['unit'] == '°C' else 0)
            j = int(round((top['lat'] - grid['lat0']) / grid['dlat']))
            i = int(round((top['lon'] - grid['lon0']) / grid['dlon'])) % grid['ni']
            loc = namer.name(top['lat'], top['lon'], bool(land[j, i]))
            title, kind = headline(hz, v, loc)
            events.append({
                'id': f"ecmwf-{hz}-{top['date']}-{top['lat']:.1f}-{top['lon']:.1f}",
                'source': 'ecmwf',
                'hazard': hz,
                'kind': kind,
                'level': level_of(hz, v),
                'score': round(score_of(hz, v), 2),
                'headline': title,
                'value': v,
                'unit': h['unit'],
                'lat': round(top['lat'], 2),
                'lon': round(top['lon'], 2),
                **loc,
                'layer': h['layer'],
                # Gültigkeit des Spitzenwerts — die Karte springt dorthin
                'valid': (run + timedelta(hours=top['step'])).strftime('%Y-%m-%dT%H:%MZ'),
                'from': min(x['from'] for x in g),
                'to': max(x['to'] for x in g),
                'days': [{'date': x['date'], 'value': round(x['value'], 1 if h['unit'] == '°C' else 0)} for x in sorted(g, key=lambda x: x['date'])],
            })
    events.sort(key=lambda e: (-e['level'], -e['score']))
    return events[:MAX_FORECAST], {'model': 'ECMWF IFS 0,25°', 'runId': rid, 'run': meta['run']}


# --- GDACS --------------------------------------------------------------------

def gdacs_events(namer: Namer, now: datetime) -> list[dict]:
    fr = (now - timedelta(days=14)).strftime('%Y-%m-%d')
    to = (now + timedelta(days=1)).strftime('%Y-%m-%d')
    feats = []
    for page in range(1, 6):
        req = urllib.request.Request(GDACS_URL.format(fr=fr, to=to, page=page), headers={'User-Agent': 'meteojunkie-news'})
        # gemessen: dieselbe Anfrage einmal 63 s, gleich danach 1,3 s — lange Frist, ein zweiter Versuch
        for attempt in range(2):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    batch = json.load(r).get('features', [])
                break
            except OSError:
                if attempt:
                    raise
        feats += batch
        if len(batch) < 100:
            break
    out = []
    seen = set()
    for f in feats:
        p = f['properties']
        hz = GDACS_HAZARD.get(p['eventtype'])
        level = GDACS_LEVEL.get(p['alertlevel'], 1)
        if not hz or (p['eventtype'], p['eventid']) in seen:
            continue
        seen.add((p['eventtype'], p['eventid']))
        ended = datetime.fromisoformat(p['todate']).replace(tzinfo=timezone.utc)
        current = str(p.get('iscurrent')).lower() == 'true'
        # Abgelaufenes nur bis drei Tage danach; grüne Brände und Dürren sind Alltag
        if not current and ended < now - timedelta(days=3):
            continue
        if level == 1 and hz in ('fire', 'drought'):
            continue
        lon, lat = f['geometry']['coordinates'][:2]
        # `iso3` nennt nur das ERSTE Land; die ganze Liste steht in `affectedcountries`
        affected = p.get('affectedcountries') or []
        isos = [a['iso3'] for a in affected if a.get('iso3')] or [c.strip() for c in (p.get('iso3') or '').split(',') if c.strip()]
        countries = list(dict.fromkeys(namer.country(c) for c in isos)) or [c for c in [p.get('country')] if c]
        sev = p.get('severitydata') or {}
        km = None
        if hz == 'cyclone':
            import re
            m = re.search(r'(\d+)\s*km/h', sev.get('severitytext', ''))
            km = int(m.group(1)) if m else None
        land = ', '.join(countries[:3]) + (f' und {len(countries) - 3} weitere' if len(countries) > 3 else '')
        name = (p.get('eventname') or '').strip()
        if hz == 'cyclone':
            title = f"Tropischer Wirbelsturm {name.title() if name else ''}".strip() + (f': Wind bis {km} km/h' if km else '') + (f' — {land}' if land else '')
        elif hz == 'flood':
            title = f'Überschwemmung: {land}' if land else 'Überschwemmung'
        elif hz == 'drought':
            title = f'Dürre: {land}' if land else 'Dürre'
        else:
            title = f'Waldbrand: {land}' if land else 'Waldbrand'
        url = (p.get('url') or {}).get('report')
        out.append({
            'id': f"gdacs-{p['eventtype']}-{p['eventid']}",
            'source': 'gdacs',
            'hazard': hz,
            'kind': {'cyclone': 'Wirbelsturm', 'flood': 'Überschwemmung', 'drought': 'Dürre', 'fire': 'Waldbrand'}[hz],
            'level': level,
            'score': level + (km or 0) / 1000,
            'headline': title,
            'value': km,
            'unit': 'km/h' if km else None,
            'lat': round(lat, 2),
            'lon': round(lon, 2),
            'place': name or None,
            'country': land or None,
            'layer': 'gust' if hz == 'cyclone' else 'precipsum' if hz == 'flood' else None,
            'from': p['fromdate'][:16] + 'Z',
            'to': p['todate'][:16] + 'Z',
            'current': current,
            'url': url,
            'detail': sev.get('severitytext') or None,
        })
    out.sort(key=lambda e: (-e['level'], -e['score']))
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--no-gdacs', action='store_true')
    args = ap.parse_args()
    now = datetime.now(timezone.utc)
    namer = Namer(json.loads(PLACES.read_text()))

    events, forecast = forecast_events(namer)
    print(f'Vorhersage {forecast["runId"]}: {len(events)} Ereignisse', flush=True)
    gdacs: list[dict] = []
    gdacs_ok = False
    if not args.no_gdacs:
        try:
            gdacs = gdacs_events(namer, now)
            gdacs_ok = True
            print(f'GDACS: {len(gdacs)} Meldungen', flush=True)
        except Exception as e:  # GDACS darf die Vorhersage nicht mitreissen
            print(f'GDACS nicht erreichbar: {e}', file=sys.stderr)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        'generated': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'forecast': {**forecast, 'thresholds': {k: v['levels'] for k, v in HAZARDS.items()}},
        'gdacs': {'ok': gdacs_ok},
        # Eine Liste über beide Quellen: Stufe zuerst, dann wie weit über der Schwelle
        'events': sorted(gdacs + events, key=lambda e: (-e['level'], -e['score'])),
    }
    tmp = OUT.with_suffix('.tmp')
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')))
    tmp.replace(OUT)
    for e in doc['events'][:40]:
        print(f"  [{e['level']}] {e['kind']:<14} {e['headline']}")


if __name__ == '__main__':
    main()
