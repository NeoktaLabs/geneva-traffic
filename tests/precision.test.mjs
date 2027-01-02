import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare} from '../cloud/learning.mjs';
import {connectCorridors,corridorTime} from '../cloud/live.mjs';
import {projections,checkReports,dashboard} from '../cloud/calibration.mjs';
import {predictionSince,stableAnchor,originHistory,roadMotion} from '../.cache/shared.mjs';
import {calibration,dailyReport} from '../scripts/calibration.mjs';
import {localWorker} from '../scripts/local-worker.mjs';
import {exchange} from '../scripts/exchange.mjs';
const read=f=>JSON.parse(readFileSync('.cache/'+f+'.txt'));
const archive=read('durations'),lines=read('catalog').map(prepare);
const numbers=lines.map(l=>l.route.number);
const line=lines.find(l=>l.route.number==='25');
const date='2026-12-24';
const run=line.schedule.day(date,null).find(r=>r.id.includes('.575.') && !r.shift);
const link=run.direction+'-'+run.pattern.links[0];

test('Départs · jour de la semaine, terminus, créneau et précision observée',()=>{
  const learner=calibration();
  const key=run.direction+'-'+run.pattern.ids[0].split(':')[3];
  for(const d of ['2026-12-17','2026-12-24','2026-12-23','2026-12-30']) {
    const delay=d.endsWith('17')||d.endsWith('24')?110:60;
    learner.day([],[],Array.from({length:6},(_,i)=>({date:d,slot:2,number:'25',link:key,
      planned:43200+i*120,start:43200+i*120+delay})));
  }
  const model={...archive,...learner.result()};
  assert.deepEqual(originHistory(line.route,run,model),[110,12,0,0]);
  assert.deepEqual(originHistory(line.route,{...run,serviceDate:'2026-12-23'},model),[60,12,0,100]);
  const packet={since:10,at:30010,anchor:0,boardChecked:true,checked:721,changes:run.times.map(()=>1)};
  const current=line.shared(run,packet,721,packet.at);
  const at=(s,c=current)=>roadMotion(line.route,c,721+s/60,null,null,model);
  assert.equal(at(10).d,0);
  assert.equal(at(21).profile.shift,20);
  assert.ok(at(21).d>0);
  const coarse=at(10,{...current,serviceDate:'2026-12-23'});
  assert.ok(coarse.profile.rounded);
  assert.equal(coarse.profile.shift,0);
  const other=at(21,{...current,cross:{0:180}});
  assert.ok(other.profile.duration>at(21).profile.duration);
  assert.equal(at(21,{...current,recent:{0:60},cross:{0:180}}).profile.cross,undefined);
});

test('Fraîcheur · une prévision gelée ne crée pas de nouveau repère probable, révision et retrait',()=>{
  assert.equal(predictionSince([1,2],[1,2],140000,1000),1000);
  assert.equal(predictionSince([1,3],[1,2],140000,1000),140000);
  const args=[[[1,1],[2,2]],[[10,10],[11,11]],12];
  assert.equal(stableAnchor(1,0,1000,141000,...args),0);
  assert.equal(stableAnchor(1,0,125000,141000,...args),1);
  assert.equal(stableAnchor(-1,0,1000,141000,...args),-1);
});

test('Tronçons partagés · douze lignes, même mode, mêmes quais, même sens et géométrie compatible',()=>{
  connectCorridors(lines);
  for(const l of lines) {
    assert.ok(l.corridors.size,l.route.number);
    for(const g of l.corridors.values()) for(const id of g.lines)
      assert.equal(lines.find(l=>l.route.number===id).route.mode,l.route.mode);
  }
  const make=(number,mode='Bus',coords=['A','B'],y=0,reserved=0)=>({route:{number,mode,
    patterns:[{coords,links:[0]}],segments:[{source:number,reserved,
      path:[[0,y],[80,y]],lengths:[0,80]}]}});
  const set=[make('1'),make('2'),make('3','Tram'),make('4','Bus',['B','A']),make('5','Bus',undefined,20),make('6','Bus',undefined,0,1)];
  connectCorridors(set);
  assert.deepEqual(set.map(l=>l.corridors.size),[1,1,0,0,0,0]);
  const g=set[0].corridors.get(0);
  for(let i=1;i<=3;i++) corridorTime(g,'1',i,1000,800,{trip:i,at:500,duration:60+i});
  assert.equal(corridorTime(g,'2',9,1000,800),62);
  assert.equal(corridorTime(g,'2',9,1000,200),undefined);
  assert.equal(corridorTime(g,'2',1,1000,800),undefined);
  assert.equal(corridorTime(g,'2',9,1200,800),62);
  corridorTime(g,'1',1,1200,800,null);
  assert.equal(corridorTime(g,'2',9,1200,800),undefined);
  assert.equal(corridorTime(g,'2',9,1300000,800),undefined);
});

function example() {
  const rows=[],forecasts=[];
  for(let i=0;i<4;i++) {
    const start=36000+i*600;
    const record=['25',link,start,start-5,start+60,0,2];
    rows.push({number:'25',link,planned:start,start,end:start+[70,40,310,75][i]});
    forecasts.push(record,record);
  }
  const departures=[0,1,2].map(i=>({number:'25',link:'0-92843',planned:i*60,start:40000+i*60,end:40050+i*60}));
  forecasts.push(['@',40010,'25/0-92843/0'],['@',40040],['@',40065],['@',40095],['@',40130]);
  return dailyReport(date,numbers,rows,forecasts,departures);
}
test('Précision · dédoublonnage, gros écarts, couverture partielle et opportunités sans véhicule',()=>{
  const report=example();
  assert.deepEqual(report.lines['25'],{count:4,median:17.5,early:4,under:3,large:1,tracked:2,missing:1,worst:[[link,4,17.5]]});
  assert.ok(checkReports([report],archive,lines));
  assert.equal(Object.keys(report.lines).length,12);
  report.lines['25'].missing=3;
  assert.equal(checkReports([report],archive,lines),false);
  const now=Date.parse(date+'T11:01:25Z');
  const packet={at:now,source:'gtfs-rt',originReported:true,anchor:0,changes:run.times.map(()=>1),boardChecked:true,checked:721+25/60};
  const sample=trips=>projections([{...line,day:[run]}],{trips},archive,now,true).get(date).at(-1);
  assert.deepEqual(sample({}),['@',43285]);
  assert.deepEqual(sample({[run.key]:packet}),['@',43285,'25/'+run.direction+'-92843/43200']);
});

test('Bilan privé · trente jours, lacunes et noms des arrêts résolus par le catalogue',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE accuracy(day TEXT,version TEXT,data TEXT)');
  for(const d of [date,'2026-11-30','2026-11-29']) db.prepare('INSERT INTO accuracy VALUES(?,?,?)').run(d,archive.version,JSON.stringify({...example(),date:d}));
  const result=dashboard({exec:(q,...args)=>db.prepare(q).all(...args)},lines,archive.version,'2026-12-30');
  assert.deepEqual(result.days.map(d=>d.date),['2026-11-30',date]);
  assert.match(result.days[1].lines[25].worst[0][0],/Jardin Botanique → Perle du Lac/);
});

test('Worker · publication et accès au bilan isolés, lecture seule sur Pages',async t=>{
  const secret='ecriture-'.repeat(5),key='lecture-'.repeat(5);
  for(const pages of [false,true]) {
    const mf=localWorker(()=>{throw Error('Réseau inattendu')},undefined,pages,{CALIBRATION_TOKEN:secret,PRECISION_TOKEN:key});
    t.after(()=>mf.dispose());
    const origin='https://local.test';
    const req=(url,init)=>mf.dispatchFetch(url,init);
    const get=token=>req(origin+'/api/precision',{headers:{Authorization:'Bearer '+token}});
    assert.equal((await get(secret)).status,403);
    if(!pages) {
      const remote=exchange({TRANSIT_WORKER_URL:origin,CALIBRATION_TOKEN:secret},req);
      await assert.rejects(remote.publish(archive,[{date,lines:{}}]),/422/);
      await remote.publish(archive,[example()]);
      assert.equal((await req(origin+'/api/precision',{method:'PUT',headers:{Authorization:'Bearer '+key}})).status,405);
      assert.equal((await req(origin+'/api/calibration',{headers:{Authorization:'Bearer '+key}})).status,403);
    }
    const res=await get(key);
    assert.equal(res.status,200);
    assert.match(res.headers.get('cache-control'),/no-store/);
    const body=await res.json();
    assert.equal(body.numbers.length,12);
    if(!pages && Date.parse(body.today)-Date.parse(date)<=30*86400000)
      assert.equal(body.days[0].lines[25].count,4);
    else assert.deepEqual(body.days,[]);
  }
});
