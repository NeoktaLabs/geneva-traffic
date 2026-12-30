// Lecture des observations des 12 lignes. Heures civiles depuis la date de service.
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {travelSlot} from '../.cache/shared.mjs';

const station=id=>id.split(':').slice(0,4).join(':');
function patterns(routes) {
  const index=new Map();
  for(const route of routes.values()) {
    for(const {pattern,direction} of Object.values(route.trips)) {
      const p=route.patterns[pattern];
      const key=route.number+'/'+p.ids.map(station).join('/');
      if(!index.has(key)) index.set(key,new Map());
      index.get(key).set(direction+'-'+pattern,p.links.map(link=>direction+'-'+link));
    }
  }
  return index;
}
const iso=d=>d.slice(0,10).split('.').reverse().join('-');
export function seconds(time,date) {
  if(!/^\d\d\.\d\d\.\d{4} \d\d:\d\d:\d\d$/.test(time)) return NaN;
  const [h,m,s]=time.slice(11).split(':').map(Number);
  return (Date.parse(iso(time))-Date.parse(date))/1000+h*3600+m*60+s;
}
export async function samples(file,routes) {
  const index=patterns(routes);
  const trips=new Map(),rows=[],departures=[];
  for await(const line of createInterface({input:createReadStream(file),crlfDelay:Infinity})) {
    if(!line.includes(';85:881;')) continue;
    const r=line.split(';');
    if(r.length!==22 || r[2]!=='85:881' || !routes.has(r[7])) continue;
    const key=r[0]+'/'+r[1];
    if(!trips.has(key)) trips.set(key,[]);
    trips.get(key).push(r);
  }
  for(const trip of trips.values()) {
    const number=trip[0][7],date=iso(trip[0][0]),route=routes.get(number);
    if(!(date>=route.start && date<=route.end) || trip.some(r=>r[11]!=='false'||r[7]!==number)) continue;
    // Les deux occurrences consécutives d'un terminus correspondent à
    // une seule station GTFS. Entrée à la première, sortie à la dernière.
    const calls=[];
    for(const r of trip) {
      const id=station(r[21]);
      if(calls.at(-1)?.id===id) calls.at(-1).end=r;
      else calls.push({id,start:r,end:r});
    }
    const matches=index.get(number+'/'+calls.map(c=>c.id).join('/'));
    if(!matches) continue;
    const variants=[...matches.values()];
    // Le départ de la station peut être certain même si plusieurs quais
    // de la même direction rendent le premier tronçon ambigu.
    const first=calls[0].end;
    const direction=variants[0][0]?.split('-')[0];
    const plannedStart=seconds(first[17]+':00',date),actualStart=seconds(first[18],date);
    if(direction && variants.every(v=>v[0]?.startsWith(direction+'-')) && first[19]==='REAL' &&
       first[20]==='false' && Number.isFinite(plannedStart) && Number.isFinite(actualStart)) {
      const final=calls.at(-1).start;
      const end=final[16]==='REAL' && final[20]==='false'?seconds(final[15],date):NaN;
      departures.push({number,date,end,link:direction+'-'+calls[0].id.split(':')[3],
        planned:plannedStart,start:actualStart,slot:travelSlot(date,plannedStart/60)});
    }
    let journey=[],next=0;
    for(const [i,link] of variants[0].entries()) {
      if(variants.some(v=>v[i]!==link)) continue;
      const a=calls[i].end,b=calls[i+1].start;
      if(a[19]!=='REAL'||b[16]!=='REAL'||a[20]!=='false'||b[20]!=='false') continue;
      const start=seconds(a[18],date),end=seconds(b[15],date);
      const duration=end-start;
      if(!(duration>=10 && duration<=600)) continue;
      const wait=seconds(calls[i+1].end[18],date)-end;
      const dwell=calls[i+1].end[19]==='REAL' && wait>=0 && wait<=180 ? wait : null;
      if(i!==next) journey=[];
      next=i+1;
      const planned=seconds(a[17]+':00',date);
      const scheduledArrival=seconds(b[14]+':00',date);
      const sample={date,number,link,scheduledArrival,slot:travelSlot(date,start/60),duration,dwell,start,end,planned};
      journey.push(sample);
      rows.push({...sample,journey});
    }
  }
  if(!rows.length) throw Error('Aucune mesure TPG compatible dans '+file);
  return {rows,departures};
}
