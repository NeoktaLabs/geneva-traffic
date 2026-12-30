import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mergeNationalBoard} from '../.cache/shared.mjs';
import {collect,freshState,stationIndex} from '../cloud/live.mjs';
import {prepare,learnNational} from '../cloud/learning.mjs';
import {dayStart} from '../cloud/gtfs-rt.mjs';
import {dailyReport} from '../scripts/calibration.mjs';
import {checkReports,projections} from '../cloud/calibration.mjs';
import {bulletin} from './fixtures/gtfs-feed.mjs';
import {localWorker} from '../scripts/local-worker.mjs';
import {Response as WorkerResponse} from 'miniflare';

const routes=JSON.parse(readFileSync('.cache/catalog.txt'));
const lines=routes.map(prepare);
const day='2026-12-24',stamp=day.replaceAll('-',''),base=dayStart(stamp)*1000;
const now=base+720*60000,version=routes[0].version;
const archive=JSON.parse(readFileSync('.cache/durations.txt'));
const jobs=lines.map(line=>({line,run:line.schedule.day(day,null).find(r=>r.begin>=720 && r.shift===0)}));
const trips=jobs.map(({line,run})=>({id:run.id,day:stamp,route:line.route.routes[0],
  stops:run.pattern.ids.map((s,i)=>[i+1,s,42])}));
const stations=stationIndex(JSON.parse(readFileSync('.cache/stations.txt')));

test('Tableaux des 12 lignes · priorité au bulletin, report des secondes, quai et autres lignes conservés',()=>{
  for(const {line,run} of jobs) {
    const id=run.pattern.ids[1],stop=line.route.stops[id];
    const packet={at:now,source:'gtfs-rt',checked:720,changes:run.times.map(()=>.7)};
    packet.changes[1]=null;
    const old={number:line.route.number,operator:'TPG',trip:{id:run.id,date:day},
      at:base+run.times[1][1]*60000,planned:base+run.times[1][1]*60000,platform:'Z'};
    const extra={...old,trip:{id:'hors-carte',date:day},number:'99'};
    const live={trips:new Map([[run.key,packet]]),board:{at:now,rows:[old,extra]}};
    const b=mergeNationalBoard(routes,live,stop.name,now);
    const row=b.rows.find(r=>r.key===run.key && r.planned===old.planned);
    assert.equal(row.at,old.at+42000);
    assert.equal(row.delay,.7);
    assert.equal(row.platform,'Z');
    assert.ok(b.rows.includes(extra));
    assert.ok(!b.rows.includes(old));
    const current=line.shared(run,packet,720,now);
    assert.equal(row.at,base+Math.round(current.times[1][1]*60000));
    assert.equal(current.changes[1][1],null);
    live.board=null;
    assert.ok(mergeNationalBoard(routes,live,stop.name,now).rows.some(d=>d.key===run.key));
    live.board={at:now,rows:[old,extra]};
    packet.cancelled=true;
    assert.deepEqual(mergeNationalBoard(routes,live,stop.name,now).rows,[extra]);
    packet.at-=90000;
    assert.equal(mergeNationalBoard(routes,live,stop.name,now),live.board);
  }
});

test('Terminus · un ancien tableau ne retarde pas une prévision directe explicite',async()=>{
  const {line,run}=jobs[0];
  const state=freshState(version),at=base+run.begin*60000;
  const name=line.route.stops[run.pattern.ids[0]].name;
  const stop=stations.byName.get(name);
  state.boards[stop.id]={at,rows:[{planned:at,at:at+180000,delay:3,operator:'TPG',
    number:line.route.number,trip:{id:run.id,date:day},destination:run.headsign}]};
  await collect([line],stations,new Set(),state,at,async url=>new URL(url).hostname==='api.opentransportdata.swiss'?
    new Response(bulletin(at/1000,version,trips)):new Response(null,{status:503}),null,'test');
  assert.equal(state.trips[run.key].origin,run.begin+.7);
  assert.equal(state.trips[run.key].originReported,true);
});

test('Apprentissage · deux publications stables, pas de report, futur, doublon ou annulation',()=>{
  const run={key:'test',serviceDate:day,direction:0,times:[[719,719],[720,720],[721,721]],pattern:{links:[1,2]}};
  const line={day:[run],route:{number:'22'}};
  function runTest(changes,patch={}) {
    const state={seen:{},samples:{}};
    const packet={source:'gtfs-rt',at:now,checked:720,since:now,changes:[.6,.7,.7]};
    const live={trips:{test:packet}};
    assert.equal(learnNational(line,live,state,now,[]),0);
    Object.assign(packet,{at:now+60000,checked:721,changes},patch);
    const n=learnNational(line,live,state,now+60000,[{at:now,slow:['22-1']}]);
    assert.equal(learnNational(line,live,state,now+60000,[]),0);
    packet.at+=30000;
    if(n) {
      assert.deepEqual(Object.values(state.samples)[0],[[now+60000,66,true]]);
      assert.equal(learnNational(line,live,state,now+90000,[]),0);
    }
    return n;
  }
  assert.equal(runTest([.6,.7,.7]),1);
  assert.equal(runTest([.6,null,.7]),0);
  assert.equal(runTest([.6,.9,.7]),0);
  assert.equal(runTest([.6,.7,.7],{cancelled:true}),0);
  assert.equal(runTest([.6,.7,.7],{at:now}),0);
  assert.equal(runTest([.6,.7,.7],{since:now-60000}),0);
});

test('Bilan · mesures appariées, heures de pointe, source de secours et contrôles',()=>{
  const line=lines.find(l=>l.route.number==='25');
  const run=line.schedule.day(day,null).find(r=>r.id==='.ojp-92-25-D.1.TA.575.j27');
  const at=now+70000;
  const p={at,source:'gtfs-rt',changes:run.times.map(()=>1),anchor:0,passed:0,originReported:true,checked:721+10/60};
  const rows=()=>projections([{...line,day:[run]}],{trips:{[run.key]:p}},archive,at).get(day);
  const sample=rows()[0];
  assert.equal(sample[7],run.times[1][0]*60+60);
  const end=sample[4]+8;
  const real={number:'25',link:sample[1],planned:sample[2],start:sample[3]-10,end,scheduledArrival:end-20,slot:1};
  const report=dailyReport(day,routes.map(r=>r.number),[real],[sample,sample],[]);
  const expected=[1,8,Math.abs(end-sample[7]),20];
  assert.deepEqual(report.lines['25'].paired,[...expected,...expected]);
  assert.ok(checkReports([report],archive,lines));
  report.lines['25'].paired[4]=2;
  assert.ok(!checkReports([report],archive,lines));
  p.source=undefined;p.boardChecked=true;
  assert.equal(rows()[0].length,7);
  p.source='gtfs-rt';p.changes[1]=null;
  assert.equal(rows()[0].length,7);
});

test('Worker sans visiteur · une lecture groupée par minute et apprentissage des douze lignes',async t=>{
  let calls=0,legacy=0,at=now+1200000;
  const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
  const mf=localWorker(request=>{
    const u=new URL(request.url);
    if(u.hostname==='api.opentransportdata.swiss') {
      calls++;
      return new WorkerResponse(bulletin(at/1000-5,version,trips));
    }
    if(u.hostname==='transport.opendata.ch') legacy++;
    return new WorkerResponse(null,{status:503});
  },catalog,false,{GTFS_RT_TOKEN:'test',CALIBRATION_TOKEN:'local'.repeat(8)});
  t.after(()=>mf.dispose());
  const worker=await mf.getWorker('local');
  for(let i=0;i<2;i++) {
    const result=await worker.scheduled({scheduledTime:at,cron:'* * * * *'});
    assert.equal(result.outcome,'ok');
    at+=60000;
  }
  const summary=await (await mf.dispatchFetch('http://localhost/api/times')).json();
  assert.equal(Object.keys(summary.stats).length,12);
  assert.equal(summary.lastSample,at-60000);
  assert.equal(legacy,0);
  assert.equal(calls,2);
});
