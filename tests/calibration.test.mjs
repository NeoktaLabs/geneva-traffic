import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare} from '../cloud/learning.mjs';
import {calibration} from '../scripts/calibration.mjs';
import {journal,projections,validArchive} from '../cloud/calibration.mjs';
import {exchange} from '../scripts/exchange.mjs';
import {localWorker} from '../scripts/local-worker.mjs';
import {originHistory,positionQuality,travelSlot} from '../.cache/shared.mjs';

const json=file=>JSON.parse(readFileSync(file));
const archive=json('.cache/durations.txt');
const lines=json('.cache/catalog.txt').map(prepare);
const line=lines.find(l=>l.route.number==='25');
const fixture=json('tests/fixtures/trip-25-575.json').trips[0];
const run=line.schedule.day(fixture.trip.date,null).find(r=>r.id===fixture.trip.id && !r.shift);
const date=run.serviceDate;
const slot=travelSlot(date,run.begin);

test('Terminus · les douze lignes et les deux sens sont couverts, indépendamment du quai',()=>{
  assert.equal(lines.length,12);
  for(const {route,schedule} of lines) for(const pattern of schedule.main) {
    const prior=originHistory(route,{direction:pattern.direction,pattern,times:[[600,600]],serviceDate:date},archive);
    assert.ok(prior?.[1]>=12 && prior[0]>=0 && prior[0]<=150,route.number+' sens '+pattern.direction);
  }
  assert.equal(originHistory(line.route,run,{...archive,version:'périmé'}),null);
});

test('25 · le retard habituel retient la simulation au départ sans altérer les prévisions',()=>{
  const prior=originHistory(line.route,run,archive);
  const at=(r,seconds)=>line.schedule.locate(r,run.begin+seconds/60,null,null,archive);
  assert.ok(prior[0]>=60);
  assert.equal(at(run,prior[0]-1),null);
  const start=at(run,prior[0]+1);
  assert.equal(start.next,1);
  assert.equal(start.prior,prior);
  assert.equal(at(run,610).prior,undefined);
  assert.equal(run.times[0][1],720);
  assert.equal(at({...run,departureUncertain:true},120),null);
  const times=run.times.map(([a,d])=>[a+1,d+1]);
  const revised={...run,times,changes:times.map(()=>[1,1]),begin:721,anchor:0};
  const single={...revised,anchor:-1,checked:721};
  assert.equal(at(single,62),null);
  assert.equal(at(single,92).live,null);
  assert.notDeepEqual(at(single,92).xy,line.route.stops[run.pattern.coords[0]].xy);
  assert.notDeepEqual(at(single,92).xy,at(single,97).xy);
  assert.equal(at(revised,62).live.anchor,0);
  assert.equal(at(revised,62).prior,undefined);
  assert.equal(at({...revised,cancelled:true},62),null);
});

test('Comparaison quotidienne · un passage par course, données futures et ambiguës écartées, biais stable',()=>{
  const model=calibration();
  for(const date of ['2026-12-23','2026-12-24']) {
    const rows=[],forecasts=[];
    for(let i=0;i<9;i++) {
      const planned=40000+i*300;
      const row={date,number:'25',link:'1-32',planned,start:planned+100,end:planned+160,slot:2};
      rows.push(row);
      if(i===8) rows.push(row);
      const observed=['25','1-32',planned,planned+110,planned+150,5,2];
      forecasts.push(observed,observed);
      if(i===7) forecasts.splice(-2,2,['25','1-32',planned,planned+165,planned+190,5,2]);
    }
    const result=model.day(rows,forecasts,rows);
    assert.deepEqual(result,{count:7,mae:10});
    if(date==='2026-12-23') assert.deepEqual(model.result().errors,{});
  }
  const trained=model.result();
  assert.deepEqual(trained.errors[25][2]['1-32'],[9,14,6]);
  assert.equal(trained.origins[25][2]['1-32'][0],100);
  assert.equal(trained.errors[25][3],undefined);
});

test('Simulation du Worker · correction du bon tronçon, fraîcheur et niveau de confiance',()=>{
  const now=Date.parse('2026-12-24T11:01:10Z');
  const packet={at:now,source:'gtfs-rt',originReported:true,changes:run.times.map(()=>1),anchor:0,passed:0,boardChecked:true,checked:721+10/60};
  const live={trips:{[run.key]:packet}};
  const key=run.direction+'-'+run.pattern.links[0];
  const adjusted={...archive,errors:{25:{[slot]:{[key]:[12,20,18]}}}};
  const positions=a=>projections([{...line,day:[run]}],live,a,now).get(date);
  const base=positions(archive)[0],changed=positions(adjusted)[0];
  assert.equal(changed[4]-base[4],12);
  assert.deepEqual(changed.slice(0,3),['25',key,43200]);
  const current=line.shared(run,packet,packet.checked,now);
  const pos=line.schedule.locate(current,packet.checked,null,null,adjusted);
  assert.equal(positionQuality(pos,packet.checked,now).level,'bonne');
  const stale=positionQuality(pos,packet.checked,now+70000);
  assert.ok(stale.level==='faible' && stale.to-stale.from>=2);
  packet.at-=35000;
  assert.equal(positions(adjusted),undefined);
});

test('SQLite · lots idempotents, isolement par édition et suppression après 16 jours',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const database=new DatabaseSync(':memory:');
  t.after(()=>database.close());
  const db=journal({exec:(query,...values)=>database.prepare(query).all(...values)});
  const now=Date.parse(date+'T11:00Z');
  const rows=[['25','1-32',43200,43201,43261,0,2]];
  const batches=new Map([[date,rows]]);
  db.write(batches,now,'v1');
  db.write(batches,now+10000,'v1');
  assert.deepEqual(db.read(date,'v1').rows,rows);
  assert.equal(db.read(date,'v2').rows.length,0);
  db.prune(now+17*86400000);
  assert.equal(db.read(date,'v1').rows.length,0);
});

test('Worker local · journal privé, publication authentifiée, validation et diffusion aux cartes',async t=>{
  const token='test-local-'.repeat(4);
  const mf=localWorker(()=>{throw Error('Aucun fournisseur attendu')},undefined,false,{CALIBRATION_TOKEN:token});
  t.after(()=>mf.dispose());
  const url='https://worker.test';
  const request=(input,init)=>mf.dispatchFetch(input,init);
  const remote=exchange({TRANSIT_WORKER_URL:url,CALIBRATION_TOKEN:token},request);
  assert.equal((await request(url+'/api/calibration')).status,403);
  assert.throws(()=>exchange({TRANSIT_WORKER_URL:'http://worker.test',CALIBRATION_TOKEN:token}));
  const day=archive.dates.at(-1);
  assert.deepEqual(await remote.read(day,archive.version),{date:day,version:archive.version,rows:[]});
  await assert.rejects(remote.publish({...archive,stats:{}}),/422/);
  await assert.rejects(remote.publish({...archive,version:'inconnue'}),/422/);
  await assert.rejects(remote.publish({...archive,dates:archive.dates.slice(0,-1)}),/409/);
  assert.ok(!validArchive({...archive,errors:{25:{all:{'1-32':[180,15,20]}}}},lines,'2026-12-28'));
  assert.equal(await remote.publish(archive),day);
  const res=await request(url+'/api/live',{headers:{Upgrade:'websocket',Origin:url}});
  const ws=res.webSocket;
  t.after(()=>ws.close());
  const received=new Promise(resolve=>ws.addEventListener('message',event=>{
    const frame=JSON.parse(event.data);
    if(frame.archive) resolve(frame.archive);
  }));
  ws.accept();
  assert.deepEqual(await received,archive);
});

test('Apprentissage par tronçon et créneau · distinguer un ralentissement utile d’un retard déjà prévu',()=>{
  const learner=calibration();
  for(const date of ['2026-12-23','2026-12-24']) {
    const rows=[],forecasts=[];
    for(const slot of [1,2]) for(let i=0;i<7;i++) {
      const planned=slot*20000+300*i,end=planned+150;
      rows.push({date,number:'25',link:'1-32',planned,start:planned,end,slot});
      // Le trafic compense précisément un trajet trop court au premier
      // créneau, alors que le bulletin brut suffit au second.
      const direct=slot===1?end-21:end;
      const neutral=slot===1?direct:end+80;
      forecasts.push(['25','1-32',planned,planned+10,direct,0,slot,direct,neutral,50]);
    }
    learner.day(rows,forecasts,[]);
    if(date==='2026-12-23') assert.deepEqual(learner.result().errors,{});
  }
  const learned=learner.result();
  assert.deepEqual(learned.errors[25][1]['1-32'],[0,14,0,60,70]);
  assert.equal(learned.errors[25][2]['1-32'][3],0);
  assert.ok(validArchive({...archive,...learned},lines,'2027-01-31'));
  learned.errors[25][2]['1-32'][4]=120;
  assert.ok(!validArchive({...archive,...learned},lines,'2027-01-31'));
});
