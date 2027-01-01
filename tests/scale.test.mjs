import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {registry,validateRoute} from '../scripts/network.mjs';
import {prepare} from '../cloud/learning.mjs';

const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
const serviceWindow=runInNewContext(readFileSync('catalog.js','utf8')+';serviceWindow');

test('Catalogue · numéros alphanumériques, doublons, horaires et tracés invalides',()=>{
  const lines=registry(['30+','A1','N'].map(number=>({number})));
  assert.equal(lines[0].file,'data/line30Plus.js');
  assert.throws(()=>registry([{number:'5'},{number:'5'}]),/répété/);
  const r=structuredClone(catalog[0]);
  const path=r.segments[r.patterns[0].links[0]].path;
  path[0][0]++;
  assert.throws(()=>validateRoute(r),/discontinu/);
  path[0][0]--;
  Object.values(r.trips)[0].times[1][0]=-1;
  assert.throws(()=>validateRoute(r),/horaires/);
});

test('Fenêtre mobile · départs imminents, fin de service et passage de minuit',()=>{
  const runs=prepare(catalog[0]).schedule.day('2027-01-12',null);
  const window=serviceWindow(runs);
  for(const minute of [0,1,402,490,700,1019,1439]) {
    const current=window.at(minute);
    assert.ok(current.length<runs.length/3);
    for(const run of runs) {
      const active=minute>=run.begin-6 && minute<=run.finish+12;
      if(active) assert.ok(current.includes(run));
      assert.equal(runs[window.index.get(run.key)],run);
    }
  }
});

test('Raccords des lignes 11 et 15 · trois tracés bornés et identifiés comme approximatifs',()=>{
  for(const [n,count] of [['11',1],['15',2]]) {
    const links=catalog.find(r=>r.number===n).segments.filter(s=>s.source==='raccord');
    assert.equal(links.length,count);
    for(const {path} of links) {
      assert.ok(path.length>10);
      for(const [i,[x,y]] of path.slice(1).entries()) assert.ok(Math.hypot(x-path[i][0],y-path[i][1])<=65);
    }
  }
});

test('Chargement progressif · quatre requêtes et une sélection qui remonte la file',async()=>{
  const lines=Array.from({length:8},(_,i)=>({number:String(i+1),version:'1',url:String(i+1)}));
  const started=[],resume=new Map();
  const create=runInNewContext(readFileSync('catalog.js','utf8')+';createCatalog',{
    geneva:{lines},AbortSignal,
    fetch:url=>new Promise(resolve=>{
      started.push(url);
      resume.set(url,()=>resolve({ok:true,json:()=>({number:url,version:'1',trips:{}})}));
    })
  });
  const {load,routes}=create(()=>{});
  const pending=load(lines);
  const pick=load([lines.at(-1)]);
  assert.deepEqual(started,['1','2','3','4']);
  resume.get('2')();
  await new Promise(setImmediate);
  assert.equal(started[4],'8');
  for(const id of ['8','1','3','4']) resume.get(id)();
  await pick;
  await new Promise(setImmediate);
  for(const id of ['5','6','7']) resume.get(id)();
  await pending;
  assert.equal(started.length,8);
  assert.equal(routes.map(r=>r.number).join(''),'12345678');
});
