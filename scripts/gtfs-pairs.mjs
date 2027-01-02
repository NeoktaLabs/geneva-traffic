// Comparaison locale sur des prévisions prises avant l'arrivée, à horizon commun.
import {readFileSync,appendFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {capture,loadIndex} from './gtfs-fetch.mjs';
import {prepare} from '../cloud/learning.mjs';
import {suspectPrediction,decodeFeed,matchTrip,dayStart} from '../cloud/gtfs-rt.mjs';

const lines=JSON.parse(readFileSync('.cache/catalog.txt')).map(prepare);
const count=Number(process.argv[2]??1);
if(!Number.isInteger(count)||count<1||count>10) throw Error('Choisir entre 1 et 10 relevés.');
const used=new Set();
const dateOf=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich'});
for(let n=0;n<count;n++) {
  if(n) await pause(31500);
  const bytes=await capture();
  const received=Math.ceil(Date.now()/1000);
  const day=dateOf.format(received*1000);
  const index=loadIndex(day);
  const feed=decodeFeed(bytes,t=>Object.hasOwn(index.trips,t.id));
  if(feed.header.version!==index.version || index.version!==lines[0].route.version ||
    received-feed.header.time>=90 || received<feed.header.time) throw Error('Bulletin incompatible');
  const candidates=new Map();
  for(const u of feed.updates) {
    const m=matchTrip(u,index,feed.header);
    if(!m.events?.length || m.events.some(e=>suspectPrediction(e.planned,e.time,feed.header.time)) || !u.trip.original?.startsWith('85:881:') || u.stops.some(s=>s.relation)) continue;
    candidates.set(m.key,candidates.has(m.key)?null:{m,u});
  }
  const rows=[];
  let limited=false;
  for(const line of lines) {
    const jobs=[];
    for(const run of line.schedule.day(day,null)) {
      const key=run.id+'/'+run.serviceDate.replaceAll('-','');
      const pair=candidates.get(key);
      if(!pair || pair.m.number!==line.route.number) continue;
      const {m,u}=pair;
      const midnight=dayStart(u.trip.day);
      if(midnight+run.times[0][1]*60>received) continue;
      const targets=m.events.filter(e=>e.field==='arrival' && e.planned>=received+60 && e.planned<=received+300);
      if(targets.length) jobs.push({run,key,u,targets});
    }
    const job=jobs.find(j=>!used.has(j.key))??jobs[0];
    if(!job) continue;
    const {run,key,u,targets}=job;
    used.add(key);
    try {
      const query=new URLSearchParams({id:run.id,date:run.serviceDate});
      const response=await fetch('https://transport.opendata.ch/v1/trip?'+query,{signal:AbortSignal.timeout(4000)});
      if(response.status===429) {console.warn('Transport API limitée, arrêt du relevé');limited=true;break}
      if(!response.ok) continue;
      const payload=await response.json();
      const at=Math.ceil(Date.now()/1000);
      const trip=payload.trips.find(t=>t.trip.id===run.id && t.trip.date===run.serviceDate && t.operator==='TPG');
      if(!trip || at-received>20) continue;
      for(const e of targets) {
        const p=trip.passList[e.index];
        const previous=Date.parse(p?.prognosis?.arrival)/1000;
        if(!Number.isFinite(previous) || Date.parse(p.arrival)/1000!==e.planned ||
          p.station.name!==line.route.stops[run.pattern.ids[e.index]].name) continue;
        rows.push({day:run.serviceDate,number:line.route.number,trip:u.trip.original,
          stop:run.pattern.ids[e.index].split(':').slice(0,4).join(':'),planned:e.planned,
          published:feed.header.time,at,direct:e.time,previous});
      }
    } catch {console.warn('Lecture indisponible',line.route.number)}
  }
  if(rows.length) appendFileSync('.cache/gtfs-pairs.jsonl',JSON.stringify(rows)+'\n');
  console.log(rows.length,'prévisions communes sur',new Set(rows.map(r=>r.number)).size,'lignes');
  if(limited) break;
}
