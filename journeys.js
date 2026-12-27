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

function createJourneys(stations,clock,request=fetch) {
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
      return {number:String(row.number||row.category),destination:row.to,trip:row.trip,operator:row.operator,planned,
        platform:row.stop.prognosis?.platform || row.stop.platform,at,delay};
    }).filter(d=>Number.isFinite(d.at)).sort((a,b)=>a.at-b.at);
  }
  async function connections(from,to) {
    const data=await api('connections',{from:from.id,to:to.id,limit:4});
    const result=[];
    for(const c of data.connections||[]) {
      const start=timing(c.from,'departure').at,end=timing(c.to,'arrival').at;
      if(!Number.isFinite(start) || !Number.isFinite(end) || end<start || start<Date.now()-60000) continue;
      const legs=c.sections.map(section=>{
        const j=section.journey;
        if(j?.cancelled) return null;
        const dest=clock.short(section.arrival.station.name);
        return j?[(j.category==='T'?'Tram ':j.category==='B'?'Bus ':'')+(j.number||j.name),
          'vers '+clock.short(j.to)+' · descendre à '+dest].join(' '):
          'À pied jusqu’à '+dest+(section.walk?.duration?' · '+Math.ceil(section.walk.duration/60)+' min':'');
      });
      if(legs.includes(null)) continue;
      const first=c.sections[0],j=first?.journey;
      const platform=j && (first.departure?.prognosis?.platform || first.departure?.platform ||
        c.from.prognosis?.platform || c.from.platform);
      result.push({start:hhmm(start),end:hhmm(end),minutes:Math.ceil((end-start)/60000),legs,platform,
        departure:j && {number:j.number||j.name,destination:j.to,key:j.trip?.id && j.trip.id+'/'+j.trip.date}});
    }
    return result.slice(0,3);
  }
  // Solution de repli sur les sept lignes embarquées, sans changement.
  function direct(routes,from,to,minute) {
    const results=[];
    for(const route of routes) {
      for(const {at,run,index} of route.schedule.departures(route.runs,from.name,minute)) {
        if(run.cancelled) continue;
        const dest=run.pattern.ids.findIndex((id,i)=>i>index && route.stops[id].name===to.name);
        if(dest<0) continue;
        const end=run.times[dest][0]+run.shift;
        results.push({at,start:clock.time(at),end:clock.time(end),minutes:Math.ceil(end-at),
          platform:run.platforms?.[index]||route.stops[run.pattern.ids[index]].platform,
          departure:{number:route.number,destination:run.headsign,key:run.key},
          legs:['Bus '+route.number+' vers '+clock.short(run.headsign)+' · '+(dest-index)+' arrêts']});
        if(results.filter(r=>r.legs[0].startsWith('Bus '+route.number+' ')).length>=3) break;
      }
    }
    return results.sort((a,b)=>a.at-b.at).slice(0,3);
  }
  return {search,board,connections,direct,hhmm};
}
