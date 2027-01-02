import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function client() {
  let now=Date.parse('2026-12-24T10:32:05Z');
  const sockets=[];
  class Socket {
    constructor(){sockets.push(this)}
    send(id){this.watched=id}
    close(){this.onclose()}
  }
  const open=runInNewContext(readFileSync('traffic.js','utf8')+'\n'+readFileSync('realtime.js','utf8')+'\n'+readFileSync('stream.js','utf8')+'\ncreateLiveStream',{
    WebSocket:Socket,URL,location:{href:'https://carte.test/'},Date:{now:()=>now},document:{hidden:false}
  });
  const stream=open('1');
  const tick=(enabled=true,connected=true)=>stream.tick(enabled,'123',connected);
  tick();
  return {tick,hint:stream.hint,sockets,now,advance:ms=>{now+=ms},
    receive:frame=>sockets.at(-1).onmessage({data:JSON.stringify({version:'1',at:now,...frame})})};
}

test('Direct · protéger les prévisions et les quais des envois décalés ou invalides',()=>{
  const {now,receive,tick,advance}=client();
  receive({trips:{a:{at:now},b:{at:now+30001},c:{},d:{at:now-90000}}});
  receive({id:'123',board:{at:now,rows:[]}});
  advance(1000);
  receive({trips:{a:{at:now-1000}},editionMismatch:true});
  receive({id:'123',board:{at:now-1000,rows:[]}});
  const live=tick();
  assert.equal(live.editionMismatch,true);
  assert.equal(live.board.at,now);
  assert.equal(live.trips.size,1);
  assert.equal(live.trips.get('a').at,now);
  assert.equal(live.lastData,now);
  receive({trips:{a:{at:now-5000,source:'gtfs-rt',cancelled:true}}});
  assert.equal(tick().trips.get('a').cancelled,true);
  advance(85000);
  assert.equal(tick().available,false);
  receive({trips:{a:{at:now+86000}}});
  receive({trips:{a:null}});
  assert.equal(tick().available,false);
});

test('Direct · reconnexion après perte du réseau et synchronisation du premier état complet',()=>{
  const {now,sockets,tick,receive,advance}=client();
  receive({trips:{a:{at:now}}});
  sockets[0].close();
  tick();
  assert.equal(sockets.length,1);
  advance(20000);
  tick();
  assert.equal(sockets.length,2);
  receive({snapshot:true,trips:{b:{at:now+20000}}});
  assert.deepEqual([...tick().trips.keys()],['b']);
  sockets[1].close();
  assert.equal(tick(false).available,false);
  assert.equal(tick().trips.size,0);
  assert.equal(sockets.length,3);
  sockets[2].readyState=1;
  sockets[2].onopen();
  assert.equal(sockets[2].watched,'123');
  sockets[1].onmessage({data:'invalide'});
  receive({trips:{c:{at:now+20000}}});
  assert.ok(tick().available);
});

test('Le navigateur accepte le changement de source sans rajeunir le bulletin',()=>{
  const {now,receive,tick,advance}=client();
  receive({trips:{a:{at:now}}});
  receive({trips:{a:{at:now-25000,source:'gtfs-rt'}}});
  receive({trips:{a:{at:now}}});
  assert.equal(tick().trips.get('a').at,now-25000);
  advance(36000);
  receive({trips:{a:{at:now+36000}}});
  assert.equal(tick().trips.get('a').at,now-25000);
  advance(30000);
  receive({trips:{a:{at:now+66000}}});
  assert.equal(tick().trips.get('a').at,now+66000);
});

test('Une perte de réseau conserve les prévisions valides et leur date mais pas au-delà de 90 s',()=>{
  const {now,receive,tick,advance,sockets}=client();
  receive({trips:{a:{at:now-20000}}});
  advance(5000);
  assert.equal(tick(true,false).available,true);
  assert.equal(tick(true,false).trips.get('a').at,now-20000);
  assert.equal(sockets.length,1);
  assert.equal(tick().available,true);
  assert.equal(sockets.length,2);
  advance(65000);
  assert.equal(tick(true,false).available,false);
});

test('Une connexion silencieuse est remplacée avant expiration, les anciens messages sont ignorés',()=>{
  const {now,receive,tick,advance,sockets}=client();
  receive({trips:{a:{at:now-50000}}});
  advance(22000);
  receive({roadOnly:true,at:now,trips:{},traffic:{timestamp:now+22000,roads:[]}});
  advance(9000);
  assert.ok(tick().available);
  advance(3000);
  assert.equal(tick().trips.size,1);
  assert.equal(sockets.length,2);
  receive({snapshot:true,trips:{a:{at:now+34000},b:{at:now+34000}}});
  sockets[0].onmessage({data:JSON.stringify({version:'1',at:now+34000,trips:{a:null}})});
  advance(10000);
  assert.equal(tick().trips.size,2);
});

test('Le trafic est valable cinq minutes indépendamment de l’âge du lot des bus',()=>{
  const {now,receive,tick,advance}=client();
  receive({snapshot:true,at:now-120000,trips:{a:{at:now-120000}},traffic:{timestamp:now-120000,roads:[]}});
  assert.equal(tick().available,false);
  assert.equal(tick().traffic?.timestamp,now-120000);
  receive({traffic:{timestamp:now-60000,roads:[]}});
  receive({trips:{},traffic:{timestamp:now-150000,roads:[]}});
  assert.equal(tick().traffic.timestamp,now-60000);
  advance(240000);
  assert.equal(tick().traffic,null);
});

test('Lignes à privilégier · compatibilité, cadence et suppression des doublons',()=>{
  const {hint,receive,advance,sockets}=client();
  const ws=sockets[0],sent=[];
  ws.readyState=1;
  ws.send=value=>sent.push(value);
  hint(['5']);
  assert.deepEqual(sent,[]);
  receive({watchLines:true,trips:{}});
  hint(['5','30+']);
  hint(['12']);
  advance(10000);
  hint(['5','30+']);
  hint(['12']);
  advance(10000);
  hint([]);
  assert.deepEqual(sent,['#5,30+','#12','#']);
});
