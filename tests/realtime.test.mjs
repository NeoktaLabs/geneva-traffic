import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setImmediate as tick} from 'node:timers/promises';

const code=['data/line10.js','schedule.js','realtime.js'].map(f=>readFileSync(f,'utf8')).join('\n');
const {schedule,realtime,line10}=runInNewContext(code+'\nconst schedule=createSchedule(line10); ({schedule,realtime:createRealtime(line10,schedule),line10})',{URLSearchParams,AbortSignal});
// Réponse publique du 24.12.2026, transport.opendata.ch /trip, champs utiles seulement.
const sample=JSON.parse(readFileSync('tests/fixtures/trip-869.json','utf8'));
const {id,date}=sample.trips[0].trip;
const run=schedule.day(date,1).find(r=>r.id===id && r.serviceDate===date);
const applied=data=>realtime.apply(run,{received:1,update:realtime.decode(run,data)});

test('Les prévisions déplacent le bus, prolongent la course et décalent les départs',()=>{
  const adjusted=applied(sample);
  assert.equal(adjusted.finish,run.finish+2);
  assert.equal(schedule.locate(run,run.finish),null);
  assert.ok(schedule.locate(adjusted,run.finish));
  assert.deepEqual(schedule.locate(adjusted,626).xy,line10.stops[run.pattern.ids[10]].xy);
  assert.deepEqual(schedule.locate(run,626).xy,line10.stops[run.pattern.ids[11]].xy);
  const station='Vernier, Bouchet';
  assert.equal(schedule.departures([adjusted],station,629)[0].at,631);
  assert.equal(schedule.departures([run],station,629).length,0);
  assert.equal(adjusted.changes[6][0],1);
  assert.equal(adjusted.changes[6][1],2);
  assert.equal(schedule.locate(adjusted,618.5).waiting,true);
  assert.equal(run.times[6][1],617);
});

test('Contrôle de la course, du jour, du parcours et de la chronologie',()=>{
  for (const change of [
    t=>t.trip.date='2026-12-25', t=>t.trip.id='autre', t=>t.operator='Autre',
    t=>t.number='11',t=>t.to='Genève, Rive',t=>t.passList.pop(),
    t=>t.passList[1].station.name='Autre arrêt',
    t=>t.passList[2].prognosis.arrival='2026-12-24T10:02:00+0100'
  ]) {
    const data=structuredClone(sample);
    change(data.trips[0]);
    assert.equal(applied(data),run);
  }
  const data=structuredClone(sample);
  data.trips[0].passList[1].arrival='2026-12-24T10:15:00+0100';
  assert.throws(()=>applied(data),/Édition/);
});

test('Suppression, absence de prévision, retard nul et changements de quai',()=>{
  const data=structuredClone(sample);
  const t=data.trips[0];
  t.cancelled=true;
  assert.equal(schedule.locate(applied(data),626),null);
  t.cancelled=false;
  for (const p of t.passList) {p.prognosis=null;p.delay=null}
  assert.equal(applied(data),run);
  t.passList[4].delay=0;
  t.passList[4].prognosis={platform:'Y'};
  const adjusted=applied(data);
  assert.equal(adjusted.changes[4][1],0);
  assert.equal(adjusted.changes[5][1],null);
  assert.equal(adjusted.platforms[4],'Y');
});

test('Le cache limite les appels et écarte les prévisions périmées après une panne',async()=>{
  let clock=100000,calls=0;
  const feed=realtime.create(async url=>{
    calls++;
    assert.equal(url,'https://transport.opendata.ch/v1/trip?id='+id+'&date='+date);
    if (calls>1) throw Error('Déconnecté');
    return {ok:true,json:async()=>sample};
  },()=>clock);
  const read=()=>feed.read([run],626,'');
  assert.equal(feed.read([run],626,'',false).loading,true);
  assert.equal(calls,0);
  assert.ok(read().loading);
  read();
  await tick();
  assert.equal(read().runs[0].finish,639);
  clock+=29000;
  read();
  assert.equal(calls,1);
  clock+=1000;
  read();
  await tick();
  assert.equal(calls,2);
  assert.equal(read().failed,true);
  assert.equal(read().runs[0].finish,639);
  clock+=61000;
  assert.equal(read().runs[0],run);
});

test('Après minuit, la requête conserve la date de service et respecte HTTP 429',async()=>{
  const night=schedule.day('2026-12-25',1).find(r=>r.shift<0 && r.finish>0);
  let calls=0,clock=0,url;
  const feed=realtime.create(async u=>{
    url=u;calls++;
    return {status:429,ok:false,headers:new Headers({'Retry-After':'180'})};
  },()=>clock);
  feed.read([night],night.begin,'');
  await tick();
  assert.ok(url.endsWith('date=2026-12-24'));
  clock+=140000;
  assert.ok(feed.read([night],night.begin,'').failed);
  assert.equal(calls,1);
  clock+=41000;
  feed.read([night],night.begin,'');
  assert.equal(calls,2);
});

test('Deux relevés concordants, puis correction du dernier passage probable',async()=>{
  let now=100000;
  const response=structuredClone(sample);
  const feed=realtime.create(async()=>({ok:true,json:async()=>response}),()=>now);
  const read=minute=>feed.read([run],minute,'').runs[0];
  read(626);
  await tick();
  assert.equal(read(626).lastPassed,-1);
  now+=30000;
  read(626.5);
  await tick();
  assert.equal(read(626.5).lastPassed,10);
  const stop=response.trips[0].passList[10];
  stop.prognosis.departure='2026-12-24T10:28:00+0100';
  now+=30000;
  read(627);
  await tick();
  const revised=read(627);
  assert.equal(revised.lastPassed,9);
  assert.equal(schedule.locate(revised,627).waiting,true);
});

test('Les courses sont traitées par deux, sans perdre celles en attente',async()=>{
  let running=0,peak=0,calls=0;
  const feed=realtime.create(async()=>{
    calls++;peak=Math.max(peak,++running);
    await tick();
    running--;
    return {ok:true,json:async()=>({trips:[]})};
  },()=>90000);
  const runs=Array.from({length:7},(_,i)=>({...run,key:'test'+i}));
  feed.read(runs,626,'');
  feed.read(runs,626,'');
  for(let i=0;i<7;i++) await tick();
  assert.equal(peak,2);
  assert.equal(calls,7);
});

test('Une réponse suspendue ne redevient pas fraîche au réveil',async()=>{
  let now=100000,resolve;
  const feed=realtime.create(()=>new Promise(done=>{resolve=done}),()=>now);
  feed.read([run],626,'');
  now+=120000;
  resolve({ok:true,json:async()=>sample});
  await tick();
  assert.equal(feed.read([run],628,'',false).runs[0],run);
});
