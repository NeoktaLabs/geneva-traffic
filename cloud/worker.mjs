import {projections,journal,validArchive} from './calibration.mjs';
import durations from '../.cache/durations.txt';
import stops from '../.cache/stations.txt';
import {stationIndex,freshState,collect,cadence,send,broadcast} from './live.mjs';
import {DurableObject} from 'cloudflare:workers';
import catalog from '../.cache/catalog.txt';
import {createTraffic,travelSlot} from '../.cache/shared.mjs';
import {prepare,localTime,candidate,snapshot,learn,prune,publish} from './learning.mjs';

export class TravelTimes extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.lines=JSON.parse(catalog).map(prepare);
    this.version=this.lines[0].route.version;
    this.archive=JSON.parse(durations);
    this.journal=journal(ctx.storage.sql);
    ctx.blockConcurrencyWhile(async()=>{
      const saved=await ctx.storage.get('calibration');
      if(saved?.version===this.version && saved.dates.at(-1)>=this.archive.dates.at(-1)) this.useArchive(saved);
    });
    this.traffic=createTraffic();
    this.stations=stationIndex(JSON.parse(stops));
  }

  useArchive(data) {
    this.archive=data;
    this.archiveFrame=JSON.stringify({version:this.version,archive:data});
  }

  // Distribuer les agrégats par petits lots sur les alarmes existantes.
  // L'attachement survit à une mise en veille de l'objet.
  sendArchives(clients) {
    if(!this.archiveFrame) return;
    let budget=8*1024*1024;
    const day=this.archive.dates.at(-1);
    for(const ws of clients) {
      const state=ws.deserializeAttachment()||{};
      if(state.day===day || ws.bufferedAmount>64000) continue;
      send(ws,this.archiveFrame);
      ws.serializeAttachment({...state,day});
      budget-=this.archiveFrame.length;
      if(budget<this.archiveFrame.length) break;
    }
  }

  async calibration(request) {
    const today=localTime(this.lines[0].schedule,Date.now()).date;
    if(request.method==='GET') {
      const date=new URL(request.url).searchParams.get('date');
      if(!/^\d{4}-\d\d-\d\d$/.test(date) || date>=today) return new Response(null,{status:400});
      return Response.json(this.journal.read(date,this.version),{headers:{'Cache-Control':'no-store'}});
    }
    if(request.method!=='PUT') return new Response(null,{status:405});
    const size=Number(request.headers.get('Content-Length'));
    if(!size || size>750000) return new Response(null,{status:413});
    const data=await request.json().catch(()=>null);
    if(!validArchive(data,this.lines,today)) return new Response(null,{status:422});
    return this.ctx.blockConcurrencyWhile(async()=>{
      if(data.dates.at(-1)<this.archive.dates.at(-1)) return new Response(null,{status:409});
      await this.ctx.storage.put('calibration',data);
      this.useArchive(data);
      this.sendArchives(this.ctx.getWebSockets());
      return Response.json({updated:data.dates.at(-1)});
    });
  }

  async fetch(request) {
    if(new URL(request.url).pathname==='/api/calibration') return this.calibration(request);
    if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket') return new Response(null,{status:426});
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    if(!this.waking) {
      this.waking=(async()=>{
        const saved=this.live??await this.ctx.storage.get('live');
        this.live=saved?.version===this.version ? saved : freshState(this.version);
        this.initial=null;
        if(await this.ctx.storage.getAlarm()===null) await this.ctx.storage.setAlarm(Date.now()+100);
      })();
    }
    try {await this.waking} catch(error) {this.waking=null;throw error}
    this.initial??=JSON.stringify({version:this.version,at:this.live.at,trips:this.live.trips,
      traffic:this.live.traffic,model:this.live.model});
    send(server,this.initial);
    this.sendArchives([server]);
    return new Response(null,{status:101,webSocket:client});
  }

  async webSocketMessage(ws,id) {
    const now=Date.now();
    const last=ws.deserializeAttachment();
    if(typeof id!=='string' || id.length>12 || (id && !this.stations.byId.has(id))) {
      ws.close(1008,'Arrêt inconnu');return;
    }
    const count=last && now-last.start<60000 ? last.count+1 : 1;
    if(count>30) {ws.close(1008,'Trop de changements');return}
    ws.serializeAttachment({day:last?.day,id,start:count===1?now:last.start,count});
    if(!id) return;
    const live=this.live??await this.ctx.storage.get('live');
    const board=live?.boards[id];
    if(board && now-board.at<90000) send(ws,JSON.stringify({id,board}));
  }

  webSocketClose(ws,code) {
    try {ws.close(code===1000?1000:1001)} catch {}
  }

  async alarm() {
    const {storage}=this.ctx;
    const now=Date.now();
    const clients=this.ctx.getWebSockets();
    if(!clients.length) {this.waking=null;return}
    // Programmer la suite avant les appels externes, même si un fournisseur échoue.
    await storage.setAlarm(now+cadence);
    const saved=this.live??await storage.get('live');
    const live=saved?.version===this.version ? saved : freshState(this.version);
    this.live=live;
    const subscriptions=new Set(clients.map(s=>s.deserializeAttachment()?.id).filter(Boolean));
    const limit=await storage.get('retryAt');
    live.retryAt=Math.max(live.retryAt,limit||0);
    const {changed,boards}=await collect(this.lines,this.stations,subscriptions,live,now);
    if(live.retryAt>now && live.retryAt!==limit) await storage.put('retryAt',live.retryAt);
    const frame={version:this.version,at:now,trips:changed};
    const road=await storage.get('road');
    if(road && road.timestamp!==live.traffic?.timestamp && now-road.timestamp<300000) {
      frame.traffic=live.traffic=road;
    }
    if(!live.model || now-live.model.at>=600000) frame.model=live.model=await this.summary();
    live.at=now;
    this.initial=null;
    await storage.put('live',live);
    // Inclure aussi les connexions acceptées pendant les requêtes réseau.
    broadcast(this.ctx.getWebSockets(),frame,boards);
    this.sendArchives(clients);
    const bucket=Math.floor(now/30000);
    if(this.env.CALIBRATION_TOKEN?.length>=32 && bucket!==this.bucket) {
      this.bucket=bucket;
      try {
        this.journal.write(projections(this.lines,live,this.archive,now),now,this.version);
      } catch {console.warn('Échantillon de calibration indisponible')}
    }

  }

  async sample(now) {
    const tick=Math.floor(now/60000);
    const line=this.lines[tick%this.lines.length];
    const key='line-'+line.route.number;
    const storage=this.ctx.storage;
    if(this.ctx.getWebSockets().length && await storage.getAlarm()===null) await storage.setAlarm(Date.now()+1000);
    const meta=await storage.get('meta') || {};
    if(meta.tick>=tick) return;
    meta.tick=tick;
    if(tick%30===0) this.journal.prune(now);
    await storage.put('meta',meta);
    let roads=meta.version===this.version ? meta.roads : [];
    roads=roads.filter(r=>now-r.at<2*3600000);
    await this.traffic.refresh();
    const traffic=this.traffic.current();
    if(traffic && traffic.timestamp>(roads.at(-1)?.at||0)) {
      roads.push(snapshot(this.lines,traffic));
      await storage.put('road',{roads:traffic.roads,flow:traffic.flow,timestamp:traffic.timestamp});
    }
    meta.roads=roads;
    meta.version=this.version;
    await storage.put('meta',meta);
    if(now<(await storage.get('retryAt')||0)) return;
    let state=await storage.get(key);
    if(state?.version!==this.version) state={version:this.version,seen:{},samples:{}};
    prune(state,now);
    const run=candidate(line,now,state.seen,Math.floor(tick/this.lines.length)%2);
    if(!run) return;
    const query=new URLSearchParams({id:run.id,date:run.serviceDate});
    const response=await fetch('https://transport.opendata.ch/v1/trip?'+query,{
      signal:AbortSignal.timeout(8000),cache:'no-store'
    });
    if(response.status===429) {
      await storage.put('retryAt',now+1000*Math.max(120,Number(response.headers.get('Retry-After'))||0));
      return;
    }
    if(!response.ok) return;
    const added=learn(line,run,await response.json(),state,now,roads);
    if(added) {
      state.lastSample=now;
      await storage.put(key,state);
    }
  }

  async summary() {
    const now=Date.now();
    const {date,minutes}=localTime(this.lines[0].schedule,now);
    const slot=travelSlot(date,minutes);
    const states=await this.ctx.storage.get(this.lines.map(l=>'line-'+l.route.number));
    const stats={};
    let lastSample=0;
    for(const [key,state] of states) {
      if(state.version!==this.version) continue;
      lastSample=Math.max(lastSample,state.lastSample||0);
      stats[key.slice(5)]=publish(state,slot,now);
    }
    return {at:now,version:this.version,lastSample,slot,stats,archiveDate:this.archive.dates.at(-1)};
  }
}

const collector=env=>env.TIMES.getByName('geneva');
export default {
  async scheduled(controller,env) {
    await collector(env).sample(controller.scheduledTime);
  },
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if(url.pathname==='/api/calibration') {
      if(!env.CALIBRATION_TOKEN || env.CALIBRATION_TOKEN.length<32) return new Response(null,{status:404});
      const enc=new TextEncoder();
      const actual=enc.encode(request.headers.get('Authorization')||'');
      const expected=enc.encode('Bearer '+env.CALIBRATION_TOKEN);
      if(actual.length!==expected.length || !crypto.subtle.timingSafeEqual(actual,expected))
        return new Response(null,{status:403});
      return collector(env).fetch(request);
    }
    if(url.pathname==='/api/live') {
      if(request.method!=='GET' || request.headers.get('Upgrade')?.toLowerCase()!=='websocket')
        return new Response(null,{status:426});
      if(request.headers.get('Origin')!==url.origin) return new Response(null,{status:403});
      return collector(env).fetch(request);
    }
    if(url.pathname!=='/api/times') return env.ASSETS.fetch(request);
    if(request.method!=='GET') return new Response(null,{status:405,headers:{Allow:'GET'}});
    url.search='';
    const cached=await caches.default.match(url.href);
    if(cached) return cached;
    const response=Response.json(await collector(env).summary(),{
      headers:{'Cache-Control':'public, max-age=600'}
    });
    ctx.waitUntil(caches.default.put(url.href,response.clone()));
    return response;
  }
};
