// Les horaires publics restent intacts. Seuls les instants de passage utilisés
// pour déplacer le pictogramme sont affinés, à la seconde du jour de service.
function motionProfile(route,run,traffic,model,archive) {
  if(!run.changes || run.cancelled || run.departureUncertain) return null;
  const line=archive?.version===route.version ? archive?.stats?.[route.number] : null;
  const times=run.times.map(([a,d])=>[Math.round(a*60),Math.round(d*60)]);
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
    const duration=Math.max(10,Math.round(seconds));
    profiles[i]={base,recent,normal,duration,traffic:seconds>beforeTraffic || !!learned?.slow};
    // Une arrivée ou un départ avec secondes explicites reste prioritaire.
    // Garder aussi les heures interpolées entre deux bornes connues.
    let at=arrival;
    if(arrival%60===0 && run.changes[i+1][0]!=null && run.changes[i][1]!=null) {
      const weight=scheduled===0 ? .85 : .42;
      const delta=Math.round((start+duration-arrival)*weight);
      at=arrival+Math.max(-27,Math.min(27,delta));
    }
    let leave=departure;
    if(i+1===times.length-1) leave=at;
    else if(departure%60===0 && departure===arrival && base?.[2]!=null && run.changes[i+1][1]!=null) {
      leave=departure+Math.max(-20,Math.min(28,Math.round((at+base[2]-departure)*.65)));
    }
    // Après deux lectures concordantes, privilégier l'heure du dernier
    // départ probable. Ne jamais avancer un départ annoncé plus tard.
    const anchor=i+1===run.lastPassed && scheduled>0;
    if(anchor && departure===arrival) leave=departure;
    if(departure%60!==0 || departure>arrival || anchor) at=Math.min(at,departure);
    if(arrival%60===0 && departure%60===0 && !anchor) at=Math.max(start+1,at);
    leave=Math.max(at,leave);
    times[i+1]=[at,leave];
  }
  // Deux arrêts dans la même minute doivent rester accessibles dans l'ordre.
  // Remonter la séquence si une heure à la seconde borne le tronçon suivant.
  for(let i=times.length-2;i>0;i--) {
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
