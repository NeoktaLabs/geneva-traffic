import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {chromium} from 'playwright-core';

let browser,server,url;
const now=Date.parse('2026-12-24T10:32:05Z');
const shot=async(page,name)=>{if(process.env.PREVIEW_DIR) await page.screenshot({path:process.env.PREVIEW_DIR+'/'+name+'.png'})};
before(async()=>{
  browser=await chromium.launch({channel:'chrome',headless:true});
  server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    const file=path==='/'?'dist/index.html':'dist'+path;
    if(!existsSync(file)) {res.writeHead(404);res.end();return}
    const type={js:'text/javascript',css:'text/css',html:'text/html',json:'application/json',
      png:'image/png',webmanifest:'application/manifest+json'}[file.split('.').at(-1)];
    res.writeHead(200,{'Content-Type':type||'text/plain'});
    res.end(readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  url='http://127.0.0.1:'+server.address().port;
});
after(async()=>{await browser?.close();server?.close()});
async function setup(t,width=390) {
  const page=await browser.newPage({viewport:{width,height:800},isMobile:true,hasTouch:true,permissions:[]});
  const errors=[];
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  page.setDefaultTimeout(6000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.clock.setFixedTime(new Date(now));
  return page;
}
test('Favoris, recherches récentes, économie et cadrage manuel persistent après rechargement',async t=>{
  const page=await setup(t);
  await page.routeWebSocket('**/api/live',ws=>ws.close());
  await page.goto(url);
  await page.waitForSelector('#count:text("Positions indisponibles")');
  await page.fill('#search','Bouchet');
  await page.press('#search','Enter');
  await page.click('.pin-stop');
  assert.equal(await page.getAttribute('.pin-stop','aria-pressed'),'true');
  await page.click('#details .close');
  await page.fill('#search','Jardin Botanique');
  await page.press('#search','Enter');
  await page.click('#details .close');
  await page.click('#info');
  await page.check('#eco');
  await page.click('#feed');
  await page.locator('#map').press('+');
  await page.waitForFunction(()=>localStorage.getItem('geneva-view'));
  await page.reload();
  assert.ok(await page.isChecked('#eco'));
  await page.click('#info');
  await page.click('#feed');
  await page.click('#search');
  await page.waitForSelector('.favorite-times');
  assert.match(await page.innerText('.favorite-times'),/\d\d:\d\d/);
  assert.match(await page.innerText('#suggestions'),/Bouchet.*Récents.*Jardin Botanique/s);
  await shot(page,'arrets-favoris');
  await page.click('#suggestions .choice:has(.favorite-times)');
  assert.equal(await page.getAttribute('.pin-stop','aria-pressed'),'true');
});

test('Info trafic · suppression, retard, déviation, filtre dynamique et expiration',async t=>{
  const page=await setup(t,320);
  const notices=[],schedule=JSON.parse(readFileSync('.cache/catalog.txt')).find(r=>r.number==='22');
  const {createSchedule}=await import('../.cache/shared.mjs');
  const runs=createSchedule(schedule).day('2026-12-24',null).filter(r=>r.begin<686 && r.finish>695);
  let send;
  await page.routeWebSocket('**/api/live',ws=>{
    send=payload=>ws.send(JSON.stringify(payload));
    ws.onMessage(m=>notices.push(m));
    send({at:now,version:schedule.version,snapshot:true,filterLines:true,trips:{
      [runs[0].key]:{at:now,cancelled:true,source:'gtfs-rt'},
      [runs[1].key]:{at:now,checked:692,originReported:true,changes:runs[1].times.map(()=>6),source:'gtfs-rt'}
    },alerts:[{type:'detour',number:'22',until:now+90000,title:'Travaux à proximité de la gare'}]});
  });
  await page.goto(url+'/?ligne=22');
  await page.click('#openIncidents');
  const text=await page.innerText('#incidentRows');
  assert.match(text,/Course supprimée/);
  assert.match(text,/Déviation/);
  assert.match(text,/Retard · \+6 min/);
  assert.ok(notices.includes('!22'));
  assert.ok(await page.locator('#incidents').evaluate(d=>d.scrollWidth<=d.clientWidth));
  await shot(page,'info-trafic');
  await page.click('#incidents .close');
  await page.click('#toggleLines');
  await page.click('#lines [data-line=all]');
  await page.waitForTimeout(120);
  assert.ok(notices.includes('!'));
  await page.clock.setFixedTime(new Date(now+91000));
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.waitForSelector('#openIncidents',{state:'hidden'});
});

test('Application installable · carte visitée hors connexion et API exclues du cache',async t=>{
  const page=await setup(t);
  await page.routeWebSocket('**/api/live',ws=>ws.close());
  await page.goto(url+'/?ligne=22');
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await page.reload();
  await page.waitForFunction(async()=>{
    const keys=await caches.keys();
    return (await (await caches.open(keys[0])).keys()).some(r=>r.url.includes('/data/routes/22-'));
  });
  await page.evaluate(()=>fetch('/api/times'));
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('#positionLabel:text("Horaires aux arrêts")');
  assert.equal(await page.locator('.marker').count(),0);
  assert.equal(await page.innerText('#toggleLines'),'22');
  assert.equal(await page.innerText('#feedLabel'),'Hors ligne');
  assert.ok(await page.evaluate(async()=>!(await caches.match('/api/times')) && !!await caches.match('/manifest.webmanifest')));
});
