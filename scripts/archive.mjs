// Archives IST-Daten suisses. Un seul jour en mémoire, aucun identifiant publié.
import {calibration,median,spread,dailyReport} from './calibration.mjs';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {samples as readSamples} from './ist.mjs';
import {motionProfile,createSchedule} from '../.cache/shared.mjs';

const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
const routes=new Map(catalog.map(r=>[r.number,r]));
for(const route of catalog) createSchedule(route);
const samples=file=>readSamples(file,routes);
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
  if(![0,1].every(d=>keys.some(k=>k.startsWith(d+'-')))) console.warn('Historique partiel · ligne',n);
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
    if(!refined.length) {console.warn('Comparaison indisponible · ligne',n);continue}
    total.push(...refined);
    old.push(...baseline);
    console.log(n,refined.length,'erreur absolue médiane en s, arrondi / modèle',median(baseline),median(refined));
  }
  if(!total.length) throw Error('Aucune mesure comparable sur le réseau');
  console.log('Réseau',total.length,'erreur médiane en s',median(old),median(total));
  console.log('Écarts > 20 s',old.filter(v=>v>20).length,total.filter(v=>v>20).length);
}
if(!Object.keys(stats).length) throw Error('Aucune durée exploitable sur le réseau');
if(!args.includes('--dry-run')) {
  const data={version:catalog[0].version,dates:[...days].sort(),stats,...learner.result()};
  writeFileSync('.cache/durations.tmp','const genevaDurations='+JSON.stringify(data)+';\n');
  renameSync('.cache/durations.tmp','data/durations.js');
  writeFileSync('.cache/precision.json',JSON.stringify(reports));
}
