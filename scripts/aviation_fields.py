"""Flugwetter-Größen aus den ECMWF-Druckflächen (seit 2026-12-09, nur IFS 0,25° global).

ECMWF Open Data führt weder Turbulenz noch Vereisung noch die Nullgradgrenze (`deg0l`
fehlt im Index). Alle drei lassen sich aus Temperatur, Wind und Feuchte auf den
Druckflächen rechnen, die der Ingest ohnehin holt — als DIAGNOSE, nicht als amtliche
Vorhersage (die WAFS-Gitter gibt es nur mit WIFS-Zugang, siehe docs/flugwetter.md).

  * `ellrod`: Clear-Air-Turbulenz-Index TI1 nach Ellrod & Knapp (1992) in 1e-7 s⁻²,
    größter Wert der Schichten 300/250 und 250/200 hPa (≈ FL300–FL390).
  * `icing_index`: Vereisungspotential 0–100 aus Temperatur und relativer Feuchte,
    größter Wert der Flächen 850/700/600/500 hPa (≈ FL050–FL180).
  * `freezing_level`: Höhe der 0-°C-Grenze über NN, oberste Nulldurchquerung.

Reine numpy-Funktionen, Tests in `test_aviation_fields.py`.
"""

from __future__ import annotations

import numpy as np

RD = 287.05  # J/(kg K), trockene Luft
G0 = 9.80665
RE = 6_371_000.0

#: Breite, ab der die Längenableitung unbrauchbar wird (dx → 0 an den Polen)
POLAR_CUTOFF = 80.0


def latitudes(grid: dict) -> np.ndarray:
    return grid['lat0'] + np.arange(grid['nj']) * grid['dlat']


def horizontal_derivatives(f: np.ndarray, grid: dict) -> tuple[np.ndarray, np.ndarray]:
    """∂f/∂x (nach Osten) und ∂f/∂y (nach Norden) in 1/m auf dem Längen-Breiten-Gitter.
    Global schließt sich die Länge (Spalte ni−1 grenzt an Spalte 0)."""
    lat = np.radians(latitudes(grid))[:, None]
    dx = RE * np.cos(lat) * np.radians(grid['dlon'])
    dy = RE * np.radians(grid['dlat'])  # Vorzeichen: Zeile nach unten = dlat (meist negativ)
    if grid.get('global'):
        dfx = (np.roll(f, -1, axis=1) - np.roll(f, 1, axis=1)) / 2.0
    else:
        dfx = np.gradient(f, axis=1)
    dfy = np.gradient(f, axis=0)
    with np.errstate(divide='ignore', invalid='ignore'):
        return dfx / dx, dfy / dy


def deformation_convergence(u: np.ndarray, v: np.ndarray, grid: dict) -> np.ndarray:
    """DEF + CVG einer Fläche (1/s): Deformation √(DST² + DSH²) plus Konvergenz −(∂u/∂x + ∂v/∂y)."""
    dudx, dudy = horizontal_derivatives(u, grid)
    dvdx, dvdy = horizontal_derivatives(v, grid)
    dst = dudx - dvdy
    dsh = dvdx + dudy
    return np.hypot(dst, dsh) - (dudx + dvdy)


def layer_thickness(t_bot: np.ndarray, t_top: np.ndarray, p_bot: float, p_top: float) -> np.ndarray:
    """Schichtdicke in m (hypsometrisch, Temperaturen in K, ohne Feuchtekorrektur)."""
    return RD * (t_bot + t_top) / 2.0 / G0 * np.log(p_bot / p_top)


def ellrod(levels: list[tuple[float, np.ndarray, np.ndarray, np.ndarray]], grid: dict) -> np.ndarray:
    """Ellrod-TI1 in 1e-7 s⁻², größter Wert über die Schichten zwischen aufeinanderfolgenden
    Flächen. `levels` = [(p_hPa, u, v, t_K), …] von unten nach oben."""
    dc = [deformation_convergence(u, v, grid) for _, u, v, _ in levels]
    best = None
    for k in range(len(levels) - 1):
        p0, u0, v0, t0 = levels[k]
        p1, u1, v1, t1 = levels[k + 1]
        vws = np.hypot(u1 - u0, v1 - v0) / layer_thickness(t0, t1, p0, p1)
        ti = vws * (dc[k] + dc[k + 1]) / 2.0 * 1e7
        best = ti if best is None else np.fmax(best, ti)
    out = np.maximum(best, 0.0)
    polar = np.abs(latitudes(grid)) > POLAR_CUTOFF
    out[polar, :] = np.nan
    return out.astype(np.float32)


def icing_potential(t_c: np.ndarray, rh: np.ndarray) -> np.ndarray:
    """Vereisungspotential 0–100 einer Fläche. Temperaturgewicht: 0 bei 0 °C, voll von −2 bis
    −12 °C (unterkühltes Wasser am häufigsten), wieder 0 bei −20 °C (dort überwiegt Eis).
    Feuchtegewicht: 0 bis 65 % rF, voll ab 95 % (rF über Wasser als Wolkenanzeiger)."""
    ft = np.clip(np.minimum(-t_c / 2.0, (t_c + 20.0) / 8.0), 0.0, 1.0)
    frh = np.clip((rh - 65.0) / 30.0, 0.0, 1.0)
    return 100.0 * ft * frh


def icing_index(levels: list[tuple[np.ndarray, np.ndarray]]) -> np.ndarray:
    """Größtes Vereisungspotential über die Flächen; `levels` = [(t_K, rh_%), …]."""
    out = None
    for t, rh in levels:
        ip = icing_potential(t - 273.15, rh)
        out = ip if out is None else np.fmax(out, ip)
    return out.astype(np.float32)


def level_heights(
    temps: list[tuple[float, np.ndarray]], anchors: dict[float, np.ndarray]
) -> list[np.ndarray]:
    """Höhe (m) jeder Fläche aus Temperaturen (K, von unten nach oben) und den Flächen mit
    bekannter geopotentieller Höhe (`anchors`, p → m, die unterste muss dabei sein).
    Hypsometrisch integriert und zwischen zwei Ankern linear auf beide gestreckt — damit
    fällt die fehlende Feuchtekorrektur heraus."""
    ps = [p for p, _ in temps]
    z = [anchors[ps[0]].astype(np.float64)]
    for k in range(1, len(temps)):
        z.append(z[-1] + layer_thickness(temps[k - 1][1], temps[k][1], ps[k - 1], ps[k]))
    idx = [ps.index(p) for p in sorted(anchors, reverse=True) if p in ps]
    for a, b in zip(idx, idx[1:]):
        calc = z[b] - z[a]
        with np.errstate(divide='ignore', invalid='ignore'):
            scale = np.where(calc > 0, (anchors[ps[b]] - anchors[ps[a]]) / calc, 1.0)
        base = z[a].copy()
        for k in range(a + 1, b + 1):
            z[k] = base + (z[k] - base) * scale
    return z


def freezing_level(temps: list[tuple[float, np.ndarray]], heights: list[np.ndarray]) -> np.ndarray:
    """Höhe der OBERSTEN 0-°C-Durchquerung (m über NN, linear in der Höhe). Ist schon die
    unterste Fläche unter 0 °C, 0 m (Frost bis zum Boden); ohne Frost bis zur obersten
    Fläche NaN."""
    t = [tk - 273.15 for _, tk in temps]
    out = np.full(t[0].shape, np.nan)
    done = np.zeros(t[0].shape, bool)
    for k in range(len(t) - 1, 0, -1):
        lo, hi = t[k - 1], t[k]
        cross = ~done & (lo >= 0.0) & (hi < 0.0)
        with np.errstate(divide='ignore', invalid='ignore'):
            frac = lo / (lo - hi)
        out = np.where(cross, heights[k - 1] + frac * (heights[k] - heights[k - 1]), out)
        done |= cross
    out = np.where(~done & (t[0] < 0.0), 0.0, out)
    return out.astype(np.float32)
