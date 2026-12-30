import {createHash} from 'node:crypto';
// Seuls les fichiers nécessaires au navigateur sont inclus dans les assets du Worker.
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=join(root,'dist');
const tmp=mkdtempSync(join(root,'.build-'));
const lines=[1,5,8,10,11,12,14,15,17,18,22,25].map(n=>'data/line'+n+'.js');
const assets=[
  'index.html','precision.html','precision.js','precision.css','demo.html','styles.css','live.css','journeys.js','app.js','line.js','map.js','schedule.js','realtime.js','traffic.js',
  'history.js','motion.js','data/durations.js','data/lanes.js','stream.js','walking.js','planner.js','planner.css','data/foot.js','data/geneva.js',...lines
];
try {
  mkdirSync(join(tmp,'data'));
  if(process.env.CF_PAGES) writeFileSync(join(tmp,'_routes.json'),
    JSON.stringify({version:1,include:['/api/times','/api/live','/api/precision'],exclude:[]}));
  for (const name of assets) {
    if(name!=='data/geneva.js') copyFileSync(join(root,name),join(tmp,name));
  }
  // Conserver le plan complet dans le dossier hors ligne. Le site charge les
  // géométries visibles à la demande, avec une URL stable par contenu.
  const source=readFileSync(join(root,'data/geneva.js'),'utf8');
  const map=JSON.parse(source.slice(source.indexOf('=')+1,source.lastIndexOf(';')));
  for(const tile of [...map.region,...map.tiles]) {
    const paths=JSON.stringify(tile.paths);
    const id=createHash('sha256').update(paths).digest('hex').slice(0,16);
    tile.url='data/tiles/'+id+'.json';
    mkdirSync(join(tmp,'data/tiles'),{recursive:true});
    writeFileSync(join(tmp,tile.url),paths);
    delete tile.paths;
  }
  writeFileSync(join(tmp,'data/geneva.js'),'const geneva='+JSON.stringify(map)+';');
  writeFileSync(join(tmp,'_headers'),'/data/tiles/*\n  Cache-Control: public, max-age=31536000, immutable\n');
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
const read=name=>readFileSync(join(root,name),'utf8');
const shared=['data/lanes.js','schedule.js','realtime.js','traffic.js','history.js','motion.js','journeys.js'].map(read).join('\n');
writeFileSync(join(cache,'shared.mjs'),shared+'\nexport {mergeNationalBoard,packetTimes,predictionSince,stableAnchor,createSchedule,createRealtime,createTraffic,createJourneys,travelSlot,fillGaps,segmentHistory,motionProfile,roadMotion,trafficSnapshot,originHistory,positionQuality};\n');
const durations=read('data/durations.js');
writeFileSync(join(cache,'durations.txt'),durations.slice(durations.indexOf('=')+1,durations.lastIndexOf(';')));
const catalog=lines.map(file=>{
  const source=read(file);
  return JSON.parse(source.slice(source.indexOf('=')+1,source.lastIndexOf(';')));
});
writeFileSync(join(cache,'catalog.txt'),JSON.stringify(catalog));
