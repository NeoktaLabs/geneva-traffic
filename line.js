(() => {
  const $=id=>document.getElementById(id);
  const routes=[line1,line10,line11,line22,line25];
  const colors=['#436ac7','#048373','#c6562a','#8654bc','#bd3a73'];
  const pool={running:0,retryAt:0};
  routes.forEach((r,i)=>{
    r.color=colors[i];
    r.schedule=createSchedule(r);
    r.planned=r.runs=[];
  });
  const clock=line22.schedule, {time,short}=clock;
  const journeys=createJourneys(geneva.stations,clock);
  const stations=new Map(geneva.stations.map(s=>[s.name,s]));
  for(const route of routes) {
    route.feed=createRealtime(route,route.schedule,pool).create(fetch,Date.now,
      name=>journeys.board(stations.get(name)));
  }
  const query=new URLSearchParams(location.search).get('ligne');
  let filter=routes.find(r=>r.number===query) || null;
  let active=[],choice=null,position=null,tracking=null,date='',minute=0,enabled=true,turn=0;
  let board=null,boardAt=0,loading=false,tripToken=0;
  const markers=new Map();
  const map=createMap($('map'),selectStop,short);
  const visible=()=>filter?[filter]:routes;
  const online=()=>enabled && navigator.onLine;
  let requireEstimate=navigator.onLine;
  const color=number=>routes.find(r=>r.number===number)?.color || '#506575';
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
    const value=Math.round(n);
    return value===0?'Prévu':(value>0?'+':'−')+Math.abs(value)+' min';
  }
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
    hideSearch();
    $('search').value='';
    $('planner').hidden=$('details').hidden=true;
    choice=board=null;
    tripToken++;
    map.highlight(null);
    for(const m of markers.values()) m.classList.remove('selected');
  }
  function selectRoute(route) {
    close();
    filter=route;
    for (const b of $('lines').children) b.setAttribute('aria-pressed',String(b.dataset.line===(route?.number||'all')));
    map.setRoutes(visible());
    render();
  }
  for(const r of [null,...routes]) {
    const b=el('button',r?.number||'Toutes');
    b.dataset.line=r?.number||'all';
    b.style.setProperty('--color',r?.color||'#235c62');
    b.setAttribute('aria-label',r?'Ligne '+r.number:'Toutes les lignes');
    b.onclick=()=>selectRoute(r);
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
  function row(name,at,delay,quai,number) {
    const box=el('div',null,'board-row');
    if(number) box.append(badge(number));
    const label=el('div',name);
    if(quai) label.append(el('div','Quai '+quai,'sub'));
    const right=el('div',null,'times');
    right.append(el('b',at),el('small',delta(delay),delay>0?'late':''));
    box.append(label,right);
    $('rows').append(box);
  }
  function selectBus(key) {
    close();
    choice={key};
    $('details').hidden=false;
    $('details').scrollTop=0;
    render();
    const bus=active.find(b=>b.run.key===key);
    if(bus) map.focus(bus.xy,.16);
  }
  function showBus(bus) {
    const {route,run,next,waiting}=bus;
    heading('Bus '+route.number,'Vers '+short(run.headsign),route.number);
    const names=i=>short(route.stops[run.pattern.ids[i]].name);
    const range=el('div',null,'segment');
    range.style.setProperty('--color',route.color);
    range.append(el('small',waiting?'Arrêt estimé':'Tronçon estimé'),
      el('strong',waiting?names(next-1):names(next-1)+' → '+names(next)));
    $('selection').append(range);
    $('rows').replaceChildren();
    for(let i=waiting?next-1:next;i<Math.min(next+4,run.times.length);i++) {
      const stop=route.stops[run.pattern.ids[i]],field=i<next?1:0;
      row((field?'Départ · ':'')+short(stop.name),time(run.times[i][field]+run.shift),
        run.changes?.[i][field],run.platforms?.[i]||stop.platform);
    }
    const adjusted=run.changes?.[next-1][1] || run.changes?.[next][0];
    $('note').textContent=adjusted?'Prévisions reçues à '+clock.now(run.received).slice(11)+' · Position approximative.':
      'Position estimée selon l’horaire théorique sur ce tronçon.';
  }
  async function refreshBoard(stop) {
    if(!online() || loading || Date.now()-boardAt<20000 || document.hidden) return;
    const token=choice;
    loading=true;
    boardAt=Date.now();
    try {
      const result=await journeys.board(stop);
      if(token===choice) board=result;
    } catch {
      if(token===choice) board=null;
    } finally {
      if(token===choice) {loading=false;showBoard(stop)}
    }
  }
  function showBoard(stop) {
    const current=Date.now();
    const local=routes.flatMap(r=>r.schedule.departures(r.runs,stop.name,minute)
      .filter(d=>!d.run.cancelled).slice(0,6).map(d=>({
        number:r.number,destination:d.run.headsign,platform:d.run.platforms?.[d.index]||d.stop.platform,
        at:current+(d.at-minute)*60000,delay:d.run.changes?.[d.index][1]
      }))).sort((a,b)=>a.at-b.at);
    const fresh=online() && board && current-boardAt<90000;
    const rows=fresh?board.filter(d=>d.at>=current-30000):local;
    $('rows').replaceChildren();
    for (const d of rows.slice(0,18)) {
      row(short(d.destination),journeys.hhmm(d.at),d.delay,d.platform,d.number);
    }
    $('note').textContent=loading?'Actualisation des départs…':fresh?
      (rows.length?'Départs actualisés à '+clock.now(boardAt).slice(11):'Aucun départ annoncé.') :
      (rows.length?'Départs locaux · lignes 1, 10, 11, 22 et 25.':'Aucun départ local disponible. Les autres lignes nécessitent Internet.');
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
    $('selection').append(actions);
    showBoard(stop);
    refreshBoard(stop);
    map.highlight(stop);
    if(!map.contains(stop.xy)) notice('Cet arrêt se trouve hors du plan détaillé.');
  }
  function marker(bus) {
    const b=el('button',null,'marker');
    b.innerHTML='<span class="vehicle-glyph bus" aria-hidden="true"><span class="vehicle-body"></span><span class="vehicle-feet"></span></span><span class="vehicle-number"></span><span class="bearing" aria-hidden="true"></span>';
    b.querySelector('.vehicle-number').textContent=bus.route.number;
    b.style.setProperty('--vehicle-color',bus.route.color);
    b.dataset.direction=bus.run.direction;
    b.dataset.line=bus.route.number;
    b.onclick=()=>selectBus(bus.run.key);
    $('buses').append(b);
    markers.set(bus.run.key,b);
    return b;
  }
  function render() {
    const value=clock.now(),today=value.slice(0,10);
    minute=Number(value.slice(11,13))*60+Number(value.slice(14,16))+Number(value.slice(17))/60;
    if(date!==today) {
      date=today;
      for(const r of routes) {
        r.planned=r.runs=date>=clock.start && date<=clock.end?r.schedule.day(date,null):[];
      }
    }
    const shown=visible();
    if(online()) requireEstimate=true;
    // Alterner la priorité entre lignes quand la limite de requêtes est atteinte.
    const first=turn++%shown.length;
    const ordered=[...shown.slice(first),...shown.slice(0,first)];
    active=[];
    let pending=false;
    for(const r of ordered) {
      const state=enabled?r.feed.read(r.planned,minute,'',online() && !document.hidden,requireEstimate,choice?.key):{runs:r.planned};
      r.runs=state.runs;
      pending ||= state.loading;
      for(const run of r.runs) {
        const pos=r.schedule.locate(run,minute);
        if(pos) active.push({...pos,route:r});
      }
    }
    active.sort((a,b)=>a.run.key.localeCompare(b.run.key));
    const uncertain=shown.reduce((n,r)=>n+r.runs.filter(run=>run.departureUncertain).length,0);
    const covered=active.filter(b=>b.run.changes).length;
    $('info').classList.toggle('connected',online() && covered>0);
    $('feedLabel').textContent=!navigator.onLine?'Hors ligne':covered?'Prévisions':pending?'Connexion…':online()?'Infos limitées':'Horaires';
    $('coverage').textContent=enabled && requireEstimate ?
      covered+' bus affichés avec des prévisions récentes.':'Affichage selon les horaires théoriques.';
    if(uncertain) $('coverage').textContent+=' '+uncertain+(uncertain===1?' course en attente de données.':' courses en attente de données.');
    $('count').textContent=active.length+' bus';
    if(date<clock.start || date>clock.end) $('count').textContent='Horaires à renouveler';
    for(const [key,b] of markers) if(!active.some(v=>v.run.key===key)) {b.remove();markers.delete(key)}
    for(const bus of active) {
      const {run,route,next,bearing}=bus;
      const b=markers.get(run.key)||marker(bus);
      b.classList.toggle('selected',choice?.key===run.key);
      b.setAttribute('aria-pressed',String(choice?.key===run.key));
      b.style.setProperty('--heading',bearing+'rad');
      b.style.setProperty('--radius',(18+12*Math.max(0,Math.sin(bearing))**5)+'px');
      b.title='Bus '+route.number+' vers '+short(run.headsign)+' · '+short(route.stops[run.pattern.ids[next]].name)+' à '+time(run.times[next][0]+run.shift)+' · '+delta(run.changes?.[next][0]);
      b.setAttribute('aria-label',b.title);
      bus.button=b;
    }
    map.update(active,choice?.key);
    if(choice?.key) {
      const bus=active.find(b=>b.run.key===choice.key);
      if(bus) showBus(bus);
      else {close();notice('Position momentanément indisponible.')}
    } else if(choice?.stop) {
      refreshBoard(choice.stop);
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
    input.focus();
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
    tripToken++;
    $('results').replaceChildren();
    hideSearch();
  };
  $('journey').onsubmit=async e=>{
    e.preventDefault();
    hideSearch();
    const token=++tripToken;
    const result=$('results');
    const [from,to]=['from','to'].map(id=>geneva.stations.find(s=>s.name===$(id).value));
    if(!from || !to || from===to) {
      result.textContent='Sélectionnez deux arrêts différents dans les suggestions.';
      return;
    }
    result.textContent='Recherche des prochains trajets…';
    let options,local=false;
    if(online()) {
      try {options=await journeys.connections(from,to)} catch {options=null}
    }
    if(token!==tripToken) return;
    if(!options?.length) {
      options=journeys.direct(routes,from,to,minute);
      local=true;
    }
    result.replaceChildren();
    if(!options.length) {
      result.textContent=online()?'Aucun trajet trouvé pour ces arrêts.':'Aucun trajet direct. Les correspondances nécessitent Internet et les prévisions activées.';
      return;
    }
    result.append(el('p',local?'Trajets directs selon les horaires locaux':'Départs proposés · durées estimées','sub'));
    for(const option of options) {
      const box=el('div',null,'option');
      box.append(el('strong',option.minutes+' min'),el('b',option.start+' → '+option.end));
      for(const leg of option.legs) box.append(el('p',leg));
      result.append(box);
    }
  };
  function locate(explicit=false) {
    if(!navigator.geolocation) {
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
        position=null;
        $('me').hidden=true;
        if(explicit) notice('Votre position est hors du plan de Genève.');
        explicit=false;
        return;
      }
      position=point;
      explicit=false;
      if(document.activeElement===$('search') && !$('search').value) matches($('search'));
    },error=>{
      if(error.code===1) {position=null;$('me').hidden=true}
      if(explicit) notice(error.code===1?'Autorisez la localisation dans votre navigateur pour vous situer.':'Position indisponible. Réessayez dans un instant.');
    },{enableHighAccuracy:true,maximumAge:30000,timeout:12000});
  }
  $('locate').onclick=()=>locate(true);
  $('info').onclick=()=>$('about').showModal();
  $('feed').onclick=()=>{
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
    if(e.key==='Escape' && !$('about').open) {close();document.activeElement.blur()}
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
  for(const event of ['online','offline','pageshow']) window.addEventListener(event,render);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) render()});
  selectRoute(filter);
  locate();
  setInterval(()=>{if(!document.hidden)render()},1000);
})();
