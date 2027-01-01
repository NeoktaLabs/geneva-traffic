"""Extrait les courses TPG des lignes suivies et les arrêts TPG du GTFS suisse sans décompresser le pays sur disque."""
import csv
import io
import json
import zipfile
from datetime import date, timedelta
from pathlib import Path

cache = Path('.cache')
gtfs = zipfile.ZipFile(cache / 'gtfs.zip')


def rows(table, ids=None):
    # Les tables nationales sont volumineuses. Filtrer la première colonne avant le décodage.
    stream = gtfs.open(table + '.txt')
    if ids is None:
        return csv.DictReader(io.TextIOWrapper(stream, encoding='utf-8-sig'))
    keys = {key.encode() for key in ids}
    header = next(csv.reader([stream.readline().decode('utf-8-sig')]))
    lines = (line.decode() for line in stream if line.partition(b',')[0].strip(b'"') in keys)
    return csv.DictReader(lines, fieldnames=header)


def day(value):
    return date.fromisoformat(value)


def minutes(value):
    hour, minute, second = map(int, value.split(':'))
    if second:
        raise ValueError('Précision à la seconde requise')
    return hour * 60 + minute


numbers = {line['number'] for line in json.loads(Path('network.json').read_text())}
feed = next(rows('feed_info'))
start, end = day(feed['feed_start_date']), day(feed['feed_end_date'])
agency, = (a for a in rows('agency') if a['agency_name'] == 'Transports Publics Genevois')
agency_routes = [r for r in rows('routes') if r['agency_id'] == agency['agency_id']]
routes = {r['route_id']:r['route_short_name'] for r in agency_routes}
trams = {r['route_short_name'] for r in agency_routes if r['route_type'] in ('0', '900')}
if numbers - set(routes.values()):
    raise ValueError('Lignes inconnues ' + str(numbers - set(routes.values())))
all_trips = {t['trip_id']: t for t in rows('trips', routes)}
trips = {key: dict(service=t['service_id'], direction=int(t['direction_id']),
                   headsign=t['trip_headsign'], sjyid=t['original_trip_id'], calls=[])
         for key,t in all_trips.items() if routes[t['route_id']] in numbers}
assert trips and not list(rows('frequencies', trips))
services = {t['service'] for t in trips.values()}
days = (end - start).days + 1
calendars = {sid: ['0'] * days for sid in sorted(services)}
for c in rows('calendar', services):
    week = [c[key] for key in 'monday tuesday wednesday thursday friday saturday sunday'.split()]
    for i in range(days):
        d = start + timedelta(days=i)
        if day(c['start_date']) <= d <= day(c['end_date']):
            calendars[c['service_id']][i] = week[d.weekday()]
for c in rows('calendar_dates', services):
    i = (day(c['date']) - start).days
    if 0 <= i < days:
        calendars[c['service_id']][i] = '1' if c['exception_type'] == '1' else '0'

network = set()
for r in rows('stop_times', all_trips):
    network.add(r['stop_id'])
    if r['trip_id'] not in trips:
        continue
    trips[r['trip_id']]['calls'].append([int(r['stop_sequence']), r['stop_id'],
                                         minutes(r['arrival_time']), minutes(r['departure_time']),
                                         r['pickup_type'] != '1'])
stop_ids = set()
for trip_id, t in trips.items():
    calls = sorted(t['calls'])
    if len(calls) < 2 or any(call[0] != i for i, call in enumerate(calls, 1)):
        raise ValueError('Séquence GTFS-RT incompatible pour ' + trip_id)
    t['calls'] = [call[1:] for call in calls]
    stop_ids.update(call[0] for call in t['calls'])
stops = {}
stations = {}
for s in rows('stops',network):
    stop = dict(name=s['stop_name'],platform=s['platform_code'],
                lon=float(s['stop_lon']),lat=float(s['stop_lat']))
    if s['stop_id'] in stop_ids:
        stops[s['stop_id']] = stop
    code=s['didok']
    if code:
        stations.setdefault(code,dict(id=code,name=stop['name'],points=[],platforms=[]))['points'].append([stop['lon'],stop['lat']])
        if stop['platform']:
            stations[code]['platforms'].append([stop['platform'],stop['lon'],stop['lat']])
assert stops.keys() == stop_ids
(cache / 'stations.json').write_text(json.dumps(list(stations.values()),ensure_ascii=False))
for number in sorted(numbers):
    selected = {key:t for key,t in trips.items() if routes[all_trips[key]['route_id']]==number}
    if not selected:
        raise ValueError('Aucune course pour ' + number)
    ids = {c[0] for t in selected.values() for c in t['calls']}
    used = {t['service'] for t in selected.values()}
    data = dict(start=start.isoformat(),end=end.isoformat(),version=feed['feed_version'],
                routes=sorted(r for r,n in routes.items() if n==number),
                calendars={k: ''.join(v) for k,v in calendars.items() if k in used},
                trips=selected,stops={k:v for k,v in stops.items() if k in ids})
    if number in trams:
        data['mode'] = 'Tram'
    (cache / f'schedule{number}.json').write_text(json.dumps(data,ensure_ascii=False))
with zipfile.ZipFile(cache / 'lines.zip') as archive:
    (cache / 'lines.json').write_bytes(archive.read('TPG_LIGNES.geojson'))


# Recenser aussi les lignes non activées, sans embarquer leurs horaires dans la carte.
inventory = [dict(number=n, mode='Tram' if n in trams else 'Bus',
                  routes=sorted(r for r, name in routes.items() if name == n))
             for n in sorted(set(routes.values()))]
(cache / 'agency.json').write_text(json.dumps(dict(version=feed['feed_version'], lines=inventory)))
