// Une connexion par carte. Aucun repli vers les API de suivi publiques lors
// d'une panne collective, afin d'éviter une rafale de requêtes des navigateurs.
function createLiveStream(version,onUpdate) {
  const trips=new Map(),boards=new Map();
  let socket=null,started=0,retryAt=0,failures=0,received=0,lastData=0;
  let archive=null;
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
    const delay=Math.min(900000,15000*2**Math.min(failures++,6));
    retryAt=Date.now()+delay*(.75+Math.random()*.5);
    try {ws.close()} catch {}
  }
  function subscribe() {
    if(socket?.readyState===1) {
      try {socket.send(watched.startsWith('@') && !watchTrips?'':watched)} catch {failed(socket)}
    }
  }
  function open(now) {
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
          if(frame.id===watched && frame.board.at<=at+30000 && at-frame.board.at<90000) {
            boards.set(frame.id,frame.board);
            redraw();
          }
          return;
        }
        if(frame.version!==version) {failed(ws);return}
        // Un ancien Worker n'accepte que les identifiants d'arrêt.
        if(frame.watchTrips && !watchTrips) {
          watchTrips=true;
          if(watched.startsWith('@')) subscribe();
        }
        if(frame.archive) {
          if(frame.archive.version===version && frame.archive.dates?.length &&
            (!archive || frame.archive.dates.at(-1)>=archive.dates.at(-1))) archive=frame.archive;
          return;
        }
        if(!frame.at || frame.at<lastFrame || frame.at>at+30000 || at-frame.at>=90000) return;
        lastFrame=frame.at;
        received=at;
        if(at-started>=30000) failures=0;
        for(const [key,packet] of Object.entries(frame.trips)) {
          if(!packet) {trips.delete(key);continue}
          trips.set(key,packet);
          lastData=Math.max(lastData,packet.at);
        }
        if(frame.traffic) traffic=trafficSnapshot(frame.traffic);
        if(frame.model) model=frame.model;
        if(frame.traffic || frame.model || Object.keys(frame.trips).length) redraw();
      } catch {failed(ws)}
    };
  }
  function tick(enabled,id) {
    const now=Date.now();
    if(!enabled) {
      if(socket) {const previous=socket;socket=null;previous.close()}
    } else if(!socket && now>=retryAt && !document.hidden) open(now);
    else if(socket && now-Math.max(started,received)>60000) failed(socket);
    if(watched!==id) {watched=id;subscribe()}
    for(const map of [trips,boards]) for(const [key,item] of map) {
      if(now-item.at>=90000) map.delete(key);
    }
    if(traffic) traffic=traffic.fresh(now);
    if(model && (model.version!==version || now-model.at>=1200000)) model=null;
    return {trips,archive,board:boards.get(id),traffic,model,lastData,
      available:lastData>0 && now-lastData<90000 && now>=lastData-30000,
      connecting:!!socket && now-started<15000 && !lastData};
  }
  return {tick};
}
