import {preferPrediction,createJourneys,predictionSince,stableAnchor} from '../.cache/shared.mjs';
import {nationalBatch} from './national.mjs';
import {localTime} from './learning.mjs';

export const cadence=10000;
const ttl=90000;
const refresh=30000;
export function freshState(version) {
  return {version,attempts:{},trips:{},boards:{},retryAt:0};
}

// Un lot borné pour tout le réseau, quelle que soit la taille du public.
// Les terminus ont des places réservées. Les consultations tournent par ancienneté.
function plan(lines,stations,subscriptions,state,now) {
  const {date,minutes}=localTime(lines[0].schedule,now);
  const origins=new Set(),trips=[],secondary=[],eligible=[];
  const bucket=Math.floor(minutes/5);
  for(const line of lines) {
    if(line.date!==date || !line.windows) {
      line.day=line.schedule.day(date,null);
      line.date=date;
      line.windows=new Map();
      for(const run of line.day) {
        for(let i=Math.floor((run.begin-30)/5);i<=Math.floor((run.finish+12)/5);i++) {
          if(!line.windows.has(i)) line.windows.set(i,[]);
          line.windows.get(i).push(run);
        }
      }
    }
    line.current=line.windows.get(bucket)||[];
  }
  // Un retard peut prolonger la course après sa fenêtre, même à la reprise
  // d'un objet mis en veille. Parcourir seulement les prévisions en mémoire.
  if(lines.indexDate!==date) {
    lines.indexDate=date;
    lines.byKey=new Map();
    for(const line of lines) for(const run of line.day) lines.byKey.set(run.key,{line,run});
  }
  for(const [key,packet] of Object.entries(state.trips)) {
    if(packet.end==null) continue;
    const item=lines.byKey.get(key);
    if(!item) continue;
    const {line,run}=item;
    if(bucket>Math.floor((run.finish+12)/5) && run.shift+packet.end>=minutes-12)
      line.current=line.current.concat(run);
  }
  for(const line of lines) {
    for(const run of line.current) {
      const {key,begin,finish}=run;
      const old=state.trips[key];
      const end=Math.max(finish,old?.end==null?finish:run.shift+old.end);
      if(begin>minutes+30 || end<minutes-12) continue;
      // Les prochains départs sont gratuits dans le même bulletin. Ne pas
      // élargir pour autant la rotation des requêtes individuelles.
      if(begin>minutes+6) {eligible.push({line,run});continue}
      const origin=stations.byName.get(line.route.stops[run.pattern.ids[0]].name);
      if(origin && minutes>=begin-1 && minutes<Math.max(begin+5,run.shift+(old?.origin||0)+2)) origins.add(origin.id);
      const last=state.attempts[key]||0;
      const job={line,run,origin,last};
      eligible.push(job);
      if(now-last<refresh) continue;
      if(begin<=minutes+1 && end>=minutes-1) trips.push(job);
      else if(now-last>=60000) secondary.push(job);
    }
  }
  const byAge=(a,b)=>(state.attempts[a]||0)-(state.attempts[b]||0);
  const due=id=>stations.byId.has(id) && now-(state.attempts[id]||0)>=refresh;
  const reserve=[...origins].filter(due).sort(byAge).slice(0,5);
  const rest=[...new Set([...subscriptions,...origins])].filter(id=>due(id)&&!reserve.includes(id)).sort(byAge);
  const boards=reserve.concat(rest).slice(0,10);
  // Au plus six places prioritaires pour les véhicules sélectionnés, jamais
  // deux appels pour une même course. Le reste tourne par ancienneté.
  const oldest=(a,b)=>a.last-b.last;
  trips.sort(oldest);
  secondary.sort(oldest);
  return {eligible,boards,origins,minutes,select(needed) {
    const active=trips.filter(needed),other=secondary.filter(needed);
    const selected=new Set(active.filter(job=>subscriptions.has('@'+job.run.key)).slice(0,6));
    // Une part plafonnée pour les lignes consultées. Conserver la rotation
    // par ancienneté, y compris si tout le réseau reçoit des demandes.
    const preferred=new Set(active.filter(job=>!selected.has(job) &&
      subscriptions.has('#'+job.line.route.number)).slice(0,10));
    // Garder une place pour détecter notamment un retard après la fin théorique.
    const ordered=[...selected,...preferred,...other.slice(0,1),
      ...active.filter(job=>!selected.has(job) && !preferred.has(job)),...other.slice(1)];
    return {trips:ordered.slice(0,45-boards.length),selected:selected.size};
  }};
}

export function pack(line,run,update,old,at,checked,board) {
  if(update?.cancelled) return {at,cancelled:true,source:update.source};
  if(!update) return null;
  const {times,changes,platforms}=update;
  const quays={};
  for(let i=0;i<platforms.length;i++) {
    if(platforms[i] && platforms[i]!==line.route.stops[run.pattern.ids[i]].platform) quays[i]=platforms[i];
  }
  // Deux sources ne constituent pas deux bulletins concordants.
  if(old?.source!==update.source) old={origin:old?.origin,boardChecked:old?.boardChecked};
  let passed=-1,anchor=-1;
  if(old?.changes && at-old.at<ttl && checked>old.checked) {
    for(let i=0;i<times.length-1 && times[i][1]<=checked;i++) {
      const prev=old.changes[i];
      if(changes[i][1]==null || (Array.isArray(prev)?prev[1]:prev)!==changes[i][1]) continue;
      passed=i;
      if(changes[i][1]!==0 && (anchor<0 || times[i][1]>times[anchor][1])) anchor=i;
    }
  }
  const compact=changes.map(([a,b])=>a===b?a:[a,b]);
  const since=predictionSince(compact,old?.changes,at,old?.since??old?.at);
  anchor=stableAnchor(anchor,old?.anchor,since,at,changes,times,checked);
  const national=update.source==='gtfs-rt';
  // Deux publications distinctes et rapprochées doivent corroborer
  // l'arrivée explicite juste après le dernier départ probable.
  let stableArrival=false,stableDwell=false;
  if(national && anchor>=0 && old?.changes && at>old.at && at-old.at<60000 && at-since<120000) {
    const prev=old.changes[anchor+1];
    const agrees=changes[anchor+1].map((delay,j)=>{
      const prior=Array.isArray(prev)?prev[j]:prev;
      return delay!=null && prior!=null && Math.abs(delay-prior)*60<=12.001;
    });
    stableArrival=agrees[0] && times[anchor+1][0]>checked;
    stableDwell=stableArrival && agrees[1];
  }
  const originReported=national && changes[0][1]!=null;
  const origin=national?(originReported?times[0][1]:undefined):board && line.originAt(run,board.rows);
  // Conserver un passage certain si le bulletin suivant omet cet arrêt.
  const confirmed=national?{...(old?.source==='gtfs-rt' && at-old.at<ttl?old.confirmed:null),...update.confirmed}:null;
  if(confirmed) for(const key of Object.keys(confirmed)) {
    const i=Math.floor(key/2),j=key%2;
    if(changes[i]?.[j]!=null && Math.round(times[i][j]*60)!==confirmed[key]) delete confirmed[key];
  }
  return {at,source:update.source,checked,passed,anchor,originReported,
    ...(confirmed && Object.keys(confirmed).length?{confirmed}:{}),
    stableArrival:stableArrival||undefined,stableDwell:stableDwell||undefined,
    origin:national?origin:origin??old?.origin,boardChecked:!national && (!!board||old?.boardChecked),
    end:times.at(-1)[0],changes:compact,since,
    quays:Object.keys(quays).length?quays:undefined};
}

// Quai de départ et d'arrivée dans l'ordre du parcours. Comparer également
// la géométrie intermédiaire pour exclure détours et chaussées parallèles.
export function connectCorridors(lines) {
  const groups=new Map();
  for(const line of lines) {
    const {route}=line;
    line.corridors=new Map();
    for(const p of route.patterns) for(const [i,link] of p.links.entries()) {
      const s=route.segments[link];
      if(s.source!==route.number || line.corridors.has(link)) continue;
      const length=s.lengths.at(-1);
      if(length<35) continue;
      const key=[route.mode||'Bus',p.coords[i],p.coords[i+1]].join('/');
      const options=groups.get(key)||[];
      const points=[],path=s.path;
      let j=1;
      for(let n=0;n<=12;n++) {
        const d=n*length/12;
        while(j<path.length-1 && s.lengths[j]<d) j++;
        const f=(d-s.lengths[j-1])/(s.lengths[j]-s.lengths[j-1]||1);
        const [x,y]=path[j-1], [u,v]=path[j];
        points.push([x+(u-x)*f,y+(v-y)*f,s.exposure?.[j]??100]);
      }
      let group=options.find(g=>Math.abs(g.length-length)<=length*.05 &&
        Math.abs(g.reserved-(s.reserved||0))<=.1 && points.every(([x,y,e],n)=>
          Math.hypot(x-g.points[n][0],y-g.points[n][1])<=10 && Math.abs(e-g.points[n][2])<=25));
      if(!group) {
        group={length,points,reserved:s.reserved||0,lines:new Set(),series:[]};
        options.push(group);
        groups.set(key,options);
      }
      group.lines.add(route.number);
      line.corridors.set(link,group);
    }
  }
  for(const line of lines) for(const [link,g] of line.corridors) {
    if(g.lines.size<2) line.corridors.delete(link);
  }
}

// Les échantillons sont des prévisions échues, pas des vitesses GPS.
// Garder une seule mesure par course et écarter les indications périmées.
export function corridorTime(group,number,trip,now,departure,sample) {
  const series=group.series.filter(s=>(s.trip!==trip || sample===undefined) && s.at<=now && now-s.at<20*60000);
  if(sample && sample.duration>=10 && sample.at<=now && now-sample.at<20*60000)
    series.push({...sample,number});
  series.sort((a,b)=>b.at-a.at);
  group.series=series.slice(0,20);
  const eligible=series.filter(s=>s.trip!==trip && s.at<=departure).slice(0,5);
  if(eligible.length<3 || !eligible.some(s=>s.number!==number)) return;
  const values=eligible.map(s=>s.duration).sort((a,b)=>a-b);
  return Math.round((values[(values.length-1)>>1]+values[values.length>>1])/2);
}

// Historique court en mémoire par ligne, sens et liaison. Réutiliser les
// collectes du réseau, sans requêtes supplémentaires ni identifiants diffusés.
export function recentTimes(line,run,update,old,packet,now) {
  const groups=line.paces??=new Map();
  const recent={},cross={};
  const before=old?.changes && now-old.at<ttl && old.checked<packet.checked;
  const {times,changes}=update;
  const corrected=changes.some((pair,i)=>pair.some((v,j)=>v!=null && v!==0 && times[i][j]<=packet.checked));
  for(const [i,link] of run.pattern.links.entries()) {
    const key=run.direction+'-'+link;
    const start=times[i][1],end=times[i+1][0];
    const age=packet.checked-end;
    if(start>packet.checked+3 || age>=90) continue;
    const series=(groups.get(key)||[]).filter(s=>now-s.at<90*60000 && s.at<=now);
    // Une série gelée ne crée plus de mesures. Conserver les passages
    // antérieurs déjà acquis jusqu'à leur expiration ou une vraie révision.
    const frozen=now-packet.since>=120000;
    const saved=frozen && series.find(s=>s.trip===run.key);
    const index=series.findIndex(s=>s.trip===run.key);
    if(index>=0 && !saved) series.splice(index,1);
    const same=(k,j)=>changes[k][j]!=null &&
      (Array.isArray(old.changes[k])?old.changes[k][j]:old.changes[k])===changes[k][j];
    const duration=Math.round((end-start)*60);
    // Deux lectures concordantes, aux deux extrémités. Les durées nulles
    // arrondies restent dans la fenêtre afin de ne pas favoriser les bus lents.
    let sample;
    if(before && corrected && !frozen && age>=0 && duration>=0 && duration<=600 &&
       same(i,1) && same(i+1,0) && (i>0 || ((packet.boardChecked || packet.originReported) && !(packet.origin>start)))) {
      const at=now-Math.round(age*60000);
      sample={at,trip:run.key,duration};
      series.push(sample);
    }
    series.sort((a,b)=>b.at-a.at);
    groups.set(key,series.slice(0,6));
    const group=line.corridors?.get(link);
    if(group) {
      const pooled=corridorTime(group,line.route.number,run.key,now,now-(packet.checked-start)*60000,
        frozen ? undefined : (sample && (changes[i][1] || changes[i+1][0]) ? sample : null));
      if(age<=1 && pooled) cross[i]=pooled;
    }
    if(age>1) continue;
    const previous=series.filter(s=>s.trip!==run.key && s.at<=now-(packet.checked-start)*60000).slice(0,5);
    if(previous.length===5) {
      const median=previous.map(s=>s.duration).sort((a,b)=>a-b)[2];
      if(median>=10) recent[i]=median;
    }
  }
  if(Object.keys(recent).length) packet.recent=recent;
  if(Object.keys(cross).length) packet.cross=cross;
}

export async function collect(lines,stations,subscriptions,state,now,request=fetch,onProgress,token,background=false) {
  let changed={},boards={};
  for(const map of [state.trips,state.boards]) {
    for(const [key,item] of Object.entries(map)) if(now-item.at>=ttl) delete map[key];
  }
  // Conserver la place des arrêts dans la rotation même après expiration du tableau.
  for(const [key,at] of Object.entries(state.attempts)) {
    if(now-at>=(stations.byId.has(key)?3600000:15*60000)) delete state.attempts[key];
  }
  const deadline=AbortSignal.timeout(8500);
  const planNow=plan(lines,stations,subscriptions,state,now);
  const direct=await nationalBatch(token,request,planNow.eligible,state,now);
  const healthy=token && now-state.national?.at<60000 && ['ok','duplicate'].includes(state.national.status) && state.national.count>0;
  if(healthy) {
    // Seuls les arrêts consultés nécessitent encore les quais en temps réel
    // et les lignes absentes du catalogue. Garder les terminus en secours.
    const needed=new Set(subscriptions);
    for(const {run,origin} of planNow.eligible) {
      if(origin && planNow.origins.has(origin.id) && !direct?.has(run.key) &&
        state.trips[run.key]?.source!=='gtfs-rt' && run.begin<=planNow.minutes+1 && run.begin>=planNow.minutes-5)
        needed.add(origin.id);
    }
    planNow.boards=[...needed].filter(id=>stations.byId.has(id) && now-(state.attempts[id]||0)>=refresh)
      .sort((a,b)=>(state.attempts[a]||0)-(state.attempts[b]||0)).slice(0,10);
  }
  if(background) planNow.boards=[];
  const fallback=planNow.select(({run})=>{
    if(background) return false;
    if(healthy && (run.begin>planNow.minutes+1 || run.finish<planNow.minutes-1) &&
       !subscriptions.has('@'+run.key)) return false;
    if(direct?.has(run.key)) return false;
    const old=state.trips[run.key];
    return old?.source!=='gtfs-rt' || now-old.at>=ttl;
  });
  const jobs=[];
  let received=direct?[...direct.values()]:[];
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
    boards[id]={at:now,rows:rows.slice(0,18)};
  });
  for(const job of fallback.trips) jobs.push(async()=>{
    const {run,line}=job;
    state.attempts[run.key]=now;
    const query=new URLSearchParams({id:run.id,date:run.serviceDate});
    const response=await get('https://transport.opendata.ch/v1/trip?'+query);
    if(!response.ok) {await response.body?.cancel();return}
    received.push([job,line.decode(run,await response.json())]);
  });
  // Lancer jusqu’à deux véhicules suivis dès la première vague, même si
  // les tableaux sont lents. Le contrôle du terminus reste dans flush().
  jobs.unshift(...jobs.splice(planNow.boards.length,Math.min(2,fallback.selected)));
  async function drain() {
    while(jobs.length && !deadline.aborted && now>=state.retryAt) {
      try {await jobs.shift()()} catch { /* La dernière prévision valide garde son heure d'origine. */ }
    }
  }
  // Ne pas attendre une réponse lente pour diffuser les autres. Un seul
  // envoi intermédiaire au maximum et une seule lecture comptée par course.
  function flush(final) {
    Object.assign(state.boards,boards);
    const waiting=[];
    for(const [job,update,at=now,reported] of received) {
      const {run,line,origin}=job;
      if(!final && update?.source!=='gtfs-rt' && planNow.boards.includes(origin?.id) && !boards[origin.id]) {
        // Le tableau du terminus peut encore repousser le départ.
        waiting.push([job,update,at,reported]);
        continue;
      }
      const key=run.key;
      const checked=reported??(planNow.minutes-run.shift+new Date(now).getUTCSeconds()/60);
      const old=state.trips[key];
      if(!preferPrediction(old,update,at,now) || (old?.at===at && old.source===update?.source)) continue;
      const packet=pack(line,run,update,old,at,checked,state.boards[origin?.id]);
      if(packet?.changes) recentTimes(line,run,update,old?.source===packet.source?old:null,packet,at);
      else if(packet?.cancelled && line.paces) {
        for(const [key,series] of line.paces) line.paces.set(key,series.filter(s=>s.trip!==run.key));
        for(const group of line.corridors?.values()||[]) group.series=group.series.filter(s=>s.trip!==run.key);
      }
      if(packet) state.trips[key]=packet;
      else delete state.trips[key];
      changed[key]=packet;
    }
    // Un report au terminus doit bloquer le départ même si /trip est en retard.
    if(Object.keys(boards).length) for(const line of lines) {
      for(const run of line.current) {
        const packet=state.trips[run.key];
        if(!packet?.changes || packet.source==='gtfs-rt') continue;
        const id=stations.byName.get(line.route.stops[run.pattern.ids[0]].name)?.id;
        if(!boards[id]) continue;
        packet.origin=line.originAt(run,boards[id].rows)??packet.origin;
        packet.boardChecked=true;
        changed[run.key]=packet;
      }
    }
    received=waiting;
    const batch={changed,boards};
    changed={};
    boards={};
    return batch;
  }
  function publishReady() {
    const batch=flush(false);
    if(Object.keys(batch.changed).length || Object.keys(batch.boards).length) onProgress(batch);
  }
  // Un bulletin suisse validé ne dépend pas des tableaux de secours.
  let timer;
  if(onProgress && jobs.length) {
    if(direct?.size) publishReady();
    else timer=setTimeout(publishReady,1000);
  }
  try {
    await Promise.all(Array.from({length:5},drain));
  } finally {
    if(timer) clearTimeout(timer);
  }
  return flush(true);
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

// Un encodage par filtre partagé, y compris les suppressions (paquets nuls).
export function scopedFrame(frame,scope,numbers) {
  if(!scope || !frame.trips) return frame;
  const wanted=new Set(scope.split(','));
  const trips=Object.fromEntries(Object.entries(frame.trips).filter(([key])=>
    wanted.has(numbers.get(key.slice(0,-11)))));
  return {...frame,trips,...(frame.alerts?{alerts:frame.alerts.filter(a=>wanted.has(a.number))}:{})};
}

export function broadcast(clients,frame,boards,numbers) {
  const common=JSON.stringify(frame);
  const messages=new Map(),scopes=new Map();
  for(const ws of clients) {
    const {id,scope}=ws.deserializeAttachment()||{};
    if(scope && frame.trips && numbers) {
      if(!scopes.has(scope)) {
        if(scopes.size>=96) scopes.clear();
        scopes.set(scope,JSON.stringify(scopedFrame(frame,scope,numbers)));
      }
      send(ws,scopes.get(scope));
    } else send(ws,common);
    if(!id || !boards[id]) continue;
    if(!messages.has(id)) messages.set(id,JSON.stringify({id,board:boards[id]}));
    send(ws,messages.get(id));
  }
}
