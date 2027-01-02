const $=id=>document.getElementById(id);
const label=d=>d.split('-').reverse().join('.');
const pct=(v,n)=>n?Math.round(v*100/n)+' %':'—';
const sec=v=>v==null?'—':String(v).replace('.',',')+' s';
const coverage=g=>g.tracked?g.missing+' / '+g.tracked:'—';
const node=(tag,value='')=>Object.assign(document.createElement(tag),{textContent:value});
let data;
function render() {
  const n=$('line').value,date=$('day').value;
  const day=data.days.find(d=>d.date===date);
  const g=day.lines[n];
  $('stats').replaceChildren();
  for(const fields of [
    ['Écart médian',sec(g.median),g.count+' arrivées comparées'],
    ['Moins de 30 s',pct(g.under,g.count),g.large+' écarts au-delà de 3 min'],
    ['Départs anticipés',pct(g.early,g.count),g.early+' estimations en avance'],
    ['Courses absentes',coverage(g),'sur les courses observables']
  ]) {
    const card=node('article',fields[0]);
    card.append(node('strong',fields[1]),node('span',fields[2]));
    $('stats').append(card);
  }
  const values=new Map(data.days.map(d=>[d.date,d.lines[n].median]));
  const max=Math.max(1,...values.values());
  const iso=offset=>new Date(Date.parse(data.today)-offset*86400000).toISOString().slice(0,10);
  $('chart').replaceChildren();
  $('period').textContent='Ligne '+n+' · '+label(iso(30))+' au '+label(iso(1));
  const current=label(date)+' · '+sec(g.median);
  $('reading').textContent=current;
  for(let i=30;i>=1;i--) {
    const d=iso(i),v=values.get(d);
    const bar=node('button');
    bar.title=label(d)+' · '+sec(v);
    bar.setAttribute('aria-label',bar.title);
    bar.disabled=v==null;
    bar.style.height=v==null?'5px':Math.max(6,100*v/max)+'%';
    bar.setAttribute('aria-pressed',String(d===date));
    bar.onmouseenter=bar.onfocus=()=>{$('reading').textContent=bar.title};
    bar.onmouseleave=bar.onblur=()=>{$('reading').textContent=current};
    bar.onclick=()=>{$('day').value=d;render()};
    $('chart').append(bar);
  }
  const days=data.days.filter(d=>d.date<=date && Date.parse(date)-Date.parse(d.date)<7*86400000)
    .map(d=>d.lines[n].paired).filter(Boolean);
  const totals=days.reduce((a,b)=>a.map((v,i)=>v+b[i]),Array(8).fill(0));
  $('pairedPeriod').textContent=days.length?
    'Erreur absolue moyenne sur les mêmes arrivées · '+days.length+' j avec relevés jusqu’au '+label(date)+'.':
    'En attente de prévisions GTFS-RT et de passages réels comparables.';
  $('paired').replaceChildren();
  for(const [i,title] of [[0,'Tout le service'],[4,'Lun–ven · 6–9 h et 16–19 h']]) {
    const count=totals[i];
    if(!count) continue;
    const mean=offset=>sec(Math.round(10*totals[i+offset]/count)/10);
    const row=node('div',title+' · '+count+' arrivées');
    row.className='row';
    row.append(node('b','Carte '+mean(1)+' · GTFS-RT '+mean(2)+' · Horaire '+mean(3)));
    const gain=(totals[i+2]-totals[i+1])/count;
    row.append(node('span',Math.abs(gain)<.05?'Erreurs moyennes équivalentes':
      'Erreur moyenne de la carte '+(gain>0?'réduite':'augmentée')+' de '+sec(Math.round(Math.abs(gain)*10)/10)+' par rapport au GTFS-RT.'));
    $('paired').append(row);
  }
  $('worst').replaceChildren();
  if(!g.worst.length) $('worst').append(node('p','Pas encore assez de comparaisons.'));
  for(const [name,count,error] of g.worst) {
    const row=node('div',name);
    row.className='row';
    row.append(node('b',sec(error)+' · '+count+' arrivées'));
    $('worst').append(row);
  }
  const table=document.querySelector('tbody');
  table.replaceChildren();
  for(const number of data.numbers) {
    const r=day.lines[number],tr=node('tr'),cell=node('td'),button=node('button',number);
    button.setAttribute('aria-pressed',String(number===n));
    button.onclick=()=>{$('line').value=number;render();$('line').focus()};
    cell.append(button);
    tr.append(cell);
    for(const v of [r.count,sec(r.median),pct(r.under,r.count),pct(r.early,r.count),coverage(r)]) tr.append(node('td',v));
    table.append(tr);
  }
}
$('day').onchange=$('line').onchange=render;
$('logout').onclick=()=>location.reload();
$('login').onsubmit=async e=>{
  e.preventDefault();
  const token=$('token').value;
  $('token').value='';
  $('status').textContent='Lecture du bilan…';
  try {
    const res=await fetch('/api/precision',{cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+token}});
    if(!res.ok) {
      $('status').textContent=res.status===403?'Clé refusée.':'Bilan indisponible. Vérifiez la configuration du Worker.';
      return;
    }
    data=await res.json();
    $('status').textContent=data.days.length?'':'En attente de la première comparaison quotidienne.';
    $('logout').hidden=false;
    $('login').hidden=true;
    if(!data.days.length) return;
    $('line').replaceChildren(...data.numbers.map(n=>new Option('Ligne '+n,n)));
    $('day').replaceChildren(...data.days.slice().reverse().map(d=>new Option(label(d.date),d.date)));
    render();
    $('report').hidden=false;
  } catch {$('status').textContent='Impossible de charger le bilan.'}
};
