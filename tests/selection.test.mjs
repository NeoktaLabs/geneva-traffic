import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createSchedule} from '../.cache/shared.mjs';

const {remainingLinks,stationLinks}=runInNewContext(readFileSync('map.js','utf8')+'\n({remainingLinks,stationLinks})');
const routes=JSON.parse(readFileSync('.cache/catalog.txt'));
for(const r of routes) {
  r.color=r.number;
  r.schedule=createSchedule(r);
  r.runs=r.schedule.day('2026-12-24',null);
}
const pommier='Grand-Saconnex, Le Pommier';

test('Catalogue complet · versions, identifiants uniques, géométrie et chronologie des courses',()=>{
  const ids=new Set();
  const html=readFileSync('dist/index.html','utf8');
  const embedded=[...html.matchAll(/src="data\/line(\d+)\.js"/g)].map(m=>m[1]);
  assert.deepEqual(embedded,[]);
  const manifest=runInNewContext(readFileSync('dist/data/geneva.js','utf8')+';geneva.lines');
  assert.deepEqual(Array.from(manifest,r=>r.number),routes.map(r=>r.number));
  for(const route of routes) {
    assert.equal(route.version,routes[0].version);
    assert.equal(route.start,routes[0].start);
    assert.equal(route.end,routes[0].end);
    for(const p of route.patterns) {
      assert.equal(p.links.length,p.ids.length-1);
      for(const id of p.ids) assert.ok(route.stops[id]?.name,id);
      for(const id of p.links) {
        const {path,lengths}=route.segments[id];
        assert.equal(path.length,lengths.length);
        assert.ok(Number.isFinite(lengths.at(-1)) && lengths.at(-1)>0);
      }
    }
    for(const [id,trip] of Object.entries(route.trips)) {
      assert.ok(!ids.has(id),id);
      ids.add(id);
      assert.ok(route.calendars[trip.service],id);
      assert.equal(trip.times.length,route.patterns[trip.pattern].ids.length,id);
      let previous=-Infinity;
      for(const [a,d] of trip.times) {
        assert.ok(Number.isFinite(a) && Number.isFinite(d) && previous<=a && a<=d,id);
        previous=d;
      }
    }
  }
});

test('Le Pommier · raccords continus aux deux quais de la 5 et de la 8',()=>{
  for(const number of ['5','8']) {
    const route=routes.find(r=>r.number===number);
    const quays=new Set();
    for(const pattern of route.schedule.main) {
      const i=pattern.ids.findIndex(id=>route.stops[id].name===pommier);
      assert.ok(i>0 && i<pattern.links.length);
      const quay=route.stops[pattern.coords[i]];
      quays.add(quay.platform);
      for(const j of [i-1,i]) {
        const segment=route.segments[pattern.links[j]];
        assert.notEqual(segment.source,number);
        assert.deepEqual(segment.path.at(i===j?0:-1),quay.xy);
        assert.ok(segment.lengths.every((d,k,a)=>!k || d-a[k-1]<7));
      }
    }
    assert.deepEqual(quays,new Set(['F','G']));
  }
});

test('Un arrêt montre seulement les courses desservant ses quais et sépare les couleurs communes',()=>{
  const {links,stops}=stationLinks(routes,pommier);
  assert.ok(stops.has(pommier));
  assert.deepEqual(new Set(links.map(l=>l.color)),new Set(['5','8','22']));
  assert.ok(links.some(l=>l.color==='5' && l.offsets.some(o=>o && Math.hypot(...o)>0)));
  const route=routes.find(r=>r.number==='5');
  assert.equal(stationLinks([{...route,runs:route.runs.map(r=>({...r,cancelled:true}))}],pommier).links.length,0);
});

test('Le tracé commence au véhicule et suit sa course jusqu’à son propre terminus dans les deux sens',()=>{
  for(const route of routes) for(const direction of [0,1]) {
    const run=route.runs.find(r=>r.direction===direction && !r.shift && r.pattern.links.length>=5);
    const i=run.times.findIndex(([,dep],k)=>k>0 && run.times[k+1]?.[0]>dep);
    assert.ok(i>0);
    const start=run.times[i][1],end=run.times[i+1][0];
    let length=Infinity;
    for(const fraction of [.2,.8]) {
      const pos=route.schedule.locate(run,start+(end-start)*fraction);
      const links=remainingLinks({...pos,route});
      assert.equal(pos.arrive,end);
      assert.equal(links.length,run.pattern.links.length-i);
      assert.deepEqual(links[0].path[0],pos.xy);
      assert.equal(links[0].path.length,route.segments[run.pattern.links[i]].path.length-pos.pathIndex+1);
      assert.ok(links[0].path.length<=length);
      length=links[0].path.length;
      assert.deepEqual(links.at(-1).path.at(-1),route.stops[run.pattern.coords.at(-1)].xy);
    }
  }
});

test('Catalogue web · restitution exacte des horaires, tracés et arrêts des douze lignes',()=>{
  const lines=runInNewContext(readFileSync('dist/data/geneva.js','utf8')+';geneva.lines');
  const unpack=runInNewContext(readFileSync('catalog.js','utf8')+';unpackRoute');
  const source=JSON.parse(readFileSync('.cache/catalog.txt','utf8'));
  let total=0;
  for(const [i,entry] of lines.entries()) {
    assert.match(entry.url,new RegExp('^data/routes/'+entry.number+'-[a-f0-9]{16}\\.json$'));
    const json=readFileSync('dist/'+entry.url,'utf8');
    total+=Buffer.byteLength(json);
    const expected=source[i];
    for(const trip of Object.values(expected.trips)) delete trip.sjyid;
    const data=unpack(JSON.parse(json));
    assert.deepEqual(JSON.parse(JSON.stringify(data)),expected);
    assert.deepEqual(new Set(entry.stops),new Set(Object.values(expected.stops).map(s=>s.name)));
  }
  assert.ok(total<readFileSync('.cache/catalog.txt').length*.65);
});
