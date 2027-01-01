import {readFileSync} from 'node:fs';

export function shapeNumber(number) {
  return /^\d$/.test(number)?'0'+number:number;
}

export function registry(rows) {
  if(!rows.length) throw Error('Catalogue de lignes vide');
  const names=new Set();
  return rows.map(({number,ends,color,shape})=>{
    if(typeof number!=='string' || !/^[A-Z0-9]+\+?$/.test(number) || names.has(number))
      throw Error('Numéro invalide ou répété '+number);
    names.add(number);
    if(ends && (ends.length!==2 || !ends.every(s=>typeof s==='string' && s.length)))
      throw Error('Deux destinations attendues pour '+number);
    // Le libellé public peut contenir un +. Le fichier et la variable JS
    // utilisent une clé compatible aussi avec la version autonome.
    const key='line'+number.replace('+','Plus');
    if(!color) {
      const hue=[...number].reduce((v,c)=>(v*31+c.charCodeAt(0))%360,0);
      color='hsl('+hue+' 58% 35%)';
    } else if(!/^#[0-9a-f]{6}$/i.test(color)) throw Error('Couleur invalide '+number);
    return {number,key,color,ends,shape:shape??shapeNumber(number),file:'data/'+key+'.js'};
  });
}
export const network=registry(JSON.parse(readFileSync(new URL('../network.json',import.meta.url))));
export function offlineScripts() {
  return [...network.map(r=>r.file),'data/offline.js'].map(file=>'  <script defer src="'+file+'"></script>').join('\n');
}
export function offlineData() {
  return 'const offlineRoutes=[\n'+network.map(r=>'  Object.assign('+r.key+',{color:'+JSON.stringify(r.color)+'})').join(',\n')+'\n];\n';
}

export function validateRoute(route,reference=route) {
  function check(ok,issue) {
    if(!ok) throw Error('Ligne '+route.number+' · '+issue);
  }
  check(['start','end','version'].every(k=>route[k] && route[k]===reference[k]),'édition GTFS incompatible');
  check(route.routes.length===1,'identifiant GTFS ambigu');
  check(Object.keys(route.trips).length,'aucune course');
  for(const [id,t] of Object.entries(route.trips)) {
    const p=route.patterns[t.pattern];
    check(route.calendars[t.service] && p?.direction===t.direction && p.ids.length===t.times.length &&
      t.times.length>1 && t.times.every(([a,d],i)=>Number.isFinite(a) && Number.isFinite(d) &&
        d>=a && (!i || a>=t.times[i-1][1])), 'horaires invalides pour '+id);
  }
  for(const [i,p] of route.patterns.entries()) {
    check(p.links.length===p.ids.length-1 && p.coords.length===p.ids.length &&
      p.ids.every(id=>route.stops[id]),'arrêts manquants sur la variante '+i);
    for(const [j,id] of p.links.entries()) {
      const path=route.segments[id]?.path;
      const aligned=k=>path.at(-k).every((v,axis)=>v===route.stops[p.coords[j+k]]?.xy[axis]);
      check(path?.length>=2 && path.every(point=>point.length===2 && point.every(Number.isFinite)) &&
        aligned(0) && aligned(1),'tracé discontinu sur le tronçon '+id);
    }
  }
}
