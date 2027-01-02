// Les heures projetées par packetTimes sur les arrêts omis sont utiles
// au tableau des départs, mais ne constituent pas des repères de position.
function reportedLeg(run,minute,now) {
  if(run.source!=='gtfs-rt' || run.cancelled || !Number.isFinite(run.received) ||
     now-run.received>=90000 || run.received>now+5000 || !Number.isFinite(run.checked) ||
     run.changes?.length!==run.times.length) return null;
  const m=Math.round((minute-run.shift)*60);
  for(let next=1;next<run.times.length;next++) {
    const i=next-1;
    const depart=Math.round(run.times[i][1]*60);
    if(!Number.isFinite(run.changes[i]?.[1])) continue;
    const arrival=Math.round(run.times[i][0]*60);
    const waiting=i>0 && Number.isFinite(run.changes[i][0]) && arrival<=m && m<depart;
    const end=Math.round(run.times[next][0]*60);
    if(!waiting && !(Number.isFinite(run.changes[next]?.[0]) && depart<=m && m<end)) continue;
    // Avant le premier départ, une prévision publiée à l'avance ne suffit pas.
    if(i===0 && depart>Math.round(run.checked*60)) return null;
    const progress=waiting?0:(m-depart)/(end-depart);
    return {run,next,waiting,progress};
  }
  return null;
}

function reportedPosition(route,run,minute,now) {
  const leg=reportedLeg(run,minute,now);
  if(!leg) return null;
  const segment=route.segments[run.pattern.links[leg.next-1]];
  return {...leg,...segmentPoint(segment,leg.progress*segment.lengths.at(-1))};
}

// Secondes depuis minuit du jour de service. Privilégier l'arrivée,
// sauf au départ initial. Ne jamais présenter une prévision comme un relevé.
function pastCall(run,i,minute) {
  const now=Math.round((minute-run.shift)*60);
  for(const j of i===0?[1]:[0,1]) {
    const seconds=run.confirmed?.[2*i+j];
    if(Number.isInteger(seconds) && seconds<=now) return {seconds,confirmed:true};
  }
  for(const j of i===0?[1]:[0,1]) {
    const seconds=Math.round(run.times[i][j]*60);
    if(Number.isFinite(run.changes[i]?.[j]) && seconds<=now) return {seconds,confirmed:false};
  }
  return null;
}

// La fiche et le bilan du Worker utilisent les mêmes prévisions. Combiner
// les indices de ralentissement sans additionner plusieurs fois le même retard.
function estimateCalls({route,run,next,progress,waiting},minute,roads,model,archive,onlyNext=false) {
  const stats=archive?.version===route.version?archive?.stats?.[route.number]:null;
  // Le catalogue compact du Worker donne accès aux horaires dépliés
  // via le service, celui du navigateur les fournit directement.
  const planned=run.plannedTimes??route.trips[run.id].times;
  const typical=i=>{
    const key=run.direction+'-'+run.pattern.links[i];
    const slot=travelSlot(run.serviceDate,run.times[i][1]);
    const base=stats?.[slot]?.[key]||stats?.all?.[key];
    const learned=model?.slot===slot?segmentHistory(route,run,i,roads,model.stats[route.number]):null;
    const normal=base?.[0]??(learned?learned.minutes*60:(planned[i+1][0]-planned[i][1])*60);
    return {normal:Math.max(10,normal),dwell:base?.[2],learned,key,slot};
  };
  let pace=0,weight=0;
  for(let i=Math.max(0,next-4);i<next-1;i++) {
    if(run.changes[i][1]==null || run.changes[i+1][0]==null) continue;
    const duration=(run.times[i+1][0]-run.times[i][1])*60;
    if(duration>=10 && duration<=600) {
      const importance=1/(next-1-i);
      pace+=importance*duration/typical(i).normal;
      weight+=importance;
    }
  }
  const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));
  const ratio=weight?clamp(pace/weight,.65,1.6):1;
  const result=[];
  let at=(minute-run.shift)*60;
  for(let i=next-1;i<run.pattern.links.length;i++) {
    const segment=route.segments[run.pattern.links[i]];
    const {normal,dwell,learned,key,slot}=typical(i);
    const first=i===next-1;
    if(first && waiting) at=Math.max(at,run.times[i][1]*60);
    if(!first) {
      const pause=run.changes[i].every(Number.isFinite)?(run.times[i][1]-run.times[i][0])*60:
        dwell??(planned[i][1]-planned[i][0])*60;
      at+=Math.max(0,pause);
    }
    const traffic=segment.source===route.number?roads:null;
    const factor=traffic?.factor(segment)??1;
    const flow=factor===1?traffic?.fluid?.(segment)??1:factor;
    const recent=run.recent?.[i]??run.cross?.[i];
    const trend=recent>=10 && recent<=600?recent/normal:1;
    const errors=archive?.version===route.version && archive?.errors?.[route.number];
    const settings=errors?.[slot]?.[key]??errors?.all?.[key];
    const mix=(settings?.[3]??40)/100,roadWeight=(settings?.[4]??45)/100;
    // L'allure de ce véhicule renseigne surtout sur les prochains tronçons.
    const influence=(weight ? .4 : 0)/(1+.35*(i-next+1));
    const duration=normal*(1+influence*(ratio-1)+.3*(clamp(trend,.5,2)-1));
    const remaining=first?1-progress:1;
    const neutral=at+duration*remaining;
    const impact=(Math.max(normal*clamp(flow,.5,3),learned?.slow?learned.minutes*60:0)-normal)*remaining;
    const predicted=neutral+roadWeight*impact;
    const direct=run.times[i+1][0]*60;
    const blended=run.changes[i+1][0]==null?predicted:direct+clamp(mix*(predicted-direct),-60,60);
    const bias=first?settings?.[0]??0:0;
    const earliest=Math.round(at)+1;
    const base=Math.max(earliest,Math.round(blended));
    at=Math.max(earliest,base+clamp(bias,-20,20));
    if(onlyNext) return {eta:at,correction:at-base,slot,neutral:Math.round(neutral),impact:Math.round(impact)};
    result[i+1]=at;
  }
  return result;
}
