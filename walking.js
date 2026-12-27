// Réseau à pied indépendant du plan SITG. Les identifiants des nœuds OSM
// préservent les différences de niveau aux ponts et passages souterrains.
function footRouter({xy,ways,names}) {
  const count=xy.length/2;
  const capacity=ways.reduce((n,w)=>n+2*(w.length-2),0);
  const head=new Int32Array(count).fill(-1),next=new Int32Array(capacity);
  const to=new Int32Array(capacity),street=new Uint16Array(capacity);
  const point=i=>[xy[2*i],xy[2*i+1]];
  const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  let edge=0;
  function add(a,b,label) {
    next[edge]=head[a];head[a]=edge;to[edge]=b;street[edge++]=label;
  }
  for(const w of ways) {
    for(let i=2;i<w.length;i++) {
      const a=w[i-1],b=w[i];
      if(xy[2*a]==null || xy[2*b]==null) continue;
      add(a,b,w[0]<0?~w[0]:w[0]);
      if(w[0]>=0) add(b,a,w[0]);
    }
  }
  // Rattacher la position au tronçon le plus proche, y compris au milieu
  // d'une longue rue. La petite liaison hors réseau reste en pointillés.
  // Un quai peut être dessiné par une voie isolée de quelques mètres.
  // Écarter ces impasses déconnectées lors du second essai uniquement.
  function isolated(a) {
    const seen=new Set([a]);
    for(const id of seen) {
      for(let e=head[id];e>=0;e=next[e]) seen.add(to[e]);
      if(seen.size>8) return false;
    }
    return true;
  }
  function snap(p,skipIslands=false) {
    const candidates=[];
    let best=35;
    for(let a=0;a<count;a++) {
      const x=xy[2*a],y=xy[2*a+1];
      for(let e=head[a];e>=0;e=next[e]) {
        const b=to[e],u=xy[2*b],v=xy[2*b+1];
        if(p[0]<Math.min(x,u)-best-4 || p[0]>Math.max(x,u)+best+4 ||
           p[1]<Math.min(y,v)-best-4 || p[1]>Math.max(y,v)+best+4) continue;
        const dx=u-x,dy=v-y;
        const t=Math.max(0,Math.min(1,((p[0]-x)*dx+(p[1]-y)*dy)/(dx*dx+dy*dy||1)));
        const q=[x+t*dx,y+t*dy],d=dist(q,p);
        if(d>best+4 || d>35 || (skipIslands && isolated(a))) continue;
        candidates.push({a,b,q,d,t,label:street[e]});
        best=Math.min(d,best);
      }
    }
    return candidates.filter(c=>c.d<=best+4);
  }
  // A* avec file de priorité, coût en mètres et respect du sens piéton.
  return function route(origin,goal,retry=false) {
    const starts=snap(origin,retry),ends=snap(goal,retry);
    if(!starts.length || !ends.length) return null;
    const cost=new Float64Array(count).fill(Infinity);
    const prev=new Int32Array(count).fill(-1),labels=new Uint16Array(count);
    const heap=[],seeds=new Map();
    let best=Infinity,finish=null;
    function push(id,g,parent,label) {
      if(g>=cost[id]) return;
      cost[id]=g;prev[id]=parent;labels[id]=label;
      const item={id,g,f:g+dist(point(id),goal)};
      let i=heap.length;
      while(i>0 && heap[(i-1)>>1].f>item.f) {
        heap[i]=heap[(i-1)>>1];i=(i-1)>>1;
      }
      heap[i]=item;
    }
    function pop() {
      const item=heap[0],last=heap.pop();
      let i=0;
      while(i*2+1<heap.length) {
        let j=i*2+1;
        if(j+1<heap.length && heap[j+1].f<heap[j].f) j++;
        if(heap[j].f>=last.f) break;
        heap[i]=heap[j];i=j;
      }
      if(heap.length) heap[i]=last;
      return item;
    }
    for(const s of starts) {
      const g=s.d*4+dist(s.q,point(s.b));
      if(g<cost[s.b]) {seeds.set(s.b,s);push(s.b,g,-1,s.label)}
      for(const e of ends) {
        if(s.a!==e.a || s.b!==e.b || s.t>e.t) continue;
        const total=4*(s.d+e.d)+dist(s.q,e.q);
        if(total<best) {best=total;finish={s,e}}
      }
    }
    while(heap.length) {
      const {id,g,f}=pop();
      if(f>=best) break;
      if(g>cost[id]) continue;
      const p=point(id);
      for(const e of ends) if(e.a===id) {
        const total=g+dist(p,e.q)+4*e.d;
        if(total<best) {best=total;finish={id,e}}
      }
      for(let i=head[id];i>=0;i=next[i]) push(to[i],g+dist(p,point(to[i])),id,street[i]);
    }
    if(!finish) {
      if(!retry && (starts.every(s=>isolated(s.a)) || ends.every(e=>isolated(e.a))))
        return route(origin,goal,true);
      return null;
    }
    const path=[],roads=[];
    function append(p,label) {
      if(path.length && dist(path.at(-1),p)<.4) return;
      if(path.length) roads.push(names[label]);
      path.push(p);
    }
    if(finish.s) append(finish.s.q);
    else {
      const stack=[];
      for(let j=finish.id;j>=0;j=prev[j]) stack.push(j);
      append(seeds.get(stack.at(-1)).q);
      for(const j of stack.reverse()) append(point(j),labels[j]);
    }
    append(finish.e.q,finish.e.label);
    const approach=dist(origin,path[0]),last=dist(path.at(-1),goal);
    let length=approach;
    const turns=[];
    for(let i=1;i<path.length;i++) {
      if(i>=2) {
        let a=i-2,b=i;
        const corner=path[i-1];
        while(a>0 && dist(path[a],corner)<7) a--;
        while(b<path.length-1 && dist(path[b],corner)<7) b++;
        const x=corner[0]-path[a][0],y=corner[1]-path[a][1];
        const u=path[b][0]-corner[0],v=path[b][1]-corner[1];
        const angle=Math.atan2(x*v-y*u,x*u+y*v);
        if(Math.abs(angle)>.78 && length>5 && (!turns.length || length-turns.at(-1).at>=14))
          turns.push({xy:corner,at:Math.round(length),side:angle>0?'droite':'gauche',road:roads[i-1]});
      }
      length+=dist(path[i-1],path[i]);
    }
    return {path,road:roads[0],turn:turns[0],length:Math.round(length+last),approach,last,
      stairs:roads.includes('Escaliers')};
  };
}

// Charger les rues uniquement après une demande de guidage. Dans le site,
// effectuer le calcul dans un thread dédié pour laisser la carte fluide.
if(typeof importScripts==='function') {
  importScripts('data/foot.js');
  const route=footRouter(footData);
  self.onmessage=({data})=>self.postMessage({id:data.id,result:route(data.from,data.to)});
}
function createWalking() {
  let worker,loading,id=0;
  const pending=new Map();
  return function walk(from,to) {
    if(location.protocol==='file:') {
      loading??=new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src='data/foot.js';
        script.onload=()=>resolve(footRouter(footData));
        script.onerror=()=>{loading=null;reject(Error('Réseau indisponible'))};
        document.head.append(script);
      });
      return loading.then(route=>route(from,to));
    }
    return new Promise((resolve,reject)=>{
      if(!worker) {
        worker=new Worker('walking.js');
        worker.onmessage=({data})=>{
          pending.get(data.id)?.resolve(data.result);
          pending.delete(data.id);
        };
        worker.onerror=()=>{
          for(const job of pending.values()) job.reject(Error('Réseau indisponible'));
          pending.clear();worker.terminate();worker=null;
        };
      }
      pending.set(++id,{resolve,reject});
      worker.postMessage({from,to,id});
    });
  };
}
