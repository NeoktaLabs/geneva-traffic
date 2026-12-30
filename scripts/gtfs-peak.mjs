// Bulletin fictif de pointe pour tester le filtrage sur les horaires réels.
import {readFileSync,writeFileSync} from 'node:fs';
import {bulletin} from '../tests/fixtures/gtfs-feed.mjs';
import {dayStart} from '../cloud/gtfs-rt.mjs';

const index=JSON.parse(readFileSync('.cache/gtfs-index-2027-01-12.json'));
const time=dayStart('20270112')+17*3600;
const trips=[];
for(const [id,t] of Object.entries(index.trips)) for(const day of t.dates) {
  const at=time-dayStart(day);
  if(t.calls[0][3]<=at && at<t.calls.at(-1)[2])
    trips.push({id,day,route:t.route,stops:t.calls.map(([seq,key])=>[seq,key,42])});
}
console.log('Simulation, nombre de courses TPG',trips.length);
const stops=Array.from({length:15},(_,i)=>[i+1,'arret-autre-operateur-'+i,12]);
for(let i=0;i<10000;i++) trips.push({id:'other-'+i,route:'other',day:'20270112',stops});
const bytes=bulletin(time,index.version,trips);
writeFileSync('.cache/gtfs-peak.pb',bytes);
console.log('Bulletin simulé',bytes.length,'octets');
