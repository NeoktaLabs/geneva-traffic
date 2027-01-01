import {readFileSync, writeFileSync} from 'node:fs';
import {VectorTile} from '@mapbox/vector-tile';
import {PbfReader} from 'pbf';
import {network as registry,offlineScripts,offlineData} from './network.mjs';
import {project} from './geo.mjs';

const read = name => JSON.parse(readFileSync('.cache/' + name + '.json'));
const save = (name, value) => writeFileSync('data/'+name+'.js', 'const '+name+'='+JSON.stringify(value)+';\n');
const distance = (a,b) => Math.hypot(a[0]-b[0], a[1]-b[1]);

// Les tronçons SITG ne sont pas ordonnés et certains sont inversés.
// Graphe non orienté par ligne et destination, échantillonné tous les 5 m au maximum.
function graph(feature) {
  const points = new Map();
  function vertex(x,y) {
    const key = [x,y].join();
    if (!points.has(key)) points.set(key, {xy:[x,y], links:new Set()});
    return points.get(key);
  }
  const {type,coordinates}=feature.geometry;
  for (const part of type==='LineString'?[coordinates]:coordinates) {
    let a = vertex(...project(...part[0]));
    for (const coord of part.slice(1)) {
      const end = project(...coord);
      const start = a.xy, count = Math.ceil(distance(start,end)/5);
      for (let i=1; i<=count; i++) {
        const b = vertex(...start.map((x,j) => Math.round(x+(end[j]-x)*i/count)));
        a.links.add(b);
        b.links.add(a);
        a = b;
      }
    }
  }
  // Raccorder les extrémités au même quai (Servette et Tourelle).
  const ends = [...points.values()].filter(v=>v.links.size===1);
  for (const a of ends) for (const b of ends) {
    if (a!==b && distance(a.xy,b.xy)<=2) a.links.add(b);
  }
  return [...points.values()];
}

function shortest(points, start, end) {
  const nearest = xy => points.reduce((a,b) => distance(a.xy,xy)<distance(b.xy,xy) ? a : b);
  const from = nearest(start), to = nearest(end);
  const costs = new Map([[from,0]]), prev = new Map(), open = new Set([from]);
  while (open.size) {
    const a = [...open].reduce((v,w) => costs.get(v)<costs.get(w) ? v : w);
    open.delete(a);
    if (a===to) {
      const path = [end];
      for (let v=a; v; v=prev.get(v)) path.unshift(v.xy);
      path.unshift(start);
      return path.filter((p,i) => !i || distance(p,path[i-1])>0);
    }
    for (const b of a.links) {
      const cost = costs.get(a) + distance(a.xy,b.xy);
      if (cost >= (costs.get(b) ?? Infinity)) continue;
      costs.set(b,cost);
      prev.set(b,a);
      open.add(b);
    }
  }
  return null;
}

const lines = read('lines').features;
function route(number, destination) {
  const matches=lines.filter(f=>f.properties.LIGNE===number && f.properties.DIRECTION.endsWith(destination));
  const found=matches.length>1?matches.filter(f=>f.properties.TYPE_SERVICE==='SERVICE DE LIGNE'):matches;
  if(found.length!==1) throw Error('Vérifier le tracé SITG '+number+' vers '+destination);
  return graph(found[0]);
}
const servette = route('14','Vailly');
const jonction = route('02','Plage');
// Les tracés 05 et 08 sur la route de Ferney manquent les quais F et G
// du Pommier de plus de 120 m. Réutiliser les branches SITG desservant
// ces quais, en conservant une provenance distincte pour les pointillés.
const pommierF=route('22','Rondeau'),pommierG=route('22','Jardin Botanique');
const pommierAirport=route('59','Terminal');
function pommierLink(main,a,b) {
  const jardin='Genève, Jardin des Nations/BIT',pommier='Grand-Saconnex, Le Pommier';
  const place='Grand-Saconnex, place';
  if(a.name===jardin && b.name===pommier) return [pommierF,'22'];
  if(a.name===pommier && b.name===jardin) return [pommierG,'22'];
  if(a.name===pommier && b.name===place) return [pommierAirport,'59'];
  if(a.name!==place || b.name!==pommier) return;
  // Retour vers Genève. Joindre les deux tracés au carrefour partagé.
  const junctions=new Map(pommierG.map(v=>[v.xy.join(),v]));
  const shared=main.filter(v=>junctions.has(v.xy.join()) && distance(v.xy,b.xy)<180);
  shared.sort((u,v)=>distance(u.xy,b.xy)-distance(v.xy,b.xy));
  if(!shared.length) throw Error('Vérifier le raccord du Pommier vers Genève');
  const exit=shared[0],entry=junctions.get(exit.xy.join());
  // Découper le trajet au nœud commun sans modifier les graphes des autres lignes.
  return [null,'22',[...shortest(main,a.xy,exit.xy),...shortest(pommierG,entry.xy,b.xy).slice(1)]];
}
// Raccorder uniquement les coupures vérifiées sur le tracé du bon sens.
// Un changement de géométrie doit déclencher un nouvel examen.
const bridges=[
  ['11','Genève, Nations','Genève, Motta',[-337,142],[-362,201]],
  ['15','Grand-Lancy, Place du 1er-Août','Grand-Lancy, Mairie de Lancy',[-1791,4529],[-1782,4509]],
  ['15','Grand-Lancy, Mairie de Lancy','Lancy-Pont-Rouge, gare/Etoile',[-1658,4390],[-1661,4392]]
];
function repair(number,network,a,b) {
  const cut=bridges.find(([n,x,y])=>n===number && a.name===x && b.name===y);
  if(!cut) return;
  const [u,v]=cut.slice(3).map(point=>network.find(p=>distance(p.xy,point)===0 && p.links.size===1));
  if(!u || !v || distance(u.xy,v.xy)>65) throw Error('Raccord à contrôler '+number+' '+a.name);
  const first=shortest(network,a.xy,u.xy),last=shortest(network,v.xy,b.xy);
  if(!first || !last) throw Error('Tracé interrompu '+number+' '+a.name);
  return [...first,...last];
}
function destination(shape,trips,dir) {
  const votes=new Map();
  for(const t of Object.values(trips)) if(t.direction===dir)
    votes.set(t.headsign,(votes.get(t.headsign)||0)+1);
  const ends=lines.filter(f=>f.properties.LIGNE===shape).map(f=>f.properties.DIRECTION);
  for(const [name] of [...votes].sort((a,b)=>b[1]-a[1])) {
    const matches=ends.filter(end=>end===name || end.endsWith(', '+name));
    if(matches.length===1) return matches[0];
  }
  throw Error('Destination SITG ambiguë pour '+shape+' sens '+dir+' · préciser ends dans network.json');
}
for (const {number,key:variable,shape,ends} of registry) {
  const schedule = read('schedule'+number);
  const {stops,trips} = schedule;
  const name = id => stops[id].name.split(', ').at(-1);
  for (const stop of Object.values(stops)) stop.xy = project(stop.lon, stop.lat);
  const main = [0,1].map(dir=>route(shape,ends?.[dir]??destination(shape,trips,dir)));
  const patterns = [], segments = [];
  const segmentIds = new Map();
  function section(a,b,dir) {
    const key = [a,b,dir].join();
    if (!segmentIds.has(key)) {
      const viaServette = number==='10' && ['Vieusseux','Servette','Poterie','Lyon'].some(n=>[name(a),name(b)].includes(n));
      const viaJonction = number==='10' && ['Jonction','Cirque','Théâtre'].includes(name(a));
      const detour=['5','8'].includes(number) ? pommierLink(main[dir],stops[a],stops[b]) : null;
      const source = detour?.[1] ?? (viaServette ? '14' : viaJonction ? '02' : number);
      const network=detour?.[0] ?? (viaServette ? servette : viaJonction ? jonction : main[dir]);
      const regular = detour?.[2] ?? shortest(network,stops[a].xy,stops[b].xy);
      const path = regular ?? (dir===0 && repair(number,network,stops[a],stops[b]) || null);
      const gap = path ? Math.max(...path.slice(1).map((p,i)=>distance(path[i],p))) : Infinity;
      const length = path?.slice(1).reduce((d,p,i)=>d+distance(p,path[i]),0);
      if(detour && gap>30) throw Error('Raccord du Pommier à contrôler, écart de '+Math.ceil(gap)+' m');
      if(path && !regular && gap>65) throw Error('Écart trop important '+number+' '+name(a));
      if (gap>150 || length>distance(stops[a].xy,stops[b].xy)*2.8+150) {
        console.log('Raccord indicatif',number,dir,name(a),name(b),Math.round(gap),Math.round(length));
        segmentIds.set(key,segments.push({source:null,path:[stops[a].xy,stops[b].xy]})-1);
      } else {
        segmentIds.set(key,segments.push({source:regular?source:'raccord',path})-1);
      }
    }
    return segmentIds.get(key);
  }

  // Les courses sans quai utilisent les coordonnées du quai habituel dans le même sens.
  const usual = new Map();
  for (const t of Object.values(trips)) {
    for (const [id] of t.calls) {
      if (!stops[id].platform) continue;
      const key = [t.direction,t.headsign,stops[id].name].join();
      if (!usual.has(key)) usual.set(key,new Map());
      const counts = usual.get(key);
      counts.set(id,(counts.get(id) || 0)+1);
    }
  }
  function coordinateId(id,t) {
    if (stops[id].platform) return id;
    const counts = usual.get([t.direction,t.headsign,stops[id].name].join());
    if (!counts) return id;
    return [...counts].sort((a,b)=>b[1]-a[1])[0][0];
  }
  for (const t of Object.values(trips)) {
    const ids = t.calls.map(c=>c[0]);
    let index = patterns.findIndex(p=>p.ids.join()===ids.join() && p.direction===t.direction);
    if (index<0) {
      const coords = ids.map(id=>coordinateId(id,t));
      const links = coords.slice(1).map((b,i)=>section(coords[i],b,t.direction));
      index = patterns.push({ids,coords,links,direction:t.direction})-1;
    }
    t.pattern = index;
    t.times = t.calls.map(([,a,d,pickup])=>[a,d,pickup ? 1 : 0]);
    delete t.calls;
  }
  save(variable,{number,mode:schedule.mode,...schedule,segments,patterns});

}

const {origin,lods,rows} = read('plan').tileInfo;

const layers = {
  ZONE_BOISEE_NIV_2:'wood', HYDROGRAPHIE_SURFACE_NIV_2:'water',
  ZONE_BOISEE_NIV_1:'wood', ESPACES_VERTS:'park', BATIMENT_NIV_2:'block',
  AEROPORT_GE:'airport', HYDROGRAPHIE_SURFACE_NIV_1:'water',
  FERROVIAIRE_NIV_2:'rail', COMPLEMENT_PONT_PASSERELLE:'bridge'
};
function loadTile(level,x,y) {
  const regional=level===4;
  const size=rows*lods[level].resolution;
  const prefix=regional?'overview-':'';
  const tile = new VectorTile(new PbfReader(readFileSync('.cache/'+prefix+y+'-'+x+'.pbf')));
  const paths = {};
  for (const [key,l] of Object.entries(tile.layers)) {
    const road = key==='ROUTES_NIV_2_16K_32K' || key==='ROUTES_NIV_2_64K';
    if(regional && layers[key]==='block') continue;
    if (!(road || layers[key])) continue;
    for (let i=0;i<l.length;i++) {
      const f = l.feature(i);
      const kind = road ? (f.properties._symbol>=7?'street':'road') : layers[key];
      paths[kind] ??= '';
      for (const part of f.loadGeometry()) {
        paths[kind] += 'M'+part.map(p=>Math.round(p.x*size/l.extent)+','+Math.round(p.y*size/l.extent)).join(' ')+(f.type===3?'Z':'');
      }
    }
  }
  return {x:origin.x-2500000+x*size,y:1120000-origin.y+y*size,size,paths};
}
const tiles=[],region=[];
for(let y=17;y<=22;y++) for(let x=14;x<=20;x++) tiles.push(loadTile(6,x,y));
for(let y=3;y<=6;y++) for(let x=2;x<=5;x++) region.push(loadTile(4,x,y));
// Grille locale pour convertir la position GPS en MN95 par interpolation bilinéaire.
const grid=Array.from({length:46},(_,j)=>Array.from({length:61},(_,i)=>
  project(5.85+i/100,45.98+j/100)));
const stations=read('stations').map(({id,name,points,platforms})=>{
  const xy=[0,1].map(i=>Math.round(points.reduce((sum,p)=>sum+project(...p)[i],0)/points.length));
  const quays=platforms.map(([code,lon,lat])=>({code,xy:project(lon,lat)}));
  return {id,name,xy,quays};
});
save('geneva',{tiles,region,stations,grid});

writeFileSync('data/offline.js',offlineData());
const html=readFileSync('index.html','utf8');
writeFileSync('index.html',html.replace(/(?:  <script defer src="data\/(?:line[A-Za-z0-9]+|offline)\.js"><\/script>\n)+/,offlineScripts()+'\n'));
