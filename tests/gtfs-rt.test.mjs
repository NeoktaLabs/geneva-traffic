import test from 'node:test';
import assert from 'node:assert/strict';
import {bulletin} from './fixtures/gtfs-feed.mjs';
import {decodeFeed,feedHeader,analyseFeed,dayStart,matchTrip,matchesOperator} from '../cloud/gtfs-rt.mjs';
import {asPrediction} from '../cloud/national.mjs';
import {download} from '../scripts/gtfs-fetch.mjs';

const day='20261230',version='20261219',time=dayStart(day)+3660;
const calls=[[1,'a',3600,3600],[2,'b',3660,3660],[3,'c',3720,3720]];
const record={route:'r',dates:[day],calls};
const index={version,routes:{r:'22'},trips:{t:record}};
const run={pattern:{ids:['a','b','c']},times:[[60,60,1],[61,61,1],[62,62,1]]};
const trip={id:'t',route:'r',day,stops:[[1,'a',-6],[3,'c',42]]};
const read=(...trips)=>decodeFeed(bulletin(time,version,trips),matchesOperator(index));
function match(t) {
  const f=read(t);
  return matchTrip(f.updates[0],index,f.header);
}

test('GTFS-RT filtre les opérateurs, conserve les secondes et les avances',()=>{
  const f=read({...trip,id:'other',route:'foreign'},trip);
  assert.equal(f.entities,2);
  assert.equal(f.updates.length,1);
  const result=analyseFeed(f,index,time+4);
  assert.equal(result.matchedActiveTrips,1);
  assert.equal(result.subMinute,4);
  assert.equal(match(trip).events[0].delay,-6);
  assert.equal(match({...trip,stops:[[1,'a',30,0,time-54]]}).events[0].delay,6);
});

test('GTFS-RT reporte le retard omis sans fabriquer un passage',()=>{
  const prediction=asPrediction(run,record,match(trip));
  assert.deepEqual(prediction.changes,[[-.1,-.1],[null,null],[.7,.7]]);
  assert.deepEqual(prediction.times[1],[60.9,60.9,1]);
  assert.deepEqual(prediction.times[2],[62.7,62.7,1]);
  assert.equal(asPrediction(run,record,match({...trip,stops:[[1,'a',120],[2,'b',0]]})),null);
  for(const relation of [1,2]) {
    const m=match({...trip,stops:[[1,'a',10],[2,'b',10,relation]]});
    assert.equal(m.events.length,2);
    assert.equal(asPrediction(run,record,m),null);
  }
});

test('GTFS-RT rejette édition, date, ligne, quai et séquence incompatibles',()=>{
  const f=read(trip);
  assert.equal(analyseFeed(f,{...index,version:'autre'},time).matchedActiveTrips,0);
  for(const props of [{day:'20261229'},{route:'x'},{stops:[[1,'b',0]]},{stops:[[8,'c',0]]},
    {stops:[[2,'b',30],[1,'a',30]]}]) assert.ok(match({...trip,...props}).reason);
  assert.equal(match({...trip,stops:[[null,'b',30]]}).events[0].index,1);
});

test('GTFS-RT écarte doublons, annulations et bulletins trop vieux ou futurs',()=>{
  const f=read(trip);
  for(const [now,last] of [[time+90,0],[time-31,0],[time,time]])
    assert.notEqual(analyseFeed(f,index,now,last).status,'compatible');
  assert.equal(analyseFeed(read(trip,trip),index,time).matchedActiveTrips,0);
  for(const relation of [3,7]) assert.equal(analyseFeed(read({...trip,relation}),index,time).cancelled,1);
});

test('GTFS-RT refuse les bulletins incomplets ou différentiels',()=>{
  const b=bulletin(time,version,[trip]);
  assert.equal(feedHeader(b).time,time);
  assert.throws(()=>decodeFeed(b.slice(0,-1),()=>true));
  assert.throws(()=>feedHeader(bulletin(time,version,[trip],1)));
  assert.throws(()=>decodeFeed(new Uint8Array(),()=>true));
});

test('Jour de service suisse, y compris les changements d’heure',()=>{
  assert.equal(dayStart('20260329'),Date.parse('2026-03-28T22:00:00Z')/1000);
  assert.equal(dayStart('20261025'),Date.parse('2026-10-24T23:00:00Z')/1000);
});

test('Le jeton reste sur le domaine officiel lors des redirections',async()=>{
  let requests=0;
  const bytes=await download('Bearer essai',async (url,{headers,redirect})=>{
    assert.equal(redirect,'manual');
    if(!requests++) {
      assert.equal(url.origin,'https://api.opentransportdata.swiss');
      assert.equal(headers.Authorization,'Bearer essai');
      return Response.redirect('https://example.org/data');
    }
    assert.equal(headers.Authorization,undefined);
    return new Response('ok');
  });
  assert.equal(new TextDecoder().decode(bytes),'ok');
  await assert.rejects(download('essai',async()=>Response.redirect('http://example.org/')),/refusée/);
  await assert.rejects(download('essai',async()=>new Response('',{status:429})),/429/);
  await assert.rejects(download(''),/absent/);
});
