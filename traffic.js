// Infomobilité (OCT / SITG), coordonnées MN95 en mètres, même repère que le plan.
const trafficEndpoint='https://app2.ge.ch/tergeoservices/rest/services/Hosted/SEGMENTS_INFOMOBILITE_LAST_RELATIONAL/FeatureServer/0/query';
const trafficTTL=5*60000;

// Le temps "fluide" du SITG est une référence routière. Il n'est pas
// le temps habituel d'un bus. Comparer le capteur à ses propres mesures
// fluides antérieures avant de modifier les durées historiques du réseau.
function relativeFlow(history,a,reference) {
  const t=a.dateheure;
  const past=(history[a.idsegment]||[]).filter(([at])=>at<t && t-at<=15*60000).slice(-5);
  const typical=past.length===5?past.map(([,s])=>s).sort((x,y)=>x-y)[2]:null;
  history[a.idsegment]=[...past,[t,a.tempsparcours]];
  // Au démarrage, seule une mesure plus rapide que le temps fluide
  // apporte un indice d'amélioration. Une mesure plus lente reste neutre.
  const ratio=typical?a.tempsparcours/typical:Math.min(1,a.tempsparcours/reference);
  return Math.min(130,Math.max(70,Math.round(ratio*100)));
}

function readTraffic(data,now,history={}) {
  if(data.error || data.exceededTransferLimit || data.spatialReference?.wkid!==2056 ||
     !Array.isArray(data.features)) throw Error('Trafic indisponible');
  const roads=[],flow={},flowAt={};
  for(const [id,series] of Object.entries(history))
    if(now-series.at(-1)[0]>15*60000) delete history[id];
  // Le SITG met les capteurs à jour par lots. Chaque mesure a sa propre durée de validité.
  const latest=new Map();
  let timestamp=0;
  for(const feature of data.features) {
    const a=feature.attributes;
    if(!Number.isFinite(a?.dateheure) || a.dateheure>now+30000 || now-a.dateheure>=trafficTTL ||
       !(a.indiceconfiance>0) || ![1,2,3].includes(a.etat)) continue;
    const key=Number.isInteger(a.idsegment)?a.idsegment:feature;
    const old=latest.get(key)?.attributes;
    if(!old || old.dateheure<a.dateheure || (old.dateheure===a.dateheure && old.etat<a.etat))
      latest.set(key,feature);
  }
  for(const {attributes:a,geometry} of latest.values()) {
    timestamp=Math.max(timestamp,a.dateheure);
    const match=/^(\d+) min (\d+) s$/.exec(a.tempsparcoursfluide);
    const normal=match && Number(match[1])*60+Number(match[2]);
    if(a.etat===1) {
      if(Number.isInteger(a.idsegment) && normal && Number.isFinite(a.tempsparcours) && a.tempsparcours>0 && a.indiceconfiance>=50) {
        flow[a.idsegment]=relativeFlow(history,a,normal);
        flowAt[a.idsegment]=a.dateheure;
      }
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
  return {timestamp,roads,flow,flowAt};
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

function trafficSnapshot({roads,timestamp,flow={},flowAt={}}) {
  const oldest=Math.min(timestamp,...Object.values(flowAt),...roads.map(r=>r.time??timestamp));
  function fresh(now) {
    if(timestamp>now+30000 || now-timestamp>=trafficTTL) return null;
    if(now-oldest<trafficTTL) return snapshot;
    const current={},times={};
    for(const [id,value] of Object.entries(flow)) {
      const t=flowAt[id]??timestamp;
      if(now-t<trafficTTL) {current[id]=value;times[id]=t}
    }
    return trafficSnapshot({timestamp,flow:current,flowAt:times,
      roads:roads.filter(r=>now-(r.time??timestamp)<trafficTTL)});
  }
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
  const snapshot={roads,timestamp,flow,flowAt,distance,slow,factor,fluid,fresh};
  return snapshot;
}

function createTraffic(request=fetch,clock=Date.now) {
  let snapshot=null,next=0,pending=false,version=0,localHistory={};
  const params=new URLSearchParams({where:'etat IN (1,2,3)',outFields:'idsegment,etat,dateheure,indiceconfiance,tempsparcours,tempsparcoursfluide',
    outSR:2056,geometryPrecision:0,f:'json'});
  async function refresh(history=localHistory) {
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
      const data=readTraffic(await response.json(),clock(),history);
      if(token===version) {
        snapshot=trafficSnapshot(data);
        return true;
      }
    } catch {
      // Une panne de la couche routière ne doit pas bloquer les horaires.
    } finally {pending=false}
  }
  function current() {
    if(snapshot) snapshot=snapshot.fresh(clock());
    return snapshot;
  }
  return {refresh,current,clear(){version++;snapshot=null;next=0;localHistory={}}};
}
