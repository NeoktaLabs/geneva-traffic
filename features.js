// État local facultatif. Ne jamais conserver la position GPS ou le texte saisi.
function preferences(key,fallback) {
  try {return JSON.parse(localStorage.getItem('geneva-'+key))??fallback} catch {return fallback}
}
function remember(key,value) {
  try {
    if(value==null) localStorage.removeItem('geneva-'+key);
    else localStorage.setItem('geneva-'+key,JSON.stringify(value));
  } catch {}
}

function stopLibrary(stations,el) {
  const known=key=>{
    const saved=preferences(key,[]);
    return Array.isArray(saved)?[...new Set(saved.filter(name=>stations.has(name)))]:[];
  };
  const saved=new Set(known('stops'));
  let recent=known('recent');
  function visit(stop) {
    recent=[stop.name,...recent.filter(n=>n!==stop.name)].slice(0,5);
    remember('recent',recent);
  }
  function star(stop) {
    const button=el('button',null,'pin-stop');
    function refresh() {
      const pinned=saved.has(stop.name);
      button.textContent=pinned?'★':'☆';
      button.setAttribute('aria-pressed',String(pinned));
      button.title=pinned?'Retirer cet arrêt des favoris':'Ajouter cet arrêt aux favoris';
      button.setAttribute('aria-label',button.title);
    }
    button.onclick=()=>{
      if(saved.has(stop.name)) saved.delete(stop.name); else saved.add(stop.name);
      remember('stops',[...saved]);
      refresh();
    };
    refresh();
    return button;
  }
  function sections(matches) {
    const seen=new Set();
    const items=[];
    for(const [title,names] of [['Arrêts favoris',[...saved]],['Récents',recent]]) {
      for(const name of names) {
        if(seen.has(name)) continue;
        seen.add(name);
        items.push({title,stop:stations.get(name),pinned:saved.has(name)});
      }
    }
    return [...items,...matches.filter(m=>!seen.has(m.stop.name))];
  }
  return {star,visit,sections,pinned:name=>saved.has(name),clear(){recent=[];remember('recent',null)}};
}

function disruptions({$,el,badge,time,short,choose}) {
  const labels={cancelled:'Course supprimée',skipped:'Arrêt non desservi',suspended:'Service interrompu',
    detour:'Déviation',moved:'Arrêt déplacé',notice:'Information réseau',delay:'Retard'};
  const dialog=$('incidents'),button=$('openIncidents');
  button.onclick=()=>dialog.showModal();
  dialog.querySelector('.close').onclick=()=>dialog.close();
  let signature='',skipped=new Map();
  function read(live) {
    skipped=new Map();
    for(const a of live?.alerts||[]) if(a.type==='skipped') {
      if(!skipped.has(a.key)) skipped.set(a.key,[]);
      skipped.get(a.key).push(a);
    }
  }
  function update(live,shown,minute) {
    const numbers=new Set(shown.map(r=>r.number));
    const items=(live?.alerts||[]).filter(a=>numbers.has(a.number) && Object.hasOwn(labels,a.type));
    for(const r of shown) for(const run of r.current) {
      if(run.finish<minute || run.begin>minute+30) continue;
      const destination=run.headsign,start=r.planned[r.window.index.get(run.key)].begin;
      if(run.cancelled) items.push({number:r.number,type:'cancelled',destination,start});
      else if(run.changes) {
        // Seul le prochain horaire explicitement corrigé compte.
        const i=run.times.findIndex(([,d],j)=>d+run.shift>=minute && run.changes[j].some(v=>v!=null));
        if(i<0) continue;
        const delay=run.changes[i][1]??run.changes[i][0];
        if(delay>=5) items.push({number:r.number,type:'delay',delay:Math.round(delay),destination,start,
          stop:r.stops[run.pattern.ids[i]].name});
      }
    }
    items.sort((a,b)=>(a.type==='delay')-(b.type==='delay') || a.number.localeCompare(b.number,'fr',{numeric:true}) || a.start-b.start);
    const next=JSON.stringify(items,(k,v)=>k==='until'?undefined:v);
    if(next===signature) return;
    signature=next;
    const counts=new Map();
    for(const {number} of items) counts.set(number,(counts.get(number)||0)+1);
    for(const b of $('lines').children) {
      const count=counts.get(b.dataset.line);
      b.classList.toggle('affected',!!count);
      if(count) b.setAttribute('aria-describedby','incidentCaption');
      else b.removeAttribute('aria-describedby');
    }
    button.hidden=!items.length;
    button.querySelector('span').textContent=items.length;
    button.setAttribute('aria-label','Perturbations · '+items.length);
    const list=$('incidentRows');
    if(!items.length) {list.replaceChildren(el('p','Aucun signalement récent pour cette sélection.'));return}
    list.replaceChildren(...items.map(item=>{
      const b=el('button',null,'incident-row');
      const info=el('span');
      const heading=labels[item.type]+(item.delay?' · +'+item.delay+' min':'');
      info.append(el('strong',heading));
      const detail=[item.title,item.stop&&short(item.stop),item.destination &&
        'Vers '+short(item.destination),Number.isFinite(item.start)&&'Départ prévu à '+time(item.start)].filter(Boolean);
      if(detail.length) info.append(el('small',detail.join(' · '),'sub'));
      b.append(badge(item.number),info,el('span','›'));
      b.onclick=()=>{dialog.close();choose(item.number)};
      return b;
    }));
  }
  function misses(key,index,name) {
    return skipped.get(key)?.some(s=>index!=null?s.index===index:s.stop===name);
  }
  return {read,update,misses,skips:key=>skipped.get(key)};
}

function installApp($) {
  if(!/^https?:$/.test(location.protocol) || !('serviceWorker' in navigator)) return;
  const install=$('installApp');
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault();
    install.hidden=false;
    install.onclick=async()=>{
      install.hidden=true;
      await event.prompt();
    };
  });
  window.addEventListener('appinstalled',()=>{install.hidden=true});
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register('/sw.js').catch(()=>{});
  },{once:true});
}
