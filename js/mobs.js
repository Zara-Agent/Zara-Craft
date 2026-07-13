import * as THREE from 'three';
import { getBlock, isSolid, heightAt, biomeAt } from './world.js';
import { WORLD_H } from './config.js';

// Creatures that share the player's voxel-AABB physics. By day, passive fauna
// (pigs / cows / chickens) wander. At night the survival director hands us a
// "threat" describing the wave — how many hostiles, how tough, which kinds —
// and they hunt whichever is closer, you or Zara. Everything is local.

const GRAVITY = 26;
const MAX_MOBS = 26;
const DESPAWN_DIST = 64;
const ARROW_SPEED = 22;

// speed/hp are the night-1 baseline; the director scales them up per night.
const TYPES = {
  pig:      { w: 0.9, h: 0.9, maxHp: 10, speed: 1.6, hostile: false },
  cow:      { w: 0.9, h: 1.1, maxHp: 12, speed: 1.5, hostile: false },
  chicken:  { w: 0.5, h: 0.6, maxHp: 6,  speed: 1.8, hostile: false },
  zombie:   { w: 0.6, h: 1.9, maxHp: 20, speed: 2.7, hostile: true, dmg: 4 },
  spider:   { w: 1.1, h: 0.7, maxHp: 16, speed: 3.7, hostile: true, dmg: 3, climb: true },
  skeleton: { w: 0.6, h: 1.9, maxHp: 16, speed: 2.5, hostile: true, dmg: 3, ranged: true },
  brute:    { w: 1.0, h: 2.4, maxHp: 60, speed: 1.9, hostile: true, dmg: 8 },
  bomber:   { w: 0.7, h: 1.7, maxHp: 14, speed: 3.1, hostile: true, dmg: 0, bomb: true },
};
const PASSIVE = ['pig', 'cow', 'chicken'];

// A coloured box that remembers its base colour, so we can flash it red on hit.
function box(w, h, d, color, shade = 1) {
  const base = new THREE.Color(color).multiplyScalar(shade);
  const mat = new THREE.MeshBasicMaterial({ color: base.clone() });
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.userData.base = base;
  return m;
}

// A limb that pivots from its top joint so it can swing while walking.
function limb(w, h, d, color, shade, px, py, pz) {
  const grp = new THREE.Group();
  grp.position.set(px, py, pz);
  const m = box(w, h, d, color, shade);
  m.position.y = -h / 2;
  grp.add(m);
  return grp;
}

function buildModel(type) {
  const g = new THREE.Group();
  const legs = [];
  const arms = [];

  if (type === 'pig') {
    const PINK = 0xf2a6b3, PINK_D = 0xe089a0, SNOUT = 0xd9788f, HOOF = 0x6b3b46;
    const body = box(0.62, 0.56, 1.0, PINK);  body.position.set(0, 0.58, 0.04);
    const head = box(0.5, 0.48, 0.44, PINK);  head.position.set(0, 0.62, -0.62);
    const snout = box(0.28, 0.22, 0.12, SNOUT); snout.position.set(0, 0.54, -0.88);
    g.add(body, head, snout);
    for (const dx of [-0.06, 0.06]) { const n = box(0.05, 0.07, 0.03, 0x7a3b4a); n.position.set(dx, 0.54, -0.945); g.add(n); }
    for (const dx of [-0.14, 0.14]) { const e = box(0.08, 0.1, 0.03, 0x1b1014); e.position.set(dx, 0.7, -0.845); g.add(e); }
    for (const dx of [-0.17, 0.17]) { const ear = box(0.14, 0.14, 0.06, PINK_D); ear.position.set(dx, 0.9, -0.5); ear.rotation.x = -0.3; g.add(ear); }
    for (const [dx, dz] of [[-0.2, -0.32], [0.2, -0.32], [-0.2, 0.34], [0.2, 0.34]]) {
      const l = limb(0.18, 0.34, 0.18, HOOF, 1, dx, 0.34, dz); legs.push(l); g.add(l);
    }
  } else if (type === 'cow') {
    const HIDE = 0x4a3526, WHITE = 0xe8e4dc, HOOF = 0x2a2020, HORN = 0xd8cfae;
    const body = box(0.7, 0.66, 1.14, HIDE); body.position.set(0, 0.72, 0.02);
    const patch = box(0.72, 0.4, 0.5, WHITE); patch.position.set(0, 0.72, 0.28);
    const head = box(0.5, 0.5, 0.46, HIDE); head.position.set(0, 0.78, -0.74);
    const muzzle = box(0.36, 0.26, 0.1, 0xb59d86); muzzle.position.set(0, 0.66, -0.98);
    g.add(body, patch, head, muzzle);
    for (const dx of [-0.16, 0.16]) { const e = box(0.09, 0.11, 0.03, 0x120e0a); e.position.set(dx, 0.88, -0.955); g.add(e); }
    for (const dx of [-0.2, 0.2]) { const hn = box(0.08, 0.08, 0.16, HORN); hn.position.set(dx, 1.02, -0.7); g.add(hn); }
    for (const [dx, dz] of [[-0.24, -0.38], [0.24, -0.38], [-0.24, 0.4], [0.24, 0.4]]) {
      const l = limb(0.2, 0.44, 0.2, HOOF, 1, dx, 0.46, dz); legs.push(l); g.add(l);
    }
  } else if (type === 'chicken') {
    const WHITE = 0xf2f2ee, BEAK = 0xf2b21e, COMB = 0xd23b2b, FOOT = 0xe0a020;
    const body = box(0.34, 0.36, 0.5, WHITE); body.position.set(0, 0.4, 0.02);
    const head = box(0.26, 0.26, 0.24, WHITE); head.position.set(0, 0.66, -0.2);
    const beak = box(0.12, 0.1, 0.14, BEAK); beak.position.set(0, 0.62, -0.38);
    const comb = box(0.08, 0.1, 0.2, COMB); comb.position.set(0, 0.82, -0.18);
    g.add(body, head, beak, comb);
    for (const dx of [-0.09, 0.09]) { const e = box(0.06, 0.07, 0.03, 0x120e0a); e.position.set(dx, 0.68, -0.32); g.add(e); }
    for (const dx of [-0.24, 0.24]) { const wg = box(0.06, 0.28, 0.4, WHITE); wg.position.set(dx, 0.4, 0.02); g.add(wg); }
    for (const dx of [-0.08, 0.08]) { const l = limb(0.05, 0.2, 0.05, FOOT, 1, dx, 0.22, 0.02); legs.push(l); g.add(l); }
  } else if (type === 'spider') {
    const BODY = 0x2a2230, LEGC = 0x171018, EYE = 0xd23b2b;
    const abd = box(0.9, 0.6, 0.9, BODY); abd.position.set(0, 0.5, 0.35);
    const head = box(0.55, 0.5, 0.5, BODY); head.position.set(0, 0.48, -0.45);
    g.add(abd, head);
    for (const [dx, dy] of [[-0.14, 0.55], [0.14, 0.55], [-0.16, 0.4], [0.16, 0.4]]) {
      const e = box(0.1, 0.1, 0.03, EYE); e.position.set(dx, dy, -0.7); g.add(e);
    }
    // 8 legs (4 a side), splayed out; grouped so they can twitch while walking
    for (let side = 0; side < 2; side++) {
      const sx = side ? 1 : -1;
      for (let i = 0; i < 4; i++) {
        const l = limb(0.62, 0.09, 0.09, LEGC, 1, sx * 0.42, 0.5, -0.25 + i * 0.28);
        l.rotation.z = sx * 1.0; l.children[0].position.set(sx * 0.3, -0.02, 0);
        legs.push(l); g.add(l);
      }
    }
  } else if (type === 'skeleton') {
    const BONE = 0xdad6c8, BONE_D = 0xb8b3a2, RIB = 0xcac6b6;
    const body = box(0.4, 0.6, 0.24, RIB); body.position.y = 1.18;
    const head = box(0.48, 0.48, 0.46, BONE); head.position.set(0, 1.72, 0);
    g.add(body, head);
    for (const dx of [-0.12, 0.12]) { const e = box(0.11, 0.1, 0.03, 0x101012); e.position.set(dx, 1.76, -0.235); g.add(e); }
    for (const dx of [-0.3, 0.3]) { const a = limb(0.14, 0.6, 0.14, BONE_D, 1, dx, 1.45, -0.02); a.rotation.x = -1.3; arms.push(a); g.add(a); }
    for (const dx of [-0.11, 0.11]) { const l = limb(0.15, 0.82, 0.16, BONE_D, 1, dx, 0.82, 0); legs.push(l); g.add(l); }
  } else if (type === 'brute') {
    const SKIN = 0x3f6b2f, SKIN_D = 0x355a28, SHIRT = 0x2a1f1a, PANTS = 0x241f2e, EYE = 0xff5a2a;
    const body = box(0.9, 0.9, 0.5, SHIRT); body.position.y = 1.5;
    const head = box(0.62, 0.6, 0.6, SKIN);  head.position.set(0, 2.25, 0);
    g.add(body, head);
    for (const dx of [-0.16, 0.16]) { const e = box(0.14, 0.12, 0.03, EYE); e.position.set(dx, 2.3, -0.31); g.add(e); }
    for (const dx of [-0.58, 0.58]) { const a = limb(0.26, 0.9, 0.3, SKIN_D, 1, dx, 1.9, -0.04); a.rotation.x = -1.3; arms.push(a); g.add(a); }
    for (const dx of [-0.2, 0.2]) { const l = limb(0.34, 1.05, 0.36, PANTS, 1, dx, 1.05, 0); legs.push(l); g.add(l); }
  } else { // bomber (creeper-like)
    const SKIN = 0x5fae4a, SKIN_D = 0x4e9a3c, FACE = 0x101510;
    const body = box(0.5, 1.0, 0.4, SKIN); body.position.y = 1.0;
    const head = box(0.5, 0.5, 0.5, SKIN); head.position.set(0, 1.72, 0);
    g.add(body, head);
    const mouth = box(0.2, 0.24, 0.03, FACE); mouth.position.set(0, 1.58, -0.255); g.add(mouth);
    for (const dx of [-0.12, 0.12]) { const e = box(0.14, 0.14, 0.03, FACE); e.position.set(dx, 1.82, -0.255); g.add(e); }
    for (const [dx, dz] of [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]]) {
      const l = limb(0.22, 0.42, 0.22, SKIN_D, 1, dx, 0.42, dz); legs.push(l); g.add(l);
    }
  }
  return { group: g, legs, arms };
}

function makeHealthBar() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 8;
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  spr.scale.set(1.0, 0.125, 1);
  function draw(frac) {
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 64, 8);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 64, 8);
    ctx.fillStyle = '#c0392b'; ctx.fillRect(1, 1, 62, 6);
    ctx.fillStyle = '#2ecc40'; ctx.fillRect(1, 1, Math.round(62 * Math.max(0, frac)), 6);
    tex.needsUpdate = true;
  }
  draw(1);
  return { sprite: spr, draw };
}

export function createMobs(scene) {
  const mobs = [];
  const arrows = [];
  let spawnTimer = 0;
  const arrowGeo = new THREE.BoxGeometry(0.08, 0.08, 0.5);
  const arrowMat = new THREE.MeshBasicMaterial({ color: 0xdad6c8 });

  function aabb(pos, w, h) {
    const hw = w / 2;
    return { minX: pos.x - hw, maxX: pos.x + hw, minY: pos.y, maxY: pos.y + h, minZ: pos.z - hw, maxZ: pos.z + hw };
  }
  function collides(pos, w, h) {
    const a = aabb(pos, w, h);
    for (let y = Math.floor(a.minY); y <= Math.floor(a.maxY); y++)
      for (let z = Math.floor(a.minZ); z <= Math.floor(a.maxZ); z++)
        for (let x = Math.floor(a.minX); x <= Math.floor(a.maxX); x++)
          if (isSolid(getBlock(x, y, z))) return true;
    return false;
  }
  function moveAxis(mob, axis, amount) {
    if (amount === 0) return false;
    const prev = mob.pos[axis];
    mob.pos[axis] += amount;
    if (!collides(mob.pos, mob.w, mob.h)) return false;
    mob.pos[axis] = prev;
    const step = Math.sign(amount) * 0.05;
    let moved = 0;
    while (Math.abs(moved + step) <= Math.abs(amount)) {
      mob.pos[axis] += step;
      if (collides(mob.pos, mob.w, mob.h)) { mob.pos[axis] -= step; break; }
      moved += step;
    }
    return true;
  }

  function spawn(type, x, y, z, mul) {
    const def = TYPES[type];
    const model = buildModel(type);
    const group = model.group;
    const hpMul = (mul && mul.hpMul) || 1;
    const speedMul = (mul && mul.speedMul) || 1;
    const maxHp = Math.round(def.maxHp * hpMul);
    const hb = makeHealthBar();
    hb.sprite.position.y = def.h + 0.35;
    group.add(hb.sprite);
    scene.add(group);
    const skin = [];
    group.traverse(o => { if (o.isMesh && o.userData.base) skin.push(o); });
    mobs.push({
      type, w: def.w, h: def.h, hostile: def.hostile, speed: def.speed * speedMul,
      dmg: def.dmg || 4, ranged: !!def.ranged, climb: !!def.climb, bomb: !!def.bomb,
      hp: maxHp, maxHp,
      pos: new THREE.Vector3(x, y, z), vel: new THREE.Vector3(),
      yaw: Math.random() * Math.PI * 2, onGround: false,
      wanderTimer: 0, wanderYaw: Math.random() * Math.PI * 2, moving: false,
      attackCd: 0, shootCd: 1 + Math.random(), fuseT: 0, hurtT: 0, group, hb,
      legs: model.legs, arms: model.arms, skin, walkPhase: Math.random() * 6.28,
    });
  }

  function surfaceSpawnY(x, z) {
    let y = heightAt(x, z) + 1;
    y = Math.min(y, WORLD_H - 3);
    if (isSolid(getBlock(x, y, z)) || isSolid(getBlock(x, y + 1, z))) return null;
    if (!isSolid(getBlock(x, y - 1, z))) return null;
    return y;
  }

  // Pick a hostile type from the wave bag, nudged by the local biome.
  function pickHostile(threat, biome) {
    const bag = threat.types;
    let t = bag[Math.floor(Math.random() * bag.length)];
    if (biome === 'jungle' && bag.includes('spider') && Math.random() < 0.5) t = 'spider';
    else if (biome === 'swamp' && bag.includes('zombie') && Math.random() < 0.5) t = 'zombie';
    return t;
  }

  function trySpawn(player, env) {
    if (mobs.length >= MAX_MOBS) return;
    const ang = Math.random() * Math.PI * 2;
    const r = 16 + Math.random() * 18;
    const x = Math.floor(player.pos.x + Math.cos(ang) * r);
    const z = Math.floor(player.pos.z + Math.sin(ang) * r);
    const y = surfaceSpawnY(x, z);
    if (y == null) return;
    const biome = biomeAt(x, z);
    const hostileCount = mobs.filter(m => m.hostile).length;
    const passiveCount = mobs.length - hostileCount;

    if (env.threat) {
      // open, exposed biomes muster slightly larger night crowds
      const capBonus = (biome === 'desert' || biome === 'savanna') ? 3 : 0;
      if (hostileCount >= env.threat.hostileCap + capBonus) return;
      spawn(pickHostile(env.threat, biome), x + 0.5, y, z + 0.5,
            { hpMul: env.threat.hpMul, speedMul: env.threat.speedMul });
    } else {
      if (passiveCount >= 6) return;
      const t = PASSIVE[Math.floor(Math.random() * PASSIVE.length)];
      spawn(t, x + 0.5, y, z + 0.5);
    }
  }

  function removeMob(i) {
    const m = mobs[i];
    scene.remove(m.group);
    m.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    });
    mobs.splice(i, 1);
  }

  function damageMob(mob, dmg, fromX, fromZ) {
    mob.hp -= dmg;
    mob.hurtT = 0.25;
    const dx = mob.pos.x - fromX, dz = mob.pos.z - fromZ;
    const len = Math.hypot(dx, dz) || 1;
    mob.vel.x += (dx / len) * 6;
    mob.vel.z += (dz / len) * 6;
    mob.vel.y = Math.max(mob.vel.y, 4);
    if (mob.hostile) mob.aggro = true;
    mob.hb.draw(mob.hp / mob.maxHp);
    if (mob.hp <= 0) {
      const idx = mobs.indexOf(mob);
      if (idx >= 0) removeMob(idx);
      return true;
    }
    return false;
  }

  function pickMob(origin, dir, maxDist) {
    let best = null, bestT = maxDist;
    for (const mob of mobs) {
      const a = aabb(mob.pos, mob.w + 0.2, mob.h);
      let tmin = 0, tmax = bestT, hit = true;
      for (const ax of ['x', 'y', 'z']) {
        const lo = (a['min' + ax.toUpperCase()] - origin[ax]) / dir[ax];
        const hi = (a['max' + ax.toUpperCase()] - origin[ax]) / dir[ax];
        const t1 = Math.min(lo, hi), t2 = Math.max(lo, hi);
        tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
        if (tmin > tmax) { hit = false; break; }
      }
      if (hit && tmin >= 0 && tmin < bestT) { bestT = tmin; best = mob; }
    }
    return best ? { mob: best, dist: bestT } : null;
  }

  // Fire an arrow from `mob` toward a target point.
  function shootArrow(mob, tx, ty, tz) {
    const ox = mob.pos.x, oy = mob.pos.y + mob.h * 0.8, oz = mob.pos.z;
    const dx = tx - ox, dy = (ty + 0.9) - oy, dz = tz - oz;
    const len = Math.hypot(dx, dy, dz) || 1;
    const mesh = new THREE.Mesh(arrowGeo, arrowMat);
    scene.add(mesh);
    arrows.push({
      mesh, life: 3,
      pos: new THREE.Vector3(ox, oy, oz),
      vel: new THREE.Vector3(dx / len, dy / len, dz / len).multiplyScalar(ARROW_SPEED),
    });
  }

  function removeArrow(i) {
    scene.remove(arrows[i].mesh);
    arrows.splice(i, 1);
  }

  function updateArrows(dt, player, zara, hurtPlayer) {
    for (let i = arrows.length - 1; i >= 0; i--) {
      const a = arrows[i];
      a.vel.y -= 8 * dt; // gentle drop
      a.pos.addScaledVector(a.vel, dt);
      a.mesh.position.copy(a.pos);
      a.mesh.lookAt(a.pos.x + a.vel.x, a.pos.y + a.vel.y, a.pos.z + a.vel.z);
      a.life -= dt;
      // hit the player? (torso point ~0.9 above feet)
      const pdx = a.pos.x - player.pos.x, pdy = a.pos.y - (player.pos.y + 0.9), pdz = a.pos.z - player.pos.z;
      if (pdx * pdx + pdy * pdy + pdz * pdz < 0.7) {
        hurtPlayer(4, a.pos.x, a.pos.z); removeArrow(i); continue;
      }
      if (zara && zara.active && !zara.isDown) {
        const zdx = a.pos.x - zara.pos.x, zdy = a.pos.y - (zara.pos.y + 0.9), zdz = a.pos.z - zara.pos.z;
        if (zdx * zdx + zdy * zdy + zdz * zdz < 0.7) { zara.hurt(3); removeArrow(i); continue; }
      }
      if (a.life <= 0 || isSolid(getBlock(Math.floor(a.pos.x), Math.floor(a.pos.y), Math.floor(a.pos.z))) || a.pos.y < -20) {
        removeArrow(i);
      }
    }
  }

  return {
    mobs,
    pickMob,
    damageMob,
    count: () => mobs.length,
    clear() { while (mobs.length) removeMob(0); while (arrows.length) removeArrow(0); },

    // env: { threat: <wave|null>, zara: { active, isDown, pos, hurt } | null }
    update(dt, player, env, hurtPlayer) {
      env = env || {};
      const threat = env.threat || null;
      const zara = env.zara || null;
      const isNight = !!threat;
      const zaraOk = zara && zara.active && !zara.isDown;

      updateArrows(dt, player, zara, hurtPlayer);

      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawnTimer = threat ? threat.interval : 1.6;
        trySpawn(player, env);
      }

      for (let i = mobs.length - 1; i >= 0; i--) {
        const mob = mobs[i];
        const distToPlayer = mob.pos.distanceTo(player.pos);

        // Despawn far mobs, and hostiles caught out in daylight.
        if (distToPlayer > DESPAWN_DIST || (mob.hostile && !isNight && !mob.aggro)) {
          removeMob(i);
          continue;
        }

        // --- pick a target: player, or Zara if she's the closer prey ---
        let target = player.pos, distToTarget = distToPlayer;
        if (mob.hostile && zaraOk) {
          const dz = mob.pos.distanceTo(zara.pos);
          if (dz < distToTarget) { target = zara.pos; distToTarget = dz; }
        }
        const targetIsZara = target !== player.pos;

        // --- movement ---
        let speed = mob.speed;
        mob.moving = true;
        if (mob.hostile && (distToPlayer < 20 || mob.aggro)) {
          mob.yaw = Math.atan2(target.x - mob.pos.x, target.z - mob.pos.z);
          // Skeletons kite: back off if the target gets too close.
          if (mob.ranged && distToTarget < 5) mob.yaw += Math.PI;
          else if (mob.ranged && distToTarget < 9) mob.moving = false;
        } else {
          mob.wanderTimer -= dt;
          if (mob.wanderTimer <= 0) {
            mob.wanderTimer = 2 + Math.random() * 3;
            mob.wanderYaw = Math.random() * Math.PI * 2;
            mob.moving = Math.random() < 0.7;
          }
          mob.yaw = mob.wanderYaw;
          speed *= 0.6;
        }

        const fwdX = Math.sin(mob.yaw), fwdZ = Math.cos(mob.yaw);
        mob.vel.x = mob.moving ? fwdX * speed : mob.vel.x * 0.6;
        mob.vel.z = mob.moving ? fwdZ * speed : mob.vel.z * 0.6;

        mob.vel.y -= GRAVITY * dt;
        mob.vel.y = Math.max(mob.vel.y, -50);

        const hitX = moveAxis(mob, 'x', mob.vel.x * dt);
        const hitZ = moveAxis(mob, 'z', mob.vel.z * dt);
        const hitY = moveAxis(mob, 'y', mob.vel.y * dt);
        if (hitY) {
          if (mob.vel.y < 0) mob.onGround = true;
          mob.vel.y = 0;
        } else if (mob.vel.y < -0.1) {
          mob.onGround = false;
        }
        // Step/climb: spiders hop eagerly (scale walls), others do a 1-block step.
        if ((hitX || hitZ) && mob.onGround && mob.moving) {
          mob.vel.y = mob.climb ? 9.5 : 7.5; mob.onGround = false;
        }
        if (mob.pos.y < -20) { removeMob(i); continue; }

        // --- attacks ---
        mob.attackCd -= dt;
        mob.shootCd -= dt;
        const hurtTarget = (dmg) => {
          if (targetIsZara && zaraOk) zara.hurt(dmg);
          else hurtPlayer(dmg, mob.pos.x, mob.pos.z);
        };

        if (mob.bomb) {
          // Bomber: rush in, light a fuse when adjacent, then blast an area.
          if (distToTarget < 2.2) {
            mob.fuseT += dt;
            if (mob.fuseT > 0.9) {
              // area damage to whoever is close (player and/or Zara)
              const pd = mob.pos.distanceTo(player.pos);
              if (pd < 3.2) hurtPlayer(Math.round(12 * (1 - pd / 3.2)) + 2);
              if (zaraOk) { const zd = mob.pos.distanceTo(zara.pos); if (zd < 3.2) zara.hurt(Math.round(10 * (1 - zd / 3.2)) + 2); }
              removeMob(i);
              continue;
            }
          } else {
            mob.fuseT = Math.max(0, mob.fuseT - dt);
          }
        } else if (mob.ranged) {
          if (distToTarget < 14 && mob.shootCd <= 0) {
            mob.shootCd = 1.6 + Math.random() * 0.8;
            shootArrow(mob, target.x, target.y, target.z);
          }
        } else if (mob.hostile && distToTarget < 1.6 && mob.attackCd <= 0) {
          mob.attackCd = 1.0;
          hurtTarget(mob.dmg);
        }

        // --- visuals ---
        mob.group.position.copy(mob.pos);
        mob.group.rotation.y = mob.yaw;

        const hSpeed = Math.hypot(mob.vel.x, mob.vel.z);
        if (mob.moving && hSpeed > 0.3 && mob.onGround) {
          mob.walkPhase += dt * (6 + hSpeed * 1.5);
        }
        const swing = (mob.moving && mob.onGround) ? Math.sin(mob.walkPhase) * (mob.type === 'spider' ? 0.25 : 0.6) : 0;
        for (let li = 0; li < mob.legs.length; li++) {
          mob.legs[li].rotation.x = (li % 2 === 0 ? swing : -swing);
        }
        for (const a of mob.arms) {
          a.rotation.x = -1.3 + Math.sin(mob.walkPhase) * 0.12;
        }

        // Hit / fuse feedback: flash the whole body.
        if (mob.hurtT > 0) {
          mob.hurtT -= dt;
          for (const m of mob.skin) m.material.color.setRGB(1, 0.25, 0.2);
          mob.group.scale.setScalar(1.12);
        } else if (mob.bomb && mob.fuseT > 0) {
          const f = Math.min(1, mob.fuseT / 0.9);
          const blink = (Math.sin(mob.fuseT * 30) * 0.5 + 0.5) * f;
          for (const m of mob.skin) m.material.color.copy(m.userData.base).lerp(new THREE.Color(1, 1, 1), blink);
          mob.group.scale.setScalar(1 + f * 0.25);
        } else if (mob.wasHurt || mob.wasFusing) {
          for (const m of mob.skin) m.material.color.copy(m.userData.base);
          mob.group.scale.setScalar(1);
        }
        mob.wasHurt = mob.hurtT > 0;
        mob.wasFusing = mob.bomb && mob.fuseT > 0;
      }
    },
  };
}
