// Une connexion par carte. Aucun repli vers les API de suivi publiques lors
// d'une panne collective, afin d'éviter une rafale de requêtes des navigateurs.
function createLiveStream(version,onUpdate) {
  const trips=new Map(),boards=new Map();
  let socket=null,started=0,retryAt=0,failures=0,received=0,lastData=0;
  let alerts=[],archive=null,editionMismatch=false;
  const fresh=(stamp,now)=>Number.isFinite(stamp) && stamp<=now+30000 && now-stamp<90000;
  let trafficAt=0;
  let watched='',traffic=null,model=null,lastFrame=0;
  let watchTrips=false,queued=false;
  function redraw() {
    if(!onUpdate || queued || document.hidden) return;
    queued=true;
    requestAnimationFrame(()=>{queued=false;onUpdate()});
  }
  function failed(ws) {
    if(ws!==socket) return;
    socket=null;
    // Rétablir vite une connexion mobile isolée. En cas de panne longue,
    // espacer progressivement les tentatives et répartir les clients.
    const delay=Math.min(900000,1500*2**Math.min(failures++,10));
    retryAt=Date.now()+delay*(.75+Math.random()*.5);
    try {ws.close()} catch {}
  }
  function subscribe() {
    if(socket?.readyState===1) {
      try {socket.send(watched.startsWith('@') && !watchTrips?'':watched)} catch {failed(socket)}
    }
  }
  let watchLines=false,sent='',nextHint=0;
  function hint(numbers) {
    if(!watchLines || socket?.readyState!==1 || Date.now()<nextHint) return;
    const value=numbers.slice(0,8).join(',');
    if(value===sent) return;
    try {
      socket.send('#'+value);
      sent=value;
      nextHint=Date.now()+10000;
    } catch {failed(socket)}
  }
  let filterLines=false,scope='',requested='';
  function filter(numbers) {
    scope=numbers.slice().sort().join(',');
    if(!filterLines || scope===requested || socket?.readyState!==1) return;
    try {socket.send('!'+scope);requested=scope} catch {failed(socket)}
  }
  function open(now) {
    filterLines=false;
    requested='';
    watchLines=false;
    sent='';
    nextHint=0;
    watchTrips=false;
    started=now;
    const url=new URL('/api/live',location.href);
    url.protocol=location.protocol==='https:'?'wss:':'ws:';
    try {socket=new WebSocket(url)} catch {failed(null);return}
    const ws=socket;
    ws.onopen=()=>{if(ws===socket && watched) subscribe()};
    ws.onclose=ws.onerror=()=>failed(ws);
    ws.onmessage=event=>{
      if(ws!==socket) return;
      const at=Date.now();
      try {
        const frame=JSON.parse(event.data);
        if(frame.board) {
          if(frame.id===watched && Array.isArray(frame.board.rows) && fresh(frame.board.at,at) &&
             frame.board.at>=(boards.get(frame.id)?.at??0)) {
            boards.set(frame.id,frame.board);
            redraw();
          }
          return;
        }
        if(frame.version!==version) {failed(ws);return}
        // Un ancien Worker n'accepte que les identifiants d'arrêt.
        if(frame.filterLines) filterLines=true;
        if(frame.scope!=null && frame.scope!==requested) return;
        if(frame.watchLines) watchLines=true;
        if(frame.watchTrips && !watchTrips) {
          watchTrips=true;
          if(watched.startsWith('@')) subscribe();
        }
        if(frame.archive) {
          if(frame.archive.version===version && frame.archive.dates?.length &&
            (!archive || frame.archive.dates.at(-1)>=archive.dates.at(-1))) archive=frame.archive;
          return;
        }
        // Le SITG a ses propres horodatages. Un lot de courses périmé
        // peut encore transporter plusieurs minutes de mesures valides.
        const road=frame.traffic;
        if(road && Array.isArray(road.roads) && Number.isFinite(road.timestamp) &&
          (!traffic || road.timestamp>traffic.timestamp ||
            (road.timestamp===traffic.timestamp && (road.at??road.timestamp)>trafficAt))) {
          const next=trafficSnapshot(road).fresh(at);
          if(next) {
            traffic=next;
            trafficAt=road.at??road.timestamp;
            redraw();
          }
        }
        if(frame.roadOnly || !fresh(frame.at,at) || frame.at<lastFrame || !frame.trips) return;
        editionMismatch=frame.editionMismatch===true;
        // À la reconnexion le premier état complet remplace les courses
        // disparues pendant la coupure. Les envois suivants sont partiels.
        if(frame.snapshot) {
          for(const key of trips.keys()) if(!Object.hasOwn(frame.trips,key)) trips.delete(key);
          if(frame.scope==null) boards.clear();
        }
        const refreshAlerts=Array.isArray(frame.alerts) && (alerts.length || frame.alerts.length);
        if(Array.isArray(frame.alerts)) alerts=frame.alerts;
        lastFrame=frame.at;
        received=at;
        if(at-started>=30000) failures=0;
        for(const [key,packet] of Object.entries(frame.trips)) {
          if(packet===null) {trips.delete(key);continue}
          if(!fresh(packet.at,at)) continue;
          const old=trips.get(key);
          if(!preferPrediction(old,packet,packet.at,frame.at)) continue;
          trips.set(key,packet);
          lastData=Math.max(lastData,packet.at);
        }
        if(frame.model) model=frame.model;
        if(frame.snapshot || refreshAlerts || frame.model || Object.keys(frame.trips).length) redraw();
      } catch {failed(ws)}
    };
  }
  function tick(enabled,id,connected=true) {
    const now=Date.now();
    if(!enabled || !connected) {
      failures=retryAt=0;
      // Un changement Wi-Fi / mobile ne désactive pas les prévisions.
      if(!enabled) {
        trips.clear();
        alerts=[];
        boards.clear();
        editionMismatch=false;
        lastData=lastFrame=received=0;
      }
      if(socket) {const previous=socket;socket=null;previous.close()}
    } else if(!socket && now>=retryAt && !document.hidden) open(now);
    // Un cycle complet prend environ 10 s. Tolérer deux cycles et une
    // collecte lente, mais reprendre avant l’expiration des positions.
    else if(socket && now-Math.max(started,received)>30000) failed(socket);
    if(watched!==id) {watched=id;subscribe()}
    for(const map of [trips,boards]) for(const [key,item] of map) {
      if(!fresh(item.at,now)) map.delete(key);
    }
    if(traffic) traffic=traffic.fresh(now);
    if(model && (model.version!==version || now-model.at>=1200000)) model=null;
    alerts=alerts.filter(a=>a.until>now && a.until<=now+95000);
    return {trips,archive,alerts,board:boards.get(id),traffic,model,lastData,editionMismatch,
      available:enabled && trips.size>0,
      reconnecting:enabled && lastData>0 && (!socket || received<started),
      connecting:!!socket && now-started<15000 && !lastData};
  }
  return {tick,hint,filter};
}
