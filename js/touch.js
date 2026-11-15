// touch.js — mobile touch controls, mobile-shooter style: the LEFT side of the
// screen is a movement zone (an analog joystick appears wherever the thumb
// lands), the RIGHT side drags the camera, with action buttons for jump /
// mine / place / inventory / Zara. Pure DOM overlay; game.js stays the owner
// of all game state — this module only reports input through callbacks.
// Active only on coarse-pointer devices (?touch=1 / #touch forces it).

export function touchWanted() {
  return matchMedia('(pointer: coarse)').matches ||
    location.search.includes('touch=1') || location.hash.includes('touch');
}

const CSS = `
  .tc { position: fixed; z-index: 40; user-select: none; -webkit-user-select: none;
        touch-action: none; font-family: inherit; }
  #tc-move { left: 0; top: 0; width: 45vw; height: 100vh; }
  #tc-look { left: 45vw; top: 0; width: 55vw; height: 100vh; }
  #tc-stick { width: 30vmin; height: 30vmin; max-width: 150px; max-height: 150px;
        border-radius: 50%; transform: translate(-50%, -50%); display: none;
        pointer-events: none;
        background: rgba(20, 28, 20, .30); border: 2px solid rgba(155, 224, 96, .40); }
  #tc-nub { position: absolute; left: 50%; top: 50%; width: 44%; height: 44%;
        border-radius: 50%; transform: translate(-50%, -50%);
        background: rgba(155, 224, 96, .5); border: 2px solid rgba(155, 224, 96, .85); }
  .tc-btn { display: flex; align-items: center; justify-content: center;
        border-radius: 50%; color: #eaf5e0; font-weight: 700;
        background: rgba(20, 28, 20, .45); border: 2px solid rgba(155, 224, 96, .5);
        text-shadow: 1px 1px 0 #2a4d14; }
  .tc-btn.held { background: rgba(155, 224, 96, .55); color: #16220f; }
  #tc-jump  { right: 4vmin;  bottom: 7vmin;  width: 19vmin; height: 19vmin;
        max-width: 100px; max-height: 100px; font-size: 3.4vmin; }
  #tc-mine  { right: 25vmin; bottom: 13vmin; width: 19vmin; height: 19vmin;
        max-width: 100px; max-height: 100px; font-size: 7vmin; }
  #tc-place { right: 7vmin;  bottom: 28vmin; width: 14vmin; height: 14vmin;
        max-width: 74px; max-height: 74px; font-size: 5vmin; }
  #tc-inv   { right: 4vmin;  top: 4vmin;    width: 12vmin; height: 12vmin;
        max-width: 64px; max-height: 64px; font-size: 4.5vmin; }
  #tc-zara  { right: 18vmin; top: 4vmin;    width: 12vmin; height: 12vmin;
        max-width: 64px; max-height: 64px; font-size: 4.5vmin; }
  /* Portrait: the hotbar spans nearly the whole width, so lift everything
     above it (vmax = the tall axis there). Landscape keeps the low layout. */
  @media (orientation: portrait) {
    #tc-jump  { bottom: 13vmax; }
    #tc-mine  { bottom: 19vmax; right: 26vmin; }
    #tc-place { bottom: 27vmax; right: 5vmin; }
  }
`;

export function initTouch(cb) {
  if (!touchWanted()) return { active: false };

  const style = document.createElement('style');
  style.textContent = CSS + 'canvas { touch-action: none; }';
  document.head.appendChild(style);

  // The start overlay's desktop copy talks about clicking and WASD — replace
  // the whole lecture with one touch-sized hint, and tuck multiplayer away
  // (its inputs land right on top of the touch controls otherwise).
  const overlay = document.getElementById('overlay');
  if (overlay) {
    overlay.querySelectorAll('p').forEach(p => p.remove());
    const hint = document.createElement('p');
    hint.textContent = 'left thumb — walk · right thumb — look · ⛏ hold to mine · ⬛ place · Z — Zara · best in landscape 🔄';
    overlay.insertBefore(hint, overlay.querySelector('.start'));
    const start = overlay.querySelector('.start');
    if (start) start.textContent = 'TAP TO PLAY';
    const mp = overlay.querySelector('.mp');
    if (mp) {
      mp.style.display = 'none';
      const mpBtn = document.createElement('div');
      mpBtn.textContent = 'multiplayer ▸';
      mpBtn.style.cssText = 'margin-top:14px;color:#8fa3bd;font-size:13px;text-decoration:underline;';
      mpBtn.addEventListener('click', e => {
        e.stopPropagation();       // don't let the overlay's tap-to-play fire
        const open = mp.style.display === 'none';
        mp.style.display = open ? '' : 'none';
        mpBtn.textContent = open ? 'multiplayer ▾' : 'multiplayer ▸';
      });
      overlay.appendChild(mpBtn);
    }
  }

  const el = (id, cls, text) => {
    const d = document.createElement('div');
    d.id = id;
    d.className = 'tc' + (cls ? ' ' + cls : '');
    if (text) d.textContent = text;
    document.body.appendChild(d);
    return d;
  };

  // Zones go first so every button stacks above them.
  const moveZone = el('tc-move');
  const look  = el('tc-look');
  const stick = el('tc-stick');
  const nub   = document.createElement('div');
  nub.id = 'tc-nub';
  stick.appendChild(nub);
  const jump  = el('tc-jump',  'tc-btn', 'JUMP');
  const mine  = el('tc-mine',  'tc-btn', '⛏');
  const place = el('tc-place', 'tc-btn', '⬛');
  const inv   = el('tc-inv',   'tc-btn', '☰');
  const zara  = el('tc-zara',  'tc-btn', 'Z');

  // ── movement: floating analog joystick — appears under the thumb ─────────
  let moveId = null, baseX = 0, baseY = 0;
  const RADIUS = () => Math.min(innerWidth, innerHeight) * 0.11; // thumb throw
  function applyMove(t) {
    const r = RADIUS();
    let dx = (t.clientX - baseX) / r;
    let dy = (t.clientY - baseY) / r;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    nub.style.left = (50 + dx * 32) + '%';
    nub.style.top  = (50 + dy * 32) + '%';
    // dead zone then re-scale so speed ramps smoothly from the edge of it
    const dead = 0.14;
    const mag = Math.hypot(dx, dy);
    if (mag < dead) { cb.onMove(0, 0, false); return; }
    const s = (mag - dead) / (1 - dead) / (mag || 1);
    cb.onMove(dx * s, dy * s, mag > 0.97);   // third arg: full tilt = sprint
  }
  moveZone.addEventListener('touchstart', e => {
    e.preventDefault();
    if (moveId !== null) return;
    const t = e.changedTouches[0];
    moveId = t.identifier;
    baseX = t.clientX; baseY = t.clientY;
    stick.style.left = baseX + 'px';
    stick.style.top = baseY + 'px';
    stick.style.display = 'block';
    applyMove(t);
  }, { passive: false });
  moveZone.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) if (t.identifier === moveId) applyMove(t);
  }, { passive: false });
  for (const ev of ['touchend', 'touchcancel']) {
    moveZone.addEventListener(ev, e => {
      for (const t of e.changedTouches) {
        if (t.identifier !== moveId) continue;
        moveId = null;
        stick.style.display = 'none';
        nub.style.left = '50%'; nub.style.top = '50%';
        cb.onMove(0, 0, false);
      }
    });
  }

  // ── look-drag: the right side of the screen turns the camera ─────────────
  let lookId = null, lx = 0, ly = 0;
  look.addEventListener('touchstart', e => {
    e.preventDefault();
    if (lookId === null) {
      const t = e.changedTouches[0];
      lookId = t.identifier; lx = t.clientX; ly = t.clientY;
    }
  }, { passive: false });
  look.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier !== lookId) continue;
      cb.onLook(t.clientX - lx, t.clientY - ly);
      lx = t.clientX; ly = t.clientY;
    }
  }, { passive: false });
  for (const ev of ['touchend', 'touchcancel']) {
    look.addEventListener(ev, e => {
      for (const t of e.changedTouches) if (t.identifier === lookId) lookId = null;
    });
  }

  // ── buttons ───────────────────────────────────────────────────────────────
  const press = (btn, down, up) => {
    btn.addEventListener('touchstart', e => {
      e.preventDefault(); btn.classList.add('held'); down();
    }, { passive: false });
    for (const ev of ['touchend', 'touchcancel']) {
      btn.addEventListener(ev, e => {
        e.preventDefault(); btn.classList.remove('held'); if (up) up();
      }, { passive: false });
    }
  };
  press(jump,  () => cb.onKey('Space', true), () => cb.onKey('Space', false));
  press(mine,  () => cb.onMine(true),         () => cb.onMine(false));
  press(place, () => cb.onPlace());
  press(inv,   () => cb.onInventory());
  press(zara,  () => cb.onZara());

  return { active: true };
}
