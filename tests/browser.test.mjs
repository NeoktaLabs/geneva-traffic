import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';

let browser;
before(async()=>{browser=await chromium.launch({channel:'chrome',headless:true})});
after(async()=>{await browser?.close()});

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
    await page.goto(pathToFileURL('index.html').href+'?ligne=10');
    assert.equal(await text('#clock'),'09:41:20');
    assert.equal(await count('.station'),16);
    assert.equal(await count('.marker'),2);
    assert.ok(await fits());
    const colors=await page.locator('canvas').evaluate(canvas=>{
      const {width,height}=canvas;
      const pixels=canvas.getContext('2d').getImageData(0,0,width,height).data;
      const counts={};
      for(let i=0;i<pixels.length;i+=40){
        const key=pixels.slice(i,i+4).join(',');
        counts[key]=(counts[key]||0)+1;
      }
      return counts;
    });
    assert.ok(colors[dark?'29,70,92,255':'198,227,238,255']>50);
    assert.ok(!colors['0,0,0,255']);
    const marker=page.locator('.marker:not(.selected)').first();
    await marker.click();
    assert.equal(await count('.marker.selected'),1);
    assert.equal(await page.locator('.marker.selected').evaluate(b=>getComputedStyle(b).borderWidth),'0px');
    await page.locator('#stop').selectOption('Genève, Servette');
    assert.equal(await text('#title'),'Servette');
    assert.equal(await count('#rows>div'),4);
    const before=await text('#scale');
    await page.click('#plus');
    await page.click('#plus');
    assert.notEqual(await text('#scale'),before);
    await page.click('#fit');
    assert.equal(await text('#scale'),before);
    await page.click('[data-dir="1"]');
    // Deux quais au Terminal selon la course, mais 19 noms d'arrêt.
    assert.equal(await count('.station'),20);
    assert.equal(await page.locator('.station').evaluateAll(nodes=>new Set(nodes.map(b=>b.title)).size),19);
    await page.locator('#stop').selectOption('Genève, Jonction');
    assert.equal(await text('#title'),'Jonction');
    assert.equal(await count('.station[title="Genève, Jonction"]'),1);
    await page.click('#fit');
    assert.equal(await count('.station[title="Genève, Servette"]'),0);
    await page.locator('.station[title="Genève, Charmilles"]').click();
    assert.equal(await text('#title'),'Charmilles');
    await page.fill('#when','2026-12-24T03:20');
    assert.equal(await count('.marker'),0);
    await page.fill('#when','2026-12-24T01:00');
    assert.equal(await count('.marker'),1);
    await page.fill('#when','2028-01-01T12:00');
    assert.match(await text('#summary'),/hors période/);
    await page.click('#now');
    assert.equal(await text('#clock'),'09:41:20');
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

test('Prévisions dans la carte et le tableau, coupure, réactivation et consultation fixe',async t=>{
  const page=await browser.newPage({viewport:{width:360,height:840},timezoneId:'America/New_York'});
  t.after(()=>page.close());
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https:/,route=>{
    const url=new URL(route.request().url());
    requests.push(url);
    const headers={'Access-Control-Allow-Origin':'*'};
    if (url.searchParams.get('id')==='.ojp-92-10-H.1.TA.869.j27') {
      return route.fulfill({path:'tests/fixtures/trip-869.json',headers});
    }
    return route.fulfill({json:{trips:[]},headers});
  });
  await page.clock.setFixedTime(new Date('2026-12-24T09:28:30Z'));
  await page.goto(pathToFileURL('index.html').href+'?ligne=10');
  await page.click('[data-dir="1"]');
  const marker=page.locator('.marker[title*="Franchises à 10:29"]');
  await marker.click({timeout:5500});
  assert.match(await page.innerText('#summary'),/10:29/);
  assert.equal(await page.innerText('#forecast'),'+3 min · horaire 10:26');
  assert.equal(await page.innerText('#feedLabel'),'Prévisions partielles');
  const corrected=await marker.evaluate(b=>b.style.left);
  await page.click('#feed');
  assert.equal(await page.innerText('#forecast'),'Horaire théorique');
  assert.notEqual(await page.locator('.marker.selected').evaluate(b=>b.style.left),corrected);
  await page.click('#feed');
  assert.equal(await marker.evaluate(b=>b.style.left),corrected);
  await page.locator('#stop').selectOption('Vernier, Bouchet');
  assert.match(await page.innerText('#summary'),/10:31/);
  assert.equal(await page.innerText('#forecast'),'+3 min · horaire 10:28');
  await page.context().setOffline(true);
  await page.waitForFunction(()=>document.getElementById('feedLabel').textContent==='Hors ligne');
  assert.equal(await page.innerText('#forecast'),'Horaire théorique');
  await page.context().setOffline(false);
  await page.waitForFunction(()=>document.getElementById('forecast').textContent.includes('+3 min'));
  await page.fill('#when','2026-12-24T10:28');
  assert.ok(await page.isDisabled('#feed'));
  assert.equal(await page.innerText('#forecast'),'Horaire théorique');
  assert.match(await page.innerText('#summary'),/10:28/);
  assert.ok(requests.every(url=>url.origin==='https://transport.opendata.ch' && url.pathname==='/v1/trip'));
  assert.equal(requests.filter(u=>u.searchParams.get('id')==='.ojp-92-10-H.1.TA.869.j27').length,1);
  assert.deepEqual(errors,[]);
});

for(const width of [1250,390,320]) {
  test('Ligne 22 · flèches, sélection, filtres et changement de ligne à '+width+' px',async t=>{
    const page=await browser.newPage({offline:true,viewport:{width,height:860},colorScheme:width===390?'dark':'light'});
    t.after(()=>page.close());
    page.setDefaultTimeout(4000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-24T09:38:20Z'));
    await page.goto(pathToFileURL('index.html').href);
    const count=selector=>page.locator(selector).count();
    assert.equal(await page.inputValue('#line'),'22');
    assert.equal(await page.getAttribute('[data-dir="both"]','aria-pressed'),'true');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await count('.marker:visible'),6);
    for (const dir of [0,1]) {
      const group=page.locator('.marker[data-direction="'+dir+'"]');
      assert.equal(await group.count(),3);
      assert.equal(await group.first().innerText(),'22');
      assert.ok(await group.evaluateAll(bs=>bs.every(b=>{
        const arrow=getComputedStyle(b.querySelector('.bearing'));
        return getComputedStyle(b).borderWidth==='0px' && arrow.transform!=='none' && arrow.clipPath!=='none';
      })));
      await group.first().click();
      assert.match(await page.innerText('#direction'),dir===0?/Rondeau/:/Jardin Botanique/);
    }
    await page.selectOption('#stop','Vernier, Bouchet');
    assert.ok(await count('#rows [data-direction="0"]')>0 && await count('#rows [data-direction="1"]')>0);
    for (const dir of [1,0]) {
      await page.click('[data-dir="'+dir+'"]');
      assert.equal(await count('.marker'),3);
      assert.equal(await count('.marker[data-direction="'+dir+'"]'),3);
      assert.equal(await count('#rows [data-direction]'),0);
    }
    await page.click('[data-dir="both"]');
    assert.equal(await count('.marker'),6);
    await page.selectOption('#line','10');
    await page.waitForSelector('#lineTitle:has-text("Rive")');
    assert.equal(await page.inputValue('#line'),'10');
    assert.deepEqual(errors,[]);
  });
}
