import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Response} from 'miniflare';
import {localWorker,simulation} from '../scripts/local-worker.mjs';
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
    ws.on('open',()=>ws.send('8592843'));
    ws.on('message',data=>{
      const frame=JSON.parse(data);
      if(frame.board?.rows?.length===18) resolve(ws);
    });
  });
  const [a,b]=await Promise.all([subscribe(),subscribe()]);
  assert.equal(calls.filter(s=>s.includes('stationboard')).length,1);
  assert.ok(calls.length<=45);
  a.send('inconnu');
  await new Promise(resolve=>a.on('close',code=>{assert.equal(code,1008);resolve()}));
  b.close();
});
