"""Index GTFS temporaire de toutes les courses TPG, sans modifier les données de la carte."""
import csv
import io
import json
import sys
import zipfile
from datetime import date, timedelta
from pathlib import Path

target = date.fromisoformat(sys.argv[1])
days = [target + timedelta(days=offset) for offset in (-1, 0, 1)]
archive = zipfile.ZipFile(sys.argv[2] if len(sys.argv) > 2 else '.cache/gtfs.zip')


def rows(table, selected=None):
    stream = archive.open(table + '.txt')
    if selected is None:
        return csv.DictReader(io.TextIOWrapper(stream, encoding='utf-8-sig'))
    # Les tables suisses commencent par l’identifiant à filtrer.
    keys = {key.encode() for key in selected}
    header = next(csv.reader([stream.readline().decode('utf-8-sig')]))
    return csv.DictReader((line.decode() for line in stream
                           if line.partition(b',')[0].strip(b'"') in keys), fieldnames=header)


def seconds(value):
    h, m, s = map(int, value.split(':'))
    return h*3600 + m*60 + s


feed = next(rows('feed_info'))
if not date.fromisoformat(feed['feed_start_date']) <= target <= date.fromisoformat(feed['feed_end_date']):
    raise SystemExit('Date hors du calendrier de cette archive GTFS.')
agency, = (r for r in rows('agency') if r['agency_name'] == 'Transports Publics Genevois')
routes = {r['route_id']: r['route_short_name'] for r in rows('routes') if r['agency_id'] == agency['agency_id']}
services = {}
for day in days:
    stamp = day.strftime('%Y%m%d')
    weekday = 'monday tuesday wednesday thursday friday saturday sunday'.split()[day.weekday()]
    ids = {r['service_id'] for r in rows('calendar')
           if r['start_date'] <= stamp <= r['end_date'] and r[weekday] == '1'}
    for r in rows('calendar_dates'):
        if r['date'] == stamp:
            (ids.add if r['exception_type'] == '1' else ids.discard)(r['service_id'])
    services[stamp] = ids

trips = {}
for row in rows('trips', routes):
    dates = [day for day, ids in services.items() if row['service_id'] in ids]
    if dates:
        trips[row['trip_id']] = dict(route=row['route_id'], original=row['original_trip_id'], dates=dates, calls=[])
for row in rows('stop_times', trips):
    trips[row['trip_id']]['calls'].append([int(row['stop_sequence']), row['stop_id'],
                                         seconds(row['arrival_time']), seconds(row['departure_time'])])
for trip in trips.values():
    trip['calls'].sort()
    if len(trip['calls']) < 2:
        raise SystemExit('Course sans parcours complet')
data = dict(version=feed['feed_version'], date=target.isoformat(), routes=routes, trips=trips)
output = Path('.cache/gtfs-index-' + target.isoformat() + '.json')
tmp = output.with_suffix('.tmp')
tmp.write_text(json.dumps(data, separators=(',', ':')))
tmp.replace(output)
print(target, feed['feed_version'], len(trips), 'courses (veille, jour et lendemain)', output.stat().st_size, 'octets')
