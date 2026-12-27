// Genève, OTC_AMENAG_TRANSPORT_COLLECTIF. Raccord directionnel aux tracés TPG.
// Chaque intervalle [début, fin, exposition] désigne des arêtes de la polyligne.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
const layer=JSON.parse(readFileSync('.cache/lanes.json'));
if(layer.spatialReference?.wkid!==2056 || !layer.features?.length || layer.exceededTransferLimit)
  throw Error('Couche des aménagements TC incomplète');
const cell=(x,y)=>Math.floor(x/50)+','+Math.floor(y/50);
const sensors=JSON.parse(readFileSync('.cache/traffic-all.json'));
if(sensors.spatialReference?.wkid!==2056 || !sensors.features?.length || sensors.exceededTransferLimit)
  throw Error('Couche des mesures routières incomplète');
function spatialIndex(layer,roads) {
  const grid=new Map();
  for(const {attributes:a,geometry} of layer.features) {
    if((roads?!Number.isInteger(a.idsegment):a.TYPE_TC!=='Site TC') || !geometry) continue;
    for(const path of geometry.paths) for(let i=1;i<path.length;i++) {
      const [u,v]=path[i-1],x=u-2500000,y=1120000-v;
      const dx=path[i][0]-u,dy=v-path[i][1],length=Math.hypot(dx,dy);
      if(!length) continue;
      const edge={x,y,dx,dy,length,road:a.idsegment,bus:a.BUS==='OUI',tram:a.TRAMS==='OUI',
        exposure:a.DELIMITATION==='infranchissable-physique'?0:a.DELIMITATION==='infranchissable-marquage'?15:35};
      const cells=new Set();
      const steps=Math.ceil(length/10);
      for(let j=0;j<=steps;j++) {
        for(const ox of [-10,0,10]) for(const oy of [-10,0,10])
          cells.add(cell(x+j*dx/steps+ox,y+j*dy/steps+oy));
      }
      for(const key of cells) {
        if(!grid.has(key)) grid.set(key,[]);
        grid.get(key).push(edge);
      }
    }
  }
  return grid;
}
const lanes=spatialIndex(layer,false),roads=spatialIndex(sensors,true);
function match(path,mode) {
  const grid=mode==='road'?roads:lanes;
  const ranges=[];
  for(let i=1;i<path.length;i++) {
    const [u,v]=path[i-1],[a,b]=path[i];
    const x=(u+a)/2,y=(v+b)/2,len=Math.hypot(a-u,b-v);
    let exposure=null,best=mode==='road'?10:8;
    if(len>12 || !len) continue;
    for(const edge of grid.get(cell(x,y))||[]) {
      const {dx,dy,length}=edge;
      if(!edge[mode] || (a-u)*dx+(b-v)*dy<.866*len*length) continue;
      const px=x-edge.x,py=y-edge.y;
      const t=Math.max(0,Math.min(1,(px*dx+py*dy)/(length*length)));
      const d=Math.hypot(px-t*dx,py-t*dy);
      if(d<best) {best=d;exposure=edge.road??edge.exposure}
    }
    if(exposure===null) continue;
    const prev=ranges.at(-1);
    if(prev?.[1]===i-1 && prev[2]===exposure) prev[1]=i;
    else ranges.push([i,i,exposure]);
  }
  return ranges.filter(([a,b])=>b-a>=2);
}
// Pour le trafic fluide, seuls l'identifiant et la proportion de la
// liaison exposée aux voitures sont nécessaires dans le navigateur.
function portions(path,protection) {
  const mask=new Uint8Array(path.length).fill(100);
  for(const [a,b,n] of protection) mask.fill(n,a,b+1);
  const distance=path.map(([x,y],i)=>i?Math.hypot(x-path[i-1][0],y-path[i-1][1]):0);
  const total=distance.reduce((a,b)=>a+b,0),covered=new Map();
  for(const [a,b,id] of match(path,'road')) {
    for(let i=a;i<=b;i++) covered.set(id,(covered.get(id)||0)+distance[i]*mask[i]/100);
  }
  return [...covered].filter(([,m])=>m>=35).map(([id,m])=>[id,Math.round(100*m/total)]);
}
const lines={};
let version;
for(const name of readdirSync('data').filter(f=>/^line\d+\.js$/.test(f)).sort()) {
  const source=readFileSync('data/'+name,'utf8');
  const route=JSON.parse(source.slice(source.indexOf('=')+1,source.lastIndexOf(';')));
  version??=route.version;
  if(route.version!==version) throw Error('Éditions GTFS incompatibles');
  const links=lines[route.number]={};
  for(const [i,segment] of route.segments.entries()) {
    if(segment.source!==route.number) continue;
    const ranges=match(segment.path,route.mode==='Tram'?'tram':'bus');
    const flow=portions(segment.path,ranges);
    if(ranges.length || flow.length) links[i]=[segment.path.length,ranges,flow];
  }
  console.log(route.number,Object.values(links).filter(v=>v[1].length).length,'avec site réservé,',Object.values(links).filter(v=>v[2].length).length,'reliés au trafic fluide');
}
writeFileSync('data/lanes.js','const genevaLanes='+JSON.stringify({version,lines})+';\n');
