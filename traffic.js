// Infomobilité (OCT / SITG), coordonnées MN95 en mètres, même repère que le plan.
const trafficEndpoint='https://app2.ge.ch/tergeoservices/rest/services/Hosted/SEGMENTS_INFOMOBILITE_LAST_RELATIONAL/FeatureServer/0/query';
const trafficTTL=5*60000;

function readTraffic(data,now) {
  if(data.error || data.exceededTransferLimit || data.spatialReference?.wkid!==2056 ||
     !Array.isArray(data.features)) throw Error('Trafic indisponible');
  const roads=[],flow={};
  const latest=Math.max(0,...data.features.map(f=>f.attributes?.dateheure).filter(t=>Number.isFinite(t) && t<=now+30000));
  let timestamp=0;
  for(const {attributes:a,geometry} of data.features) {
    if(!Number.isFinite(a?.dateheure) || a.dateheure>now+30000 || now-a.dateheure>=trafficTTL ||
       !(a.indiceconfiance>0) || ![1,2,3].includes(a.etat)) continue;
    timestamp=Math.max(timestamp,a.dateheure);
    const match=/^(\d+) min (\d+) s$/.exec(a.tempsparcoursfluide);
    const normal=match && Number(match[1])*60+Number(match[2]);
    if(a.etat===1) {
      if(a.dateheure===latest && Number.isInteger(a.idsegment) && normal && a.tempsparcours>0 && a.indiceconfiance>=50)
        flow[a.idsegment]=Math.min(130,Math.max(70,Math.round(a.tempsparcours/normal*100)));
      continue;
    }
    const ratio=normal && a.tempsparcours>normal && a.indiceconfiance>=50 ?
      Math.min(3,a.tempsparcours/normal) : 1;
    for(const path of geometry?.paths||[]) {
      if(path.length<2 || path.some(p=>!Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
      const points=path.map(([x,y])=>[x-2500000,1120000-y]);
      roads.push({points,level:a.etat,ratio,time:a.dateheure});
    }
  }
  if(!timestamp) throw Error('Mesures absentes ou périmées');
  return {timestamp,roads,flow};
}

// Retenir au plus un ralentissement concordant par arête du tracé.
function roadProfile(segment,roads) {
  const {path,lengths}=segment;
  const xs=path.map(p=>p[0]),ys=path.map(p=>p[1]);
  const minX=Math.min(...xs)-12,maxX=Math.max(...xs)+12;
  const minY=Math.min(...ys)-12,maxY=Math.max(...ys)+12;
  const factors=new Float64Array(path.length);
  for(const {points,ratio} of roads) {
    if(!(ratio>1)) continue;
    for(let j=1;j<points.length;j++) {
      const [x,y]=points[j-1],[bx,by]=points[j];
      if(Math.max(x,bx)<minX || Math.min(x,bx)>maxX || Math.max(y,by)<minY || Math.min(y,by)>maxY) continue;
      const dx=bx-x,dy=by-y,squared=dx*dx+dy*dy;
      if(!squared) continue;
      for(let i=1;i<path.length;i++) {
        const [u,v]=path[i-1],[a,b]=path[i];
        const distance=lengths[i]-lengths[i-1];
        // Même sens à 30° près et à moins de 12 m de la chaussée.
        if((a-u)*dx+(b-v)*dy < .866*distance*Math.sqrt(squared)) continue;
        const px=(a+u)/2-x,py=(b+v)/2-y;
        const t=Math.min(1,Math.max(0,(px*dx+py*dy)/squared));
        if(Math.hypot(px-dx*t,py-dy*t)<=12) factors[i]=Math.max(factors[i],ratio-1);
      }
    }
  }
  const weights=[0];
  let overlap=0;
  for(let i=1;i<path.length;i++) {
    const d=lengths[i]-lengths[i-1];
    const exposure=(segment.exposure?.[i]??100)/100;
    if(factors[i] && exposure>0) overlap+=d;
    // Les trams sont moins sensibles aux files de voitures, même sur voie mixte.
    weights.push(weights[i-1]+d*factors[i]*exposure*(segment.tram ? .35 : 1));
  }
  return overlap>=35 ? weights : null;
}

function trafficSnapshot({roads,timestamp,flow={}}) {
  const profiles=new WeakMap();
  function slow(segment) {
    if(!profiles.has(segment)) profiles.set(segment,roadProfile(segment,roads));
    return !!profiles.get(segment);
  }
  function distance(segment,fraction,planned,duration) {
    const {lengths}=segment,total=lengths.at(-1);
    const linear=total*fraction;
    if(!planned || duration<=planned || fraction<=0 || fraction>=1) return linear;
    if(!slow(segment)) return linear;
    const weights=profiles.get(segment);
    // Limiter la part imputable aux voitures (voies bus, feux prioritaires).
    const extra=Math.min(duration-planned,planned*weights.at(-1)/total);
    const elapsed=fraction*duration;
    let previous=0;
    for(let i=1;i<lengths.length;i++) {
      const at=(duration-extra)*lengths[i]/total+extra*weights[i]/weights.at(-1);
      if(at>=elapsed) return lengths[i-1]+(lengths[i]-lengths[i-1])*(elapsed-previous)/(at-previous);
      previous=at;
    }
    return linear;
  }
  function factor(segment) {
    return slow(segment)?1+profiles.get(segment).at(-1)/segment.lengths.at(-1):1;
  }
  function fluid(segment) {
    let adjustment=0,matched=false;
    for(const [id,share] of segment.flow||[]) {
      if(!Number.isFinite(flow[id])) continue;
      adjustment+=(flow[id]-100)*share/10000;
      matched=true;
    }
    return matched?1+adjustment*(segment.tram ? .35 : 1):null;
  }
  return {roads,timestamp,flow,distance,slow,factor,fluid};
}

function createTraffic(request=fetch,clock=Date.now) {
  let snapshot=null,next=0,pending=false,version=0;
  const params=new URLSearchParams({where:'etat IN (1,2,3)',outFields:'idsegment,etat,dateheure,indiceconfiance,tempsparcours,tempsparcoursfluide',
    outSR:2056,geometryPrecision:0,f:'json'});
  async function refresh() {
    const now=clock(),token=version;
    if(pending || now<next) return;
    pending=true;
    next=now+60000;
    try {
      const response=await request(trafficEndpoint+'?'+params,{credentials:'omit',referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout(10000),cache:'no-store'});
      if(!response.ok) {
        if(response.status===429) next=now+1000*Math.max(120,Number(response.headers.get('Retry-After'))||0);
        return;
      }
      const data=readTraffic(await response.json(),clock());
      if(token===version) snapshot=trafficSnapshot(data);
    } catch {
      // Une panne de la couche routière ne doit pas bloquer les horaires.
    } finally {pending=false}
  }
  function current() {
    const now=clock();
    if(snapshot && (now-snapshot.timestamp>=trafficTTL || snapshot.timestamp>now+30000)) snapshot=null;
    if(snapshot && snapshot.roads.some(r=>now-r.time>=trafficTTL)) {
      snapshot=trafficSnapshot({timestamp:snapshot.timestamp,flow:snapshot.flow,roads:snapshot.roads.filter(r=>now-r.time<trafficTTL)});
    }
    return snapshot;
  }
  return {refresh,current,clear(){version++;snapshot=null;next=0}};
}
