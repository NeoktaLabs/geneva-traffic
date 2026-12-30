import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const {readTraffic,trafficSnapshot,createTraffic}=runInNewContext(readFileSync('traffic.js','utf8')+
  '\n;({readTraffic,trafficSnapshot,createTraffic})',{URLSearchParams,AbortSignal});
const start=Date.parse('2026-12-27T12:50Z');
function feature(etat,age=0,indiceconfiance=95) {
  return {attributes:{etat,indiceconfiance,dateheure:start-age,tempsparcours:120,tempsparcoursfluide:'00 min 40 s'},
    geometry:{paths:[[[2500000,1120000],[2500100,1120000]]]}};
}
const data={spatialReference:{wkid:2056},features:[feature(0),feature(1),feature(2),feature(3),
  feature(3,300000),feature(2,0,-2),feature(2,-60000)]};

test('SITG · état, fraîcheur, confiance et coordonnées des routes',()=>{
  const layer=readTraffic(data,start);
  assert.equal(layer.roads.length,2);
  assert.equal(layer.roads[0].level,2);
  assert.equal(layer.roads[1].level,3);
  assert.equal(layer.roads[0].points[1].join(), '100,0');
  assert.throws(()=>readTraffic({...data,exceededTransferLimit:true},start));
  assert.throws(()=>readTraffic(data,start+600000));
});

test('Fluidité relative · un seul relevé par minute et par capteur, sans pénalité de démarrage',()=>{
  const history={};
  const read=(minute,seconds,id=42)=>{
    const f=feature(1);
    Object.assign(f.attributes,{idsegment:id,dateheure:start+minute*60000,tempsparcours:seconds});
    return readTraffic({...data,features:[f]},f.attributes.dateheure,history).flow[id];
  };
  for(let i=0;i<8;i++) assert.equal(read(0,60),100);
  assert.equal(history[42].length,1);
  for(let i=1;i<=4;i++) assert.equal(read(i,60),100);
  assert.equal(read(5,48),80);
  assert.equal(read(5,48),80);
  assert.equal(read(5,48,43),100);
  assert.equal(read(6,72),120);
  assert.equal(read(7,60),100);
  assert.equal(read(24,48),100);
  assert.equal(history[43],undefined);
});

test('Mesures fluides décalées · conservation par capteur, expiration et nouveau bouchon',()=>{
  const measure=(id,age,level=1,confidence=95)=>{
    const f=feature(level,age,confidence);
    Object.assign(f.attributes,{idsegment:id,tempsparcours:level===1?32:120});
    return f;
  };
  const payload=readTraffic({...data,features:[
    measure(1,60000),measure(2,0),measure(3,0,2),measure(3,60000),measure(4,0,1,30),measure(5,300000)
  ]},start);
  assert.deepEqual(Object.keys(payload.flow),['1','2']);
  const t=trafficSnapshot(JSON.parse(JSON.stringify(payload)));
  assert.equal(t.flowAt[1],start-60000);
  assert.equal(t.roads.length,1);
  assert.equal(t.fluid({flow:[[1,100]]}),.8);
  assert.equal(t.fluid({tram:true,flow:[[1,100]]}),.93);
  assert.equal(t.fresh(start+239999),t);
  const current=t.fresh(start+240000);
  assert.equal(current.fluid({flow:[[1,100]]}),null);
  assert.equal(current.fluid({flow:[[2,100]]}),.8);
  assert.equal(current.fresh(start+300000),null);
});

test('Ralentissement dans le bon sens, durée conservée et absence de double retard',()=>{
  const traffic=trafficSnapshot(readTraffic(data,start));
  const lengths=Array.from({length:41},(_,i)=>i*5);
  const path=lengths.map(x=>[x,0]);
  const segment={path,lengths};
  const at=t=>traffic.distance(segment,t,1,2);
  assert.equal(at(0),0);
  assert.ok(at(.5)<100);
  assert.equal(at(1),200);
  assert.equal(traffic.distance(segment,.5,2,2),100);
  assert.equal(traffic.distance({path:path.slice().reverse(),lengths},.5,1,2),100);
  assert.equal(traffic.distance({path:lengths.map(x=>[x,40]),lengths},.5,1,2),100);
  for(let i=1;i<=100;i++) assert.ok(at(i/100)>=at((i-1)/100));
});

test('Le trafic est relu à la minute, effacé à cinq minutes en cas de panne',async()=>{
  let now=start,calls=0;
  const traffic=createTraffic(async url=>{
    calls++;
    assert.equal(new URL(url).host,'app2.ge.ch');
    if(calls>1) throw Error('indisponible');
    return {ok:true,json:async()=>data};
  },()=>now);
  await Promise.all([traffic.refresh(),traffic.refresh()]);
  now+=59000;
  await traffic.refresh();
  assert.equal(calls,1);
  now+=1000;
  await traffic.refresh();
  assert.equal(calls,2);
  assert.equal(traffic.current().roads.length,2);
  now+=240000;
  assert.equal(traffic.current(),null);
});

test('Estimation du bus entre deux quais avec et sans retard',()=>{
  const createSchedule=runInNewContext(readFileSync('schedule.js','utf8')+'\ncreateSchedule');
  const traffic=trafficSnapshot(readTraffic(data,start));
  const segment={source:'25',path:Array.from({length:41},(_,i)=>[5*i,0])};
  const pattern={links:[0],ids:['a','b']};
  const route={number:'25',patterns:[pattern],segments:[segment],trips:{
    x:{direction:0,pattern:0,times:[[600,600,1],[601,601,0]]}
  }};
  const schedule=createSchedule(route);
  const bus={id:'x',pattern,shift:0,begin:600,finish:602,times:[[600,600,1],[602,602,0]],changes:[[null,0],[1,null]]};
  assert.equal(schedule.locate(bus,601).xy[0],100);
  const slowed=schedule.locate(bus,601,traffic);
  assert.ok(slowed.trafficAdjusted && slowed.xy[0]<100);
  assert.equal(schedule.locate(bus,600,traffic).xy[0],0);
  assert.equal(schedule.locate(bus,602,traffic),null);
  assert.equal(schedule.locate({...bus,changes:null},601,traffic).xy[0],100);
  segment.source=null;
  assert.equal(schedule.locate(bus,601,traffic).xy[0],100);
});
