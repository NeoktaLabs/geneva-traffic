// Le build préfixe ce fichier avec la version et les fichiers de la carte.
const name='geneva-transit-'+revision;
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(name).then(cache=>cache.addAll(shell)));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('geneva-transit-') && k!==name)
    .map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET' || url.origin!==self.location.origin) return;
  const path=url.pathname==='/'?'/index.html':url.pathname;
  // Pas de cache pour les API, ni pour les pages privées. Les données
  // géographiques immuables ne sont chargées qu'à leur première visite.
  const data=/^\/data\/(tiles|routes)\/[A-Za-z0-9-]+\.json$/.test(path) || path==='/data/foot.js';
  if(!data && !shell.includes(path)) return;
  event.respondWith((async()=>{
    const cache=await caches.open(name);
    const stored=await cache.match(path);
    if(stored) return stored;
    const response=await fetch(request);
    if(data && response.ok && !response.redirected && !response.headers.get('content-type')?.includes('text/html')) {
      try {await cache.put(path,response.clone())} catch {}
    }
    return response;
  })());
});
