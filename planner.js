// Résultats, détail sur la carte et guidage vers le repère de départ.
function createTripPanel({$,el,map,clock,short,color,quayAt,notice,locate,returnStop,incidents}) {
  const pane=$('preview'),body=$('itinerary'),walk=createWalking();
  let option=null,guide=null,position=null,accuracy=Infinity,geoError='',generation=0;
  let scroll=0,fromStop=false,lastPoint=null,proposals=null;
  const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  const metres=m=>m<1000?Math.round(m)+' m':(m/1000).toFixed(1).replace('.',',')+' km';
  const quay=step=>quayAt(step.from,step.platform);
  const start=step=>quay(step)?.xy||step.from.xy;
  const finish=step=>quayAt(step.to,step.arrival)?.xy||step.to.xy;
  function chip(step) {
    const text=step.walk?'À pied'+(step.duration?' · '+step.duration+' min':''):step.mode+' '+step.number;
    const tag=el('span',text,'leg-chip');
    tag.style.setProperty('--leg',step.walk?'#506775':color(step.number));
    return tag;
  }
  function button(text,cls,action) {
    const b=el('button',text,cls);
    b.type='button';b.onclick=action;return b;
  }
  function results(list,local) {
    proposals={list,local,signature:incidents.signature};
    const out=$('results');
    if(!list.length) {
      out.textContent='Ces trajets ne sont plus disponibles. Relancez la recherche.';
      return;
    }
    out.replaceChildren(el('p',local?'Horaires locaux · trajets directs':'Prochains départs · durées estimées','sub'));
    for(const trip of list) {
      const first=trip.steps.find(s=>!s.walk);
      const item=button(null,'option',()=>{
        scroll=$('planner').scrollTop;
        option=trip;fromStop=false;
        preview();
      });
      const title=el('span',null,'trip-times');
      title.append(el('b',trip.start+' → '+trip.end),el('strong',trip.minutes+' min'));
      const chain=el('span',null,'chain');
      trip.steps.forEach((step,i)=>{
        if(i) chain.append(el('span','›','angle'));
        chain.append(chip(step));
      });
      if(trip.steps.length===1 && first) chain.append(el('span','Direct','sub'));
      item.append(title,chain);
      if(first) {
        const where=first!==trip.steps[0]?short(first.from.name)+' · ':'';
        item.append(el('span',where+(first.platform?'Quai '+first.platform:'Quai à vérifier')+
          ' · vers '+short(first.destination),'boarding'));
      }
      item.append(el('span','›','go'));
      out.append(item);
    }
    $('planner').scrollTop=0;
  }
  function open(text) {
    $('planner').hidden=$('details').hidden=true;
    pane.hidden=false;
    pane.scrollTop=0;
    $('back').textContent='‹  '+text;
    body.replaceChildren();
  }
  function reset() {
    if(pane.hidden) return;
    generation++;
    option=guide=null;
    pane.hidden=true;
    map.showPreview(null);
    fromStop=false;
  }
  function path(links,points,shade,approx=true,foot=false) {
    const visible=points.filter(p=>p && map.contains(p));
    if(visible.length>1) links.push({path:visible,color:shade,approx,walk:foot});
  }
  function preview() {
    guide=null;generation++;
    open('Trajets');
    const trip=option,first=trip.steps[0],last=trip.steps.at(-1);
    const head=el('div',null,'trip-times');
    head.append(el('h2',trip.start+' → '+trip.end),el('strong',trip.minutes+' min'));
    body.append(head);
    const view={links:[],pins:[],stops:[]};
    const pin=(xy,text,name,kind='')=>{
      if(xy && map.contains(xy)) view.pins.push({xy,text,name,kind});
    };
    pin(start(first),quay(first)?'Quai '+first.platform:'Départ',trip.from.name);
    pin(finish(last),'Arrivée',trip.to.name,'destination');
    let estimated=false;
    for(const [i,step] of trip.steps.entries()) {
      const a=start(step),b=finish(step),shade=step.walk?'#3978cd':color(step.number);
      const prev=i>0?finish(trip.steps[i-1]):null;
      if(prev && a && distance(prev,a)>12) {
        path(view.links,[prev,a],'#3978cd',true,true);estimated=true;
      }
      if(i>0 && !step.walk) pin(a,quay(step)?'Quai '+step.platform:'↔',step.from.name,'transfer');
      if(step.segments?.length) {
        for(const seg of step.segments) {
          view.links.push({...seg,color:shade});
          estimated||=seg.approx;
        }
        const entry=step.segments[0].path[0],exit=step.segments.at(-1).path.at(-1);
        for(const [x,y] of [[a,entry],[exit,b]]) if(x && y && distance(x,y)>10) {
          path(view.links,[x,y],shade);estimated=true;
        }
      } else {
        path(view.links,[a,...(step.stops||[]),b],shade,true,step.walk);
        estimated=true;
      }
      view.stops.push(...(step.stops||[]));
      const block=el('div',null,'trip-step');
      block.style.setProperty('--leg',shade);
      if(step.walk) {
        block.append(chip(step),el('div','Jusqu’à '+short(step.to.name),'sub'));
      } else {
        const heading=el('div',null,'step-line');
        heading.append(chip(step),el('span','Vers '+short(step.destination)));
        const place=el('div',null,'trip-place');
        place.append(el('time',step.start),el('b',short(step.from.name)));
        if(quay(step)) place.append(button('Quai '+step.platform+' ↗','pin-focus',()=>map.focus(start(step),1.7)));
        else place.append(el('span',step.platform?'Quai '+step.platform+' · hors plan':'Quai à vérifier','sub'));
        block.append(heading,place);
        if(a && map.contains(a)) {
          const label=quay(step)?'Me guider au quai '+step.platform:'Me guider à l’arrêt';
          block.append(button(label,'walk-action',()=>startGuide(step)));
        }
        const end=el('div',null,'trip-place arrival');
        end.append(el('time',step.end),el('b',short(step.to.name)));
        if(step.arrival) end.append(el('span','Quai '+step.arrival,'sub'));
        block.append(end);
      }
      body.append(block);
    }
    if(estimated) body.append(el('p','Pointillés · liaison indicative entre les arrêts.','sub'));
    map.showPreview(view);
  }

  function startGuide(step,station=false) {
    fromStop=station;
    guide=step;
    generation++;
    open(station?'Départs':'Mon trajet');
    const q=quay(step);
    const title=el('div',null,'step-line');
    if(step.number) title.append(chip(step));
    title.append(el('h2',short(step.from.name)));
    if(q) title.append(el('b','Quai '+q.code,'quay-tag'));
    body.append(title);
    if(step.destination) body.append(el('div','Direction '+short(step.destination)+(step.start?' · '+step.start:''),'sub'));
    const instruction=el('div',null,'instruction');
    instruction.id='instruction';
    instruction.setAttribute('aria-live','polite');
    const details=el('div',null,'sub');
    details.id='walk-detail';
    const credit=el('a','© OpenStreetMap','sub');
    credit.href='https://www.openstreetmap.org/copyright';
    credit.target='_blank';credit.rel='noopener noreferrer';
    body.append(instruction,details,credit);
    lastPoint=null;
    refreshWalk(true);
    if(!position && !geoError) locate();
  }
  function refreshWalk(refit=false) {
    if(!guide) return;
    const step=guide,target=start(step),q=quay(step);
    const pins=[{xy:target,text:q?'Quai '+q.code:'Arrêt',name:step.from.name}];
    const instruction=$('instruction'),details=$('walk-detail');
    const show=(icon,text,sub,info)=>{
      const copy=el('div');
      copy.append(el('b',text),el('div',sub,'sub'));
      instruction.replaceChildren(el('span',icon,'direction'),copy);
      details.textContent=info;
    };
    const focus=()=>map.showPreview({links:[],pins,stops:[]},true);
    if(!position || accuracy>80) {
      generation++;lastPoint=null;
      show('◎',position?'GPS peu précis':geoError||'Localisation en cours…',
        'Le repère indique votre destination.',q?'':'Emplacement du quai à vérifier sur place.');
      if(geoError || position) instruction.append(button('Réessayer','pin-focus',locate));
      focus();return;
    }
    const here=position;
    if(!refit && lastPoint && distance(lastPoint,here)<7 && distance(here,target)>20) return;
    lastPoint=here;
    const version=++generation;
    const direct=distance(here,target);
    if(direct<=20 && accuracy<=30) {
      show('✓','Vous êtes à proximité',metres(direct)+' à vol d’oiseau',
        q?'Vérifiez la lettre '+q.code+' sur le poteau.':'Vérifiez le quai sur place.');
      focus();return;
    }
    if(refit) {
      show('…','Calcul du chemin à pied…','Sur votre appareil','');
      focus();
    }
    const fallback=()=>{
      if(version!==generation) return;
      show('◎','Chemin indisponible',metres(direct)+' à vol d’oiseau',
        'Aucun parcours piéton trouvé ici. Le plan indique uniquement la destination.');
      focus();lastPoint=null;
    };
    walk(here,target).then(result=>{
      if(version!==generation) return;
      if(!result) {fallback();return}
      const {path:points,length,road,turn,stairs,approach}=result,links=[];
      const blue='#216ed5';
      path(links,points,blue,false,true);
      path(links,[here,points[0]],blue,true,true);
      path(links,[points.at(-1),target],blue,true,true);
      if(turn && turn.at>25 && distance(turn.xy,target)>45) {
        pins.push({xy:turn.xy,text:turn.side==='droite'?'↱':'↰',name:'À '+turn.side,kind:'turn'});
      }
      const minutes=Math.max(1,Math.ceil(length/75));
      const cue=approach>12?'Rejoignez le chemin indiqué':
        turn?'Dans '+metres(turn.at)+', à '+turn.side:'Continuez vers '+(q?'le quai '+q.code:'l’arrêt');
      const extra=step.at && Date.now()+minutes*60000>step.at?
        (step.at<Date.now()?'Heure de départ dépassée. ':'Vous risquez de manquer ce départ. '):'';
      const info=extra+(stairs?'Escaliers sur le trajet. ':'')+
        (q?(result.last>10?'Derniers '+metres(result.last)+' en pointillés · vérifiez les accès.':'Vérifiez les accès sur place.'):'Vérifiez le quai à l’arrêt.');
      show(approach<=12 && turn?(turn.side==='droite'?'↱':'↰'):'↑',cue,
        metres(length)+' · environ '+minutes+' min'+(road?' · '+road:''),info);
      map.showPreview({links,pins,stops:[]},refit);
    }).catch(fallback);
  }
  function back() {
    if(guide && fromStop) {const step=guide;reset();returnStop(step);return}
    if(guide) {preview();return}
    reset();
    $('planner').hidden=false;
    if(proposals) results(proposals.list,proposals.local);
    $('planner').scrollTop=scroll;
  }
  $('back').onclick=back;
  const monitored=()=>guide||option?.steps.find(s=>!s.walk);
  return {results,reset,startGuide,back,
    clearResults(){proposals=null;$('results').replaceChildren()},
    get open(){return !pane.hidden},
    get watch(){return monitored()?.from?.id},
    recenter(){if(position) map.follow(position);else locate()},
    fix(point,precision,message='') {
      position=point;accuracy=precision;geoError=message;
      if(guide) refreshWalk(!lastPoint);
    },
    revise(info) {
      // Un avis reçu après la recherche peut aussi invalider une correspondance.
      if(proposals && proposals.signature!==incidents.signature) {
        const {list,local}=proposals;
        const valid=list.filter(trip=>trip.steps.every(incidents.allows));
        proposals.signature=incidents.signature;
        if(valid.length!==list.length) {
          if(option && !valid.includes(option)) {
            reset();
            $('planner').hidden=false;
            notice('Trajet interrompu · course supprimée ou arrêt non desservi.');
          }
          results(valid,local);
        }
      }
      if(pane.hidden) return;
      const step=monitored();
      if(fromStop && step?.key && incidents.blocked(step.key,step.index,step.from.name)) {
        reset();
        returnStop({from:step.from});
        notice('Ce départ n’est plus disponible.');
        return;
      }
      const row=info?.rows.find(d=>clock.sameDeparture(step,d));
      if(!row?.platform || row.platform===step.platform) return;
      step.platform=row.platform;
      if(guide) startGuide(step,fromStop);else preview();
      notice('Changement de quai · '+step.platform);
    }
  };
}
