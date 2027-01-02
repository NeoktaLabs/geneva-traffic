import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=['data/geneva','data/line1','data/line5','data/line8','data/line11','data/line25','schedule','journeys','realtime']
  .map(path=>readFileSync(path+'.js','utf8')).join('\n');
const {geneva,routes,createSchedule,createJourneys,gpsPoint,createDisruptions,mergeNationalBoard}=runInNewContext(source+
  '\n;({geneva,routes:[line1,line5,line8,line11,line25],createSchedule,createJourneys,gpsPoint,createDisruptions,mergeNationalBoard})',
  {URLSearchParams,AbortSignal});
const clock=createSchedule(routes[0]);
for(const route of routes) {
  test('Ligne '+route.number+' · tracés et interpolation dans les deux sens',()=>{
    const schedule=createSchedule(route);
    const all=schedule.day('2026-12-24',null);
    for(const direction of [0,1]) {
      assert.ok(all.some(run=>run.direction===direction && schedule.locate(run,638)));
    }
    for(const pattern of route.patterns) {
      assert.equal(pattern.links.length,pattern.ids.length-1);
      pattern.links.forEach((id,i)=>{
        const {path,lengths}=route.segments[id];
        assert.deepEqual(path[0],route.stops[pattern.coords[i]].xy);
        assert.deepEqual(path.at(-1),route.stops[pattern.coords[i+1]].xy);
        assert.ok(lengths.at(-1)>0);
      });
    }
    for(const trip of Object.values(route.trips)) {
      const run={...trip,pattern:route.patterns[trip.pattern],shift:0,
        begin:trip.times[0][1],finish:trip.times.at(-1)[0]};
      for(let m=run.begin;m<run.finish;m+=.5) {
        const pos=schedule.locate(run,m);
        assert.ok(pos.xy.every(Number.isFinite) && Number.isFinite(pos.bearing));
      }
    }
  });
}

test('Ligne 8 · deux départs à Rasses après minuit, avec leurs quais et tracés respectifs',()=>{
  const route=routes.find(r=>r.number==='8'),schedule=createSchedule(route);
  const run=schedule.day('2026-12-20',null).find(r=>r.key==='.ojp-92-8-I.1.TA.17.j27/2026-12-19');
  const from={name:'Veyrier, Rasses'},to={name:'Veyrier, village'};
  const visits=schedule.departures([run],from.name,208);
  assert.equal(visits.map(d=>d.at+' '+d.stop.platform).join(),'208 I,210 J');
  const journeys=createJourneys([],clock,()=>assert.fail());
  const [journey]=journeys.direct([{...route,schedule,runs:[run]}],from,to,209);
  const step=journey.steps[0];
  assert.equal(step.platform,'J');
  assert.equal(step.start,'03:30');
  assert.equal(step.segments.length,3);
  const trip={id:run.id,date:run.serviceDate};
  const planned=Date.parse('2026-12-20T03:30:00+01:00');
  assert.ok(clock.sameDeparture(step,{trip,planned}));
  assert.ok(!clock.sameDeparture(step,{trip,planned:planned-120000}));
  assert.equal(schedule.departures([{...run,cancelled:true}],from.name,208).length,0);
});

test('Rasses après minuit · distinguer un arrêt sauté et une prévision au second passage',()=>{
  const route=routes.find(r=>r.number==='8'),schedule=createSchedule(route);
  const run=schedule.day('2026-12-20',null).find(r=>r.key==='.ojp-92-8-I.1.TA.17.j27/2026-12-19');
  const from={name:'Veyrier, Rasses'},to={name:'Veyrier, village'};
  const now=Date.parse('2026-12-20T03:27:00+01:00');
  const incidents=createDisruptions();
  const journeys=createJourneys([],clock,()=>assert.fail(),incidents);
  const direct=()=>journeys.direct([{...route,schedule,runs:[run]}],from,to,207);
  const live={trips:new Map(),alerts:[{key:run.key,type:'skipped',index:22,stop:from.name,until:now+90000}]};
  incidents.read(live,now);
  assert.equal(direct().map(t=>t.start).join(),'03:30');
  incidents.read(live,now+90000);
  assert.equal(direct().map(t=>t.start).join(),'03:28,03:30');

  const local=schedule.departures([run],from.name,207).map(({index,at})=>({
    key:run.key,index,at:now+(at-207)*60000
  }));
  const changes=run.times.map((_,i)=>i===24?1:null);
  live.trips.set(run.key,{at:now,source:'gtfs-rt',checked:1647,changes});
  const times=()=>mergeNationalBoard([route],live,from.name,now,local).rows.map(d=>(d.at-now)/60000).join();
  assert.equal(times(),'1,4');
  live.board={at:now,rows:local.map(d=>({operator:'TPG',trip:{id:run.id,date:run.serviceDate},planned:d.at,at:d.at}))};
  assert.equal(times(),'1,4');
});

test('Départs · une panne passagère ne bloque pas une nouvelle consultation',async()=>{
  let calls=0;
  const station=geneva.stations[0];
  const journeys=createJourneys([],clock,async()=>++calls===1?{ok:false,status:503}:
    {ok:true,json:async()=>({station,stationboard:[]})});
  await assert.rejects(journeys.board(station),/503/);
  assert.equal((await journeys.board(station)).length,0);
  assert.equal(calls,2);
});

test('Tous les arrêts sont couverts par le plan et accessibles par leur nom',()=>{
  const {stations,region,grid}=geneva;
  const journeys=createJourneys(stations,clock,()=>assert.fail('Requête inattendue'));
  assert.equal(new Set(stations.map(s=>s.name)).size,870);
  for(const stop of stations) {
    const [x,y]=stop.xy;
    assert.ok(region.some(t=>x>=t.x && x<t.x+t.size && y>=t.y && y<t.y+t.size),stop.name);
    assert.equal(journeys.search(stop.name)[0].stop.id,stop.id);
  }
  assert.equal(journeys.search('hopital trois chene')[0].stop.name,'Thônex, Hôpital Trois-Chêne');
  const point=gpsPoint(grid,6.11808,46.2164);
  const near=journeys.search('',point)[0];
  assert.equal(near.stop.name,'Vernier, Bouchet');
  assert.ok(near.distance<10);
  assert.equal(gpsPoint(grid,2.35,48.86),null);
});

test('Départs en ligne triés par heure prévue, annulation et cache',async()=>{
  const stop=geneva.stations.find(s=>s.name==='Vernier, Bouchet');
  const planned='2026-12-24T10:00:00+0100';
  let calls=0;
  const journeys=createJourneys(geneva.stations,clock,async url=>{
    calls++;
    assert.equal(new URL(url).searchParams.get('id'),stop.id);
    return {ok:true,json:async()=>({station:stop,stationboard:[
      {number:'22',to:'A',stop:{departure:planned,delay:6}},
      {number:'14',to:'B',stop:{departure:planned,delay:4,
        prognosis:{departure:'2026-12-24T10:02:00+0100',platform:'C'}}},
      {number:'18',to:'C',cancelled:true,stop:{departure:planned}}
    ]})};
  });
  const rows=await journeys.board(stop);
  assert.equal(rows.length,2);
  assert.equal(rows[0].number,'14');
  assert.equal(rows[0].delay,2);
  assert.equal(rows[0].platform,'C');
  assert.equal(journeys.hhmm(rows[1].at),'10:06');
  await journeys.board(stop);
  assert.equal(calls,1);
});

test('Repères · chaque quai publié des lignes 5 et 8 est au bon emplacement',()=>{
  const {stations}=geneva;
  assert.equal(stations.filter(s=>s.quays.length).length,869);
  assert.equal(stations.flatMap(s=>s.quays).length,1932);
  for(const stop of stations) assert.equal(new Set(stop.quays.map(q=>q.code)).size,stop.quays.length);
  for(const route of routes.filter(r=>['5','8'].includes(r.number))) {
    for(const stop of Object.values(route.stops)) {
      if(!stop.platform) continue;
      const station=stations.find(s=>s.name===stop.name);
      const quay=station.quays.find(q=>q.code===stop.platform);
      assert.deepEqual(quay.xy,stop.xy);
    }
  }
});
