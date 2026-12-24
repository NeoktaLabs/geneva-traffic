(() => {
  const $ = id=>document.getElementById(id);
  const route = new URLSearchParams(location.search).get('ligne')==='10' ? line10 : line22;
  const {number,stops}=route;
  const schedule=createSchedule(route);
  const {short,time}=schedule;
  const feed=createRealtime(route,schedule).create();
  const buttons=new Map();
  let enabled=true, dir=number==='22'?null:0;
  let selected='', station='', live=true, planned=[], dateKey='', routeKey='';
  const directions=()=>dir===null?[0,1]:[dir];
  const labels=number==='22'?['Rondeau','Jardin Botanique']:['Rive','Aéroport'];
  const filters=document.querySelectorAll('[data-dir]');
  function updateFilters() {
    for (const b of filters) {
      const value=b.dataset.dir;
      b.setAttribute('aria-pressed',String(value===(dir===null?'both':String(dir))));
      if (value!=='both') b.textContent=labels[value];
    }
  }
  $('line').value=number;
  $('line').onchange=()=>{location.search='?ligne='+$('line').value};
  $('lineTitle').textContent=number==='22'?'Jardin Botanique ↔ Carouge, Rondeau':'Genève-Aéroport ↔ Rive';
  $('badge').textContent=number;
  document.title='Geneva Transit · Ligne '+number;
  updateFilters();
  const map=createMap($('map'),selectStop,route,schedule);
  $('when').min=schedule.start+'T00:00';
  $('when').max=schedule.end+'T23:59';

  function selectStop(name,center=false) {
    station=name;
    selected='';
    render();
    map.highlight(name,center);
  }
  function selectBus(key) {
    selected=key;
    station='';
    map.highlight('');
    render();
  }
  function marker(run) {
    const b = document.createElement('button');
    b.className='marker';
    b.dataset.direction=run.direction;
    b.innerHTML='<span class="vehicle-glyph bus" aria-hidden="true"><span class="vehicle-body"></span><span class="vehicle-feet"></span></span><span class="vehicle-number"></span><span class="bearing" aria-hidden="true"></span>';
    b.querySelector('.vehicle-number').textContent=number;
    b.onclick=()=>selectBus(run.key);
    $('buses').append(b);
    buttons.set(run.key,b);
    return b;
  }
  function displayRoute(active) {
    const patterns = [...directions().map(d=>schedule.main[d]),...active.map(b=>b.run.pattern)];
    if (station && !patterns.some(p=>p.ids.some(id=>stops[id].name===station))) {
      const extra=route.patterns.find(p=>directions().includes(p.direction) && p.ids.some(id=>stops[id].name===station));
      if (extra) patterns.push(extra);
    }
    const key = dir+'/'+[...new Set(patterns.flatMap(p=>p.links))].sort().join();
    if (key===routeKey) return;
    routeKey=key;
    map.setRoute(patterns);
    const names = new Set(directions().flatMap(d=>schedule.main[d].ids.map(id=>stops[id].name)));
    for (const p of route.patterns) {
      if (directions().includes(p.direction)) for (const id of p.ids) names.add(stops[id].name);
    }
    $('stop').replaceChildren(new Option('Choisir un arrêt…',''));
    for (const name of names) $('stop').add(new Option(short(name),name));
  }
  function delayLabel(delta) {
    if (delta==null) return 'Horaire théorique';
    const seconds=Math.round(Math.abs(delta)*60);
    if (seconds===0) return 'À l’heure';
    return (delta>0?'+':'−')+(seconds<60?seconds+' s':Math.round(seconds/60)+' min');
  }
  function platform(run,i) {
    return run.platforms?.[i] || stops[run.pattern.ids[i]].platform;
  }
  function row(name,run,i,field) {
    const el=document.createElement('div'), title=document.createElement('span'), clock=document.createElement('b');
    const at=run.times[i][field]+run.shift;
    const quai=platform(run,i);
    const delta=run.changes?.[i][field];
    if (dir===null && field===1) title.dataset.direction=run.direction;
    title.textContent=short(name)+(quai?' · '+quai:'');
    clock.textContent=time(at)+(at>=1440?' +1':'');
    if (run.cancelled || delta!=null) {
      const change=document.createElement('small');
      change.textContent=run.cancelled?'Supprimé':delayLabel(delta);
      if (run.cancelled || delta>0) change.className='late';
      clock.append(change);
    }
    el.append(title,clock);
    $('rows').append(el);
  }
  function panel(bus,minute,inRange,runs,state) {
    $('rows').replaceChildren();
    $('stop').value=station;
    const heading = (label,value)=>{
      const b=document.createElement('strong');
      b.textContent=value;
      $('summary').replaceChildren(label,b);
    };
    let focus,index,field;
    $('badge').dataset.direction=bus?.run.direction??dir??'';
    if (bus) {
      const {run,next,waiting}=bus;
      $('title').textContent=number==='22'?'Bus 22':'Trolleybus 10';
      $('direction').textContent='Direction '+short(run.headsign);
      focus=run;
      index=waiting?next-1:next;
      field=waiting?1:0;
      const quai=platform(run,index);
      const stop=stops[run.pattern.ids[index]];
      heading((waiting?'Départ prévu à ':'Prochain arrêt à ')+time(run.times[index][field]+run.shift),
        short(stop.name)+(quai?' · quai '+quai:''));
      $('boardTitle').textContent='Arrivées prévues';
      for (let i=next;i<Math.min(next+4,run.times.length);i++) {
        row(stops[run.pattern.ids[i]].name,run,i,0);
      }
    } else {
      const name=station || stops[schedule.main[dir??0].ids[0]].name;
      $('title').textContent=short(name);
      $('direction').textContent=dir===null?'Deux sens':'Vers '+labels[dir];
      const list=inRange?schedule.departures(runs,name,minute):[];
      const first=list.find(item=>!item.run.cancelled);
      $('boardTitle').textContent=list.length?'Départs prévus':'';
      if (!inRange) {
        heading('Horaire indisponible','Date hors période');
      } else if (first) {
        focus=first.run;
        index=first.index;
        field=1;
        const quai=platform(focus,index);
        heading('Prochain départ'+(quai?' · quai '+quai:''),time(first.at)+(first.at>=1440?' demain':''));
      } else {
        const terminal=schedule.main[dir??0].ids.at(-1);
        heading(dir!==null && stops[terminal].name===name?'Terminus dans ce sens':'Horaire théorique','Aucun départ prévu');
      }
      for (const {run,index:i} of list.slice(0,4)) row(run.headsign,run,i,1);
    }
    const delta=focus?.changes?.[index][field];
    $('forecast').textContent=focus ? delayLabel(delta)+(delta?' · horaire '+time(focus.times[index][field]+focus.shift-delta):'') : '';
    $('forecast').classList.toggle('late',delta>0);
    const note=$('note');
    if (!inRange) note.textContent='Choisissez une date entre le 13 décembre 2026 et le 11 décembre 2027.';
    else if (!live) note.textContent='Consultation à heure fixe. Seul l’horaire théorique est utilisé.';
    else if (!enabled) note.textContent='Prévisions désactivées. Les positions suivent l’horaire local.';
    else if (focus?.received) {
      note.textContent='Prévisions reçues à '+schedule.now(focus.received).slice(11)+' · transport.opendata.ch. Les heures sans indication suivent l’horaire.';
    } else if (state.failed) note.textContent='Prévisions indisponibles. L’horaire local reste accessible.';
    else if (state.loading) note.textContent='Recherche des prévisions de passage…';
    else note.textContent='Aucune prévision pour ce passage. Les positions suivent l’horaire local.';
  }
  function render() {
    const value=live?schedule.now():$('when').value;
    if (!value) return;
    const [date,hour]=value.split('T');
    const [h,m,s=0]=hour.split(':').map(Number);
    const minute=h*60+m+s/60;
    if (live && document.activeElement!==$('when')) $('when').value=value.slice(0,16);
    $('clock').textContent=live?hour:'Le '+date.split('-').slice(1).reverse().join('.')+' · '+hour;
    $('now').disabled=live;
    if (dateKey!==date+'/'+dir) {
      dateKey=date+'/'+dir;
      planned=schedule.day(date,dir);
    }
    const inRange=date>=schedule.start && date<=schedule.end;
    const online=navigator.onLine;
    const useFeed=live && enabled && inRange && online;
    const state=useFeed ? feed.read(planned,minute,station,!document.hidden) : {runs:planned,failed:!online};
    const {runs}=state;
    const active=inRange?runs.map(r=>schedule.locate(r,minute)).filter(Boolean):[];
    const covered=active.filter(b=>b.run.changes).length;
    const hasData=covered>0 || runs.some(r=>r.received && r.finish>=minute && r.begin<=minute+90);
    $('feed').disabled=!live || !inRange;
    $('feed').setAttribute('aria-pressed',String(enabled));
    $('feed').title=enabled?'Désactiver les prévisions en ligne':'Activer les prévisions en ligne';
    $('feed').classList.toggle('connected',hasData);
    $('feedLabel').textContent=!live || !inRange || !enabled ? 'Horaire théorique' :
      !online ? 'Hors ligne' : hasData ? (active.length>covered?'Prévisions partielles':'Prévisions en direct') :
      state.failed ? 'Direct indisponible' : state.loading ? 'Prévisions…' : 'Sans prévision';
    displayRoute(active);
    $('count').textContent=active.length+' bus estimé'+(active.length===1?'':'s');
    const current=station?null:active.find(b=>b.run.key===selected) || active[0];
    selected=current?.run.key || '';
    for (const [key,button] of buttons) {
      if (!active.some(b=>b.run.key===key)) {
        button.remove();
        buttons.delete(key);
      }
    }
    for (const bus of active) {
      const {run,next}=bus;
      const button=buttons.get(run.key) || marker(run);
      button.classList.toggle('selected',bus===current);
      button.setAttribute('aria-pressed',String(bus===current));
      button.style.setProperty('--heading',bus.bearing+'rad');
      // Réserver la place du numéro sous le pare-brise quand la flèche pointe vers le bas.
      button.style.setProperty('--radius',(18+12*Math.max(0,Math.sin(bus.bearing))**5)+'px');
      button.title='Bus '+number+' vers '+short(run.headsign)+' · '+short(stops[run.pattern.ids[next]].name)+' à '+time(run.times[next][0]+run.shift);
      button.title+=' · '+delayLabel(run.changes?.[next][0]);
      button.setAttribute('aria-label',button.title);
      bus.button=button;
    }
    map.update(active);
    panel(current,minute,inRange,runs,state);
  }
  $('feed').onclick=()=>{enabled=!enabled;render()};
  for (const event of ['online','offline','pageshow']) window.addEventListener(event,render);
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) render()});
  $('stop').onchange=e=>selectStop(e.target.value,true);
  $('when').onchange=()=>{
    live=!$('when').value;
    render();
  };
  $('now').onclick=()=>{live=true;render()};
  filters.forEach(b=>b.onclick=()=>{
    dir=b.dataset.dir==='both'?null:Number(b.dataset.dir);
    updateFilters();
    map.fit();
    if (station && directions().some(d=>schedule.main[d].ids.some(id=>stops[id].name===station))) selectStop(station);
    else selectBus('');
  });
  render();
  setInterval(()=>{if (live && !document.hidden) render()},1000);
})();
