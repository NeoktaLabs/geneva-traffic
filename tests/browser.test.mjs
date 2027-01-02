import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';

import {readFileSync} from 'node:fs';
import {createSchedule} from '../.cache/shared.mjs';

// Les tests de gestes et de tracés exigent aussi des bulletins explicites.
// Zéro est une prévision valide, distincte d'un arrêt non renseigné.
async function nationalMap(page,iso,query='') {
  const now=Date.parse(iso),date=iso.slice(0,10);
  const minute=(now-Date.parse(date))/60000+60;
  const trips={};
  const lines=JSON.parse(readFileSync('.cache/catalog.txt'));
  for(const route of lines) for(const run of createSchedule(route).day(date,null)) {
    if(run.begin<=minute+5 && minute<run.finish) trips[run.key]={
      at:now,source:'gtfs-rt',checked:minute-run.shift,originReported:true,changes:run.times.map(()=>0)
    };
  }
  await page.clock.setFixedTime(new Date(now));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.host!=='carte.test' || url.pathname.startsWith('/api/')) return route.abort();
    return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
  });
  await page.routeWebSocket('wss://carte.test/api/live',ws=>
    ws.send(JSON.stringify({at:now,version:lines[0].version,trips,snapshot:true})));
  await page.goto('https://carte.test/'+query);
  await page.waitForSelector('#count:text("bus")',{timeout:5000});
}

let browser;
before(async()=>{browser=await chromium.launch({channel:'chrome',headless:true})});
after(async()=>{await browser?.close()});

test('Les tracés apparaissent uniquement à la sélection d’un véhicule ou d’un arrêt',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  t.after(()=>page.close());
  await page.addInitScript(()=>{
    window.strokes=new Set();
    const proto=CanvasRenderingContext2D.prototype;
    for(const method of ['clearRect','stroke']) {
      const original=proto[method];
      proto[method]=function(...args) {
        if(this.canvas.matches('#map canvas')) {
          if(method==='clearRect') window.strokes.clear();
          else window.strokes.add(this.strokeStyle);
        }
        return original.apply(this,args);
      };
    }
  });
  await nationalMap(page,'2026-12-24T08:41:20Z','');
  async function lines() {
    return page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return [...document.querySelectorAll('#lines [data-line]')]
        .filter(b=>window.strokes.has(b.style.getPropertyValue('--color')))
        .map(b=>b.dataset.line);
    });
  }
  assert.deepEqual(await lines(),[]);
  await page.click('#toggleLines');
  await page.click('#lines [data-line="5"]');
  assert.deepEqual(await lines(),[]);
  await page.locator('.marker:visible').first().evaluate(b=>b.click());
  assert.deepEqual(await lines(),['5']);
  assert.match(await page.innerText('#selection'),/Vers/);
  assert.doesNotMatch(await page.innerText('#details'),/Confiance|GTFS|médiane|prévisions|relevé/i);
  assert.match(await page.innerText('.next-call'),/Prochain arrêt.*≈ \d\d:\d\d/s);
  if(process.env.PREVIEW_DIR) await page.screenshot({path:process.env.PREVIEW_DIR+'/fiche-bus.png'});
  await page.click('#details .close');
  assert.deepEqual(await lines(),[]);
  await page.fill('#search','Le Pommier');
  await page.press('#search','Enter');
  assert.deepEqual(await lines(),['5','8','22']);
  await page.click('#details .close');
  assert.deepEqual(await lines(),[]);
});

test('Petit écran · départ habituel du 25, heure officielle et prochain arrêt lisible',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:750}});
  t.after(()=>page.close());
  page.setDefaultTimeout(4000);
  await nationalMap(page,'2026-12-24T10:59:35Z','?ligne=25');
  await page.fill('#search','Jardin Botanique');
  await page.press('#search','Enter');
  const row=page.locator('#rows .board-row').filter({hasText:'Vallard'}).first();
  assert.match(await row.innerText(),/Départ habituel vers 12:02/);
  assert.equal(await row.locator('.times b').innerText(),'12:00');
  await page.click('#details .close');
  await page.click('#fit');
  await page.locator('.marker:visible').first().evaluate(b=>b.click());
  assert.ok(await page.locator('#tracking').evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.ok(await page.locator('.next-call').evaluate(el=>el.getBoundingClientRect().right<=innerWidth-16));
});

for (const width of [1250,390,320]) {
  test('Navigation hors ligne, carte et simulation · '+width+' px',async t=>{
    const dark=width===390;
    const page=await browser.newPage({
      offline:true,viewport:{width,height:860},colorScheme:dark?'dark':'light',
      timezoneId:'America/New_York'
    });
    t.after(()=>page.close());
    page.setDefaultTimeout(3500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if (!r.url().startsWith('file:')) errors.push(r.url())});
    const count=selector=>page.locator(selector).count();
    const text=selector=>page.locator(selector).innerText();
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    await page.clock.setFixedTime(new Date('2026-12-24T08:41:20Z'));
    await page.goto(pathToFileURL('index.html').href);
    assert.ok(await fits());
    assert.equal(await text('#feedLabel'),'Hors ligne');
    assert.equal(await count('.station'),870);
    assert.equal(await count('#lines button'),13);
    for (const n of ['1','5','8','10','11','12','14','15','17','18','22','25']) {
      if(width<=760) await page.click('#toggleLines');
      await page.click('#lines [data-line="'+n+'"]');
      assert.equal(await count('.marker'),0);
      assert.match(await text('#positionLabel'),/Horaires aux arrêts/);
    }
    if(width<=760) await page.click('#toggleLines');
    await page.click('#lines [data-line="22"]');
    await page.fill('#search','bouchet');
    await page.locator('#suggestions button').first().click();
    assert.equal(await text('#selection h2'),'Bouchet');
    assert.match(await text('#rows'),/Rondeau/);
    assert.match(await text('#rows'),/Jardin Botanique/);
    await page.getByText('Partir d’ici').click();
    assert.equal(await page.inputValue('#from'),'Vernier, Bouchet');
    await page.fill('#to','cornavin');
    await page.press('#to','Enter');
    await page.click('#journey .action');
    assert.match(await text('#results'),/Tram 18/);
    assert.match(await text('#results'),/Tram 14/);
    await page.click('#swap');
    assert.equal(await page.inputValue('#from'),'Genève, gare Cornavin');
    assert.equal(await text('#results'),'');
    await page.click('#planner .close');
    await page.click('#info');
    await page.click('a[href="demo.html"]');
    assert.ok(await fits());
    assert.equal(await count('.marker:visible'),8);
    for (const kind of ['bus','tram']) {
      await page.click('[data-type="'+kind+'"]');
      assert.equal(await count('.marker:visible'),4);
    }
    await page.locator('.marker:visible').first().click();
    assert.match(await text('#gtTitle'),/Tram/);
    await page.click('#gtTraffic');
    assert.equal(await text('#gtTitle'),'Bus 10');
    assert.equal(await text('#gtSpeed'),'0 km/h');
    await page.click('#gtTraffic');
    assert.equal(await text('#gtSpeed'),'22 km/h');
    await page.click('#gtPause');
    const paused=await text('#gtClock');
    await page.waitForTimeout(360);
    assert.equal(await text('#gtClock'),paused);
    await page.click('#gtPause');
    await page.waitForFunction(value=>document.querySelector('#gtClock').innerText!==value,paused);
    await page.click('a[href="index.html?ligne=10"]');
    assert.equal(await count('canvas'),1);
    assert.deepEqual(errors,[]);
  });
}

test('Ligne 22 en lien direct, deux sens et zoom à deux doigts',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    permissions:['geolocation'],geolocation:{latitude:46.2164,longitude:6.11808}});
  t.after(()=>page.close());
  page.setDefaultTimeout(4000);
  await nationalMap(page,'2026-12-24T09:38:20Z','?ligne=22');
  await page.waitForSelector('#me');

  const point=()=>page.locator('#me').evaluate(el=>[parseFloat(el.style.left),parseFloat(el.style.top)]);
  const [x,y]=await point();
  assert.ok(Math.abs(x-195)<2 && y>450 && y<550);
  await page.tap('#search');
  assert.match(await page.locator('#suggestions button').first().innerText(),/Bouchet.*\d+ m/s);
  await page.tap('#locate');
  const client=await page.context().newCDPSession(page);
  const gesture=(type,xs)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:xs.map((x,i)=>({x,y:415,id:i+1}))});
  await gesture('touchStart',[140,250]);
  await gesture('touchMove',[85,305]);
  await gesture('touchEnd',[]);
  await page.waitForFunction(y=>parseFloat(document.getElementById('me').style.top)>y+30,y);
  const [px,py]=await point();
  assert.ok(Math.abs(px-x)<2 && Math.abs(py-415-2*(y-415))<3);
  assert.ok(await page.isHidden('#details'));
  await page.tap('#locate');
  assert.deepEqual(await point(),[x,y]);
  await page.tap('#fit');
  await page.waitForSelector('.marker:visible');
  for(const dir of [0,1]) assert.equal(await page.locator('.marker[data-direction="'+dir+'"]').count(),3);
});

test('Prévisions, départs du réseau et correspondances, sans transmission de la position',async t=>{
  const page=await browser.newPage({viewport:{width:1200,height:840},timezoneId:'America/New_York',
    permissions:['geolocation'],geolocation:{latitude:46.2164,longitude:6.11808}});
  t.after(()=>page.close());
  page.setDefaultTimeout(5500);
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    requests.push(url);
    const headers={'Access-Control-Allow-Origin':'*'};
    if(url.searchParams.get('id')==='.ojp-92-10-H.1.TA.869.j27')
      return route.fulfill({path:'tests/fixtures/trip-869.json',headers});
    const departure='2026-12-24T10:30:00+0100';
    if(url.pathname==='/v1/stationboard') return route.fulfill({headers,json:{
      station:{id:'8592791'},stationboard:[{number:'14',to:'Bernex, Vailly',stop:{departure,delay:2,platform:'A'}}]
    }});
    if(url.pathname==='/v1/connections') return route.fulfill({headers,json:{connections:[{
      from:{departure},to:{arrival:'2026-12-24T10:42:00+0100'},sections:[
        {journey:{number:'14',category:'T',to:'Bernex, Vailly'},arrival:{station:{name:'Genève, Servette'}}},
        {walk:{duration:120},arrival:{station:{name:'Genève, Servette'}}},
        {journey:{number:'10',category:'B',to:'Genève, Rive'},arrival:{station:{name:'Genève, gare Cornavin'}}}
      ]
    }]}});
    return route.fulfill({json:{trips:[]},headers});
  });
  await page.clock.setFixedTime(new Date('2026-12-24T09:28:30Z'));
  await page.goto(pathToFileURL('index.html').href+'?ligne=10');
  await page.waitForSelector('#me');
  await page.click('#fit');
  await page.waitForTimeout(1100);
  assert.equal(await page.locator('.marker').count(),0);
  assert.match(await page.innerText('#count'),/Positions indisponibles/);
  await page.fill('#search','Bouchet');
  await page.press('#search','Enter');
  await page.waitForSelector('#rows :text("Vailly")');
  assert.match(await page.innerText('#rows'),/14.*10:32.*\+2 min/s);
  await page.getByText('Partir d’ici').click();
  await page.fill('#to','Cornavin');
  await page.press('#to','Enter');
  await page.click('#journey .action');
  await page.waitForSelector('.option');
  assert.match(await page.innerText('#results'),/12 min.*Tram 14.*À pied.*2 min.*Bus 10/s);
  await page.context().setOffline(true);
  await page.waitForFunction(()=>document.getElementById('feedLabel').textContent==='Hors ligne');
  assert.ok(requests.every(url=>!/46\.216|6\.118/.test(url.href) && (
    (url.origin==='https://transport.opendata.ch' && ['/v1/trip','/v1/stationboard','/v1/connections'].includes(url.pathname)) ||
    (url.origin==='https://app2.ge.ch' && url.pathname.endsWith('/SEGMENTS_INFOMOBILITE_LAST_RELATIONAL/FeatureServer/0/query'))
  )));
  assert.equal(requests.filter(u=>u.searchParams.get('id')==='.ojp-92-10-H.1.TA.869.j27').length,1);
  assert.deepEqual(errors,[]);
});

test('Localisation refusée, recherche et accès à un arrêt en périphérie',async t=>{
  const page=await browser.newPage({offline:true,viewport:{width:320,height:640},permissions:[]});
  t.after(()=>page.close());
  page.setDefaultTimeout(4000);
  await page.goto(pathToFileURL('index.html').href);
  await page.click('#locate');
  await page.waitForSelector('#message');
  assert.match(await page.innerText('#message'),/Autorisez la localisation/);
  assert.equal(await page.isVisible('#me'),false);
  await page.fill('#search','Chancy, douane');
  await page.press('#search','Enter');
  assert.match(await page.innerText('#selection'),/Chancy/);
  const stop=page.locator('.station[aria-pressed=true]');
  assert.equal(await stop.getAttribute('title'),'Chancy, douane');
  await page.click('#details .close');
  await stop.click();
  assert.ok(await page.isVisible('#details'));
});

test('Jardin Botanique · le tableau retarde le 22 malgré une course encore à l’heure',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const {readFileSync}=await import('node:fs');
  const data=JSON.parse(readFileSync('tests/fixtures/trip-22-230.json','utf8'));
  const trip=data.trips[0];
  const stop=structuredClone(trip.passList[0]);
  trip.passList[0].prognosis.departure=stop.departure;
  trip.passList[0].delay=0;
  const requests=[];
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    const id=url.searchParams.get('id');
    requests.push(id);
    const headers={'Access-Control-Allow-Origin':'*'};
    const json=id==='8592843'?{station:{id},stationboard:[{...trip,stop}]}:
      id===trip.trip.id?data:{trips:[]};
    return route.fulfill({headers,json});
  });
  await page.clock.setFixedTime(new Date('2026-12-24T10:32:20Z'));
  await page.goto(pathToFileURL('index.html').href+'?ligne=22');
  const early=page.locator('.marker[title*="Sécheron, gare"]');
  assert.equal(await early.count(),0);
  await page.waitForFunction(()=>document.getElementById('coverage').textContent.includes('Aucune position'));
  await page.fill('#search','Jardin Botanique');
  await page.press('#search','Enter');
  await page.waitForSelector('#rows :text("11:34")');
  assert.match(await page.innerText('#rows'),/Rondeau.*\+2 min/s);
  await page.waitForTimeout(1150);
  assert.ok(requests.includes(trip.trip.id));
  assert.equal(requests.filter(id=>id==='8592843').length,1);
  assert.equal(await early.count(),0);
  assert.deepEqual((await page.locator('.quay').allTextContents()).sort(),['P','U','V']);
  await page.locator('#rows .quay-link').first().click();
  const selected=page.locator('.quay[aria-pressed=true]:visible');
  assert.equal(await selected.innerText(),'U');
  assert.match(await page.innerText('#quayHint'),/22 vers Rondeau/);
  stop.prognosis.platform='V';
  await page.clock.setFixedTime(new Date('2026-12-24T10:32:52Z'));
  await page.waitForSelector('.quay[aria-pressed=true]:text("V")');
  assert.equal(await selected.innerText(),'V');
  assert.match(await page.innerText('#quayHint'),/Quai V/);
});

test('Onglet masqué · contrôle à 30 s, reprise, trafic et désactivation',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},permissions:[]});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const epoch=Date.parse('2026-12-24T09:28:30Z');
  let trips=0,traffic=0;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    const headers={'Access-Control-Allow-Origin':'*'};
    if(url.host==='app2.ge.ch') {
      traffic++;
      return route.fulfill({headers,json:{spatialReference:{wkid:2056},features:[{
        attributes:{etat:3,dateheure:epoch,indiceconfiance:100,tempsparcours:98,tempsparcoursfluide:'00 min 30 s'},
        geometry:{paths:[[[2500000,1120000],[2500200,1119800]]]}
      }]}});
    }
    if(url.searchParams.get('id')==='.ojp-92-10-H.1.TA.869.j27'){
      trips++;
      return route.fulfill({headers,path:'tests/fixtures/trip-869.json'});
    }
    return route.fulfill({headers,json:{trips:[]}});
  });
  async function hidden(value) {
    await page.evaluate(hidden=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
      document.dispatchEvent(new Event('visibilitychange'));
    },value);
  }
  await page.clock.setFixedTime(new Date(epoch));
  await page.goto(pathToFileURL('index.html').href+'?ligne=10');
  await page.waitForSelector('#roadLegend');
  assert.equal(await page.innerText('#roadTime'),'10:28');
  assert.equal(trips,1);
  await hidden(true);
  await page.clock.setFixedTime(new Date(epoch+29000));
  await page.waitForTimeout(1100);
  assert.equal(trips,1);
  await page.clock.setFixedTime(new Date(epoch+30000));
  await page.waitForTimeout(1200);
  assert.equal(trips,2);
  assert.equal(traffic,1);
  await page.clock.setFixedTime(new Date(epoch+360000));
  await hidden(false);
  assert.ok(await page.isHidden('#roadLegend'));
  await page.waitForTimeout(250);
  assert.equal(trips,3);
  assert.equal(traffic,2);
  await page.click('#info');
  await page.uncheck('#traffic');
  await page.click('#feed');
  await page.clock.setFixedTime(new Date(epoch+480000));
  await page.waitForTimeout(1100);
  assert.equal(traffic,2);
  assert.equal(trips,3);
  assert.deepEqual(errors,[]);
});

test('Carte en ligne · durée habituelle du 22 et arrêt de la consultation en mode horaire',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},permissions:[]});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const now=Date.parse('2026-12-24T10:34:20Z');
  const external=[],tiles=[];
  let requests=0,update,boardTime=now,watch;
  const selected=new Promise(resolve=>{watch=resolve});
  await page.clock.setFixedTime(new Date(now));
  await page.routeWebSocket('wss://carte.test/api/live',ws=>{
    requests++;
    const model={at:now,version:'20261219',slot:2,stats:{22:{'0-19':{all:[86,9]}}}};
    const packet={at:now,source:'gtfs-rt',originReported:true,checked:694.33,passed:-1,boardChecked:true,changes:[2,1,...Array(30).fill(1)]};
    ws.send(JSON.stringify({at:now,watchTrips:true,version:model.version,model,trips:{'.ojp-92-22-I.1.TA.230.j27/2026-12-24':packet}}));
    update=(at,anchor,delay=1)=>ws.send(JSON.stringify({at,version:model.version,
      traffic:{timestamp:at,flow:{10510:80},flowAt:{10510:at-60000},roads:[]},
      trips:{'.ojp-92-22-I.1.TA.230.j27/2026-12-24':{
        ...packet,at,changes:[2,...Array(31).fill(delay)],checked:694.33+(at-now)/60000,anchor,passed:anchor
      }}}));
    ws.onMessage(id=>{
      if(id.startsWith('@')) watch(id);
      if(id==='8592843') ws.send(JSON.stringify({id,board:{at:boardTime,rows:[{
        number:'22',destination:'Carouge GE, Rondeau',platform:'U',at:boardTime+120000,delay:2
      }]}}));
    });
  });
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    if(url.host==='carte.test' && !url.pathname.startsWith('/api/')) {
      if(url.pathname.startsWith('/data/tiles/')) tiles.push(url.pathname);
      return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
    }
    external.push(url.href);
    return route.abort();
  });
  await page.goto('https://carte.test/?ligne=22');
  await page.waitForFunction(()=>document.getElementById('feedLabel').innerText==='Prévisions');
  await page.click('#fit');
  await page.click('.marker[title*="Sécheron, gare"]');
  assert.equal(await Promise.race([selected,page.waitForTimeout(2000)]),'@.ojp-92-22-I.1.TA.230.j27/2026-12-24');
  assert.equal(await page.innerText('.marker .vehicle-number'),'22');
  await page.click('.past-calls summary');
  assert.match(await page.innerText('.past-calls'),/Jardin Botanique\s*≈ 11:34:00/);
  await update(now,0);
  await page.waitForFunction(()=>document.querySelector('#roadStatus').textContent.includes('1 tronçon'));
  assert.match(await page.innerText('.next-call'),/Sécheron, gare.*≈ 11:3\d/s);
  assert.doesNotMatch(await page.innerText('#details'),/GTFS|Confiance|médiane|trafic|relevé|écart/i);
  assert.match(await page.textContent('#roadStatus'),/1 tronçon.*fluide/);
  assert.ok(tiles.length>0 && tiles.length<58);
  assert.equal(new Set(tiles).size,tiles.length);
  await page.click('#followVehicle');
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'true');
  assert.ok(await page.locator('#rows>.call-row:visible').count()>3);
  await page.click('#info');
  await page.click('#lineCoverage summary');
  await page.waitForSelector('#coverageRows .badge');
  assert.match(await page.innerText('#coverageRows'),/22\s*1 \/ \d+\s*\d+ %/);
  await page.selectOption('#theme','dark');
  await page.click('#about .close');
  assert.equal(await page.locator('#map').evaluate(el=>getComputedStyle(el).colorScheme),'dark');
  // Le 22 repart de Sécheron sans prétendre qu'un passage a été observé.
  for(const seconds of [60,120,150]) {
    boardTime=now+seconds*1000;
    await page.clock.setFixedTime(new Date(boardTime));
    await update(boardTime,0);
    await page.waitForTimeout(100);
  }
  await page.waitForSelector('.next-call strong:text("Appia")');
  assert.match(await page.innerText('.past-calls'),/Sécheron, gare\s*≈ 11:35:00/);
  if(process.env.PREVIEW_DIR) await page.screenshot({path:process.env.PREVIEW_DIR+'/passages.png'});
  const box=await page.locator('.marker.selected').boundingBox();
  assert.ok(Math.abs(box.x+box.width/2-195)<2);
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'true');
  await page.locator('#map').press('ArrowRight');
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'false');
  await update(boardTime,1,2);
  await page.waitForSelector('.past-calls .call-row:has-text("Sécheron") b:text("11:36")');
  assert.match(await page.innerText('.next-call'),/Nations/);
  await page.fill('#search','Jardin Botanique');
  await page.press('#search','Enter');
  await page.waitForSelector('#rows :text("+2 min")');
  assert.match(await page.innerText('#rows'),/Quai U/);
  await page.clock.setFixedTime(new Date(boardTime+91000));
  await page.waitForFunction(()=>document.getElementById('positionLabel').innerText.includes('Horaires aux arrêts'));
  assert.doesNotMatch(await page.innerText('#rows'),/\+2 min/);
  assert.equal(await page.locator('.marker').count(),0);
  await page.click('#info');
  await page.click('#feed');
  assert.equal(requests,1);
  assert.deepEqual(external,[]);
});

test('Trajet · 25, aperçu des quais, GPS en mouvement et retour aux propositions',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    permissions:['geolocation'],geolocation:{longitude:6.148,latitude:46.22,accuracy:8}});
  t.after(()=>page.close());
  page.setDefaultTimeout(6000);
  const errors=[],requests=[];
  let socket,watching;
  const subscribed=new Promise(resolve=>{watching=resolve});
  page.on('pageerror',e=>errors.push(e.message));
  const now=Date.parse('2026-12-27T13:43Z');
  await page.clock.setFixedTime(new Date(now));
  await page.routeWebSocket('wss://carte.test/api/live',ws=>{
    socket=ws;
    ws.onMessage(id=>{if(id==='8592843') watching()});
  });
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    requests.push(url);
    if(url.host==='carte.test') return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
    if(url.pathname==='/v1/connections') return route.fulfill({
      path:'tests/fixtures/jardin-cornavin.json',headers:{'Access-Control-Allow-Origin':'*'}});
    return route.abort();
  });
  await page.goto('https://carte.test/');
  await page.waitForSelector('#me');
  await page.tap('#trip');
  await page.tap('#nearby');
  assert.equal(await page.inputValue('#from'),'Genève, Perle du Lac');
  await page.fill('#from','Jardin Botanique');await page.press('#from','Enter');
  await page.fill('#to','Cornavin');await page.press('#to','Enter');
  await page.tap('#journey .action');
  await page.waitForSelector('.option');
  assert.equal(await page.locator('.option').count(),3);
  await page.locator('.option').first().tap();
  const text=()=>page.innerText('#itinerary');
  assert.match(await text(),/Bus 25.*Vallard.*Jardin Botanique.*Quai V.*Cornavin.*Quai D/s);
  assert.deepEqual(await page.locator('.trip-pin').allInnerTexts(),['Quai V','Arrivée']);
  assert.equal(requests.filter(u=>u.pathname==='/data/foot.js').length,0);
  await page.tap('#preview .walk-action');
  await page.waitForFunction(()=>document.getElementById('instruction').innerText.includes('environ'));
  assert.match(await text(),/risquez de manquer/);
  assert.equal(requests.filter(u=>u.pathname==='/data/foot.js').length,1);
  await page.context().setGeolocation({longitude:6.14855,latitude:46.22328,accuracy:5});
  await page.waitForSelector('#instruction :text("Vous êtes à proximité")');
  await Promise.race([subscribed,page.waitForTimeout(2500)]);
  socket.send(JSON.stringify({id:'8592843',board:{at:now,rows:[{
    trip:{id:'.ojp-92-25-D.1.TA.579.j27',date:'2026-12-27'},platform:'U'
  }]}}));
  await page.waitForSelector('#itinerary .quay-tag:text("Quai U")');
  await page.tap('#back');
  assert.match(await text(),/Me guider au quai U/);
  await page.tap('#back');
  assert.equal(await page.isVisible('#planner'),true);
  assert.match(await page.locator('.option').first().innerText(),/Quai U/);
  await page.locator('.option').last().tap();
  assert.match(await text(),/À pied.*7 min.*Maison de la Paix.*Tram 15.*Quai X/s);
  assert.match(await text(),/Pointillés/);
  await page.tap('#preview .close');
  assert.equal(await page.locator('.trip-pin').count(),0);
  assert.ok(requests.every(u=>u.host==='carte.test'||u.pathname==='/v1/connections'));
  assert.ok(requests.every(u=>!u.href.includes('46.22') && !u.href.includes('6.148')));
  assert.deepEqual(errors,[]);
});

test('Trajet · quai depuis un arrêt, GPS refusé, navigation hors ligne sur petit écran',async t=>{
  const page=await browser.newPage({offline:true,permissions:[],viewport:{width:320,height:660},colorScheme:'dark'});
  t.after(()=>page.close());
  page.setDefaultTimeout(4000);
  await page.clock.setFixedTime(new Date('2026-12-27T13:10:00Z'));
  await page.goto(pathToFileURL('index.html').href);
  await page.fill('#search','Jardin Botanique');await page.press('#search','Enter');
  await page.locator('#rows .quay-link').first().click();
  await page.click('#guideHere');
  await page.waitForSelector('#instruction :text("Localisation refusée")');
  assert.equal(await page.innerText('.trip-pin'),'Quai U');
  assert.ok(await page.locator('#preview').evaluate(el=>el.scrollWidth===el.clientWidth));
  await page.click('#back');
  assert.match(await page.innerText('#quayHint'),/Quai U/);
  assert.equal(await page.isVisible('#details'),true);
});

test('Bilan privé · connexion, 12 lignes, 30 jours et navigation sur mobile',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:740}});
  t.after(()=>page.close());
  const numbers='1 5 8 10 11 12 14 15 17 18 22 25'.split(' ');
  const key='test-lecture-'.repeat(3);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!=='https://test.local') return route.abort();
    if(url.pathname==='/api/precision') {
      if(request.headers().authorization!=='Bearer '+key) return route.fulfill({status:403});
      const days=Array.from({length:30},(_,i)=>({
        date:new Date(Date.UTC(2026,11,1+i)).toISOString().slice(0,10),
        lines:Object.fromEntries(numbers.map(n=>[n,{count:100,median:i+10,under:61,early:4,large:2,
          tracked:95,missing:6,paired:i?[10,110,160,450,4,48,68,200]:undefined,worst:[['Jardin Botanique → Perle du Lac',14,51]]}]))
      }));
      return route.fulfill({json:{numbers,days,today:'2026-12-31'}});
    }
    if(!/^\/precision\.(html|js|css)$/.test(url.pathname)) return route.abort();
    return route.fulfill({path:'dist'+url.pathname});
  });
  await page.goto('https://test.local/precision.html');
  const enter=async v=>{await page.fill('#token',v);await page.click('#login button')};
  await enter('x'.repeat(32));
  await page.waitForSelector('#status:text("Clé refusée")');
  await enter(key);
  await page.waitForSelector('#report');
  assert.equal(await page.inputValue('#token'),'');
  assert.equal(await page.locator('tbody tr').count(),12);
  assert.equal(await page.locator('#chart button').count(),30);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  await page.selectOption('#line','25');
  assert.match(await page.innerText('#paired'),/70 arrivées.*Carte 11 s.*GTFS-RT 16 s.*Horaire 45 s.*28 arrivées/s);
  await page.locator('#chart button').first().click();
  assert.match(await page.innerText('#pairedPeriod'),/En attente/);
  assert.equal(await page.inputValue('#day'),'2026-12-01');
  assert.match(await page.innerText('#stats'),/10 s.*61 %/s);
  assert.match(await page.innerText('#worst'),/Perle du Lac/);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
  await page.click('#logout');
  await page.waitForSelector('#login');
  assert.deepEqual(errors,[]);
});

test('Arrêt du 22 · le GTFS-RT donne les secondes et le tableau complémentaire le quai',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:680},permissions:[]});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const now=Date.parse('2026-12-24T10:32:05Z');
  const id='.ojp-92-22-I.1.TA.230.j27',date='2026-12-24',key=id+'/'+date;
  await page.clock.setFixedTime(new Date(now));
  await page.routeWebSocket('wss://carte.test/api/live',ws=>{
    ws.send(JSON.stringify({at:now,version:'20261219',trips:{[key]:{
      source:'gtfs-rt',at:now,checked:692+5/60,originReported:true,changes:Array(32).fill(.7)
    }}}));
    ws.onMessage(stop=>{
      if(stop!=='8592843') return;
      ws.send(JSON.stringify({id:stop,board:{at:now,rows:[{trip:{id,date},operator:'TPG',
        number:'22',platform:'V',destination:'Carouge GE, Rondeau',planned:now-5000,at:now+115000,delay:2}]}}));
    });
  });
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    if(url.host!=='carte.test') return route.abort();
    return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
  });
  await page.goto('https://carte.test/?ligne=25');
  await page.fill('#search','Jardin Botanique');
  await page.press('#search','Enter');
  // Le quai V est aussi utilisé par d'autres lignes dans les horaires locaux.
  const row=page.locator('#rows .board-row').filter({hasText:'+42 s'});
  await row.getByText('Quai V',{exact:true}).waitFor();
  const text=await page.innerText('#rows');
  assert.match(text,/11:32/);
  assert.match(text,/\+42 s/);
  assert.doesNotMatch(text,/11:34|\+2 min/);
  assert.equal(await page.locator('#rows .board-row').count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
});

test('Carte mobile · pastilles, zoom, filtres et glissement de la fiche sans perte du focus',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  await nationalMap(page,'2026-12-24T08:41:20Z','');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'search');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#lines'));
  assert.ok(await page.locator('header').evaluate(b=>b.offsetHeight<130));
  await page.waitForSelector('.marker.overview:visible .vehicle-number');
  assert.equal(await page.locator('.marker.overview .vehicle-glyph:visible').count(),0);
  await page.locator('#map').press('+');
  await page.waitForSelector('.marker.compact .vehicle-glyph:visible');
  await page.locator('#map').press('+');
  await page.waitForSelector('.marker:not(.compact,.overview) .vehicle-glyph:visible');
  await page.locator('#map').press('-');
  await page.locator('#map').press('-');
  const group=page.locator('.overview[data-group]:visible').first();
  await group.tap();
  await page.waitForSelector('.marker:not(.compact,.overview) .vehicle-glyph:visible');
  assert.ok(await page.isHidden('#details'));
  await page.tap('#toggleLines');
  assert.equal(await page.getAttribute('#toggleLines','aria-expanded'),'true');
  await page.tap('#lines [data-line="22"]');
  assert.ok(await page.isHidden('#lines'));
  await page.locator('.marker:visible').first().tap();
  const handle=page.locator('#details .handle');
  const height=()=>page.locator('#details').evaluate(p=>p.offsetHeight);
  const mid=await height();
  const cdp=await page.context().newCDPSession(page);
  async function drag(dy) {
    const rect=await handle.boundingBox();
    const touch=(type,d)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[
      {id:1,x:rect.x+rect.width/2,y:rect.y+rect.height/2+d}
    ]});
    await touch('touchStart',0);
    await touch('touchMove',dy);
    await touch('touchEnd',dy);
  }
  await drag(-160);
  await page.waitForSelector('#details[data-size=high]');
  assert.ok(await height()>mid+100);
  await drag(180);
  await page.waitForSelector('#details[data-size=mid]');
  await drag(150);
  await page.waitForSelector('#details[data-size=low]');
  assert.ok(await height()<mid/2);
  await handle.press('ArrowUp');
  assert.equal(await height(),mid);
  const quay=page.locator('#rows button:visible').first();
  await quay.focus();
  await page.waitForTimeout(1150);
  assert.ok(await quay.evaluate(b=>b===document.activeElement));
});

test('Chargement web · lien direct, erreur récupérable, requêtes partagées et changement rapide de filtre',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},permissions:[]});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const requested=[],errors=[];
  let resume;
  const held=new Promise(resolve=>{resume=resolve});
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-24T08:41:20Z'));
  await page.routeWebSocket('wss://carte.test/api/live',ws=>ws.close());
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.host!=='carte.test') return route.abort();
    const number=url.pathname.match(/^\/data\/routes\/(\d+)-/)?.[1];
    if(number) {
      requested.push(number);
      if(number==='5') await held;
      if(number==='8' && requested.filter(n=>n==='8').length===1) return route.fulfill({status:503});
    }
    return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
  });
  await page.goto('https://carte.test/?ligne=22');
  await page.waitForSelector('#feedLabel:text("Direct interrompu")');
  await page.waitForSelector('#count:text("Positions indisponibles")');
  assert.deepEqual(requested,['22']);
  await page.click('#info');
  await page.click('#feed');
  await page.waitForSelector('#count:text("Horaires seuls")');
  assert.equal(await page.locator('.marker').count(),0);
  async function choose(number) {
    await page.click('#toggleLines');
    await page.click('#lines [data-line="'+number+'"]');
  }
  await choose('5');
  await choose('5');
  await choose('8');
  await page.waitForSelector('#count:text("Horaires indisponibles")');
  await choose('8');
  await page.waitForSelector('#count:text("Horaires seuls")');
  assert.equal(await page.locator('.marker').count(),0);
  resume();
  await page.fill('#search','Le Pommier');
  await page.press('#search','Enter');
  await page.waitForSelector('#note:text("Départs locaux")');
  assert.deepEqual(requested,['22','5','8','8']);
  assert.ok(await page.isVisible('#details'));
  assert.equal(await page.getAttribute('#lines [aria-pressed=true]','data-line'),'8');
  await choose('all');
  await page.waitForSelector('#count:text("Horaires seuls")');
  assert.equal(await page.locator('.marker').count(),0);
  assert.equal(new Set(requested).size,12);
  assert.equal(requested.length,13);
  assert.deepEqual(errors,[]);
});

test('Mobile · le trafic démarre seul et un changement de réseau conserve la fiche et le suivi',async t=>{
  const page=await browser.newPage({viewport:{width:390,height:844},permissions:[]});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const start=Date.parse('2026-12-24T10:34:20Z');
  await page.clock.setFixedTime(new Date(start));
  const key='.ojp-92-22-I.1.TA.230.j27/2026-12-24';
  const connections=[];
  await page.routeWebSocket('wss://carte.test/api/live',ws=>{
    connections.push(ws);
    if(connections.length===1) ws.send(JSON.stringify({version:'20261219',traffic:{
      timestamp:start-120000,roads:[{points:[[0,0],[50,50]],level:2,ratio:2}]
    }}));
  });
  const send=(socket,at,source='gtfs-rt')=>socket.send(JSON.stringify({version:'20261219',at,snapshot:true,watchTrips:true,trips:{
    [key]:{at,source,confirmed:{1:41640},originReported:true,checked:694.33+(at-start)/60000,passed:0,anchor:0,boardChecked:true,changes:[2,...Array(31).fill(1)]}
  }}));
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    if(url.host!=='carte.test') return route.abort();
    return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
  });
  await page.goto('https://carte.test/?ligne=22');
  await page.waitForFunction(()=>document.querySelector('#roadStatus').textContent.includes('1 ralentis'));
  assert.equal(await page.locator('.marker').count(),0);
  send(connections[0],start,'transport');
  await page.waitForSelector('#feedLabel:text("Infos limitées")');
  assert.equal(await page.locator('.marker').count(),0);
  send(connections[0],start);
  await page.waitForSelector('.marker');
  await page.click('#fit');
  await page.click('.marker');
  assert.equal(await page.innerText('.last-call b'),'11:34:00');
  await page.click('#followVehicle');
  await page.context().setOffline(true);
  await page.waitForSelector('#feedLabel:text("Hors ligne")');
  assert.equal(await page.locator('.marker.selected:visible').count(),1);
  assert.match(await page.textContent('#roadStatus'),/Mesures de/);
  await page.clock.setFixedTime(new Date(start+12000));
  await page.context().setOffline(false);
  await page.waitForSelector('#feedLabel:text("Reconnexion")');
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'true');
  assert.equal(connections.length,2);
  send(connections[1],start+12000);
  await page.waitForSelector('#feedLabel:text("Prévisions")');
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'true');
  assert.equal(await page.locator('.marker.selected:visible').count(),1);
});

test('Sélecteur mobile · recherche, favoris persistants, modes et proximité',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:640},hasTouch:true,isMobile:true,
    permissions:['geolocation'],geolocation:{latitude:46.205,longitude:6.145,accuracy:12}});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const url='https://carte.test/';
  await nationalMap(page,'2026-12-24T08:41:20Z','');
  const toggle=()=>page.tap('#toggleLines');
  const mode=n=>page.tap('[data-mode="'+n+'"]');
  const choose=n=>page.tap('#lines [data-line="'+n+'"]');
  await toggle();
  await mode('favorites');
  for(const n of ['5','12']) await choose(n);
  await page.tap('#editFavorites');
  await mode('favorites');
  await page.reload();
  assert.match(await page.innerText('#toggleLines'),/Favoris/);
  await toggle();
  assert.deepEqual(await page.locator('#lines button:visible').allTextContents(),['Toutes','5','12']);
  assert.equal(await page.locator('#linePicker').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await mode('tram');
  await page.waitForSelector('#count:text("trams")');
  assert.ok(await page.locator('.marker .vehicle-glyph.tram').count()>0);
  assert.match(await page.innerText('#count'),/^\d+ trams/);
  await toggle();
  await page.fill('#lineSearch','22');
  await page.press('#lineSearch','Enter');
  assert.equal(await page.innerText('#toggleLines'),'22');
  await page.goto(url+'?ligne=15');
  assert.equal(await page.innerText('#toggleLines'),'15');
  await page.goto(url);
  assert.equal(await page.innerText('#toggleLines'),'22');
  await toggle();
  await mode('bus');
  await page.waitForSelector('#count:text("bus")');
  assert.ok(await page.locator('.marker .vehicle-glyph.bus').count()>0);
  assert.match(await page.innerText('#count'),/^\d+ bus$/);
  await toggle();
  await mode('near');
  await page.waitForSelector('#toggleLines:has-text("Proches")');
  const count=()=>page.locator('#count').evaluate(el=>el.textContent.match(/\d+/g).reduce((s,n)=>s+Number(n),0));
  const nearby=await count();
  await toggle();
  await choose('all');
  await page.waitForSelector('#count:text("trams")');
  assert.ok(nearby>0 && nearby<await count());
  assert.deepEqual(errors,[]);
});

test('Mon trajet · correspondances, interruption sans simulation, reprise et rappel unique',async t=>{
  const page=await browser.newPage({viewport:{width:320,height:700},isMobile:true,hasTouch:true});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.buzz=0;
    Object.defineProperty(navigator,'vibrate',{value:()=>{window.buzz++}});
  });
  const start=Date.parse('2026-12-24T10:34:20Z');
  const key='.ojp-92-22-I.1.TA.230.j27/2026-12-24';
  await page.clock.setFixedTime(new Date(start));
  let socket;
  const update=async(seconds,changes={},alerts=[])=>{
    const at=start+seconds*1000;
    await page.clock.setFixedTime(new Date(at));
    const packet={source:'gtfs-rt',at,checked:694+(20+seconds)/60,originReported:true,
      changes:[2,...Array(31).fill(1)],...changes};
    socket.send(JSON.stringify({version:'20261219',at,snapshot:true,trips:{[key]:packet},alerts}));
  };
  await page.routeWebSocket('wss://carte.test/api/live',ws=>{socket=ws;update(0)});
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.host!=='carte.test' || url.pathname.startsWith('/api/')) return route.abort();
    return route.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
  });
  await page.goto('https://carte.test/?ligne=22');
  await page.tap('#fit');
  await page.tap('.marker');
  await page.selectOption('#rideStop','2');
  assert.equal(await page.innerText('#rideLabel'),'Nations');
  assert.equal(await page.innerText('#rideRemaining'),'2 arrêts restants');
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'true');
  await page.waitForSelector('.station.upcoming',{state:'attached'});
  await page.waitForSelector('.station.ride-goal',{state:'attached'});
  await page.check('#rideBell');
  await page.tap('#rideTransfers summary');
  await page.waitForSelector('.ride-transfer');
  assert.ok(await page.locator('#details').evaluate(e=>e.scrollWidth<=e.clientWidth));
  await update(10,{changes:[null,...Array(31).fill(1)]});
  await page.waitForSelector('#rideStatus:text("Actualisation")');
  assert.equal(await page.locator('.marker').count(),0);
  assert.equal(await page.isVisible('#details'),true);
  assert.equal(await page.isVisible('#tracking'),false);
  assert.equal(await page.evaluate(()=>window.buzz),0);
  await update(25);
  await page.waitForSelector('.marker.selected:visible');
  assert.equal(await page.inputValue('#rideStop'),'2');
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'true');
  assert.ok(await page.locator('#rideProgress').evaluate(p=>p.value>0 && p.value<1));
  await update(45);
  await page.waitForSelector('#rideAlert:text("Nations")');
  assert.equal(await page.evaluate(()=>window.buzz),1);
  await update(52);
  await page.waitForTimeout(180);
  assert.equal(await page.evaluate(()=>window.buzz),1);
  await page.selectOption('#rideStop','3');
  await page.check('#rideBell');
  await update(57,{},[{type:'skipped',key,number:'22',index:3,stop:'Genève, Appia/CICR',
    destination:'Rondeau',start:692,until:start+120000}]);
  await page.waitForSelector('#message:text("plus desservi")');
  assert.equal(await page.inputValue('#rideStop'),'');
  assert.equal(await page.locator('#rideStop option[value="3"]').count(),0);
  assert.equal(await page.evaluate(()=>window.buzz),1);
  await update(64,{cancelled:true});
  await page.waitForSelector('#rideStatus:text("Course annulée")');
  assert.equal(await page.locator('.marker').count(),0);
  assert.equal(await page.getAttribute('#followVehicle','aria-pressed'),'false');
  await page.tap('#details .close');
  assert.ok(await page.isHidden('#details'));
  assert.deepEqual(errors,[]);
});
