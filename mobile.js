// Le geste reste sur la poignée pour laisser le défilement natif aux listes.
function setupMobile($,map) {
  const small=matchMedia('(max-width:760px)');
  const toggle=$('toggleLines');
  const header=toggle.closest('header');
  const panels=[...document.querySelectorAll('.panel')];
  function expand(open) {
    toggle.setAttribute('aria-expanded',String(open));
    header.classList.toggle('expanded',open);
  }
  toggle.onclick=()=>{
    $('suggestions').hidden=true;
    expand(!header.classList.contains('expanded'));
  };
  document.addEventListener('pointerdown',event=>{
    if(!header.contains(event.target)) expand(false);
  });
  const sizes=['low','mid','high'];
  function snap(panel,index,refit=true) {
    panel.classList.remove('dragging');
    panel.style.removeProperty('--drag-height');
    panel.dataset.size=sizes[index];
    panel.scrollTop=0;
    const handle=panel.querySelector('.handle');
    handle.setAttribute('aria-label',index===2?'Réduire la fiche':'Agrandir la fiche');
    if(refit && !panel.hidden && small.matches) map.reframe();
  }
  for(const panel of panels) {
    const handle=document.createElement('button');
    handle.className='handle';
    handle.type='button';
    handle.setAttribute('aria-controls',panel.id);
    handle.title='Glisser ou toucher pour ajuster la fiche';
    panel.prepend(handle);
    let drag=null,moved=false;
    handle.onpointerdown=e=>{
      if(e.button!==0 || !e.isPrimary) return;
      moved=false;
      drag={id:e.pointerId,y:e.clientY,height:panel.offsetHeight};
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove=e=>{
      if(e.pointerId!==drag?.id) return;
      const dy=drag.y-e.clientY;
      if(!moved && Math.abs(dy)<5) return;
      moved=true;
      panel.classList.add('dragging');
      panel.style.setProperty('--drag-height',Math.max(90,drag.height+dy)+'px');
    };
    handle.onpointerup=e=>{
      if(e.pointerId!==drag?.id) return;
      const dy=drag.y-e.clientY;
      const index=sizes.indexOf(panel.dataset.size);
      drag=null;
      if(moved) {
        const steps=Math.abs(dy)>innerHeight*.4?2:Math.abs(dy)>24?1:0;
        snap(panel,Math.max(0,Math.min(2,index+Math.sign(dy)*steps)));
      }
    };
    handle.onlostpointercapture=()=>{
      drag=null;
      panel.classList.remove('dragging');
      panel.style.removeProperty('--drag-height');
    };
    handle.onclick=e=>{
      if(moved && e.detail) return;
      snap(panel,(sizes.indexOf(panel.dataset.size)+1)%3);
    };
    handle.onkeydown=e=>{
      const direction={ArrowUp:1,ArrowDown:-1}[e.key];
      if(!direction) return;
      e.preventDefault();
      snap(panel,Math.max(0,Math.min(2,sizes.indexOf(panel.dataset.size)+direction)));
    };
  }
  return {
    revealMap(panel) {
      if(small.matches && panel.dataset.size==='high') snap(panel,1);
    },
    reset() {
      expand(false);
      for(const panel of panels) snap(panel,panel.id==='planner'?2:1,false);
    },
    filter(route,label) {
      toggle.querySelector('span').textContent=route?.number || label || 'Lignes';
      toggle.setAttribute('aria-label',route?'Lignes · ligne '+route.number:'Lignes · '+(label||'toutes les lignes'));
      toggle.classList.toggle('filtered',!!route || !!label);
      toggle.style.setProperty('--color',route?.color || '#116e64');
    }
  };
}
