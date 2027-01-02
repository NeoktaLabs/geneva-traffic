import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {collect,freshState,stationIndex} from '../cloud/live.mjs';
import {motionProfile} from '../.cache/shared.mjs';
import {prepare} from '../cloud/learning.mjs';
import {nationalUpdates} from '../cloud/national.mjs';
import {dayStart} from '../cloud/gtfs-rt.mjs';
import {compare} from '../scripts/gtfs-accuracy.mjs';
import {bulletin} from './fixtures/gtfs-feed.mjs';

const lines=JSON.parse(readFileSync('.cache/catalog.txt')).map(prepare);
const version=lines[0].route.version,date='2027-01-12',day='20270112';
const now=Date.parse('2027-01-12T16:00:00Z');
const stations=stationIndex([]);
const jobs=lines.map(line=>({line,run:line.schedule.day(date,null).find(r=>
  r.begin<=1010 && r.finish>1021 && r.shift===0)}));
const trips=jobs.map(({line,run})=>({day,id:run.id,route:line.route.routes[0],
  stops:run.pattern.ids.map((id,i)=>[i+1,id,42]).filter(([seq])=>seq!==2)}));
const pub=now/1000-8;

test('12 lignes · une seule requête suisse, horodatage source, arrêt omis et deux publications distinctes',async()=>{
  const state=freshState(version);
  let stamp=pub,calls=0;
  const request=async(url,options)=>{
    if(new URL(url).hostname==='api.opentransportdata.swiss') {
      assert.equal(options.headers.Authorization,'Bearer exemple');
      calls++;
      return new Response(bulletin(stamp,version,trips));
    }
    assert.equal(options.headers,undefined);
    return new Response(null,{status:503});
  };
  const sample=at=>collect(lines,stations,new Set(),state,at,request,null,'exemple');
  await sample(now);
  for(const {run,line} of jobs) {
    const p=state.trips[run.key];
    assert.equal(p.source,'gtfs-rt');
    assert.equal(p.at,pub*1000);
    assert.equal(p.anchor,-1);
    assert.equal(p.changes[1],null);
    const adjusted=line.shared(run,p,1020,now);
    assert.equal(adjusted.times[1][0],run.times[1][0]+.7);
  }
  await sample(now+10000);
  assert.equal(calls,1);
  await sample(now+31200);
  assert.equal(state.national.status,'duplicate');
  assert.equal(state.trips[jobs[0].run.key].at,pub*1000);
  stamp+=62;
  await sample(now+62400);
  assert.equal(calls,3);
  for(const {run} of jobs) assert.ok(state.trips[run.key].anchor>=0);
  assert.ok(!JSON.stringify(state).includes('exemple'));
});

test('GTFS-RT · une prévision sur une minute exacte reste intacte',()=>{
  const {run,line}=jobs[0];
  const archive=JSON.parse(readFileSync('.cache/durations.txt'));
  const packet={source:'gtfs-rt',at:now,checked:1020,changes:run.times.map(()=>1)};
  const adjusted=line.shared(run,packet,1020,now);
  assert.equal(adjusted.source,'gtfs-rt');
  const result=motionProfile(line.route,adjusted,null,null,archive);
  assert.deepEqual(result.times,adjusted.times.map(([a,d])=>[a,d]));
});

test('Flux direct · refus des bulletins invalides, annulation et doublon',()=>{
  const read=(items,t=pub,v=version)=>nationalUpdates(bulletin(t,v,items),jobs,version,now);
  const t=trips[0];
  assert.equal(read([t],pub-90).status,'stale');
  assert.equal(read([t],pub+90).status,'stale');
  assert.equal(read([t],pub,'ancien').status,'edition');
  assert.equal(read([t,t]).updates.size,0);
  assert.equal(read([{...t,route:'faux'}]).updates.size,0);
  assert.equal(read([{...t,day:'20270111'}]).updates.size,0);
  assert.equal(read([{...t,relation:3,stops:[]}]).updates.get(jobs[0].run.key)[1].cancelled,true);
});

test('HTTP 429 et annulation · pauses indépendantes, repli et retour au direct',async()=>{
  const state=freshState(version),{run}=jobs[0];
  let calls=0,legacy=0;
  const sample=at=>collect(lines,stations,new Set(['@'+run.key]),state,at,async url=>{
    if(new URL(url).hostname==='api.opentransportdata.swiss') {
      if(!calls++) return new Response(null,{status:429,headers:{'Retry-After':'180'}});
      return new Response(bulletin(Math.floor(at/1000)-4,version,[{...trips[0],relation:3,stops:[]}]));
    }
    if(new URL(url).searchParams.get('id')===run.id) legacy++;
    return new Response(null,{status:503});
  },null,'exemple');
  await sample(now);
  assert.ok(legacy);
  await sample(now+150000);
  assert.equal(calls,1);
  state.retryAt=now+240000;
  await sample(now+180000);
  assert.equal(calls,2);
  assert.equal(state.trips[run.key].cancelled,true);
  assert.equal(state.trips[run.key].source,'gtfs-rt');
});

test('Une publication incomplète ne remplace pas une prévision suisse récente par le secours',async()=>{
  const {run}=jobs[0],state=freshState(version);
  let legacy=0;
  const sample=(at,items)=>collect(lines,stations,new Set(['@'+run.key]),state,at,async url=>{
    if(new URL(url).hostname==='api.opentransportdata.swiss')
      return new Response(bulletin(at/1000-8,version,items));
    if(new URL(url).searchParams.get('id')===run.id) legacy++;
    return new Response(null,{status:503});
  },null,'exemple');
  await sample(now,trips);
  await sample(now+31000,trips.slice(1));
  assert.equal(legacy,0);
  assert.equal(state.trips[run.key].at,pub*1000);
  await sample(now+62000,trips.slice(1));
  assert.equal(legacy,0);
  await sample(now+93000,trips.slice(1));
  assert.equal(legacy,1);
  state.trips[run.key]={at:now+123000,changes:[]};
  await sample(now+124000,[{...trips[0],relation:3,stops:[]}]);
  assert.equal(state.trips[run.key].cancelled,true);
  assert.equal(state.trips[run.key].source,'gtfs-rt');
});

test('Évaluation · même course et arrêt, avant le passage, REAL uniquement, doublons exclus',()=>{
  const date='2026-12-29',origin=dayStart('20261229');
  const row='29.12.2026;85:881:1;85:881;TPG;TPG;Bus;85:881:1;1;;B;false;false;8592843;Jardin Botanique;29.12.2026 04:37;29.12.2026 04:38:19;REAL;29.12.2026 04:37;29.12.2026 04:38:19;REAL;false;ch:1:sloid:92843';
  const planned=origin+4*3600+37*60;
  const p={day:date,number:'1',trip:'85:881:1',stop:'ch:1:sloid:92843',planned,
    published:planned-80,at:planned-60,previous:planned+60,direct:planned+78};
  const result=compare(date,[p,{...p,at:p.at+5,direct:planned}],row).total;
  assert.equal(result.count,1);
  assert.equal(result.direct.mae,1);
  assert.equal(result.previous.mae,19);
  for(const csv of [row+'\n'+row,row.replace('REAL','PROGNOSE'),row.replace('92843','99999').replace('92843','99999')])
    assert.equal(compare(date,[p],csv).total,null);
  assert.equal(compare(date,[{...p,at:planned+79,published:planned+70}],row).total,null);
});

test('La date de collecte du secours ne bloque pas une publication suisse fraîche',async()=>{
  const state=freshState(version),{run,line}=jobs[0];
  state.trips[run.key]={at:now-10400,changes:run.times.map(()=>1)};
  const sample=at=>collect(lines,stations,new Set(),state,at,async url=>
    new URL(url).hostname==='api.opentransportdata.swiss'?
      new Response(bulletin(at/1000-25,version,trips)):new Response(null,{status:503}),null,'exemple');
  await sample(now);
  assert.equal(state.trips[run.key].at,now-25000);
  assert.equal(state.trips[run.key].source,'gtfs-rt');
  assert.equal(state.trips[run.key].stableArrival,undefined);
  assert.ok(state.national.byLine[line.route.number].accepted);
  await sample(now+31000);
  assert.ok(jobs.some(({run})=>state.trips[run.key].stableArrival));
});

test('Un arrêt futur déjà passé depuis plus de cinq minutes invalide la course suspecte uniquement',()=>{
  const {line}=jobs[0];
  const bad={...trips[0],stops:trips[0].stops.map(([n,id])=>[n,id,0,0,pub-1836])};
  const result=nationalUpdates(bulletin(pub,version,[bad,trips[1]]),jobs,version,now);
  assert.equal(result.byLine[line.route.number].early,1);
  assert.ok(!result.updates.has(jobs[0].run.key));
  assert.ok(result.updates.has(jobs[1].run.key));
});

test('Le bulletin validé est publié avant les appels de secours',async()=>{
  const state=freshState(version);
  let early=false,requests=0;
  const result=await collect(lines,stations,new Set(),state,now,async url=>{
    if(new URL(url).hostname==='api.opentransportdata.swiss')
      return new Response(bulletin(pub,version,trips));
    requests++;
    return new Response(null,{status:503});
  },batch=>{
    early=requests===0 && batch.changed[jobs[0].run.key]?.source==='gtfs-rt';
  },'exemple');
  assert.ok(requests>0);
  assert.ok(early);
  assert.ok(!Object.hasOwn(result.changed,jobs[0].run.key));
});
