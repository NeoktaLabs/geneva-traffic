// Extrait OpenStreetMap France (ODbL). Deux passes pour ne garder en mémoire
// que les nœuds utilisés par les voies ouvertes à la marche.
import {inflateSync} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
import {PbfReader} from 'pbf';
import {project} from './geo.mjs';

const file=readFileSync('.cache/geneva.osm.pbf');
const index=new Map(),names=['Chemin piéton','Escaliers','Passage piéton','Rue sans nom'];
const labels=new Map(names.map((s,i)=>[s,i]));
const ways=[],xy=[];
const allowed=new Set('footway pedestrian path steps living_street residential unclassified service tertiary secondary primary track road'.split(' '));
const yes=['yes','designated','permissive','official'];
function blocked(tags) {
  return (tags.foot && !yes.includes(tags.foot)) ||
    (!tags.foot && tags.access && !yes.includes(tags.access)) ||
    ['wall','fence','hedge','block','retaining_wall'].includes(tags.barrier);
}
function fields(tag,data,p) {
  if(tag===2) data.keys=p.readPackedVarint();
  if(tag===3) data.vals=p.readPackedVarint();
  if(tag===8) data.refs=p.readPackedSVarint();
}
function way(w,strings) {
  if(!w.keys || !w.refs) return;
  const t={};
  w.keys.forEach((k,i)=>{t[strings[k]]=strings[w.vals[i]]});
  if(!t.highway || t.area==='yes' || blocked(t) || t.sidewalk==='separate' || t.foot==='use_sidepath') return;
  if(!allowed.has(t.highway) && !(t.highway==='cycleway' && yes.includes(t.foot))) return;
  if(['primary','secondary'].includes(t.highway) && !yes.includes(t.foot) &&
     !['both','left','right','yes'].includes(t.sidewalk)) return;
  if(t.highway==='service' && ['driveway','parking_aisle'].includes(t.service) && !yes.includes(t.foot)) return;
  const label=t.highway==='steps'?names[1]:t.footway==='crossing'?names[2]:
    t.name||(['footway','pedestrian','path','track','cycleway'].includes(t.highway)?names[0]:names[3]);
  if(!labels.has(label)) labels.set(label,names.push(label)-1);
  let id=0;
  const path=w.refs.map(diff=>{
    id+=diff;
    if(!index.has(id)) index.set(id,index.size);
    return index.get(id);
  });
  if(t['oneway:foot']==='-1') path.reverse();
  const oneway=['yes','1','-1'].includes(t['oneway:foot']);
  ways.push([oneway?~labels.get(label):labels.get(label),...path]);
}
function dense(tag,d,p) {
  if(tag===1) d.ids=p.readPackedSVarint();
  if(tag===8) d.lat=p.readPackedSVarint();
  if(tag===9) d.lon=p.readPackedSVarint();
  if(tag===10) d.tags=p.readPackedVarint();
}
function nodes(d,b) {
  let id=0,lat=0,lon=0,k=0;
  for(let i=0;i<d.ids.length;i++) {
    id+=d.ids[i];lat+=d.lat[i];lon+=d.lon[i];
    const j=index.get(id);
    const t={};
    if(d.tags) {
      while(d.tags[k]) {t[b.strings[d.tags[k]]]=b.strings[d.tags[k+1]];k+=2}
      k++;
    }
    if(j===undefined || blocked(t)) continue;
    const [x,y]=project((lon*b.gran+b.x)*1e-9,(lat*b.gran+b.y)*1e-9);
    xy[2*j]=x;xy[2*j+1]=y;
  }
}
for(const pass of ['ways','nodes']) {
  for(let pos=0;pos<file.length;) {
    const size=file.readUInt32BE(pos);pos+=4;
    const header=new PbfReader(file.subarray(pos,pos+size)).readFields((k,h,p)=>{
      if(k===1) h.type=p.readString();
      if(k===3) h.len=p.readVarint();
    },{});
    pos+=size;
    const blob=new PbfReader(file.subarray(pos,pos+header.len));pos+=header.len;
    if(header.type!=='OSMData') continue;
    const part=blob.readFields((k,r,p)=>{
      if(k===1) r.raw=p.readBytes();
      if(k===3) r.raw=inflateSync(p.readBytes());
    },{});
    const b=new PbfReader(part.raw).readFields((k,r,p)=>{
      if(k===1) r.strings=p.readMessage((k,a,s)=>{if(k===1) a.push(s.readString())},[]);
      if(k===2) r.groups.push(p.readBytes());
      if(k===17) r.gran=p.readVarint();
      if(k===19) r.y=p.readVarint(true);
      if(k===20) r.x=p.readVarint(true);
    },{gran:100,x:0,y:0,groups:[]});
    for(const g of b.groups) new PbfReader(g).readFields((k,r,p)=>{
      if(pass==='ways' && k===3) way(p.readMessage(fields,{}),b.strings);
      if(pass==='nodes' && k===2) nodes(p.readMessage(dense,{}),b);
    },{});
  }
}
if(ways.length<1000 || xy.length<10000) throw Error('Extrait OSM incomplet');
console.log(ways.length,'voies,',index.size,'nœuds,',names.length,'libellés');
writeFileSync('data/foot.js','// © OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright\nconst footData='+JSON.stringify({xy,names,ways})+';\n');
