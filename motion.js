
// Regrouper les quais d'un même terminus, jamais les directions opposées.
function originHistory(route,run,archive) {
  if(archive?.version!==route.version || run.cancelled) return null;
  const line=archive.origins?.[route.number];
  if(!line) return null;
  const key=run.direction+'-'+run.pattern.ids[0].split(':')[3];
  const raw=route.trips[run.id]?.times;
  const planned=route.profiles && raw?raw[0]+route.profiles[raw[1]][1]:raw?.[0][1]??run.times[0][1];
  const slot=travelSlot(run.serviceDate,planned);
  const day=new Date(Date.parse(run.serviceDate)+planned*60000).getUTCDay();
  return line['d'+day+'-'+slot%4]?.[key]||line[slot]?.[key]||line.all?.[key]||null;
}

// Sans repère corrigé, résorber progressivement le décalage initial.
// Une projection ne débloque jamais une course encore incertaine.
function originTimeline(route,run,m,archive) {
  const start=run.times[0][1],window=Math.min(10,run.times.at(-1)[0]-start);
  if(m>=start+window || run.anchor>=0 || run.lastPassed>=0) return null;
  const delay=run.changes?.[0]?.[1];
  if(run.changes?.some((pair,i)=>i>0 && pair.some((v,j)=>v && run.times[i][j]<=m))) return null;
  if(delay && (run.source==='gtfs-rt' || delay<0 || !Number.isInteger(start) || m>=start+.5)) return null;
  const prior=originHistory(route,run,archive);
  // Une seule prévision tardive, arrondie à la minute, peut encore être
  // révisée. Attendre au plus un cycle, sans cumuler les deux retards.
  if(delay) return prior?.[0]>60*(m-start+delay)?{hold:true}:null;
  if(!prior?.[0] || prior[0]>=window*30) return null;
  const shift=t=>t+prior[0]/60*Math.max(0,1-(t-start)/window);
  return {prior,times:run.times.map(([a,d])=>[shift(a),shift(d)])};
}

// Indicateur qualitatif, sans prétendre mesurer une probabilité GPS.
function positionQuality(bus,minute,now) {
  const {run,next,live,profile,prior}=bus;
  const age=(now-run.received)/1000;
  const anchored=live && live.anchor===next-1;
  const elapsed=anchored?(minute-run.shift-run.times[live.anchor][1])*60:Infinity;
  const spread=profile?.feedback?.[2]??profile?.base?.[3]??45;
  const unchanged=(now-(run.since??run.received))/1000;
  const weak=unchanged>=120 || profile?.conflict || !run.changes || !Number.isFinite(age) || age<0 || age>=65 ||
    !anchored || elapsed>240 || prior || spread>75;
  const strong=!weak && unchanged<65 && !profile?.rounded && anchored && elapsed<=100 && age<45 && spread<=35 &&
    profile?.base?.[1]>=12 && !bus.waiting;
  const level=weak?'faible':strong?'bonne':'moyenne';
  const radius=Math.max(weak?60:strong?15:30,spread,prior?.[2]||0);
  const eta=(bus.arrive+run.shift)*60;
  const from=Math.max(Math.floor(minute),Math.floor((eta-radius)/60));
  const to=Math.ceil((eta+radius)/60);
  return {level,from,to};
}

// Simulation locale, distincte des heures affichées aux arrêts. Une prévision
// ultérieure ne donne ni la vitesse ni l'heure d'arrivée de ce trajet.
function roadMotion(route,run,m,traffic,model,archive,previous) {
  if(!run.changes || run.cancelled || run.departureUncertain) return null;
  const now=m*60;
  const anchor=run.anchor??run.lastPassed;
  if(!(anchor>=0 && anchor<run.pattern.links.length) || !run.changes[anchor][1]) return null;
  const stamp=run.times[anchor][1]*60;
  // La fraîcheur dépend de la collecte. L'âge du départ ne doit pas
  // faire sauter la position vers un autre horaire en pleine course.
  if(stamp>now || stamp>run.checked*60) return null;
  const line=archive?.version===route.version ? archive.stats[route.number] : null;
  const continuous=previous?.anchor===anchor && previous.stamp===stamp &&
    previous.at<=now && now-previous.at<90;
  const origin=anchor===0 && Number.isFinite(run.since) ? originHistory(route,run,archive) : null;
  // Le flux national peut donner exactement :00 même avec une résolution de 6 s.
  const minuteOnly=run.source!=='gtfs-rt' && stamp%60===0;
  const rounded=!!origin && minuteOnly && origin[3]>=90;
  // Ne jamais anticiper le départ publié. Limiter l'ajustement aux
  // estimations à la minute, pour les terminus avec historiques précis.
  const shift=origin && minuteOnly && !rounded && run.changes[0][1]>0 ?
    Math.max(0,Math.min(20,Math.round((origin[0]-run.changes[0][1]*60)*.5))) : 0;
  let depart=continuous?previous.depart:stamp+shift;
  // Le dernier départ probable sert de repère, pas de limite de parcours.
  // Un nouveau repère ou une heure révisée annule l'extrapolation précédente.
  for(let i=continuous?previous.index:anchor;i<run.pattern.links.length;i++) {
    const link=run.pattern.links[i],segment=route.segments[link];
    const key=run.direction+'-'+link,slot=travelSlot(run.serviceDate,depart/60);
    const base=line?.[slot]?.[key]||line?.all?.[key];
    const learned=model?.slot===slot?segmentHistory(route,run,i,traffic,model.stats[route.number]):null;
    const recent=run.recent?.[i];
    const length=segment.lengths.at(-1);
    // Sans historique, vitesse urbaine indicative, hors arrêt.
    const normal=base?.[0]??(learned?learned.minutes*60:Math.max(10,length/(segment.tram?7:6)));
    const roads=segment.source===route.number?traffic:null;
    const factor=roads?.factor(segment)??1;
    const fluid=factor===1 ? roads?.fluid?.(segment) : null;
    const cross=run.cross?.[i];
    // Ne pas compter les mêmes courses deux fois. Les autres lignes aident
    // surtout quand il n'y a pas encore cinq courses sur la ligne choisie.
    const trend=recent>=10 && recent<=600 ? normal+.45*(recent-normal) :
      cross>=10 && cross<=600 ? normal+.3*(Math.max(normal*.5,Math.min(normal*2,cross))-normal) : normal;
    const typical=learned?.slow?learned.minutes*60:0;
    // Le trafic routier, les passages récents et les données de ralentissement
    // sont des estimations concurrentes d'un même retard.
    const free=Math.max(10,Math.min(normal,trend));
    const rawDuration=Math.max(10,Math.round(fluid!=null ?
      trend*(1+.5*(fluid-1)) : Math.max(trend,typical,free*(1+.8*(factor-1)))));
    const errors=i===anchor && archive?.version===route.version && archive.errors?.[route.number];
    const feedback=errors?.[slot]?.[key]||errors?.all?.[key];
    const baseline=Math.max(10,rawDuration+(feedback?.[0]??0));
    // Recaler une fois par prévision, depuis le repère fixe. Ne jamais
    // réappliquer la correction à la distance parcourue au rendu précédent.
    const [arrival,departure]=run.times[i+1];
    const difference=arrival*60-(stamp+baseline);
    const reliable=i===anchor && run.source==='gtfs-rt' && run.stableArrival &&
      run.changes[i+1][0]!=null && Math.abs(difference)<=75 && arrival*60>stamp+10;
    const limit=Math.min(20,baseline*.25);
    const adjustment=reliable?Math.round(Math.max(-limit,Math.min(limit,difference*.4))):0;
    const duration=Math.max(10,baseline+adjustment);
    const distance=f=>{
      const p=easedProgress(f,duration,length);
      return curveDistance(segment,roads?roads.distance(segment,p,free,duration):length*p);
    };
    // À la réception d'une nouvelle carte du trafic, le temps déjà roulé
    // reste acquis. Repartir de la distance atteinte avec le nouveau profil.
    if(continuous && previous.index===i && previous.distance>0 &&
       (previous.roads!==roads || previous.duration!==duration || previous.free!==free)) {
      let lo=0,hi=1;
      for(let k=0;k<16;k++) {
        const f=(lo+hi)/2;
        if(distance(f)<previous.distance) lo=f;
        else hi=f;
      }
      depart=previous.at-hi*duration;
    }
    const eta=depart+duration;
    if(now<eta) {
      const d=distance(Math.max(0,(now-depart)/duration));
      const conflict=run.changes[i+1]?.[0]!=null && Math.abs(run.times[i+1][0]*60-eta)>75;
      const profile={base,recent,cross:recent?undefined:cross,rounded,shift:i===anchor?shift:0,
        conflict,normal,duration,feedback,adjustment,correction:baseline-rawDuration,slot,
        traffic:factor>1,fluid:fluid!=null,reserved:segment.reserved||0};
      return {next:i+1,depart:depart/60,arrive:eta/60,profile,d,anchor,
        state:{anchor,stamp,index:i,depart,distance:d,at:now,duration,free,roads}};
    }
    // Temps de montée et descente observé au quai, en secondes.
    // À défaut d’observations du créneau, privilégier la médiane du
    // quai. Le créneau de pointe sert seulement de dernier recours.
    const dwell=base?.[2]??line?.all?.[key]?.[2]??(slot===1 || slot===3?17:slot===0?12:15);
    const published=(departure-arrival)*60;
    const extra=reliable && run.stableDwell && published>0 && published<=90 ?
      Math.max(-10,Math.min(10,Math.round((published-dwell)*.4))) : 0;
    depart=eta+dwell+extra;
  }
  return {ended:true};
}

// Les horaires publics restent intacts. Seuls les instants de passage utilisés
// pour déplacer le pictogramme sont affinés, à la seconde du jour de service.
function motionProfile(route,run,traffic,model,archive) {
  if(!run.changes || run.cancelled || run.departureUncertain) return null;
  const line=archive?.version===route.version ? archive?.stats?.[route.number] : null;
  const times=run.times.map(([a,d])=>[Math.round(a*60),Math.round(d*60)]);
  const precise=run.source==='gtfs-rt';
  const profiles=[];
  for(let i=0;i<times.length-1;i++) {
    const link=run.pattern.links[i],segment=route.segments[link];
    const slot=travelSlot(run.serviceDate,run.times[i][1]);
    const key=run.direction+'-'+link;
    const base=line?.[slot]?.[key]||line?.all?.[key];
    const learned=model?.slot===slot?segmentHistory(route,run,i,traffic,model.stats[route.number]):null;
    const recent=run.recent?.[i];
    const [arrival,departure]=times[i+1];
    const start=times[i][1];
    const previous=Math.round(run.times[i][1]*60);
    const scheduled=arrival-previous;
    let seconds=base?.[0]??(learned && learned.minutes*60);
    if(!seconds && scheduled>0) {
      // Sans historique on ne modifie pas une prévision exploitable.
      times[i+1][0]=Math.max(start,arrival);
      times[i+1][1]=Math.max(times[i+1][0],departure);
      continue;
    }
    seconds??=Math.min(120,Math.max(10,segment.lengths.at(-1)/6));
    const normal=seconds;
    // Les passages récents proviennent de prévisions, souvent à la minute.
    // Ils renseignent une tendance, sans remplacer les observations IST.
    if(base && learned) seconds+=Math.max(-20,Math.min(20,(learned.minutes*60-seconds)*(learned.slow ? .35 : .12)));
    if(Number.isFinite(recent) && recent>=10 && recent<=600)
      seconds+=Math.max(-25,Math.min(25,(recent-seconds)*.3));
    const factor=segment.source===route.number && traffic?.factor?.(segment);
    // Un retard déjà dans la prévision ou dans une série ralentie ne se cumule pas.
    const beforeTraffic=seconds;
    if(factor>1 && !learned?.slow && scheduled<=normal)
      seconds=Math.max(seconds,normal*(1+Math.min(.3,(factor-1)*.4)));
    const fluid=!precise && segment.source===route.number && factor===1 && !learned?.slow && arrival%60===0 &&
      run.changes[i+1][0]!=null && run.changes[i][1]!=null ? traffic?.fluid?.(segment) : null;
    if(fluid!=null) seconds*=1+.5*(fluid-1);
    const duration=Math.max(10,Math.round(seconds));
    profiles[i]={base,recent,normal,duration,fluid:fluid!=null,traffic:(factor>1 && seconds>beforeTraffic) || !!learned?.slow};
    // Une arrivée ou un départ avec secondes explicites reste prioritaire.
    // Garder aussi les heures interpolées entre deux bornes connues.
    let at=arrival;
    if(!precise && arrival%60===0 && run.changes[i+1][0]!=null && run.changes[i][1]!=null) {
      const weight=scheduled===0 ? .85 : .42;
      const delta=Math.round((start+duration-arrival)*weight);
      at=arrival+Math.max(-27,Math.min(27,delta));
    }
    let leave=departure;
    if(i+1===times.length-1) leave=at;
    else if(!precise && departure%60===0 && departure===arrival && base?.[2]!=null && run.changes[i+1][1]!=null) {
      leave=departure+Math.max(-20,Math.min(28,Math.round((at+base[2]-departure)*.65)));
    }
    // Après deux lectures concordantes, privilégier l'heure du dernier
    // départ probable. Ne jamais avancer un départ annoncé plus tard.
    const anchor=i+1===run.lastPassed && scheduled>0;
    if(anchor && departure===arrival) leave=departure;
    if(departure%60!==0 || departure>arrival || anchor) at=Math.min(at,departure);
    if(!precise && arrival%60===0 && departure%60===0 && !anchor) at=Math.max(start+1,at);
    leave=Math.max(at,leave);
    times[i+1]=[at,leave];
  }
  // Deux arrêts dans la même minute doivent rester accessibles dans l'ordre.
  // Remonter la séquence si une heure à la seconde borne le tronçon suivant.
  for(let i=times.length-2;!precise && i>0;i--) {
    const rawGap=Math.round((run.times[i+1][0]-run.times[i][1])*60);
    const minimum=rawGap>0 ? Math.min(rawGap,10) : 10;
    const limit=times[i+1][0]-minimum;
    // Ne jamais repousser une correction sur une borne à la seconde.
    if(!Number.isInteger(run.times[i][1]) || limit<=times[0][1] || limit<run.times[i][1]*60-27 ||
       limit<run.times[i][0]*60 && !Number.isInteger(run.times[i][0])) continue;
    times[i][1]=Math.min(times[i][1],limit);
    times[i][0]=Math.min(times[i][0],times[i][1]);
  }
  return profiles.length ? {times:times.map(([a,d])=>[a/60,d/60]),profiles} : null;
}
