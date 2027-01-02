import {projections,journal,validArchive,checkReports,dashboard} from './calibration.mjs';
import durations from '../.cache/durations.txt';
import stops from '../.cache/stations.txt';
import {connectCorridors,stationIndex,freshState,collect,cadence,send,broadcast,scopedFrame} from './live.mjs';
import {DurableObject} from 'cloudflare:workers';
import catalog from '../.cache/worker-routes.txt';
import {createTraffic,travelSlot} from '../.cache/shared.mjs';
import {prepare,localTime,candidate,snapshot,learn,learnNational,prune,publish} from './learning.mjs';

export class TravelTimes extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.lines=JSON.parse(catalog).map(prepare);
    connectCorridors(this.lines);
    this.numbers=new Set(this.lines.map(l=>l.route.number));
    this.tripNumbers=new Map();
    for(const {route} of this.lines) for(const id of Object.keys(route.trips))
      this.tripNumbers.set(id,route.number);
    this.version=this.lines[0].route.version;
    this.archive=JSON.parse(durations);
    this.journal=journal(ctx.storage.sql);
    ctx.blockConcurrencyWhile(async()=>{
      const sql=ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS accuracy (day TEXT PRIMARY KEY,version TEXT,data TEXT)');
      sql.exec('CREATE TABLE IF NOT EXISTS models (id INTEGER PRIMARY KEY,data TEXT)');
      const row=sql.exec('SELECT data FROM models WHERE id=1').toArray()[0];
      const saved=row?JSON.parse(row.data):await ctx.storage.get('calibration');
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
    const body=await request.json().catch(()=>null);
    const data=body?.archive??body;
    const reports=body?.reports??[];
    if(!validArchive(data,this.lines,today) || !checkReports(reports,data,this.lines)) return new Response(null,{status:422});
    return this.ctx.blockConcurrencyWhile(async()=>{
      if(data.dates.at(-1)<this.archive.dates.at(-1)) return new Response(null,{status:409});
      const store=this.ctx.storage;
      store.transactionSync(()=>{
        store.sql.exec('INSERT OR REPLACE INTO models VALUES (1,?)',JSON.stringify(data));
        for(const r of reports) store.sql.exec('INSERT OR REPLACE INTO accuracy VALUES (?,?,?)',r.date,this.version,JSON.stringify(r));
        const since=new Date(Date.parse(today)-30*86400000).toISOString().slice(0,10);
        store.sql.exec('DELETE FROM accuracy WHERE day<?',since);
      });
      this.useArchive(data);
      this.sendArchives(this.ctx.getWebSockets());
      return Response.json({updated:data.dates.at(-1)});
    });
  }

  async fetch(request) {
    const path=new URL(request.url).pathname;
    if(path==='/api/calibration') return this.calibration(request);
    if(path==='/api/precision') {
      const today=localTime(this.lines[0].schedule,Date.now()).date;
      return Response.json(dashboard(this.ctx.storage.sql,this.lines,this.version,today),
        {headers:{'Cache-Control':'private, no-store'}});
    }
    if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket') return new Response(null,{status:426});
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    if(!this.waking) {
      this.waking=(async()=>{
        const {storage}=this.ctx;
        const [saved,road]=await Promise.all([this.live??storage.get('live'),storage.get('road')]);
        this.live??=saved?.version===this.version ? saved : freshState(this.version);
        if(road && Date.now()-road.timestamp<300000) this.live.traffic=road;
        else {
          delete this.live.traffic;
          // Une unique lecture partagée, sans attendre la minute du cron
          // et sans retarder l’ouverture du flux des véhicules.
          this.ctx.waitUntil(this.refreshRoad());
        }
        this.initial=null;
        if(await this.ctx.storage.getAlarm()===null) await this.ctx.storage.setAlarm(Date.now()+100);
      })();
    }
    try {await this.waking} catch(error) {this.waking=null;throw error}
    this.initial??=JSON.stringify({version:this.version,watchTrips:true,watchLines:true,filterLines:true,snapshot:true,
      editionMismatch:this.live.national?.status==='edition',at:this.live.at,trips:this.live.trips,
      alerts:this.live.national?.alerts,traffic:this.live.traffic,model:this.live.model});
    send(server,this.initial);
    this.sendArchives([server]);
    return new Response(null,{status:101,webSocket:client});
  }

  async webSocketMessage(ws,id) {
    const now=Date.now();
    const last=ws.deserializeAttachment();
    const trip=typeof id==='string' && id.length<=128 && /^@([^/]+)\/\d{4}-\d\d-\d\d$/.exec(id);
    const hint=typeof id==='string' && id.startsWith('#');
    const filter=typeof id==='string' && id.startsWith('!');
    const lines=(hint || filter) && id.length<=512 && id.length>1?id.slice(1).split(','):[];
    // Seules les courses déjà retenues par le calendrier peuvent être priorisées.
    if(hint || filter ? id.length>512 || lines.length>(hint?8:this.lines.length) || lines.some(n=>!this.numbers.has(n)) :
       trip ? !this.tripNumbers.has(trip[1]) :
       typeof id!=='string' || id.length>12 || (id && !this.stations.byId.has(id))) {
      ws.close(1008,'Arrêt ou course inconnus');return;
    }
    const count=last && now-last.start<60000 ? last.count+1 : 1;
    if(count>30) {ws.close(1008,'Trop de changements');return}
    const state={...last,start:count===1?now:last.start,count};
    if(filter) {
      const scope=[...new Set(lines)].sort().join(',');
      ws.serializeAttachment({...state,scope});
      const live=this.live??await this.ctx.storage.get('live');
      if(live?.version===this.version) send(ws,JSON.stringify(scopedFrame({
        version:this.version,at:live.at,trips:live.trips,snapshot:true,scope,alerts:live.national?.alerts,
        editionMismatch:live.national?.status==='edition'
      },scope,this.tripNumbers)));
      return;
    }
    if(hint) {
      ws.serializeAttachment({...state,lines:[...new Set(lines)]});
      return;
    }
    ws.serializeAttachment({...state,id});
    if(!id || trip) return;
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
    // Trois cycles par lecture nationale, au moins 31 s entre deux appels.
    await storage.setAlarm(now+(this.env.GTFS_RT_TOKEN?10400:cadence));
    if(this.background) await this.background;
    const saved=this.live??await storage.get('live');
    const live=saved?.version===this.version ? saved : freshState(this.version);
    this.live=live;
    const subscriptions=new Set();
    for(const socket of clients) {
      const {id,lines=[]}=socket.deserializeAttachment()||{};
      if(id) subscriptions.add(id);
      for(const number of lines) subscriptions.add('#'+number);
    }
    const limit=await storage.get('retryAt');
    live.retryAt=Math.max(live.retryAt,limit||0);
    const publishReady=({changed,boards})=>{
      live.at=now;
      this.initial=null;
      broadcast(this.ctx.getWebSockets(),{version:this.version,at:now,trips:changed,alerts:live.national?.alerts,
        editionMismatch:live.national?.status==='edition'},boards,this.tripNumbers);
    };
    const {changed,boards}=await collect(this.lines,this.stations,subscriptions,live,now,fetch,publishReady,this.env.GTFS_RT_TOKEN);
    if(live.retryAt>now && live.retryAt!==limit) await storage.put('retryAt',live.retryAt);
    const frame={version:this.version,at:now,trips:changed,alerts:live.national?.alerts,editionMismatch:live.national?.status==='edition'};
    const road=await storage.get('road');
    if(road && (road.at??road.timestamp)!==(live.traffic?.at??live.traffic?.timestamp) && now-road.timestamp<300000) {
      frame.traffic=live.traffic=road;
    }
    if(!live.model || now-live.model.at>=600000) frame.model=live.model=await this.summary();
    live.at=now;
    this.initial=null;
    await storage.put('live',live);
    // Inclure aussi les connexions acceptées pendant les requêtes réseau.
    broadcast(this.ctx.getWebSockets(),frame,boards,this.tripNumbers);
    this.sendArchives(clients);
    this.record(live,Date.now());
  }

  record(live,now) {
    const bucket=Math.floor(now/30000);
    if(this.env.CALIBRATION_TOKEN?.length>=32 && bucket!==this.bucket) {
      this.bucket=bucket;
      try {
        this.journal.write(projections(this.lines,live,this.archive,now,true),now,this.version);
      } catch {console.warn('Échantillon de calibration indisponible')}
    }
  }

  async backgroundFeed(now) {
    const storage=this.ctx.storage;
    const saved=this.live??await storage.get('live');
    const live=this.live=saved?.version===this.version?saved:freshState(this.version);
    // Même cadence minimale, mêmes contrôles et mêmes bulletins que pour les
    // abonnés. Aucun appel de tableau ou de course pendant cette lecture.
    const {changed}=await collect(this.lines,this.stations,new Set(),live,now,fetch,null,this.env.GTFS_RT_TOKEN,true);
    live.at=now;
    live.traffic=await storage.get('road');
    if(live.traffic && now-live.traffic.timestamp>=300000) delete live.traffic;
    if(!live.model || now-live.model.at>=600000) live.model=await this.summary();
    this.initial=null;
    await storage.put('live',live);
    // Une carte peut s'ouvrir pendant la requête de fond. Le prochain
    // cycle ne contiendra que le delta et pourrait omettre ces courses.
    if(Object.keys(changed).length) broadcast(this.ctx.getWebSockets(),{
      version:this.version,at:now,trips:changed,alerts:live.national?.alerts,editionMismatch:live.national?.status==='edition'
    },{},this.tripNumbers);
    if(live.national?.count && now-live.national.at<90000)
      this.record(live,Math.abs(Date.now()-now)<60000?Date.now():now);
  }

  refreshRoad(history) {
    if(!this.roadTask) {
      this.roadTask=this.readRoad(history).finally(()=>{this.roadTask=null});
    }
    return this.roadTask;
  }

  async readRoad(history) {
    const {storage}=this.ctx;
    if(!history) {
      const meta=await storage.get('meta');
      history=meta?.version===this.version?meta.flowHistory:{};
    }
    if(!await this.traffic.refresh(history)) return;
    const traffic=this.traffic.current();
    if(!traffic || traffic.timestamp<(this.live?.traffic?.timestamp??0)) return;
    const road={at:Date.now(),roads:traffic.roads,flow:traffic.flow,flowAt:traffic.flowAt,timestamp:traffic.timestamp};
    await storage.put('road',road);
    if(this.live) {
      this.live.traffic=road;
      this.initial=null;
    }
    // Les cartes déjà ouvertes exigent encore une enveloppe de courses.
    // Garder la date du dernier lot, sans anticiper la collecte en cours.
    broadcast(this.ctx.getWebSockets(),{version:this.version,traffic:road,roadOnly:true,
      at:this.live?.at,trips:{},editionMismatch:this.live?.national?.status==='edition'},{});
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
    if(meta.version!==this.version || !meta.flowHistory) meta.flowHistory={};
    await this.refreshRoad(meta.flowHistory);
    const traffic=this.traffic.current();
    if(traffic && traffic.timestamp>(roads.at(-1)?.at||0)) roads.push(snapshot(this.lines,traffic));
    meta.roads=roads;
    meta.version=this.version;
    await storage.put('meta',meta);
    if(this.env.GTFS_RT_TOKEN) {
      // La minute planifiée sert à dédupliquer la tâche. Pour contrôler le
      // bulletin reçu après la collecte routière, utiliser l'heure effective
      // du cycle courant. Une relecture historique conserve sa date.
      const actual=Date.now();
      if(actual>now && actual-now<60000) now=actual;
      if(!this.ctx.getWebSockets().length) {
        this.background=this.backgroundFeed(now);
        try {await this.background} finally {this.background=null}
      }
      const live=this.live;
      if(live?.national?.count && now-live.national.at<90000) {
        const saved=await storage.get(this.lines.map(l=>'line-'+l.route.number));
        const changes={};
        for(const item of this.lines) {
          const id='line-'+item.route.number;
          const data=saved.get(id);
          const model=data?.version===this.version?data:{version:this.version,seen:{},samples:{}};
          if(model.publication>=live.national.at) continue;
          prune(model,now);
          learnNational(item,live,model,now,roads);
          model.publication=live.national.at;
          changes[id]=model;
        }
        if(Object.keys(changes).length) {
          await storage.put(changes);
          if(!live.model?.lastSample && Object.values(changes).some(d=>d.lastSample)) {
            delete live.model;
            this.initial=null;
          }
        }
        return;
      }
      // Une première lecture en cours ne justifie pas un appel de secours.
      if(!live?.national?.status) return;
    }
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
    const readOnly=url.pathname==='/api/precision';
    if(readOnly || url.pathname==='/api/calibration') {
      const token=readOnly?env.PRECISION_TOKEN:env.CALIBRATION_TOKEN;
      if(!token || token.length<32) return new Response(null,{status:404});
      if(readOnly && request.method!=='GET') return new Response(null,{status:405});
      const enc=new TextEncoder();
      const actual=enc.encode(request.headers.get('Authorization')||'');
      const expected=enc.encode('Bearer '+token);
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
    const model=await collector(env).summary();
    // Au premier démarrage, deux publications suffisent pour apprendre.
    // Ne pas masquer ces premiers résultats pendant dix minutes.
    const ttl=env.GTFS_RT_TOKEN && !model.lastSample?30:600;
    const response=Response.json(model,{headers:{'Cache-Control':'public, max-age='+ttl}});
    ctx.waitUntil(caches.default.put(url.href,response.clone()));
    return response;
  }
};
