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

  function create(request=fetch, clock=Date.now) {
    const cache = new Map();

    async function load(run,entry) {
      pool.running++;
      entry.pending=true;
      entry.next=clock()+refresh;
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
        entry.update=update;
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
    function read(runs,minute,station,canFetch=true) {
      const now=clock();
      const wanted=nearby(runs,minute,station);
      const fresh=entry=>entry?.update && now-entry.received<expiration && now>=entry.received;
      for (const [key,entry] of cache) {
        if (!entry.pending && now-entry.next>expiration) cache.delete(key);
      }
      let loading=false,failed=now<pool.retryAt;
      const queue=[];
      const adjusted=runs.map(run=>{
        let entry=cache.get(run.key);
        const current=fresh(entry) ? apply(run,entry) : run;
        // Continuer à suivre une course prolongée au-delà de la fenêtre initiale.
        if (wanted.has(run) || (current!==run && current.begin<=minute && current.finish>=minute)) {
          if (!entry) {
            entry={next:0};
            cache.set(run.key,entry);
          }
          if (canFetch && now>=pool.retryAt && !entry.pending && now>=entry.next && pool.running<2) {
            queue.push({run,entry,active:current.begin<=minute && current.finish>minute});
          }
          if (entry.pending || now>=entry.next) loading=true;
          if (entry.error) failed=true;
        }
        return current;
      });
      // Priorité aux bus en circulation, puis aux données les plus anciennes.
      queue.sort((a,b)=>Number(b.active)-Number(a.active) || a.entry.next-b.entry.next);
      for(const {run,entry} of queue.slice(0,2-pool.running)) load(run,entry);
      return {runs:adjusted,loading,failed};
    }
    return {read};
  }
  return {create,decode,apply};
}
