'use strict';

// Lighting is a local display preference. A change affects the next drawn
// frame without reconnecting, respawning or changing the simulation clock.
globalThis.ArenaDaylight = (() => {
  const home = document.getElementById('timeOfDay');
  const menu = document.getElementById('matchTimeOfDay');
  menu.replaceChildren(...Array.from(home.options, option => option.cloneNode(true)));
  const key = 'arena-daylight';
  let current;
  function apply(value) {
    current = Array.from(home.options).some(option => option.value === value) ? value : 'midday';
    home.value = menu.value = current;
    document.body.dataset.daylight = current;
  }
  let stored;
  try { stored = localStorage.getItem(key); } catch {}
  apply(stored);
  for (const select of [home, menu]) {
    select.addEventListener('change', () => {
      apply(select.value);
      try { localStorage.setItem(key, current); } catch {}
    });
  }
  return Object.freeze({get current() { return current; }});
})();
