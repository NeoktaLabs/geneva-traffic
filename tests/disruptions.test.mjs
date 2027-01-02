import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {createSchedule} from '../.cache/shared.mjs';

const catalog = JSON.parse(readFileSync('.cache/catalog.txt'));
const route = catalog.find(r => r.number === '22');
const date = '2026-12-24';
const now = Date.parse(date+'T10:30:00Z'); // 11 h 30 à Genève
const run = createSchedule(route).day(date,null).find(r =>
  r.begin === 692 && route.stops[r.pattern.ids[0]].name === 'Genève, Jardin Botanique');
const cancellation = {[run.key]:{source:'gtfs-rt', at:now, cancelled:true}};
const skipNations = {type:'skipped',number:'22',key:run.key,index:2,stop:'Genève, Nations',
  destination:run.headsign,start:run.begin,until:now+90000};
let browser;
before(async () => {browser = await chromium.launch({channel:'chrome', headless:true})});
after(async () => {await browser?.close()});

async function setup(t, line='22') {
  const page = await browser.newPage({viewport:{width:390,height:844}, serviceWorkers:'block'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {await page.close(); assert.deepEqual(errors,[])});
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(now));
  await page.route('**/*', req => {
    const url = new URL(req.request().url());
    if (url.host !== 'carte.test') return req.abort();
    return req.fulfill({path:'dist'+(url.pathname==='/'?'/index.html':url.pathname)});
  });
  let send,connected;
  const ready = new Promise(resolve => {connected=resolve});
  await page.routeWebSocket('wss://carte.test/api/live', ws => {
    send = (trips={}, alerts=[]) => ws.send(JSON.stringify({
      at:now,version:route.version,trips,snapshot:true,alerts
    }));
    send();
    connected();
  });
  await page.goto('https://carte.test/?ligne='+line);
  await ready;
  await page.waitForFunction(() => !document.querySelector('#count').textContent.includes('Chargement des lignes'));
  async function stop(name) {
    await page.fill('#search',name);
    await page.press('#search','Enter');
    await page.waitForSelector('#details:visible');
    await page.waitForFunction(() => !document.querySelector('#note').innerText.includes('Chargement'));
  }
  async function plan(from,to) {
    await page.click('#trip');
    for (const [id,name] of [['from',from],['to',to]]) {
      await page.fill('#'+id,name);
      await page.press('#'+id,'Enter');
    }
    await page.click('#journey .action');
    await page.waitForSelector('#results .option');
    return page.locator('#results .option').allInnerTexts();
  }
  return {page,send,stop,plan};
}

test('Une réponse connections en retard ne rétablit pas une course annulée', async t => {
  const {page,send,plan} = await setup(t);
  send(cancellation);
  await page.waitForSelector('#openIncidents:visible');
  const from = {station:{name:'Genève, Jardin Botanique'},departure:date+'T11:32:00+0100'};
  const to = {station:{name:'Genève, Appia/CICR'},arrival:date+'T11:37:00+0100'};
  const journey = {trip:{id:run.id,date},number:'22',category:'B',operator:'TPG',to:run.headsign};
  await page.route('https://transport.opendata.ch/v1/connections**',req =>
    req.fulfill({json:{connections:[{from,to,sections:[{departure:from,arrival:to,journey}]}]}}));
  const results = await plan('Jardin Botanique','Appia/CICR');
  assert.ok(results.some(r => r.includes('11:52') && r.includes('Bus 22')));
  assert.ok(!results.some(r => r.includes('11:32') && r.includes('Bus 22')),results.join('\n'));
});

test('Le trajet local exclut une descente à un arrêt sauté', async t => {
  const {page,send,plan} = await setup(t);
  send({},[skipNations]);
  await page.waitForSelector('#incidentRows :text("Arrêt non desservi")',{state:'attached'});
  const results = await plan('Jardin Botanique','Nations');
  assert.ok(!results.some(r => r.includes('11:32') && r.includes('Bus 22')),results.join('\n'));
});

test('Une correspondance en cache est contrôlée à nouveau après une alerte et sa levée', async t => {
  const {page,send,plan} = await setup(t);
  const from = {station:{name:'Genève, gare Cornavin'},departure:date+'T11:30:00+0100'};
  const change = {station:{name:'Genève, Jardin Botanique'},arrival:date+'T11:31:00+0100',departure:date+'T11:32:00+0100'};
  const to = {station:{name:'Genève, Nations'},arrival:date+'T11:35:00+0100'};
  const sections = [
    {departure:from,arrival:change,journey:{number:'1',category:'B',to:change.station.name}},
    {departure:change,arrival:to,journey:{trip:{id:run.id,date},number:'22',category:'B',to:run.headsign}}
  ];
  let requests = 0;
  await page.route('https://transport.opendata.ch/v1/connections**',req => {
    requests++;
    return req.fulfill({json:{connections:[{from,to,sections}]}});
  });
  const results = await plan('Cornavin','Nations');
  assert.match(results[0],/Bus 1.*Bus 22/s);
  send({},[skipNations]);
  await page.waitForSelector('#results:text("Ces trajets ne sont plus disponibles")');
  await page.click('#journey .action');
  await page.waitForSelector('#results .option');
  assert.doesNotMatch(await page.innerText('#results'),/Bus 22/);
  send();
  await page.waitForSelector('#openIncidents',{state:'hidden'});
  await page.click('#journey .action');
  await page.waitForSelector('#results .option');
  assert.match(await page.innerText('#results'),/Bus 1.*Bus 22/s);
  assert.equal(requests,1);
});

test('Un arrêt sauté interdit la montée mais laisse passer les trajets traversants', async t => {
  const {page,send,plan} = await setup(t);
  send({},[skipNations]);
  await page.waitForSelector('#openIncidents:visible');
  const results = await plan('Nations','Appia/CICR');
  assert.ok(!results.some(r => r.includes('11:35') && r.includes('Bus 22')));
  await page.click('#planner .close');
  const through = await plan('Jardin Botanique','Appia/CICR');
  assert.match(through[0],/11:32.*Bus 22/s);
});

test('Le détail ouvert se ferme si une nouvelle perturbation invalide la descente', async t => {
  const {page,send,plan} = await setup(t);
  const results = await plan('Jardin Botanique','Nations');
  assert.match(results[0],/11:32.*Bus 22/s);
  await page.locator('#results .option').first().click();
  await page.waitForSelector('#preview:visible');
  send({},[skipNations]);
  await page.waitForSelector('#planner:visible');
  assert.ok(await page.isHidden('#preview'));
  assert.doesNotMatch(await page.innerText('#results'),/11:32/);
  assert.match(await page.innerText('#results'),/11:52/);
});

test('Un bulletin limité à une annulation conserve les autres horaires locaux', async t => {
  const {page,send,stop} = await setup(t);
  await stop('Jardin Botanique');
  const rows = page.locator('#rows');
  assert.match(await rows.innerText(),/11:31/);
  send(cancellation);
  await page.waitForSelector('#openIncidents:visible');
  assert.doesNotMatch(await rows.innerText(),/11:32/);
  assert.match(await rows.innerText(),/11:31/);
  assert.match(await rows.innerText(),/11:38/);
});

test('Une prévision partielle remplace uniquement son passage et conserve les autres lignes', async t => {
  const {page,send,stop} = await setup(t,'25');
  await stop('Jardin Botanique');
  send({[run.key]:{source:'gtfs-rt',at:now,checked:690,changes:run.times.map(()=>2)}});
  await page.waitForSelector('#rows :text("+2 min")');
  const rows = await page.innerText('#rows');
  assert.match(rows,/11:31.*11:34.*11:38/s);
  assert.doesNotMatch(rows,/11:32/);
  assert.equal(rows.match(/11:34/g).length,1);
});

test('Une coupure réseau conserve une annulation récente hors du filtre actif', async t => {
  const {page,send,stop} = await setup(t,'25');
  await stop('Jardin Botanique');
  assert.match(await page.innerText('#rows'),/11:32/);
  send(cancellation);
  await page.locator('#rows .board-row').filter({hasText:'11:32'}).waitFor({state:'hidden'});
  await page.context().setOffline(true);
  await page.waitForSelector('#feedLabel:text("Hors ligne")');
  assert.doesNotMatch(await page.innerText('#rows'),/11:32/);
  await page.clock.setFixedTime(new Date(now+90000));
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.waitForSelector('#rows :text("11:32")');
});

test('La flèche bas passe des arrêts récents aux arrêts principaux', async t => {
  const {page,stop} = await setup(t);
  await stop('Nations');
  await page.click('#details .close');
  await page.click('#search');
  await page.press('#search','ArrowDown');
  const choices = page.locator('#suggestions button');
  assert.ok(await choices.first().evaluate(el => el === document.activeElement));
  await page.keyboard.press('ArrowDown');
  assert.ok(await choices.nth(1).evaluate(el => el === document.activeElement));
  await page.keyboard.press('ArrowUp');
  assert.ok(await choices.first().evaluate(el => el === document.activeElement));
  await page.keyboard.press('ArrowUp');
  assert.ok(await page.locator('#search').evaluate(el => el === document.activeElement));
});
