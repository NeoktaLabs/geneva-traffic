// Charge synthétique dans la carte distribuée, sans serveur ni appel au réseau.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const source=readFileSync('dist/data/geneva.js','utf8');
const {lines}=JSON.parse(source.slice(source.indexOf('=')+1,source.lastIndexOf(';')));
const date='2027-01-12',now=Date.parse(date+'T16:51:10Z'),minute=17*60+51;
const trips={},assets=new Map();
const size=500;
for(const [index,{url,number}] of lines.entries()) {
  const route=JSON.parse(readFileSync('dist/'+url));
  const variants=Object.values(route.trips).filter(t=>route.patterns[t.pattern].ids.length>=10);
  assert.ok(variants.length,'Aucune variante longue pour '+number);
  const service='benchmark';
  route.calendars[service]='0'.repeat((Date.parse(date)-Date.parse(route.start))/86400000)+'1';
  // Garder le calendrier réel en plus des 500 prévisions de test.
  for(let i=index;i<size;i+=lines.length) {
    const t=variants[(i*73)%variants.length],id='bench-'+i;
    const length=route.patterns[t.pattern].ids.length;
    const profile=Array.from({length},(_,k)=>[k,k,1]);
    const start=minute-1-(i*37%(length-3));
    route.trips[id]={...t,service,times:[start,route.profiles.push(profile)-1]};
    trips[id+'/'+date]={at:now,source:'gtfs-rt',checked:minute+1/6,originReported:true,
      anchor:-1,changes:Array(length).fill(.1)};
  }
  assets.set('/'+url,JSON.stringify(route));
}
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date(now));
  await page.route('**/*',route=>{
    const {host,pathname}=new URL(route.request().url());
    if(host!=='carte.test') return route.abort();
    if(assets.has(pathname)) return route.fulfill({contentType:'application/json',body:assets.get(pathname)});
    return route.fulfill({path:'dist'+(pathname==='/'?'/index.html':pathname)});
  });
  await page.routeWebSocket('wss://carte.test/api/live',socket=>{
    socket.send(JSON.stringify({at:now,version:lines[0].version,trips,snapshot:true}));
  });
  await page.goto('https://carte.test/');
  await page.waitForFunction(()=>document.querySelector('#count').textContent.includes('bus'),null,{timeout:6000});
  let tick=0;
  const results=[];
  for(const vue of ['ensemble','zoom']) {
    if(vue==='zoom') for(let i=0;i<3;i++) await page.locator('#map').press('+');
    await page.waitForTimeout(300);
    const timings=[];
    for(let i=0;i<28;i++) {
      await page.clock.setFixedTime(new Date(now+1000*tick++));
      const duration=await page.evaluate(async()=>{
        await new Promise(requestAnimationFrame);
        const start=performance.now();
        window.dispatchEvent(new Event('pageshow'));
        document.getElementById('buses').getBoundingClientRect();
        return performance.now()-start;
      });
      if(i>=3) timings.push(duration);
    }
    const count=await page.textContent('#count');
    assert.equal(count.match(/\d+/g)?.reduce((s,n)=>s+Number(n),0),size,count);
    assert.match(await page.textContent('#coverage'),/GTFS-RT pour 500 sur 500/);
    const visible=await page.locator('.marker:visible').count();
    const groupes=await page.locator('.marker[data-group]:visible').count();
    assert.ok(visible && (vue!=='ensemble' || groupes));
    timings.sort((a,b)=>a-b);
    results.push({vue,véhicules:size,visible,groupes,'médiane (ms)':+timings[12].toFixed(1),
      'p95 (ms)':+timings[23].toFixed(1)});
  }
  assert.deepEqual(errors,[]);
  console.table(results);
} finally {await browser.close()}
