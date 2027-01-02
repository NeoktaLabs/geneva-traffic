// L'arrondi de l'affichage ne modifie jamais les prévisions ni la carte.
function rideCountdown(seconds,previous) {
  if(seconds<60) return 0;
  if(previous>0 && Math.abs(seconds-previous*60)<40) return previous;
  return Math.round(seconds/60);
}

function rideStatus(run,minute,now) {
  if(run?.source!=='gtfs-rt' || !Number.isFinite(run.received) ||
     now-run.received>=90000 || run.received>now+5000) return 'paused';
  if(run.cancelled) return 'cancelled';
  const last=run.times.length-1;
  return Number.isFinite(run.changes?.[last]?.[0]) && run.times[last][0]+run.shift<=minute ?
    'terminal':'paused';
}

function createRidePanel({$,el,short,time,badge,entries,routes,load,incidents,notice,render,follow}) {
  const picker=$('rideStop'),bell=$('rideBell'),transfers=$('rideTransfers');
  let current,target,start,announced,optionsKey,transferKey,stopName,minutesLeft,loading=false;
  function label(id,value) {
    const node=$(id);
    if(node.textContent!==value) node.textContent=value;
  }
  function reset() {
    current=target=start=stopName=optionsKey=transferKey=null;
    announced=loading=bell.checked=transfers.open=false;
    $('ride').hidden=$('rideSummary').hidden=$('rideStatus').hidden=true;
    $('rideHint').hidden=$('rideAlert').hidden=transfers.hidden=true;
    $('rideReminder').hidden=false;
    $('details').classList.remove('on-board');
  }
  function choose(index) {
    const {route,run,next,progress}=current;
    if(index!=null && (index<next || index>=run.pattern.ids.length || incidents.misses(run.key,index))) return;
    target=index;
    minutesLeft=null;
    start=next-1+progress;
    announced=bell.checked=transfers.open=false;
    $('rideAlert').hidden=$('rideHint').hidden=true;
    $('rideReminder').hidden=false;
    transferKey=null;
    $('rideConnections').replaceChildren();
    stopName=target!=null?route.stops[run.pattern.ids[target]].name:null;
    if(stopName) {
      follow();
      const requested=stopName;
      const missing=entries.filter(e=>!e.ready && e.stops.includes(stopName));
      loading=!!missing.length;
      if(loading) load(missing).then(()=>{
        if(requested===stopName) {loading=false;render()}
      });
    }
    $('details').scrollTop=0;
    render();
  }
  picker.onchange=()=>{if(current) choose(picker.value===''?null:Number(picker.value))};
  bell.onchange=()=>{
    $('rideHint').hidden=!bell.checked;
    render();
  };
  transfers.ontoggle=()=>{if(current && transfers.open) render()};
  // Seules les lignes du catalogue sont proposées. Écarter les départs
  // avant l'arrivée et les arrêts non desservis, y compris sur les boucles.
  function connections(bus,arrival,live,minute,now) {
    const lines=entries.filter(e=>e.number!==bus.route.number && e.stops.includes(stopName));
    transfers.hidden=!lines.length;
    if(transfers.hidden || !transfers.open) return;
    const key=[stopName,Math.floor(arrival*60),live?.lastData,incidents.signature,loading,Math.floor(now/10000)].join('/');
    if(key===transferKey) return;
    transferKey=key;
    const results=[];
    for(const line of lines) {
      const route=routes.find(r=>r.number===line.number);
      if(!route) continue;
      const runs=route.planned.filter(r=>r.begin<=arrival+30 && r.finish>=arrival-30)
        .map(r=>route.shared(r,live.trips.get(r.key),minute,now));
      const seen=new Set();
      for(const {run,index,at} of route.schedule.departures(runs,stopName,arrival)) {
        if(at>arrival+30) break;
        if(seen.has(run.headsign) || incidents.blocked(run.key,index,stopName)) continue;
        seen.add(run.headsign);
        results.push({number:line.number,at,destination:short(run.headsign),
          estimated:run.changes?.[index]?.[1]!=null || at!==route.trips[run.id].times[index][1]+run.shift});
      }
    }
    const box=$('rideConnections');
    box.replaceChildren();
    for(const row of results.sort((a,b)=>a.at-b.at).slice(0,6)) {
      const item=el('div',null,'ride-transfer');
      item.append(badge(row.number),el('span',row.destination),el('b',(row.estimated?'≈ ':'')+time(row.at)));
      box.append(item);
    }
    box.append(el('div',loading?'Chargement des départs…':lines.some(e=>!e.ready)?'Certaines lignes sont indisponibles.':!results.length?
      'Aucun départ trouvé dans les 30 minutes.':'Horaires à cet arrêt · ≈ prévision · prévoir le changement de quai.','sub'));
  }
  function update(bus,arrivals,live,minute,now) {
    current=bus;
    const {route,run,next,progress}=bus;
    $('rideStatus').hidden=true;
    const skipped=i=>incidents.misses(run.key,i);
    if(target!=null && (target<next || skipped(target))) {
      notice(skipped(target)?'Ton arrêt n’est plus desservi.':'Arrivée estimée à '+short(stopName)+'.');
      target=stopName=null;
      bell.checked=false;
    }
    const key=JSON.stringify([run.key,next,incidents.skips(run.key)]);
    if(optionsKey!==key) {
      optionsKey=key;
      picker.replaceChildren(new Option('Choisir mon arrêt de descente',''));
      let count=0;
      for(let i=next;i<run.pattern.ids.length;i++) {
        if(skipped(i)) continue;
        count++;
        const name=short(route.stops[run.pattern.ids[i]].name);
        picker.add(new Option(name+' · '+count+' arrêt'+(count>1?'s':''),String(i)));
      }
    }
    $('ride').hidden=false;
    $('rideSummary').hidden=target==null;
    $('details').classList.toggle('on-board',target!=null);
    const value=target==null?'':String(target);
    if(picker.value!==value) picker.value=value;
    label('rideLabel',target==null?'Choisir mon arrêt de descente':short(stopName));
    if(target==null) return;
    let count=0;
    for(let i=next;i<=target;i++) if(!skipped(i)) count++;
    const arrival=arrivals[target]/60+run.shift;
    minutesLeft=rideCountdown((arrival-minute)*60,minutesLeft);
    label('rideArrival','≈ '+time(Math.round(arrival))+' · '+(minutesLeft?minutesLeft+' min':'< 1 min'));
    label('rideRemaining',count===1?'Prochain arrêt':count+' arrêts restants');
    $('rideProgress').value=Math.max(0,Math.min(1,(next-1+progress-start)/(target-start)));
    if(bell.checked && !announced && count===1) {
      announced=true;
      $('rideReminder').hidden=$('rideHint').hidden=true;
      const message='Prépare-toi à descendre à '+short(stopName)+'.';
      $('rideAlert').hidden=false;
      $('rideAlert').textContent=message;
      $('details').scrollTop=0;
      notice(message);
      navigator.vibrate?.([180,100,180]);
    }
    connections(bus,arrival,live,minute,now);
  }
  function pause(status,key) {
    current=null;
    if(target!=null && incidents.misses(key,target)) {
      notice('Ton arrêt n’est plus desservi.');
      target=stopName=null;
      bell.checked=false;
    }
    if(status!=='paused') {
      target=stopName=null;
      bell.checked=false;
    }
    $('ride').hidden=$('tracking').hidden=true;
    if($('rows').childNodes.length) $('rows').replaceChildren();
    const statusBox=$('rideStatus');
    const message=status==='cancelled'?'Course annulée':status==='terminal'?
      'Arrivée estimée au terminus':'Actualisation en cours…';
    if(statusBox.hidden || statusBox.textContent!==message) {
      statusBox.hidden=false;
      statusBox.textContent=message;
      $('details').scrollTop=0;
    }
    label('note',stopName?'Descente à '+short(stopName)+' · En attente du direct.':'');
  }
  return {update,reset,pause,get destination(){return stopName},get target(){return target}};
}
