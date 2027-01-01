(() => {
  const $=id=>document.getElementById(id);
  const pool=createTripPool();
  const traffic=createTraffic();
  const {entries,routes,load,prioritize}=createCatalog(prepare);
  const clock=createClock(entries[0]),{time,short}=clock;
  const stream=/^https?:$/.test(location.protocol)?createLiveStream(entries[0].version,render):null;
  let archive=typeof genevaDurations==='undefined'?{version:'',dates:[],stats:{}}:genevaDurations;
  const journeys=createJourneys(geneva.stations,clock);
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
  const panel=createTripPanel({$,el,map,clock,short,color,quayAt,notice,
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
    hideSearch();
    $('search').value='';
    $('planner').hidden=$('details').hidden=true;
    choice=board=null;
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
    zoneTimer=setTimeout(()=>{if(loadingRoutes) prioritize(byZone(wantedRoutes()))},160);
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
  async function selectRoute(route,scope='all',remember=true) {
    manual=false;
    close();
    pool.clear();
    filter=route;
    mode=scope;
    nearRequested=false;
    editing=false;
    $('lineSearch').value='';
    updatePicker();
    if(remember) persist();
    const token=++viewToken;
    const wanted=wantedRoutes();
    loadingRoutes=wanted.some(e=>!e.ready);
    map.setRoutes(visible());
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
  function showBus(bus) {
    const {route,run,next,waiting}=bus;
    $('tracking').hidden=false;
    const age=Math.max(0,Math.floor((Date.now()-run.received)/1000));
    const unchanged=Math.floor((Date.now()-run.since)/60000);
    $('details').style.setProperty('--line',route.color);
    $('feedSource').textContent=run.source==='gtfs-rt'?'GTFS-RT':run.changes?'Transport API':'Horaires';
    $('freshness').textContent=Number.isFinite(age) ?
      'Relevé il y a '+age+' s'+(unchanged>=1?' · inchangé depuis '+unchanged+' min':'') : 'Simulation horaire';
    $('freshness').classList.toggle('old',age>=65 || unchanged>=2);
    heading((route.mode||'Bus')+' '+route.number,'Vers '+short(run.headsign),route.number);
    const names=i=>short(route.stops[run.pattern.ids[i]].name);
    $('details').classList.toggle('at-stop',waiting);
    const range=el('div',null,'segment');
    range.style.setProperty('--color',route.color);
    const explanation=el('div',null,'position-notes');
    const last=bus.live?.anchor??run.anchor;
    const past=last>=0 && last<next && run.times[last][1]+run.shift<=minute;
    if(past) {
      const start=run.times[last][1]+run.shift;
      const stamp=clock.stamp(start);
      range.append(el('small','Dernier départ probable · '+names(last)+' à '+stamp,'last-call'));
    } else {
      range.append(el('small',(waiting?'Arrêt estimé':'Tronçon estimé')+' · '+names(next-1),'last-call'));
    }
    if(run.changes) {
      explanation.append(el('small','Passage non confirmé par les TPG','confirmation'));
    }
    if(waiting && past) range.append(el('small','Arrêt estimé · '+names(next-1)));
    if(bus.live) {
      const length=route.segments[run.pattern.links[next-1]].lengths.at(-1);
      const progress=el('div',null,'leg-progress');
      progress.style.setProperty('--progress',Math.min(100,bus.live.d/length*100)+'%');
      range.append(progress);
    }
    // La position et l'heure du prochain arrêt partagent la même simulation.
    const arrival=bus.arrive+run.shift;
    const left=Math.max(0,Math.ceil((arrival-minute)*60));
    const eta=left<15?'imminente':left<60?'moins de 1 min':'environ '+Math.round(left/60)+' min';
    const {level,from,to}=bus.quality;
    const when=Math.round(arrival*6)*10;
    const stamp=time(when/60)+(when%60?':'+String(when%60).padStart(2,'0'):'');
    const call=el('div',null,'next-call');
    const estimate=level==='faible'?time(from)+' – '+time(to):(run.changes?'≈ ':'')+stamp;
    call.append(el('strong',names(next)),el('b',estimate));
    const label=bus.prior?'Arrivée estimée':run.changes?'Arrivée probable':'Arrivée théorique';
    const status='Confiance '+level+' · position estimée';
    const confidence=el('small',status,'confidence');
    confidence.dataset.level=level;
    range.append(el('small',label+(level==='faible'?'':' · '+eta),'arrival-label'),call,confidence);
    if(bus.profile?.adjustment) explanation.append(el('small','Trajet ajusté selon deux prévisions GTFS-RT concordantes.'));
    if(bus.prior) explanation.append(el('small','Départ ajusté de +'+bus.prior[0]+' s selon '+bus.prior[1]+' départs observés.'));
    if(bus.profile?.feedback) explanation.append(el('small','Estimation ajustée sur '+bus.profile.feedback[1]+' arrivées comparées.'));
    if(bus.live) {
      const tags=[];
      if(bus.trafficAdjusted) tags.push('Trafic ralenti');
      else if(bus.profile.fluid) tags.push('Trafic fluide');
      if(bus.profile.reserved>=.1) tags.push((route.mode==='Tram'?'Site propre':'Voie bus')+' sur ≈ '+Math.round(bus.profile.reserved*100)+' %');
      if(bus.profile.recent) tags.push('5 courses récentes');
      else if(bus.profile.cross) tags.push('Autres lignes sur ce tronçon');
      if(bus.profile.shift) tags.push('Départ ajusté de +'+bus.profile.shift+' s');
      if(bus.profile.rounded) tags.push('Départs arrondis à la minute');
      if(bus.profile.conflict) tags.push('Écart avec la prévision du réseau');
      if(tags.length) explanation.append(el('small',tags.join(' · ')));
    }
    if(!bus.live && bus.profile?.base) {
      const [seconds,count]=bus.profile.base;
      explanation.append(el('small','Durée médiane · '+seconds+' s sur '+count+' passages'));
    }
    if(!bus.live && bus.profile?.recent) explanation.append(el('small','Cinq courses récentes prises en compte'));
    if(!bus.live && bus.typical && !bus.profile?.recent) {
      const {minutes,count,slow}=bus.typical;
      const seconds=Math.round(minutes*60);
      const duration=seconds<60?seconds+' s':Math.floor(seconds/60)+' min'+(seconds%60?' '+seconds%60+' s':'');
      explanation.append(el('small',(slow?'Avec ralentissement':'Durée habituelle')+' · '+duration+' sur '+count+' prévisions'));
    }
    if(!bus.live && bus.profile?.fluid) explanation.append(el('small','Trafic fluide'));
    if(!bus.live && bus.trafficAdjusted) explanation.append(el('small','Estimation ajustée au trafic routier'));
    $('selection').append(range,explanation);
    const signature=JSON.stringify([next,waiting,!!bus.live,run.times,run.changes,run.platforms,
      bus.prior,run.received,run.interpolated,!!bus.profile?.base]);
    if(choice.signature===signature) return;
    choice.signature=signature;
    $('rows').replaceChildren();
    $('rows').append(el('div',bus.live?'Prévisions du réseau':run.changes?'Prochains passages':'Horaires théoriques','sub'));
    for(let i=waiting?next-1:next;i<Math.min(next+4,run.times.length);i++) {
      const stop=route.stops[run.pattern.ids[i]],field=i<next?1:0;
      row((field?'Départ · ':'')+short(stop.name),time(run.times[i][field]+run.shift),
        run.changes?.[i][field],run.platforms?.[i]||stop.platform,null,
        {stop:stations.get(stop.name),index:i,plannedMinute:route.trips[run.id].times[i][1],mode:route.mode||'Bus',number:route.number,destination:run.headsign,key:run.key});
      if(i>=next+3) $('rows').lastElementChild.classList.add('later-call');
    }
    const adjusted=run.changes?.[next-1][1] || run.changes?.[next][0];
    $('note').textContent=bus.prior?'Départ estimé selon les archives. Les heures du tableau restent théoriques.':bus.live?
      'Position simulée depuis le dernier départ probable. Les prévisions du réseau peuvent différer.':run.interpolated?'Heures manquantes estimées à partir des durées habituelles.':adjusted?'Prévisions reçues à '+clock.now(run.received).slice(11)+' · Position approximative.':
      bus.profile?.base?'Position estimée avec les durées observées.':'Position estimée selon l’horaire théorique sur ce tronçon.';
  }
  async function refreshBoard(stop) {
    if(stream) {
      const live=stream.tick(enabled,stop.id,navigator.onLine);
      const result=mergeNationalBoard(routes,live,stop.name,Date.now());
      board=result?.rows||null;
      boardAt=result?.at||0;
      return;
    }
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
  function showBoard(stop) {
    const current=Date.now();
    const fresh=online() && board && current-boardAt<90000;
    const local=fresh?[]:routes.flatMap(r=>r.schedule.departures(r.runs,stop.name,minute)
      .filter(d=>!d.run.cancelled).slice(0,6).map(d=>({
        mode:r.mode||'Bus',number:r.number,key:d.run.key,index:d.index,plannedMinute:r.trips[d.run.id].times[d.index][1],destination:d.run.headsign,platform:d.run.platforms?.[d.index]||d.stop.platform,
        at:current+(d.at-minute)*60000,delay:d.run.changes?.[d.index][1]
      }))).sort((a,b)=>a.at-b.at);
    const rows=fresh?board.filter(d=>d.at>=current-30000):local;
    const departures=rows.slice(0,18).map(d=>{
      const key=d.key || (d.trip?.id && d.trip.date ? d.trip.id+'/'+d.trip.date : null);
      let platform=d.platform,usual;
      if(key && (!platform || !d.delay)) {
        const r=routes.find(r=>r.number===d.number);
        const run=r?.runs[r.window?.index.get(key)];
        const index=run && (d.index??run.pattern.ids.findIndex((id,i)=>r.stops[id].name===stop.name &&
          (!Number.isFinite(d.planned) || r.trips[run.id].times[i][1]===
            clock.serviceMinute(d.planned,run.serviceDate))));
        if(index>=0 && !platform) platform=run.platforms?.[index] || r.stops[run.pattern.ids[index]].platform;
        if(index===0 && !run.changes?.[0]?.[1] && !d.delay && (!fresh || d.operator==='TPG')) {
          const prior=originHistory(r,run,archive);
          if(prior?.[0]>=60) usual=time(Math.round(run.times[0][1]+prior[0]/60));
        }
      }
      return {...d,key,platform,usual,when:journeys.hhmm(d.at)};
    });
    const signature=JSON.stringify(departures.map(d=>[d.number,d.key,d.index,d.planned,d.destination,d.when,d.delay,d.platform,d.usual]));
    if(choice.signature!==signature) {
      choice.signature=signature;
      $('rows').replaceChildren();
      for(const d of departures) row(short(d.destination),d.when,d.delay,d.platform,d.number,d);
      const selected=choice.departure;
      const revised=fresh && selected?.key && departures.find(d=>clock.sameDeparture(selected,d));
      if(revised && String(revised.platform||'').trim()!==(choice.quay||'')) {
        chooseQuay(revised.platform,revised);
        notice('Changement de quai · '+(revised.platform||'à vérifier sur place'));
      }
    }
    if(choice.loading) {$('note').textContent='Chargement des horaires…';return}
    if(choice.missing) {$('note').textContent='Horaires partiels · certaines lignes sont indisponibles.';return}
    $('note').textContent=loading?'Actualisation des départs…':fresh?
      (rows.length?'Départs actualisés à '+clock.now(boardAt).slice(11):'Aucun départ annoncé.') :
      (rows.length?'Départs locaux · bus et trams de la carte.':'Aucun départ local disponible. Les autres lignes nécessitent Internet.');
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
    refreshBoard(stop);
    showBoard(stop);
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
    bus.quality=positionQuality(bus,minute,Date.now());
    b.dataset.confidence=bus.quality.level;
    b.classList.toggle('selected',choice?.key===run.key);
    b.setAttribute('aria-pressed',String(choice?.key===run.key));
    b.classList.toggle('waiting',bus.waiting);
    // Traverser ±π par le chemin le plus court, sans tour complet.
    const previous=b.heading??bearing;
    b.heading=previous+Math.atan2(Math.sin(bearing-previous),Math.cos(bearing-previous));
    b.style.setProperty('--heading',b.heading+'rad');
    b.style.setProperty('--radius',(18+12*Math.max(0,Math.sin(bearing))**5)+'px');
    const arrival=bus.live?' vers '+time(bus.live.arrive+run.shift)+' · Arrivée simulée':
      ' à '+time(run.times[next][0]+run.shift)+' · '+delta(run.changes?.[next][0]);
    b.title=bus.description=(route.mode||'Bus')+' '+route.number+' vers '+short(run.headsign)+' · '+short(route.stops[run.pattern.ids[next]].name)+arrival;
    b.setAttribute('aria-label',b.title+' · Confiance '+bus.quality.level);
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
    const counts=new Map();
    for(const {route,run} of active) {
      if(!run.changes) continue;
      const row=counts.get(route.number)||{direct:0,total:0};
      row.total++;
      if(run.source==='gtfs-rt') row.direct++;
      counts.set(route.number,row);
    }
    const rows=[];
    for(const {number} of visible()) {
      const count=counts.get(number);
      if(!count) continue;
      const history=samples.get(number)||[];
      while(history.length && now-history[0].at>=900000) history.shift();
      if(!history.length || now-history.at(-1).at>=30000) history.push({at:now,...count});
      samples.set(number,history);
      const direct=history.reduce((sum,r)=>sum+r.direct,0);
      const total=history.reduce((sum,r)=>sum+r.total,0);
      rows.push([number,count.direct+' / '+count.total,Math.round(100*direct/total)+' %']);
    }
    section.hidden=!counts.size;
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
    const roadsEnabled=enabled && (stream || navigator.onLine) && $('traffic').checked;
    const live=stream?.tick(enabled,panel.watch||choice?.stop?.id||(choice?.key?'@'+choice.key:''),navigator.onLine);
    if(live?.archive && (!archive || live.archive.dates.at(-1)>=archive.dates.at(-1))) archive=live.archive;
    if(panel.open && online()) panel.revise(live?.board);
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
    if(choice?.stop) {
      if(live) {
        const result=mergeNationalBoard(routes,live,choice.stop.name,now);
        board=result?.rows||null;
        boardAt=result?.at||0;
      } else refreshBoard(choice.stop);
    }
    // Alterner la priorité entre lignes quand la limite de requêtes est atteinte.
    const first=shown.length?turn++%shown.length:0;
    const ordered=[...shown.slice(first),...shown.slice(0,first)];
    const previous=new Map(active.filter(v=>v.live).map(v=>[v.run.key,v.live.state]));
    active=[];
    let pending=false;
    for(const r of ordered) {
      if(displayRuns(r,sharedLive?live:null,model,roads,now)) pending=true;
      if(document.hidden || interrupted || (fallback && live.connecting)) continue;
      for(const run of r.current) {
        const pos=r.schedule.locate(run,minute,roads,model,archive,previous.get(run.key));
        if(pos && mode==='near' && position && choice?.key!==run.key &&
          Math.hypot(pos.xy[0]-position[0],pos.xy[1]-position[1])>1000) continue;
        if(pos) active.push({...pos,route:r});
      }
    }
    if(document.hidden) return;
    prioritizeLive(now,shown);
    map.setTraffic(roads);
    $('roadLegend').hidden=!roads?.roads.length;
    const at=roads?clock.now(new Date(roads.timestamp)).slice(11,16):'';
    $('roadTime').textContent=at;
    $('roadStatus').textContent=!$('traffic').checked?'Trafic désactivé.':!online() && !roads?'Connexion et prévisions requises.':
      !roads?'Aucune mesure récente disponible.':'Mesures de '+at+' · '+Object.keys(roads.flow).length+
        ' tronçons fluides exploitables · '+roads.roads.length+' ralentis ou denses.';
    active.sort((a,b)=>a.run.key.localeCompare(b.run.key));
    const uncertain=shown.reduce((n,r)=>n+r.current.filter(run=>run.departureUncertain && run.begin<=minute && minute<run.finish).length,0);
    const covered=active.filter(b=>b.run.changes).length;
    updateCoverage(now,sharedLive);
    $('info').classList.toggle('connected',online() && covered>0);
    $('feedLabel').textContent=!navigator.onLine?'Hors ligne':covered?'Prévisions':pending?'Connexion…':online()?'Infos limitées':'Horaires';
    $('coverage').textContent=enabled && requireEstimate ?
      covered+' véhicules avec des prévisions récentes, dont '+active.filter(v=>v.live).length+' suivis depuis un départ probable.':'Affichage selon les horaires théoriques.';
    if(uncertain) $('coverage').textContent+=' '+uncertain+(uncertain===1?' course en attente de données.':' courses en attente de données.');
    if(live && enabled) {
      const last=live.lastData?' Dernière prévision à '+clock.now(new Date(live.lastData)).slice(11)+'.':'';
      if(fallback) {
        $('feedLabel').textContent=!navigator.onLine?'Hors ligne':live.connecting?'Connexion…':'Horaires';
        $('coverage').textContent=live.connecting?'Chargement des prévisions…':'Horaires théoriques. Prévisions indisponibles.'+last;
      } else $('coverage').textContent+=last;
    }
    const trams=active.filter(v=>v.route.mode==='Tram').length;
    $('count').textContent=[trams<active.length||!trams?(active.length-trams)+' bus':'',
      trams?trams+' tram'+(trams>1?'s':''):''].filter(Boolean).join(' · ');
    if(live?.reconnecting && covered) {
      $('feedLabel').textContent=navigator.onLine?'Reconnexion…':'Hors ligne';
      $('coverage').textContent+=' La carte utilise les dernières prévisions encore valides.';
    }
    if(interrupted) {
      $('feedLabel').textContent='Direct interrompu';
      $('coverage').textContent='Positions masquées en attendant les prévisions. Les horaires restent disponibles aux arrêts.';
    }
    if(online() && live?.editionMismatch) $('coverage').textContent+=' Les horaires de la carte et le flux national sont de versions différentes. Le suivi est limité.';
    else if(sharedLive && covered) {
      const direct=active.filter(v=>v.run.source==='gtfs-rt').length;
      $('coverage').textContent+=' Source GTFS-RT pour '+direct+' sur '+covered+' ('+Math.round(100*direct/covered)+' %).';
    }
    $('positionLabel').textContent=interrupted?' · Horaires théoriques aux arrêts':fallback && live.connecting?' · Connexion…':
      fallback || !enabled?' · Horaires théoriques':' · Positions estimées';
    if(interrupted || (fallback && live.connecting)) {
      $('count').textContent=interrupted?'Positions indisponibles':'Chargement';
    }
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
    map.update(active,choice?.key,choice?.follow,mode==='near');
    if(choice?.key) {
      const bus=active.find(b=>b.run.key===choice.key);
      if(bus) showBus(bus);
      else {close();notice('Position momentanément indisponible.')}
    } else if(choice?.stop) {
      showBoard(choice.stop);
    }
  }
  function openPlanner(id,stop) {
    close();
    $('planner').hidden=false;
    $('planner').scrollTop=0;
    if(id) $(id).value=stop.name;
    $('results').replaceChildren();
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
    const matches=!text && !position ?
      ['gare Cornavin','Genève-Aéroport, Terminal','Genève, Bel-Air','Genève, Rive'].map(name=>journeys.search(name)[0]) :
      journeys.search(text,position).slice(0,10);
    if(!text) list.append(el('p',position?'Arrêts à proximité':'Arrêts principaux','sub'));
    if(!matches.length) list.append(el('p','Aucun arrêt trouvé. Essayez un autre nom.','sub'));
    for(const {stop,distance} of matches) {
      const b=el('button',stop.name,'choice');
      b.type='button';
      if(Number.isFinite(distance)) b.append(el('small',distance<1000?Math.round(distance)+' m':(distance/1000).toFixed(1)+' km'));
      b.onclick=()=>{
        if(input.id==='search') selectStop(stop);
        else {
          input.value=stop.name;
          tripToken++;
          $('results').replaceChildren();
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
          (e.key==='ArrowDown'?b.nextElementSibling:b.previousElementSibling)?.focus();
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
      $('results').replaceChildren();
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
    $('results').replaceChildren();
    hideSearch();
  };
  $('journey').onsubmit=async e=>{
    e.preventDefault();
    hideSearch();
    const token=++tripToken;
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
    const loadSteps=numbers=>token===tripToken && load(entries.filter(e=>numbers.has(e.number)));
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
        const live=stream.tick(enabled,panel.watch||choice?.stop?.id||(choice?.key?'@'+choice.key:''),navigator.onLine);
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
    $('feed').textContent=enabled?'Passer aux horaires théoriques':'Activer les prévisions';
    $('about').close();
    boardAt=0;
    for(const route of routes) route.runs=route.planned;
    render();
  };
  document.querySelectorAll('.panel .close').forEach(b=>b.onclick=close);
  $('about').querySelector('.close').onclick=()=>$('about').close();
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !$('about').open) {if(panel.open) panel.back();else close();document.activeElement.blur()}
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
  // L’horloge de carte avance chaque seconde. Les caches de réseau limitent
  // les requêtes même si la page reçoit aussi des événements de visibilité.
  setInterval(render,1000);
})();
