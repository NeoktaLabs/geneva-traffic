import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=name=>readFileSync(name+'.js','utf8');
const {footRouter,footData,geneva,gpsPoint}=runInNewContext(
  ['walking','data/foot','data/geneva','journeys'].map(read).join('\n')+
  '\n;({footRouter,footData,geneva,gpsPoint})');
const names=['Rue du test','Escaliers'];

test('Marche · virage, sens piéton et départ au milieu du tronçon',()=>{
  const route=footRouter({xy:[0,0,100,0,100,100],ways:[[-1,0,1],[1,1,2]],names});
  const trip=route([12,0],[100,80]);
  assert.equal(trip.length,168);
  assert.equal(trip.turn.side,'droite');
  assert.equal(trip.turn.at,88);
  assert.equal(trip.stairs,true);
  assert.equal(route([12,0],[77,0]).length,65);
  assert.equal(route([77,0],[12,0]),null);
  assert.equal(route([100,80],[12,0]),null);
});

test('Marche · pont sans jonction, coordonnées manquantes, hors réseau',()=>{
  const route=footRouter({xy:[0,50,100,50,50,0,50,100,null,null,200,50],
    ways:[[0,0,1,4,5],[0,2,3]],names});
  assert.equal(route([0,50],[50,0]),null);
  assert.equal(route([0,50],[200,50]),null);
  assert.equal(route([0,50],[900,900]),null);
});

test('Marche · privilégier le chemin le plus court même dans un réseau cyclique',()=>{
  const route=footRouter({xy:[0,0,60,0,60,100,0,100,30,40],
    ways:[[0,0,1,2,3,0],[1,0,4,2]],names});
  const result=route([0,0],[60,100]);
  assert.equal(result.length,117);
  assert.ok(result.stairs);
  assert.equal(route([60,100],[0,0]).turn,undefined);
});

test('Genève · guider vers les quais de Jardin Botanique et Cornavin',()=>{
  const route=footRouter(footData);
  const point=gpsPoint(geneva.grid,6.148,46.22);
  for(const name of ['Genève, Jardin Botanique','Genève, gare Cornavin']) {
    const stop=geneva.stations.find(s=>s.name===name);
    for(const q of stop.quays) {
      const result=route(point,q.xy);
      assert.ok(result,name+' '+q.code);
      assert.ok(result.length>=Math.hypot(point[0]-q.xy[0],point[1]-q.xy[1])-1);
      assert.ok(result.last<=35 && result.approach<=35);
    }
  }
});
