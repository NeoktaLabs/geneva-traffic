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
  function add(groups,row,slot,value) {
    for(const period of [slot,'all']) {
      const key=row.number+'/'+period+'/'+row.link;
      if(!groups.has(key)) groups.set(key,{values:[],days:new Set()});
      const group=groups.get(key);
      group.values.push(value);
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
    for(const [number,link,planned,at,eta,correction,slot] of forecasts) {
      const key=[number,link,planned].join('/');
      const row=actual.get(key);
      if(!row || used.has(key) || ![at,eta,correction,slot].every(Number.isInteger) ||
         slot<0 || slot>7 || Math.abs(correction)>20 || eta-at<10 || at>=row.end) continue;
      used.add(key);
      const delta=row.end-eta;
      if(Math.abs(delta)>180) continue;
      // Apprendre le biais de la simulation avant correction, pour ne pas
      // annuler une correction efficace au prochain cycle.
      add(residuals,row,slot,delta+correction);
      count++;
      error+=Math.abs(delta);
    }
    return {count,mae:count?Math.round(error/count):null};
  }
  function summarize(groups,origin) {
    const result={};
    for(const [id,{days,values}] of groups) {
      if(values.length<12 || days.size<2) continue;
      const [number,slot,key]=id.split('/');
      const middle=median(values);
      const adjustment=origin?Math.max(0,Math.min(150,Math.round(middle))):
        Math.max(-20,Math.min(20,Math.round(middle*.6)));
      const line=result[number]??={};
      (line[slot]??={})[key]=[adjustment,values.length,spread(values,adjustment)];
    }
    return result;
  }
  return {day,result:()=>({origins:summarize(starts,true),errors:summarize(residuals,false)})};
}
