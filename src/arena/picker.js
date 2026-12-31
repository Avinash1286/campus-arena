'use strict';

// Keep each select as the form control and source of truth. One listbox
// renders the current enabled options, including modes added by rooms.js.
(() => {
  const layer=document.createElement('div'),list=document.createElement('div');
  layer.className='pickerLayer';
  list.id='arenaPicker';
  list.setAttribute('role','listbox');
  list.tabIndex=-1;
  layer.append(list);
  layer.hidden=true;
  document.body.append(layer);
  const descriptions={
    solo:'Everyone competes individually',teams:'Team up and defeat your rivals',
    posts:'Capture and hold three locations',shift:'Stay in the moving zone',
    collect:'Pick up rival badges',flags:'Bring the other team’s flag home',
    auto:'Adapts to your device',full:'Detailed lighting and shadows',
    native:'Use your screen’s full resolution',lite:'Simpler graphics for smoother play'
  };
  const icons={
    solo:'M12 2v4m0 12v4M2 12h4m12 0h4M12 4a8 8 0 1 0 .01 0M12 10a2 2 0 1 0 .01 0',
    teams:'M2 20v-2a6 6 0 0 1 12 0v2M8 3a3.5 3.5 0 1 0 .01 0M16 4a3 3 0 0 1 0 6m1 3a6 6 0 0 1 5 6',
    posts:'M12 3l4 7H8Zm-6 9 4 7H2Zm12 0 4 7h-8Z',
    shift:'M12 3a9 9 0 1 0 9 9M8 12h8m-4-4 4 4-4 4M17 3h4v4',
    collect:'M12 2l8 4v8l-8 8-8-8V6Zm-4 7 4 3 4-3',
    flags:'M5 22V4m0 0c5-5 9 4 15 0v10c-6 4-10-5-15 0',
    auto:'M3 6h18M3 12h18M3 18h18M8 4v4m8 2v4m-7 2v4',
    full:'M12 2l9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5m-9 5v10',
    native:'M3 4h18v13H3Zm5 17h8m-4-4v4m-5-9 3-3m4 3 3-3',
    lite:'M2 7h12l-4 5h12L8 21l3-6H3m0-4h3'
  };
  let anchor=null,options=[],index=0,query='',typed=0;
  const isLight=id=>id==='timeOfDay'||id==='matchTimeOfDay';
  function row(option,i) {
    const item=document.createElement('div'),label=document.createElement('span');
    item.id='arenaChoice'+i;
    item.setAttribute('role','option');
    item.setAttribute('aria-label',option.label);
    item.setAttribute('aria-selected',String(option.selected));
    item.dataset.index=i;
    const value=option.value;
    if(isLight(anchor.id)) {
      const sky=document.createElement('span');
      sky.className='skySample '+value;
      item.append(sky);
    } else if (icons[value]) {
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      const path=document.createElementNS(svg.namespaceURI,'path');
      path.setAttribute('d',icons[value]);
      svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('aria-hidden','true');
      svg.append(path);item.append(svg);
    }
    label.textContent=anchor.id==='botCount'?value+(value==='1'?' bot':' bots'):option.label;
    if(descriptions[value]) {
      const hint=document.createElement('span');
      hint.textContent=descriptions[value];
      label.append(hint);
    }
    item.append(label);
    return item;
  }
  function highlight(next,scroll=true) {
    list.children[index]?.classList.remove('current');
    index=(next+options.length)%options.length;
    const item=list.children[index];
    item.classList.add('current');
    list.setAttribute('aria-activedescendant',item.id);
    if(scroll) item.scrollIntoView({block:'nearest'});
  }
  function close(restore=false) {
    if(!anchor)return;
    const control=anchor;
    observer.disconnect();
    anchor=null;query='';
    layer.hidden=true;
    control.setAttribute('aria-expanded','false');
    if(restore)control.focus({preventScroll:true});
  }
  function choose(i) {
    const control=anchor,option=options[i];
    if(!control || control.disabled || !option || option.disabled)return close();
    close(true);
    if(control.selectedIndex===option.index)return;
    control.selectedIndex=option.index;
    for(const name of ['input','change'])control.dispatchEvent(new Event(name,{bubbles:true}));
  }
  function open(control) {
    if(control===anchor)return close(true);
    close();
    if(control.disabled)return;
    options=Array.from(control.options).filter(o=>!o.hidden&&!o.disabled);
    if(!options.length)return;
    anchor=control;
    anchor.setAttribute('aria-expanded','true');
    list.setAttribute('aria-label',anchor.getAttribute('aria-label')||anchor.labels[0]?.textContent||'Options');
    list.dataset.kind=isLight(anchor.id)?'light':anchor.id;
    list.replaceChildren(...options.map(row));
    const parent=anchor.closest('#overlay')||document.body;
    parent.append(layer);
    layer.hidden=false;
    const bounds=layer.getBoundingClientRect(),button=control.getBoundingClientRect();
    const below=bounds.bottom-button.bottom-6,above=button.top-bounds.top-6;
    list.style.minWidth=Math.min(button.width,bounds.width)+'px';
    list.style.maxHeight='100%';
    const down=list.offsetHeight<=below||below>=above;
    list.style.maxHeight=Math.max(86,down?below:above)+'px';
    const x=button.right-bounds.left-list.offsetWidth;
    const y=down?button.bottom-bounds.top+6:button.top-bounds.top-list.offsetHeight-6;
    list.style.left=Math.max(0,Math.min(bounds.width-list.offsetWidth,x))+'px';
    list.style.top=Math.max(0,Math.min(bounds.height-list.offsetHeight,y))+'px';
    list.focus({preventScroll:true});
    highlight(Math.max(0,options.findIndex(o=>o.selected)));
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['hidden','disabled','inert']});
  }
  for(const control of document.querySelectorAll('select')) {
    control.setAttribute('aria-controls',list.id);
    control.setAttribute('aria-expanded','false');
    control.setAttribute('aria-haspopup','listbox');
    // Suppress the platform popup, including the synthetic click from a label.
    control.addEventListener('pointerdown',e=>{if(!e.button)e.preventDefault();});
    control.addEventListener('mousedown',e=>e.preventDefault());
    control.addEventListener('click',e=>{e.preventDefault();open(control);});
    control.addEventListener('keydown',e=>{
      if(['Enter',' ','F4'].includes(e.key)||(e.altKey&&e.key==='ArrowDown')) {
        e.preventDefault();if(!e.repeat)open(control);
      }
    });
  }
  list.addEventListener('pointermove',e=>{
    const item=e.target.closest('[role=option]');
    if(item&&e.pointerType==='mouse')highlight(+item.dataset.index,false);
  });
  list.addEventListener('click',e=>{
    const item=e.target.closest('[role=option]');
    if(item)choose(+item.dataset.index);
  });
  list.addEventListener('keydown',e=>{
    if(e.key==='Tab')return close(true);
    e.stopPropagation();
    e.preventDefault();
    if(e.key==='Escape'||e.key==='F4')return close(true);
    if(e.key==='Enter'||e.key===' ')return choose(index);
    if(e.key==='Home')return highlight(0);
    if(e.key==='End')return highlight(options.length-1);
    if(e.key==='ArrowDown'||e.key==='ArrowUp') {
      const columns=getComputedStyle(list).display==='grid'?2:1;
      return highlight(index+(e.key==='ArrowDown'?columns:-columns));
    }
    if(e.key==='ArrowLeft'||e.key==='ArrowRight')return highlight(index+(e.key==='ArrowRight'?1:-1));
    if(e.key.length===1&&!e.metaKey&&!e.ctrlKey) {
      const now=performance.now();
      query=(now-typed>700?'':query)+e.key.toLowerCase();typed=now;
      const match=options.findIndex(o=>o.label.toLowerCase().startsWith(query));
      if(match>=0)highlight(match);
    }
  });
  document.addEventListener('pointerdown',e=>{
    if(anchor&&!list.contains(e.target)&&e.target!==anchor)close();
  },true);
  document.addEventListener('focusin',e=>{if(anchor&&e.target!==list)close();});
  document.addEventListener('scroll',e=>{if(anchor&&e.target!==list)close();},true);
  window.addEventListener('blur',()=>close());
  window.addEventListener('resize',()=>close());
  // A match can start or finish while a player has a settings menu open.
  const observer=new MutationObserver(()=>{
    if(anchor&&(anchor.disabled||!anchor.getClientRects().length||getComputedStyle(anchor).visibility==='hidden'))close();
  });
})();
