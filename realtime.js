// Comparer deux publications de même source par date. Le secours ne
// fournit que l'heure de collecte, souvent postérieure au bulletin suisse.
function preferPrediction(old,update,at,now) {
  if(!old || now-old.at>=90000) return true;
  const national=update?.source==='gtfs-rt';
  if(national===(old.source==='gtfs-rt')) return at>=old.at;
  // Aucun tableau complémentaire ne peut remplacer un bulletin encore valide.
  return national && (update.cancelled || (now-at<90000 && !old.cancelled) || at>old.at);
}

// Prévisions par course. Les horaires d'origine restent immuables.
// Deux requêtes de course à la fois, même pendant une reprise après suspension.
// La file se vide au fil des réponses, indépendamment du rythme de dessin.
function createTripPool() {
  const queue=[];
  const pool={running:0,retryAt:0,enqueue,clear};
  function clear() {
    for(const job of queue.splice(0)) job.entry.pending=false;
  }
  function enqueue(job) {
    job.entry.pending=true;
    queue.push(job);
    queue.sort((a,b)=>b.priority-a.priority || a.entry.next-b.entry.next);
    drain();
  }
  function drain() {
    while(pool.running<2 && queue.length) {
      const job=queue.shift();
      const now=job.clock();
      if(now<pool.retryAt || now-job.created>=30000 || now<job.created) {
        job.entry.pending=false;
        continue;
      }
      job.start(now-job.created).finally(drain);
    }
  }
  return pool;
}
// Le début d'une série identique est une observation locale. Le fournisseur
// ne date pas sa publication. Une relecture ne rajeunit pas la prévision.
function predictionSince(changes,previous,at,since) {
  return previous && Number.isFinite(since) && since<=at &&
    JSON.stringify(previous)===JSON.stringify(changes)?since:at;
}
function stableAnchor(candidate,last,since,at,changes,times,checked) {
  if(candidate<0 || at-since<120000 || candidate===last) return candidate;
  return last>=0 && changes[last]?.[1] && times[last][1]<=checked ? last : -1;
}
// Une seule interprétation des écarts pour les pictogrammes et les tableaux.
// Le report d'un écart omis ne doit pas devenir une observation de passage.
function packetTimes(times,changes,direct) {
  let carry=0;
  return times.map(([a,d,pickup],i)=>{
    const [x,y]=changes[i];
    if(direct) carry=y??x??carry;
    return [a+(x??y??carry),d+(y??x??carry),pickup];
  });
}

function currentPrediction(packet,now) {
  const tolerance=packet.source==='gtfs-rt'?5000:30000;
  return Number.isFinite(packet.at) && now-packet.at<90000 && packet.at<=now+tolerance;
}

// État commun aux fiches, aux favoris et aux itinéraires. Le flux conserve
// les messages valides pendant une coupure, même hors du filtre de la carte.
function createDisruptions() {
  const cancelled=new Set(),skipped=new Map();
  let signature='';
  function read(live,now=Date.now()) {
    cancelled.clear();
    skipped.clear();
    for(const [key,p] of live?.trips||[]) {
      if(p.cancelled && currentPrediction(p,now)) cancelled.add(key);
    }
    for(const a of live?.alerts||[]) {
      if(a.type!=='skipped' || !a.key || !(a.until>now)) continue;
      if(!skipped.has(a.key)) skipped.set(a.key,[]);
      skipped.get(a.key).push(a);
    }
    // Les favoris et les correspondances sont mis en cache entre deux rendus.
    signature=JSON.stringify([[...cancelled],[...skipped]],(k,v)=>k==='until'?undefined:v);
  }
  function misses(key,index,name) {
    return skipped.get(key)?.some(s=>index!=null && s.index!=null?s.index===index:s.stop===name)??false;
  }
  function blocked(key,index,name) {
    return cancelled.has(key) || misses(key,index,name);
  }
  function allows(step) {
    return step.walk || !step.key || (!blocked(step.key,step.index,step.from.name) &&
      !misses(step.key,step.arrivalIndex,step.to.name));
  }
  return {read,blocked,misses,allows,skips:key=>skipped.get(key),get signature(){return signature}};
}

// Le tableau complémentaire fournit les lignes hors carte et les changements
// de quai. Ne jamais écraser une heure nationale ni ressusciter une annulation.
function mergeNationalBoard(routes,live,name,now,local=[]) {
  const extra=live.board && now-live.board.at<90000?live.board:null;
  const legacy=extra?.rows||[];
  // Par course, garder les passages remplacés (séquence locale, heure du
  // tableau complémentaire). Une annulation couvre la course entière.
  const covered=new Map(),rows=[];
  let stamp=0;
  for(const [key,p] of live.trips) {
    if(p.source!=='gtfs-rt' || !currentPrediction(p,now)) continue;
    const id=key.slice(0,-11),date=key.slice(-10);
    const route=routes.find(r=>Object.hasOwn(r.trips,id));
    if(!route) continue;
    const t=route.trips[id],ids=route.patterns[t.pattern].ids;
    if(!ids.some(s=>route.stops[s].name===name)) continue;
    if(p.cancelled) {
      covered.set(key,null);
      stamp=Math.max(stamp,p.at);
      continue;
    }
    if(p.changes?.length!==ids.length || !Number.isFinite(p.checked)) continue;
    const changes=p.changes.map(c=>Array.isArray(c)?c:[c,c]);
    const times=packetTimes(t.times,changes,true);
    const midnight=p.at-Math.round(p.checked*60000);
    let reported=false;
    for(let i=0;i<ids.length-1;i++) {
      reported ||= changes[i].some(v=>v!=null);
      const stop=route.stops[ids[i]];
      if(stop.name!==name || !t.times[i][2] || !reported) continue;
      const planned=midnight+t.times[i][1]*60000;
      if(!covered.has(key)) covered.set(key,new Map());
      covered.get(key).set(i,planned);
      stamp=Math.max(stamp,p.at);
      const at=midnight+Math.round(times[i][1]*60000);
      if(at<now) continue;
      const match=legacy.find(d=>d.operator==='TPG' && d.trip?.id===id && d.trip.date===date && d.planned===planned);
      rows.push({key,index:i,trip:{id,date},number:route.number,operator:'TPG',mode:route.mode||'Bus',
        destination:t.headsign,at,planned,delay:(at-planned)/60000,source:p.source,
        platform:match?.platform||p.quays?.[i]||stop.platform});
    }
  }
  if(!covered.size) return extra;
  // Sans tableau complémentaire, un bulletin ne couvre pas forcément tous
  // les départs. Ne pas réintroduire un passage avancé déjà effectué.
  if(!extra) for(const d of local) {
    const visits=covered.get(d.key);
    if(visits!==null && !visits?.has(d.index)) rows.push(d);
  }
  for(const d of legacy) {
    if(d.operator==='TPG' && d.trip) {
      const visits=covered.get(d.trip.id+'/'+d.trip.date);
      if(visits===null) continue;
      if(visits && (!Number.isFinite(d.planned) || [...visits.values()].includes(d.planned))) continue;
    }
    if(d.at>=now-30000) rows.push(d);
  }
  return {at:stamp,rows:rows.sort((a,b)=>a.at-b.at).slice(0,18)};
}

function createRealtime(route,schedule,sharedPool) {
  const refresh = 30000, expiration = 90000;
  const fields = ['arrival','departure'];

  // Minutes civiles écoulées depuis le début du jour de service, y compris après minuit.
  function minuteOf(value, date) {
    const instant = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/,'$1:$2'));
    if (!Number.isFinite(instant)) throw Error('Heure invalide');
    return schedule.serviceMinute(instant,date);
  }

  function decode(run, data) {
    const trip = data.trips?.find(t=>t.trip?.id===run.id && t.trip.date===run.serviceDate &&
      t.operator==='TPG' && String(t.number)===route.number && t.to===run.headsign);
    if (!trip || trip.passList?.length!==run.times.length) return null;
    const times=[], changes=[], platforms=[];
    let previous=-Infinity, available=false;
    for (let i=0;i<run.times.length;i++) {
      const p=trip.passList[i], [a,d,pickup]=run.times[i];
      const stop=route.stops[run.pattern.ids[i]];
      if (p.station?.name!==stop.name) return null;
      const planned=[a,d];
      const delays=fields.map((field,j)=>{
        if (p[field]==null) {
          if (j===0 ? i!==0 : i!==run.times.length-1) throw Error('Horaire incomplet');
          return null;
        }
        if (minuteOf(p[field],run.serviceDate)!==planned[j]) throw Error('Édition horaire différente');
        const prediction=p.prognosis?.[field];
        const delay=prediction!=null ? minuteOf(prediction,run.serviceDate)-planned[j] :
          Number.isFinite(p.delay) ? p.delay : null;
        if (delay!=null && Math.abs(delay)>180) throw Error('Écart hors plage');
        return delay;
      });
      // En l'absence d'une des deux heures, appliquer le seul décalage connu à cet arrêt.
      const arrival=a+(delays[0]??delays[1]??0);
      const departure=d+(delays[1]??delays[0]??0);
      if (arrival<previous || departure<arrival) return null;
      previous=departure;
      times.push([arrival,departure,pickup]);
      changes.push(delays);
      platforms.push(p.prognosis?.platform || p.platform || stop.platform);
      if (delays.some(v=>v!=null)) available=true;
    }
    if (trip.cancelled===true) return {cancelled:true};
    return available ? {times,changes,platforms} : null;
  }

  function originAt(run,rows) {
    const match=rows.find(d=>d.trip?.id===run.id && d.trip.date===run.serviceDate &&
      d.operator==='TPG' && d.number===route.number && d.destination===run.headsign &&
      Number.isFinite(d.planned) && minuteOf(new Date(d.planned).toISOString(),run.serviceDate)===run.times[0][1]);
    if(match && match.delay!=null && Math.abs(match.delay)<=180) {
      return minuteOf(new Date(match.at).toISOString(),run.serviceDate);
    }
  }

  // Le serveur a déjà vérifié la date, la course et les arrêts. Le navigateur
  // recalcule les heures à partir des mêmes horaires, sans inventer de départ.
  function shared(run,packet,minute,now) {
    if(!packet || !currentPrediction(packet,now)) {
      return minute>=run.begin && minute<run.finish ? {...run,departureUncertain:true} : run;
    }
    if(packet.cancelled) return {...run,cancelled:true,source:packet.source,received:packet.at};
    if(packet.changes?.length!==run.times.length) return {...run,departureUncertain:true};
    const changes=packet.changes.map(c=>Array.isArray(c)?c:[c,c]);
    const times=packetTimes(run.times,changes,packet.source==='gtfs-rt');
    const platforms=run.pattern.ids.map((id,i)=>packet.quays?.[i]||route.stops[id].platform);
    const current=apply(run,{update:{times,changes,platforms,recent:packet.recent},received:packet.at,lastPassed:packet.passed});
    current.source=packet.source;
    if(packet.source==='gtfs-rt') {
      current.confirmed=packet.confirmed;
      current.plannedTimes=run.times;
    }
    current.stableArrival=packet.stableArrival;
    current.stableDwell=packet.stableDwell;
    current.since=packet.since;
    current.cross=packet.cross;
    current.anchor=packet.anchor;
    current.checked=packet.checked;
    const checked=Math.min(minute-run.shift,packet.checked);
    const revised=changes.some((pair,i)=>pair.some((v,j)=>v!=null && v!==0 && times[i][j]<=checked));
    const due=Math.max(run.times[0][1],packet.origin??-Infinity,times[0][1]);
    const nearStart=minute-run.shift<Math.max(due+Math.max(1,run.times[1][0]-run.times[0][1]),times[1][0]);
    if(!revised || (nearStart && (changes[0][1]==null || checked<due || due>times[0][1] || !(packet.boardChecked || packet.originReported)))) {
      current.departureUncertain=true;
    }
    return current;
  }

  function apply(run,entry) {
    const update=entry?.update;
    if (!update) return run;
    if (update.cancelled) return {...run,cancelled:true,received:entry.received};
    return {...run,...update,received:entry.received,since:entry.since,lastPassed:entry.lastPassed,anchor:entry.anchor,
      checked:entry.requestedMinute,
      begin:run.shift+update.times[0][1],finish:run.shift+update.times.at(-1)[0]};
  }

  // Uniquement le sens affiché, les courses proches et les prochains départs consultés.
  function nearby(runs,minute,station) {
    const wanted = new Set(runs.filter(r=>r.begin<=minute+6 && r.finish>=minute-12));
    if (station) {
      for (const {run,at} of schedule.departures(runs,station,minute).slice(0,4)) {
        if (at<=minute+90) wanted.add(run);
      }
    }
    return wanted;
  }

  function create(request=fetch, clock=Date.now, boardFor=null) {
    const cache = new Map();
    const pool=sharedPool || createTripPool();

    // Un numéro de ligne ou un terminus seuls ne suffisent pas pour identifier un départ.
    async function checkOrigin(run,entry) {
      entry.checking=true;
      entry.nextBoard=clock()+refresh;
      try {
        const rows=await boardFor(route.stops[run.pattern.ids[0]].name);
        entry.origin=originAt(run,rows)??entry.origin;
      } catch {
        // Une erreur ou une disparition du tableau ne prouve pas un départ.
      } finally {
        entry.checking=false;
        entry.boardChecked=true;
      }
    }

    async function load(run,entry,minute) {
      pool.running++;
      entry.pending=true;
      entry.started=clock();
      entry.next=entry.started+refresh;
      const requestedMinute=minute-run.shift;
      const params=new URLSearchParams({id:run.id,date:run.serviceDate});
      try {
        const response=await request('https://transport.opendata.ch/v1/trip?'+params,{
          signal:AbortSignal.timeout(8000),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'
        });
        if (response.status===429) {
          const wait=Number(response.headers.get('Retry-After'));
          pool.retryAt=clock()+Math.max(120,wait||0)*1000;
        }
        if (!response.ok) throw Error('HTTP '+response.status);
        const update=decode(run,await response.json());
        // Le navigateur a pu geler la page pendant la requête.
        if(clock()-entry.started>=refresh) return;
        if(update?.changes?.[0][1]!=null) entry.tripStart=update.times[0][1];
        // Un passage reste probable. Comparer deux lectures de la même course
        // et retirer ce repère dès qu'une heure est repoussée dans le futur.
        const previous=entry.update;
        const firstReading=!previous?.times || clock()-entry.received>=expiration;
        const last=entry.anchor;
        entry.since=predictionSince(update?.changes,firstReading?null:previous.changes,clock(),entry.since);
        entry.lastPassed=-1;
        entry.anchor=-1;
        if(previous?.times && update?.times && clock()-entry.received<expiration &&
           requestedMinute>entry.requestedMinute) {
          for(let i=0;i<update.times.length-1;i++) {
            if(update.times[i][1]>requestedMinute) break;
            if(update.changes[i][1]!=null && previous.changes[i][1]!=null &&
               previous.times[i][1]===update.times[i][1]) {
              entry.lastPassed=i;
              if(update.changes[i][1]!==0 && (entry.anchor<0 || update.times[i][1]>update.times[entry.anchor][1])) entry.anchor=i;
            }
          }
        }
        if(update?.changes) entry.anchor=stableAnchor(entry.anchor,last,entry.since,clock(),update.changes,update.times,requestedMinute);
        entry.update=update;
        entry.requestedMinute=requestedMinute;
        entry.received=clock();
        entry.error=false;
      } catch {
        // Après une panne transitoire, seule une réponse encore fraîche est utilisable.
        entry.error=true;
      } finally {
        entry.pending=false;
        pool.running--;
      }
    }
    function read(runs,minute,station,canFetch=true,requireEstimate=canFetch && !!boardFor,selectedKey=null) {
      const now=clock();
      const wanted=nearby(runs,minute,station);
      const fresh=entry=>entry?.update && now-entry.received<expiration && now>=entry.received;
      for (const [key,entry] of cache) {
        if (!entry.pending && !entry.checking && now-entry.next>expiration && !(now<entry.holdUntil)) cache.delete(key);
      }
      let loading=false,failed=now<pool.retryAt;
      const candidates=[];
      const adjusted=runs.map(run=>{
        let entry=cache.get(run.key);
        let current=fresh(entry) ? apply(run,entry) : run;
        // Continuer à suivre une course prolongée au-delà de la fenêtre initiale.
        if (wanted.has(run) || (current!==run && current.begin<=minute && current.finish>=minute)) {
          if (!entry) {
            entry={next:0};
            cache.set(run.key,entry);
          }
          // Une ancienne annonce de retard peut empêcher un faux départ, jamais
          // servir de position. Un nouvel horaire de la même source la remplace.
          const due=run.shift+Math.max(run.times[0][1],entry.origin??-Infinity,entry.tripStart??-Infinity);
          const firstLeg=Math.max(1,run.times[1][0]-run.times[0][1]);
          const firstArrival=Math.max(due+firstLeg,current.times[1][0]+run.shift);
          const nearStart=minute>=run.begin-1 && minute<firstArrival;
          // À l’ouverture, la course peut déjà sembler avoir dépassé le premier
          // arrêt. Attendre dans ce cas les deux premières réponses.
          const catchUp=canFetch && boardFor && now>=pool.retryAt && minute>=run.begin &&
            minute<run.begin+5 && (!entry.boardChecked || (entry.requestedMinute==null && !entry.error));
          if(due>run.begin) entry.holdUntil=now+(firstArrival-minute)*60000;
          if (canFetch && now>=pool.retryAt && !current.cancelled) {
            if(boardFor && (nearStart || catchUp) && !entry.checking && now>=(entry.nextBoard||0)) {
              checkOrigin(run,entry);
            }
            const active=current.begin<=minute && current.finish>minute;
            const approachStart=current.times.at(-3)?.[1] ?? current.times[0][1];
            const approaching=active && minute>=approachStart+run.shift;
            const priority=selectedKey===run.key ? 3 : (nearStart || catchUp || approaching) ? 2 : active ? 1 : 0;
            if(!entry.pending && now>=entry.next) candidates.push({run,entry,priority});
          }
          // Une prévision obtenue avant le départ ne prouve pas que le bus est parti.
          // Dans le doute, ne pas inventer sa position, même au quai.
          const checked=current.changes?.[0][1]!=null && entry.requestedMinute>=due-run.shift;
          const uncertain=!checked || (entry.checking && !entry.boardChecked) || due>current.begin;
          // L’API peut recopier toutes les heures théoriques avec un retard nul
          // même lorsque le véhicule est encore au terminus. Une correction future
          // ne justifie pas non plus de commencer à tracer sa course dès maintenant.
          const inService=minute>=current.begin && minute<current.finish;
          const checkedThrough=Math.min(minute-run.shift,entry.requestedMinute);
          const revised=requireEstimate && inService && current.changes?.some((pair,i)=>
            pair.some((delta,j)=>delta!=null && delta!==0 && current.times[i][j]<=checkedThrough));
          const unverified=requireEstimate && inService && !revised;
          const starting=boardFor && minute>=run.begin && (catchUp || (nearStart && uncertain));
          if(!current.cancelled && (starting || unverified)) {
            current={...current,departureUncertain:true};
          }
          if (entry.pending || now>=entry.next) loading=true;
          if (entry.error) failed=true;
        }
        return current;
      });
      candidates.sort((a,b)=>b.priority-a.priority || a.entry.next-b.entry.next);
      for(const {run,entry,priority} of candidates) {
        pool.enqueue({entry,priority,clock,created:now,start:elapsed=>load(run,entry,minute+elapsed/60000)});
      }
      return {runs:adjusted,loading,failed};
    }
    return {read,keys:()=>cache.keys()};
  }
  return {create,decode,apply,originAt,shared};
}
