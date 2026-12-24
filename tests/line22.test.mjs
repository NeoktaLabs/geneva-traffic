import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code=['data/line22.js','schedule.js','realtime.js'].map(f=>readFileSync(f,'utf8')).join('\n');
const {route,schedule,realtime}=runInNewContext(code+`
  const schedule=createSchedule(line22);
  ({route:line22,schedule,realtime:createRealtime(line22,schedule)})
`);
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
