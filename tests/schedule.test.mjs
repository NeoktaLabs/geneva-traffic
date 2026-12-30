import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code = ['data/line10.js','schedule.js'].map(f=>readFileSync(f,'utf8')).join('\n');
const {line10,schedule} = runInNewContext(code+'\n;({line10,schedule:createSchedule(line10)})');
const {trips,stops,patterns,segments} = line10;

test('Dernier passage de la veille · secondes positives après minuit',()=>{
  assert.equal(schedule.stamp(-.3),'23:59:42');
  assert.equal(schedule.stamp(1440),'00:00');
  assert.equal(schedule.stamp(1439.999),'00:00');
});

test('Extrait TPG 10, version et séquences de référence',()=>{
  assert.equal(line10.version,'20261219');
  assert.equal(line10.routes.join(),'92-10-H-j27-1');
  assert.equal(Object.keys(trips).length,1151);
  const [rive,airport]=schedule.main.map(p=>p.ids.map(id=>stops[id].name));
  assert.equal(rive.length,16);
  assert.equal(airport.length,19);
  assert.equal(rive[0],airport.at(-1));
  assert.equal(rive.at(-1),airport[0]);
  assert.ok(rive.includes('Genève, Servette') && !rive.includes('Genève, Charmilles'));
  assert.ok(airport.includes('Genève, Charmilles') && !airport.includes('Genève, Servette'));
});

test('Les tronçons de toutes les variantes relient les bons arrêts',()=>{
  for (const p of patterns) {
    assert.equal(p.links.length,p.ids.length-1);
    p.links.forEach((id,i)=>{
      const {path,lengths}=segments[id];
      assert.deepEqual(path[0],stops[p.coords[i]].xy);
      assert.deepEqual(path.at(-1),stops[p.coords[i+1]].xy);
      assert.ok(lengths.at(-1)>0 && lengths.at(-1)<1600);
      assert.equal(stops[p.coords[i]].name,stops[p.ids[i]].name);
    });
  }
});

test('Interpolation finie sur chaque course, y compris les minutes identiques et les attentes',()=>{
  for (const t of Object.values(trips)) {
    const run={...t,pattern:patterns[t.pattern],begin:t.times[0][1],finish:t.times.at(-1)[0],shift:0};
    assert.equal(schedule.locate(run,run.begin-1),null);
    assert.equal(schedule.locate(run,run.finish),null);
    for (let m=run.begin;m<run.finish;m+=.5) {
      const pos=schedule.locate(run,m);
      assert.ok(pos.xy.every(Number.isFinite));
      assert.ok(run.times[pos.next][0]>m);
      if (pos.waiting) assert.deepEqual(pos.xy,stops[run.pattern.coords[pos.next-1]].xy);
    }
  }
});

test('Jours fériés, lendemain, courses après minuit et limites de validité',()=>{
  const runs = schedule.day('2026-12-24',0);
  assert.equal(runs.filter(r=>!r.shift).length,96);
  assert.equal(schedule.day('2026-12-25',0).filter(r=>!r.shift).length,73);
  assert.ok(runs.find(r=>r.shift===-1440 && schedule.locate(r,60)));
  assert.equal(schedule.time(1510),'01:10');
  assert.ok(schedule.departures(runs,'Genève-Aéroport, Terminal',1439).some(d=>d.at>=1440));
  assert.equal(schedule.departures(runs,'Genève, Rive',0).length,0);
  assert.equal(schedule.day('2027-12-15',1).length,0);
});
