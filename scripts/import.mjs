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
  throw Error('Tronçons disjoints');
}

const lines = read('lines').features;
function route(number, destination) {
  return graph(lines.find(f => f.properties.LIGNE===number && f.properties.DIRECTION.endsWith(destination)));
}
const servette = route('14','Vailly');
const jonction = route('02','Plage');
for (const number of ['10','22']) {
  const schedule = read('schedule'+number);
  const {stops,trips} = schedule;
  const name = id => stops[id].name.split(', ').at(-1);
  for (const stop of Object.values(stops)) stop.xy = project(stop.lon, stop.lat);
  const main = number==='10' ? [route('10','Rive'),route('10','Terminal')] :
    [route('22','Rondeau'),route('22','Jardin Botanique')];
  const patterns = [], segments = [];
  const segmentIds = new Map();
  function section(a,b,dir) {
    const key = [a,b,dir].join();
    if (!segmentIds.has(key)) {
      const viaServette = number==='10' && ['Vieusseux','Servette','Poterie','Lyon'].some(n=>[name(a),name(b)].includes(n));
      const viaJonction = number==='10' && ['Jonction','Cirque','Théâtre'].includes(name(a));
      const source = viaServette ? '14' : viaJonction ? '02' : number;
      const path = shortest(viaServette ? servette : viaJonction ? jonction : main[dir],stops[a].xy,stops[b].xy);
      const gap = Math.max(...path.slice(1).map((p,i)=>distance(path[i],p)));
      if (gap>150) throw Error('Raccord à vérifier entre '+name(a)+' et '+name(b));
      segmentIds.set(key,segments.push({source,path})-1);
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
    if (!counts) throw Error('Quai à vérifier pour '+name(id));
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
const size = rows*lods[6].resolution;
const tiles = [];
const layers = {
  ZONE_BOISEE_NIV_1:'wood', ESPACES_VERTS:'park', BATIMENT_NIV_2:'block',
  AEROPORT_GE:'airport', HYDROGRAPHIE_SURFACE_NIV_1:'water',
  FERROVIAIRE_NIV_2:'rail', COMPLEMENT_PONT_PASSERELLE:'bridge'
};
for (let y=18;y<=21;y++) for (let x=14;x<=19;x++) {
  const tile = new VectorTile(new PbfReader(readFileSync('.cache/'+y+'-'+x+'.pbf')));
  const paths = {};
  for (const [key,l] of Object.entries(tile.layers)) {
    const road = key==='ROUTES_NIV_2_16K_32K';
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
  tiles.push({x:origin.x-2500000+x*size,y:1120000-origin.y+y*size,paths});
}
save('geneva',{size,tiles});
