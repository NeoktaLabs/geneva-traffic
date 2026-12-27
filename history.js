// Minutes civiles à Genève, y compris pour un service qui se termine le lendemain.
function travelSlot(date,minute) {
  const day=new Date(Date.parse(date)+minute*60000);
  const hour=day.getUTCHours();
  const period=hour<6 || hour>=19 ? 0 : hour<9 ? 1 : hour<16 ? 2 : 3;
  return period+([0,6].includes(day.getUTCDay())?4:0);
}

function segmentHistory(route,run,i,traffic,stats) {
  const link=run.pattern.links[i];
  const entry=stats?.[run.direction+'-'+link];
  if(!entry) return null;
  const segment=route.segments[link];
  const slow=traffic && segment.source===route.number && traffic.slow(segment);
  const match=(slow && entry.slow) || entry.all;
  if(!match || !Number.isFinite(match[0]) || match[0]<10 || match[0]>600 ||
     !Number.isInteger(match[1]) || match[1]<5) return null;
  return {minutes:match[0]/60,count:match[1],slow:!!(slow && entry.slow)};
}

// Répartir le temps disponible entre deux prévisions fiables. Préserver les
// attentes aux arrêts et ne jamais extrapoler un départ ou une arrivée finale.
function fillGaps(route,run,traffic,model) {
  if(!model || !run.changes || run.cancelled || run.departureUncertain) return run;
  let times=null;
  for(let a=0;a<run.times.length-2;a++) {
    if(run.changes[a][1]==null) continue;
    let b=a+1;
    while(b<run.times.length && run.changes[b].every(v=>v==null)) b++;
    if(b===a+1 || b===run.times.length || run.changes[b][0]==null) continue;
    const weights=[];
    let available=run.times[b][0]-run.times[a][1];
    for(let i=a;i<b;i++) {
      if(travelSlot(run.serviceDate,run.times[i][1])!==model.slot) break;
      const typical=segmentHistory(route,run,i,traffic,model.stats[route.number]);
      if(!typical) break;
      weights.push(typical.minutes);
      if(i>a) available-=run.times[i][1]-run.times[i][0];
    }
    if(weights.length!==b-a || available<=0) continue;
    const scale=available/weights.reduce((sum,n)=>sum+n,0);
    times??=run.times.slice();
    for(let i=a+1;i<b;i++) {
      const [arr,dep,pickup]=run.times[i];
      const arrival=times[i-1][1]+scale*weights[i-a-1];
      times[i]=[arrival,arrival+(dep-arr),pickup];
    }
    a=b-1;
  }
  return times?{...run,times,interpolated:true}:run;
}
