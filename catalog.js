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
  const entries=geneva.lines || [line1,line5,line8,line10,line11,line12,line14,line15,line17,line18,line22,line25];
  const colors=['#436ac7','#98620b','#187c9d','#048373','#c6562a','#b73e45','#35659d','#477b36','#96612e','#7249a6','#8654bc','#bd3a73'];
  const pending=new Map();
  const routes=[];
  function install(entry,data) {
    data.color=entry.color;
    prepare(data);
    routes.push(data);
    routes.sort((a,b)=>Number(a.number)-Number(b.number));
    entry.ready=true;
  }
  entries.forEach((entry,i)=>{
    entry.color=colors[i];
    if(!entry.url) install(entry,entry);
  });
  async function fetchRoute(entry) {
    const response=await fetch(entry.url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)});
    if(!response.ok) throw Error('Horaires indisponibles');
    const data=await response.json();
    if(data.version!==entry.version || data.number!==entry.number) throw Error('Horaires incompatibles');
    install(entry,unpackRoute(data));
  }
  function load(list) {
    return Promise.allSettled(list.filter(e=>!e.ready).map(entry=>{
      if(!pending.has(entry)) pending.set(entry,fetchRoute(entry).finally(()=>pending.delete(entry)));
      return pending.get(entry);
    }));
  }
  return {entries,routes,load};
}
