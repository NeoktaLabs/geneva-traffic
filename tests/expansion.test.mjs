import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {PbfWriter} from 'pbf';
import {prepare} from '../cloud/learning.mjs';
import {validArchive} from '../cloud/calibration.mjs';
import {collect,stationIndex,freshState,scopedFrame,broadcast} from '../cloud/live.mjs';
import {nationalUpdates} from '../cloud/national.mjs';
import {compare} from '../scripts/gtfs-accuracy.mjs';
import {bulletin} from './fixtures/gtfs-feed.mjs';

const json=file=>JSON.parse(readFileSync('.cache/'+file+'.txt'));
const lines=json('worker-routes').map(prepare);
const archive=json('durations');
const now=Date.parse('2027-01-12T16:00:00Z'),date='2027-01-12';
const line=lines[0],version=line.route.version;
const run=line.schedule.day(date,null).find(r=>r.begin<1015 && r.finish>1025);

test('Catalogue compact · mêmes horaires, sommets et durées que la carte pour chaque ligne',()=>{
  for(const [index,route] of json('catalog').entries()) {
    const other=lines[index];
    const raw=prepare(route);
    assert.deepEqual(other.schedule.day(date,null).map(r=>[r.key,r.begin,r.finish,r.times]),
      raw.schedule.day(date,null).map(r=>[r.key,r.begin,r.finish,r.times]));
    for(const [i,s] of route.segments.entries()) {
      assert.deepEqual(other.route.segments[i].path,s.path);
      assert.deepEqual([...other.route.segments[i].lengths],s.lengths);
    }
  }
});

test('Collecte indexée · le retard prolonge une course hors fenêtre',async()=>{
  const state=freshState(version);
  const ended=line.schedule.day(date,null).find(r=>r.finish>=975 && r.finish<=995);
  assert.ok(ended);
  state.trips[ended.key]={at:now-3000,end:1030};
  await collect([line],stationIndex([]),new Set(['@'+ended.key]),state,now,async()=>new Response(null,{status:503}));
  assert.ok(line.current.length<line.day.length/2);
  assert.equal(state.attempts[ended.key],now);
});

test('WebSocket · réutiliser les filtres et transmettre aussi les suppressions',()=>{
  const ids=new Map([['a','10'],['b','11']]);
  const frame={trips:{'a/2027-01-12':null,'b/2027-01-12':{at:now}},alerts:[{number:'11'}]};
  const sent=[];
  const clients=['10','11','10',''].map(scope=>({deserializeAttachment:()=>({scope}),send:s=>sent.push(JSON.parse(s))}));
  broadcast(clients,frame,{},ids);
  assert.deepEqual(sent[0].trips,{'a/2027-01-12':null});
  assert.deepEqual(sent[1].trips,{'b/2027-01-12':{at:now}});
  assert.deepEqual(sent[0],sent[2]);
  assert.deepEqual(sent[3],frame);
  assert.deepEqual(scopedFrame(frame,'10',ids).trips,sent[0].trips);
});

test('Apprentissage · une ligne sans données ne bloque pas ses voisines',()=>{
  const partial=structuredClone(archive);
  delete partial.stats['11'];
  assert.ok(validArchive(partial,lines,date));
  assert.ok(!validArchive({...partial,stats:{}},lines,date));
  partial.stats.xyz={};
  assert.ok(!validArchive(partial,lines,date));
});

test('Virage · ralentissement monotone, départ et arrivée conservés',()=>{
  const {curveDistance,easedProgress}=runInNewContext(readFileSync('schedule.js','utf8')+';({curveDistance,easedProgress})');
  const path=Array.from({length:41},(_,i)=>[Math.min(100,i*5),Math.max(0,i*5-100)]);
  const segment={source:'11',path,lengths:path.map((_,i)=>i*5)};
  const dist=Array.from({length:201},(_,i)=>curveDistance(segment,i));
  assert.ok(dist.every((d,i)=>!i || d>dist[i-1]));
  assert.equal(dist[0],0);
  assert.equal(dist[200],200);
  assert.ok(dist[105]-dist[95]<dist[65]-dist[55]);
  assert.ok(easedProgress(.02,30,200)<.02);
  assert.ok(easedProgress(.98,30,200)>.98);
});

test('GTFS-RT · arrêt sauté distinct de NO_DATA et déviation limitée à sa ligne et à sa période',()=>{
  const trip={id:run.id,day:'20270112',route:line.route.routes[0],
    stops:[[2,run.pattern.ids[1],0,1],[3,run.pattern.ids[2],0,2]]};
  const p=new PbfWriter();
  for(const [i,end] of [now/1000+20,now/1000-1].entries()) p.writeMessage(2,(_,e)=>{
    e.writeStringField(1,'detour-'+i);
    e.writeMessage(5,(_,a)=>{
      a.writeMessage(1,(_,period)=>period.writeVarintField(2,end));
      a.writeMessage(5,(_,target)=>target.writeStringField(2,trip.route));
      a.writeVarintField(7,4);
      a.writeMessage(10,(_,header)=>header.writeMessage(1,(_,t)=>{
        t.writeStringField(1,'Déviation test');
        t.writeStringField(2,'fr');
      }));
    });
  });
  const bytes=Buffer.concat([bulletin(now/1000,version,[trip]),p.finish()]);
  const result=nationalUpdates(bytes,[{line,run}],version,now);
  assert.equal(result.updates.size,0);
  assert.equal(result.alerts.length,2);
  assert.equal(result.alerts[0].title,'Déviation test');
  assert.equal(result.alerts[0].until,now+20000);
  assert.equal(result.alerts[1].index,1);
});

test('Bilan · exclusion des passages futurs annoncés dans le passé',()=>{
  const p={day:date,trip:'x',number:'11',planned:1000,published:950,at:955,direct:120,previous:1000};
  assert.equal(compare(date,[p],'').rejected,1);
});
