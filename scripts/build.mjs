// Seuls les fichiers nécessaires au navigateur sont inclus dans les assets du Worker.
import {copyFileSync,mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=join(root,'dist');
const tmp=mkdtempSync(join(root,'.build-'));
const assets=[
  'index.html','demo.html','styles.css','live.css','journeys.js','app.js','line.js','map.js','schedule.js','realtime.js',
  'data/geneva.js',...[1,10,11,22,25].map(n=>'data/line'+n+'.js')
];
try {
  mkdirSync(join(tmp,'data'));
  for (const name of assets) copyFileSync(join(root,name),join(tmp,name));
  rmSync(output,{recursive:true,force:true});
  renameSync(tmp,output);
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
