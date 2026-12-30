import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {motionProfile,createRealtime} from '../.cache/shared.mjs';
import {prepare} from '../cloud/learning.mjs';
import {recentTimes} from '../cloud/live.mjs';

const archive=runInNewContext(readFileSync('data/durations.js','utf8')+'\ngenevaDurations');
const lines=JSON.parse(readFileSync('.cache/catalog.txt')).map(prepare);
const {route,schedule,decode}=lines.find(l=>l.route.number==='25');
function replay(id) {
  const data=JSON.parse(readFileSync('tests/fixtures/trip-25-'+id+'.json'));
  const trip=data.trips[0].trip;
  const run=schedule.day(trip.date,null).find(r=>r.id===trip.id);
  return {...run,...decode(run,data)};
}
test('Archives · douze lignes, deux directions, horaires publics immuables et trajectoires chronologiques',()=>{
  for(const line of lines) {
    const {route,schedule}=line;
    assert.equal(archive.version,route.version);
    const byLine=archive.stats[route.number];
    for(const direction of [0,1]) {
      assert.ok(Object.keys(byLine.all).some(k=>k.startsWith(direction+'-')));
      for(const date of ['2026-12-24','2026-12-27']) {
        const runs=schedule.day(date,direction).filter(r=>r.shift===0);
        assert.ok(runs.length);
        for(const run of runs) {
          const original=JSON.stringify(run.times);
          const live={...run,changes:run.times.map(()=>[1,1])};
          const motion=motionProfile(route,live,null,null,archive);
          if(!motion) continue;
          let last=motion.times[0][1];
          for(const [a,d] of motion.times.slice(1)) {
            assert.ok(a>last && d>=a,route.number+' '+run.key+' '+[a,d,last]);
            last=d;
          }
          const pos=schedule.locate(live,(live.begin+live.finish)/2,null,null,archive);
          assert.ok(pos?.xy.every(Number.isFinite));
          assert.equal(JSON.stringify(run.times),original);
        }
      }
    }
  }
});
test('25 · Malagnou et Florence à 11 h 33, le départ probable conditionne la progression',()=>{
  const run=replay(239);
  assert.equal(run.times[4][1],run.times[5][0]);
  for(const lastPassed of [3,4,5]) {
    const live={...run,lastPassed};
    const {times}=motionProfile(route,live,null,null,archive);
    assert.ok((times[5][0]-times[4][1])*60>=9.99);
    const pos=schedule.locate(live,(times[5][0]+times[4][1])/2,null,null,archive);
    assert.equal(pos.next,lastPassed===3?4:5);
    if(lastPassed===3) {
      assert.equal(pos.live.held,true);
      assert.deepEqual(pos.xy,route.stops[run.pattern.coords[4]].xy);
    }
    assert.ok(pos.profile.base[1]>=5 && !pos.waiting);
    assert.equal(times[5][1],694);
  }
});
test('25 · secondes disponibles, attentes et départs incertains restent prioritaires',()=>{
  const run=replay(239);
  run.times[4]=[693+11/60,693+11/60,1];
  run.times[5]=[693+43/60,694+2/60,1];
  const times=motionProfile(route,run,null,null,archive).times;
  assert.deepEqual(times[4],run.times[4].slice(0,2));
  assert.deepEqual(times[5],run.times[5].slice(0,2));
  assert.equal(schedule.locate(run,693.9,null,null,archive).waiting,true);
  const base=replay(575);
  const {shared}=createRealtime(route,schedule);
  const packet={changes:base.changes,boardChecked:true,at:1,checked:721,passed:1,recent:{0:48}};
  const guarded=shared(base,packet,721,2);
  assert.equal(guarded.recent[0],48);
  assert.equal(schedule.locate(guarded,721,null,null,archive),null);
  assert.equal(motionProfile(route,{...base,cancelled:true},null,null,archive),null);
});
test('Médiane des cinq dernières courses · sens, doublons, corrections et expiration',()=>{
  const line={},now=Date.now();
  function add(key,offset,duration=60,direction=0,stable=true) {
    const at=now+offset*60000,checked=720+offset;
    const run={key,direction,pattern:{links:[42]}};
    const update={times:[[checked-2,checked-2],[checked-2+duration/60,checked+1]],changes:[[1,1],[1,1]]};
    const packet={checked,boardChecked:true};
    recentTimes(line,run,update,{at:at-30000,checked:checked-.5,changes:[1,stable?1:2]},packet,at);
    return packet.recent?.[0];
  }
  for(const [i,d] of [0,30,80,100,120].entries()) assert.equal(add(i,i*5,d),undefined);
  assert.equal(add(4,20,120),undefined);
  assert.equal(add('x',25,60,1),undefined);
  assert.equal(add('y',25,60,0,false),80);
  assert.equal(add(4,26,60,0,false),undefined);
  assert.equal(add(6,27),undefined);
  assert.equal(add(7,130),undefined);
});
test('Ralentissement local, tendance récente et prévision déjà retardée',()=>{
  const run=replay(575);
  const slow={factor:()=>2};
  const profile=(r,traffic)=>motionProfile(route,r,traffic,null,archive).profiles[0];
  const normal=profile(run,null);
  assert.ok(profile({...run,recent:{0:125}},null).duration>normal.duration);
  run.times[1][0]=run.times[1][1]=720;
  assert.ok(profile(run,slow).duration>normal.duration);
  run.times[1][0]=run.times[1][1]=723;
  assert.equal(profile(run,slow).duration,normal.duration);
});
