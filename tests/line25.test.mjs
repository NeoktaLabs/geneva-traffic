import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setImmediate as tick} from 'node:timers/promises';

const js=['data/line25.js','schedule.js','realtime.js'].map(f=>readFileSync(f,'utf8')).join('\n');
const {route,schedule,realtime}=runInNewContext(js+
  '\nconst schedule=createSchedule(line25); ({route:line25,schedule,realtime:createRealtime(line25,schedule)})',
  {URLSearchParams,AbortSignal});

// Réponses publiques réduites du 24 décembre autour de midi, dans les deux sens.
function replay(id) {
  const data=JSON.parse(readFileSync('tests/fixtures/trip-25-'+id+'.json','utf8'));
  const {trip,passList}=data.trips[0];
  const run=schedule.day(trip.date,null).find(r=>r.id===trip.id && r.serviceDate===trip.date);
  let now=0,calls=0;
  const feed=realtime.create(async()=>{
    calls++;
    return {ok:true,json:async()=>data};
  },()=>now,async()=>[]);
  function read(minute) {
    now=minute*60000;
    return feed.read([run],minute,'').runs[0];
  }
  return {run,passList,read,calls:()=>calls};
}

test('25 vers Vallard · les 22 retards nuls ne déclenchent pas un départ à midi',async()=>{
  const {run,passList,read}=replay(575);
  assert.equal(passList.length,22);
  assert.ok(passList.every(p=>p.delay===0));
  assert.equal(run.begin,720);
  assert.ok(schedule.locate(run,720.5));
  for(const minute of [719.9,720,720.5,721.5,724.5,729]) {
    read(minute);
    await tick();
    const result=read(minute);
    assert.equal(schedule.locate(result,minute),null);
    if(minute<=720) assert.equal(schedule.departures([result],'Genève, Jardin Botanique',minute)[0].at,720);
  }
});

test('25 · un retard à un arrêt futur ne démontre pas le départ',async()=>{
  const {passList,read}=replay(575);
  const p=passList[1];
  p.prognosis.arrival=p.prognosis.departure='2026-12-24T12:03:00+0100';
  p.delay=2;
  read(720.1);
  await tick();
  assert.equal(schedule.locate(read(720.2),720.2),null);
  read(722.9);
  await tick();
  assert.equal(schedule.locate(read(722.95),722.95),null);
  assert.equal(schedule.locate(read(723.05),723.05),null);
  assert.equal(schedule.locate(read(723.25),723.25),null);
  read(723.4);
  await tick();
  assert.ok(schedule.locate(read(723.5),723.5));
});

test('25 vers Jardin Botanique · tracé de Perle du Lac et actualisation à 30 s',async()=>{
  const {read,calls}=replay(239);
  read(719);
  await tick();
  const run=read(719.1);
  const pos=schedule.locate(run,719.5);
  assert.equal(route.stops[run.pattern.ids[pos.next-1]].name,'Genève, Perle du Lac');
  assert.equal(route.stops[run.pattern.ids[pos.next]].name,'Genève, Jardin Botanique');
  assert.deepEqual(schedule.locate(run,719).xy,route.stops[run.pattern.coords[pos.next-1]].xy);
  assert.equal(calls(),1);
  read(719.25);
  assert.equal(calls(),1);
  read(719.5);
  assert.equal(calls(),2);
  assert.equal(schedule.locate(run,720),null);
});
