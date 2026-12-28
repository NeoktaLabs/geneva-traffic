import {trafficSnapshot} from '../.cache/shared.mjs';

// Même calcul que pour une carte nouvellement ouverte, avec le trafic activé.
// Le journal ne contient ni identifiant de course ni donnée de visiteur.
export function projections(lines,live,archive,now) {
  const byDate=new Map();
  const traffic=live.traffic && now-live.traffic.timestamp<300000?trafficSnapshot(live.traffic):null;
  for(const line of lines) {
    for(const run of line.day||[]) {
      const packet=live.trips[run.key];
      if(!packet?.changes || !(packet.anchor>=0) || now-packet.at>=30000) continue;
      const minute=packet.checked+run.shift+(now-packet.at)/60000;
      const current=line.shared(run,packet,minute,now);
      const pos=line.schedule.locate(current,minute,traffic,live.model,archive);
      if(!pos?.live || pos.live.tentative || pos.next-1!==packet.anchor) continue;
      const i=pos.next-1;
      const at=Math.round((minute-run.shift)*60),eta=Math.round(pos.arrive*60);
      if(eta-at<10) continue;
      const rows=byDate.get(run.serviceDate)||[];
      const link=run.direction+'-'+run.pattern.links[i];
      rows.push([line.route.number,link,Math.round(run.times[i][1]*60),at,eta,pos.profile.correction,pos.profile.slot]);
      byDate.set(run.serviceDate,rows);
    }
  }
  return byDate;
}

export function journal(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS predictions (day TEXT, tick INTEGER, version TEXT, data TEXT, PRIMARY KEY(day,tick))');
  return {
    write(batches,now,version) {
      const tick=Math.floor(now/30000);
      for(const [date,rows] of batches)
        sql.exec('INSERT OR IGNORE INTO predictions VALUES (?,?,?,?)',date,tick,version,JSON.stringify(rows));
    },
    prune(now) {
      const cutoff=new Date(now-16*86400000).toISOString().slice(0,10);
      sql.exec('DELETE FROM predictions WHERE rowid IN (SELECT rowid FROM predictions WHERE day < ? LIMIT 240)',cutoff);
    },
    read(date,version) {
      const rows=[];
      for(const row of sql.exec('SELECT data FROM predictions WHERE day=? AND version=? ORDER BY tick',date,version))
        rows.push(...JSON.parse(row.data));
      return {version,date,rows};
    }
  };
}

// Le service de calcul ne peut transmettre que des agrégats numériques
// correspondant à notre édition GTFS et aux lignes de ce déploiement.
export function validArchive(data,lines,today) {
  if(!data || data.version!==lines[0].route.version || !Array.isArray(data.dates) ||
      data.dates.length<2 || data.dates.length>14 ||
      Object.keys(data).some(k=>!['version','dates','stats','origins','errors'].includes(k))) return false;
  const {start,end}=lines[0].route;
  if(data.dates.some((day,i)=>!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0,10)!==day || day>=today || day<start || day>end ||
    (i>0 && day<=data.dates[i-1]))) return false;
  const numbers=new Set(lines.map(l=>l.route.number));
  const dict=v=>v && typeof v==='object' && !Array.isArray(v);
  for(const {route} of lines) {
    if(![0,1].every(d=>Object.keys(data.stats?.[route.number]?.all||{}).some(k=>k.startsWith(d+'-')))) return false;
  }
  for(const type of ['stats','origins','errors']) {
    if(!dict(data[type])) return false;
    for(const [n,line] of Object.entries(data[type])) {
      if(!numbers.has(n) || !dict(line)) return false;
      for(const [slot,entries] of Object.entries(line)) {
        if(!/^(all|[0-7])$/.test(slot) || !dict(entries)) return false;
        for(const [link,v] of Object.entries(entries)) {
          if(!/^[01]-\d{1,10}$/.test(link) || !Array.isArray(v) || !Number.isInteger(v[0]) ||
             !Number.isInteger(v[1]) || v[1]<(type==='stats'?5:12) || v[1]>100000 ||
             !Number.isInteger(v.at(-1)) || v.at(-1)<0 || v.at(-1)>1000) return false;
          if(type==='stats') {
            if(v.length!==4 || v[0]<10 || v[0]>600 ||
              (v[2]!==null && (!Number.isInteger(v[2]) || v[2]<0 || v[2]>180))) return false;
          } else if(v.length!==3 || (type==='origins'?(v[0]<0 || v[0]>150):Math.abs(v[0])>20)) return false;
        }
      }
    }
  }
  return true;
}
