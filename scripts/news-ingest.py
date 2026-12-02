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

GDACS und Nachrichten holt im Betrieb der Worker alle 10 Minuten (worker/news.ts,
eine Portierung der Funktionen hier — Regeländerungen in BEIDE). Der Deploy ruft dieses
Skript mit --no-gdacs --no-articles auf; lokal erzeugt es weiter alles.

  python3 scripts/news-ingest.py              Vorhersage + GDACS → forecast.json, gdacs.json
  python3 scripts/news-ingest.py --no-gdacs   ohne GDACS (das oft minutenlang hängt)
  python3 scripts/news-ingest.py --no-articles   ohne Nachrichten-Feeds
"""

import argparse
import json
import math
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
NWP = ROOT / 'public' / 'nwp' / 'ecmwf-ifs'
# Zwei Dateien, weil GDACS oft ausfällt (gemessen 2026-12-01: HTTP 400 „max pool size was
# reached" nach 98 s): gdacs.json wird NUR bei Erfolg geschrieben und im Deploy per
# `--copy` hochgeladen, in R2 also nie gelöscht — ein Ausfall lässt den letzten Stand stehen
OUT_DIR = ROOT / 'public' / 'news'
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

# Der statische RSS-Feed, NICHT die Such-API: die antwortete am 2026-12-01 stundenlang mit
# HTTP 400 „max pool size was reached" (Datenbank überlastet), der Feed kam in 1–3 s — er
# wird von GDACS vorab erzeugt und hängt nicht an der Datenbank. Er führt die aktuellen und
# kürzlich beendeten Ereignisse, mit allen Feldern, die wir brauchen.
GDACS_RSS = 'https://www.gdacs.org/xml/rss.xml'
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
    for p in places:
        plat, plon = p[1], p[2]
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
            return {'place': p[0], 'country': self.country(p[4]), 'distKm': round(float(d[best])),
                    'iso3': [p[4]], 'region': p[5] or None}
        iso = [self.places[near][4]]
        if land:
            # Ohne Ort in der Nähe, aber an Land: nicht „Südpazifik" für das australische Outback
            return {'place': 'Landesinneres', 'country': country, 'distKm': round(dist), 'iso3': iso, 'region': self.places[near][5] or None}
        if dist <= 800:
            return {'place': ocean_name(lat, lon), 'country': country, 'offshore': True, 'distKm': round(dist), 'iso3': iso}
        return {'place': ocean_name(lat, lon), 'country': None, 'offshore': True, 'distKm': round(dist), 'iso3': []}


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

def gdacs_feed(aliases: dict) -> list[dict]:
    """GDACS-RSS → dieselbe Form wie die Features der Such-API (properties + geometry)."""
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime
    req = urllib.request.Request(GDACS_RSS, headers={'User-Agent': 'meteojunkie-news/1.0'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                root = ET.fromstring(r.read())
            break
        except OSError as e:
            print(f'  GDACS Versuch {attempt + 1}: {e}', file=sys.stderr, flush=True)
            if attempt == 2:
                raise
            import time
            time.sleep(20)
    # Englische Ländernamen des Feeds → ISO3, für die deutschen Namen
    by_name = {n.lower(): iso for iso, names in aliases.items() for n in names}
    feats = []
    for it in root.iter('item'):
        d = {c.tag.rsplit('}', 1)[-1]: c for c in it}
        txt = lambda k: (d[k].text or '').strip() if k in d and d[k].text else ''  # noqa: E731
        lat = lon = None
        for c in it:
            if c.tag.endswith('}Point'):
                lat = float(c.findtext('{http://www.w3.org/2003/01/geo/wgs84_pos#}lat'))
                lon = float(c.findtext('{http://www.w3.org/2003/01/geo/wgs84_pos#}long'))
        if lat is None or not txt('eventtype'):
            continue
        names = [n.strip() for n in txt('country').split(',') if n.strip()]
        isos = [by_name[n.lower()] for n in names if n.lower() in by_name]
        isos += [c for c in (x.strip() for x in txt('iso3').split(',')) if c and c not in isos]
        iso_date = lambda k: parsedate_to_datetime(txt(k)).strftime('%Y-%m-%dT%H:%M:%S') if txt(k) else ''  # noqa: E731
        feats.append({
            'properties': {
                'eventtype': txt('eventtype'), 'eventid': txt('eventid'), 'alertlevel': txt('alertlevel'),
                'eventname': txt('eventname'), 'iscurrent': txt('iscurrent'),
                'fromdate': iso_date('fromdate'), 'todate': iso_date('todate'),
                'affectedcountries': [{'iso3': i} for i in isos], 'country': ', '.join(names),
                'severitydata': {'severitytext': txt('severity')}, 'url': {'report': txt('link')},
            },
            'geometry': {'coordinates': [lon, lat]},
        })
    return feats


def gdacs_events(namer: Namer, now: datetime, aliases: dict) -> list[dict]:
    feats = gdacs_feed(aliases)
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
            'iso3': isos,
            'layer': 'gust' if hz == 'cyclone' else 'precipsum' if hz == 'flood' else None,
            'from': p['fromdate'][:16] + 'Z',
            'to': p['todate'][:16] + 'Z',
            'current': current,
            'url': url,
            'detail': sev.get('severitytext') or None,
        })
    out.sort(key=lambda e: (-e['level'], -e['score']))
    return out


# --- Nachrichten ---------------------------------------------------------------
#
# Schlagzeilen aus RSS-Feeds, NUR Titel, Quelle, Zeit und Link (keine Texte — die
# gehören den Redaktionen). GDELT wäre die umfassendere Quelle, antwortete aber
# schon bei einer Anfrage alle 10 s mit 429 (gemessen 2026-12-01); vom geteilten
# GitHub-Runner aus wäre es unbrauchbar. Die Feeds sind gemessen offen und schnell.
# Der Guardian liefert 403 mit Browser-Kennung, 200 ohne — deshalb eine eigene.

FEEDS = [
    # (Quelle, URL, Sprache, Filter) — Filter: 'all' = jede Meldung ist Wetter/Katastrophe,
    # 'kw' = nur mit Wetterwort, 'relief' = ReliefWeb-Katastrophen ohne Erdbeben/Seuchen
    ('The Guardian', 'https://www.theguardian.com/world/extreme-weather/rss', 'en', 'all'),
    ('BBC News', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'en', 'kw'),
    ('ReliefWeb', 'https://reliefweb.int/disasters/rss.xml', 'en', 'relief'),
    ('tagesschau', 'https://www.tagesschau.de/xml/rss2/', 'de', 'kw'),
    ('ORF', 'https://rss.orf.at/news.xml', 'de', 'kw'),
    ('SRF', 'https://www.srf.ch/news/bnf/rss/1646', 'de', 'kw'),
    ('ZDF', 'https://www.zdf.de/rss/zdf/nachrichten', 'de', 'kw'),
    ('Der Standard', 'https://www.derstandard.at/rss/wissenschaft', 'de', 'kw'),
    ('Der Spiegel', 'https://www.spiegel.de/wissenschaft/natur/index.rss', 'de', 'kw'),
]
ARTICLE_DAYS = 4  # ältere Schlagzeilen sind keine News mehr (ReliefWeb: 21, s. u.)
MAX_ARTICLES = 40

# Wetterwörter MIT Wortgrenzen und Kategorie: ohne Grenzen fand „rain" die „Ukraine"
# und „regen" den „Regenwald" (gemessen). Das blanke „Sturm" fehlt bewusst — es fand
# einen Politiker namens Sturm; nur Komposita und eindeutige Wendungen.
ART_KW = {
    'wet': r'unwetter\w*|hochwasser\w*|überschwemm\w*|überflut\w*|flutkatastrophe|sturzflut\w*|starkregen|dauerregen|'
           r'regenfälle|erdrutsch\w*|mure|muren|murenabg\w*|monsun\w*|'
           r'floods?|flooding|flash floods?|heavy rain|torrential|downpours?|landslides?|mudslides?|monsoon\w*|rainfall',
    'storm': r'orkan\w*|sturmtief\w*|sturmflut\w*|sturmböen|sturmwarnung\w*|sturmschäden|stürme|schwere[rn]? sturm|'
             r'sturm (?:in|über|an|sorgt|fegt|trifft|wütet|zieht)|hurrikan\w*|taifun\w*|zyklon\w*|wirbelsturm\w*|tornado\w*|'
             r'gewitter\w*|hagel\w*|storms?|hurricanes?|typhoons?|cyclones?|tornado(?:es|s)?|gales?|windstorm',
    # „Flächenbrand" fehlt: in Schlagzeilen fast immer bildlich („Sorge vor Flächenbrand: Peking …")
    'heat': r'hitze\w*|dürre\w*|waldbr[aä]nd\w*|buschfeuer\w*|'
            r'heatwaves?|heat waves?|extreme heat|droughts?|wildfires?|bushfires?|forest fires?',
    'cold': r'kältewelle|kälteeinbruch|schneechaos|schneefall\w*|schneesturm\w*|blizzard\w*|lawine\w*|glätte|blitzeis|'
            r'frost\w*|wintereinbruch|cold (?:snap|wave|spell)|heavy snow|snowfall|snowstorms?|blizzards?|avalanches?|freezing',
}
ART_RE = {k: re.compile(rf'\b(?:{v})\b', re.I) for k, v in ART_KW.items()}
# Welche Artikel-Kategorien zu welcher Ereignisart passen
HAZARD_CATS = {
    'rain': {'wet', 'storm'}, 'flood': {'wet', 'storm'}, 'snow': {'cold'}, 'cold': {'cold'},
    'heat': {'heat'}, 'fire': {'heat'}, 'drought': {'heat'},
    'wind': {'storm'}, 'low': {'storm', 'wet'}, 'cyclone': {'storm', 'wet'},
}
RELIEF_OK = re.compile(r'flood|drought|cyclone|storm|cold wave|heat wave|wild ?fire|landslide|snow|avalanche|tsunami', re.I)
# Gängige Kurzformen, die Natural Earth nicht führt
COUNTRY_EXTRA = {'USA': ['USA', 'US', 'U.S.', 'US-'], 'GBR': ['UK', 'Britain', 'Großbritannien'], 'RUS': ['Russia', 'Russland']}
# Deutsche Namen der Regionen, die in Schlagzeilen oft vorkommen (Natural Earth führt nur die englische
# bzw. örtliche Form): ohne sie fand „Südkalifornien wappnet sich gegen Unwetter" kein Ereignis
REGION_DE = {
    'California': ['Kalifornien'], 'Bavaria': ['Bayern'], 'Bayern': ['Bavaria'], 'Lower Saxony': ['Niedersachsen'],
    'Sicily': ['Sizilien'], 'Sardinia': ['Sardinien'], 'Tuscany': ['Toskana'], 'Catalonia': ['Katalonien'],
    'Andalusia': ['Andalusien'], 'Brittany': ['Bretagne'], 'Normandy': ['Normandie'],
    'Tyrol': ['Tirol'], 'Tirol': ['Tyrol'], 'Carinthia': ['Kärnten'], 'Styria': ['Steiermark'],
    'New South Wales': ['Neusüdwales'], 'Siberia': ['Sibirien'],
    'Lombardy': ['Lombardei'], 'Piedmont': ['Piemont'], 'Crete': ['Kreta'],
}


def fetch_feed(url: str) -> bytes:
    req = urllib.request.Request(url, headers={'User-Agent': 'meteojunkie-news/1.0'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def parse_feed(raw: bytes) -> list[dict]:
    """RSS 2.0, RSS 1.0/RDF (ORF) und Atom → [{title, url, date, text, summary}]."""
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime
    root = ET.fromstring(raw)
    out = []
    for it in root.iter():
        tag = it.tag.rsplit('}', 1)[-1]
        if tag not in ('item', 'entry'):
            continue
        f = {c.tag.rsplit('}', 1)[-1]: c for c in it}
        title = (f['title'].text or '').strip() if 'title' in f else ''
        link = f.get('link')
        url = (link.text or link.get('href') or '').strip() if link is not None else ''
        desc = ''
        for k in ('description', 'summary', 'encoded'):
            if k in f and f[k].text:
                desc = re.sub(r'<[^>]+>', ' ', f[k].text)
                break
        date = None
        for k in ('pubDate', 'date', 'updated', 'published'):
            if k in f and f[k].text:
                t = f[k].text.strip()
                try:
                    date = parsedate_to_datetime(t) if k == 'pubDate' else datetime.fromisoformat(t.replace('Z', '+00:00'))
                except (TypeError, ValueError):
                    pass
                break
        if title and url:
            out.append({'title': title, 'url': url, 'date': date, 'text': f'{title} {desc}', 'summary': teaser(desc)})
    return out


SUMMARY_CHARS = 300


def teaser(desc: str) -> str:
    """Anreißtext des Feeds für die Kurzansicht beim Klick: Entities aufgelöst, Leerraum
    zusammengezogen, auf ~300 Zeichen an einer Wortgrenze gekürzt. Nur der Teaser, den die
    Redaktion selbst in den Feed stellt — der Artikel bleibt bei ihr (Link daneben)."""
    import html
    t = re.sub(r'\s+', ' ', html.unescape(desc)).strip()
    if len(t) <= SUMMARY_CHARS:
        return t
    cut = t[:SUMMARY_CHARS].rsplit(' ', 1)[0].rstrip(',;:–- ')
    return cut + ' …'


def article_cats(text: str) -> list[str]:
    return [k for k, r in ART_RE.items() if r.search(text)]


def word_in(name: str, text: str) -> bool:
    """Kurze Namen nur als ganzes Wort („Peru" nicht in „Perugia"), lange auch in deutschen
    Komposita („Südkalifornien", „Bayern-Hochwasser")."""
    if name.isupper() and len(name) <= 4:
        # Kürzel („USA", „UK") nur gross und als ganzes Wort — „us" ist ein englisches Pronomen
        return re.search(rf'(?<![\w-]){re.escape(name)}(?![\w])', text) is not None
    if len(name) < 4:
        return False
    if len(name) >= 6:
        # Grossschreibung zählt (Eigenname), nur der ERSTE Buchstabe darf klein sein — für
        # deutsche Komposita: „Südkalifornien" enthält „kalifornien"
        return name in text or (name[0].lower() + name[1:]) in text
    return re.search(rf'(?<!\w){re.escape(name)}(?!\w)', text) is not None


# Regionsnamen, die auch als Allerweltswendung vorkommen — gemessen: die neuseeländische Region
# „West Coast" hängte einen Artikel über die US-Westküste an ein Ereignis in Hokitika
GENERIC_REGION = re.compile(
    r'^(?:(?:north|south|east|west|central|northern|southern|eastern|western|upper|lower|coast|capital|'
    r'region|province|district|territory|islands?|new|great|greater|federal)\b[\s-]*)+$', re.I)


def event_names(e: dict, aliases: dict) -> tuple[list[str], list[str]]:
    """Woran man das Ereignis in einer Schlagzeile erkennt: (Ort und Region, Land de/en)."""
    exact = []
    if e.get('place') and not e.get('offshore') and e['place'] != 'Landesinneres' and e['source'] == 'ecmwf':
        exact.append(e['place'])
    if e.get('region') and not GENERIC_REGION.match(e['region']):
        exact += [e['region']] + REGION_DE.get(e['region'], [])
    country = []
    for iso in e.get('iso3') or []:
        country += aliases.get(iso, []) + COUNTRY_EXTRA.get(iso, [])
    return exact, country


def match_events(text: str, title: str, cats: list[str], events: list[dict], aliases: dict) -> list[str]:
    """Ereignisse zu einer Schlagzeile, nach Genauigkeit: wer den ORT oder die REGION trifft,
    gewinnt; ein Treffer nur über das Land zählt nur, wenn er eindeutig ist. Gemessen: ein
    Artikel über Los Angeles hing über „Vereinigte Staaten" sonst auch am Regen in New Orleans."""
    fits = [e for e in events if HAZARD_CATS.get(e['hazard'], set()) & set(cats or ['wet', 'storm', 'heat', 'cold'])]
    exact, by_country = [], []
    for e in fits:
        ex, co = event_names(e, aliases)
        if any(word_in(n, text) for n in ex):
            exact.append(e['id'])
        # Das Land nur im TITEL: Beschreibungen zählen oft Nachbarländer auf (gemessen: der
        # Peru-Artikel nannte dort ein weiteres Land mit eigener Meldung → mehrdeutig)
        elif any(word_in(n, title) for n in co):
            by_country.append(e['id'])
    if exact:
        return exact
    if len(by_country) == 1:
        return by_country
    # Mehrdeutig über das Land: eine GDACS-Meldung ist ein GESCHEHENES Ereignis, über das ein
    # Artikel berichtet — sie gewinnt gegen die Vorhersage (gemessen: „Rivers overflow in
    # Peru" traf sonst Regen bei Cusco UND die Überschwemmung in Peru und blieb ohne Zuordnung)
    reported = [i for i in by_country if i.startswith('gdacs-')]
    return reported if len(reported) == 1 else []


def articles(events: list[dict], aliases: dict, now: datetime) -> tuple[list[dict], int]:
    """Wetter-Schlagzeilen der Feeds, je mit den Ids der passenden Ereignisse."""
    found, ok = [], 0
    for source, url, lang, mode in FEEDS:
        try:
            items = parse_feed(fetch_feed(url))
            ok += 1
        except Exception as e:  # ein Feed darf die übrigen nicht mitreissen
            print(f'  Feed {source}: {e}', file=sys.stderr)
            continue
        days = 21 if mode == 'relief' else ARTICLE_DAYS
        for it in items:
            if it['date'] is None or it['date'] < now - timedelta(days=days):
                continue
            # Gefiltert wird am TITEL: in den Beschreibungen allgemeiner Feeds steht zu oft
            # nebenbei ein Wetterwort (gemessen: eine Thanksgiving-Parade); zugeordnet wird mit allem
            cats = article_cats(it['title'])
            if mode == 'relief':
                if not RELIEF_OK.search(it['title']):
                    continue
                cats = cats or article_cats(it['title'].replace('Flash Floods', 'floods'))
            elif mode == 'kw' and not cats:
                continue
            found.append({'title': it['title'], 'url': it['url'], 'source': source, 'lang': lang,
                          'date': it['date'].astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%MZ'),
                          'cats': cats, 'text': it['text'], 'summary': it['summary']})
    # Dieselbe Meldung kommt über mehrere Feeds — nach Link entdoppeln, Neueste zuerst
    uniq = {a['url']: a for a in sorted(found, key=lambda a: a['date'])}
    result = sorted(uniq.values(), key=lambda a: a['date'], reverse=True)[:MAX_ARTICLES]
    for a in result:
        text = a.pop('text')
        a['events'] = match_events(text, a['title'], a['cats'], events, aliases)
    return result, ok


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--no-gdacs', action='store_true')
    ap.add_argument('--no-articles', action='store_true', help='keine Nachrichten-Feeds')
    args = ap.parse_args()
    now = datetime.now(timezone.utc)
    namer = Namer(json.loads(PLACES.read_text()))

    events, forecast = forecast_events(namer)
    print(f'Vorhersage {forecast["runId"]}: {len(events)} Ereignisse', flush=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    stamp = now.strftime('%Y-%m-%dT%H:%M:%SZ')
    write(OUT_DIR / 'forecast.json', {
        'generated': stamp,
        'forecast': {**forecast, 'thresholds': {k: v['levels'] for k, v in HAZARDS.items()}},
        'events': events,
    })
    for e in events:
        print(f"  [{e['level']}] {e['kind']:<14} {e['headline']}")
    gdacs: list[dict] = []
    if not args.no_gdacs:
        try:
            gdacs = gdacs_events(namer, now, json.loads(PLACES.read_text())['aliases'])
            write(OUT_DIR / 'gdacs.json', {'generated': stamp, 'events': gdacs})
            print(f'GDACS: {len(gdacs)} Meldungen', flush=True)
            for e in gdacs:
                print(f"  [{e['level']}] {e['kind']:<14} {e['headline']}")
        except Exception as e:  # GDACS darf die Vorhersage nicht mitreissen
            print(f'GDACS nicht erreichbar, gdacs.json bleibt wie es ist: {e}', file=sys.stderr)
    if args.no_articles:
        return
    arts, ok = articles(events + gdacs, json.loads(PLACES.read_text())['aliases'], now)
    if ok == 0:
        print('Kein Feed erreichbar, articles.json bleibt wie es ist', file=sys.stderr)
        return
    write(OUT_DIR / 'articles.json', {'generated': stamp, 'feeds': [f[0] for f in FEEDS], 'articles': arts})
    print(f'Nachrichten: {len(arts)} Schlagzeilen aus {ok}/{len(FEEDS)} Feeds, {sum(1 for a in arts if a["events"])} einem Ereignis zugeordnet')
    for a in arts:
        print(f"  {a['date'][5:16]} {a['source']:<13} {'→ ' + ','.join(x.split('-')[1] for x in a['events']) if a['events'] else '  '} {a['title'][:90]}")


def write(path: Path, doc: dict) -> None:
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')))
    tmp.replace(path)


if __name__ == '__main__':
    main()
