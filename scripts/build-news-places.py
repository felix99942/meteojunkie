#!/usr/bin/env python3
"""Ortsliste für die Wetternews (scripts/news-ingest.py) aus Natural Earth.

Schreibt `scripts/data/news-places.json` (versioniert, ~400 KB): alle Orte aus
ne_10m_populated_places_simple (7.342, gemeinfrei) als [Name, Breite, Länge,
Einwohner, Land-ISO3, Region] und die Ländernamen auf DEUTSCH (`NAME_DE` aus
ne_50m_admin_0_countries). Die Orte tragen nur ihren Landesnamen — deutsche
Exonyme (Moskau, Peking) führt Natural Earth bei den Orten nicht.

Dazu die LANDMASKE `scripts/data/news-land.png` (ne_50m_land, auf das
IFS-0,25°-Gitter gerastert, 1440 × 721, weiss = Land): das Wellenmodell taugt
dafür nicht, weil es unter Meereis keinen Wert hat — Meereis zählte sonst als
Land, und es gab „Neuschnee im Nordpolarmeer".

Nur neu zu erzeugen, wenn Natural Earth sich ändert:
  python3 scripts/build-news-places.py
"""

import json
import urllib.request
from pathlib import Path

NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/'
OUT = Path(__file__).resolve().parent / 'data' / 'news-places.json'
LAND = OUT.parent / 'news-land.png'


def get(name: str) -> dict:
    with urllib.request.urlopen(NE + name + '.geojson', timeout=120) as r:
        return json.load(r)


def main() -> None:
    places = []
    for f in get('ne_10m_populated_places_simple')['features']:
        p = f['properties']
        # 6. Feld: Region (Bundesstaat, Provinz) — Nachrichten nennen oft eher „California" als den Ort
        places.append([p['name'], round(p['latitude'], 3), round(p['longitude'], 3), int(p['pop_max'] or 0), p['adm0_a3'],
                       p.get('adm1name') or ''])
    places.sort(key=lambda x: -x[3])
    countries = {}
    # Englische (und deutsche Kurz-)Namen je Land: damit ordnet news-ingest.py
    # Schlagzeilen aus englischen UND deutschen Feeds den Ereignissen zu
    aliases = {}
    for f in get('ne_50m_admin_0_countries')['features']:
        p = f['properties']
        name = p.get('NAME_DE') or p['NAME']
        names = sorted({n for n in (name, p.get('NAME_EN'), p.get('NAME'), p.get('NAME_LONG')) if n})
        # ADM0_A3 ist der Schlüssel der Orte; ISO_A3 braucht GDACS (dort „-99" bei Sonderfällen)
        for key in {p['ADM0_A3'], p['ISO_A3']}:
            if key and key != '-99':
                countries[key] = name
                aliases[key] = names
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({'source': 'Natural Earth (public domain)', 'places': places, 'countries': countries, 'aliases': aliases},
                              ensure_ascii=False, separators=(',', ':')))
    print(f'{len(places)} Orte, {len(countries)} Länder → {OUT}')
    # Auszug für den Worker (worker/news.ts holt GDACS und die Feeds) — nur Ländernamen,
    # die ~400 KB Orte braucht er nicht; worker/news.test.ts prüft die Übereinstimmung
    worker = OUT.parent.parent.parent / 'worker' / 'newsNames.json'
    worker.write_text(json.dumps({'countries': countries, 'aliases': aliases}, ensure_ascii=False, separators=(',', ':')))

    # Landmaske auf dem IFS-Gitter: Zellmitte (i, j) liegt bei Länge −180 + i/4, Breite 90 − j/4
    from PIL import Image, ImageDraw
    img = Image.new('1', (1440, 721), 0)
    draw = ImageDraw.Draw(img)

    def ring(coords):
        return [((lon + 180) * 4, (90 - lat) * 4) for lon, lat in coords]

    for f in get('ne_50m_land')['features']:
        g = f['geometry']
        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
        for poly in polys:
            draw.polygon(ring(poly[0]), fill=1)
            for hole in poly[1:]:
                draw.polygon(ring(hole), fill=0)
    img.save(LAND, optimize=True)
    print(f'Landmaske → {LAND} ({LAND.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
