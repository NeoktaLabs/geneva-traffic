"""Extrait les courses TPG des lignes 10 et 22 du GTFS suisse sans décompresser le pays sur disque."""
import sys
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


number = sys.argv[1] if len(sys.argv)>1 else '10'
feed = next(rows('feed_info'))
start, end = day(feed['feed_start_date']), day(feed['feed_end_date'])
agency, = (a for a in rows('agency') if a['agency_name'] == 'Transports Publics Genevois')
routes = {r['route_id'] for r in rows('routes')
          if r['agency_id'] == agency['agency_id'] and r['route_short_name'] == number}
trips = {t['trip_id']: dict(service=t['service_id'], direction=int(t['direction_id']),
                            headsign=t['trip_headsign'], sjyid=t['original_trip_id'], calls=[])
         for t in rows('trips', routes)}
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

for r in rows('stop_times', trips):
    trips[r['trip_id']]['calls'].append([int(r['stop_sequence']), r['stop_id'],
                                         minutes(r['arrival_time']), minutes(r['departure_time']),
                                         r['pickup_type'] != '1'])
stop_ids = set()
for t in trips.values():
    assert len(t['calls']) >= 2
    t['calls'] = [call[1:] for call in sorted(t['calls'])]
    stop_ids.update(call[0] for call in t['calls'])
stops = {s['stop_id']: dict(name=s['stop_name'], platform=s['platform_code'],
                           lon=float(s['stop_lon']), lat=float(s['stop_lat']))
         for s in rows('stops', stop_ids)}
assert stops.keys() == stop_ids
data = dict(start=start.isoformat(), end=end.isoformat(), version=feed['feed_version'],
            routes=sorted(routes), calendars={k: ''.join(v) for k, v in calendars.items()},
            trips=trips, stops=stops)
(cache / f'schedule{number}.json').write_text(json.dumps(data, ensure_ascii=False))
with zipfile.ZipFile(cache / 'lines.zip') as archive:
    (cache / 'lines.json').write_bytes(archive.read('TPG_LIGNES.geojson'))
