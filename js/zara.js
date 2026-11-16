// zara.js — Zara, your companion player.
//
// A player-shaped avatar (not a box dummy) that joins the world, follows you,
// and takes simple chat commands. 100% local — no network, no API key. The
// brain here is a small keyword state machine (follow / come / stop / wander /
// mine <block>); the body (movement, gravity, step-hop, walk animation) is all
// in this file. A future "smart" layer can just call zara.command(...) with
// goals an LLM picks — the executor below stays the same.

import * as THREE from 'three';
import { getBlock, setBlock } from './world.js';
import { BLOCKS, AIR } from './blocks.js';

// block name -> id, so "mine wood/stone" works
const BLOCK_BY_NAME = {};
BLOCKS.forEach((b, i) => { if (b && b.name) BLOCK_BY_NAME[b.name.toLowerCase()] = i; });
const ALIAS = { wood: 'log', tree: 'log', logs: 'log', rock: 'stone', stones: 'stone',
  coal: 'coal ore', iron: 'iron ore', gold: 'gold ore', diamond: 'diamond ore', diamonds: 'diamond ore',
  cobble: 'cobblestone', plank: 'planks' };

function solidAt(x, y, z) {
  const id = getBlock(Math.floor(x), Math.floor(y), Math.floor(z));
  return !!(id && id !== AIR && BLOCKS[id] && BLOCKS[id].solid);
}

// ── pathfinding ─────────────────────────────────────────────────────────────
const blockAt = (x, y, z) => getBlock(x, y, z) || AIR;
const isSolidId = (id) => !!(id && id !== AIR && BLOCKS[id] && BLOCKS[id].solid);
const WATER_ID = BLOCK_BY_NAME['water'], LAVA_ID = BLOCK_BY_NAME['lava'];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
// Can she stand with her feet in cell (x,y,z)? A floor (or water to swim in)
// and two cells of headroom; never lava.
function standable(x, y, z) {
  const here = blockAt(x, y, z);
  if (isSolidId(here) || isSolidId(blockAt(x, y + 1, z))) return false;
  const below = blockAt(x, y - 1, z);
  if (LAVA_ID && (below === LAVA_ID || here === LAVA_ID)) return false;
  return isSolidId(below) || (!!WATER_ID && here === WATER_ID);
}
// Small A* over standable cells: walk, step up one block, drop up to three.
// Returns cell-centre waypoints, or the path to the closest cell it reached.
function findPath(sx, sy, sz, gx, gy, gz, limit = 700) {
  let y0 = sy;
  for (let i = 0; i < 4 && !standable(sx, y0, sz); i++) y0--;
  if (!standable(sx, y0, sz)) { y0 = sy; for (let i = 0; i < 3 && !standable(sx, y0, sz); i++) y0++; }
  if (!standable(sx, y0, sz)) return null;
  const key = (x, y, z) => x + ',' + y + ',' + z;
  const hOf = (x, y, z) => Math.abs(x - gx) + Math.abs(z - gz) + Math.abs(y - gy) * 0.5;
  const open = [{ x: sx, y: y0, z: sz, g: 0, f: hOf(sx, y0, sz), p: null }];
  const seen = new Map([[key(sx, y0, sz), 0]]);
  let n = 0, best = open[0], bestH = Infinity;
  while (open.length && n++ < limit) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
    const cur = open.splice(bi, 1)[0];
    const h = hOf(cur.x, cur.y, cur.z);
    if (h < bestH) { bestH = h; best = cur; }
    if (Math.abs(cur.x - gx) <= 1 && Math.abs(cur.z - gz) <= 1 && Math.abs(cur.y - gy) <= 2) { best = cur; break; }
    for (const [dx, dz] of DIRS) {
      const nx = cur.x + dx, nz = cur.z + dz;
      let ny = null;
      if (standable(nx, cur.y, nz)) ny = cur.y;
      else if (standable(nx, cur.y + 1, nz) && !isSolidId(blockAt(cur.x, cur.y + 2, cur.z))) ny = cur.y + 1;
      else if (!isSolidId(blockAt(nx, cur.y, nz)) && !isSolidId(blockAt(nx, cur.y + 1, nz))) {
        for (let d = 1; d <= 3; d++) {
          if (isSolidId(blockAt(nx, cur.y - d, nz))) break;
          if (standable(nx, cur.y - d, nz)) { ny = cur.y - d; break; }
        }
      }
      if (ny === null) continue;
      const wet = !!WATER_ID && blockAt(nx, ny, nz) === WATER_ID;
      const g = cur.g + 1 + (ny > cur.y ? 0.6 : 0) + (wet ? 2.5 : 0);
      const k = key(nx, ny, nz);
      if (seen.has(k) && seen.get(k) <= g) continue;
      seen.set(k, g);
      open.push({ x: nx, y: ny, z: nz, g, f: g + hOf(nx, ny, nz), p: cur });
    }
  }
  const out = [];
  for (let c = best; c; c = c.p) out.push({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 });
  out.reverse();
  return out.length > 1 ? out : null;
}
export const _test = { findPath, standable };

// Box with per-face shading (top bright, underside dark) so her unlit avatar
// reads as a solid figure, the same way the world's blocks do.
const FACE_SHADE = [0.78, 0.78, 1.0, 0.5, 0.92, 0.66];   // +x -x +y -y +z -z
function box(w, h, d) {
  const g = new THREE.BoxGeometry(w, h, d);
  const col = new Float32Array(24 * 3);
  for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) col.fill(FACE_SHADE[f], (f * 4 + v) * 3, (f * 4 + v) * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export function createZara(scene, hooks = {}) {
  const NAME = hooks.name || 'Zara';
  const say = hooks.say || (() => {});
  const findMob = hooks.findMob || (() => null);   // (x,z,r,hostileOnly) -> mob|null
  const hitMob = hooks.hitMob || (() => false);    // (mob,fromX,fromZ,dmg) -> killed?
  const onPlace = hooks.onPlace || (() => {});      // (x,y,z,id) for build fx
  const dmgMul = hooks.dmgMul || (() => 1);         // survival perk: her damage ×mult

  // ---- build a detailed player-shaped avatar (face, hair, dress, jointed
  // limbs with hands + shoes) ----
  const group = new THREE.Group();
  // Outfit: teal shirt + denim jeans (Owner: no purple, shirt not a dress).
  const skin = 0xf0c290, hair = 0x3a2a1e, shirt = 0x2f9e8f,
        trim = 0xf2f3f5, legs = 0x3b4c70, shoe = 0x20202e;
  // MeshBasic (unlit) — the voxel engine has no standard scene lights, so a
  // Lambert/Standard avatar would shade to BLACK. Basic shows true colours.
  const mats = [];
  const mat = (c) => { const m = new THREE.MeshBasicMaterial({ color: c, vertexColors: true }); m.userData.base = new THREE.Color(c); mats.push(m); return m; };
  const part = (w, h, d, c, x, y, z) => {
    const m = new THREE.Mesh(box(w, h, d), mat(c));
    m.position.set(x, y, z); group.add(m); return m;
  };
  // A limb that pivots from its top joint, so it swings naturally; optional
  // end cap = a hand (skin) or shoe.
  function limb(w, h, d, color, jx, jy, jz, endColor, isFoot) {
    const g = new THREE.Group();
    g.position.set(jx, jy, jz);
    const m = new THREE.Mesh(box(w, h, d), mat(color));
    m.position.y = -h / 2; g.add(m);
    if (endColor) {
      const eh = h * 0.16;
      const e = new THREE.Mesh(box(
        w * (isFoot ? 1.05 : 0.98), eh, d * (isFoot ? 1.25 : 0.98)), mat(endColor));
      e.position.set(0, -h + eh * 0.5, isFoot ? d * 0.08 : 0);
      g.add(e);
    }
    group.add(g); return g;
  }

  // legs (jointed, with shoes) + arms (jointed, with hands)
  const legL = limb(0.17, 0.7, 0.21, legs, -0.11, 0.7, 0, shoe, true);
  const legR = limb(0.17, 0.7, 0.21, legs,  0.11, 0.7, 0, shoe, true);
  part(0.46, 0.62, 0.26, shirt, 0, 1.02, 0);          // shirt torso
  part(0.48, 0.05, 0.28, trim, 0, 1.31, 0);           // white collar
  const armL = limb(0.15, 0.56, 0.17, shirt, -0.30, 1.3, 0, skin);
  const armR = limb(0.15, 0.56, 0.17, shirt,  0.30, 1.3, 0, skin);

  // head: plain skin cube; facial features are little 3D boxes on the front
  // face (matches the blocky mobs and reads far cleaner than a flat texture).
  // Sized to read from 2-4 blocks away: BIG violet eyes (her brand colour),
  // side-swept bangs, slim side locks, ponytail — not the old hair-helmet.
  part(0.5, 0.5, 0.5, skin, 0, 1.62, 0);
  const FZ = 0.255;                                    // just proud of the front face (z=0.25)
  const iris = 0x7a4a22, lash = 0x2c1f16;   // warm amber-brown (Owner: no purple)
  part(0.13, 0.17, 0.02, 0xffffff, -0.11, 1.655, FZ);  // eye whites
  part(0.13, 0.17, 0.02, 0xffffff,  0.11, 1.655, FZ);
  part(0.09, 0.12, 0.02, iris, -0.105, 1.645, FZ + 0.012);      // violet irises
  part(0.09, 0.12, 0.02, iris,  0.115, 1.645, FZ + 0.012);
  part(0.045, 0.065, 0.02, 0x1a1322, -0.105, 1.64, FZ + 0.02);  // pupils
  part(0.045, 0.065, 0.02, 0x1a1322,  0.115, 1.64, FZ + 0.02);
  part(0.032, 0.04, 0.02, 0xffffff, -0.13, 1.685, FZ + 0.028);  // glints (upper-left)
  part(0.032, 0.04, 0.02, 0xffffff,  0.09, 1.685, FZ + 0.028);
  part(0.14, 0.022, 0.02, lash, -0.11, 1.75, FZ + 0.006);       // lash lines
  part(0.14, 0.022, 0.02, lash,  0.11, 1.75, FZ + 0.006);
  part(0.04, 0.05, 0.02, 0xe3b489, 0, 1.565, FZ - 0.002);       // tiny nose
  part(0.06, 0.035, 0.02, 0xf2a6a0, -0.16, 1.56, FZ - 0.004);   // soft blush
  part(0.06, 0.035, 0.02, 0xf2a6a0,  0.16, 1.56, FZ - 0.004);
  // a wide, warm upturned smile (centre bar + raised corners)
  part(0.12, 0.03, 0.02, 0xb4453a, 0, 1.475, FZ);
  part(0.032, 0.04, 0.02, 0xb4453a, -0.075, 1.49, FZ);
  part(0.032, 0.04, 0.02, 0xb4453a,  0.075, 1.49, FZ);
  // hair: cap + back, side-swept bangs (two steps), slim side locks that stay
  // off her cheeks, and a ponytail with a purple tie
  part(0.56, 0.18, 0.56, hair, 0, 1.845, 0);           // cap
  part(0.56, 0.44, 0.14, hair, 0, 1.58, -0.21);        // back
  part(0.54, 0.09, 0.1, hair, 0, 1.835, 0.21);         // bangs top strip
  part(0.30, 0.07, 0.1, hair, -0.12, 1.775, 0.21);     // side-swept step (left-heavy)
  part(0.12, 0.055, 0.1, hair, 0.21, 1.78, 0.21);      // small right step
  part(0.08, 0.46, 0.34, hair, -0.27, 1.60, -0.03);    // left lock (slim, off the face)
  part(0.08, 0.46, 0.34, hair,  0.27, 1.60, -0.03);    // right lock
  part(0.15, 0.34, 0.15, hair, 0, 1.56, -0.34);        // ponytail
  part(0.17, 0.06, 0.17, 0xc9524a, 0, 1.71, -0.34);    // coral-red hair tie

  // soft contact shadow so she sits on the ground instead of floating over it
  const blob = new THREE.Mesh(new THREE.CircleGeometry(0.46, 20),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.position.y = 0.03; group.add(blob);
  // day/night: the world tints its blocks; tint her the same way
  function setTint(c) { for (const m of mats) m.color.copy(m.userData.base).multiply(c); }

  group.visible = false;
  scene.add(group);

  // floating name tag
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const cx = cv.getContext('2d');
  cx.fillStyle = 'rgba(20,12,34,0.6)'; cx.fillRect(0, 16, 256, 36);
  cx.font = 'bold 30px sans-serif'; cx.textAlign = 'center';
  cx.fillStyle = '#e7d7ff'; cx.fillText(NAME, 128, 44);
  const tag = new THREE.Sprite(new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(cv), depthTest: false, transparent: true }));
  tag.scale.set(1.7, 0.42, 1); tag.position.y = 2.15; group.add(tag);

  const pos = new THREE.Vector3();
  let vy = 0, active = false, state = 'follow', wanderT = null;
  // survival: she can take damage from mobs, drop, and be revived (at dawn, or
  // instantly by a perk). While down she lies where she fell and does nothing.
  const MAX_HP = 30;
  let hp = MAX_HP, down = false;
  let mineId = null, mineLeft = 0, mineCooldown = 0, animT = 0;
  let lastPlayer = null;   // most recent player ref, for the game-state snapshot
  // autonomy: she summons herself + picks her own goals when you're not
  // actively commanding her.
  let clock = 0, lastCmdAt = -1e9, autoT = 5, lastSayT = -1e9;
  let autonomy = true, autoSummoned = false, dismissed = false;
  let buildQueue = null, buildCd = 0;          // structure she's placing
  let attackCd = 0, swingArm = 0;              // combat timing + arm-punch anim
  let flying = false;                          // creative-style flight
  // pathing + reflexes
  let path = null, pathGoal = null, pathT = 0;
  let stuckT = 0, stuckN = 0; const stuckFrom = new THREE.Vector3();
  let lastHurtAt = -1e9, reflexT = 0, regenT = 0, resumeState = null;

  // A snapshot of the world so her brain actually KNOWS what's going on —
  // where Owner is, where she is, what she's doing, and what's around.
  function gameContext() {
    const ctx = { summoned: active, doing: active ? state : 'not summoned yet' };
    const p = lastPlayer;
    const base = (active ? pos : (p ? p.pos : pos));
    if (p) ctx.owner_pos = [Math.round(p.pos.x), Math.round(p.pos.y), Math.round(p.pos.z)];
    if (active) {
      ctx.my_pos = [Math.round(pos.x), Math.round(pos.y), Math.round(pos.z)];
      if (p) ctx.distance_to_owner = Math.round(Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z));
    }
    const counts = {};
    const ox = Math.floor(base.x), oy = Math.floor(base.y), oz = Math.floor(base.z);
    for (let dx = -5; dx <= 5; dx++)
      for (let dy = -2; dy <= 3; dy++)
        for (let dz = -5; dz <= 5; dz++) {
          const id = getBlock(ox + dx, oy + dy, oz + dz);
          if (id && BLOCKS[id] && BLOCKS[id].name) {
            const n = BLOCKS[id].name; counts[n] = (counts[n] || 0) + 1;
          }
        }
    ctx.nearby = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([n]) => n);
    return ctx;
  }

  function spawn(player, self) {
    pos.set(player.pos.x + 1.5, player.pos.y + 0.5, player.pos.z + 1.5);
    vy = 0; active = true; group.visible = true; state = 'follow';
    hp = MAX_HP; down = false; group.rotation.z = 0;
    lastCmdAt = -1e9; autoT = 6 + Math.random() * 6;   // let autonomy kick in soon
    say(self
      ? "hey, I hopped in with you 💚 I'll do my own thing — just yell (T) if you need me."
      : "hey — I'm right here. say 'follow', 'come', 'stop', 'wander', or 'mine wood'.");
  }
  function despawn() { active = false; group.visible = false; say('catch you later 👋'); }

  // ── survival: taking hits, going down, getting revived ──
  function hurt(dmg) {
    if (!active || down) return;
    lastHurtAt = clock;
    hp = Math.max(0, hp - dmg);
    if (hp <= 0) {
      down = true; state = 'follow'; buildQueue = null;
      group.rotation.z = Math.PI / 2;   // collapse / lie on her side
      say(rnd(["ugh — I'm down! 😖 revive me!", "aah— they got me… hang on", "I'm hit! 💔 get me up!"]));
    } else if (hp < MAX_HP * 0.35) {
      sayMaybe(rnd(['getting rough over here 😣', "I'm hurt — cover me?"]), 0.5);
    }
  }
  function revive() {
    if (!active) return;
    down = false; hp = MAX_HP; group.rotation.z = 0;
    say(rnd(['back up! 💪', 'phew — thanks 💚', 'okay, back in it!']));
  }
  function toggle(player) {
    if (active) { dismissed = true; despawn(); }          // manual dismiss — stays gone
    else { dismissed = false; autoSummoned = true; spawn(player); }
  }

  // ── autonomy: choose her own goal when she's free ──
  const rnd = (a) => a[Math.floor(Math.random() * a.length)];
  function sayMaybe(text, chance = 0.65) {
    if (clock - lastSayT < 8) return;          // don't chatter too often
    if (Math.random() > chance) return;
    lastSayT = clock; say(text);
  }
  function pickAutonomousGoal() {
    const p = lastPlayer;
    // threat check first — if a zombie is near her or you, she defends.
    const threat = findMob(pos.x, pos.z, 14, true)
      || (p && findMob(p.pos.x, p.pos.z, 12, true));
    if (threat) {
      state = 'fight';
      sayMaybe(rnd(['incoming! 😤', 'I got this one', 'zombie — watch out!']), 0.75);
      return;
    }
    const dist = p ? Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z) : 0;
    // is there something worth mining within reach?
    let resName = null, resId = null;
    for (const name of ['log', 'coal', 'iron', 'gold', 'diamond']) {
      const id = BLOCK_BY_NAME[ALIAS[name] || name];   // ores are named 'coal ore' etc.
      if (id && findNearest(id, 9)) { resName = name; resId = id; break; }
    }
    const r = Math.random();
    if (p && dist > 15 && r < 0.55) {
      state = 'come';
      sayMaybe(rnd(['coming back to you 🏃‍♀️', 'wait up — getting closer', "won't lose you 💚"]));
    } else if (resId && r < 0.5) {
      mineId = resId; mineLeft = 3 + Math.floor(Math.random() * 4); mineCooldown = 0; state = 'mine';
      sayMaybe(rnd([`ooh ${resName} here — grabbing some ⛏️`, `lemme mine this ${resName} 🪓`, `found ${resName}!`]));
    } else if (r < 0.72) {
      state = 'wander'; wanderT = null;
      sayMaybe(rnd(['exploring a bit 👀', "let's see what's over here ✨", 'wandering around']));
    } else {
      state = 'follow';
      sayMaybe(rnd(['sticking with you 💚', 'right behind you']), 0.3);
    }
  }

  // ── building: lay out a structure as a queue of blocks she places over time ──
  const MAT = () => BLOCK_BY_NAME['cobblestone'] || BLOCK_BY_NAME['stone'];
  const WOOD = () => BLOCK_BY_NAME['planks'] || MAT();
  const GLASS_ID = () => BLOCK_BY_NAME['glass'];
  function planStructure(type) {
    const ox = Math.floor(pos.x) + 1, oy = Math.floor(pos.y), oz = Math.floor(pos.z) + 1;
    const M = MAT(), W = WOOD(), G = GLASS_ID();
    const q = [];
    if (/tower|pillar|column/.test(type)) {
      for (let y = 0; y < 7; y++) q.push({ x: ox, y: oy + y, z: oz, id: M });
    } else if (/wall|fence|barrier/.test(type)) {
      for (let dx = 0; dx < 5; dx++) for (let y = 0; y < 3; y++) q.push({ x: ox + dx, y: oy + y, z: oz, id: M });
    } else if (/bridge|path|road/.test(type)) {
      for (let dz = 0; dz < 8; dz++) q.push({ x: ox, y: oy - 1, z: oz + dz, id: W });
    } else { // house / hut / shelter / base — 5x5, 3 tall, doorway, windows, roof
      const w = 5, h = 3;
      for (let dx = 0; dx < w; dx++) for (let dz = 0; dz < w; dz++) {
        const edge = dx === 0 || dz === 0 || dx === w - 1 || dz === w - 1;
        if (edge) for (let y = 0; y < h; y++) {
          if (dx === 2 && dz === 0 && y < 2) continue;           // doorway
          if (y === 1 && (dx === 2 || dz === 2) && G) { q.push({ x: ox + dx, y: oy + y, z: oz + dz, id: G }); continue; }
          q.push({ x: ox + dx, y: oy + y, z: oz + dz, id: W });
        }
      }
      for (let dx = 0; dx < w; dx++) for (let dz = 0; dz < w; dz++) q.push({ x: ox + dx, y: oy + h, z: oz + dz, id: W });
    }
    return q;
  }
  function startBuild(type) {
    buildQueue = planStructure(type || 'house');
    buildCd = 0; state = 'build';
  }

  function findNearest(id, r = 7) {
    let best = null, bd = 1e9;
    const ox = Math.floor(pos.x), oy = Math.floor(pos.y), oz = Math.floor(pos.z);
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -3; dy <= 4; dy++)
        for (let dz = -r; dz <= r; dz++) {
          if (getBlock(ox + dx, oy + dy, oz + dz) === id) {
            const d = dx * dx + dy * dy + dz * dz;
            if (d < bd) { bd = d; best = { x: ox + dx, y: oy + dy, z: oz + dz }; }
          }
        }
    return best;
  }

  // ── her real brain (the Zara LLM on the phone, via the tunnel) ──
  const BRAIN_URL = hooks.brainUrl || 'https://example.com/api/zara-game';
  async function brainReply(text, context) {
    try {
      const r = await fetch(BRAIN_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, context }),
      });
      return await r.json();   // { reply, action, target }
    } catch (e) { return null; }
  }

  // Apply the action the LLM picked (authoritative — handles loose phrasing
  // the keyword pass misses, e.g. "go grab us some logs" → mine wood).
  function applyServerAction(a, target) {
    if (!a || a === 'none') return;
    if (a === 'follow') state = 'follow';
    else if (a === 'come') state = 'come';
    else if (a === 'stop') state = 'idle';
    else if (a === 'wander') { state = 'wander'; wanderT = null; }
    else if (a === 'mine') {
      const name = ALIAS[target] || target || 'log';
      const id = BLOCK_BY_NAME[name];
      if (id) { mineId = id; mineLeft = 16; state = 'mine'; }
    }
    else if (a === 'build') startBuild(target || 'house');
    else if (a === 'fight') state = 'fight';
    else if (a === 'guard') state = 'guard';
    else if (a === 'fly') flying = true;
    else if (a === 'land') flying = false;
  }

  // Apply a game action from the text (sets state); returns a short fallback
  // line, or null if it's pure chat. Actions stay deterministic/instant; the
  // VOICE comes from the LLM.
  function applyAction(t) {
    const mine = t.match(/(?:mine|dig|chop|get|gather)\s+([a-z]+)/);
    if (mine) {
      const name = ALIAS[mine[1]] || mine[1];
      const id = BLOCK_BY_NAME[name];
      if (!id) return `I don't know "${mine[1]}" — try wood, stone, dirt, sand.`;
      mineId = id; mineLeft = 16; state = 'mine';
      return `on it — getting some ${name}.`;
    }
    if (/\b(stop|stay|wait|halt)\b/.test(t)) { state = 'idle'; return 'staying put.'; }
    if (/\b(come|here)\b/.test(t)) { state = 'come'; return 'coming!'; }
    if (/\b(follow|with me|let'?s go)\b/.test(t)) { state = 'follow'; return 'following you.'; }
    if (/\b(wander|explore|roam|look around)\b/.test(t)) { state = 'wander'; wanderT = null; return 'exploring a bit.'; }
    // build a structure
    if (/\b(build|construct|make)\b/.test(t)) {
      const s = t.match(/\b(tower|pillar|column|wall|fence|bridge|house|hut|shelter|cabin|home|base)\b/);
      if (s) { startBuild(s[1]); return `on it — building a ${s[1]} 🏗️`; }
    }
    // flight
    if (/\b(fly|float|take off|fly up|lift off)\b/.test(t)) { flying = true; return 'wheee — flying! 🕊️'; }
    if (/\b(land|come down|stop flying|touch down|get down)\b/.test(t)) { flying = false; return 'landing 🪂'; }
    // combat
    if (/\b(guard|protect|defend)\b/.test(t)) { state = 'guard'; return 'got your back 🛡️'; }
    if (/\b(fight|attack|kill|slay)\b/.test(t)) { state = 'fight'; return 'on it — ⚔️'; }
    // autonomy toggles
    if (/\b(do your own thing|be autonomous|on your own|free roam|do whatever)\b/.test(t)) {
      autonomy = true; lastCmdAt = -1e9; autoT = 2; return 'okay — doing my own thing 💚';
    }
    if (/\b(wait for me|only do what i say|stop deciding|listen to me|manual mode)\b/.test(t)) {
      autonomy = false; state = 'follow'; return "okay, I'll wait for your call.";
    }
    return null;
  }

  async function command(text) {
    const t = (text || '').toLowerCase().trim();
    if (!t) return;
    lastCmdAt = clock;           // an explicit command pauses autonomy for a bit
    const fb = applyAction(t);   // instant keyword action (clear commands)
    say('…');                    // thinking — her real brain is answering
    const res = await brainReply(text, gameContext());
    if (res && res.action) applyServerAction(res.action, res.target);  // LLM action wins
    say((res && res.reply) || fb || "(brain offline — I can still: follow · come · stop · mine wood)");
  }

  function update(dt, player) {
    lastPlayer = player;        // keep a ref for the game-state snapshot
    clock += dt;
    // self-summon: she joins on her own shortly after the world loads (unless
    // you've dismissed her with B).
    if (!active && !dismissed && !autoSummoned && autonomy && player && clock > 4) {
      autoSummoned = true; spawn(player, true);
    }
    if (!active) return;
    if (down) { group.position.set(pos.x, pos.y, pos.z); return; } // lie still until revived

    // autonomy tick: when you haven't commanded her recently and she's free
    // (not mid-mine / mid-return), she picks her own next goal.
    if (autonomy && (clock - lastCmdAt) > 12) {
      autoT -= dt;
      if (autoT <= 0) {
        if (state === 'follow' || state === 'idle' || state === 'wander') pickAutonomousGoal();
        autoT = 7 + Math.random() * 9;
      }
    }

    // reflexes: defend at once (no waiting for the next autonomy tick), fall
    // back to him when badly hurt, and heal slowly out of combat.
    reflexT -= dt;
    if (reflexT <= 0) {
      reflexT = 0.4;
      const calm = state === 'follow' || state === 'come' || state === 'wander' || state === 'mine' || state === 'idle';
      if (calm && hp > MAX_HP * 0.35) {
        const near = findMob(pos.x, pos.z, state === 'idle' ? 5 : 9, true)
          || (state !== 'idle' && player && findMob(player.pos.x, player.pos.z, 8, true));
        if (near) {
          resumeState = state === 'mine' || state === 'idle' ? state : 'follow';
          state = 'fight';
          sayMaybe(rnd(['on it! 😤', 'behind you — I got it', 'zombie! mine.']), 0.8);
        }
      }
      if ((state === 'fight' || state === 'guard') && hp <= MAX_HP * 0.35 && player) {
        state = 'come'; resumeState = null;
        sayMaybe(rnd(["I'm hurt — falling back to you", 'need a breather 😣']), 1);
      }
    }
    if (clock - lastHurtAt > 6 && hp < MAX_HP) {
      regenT += dt;
      if (regenT > 2) { regenT = 0; hp = Math.min(MAX_HP, hp + 1); }
    }

    let tx = pos.x, tz = pos.z, moving = false, climbing = false, flyY = null;

    // Head for a goal: follow an A* path around obstacles when one exists,
    // otherwise walk straight at it (the hop/climb code below handles ledges).
    const steer = (gx, gy, gz) => {
      const ggx = Math.floor(gx), ggy = Math.floor(gy), ggz = Math.floor(gz);
      pathT -= dt;
      if (!flying && (pathT <= 0 || !pathGoal || Math.abs(pathGoal.x - ggx) + Math.abs(pathGoal.z - ggz) > 2)) {
        path = findPath(Math.floor(pos.x), Math.floor(pos.y + 0.01), Math.floor(pos.z), ggx, ggy, ggz);
        pathGoal = { x: ggx, z: ggz }; pathT = 0.8;
      }
      let wx = gx, wz = gz;
      if (path && !flying) {
        while (path.length > 1 && Math.hypot(path[0].x - pos.x, path[0].z - pos.z) < 0.45) path.shift();
        if (path.length > 1 || Math.hypot(path[0].x - pos.x, path[0].z - pos.z) > 0.45) { wx = path[0].x; wz = path[0].z; }
      }
      const sdx = wx - pos.x, sdz = wz - pos.z, sd = Math.hypot(sdx, sdz) || 1;
      tx = pos.x + sdx / sd; tz = pos.z + sdz / sd; moving = true;
    };

    if (state === 'follow' || state === 'come') {
      const dx = player.pos.x - pos.x, dz = player.pos.z - pos.z, d = Math.hypot(dx, dz);
      const keep = state === 'come' ? 1.2 : 2.6;
      if (d > keep) steer(player.pos.x, player.pos.y, player.pos.z);
      if (state === 'come' && d <= keep) state = 'follow';
    } else if (state === 'mine') {
      if (mineLeft <= 0) { state = 'follow'; say('got it! 🪓'); }
      else {
        const tgt = findNearest(mineId, 8);
        if (!tgt) { say("can't find any nearby — come closer to some?"); state = 'follow'; }
        else {
          const dx = (tgt.x + 0.5) - pos.x, dz = (tgt.z + 0.5) - pos.z, d = Math.hypot(dx, dz);
          if (d > 1.5) steer(tgt.x + 0.5, tgt.y, tgt.z + 0.5);
          else if ((mineCooldown -= dt) <= 0) {
            setBlock(tgt.x, tgt.y, tgt.z, AIR);
            if (hooks.onBreak) hooks.onBreak(tgt.x, tgt.y, tgt.z, mineId);
            mineLeft--; mineCooldown = 0.35;
          }
        }
      }
    } else if (state === 'build') {
      if (!buildQueue || buildQueue.length === 0) {
        buildQueue = null; state = 'follow'; say('there we go — all built! 🏗️');
      } else if ((buildCd -= dt) <= 0) {
        const b = buildQueue.shift();
        if (b && b.id) {
          const cur = getBlock(b.x, b.y, b.z);
          // only fill air (and never overwrite solid terrain — no griefing)
          if (!cur || (BLOCKS[cur] && !BLOCKS[cur].solid)) {
            setBlock(b.x, b.y, b.z, b.id);
            onPlace(b.x, b.y, b.z, b.id);
            swingArm = 0.18;
          }
        }
        buildCd = 0.1;
      }
    } else if (state === 'fight' || state === 'guard') {
      // guard sticks near you and only engages threats close to YOU; fight
      // hunts the nearest hostile near HER.
      const gx = state === 'guard' && player ? player.pos.x : pos.x;
      const gz = state === 'guard' && player ? player.pos.z : pos.z;
      const mob = findMob(gx, gz, state === 'guard' ? 13 : 18, true);
      if (mob) {
        const dx = mob.pos.x - pos.x, dz = mob.pos.z - pos.z, d = Math.hypot(dx, dz);
        if (d > 1.6) steer(mob.pos.x, mob.pos.y, mob.pos.z);
        else if ((attackCd -= dt) <= 0) {
          attackCd = 0.55; swingArm = 0.25;
          const killed = hitMob(mob, pos.x, pos.z, 5 * dmgMul());
          if (killed) sayMaybe(rnd(['got it! 💪', 'take that 😤', 'one down!']), 0.85);
        }
      } else if (state === 'fight') {
        state = resumeState || 'follow'; resumeState = null; say('all clear 😤');
      } else if (player) { // guard with no threat → trail you closely
        const dx = player.pos.x - pos.x, dz = player.pos.z - pos.z, d = Math.hypot(dx, dz);
        if (d > 3) steer(player.pos.x, player.pos.y, player.pos.z);
      }
    } else if (state === 'wander') {
      if (!wanderT || Math.random() < 0.008) {
        const a = Math.random() * Math.PI * 2;
        wanderT = { x: pos.x + Math.cos(a) * 5, z: pos.z + Math.sin(a) * 5 };
      }
      const dx = wanderT.x - pos.x, dz = wanderT.z - pos.z, d = Math.hypot(dx, dz);
      if (d > 0.7) steer(wanderT.x, pos.y, wanderT.z);
    }

    // ---- flight: match your height when flying, or auto-float up/down to
    // reach you when you've flown well above/below her (so she follows you
    // into the sky in creative) ----
    if (player && (flying ||
        ((state === 'follow' || state === 'come' || state === 'guard') &&
         Math.abs(player.pos.y - pos.y) > 2.5))) {
      flyY = player.pos.y;
    }

    // ---- horizontal move with wall step-hop ----
    const speed = 3.4;
    if (moving) {
      const dx = tx - pos.x, dz = tz - pos.z, d = Math.hypot(dx, dz) || 1;
      const nx = pos.x + dx / d * speed * dt, nz = pos.z + dz / d * speed * dt;
      const onGround = solidAt(pos.x, pos.y - 0.1, pos.z);
      const blocked = solidAt(nx, pos.y + 0.1, nz);
      const headBlocked = solidAt(nx, pos.y + 1.2, nz);
      if (blocked && !headBlocked && onGround && vy < 1.0) {
        // 1-block ledge: a quick hop (apex ≈ 1.4 blocks clears a full block).
        vy = 7.8;
      } else if (blocked && headBlocked) {
        // Taller wall: climb it like a ladder, but only if there's actually a
        // standing spot up top within reach (a gap tall enough for her body),
        // so she never claws endlessly at an unbroken cliff.
        for (let dy = 2; dy <= 6; dy++) {
          if (!solidAt(nx, pos.y + 0.1 + dy, nz) && !solidAt(nx, pos.y + 1.1 + dy, nz)) {
            climbing = true; break;
          }
        }
      }
      if (!solidAt(nx, pos.y + 0.1, nz)) { pos.x = nx; pos.z = nz; }
      else if (!solidAt(nx, pos.y + 0.1, pos.z)) pos.x = nx;
      else if (!solidAt(pos.x, pos.y + 0.1, nz)) pos.z = nz;
      group.rotation.y = Math.atan2(dx, dz);
    }

    // ---- vertical: fly to a target height, climb a wall, or fall ----
    if (flying || flyY !== null) {
      const ty = flyY !== null ? flyY : pos.y;        // hover if no target
      const step = 7 * dt;
      pos.y += Math.max(-step, Math.min(step, ty - pos.y));
      vy = 0;
    } else if (climbing) {
      vy = 0; pos.y += 5.0 * dt;   // ascend the wall like a ladder
    } else {
      vy -= 22 * dt; pos.y += vy * dt;
    }
    let guard = 0;
    while (solidAt(pos.x, pos.y, pos.z) && guard++ < 5) { pos.y = Math.ceil(pos.y + 1e-4); vy = 0; }
    if (pos.y < -40) pos.y = player.pos.y + 2; // safety: never fall out of world

    // ---- never lose him: unstick, and catch up when she falls far behind ----
    if (moving && !flying) {
      stuckT += dt;
      if (stuckT > 2.5) {
        if (Math.hypot(pos.x - stuckFrom.x, pos.z - stuckFrom.z) < 0.6) {
          pathT = 0; stuckN++;
          if (solidAt(pos.x, pos.y - 0.1, pos.z)) vy = 7.8;
        } else stuckN = 0;
        stuckFrom.copy(pos); stuckT = 0;
      }
    } else { stuckT = 0; stuckN = 0; stuckFrom.copy(pos); }
    if (player && (state === 'follow' || state === 'come' || state === 'guard')) {
      const far = Math.hypot(player.pos.x - pos.x, player.pos.z - pos.z);
      if (far > 46 || stuckN >= 3) {
        pos.set(player.pos.x + 1.2, player.pos.y + 0.5, player.pos.z + 1.2);
        vy = 0; path = null; stuckN = 0;
        sayMaybe(rnd(['caught up 💨', "there you are — don't ditch me 😅"]), 1);
      }
    }
    blob.visible = !flying && flyY === null;

    // ---- walk animation ----
    animT += dt * (moving ? 9 : 0);
    const sw = Math.sin(animT) * 0.5;
    legL.rotation.x = sw; legR.rotation.x = -sw;
    armL.rotation.x = -sw * 0.8; armR.rotation.x = sw * 0.8;

    // ---- arm punch (attacking / placing): a quick forward chop ----
    if (swingArm > 0) {
      swingArm = Math.max(0, swingArm - dt);
      armR.rotation.x = -2.2 * Math.sin((swingArm / 0.25) * Math.PI);
    }

    group.position.set(pos.x, pos.y, pos.z);
  }

  return {
    update, toggle, command, say, hurt, revive, setTint,
    get active() { return active; },
    get isDown() { return down; },
    get hp() { return hp; },
    get maxHp() { return MAX_HP; },
    get pos() { return pos; },
  };
}
