import {decodeFeed,feedHeader,matchTrip,dayStart,suspectPrediction} from './gtfs-rt.mjs';

const endpoint='https://api.opentransportdata.swiss/la/gtfs-rt';
export async function download(token,request=fetch,signal=AbortSignal.timeout(30000)) {
  if(!token?.trim()) throw Error('GTFS_RT_TOKEN absent du fichier .dev.vars');
  let url=new URL(endpoint);
  for(let n=0;n<4;n++) {
    const headers={'User-Agent':'GenevaTransit/1.0','Content-Type':'application/octet-stream'};
    if(url.origin===new URL(endpoint).origin)
      headers.Authorization='Bearer '+token.trim().replace(/^Bearer\s+/i,'');
    let res;
    try {res=await request(url,{headers,redirect:'manual',signal})}
    catch {throw Error('Impossible de joindre le flux GTFS-RT. Vérifier la connexion et le format du jeton.')}
    if([301,302,303,307,308].includes(res.status)) {
      await res.body?.cancel();
      const next=res.headers.get('location');
      if(!next) throw Error('Redirection sans destination');
      url=new URL(next,url);
      if(url.protocol!=='https:' || url.username || url.password) throw Error('Redirection refusée');
      continue;
    }
    if(!res.ok) {
      await res.body?.cancel();
      throw Object.assign(Error('GTFS-RT HTTP '+res.status),{
        status:res.status,retry:res.headers.get('Retry-After')
      });
    }
    const chunks=[];
    let size=0;
    for await(const chunk of res.body) {
      size+=chunk.length;
      if(size>32*1024*1024) throw Error('Bulletin trop volumineux');
      chunks.push(chunk);
    }
    const bytes=new Uint8Array(size);
    let offset=0;
    for(const chunk of chunks) {bytes.set(chunk,offset);offset+=chunk.length}
    return bytes;
  }
  throw Error('Trop de redirections');
}

export function asPrediction(run,record,match) {
  if(match.update.stops.some(s=>s.relation!==0) || run.times.length!==record.calls.length) return null;
  const changes=run.times.map(()=>[null,null]);
  const confirmed={};
  for(const e of match.events) {
    const j=e.field==='arrival'?0:1;
    changes[e.index][j]=e.delay/60;
    if(e.confirmed) confirmed[e.index*2+j]=record.calls[e.index][2+j]+e.delay;
  }
  // Le GTFS-RT omet les arrêts dont le retard reste identique. Reporter
  // le retard dans la projection seulement, jamais dans les observations.
  let prev=-Infinity,carry=0;
  const times=[];
  for(const [i,[a,d,pickup]] of run.times.entries()) {
    const [,stop,arr,dep]=record.calls[i];
    if(stop!==run.pattern.ids[i] || a*60!==arr || d*60!==dep) return null;
    const [x,y]=changes[i];
    const start=arr+Math.round((x??y??carry)*60),end=dep+Math.round((y??x??carry)*60);
    carry=y??x??carry;
    if(start<prev || end<start) return null;
    times.push([start/60,end/60,pickup]);
    prev=end;
  }
  return {changes,times,platforms:[],source:'gtfs-rt',...(Object.keys(confirmed).length?{confirmed}:{})};
}


function serviceAlerts(feed,jobs,at) {
  const entries=new Map(),lines=new Set(jobs.map(j=>j.line));
  for(const a of feed.alerts) {
    const periods=a.impact.length?a.impact:a.periods;
    const active=periods.filter(([start,end])=>start<=at/1000 && at/1000<end);
    if(periods.length && !active.length) continue;
    const until=Math.min(at+90000,Math.max(...active.map(([,end])=>end*1000),periods.length?0:Infinity));
    for(const target of a.targets) for(const line of lines) {
      const {route}=line;
      const routeId=target.route||target.trip?.route;
      if(routeId && !route.routes.includes(routeId)) continue;
      if(target.trip?.id && !jobs.some(j=>j.line===line && j.run.id===target.trip.id &&
        (!target.trip.day || j.run.serviceDate.replaceAll('-','')===target.trip.day))) continue;
      const stop=target.stop?route.stops[target.stop]?.name:undefined;
      if(target.stop && !stop) continue;
      const type=({1:'suspended',4:'detour',9:'moved'})[a.effect]||'notice';
      const item={number:route.number,type,title:a.title,stop,until};
      entries.set(JSON.stringify(item),item);
      if(entries.size>=200) return [...entries.values()];
    }
  }
  return [...entries.values()];
}

// L'index temporaire ne contient que les courses utiles du catalogue embarqué.
// Les 12 lignes ont une route par numéro et des séquences commençant à 1.
export function nationalUpdates(bytes,jobs,version,now,previous=0) {
  const h=feedHeader(bytes),at=h.time*1000;
  if(h.version!==version || !version) return {status:'edition'};
  if(at<=previous) return {status:'duplicate'};
  if(at>now+5000 || now-at>=90000) return {status:'stale'};
  const byKey=new Map(jobs.map(job=>[job.run.id+'/'+job.run.serviceDate.replaceAll('-',''),job]));
  const key=t=>t.id+'/'+t.day;
  const feed=decodeFeed(bytes,t=>byKey.has(key(t)));
  if(feed.header.time!==h.time || feed.header.version!==h.version) throw Error('En-tête ambigu');
  const minutes=new Map();
  function serviceMinute(day) {
    if(!minutes.has(day)) minutes.set(day,(h.time-dayStart(day))/60);
    return minutes.get(day);
  }
  const updates=new Map(),seen=new Set(),rejected=new Map(),skips=new Map();
  for(const u of feed.updates) {
    const job=byKey.get(key(u.trip)),{run,line}=job;
    if(seen.has(run.key)) {updates.delete(run.key);skips.delete(run.key);rejected.set(run.key,'duplicate');continue}
    seen.add(run.key);
    const routes=line.route.routes;
    if(routes.length!==1 || line.route.version!==version) {rejected.set(run.key,'edition');continue}
    const route=routes[0],day=u.trip.day;
    const record={route,dates:[day],calls:run.times.map(([a,d],i)=>[i+1,run.pattern.ids[i],a*60,d*60])};
    const m=matchTrip(u,{version,trips:{[run.id]:record},routes:{[route]:line.route.number}},h);
    // Un arrêt encore à venir selon l'horaire ne peut servir de repère
    // déjà franchi depuis plus de cinq minutes. Laisser le secours vérifier
    // la course entière pour éviter de propager ce retard aux arrêts omis.
    if(m.events?.some(e=>suspectPrediction(e.planned,e.time,h.time))) {
      rejected.set(run.key,'early');
      continue;
    }
    if(m.skipped) skips.set(run.key,m.skipped.map(i=>({
      type:'skipped',number:line.route.number,key:run.key,index:i,stop:line.route.stops[run.pattern.ids[i]].name,
      destination:run.headsign,start:run.begin,until:at+90000
    })));
    const change=m.cancelled?{cancelled:true,source:'gtfs-rt'}:m.events?.length?asPrediction(run,record,m):null;
    if(change) updates.set(run.key,[job,change,at,serviceMinute(day)]);
    else rejected.set(run.key,m.reason||(!m.events?.length?'empty':
      u.stops.some(s=>s.relation!==0)?'stopStatus':'times'));
  }
  // Uniquement les courses prévues en service, sans identifiant individuel.
  const byLine={};
  for(const {line,run} of jobs) {
    const minute=serviceMinute(run.serviceDate.replaceAll('-',''))+run.shift;
    if(minute<run.begin || minute>=run.finish) continue;
    const counts=byLine[line.route.number]??={};
    const reason=updates.has(run.key)?'accepted':rejected.get(run.key)||'absent';
    counts[reason]=(counts[reason]||0)+1;
  }
  const alerts=serviceAlerts(feed,jobs,at).concat([...skips.values()].flat());
  return {status:'ok',at,updates,byLine,alerts};
}

export async function nationalBatch(token,request,jobs,state,now) {
  if(!token?.trim() || !jobs.length) return;
  const meta=state.national??={};
  if(now<meta.next) return;
  meta.next=now+31000;
  try {
    const bytes=await download(token,request,AbortSignal.timeout(4500));
    const result=nationalUpdates(bytes,jobs,state.version,now,meta.at);
    meta.status=result.status;
    if(result.status==='ok') {
      meta.at=result.at;
      meta.count=result.updates.size;
      meta.byLine=result.byLine;
      meta.alerts=result.alerts;
      return result.updates;
    }
  } catch(error) {
    meta.status=error.status??'unavailable';
    if(error.status===429) {
      const retry=1000*Number(error.retry)||Date.parse(error.retry)-now||0;
      meta.next=now+Math.max(120000,retry);
    }
    if(error.status===401 || error.status===403) meta.next=now+300000;
  }
}
