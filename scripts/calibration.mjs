// Une comparaison par course et par tronçon. Les clés temporelles sont
// exprimées en secondes du jour de service, y compris après minuit.
export function median(values) {
  const sorted=values.slice().sort((a,b)=>a-b),m=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[m]:(sorted[m-1]+sorted[m])/2;
}

export function spread(values,center) {
  const errors=values.map(n=>Math.abs(n-center)).sort((a,b)=>a-b);
  return Math.round(errors[Math.ceil(errors.length*.8)-1]);
}

export function calibration() {
  const starts=new Map(),residuals=new Map();
  function add(groups,row,slot,value,pair) {
    const periods=[slot,'all'];
    if(groups===starts && Number.isFinite(row.start)) {
      const dow=new Date(Date.parse(row.date)+row.planned*1000).getUTCDay();
      periods.push('d'+dow+'-'+slot%4);
    }
    for(const period of periods) {
      const key=row.number+'/'+period+'/'+row.link;
      if(!groups.has(key)) groups.set(key,{values:[],days:new Set(),rounded:0});
      const group=groups.get(key);
      if(row.start%60===0) group.rounded++;
      group.values.push(value);
      if(pair) (group.pairs??=[]).push(pair);
      group.days.add(row.date);
    }
  }
  function day(rows,forecasts,departures) {
    for(const row of departures) {
      const delay=row.start-row.planned;
      if(delay>=-120 && delay<=900) add(starts,row,row.slot,delay);
    }
    const actual=new Map();
    for(const row of rows) {
      const {planned,number,link}=row;
      if(!Number.isInteger(planned)) continue;
      const key=[number,link,planned].join('/');
      actual.set(key,actual.has(key)?null:row);
    }
    const used=new Set();
    let count=0,error=0;
    for(const [number,link,planned,at,eta,correction,slot,direct,neutral,impact] of forecasts) {
      const key=[number,link,planned].join('/');
      const row=actual.get(key);
      if(!row || used.has(key) || ![at,eta,correction,slot].every(Number.isInteger) ||
         slot<0 || slot>7 || Math.abs(correction)>20 || eta-at<10 || at>=row.end) continue;
      used.add(key);
      const delta=row.end-eta;
      if(Math.abs(delta)>180) continue;
      // Apprendre le biais de la simulation avant correction, pour ne pas
      // annuler une correction efficace au prochain cycle.
      const pair=[direct,neutral,impact].every(Number.isInteger) && direct>at ?
        {date:row.date,actual:row.end,direct,neutral,impact}:null;
      add(residuals,row,slot,delta+correction,pair);
      count++;
      error+=Math.abs(delta);
    }
    return {count,mae:count?Math.round(error/count):null};
  }
  // Rejouer les mêmes arrivées avec des pondérations bornées. Garder les
  // réglages par défaut si le gain moyen est inférieur à une seconde.
  function weights(pairs) {
    if(!pairs || pairs.length<12 || new Set(pairs.map(p=>p.date)).size<2) return null;
    const roads=pairs.filter(p=>Math.abs(p.impact)>=5).length>=8?[45,0,20,70]:[45];
    let best,baseline;
    for(const mix of [40,0,20,60]) for(const road of roads) {
      const residual=pairs.map(({actual,direct,neutral,impact})=>
        actual-direct-Math.round(Math.max(-60,Math.min(60,mix*(neutral+road*impact/100-direct)/100))));
      const score=residual.reduce((n,v)=>n+Math.abs(v),0)/pairs.length;
      const candidate={mix,road,residual,score};
      baseline??=candidate;
      if(!best || score<best.score) best=candidate;
    }
    return best.score<=baseline.score-1?best:baseline;
  }
  function summarize(groups,origin) {
    const result={};
    for(const [id,{days,values,rounded,pairs}] of groups) {
      if(values.length<12 || days.size<2) continue;
      const [number,slot,key]=id.split('/');
      const learned=weights(pairs);
      const sample=learned?.residual??values;
      const middle=median(sample);
      const adjustment=origin?Math.max(0,Math.min(150,Math.round(middle))):
        Math.max(-20,Math.min(20,Math.round(middle*.6)));
      const line=result[number]??={};
      const entry=[adjustment,sample.length,spread(sample,adjustment)];
      if(learned) entry.push(learned.mix,learned.road);
      if(origin) entry.push(Math.round(100*rounded/values.length));
      (line[slot]??={})[key]=entry;
    }
    return result;
  }
  return {day,result:()=>({origins:summarize(starts,true),errors:summarize(residuals,false)})};
}

// Le bilan reste indépendant des filtres d'apprentissage. Conserver les
// grosses erreurs et les comparaisons faites après une arrivée déjà passée.
export function dailyReport(date,numbers,rows,forecasts,departures) {
  const actual=new Map(),seen=new Set(),ticks=[],visible=new Map();
  const groups=new Map(numbers.map(n=>[n,{errors:[],early:0,links:new Map(),tracked:0,missing:0}]));
  for(const row of rows) {
    const key=[row.number,row.link,row.planned].join('/');
    actual.set(key,actual.has(key)?null:row);
  }
  for(const sample of forecasts) {
    const [number,link,planned,at,eta]=sample;
    if(number==='@') {
      ticks.push(link);
      for(const id of sample.slice(2)) {
        if(!visible.has(id)) visible.set(id,[]);
        visible.get(id).push(link);
      }
      continue;
    }
    const key=[number,link,planned].join('/');
    const row=actual.get(key),g=groups.get(number);
    if(!g || !row || seen.has(key) || !Number.isInteger(eta) || !Number.isInteger(at) || eta-at<10) continue;
    seen.add(key);
    const error=Math.abs(row.end-eta);
    g.errors.push(error);
    // Un seul échantillon par arrivée, pris avant le passage réel. Les
    // cumuls permettent de pondérer chaque arrivée de la semaine à égalité.
    const direct=sample[7];
    if(at<row.end && Number.isInteger(direct) && Number.isInteger(row.scheduledArrival)) {
      const totals=g.paired??=Array(8).fill(0);
      const peak=row.slot===1||row.slot===3;
      for(const i of peak?[0,4]:[0]) {
        totals[i]++;
        totals[i+1]+=error;
        totals[i+2]+=Math.abs(row.end-direct);
        totals[i+3]+=Math.abs(row.end-row.scheduledArrival);
      }
    }
    if(at<row.start) g.early++;
    if(!g.links.has(link)) g.links.set(link,[]);
    g.links.get(link).push(error);
  }
  ticks.sort((a,b)=>a-b);
  const runs=new Map();
  for(const dep of departures) {
    const key=[dep.number,dep.link,dep.planned].join('/');
    runs.set(key,runs.has(key)?null:dep);
  }
  for(const [key,dep] of runs) {
    if(!dep || !(dep.end>dep.start)) continue;
    let lo=0,hi=ticks.length;
    while(lo<hi) {
      const mid=(lo+hi)>>1;
      if(ticks[mid]<dep.start) lo=mid+1;else hi=mid;
    }
    // Deux relevés pendant le parcours réel au minimum. Aucune pénalité
    // pour une carte fermée ou une course impossible à identifier.
    if(!(ticks[lo+1]<dep.end)) continue;
    const g=groups.get(dep.number);
    g.tracked++;
    if(!visible.get(key)?.some(t=>t>=dep.start && t<dep.end)) g.missing++;
  }
  const lines={};
  for(const [number,g] of groups) {
    const {errors,early,tracked,missing}=g;
    const worst=[...g.links].filter(([,values])=>values.length>=3)
      .map(([key,v])=>[key,v.length,median(v)]).sort((a,b)=>b[2]-a[2]).slice(0,3);
    lines[number]={count:errors.length,median:errors.length?median(errors):null,
      under:errors.filter(v=>v<30).length,early,large:errors.filter(v=>v>180).length,tracked,missing,worst};
    if(g.paired) lines[number].paired=g.paired;
  }
  return {date,lines};
}
