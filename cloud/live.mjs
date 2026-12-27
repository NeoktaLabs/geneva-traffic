import {createJourneys} from '../.cache/shared.mjs';
import {localTime} from './learning.mjs';

export const cadence=10000;
const ttl=90000;
export function freshState(version) {
  return {version,attempts:{},trips:{},boards:{},retryAt:0};
}

// Un lot borné pour tout le réseau, quelle que soit la taille du public.
// Les terminus ont des places réservées. Les consultations tournent par ancienneté.
function plan(lines,stations,subscriptions,state,now) {
  const {date,minutes}=localTime(lines[0].schedule,now);
  const origins=new Set(),trips=[];
  for(const line of lines) {
    if(line.date!==date) {
      line.day=line.schedule.day(date,null);
      line.date=date;
    }
    for(const run of line.day) {
      const {key,begin,finish}=run;
      const old=state.trips[key];
      if(begin>minutes+6 || Math.max(finish,run.shift+(old?.end??0))<minutes-12) continue;
      const origin=stations.byName.get(line.route.stops[run.pattern.ids[0]].name);
      if(origin && minutes>=begin-1 && minutes<Math.max(begin+5,run.shift+(old?.origin||0)+2)) origins.add(origin.id);
      const last=state.attempts[key]||0;
      if(now-last>=30000) trips.push({line,run,origin,last,priority:begin<=minutes+1 && finish>=minutes-2});
    }
  }
  const byAge=(a,b)=>(state.attempts[a]||0)-(state.attempts[b]||0);
  const due=id=>stations.byId.has(id) && now-(state.attempts[id]||0)>=30000;
  const reserve=[...origins].filter(due).sort(byAge).slice(0,5);
  const rest=[...new Set([...subscriptions,...origins])].filter(id=>due(id)&&!reserve.includes(id)).sort(byAge);
  const boards=reserve.concat(rest).slice(0,10);
  // Une course moins urgente finit par dépasser les courses déjà servies.
  trips.sort((a,b)=>(a.last-20000*a.priority)-(b.last-20000*b.priority));
  return {trips:trips.slice(0,45-boards.length),boards,minutes};
}

function pack(line,run,update,old,at,checked,board) {
  if(update?.cancelled) return {at,cancelled:true};
  if(!update) return null;
  const {times,changes,platforms}=update;
  const quays={};
  for(let i=0;i<platforms.length;i++) {
    if(platforms[i] && platforms[i]!==line.route.stops[run.pattern.ids[i]].platform) quays[i]=platforms[i];
  }
  let passed=-1;
  if(old?.changes && at-old.at<ttl && checked>old.checked) {
    for(let i=0;i<times.length-1 && times[i][1]<=checked;i++) {
      const prev=old.changes[i];
      if(changes[i][1]!=null && (Array.isArray(prev)?prev[1]:prev)===changes[i][1]) passed=i;
    }
  }
  const origin=board && line.originAt(run,board.rows);
  return {at,checked,passed,origin:origin??old?.origin,boardChecked:!!board||old?.boardChecked,
    end:times.at(-1)[0],changes:changes.map(([a,b])=>a===b?a:[a,b]),
    quays:Object.keys(quays).length?quays:undefined};
}

export async function collect(lines,stations,subscriptions,state,now,request=fetch) {
  const changed={},boards={};
  for(const map of [state.trips,state.boards]) {
    for(const [key,item] of Object.entries(map)) if(now-item.at>=ttl) delete map[key];
  }
  // Conserver la place des arrêts dans la rotation même après expiration du tableau.
  for(const [key,at] of Object.entries(state.attempts)) {
    if(now-at>=(stations.byId.has(key)?3600000:ttl)) delete state.attempts[key];
  }
  if(now<state.retryAt) return {changed,boards};
  const planNow=plan(lines,stations,subscriptions,state,now);
  const jobs=[];
  const received=[];
  const deadline=AbortSignal.timeout(8500);
  async function get(url) {
    const response=await request(url,{signal:deadline,redirect:'manual',cache:'no-store'});
    if(response.status===429) {
      const value=response.headers.get('Retry-After');
      const wait=Number(value)||(Date.parse(value)-now)/1000;
      state.retryAt=now+1000*Math.max(120,Number.isFinite(wait)?wait:0);
    }
    return response;
  }
  const journeys=createJourneys([],lines[0].schedule,get);
  for(const id of planNow.boards) jobs.push(async()=>{
    state.attempts[id]=now;
    const rows=await journeys.board(stations.byId.get(id));
    boards[id]=state.boards[id]={at:now,rows:rows.slice(0,18)};
  });
  for(const job of planNow.trips) jobs.push(async()=>{
    const {run,line}=job;
    state.attempts[run.key]=now;
    const query=new URLSearchParams({id:run.id,date:run.serviceDate});
    const response=await get('https://transport.opendata.ch/v1/trip?'+query);
    if(!response.ok) {await response.body?.cancel();return}
    received.push([job,line.decode(run,await response.json())]);
  });
  async function drain() {
    while(jobs.length && !deadline.aborted && now>=state.retryAt) {
      try {await jobs.shift()()} catch { /* La dernière prévision valide garde son heure d'origine. */ }
    }
  }
  await Promise.all(Array.from({length:5},drain));
  for(const [{run,line,origin},update] of received) {
    const key=run.key;
    const checked=planNow.minutes-run.shift+new Date(now).getUTCSeconds()/60;
    const packet=pack(line,run,update,state.trips[key],now,checked,state.boards[origin?.id]);
    if(packet) state.trips[key]=packet;
    else delete state.trips[key];
    changed[key]=packet;
  }
  // Un report au terminus doit bloquer le départ même si /trip est en retard.
  for(const line of lines) {
    for(const run of line.day) {
      const packet=state.trips[run.key];
      if(!packet?.changes) continue;
      const id=stations.byName.get(line.route.stops[run.pattern.ids[0]].name)?.id;
      if(!boards[id]) continue;
      packet.origin=line.originAt(run,boards[id].rows)??packet.origin;
      packet.boardChecked=true;
      changed[run.key]=packet;
    }
  }
  return {changed,boards};
}

export function stationIndex(stops) {
  return {byName:new Map(stops.map(s=>[s.name,s])),byId:new Map(stops.map(s=>[s.id,s]))};
}

export function send(ws,message) {
  try {
    if(ws.bufferedAmount>256*1024) ws.close(1013,'Connexion lente');
    else ws.send(message);
  } catch { /* Fermeture pendant la diffusion. */ }
}

export function broadcast(clients,frame,boards) {
  const common=JSON.stringify(frame);
  const messages=new Map();
  for(const ws of clients) {
    send(ws,common);
    const id=ws.deserializeAttachment()?.id;
    if(!id || !boards[id]) continue;
    if(!messages.has(id)) messages.set(id,JSON.stringify({id,board:boards[id]}));
    send(ws,messages.get(id));
  }
}
