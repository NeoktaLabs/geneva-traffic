// Les horaires partagent souvent le même profil à quelques minutes de décalage.
function unpackRoute({profiles,trips,...route}) {
  for(const trip of Object.values(trips)) {
    const [start,index]=trip.times;
    trip.times=profiles[index].map(([a,d,pickup])=>[start+a,start+d,pickup]);
  }
  return {...route,trips};
}

function createCatalog(prepare) {
  // Les scripts intégrés du dossier source restent utilisables en file://.
  const entries=geneva.lines || offlineRoutes;
  const order=new Map(entries.map((entry,i)=>[entry.number,i]));
  const pending=new Map();
  const routes=[];
  function install(entry,data) {
    data.color=entry.color;
    prepare(data);
    routes.push(data);
    routes.sort((a,b)=>order.get(a.number)-order.get(b.number));
    entry.ready=true;
  }
  entries.forEach(entry=>{
    if(!entry.url) install(entry,entry);
  });
  async function fetchRoute(entry) {
    const response=await fetch(entry.url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)});
    if(!response.ok) throw Error('Horaires indisponibles');
    const data=await response.json();
    if(data.version!==entry.version || data.number!==entry.number) throw Error('Horaires incompatibles');
    install(entry,unpackRoute(data));
  }
  // Quatre téléchargements au maximum. Une sélection explicite peut
  // remonter dans la file même si le chargement général est en cours.
  let running=0;
  const queue=[];
  function drain() {
    while(queue.length && running<4) {
      const task=queue.shift();
      running++;
      fetchRoute(task.entry).then(task.resolve,task.reject).finally(()=>{
        pending.delete(task.entry);
        running--;
        drain();
      });
    }
  }
  function prioritize(list) {
    if(!queue.length) return;
    const rank=new Map(list.map((r,i)=>[r,i]));
    queue.sort((a,b)=>(rank.get(a.entry)??Infinity)-(rank.get(b.entry)??Infinity));
  }
  function load(list,progress) {
    const tasks=list.filter(e=>!e.ready).map(entry=>{
      if(!pending.has(entry)) pending.set(entry,new Promise((resolve,reject)=>queue.push({entry,resolve,reject})));
      const promise=pending.get(entry);
      return progress?promise.then(progress):promise;
    });
    prioritize(list);
    drain();
    return Promise.allSettled(tasks);
  }
  return {entries,routes,load,prioritize};
}

// Index par tranches de cinq minutes. Conserver les objets originaux pour
// les prochains départs et les trajets, même à cheval sur minuit.
function serviceWindow(planned) {
  const slots=new Map(),index=new Map();
  for(const [i,run] of planned.entries()) {
    index.set(run.key,i);
    for(let k=Math.floor((run.begin-6)/5);k<=Math.floor((run.finish+12)/5);k++) {
      if(!slots.has(k)) slots.set(k,[]);
      slots.get(k).push(run);
    }
  }
  return {index,at:minute=>slots.get(Math.floor(minute/5))||[]};
}
