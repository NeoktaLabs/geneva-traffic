import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {collect,freshState,stationIndex} from '../cloud/live.mjs';
import {prepare} from '../cloud/learning.mjs';
import {createRealtime} from '../.cache/shared.mjs';

const lines=JSON.parse(readFileSync('.cache/catalog.txt')).map(prepare);
const stations=stationIndex(JSON.parse(readFileSync('.cache/stations.txt')));
const ids=[...stations.byId.keys()];
const now=Date.parse('2027-01-12T16:00:00Z');

test('870 arrêts demandés · taille des lots, concurrence et rotation des tableaux',async()=>{
  const state=freshState('test'),seen=new Set();
  const idsWithDuplicates=new Set([...ids,...ids.slice(0,50)]);
  let active=0,peak=0,calls=0;
  const request=async url=>{
    active++;peak=Math.max(peak,active);
    calls++;
    await Promise.resolve();
    active--;
    const id=new URL(url).searchParams.get('id');
    if(url.includes('stationboard')) seen.add(id);
    return {ok:true,json:async()=>({trips:[],station:{id},stationboard:[]})};
  };
  for(let i=0;i<20;i++) {
    calls=0;
    const frame=await collect(lines,stations,idsWithDuplicates,state,now+10000*i,request);
    assert.ok(calls<=45);
    assert.ok(Object.keys(frame.boards).length<=10);
    assert.ok(Object.keys(state.boards).length<=90);
  }
  assert.equal(peak,5);
  assert.ok(seen.size>=100);
});

test('HTTP 429 · pause générale et respect du délai du fournisseur',async()=>{
  const state=freshState('test');
  let calls=0;
  const request=async()=>{
    calls++;
    return {ok:false,status:429,headers:new Headers({'Retry-After':'180'})};
  };
  await collect(lines,stations,new Set(),state,now,request);
  assert.equal(state.retryAt,now+180000);
  const first=calls;
  assert.ok(first<=5);
  await collect(lines,stations,new Set(),state,now+150000,request);
  assert.equal(calls,first);
  await collect(lines,stations,new Set(),state,now+180000,request);
  assert.ok(calls>first);
});

test('22 · prévisions mutualisées, départ repoussé, retard inchangé, perte et expiration',async()=>{
  const data=JSON.parse(readFileSync('tests/fixtures/trip-22-230.json'));
  const trip=data.trips[0],state=freshState('test');
  const line=lines.find(l=>l.route.number==='22');
  const run=line.schedule.day(trip.trip.date,null).find(t=>t.id===trip.trip.id);
  const {shared}=createRealtime(line.route,line.schedule);
  const start=Date.parse('2026-12-24T10:34:10Z');
  let blocked=true;
  const request=async url=>{
    const id=new URL(url).searchParams.get('id');
    if(id==='8592843') {
      const stop=structuredClone(trip.passList[0]);
      if(blocked) stop.prognosis.departure='2026-12-24T11:37:00+0100';
      return Response.json({station:{id},stationboard:[{...trip,stop}]});
    }
    if(id===run.id) return Response.json(data);
    return Response.json({trips:[]});
  };
  await collect([line],stations,new Set(['8592843']),state,start,request);
  const read=(s=0)=>shared(run,state.trips[run.key],694+10/60+s/60,start+s*1000);
  assert.ok(read().departureUncertain);
  blocked=false;
  await collect([line],stations,new Set(['8592843']),state,start+30000,request);
  assert.equal(read(30).departureUncertain,undefined);
  assert.equal(read(30).lastPassed,0);
  assert.equal(read(30).anchor,0);
  assert.equal(read(30).times[0][1],694);
  await collect([line],stations,new Set(),state,start+60000,async()=>{throw Error('Panne')});
  assert.equal(read(60).received,start+30000);
  assert.equal(read(120).departureUncertain,true);
});

test('Pointe · la course du 25 sélectionnée passe toutes les 30 s sans évincer les autres lignes',async()=>{
  const line=lines.find(l=>l.route.number==='25');
  const run=line.schedule.day('2027-01-12',null).findLast(r=>r.begin<=1020 && r.finish>1023);
  const state=freshState('test');
  const watched=new Set([...ids,'@'+run.key,'@inconnu/2027-01-12']);
  const seen=new Map(),selected=[];
  for(let i=0;i<13;i++) {
    let calls=0;
    await collect(lines,stations,watched,state,now+i*10000,async url=>{
      calls++;
      const id=new URL(url).searchParams.get('id');
      assert.notEqual(id,'inconnu');
      assert.ok(!seen.has(url) || i-seen.get(url)>=3);
      seen.set(url,i);
      if(id===run.id) selected.push(i*10);
      return Response.json({trips:[],station:{id},stationboard:[]});
    });
    assert.ok(calls<=45);
    if(i===7) {
      for(const other of lines) {
        const active=other.day.filter(r=>r.begin<=1020 && r.finish>=1022);
        assert.ok(active.length);
        for(const r of active) assert.ok(state.attempts[r.key],r.key);
      }
    }
  }
  assert.deepEqual(selected,[0,30,60,90,120]);
});

test('Diffusion anticipée · le 22 attend son tableau en retard, les autres résultats partent une seule fois',
  {timeout:5000},async()=>{
  const data=JSON.parse(readFileSync('tests/fixtures/trip-22-230.json'));
  const trip=data.trips[0],state=freshState('test');
  const line=lines.find(l=>l.route.number==='22');
  const run=line.schedule.day(trip.trip.date,null).find(t=>t.id===trip.trip.id);
  let release;
  const pending=new Promise(resolve=>{release=resolve});
  const start=Date.parse('2026-12-24T10:34:10Z');
  const batches=[];
  const request=async url=>{
    const id=new URL(url).searchParams.get('id');
    if(id==='8592843') {
      await pending;
      const stop=structuredClone(trip.passList[0]);
      stop.prognosis.departure='2026-12-24T11:37:00+0100';
      return Response.json({station:{id},stationboard:[{...trip,stop}]});
    }
    if(id===run.id) return Response.json(data);
    return Response.json({trips:[],station:{id},stationboard:[]});
  };
  const final=await collect([line],stations,new Set(['8592843',ids.find(id=>id!=='8592843')]),
    state,start,request,batch=>{batches.push(batch);release()});
  assert.equal(batches.length,1);
  const first=batches[0];
  assert.ok(Object.keys(first.boards).length);
  assert.ok(Object.keys(first.changed).length);
  assert.ok(!(run.key in first.changed));
  assert.equal(final.changed[run.key].origin,697);
  assert.equal(final.changed[run.key].anchor,-1);
  for(const key of Object.keys(first.changed)) assert.ok(!(key in final.changed));
  for(const id of Object.keys(first.boards)) assert.ok(!(id in final.boards));
});

test('Secours · la course suivie précède les favoris et les lignes visibles dans un lot borné',async()=>{
  const line=lines.find(l=>l.route.number==='22');
  const run=line.schedule.day('2027-01-12',null).find(r=>r.begin<=1020 && r.finish>1023);
  const preferred=lines.find(l=>l.route.number==='25');
  const state=freshState('test'),calls=[];
  await collect(lines,stations,new Set([...ids,'@'+run.key,'#25']),state,now,async url=>{
    calls.push(url);
    return Response.json({trips:[],station:{id:new URL(url).searchParams.get('id')},stationboard:[]});
  });
  const trips=calls.filter(url=>!url.includes('stationboard')).map(url=>new URL(url).searchParams.get('id'));
  assert.ok(calls.length<=45);
  assert.equal(trips[0],run.id);
  assert.ok(preferred.route.trips[trips[1]]);
  assert.ok(trips.some(id=>lines[0].route.trips[id]));
  assert.equal(trips.length,new Set(trips).size);
});
