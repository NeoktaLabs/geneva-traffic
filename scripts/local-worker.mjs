// Le runtime workerd est réel. Les réponses des fournisseurs sont interceptées
// par Miniflare, sans accès au réseau public ni compte Cloudflare.
import {Miniflare,Response,convertV4MiniflareOptions} from 'miniflare';
import {readFileSync} from 'node:fs';
import {bulletin} from '../tests/fixtures/gtfs-feed.mjs';
import {createSchedule} from '../.cache/shared.mjs';

export function localWorker(service,catalog,pages=false,bindings={}) {
  const modules={
    'cloud/worker.mjs':'esm','cloud/national.mjs':'esm','cloud/gtfs-rt.mjs':'esm','node_modules/pbf/index.js':'esm','cloud/calibration.mjs':'esm','.cache/durations.txt':'text','cloud/learning.mjs':'esm','cloud/live.mjs':'esm',
    '.cache/stations.txt':'text','.cache/shared.mjs':'esm','.cache/worker-routes.txt':'text'
  };
  const workers=[{name:'local',compatibilityDate:'2026-12-17',
      modules:Object.entries(modules).map(([path,type])=>({
        type:type==='text'?'Text':'ESModule',path,
        contents:catalog && path==='.cache/worker-routes.txt'?JSON.stringify(catalog):
          path==='cloud/gtfs-rt.mjs'?readFileSync(path,'utf8').replace("from 'pbf'","from '../node_modules/pbf/index.js'"):
          readFileSync(path,'utf8')
      })),
      bindings,
      durableObjects:{TIMES:{className:'TravelTimes',useSQLite:true}},
      outboundService:service
    }];
  if(pages) workers.unshift({name:'pages',compatibilityDate:'2026-12-17',
    modules:[{type:'ESModule',path:'pages.mjs',contents:
      "import {onRequestGet} from './functions/api/live.js';import {onRequestGet as report} from './functions/api/precision.js';export default {fetch(request,env){return (new URL(request.url).pathname==='/api/precision'?report:onRequestGet)({request,env})}}"},
      {type:'ESModule',path:'functions/api/precision.js'},
      {type:'ESModule',path:'functions/api/live.js'}],
    serviceBindings:{LEARNING:'local'},outboundService:service});
  return new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',logRequests:false,workers}));
}

// 115 courses simultanées, sur les douze lignes, avec les vrais itinéraires.
export function simulation() {
  const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
  const now=new Date(),local=createSchedule(catalog[0]).now(now);
  const date=local.slice(0,10),today=Date.parse(date);
  const minute=Number(local.slice(11,13))*60+Number(local.slice(14,16));
  const day=new Date(today-(minute<60?86400000:0)).toISOString().slice(0,10);
  const shift=minute<60?1440:0;
  const trips=new Map(),calls=[];
  for(const [i,route] of catalog.entries()) {
    route.start=day;
    route.end=new Date(today+86400000).toISOString().slice(0,10);
    route.calendars={test:'100'};
    const templates=Object.values(route.trips).filter(t=>t.times.length>=14);
    route.trips={};
    for(let j=0;j<(i<7?10:9);j++) {
      const t=templates[j%templates.length];
      const id='test-'+route.number+'-'+j;
      const times=t.times.map((_,k)=>[minute+shift-10+k,minute+shift-10+k,1]);
      route.trips[id]={...t,service:'test',times};
      const stamp=m=>new Date(now.getTime()+(m-minute-shift)*60000-now.getUTCSeconds()*1000-now.getUTCMilliseconds()).toISOString();
      const passList=route.patterns[t.pattern].ids.map((key,k)=>{
        const stop=route.stops[key],time=times[k][0];
        return {station:{name:stop.name},arrival:stamp(time),departure:stamp(time),delay:1,platform:stop.platform};
      });
      trips.set(id,{trip:{id,date:day},operator:'TPG',number:route.number,to:t.headsign,passList});
    }
  }
  const service=request=>{
    const url=new URL(request.url),id=url.searchParams.get('id');
    calls.push(url.pathname+'?'+id);
    if(url.pathname==='/v1/trip') return Response.json({trips:trips.has(id)?[trips.get(id)]:[]});
    if(url.pathname==='/v1/stationboard') return Response.json({station:{id},
      stationboard:Array.from(trips.values()).slice(0,18).map(({trip,to,number,operator,passList})=>
        ({trip,to,number,operator,stop:passList[12]}))});
    if(url.hostname==='app2.ge.ch') return Response.json({spatialReference:{wkid:2056},features:[{
      attributes:{etat:2,dateheure:Date.now(),indiceconfiance:90,tempsparcours:75,tempsparcoursfluide:'0 min 30 s'},
      geometry:{paths:[[[2500000,1120000],[2500100,1120000]]]}
    }]});
    return new Response(null,{status:503});
  };
  return {catalog,calls,service};
}

// Une seule publication synthétique suisse pour les 115 courses de simulation().
export function simulatedNational(catalog,other) {
  const calls=[];
  const trips=catalog.flatMap(route=>Object.entries(route.trips).map(([id,t])=>({
    id,day:new Date(Date.parse(route.start)+route.calendars.test.indexOf('1')*86400000)
      .toISOString().slice(0,10).replaceAll('-',''),
    route:route.routes[0],
    stops:route.patterns[t.pattern].ids.map((key,i)=>[i+1,key,42]).filter(([seq])=>seq!==2)
  })));
  return {calls,service(request) {
    const url=new URL(request.url);
    if(url.hostname!=='api.opentransportdata.swiss') return other(request);
    calls.push({at:Date.now(),authorized:request.headers.get('Authorization')==='Bearer jeton-local'});
    return new Response(bulletin(Math.floor(Date.now()/1000)-3,catalog[0].version,trips));
  }};
}
