// Mesure de bout en bout du filtre seul, sur la boucle locale.
// Les appels HTTP suisses et les secrets restent hors de workerd.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

export async function checkRuntime(bytes,index,feed) {
  const ids=Object.keys(index.trips);
  const modules=[
    {type:'ESModule',path:'probe.mjs',contents:`
      import {decodeFeed} from './cloud/gtfs-rt.mjs';
      const ids=new Set(${JSON.stringify(ids)});
      const routes=new Set(${JSON.stringify(Object.keys(index.routes))});
      const originals=new Set(${JSON.stringify(Object.values(index.trips).map(t=>t.original).filter(Boolean))});
      export default {
        async fetch(request) {
          const bytes=new Uint8Array(await request.arrayBuffer());
          const feed=decodeFeed(bytes,t=>ids.has(t.id)||routes.has(t.route)||originals.has(t.original));
          return Response.json([feed.header.time,feed.updates.length,
            feed.updates.reduce((sum,u)=>sum+u.stops.length,0)]);
        }
      };`},
    {type:'ESModule',path:'cloud/gtfs-rt.mjs',contents:readFileSync('cloud/gtfs-rt.mjs','utf8')
      .replace("from 'pbf'","from '../node_modules/pbf/index.js'")},
    {type:'ESModule',path:'node_modules/pbf/index.js'}
  ];
  const mf=new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',logRequests:false,
    workers:[{name:'probe',compatibilityDate:'2026-12-17',modules}]}));
  try {
    await mf.ready;
    const durations=[];
    for(let i=0;i<4;i++) {
      const start=performance.now();
      const res=await mf.dispatchFetch('http://localhost/probe',{method:'POST',body:bytes});
      assert.equal(res.status,200);
      const result=await res.json();
      durations.push(Math.round(performance.now()-start));
      assert.deepEqual(result,[feed.header.time,feed.updates.length,feed.updates.reduce((sum,u)=>sum+u.stops.length,0)]);
    }
    console.log('Filtre workerd local, temps écoulé en ms, première lecture puis trois répétitions',durations);
  } finally {await mf.dispose()}
}
