// Prévisions par course. Les horaires d'origine restent immuables.
function createRealtime(route,schedule,pool={running:0,retryAt:0}) {
  const refresh = 45000, expiration = 90000;
  const fields = ['arrival','departure'];

  // Minutes civiles écoulées depuis le début du jour de service, y compris après minuit.
  function minuteOf(value, date) {
    const instant = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/,'$1:$2'));
    if (!Number.isFinite(instant)) throw Error('Heure invalide');
    return (Date.parse(schedule.now(new Date(instant))+'Z')-Date.parse(date))/60000;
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

  function apply(run,entry) {
    const update=entry?.update;
    if (!update) return run;
    if (update.cancelled) return {...run,cancelled:true,received:entry.received};
    return {...run,...update,received:entry.received,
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

    // Un numéro de ligne ou un terminus seuls ne suffisent pas pour identifier un départ.
    async function checkOrigin(run,entry) {
      entry.checking=true;
      entry.nextBoard=clock()+20000;
      try {
        const rows=await boardFor(route.stops[run.pattern.ids[0]].name);
        const match=rows.find(d=>d.trip?.id===run.id && d.trip.date===run.serviceDate &&
          d.operator==='TPG' && d.number===route.number && d.destination===run.headsign &&
          Number.isFinite(d.planned) && minuteOf(new Date(d.planned).toISOString(),run.serviceDate)===run.times[0][1]);
        if(match && match.delay!=null && Math.abs(match.delay)<=180) {
          entry.origin=minuteOf(new Date(match.at).toISOString(),run.serviceDate);
        }
      } catch {
        // Une erreur ou une disparition du tableau ne prouve pas un départ.
      } finally {
        entry.checking=false;
        entry.boardChecked=true;
      }
    }

    async function load(run,entry,minute,priority) {
      pool.running++;
      entry.pending=true;
      entry.started=clock();
      entry.next=entry.started+(priority?15000:refresh);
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
        if(update?.changes?.[0][1]!=null) entry.tripStart=update.times[0][1];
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
      const queue=[];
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
            const priority=nearStart || catchUp || approaching || selectedKey===run.key;
            // Une course qui vient d'entrer dans la zone prioritaire peut déjà être due.
            const dueAt=priority ? Math.min(entry.next,(entry.started??-Infinity)+15000) : entry.next;
            if(!entry.pending && now>=dueAt && pool.running<2) {
              queue.push({run,entry,priority,active});
            }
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
      // Priorité aux bus en circulation, puis aux données les plus anciennes.
      queue.sort((a,b)=>Number(b.priority)-Number(a.priority) || Number(b.active)-Number(a.active) || a.entry.next-b.entry.next);
      for(const {run,entry,priority} of queue.slice(0,2-pool.running)) load(run,entry,minute,priority);
      return {runs:adjusted,loading,failed};
    }
    return {read};
  }
  return {create,decode,apply};
}
