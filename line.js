(() => {
  const $=id=>document.getElementById(id);
  const pool=createTripPool();
  const traffic=createTraffic();
  const {entries,routes,load,prioritize}=createCatalog(prepare);
  const clock=createClock(entries[0]),{time,short}=clock;
  const stream=/^https?:$/.test(location.protocol)?createLiveStream(entries[0].version,render):null;
  let archive=typeof genevaDurations==='undefined'?{version:'',dates:[],stats:{}}:genevaDurations;
  const incidents=createDisruptions();
  const journeys=createJourneys(geneva.stations,clock,fetch,incidents);
  const stations=new Map(geneva.stations.map(s=>[s.name,s]));
  function prepare(route) {
    route.schedule=createSchedule(route);
    route.planned=route.runs=[];
    const feed=createRealtime(route,route.schedule,pool);
    route.shared=feed.shared;
    route.feed=feed.create(fetch,Date.now,
      name=>journeys.board(stations.get(name)));
  }
  const query=new URLSearchParams(location.search).get('ligne')?.trimStart().replace(/ $/,'+').toUpperCase();
  const labels={bus:'Bus',tram:'Trams',favorites:'Favoris',near:'Proches'};
  let saved={};
  try {saved=JSON.parse(localStorage.getItem('geneva-lines'))||{}} catch {}
  const favorites=new Set(entries.filter(e=>Array.isArray(saved.favorites) && saved.favorites.includes(e.number)).map(e=>e.number));
  let filter=entries.find(e=>e.number===(query??saved.line))||null;
  let mode=!filter && !query && ['bus','tram','favorites'].includes(saved.mode)?saved.mode:'all';
  if(mode==='favorites' && !favorites.size) mode='all';
  let editing=false,nearRequested=false;
  function persist() {
    try {localStorage.setItem('geneva-lines',JSON.stringify({
      line:filter?.number,mode:mode==='near'?'all':mode,favorites:[...favorites]
    }))} catch {}
  }
  let loadingRoutes=false,viewToken=0;
  let active=[],choice=null,position=null,tracking=null,date='',minute=0,enabled=true,turn=0;
  let board=null,boardAt=0,loading=false,tripToken=0;
  const markers=new Map();
  const map=createMap($('map'),selectStop,short,code=>chooseQuay(code),paintVehicle);
  const mobile=setupMobile($,map);
  const library=stopLibrary(stations,el);
  const incidentList=incidentPanel({$,el,badge,time,short,choose:n=>selectRoute(entries.find(e=>e.number===n))});
  installApp($);
  const eco=$('eco');
  eco.checked=preferences('eco',false)===true;
  let timer;
  function cadence() {
    map.power(eco.checked);
    $('genevaTransitFlat').classList.toggle('eco',eco.checked);
    clearInterval(timer);
    timer=setInterval(()=>{if(!document.hidden || !eco.checked) render()},eco.checked?5000:1000);
  }
  eco.onchange=()=>{
    remember('eco',eco.checked);
    cadence();
    render();
  };
  $('clearRecent').onclick=()=>{
    library.clear();
    notice('Arrêts récents effacés.');
    $('about').close();
  };
  const theme=$('theme');
  try {
    const saved=localStorage.getItem('geneva-theme');
    if(['light','dark'].includes(saved)) theme.value=saved;
  } catch {}
  function applyTheme() {
    $('genevaTransitFlat').dataset.theme=theme.value;
    map.refreshTheme();
  }
  theme.onchange=()=>{
    try {localStorage.setItem('geneva-theme',theme.value)} catch {}
    applyTheme();
  };
  applyTheme();
  const matchesMode=r=>mode==='favorites'?favorites.has(r.number):
    mode==='tram'?r.mode==='Tram':mode==='bus'?r.mode!=='Tram':true;
  const wantedRoutes=()=>filter?[filter]:entries.filter(matchesMode);
  const visible=()=>routes.filter(r=>filter?r.number===filter.number:matchesMode(r));
  const stationPoints=new Map(entries.map(e=>[e.number,Array.isArray(e.stops)?
    e.stops.map(name=>stations.get(name)?.xy).filter(Boolean):[]]));
  function byZone(list) {
    const [x,y,w,h]=map.zone();
    const scores=new Map();
    for(const e of list) {
      if(!e.bounds) continue;
      const [left,top,right,bottom]=e.bounds;
      let distance=Math.hypot(Math.max(0,left-x,x-right),Math.max(0,top-y,y-bottom));
      let inView=false;
      const points=stationPoints.get(e.number);
      if(points.length) {
        distance=Infinity;
        for(const [u,v] of points) {
          if(Math.abs(u-x)<=w && Math.abs(v-y)<=h) inView=true;
          distance=Math.min(distance,Math.hypot(u-x,v-y));
        }
      }
      scores.set(e,(favorites.has(e.number)?-2:0)+(inView?0:1)+Math.min(.99,distance/40000));
    }
    return list.slice().sort((a,b)=>(scores.get(a)||0)-(scores.get(b)||0));
  }
  const online=()=>enabled && navigator.onLine;
  let requireEstimate=navigator.onLine;
  const color=number=>entries.find(r=>r.number===number)?.color || '#506575';
  function el(tag,content,cls) {
    const node=document.createElement(tag);
    if(content!=null) node.textContent=content;
    if(cls) node.className=cls;
    return node;
  }
  function badge(number) {
    const b=el('span',number,'badge');
    b.style.setProperty('--color',color(number));
    return b;
  }
  function delta(n) {
    if(n==null) return 'Horaire';
    if(!Number.isInteger(n)) {
      const seconds=Math.round(Math.abs(n)*60);
      return (n>0?'+':'−')+(seconds>=60?Math.floor(seconds/60)+' min ':'')+(seconds%60)+' s';
    }
    const value=Math.round(n);
    return value===0?'Prévu':(value>0?'+':'−')+Math.abs(value)+' min';
  }
  const panel=createTripPanel({$,el,map,clock,short,color,quayAt,notice,incidents,
    locate:()=>locate(false),
    returnStop:step=>{selectStop(step.from);chooseQuay(step.platform,step.number?step:null)}
  });
  let timeout;
  function notice(text) {
    $('message').textContent=text;
    $('message').hidden=false;
    clearTimeout(timeout);
    timeout=setTimeout(()=>{$('message').hidden=true},4300);
  }
  function hideSearch() {
    $('suggestions').hidden=$('options').hidden=true;
  }
  function close() {
    mobile.reset();
    panel.reset();
    panel.clearResults();
    hideSearch();
    $('search').value='';
    $('planner').hidden=$('details').hidden=true;
    choice=board=null;
    ride.reset();
    $('tracking').hidden=true;
    $('details').classList.remove('vehicle-sheet');
    stopFollowing();
    tripToken++;
    map.highlight(null);
    for(const m of markers.values()) m.classList.remove('selected');
  }
  let manual=false;
  let zoneTimer;
  $('map').addEventListener('manualview',()=>{
    manual=true;
    clearTimeout(zoneTimer);
    zoneTimer=setTimeout(()=>{
      if(loadingRoutes) prioritize(byZone(wantedRoutes()));
      if(manual && !choice && !panel.open && mode!=='near') remember('view',map.view());
    },160);
  });
  function updatePicker() {
    const text=$('lineSearch').value.trim().toUpperCase();
    let count=0;
    for(const b of $('lines').children) {
      const n=b.dataset.line;
      const all=n==='all';
      const entry=entries.find(e=>e.number===n);
      b.hidden=all?editing:!(n.includes(text) && (editing || text || matchesMode(entry)));
      const favorite=favorites.has(n);
      if(!all && !b.hidden) count++;
      b.classList.toggle('favorite',favorite);
      b.setAttribute('aria-pressed',String(editing?favorite:all?!filter && mode==='all':filter?.number===n));
      b.setAttribute('aria-label',all?'Toutes les lignes':editing?
        (favorite?'Retirer la ligne '+n+' des favoris':'Ajouter la ligne '+n+' aux favoris'):
        'Ligne '+n+(favorite?' · favorite':''));
    }
    $('editFavorites').textContent=editing?'Terminé':'Gérer les favoris';
    $('editFavorites').setAttribute('aria-pressed',String(editing));
    $('lineModes').hidden=editing;
    for(const b of $('lineModes').children) b.setAttribute('aria-pressed',String(mode===b.dataset.mode));
    $('lineHint').textContent=!count?'Aucune ligne trouvée.':editing?'Touchez un numéro pour ajouter ou retirer une étoile.':
      mode==='near'?'Véhicules et arrêts à moins de 1 km.':'';
    $('lineHint').hidden=!$('lineHint').textContent;
    mobile.filter(filter,labels[mode]);
  }
  async function selectRoute(route,scope='all',save=true) {
    manual=false;
    close();
    pool.clear();
    filter=route;
    mode=scope;
    nearRequested=false;
    editing=false;
    $('lineSearch').value='';
    updatePicker();
    if(save) {
      persist();
      remember('view',null);
    }
    const token=++viewToken;
    const wanted=wantedRoutes();
    loadingRoutes=wanted.some(e=>!e.ready);
    map.setRoutes(visible());
    if(token===1 && !query && map.restore(preferences('view',null))) manual=true;
    if(mode==='near' && position) map.focus(position,.2);
    render();
    if(!loadingRoutes) return;
    let queued=false;
    await load(byZone(wanted),()=>{
      if(queued || token!==viewToken) return;
      queued=true;
      requestAnimationFrame(()=>{
        queued=false;
        if(token!==viewToken || !loadingRoutes) return;
        map.setRoutes(visible(),false);
        render();
      });
    });
    if(token!==viewToken) return;
    loadingRoutes=false;
    if(wanted.some(e=>!e.ready)) notice('Horaires incomplets. Sélectionnez de nouveau la ligne pour réessayer.');
    map.setRoutes(visible(),mode!=='near' && !choice && !panel.open && !position && !manual);
    render();
  }
  function editFavorites() {
    editing=!editing;
    $('lineSearch').value='';
    if(!editing && mode==='favorites') {
      selectRoute(null,favorites.size?'favorites':'all');
      return;
    }
    updatePicker();
  }
  $('editFavorites').onclick=editFavorites;
  $('lineSearch').oninput=updatePicker;
  $('lineSearch').onkeydown=e=>{
    if(e.key==='Enter') {
      const buttons=[...$('lines').children].filter(b=>!b.hidden && b.dataset.line!=='all');
      const exact=buttons.find(b=>b.dataset.line===e.target.value.trim().toUpperCase());
      (exact || (buttons.length===1?buttons[0]:null))?.click();
    }
  };
  for(const b of $('lineModes').children) b.onclick=()=>{
    const scope=b.dataset.mode;
    if(mode===scope) {selectRoute(null);return}
    if(scope==='favorites' && !favorites.size) {editFavorites();return}
    if(scope==='near' && !position) {
      if(!navigator.geolocation) {notice('Localisation indisponible.');return}
      nearRequested=true;
      locate(true);
      return;
    }
    selectRoute(null,scope);
  };
  for(const r of [null,...entries]) {
    const b=el('button',r?.number||'Toutes');
    b.dataset.line=r?.number||'all';
    b.style.setProperty('--color',r?.color||'#235c62');
    b.onclick=()=>{
      if(editing && r) {
        if(favorites.has(r.number)) favorites.delete(r.number); else favorites.add(r.number);
        persist();
        updatePicker();
      } else selectRoute(r);
    };
    $('lines').append(b);
  }
  function heading(name,subtitle,number) {
    const box=el('div',null,'heading');
    if(number) box.append(badge(number));
    const text=el('div');
    text.append(el('h2',name),el('div',subtitle,'sub'));
    box.append(text);
    $('selection').replaceChildren(box);
  }
  function quayAt(stop,code) {
    return code && stop?.quays.find(q=>q.code===String(code).trim());
  }
  function chooseQuay(code,departure=null) {
    const stop=choice?.stop;
    if(!stop) return;
    const q=quayAt(stop,code);
    choice.quay=q?.code;
    choice.departure=departure;
    const hint=$('quayHint');
    hint.textContent=q ? 'Quai '+q.code+(departure?' · '+departure.number+' vers '+short(departure.destination):'') :
      code?'Quai '+code+' annoncé, emplacement indisponible.':'Quai à vérifier sur place.';
    hint.hidden=false;
    const guide=$('guideHere');
    guide.hidden=!q;
    guide.textContent=q?'Me guider au quai '+q.code:'';
    guide.onclick=()=>{
      const step={...departure,from:stop,platform:q.code,mode:departure?.mode||'Bus',start:departure?.when};
      choice=null;board=null;loading=false;
      map.highlight(null);
      panel.startGuide(step,true);
    };
    for(const button of $('rows').querySelectorAll('button')) {
      button.setAttribute('aria-pressed',String(button.dataset.code===q?.code));
    }
    $('details').scrollTop=0;
    if(q) mobile.revealMap($('details'));
    map.showQuay(q?.code);
  }
  function row(name,at,delay,quai,number,departure) {
    const box=el('div',null,'board-row');
    if(number) box.append(badge(number));
    const label=el('div',name);
    const stop=departure?.stop || choice?.stop;
    const q=quayAt(stop,quai);
    if(q) {
      const button=el('button','Quai '+q.code,'quay-link');
      button.dataset.code=q.code;
      button.setAttribute('aria-label','Voir le quai '+q.code+' · '+name+' à '+at);
      button.setAttribute('aria-pressed',String(choice?.quay===q.code));
      button.onclick=()=>{
        if(departure.stop) selectStop(stop);
        chooseQuay(q.code,departure);
      };
      label.append(button);
    } else if(quai) label.append(el('div','Quai '+quai+' · hors plan','sub'));
    if(departure?.usual) label.append(el('div','Départ habituel vers '+departure.usual,'sub'));
    const right=el('div',null,'times');
    right.append(el('b',at),el('small',delta(delay),delay>0?'late':''));
    box.append(label,right);
    $('rows').append(box);
  }
  const followButton=$('followVehicle');
  const ride=createRidePanel({$,el,short,time,badge,entries,routes,load,incidents,notice,render,
    follow:()=>{if(!choice.follow) followButton.click()}});

  function stopFollowing() {
    if(choice) choice.follow=false;
    map.stopTracking();
    $('details').classList.remove('following');
    followButton.setAttribute('aria-pressed','false');
    followButton.textContent='Suivre';
  }
  $('map').addEventListener('manualview',stopFollowing);
  followButton.onclick=()=>{
    if(!choice?.key || choice.follow) {stopFollowing();return}
    const bus=active.find(v=>v.run.key===choice.key);
    if(!bus) return;
    mobile.revealMap($('details'));
    choice.follow=true;
    followButton.setAttribute('aria-pressed','true');
    followButton.textContent='Arrêter le suivi';
    $('details').classList.add('following');
    $('details').scrollTop=0;
    map.track(bus);
  };
  function selectBus(key) {
    close();
    choice={key};
    $('details').classList.add('vehicle-sheet');
    $('details').hidden=false;
    $('details').scrollTop=0;
    render();
    const bus=active.find(b=>b.run.key===key);
    if(bus) map.fit();
  }
  function showBus(bus,roads,model,live,now) {
    const {route,run,next,waiting}=bus;
    const stop=i=>route.stops[run.pattern.ids[i]];
    const name=i=>short(stop(i).name);
    const arrivals=estimateCalls(bus,minute,roads,model,archive);
    choice.ended=null;
    ride.update(bus,arrivals,live,minute,now);
    const until=arrivals[next]-(minute-run.shift)*60;
    choice.minutes=rideCountdown(until,choice.next===next?choice.minutes:null);
    choice.next=next;
    const eta=i=>'≈ '+time(Math.round(arrivals[i]/60)+run.shift);
    const countdown=choice.minutes?'Dans '+choice.minutes+' min':'< 1 min';
    const past=Array.from({length:next},(_,i)=>{
      const call=pastCall(run,i,minute);
      if(!call) return '—';
      const stamp=time(call.seconds/60+run.shift)+':'+String(call.seconds%60).padStart(2,'0');
      return (call.confirmed?'':'≈ ')+stamp;
    });
    const signature=JSON.stringify([next,waiting,ride.target,countdown,past,arrivals.map((_,i)=>eta(i)),incidents.skips(run.key)]);
    if(choice.signature===signature) return;
    choice.signature=signature;
    $('tracking').hidden=false;
    $('details').style.setProperty('--line',route.color);
    heading('Vers '+short(run.headsign),ride.destination?'Mon trajet':waiting?'À l’arrêt · '+name(next-1):(route.mode||'Bus')+' '+route.number,route.number);
    const station=stations.get(stop(next).name);
    const card=el(station?'button':'div',null,'next-call');
    if(station) {
      card.onclick=()=>selectStop(station);
      card.setAttribute('aria-label','Prochain arrêt · '+name(next)+' · '+countdown+' · '+eta(next)+' · Voir les départs');
    }
    const focused=document.activeElement;
    const focusKey=focused?.dataset.call;
    card.append(el('small','Prochain arrêt'),el('strong',name(next)),el('span',countdown+' · '+eta(next)));
    $('tracking').querySelector('.next-call')?.remove();
    $('tracking').prepend(card);
    const rows=$('rows');
    const expanded=rows.querySelector('details')?.open;
    const history=el('details',null,'past-calls');
    history.open=!!expanded;
    const toggle=el('summary','Arrêts passés');
    toggle.dataset.call='history';
    const latest=el('span',null,'last-call');
    latest.append(el('span',name(next-1)),el('b',past.at(-1)));
    toggle.append(latest);
    const legend='≈ Heure estimée'+(past.includes('—')?' · — Heure inconnue':'');
    history.append(toggle,el('div',legend,'sub'));
    function callRow(i,stamp) {
      const station=stations.get(stop(i).name);
      const skipped=incidents.misses(run.key,i);
      const row=el(station && !skipped?'button':'div',null,'call-row');
      row.dataset.call=i;
      row.append(el('span',name(i)),el('b',skipped?'Non desservi':stamp));
      if(station && !skipped) row.onclick=()=>selectStop(station);
      return row;
    }
    for(let i=next-1;i>=0;i--) history.append(callRow(i,past[i]));
    rows.replaceChildren(history);
    for(let i=next+1;i<run.times.length;i++) rows.append(callRow(i,eta(i)));
    $('note').textContent='≈ Heure estimée';
    if(focused?.classList.contains('next-call')) card.focus({preventScroll:true});
    else if(focusKey) rows.querySelector('[data-call="'+focusKey+'"]')?.focus({preventScroll:true});
  }
  function readLive() {
    const live=stream?.tick(enabled,panel.watch||choice?.stop?.id||(choice?.key?'@'+choice.key:''),navigator.onLine);
    incidents.read(live);
    return live;
  }
  // En file://, le tableau complémentaire est demandé directement.
  async function refreshBoard(stop) {
    if(!online() || loading || Date.now()-boardAt<30000) return;
    const token=choice;
    loading=true;
    boardAt=Date.now();
    try {
      const result=await journeys.board(stop);
      if(token===choice) board=result;
    } catch {
      if(token===choice) board=null;
    } finally {
      if(token===choice) {loading=false;if(!document.hidden) showBoard(stop)}
    }
  }
  function showBoard(stop,live) {
    const current=Date.now();
    const supplemental=live?live.board:(enabled && board?{at:boardAt,rows:board}:null);
    const extra=supplemental && current-supplemental.at<90000?supplemental:null;
    const local=extra?[]:routes.flatMap(r=>r.schedule.departures(r.runs,stop.name,minute)
      .filter(d=>!incidents.blocked(d.run.key,d.index,stop.name)).slice(0,6).map(d=>({
        mode:r.mode||'Bus',number:r.number,operator:'TPG',key:d.run.key,index:d.index,
        plannedMinute:r.trips[d.run.id].times[d.index][1],destination:d.run.headsign,
        platform:d.run.platforms?.[d.index]||d.stop.platform,
        at:current+(d.at-minute)*60000,delay:d.run.changes?.[d.index][1]
      }))).sort((a,b)=>a.at-b.at);
    const fresh=live?mergeNationalBoard(routes,live,stop.name,current,local):extra;
    const departures=[];
    for(const d of fresh?.rows||local) {
      if(d.at<current-30000) continue;
      const key=d.key || (d.trip?.id && d.trip.date ? d.trip.id+'/'+d.trip.date : null);
      const r=key && routes.find(r=>r.number===d.number);
      const run=r?.runs[r.window?.index.get(key)];
      let {platform,index}=d,usual;
      if(run && index==null && Number.isFinite(d.planned)) {
        const planned=clock.serviceMinute(d.planned,run.serviceDate);
        const i=run.pattern.ids.findIndex((id,i)=>r.stops[id].name===stop.name &&
          r.trips[run.id].times[i][1]===planned);
        if(i>=0) index=i;
      }
      if(incidents.blocked(key,index,stop.name)) continue;
      if(run && index!=null && !platform) platform=run.platforms?.[index] || r.stops[run.pattern.ids[index]].platform;
      if(run && index===0 && !run.changes?.[0]?.[1] && !d.delay && d.operator==='TPG') {
        const prior=originHistory(r,run,archive);
        if(prior?.[0]>=60) usual=time(Math.round(run.times[0][1]+prior[0]/60));
      }
      departures.push({...d,key,index,platform,usual,when:journeys.hhmm(d.at)});
      if(departures.length===18) break;
    }
    const signature=JSON.stringify(departures.map(d=>[d.number,d.key,d.index,d.planned,d.destination,d.when,d.delay,d.platform,d.usual]));
    if(choice.signature!==signature) {
      choice.signature=signature;
      $('rows').replaceChildren();
      for(const d of departures) row(short(d.destination),d.when,d.delay,d.platform,d.number,d);
      const selected=choice.departure;
      const revised=fresh && selected?.key && departures.find(d=>clock.sameDeparture(selected,d));
      if(selected && incidents.blocked(selected.key,selected.index,stop.name)) {
        chooseQuay(null);
        notice('Ce départ n’est plus disponible.');
      } else if(revised && String(revised.platform||'').trim()!==(choice.quay||'')) {
        chooseQuay(revised.platform,revised);
        notice('Changement de quai · '+(revised.platform||'à vérifier sur place'));
      }
    }
    if(choice.loading) {$('note').textContent='Chargement des horaires…';return}
    if(choice.missing) {$('note').textContent='Horaires partiels · certaines lignes sont indisponibles.';return}
    const updated=extra || departures.some(d=>d.source==='gtfs-rt');
    $('note').textContent=loading?'Actualisation des départs…':updated?
      (departures.length?'Départs actualisés à '+clock.now(fresh.at).slice(11):'Aucun départ annoncé.') :
      (departures.length?'Départs locaux · bus et trams de la carte.':'Aucun départ local disponible. Les autres lignes nécessitent Internet.');
  }
  function selectStop(stop) {
    $('search').blur();
    close();
    choice={stop};
    boardAt=0;
    loading=false;
    $('details').hidden=false;
    $('details').scrollTop=0;
    heading(short(stop.name),stop.name.split(', ')[0]+' · Prochains départs');
    library.visit(stop);
    $('selection').querySelector('.heading').append(library.star(stop));
    const actions=el('div',null,'actions');
    for(const [id,label] of [['from','Partir d’ici'],['to','Aller ici']]) {
      const button=el('button',label);
      button.onclick=()=>openPlanner(id,stop);
      actions.append(button);
    }
    const hint=el('div','Touchez le quai de votre départ pour le situer.','sub');
    hint.id='quayHint';
    hint.hidden=!stop.quays.length;
    const guide=el('button',null,'walk-action');
    guide.id='guideHere';guide.hidden=true;
    $('selection').append(actions,hint,guide);
    const missing=entries.filter(e=>!e.ready && e.stops.includes(stop.name));
    choice.loading=missing.length>0;
    if(!stream) refreshBoard(stop);
    showBoard(stop,readLive());
    map.highlight(stop,routes);
    if(missing.length) {
      const selected=choice;
      load(missing).then(()=>{
        if(choice!==selected) return;
        choice.loading=false;
        choice.missing=missing.some(e=>!e.ready);
        render();
        map.updateStopLinks(stop,routes);
      });
    }
    if(!map.contains(stop.xy)) notice('Cet arrêt se trouve hors du plan détaillé.');
  }
  function paintVehicle(bus) {
    const {run,route,next,bearing}=bus;
    const b=markers.get(run.key)||marker(bus);
    b.dataset.confidence=Date.now()-run.received>=65000?'faible':'moyenne';
    b.classList.toggle('selected',choice?.key===run.key);
    b.setAttribute('aria-pressed',String(choice?.key===run.key));
    b.classList.toggle('waiting',bus.waiting);
    // Traverser ±π par le chemin le plus court, sans tour complet.
    const previous=b.heading??bearing;
    b.heading=previous+Math.atan2(Math.sin(bearing-previous),Math.cos(bearing-previous));
    b.style.setProperty('--heading',b.heading+'rad');
    b.style.setProperty('--radius',(18+12*Math.max(0,Math.sin(bearing))**5)+'px');
    b.title=bus.description=(route.mode||'Bus')+' '+route.number+' vers '+short(run.headsign)+
      ' · Prochain arrêt · '+short(route.stops[run.pattern.ids[next]].name);
    b.setAttribute('aria-label',b.title);
    bus.button=b;
  }
  function marker(bus) {
    const b=el('button',null,'marker');
    b.innerHTML='<span class="vehicle-glyph bus" aria-hidden="true"><span class="vehicle-body"></span><span class="vehicle-feet"></span></span><span class="vehicle-number"></span><span class="bearing" aria-hidden="true"></span>';
    if(bus.route.mode==='Tram') {
      const glyph=b.querySelector('.vehicle-glyph');
      glyph.classList.replace('bus','tram');
      glyph.append(el('span',null,'vehicle-roof'));
    }
    b.querySelector('.vehicle-number').textContent=bus.route.number;
    b.style.setProperty('--vehicle-color',bus.route.color);
    b.dataset.direction=bus.run.direction;
    b.dataset.line=bus.route.number;
    b.onclick=()=>b.groupPoint?map.focus(b.groupPoint,.36):selectBus(bus.run.key);
    $('buses').append(b);
    markers.set(bus.run.key,b);
    return b;
  }
  // Un échantillon par ligne affichée toutes les 30 s, sans identifiant de course.
  const samples=new Map();
  let coverageSignature='';
  function updateCoverage(now,sharedLive) {
    const section=$('lineCoverage');
    section.hidden=!sharedLive;
    if(!sharedLive) return;
    const keys=new Set(active.map(v=>v.run.key));
    const rows=[];
    for(const {number,current} of visible()) {
      const count={direct:0,total:0};
      for(const run of current) {
        if(keys.has(run.key)) count.direct++;
        else if(run.cancelled || run.begin>minute || run.finish<=minute) continue;
        count.total++;
      }
      if(!count.total) continue;
      const history=samples.get(number)||[];
      while(history.length && now-history[0].at>=900000) history.shift();
      if(!history.length || now-history.at(-1).at>=30000) history.push({at:now,...count});
      samples.set(number,history);
      const direct=history.reduce((sum,r)=>sum+r.direct,0);
      const total=history.reduce((sum,r)=>sum+r.total,0);
      rows.push([number,count.direct+' / '+count.total,Math.round(100*direct/total)+' %']);
    }
    section.hidden=!rows.length;
    const signature=JSON.stringify(rows);
    if(coverageSignature===signature) return;
    coverageSignature=signature;
    $('coverageRows').replaceChildren(...rows.map(([number,current,average])=>{
      const row=el('div');
      row.append(badge(number),el('span',current),el('b',average));
      return row;
    }));
  }
  // La liste complète reste disponible pour la recherche de trajets.
  // Seule la fenêtre active est recalculée pour le dessin de la carte.
  const byKey=new Map();
  function displayRuns(r,live,model,roads,now) {
    const normal=r.window.at(minute);
    // En file:// les prévisions sont conservées dans le cache local de la ligne.
    if(!stream && enabled) for(const key of r.feed.keys()) {
      const run=r.planned[r.window.index.get(key)];
      if(run && !normal.includes(run)) r.extra.push(run);
    }
    const planned=r.extra.length?normal.concat(r.extra):normal;
    const state=live ? {runs:planned.map(run=>r.shared(run,live.trips.get(run.key),minute,now))} :
      enabled && !stream ? r.feed.read(planned,minute,'',online(),requireEstimate,choice?.key) : {runs:planned};
    if(r.runs===r.planned) r.runs=r.planned.slice();
    for(const i of r.adjusted) r.runs[i]=r.planned[i];
    r.adjusted=[];
    r.current=state.runs.map(run=>{
      if(model?.stats[r.number] && run.source!=='gtfs-rt' && run.begin<=minute && minute<run.finish)
        run=fillGaps(r,run,roads,model);
      const i=r.window.index.get(run.key);
      if(run!==r.planned[i]) {r.runs[i]=run;r.adjusted.push(i)}
      return run;
    });
    return state.loading;
  }
  let nextPriority=0;
  function prioritizeLive(now,shown) {
    if(!stream || !online() || now<nextPriority) return;
    nextPriority=now+2000;
    const [x,y,w,h]=map.zone();
    const distances=new Map();
    for(const {route,xy} of active) {
      const dx=Math.abs(xy[0]-x),dy=Math.abs(xy[1]-y);
      if(dx>w || dy>h) continue;
      distances.set(route.number,Math.min(distances.get(route.number)??Infinity,Math.hypot(dx,dy)));
    }
    const numbers=shown.map(r=>r.number);
    const preferred=numbers.filter(n=>favorites.has(n) || n===filter?.number).slice(0,4);
    // En cas de lacune, une ligne sans véhicule affiché doit aussi pouvoir
    // être priorisée à partir des arrêts desservis dans la zone visible.
    for(const n of numbers) if(!distances.has(n)) {
      for(const [u,v] of stationPoints.get(n)) {
        if(Math.abs(u-x)>w || Math.abs(v-y)>h) continue;
        distances.set(n,Math.min(distances.get(n)??Infinity,Math.hypot(u-x,v-y)));
      }
    }
    const local=[...distances.keys()].filter(n=>!preferred.includes(n))
      .sort((a,b)=>distances.get(a)-distances.get(b)).slice(0,4);
    stream.hint([...preferred,...local].sort());
  }
  function render() {
    const value=clock.now(),today=value.slice(0,10);
    minute=Number(value.slice(11,13))*60+Number(value.slice(14,16))+Number(value.slice(17))/60;
    if(date!==today) byKey.clear();
    date=today;
    for(const r of routes) {
      if(r.day!==today) {
        r.day=today;
        r.planned=r.runs=date>=clock.start && date<=clock.end?r.schedule.day(date,null):[];
        r.window=serviceWindow(r.planned);
        r.adjusted=[];
        for(const run of r.planned) byKey.set(run.key,{r,run});
      }
    }
    const shown=visible(),shownSet=new Set(shown);
    if(online()) requireEstimate=true;
    // Une fiche ou une correspondance peut desservir une ligne masquée.
    if(stream) {
      const stop=choice?.stop?.name||ride.destination;
      const wanted=new Set(wantedRoutes());
      const scope=panel.open || !$('planner').hidden || wanted.size===entries.length?[]:
        entries.filter(e=>wanted.has(e) || (stop && e.stops.includes(stop)) ||
          (!$('suggestions').hidden && e.stops.some(library.pinned))).map(e=>e.number);
      stream.filter(scope);
    }
    const roadsEnabled=enabled && (stream || navigator.onLine) && $('traffic').checked;
    const live=readLive();
    if(live?.archive && (!archive || live.archive.dates.at(-1)>=archive.dates.at(-1))) archive=live.archive;
    panel.revise(live?.board);
    if(live && document.hidden) return;
    if(!stream && roadsEnabled) traffic.refresh();
    const roads=roadsEnabled?(live?live.traffic:traffic.current()):null;
    const model=enabled && live?.model && live.model.slot===travelSlot(date,minute)?live.model:null;
    const sharedLive=enabled && live?.available;
    for(const r of routes) if(!shownSet.has(r)) r.runs=r.planned;
    for(const r of routes) r.extra=[];
    // Garder aussi une course fortement retardée hors fenêtre.
    if(sharedLive) for(const key of live.trips.keys()) {
      const entry=byKey.get(key);
      if(!entry) continue;
      const {r,run}=entry,k=Math.floor(minute/5);
      if(r.extra && (k<Math.floor((run.begin-6)/5) || k>Math.floor((run.finish+12)/5))) r.extra.push(run);
    }
    const fallback=enabled && live && !sharedLive;
    // Quand le direct se coupe, ne pas laisser une simulation horaire
    // reprendre le même pictogramme au-delà du dernier repère.
    const interrupted=fallback && (live.lastData>0 || (requireEstimate && !live.connecting));
    const now=Date.now();
    $('historyStatus').hidden=!model;
    if(model) {
      const count=Object.values(model.stats).reduce((sum,stats)=>sum+Object.keys(stats).length,0);
      $('historyStatus').textContent=count ?
        'Durées habituelles disponibles sur '+count+(count===1?' tronçon':' tronçons')+' à cette heure. Elles aident à estimer les passages manquants.' :
        (model.lastSample?'Apprentissage en cours.':'En attente de la première collecte.')+' Il faut cinq prévisions comparables par tronçon.';
    }
    if(choice?.stop && !stream) refreshBoard(choice.stop);
    // Alterner la priorité entre lignes quand la limite de requêtes est atteinte.
    const first=shown.length?turn++%shown.length:0;
    const ordered=[...shown.slice(first),...shown.slice(0,first)];
    active=[];
    let pending=false;
    for(const r of ordered) {
      if(displayRuns(r,sharedLive?live:null,model,roads,now)) pending=true;
      if(document.hidden || !sharedLive || live.editionMismatch) continue;
      for(const run of r.current) {
        const pos=reportedPosition(r,run,minute,now);
        if(pos && mode==='near' && position && choice?.key!==run.key &&
          Math.hypot(pos.xy[0]-position[0],pos.xy[1]-position[1])>1000) continue;
        if(pos && !incidents.misses(run.key,pos.next) && !incidents.misses(run.key,pos.next-1)) active.push({...pos,route:r});
      }
    }
    if(document.hidden) return;
    incidentList.update(live,shown,minute);
    if(!$('suggestions').hidden || !$('options').hidden) {
      for(const summary of document.querySelectorAll('.favorite-times')) summary.refresh(live);
    }
    prioritizeLive(now,shown);
    map.setTraffic(roads);
    $('roadLegend').hidden=!roads?.roads.length;
    const at=roads?clock.now(new Date(roads.timestamp)).slice(11,16):'';
    $('roadTime').textContent=at;
    $('roadStatus').textContent=!$('traffic').checked?'Trafic désactivé.':!online() && !roads?'Connexion et prévisions requises.':
      !roads?'Aucune mesure récente disponible.':'Mesures de '+at+' · '+Object.keys(roads.flow).length+
        ' tronçons fluides exploitables · '+roads.roads.length+' ralentis ou denses.';
    active.sort((a,b)=>a.run.key.localeCompare(b.run.key));
    const covered=active.length;
    updateCoverage(now,sharedLive && mode!=='near');
    $('info').classList.toggle('connected',online() && covered>0);
    $('feedLabel').textContent=!navigator.onLine?'Hors ligne':!enabled?'Horaires':
      live?.reconnecting && covered?'Reconnexion…':covered?'Prévisions':
      interrupted?'Direct interrompu':live?.connecting || pending?'Connexion…':'Infos limitées';
    $('coverage').textContent=covered?
      covered+(covered===1?' véhicule placé':' véhicules placés')+' à partir des prévisions GTFS-RT.':
      'Aucune position disponible. Les horaires restent consultables aux arrêts.';
    if(live?.reconnecting && covered) $('coverage').textContent+=' La carte utilise les dernières prévisions encore valides.';
    if(online() && live?.editionMismatch) $('coverage').textContent+=' Les horaires et le flux national sont de versions différentes.';
    const trams=active.filter(v=>v.route.mode==='Tram').length;
    $('count').textContent=covered?[trams<covered?(covered-trams)+' bus':'',
      trams?trams+' tram'+(trams>1?'s':''):''].filter(Boolean).join(' · '):
      !enabled?'Horaires seuls':fallback && live.connecting?'Chargement':'Positions indisponibles';
    $('positionLabel').textContent=covered?' · Positions estimées':fallback && live.connecting?' · Connexion…':' · Horaires aux arrêts';
    if(loadingRoutes) {
      $('count').textContent='Chargement des lignes…';
      $('positionLabel').textContent='';
    } else if(!shown.length) {
      $('count').textContent='Horaires indisponibles';
      $('positionLabel').textContent='';
    }
    if(date<clock.start || date>clock.end) $('count').textContent='Horaires à renouveler';
    const visibleKeys=new Set(active.map(v=>v.run.key));
    for(const [key,b] of markers) if(!visibleKeys.has(key)) {b.remove();markers.delete(key)}
    for(const bus of active) bus.button=markers.get(bus.run.key);
    const bus=choice?.key && active.find(b=>b.run.key===choice.key);
    if(bus) {
      showBus(bus,roads,model,live,now);
      bus.target=ride.target;
    } else if(choice?.key) {
      const entry=byKey.get(choice.key);
      const run=entry?.r.current?.find(r=>r.key===choice.key);
      const status=live?.editionMismatch?'paused':rideStatus(run,minute,now);
      if(choice.signature && entry) heading('Vers '+short(entry.run.headsign),
        (entry.r.mode||'Bus')+' '+entry.r.number,entry.r.number);
      choice.signature=null;
      choice.minutes=null;
      if(status!=='paused' && choice.ended!==status) {
        choice.ended=status;
        stopFollowing();
      }
      ride.pause(choice.ended||status,choice.key);
    } else if(choice?.stop) showBoard(choice.stop,live);
    map.update(active,choice?.key,!!bus && choice.follow,mode==='near');
  }
  function openPlanner(id,stop) {
    close();
    stream?.filter([]);
    $('planner').hidden=false;
    $('planner').scrollTop=0;
    if(id) $(id).value=stop.name;
    const input=id==='from'?$('to'):$('from');
    nearby();
    input.focus();
    input.select();
  }
  function nearby() {
    const b=$('nearby');
    b.hidden=!position || !!$('from').value;
    if(b.hidden) return;
    const closest=journeys.search('',position)[0];
    b.textContent='Près de moi · '+short(closest.stop.name)+' · '+Math.round(closest.distance)+' m';
    b.onclick=()=>{
      $('from').value=closest.stop.name;
      b.hidden=true;
      hideSearch();
      if(!$('to').value) $('to').focus();
    };
  }
  function matches(input) {
    const list=input.id==='search'?$('suggestions'):$('options');
    const text=input.value.trim();
    list.replaceChildren();
    list.hidden=false;
    let matches=!text && !position ?
      ['gare Cornavin','Genève-Aéroport, Terminal','Genève, Bel-Air','Genève, Rive'].map(name=>journeys.search(name)[0]) :
      journeys.search(text,position).slice(0,10);
    if(!text) matches=library.sections(matches);
    if(!matches.length) list.append(el('p','Aucun arrêt trouvé. Essayez un autre nom.','sub'));
    let group;
    for(const {stop,distance,pinned,title} of matches) {
      const section=title || (position?'Arrêts à proximité':'Arrêts principaux');
      if(!text && group!==section) {group=section;list.append(el('p',group,'sub'))}
      const b=el('button',stop.name,'choice');
      b.type='button';
      if(pinned) {
        const summary=el('small','Chargement…','favorite-times');
        b.append(summary);
        let lastRefresh=0,previousFrame,previousIncidents;
        summary.refresh=live=>{
          if(!b.isConnected || (lastRefresh && Date.now()-lastRefresh<15000 && previousFrame===live?.lastData &&
            previousIncidents===incidents.signature)) return;
          lastRefresh=Date.now();
          previousFrame=live?.lastData;
          previousIncidents=incidents.signature;
          const departures=routes.flatMap(r=>{
            const runs=r.runs===r.planned && live?.available?r.planned.map(run=>
              live.trips.has(run.key)?r.shared(run,live.trips.get(run.key),minute,lastRefresh):run):r.runs;
            return r.schedule.departures(runs,stop.name,minute)
              .filter(d=>!incidents.blocked(d.run.key,d.index,stop.name)).slice(0,2)
              .map(d=>({at:d.at,label:r.number+' · '+time(d.at),live:d.run.changes?.[d.index]?.[1]!=null}));
          });
          const next=departures.sort((a,b)=>a.at-b.at).slice(0,2);
          const source=next.every(d=>d.live)?'Prévisions':next.every(d=>!d.live)?'Horaires':'';
          summary.textContent=next.length?(source?source+' · ':'')+
            next.map(d=>d.label+(!source && d.live?' prévu':'')).join(' / '):'Aucun départ disponible';
        };
        const missing=entries.filter(e=>!e.ready && e.stops.includes(stop.name));
        if(missing.length) load(missing).then(()=>{if(b.isConnected) {lastRefresh=0;render()}});
        else queueMicrotask(()=>summary.refresh());
      }
      if(Number.isFinite(distance)) b.append(el('small',distance<1000?Math.round(distance)+' m':(distance/1000).toFixed(1)+' km'));
      b.onclick=()=>{
        if(input.id==='search') selectStop(stop);
        else {
          input.value=stop.name;
          tripToken++;
          panel.clearResults();
          nearby();
          list.hidden=true;
          const other=input.id==='from'?$('to'):$('from');
          if(!other.value) other.focus();
          else input.blur();
        }
      };
      b.onkeydown=e=>{
        if(e.key==='ArrowDown'||e.key==='ArrowUp') {
          e.preventDefault();
          const choices=[...list.querySelectorAll('button')];
          const target=choices.indexOf(b)+(e.key==='ArrowDown'?1:-1);
          if(target<0) input.focus();
          else choices[target]?.focus();
        }
      };
      list.append(b);
    }
  }
  for(const id of ['search','from','to']) {
    const input=$(id);
    input.onfocus=()=>{
      if(id==='search') {
        const value=input.value;
        close();
        input.value=value;
      }
      matches(input);
    };
    input.oninput=()=>{
      if(id==='from') nearby();
      tripToken++;
      panel.clearResults();
      matches(input);
    };
    input.onkeydown=e=>{
      const list=id==='search'?$('suggestions'):$('options');
      if(!list.hidden && ['Enter','ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const b=list.querySelector('button');
        if(e.key==='Enter') b?.click(); else b?.focus();
      }
    };
  }
  $('trip').onclick=()=>openPlanner();
  $('swap').onclick=()=>{
    [$('from').value,$('to').value]=[$('to').value,$('from').value];
    nearby();
    tripToken++;
    panel.clearResults();
    hideSearch();
  };
  $('journey').onsubmit=async e=>{
    e.preventDefault();
    hideSearch();
    const token=++tripToken;
    panel.clearResults();
    const result=$('results');
    const [from,to]=['from','to'].map(id=>{
      const input=$(id),value=input.value.trim();
      const known=stations.get(value);
      if(known) return known;
      const found=journeys.search(value);
      const exact=found.filter(s=>s.rank===0);
      const match=exact.length===1?exact[0]:found.length===1?found[0]:null;
      if(match) input.value=match.stop.name;
      return match?.stop;
    });
    nearby();
    if(!from || !to || from===to) {
      result.textContent='Sélectionnez deux arrêts différents dans les suggestions.';
      return;
    }
    result.textContent='Recherche des prochains trajets…';
    // Les correspondances annoncent elles-mêmes les lignes à dessiner.
    const loadSteps=async numbers=>{
      if(token!==tripToken) return;
      await load(entries.filter(e=>numbers.has(e.number)));
      if(token===tripToken) readLive();
    };
    let options,local=false;
    if(online()) {
      try {options=await journeys.connections(from,to,routes,geneva.grid,loadSteps)} catch {options=null}
    }
    if(token!==tripToken) return;
    if(!options?.length) {
      const direct=entries.filter(e=>!e.ready && e.stops.includes(from.name) && e.stops.includes(to.name));
      if(direct.length) {
        await load(direct);
        if(token!==tripToken) return;
      }
      if(direct.some(e=>!e.ready)) notice('Horaires partiels · certaines lignes sont indisponibles.');
      render();
      // Une ligne masquée peut conserver les retards du dernier affichage.
      // Recalculer ses départs à la demande, annulations comprises.
      if((filter || mode!=='all') && stream) {
        const now=Date.now();
        const live=readLive();
        const shown=new Set(visible());
        const candidates=routes.map(r=>shown.has(r) || !live.available?r:{...r,
          runs:r.planned.map(run=>r.shared(run,live.trips.get(run.key),minute,now))});
        options=journeys.direct(candidates,from,to,minute);
      } else options=journeys.direct(routes,from,to,minute);
      local=true;
    }
    result.replaceChildren();
    if(!options.length) {
      result.textContent=online()?'Aucun trajet trouvé pour ces arrêts.':'Aucun trajet direct. Les correspondances nécessitent Internet et les prévisions activées.';
      return;
    }
    panel.results(options,local);
  };
  function locate(explicit=false) {
    if(!navigator.geolocation) {
      panel.fix(null,Infinity,'Localisation indisponible');
      if(explicit) notice('Localisation indisponible dans ce navigateur.');
      return;
    }
    if(explicit) {
      close();
      if(position) {map.locate(position,true);return}
    }
    if(tracking!==null) navigator.geolocation.clearWatch(tracking);
    tracking=navigator.geolocation.watchPosition(({coords})=>{
      const point=gpsPoint(geneva.grid,coords.longitude,coords.latitude);
      if(!point || !map.locate(point,explicit)) {
        nearRequested=false;
        position=null;
        if(mode==='near') selectRoute(null);
        panel.fix(null,Infinity,'Position hors du plan');
        $('me').hidden=true;
        if(explicit) notice('Votre position est hors du plan de Genève.');
        explicit=false;
        return;
      }
      position=point;
      if(nearRequested) selectRoute(null,'near');
      panel.fix(point,coords.accuracy);
      if(!$('planner').hidden && !$('from').value) nearby();
      explicit=false;
      if(document.activeElement===$('search') && !$('search').value) matches($('search'));
    },error=>{
      nearRequested=false;
      if(error.code===1) {
        position=null;$('me').hidden=true;
        if(mode==='near') selectRoute(null);
      }
      panel.fix(null,Infinity,error.code===1?'Localisation refusée':'Position indisponible');
      if(explicit) notice(error.code===1?'Autorisez la localisation dans votre navigateur pour vous situer.':'Position indisponible. Réessayez dans un instant.');
    },{enableHighAccuracy:true,maximumAge:30000,timeout:12000});
  }
  $('locate').onclick=()=>panel.open?panel.recenter():locate(true);
  $('info').onclick=()=>$('about').showModal();
  $('traffic').onchange=()=>{
    if(!$('traffic').checked) traffic.clear();
    render();
  };
  $('feed').onclick=()=>{
    pool.clear();
    enabled=!enabled;
    if(!enabled && choice?.key) close();
    $('feed').textContent=enabled?'Passer aux horaires théoriques':'Activer les prévisions';
    $('about').close();
    boardAt=0;
    for(const route of routes) route.runs=route.planned;
    render();
  };
  document.querySelectorAll('.panel .close').forEach(b=>b.onclick=close);
  $('about').querySelector('.close').onclick=()=>$('about').close();
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !$('about').open && !$('incidents').open) {if(panel.open) panel.back();else close();document.activeElement.blur()}
  });
  document.addEventListener('pointerdown',e=>{
    if(!e.target.closest('#searchbar,#suggestions,#journey')) hideSearch();
    if(e.target.tagName==='CANVAS' && document.activeElement.tagName==='INPUT') document.activeElement.blur();
  });
  const resize=new ResizeObserver(()=>{
    const panel=document.querySelector('.panel:not([hidden])');
    document.documentElement.style.setProperty('--bottom',(panel?.offsetHeight||0)+'px');
  });
  resize.observe($('details'));
  resize.observe($('planner'));
  resize.observe($('preview'));
  window.addEventListener('offline',()=>pool.clear());
  window.addEventListener('online',()=>{
    if(!choice && !panel.open && $('planner').hidden && wantedRoutes().some(e=>!e.ready)) selectRoute(filter,mode,false);
  });
  for(const event of ['online','offline','pageshow']) window.addEventListener(event,render);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) render()});
  selectRoute(filter,mode,false);
  // Une nouvelle demande de permission attend une action explicite.
  navigator.permissions?.query({name:'geolocation'}).then(permission=>{
    if(permission.state==='granted' && tracking===null) locate();
  }).catch(()=>{});
  // La cadence visuelle est indépendante de la collecte mutualisée.
  cadence();
})();
