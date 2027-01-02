// L'index du tronçon vient de l'interpolation elle-même. Une projection
// sur le point géométrique le plus proche serait ambiguë dans les boucles.
function remainingLinks(bus) {
  const {route,run,next,xy,pathIndex}=bus;
  return run.pattern.links.slice(next-1).map((id,k)=>{
    const segment=route.segments[id];
    const path=k===0?[xy,...segment.path.slice(pathIndex)]:segment.path;
    return {path,color:route.color,approx:segment.source!==route.number,
      beyond:bus.target!=null && next+k>bus.target};
  });
}

// Passer par les sommets de la polyligne, même au franchissement d'un
// quai. Une nouvelle publication peut corriger brièvement la position
// dans les deux sens. Ne jamais animer une extrapolation ni couper un virage.
function vehicleFrames(previous,bus,scale) {
  if(!previous || previous.run.key!==bus.run.key || previous.run.pattern!==bus.run.pattern ||
    bus.next<previous.next || bus.next>previous.next+1) return null;
  const correction=bus.run.source==='gtfs-rt' && previous.run.source==='gtfs-rt' &&
    bus.run.received>previous.run.received && bus.run.received-previous.run.received<90000;
  if(correction && previous.next===bus.next && previous.progress>bus.progress) {
    // Inverser les sommets de la portion corrigée, dans le repère d'arrivée.
    const frames=vehicleFrames(bus,previous,scale);
    if(!frames) return null;
    const origin=frames[0];
    return frames.reverse().map(f=>({x:f.x-origin.x,y:f.y-origin.y,offset:1-f.offset}));
  }
  const points=[previous.xy];
  for(let i=previous.next;i<=bus.next;i++) {
    const {path}=bus.route.segments[bus.run.pattern.links[i-1]];
    const start=i===previous.next?previous.pathIndex:0;
    const end=i===bus.next?bus.pathIndex:path.length;
    if(end<start || end-start>50) return null;
    points.push(...path.slice(start,end));
  }
  if(bus.next===previous.next && bus.pathIndex===previous.pathIndex) {
    const {path}=bus.route.segments[bus.run.pattern.links[bus.next-1]];
    const a=path[bus.pathIndex-1];
    if(Math.hypot(bus.xy[0]-a[0],bus.xy[1]-a[1])<Math.hypot(previous.xy[0]-a[0],previous.xy[1]-a[1])) return null;
  }
  points.push(bus.xy);
  let length=0;
  const frames=[];
  for(const [i,[x,y]] of points.entries()) {
    if(i) {
      const distance=Math.hypot(x-points[i-1][0],y-points[i-1][1]);
      if(!distance) continue;
      length+=distance;
    }
    frames.push({x:(x-bus.xy[0])*scale,y:(y-bus.xy[1])*scale,offset:length});
  }
  if(length*scale<.1 || length>(correction?80:32)) return null;
  for(const frame of frames) frame.offset/=length;
  return frames;
}

function stationLinks(routes,name) {
  const links=[],stops=new Set();
  for(const route of routes) {
    const paths=new Set();
    const patterns=new Set(route.runs.filter(r=>!r.cancelled && r.shift<=0).map(r=>r.pattern));
    for(const pattern of patterns) {
      if(!pattern.ids.some(id=>route.stops[id].name===name)) continue;
      for(const id of pattern.ids) stops.add(route.stops[id].name);
      for(const id of pattern.links) paths.add(id);
    }
    for(const id of paths) {
      const {path,source}=route.segments[id];
      links.push({path,color:route.color,approx:source!==route.number});
    }
  }
  // Les lignes 5 et 8 partagent notamment les mêmes points au Pommier.
  // Écarter leurs couleurs en pixels sans modifier les coordonnées métier.
  const shared=new Map();
  for(const {path,color} of links) for(const point of path) {
    const key=point.join();
    if(!shared.has(key)) shared.set(key,new Set());
    shared.get(key).add(color);
  }
  for(const link of links) {
    link.offsets=link.path.map((p,i,path)=>{
      const colors=shared.get(p.join());
      if(colors.size<2) return null;
      const a=path[Math.max(0,i-2)],b=path[Math.min(path.length-1,i+2)];
      const dx=b[0]-a[0],dy=b[1]-a[1],distance=Math.hypot(dx,dy);
      if(!distance) return null;
      const rank=[...colors].indexOf(link.color)-(colors.size-1)/2;
      const shift=rank*Math.min(3.5,12/colors.size)/distance;
      return [-dy*shift,dx*shift];
    });
  }
  return {links,stops};
}

function extent(links) {
  const bounds=[Infinity,-Infinity,Infinity,-Infinity];
  for(const {path} of links) for(const [x,y] of path) {
    bounds[0]=Math.min(bounds[0],x);
    bounds[1]=Math.max(bounds[1],x);
    bounds[2]=Math.min(bounds[2],y);
    bounds[3]=Math.max(bounds[3],y);
  }
  return bounds;
}

// Cellules en pixels. La recherche couvre les huit cellules voisines.
function spatialGrid(size) {
  const cells=new Map();
  const key=(i,j)=>i+','+j;
  return {
    add(x,y,value) {
      const k=key(Math.floor(x/size),Math.floor(y/size));
      if(!cells.has(k)) cells.set(k,[]);
      cells.get(k).push(value);
    },
    find(x,y,test) {
      const u=Math.floor(x/size),v=Math.floor(y/size);
      for(let i=u-1;i<=u+1;i++) for(let j=v-1;j<=v+1;j++) {
        const match=cells.get(key(i,j))?.find(test);
        if(match) return match;
      }
    }
  };
}

// Plan local en mètres MN95. Les pictogrammes HTML gardent leur taille au zoom.
function createMap(root, selectStop, short, selectQuay, paintVehicle) {
  const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
  const tiles=[...geneva.region,...geneva.tiles];
  const pathsOf=paths=>Object.fromEntries(Object.entries(paths).map(([key,d])=>[key,new Path2D(d)]));
  let fetching=0;
  function pathsFor(tile) {
    if(tile.drawing) return tile.drawing;
    if(tile.paths) return tile.drawing=pathsOf(tile.paths);
    if(!tile.url || tile.pending || fetching>=6 || tile.retry>Date.now()) return;
    tile.pending=true;
    fetching++;
    fetch(tile.url,{signal:AbortSignal.timeout(10000),credentials:'omit',referrerPolicy:'no-referrer'})
      .then(r=>{if(!r.ok) throw Error();return r.json()})
      .then(data=>{tile.drawing=pathsOf(data)})
      .catch(()=>{tile.retry=Date.now()+30000;setTimeout(requestDraw,30000)})
      .finally(()=>{fetching--;tile.pending=false;requestDraw()});
  }
  const first=geneva.region[0],last=geneva.region.at(-1),size=last.size;
  const start=geneva.tiles[0],end=geneva.tiles.at(-1);
  const districts = [
    ['LE GRAND-SACONNEX',-1260,-550],['AVANCHETS',-3250,390],
    ['CHÂTELAINE',-2850,1450],['LES DÉLICES',-770,2010],
    ['PÂQUIS',460,1060],['JONCTION',-1380,2680],['PLAINPALAIS',-160,3140],
    ['EAUX-VIVES',1650,2300],['PETIT-SACONNEX',-1230,330],
    ['LANCY',-2640,4450],['CAROUGE',480,4290],['ONEX',-3970,3870],
    ['VERNIER',-4530,1550],['CHAMPEL',1480,3660],['LES ACACIAS',-750,3730],
    ['Lac Léman',1440,1340],['Rhône',-1970,2180]
  ];
  let width,height,cx,cy,scale,base,links=[],selected='',stations=[],vehicles=[],position=null;
  let allLines=true,trackingVehicle=false,nearby=false;
  let zoomLimit=3,dirty=false,autoCenter=true;
  let servingStops=null,highlighted=null,traffic=null,quays=[],quayCode=null;
  const $=id=>document.getElementById(id);
  const mobile=()=>innerWidth<=760;
  function minScale() {
    if(!links.length || !mobile()) return base;
    const v=viewport();
    return Math.max(width/(last.x+size-first.x),v.h/(last.y+size-first.y));
  }
  const me=$('me');
  function viewport() {
    const card=document.querySelector('header').getBoundingClientRect();
    const panel=document.querySelector('.panel:not([hidden])');
    const bottom=mobile() && panel?panel.getBoundingClientRect().height:0;
    const left=mobile()?0:card.right+10, top=mobile()?card.bottom:0;
    return {x:(width+left)/2,y:(height+top-bottom)/2,w:width-left,h:height-top-bottom};
  }
  function center(xy) {
    const v=viewport();
    cx=xy[0]-(v.x-width/2)/scale;
    cy=xy[1]-(v.y-height/2)/scale;
  }
  function requestDraw() {
    if (dirty) return;
    dirty=true;
    requestAnimationFrame(()=>{dirty=false;draw()});
  }
  const screen = ([x,y])=>[(x-cx)*scale+width/2,(y-cy)*scale+height/2];
  const clamp = (n,a,b)=>Math.max(a,Math.min(b,n));
  function place(element,xy) {
    const [x,y] = screen(xy);
    element.style.left = x+'px';
    element.style.top = y+'px';
  }
  const palette = {};
  function theme() {
    for (const key of ['wood','park','block','mapwater','road','rail','route','mapland','maptext','district']) {
      canvas.style.color='var(--'+key+')';
      palette[key]=getComputedStyle(canvas).color;
    }
  }
  // Le plan du trajet reste manipulable au toucher et laisse les étapes visibles.
  let preview=null,previousView=null,follow=false;
  function fitPreview() {
    if(!preview) return;
    follow=false;
    const pts=[...preview.pins.map(p=>p.xy),...preview.links.flatMap(l=>l.path)];
    if(!pts.length) return;
    const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);
    const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
    const v=viewport();
    scale=clamp(Math.min((v.w-110)/(w||1),(v.h-102)/(h||1)),base,2);
    center([x+w/2,y+h/2]);
    draw();
  }
  function showPreview(view,fitView=true) {
    if(!preview && view) {
      previousView={cx,cy,scale};
      autoCenter=false;
    }
    preview=view;
    root.closest('main').classList.toggle('routing',!!view);
    $('pins').replaceChildren();
    if(!view) {
      if(previousView) ({cx,cy,scale}=previousView);
      previousView=null;follow=false;
      requestDraw();return;
    }
    for(const pin of view.pins) {
      const node=document.createElement('span');
      node.className='trip-pin '+(pin.kind||'');
      node.textContent=pin.text;
      node.title=pin.name;
      $('pins').append(node);
      pin.node=node;
    }
    if(fitView) fitPreview();
    else requestDraw();
  }
  function drawPreview() {
    for(const outline of [true,false]) for(const link of preview.links) {
      ctx.beginPath();
      for(const p of link.path) ctx.lineTo(...p);
      ctx.strokeStyle=outline?palette.mapland:link.color;
      ctx.lineWidth=(outline?9:link.walk?4:5.5)/scale;
      ctx.setLineDash(link.approx?[5/scale,7/scale]:[]);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for(const p of preview.stops) {
      ctx.beginPath();ctx.arc(...p,3.7/scale,0,Math.PI*2);
      ctx.fillStyle='#fff';ctx.fill();
      ctx.lineWidth=1.8/scale;ctx.strokeStyle=palette.maptext;ctx.stroke();
    }
  }
  function draw() {
    const dx = width/(2*scale), dy = height/(2*scale);
    cx=clamp(cx,first.x+dx,last.x+size-dx);
    const panel=links.length && mobile()?$('details').getBoundingClientRect().height:0;
    const cover=panel?document.querySelector('header').getBoundingClientRect().bottom:0;
    cy=clamp(cy,first.y+dy-cover/scale,last.y+size-dy+panel/scale);
    // Résoudre light-dark() via une propriété CSS typée avant le dessin dans le canvas.
    const color = key=>palette[key];
    ctx.setTransform(canvas.width/width,0,0,canvas.height/height,0,0);
    ctx.clearRect(0,0,width,height);
    ctx.save();
    ctx.translate(width/2,height/2);
    ctx.scale(scale,scale);
    ctx.translate(-cx,-cy);
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const tile of tiles) {
      const {x,y,size}=tile;
      if (x>cx+dx || y>cy+dy || x+size<cx-dx || y+size<cy-dy) continue;
      ctx.save();
      if(scale<.07 && size===start.size) {ctx.restore();continue}
      if (scale>=.07 && size>start.size) {
        if(cx-dx>=start.x && cy-dy>=start.y && cx+dx<=end.x+start.size && cy+dy<=end.y+start.size) {
          ctx.restore();
          continue;
        }
        // Réserver le centre au plan urbain détaillé.
        ctx.beginPath();
        ctx.rect(first.x,first.y,last.x+size-first.x,last.y+size-first.y);
        ctx.rect(start.x,start.y,end.x+start.size-start.x,end.y+start.size-start.y);
        ctx.clip('evenodd');
      }
      const paths=pathsFor(tile);
      if(!paths) {ctx.restore();continue}
      ctx.translate(x,y);
      ctx.beginPath();
      ctx.rect(-0.5,-0.5,size+1,size+1);
      ctx.clip();
      for (const [key,fill] of [['wood','wood'],['park','park'],['airport','block'],['block','block'],['water','mapwater'],['bridge','road']]) {
        if (!paths[key]) continue;
        ctx.fillStyle=color(fill);
        ctx.fill(paths[key]);
      }
      for (const [key,stroke,w] of [['rail','rail',1.4],['street','road',2.2],['road','road',4.6]]) {
        if (!paths[key]) continue;
        ctx.strokeStyle=color(stroke);
        ctx.lineWidth=w*Math.min(6,Math.max(.7,scale/.2))/scale;
        ctx.stroke(paths[key]);
      }
      ctx.restore();
    }
    // Route ralentie ou dense. Décaler vers la droite dans le sens de
    // circulation pour garder le tracé du bus et le sens opposé lisibles.
    if(!preview && traffic) {
      for(const level of [2,3]) {
        ctx.strokeStyle=level===2?'#f36a65':'#ae1639';
        ctx.lineWidth=(scale>.18?5:3.5)/scale;
        for(const road of traffic.roads) {
          if(road.level!==level) continue;
          ctx.beginPath();
          const pts=road.points;
          for(let i=0;i<pts.length;i++) {
            const [x,y]=pts[i],a=pts[Math.max(i-1,0)],b=pts[Math.min(i+1,pts.length-1)];
            const dx=b[0]-a[0],dy=b[1]-a[1],offset=ctx.lineWidth*.62/(Math.hypot(dx,dy)||1);
            ctx.lineTo(x-dy*offset,y+dx*offset);
          }
          ctx.stroke();
        }
      }
    }
    if(!preview && highlighted) {
      const {run,next,route,pathIndex,xy}=highlighted;
      ctx.globalAlpha=.18;
      ctx.lineWidth=3/scale;
      ctx.strokeStyle=route.color;
      for(let i=0;i<next;i++) {
        const {path}=route.segments[run.pattern.links[i]];
        ctx.beginPath();
        const end=i===next-1?pathIndex:path.length;
        for(let j=0;j<end;j++) ctx.lineTo(...path[j]);
        if(i===next-1) ctx.lineTo(...xy);
        ctx.stroke();
      }
    }
    if(preview) drawPreview();
    else for (const {path,approx,color,offsets,beyond} of links) {
      ctx.beginPath();
      for(let i=0;i<path.length;i++) {
        const offset=offsets?.[i];
        if(offset) ctx.lineTo(path[i][0]+offset[0]/scale,path[i][1]+offset[1]/scale);
        else ctx.lineTo(...path[i]);
      }
      ctx.setLineDash(approx?[5/scale,6/scale]:[]);
      ctx.lineWidth=(highlighted?4.5:scale>.16?4:3)/scale;
      ctx.strokeStyle=color;
      ctx.globalAlpha=highlighted ? (beyond ? .3 : .94) : .7;
      ctx.stroke();
    }
    if(!preview && highlighted && links.length) {
      const end=highlighted.target==null?links.length-1:highlighted.target-highlighted.next;
      const [x,y]=links[end].path.at(-1);
      ctx.globalAlpha=1;
      ctx.beginPath();
      ctx.arc(x,y,6/scale,0,Math.PI*2);
      ctx.fillStyle=highlighted.route.color;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x,y,2.5/scale,0,Math.PI*2);
      ctx.fillStyle=palette.mapland;
      ctx.fill();
    }
    ctx.restore();
    if(preview) {
      for(const pin of preview.pins) {
        place(pin.node,pin.xy);
        pin.node.classList.toggle('flip',screen(pin.xy)[0]>width-90);
      }
    } else {
      placeVehicles();
      drawLabels(color);
      placeQuays();
    }
    if(position) place(me,position);
    $('plus').disabled=scale>=zoomLimit;
    $('minus').disabled=scale<=minScale();
  }
  function placeQuays() {
    const used=[];
    for(const q of quays) {
      const [x,y]=screen(q.xy);
      const active=q.code===quayCode;
      q.button.hidden=x<0 || x>width || y<0 || y>height || (scale<.22 && !active);
      if(q.button.hidden) continue;
      let px=x,py=y;
      for(let k=0;k<40 && used.some(([u,v])=>Math.hypot(px-u,py-v)<32);k++) {
        const a=k*2.4,r=32+Math.floor(k/8)*16;
        px=x+r*Math.cos(a);
        py=y+r*Math.sin(a);
      }
      used.push([px,py]);
      q.button.style.left=px+'px';
      q.button.style.top=py+'px';
      q.button.setAttribute('aria-pressed',String(active));
      if(px!==x || py!==y) {
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(px,py);
        ctx.strokeStyle=palette.maptext;ctx.lineWidth=1.5;ctx.stroke();
        ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fillStyle=palette.maptext;ctx.fill();
      }
    }
  }
  let eco=false;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let cameraMotion=null;
  function glide(node,frames,sign=1) {
    return node.animate(frames.map(({x,y,offset})=>({
      translate:(x*sign)+'px '+(y*sign)+'px',offset
    })),{duration:980,easing:'linear'});
  }
  function stopTracking() {
    if(!trackingVehicle) return;
    trackingVehicle=false;
    cameraMotion?.cancel();
    highlighted?.button.motion?.cancel();
  }
  const hubs=geneva.stations.filter(s=>['Genève, gare Cornavin','Genève, Bel-Air','Genève, Rive','Genève, Nations'].includes(s.name));
  const overview=()=>allLines && !selected && !highlighted && scale<.14;
  const lineOrder=new Intl.Collator('fr',{numeric:true});
  function placeVehicles(animate=false) {
    // Réserver d'abord la position du véhicule choisi. Garder chaque repère
    // sur la ligne et ne décaler le pictogramme que s'il y a superposition.
    const placed=spatialGrid(44),clusters=spatialGrid(36);
    const badge=overview();
    // Laisser les principaux pôles de correspondance repérables au centre.
    const reserved=badge?hubs.map(stop=>{
      const [x,y]=screen(stop.xy);
      return [x,y,short(stop.name).length*8+24];
    }):[];
    const compact=!badge && scale<.25;
    const w=badge?28:compact?31:35,h=badge?28:compact?37:42;
    const offsets=[[0,0],[w,0],[-w,0],[0,h],[0,-h],[w,h],[-w,h],[w,-h],[-w,-h]];
    if(!badge) offsets.push([2*w,0],[-2*w,0],[0,2*h],[0,-2*h],[2*w,h],[-2*w,h],[2*w,-h],[-2*w,-h]);
    const groups=[];
    const colors=selected?new Set(links.map(link=>link.color)):null;
    // Un ordre stable évite les échanges de place au prochain cycle réseau.
    const ordered=vehicles.slice().sort((a,b)=>a.run.key<b.run.key?-1:a.run.key>b.run.key?1:0);
    if(highlighted) ordered.unshift(...ordered.splice(ordered.indexOf(highlighted),1));
    for(const v of ordered) {
      const [u,t]=screen(v.xy);
      const offscreen=u<0 || t<0 || u>width || t>height;
      if(offscreen && v!==highlighted) {
        if(v.button && !v.button.hidden) {
          v.button.hidden=true;
          v.button.motion?.cancel();
          v.button.lastPosition=null;
        }
        continue;
      }
      if(!v.painted) {paintVehicle(v);v.painted=true}
      const {button}=v;
      const muted=highlighted?v!==highlighted:colors?.size>0 && !colors.has(v.route.color);
      button.classList.toggle('muted',muted);
      button.hidden=offscreen;
      if(button.hidden) {button.lastPosition=null;continue}
      // À petite échelle, les voisins immédiats se partagent une pastille.
      if(badge) {
        const group=clusters.find(u,t,g=>Math.hypot(u-g.x,t-g.y)<19);
        if(group) {
          group.members.push(v);
          button.hidden=true;
          continue;
        }
      }
      // Si deux véhicules se croisent, décaler le second du côté droit
      // du sens de marche. L’ancrage reste sur le tracé.
      const dxSide=Math.round(-Math.sin(v.bearing)*w),dySide=Math.round(Math.cos(v.bearing)*h);
      const candidates=badge?offsets:[offsets[0],[dxSide,dySide],[-dxSide,-dySide],...offsets.slice(1)];
      // Libérer le voisinage du véhicule suivi, même pour les repères atténués.
      const free=(!muted || highlighted) && v!==highlighted && candidates.find(([dx,dy])=>{
        const x=u+dx,y=t+dy;
        return x>=16 && x<=width-16 && y>=14 && y<=height-26 &&
          !reserved.some(([px,py,right])=>x>px-22 && x<px+right && Math.abs(y-py)<25) &&
          !placed.find(x,y,([px,py])=>Math.abs(x-px)<w-.01 && Math.abs(y-py)<h-.01);
      });
      if(badge && !free) {
        const near=clusters.find(u,t,g=>Math.hypot(u-g.x,t-g.y)<36);
        if(near) {
          near.members.push(v);
          button.hidden=true;
          continue;
        }
      }
      const [dx,dy]=free||[0,0];
      if(badge) {
        const group={x:u,y:t,members:[v]};
        groups.push(group);
        clusters.add(u,t,group);
      }
      if(button.groupPoint) {
        button.groupPoint=null;
        delete button.dataset.group;
        button.title=v.description;
        button.setAttribute('aria-label',v.description);
        button.setAttribute('aria-pressed',String(v===highlighted));
      }
      v.labelXY=[u+dx,t+dy];
      button.classList.toggle('overview',badge);
      if(!muted || highlighted) placed.add(u+dx,t+dy,[u+dx,t+dy]);
      button.classList.toggle('compact',compact && v!==highlighted);
      button.classList.toggle('offset',!!(dx||dy));
      button.style.setProperty('--anchor-x',-dx+'px');
      button.style.setProperty('--anchor-y',-dy+'px');
      button.style.setProperty('--leader',Math.hypot(dx,dy)+'px');
      button.style.setProperty('--angle',Math.atan2(-dy,-dx)+'rad');
      const canMove=!muted && !dx && !dy && !badge && !trackingVehicle;
      const last=button.lastPosition;
      if(last && (!canMove || last.cx!==cx || last.cy!==cy || last.scale!==scale ||
        last.bus.xy[0]!==v.xy[0] || last.bus.xy[1]!==v.xy[1])) {
        button.motion?.cancel();
        if(animate && canMove && !eco && !reduced.matches && last.cx===cx && last.cy===cy && last.scale===scale) {
          const frames=vehicleFrames(last.bus,v,scale);
          if(frames) button.motion=glide(button,frames);
        }
      }
      button.lastPosition=canMove?{bus:v,cx,cy,scale}:null;
      button.style.left=u+dx+'px';
      button.style.top=t+dy+'px';
    }
    for(const {members} of groups) {
      if(members.length<2) continue;
      const {button,xy}=members[0];
      const lines=[...new Set(members.map(v=>v.route.number))].sort(lineOrder.compare);
      button.groupPoint=xy;
      button.dataset.group=members.length;
      button.style.setProperty("--group-count",JSON.stringify(String(members.length)));
      button.title='Zoomer sur '+members.length+' véhicules · '+(lines.length===1?'ligne ':'lignes ')+lines.join(', ');
      button.setAttribute('aria-label',button.title);
      button.removeAttribute('aria-pressed');
    }
  }
  function drawLabels(color) {
    const header=document.querySelector('header').getBoundingClientRect();
    const caption=$('caption').getBoundingClientRect();
    const occupied = [[header.left,header.top,header.right,header.bottom],[caption.left,caption.top,caption.right,caption.bottom]];
    for(const v of vehicles) {
      if(highlighted && highlighted!==v) continue;
      if(!v.button || v.button.hidden || !v.labelXY) continue;
      const [x,y]=v.labelXY;
      occupied.push([x-14,y-15,x+14,y+(overview()?15:26)]);
    }
    const terminal=highlighted && highlighted.route.stops[highlighted.run.pattern.ids.at(-1)].name;
    const upcoming=highlighted && highlighted.route.stops[highlighted.run.pattern.ids[highlighted.next]].name;
    const target=highlighted?.target!=null && highlighted.route.stops[highlighted.run.pattern.ids[highlighted.target]].name;
    const priority = [selected,upcoming,target,terminal,'Genève, gare Cornavin','Genève, Bel-Air','Genève, Jardin Botanique',
      'Genève-Aéroport, Terminal','Carouge GE, Rondeau','Genève, Rive','Genève-Eaux-Vives, gare',
      'Thônex, Hôpital Trois-Chêne','Thônex, Vallard','Vernier, Bouchet','Genève, Nations','Grand-Lancy, Palettes',
      'Genève, Hôpital','Genève, Servette','Genève, Plainpalais','Genève, Jonction','Genève, Charmilles'];
    const visible = [];
    const sparse=overview() && vehicles.length>0;
    const remaining=highlighted ? new Set(highlighted.run.pattern.ids.slice(highlighted.next)
      .map(id=>highlighted.route.stops[id].name)) : servingStops;
    for (const s of stations) {
      const [x,y]=screen(s.xy);
      const show=sparse ? priority.includes(s.name) :
        selected===s.name || (remaining?remaining.has(s.name):s.main) || scale>.25;
      const outside=nearby && position && !highlighted && !selected &&
        Math.hypot(s.xy[0]-position[0],s.xy[1]-position[1])>1000;
      const hidden = outside || (selected===s.name && quays.length>0 && scale>=.22) || !show || x<0 || y<0 || x>width || y>height;
      const nextStop=upcoming===s.name,goal=target===s.name;
      s.button.classList.toggle('upcoming',nextStop);
      s.button.classList.toggle('ride-goal',goal);
      if(nextStop || goal) s.button.style.setProperty('--ride-color',highlighted.route.color);
      const pressed=String(selected===s.name);
      if(s.button.getAttribute('aria-pressed')!==pressed) s.button.setAttribute('aria-pressed',pressed);
      if(s.button.hidden!==hidden) s.button.hidden=hidden;
      if(hidden) continue;
      place(s.button,s.xy);
      occupied.push([x-7,y-7,x+7,y+7]);
      visible.push({...s,x,y});
    }
    function label(text,x,y,kind) {
      const water = kind==='water', stop = kind==='stop';
      ctx.font = (stop?'600 12px':water?'italic 15px':'500 11px')+' system-ui';
      const w = ctx.measureText(text).width;
      const candidates = stop ? [[12,0],[-12-w,0],[-w/2,-20],[-w/2,20]] : [[-w/2,0]];
      for (const [offset,dy] of candidates) {
        const left=x+offset, top=y+dy;
        if (left<5 || left+w>width-5 || top<11 || top>height-11) continue;
        if (occupied.some(([l,t,r,b])=>left+w+3>l && left-3<r && top+9>t && top-9<b)) continue;
        occupied.push([left-3,top-9,left+w+3,top+9]);
        ctx.textBaseline='middle';
        ctx.strokeStyle=color(water?'mapwater':'mapland');
        ctx.lineWidth=3.5;
        ctx.lineJoin='round';
        ctx.strokeText(text,left,top);
        ctx.fillStyle=color(stop?'maptext':'district');
        ctx.fillText(text,left,top);
        break;
      }
    }
    const rank = s => priority.includes(s.name)?priority.indexOf(s.name):s.main?30:40;
    const labelled=new Set();
    for (const s of visible.sort((a,b)=>rank(a)-rank(b))) {
      if (labelled.has(s.name)) continue;
      if (rank(s)<30 || scale>.13) {
        label(short(s.name),s.x,s.y,'stop');
        labelled.add(s.name);
      }
    }
    for (const [text,x,y] of districts) label(text,...screen([x,y]),text.includes('é') || text==='Rhône'?'water':'district');
  }
  const stationLayer=$('stations');
  stations=geneva.stations.map(stop=>{
    const button=document.createElement('button');
    button.title=stop.name;
    button.className='station';
    button.setAttribute('aria-label','Arrêt '+stop.name);
    button.onclick=()=>selectStop(stop);
    stationLayer.append(button);
    return {...stop,button};
  });

  let bounds;
  function setRoutes(routes,refit=true) {
    const colors=new Map(),network=[];
    allLines=routes.length!==1;
    if(refit) links=[];
    for (const route of routes) {
      const paths=new Set();
      for (const pattern of route.patterns) {
        // Inclure les deux branches régulières de la ligne 1.
        const regular=route.schedule.main.includes(pattern) ||
          (route.number==='1' && pattern.ids.length>=31);
        if (!regular) continue;
        for (const id of pattern.ids) colors.set(route.stops[id].name,route.color);
        for (const id of pattern.links) paths.add(id);
      }
      for (const id of paths) {
        network.push(route.segments[id]);
      }
    }
    for (const s of stations) {
      s.main=colors.has(s.name);
      s.button.style.setProperty('--color',colors.get(s.name)||'var(--muted)');
      s.button.classList.toggle('extra',!s.main);
    }
    bounds=network.length?extent(network):[-5200,5200,-2200,6300];
    if(refit) fit(allLines);
    else requestDraw();
  }
  function fit(overview=false) {
    if (!bounds) return;
    const [left,right,top,bottom]=links.length?extent(links):bounds;
    const v=viewport();
    const initial=overview && mobile();
    if(links.length) autoCenter=false;
    scale=clamp(Math.min((v.w-70)/Math.max(1,right-left),Math.max(55,v.h-74)/Math.max(1,bottom-top)),
      Math.max(minScale(),initial ? .115 : 0),highlighted ? 1.2 : zoomLimit);
    center(initial?[0,2050]:[(left+right)/2,(top+bottom)/2]);
    draw();
  }
  function resize() {
    width=root.clientWidth;
    height=root.clientHeight;
    const ratio=Math.min(2,devicePixelRatio);
    canvas.width=Math.round(width*ratio);
    canvas.height=Math.round(height*ratio);
    base=Math.max(.025,width/(last.x+size-first.x),height/(last.y+size-first.y));
    if(scale) {
      scale=Math.max(minScale(),scale);
      if(preview) fitPreview();
      else {
        if(trackingVehicle && highlighted) center(highlighted.xy);
        draw();
      }
    }
  }
  function manualView() {
    root.dispatchEvent(new Event('manualview'));
  }
  function zoom(factor,x,y,dx=0,dy=0) {
    manualView();
    autoCenter=false;
    follow=false;
    const next=clamp(scale*factor,minScale(),zoomLimit);
    cx+=(x-width/2)/scale-(x+dx-width/2)/next;
    cy+=(y-height/2)/scale-(y+dy-height/2)/next;
    scale=next;
    requestDraw();
  }
  function step(factor) {
    const v=viewport();
    zoom(factor,v.x,v.y);
  }
  $('plus').onclick=()=>step(1.5);
  $('minus').onclick=()=>step(1/1.5);
  $('fit').onclick=()=>{manualView();autoCenter=false;preview?fitPreview():fit()};
  root.addEventListener('wheel',e=>{
    e.preventDefault();
    zoom(Math.exp(-clamp(e.deltaY,-150,150)*.003),e.clientX,e.clientY);
  },{passive:false});
  root.addEventListener('keydown',e=>{
    if (e.key==='+' || e.key==='-') step(e.key==='+'?1.5:1/1.5);
    const arrow={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if (!arrow) return;
    e.preventDefault();
    zoom(1,0,0,-arrow[0]*70,-arrow[1]*70);
  });
  const points=new Map();
  let moved=false;
  function gesture() {
    const [a,b]=points.values();
    return b ? [(a.x+b.x)/2,(a.y+b.y)/2,Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))] : [a.x,a.y,1];
  }
  root.onpointerdown=e=>{
    if(e.button!==0) return;
    if(!points.size) moved=false;
    else moved=true;
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    // Capturer sur la cible préserve les clics simples sur les arrêts et les bus.
    (e.target.closest('button')||root).setPointerCapture(e.pointerId);
  };
  root.onpointermove=e=>{
    if(!points.has(e.pointerId)) return;
    const [x,y,d]=gesture();
    const p=points.get(e.pointerId);
    if(!moved && Math.hypot(e.clientX-p.x,e.clientY-p.y)<5) return;
    moved=true;
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    const [nx,ny,nd]=gesture();
    zoom(nd/d,x,y,nx-x,ny-y);
  };
  root.onpointerup=root.onpointercancel=root.onlostpointercapture=e=>points.delete(e.pointerId);
  root.addEventListener('click',e=>{
    if(moved && e.detail) {e.preventDefault();e.stopPropagation()}
  },true);
  function focus(xy,minimum=.30) {
    autoCenter=false;
    scale=Math.max(scale,minimum);
    center(xy);
    draw();
  }
  theme();
  resize();
  new ResizeObserver(resize).observe(root);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{theme();draw()});
  return {setRoutes,fit,focus,showPreview,stopTracking,
    power(value) {
      eco=value;
      if(eco) {
        cameraMotion?.cancel();
        for(const v of vehicles) v.button?.motion?.cancel();
      }
    },
    restore(view) {
      if(!Array.isArray(view) || view.length!==3 || !view.every(Number.isFinite) || !contains(view)) return false;
      scale=clamp(view[2],minScale(),zoomLimit);
      center(view);
      autoCenter=false;
      requestDraw();
      return true;
    },
    view() {
      return [...this.zone().slice(0,2),scale];
    },
    zone() {
      if(!scale || !Number.isFinite(cx)) return [0,2050,4000,4000];
      const v=viewport();
      return [cx+(v.x-width/2)/scale,cy+(v.y-height/2)/scale,v.w/(2*scale),v.h/(2*scale)];
    },
    track(bus) {
      trackingVehicle=true;
      bus.button.motion?.cancel();
      focus(bus.xy,.65);
    },
    reframe() {
      if(preview) {
        if(follow && position) focus(position);
        else fitPreview();
      } else if(highlighted) {
        if(trackingVehicle) focus(highlighted.xy);
        else fit();
      } else if(selected) {
        const point=quays.find(q=>q.code===quayCode)?.xy || stations.find(s=>s.name===selected)?.xy;
        if(point) {center(point);draw()}
      }
    },
    refreshTheme() {theme();if(scale) requestDraw()},
    follow(point) {follow=true;focus(point,.95)},
    setTraffic(data) {
      if(traffic===data) return;
      traffic=data;
      requestDraw();
    },
    updateStopLinks(stop,routes) {
      const selection=stop && stationLinks(routes,stop.name);
      links=selection?.links||[];
      servingStops=selection?.stops;
      requestDraw();
    },
    highlight(stop,routes=[]) {
      stopTracking();
      highlighted=null;
      this.updateStopLinks(stop,routes);
      if(!links.length) scale=Math.max(scale,base);
      selected=stop?.name||'';
      quayCode=null;
      quays=(stop?.quays||[]).map(q=>{
        const button=document.createElement('button');
        button.className='quay';
        button.textContent=q.code;
        button.setAttribute('aria-label',stop.name+' · Quai '+q.code);
        button.onclick=()=>selectQuay(q.code);
        return {...q,button};
      });
      $('quays').replaceChildren(...quays.map(q=>q.button));
      if(stop && contains(stop.xy) && quays.length) {
        const xs=quays.map(q=>q.xy[0]),ys=quays.map(q=>q.xy[1]);
        const w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys);
        const v=viewport();
        scale=clamp(Math.min((v.w-110)/(w||1),(v.h-68)/(h||1),1.6),.25,zoomLimit);
        focus([Math.min(...xs)+w/2,Math.min(...ys)+h/2],.25);
      }
      else if(stop && contains(stop.xy)) focus(stop.xy);
      else requestDraw();
    },
    showQuay(code) {
      quayCode=code;
      quays.sort((a,b)=>Number(b.code===code)-Number(a.code===code));
      if(code) focus(quays[0].xy,2.2);
      else requestDraw();
    },
    update(list,key,tracking=false,near=false) {
      if(nearby!==near) requestDraw();
      nearby=near;
      const changedCount=vehicles.length!==list.length;
      if(!tracking) stopTracking();
      const previous=highlighted;
      trackingVehicle=tracking;
      vehicles=list;
      if(preview) return;
      const bus=key?list.find(b=>b.run.key===key):null;
      const changed=bus?.target!==highlighted?.target || bus?.run.key!==highlighted?.run.key || bus?.next!==highlighted?.next ||
        bus?.xy[0]!==highlighted?.xy[0] || bus?.xy[1]!==highlighted?.xy[1];
      highlighted=bus;
      if(bus && !bus.painted) {paintVehicle(bus);bus.painted=true}
      if(changedCount) requestDraw();
      if(changed) {
        links=bus?remainingLinks(bus):[];
        requestDraw();
      }
      if(tracking && bus) {
        const oldX=cx,oldY=cy;
        center(bus.xy);
        if(cx!==oldX || cy!==oldY) {
          cameraMotion?.cancel();
          bus.button.motion?.cancel();
          const frames=!eco && !reduced.matches && vehicleFrames(previous,bus,scale);
          // Déplacer le fond et compenser sur le véhicule pour le garder
          // centré sans redessiner toutes les tuiles à chaque image.
          if(frames && Math.abs((oldX-cx)*scale-frames[0].x)<.1 &&
            Math.abs((oldY-cy)*scale-frames[0].y)<.1 && Math.hypot(frames[0].x,frames[0].y)<24) {
            cameraMotion=glide(root,frames,-1);
            bus.button.motion=glide(bus.button,frames);
          }
          requestDraw();
        } else placeVehicles();
      } else placeVehicles(true);
    },
    locate(xy,explicit) {
      if (!contains(xy)) return false;
      position=xy;
      me.hidden=false;
      if(explicit || autoCenter || (follow && preview)) focus(xy,.32);
      else place(me,xy);
      return true;
    },
    contains
  };
  function contains([x,y]) {
    return x>=first.x && x<=last.x+size && y>=first.y && y<=last.y+size;
  }
}
