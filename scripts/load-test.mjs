import {readFileSync} from 'node:fs';
import {localWorker,simulation,simulatedNational} from './local-worker.mjs';
import WebSocket from 'ws';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const {catalog,service,calls}=simulation();
const token='test-local-'.repeat(4);
// Le calendrier simulé doit englober les jours du modèle embarqué.
const archive=JSON.parse(readFileSync('.cache/durations.txt'));
for(const route of catalog) {
  const extra=(Date.parse(route.start)-Date.parse(archive.dates[0]))/86400000;
  if(extra>0) {
    route.start=archive.dates[0];
    route.calendars.test='0'.repeat(extra)+route.calendars.test;
  }
}
const national=process.argv.includes('--gtfs')?simulatedNational(catalog,service):null;
const runtime=localWorker(national?.service??service,catalog,false,{
  CALIBRATION_TOKEN:token,...(national?{GTFS_RT_TOKEN:'jeton-local'}:{})
});
const clients=[],errors=[];
const stops=JSON.parse(readFileSync('.cache/stations.txt')).slice(0,10).map(s=>s.id);
try {
  const base=await runtime.ready;
  assert.equal(base.hostname,'127.0.0.1');
  await (await runtime.getWorker('local')).scheduled({scheduledTime:Date.now(),cron:'* * * * *'});
  const uploaded=await runtime.dispatchFetch(new URL('/api/calibration',base).href,{
    method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(archive)
  });
  assert.equal(uploaded.status,200);
  const url=new URL('/api/live',base);
  url.protocol='ws:';
  let frames=0,maxTrips=0;
  function connect() {
    return new Promise((resolve,reject)=>{
      const ws=new WebSocket(url,{origin:base.origin,handshakeTimeout:15000,perMessageDeflate:false});
      const station=stops[clients.length%stops.length];
      clients.push(ws);
      ws.on('error',error=>{errors.push(error.message);reject(error)});
      ws.on('open',()=>{ws.send(station);resolve()});
      ws.on('message',buffer=>{
        const frame=JSON.parse(buffer);
        if(frame.archive?.dates.at(-1)===archive.dates.at(-1)) ws.archive=true;
        if(frame.id===station && frame.board?.rows.length===18) ws.board=true;
        if(frame.traffic?.roads?.length) ws.traffic=true;
        if(frame.at && frame.trips) {
          frames++;
          ws.at=frame.at;
          const keys=Object.keys(frame.trips);
          if(keys.length && (!national || Object.values(frame.trips).some(t=>t?.source==='gtfs-rt'))) ws.data=true;
          maxTrips=Math.max(maxTrips,keys.length);
        }
      });
    });
  }
  for(const count of [100,1000,10000]) {
    const start=Date.now();
    while(clients.length<count) {
      await Promise.all(Array.from({length:Math.min(40,count-clients.length)},connect));
      await sleep(30);
    }
    const after=Date.now();
    // Exiger une diffusion du collecteur après la dernière ouverture.
    while(Date.now()-after<40000 && clients.some(ws=>!(ws.at>=after && ws.data && ws.board && ws.traffic && ws.archive))) await sleep(100);
    const reached=clients.filter(ws=>ws.readyState===1 && ws.at>=after && ws.data && ws.board && ws.traffic && ws.archive).length;
    console.log(JSON.stringify({count,reached,connectMs:after-start,waitMs:Date.now()-after,
      frames,maxTrips,national:national?.calls.length,requests:calls.length,stations:calls.filter(c=>c.includes('stationboard')).length,errors:errors.length}));
    if(national) {
      assert.equal(calls.filter(c=>c.startsWith('/v1/trip')).length,0);
      assert.ok(national.calls.length>0);
    }
    assert.equal(reached,count);
    assert.equal(errors.length,0);
    assert.equal(calls.filter(c=>c.includes('FeatureServer')).length,1);
  }
} finally {
  for(const ws of clients) ws.terminate();
  await runtime.dispose();
}
