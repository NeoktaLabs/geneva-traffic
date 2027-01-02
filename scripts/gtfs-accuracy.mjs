import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {samples,seconds} from './ist.mjs';
import {dayArchive} from './update-archive.mjs';
import {dayStart,suspectPrediction} from '../cloud/gtfs-rt.mjs';
import {createSchedule} from '../.cache/shared.mjs';

const json=name=>JSON.parse(readFileSync(name));
const round=n=>Math.round(n*10)/10;
export function scores(pairs) {
  function result(rows) {
    const metrics=field=>{
      const errors=rows.map(p=>Math.abs(p[field]-p.actual)).sort((a,b)=>a-b);
      const n=errors.length;
      return {mae:round(errors.reduce((s,v)=>s+v,0)/n),median:round((errors[(n-1)>>1]+errors[n>>1])/2),
        p90:round(errors[Math.ceil(.9*n)-1]),within30:round(100*errors.filter(e=>e<=30).length/n)};
    };
    return {count:rows.length,previous:metrics('previous'),direct:metrics('direct'),
      timetable:rows.every(p=>Number.isFinite(p.planned))?metrics('planned'):null};
  }
  const lines={};
  for(const number of new Set(pairs.map(p=>p.number)))
    lines[number]=result(pairs.filter(p=>p.number===number));
  return {lines,total:pairs.length?result(pairs):null};
}

// Les deux variantes ne connaissent que le départ précédent et le même
// historique antérieur au test. Aucune arrivée cible ne sert à la projection.
async function replay(date,file,routes,all=[]) {
  const archive=json('.cache/durations.txt');
  if(archive.dates.at(-1)>=date || [...routes.values()].some(r=>r.version!==archive.version))
    throw Error('Utiliser un historique compatible et strictement antérieur au test.');
  const {rows}=await samples(file,routes);
  const pairs=[];
  for(const {number,slot,link,start,end,scheduledArrival,date:day} of rows) {
    if(day!==date) throw Error('Date de test incohérente');
    const line=archive.stats[number];
    const duration=(line?.[slot]?.[link]||line?.all?.[link])?.[0];
    if(!duration || !Number.isFinite(scheduledArrival)) continue;
    const estimate=step=>Math.round(start/step)*step+duration;
    const pair={number,actual:end,planned:scheduledArrival,previous:estimate(60),direct:estimate(6),peak:slot===1||slot===3};
    pairs.push(pair);
    all.push(pair);
  }
  return {mode:'simulation de résolution 60 s / 6 s',date,history:archive.dates,...scores(pairs)};
}

const key=p=>[p.day,p.number,p.trip,p.stop,p.planned].join('/');
export function compare(date,records,csv) {
  const origin=dayStart(date.replaceAll('-',''));
  const actual=new Map();
  for(const line of csv.split(/\r?\n/)) {
    const r=line.split(';');
    if(r.length!==22 || r[0]!==date.split('-').reverse().join('.') || r[2]!=='85:881' ||
       r[11]!=='false' || r[16]!=='REAL' || r[20]!=='false') continue;
    const planned=origin+seconds(r[14]+':00',date),at=origin+seconds(r[15],date);
    if(!Number.isFinite(planned)||!Number.isFinite(at)) continue;
    const id=key({day:date,number:r[7],trip:r[1],stop:r[21].split(':').slice(0,4).join(':'),planned});
    actual.set(id,actual.has(id)?null:at);
  }
  // Une seule comparaison par arrivée, la première disponible avant le passage.
  const pairs=new Map();
  const batch=p=>[p.day,p.trip,p.published].join('/');
  const invalid=new Set(records.filter(p=>suspectPrediction(p.planned,p.direct,p.published)).map(batch));
  for(const p of records) {
    if(invalid.has(batch(p))) continue;
    const id=key(p),at=actual.get(id);
    if(!at || p.at>=at || p.published>p.at || p.at-p.published>=90 ||
       ![p.previous,p.direct,p.at,p.published].every(Number.isFinite) || pairs.get(id)?.at<=p.at) continue;
    pairs.set(id,{...p,actual:at});
  }
  return {mode:'prévisions Transport API / GTFS-RT contre REAL',date,observations:records.length,rejected:records.filter(p=>invalid.has(batch(p))).length,
    ...scores([...pairs.values()])};
}

async function main() {
  const [date,option,through]=process.argv.slice(2);
  if(!/^\d{4}-\d\d-\d\d$/.test(date)) throw Error('Indiquer la date AAAA-MM-JJ');
  const file=await dayArchive(date);
  if(!file) {console.log('Archive suisse non publiée pour le',date);return}
  let report;
  if(option==='--simulation') {
    const catalog=json('.cache/catalog.txt');
    for(const route of catalog) createSchedule(route);
    const routes=new Map(catalog.map(r=>[r.number,r]));
    if(through) {
      const days=(Date.parse(through)-Date.parse(date))/86400000;
      if(!/^\d{4}-\d\d-\d\d$/.test(through) || !Number.isInteger(days)||days<1||days>13)
        throw Error('Indiquer deux dates couvrant de 2 à 14 jours.');
      const all=[],reports=[];
      for(let i=0;i<=days;i++) {
        const day=new Date(Date.parse(date)+i*86400000).toISOString().slice(0,10);
        const source=await dayArchive(day);
        if(!source) throw Error('Archive manquante pour le '+day);
        reports.push(await replay(day,source,routes,all));
      }
      report={mode:reports[0].mode,days:reports,...scores(all),peak:scores(all.filter(x=>x.peak))};
    } else report=await replay(date,file,routes);
  } else {
    const path='.cache/gtfs-pairs.jsonl';
    if(!existsSync(path)) throw Error('Aucun relevé local. Lancer npm run gtfs:pairs.');
    const rows=readFileSync(path,'utf8').trim().split('\n').flatMap(row=>JSON.parse(row)).filter(r=>r.day===date);
    if(!rows.length) throw Error('Pas de prévisions communes enregistrées ce jour.');
    report=compare(date,rows,readFileSync(file,'utf8'));
  }
  const output='.cache/gtfs-'+(option==='--simulation'?'simulation':'comparison')+'-'+date+(through?'-'+through:'')+'.json';
  writeFileSync(output,JSON.stringify(report,null,2));
  console.log(report.mode,date,output);
  const [a,b]=option==='--simulation'?['60s','6s']:['transport','gtfs'];
  console.table(Object.entries({...report.lines,réseau:report.total}).filter(([,x])=>x).map(([ligne,x])=>({
    ligne,n:x.count,MAE_horaire:x.timetable?.mae,['MAE_'+a]:x.previous.mae,['MAE_'+b]:x.direct.mae,
    ['médiane_'+a]:x.previous.median,['médiane_'+b]:x.direct.median,['P90_'+a]:x.previous.p90,['P90_'+b]:x.direct.p90
  })));
  if(!report.total) console.log('Aucun passage réel comparable.');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await main();
