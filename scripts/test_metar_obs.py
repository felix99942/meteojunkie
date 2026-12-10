"""Tests des METAR-Lesers der Stationsebene: python3 scripts/test_metar_obs.py (oder pytest)."""

from datetime import datetime, timezone

from metar_obs import merge_state, metar_ww, nominal_hour, rmk_values, without_synop_neighbour


def t(h, m):
    return datetime(2026, 12, 10, h, m, tzinfo=timezone.utc)


def test_termin_der_us_routinemeldung():
    assert nominal_hour(t(11, 53)) == t(12, 0)
    assert nominal_hour(t(12, 10)) == t(12, 0)


def test_niederschlag_aus_den_bemerkungen():
    v = rmk_values('METAR KJFK 101153Z 18010KT RMK AO2 SLP125 P0012 60034 70056 4/002', t(11, 53))
    assert v['rr'][1] == [3.0, '2026-12-10T12:00Z']
    assert v['rr'][6] == [8.6, '2026-12-10T12:00Z']  # 00/06/12/18: 6 h
    assert v['rr'][24] == [14.2, '2026-12-10T12:00Z']
    assert v['sd'] == [5, '2026-12-10T12:00Z']
    # 03/09/15/21: dieselbe Gruppe gilt 3 h
    assert rmk_values('METAR KJFK 101453Z RMK AO2 60010', t(14, 53))['rr'] == {3: [2.5, '2026-12-10T15:00Z']}
    assert rmk_values('METAR EDDM 101450Z 24010KT 9999 FEW030 07/03 Q1010', t(14, 50)) == {}


def test_wettergruppen():
    assert metar_ww('-RA') == 61
    assert metar_ww('+TSRA') == 97
    assert metar_ww('TSGR') == 96
    assert metar_ww('-SHSN') == 85
    assert metar_ww('-FZRA') == 66
    assert metar_ww('BR') == 10
    assert metar_ww('VCSH') == 16
    assert metar_ww('') is None


def test_summen_ueberdauern_die_naechste_meldung():
    s = {'id': 'KJFK'}
    st = merge_state({}, [(s, {'rr': {6: [8.6, '2026-12-10T12:00Z']}})], t(12, 0))
    st = merge_state(st, [(s, {'rr': {1: [0.0, '2026-12-10T13:00Z']}})], t(13, 0))
    assert st['KJFK']['rr'] == {'6': [8.6, '2026-12-10T12:00Z'], '1': [0.0, '2026-12-10T13:00Z']}
    # nach 26 h fällt die Summe heraus
    assert merge_state(st, [], datetime(2026, 12, 11, 16, tzinfo=timezone.utc)) == {}


def test_metar_nur_ohne_synop_in_der_naehe():
    synop = [{'id': '11120', 'lat': 47.26, 'lon': 11.35}]
    metars = [{'id': 'LOWI', 'lat': 47.26, 'lon': 11.34}, {'id': 'KJFK', 'lat': 40.64, 'lon': -73.78}]
    assert [m['id'] for m in without_synop_neighbour(metars, synop)] == ['KJFK']


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
    print('ok')
