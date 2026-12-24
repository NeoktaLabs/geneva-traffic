(() => {
  const root=document.getElementById('genevaTransitFlat'), get=id=>root.querySelector('#'+id), map=get('gtMap');
  const colors={'10':'#087b7c','12':'#d55536','15':'#7055c4','1':'#3566b5'};
  const vehicles=[
    {line:'10',kind:'bus',p:.43,speed:22,delay:1,next:'Bel-Air',toward:'Rive'},
    {line:'10',kind:'bus',p:.12,speed:24,delay:0,next:'Cornavin',toward:'Rive'},
    {line:'12',kind:'tram',p:.32,speed:19,delay:0,next:'Bel-Air',toward:'Eaux-Vives'},
    {line:'12',kind:'tram',p:.83,speed:21,delay:1,next:'Eaux-Vives',toward:'Eaux-Vives'},
    {line:'15',kind:'tram',p:.20,speed:20,delay:0,next:'Cornavin',toward:'Plainpalais'},
    {line:'15',kind:'tram',p:.73,speed:18,delay:1,next:'Plainpalais',toward:'Uni-Mail'},
    {line:'1',kind:'bus',p:.20,speed:23,delay:0,next:'Plainpalais',toward:'Champel'},
    {line:'1',kind:'bus',p:.75,speed:23,delay:2,next:'Champel',toward:'Champel'}
  ];
  let selected=0,filter='all',traffic=false,paused=false,time=14*3600+32*60,last=performance.now();
  vehicles.forEach((v,i)=>{
    v.path=get('gtRoute'+v.line);v.length=v.path.getTotalLength();
    const b=document.createElement('button');b.className='marker';b.style.setProperty('--vehicle-color',colors[v.line]);b.type='button';
    const icon=document.createElement('span');icon.className='vehicle-glyph '+v.kind;icon.setAttribute('aria-hidden','true');
    ['vehicle-roof','vehicle-body','vehicle-feet'].forEach(cls=>{const part=document.createElement('span');part.className=cls;icon.append(part)});
    const number=document.createElement('span');number.className='vehicle-number';number.textContent=v.line;number.setAttribute('aria-hidden','true');
    b.append(icon,number);b.setAttribute('aria-label',(v.kind==='tram'?'Tram ':'Bus ')+v.line+' direction '+v.toward);
    b.addEventListener('click',()=>{selected=i;draw(true)});map.append(b);v.marker=b;
  });
  function jammed(v){return traffic && v.line==='10' && v.p>.30 && v.p<.65}
  function draw(updatePanel){
    const shown=vehicles.filter(v=>filter==='all'||v.kind===filter);
    if(!shown.includes(vehicles[selected]))selected=vehicles.indexOf(shown[0]);
    vehicles.forEach((v,i)=>{
      const point=v.path.getPointAtLength(v.length*v.p);
      v.marker.style.left=point.x/7+'%';v.marker.style.top=point.y/4.9+'%';
      v.marker.classList.toggle('selected',i===selected);v.marker.hidden=!shown.includes(v);v.marker.setAttribute('aria-pressed',String(i===selected));
      if(i===selected){const circle=get('gtUncertainty');circle.setAttribute('cx',point.x);circle.setAttribute('cy',point.y);circle.setAttribute('r',jammed(v)?61:31)}
    });
    get('gtCount').textContent=shown.length+' véhicules';
    get('gtClock').textContent=[Math.floor(time/3600)%24,Math.floor(time/60)%60,Math.floor(time)%60].map(n=>String(n).padStart(2,'0')).join(':');
    get('gtCongestion').setAttribute('opacity',traffic?'0.85':'0');
    root.querySelectorAll('.route').forEach(p=>p.classList.toggle('dim',filter!=='all'&&p.dataset.kind!==filter));
    if(updatePanel){
      const v=vehicles[selected],j=jammed(v);
      get('gtLine').textContent=v.line;get('gtLine').style.background=colors[v.line];
      get('gtTitle').textContent=(v.kind==='tram'?'Tram ':'Bus ')+v.line;get('gtTrip').textContent='Direction '+v.toward;
      get('gtNext').textContent=v.next;
      get('gtSpeed').textContent=(j?0:v.speed)+' km/h';
      get('gtDelay').textContent='+'+(v.delay+(j?4:0))+' min';get('gtDelay').style.color=j?'#db6532':'var(--ink)';
      get('gtConfidence').textContent=j?'Faible · ±260 m':'Moyenne · ±120 m';
      get('gtFill').style.width=j?'34%':'70%';get('gtFill').style.background=j?'#db6532':'#00977e';
      get('gtExplanation').innerHTML=j?'<b>Arrêt probable</b><br>Dans ce scénario, le bouchon augmente le retard et l’incertitude sur la position.':'<b>Trafic fluide</b><br>La position est simulée sur le tracé de la ligne.';
    }
  }
  root.querySelectorAll('.filter').forEach(b=>b.addEventListener('click',()=>{
    filter=b.dataset.type;root.querySelectorAll('.filter').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));draw(true);
  }));
  get('gtTraffic').onclick=()=>{traffic=!traffic;if(traffic){if(filter==='tram'){filter='all';root.querySelectorAll('.filter').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.type==='all')))}selected=0;if(vehicles[0].p<=.30||vehicles[0].p>=.65){vehicles[0].p=.43}}get('gtTraffic').setAttribute('aria-pressed',String(traffic));get('gtTraffic').textContent=traffic?'Fin du bouchon':'Simuler un bouchon';draw(true)};
  get('gtPause').onclick=()=>{paused=!paused;get('gtPause').setAttribute('aria-pressed',String(paused));get('gtPause').textContent=paused?'▶ Reprendre':'Ⅱ Pause'};
  const tick=()=>{const now=performance.now(),dt=Math.min((now-last)/1000,.5);last=now;if(!paused){time+=dt*5;vehicles.forEach((v,i)=>{if(!jammed(v))v.p=(v.p+dt*.006*(v.speed/22))%1});draw(true)}};
  draw(true);setInterval(tick,150);
})();
