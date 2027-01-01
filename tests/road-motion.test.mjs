import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createSchedule,roadMotion} from '../.cache/shared.mjs';

const {trafficSnapshot,readTraffic}=runInNewContext(readFileSync('traffic.js','utf8')+'\n({trafficSnapshot,readTraffic})');
const archive={version:'test',stats:{25:{all:{'0-0':[60,25,15],'0-1':[60,25,15]}}}};
function example() {
  const pattern={ids:['a','b','c'],links:[0,1]};
  const trip={direction:0,pattern:0,times:[[600,600,1],[601,601,1],[602,602,0]]};
  const route={number:'25',version:'test',trips:{test:trip},patterns:[pattern],segments:[0,1].map(i=>({
    source:'25',path:Array.from({length:41},(_,j)=>[i*200+j*5,0])
  }))};
  const schedule=createSchedule(route);
  const run={...trip,id:'test',pattern,anchor:0,changes:[[null,1],[1,1],[1,null]],shift:0,serviceDate:'2026-12-24',
    times:[[601,601,1],[602,602,1],[603,603,0]],begin:601,finish:603};
  const at=(s,traffic=null,prev=null)=>schedule.locate(run,601+s/60,traffic,null,archive,prev);
  return {route,run,at};
}
const jam=(a=0,b=100)=>trafficSnapshot({timestamp:100,roads:[{points:[[a,0],[b,0]],ratio:3}]});

test('Le mouvement part du dernier départ probable et ignore les horaires suivants',()=>{
  const {run,at}=example();
  const initial=at(30);
  assert.equal(initial.live.arrive,602);
  assert.equal(initial.xy[0],100);
  run.times[1]=[611,611,1];
  run.times[2]=[615,615,0];
  run.finish=615;
  assert.deepEqual(at(30).xy,initial.xy);
  assert.ok(at(65).waiting);
  assert.equal(at(65).xy[0],200);
  const moving=at(105,null,at(65).live.state);
  assert.equal(moving.next,2);
  assert.equal(moving.xy[0],300);
  assert.equal(moving.live.anchor,0);
  assert.equal(at(135),null);
  run.anchor=1;
  run.times[1]=[602,602+10/60,1];
  assert.equal(at(70).xy[0],200);
  assert.equal(at(70).live.anchor,1);
  run.departureUncertain=true;
  assert.equal(at(75),null);
});

test('Seule la partie ralentie dans le sens du véhicule retarde son arrivée',()=>{
  const {at,route}=example();
  const upstream=at(30,jam()),downstream=at(30,jam(100,200));
  assert.ok(upstream.xy[0]<downstream.xy[0]);
  assert.equal(upstream.live.arrive,downstream.live.arrive);
  assert.ok(upstream.live.arrive>602.5 && at(70,jam()).next===1);
  assert.equal(at(30,jam(100,0)).live.arrive,602);
  const segment=route.segments[0];
  segment.tram=true;
  const tram=at(30,jam());
  assert.ok(tram.live.arrive<upstream.live.arrive && tram.live.arrive>602);
  segment.tram=false;
  segment.exposure=new Uint8Array(41).fill(100);
  segment.exposure.fill(0,0,21);
  assert.equal(at(30,jam()).live.arrive,602);
  assert.ok(at(30,jam(100,200)).live.arrive>602);
  segment.source=null;
  assert.equal(at(30,jam(100,200)).live.arrive,602);
});

test('Un nouveau bouchon conserve la distance déjà parcourue et décale le temps restant',()=>{
  const {at}=example();
  const before=at(20);
  const after=at(20,jam(),before.live.state);
  assert.ok(Math.abs(after.xy[0]-before.xy[0])<.01);
  assert.ok(after.live.arrive>before.live.arrive);
  const clear=at(21,null,after.live.state);
  assert.ok(clear.xy[0]>after.xy[0]);
  assert.ok(clear.live.arrive<after.live.arrive);
});

test('Circulation fluide · mesures fraîches, bon identifiant et confiance suffisante',()=>{
  const {at,route}=example();
  const now=Date.now();
  const input=(age,confidence,id)=>({spatialReference:{wkid:2056},features:[{attributes:{
    etat:1,idsegment:id,dateheure:now-age,tempsparcoursfluide:'0 min 50 s',tempsparcours:40,indiceconfiance:confidence
  }}]});
  const read=(age,c,id)=>trafficSnapshot(readTraffic(input(age,c,id),now));
  route.segments[0].flow=[[4,100]];
  assert.ok(at(30,read(0,90,4)).live.arrive<602);
  assert.equal(at(30,read(0,10,4)).live.arrive,602);
  assert.equal(at(30,read(0,90,42)).live.arrive,602);
  assert.throws(()=>read(300000,90,4));
});

test('Le calcul routier refuse les passages futurs et les retards nuls et termine la course',()=>{
  const {route,run}=example();
  const project=m=>roadMotion(route,run,m,null,null,archive);
  assert.equal(project(600.99),null);
  assert.ok(project(605.1).ended);
  run.changes[0][1]=0;
  assert.equal(project(601),null);
});

test('Le retour à zéro conserve une estimation sans inventer de départ probable',()=>{
  const {run,at}=example();
  run.changes[1]=[0,0];
  run.anchor=-1;
  run.lastPassed=1;
  const v=at(85);
  assert.equal(v.live,null);
  assert.equal(v.next,2);
  assert.ok(at(90).xy[0]>v.xy[0]);
  run.anchor=0;
  const moving=at(95);
  assert.equal(moving.live.anchor,0);
  assert.equal(moving.next,2);
  assert.ok(moving.xy[0]>200);
  run.departureUncertain=true;
  assert.equal(at(95),null);
});

test('Une nouvelle lecture recale la position vers l’avant ou l’arrière, même sur le même tronçon',()=>{
  const {run,at}=example();
  const moving=at(90);
  assert.equal(moving.next,2);
  run.anchor=1;
  run.checked=602.5;
  const ahead=at(90,null,moving.live.state);
  assert.equal(ahead.xy[0],300);
  assert.ok(ahead.xy[0]>moving.xy[0]);
  run.times[1][1]=602+25/60;
  const delayed=at(90,null,ahead.live.state);
  assert.ok(delayed.xy[0]>200 && delayed.xy[0]<moving.xy[0]);
  assert.deepEqual(delayed.xy,at(90).xy);
  run.anchor=0;
  run.times[0][1]=602;
  const previous=at(90,null,delayed.live.state);
  assert.equal(previous.next,1);
  assert.equal(previous.xy[0],100);
});

test('Douze lignes dans les deux sens · le véhicule repart après le temps au quai et se recale au prochain relevé',()=>{
  const routes=JSON.parse(readFileSync('.cache/catalog.txt'));
  const history=JSON.parse(readFileSync('.cache/durations.txt'));
  for(const route of routes) {
    const schedule=createSchedule(route);
    for(const direction of [0,1]) {
      const trip=schedule.day('2026-12-24',direction).find(r=>!r.shift && r.pattern.links.length>5);
      const run={...trip,changes:trip.times.map(()=>[1,1]),times:trip.times.map(([a,b])=>[a+1,b+1]),
        begin:trip.begin+1,finish:trip.finish+1,anchor:0,checked:trip.begin+1};
      const at=(sec,previous)=>schedule.locate(run,run.begin+sec/60,null,null,history,previous?.live.state);
      const first=at(1);
      assert.equal(first.next,1);
      const arrival=first.profile.duration;
      const dwell=first.profile.base?.[2]??15;
      const stop=at(arrival+.1);
      assert.equal(stop.next,2);
      if(dwell>0) assert.ok(stop.waiting);
      const after=at(arrival+dwell+3,stop);
      assert.equal(after.next,2);
      assert.equal(after.live.anchor,0);
      assert.ok(after.live.d>0);
      const a=at(239),b=at(241,a);
      assert.ok(b.next>=a.next);
      assert.ok(b.next>a.next || b.live.d>=a.live.d);
      run.anchor=1;
      const next=run.times[1][1];
      run.checked=next-.1;
      assert.ok(!schedule.locate(run,next+.2,null,null,history)?.live);
      run.checked=next+.1;
      assert.equal(schedule.locate(run,next+.1,null,null,history).live.anchor,1);
    }
  }
});

test('Tracés de Genève · liaisons et sites réservés dans les deux sens',()=>{
  const routes=JSON.parse(readFileSync('.cache/catalog.txt'));
  assert.deepEqual(routes.filter(r=>r.mode==='Tram').map(r=>r.number),['12','14','15','17','18']);
  for(const r of routes) {
    const schedule=createSchedule(r);
    for(const pattern of schedule.main) {
      assert.ok(pattern.links.some(i=>r.segments[i].reserved>0));
      for(const link of pattern.links) {
        const segment=r.segments[link];
        assert.ok(!segment.reserved || segment.reserved<=1.0001);
        if(segment.source!==r.number) assert.equal(segment.exposure,undefined);
      }
    }
  }
});

test('Le recalage GTFS-RT reste borné, sans recul ni cumul et conserve le tableau',()=>{
  const {run,at}=example();
  run.source='gtfs-rt';
  run.times[1]=[602.5,603,1];
  const initial=at(20);
  assert.equal(initial.profile.adjustment,0);
  run.stableArrival=run.stableDwell=true;
  const adjusted=at(20,null,initial.live.state);
  assert.equal(adjusted.profile.adjustment,12);
  assert.ok(Math.abs(adjusted.xy[0]-initial.xy[0])<.01);
  const again=at(21,null,adjusted.live.state);
  assert.equal(again.arrive,adjusted.arrive);
  assert.ok(again.xy[0]>adjusted.xy[0]);
  assert.ok(at(92).waiting);
  assert.ok(!at(94).waiting);
  assert.deepEqual(run.times[1],[602.5,603,1]);
  run.times[1]=[605,605,1];
  assert.equal(at(20).profile.adjustment,0);
  assert.ok(at(20).profile.conflict);
});
