import {readFileSync, writeFileSync} from 'node:fs';
import {VectorTile} from '@mapbox/vector-tile';
import {PbfReader} from 'pbf';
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
  for (const part of feature.geometry.coordinates) {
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
  return graph(lines.find(f => f.properties.LIGNE===number && f.properties.DIRECTION.endsWith(destination)));
}
const servette = route('14','Vailly');
const jonction = route('02','Plage');
const destinations = {
  1:['Jardin Botanique','Hôpital Trois-Chêne'],
  5:['Terminal','Vallard'],8:['Veyrier, douane','Palexpo'],10:['Rive','Terminal'],
  11:['Eaux-Vives, gare','Jardin Botanique'],22:['Rondeau','Jardin Botanique'],
  25:['Jardin Botanique','Vallard']
};
for (const [number, ends] of Object.entries(destinations)) {
  const schedule = read('schedule'+number);
  const {stops,trips} = schedule;
  const name = id => stops[id].name.split(', ').at(-1);
  for (const stop of Object.values(stops)) stop.xy = project(stop.lon, stop.lat);
  const main = ends.map(end=>route(number.padStart(2,'0'),end));
  const patterns = [], segments = [];
  const segmentIds = new Map();
  function section(a,b,dir) {
    const key = [a,b,dir].join();
    if (!segmentIds.has(key)) {
      const viaServette = number==='10' && ['Vieusseux','Servette','Poterie','Lyon'].some(n=>[name(a),name(b)].includes(n));
      const viaJonction = number==='10' && ['Jonction','Cirque','Théâtre'].includes(name(a));
      const source = viaServette ? '14' : viaJonction ? '02' : number;
      const path = shortest(viaServette ? servette : viaJonction ? jonction : main[dir],stops[a].xy,stops[b].xy);
      const gap = path ? Math.max(...path.slice(1).map((p,i)=>distance(path[i],p))) : Infinity;
      const length = path?.slice(1).reduce((d,p,i)=>d+distance(p,path[i]),0);
      if (gap>150 || length>distance(stops[a].xy,stops[b].xy)*2.8+150) {
        console.log('Raccord indicatif',number,dir,name(a),name(b),Math.round(gap),Math.round(length));
        segmentIds.set(key,segments.push({source:null,path:[stops[a].xy,stops[b].xy]})-1);
      } else {
        segmentIds.set(key,segments.push({source,path})-1);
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
  save('line'+number,{number,...schedule,segments,patterns});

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
