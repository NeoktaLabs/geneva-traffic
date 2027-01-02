import {network,offlineScripts,offlineData,validateRoute} from './network.mjs';
import {createHash} from 'node:crypto';
// Seuls les fichiers nécessaires au navigateur sont inclus dans les assets du Worker.
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=join(root,'dist');
const read=name=>readFileSync(join(root,name),'utf8');
if(!read('index.html').includes(offlineScripts()) || read('data/offline.js')!==offlineData())
  throw Error('Catalogue autonome à régénérer avec npm run data');
const catalog=network.map(({file,number})=>{
  const source=read(file);
  const route=JSON.parse(source.slice(source.indexOf('=')+1,source.lastIndexOf(';')));
  if(route.number!==number) throw Error('Numéro incompatible dans '+file);
  return route;
});
for(const route of catalog) validateRoute(route,catalog[0]);
function packRoute(route) {
  const profiles=[],indices=new Map(),trips={};
  for(const [id,{sjyid,times,...trip}] of Object.entries(route.trips)) {
    // Le SJYID sert uniquement à la préparation locale des mesures.
    const start=times[0][0];
    const profile=times.map(([a,d,pickup])=>[a-start,d-start,pickup]);
    const key=JSON.stringify(profile);
    if(!indices.has(key)) indices.set(key,profiles.push(profile)-1);
    trips[id]={...trip,times:[start,indices.get(key)]};
  }
  return {...route,trips,profiles};
}
const assets=[
  'index.html','precision.html','precision.js','precision.css','demo.html','styles.css','live.css','journeys.js','app.js','line.js','map.js','schedule.js','passages.js','realtime.js','traffic.js',
  'history.js','motion.js','data/durations.js','data/lanes.js','stream.js','walking.js','planner.js','planner.css','data/foot.js','catalog.js','mobile.js','features.js','ride.js','manifest.webmanifest','mascotte-192.png','mascotte-512.png'
];
const tmp=mkdtempSync(join(root,'.build-'));
try {
  mkdirSync(join(tmp,'data'));
  if(process.env.CF_PAGES) writeFileSync(join(tmp,'_routes.json'),
    JSON.stringify({version:1,include:['/api/times','/api/live','/api/precision'],exclude:[]}));
  for (const name of assets) {
    if(name==='index.html') {
      const html=read(name).replace(offlineScripts(),'');
      writeFileSync(join(tmp,name),html);
    } else copyFileSync(join(root,name),join(tmp,name));
  }
  // Conserver le plan complet dans le dossier hors ligne. Le site charge les
  // géométries visibles à la demande, avec une URL stable par contenu.
  const source=readFileSync(join(root,'data/geneva.js'),'utf8');
  const map=JSON.parse(source.slice(source.indexOf('=')+1,source.lastIndexOf(';')));
  mkdirSync(join(tmp,'data/routes'));
  map.lines=catalog.map((route,i)=>{
    const json=JSON.stringify(packRoute(route));
    const hash=createHash('sha256').update(json).digest('hex').slice(0,16);
    const {number,version,start,end}=route;
    const url='data/routes/'+network[i].key.slice(4)+'-'+hash+'.json';
    writeFileSync(join(tmp,url),json);
    const stops=[...new Set(Object.values(route.stops).map(s=>s.name))];
    const points=Object.values(route.stops).map(s=>s.xy);
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const bounds=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
    return {number,version,start,end,url,stops,bounds,mode:route.mode||'Bus',color:network[i].color};
  });
  for(const tile of [...map.region,...map.tiles]) {
    const paths=JSON.stringify(tile.paths);
    const id=createHash('sha256').update(paths).digest('hex').slice(0,16);
    tile.url='data/tiles/'+id+'.json';
    mkdirSync(join(tmp,'data/tiles'),{recursive:true});
    writeFileSync(join(tmp,tile.url),paths);
    delete tile.paths;
  }
  writeFileSync(join(tmp,'data/geneva.js'),'const geneva='+JSON.stringify(map)+';');
  const shell=assets.filter(n=>!n.startsWith('precision') && !['demo.html','data/foot.js','app.js'].includes(n)).concat('data/geneva.js');
  const hash=createHash('sha256').update(read('sw.js'));
  for(const name of shell) hash.update(name).update(readFileSync(join(tmp,name)));
  const revision=hash.digest('hex').slice(0,16);
  writeFileSync(join(tmp,'sw.js'),'const revision='+JSON.stringify(revision)+',shell='+
    JSON.stringify(shell.map(n=>'/'+n))+';\n'+read('sw.js'));
  writeFileSync(join(tmp,'_headers'),['tiles','routes'].map(dir=>'/data/'+dir+'/*\n  Cache-Control: public, max-age=31536000, immutable\n').join(''));
  mkdirSync(join(root,'.cache'),{recursive:true});
  writeFileSync(join(root,'.cache/stations.txt'),JSON.stringify(map.stations.map(({id,name})=>({id,name}))));
  rmSync(output,{recursive:true,force:true});
  renameSync(tmp,output);
} finally {
  rmSync(tmp,{recursive:true,force:true});
}

// Le navigateur reste utilisable en file://. Wrangler réutilise les mêmes
// fonctions et les mêmes horaires, sans embarquer le fond de plan dans le code.
const cache=join(root,'.cache');
mkdirSync(cache,{recursive:true});
const shared=['data/lanes.js','schedule.js','passages.js','realtime.js','traffic.js','history.js','motion.js','journeys.js'].map(read).join('\n');
writeFileSync(join(cache,'shared.mjs'),shared+'\nexport {reportedLeg,reportedPosition,estimateCalls,pastCall,preferPrediction,mergeNationalBoard,packetTimes,predictionSince,stableAnchor,createSchedule,createRealtime,createTraffic,createJourneys,travelSlot,fillGaps,segmentHistory,motionProfile,roadMotion,trafficSnapshot,originHistory,positionQuality};\n');
const durations=read('data/durations.js');
writeFileSync(join(cache,'durations.txt'),durations.slice(durations.indexOf('=')+1,durations.lastIndexOf(';')));
writeFileSync(join(cache,'catalog.txt'),JSON.stringify(catalog));
// Éviter un tableau JS par sommet et par passage dans le Worker.
const worker=catalog.map(route=>{
  const packed=packRoute(route);
  packed.profiles=packed.profiles.map(profile=>profile.flat());
  packed.segments=packed.segments.map(({path,source})=>({source,points:path.flat()}));
  return packed;
});
writeFileSync(join(cache,'worker-routes.txt'),JSON.stringify(worker));
