import {trafficSnapshot} from '../.cache/shared.mjs';

// Même calcul que pour une carte nouvellement ouverte, avec le trafic activé.
// Le journal ne contient ni identifiant de course ni donnée de visiteur.
export function projections(lines,live,archive,now,monitor=false) {
  const byDate=new Map(),coverage=new Map();
  if(monitor) {
    const local=lines[0].schedule.now(new Date(now));
    const day=local.slice(0,10);
    const at=(Date.parse(local+'Z')-Date.parse(day))/1000;
    coverage.set(day,['@',at]);
    if(at<6*3600) coverage.set(new Date(Date.parse(day)-86400000).toISOString().slice(0,10),['@',at+86400]);
  }
  const traffic=live.traffic?trafficSnapshot(live.traffic).fresh(now):null;
  for(const line of lines) {
    for(const run of line.day||[]) {
      const packet=live.trips[run.key];
      if(!packet?.changes || now-packet.at>=90000) continue;
      const minute=packet.checked+run.shift+(now-packet.at)/60000;
      const current=line.shared(run,packet,minute,now);
      const pos=line.schedule.locate(current,minute,traffic,live.model,archive);
      if(pos && coverage.has(run.serviceDate)) {
        const origin=run.direction+'-'+run.pattern.ids[0].split(':')[3];
        coverage.get(run.serviceDate).push([line.route.number,origin,Math.round(run.times[0][1]*60)].join('/'));
      }
      if(!pos?.live || pos.waiting || pos.next-1!==packet.anchor || now-packet.at>=30000) continue;
      const i=pos.next-1;
      const at=Math.round((minute-run.shift)*60),eta=Math.round(pos.arrive*60);
      if(eta-at<10) continue;
      const rows=byDate.get(run.serviceDate)||[];
      const link=run.direction+'-'+run.pattern.links[i];
      const sample=[line.route.number,link,Math.round(run.times[i][1]*60),at,eta,pos.profile.correction,pos.profile.slot];
      // Même arrêt et même bulletin que la carte. Exclure les retards
      // propagés et les réponses de secours du comparatif GTFS-RT.
      if(packet.source==='gtfs-rt' && current.changes[i+1]?.[0]!=null)
        sample.push(Math.round(current.times[i+1][0]*60));
      rows.push(sample);
      byDate.set(run.serviceDate,rows);
    }
  }
  for(const [day,row] of coverage) {
    if(!byDate.has(day)) byDate.set(day,[]);
    byDate.get(day).push(row);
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
        if((!/^(all|[0-7])$/.test(slot) && !(type==='origins' && /^d[0-6]-[0-3]$/.test(slot))) || !dict(entries)) return false;
        for(const [link,v] of Object.entries(entries)) {
          if(!/^[01]-\d{1,10}$/.test(link) || !Array.isArray(v) || !Number.isInteger(v[0]) ||
             !Number.isInteger(v[1]) || v[1]<(type==='stats'?5:12) || v[1]>100000 ||
             !Number.isInteger(v.at(-1)) || v.at(-1)<0 || v.at(-1)>1000) return false;
          if(type==='stats') {
            if(v.length!==4 || v[0]<10 || v[0]>600 ||
              (v[2]!==null && (!Number.isInteger(v[2]) || v[2]<0 || v[2]>180))) return false;
          } else if(type==='origins') {
            if(![3,4].includes(v.length) || v[0]<0 || v[0]>150 || !Number.isInteger(v[2]) ||
               v[2]<0 || v[2]>1000 || v[3]>100) return false;
          } else if(v.length!==3 || Math.abs(v[0])>20) return false;
        }
      }
    }
  }
  return true;
}


// Le tableau de bord ne reçoit que des indicateurs agrégés. Les noms
// proviennent du catalogue du Worker, jamais de la requête de publication.
export function checkReports(reports,archive,lines) {
  if(!Array.isArray(reports) || reports.length>archive.dates.length) return false;
  const count=v=>Number.isInteger(v) && v>=0 && v<=1000000;
  const duration=v=>Number.isFinite(v) && v>=0 && v<=172800;
  const seen=new Set();
  for(const report of reports) {
    if(!report || seen.has(report.date) || !archive.dates.includes(report.date) ||
      !report.lines || Object.keys(report.lines).length!==lines.length ||
      Object.keys(report).length!==2) return false;
    seen.add(report.date);
    for(const {route} of lines) {
      const g=report.lines[route.number];
      if(!g || Object.keys(g).length!==(g.paired?9:8) || ![g.count,g.under,g.early,g.large,g.tracked,g.missing].every(count) ||
        g.under+g.large>g.count || g.early>g.count || g.missing>g.tracked ||
        (g.count?!duration(g.median):g.median!==null) || !Array.isArray(g.worst) || g.worst.length>3) return false;
      if(g.paired) {
        const a=g.paired;
        if(!Array.isArray(a)||a.length!==8||!count(a[0])||a[0]>g.count||!count(a[4])||a[4]>a[0]||
           a.some(x=>!Number.isSafeInteger(x)||x<0)||
           [1,2,3].some(i=>a[i]>a[0]*172800 || a[i+4]>a[i] || a[i+4]>a[4]*172800)) return false;
      }
      for(const row of g.worst) {
        if(!Array.isArray(row) || row.length!==3 || typeof row[0]!=='string' || !/^[01]-\d{1,6}$/.test(row[0]) ||
          !route.segments[Number(row[0].slice(2))] || !count(row[1]) || row[1]<3 || row[1]>g.count || !duration(row[2])) return false;
      }
    }
  }
  return true;
}

export function dashboard(sql,lines,version,today) {
  const since=new Date(Date.parse(today)-30*86400000).toISOString().slice(0,10);
  const days=[];
  const names={};
  for(const {route,schedule} of lines) {
    const labels=names[route.number]={};
    for(const p of route.patterns) for(const [i,link] of p.links.entries()) {
      labels[link]=p.ids.slice(i,i+2).map(id=>schedule.short(route.stops[id].name)).join(' → ');
    }
  }
  for(const row of sql.exec('SELECT data FROM accuracy WHERE version=? AND day>=? AND day<? ORDER BY day',version,since,today)) {
    const day=JSON.parse(row.data);
    for(const [n,g] of Object.entries(day.lines)) {
      g.worst=g.worst.map(([link,count,error])=>[names[n][link.slice(2)]||link,count,error]);
    }
    days.push(day);
  }
  return {numbers:lines.map(l=>l.route.number),days,today};
}
