// Archives IST-Daten suisses. Un seul jour en mémoire, aucun identifiant publié.
import {calibration,median,spread,dailyReport} from './calibration.mjs';
import {existsSync,createReadStream,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {travelSlot,motionProfile,createSchedule} from '../.cache/shared.mjs';

const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
const routes=new Map(catalog.map(r=>[r.number,r]));
for(const route of catalog) createSchedule(route);
const station=id=>id.split(':').slice(0,4).join(':');
const index=new Map();
for(const route of catalog) {
  for(const {pattern,direction} of Object.values(route.trips)) {
    const p=route.patterns[pattern];
    const key=route.number+'/'+p.ids.map(station).join('/');
    if(!index.has(key)) index.set(key,new Map());
    index.get(key).set(direction+'-'+pattern,p.links.map(link=>direction+'-'+link));
  }
}
const iso=d=>d.slice(0,10).split('.').reverse().join('-');
function seconds(time,date) {
  if(!/^\d\d\.\d\d\.\d{4} \d\d:\d\d:\d\d$/.test(time)) return NaN;
  const [h,m,s]=time.slice(11).split(':').map(Number);
  return (Date.parse(iso(time))-Date.parse(date))/1000+h*3600+m*60+s;
}
async function samples(file) {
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
      const sample={date,number,link,slot:travelSlot(date,start/60),duration,dwell,start,end,planned};
      journey.push(sample);
      rows.push({...sample,journey});
    }
  }
  if(!rows.length) throw Error('Aucune mesure TPG compatible dans '+file);
  return {rows,departures};
}

const learner=calibration(),reports=[];
const args=process.argv.slice(2);
const files=args.filter(f=>!f.startsWith('--'));
if(!files.length) throw Error('Indiquer les CSV IST-Daten, un fichier par date de service.');
const days=new Set(),stats={},groups=new Map();
for(const file of files) {
  const {rows,departures}=await samples(file);
  const date=rows[0].date;
  if(days.has(date)||rows.some(r=>r.date!==date)) throw Error('Date dupliquée ou ambiguë '+date);
  days.add(date);
  const journal='.cache/forecasts-'+date+'.json';
  const record=existsSync(journal)?JSON.parse(readFileSync(journal)):null;
  const forecasts=record?.version===catalog[0].version && record.date===date?record.rows:[];
  const score=learner.day(rows,forecasts,departures);
  if(forecasts.length) reports.push(dailyReport(date,[...routes.keys()],rows,forecasts,departures));
  if(score.count) console.log(date,score.count,'arrivées comparées, erreur absolue moyenne',score.mae,'s');
  console.log(date,rows.length,'trajets entre arrêts');
  for(const {number,slot,link,duration,dwell} of rows) {
    for(const period of [slot,'all']) {
      const id=number+'/'+period+'/'+link;
      if(!groups.has(id)) groups.set(id,{run:[],wait:[]});
      const g=groups.get(id);
      g.run.push(duration);
      if(dwell!==null) g.wait.push(dwell);
    }
  }
}
for(const [id,{run,wait}] of groups) {
  if(run.length<5) continue;
  const [number,slot,key]=id.split('/');
  const line=stats[number]??={};
  (line[slot]??={})[key]=[Math.round(median(run)),run.length,wait.length>=5?Math.round(median(wait)):null,spread(run,median(run))];
}
for(const n of routes.keys()) {
  const keys=Object.keys(stats[n]?.all||{});
  if(![0,1].every(d=>keys.some(k=>k.startsWith(d+'-')))) throw Error('Couverture incomplète '+n);
  console.log(n,keys.length,'tronçons');
}
const check=args.find(a=>a.startsWith('--check='));
if(check) {
  const {rows,departures}=await samples(check.slice(8));
  if(rows.some(r=>r.date<=[...days].sort().at(-1))) throw Error('Le test doit être postérieur aux données apprises.');
  // Simuler une source arrondie à la minute, sans introduire les heures
  // réelles comme départs connus, ni réutiliser le jour à évaluer.
  const {origins}=learner.result();
  const firstErrors=[],originalErrors=[];
  for(const {number,slot,link,start,planned} of departures) {
    const line=origins[number];
    const prior=line?.[slot]?.[link]||line?.all?.[link];
    if(!prior || start-planned < -120 || start-planned > 900) continue;
    originalErrors.push(Math.abs(start-planned));
    firstErrors.push(Math.abs(start-planned-prior[0]));
  }
  const mean=list=>Math.round(list.reduce((s,v)=>s+v,0)/list.length*10)/10;
  if(firstErrors.length) console.log(firstErrors.length,'départs, erreur absolue moyenne en s, horaire / historique',
    mean(originalErrors),mean(firstErrors));
  const total=[],old=[];
  for(const n of routes.keys()) {
    const refined=[],baseline=[];
    const route=routes.get(n);
    const journeys=new Set(rows.filter(r=>r.number===n).map(r=>r.journey));
    for(const journey of journeys) {
      if(!journey.length) continue;
      const direction=Number(journey[0].link[0]);
      const links=journey.map(r=>Number(r.link.split('-')[1]));
      const first=Math.round(journey[0].start/60);
      const times=[[first,first],...journey.map((r,i)=>[Math.round(r.end/60),Math.round((journey[i+1]?.start??r.end)/60)])];
      if(times.some(([a,d])=>a>d)) continue;
      const run={serviceDate:journey[0].date,direction,times,changes:times.map(()=>[1,1]),pattern:{links}};
      const result=motionProfile(route,run,null,null,{version:route.version,stats});
      for(const [i,r] of journey.entries()) {
        if(!result?.profiles[i]?.base) continue;
        refined.push(Math.abs(Math.round(result.times[i+1][0]*60)-r.end));
        baseline.push(Math.abs(times[i+1][0]*60-r.end));
      }
    }
    if(!refined.length) throw Error('Aucune comparaison possible sur la ligne '+n);
    total.push(...refined);
    old.push(...baseline);
    console.log(n,refined.length,'erreur absolue médiane en s, arrondi / modèle',median(baseline),median(refined));
  }
  console.log('Réseau',total.length,'erreur médiane en s',median(old),median(total));
  console.log('Écarts > 20 s',old.filter(v=>v>20).length,total.filter(v=>v>20).length);
}
if(!args.includes('--dry-run')) {
  const data={version:catalog[0].version,dates:[...days].sort(),stats,...learner.result()};
  writeFileSync('.cache/durations.tmp','const genevaDurations='+JSON.stringify(data)+';\n');
  renameSync('.cache/durations.tmp','data/durations.js');
  writeFileSync('.cache/precision.json',JSON.stringify(reports));
}
