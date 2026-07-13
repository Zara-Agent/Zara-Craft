// js/survival.js — the "director".
//
// Turns the open sandbox into an endless survive-the-nights game with Zara at
// its center. It owns: the night counter, the day/night phase, the wave-threat
// curve the mobs read, the every-5th-night milestone perks, and the run state
// (alive / game-over). Pure logic — no rendering, no THREE. game.js drives it
// once a frame with the current time-of-day and reacts to its callbacks.

// Perk catalogue. Each perk mutates the shared `perks` bag; game.js and zara.js
// read those numbers. `once` perks can only be taken a single time.
export const PERKS = [
  { id: 'hp',    name: '+5 Max Health',      desc: 'more hearts to lose',        apply: p => { p.maxHpBonus += 5; } },
  { id: 'zdmg',  name: 'Zara: +40% Damage',  desc: 'she hits much harder',       apply: p => { p.zaraDmgMul *= 1.4; } },
  { id: 'mine',  name: '+30% Mining Speed',  desc: 'gather faster by day',       apply: p => { p.miningMul *= 1.3; } },
  { id: 'regen', name: 'Fast Regen',         desc: 'heal quicker between hits',  apply: p => { p.regenMul *= 1.6; } },
  { id: 'tough', name: 'Tough: -25% Damage', desc: 'take less from every hit',   apply: p => { p.dmgTakenMul *= 0.75; } },
  { id: 'fed',   name: 'Well Fed',           desc: 'hunger drains 40% slower',   apply: p => { p.hungerMul *= 0.6; } },
  { id: 'zrev',  name: 'Zara: Auto-Revive',  desc: 'she gets back up mid-night', apply: p => { p.zaraAutoRevive = true; }, once: true },
];

function freshPerks() {
  return {
    maxHpBonus: 0, zaraDmgMul: 1, miningMul: 1, regenMul: 1,
    dmgTakenMul: 1, hungerMul: 1, zaraAutoRevive: false, used: [],
  };
}

// The wave for night N: how many hostiles, how tough/fast, how often they
// spawn, and the weighted bag of types (harder mobs unlock on later nights).
export function threatFor(night) {
  const n = Math.max(1, night);
  const types = [];
  const add = (t, w) => { for (let i = 0; i < w; i++) types.push(t); };
  add('zombie', 4);
  if (n >= 2) add('spider', 2 + Math.floor(n / 3));
  if (n >= 4) add('skeleton', 2 + Math.floor((n - 4) / 2));
  if (n >= 5) add('brute', 1 + Math.floor((n - 5) / 3));
  if (n >= 6) add('bomber', 1 + Math.floor((n - 6) / 3));
  return {
    night: n,
    hostileCap: Math.min(4 + Math.floor(n * 1.4), 22),
    hpMul: 1 + (n - 1) * 0.11,
    speedMul: 1 + Math.min((n - 1) * 0.025, 0.5),
    interval: Math.max(0.55, 1.5 - n * 0.06),
    types,
  };
}

export function createSurvival(hooks = {}, saved = null) {
  const perks = freshPerks();
  let night = 0;                 // nights fully survived
  let phase = 'day';             // 'day' | 'night'
  let threat = threatFor(1);
  let running = true;
  let synced = false;            // first update() adopts the real time-of-day

  if (saved) {
    night = saved.night || 0;
    for (const id of saved.applied || []) applyPerk(id);
  }

  const isNight = t => t >= 0.5;

  function update(dt, timeOfDay) {
    if (!running) return null;
    const nowNight = isNight(timeOfDay);
    if (!synced) { synced = true; phase = nowNight ? 'night' : 'day'; return null; }

    if (nowNight && phase === 'day') {
      phase = 'night';
      threat = threatFor(night + 1);
      hooks.onNightStart?.(night + 1, threat);
    } else if (!nowNight && phase === 'night') {
      phase = 'day';
      night += 1;
      hooks.onDawn?.(night);
      if (night % 5 === 0) hooks.onMilestone?.(night, pickChoices());
    }
    return null;
  }

  // Three distinct perk offers (unavailable `once` perks are filtered out).
  function pickChoices() {
    const pool = PERKS.filter(p => !(p.once && perks.used.includes(p.id)));
    const shuffled = pool.slice().sort(() => Math.random() - 0.5);
    return shuffled.slice(0, 3);
  }

  function applyPerk(id) {
    const p = PERKS.find(x => x.id === id);
    if (!p) return;
    p.apply(perks);
    if (p.once) perks.used.push(id);
    if (!perks.applied) perks.applied = [];
    perks.applied.push(id);
  }

  function gameOver() {
    if (!running) return;
    running = false;
    hooks.onGameOver?.(night);
  }

  function reset() {
    Object.assign(perks, freshPerks());
    perks.applied = [];
    night = 0; phase = 'day'; synced = false; running = true;
    threat = threatFor(1);
  }

  function serialize() {
    return { night, applied: (perks.applied || []).slice() };
  }

  return {
    update, applyPerk, gameOver, reset, serialize,
    perks,
    get night() { return night; },
    get phase() { return phase; },
    // The active wave (null during the day, so mobs know to spawn passive fauna)
    get threat() { return phase === 'night' ? threat : null; },
    get running() { return running; },
  };
}
