// Test local des mêmes calculs que le Worker. Aucune connexion au fournisseur.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {prepare} from '../cloud/learning.mjs';
import {collect,connectCorridors,stationIndex,freshState,scopedFrame} from '../cloud/live.mjs';
import {bulletin} from '../tests/fixtures/gtfs-feed.mjs';

const date='2027-01-12',now=Date.parse(date+'T16:00:00Z');
const read=name=>JSON.parse(readFileSync('.cache/'+name+'.txt'));
const sources=read('worker-routes');
const version=sources[0].version;
const stations=stationIndex(read('stations'));
const state=freshState(version);
const cpu=start=>{const {user,system}=process.cpuUsage(start);return +((user+system)/1000).toFixed(1)};
const start=process.cpuUsage();
const lines=[],trips=[],numbers=new Map();
for(let i=0;i<82;i++) {
  const route=JSON.parse(JSON.stringify(sources[i%sources.length]));
  const number='T'+i;
  for(const s of route.segments) if(s.source===route.number) s.source=number;
  route.routes=[number];
  route.number=number;
  // Conserver un calendrier complet mais limiter les départs en pointe
  // pour atteindre 447 courses simultanées sur les 82 lignes simulées.
  const all=Object.entries(route.trips);
  route.trips={};
  route.calendars.simulated='0'.repeat((Date.parse(date)-Date.parse(route.start))/86400000)+'1';
  let active=0;
  for(const [j,[,t]] of all.entries()) {
    const [minute,profile]=t.times;
    const length=route.profiles[profile].at(-3);
    const id=number+'-'+j;
    if(minute<=1020 && minute+length>1020) {
      if(active>=(i<37?6:5)) continue;
      active++;
      t.service='simulated';
      trips.push({id,day:'20270112',route:number,
        stops:route.patterns[t.pattern].ids.map((stop,k)=>[k+1,stop,42])});
    } else if(j%3) continue;
    route.trips[id]=t;
    numbers.set(id,number);
  }
  lines.push(prepare(route));
}
assert.equal(trips.length,447);
sources.length=0;
connectCorridors(lines);
const init=cpu(start);
const times=[];
let bytes;
let calls=0;
async function request(url) {
  if(new URL(url).hostname==='api.opentransportdata.swiss') return new Response(bytes);
  calls++;
  return new Response(null,{status:503});
}
for(let i=0;i<8;i++) {
  if(i%3===0) bytes=bulletin(now/1000+Math.floor(i*10.4),version,trips);
  const t=process.cpuUsage();
  calls=0;
  await collect(lines,stations,new Set(['#T0']),state,now+i*10400,request,null,'test');
  assert.ok(calls<=45);
  if(i%3===0) assert.equal(state.national.at,now+Math.floor(i*10.4)*1000);
  times.push(cpu(t));
}
assert.equal(Object.keys(state.trips).length,447);
const frame={trips:state.trips};
const scoped=scopedFrame(frame,'T0',numbers);
assert.ok(Object.keys(scoped.trips).length>0 && Object.keys(scoped.trips).length<=6);
global.gc?.();
const memory=process.memoryUsage();
console.log(JSON.stringify({lignes:lines.length,actives:trips.length,
  calendrier:lines.reduce((s,l)=>s+l.day.length,0),fenêtre:lines.reduce((s,l)=>s+l.current.length,0),
  préparationCPUms:init,cyclesCPUms:times,tasUtiliséMio:Math.round(memory.heapUsed/1048576),
  picProcessusMio:Math.round(process.resourceUsage().maxRSS/1024),
  octetsToutesLignes:JSON.stringify(frame).length,octetsUneLigne:JSON.stringify(scoped).length},null,2));
