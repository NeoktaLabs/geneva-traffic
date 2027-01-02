// Traitement local ou quotidien via GitHub Actions. Le CSV national est trop volumineux pour une
// alarme du Worker. Seuls les arrêts du réseau sont conservés dans .cache.
import {execFileSync,spawn} from 'node:child_process';
import {exchange} from './exchange.mjs';
import {existsSync,readFileSync,renameSync,createWriteStream,writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {pipeline} from 'node:stream/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const catalog=JSON.parse(readFileSync('.cache/catalog.txt'));
const lines=new Set(catalog.map(r=>r.number));
const curl=['--compressed','--proto','=https','--proto-redir','=https','-fsSL','--max-time','300'];
const path=date=>'.cache/network-'+date+'.csv';
function analyse(args) {
  execFileSync(process.execPath,['scripts/archive.mjs',...args],{stdio:'inherit'});
}
async function download(url,date) {
  if(existsSync(path(date))) return;
  const file=path(date)+'.part';
  const child=spawn('curl',[...curl,url],{stdio:['ignore','pipe','inherit']});
  const done=once(child,'close');
  const found=new Set();
  const day=date.split('-').reverse().join('.');
  async function* select(stream) {
    for await(const line of createInterface({input:stream,crlfDelay:Infinity})) {
      if(!line.includes(';85:881;')) continue;
      const row=line.split(';');
      if(row[0]!==day || row[2]!=='85:881' || !lines.has(row[7])) continue;
      found.add(row[7]);
      yield line+'\n';
    }
  }
  await pipeline(child.stdout,select,createWriteStream(file));
  const [status]=await done;
  if(status!==0 || !found.size) throw Error('Archive incomplète '+date);
  if(found.size!==lines.size) console.warn('Lignes sans archive',date,[...lines].filter(n=>!found.has(n)));
  renameSync(file,path(date));
}
function available(html) {
  html??=execFileSync('curl',[...curl,'https://data.opentransportdata.swiss/en/dataset/ist-daten-v2'],{encoding:'utf8',maxBuffer:8*1024*1024});
  const links=new Map();
  for(const [,url,date] of html.matchAll(/href="(https:\/\/data\.opentransportdata\.swiss\/dataset\/[\da-f-]+\/resource\/[\da-f-]+\/download\/(\d{4}-\d\d-\d\d)_istdaten\.csv)"/gi)) {
    if(date>=catalog[0].start && date<=catalog[0].end) links.set(date,url);
  }
  return links;
}

export async function dayArchive(date) {
  if(!existsSync(path(date))) {
    const url=available().get(date);
    if(!url) return null;
    await download(url,date);
  }
  return path(date);
}

export async function update(worker=null,html=null) {
  const links=available(html);
  const dates=[...links.keys()].sort();
  const latest=dates.at(-1);
  if(!latest) throw Error('Aucune archive compatible avec cette édition GTFS');
  // Lors d'une mise à jour locale, solder les comparaisons dès la parution
  // des archives. Les paires de prévisions ne quittent jamais cette machine.
  if(!worker && existsSync('.cache/gtfs-pairs.jsonl')) {
    const pairs=readFileSync('.cache/gtfs-pairs.jsonl','utf8').trim().split('\n');
    const pending=new Set(pairs.filter(Boolean).flatMap(row=>JSON.parse(row).map(p=>p.day)));
    for(const date of pending) {
      if(!links.has(date) || existsSync('.cache/gtfs-comparison-'+date+'.json')) continue;
      await download(links.get(date),date);
      execFileSync(process.execPath,['scripts/gtfs-accuracy.mjs',date],{stdio:'inherit'});
    }
  }
  const saved=JSON.parse(readFileSync('data/durations.js','utf8').split('=')[1].split(';')[0]);
  if(!worker && saved.version===catalog[0].version && saved.dates.at(-1)>=latest) {
    console.log('Données déjà à jour',latest);
    return;
  }
  // Au premier lancement, récupérer aussi un jour ouvré et un week-end
  // antérieurs pour disposer des deux types de journée.
  const previous=dates.slice(-14,-1);
  const weekend=d=>[0,6].includes(new Date(d).getUTCDay());
  for(const type of [false,true]) {
    const days=previous.filter(d=>weekend(d)===type);
    if(days.length && !days.some(d=>existsSync(path(d)))) await download(links.get(days.at(-1)),days.at(-1));
  }
  if(previous.length) await download(links.get(previous.at(-1)),previous.at(-1));
  await download(links.get(latest),latest);
  const files=previous.filter(d=>existsSync(path(d))).slice(-13).map(path);
  if(!files.length) throw Error('Une journée antérieure est requise pour la comparaison.');
  if(worker) {
    for(const date of [...previous.filter(d=>existsSync(path(d))),latest]) {
      const journal=await worker.read(date,catalog[0].version);
      writeFileSync('.cache/forecasts-'+date+'.json',JSON.stringify(journal));
    }
  }
  analyse([...files,'--check='+path(latest),'--dry-run']);
  analyse([...files,path(latest)]);
  execFileSync(process.execPath,['scripts/build.mjs'],{stdio:'inherit'});
  if(worker) {
    const archive=JSON.parse(readFileSync('.cache/durations.txt'));
    console.log('Modèle publié pour le',await worker.publish(archive,JSON.parse(readFileSync('.cache/precision.json'))));
  }
}
const watch=process.argv.includes('--watch');
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) do {
  try { await update(process.argv.includes('--sync')?exchange(process.env):null); }
  catch(error) {
    if(!watch) throw error;
    console.error(error.message);
  }
  if(watch) {
    const next=new Date();
    next.setHours(3,30,0,0);
    if(next<=new Date()) next.setDate(next.getDate()+1);
    await sleep(Math.max(1000,next-Date.now()));
  }
} while(watch);
