import test from 'node:test';
import assert from 'node:assert/strict';
import {reportedPosition,estimateCalls,pastCall,createRealtime} from '../.cache/shared.mjs';
import {matchTrip,dayStart} from '../cloud/gtfs-rt.mjs';
import {asPrediction} from '../cloud/national.mjs';
import {pack} from '../cloud/live.mjs';

const day='20270112',midnight=dayStart(day);
const now=(midnight+151)*1000;
const times=[0,1,2,3,4].map(t=>[t,t,1]);
const pattern={ids:['a','b','c','d','e'],links:[0,1,2,3]};
const run={id:'trip',pattern,shift:0,serviceDate:'2027-01-12',times,begin:0,finish:4,direction:0};
const route={number:'22',version:'v',trips:{trip:run},stops:Object.fromEntries(pattern.ids.map(id=>[id,{}])),
  segments:pattern.links.map(i=>({path:[[100*i,0],[100*i+25,0],[100*i+100,0]],lengths:[0,25,100],source:'22'}))};
const {shared}=createRealtime(route,{});
const packet={source:'gtfs-rt',checked:151/60,at:now,changes:[0,0,0,0,0]};
const current=shared(run,packet,2.5,now);
const locate=(r,minute=2.5,at=now)=>reportedPosition(route,r,minute,at);

test('Carte · seules les deux bornes explicites d’un bulletin GTFS-RT valide placent un véhicule',()=>{
  assert.deepEqual(locate(current).xy,[250,0]);
  for(const patch of [{source:undefined},{source:'transport'},{cancelled:true},{received:now+5001},
    {checked:undefined},{received:now-90000}]) assert.equal(locate({...current,...patch}),null);
  assert.equal(locate(run),null);
  for(const change of [[0,0,[0,null],0,0],[0,0,0,[null,0],0],[0,0,null,0,0]]) {
    const r=shared(run,{...packet,changes:change},2.5,now);
    assert.equal(locate(r),null);
  }
  assert.equal(locate(current,4),null);
  assert.equal(locate({...current,checked:-.1},.1),null);
  assert.deepEqual(locate({...current,shift:-1440},2.5-1440).xy,[250,0]);
});

test('Arrêt au quai · seules les heures explicites encadrant l’attente autorisent la position',()=>{
  const dwell=shared(run,{...packet,changes:[0,0,[0,.75],null,0]},2.5,now);
  assert.equal(locate(dwell).waiting,true);
  assert.deepEqual(locate(dwell).xy,[200,0]);
  assert.equal(locate(dwell,2.75),null);
  assert.deepEqual(pastCall(dwell,2,2.5),{seconds:120,confirmed:false});
  assert.equal(pastCall(dwell,3,3.5),null);
});

test('Bulletin, Worker et fiche · distinguer heure certaine passée, incertitude absente et prévision future',()=>{
  const record={route:'22',dates:[day],calls:pattern.ids.map((id,i)=>[i+1,id,i*60,i*60])};
  const index={version:'v',routes:{22:'22'},trips:{trip:record}};
  const h={version:'v',time:midnight+151};
  const item={trip:{day,id:'trip',relation:0},time:midnight+121,
    stops:pattern.ids.map((id,i)=>({id,sequence:i+1,relation:0,
      arrival:{delay:5,...(i===1?{}:{uncertainty:0})},departure:{delay:5,uncertainty:i===1?15:0}}))};
  const update=asPrediction(run,record,matchTrip(item,index,h));
  const p=pack({route},run,update,null,now,151/60);
  assert.deepEqual(p.confirmed,{0:5,1:5});
  const r=shared(run,JSON.parse(JSON.stringify(p)),2.5,now);
  assert.deepEqual(pastCall(r,0,2.5),{seconds:5,confirmed:true});
  assert.deepEqual(pastCall(r,1,2.5),{seconds:65,confirmed:false});
  assert.deepEqual(pastCall(r,2,2.5),{seconds:125,confirmed:false});
  assert.equal(pastCall(r,3,2.5),null);
  const missing={...update,confirmed:undefined,changes:update.changes.map((c,i)=>i?c:[null,null])};
  const later=pack({route},run,missing,p,now+30000,181/60);
  assert.deepEqual(later.confirmed,p.confirmed);
  const revision=pack({route},run,{...update,confirmed:undefined,times},later,now+60000,211/60);
  assert.equal(revision.confirmed,undefined);
});

test('Arrivées · trafic, allure des derniers tronçons et passages récents modifient les heures, jamais la position',()=>{
  const bus={...locate(current),route};
  const forecast=(r=current,roads,archive)=>estimateCalls({...bus,run:r},2.5,roads,null,archive);
  const normal=forecast();
  assert.equal(normal[3],180);
  const slow=forecast(current,{factor:()=>2});
  assert.ok(slow[3]>normal[3] && slow[4]>slow[3]);
  assert.ok(forecast(current,{factor:()=>1,fluid:()=>.7})[3]<normal[3]);
  assert.ok(forecast({...current,recent:{2:110}})[3]>normal[3]);
  const pace={...current,times:[[-1,-1],[.5,.5],...times.slice(2)]};
  assert.ok(forecast(pace)[3]>normal[3]);
  const archive={version:'v',stats:{22:{all:{'0-2':[90,24,10]}}}};
  assert.ok(forecast(current,null,archive)[3]>normal[3]);
  assert.deepEqual(forecast(current,null,{...archive,version:'old'}),normal);
  assert.deepEqual(locate(current).xy,[250,0]);
  assert.deepEqual(locate(pace).xy,[250,0]);
});

test('Suivi · le terminus exige une arrivée GTFS-RT explicite, récente et déjà échue',async()=>{
  const {runInNewContext}=await import('node:vm');
  const {readFileSync}=await import('node:fs');
  const {rideStatus,rideCountdown}=runInNewContext(readFileSync('ride.js','utf8')+'\n({rideStatus,rideCountdown})');
  assert.equal(rideStatus(current,4,now),'terminal');
  assert.equal(rideStatus(current,3.9,now),'paused');
  assert.equal(rideStatus(current,4,now+90000),'paused');
  assert.equal(rideStatus({...current,source:'transport'},4,now),'paused');
  const omitted=shared(run,{...packet,changes:[0,0,0,0,null]},4,now);
  assert.equal(rideStatus(omitted,4,now),'paused');
  assert.equal(rideStatus({...current,cancelled:true},4,now),'cancelled');
  assert.equal(rideCountdown(151,2),2);
  assert.equal(rideCountdown(149,3),3);
  assert.equal(rideCountdown(131,3),2);
  assert.equal(rideCountdown(59,1),0);
});

test('Les coefficients appris modifient la prévision, jamais le repère GTFS-RT',()=>{
  const bus={...locate(current),route};
  function eta(mix,weight) {
    const archive={version:route.version,errors:{22:{all:{'0-2':[0,20,9,mix,weight]}}}};
    const road={factor:()=>2};
    const next=estimateCalls(bus,2.5,road,null,archive,true);
    assert.equal(next.eta,estimateCalls(bus,2.5,road,null,archive)[3]);
    return next.eta;
  }
  assert.equal(eta(0,70),180);
  assert.equal(eta(60,0),180);
  assert.ok(eta(60,70)>eta(40,45));
  assert.deepEqual(locate(current).xy,[250,0]);
});
