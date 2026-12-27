import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare,candidate,learn,prune,publish} from '../cloud/learning.mjs';
import {travelSlot,fillGaps,segmentHistory} from '../.cache/shared.mjs';
import {onRequestGet} from '../functions/api/times.js';

const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
const fixture=id=>JSON.parse(readFileSync('tests/fixtures/trip-'+id+'.json'));
const getLine=n=>prepare(catalog.find(r=>r.number===n));
const now=Date.parse('2026-12-24T11:31Z');
const line=getLine('22');
const run=candidate(line,now,{},0);
const data=fixture('22-230');
const empty=()=>({seen:{},samples:{}});

test('Lignes 5 et 8 · prévisions publiques après la fin des courses du 27 décembre',()=>{
  const clock=Date.parse('2026-12-27T13:10Z');
  for(const [n,id,count] of [['5','5-178',0],['8','8-128',26]]) {
    const route=getLine(n),payload=fixture(id);
    const trip=candidate(route,clock,{},0);
    assert.equal(trip.id,payload.trips[0].trip.id);
    assert.equal(learn(route,trip,payload,empty(),clock,[]),count);
  }
});

test('Collecte · exclure les doublons, annulations, horaires non corrigés et passages futurs',()=>{
  const state=empty();
  assert.equal(run.id,data.trips[0].trip.id);
  assert.ok(learn(line,run,data,state,now,[])>0);
  assert.equal(learn(line,run,data,state,now,[]),0);
  assert.notEqual(candidate(line,now,state.seen,0)?.id,run.id);
  const copy=structuredClone(data);
  copy.trips[0].cancelled=true;
  assert.equal(learn(line,run,copy,empty(),now,[]),0);
  assert.equal(learn(line,run,data,empty(),now-10*60000,[]),0);
  const zero=fixture('25-575'),other=getLine('25');
  const match=other.schedule.day('2026-12-24',null).find(r=>r.id===zero.trips[0].trip.id);
  assert.ok(match);
  assert.equal(learn(other,match,zero,empty(),now+2*3600000,[]),0);
});

test('Créneaux à Genève, premier segment ralenti, seuil, durées limitées et expiration',()=>{
  assert.equal(travelSlot('2026-12-25',1450),travelSlot('2026-12-26',10));
  const slot=travelSlot(run.serviceDate,694);
  assert.equal(slot,2);
  const id=run.direction+'-'+run.pattern.links[0];
  const slow=['22-'+run.pattern.links[0]];
  const roads=[{at:Date.parse('2026-12-24T10:34Z'),slow}];
  const state=empty();
  // Rejouer des courses indépendantes avec les mêmes prévisions.
  for(let i=0;i<24;i++) {
    learn(line,{...run,key:'test/'+i},data,state,now,i<19?roads:[]);
    if(i===3) assert.deepEqual(publish(state,slot,now),{});
  }
  const stats=publish(state,slot,now);
  assert.deepEqual(stats[id].all,[60,20]);
  assert.deepEqual(stats[id].slow,[60,15]);
  assert.equal(segmentHistory(line.route,run,0,{slow:()=>true},stats).count,15);
  assert.equal(segmentHistory(line.route,run,0,null,stats).count,20);
  assert.deepEqual(publish(state,slot+4,now),{});
  const later=now+42*86400000;
  assert.deepEqual(publish(state,slot,later),{});
  prune(state,later);
  assert.deepEqual(state,empty());
});

test('Les durées apprises comblent uniquement les intervalles sans prévision',()=>{
  const sample={...run,times:[[600,600,1],[602,603,1],[605,605,0]],
    changes:[[null,1],[null,null],[1,null]],pattern:{links:[0,1]},direction:0};
  const model={slot:2,stats:{22:{'0-0':{all:[60,7]},'0-1':{all:[180,5]}}}};
  const result=fillGaps(line.route,sample,null,model);
  assert.deepEqual(result.times,[[600,600,1],[601,602,1],[605,605,0]]);
  assert.equal(sample.times[1][0],602);
  const early={...sample,departureUncertain:true};
  assert.equal(fillGaps(line.route,early,null,model),early);
  sample.changes[1]=[0,0];
  assert.equal(fillGaps(line.route,sample,null,model),sample);
  sample.changes[1]=[null,null];
  model.stats[22]['0-1'].all[1]=4;
  assert.equal(fillGaps(line.route,sample,null,model),sample);
});

test('Pages · fonctionne sans liaison et ne relaie que la lecture des moyennes',async()=>{
  const request=new Request('https://example.org/api/times?foo=bar');
  assert.equal(onRequestGet({env:{},request}).status,204);
  const env={LEARNING:{fetch:url=>Response.json({url})}};
  assert.equal((await onRequestGet({env,request}).json()).url,'https://example.org/api/times');
});
