import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {prepare,localTime} from '../cloud/learning.mjs';
import {feedHeader} from '../cloud/gtfs-rt.mjs';
import {nationalUpdates} from '../cloud/national.mjs';
import {network,shapeNumber} from './network.mjs';

const read=name=>JSON.parse(readFileSync('.cache/'+name));
const lines=read('catalog.txt').map(prepare);
const {start,end,version}=lines[0].route;
const archive=read('durations.txt');
const inside=date=>/^\d{4}-\d\d-\d\d$/.test(date) && date>=start && date<=end &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
const date=process.argv[2] || (inside('2027-01-12')?'2027-01-12':start);
if(!inside(date)) throw Error('Date de service attendue entre '+start+' et '+end);
const files=readdirSync('.cache');
const agency=files.includes('agency.json')?read('agency.json'):null;
const candidates=[];
if(agency?.version===version && files.includes('lines.json')) {
  const shapes=new Set(read('lines.json').features.map(f=>f.properties.LIGNE));
  for(const line of agency.lines) if(!network.some(n=>n.number===line.number)) {
    candidates.push({...line,shapeFound:shapes.has(shapeNumber(line.number))});
  }
}
const comparison=files.filter(f=>/^gtfs-comparison-\d{4}-\d\d-\d\d\.json$/.test(f) &&
  inside(f.slice(16,-5))).sort().at(-1);
const score=comparison?read(comparison):null;
const samples=new Set(),coverage={};
// Rejouer seulement des bulletins locaux de la bonne édition, sans appel externe.
for(const file of files.filter(f=>/^(gtfs-rt|live-real|probe)(-\w+)?\.pb$/.test(f))) {
  try {
    const bytes=readFileSync('.cache/'+file),header=feedHeader(bytes);
    if(header.version!==version || samples.has(header.time)) continue;
    const now=header.time*1000,{date:day,minutes}=localTime(lines[0].schedule,now);
    const jobs=lines.flatMap(line=>line.schedule.day(day,null)
      .filter(r=>r.begin<=minutes && minutes<r.finish).map(run=>({line,run})));
    const result=nationalUpdates(bytes,jobs,version,now);
    if(result.status!=='ok' || !jobs.length) continue;
    samples.add(header.time);
    for(const [number,counts] of Object.entries(result.byLine)) {
      const total=coverage[number]??={};
      for(const [reason,n] of Object.entries(counts)) total[reason]=(total[reason]||0)+n;
    }
  } catch(error) {console.warn('Bulletin ignoré',file,error.message)}
}
function inspect({route,schedule}) {
  const {number}=route;
  const runs=schedule.day(date,null).filter(r=>r.shift===0);
  const stats=archive.version===version?archive.stats[number]?.all:null;
  const gaps=new Map();
  let total=0,exact=0,joined=0,straight=0,history=0;
  for(const {direction,pattern} of runs) for(const [i,id] of pattern.links.entries()) {
    const {source}=route.segments[id];
    total++;
    if(stats?.[direction+'-'+id]) history++;
    if(source===number) exact++;
    if(source==='raccord') joined++;
    if(!source) {
      straight++;
      const pair=pattern.ids.slice(i,i+2).map(id=>route.stops[id].name).join(' → ');
      gaps.set(pair,(gaps.get(pair)||0)+1);
    }
  }
  const reasons=coverage[number]||{},observations=Object.values(reasons).reduce((a,b)=>a+b,0);
  return {number,trips:runs.length,total,exact,joined,straight,borrowed:total-exact-joined-straight,
    history:stats?history:null,observations,accepted:reasons.accepted||0,reasons,
    eta:score?.lines[number]??null,gaps:[...gaps].sort((a,b)=>b[1]-a[1])};
}
const rows=lines.map(inspect);
const stamps=[...samples].sort((a,b)=>a-b).map(s=>new Date(s*1000).toISOString());
const report={date,version,stamps,historyDates:archive.version===version?archive.dates:[],etaDate:score?.date,rejected:score?.rejected,rows,candidates};
writeFileSync('.cache/quality.json',JSON.stringify(report,null,2));
const rate=(a,b)=>a!=null && b?(100*a/b).toLocaleString('fr-CH',{maximumFractionDigits:1})+' %':'—';
const label=r=>({ligne:r.number,courses:r.trips,tracé:rate(r.exact,r.total),raccords:r.joined,
  droites:r.straight,historique:rate(r.history,r.total),GTFS:rate(r.accepted,r.observations),
  'erreur absolue':r.eta?r.eta.direct.mae+' s':'—'});
console.table(rows.map(label));
const sum=key=>rows.reduce((s,r)=>s+r[key],0);
console.log(sum('straight'),'segments droits sur',sum('total'),'·',stamps.length,'bulletins · .cache/quality.html');
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const gaps=rows.flatMap(r=>r.gaps.map(([pair,n])=>({number:r.number,pair,n}))).sort((a,b)=>b.n-a.n);
const unmatched=candidates.filter(c=>!c.shapeFound).map(c=>escape(c.number));
const badge=n=>'<b style="background:'+network.find(l=>l.number===n).color+'">'+n+'</b>';
writeFileSync('.cache/quality.html',`<!doctype html><html lang="fr"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Geneva Transit · Qualité du réseau</title>
<style>body{font:16px/1.55 system-ui;background:#f4f8f6;color:#1e4050;max-width:1050px;margin:4vw auto;padding:0 18px}
h1,h2{line-height:1.15}strong{color:#087568}section{background:white;border-radius:20px;overflow:auto;padding:16px}
table{border-collapse:collapse;width:100%;text-align:right;white-space:nowrap}td,th{padding:9px;border-bottom:1px solid #e1edeb;font-variant-numeric:tabular-nums}th{font-size:14px}b{display:inline-block;text-align:center;min-width:32px;color:white;border-radius:10px;padding:2px}small{display:block;color:#506772}li{margin:7px}</style>
<strong>GENEVA TRANSIT · ${rows.length} LIGNES</strong>
<h1>Qualité du réseau</h1><p>Service du ${date} · Édition GTFS ${version}</p>
<p><strong>${sum('total').toLocaleString('fr-CH')} passages entre arrêts</strong> dont ${sum('joined')} avec un raccord reconstitué et ${sum('straight')} encore en ligne droite.</p>
<section><table><thead><tr><th>Ligne</th><th>Courses</th><th>Tracé propre</th><th>Raccords</th><th>Droites</th><th>Historique</th><th>GTFS-RT</th><th>Erreur moyenne</th></tr></thead>
<tbody>${rows.map(r=>`<tr><td>${badge(r.number)}</td>${Object.values(label(r)).slice(1).map((v,i)=>'<td>'+escape(v)+(i===5 && r.observations?'<small>'+r.accepted+' / '+r.observations+'</small>':i===6 && r.eta?'<small>'+r.eta.count+' mesures</small>':'')+'</td>').join('')}</tr>`).join('')}</tbody></table></section>
<p>Le tracé propre exclut les raccords, les droites et les tracés empruntés à d’autres lignes. Les proportions tiennent compte du nombre de courses. L’historique indique la part avec une durée habituelle disponible sur ${report.historyDates.length} jours archivés.</p>
<p>GTFS-RT · ${stamps.length} bulletins locaux ${stamps.length?'du '+stamps[0].slice(0,10)+' au '+stamps.at(-1).slice(0,10):''}. Part des courses prévues en circulation reconnues par le décodeur, annulations comprises. Une course peut figurer dans plusieurs bulletins. Cet échantillon ne mesure pas la couverture actuelle.</p>
<p>Erreur absolue moyenne des prévisions GTFS-RT par rapport aux passages observés${score?' le '+escape(score.date):''}. ${score?.rejected?score.rejected+' prévisions associées à des horaires incohérents ont été écartées. ':''}Un tiret indique une mesure indisponible. Les petits échantillons restent indicatifs.</p>
<h2>Tronçons droits à vérifier</h2><ol>${gaps.map(g=>'<li>'+badge(g.number)+' '+escape(g.pair)+' · '+g.n+' passages</li>').join('')}</ol>
${candidates.length?`<h2>Avant d’étendre le réseau</h2><p>${candidates.length} lignes TPG supplémentaires recensées dans le GTFS. La présence d’un numéro dans le SITG reste à confirmer par sens et par variante.</p>
<p><strong>${unmatched.length} lignes sans correspondance directe avec un numéro SITG</strong> · ${unmatched.join(', ')}</p>`:''}</html>`);
