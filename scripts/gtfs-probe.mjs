import {loadIndex} from './gtfs-fetch.mjs';
import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {capture} from './gtfs-fetch.mjs';
import {feedHeader,decodeFeed,matchesOperator,analyseFeed} from '../cloud/gtfs-rt.mjs';
import {createTrial} from './gtfs-model.mjs';

const local=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich'});
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const archive='.cache/gtfs.zip';
const stamp='.cache/gtfs-rt-accepted';
async function probe(args) {
  const runtime=args.includes('--workerd');
  const files=args.filter(a=>a!=='--workerd');
  if(files.some(file=>!file.endsWith('.pb'))) throw Error('Utiliser --workerd et/ou des fichiers .pb');
  mkdirSync('.cache',{recursive:true});
  if(!existsSync(archive)) throw Error('Archive .cache/gtfs.zip absente. Voir npm run download.');
  const trial=createTrial(json('.cache/catalog.txt'),json('.cache/durations.txt'));
  let previous=!files.length && existsSync(stamp) ? Number(readFileSync(stamp)) : 0;
  let index;
  for(const file of files.length?files:[null]) {
    const bytes=file?readFileSync(file):await capture();
    const received=Math.floor(Date.now()/1000);
    const h=feedHeader(bytes);
    const date=local.format(h.time*1000);
    if(index?.date!==date) index=loadIndex(date);
    const accept=matchesOperator(index);
    const feed=decodeFeed(bytes,accept);
    const matches=new Map();
    const report=analyseFeed(feed,index,file?h.time:received,previous,m=>matches.set(m.key,m));
    console.log({mode:file?'relecture à la publication':'direct',...report});
    if(report.status!=='compatible') {
      process.exitCode=1;
      continue;
    }
    console.log('Simulation sur les lignes de la carte',trial(index,h.time,matches));
    previous=h.time;
    if(!file) writeFileSync(stamp,String(previous));
    if(runtime) {
      const {checkRuntime}=await import('./gtfs-runtime.mjs');
      await checkRuntime(bytes,index,feed);
    }
  }
}
probe(process.argv.slice(2)).catch(error=>{
  console.error('Test GTFS-RT interrompu.',error.message);
  process.exitCode=1;
});
