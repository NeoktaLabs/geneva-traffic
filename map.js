// Plan local en mètres MN95. Les pictogrammes HTML gardent leur taille au zoom.
function createMap(root, selectStop, route, schedule) {
  const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
  const tiles = geneva.tiles.map(tile => ({...tile, paths:Object.fromEntries(
    Object.entries(tile.paths).map(([key,d])=>[key,new Path2D(d)])
  )}));
  const first = tiles[0], last = tiles.at(-1), size = geneva.size;
  const districts = [
    ['LE GRAND-SACONNEX',-1260,-550],['AVANCHETS',-3250,390],
    ['CHÂTELAINE',-2850,1450],['LES DÉLICES',-770,2010],
    ['PÂQUIS',460,1060],['JONCTION',-1380,2680],['PLAINPALAIS',-160,3140],
    ['EAUX-VIVES',1650,2300],['PETIT-SACONNEX',-1230,330],
    ['LANCY',-2640,4450],['CAROUGE',480,4290],['ONEX',-3970,3870],
    ['VERNIER',-4530,1550],['CHAMPEL',1480,3660],['LES ACACIAS',-750,3730],
    ['Lac Léman',1440,1340],['Rhône',-1970,2180]
  ];
  let width,height,cx,cy,scale,base,links=[],selected='',stations=[],vehicles=[];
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
  function draw() {
    const dx = width/(2*scale), dy = height/(2*scale);
    cx = clamp(cx,first.x+dx,last.x+size-dx);
    cy = clamp(cy,first.y+dy,last.y+size-dy);
    // Résoudre light-dark() via une propriété CSS typée avant le dessin dans le canvas.
    const color = key=>palette[key];
    ctx.setTransform(canvas.width/width,0,0,canvas.height/height,0,0);
    ctx.clearRect(0,0,width,height);
    ctx.save();
    ctx.translate(width/2,height/2);
    ctx.scale(scale,scale);
    ctx.translate(-cx,-cy);
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const {x,y,paths} of tiles) {
      if (x>cx+dx || y>cy+dy || x+size<cx-dx || y+size<cy-dy) continue;
      ctx.save();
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
        ctx.lineWidth=w*Math.max(.7,scale/.2)/scale;
        ctx.stroke(paths[key]);
      }
      ctx.restore();
    }
    for (const id of links) {
      const {path,source} = route.segments[id];
      ctx.beginPath();
      for (const p of path) ctx.lineTo(...p);
      ctx.setLineDash(source===route.number?[]:[5/scale,6/scale]);
      ctx.lineWidth=4/scale;
      ctx.strokeStyle=color('route');
      ctx.stroke();
    }
    ctx.restore();
    drawLabels(color);
    placeVehicles();
    const metres = [1000,500,200,100,50,20].find(n=>n*scale<=108);
    const ruler = root.querySelector('#scale');
    ruler.textContent = metres===1000?'1 km':metres+' m';
    ruler.style.width = metres*scale+'px';
    root.querySelector('#plus').disabled = scale>=base*5;
    root.querySelector('#minus').disabled = scale<=base;
  }
  function placeVehicles() {
    // Écarter légèrement les bus qui se croisent pour garder chaque bouton accessible.
    const positions=vehicles.map(v=>screen(v.xy));
    for (let i=0;i<positions.length;i++) {
      for (let j=0;j<i;j++) {
        const a=positions[i], b=positions[j];
        if (Math.abs(a[1]-b[1])>=37 || Math.abs(a[0]-b[0])>=31) continue;
        const move=(31-Math.abs(a[0]-b[0]))/2*(a[0]<b[0]?-1:1);
        a[0]+=move;
        b[0]-=move;
      }
    }
    vehicles.forEach(({button},i)=>{
      const [x,y]=positions[i];
      button.style.left=x+'px';
      button.style.top=y+'px';
      button.hidden=x<0 || y<0 || x>width || y>height;
    });
  }
  function drawLabels(color) {
    const occupied = [[0,0,215,53],[width-55,0,width,135],[0,height-50,125,height]];
    const visible = [];
    for (const s of stations) {
      place(s.button,s.xy);
      const [x,y] = screen(s.xy);
      s.button.hidden = x<0 || y<0 || x>width || y>height ||
        visible.some(other=>other.name===s.name && Math.hypot(other.x-x,other.y-y)<13);
      if (s.button.hidden) continue;
      s.button.setAttribute('aria-pressed',String(selected===s.name));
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
    const priority = route.number==='22' ?
      [selected,'Carouge GE, Rondeau','Genève, Jardin Botanique','Genève, Nations',
        'Grand-Lancy, Palettes','Vernier, Bouchet','Vernier, Châtelaine','Petit-Lancy, Les Esserts',
        'Genève, OMS-BIT','Lancy-Bachet, gare'] : [selected,'Genève-Aéroport, Terminal','Genève, Rive','Genève, gare Cornavin','Genève, Bel-Air','Vernier, Bouchet','Genève, Servette','Genève, Charmilles'];
    const rank = s => priority.includes(s.name)?priority.indexOf(s.name):10;
    const labelled=new Set();
    for (const s of visible.sort((a,b)=>rank(a)-rank(b))) {
      if (labelled.has(s.name)) continue;
      if (rank(s)<10 || scale/base>=1.45 || width>720) {
        label(schedule.short(s.name),s.x,s.y,'stop');
        labelled.add(s.name);
      }
    }
    for (const [text,x,y] of districts) label(text,...screen([x,y]),text.includes('é') || text==='Rhône'?'water':'district');
  }
  function setRoute(patterns) {
    links = [...new Set(patterns.flatMap(p=>p.links))];
    root.querySelector('#stations').replaceChildren();
    stations = [];
    for (const id of new Set(patterns.flatMap(p=>p.coords))) {
      const {name,xy} = route.stops[id];
      const button=document.createElement('button');
      button.className='station';
      button.title=name;
      button.setAttribute('aria-label','Arrêt '+name);
      button.onclick=()=>selectStop(name);
      root.querySelector('#stations').append(button);
      stations.push({button,name,xy});
    }
    document.getElementById('approx').hidden = !links.some(i=>route.segments[i].source!==route.number);
    draw();
  }
  function fit() {
    const bounds=schedule.main.flatMap(p=>p.links.flatMap(id=>route.segments[id].path));
    const xs=bounds.map(p=>p[0]), ys=bounds.map(p=>p[1]);
    const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...ys), bottom=Math.max(...ys);
    cx=(left+right)/2;
    cy=(top+bottom)/2;
    base=Math.max(width/(last.x+size-first.x),height/(last.y+size-first.y),
      Math.min((width-90)/(right-left),(height-116)/(bottom-top)));
    scale=base;
    draw();
  }
  function resize() {
    width=root.clientWidth;
    height=root.clientHeight;
    canvas.width=Math.round(width*devicePixelRatio);
    canvas.height=Math.round(height*devicePixelRatio);
    fit();
  }
  function zoom(factor,x=width/2,y=height/2) {
    const next=clamp(scale*factor,base,base*5);
    cx+=(x-width/2)*(1/scale-1/next);
    cy+=(y-height/2)*(1/scale-1/next);
    scale=next;
    if (scale===base) fit();
    else draw();
  }
  root.querySelector('#plus').onclick=()=>zoom(1.5);
  root.querySelector('#minus').onclick=()=>zoom(1/1.5);
  root.querySelector('#fit').onclick=fit;
  root.addEventListener('wheel',e=>{
    e.preventDefault();
    const r=root.getBoundingClientRect();
    zoom(e.deltaY<0?1.2:1/1.2,e.clientX-r.left,e.clientY-r.top);
  },{passive:false});
  root.addEventListener('keydown',e=>{
    if (e.key==='+' || e.key==='-') zoom(e.key==='+'?1.5:1/1.5);
    const arrow={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if (!arrow) return;
    e.preventDefault();
    cx+=arrow[0]*70/scale;
    cy+=arrow[1]*70/scale;
    draw();
  });
  let drag;
  root.onpointerdown=e=>{
    if (e.target.closest('button') || !e.isPrimary || e.button!==0) return;
    root.setPointerCapture(e.pointerId);
    drag=[e.clientX,e.clientY,cx,cy];
  };
  root.onlostpointercapture=()=>{drag=null};
  root.onpointermove=e=>{
    if (!drag || !e.isPrimary) return;
    cx=drag[2]-(e.clientX-drag[0])/scale;
    cy=drag[3]-(e.clientY-drag[1])/scale;
    draw();
  };
  theme();
  resize();
  new ResizeObserver(resize).observe(root);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{theme();draw()});
  return {setRoute,fit,
    highlight(name,center) {
      selected=name;
      const station=stations.find(s=>s.name===name);
      if (station && center) [cx,cy]=station.xy;
      draw();
    },
    update(list) {
      vehicles=list;
      placeVehicles();
    }
  };
}
