'use strict';

// A starter is a preference for the next ready vote. A live round still
// owns the current magazine, cooldown and equip time of every weapon.
function createArenaLoadout(sound) {
  const $=id=>document.getElementById(id);
  const {WEAPONS,TICK_RATE}=ArenaGame;
  const open=$('loadout'),dialog=$('arsenal'),list=$('weaponList');
  let chosen=0;
  function selected(slot) {
    open.dataset.slot=slot;
    $('equipped').textContent=WEAPONS[slot].name;
    open.title='Starting weapon · '+WEAPONS[slot].name;
  }
  try {
    const saved=Number(localStorage.getItem('arena-loadout'));
    if (Number.isInteger(saved) && WEAPONS[saved]) chosen=saved;
  } catch {}
  selected(chosen);
  const options=WEAPONS.map(({name,kind},i)=>{
    const button=document.createElement('button');
    const number=document.createElement('kbd'),type=document.createElement('small');
    number.textContent=i+1;type.textContent=kind;
    button.append(number,name,type);
    button.onclick=()=>preview(i);list.append(button);
    return button;
  });
  function preview(i) {
    chosen=i;
    sound.drawWeapon(i);
    const gun=WEAPONS[i];
    for (const [n,option] of options.entries()) option.setAttribute('aria-pressed',String(i===n));
    $('weaponPreview').style.backgroundPosition=(i%2)*100+'% '+Math.floor(i/2)*50+'%';
    $('weaponTitle').textContent=gun.name+' · '+gun.kind;
    $('statDamage').textContent=gun.damage+(gun.pellets>1 ? '×'+gun.pellets : '');
    $('statMag').textContent=gun.mag;
    $('statReload').textContent=+(gun.reload/TICK_RATE).toFixed(2)+'s';
    $('statZoom').textContent=gun.zoom+'×';
    $('equip').textContent=+open.dataset.slot===i?'Equipped':'Equip '+gun.name;
  }
  open.onclick=()=>{
    sound.unlock();
    preview(+open.dataset.slot);
    dialog.showModal();
    options[chosen].focus({preventScroll:true});
  };
  dialog.onkeydown=e=>{
    const number=Number(e.key)-1;
    const direction=({ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1})[e.key];
    if (!direction && !WEAPONS[number]) return;
    e.preventDefault();
    if(e.repeat && !direction)return;
    preview(direction ? (chosen+direction+options.length)%options.length : number);
    options[chosen].focus({preventScroll:true});
  };
  dialog.onclick=e=>{if (e.target===dialog) dialog.close();};
  $('arsenalClose').onclick=()=>dialog.close();
  $('equip').onclick=()=>{
    if (+open.dataset.slot!==chosen) sound.play('click',.15,1.24);
    selected(chosen);
    try {localStorage.setItem('arena-loadout',String(chosen));} catch {}
    dialog.close();
  };
}
