// Coordonnées et recherche d'arrêts locales. Aucun point GPS n'est envoyé à une API.
function gpsPoint(grid,longitude,latitude) {
  const u=(longitude-5.85)*100, v=(latitude-45.98)*100;
  const i=Math.floor(u), j=Math.floor(v);
  if(!grid[j]?.[i] || !grid[j+1]?.[i+1]) return null;
  const lerp=(a,b,t)=>a+(b-a)*t;
  return [0,1].map(axis=>{
    const row=k=>lerp(grid[k][i][axis],grid[k][i+1][axis],u-i);
    return lerp(row(j),row(j+1),v-j);
  });
}

function createJourneys(stations,clock,request=fetch,incidents) {
  const normalize=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const index=stations.map(stop=>({stop,key:normalize(stop.name),label:normalize(clock.short(stop.name))}));
  function search(text,point) {
    const q=normalize(text);
    return index.filter(s=>q.split(' ').every(part=>s.key.includes(part)))
      .map(({stop,key,label})=>{
        const distance=point?Math.hypot(stop.xy[0]-point[0],stop.xy[1]-point[1]):Infinity;
        const rank=!q?0:label===q||key===q?0:label.startsWith(q)?1:key.includes(' '+q)?2:3;
        return {stop,distance,rank};
      }).sort((a,b)=>a.rank-b.rank || a.distance-b.distance || a.stop.name.localeCompare(b.stop.name,'fr'));
  }
  const cache=new Map();
  async function api(method,params) {
    const url='https://transport.opendata.ch/v1/'+method+'?'+new URLSearchParams(params);
    const old=cache.get(url);
    if(old && Date.now()-old.time<(method==='stationboard'?30000:45000)) return old.promise;
    const promise=request(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(10000)})
      .then(r=>{if(!r.ok) throw Error('HTTP '+r.status);return r.json()});
    cache.set(url,{time:Date.now(),promise});
    promise.catch(()=>{if(cache.get(url)?.promise===promise) cache.delete(url)});
    for(const [k,v] of cache) if(Date.now()-v.time>90000) cache.delete(k);
    return promise;
  }
  function timing(stop,field) {
    const parse=s=>s?Date.parse(s.replace(/([+-]\d\d)(\d\d)$/,'$1:$2')):NaN;
    const planned=parse(stop?.[field]);
    const estimate=parse(stop?.prognosis?.[field]);
    const delay=Number.isFinite(estimate) && Number.isFinite(planned)?Math.round((estimate-planned)/60000):
      Number.isFinite(stop?.delay)?stop.delay:null;
    return {at:Number.isFinite(estimate)?estimate:planned+(delay||0)*60000,delay,planned};
  }
  const hhmm=at=>clock.now(new Date(at)).slice(11,16);
  async function board(stop) {
    const data=await api('stationboard',{id:stop.id,limit:18});
    if(String(data.station?.id)!==stop.id || !Array.isArray(data.stationboard)) throw Error('Arrêt indisponible');
    return data.stationboard.filter(row=>!row.cancelled).map(row=>{
      const {at,delay,planned}=timing(row.stop,'departure');
      return {mode:row.category==='T'?'Tram':row.category==='B'?'Bus':'Ligne',number:String(row.number||row.category),destination:row.to,trip:row.trip,operator:row.operator,planned,
        platform:row.stop.prognosis?.platform || row.stop.platform,at,delay};
    }).filter(d=>Number.isFinite(d.at)).sort((a,b)=>a.at-b.at);
  }
  const byId=new Map(stations.map(s=>[s.id,s]));
  const byName=new Map(stations.map(s=>[s.name,s]));
  function stationOf(value,fallback,grid) {
    const place=value?.station||value?.location;
    if(!place) return fallback;
    const known=byId.get(String(place.id))||byName.get(place.name);
    if(known) return known;
    const c=place.coordinate;
    const xy=c && grid && gpsPoint(grid,c.y,c.x);
    return {name:place.name||'Arrêt',xy:xy||null,quays:[]};
  }
  const platform=s=>String(s?.prognosis?.platform||s?.platform||'').trim();
  const keyOf=j=>j?.trip?.id && j.trip.date ? j.trip.id+'/'+j.trip.date : null;
  function visit(route,trip,pattern,name,after,field,planned,day) {
    if(!pattern) return -1;
    const indices=[];
    for(const [i,id] of pattern.ids.entries())
      if(i>after && route.stops[id].name===name) indices.push(i);
    if(indices.length<2) return indices[0]??-1;
    if(!Number.isFinite(planned) || !day) return -1;
    const minute=clock.serviceMinute(planned,day);
    return indices.find(i=>trip.times[i][field]===minute)??-1;
  }
  function trace(route,pattern,a,b) {
    return pattern.links.slice(a,b).map(i=>{
      const {path,source}=route.segments[i];
      return {path,approx:source!==route.number};
    });
  }
  async function connections(from,to,routes=[],grid,loadSteps) {
    const data=await api('connections',{from:from.id,to:to.id,limit:4});
    if(loadSteps) {
      const numbers=new Set();
      for(const c of data.connections||[]) for(const {journey} of c.sections||[]) {
        if(journey?.trip?.id) numbers.add(String(journey.number||journey.name));
      }
      await loadSteps(numbers);
    }
    const result=[];
    for(const c of data.connections||[]) {
      const start=timing(c.from,'departure').at,end=timing(c.to,'arrival').at;
      if(!Number.isFinite(start) || !Number.isFinite(end) || end<start || start<Date.now()-60000 ||
        !c.sections?.length || c.sections.some(s=>s.journey?.cancelled || s.cancelled)) continue;
      let previous=from;
      const steps=c.sections.map((section,i)=>{
        const j=section.journey;
        const origin=stationOf(section.departure,previous,grid);
        const dest=stationOf(section.arrival,to,grid);
        previous=dest;
        const departure=timing(section.departure,'departure'),arrival=timing(section.arrival,'arrival');
        const depart=departure.at,arrive=arrival.at;
        const stopTime=Number.isFinite(depart)?depart:i===0?start:null;
        const step={from:origin,to:dest,at:stopTime,start:stopTime?hhmm(stopTime):'',
          end:Number.isFinite(arrive)?hhmm(arrive):i===c.sections.length-1?hhmm(end):'',
          platform:platform(section.departure)||(i===0?platform(c.from):''),
          arrival:platform(section.arrival)||(i===c.sections.length-1?platform(c.to):'')};
        if(!j) return {...step,walk:true,duration:Math.ceil((section.walk?.duration||0)/60)};
        const number=String(j.number||j.name||'');
        const mode=j.category==='T'?'Tram':j.category==='B'?'Bus':j.operator==='SBB'?'Train':j.category||'Ligne';
        const destination=j.to||dest.name;
        const route=routes.find(r=>r.number===number && r.trips[j.trip?.id]);
        const trip=route?.trips[j.trip.id];
        const pattern=trip && route.patterns[trip.pattern];
        const a=visit(route,trip,pattern,origin.name,-1,1,departure.planned,j.trip?.date);
        const b=visit(route,trip,pattern,dest.name,a,0,arrival.planned,j.trip?.date);
        if(a>=0) step.index=a;
        if(b>=0) step.arrivalIndex=b;
        if(a>=0 && b>a) {
          step.segments=trace(route,pattern,a,b);
          step.platform||=route.stops[pattern.ids[a]].platform;
          step.arrival||=route.stops[pattern.ids[b]].platform;
          step.stops=pattern.ids.slice(a+1,b).map(id=>route.stops[id].xy);
        } else {
          step.stops=(j.passList||[]).map(p=>stationOf(p,null,grid))
            .filter(s=>s?.xy && s.name!==origin.name && s.name!==dest.name).map(s=>s.xy);
        }
        return {...step,mode,number,destination,key:keyOf(j),planned:departure.planned};
      });
      // Revalider aussi les résultats issus du cache et toutes les correspondances.
      if(incidents && !steps.every(incidents.allows)) continue;
      result.push({start:hhmm(start),end:hhmm(end),minutes:Math.ceil((end-start)/60000),steps,from,to});
    }
    return result.slice(0,3);
  }
  function direct(routes,from,to,minute) {
    const results=[];
    for(const route of routes) {
      let added=0;
      for(const {at,run,index} of route.schedule.departures(route.runs,from.name,minute)) {
        if(incidents?.blocked(run.key,index,from.name)) continue;
        const dest=run.pattern.ids.findIndex((id,i)=>i>index && route.stops[id].name===to.name &&
          !incidents?.misses(run.key,i,to.name));
        if(dest<0) continue;
        const end=run.times[dest][0]+run.shift;
        const quai=i=>run.platforms?.[i]||route.stops[run.pattern.ids[i]].platform;
        const step={from,to,mode:route.mode||'Bus',number:route.number,destination:run.headsign,key:run.key,
          start:clock.time(at),end:clock.time(end),at:Date.now()+(at-minute)*60000,
          index,arrivalIndex:dest,plannedMinute:route.trips?.[run.id]?.times[index][1],
          platform:quai(index),arrival:quai(dest),segments:trace(route,run.pattern,index,dest),
          stops:run.pattern.ids.slice(index+1,dest).map(id=>route.stops[id].xy)};
        results.push({from,to,at,start:step.start,end:step.end,minutes:Math.ceil(end-at),steps:[step]});
        if(++added===3) break;
      }
    }
    return results.sort((a,b)=>a.at-b.at).slice(0,3);
  }
  return {search,board,connections,direct,hhmm};
}
