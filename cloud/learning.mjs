import {createSchedule,createRealtime,travelSlot} from '../.cache/shared.mjs';

const minute=60000;
const lifetime=42*86400000;

export function prepare(route) {
  const schedule=createSchedule(route);
  const {decode,originAt,shared}=createRealtime(route,schedule);
  return {route,schedule,decode,originAt,shared};
}

export function localTime(schedule,now) {
  const iso=schedule.now(new Date(now));
  return {date:iso.slice(0,10),minutes:Number(iso.slice(11,13))*60+Number(iso.slice(14,16))};
}

export function candidate(line,now,seen,direction) {
  const {date,minutes}=localTime(line.schedule,now);
  const list=line.schedule.day(date,null).filter(r=>minutes-r.finish>=2 &&
    minutes-r.finish<=35 && !seen[r.key]);
  return list.findLast(r=>r.direction===direction) || list.at(-1);
}

// Les routes colorées sans correspondance spatiale fiable restent hors du modèle.
export function snapshot(lines,traffic) {
  const slow=[];
  for(const {route} of lines) {
    route.segments.forEach((s,i)=>{
      if(s.source===route.number && traffic.slow(s)) slow.push(route.number+'-'+i);
    });
  }
  return {at:traffic.timestamp,slow};
}

export function learn(line,run,payload,state,now,roads) {
  if(state.seen[run.key]) return 0;
  const {minutes}=localTime(line.schedule,now);
  let update;
  try {update=line.decode(run,payload)} catch {return 0}
  if(!update?.times || !update.changes.some(pair=>pair.some(n=>n!=null && n!==0))) return 0;
  if(update.times.at(-1)[0]+run.shift>minutes) return 0;
  state.seen[run.key]=now;
  let added=0;
  for(let i=0;i<run.pattern.links.length;i++) {
    if(update.changes[i][1]==null || update.changes[i+1][0]==null) continue;
    const start=update.times[i][1],end=update.times[i+1][0];
    const seconds=Math.round((end-start)*60);
    if(seconds<10 || seconds>600) continue;
    observe(line,run,i,state,now,roads,start,seconds,now+(run.shift+(start+end)/2-minutes)*minute);
    added++;
  }
  return added;
}

function observe(line,run,i,state,now,roads,start,seconds,mid) {
  const link=run.pattern.links[i];
  const key=travelSlot(run.serviceDate,start)+'/'+run.direction+'-'+link;
  const sample=roads.findLast(r=>r.at<=mid && mid-r.at<2*minute);
  const slow=sample?.slow.includes(line.route.number+'-'+link) || false;
  const series=state.samples[key]??=[];
  series.push([now,seconds,slow]);
  if(series.length>20) series.shift();
}

// Une lecture par minute sur toutes les lignes. Chaque extrémité doit être
// explicitement renseignée et stable sur deux publications distinctes.
// Les heures restent des prévisions. Les archives REAL servent à les vérifier.
export function learnNational(line,live,state,now,roads) {
  let added=0;
  const previous=state.previous??={};
  for(const [key,entry] of Object.entries(previous)) if(now-entry.at>150000) delete previous[key];
  const change=(p,i,j)=>Array.isArray(p.changes[i])?p.changes[i][j]:p.changes[i];
  for(const run of line.current||line.day||[]) {
    const p=live.trips[run.key];
    if(!p || p.source!=='gtfs-rt') continue;
    if(p.cancelled) {delete previous[run.key];continue}
    if(!p.changes || now-p.at>=90000 || p.at>now+5000 || p.checked<run.times[0][1]-2) continue;
    const last=previous[run.key];
    if(last?.at>=p.at) continue;
    previous[run.key]={at:p.at,changes:p.changes};
    if(!last || p.at-last.at>=150000 || p.at-p.since>=120000) continue;
    const stable=(i,j)=>change(p,i,j)!=null && change(p,i,j)===change(last,i,j);
    for(let i=0;i<run.pattern.links.length;i++) {
      if(!stable(i,1) || !stable(i+1,0)) continue;
      const dep=change(p,i,1),arr=change(p,i+1,0);
      if(dep===0 && arr===0) continue;
      const start=run.times[i][1]+dep,end=run.times[i+1][0]+arr;
      const seconds=Math.round((end-start)*60),age=Math.round((p.checked-end)*60);
      if(age<0 || age>180 || seconds<10 || seconds>600) continue;
      // Le repli individuel utilise la clé de course. Une observation de
      // l'une des deux sources interdit un second apprentissage par l'autre.
      const key=run.key+'#'+i;
      if(state.seen[key] || (state.seen[run.key] && !state.seen[run.key+'#direct'])) continue;
      state.seen[key]=state.seen[run.key]=state.seen[run.key+'#direct']=now;
      observe(line,run,i,state,now,roads,start,seconds,p.at-(age+seconds/2)*1000);
      added++;
    }
  }
  if(added) state.lastSample=now;
  return added;
}

export function prune(state,now) {
  for(const [key,at] of Object.entries(state.seen)) if(now-at>3*3600000) delete state.seen[key];
  for(const [key,series] of Object.entries(state.samples)) {
    state.samples[key]=series.filter(([at])=>now-at<lifetime);
    if(!state.samples[key].length) delete state.samples[key];
  }
}

export function publish(state,slot,now) {
  const stats={};
  const mean=series=>[Math.round(series.reduce((sum,s)=>sum+s[1],0)/series.length),series.length];
  for(const [key,series] of Object.entries(state.samples)) {
    if(!key.startsWith(slot+'/')) continue;
    const fresh=series.filter(([at])=>at<=now && now-at<lifetime);
    if(fresh.length<5) continue;
    const slow=fresh.filter(s=>s[2]);
    const item={all:mean(fresh)};
    if(slow.length>=5) item.slow=mean(slow);
    stats[key.split('/')[1]]=item;
  }
  return stats;
}
