import {execFileSync} from 'node:child_process';
import {parseEnv} from 'node:util';
import {readFileSync,statSync,existsSync,writeFileSync,renameSync} from 'node:fs';

import {download} from '../cloud/national.mjs';
export {download};

export function loadIndex(date) {
  const archive='.cache/gtfs.zip';
  const name='.cache/gtfs-index-'+date+'.json';
  if(!existsSync(name) || statSync(name).mtimeMs<statSync(archive).mtimeMs)
    execFileSync('python3',['scripts/gtfs-index.py',date,archive],{stdio:'inherit'});
  return JSON.parse(readFileSync(name));
}

export async function capture(){
  const token=process.env.GTFS_RT_TOKEN || (existsSync('.dev.vars') && parseEnv(readFileSync('.dev.vars','utf8')).GTFS_RT_TOKEN);
  if(!token) throw Error('GTFS_RT_TOKEN absent du fichier .dev.vars');
  const last='.cache/gtfs-rt-at';
  if(existsSync(last) && Date.now()-Number(readFileSync(last))<31000) throw Error('Attendre 31 secondes entre deux lectures.');
  const start=Date.now();
  writeFileSync(last,String(start));
  const bytes=await download(token);
  const file='.cache/gtfs-rt.pb';
  writeFileSync(file+'.part',bytes,{mode:0o600});
  renameSync(file+'.part',file);
  console.log('GTFS-RT HTTP 200 ·',bytes.length,'octets décompressés ·',Date.now()-start,'ms');
  return bytes;
}
