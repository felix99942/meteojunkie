"""Tests der Flugwetter-Größen: python3 scripts/test_aviation_fields.py (oder pytest)."""

import numpy as np

from aviation_fields import ellrod, freezing_level, icing_index, icing_potential, level_heights


def grid(nj=181, ni=360):
    return {'ni': ni, 'nj': nj, 'lat0': 90.0, 'lon0': -180.0, 'dlon': 360 / ni, 'dlat': -180 / (nj - 1), 'global': True}


def test_ellrod_null_ohne_scherung():
    g = grid()
    u = np.full((g['nj'], g['ni']), 30.0)
    v = np.zeros_like(u)
    t = np.full_like(u, 220.0)
    ti = ellrod([(300, u, v, t), (250, u, v, t)], g)
    assert np.nanmax(ti) == 0.0
    assert np.isnan(ti[0, 0]) and np.isnan(ti[-1, 0])  # Polkappen


def test_ellrod_scherung_mal_deformation():
    g = grid()
    lat = 90.0 + np.arange(g['nj']) * g['dlat']
    # Strömung, die nach Norden zunimmt: ∂u/∂y > 0 → Scherdeformation; oben doppelt so stark
    u300 = np.repeat((lat * 0.5)[:, None], g['ni'], axis=1)
    u250 = u300 * 2.0 + 10.0
    v = np.zeros_like(u300)
    t = np.full_like(u300, 220.0)
    ti = ellrod([(300, u300, v, t), (250, u250, v, t)], g)
    j = int(np.argmin(np.abs(lat - 45.0)))
    # Erwartung von Hand: DEF = |∂u/∂y| je Fläche, VWS = |Δu| / Δz
    dy = 6_371_000.0 * np.radians(1.0)
    dz = 287.05 * 220.0 / 9.80665 * np.log(300 / 250)
    deff = (0.5 / dy + 1.0 / dy) / 2.0
    vws = (u250[j, 0] - u300[j, 0]) / dz
    assert abs(ti[j, 0] - vws * deff * 1e7) / (vws * deff * 1e7) < 0.01


def test_vereisung():
    assert icing_potential(np.array(5.0), np.array(100.0)) == 0.0
    assert icing_potential(np.array(-6.0), np.array(100.0)) == 100.0
    assert icing_potential(np.array(-25.0), np.array(100.0)) == 0.0
    assert icing_potential(np.array(-6.0), np.array(60.0)) == 0.0
    assert abs(float(icing_potential(np.array(-1.0), np.array(80.0))) - 25.0) < 1e-9
    a = np.array([[273.15 - 6]])
    out = icing_index([(a, np.array([[50.0]])), (a, np.array([[95.0]]))])
    assert out[0, 0] == 100.0


def test_hoehen_auf_anker_gestreckt():
    t = [(1000, np.array([288.0])), (850, np.array([278.0])), (700, np.array([268.0])), (500, np.array([252.0]))]
    z = level_heights(t, {1000: np.array([100.0]), 500: np.array([5600.0])})
    assert z[0][0] == 100.0 and abs(z[3][0] - 5600.0) < 1e-6
    assert 1400 < z[1][0] < 1600 and z[1][0] < z[2][0] < z[3][0]


def test_nullgradgrenze():
    t = [(1000, np.array([283.15, 263.15, 278.15])), (850, np.array([273.15 + 5, 263.15, 271.15])),
         (700, np.array([273.15 - 5, 253.15, 275.15])), (500, np.array([253.15, 243.15, 260.15]))]
    z = [np.full(3, 0.0), np.full(3, 1500.0), np.full(3, 3000.0), np.full(3, 5500.0)]
    fl = freezing_level(t, z)
    assert abs(fl[0] - 2250.0) < 1e-3  # Mitte zwischen +5 und −5
    assert fl[1] == 0.0  # Frost bis zum Boden
    # Warmluftnase: oberste Durchquerung zählt, nicht die bodennahe
    assert 3000.0 < fl[2] < 5500.0


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name)
