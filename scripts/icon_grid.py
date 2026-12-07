"""DWD ICON Open Data seit Dezember 2026: neue Pfade, natives Gitter → reguläres Raster.

Zwischen dem 03.12.2026 ~21 UTC und dem 04.12. ~05 UTC hat der DWD
`opendata.dwd.de/weather/nwp/<modell>/grib/…` abgeschaltet. Unter `weather/nwp/`
liegt seitdem nur noch `v1/m/<modell>/p/<GRÖSSE>/…`, und zwar
  * NUR auf dem nativen Ikosaedergitter (`unstructured_grid`, ICON-D2 542.040,
    ICON-EU 768.608 Zellen) — das reguläre Lat/Lon-Produkt gibt es nicht mehr,
  * unkomprimiert (`.grib2`, nicht mehr `.bz2`),
  * Größe GROSS, Fläche als `lvt1/<Typ>/lv1/<Wert>` (100 = Druckfläche in Pa,
    150 = Modellfläche 1…65 bzw. Halbfläche 1…66),
  * Lauf als ISO-Zeit, Schritt als ISO-Dauer:
    `…/p/T/lvt1/100/lv1/85000/r/2026-12-07T18%3A00/s/PT012H00M.grib2`.
Gemessen 2026-12-07. Die Mittelpunkte der Zellen stehen als `CLAT`/`CLON` (Grad)
im selben Baum, je Lauf nur Schritt 0.

Damit Frontend, meta.json und alle nachgelagerten Rechnungen unverändert bleiben,
wird jedes Feld auf GENAU das reguläre Raster interpoliert, das der DWD bis dahin
selbst geliefert hat (`TARGETS`, Werte aus der letzten meta.json). Linear im
Dreieck der Delaunay-Triangulierung der Zellmittelpunkte: das reguläre D2-Raster
(0,02° ≈ 1,4 × 2,2 km) ist feiner als das native (~2,1 km), nächster Nachbar
zeigte dort Waben. Ausserhalb des Modellgebiets (weiter als `maxdist_km` von
jedem Zellmittelpunkt) bleibt der Punkt leer, wie vorher am Rand.
"""

from __future__ import annotations

from datetime import datetime

from nwp_common import Missing, http_get

BASE = 'https://opendata.dwd.de/weather/nwp/v1/m'

LEVEL_PRESSURE = 100
LEVEL_MODEL = 150

# Das bisherige reguläre DWD-Raster je Modell (Süd → Nord), siehe Modul-Docstring
TARGETS = {
    'icon-d2': {'ni': 1215, 'nj': 746, 'lon0': -3.94, 'lat0': 43.18, 'dlon': 0.02, 'dlat': 0.02, 'maxdist_km': 2.5},
    'icon-eu': {'ni': 1377, 'nj': 657, 'lon0': -23.5, 'lat0': 29.5, 'dlon': 0.0625, 'dlat': 0.0625, 'maxdist_km': 7.5},
}


def field_url(model: str, run: datetime, step: int, var: str, level: int | None = None,
              level_type: int = LEVEL_PRESSURE) -> str:
    """`level` bei Druckflächen in Pa, bei Modellflächen die Nummer."""
    path = f'{BASE}/{model}/p/{var.upper()}'
    if level is not None:
        path += f'/lvt1/{level_type}/lv1/{level}'
    return f'{path}/r/{run:%Y-%m-%dT%H}%3A00/s/PT{step:03d}H00M.grib2'


def _read(raw: bytes):
    import eccodes
    import numpy as np

    h = eccodes.codes_new_from_message(raw)
    try:
        g = lambda k: eccodes.codes_get(h, k)  # noqa: E731
        if g('gridType') != 'unstructured_grid':
            raise RuntimeError(f'erwartet natives ICON-Gitter, nicht {g("gridType")}')
        vals = eccodes.codes_get_values(h)
        if g('bitmapPresent'):
            vals = np.where(vals == g('missingValue'), np.nan, vals)
        rng = str(g('stepRange'))
        hours = 0
        if '-' in rng:
            a, b = rng.split('-')
            hours = int(b) - int(a)
        return vals, g('uuidOfHGrid'), hours
    finally:
        eccodes.codes_release(h)


def _xy(lat, lon):
    """Flächentreue Sinusprojektion in km: Triangulierung und Abstände in einer Ebene,
    die über ganz ICON-EU (25–72° N) nicht nach Norden hin auseinanderläuft."""
    import numpy as np

    r = 6371.0
    lat = np.radians(lat)
    return np.column_stack([r * np.radians(lon) * np.cos(lat), r * lat])


class Regridder:
    """Natives Feld → reguläres Raster des Modells. Einmal je Lauf bauen (~10 s),
    danach kostet ein Feld nur ein Gather mit drei Gewichten."""

    def __init__(self, model: str, run: datetime):
        import numpy as np
        from scipy.spatial import Delaunay, cKDTree

        t = TARGETS[model]
        lat, self.uuid, _ = _read(http_get(field_url(model, run, 0, 'CLAT')))
        lon, uuid_lon, _ = _read(http_get(field_url(model, run, 0, 'CLON')))
        if uuid_lon != self.uuid:
            raise RuntimeError('CLAT und CLON gehören zu verschiedenen Gittern')
        self.n = lat.size
        src = _xy(lat, lon)

        lats = t['lat0'] + t['dlat'] * np.arange(t['nj'])
        lons = t['lon0'] + t['dlon'] * np.arange(t['ni'])
        glon, glat = np.meshgrid(lons, lats)
        dst = _xy(glat.ravel(), glon.ravel())

        tri = Delaunay(src)
        simplex = tri.find_simplex(dst)
        inside = simplex >= 0
        # Ausserhalb des Gebiets: die konvexe Hülle überbrückt Einbuchtungen am Rand
        dist, _ = cKDTree(src).query(dst, k=1)
        inside &= dist <= t['maxdist_km']

        s = simplex[inside]
        trans = tri.transform[s]
        bary = np.einsum('nij,nj->ni', trans[:, :2], dst[inside] - trans[:, 2])
        weights = np.column_stack([bary, 1 - bary.sum(axis=1)])
        self.index = np.flatnonzero(inside)
        self.vertices = tri.simplices[s]
        self.weights = weights
        self.shape = (t['nj'], t['ni'])
        self.grid = {k: t[k] for k in ('ni', 'nj', 'lon0', 'lat0', 'dlon', 'dlat')} | {'global': False}

    def decode(self, raw: bytes):
        """Wie `nwp_common.decode_grib`: (Werte NJ×NI, Raster, Intervall in Stunden)."""
        import numpy as np

        vals, uuid, hours = _read(raw)
        if uuid != self.uuid or vals.size != self.n:
            raise RuntimeError('Feld liegt auf einem anderen Gitter als CLAT/CLON')
        out = np.full(self.shape[0] * self.shape[1], np.nan)
        finite = np.isfinite(vals)
        # Fehlt ein Eckpunkt (Randzone, undefinierte Schneefallgrenze), tragen die übrigen;
        # fehlen alle, bleibt der Punkt leer. Als zwei einsum statt nansum/where über
        # N×3: ~3400 Felder je D2-Lauf, das Gather ist der ganze Aufwand
        num = np.einsum('ij,ij->i', np.where(finite, vals, 0.0)[self.vertices], self.weights)
        den = np.einsum('ij,ij->i', finite.astype(np.float64)[self.vertices], self.weights)
        with np.errstate(invalid='ignore', divide='ignore'):
            out[self.index] = np.where(den > 1e-9, num / den, np.nan)
        return out.reshape(self.shape), self.grid, hours


__all__ = ['BASE', 'LEVEL_MODEL', 'LEVEL_PRESSURE', 'Missing', 'Regridder', 'TARGETS', 'field_url']
