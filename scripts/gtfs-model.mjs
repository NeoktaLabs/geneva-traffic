// Adaptateur de test. Ne publie rien dans le collecteur de production.
import {prepare} from '../cloud/learning.mjs';
import {pack} from '../cloud/live.mjs';
import {dayStart} from '../cloud/gtfs-rt.mjs';

import {asPrediction} from '../cloud/national.mjs';

export function createTrial(catalog,archive) {
  const lines=catalog.map(prepare);
  let previous=new Map();
  return (index,at,matches)=>{
    if(lines.some(l=>l.route.version!==index.version)) return {status:'édition différente de la carte'};
    const current=new Map(),visible=new Set();
    const minute=(at-dayStart(index.date.replaceAll('-','')))/60;
    const stats={scheduled:0,matched:0,invalid:0,positions:0,anchored:0};
    for(const line of lines) {
      for(const run of line.schedule.day(index.date,null)) {
        if(run.begin>minute || run.finish<=minute) continue;
        stats.scheduled++;
        const m=matches.get(run.id+'/'+run.serviceDate.replaceAll('-',''));
        if(!m || m.number!==line.route.number) continue;
        stats.matched++;
        const prediction=asPrediction(run,index.trips[run.id],m);
        if(!prediction) {stats.invalid++;continue}
        const packet=pack(line,run,prediction,previous.get(run.key),at*1000,minute-run.shift,null);
        current.set(run.key,packet);
        const adjusted=line.shared(run,packet,minute,at*1000);
        const position=line.schedule.locate(adjusted,minute,null,null,archive);
        if(!position) continue;
        if(!position.xy.every(Number.isFinite)) throw Error('Coordonnées incorrectes');
        stats.positions++;
        visible.add(m.number);
        if(packet.anchor>=0) stats.anchored++;
      }
    }
    previous=current;
    return {...stats,visibleLines:visible.size};
  };
}
