import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Response} from 'miniflare';
import {localWorker,simulation,simulatedNational} from '../scripts/local-worker.mjs';
import WebSocket from 'ws';

test('Worker local · déclenchement, stockage SQLite, cache et API en lecture seule',async t=>{
  const calls=[];
  // Isoler la course enregistrée de la rotation quotidienne des autres lignes.
  const catalog=JSON.parse(readFileSync('.cache/catalog.txt')).filter(r=>r.number==='22');
  const mf=localWorker(request=>{
    const url=new URL(request.url);
    calls.push(url);
    if(url.hostname==='transport.opendata.ch')
      return Response.json(JSON.parse(readFileSync('tests/fixtures/trip-22-230.json')));
    return new Response(null,{status:503});
  },catalog);
  t.after(()=>mf.dispose());
  const worker=await mf.getWorker('local');
  const scheduledTime=Date.parse('2026-12-24T11:34Z');
  for(let i=0;i<2;i++) {
    const result=await worker.scheduled({scheduledTime,cron:'* * * * *'});
    assert.equal(result.outcome,'ok');
  }
  assert.equal(calls.length,2);
  const trip=calls.find(url=>url.hostname==='transport.opendata.ch');
  assert.equal(trip.searchParams.get('id'),'.ojp-92-22-I.1.TA.230.j27');
  assert.equal((await mf.dispatchFetch('http://localhost/api/calibration')).status,404);
  const api='http://localhost/api/times';
  const response=await mf.dispatchFetch(api);
  assert.equal(response.status,200);
  const summary=await response.json();
  assert.equal(summary.version,'20261219');
  assert.equal(summary.lastSample,scheduledTime);
  assert.deepEqual(summary.stats,{'22':{}});
  assert.equal(response.headers.get('cache-control'),'public, max-age=600');
  assert.equal((await mf.dispatchFetch(api,{method:'POST'})).status,405);
  assert.equal(calls.length,2);
});

test('Collecte sans visiteur · une tâche décalée de 20 s accepte le bulletin publié entre-temps',async t=>{
  const {catalog,service,calls}=simulation();
  const national=simulatedNational(catalog,service);
  const mf=localWorker(national.service,catalog,false,{GTFS_RT_TOKEN:'jeton-local'});
  t.after(()=>mf.dispose());
  const worker=await mf.getWorker('local');
  const result=await worker.scheduled({scheduledTime:Date.now()-20000,cron:'* * * * *'});
  assert.equal(result.outcome,'ok');
  assert.equal(national.calls.length,1);
  assert.ok(!calls.some(c=>c.startsWith('/v1/trip')));
});

test('Worker local · les lots fluides décalés arrivent avec leur propre heure de mesure',{timeout:10000},async t=>{
  const {catalog,service}=simulation();
  const now=Date.now();
  const mf=localWorker(request=>{
    if(new URL(request.url).hostname!=='app2.ge.ch') return service(request);
    const features=[0,60000,300000].map((age,i)=>({attributes:{
      etat:1,idsegment:10+i,dateheure:now-age,indiceconfiance:90,tempsparcours:40,tempsparcoursfluide:'00 min 50 s'
    }}));
    return Response.json({spatialReference:{wkid:2056},features});
  },catalog);
  t.after(()=>mf.dispose());
  await (await mf.getWorker('local')).scheduled({scheduledTime:now,cron:'* * * * *'});
  const base=await mf.ready;
  const socket=new WebSocket(new URL('/api/live',base).href.replace('http:','ws:'),{origin:base.origin});
  t.after(()=>socket.terminate());
  const traffic=await new Promise((resolve,reject)=>{
    socket.on('error',reject);
    socket.on('message',data=>{
      const frame=JSON.parse(data);
      if(frame.traffic) resolve(frame.traffic);
    });
  });
  assert.deepEqual(traffic.flow,{10:80,11:80});
  assert.deepEqual(traffic.flowAt,{10:now,11:now-60000});
});

test('Pages vers Worker · une seule collecte, vérification de l’origine et des abonnements',{timeout:12000},async t=>{
  const {catalog,calls,service}=simulation();
  const mf=localWorker(service,catalog,true);
  t.after(()=>mf.dispose());
  const base=await mf.ready;
  const url=new URL('/api/live',base);
  assert.equal((await mf.dispatchFetch(url.href)).status,426);
  url.protocol='ws:';
  const denied=await new Promise(resolve=>{
    const ws=new WebSocket(url,{origin:'https://site-inconnu.test'});
    ws.on('error',e=>resolve(e.message));
  });
  assert.match(denied,/403/);
  const subscribe=()=>new Promise((resolve,reject)=>{
    const ws=new WebSocket(url,{origin:base.origin});
    ws.on('error',reject);
    ws.on('open',()=>{
      ws.send('8592843');
      ws.send('#'+catalog[0].number);
    });
    ws.on('message',data=>{
      const frame=JSON.parse(data);
      if(frame.board?.rows?.length===18) resolve(ws);
    });
  });
  const [a,b]=await Promise.all([subscribe(),subscribe()]);
  assert.equal(calls.filter(s=>s.includes('stationboard')).length,1);
  assert.ok(calls.filter(c=>c.startsWith('/v1/')).length<=45);
  assert.equal(calls.filter(c=>c.includes('FeatureServer')).length,1);
  const sample=Object.keys(catalog[0].trips)[0];
  a.send('@'+sample+'/'+catalog[0].start);
  a.send('8592843');
  const board=await new Promise((resolve,reject)=>{
    a.once('close',()=>reject(Error('Course valide refusée')));
    a.once('message',data=>resolve(JSON.parse(data)));
  });
  assert.equal(board.id,'8592843');
  a.send('@inconnu/'+catalog[0].start);
  await new Promise(resolve=>a.on('close',code=>{assert.equal(code,1008);resolve()}));
  b.send('#inconnue');
  await new Promise(resolve=>b.on('close',code=>{assert.equal(code,1008);resolve()}));
});

test('Démarrage à froid · une seule lecture routière pour deux cartes, sans attendre les bus ni le cron',{timeout:6000},async t=>{
  const {catalog,service,calls}=simulation();
  let release;
  const hold=new Promise(resolve=>{release=resolve});
  const mf=localWorker(async request=>{
    if(new URL(request.url).hostname!=='app2.ge.ch') await hold;
    return service(request);
  },catalog);
  const base=await mf.ready,sockets=[];
  t.after(async()=>{release();for(const ws of sockets) ws.terminate();await mf.dispose()});
  const subscribe=()=>new Promise((resolve,reject)=>{
    const ws=new WebSocket(new URL('/api/live',base).href.replace('http:','ws:'),{origin:base.origin});
    sockets.push(ws);
    ws.on('error',reject);
    ws.on('message',data=>{
      const frame=JSON.parse(data);
      if(frame.traffic) resolve(frame.traffic);
    });
  });
  const [a,b]=await Promise.all([subscribe(),subscribe()]);
  assert.ok(a.roads.length);
  assert.deepEqual(a,b);
  assert.deepEqual(await subscribe(),a);
  assert.equal(calls.filter(c=>c.includes('FeatureServer')).length,1);
});

test('Une carte ouverte en cours de collecte de fond reçoit les courses dès leur arrivée',{timeout:8000},async t=>{
  const {catalog,service}=simulation();
  const national=simulatedNational(catalog,service);
  let release,signal;
  const hold=new Promise(resolve=>{release=resolve});
  const collecting=new Promise(resolve=>{signal=resolve});
  const mf=localWorker(async request=>{
    if(new URL(request.url).hostname==='api.opentransportdata.swiss') {
      signal();
      await hold;
    }
    return national.service(request);
  },catalog,false,{GTFS_RT_TOKEN:'jeton-local'});
  const base=await mf.ready,worker=await mf.getWorker('local');
  let ws;
  t.after(async()=>{release();ws?.terminate();await mf.dispose()});
  const cron=worker.scheduled({scheduledTime:Date.now(),cron:'* * * * *'});
  await collecting;
  await new Promise((resolve,reject)=>{
    ws=new WebSocket(new URL('/api/live',base).href.replace('http:','ws:'),{origin:base.origin});
    ws.on('error',reject);
    ws.on('message',data=>{
      const frame=JSON.parse(data);
      if(frame.snapshot) release();
      if(Object.values(frame.trips||{}).some(p=>p?.source==='gtfs-rt')) resolve();
    });
  });
  assert.equal((await cron).outcome,'ok');
  const filter=scope=>new Promise(resolve=>{
    const receive=data=>{
      const frame=JSON.parse(data);
      if(frame.scope!==scope) return;
      ws.off('message',receive);
      resolve(Object.keys(frame.trips));
    };
    ws.on('message',receive);
    ws.send('!'+scope);
  });
  const ids=await filter('22');
  assert.ok(ids.length>0 && ids.every(id=>id.startsWith('test-22-')));
  assert.ok((await filter('')).length>ids.length);
  assert.equal(national.calls.length,1);
});
