// Lecture sélective des TripUpdates. Les autres opérateurs sont écartés
// avant de décoder leurs arrêts. Le module ne conserve aucun jeton.
import {PbfReader} from 'pbf';

function fields(bytes,read) {
  const p=new PbfReader(bytes);
  for(let tag;(tag=p.nextField());) read(tag,p);
  if(p.pos!==bytes.length) throw Error('Message GTFS-RT tronqué');
}
function header(bytes) {
  const h={increment:0};
  fields(bytes,(tag,p)=>{
    if(tag===1) h.protocol=p.readString();
    if(tag===2) h.increment=p.readVarint();
    if(tag===3) h.time=p.readVarint();
    if(tag===4) h.version=p.readString();
  });
  if(!h.protocol || !Number.isSafeInteger(h.time) || h.time<=0 || h.increment!==0)
    throw Error('Bulletin GTFS-RT incomplet ou différentiel');
  return h;
}
function descriptor(bytes) {
  const trip={relation:0};
  fields(bytes,(tag,p)=>{
    if(tag===1) trip.id=p.readString();
    if(tag===3) trip.day=p.readString();
    if(tag===4) trip.relation=p.readVarint();
    if(tag===5) trip.route=p.readString();
    if(tag===8) trip.original=p.readString();
  });
  return trip;
}
function event(bytes) {
  const value={};
  fields(bytes,(tag,p)=>{
    if(tag===1) value.delay=p.readVarint(true)|0;
    if(tag===2) value.time=p.readVarint(true);
    if(tag===3) value.uncertainty=p.readVarint(true);
  });
  return value;
}
function stop(bytes) {
  const value={relation:0};
  fields(bytes,(tag,p)=>{
    if(tag===1) value.sequence=p.readVarint();
    if(tag===2) value.arrival=event(p.readBytes());
    if(tag===3) value.departure=event(p.readBytes());
    if(tag===4) value.id=p.readString();
    if(tag===5) value.relation=p.readVarint();
  });
  return value;
}
function update(bytes,accept) {
  let trip;
  fields(bytes,(tag,p)=>{
    if(tag===1) trip=descriptor(p.readBytes());
  });
  if(!trip || !accept(trip)) return;
  const result={trip,stops:[]};
  fields(bytes,(tag,p)=>{
    if(tag===2) result.stops.push(stop(p.readBytes()));
    if(tag===4) result.time=p.readVarint();
    if(tag===5) result.delay=p.readVarint(true)|0;
  });
  return result;
}
export function feedHeader(bytes) {
  const p=new PbfReader(bytes);
  for(let tag;(tag=p.nextField());) if(tag===1) return header(p.readBytes());
  throw Error('En-tête GTFS-RT absent');
}
// Alertes ciblées. Garder la période d’impact et le titre français, sans
// charger les traductions ou les liens fournis par les opérateurs dans le DOM.
function alertData(bytes) {
  const alert={targets:[],periods:[],impact:[]};
  fields(bytes,(tag,p)=>{
    if(tag===1 || tag===3) {
      const range=[0,Infinity];
      fields(p.readBytes(),(k,v)=>{if(k===1 || k===2) range[k-1]=v.readVarint()});
      (tag===3?alert.impact:alert.periods).push(range);
    }
    if(tag===5) {
      const target={};
      fields(p.readBytes(),(k,v)=>{
        if(k===2) target.route=v.readString();
        if(k===4) target.trip=descriptor(v.readBytes());
        if(k===5) target.stop=v.readString();
      });
      if(target.route || target.trip?.id || target.stop) alert.targets.push(target);
    }
    if(tag===7) alert.effect=p.readVarint();
    if(tag===10) fields(p.readBytes(),(k,v)=>{
      if(k!==1) return;
      let text='',language='';
      fields(v.readBytes(),(i,t)=>{
        if(i===1) text=t.readString().trim().slice(0,180);
        if(i===2) language=t.readString();
      });
      if(language.startsWith('fr') || (!language && !alert.title)) alert.title=text;
    });
  });
  return alert;
}
export function decodeFeed(bytes,accept) {
  let info,entities=0,tripUpdates=0;
  const updates=[],alerts=[];
  fields(bytes,(tag,p)=>{
    if(tag===1) info=header(p.readBytes());
    if(tag!==2) return;
    entities++;
    let deleted=false,raw,notice;
    fields(p.readBytes(),(field,q)=>{
      if(field===2) deleted=q.readBoolean();
      if(field===3) raw=q.readBytes();
      if(field===5) notice=q.readBytes();
    });
    if(!deleted && notice) alerts.push(alertData(notice));
    if(deleted || !raw) return;
    tripUpdates++;
    const item=update(raw,accept);
    if(item) updates.push(item);
  });
  if(!info) throw Error('En-tête GTFS-RT absent');
  return {header:info,entities,tripUpdates,updates,alerts};
}

// Un jour de service GTFS commence douze heures avant midi local.
// Les heures après minuit peuvent donc dépasser 86 400 secondes.
const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Zurich',hour:'2-digit',hourCycle:'h23'});
export function dayStart(day) {
  if(!/^\d{8}$/.test(day)) throw Error('Date de service invalide');
  const utc=Date.UTC(+day.slice(0,4),+day.slice(4,6)-1,+day.slice(6,8));
  return utc/1000-(Number(clock.format(utc+43200000))-12)*3600;
}
export function matchesOperator(index) {
  const originals=new Set(Object.values(index.trips).map(t=>t.original).filter(Boolean));
  return t=>Object.hasOwn(index.trips,t.id) || Object.hasOwn(index.routes,t.route) || originals.has(t.original);
}

// Ne pas propager implicitement un retard aux arrêts sans information.
// Un arrêt sauté ou NO_DATA ne constitue jamais une observation.
export function matchTrip(item,index,h) {
  const {trip,stops}=item;
  if(!h.version || h.version!==index.version) return {reason:'edition'};
  const record=Object.hasOwn(index.trips,trip.id) && index.trips[trip.id];
  // Le champ suisse 8 peut contenir le FahrtBezeichner VDV 454 (85:881:…)
  // alors que le GTFS statique fournit un SJYID. Se fier à l'identifiant
  // GTFS exact, à l'édition, au service, à la ligne et à la séquence des quais.
  if(!record || !record.dates.includes(trip.day) || (trip.route && trip.route!==record.route))
    return {reason:'course'};
  const key=trip.id+'/'+trip.day;
  if(trip.relation===3 || trip.relation===7) return {key,cancelled:true};
  if(trip.relation!==0) return {reason:'variante'};
  const midnight=dayStart(trip.day);
  const events=[],skipped=[];
  let last=-1;
  for(const value of stops) {
    const i=value.sequence!=null ? record.calls.findIndex(c=>c[0]===value.sequence) :
      record.calls.findIndex(c=>c[1]===value.id);
    if(i<=last || (value.id && record.calls[i][1]!==value.id) ||
       (value.sequence==null && record.calls.slice(i+1).some(c=>c[1]===value.id))) return {reason:'arret'};
    last=i;
    if(value.relation===1) skipped.push(i);
    if(value.relation!==0) continue;
    for(const field of ['arrival','departure']) {
      const e=value[field];
      if(!e) continue;
      const planned=midnight+record.calls[i][field==='arrival'?2:3];
      const delay=e.time!=null ? e.time-planned : e.delay;
      if(!Number.isInteger(delay) || Math.abs(delay)>10800) continue;
      const time=planned+delay;
      const confirmed=e.uncertainty===0 && time<=Math.min(h.time,item.time??h.time);
      events.push({index:i,field,planned,delay,time,...(confirmed?{confirmed}: {})});
    }
  }
  return {key,events,update:item,number:index.routes[record.route],...(skipped.length?{skipped}:{})};
}

export function suspectPrediction(planned,time,published) {
  return planned>published && time<published-300;
}

export function analyseFeed(feed,index,now,previous=0,onMatch=null) {
  const h=feed.header,age=now-h.time;
  const active=new Map(),covered=new Set(),lines=new Set(),activeLines=new Set(),rejected={};
  const dates=new Map(),matches=new Map();
  let duplicates=0,cancelled=0,events=0,subMinute=0,vehicleTimes=0;
  for(const [id,t] of Object.entries(index.trips)) for(const day of t.dates) {
    if(!dates.has(day)) dates.set(day,dayStart(day));
    const at=h.time-dates.get(day);
    if(t.calls[0][3]<=at && at<t.calls.at(-1)[2]) active.set(id+'/'+day,index.routes[t.route]);
  }
  for(const u of feed.updates) {
    const m=matchTrip(u,index,h);
    if(m.reason) {rejected[m.reason]=(rejected[m.reason]||0)+1;continue}
    if(matches.has(m.key)) {matches.set(m.key,null);duplicates++;continue}
    matches.set(m.key,m);
    if(u.time) vehicleTimes++;
  }
  for(const m of matches.values()) {
    if(!m) continue;
    if(m.cancelled) {cancelled++;continue}
    if(!m.events.length) continue;
    lines.add(m.number);
    if(age>=-30 && age<90 && h.time>previous) onMatch?.(m);
    events+=m.events.length;
    subMinute+=m.events.filter(e=>e.delay%60!==0).length;
    if(active.has(m.key)) {covered.add(m.key);activeLines.add(m.number)}
  }
  const status=h.time<=previous?'déjà lu ou antérieur':age< -30 || age>=90?'hors fenêtre de fraîcheur':
    !h.version || h.version!==index.version?'édition incompatible':!covered.size?'aucune course active rapprochée':'compatible';
  return {status,publication:new Date(h.time*1000).toISOString(),ageSeconds:age,
    feedVersion:h.version??null,staticVersion:index.version,entities:feed.entities,tripUpdates:feed.tripUpdates,
    candidates:feed.updates.length,duplicates,rejected,cancelled,vehicleTimes,events,subMinute,
    lines:lines.size,scheduledLines:new Set(active.values()).size,matchedActiveLines:activeLines.size,
    scheduledTrips:active.size,matchedActiveTrips:covered.size};
}
