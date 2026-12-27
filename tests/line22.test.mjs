import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code=['data/line22.js','schedule.js','realtime.js'].map(f=>readFileSync(f,'utf8')).join('\n');
const {route,schedule,realtime}=runInNewContext(code+`
  const schedule=createSchedule(line22);
  ({route:line22,schedule,realtime:createRealtime(line22,schedule)})
`,{URLSearchParams,AbortSignal});
const date='2026-12-24';

test('Ligne 22 · 32 arrêts par sens, le même itinéraire commercial en ordre inverse',()=>{
  assert.equal(Object.keys(route.trips).length,549);
  const [out,back]=schedule.main.map(p=>p.ids.map(id=>route.stops[id].name));
  assert.equal(out.length,32);
  assert.equal(out[0],'Genève, Jardin Botanique');
  assert.equal(out.at(-1),'Carouge GE, Rondeau');
  assert.deepEqual(out,back.reverse());
  assert.equal(new Set(out.map(schedule.short)).size,32);
  for(const pattern of route.patterns) {
    pattern.links.forEach((id,i)=>{
      const {path,source}=route.segments[id];
      assert.equal(source,'22');
      assert.deepEqual(path[0],route.stops[pattern.coords[i]].xy);
      assert.deepEqual(path.at(-1),route.stops[pattern.coords[i+1]].xy);
    });
  }
});

test('Deux sens simultanés · courses, flèches et départs des deux quais',()=>{
  const all=schedule.day(date,null);
  const one=schedule.day(date,0),two=schedule.day(date,1);
  assert.equal(all.length,one.length+two.length);
  const active=all.map(r=>schedule.locate(r,638)).filter(Boolean);
  assert.equal(active.length,6);
  assert.equal(active.filter(v=>v.run.direction===1).length,3);
  for(const r of all) {
    for(let minute=r.begin;minute<r.finish;minute+=0.5) {
      const pos=schedule.locate(r,minute);
      assert.ok(Number.isFinite(pos.bearing) && pos.xy.every(Number.isFinite));
    }
  }
  const board=schedule.departures(all,'Vernier, Bouchet',638);
  assert.equal(new Set(board.slice(0,4).map(d=>d.run.direction)).size,2);
  assert.ok(board.every((d,i)=>!i || d.at>=board[i-1].at));
});

for(const id of [166,455]) {
  test('Ligne 22 · rapprochement de la course '+id+' avec les prévisions enregistrées',()=>{
    const data=JSON.parse(readFileSync('tests/fixtures/trip-22-'+id+'.json','utf8'));
    const run=schedule.day(date,null).find(r=>r.id===data.trips[0].trip.id && r.serviceDate===date);
    const update=realtime.decode(run,data);
    assert.ok(update.changes.some(pair=>pair.some(v=>v>0)));
    assert.equal(run.direction,id===166?0:1);
    data.trips[0].number='10';
    assert.equal(realtime.decode(run,data),null);
  });
}

// Extrait public du 24 décembre 2026. Départ théorique à 11 h 32,
// prévision à 11 h 34 et passage à Sécheron à 11 h 35.
const delayed=JSON.parse(readFileSync('tests/fixtures/trip-22-230.json','utf8'));
const trip=delayed.trips[0];
const jardin=schedule.day(date,0).find(r=>r.id===trip.trip.id && r.serviceDate===date);
const planned=Date.parse('2026-12-24T11:32:00+01:00');
const announced={number:'22',operator:'TPG',destination:jardin.headsign,trip:trip.trip,
  planned,at:planned+120000,delay:2};

function replay(data,rows) {
  let now=planned;
  const calls=[];
  const feed=realtime.create(async url=>{
    calls.push(url);
    return {ok:true,json:async()=>data};
  },()=>now,async name=>{
    assert.equal(name,'Genève, Jardin Botanique');
    return rows;
  });
  return {calls,read(minute,online=true) {
    now=planned+(minute-692)*60000;
    const run=feed.read([jardin],minute,'',online).runs[0];
    return schedule.locate(run,minute);
  }};
}

test('Jardin Botanique · aucun faux départ à 11 h 32, nouvelle lecture après 11 h 34',async()=>{
  const {read,calls}=replay(delayed,[announced]);
  assert.equal(jardin.begin,692);
  assert.ok(schedule.locate(jardin,692.25));
  assert.equal(read(691.9),null);
  await tick();
  assert.equal(read(692.1),null);
  assert.equal(read(693.9),null);
  await tick();
  assert.equal(read(694.01),null);
  assert.equal(read(694.3),null);
  assert.equal(calls.length,2);
  assert.equal(read(694.4),null);
  await tick();
  const pos=read(694.5);
  assert.equal(pos.run.begin,694);
  assert.equal(pos.next,1);
  assert.equal(pos.run.times[1][0],695);
  assert.equal(calls.length,3);
});

test('Jardin Botanique · retard signalé uniquement au quai et perte de connexion',async()=>{
  const optimistic=structuredClone(delayed);
  const first=optimistic.trips[0].passList[0];
  first.prognosis.departure=first.departure;
  first.delay=0;
  const {read}=replay(optimistic,[announced]);
  assert.equal(read(692.1),null);
  await tick();
  assert.equal(read(692.2),null);
  assert.equal(read(693.9,false),null);
  assert.equal(read(694.3,false),null);
  assert.ok(read(696.1,false));
});

test('Jardin Botanique · une autre course, date ou destination ne bloque pas le bon bus',async()=>{
  const rows=[
    {...announced,trip:{...trip.trip,id:'autre'}},
    {...announced,trip:{...trip.trip,date:'2026-12-23'}},
    {...announced,destination:'Genève, Nations'},
    {...announced,planned:planned+60000}
  ].map(d=>({...d,at:planned+300000,delay:5}));
  const {read}=replay(delayed,rows);
  assert.equal(read(694.1),null);
  await tick();
  assert.ok(read(694.15));
});

test('Jardin Botanique · horaire seul, absence de position même après le premier tronçon',async()=>{
  const {read}=replay({trips:[]},[]);
  read(692.1);
  await tick();
  assert.equal(read(693.9),null);
  await tick();
  assert.equal(read(694.1),null);
});
