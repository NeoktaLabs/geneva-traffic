function segmentPoint({path,lengths},d) {
  const i = lengths.findIndex((len,j)=>j>0 && len>=d);
  const fraction = (d-lengths[i-1])/(lengths[i]-lengths[i-1]);
  const xy = path[i].map((x,j)=>path[i-1][j]+(x-path[i-1][j])*fraction);
  // Tangente lissée sur quelques dizaines de mètres, dans l’ordre des arrêts.
  let from=i-1, to=i;
  while (from>0 && lengths[from]>d-24) from--;
  while (to<path.length-1 && lengths[to]<d+24) to++;
  const bearing=Math.atan2(path[to][1]-path[from][1],path[to][0]-path[from][0]);
  return {xy,pathIndex:i,bearing};
}

// Heures en minutes depuis minuit à Genève, y compris les heures GTFS au-delà de 24 h.
function createClock({start,end}) {
  const local = new Intl.DateTimeFormat('fr-CH',{
    timeZone:'Europe/Zurich', hourCycle:'h23', year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit'
  });
  function now(instant=new Date()) {
    const parts=Object.fromEntries(local.formatToParts(instant).map(p=>[p.type,p.value]));
    return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':'+parts.second;
  }
  const serviceMinute=(instant,day)=>(Date.parse(now(new Date(instant))+'Z')-Date.parse(day))/60000;
  function sameDeparture(step,row) {
    const key=row.key || (row.trip && row.trip.id+'/'+row.trip.date);
    if(!step?.key || step.key!==key) return false;
    if(step.index!=null && row.index!=null) return step.index===row.index;
    if(Number.isFinite(step.planned) && Number.isFinite(row.planned)) return step.planned===row.planned;
    if(Number.isFinite(step.plannedMinute) && Number.isFinite(row.planned))
      return step.plannedMinute===serviceMinute(row.planned,key.slice(-10));
    return true;
  }
  const time = value => {
    const m = (Math.floor(value+1e-8)%1440+1440)%1440;
    return [Math.floor(m/60),m%60].map(n=>String(n).padStart(2,'0')).join(':');
  };
  function stamp(value) {
    const total=Math.round(value*60);
    const seconds=(total%60+60)%60;
    return time(total/60)+(seconds?':'+String(seconds).padStart(2,'0'):'');
  }
  const short = name => name==='Genève-Aéroport, Terminal' ? 'Aéroport' :
    name==='Genève-Sécheron, gare'?'Sécheron, gare':
    name==='Genève-Eaux-Vives, gare'?'Eaux-Vives, gare':
    name==='Lancy-Bachet, gare'?'Lancy-Bachet, gare':
    name.replace(/^.*?, /,'').replace('gare Cornavin','Cornavin');
  return {start,end,now,serviceMinute,sameDeparture,time,stamp,short};
}

// Distance parcourue pendant une accélération, un palier puis un freinage.
// La durée publiée et les extrémités du tronçon ne changent pas.
function easedProgress(p,seconds,length,start=true,stop=true) {
  if(p<=0 || p>=1 || seconds<=0) return p;
  const ramp=Math.min(.2,Math.min(9,Math.max(2,length/seconds/1.25))/seconds);
  const a=start?ramp:0,b=stop?ramp:0;
  const area=1-(a+b)/2;
  return (p<a?p*p/(2*a):p>1-b?area-(1-p)**2/(2*b):p-a/2)/area;
}

// Lisser la tangente sur 15 m de chaque côté pour ignorer les arrondis
// métriques du SITG. Une courbe demande plus de temps à distance égale.
const curveProfiles=new WeakMap();
function curveDistance(segment,d) {
  const {lengths,path}=segment,total=lengths.at(-1);
  if(d<=0 || d>=total || path.length<3 || !segment.source) return d;
  if(!curveProfiles.has(segment)) {
    const cost=[0];
    let last=0;
    for(let i=1;i<path.length;i++) {
      let a=i,b=i;
      while(a>0 && lengths[i]-lengths[a]<15) a--;
      while(b+1<path.length && lengths[b]-lengths[i]<15) b++;
      const dx=path[i][0]-path[a][0],dy=path[i][1]-path[a][1];
      const u=path[b][0]-path[i][0],v=path[b][1]-path[i][1];
      const norm=Math.hypot(dx,dy)*Math.hypot(u,v);
      const turn=norm?Math.min(.75,Math.max(0,.94-(dx*u+dy*v)/norm)):0;
      cost.push(cost.at(-1)+(lengths[i]-lengths[i-1])*(1+(last+turn)/2));
      last=turn;
    }
    curveProfiles.set(segment,cost.at(-1)>total*1.001?cost:null);
  }
  const cost=curveProfiles.get(segment);
  if(!cost) return d;
  const t=d/total*cost.at(-1);
  let lo=0,hi=cost.length-1;
  while(hi-lo>1) {
    const mid=(lo+hi)>>1;
    if(cost[mid]<t) lo=mid; else hi=mid;
  }
  return lengths[lo]+(lengths[hi]-lengths[lo])*(t-cost[lo])/(cost[hi]-cost[lo]);
}

// Seul le Worker utilise des coordonnées aplaties. Développer un nombre
// borné de tracés, à la demande, pour le trafic et la calibration.
const paths=new Map(),expandedTimes=new Map();
function segmentPath() {
  if(!paths.has(this)) {
    const path=[],xy=this.points;
    for(let i=0;i<xy.length;i+=2) path.push([xy[i],xy[i+1]]);
    if(paths.size>=256) paths.delete(paths.keys().next().value);
    paths.set(this,path);
  }
  return paths.get(this);
}

function createSchedule(route) {
  const {start,trips,calendars,patterns,segments,stops}=route;
  const entries = Object.entries(trips);
  const main = [0,1].map(dir => {
    const counts = patterns.map(()=>0);
    for (const [,t] of entries) if (t.direction===dir) counts[t.pattern]++;
    return patterns[counts.indexOf(Math.max(...counts))];
  });
  function day(date,dir) {
    const index = (Date.parse(date)-Date.parse(start))/86400000;
    const runs = [];
    if (!Number.isInteger(index)) return runs;
    const serviceDays = [-1,0,1].map(offset=>
      new Date(Date.parse(date)+offset*86400000).toISOString().slice(0,10));
    for (const [id,t] of entries) {
      if (dir!==null && t.direction!==dir) continue;
      for (const offset of [-1,0,1]) {
        if (calendars[t.service][index+offset]!=='1') continue;
        const shift = offset*1440;
        // Le Worker partage les profils entre courses. Ne développer que les
        // horaires effectivement consultés durant la journée de service.
        const profile=route.profiles?.[t.times[1]];
        const start=profile?t.times[0]:0;
        const begin=shift+start+(profile?profile[1]:t.times[0][1]);
        const finish=shift+start+(profile?profile.at(-3):t.times.at(-1)[0]);
        if (finish<0 || begin>=2880) continue;
        const serviceDate=serviceDays[offset+1];
        const run={...t,id,serviceDate,key:id+'/'+serviceDate,pattern:patterns[t.pattern],shift,begin,finish};
        if(profile) Object.defineProperty(run,'times',{enumerable:true,configurable:true,get(){
          if(expandedTimes.has(this)) return expandedTimes.get(this);
          const value=[];
          for(let j=0;j<profile.length;j+=3) value.push([start+profile[j],start+profile[j+1],profile[j+2]]);
          if(expandedTimes.size>=2048) expandedTimes.delete(expandedTimes.keys().next().value);
          expandedTimes.set(this,value);
          return value;
        }});
        runs.push(run);
      }
    }
    return runs.sort((a,b)=>a.begin-b.begin);
  }
  const lanes=typeof genevaLanes!=='undefined' && genevaLanes.version===route.version ?
    genevaLanes.lines[route.number] : null;
  for (const [id,segment] of segments.entries()) {
    let total = 0;
    if(segment.points) {
      const xy=segment.points;
      segment.lengths=new Float64Array(xy.length/2);
      for(let i=2;i<xy.length;i+=2) {
        total+=Math.hypot(xy[i]-xy[i-2],xy[i+1]-xy[i-1]);
        segment.lengths[i/2]=total;
      }
      Object.defineProperty(segment,'path',{get:segmentPath});
    } else segment.lengths = segment.path.map(([x,y],i,path)=>{
      if (i) total += Math.hypot(x-path[i-1][0], y-path[i-1][1]);
      return total;
    });
    segment.tram=route.mode==='Tram';
    const info=lanes?.[id];
    if(info && info[0]===segment.lengths.length) {
      const exposure=new Uint8Array(info[0]).fill(100);
      let reserved=0;
      for(const [a,b,percent] of info[1]) {
        exposure.fill(percent,a,b+1);
        reserved+=segment.lengths[b]-segment.lengths[a-1];
      }
      segment.flow=info[2];
      segment.exposure=exposure;
      segment.reserved=reserved/total;
    }
  }
  function locate(run,minute,traffic=null,model=null,archive=null,previous=null) {
    const margin=run.changes && archive ? 4 : 0;
    if (run.cancelled || run.departureUncertain || minute<run.begin || minute>=run.finish+margin) return null;
    const m = minute-run.shift;
    const origin=archive && originTimeline(route,run,m,archive);
    if(origin && (origin.hold || m<origin.times[0][1])) return null;
    const live=!origin && archive && roadMotion(route,run,m,traffic,model,archive,previous);
    if(live?.ended) return null;
    // Entre deux repères exploitables, utiliser les heures ajustées du
    // dernier relevé. Le contrôle du départ et de la fraîcheur reste en amont.
    const motion=origin || (!live && archive && motionProfile(route,run,traffic,model,archive));
    const timeline=motion?.times||run.times;
    const next = live?.next??timeline.findIndex(([arrival])=>arrival>m);
    if(next<=0) return null;
    const depart=live?.depart??timeline[next-1][1],arrive=live?.arrive??timeline[next][0];
    const profile=live?.profile??motion?.profiles?.[next-1];
    const segment=segments[run.pattern.links[next-1]];
    const {lengths}=segment;
    const progress=Math.max(0,(m-depart)/(arrive-depart));
    const linear=progress*lengths.at(-1);
    const typical=model && travelSlot(run.serviceDate,depart)===model.slot ?
      segmentHistory(route,run,next-1,traffic,model.stats[route.number]) : null;
    let d=live?.d??linear;
    if(!live && traffic && segment.source===route.number && run.changes?.[next][0]!=null &&
       run.changes[next-1][1]!=null) {
      const raw=trips[run.id].times;
      const profileTimes=route.profiles?.[raw[1]];
      const normal=profileTimes?profileTimes[next*3]-profileTimes[next*3-2]:raw[next][0]-raw[next-1][1];
      // Un trajet habituellement plus long réduit la part attribuée au trafic du jour.
      const baseline=profile ? profile.normal/60 : typical ? Math.max(normal,typical.minutes) : normal;
      d=traffic.distance(segment,progress,baseline,arrive-depart);
    }
    const durationChange=arrive-depart-(run.times[next][0]-run.times[next-1][1]);
    const trafficAdjusted=live?profile.traffic:(!!profile?.traffic && Math.abs(durationChange)>1/60) || Math.abs(d-linear)>1;
    if(!live && d>0 && d<lengths.at(-1)) {
      const length=lengths.at(-1);
      const f=easedProgress(d/length,(arrive-depart)*60,length,
        next===1 || timeline[next-1][0]<depart,next===timeline.length-1 || timeline[next][1]>arrive);
      d=curveDistance(segment,length*f);
    }
    return {run,next,...segmentPoint(segment,d),arrive,prior:origin?.prior,typical,profile,live,waiting:m<depart,trafficAdjusted};
  }
  // Un même parcours peut desservir deux fois la même station, parfois
  // sur deux quais différents. Réutiliser les indices entre les courses.
  const visits=new WeakMap();
  function departures(runs,name,minute) {
    const result = [];
    for (const run of runs) {
      if(run.cancelled || run.finish<minute) continue;
      let byName=visits.get(run.pattern);
      if(!byName) {
        byName=new Map();
        for(const [i,id] of run.pattern.ids.entries()) {
          const label=stops[id].name;
          if(!byName.has(label)) byName.set(label,[]);
          byName.get(label).push(i);
        }
        visits.set(run.pattern,byName);
      }
      for(const i of byName.get(name)||[]) {
        if(i===run.times.length-1 || !run.times[i][2]) continue;
        const at=run.times[i][1]+run.shift;
        if(at>=minute && at<2880) result.push({at,run,index:i,stop:stops[run.pattern.ids[i]]});
      }
    }
    return result.sort((a,b)=>a.at-b.at);
  }
  return {...createClock(route),main,day,locate,departures};
}
