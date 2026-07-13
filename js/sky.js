import * as THREE from 'three';
import { SEED, WORLD_H } from './config.js';
import { mulberry32, smoothstep, clamp } from './noise.js';

// Sky gradient endpoints (zenith = straight up, horizon = eye level)
const DAY_ZENITH = new THREE.Color(0x3f7fd0);
const DAY_HORIZON = new THREE.Color(0xa8d4ee);
const NIGHT_ZENITH = new THREE.Color(0x04060f);
const NIGHT_HORIZON = new THREE.Color(0x101a33);
const DUSK = new THREE.Color(0xff8a4d);

function squareSprite(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, fog: false, depthWrite: false });
  return new THREE.Sprite(mat);
}

export function createSky(scene) {
  // -------------------------------------------------------------------------
  // Gradient sky dome: a camera-following back-side sphere with a tiny shader
  // (zenith→horizon gradient + a dusk band and sun-side glow). One draw call,
  // trivial fragment cost — replaces the old flat single-color background.
  // -------------------------------------------------------------------------
  const domeUniforms = {
    zenith: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() },
    dusk: { value: DUSK },
    sunDir: { value: new THREE.Vector3(1, 0, 0) },
    glow: { value: 0 },
  };
  const domeMat = new THREE.ShaderMaterial({
    uniforms: domeUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 zenith; uniform vec3 horizon; uniform vec3 dusk;
      uniform vec3 sunDir; uniform float glow;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        float t = pow(1.0 - h, 1.7);                    // horizon weight
        vec3 col = mix(zenith, horizon, t);
        float sunAmt = pow(max(dot(d, sunDir), 0.0), 6.0);
        col = mix(col, dusk, glow * t * 0.7);           // dusk band on the horizon
        col += dusk * sunAmt * glow * 0.55;             // extra glow around the sun
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(700, 24, 12), domeMat);
  dome.frustumCulled = false;
  scene.add(dome);

  // Sun: soft warm glow behind a crisp square core (kept pixel-y, just nicer)
  const sun = squareSprite(96, (ctx, size) => {
    const c = size / 2;
    const g = ctx.createRadialGradient(c, c, 6, c, c, c);
    g.addColorStop(0, 'rgba(255, 244, 180, 0.95)');
    g.addColorStop(0.35, 'rgba(255, 220, 130, 0.35)');
    g.addColorStop(1, 'rgba(255, 200, 100, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#fdf2a0';
    ctx.fillRect(c - 17, c - 17, 34, 34);
  });
  sun.scale.set(70, 70, 1);
  scene.add(sun);

  const moon = squareSprite(64, (ctx) => {
    ctx.fillStyle = '#e8e8f0';
    ctx.fillRect(20, 20, 24, 24);
    ctx.fillStyle = '#c9c9d6';
    ctx.fillRect(26, 24, 5, 5);
    ctx.fillRect(34, 33, 4, 4);
  });
  moon.scale.set(38, 38, 1);
  scene.add(moon);

  // Stars: two fixed shells of points around the camera (bright + faint layer
  // for depth), fading in at night
  const rand = mulberry32(SEED ^ 0x57A125);
  function makeStars(count, size, maxOpacity) {
    const pos = [];
    while (pos.length < count * 3) {
      const x = rand() * 2 - 1, y = rand() * 2 - 1, z = rand() * 2 - 1;
      const len = Math.hypot(x, y, z);
      if (len < 0.2 || len > 1 || y / len < -0.1) continue;
      pos.push((x / len) * 600, (y / len) * 600, (z / len) * 600);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      size, sizeAttenuation: false, color: 0xffffff,
      transparent: true, opacity: 0, fog: false, depthWrite: false,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    scene.add(points);
    return { points, mat, maxOpacity };
  }
  const starLayers = [makeStars(400, 2, 0.9), makeStars(500, 1, 0.55)];

  // Clouds: one big translucent plane following the camera. Puffy clusters of
  // overlapping rects instead of scattered specks, so they read as clouds.
  const cc = document.createElement('canvas');
  cc.width = cc.height = 256;
  const cctx = cc.getContext('2d');
  for (let i = 0; i < 14; i++) {
    const px = rand() * 256, py = rand() * 256;
    const puffs = 5 + Math.floor(rand() * 5);
    for (let p = 0; p < puffs; p++) {
      const w = 14 + rand() * 26, h = 6 + rand() * 10;
      cctx.fillStyle = `rgba(255,255,255,${0.55 + rand() * 0.35})`;
      cctx.fillRect(
        (px + (rand() - 0.5) * 44 + 256) % 256,
        (py + (rand() - 0.5) * 20 + 256) % 256,
        w, h
      );
    }
  }
  const cloudTex = new THREE.CanvasTexture(cc);
  cloudTex.wrapS = cloudTex.wrapT = THREE.RepeatWrapping;
  cloudTex.repeat.set(6, 6);
  cloudTex.magFilter = THREE.NearestFilter;
  const cloudMat = new THREE.MeshBasicMaterial({
    map: cloudTex, transparent: true, opacity: 0.5, depthWrite: false,
    side: THREE.DoubleSide, fog: false,
  });
  const clouds = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), cloudMat);
  clouds.rotation.x = -Math.PI / 2;
  clouds.position.y = WORLD_H + 24;
  scene.add(clouds);

  const sunDir = new THREE.Vector3();
  const sky = new THREE.Color();
  let lastCamX = null, lastCamZ = null;

  return {
    // t: time of day in [0,1); 0 = sunrise. Returns lighting info for
    // materials/fog. `sky` is the HORIZON color so the fog blends seamlessly
    // into the dome. `underwater` hides the dome (dense blue fog takes over).
    update(dt, camera, t, underwater = false) {
      const angle = t * Math.PI * 2;
      sunDir.set(Math.cos(angle), Math.sin(angle), 0.35).normalize();
      const dayLight = smoothstep(-0.06, 0.22, sunDir.y);
      const glow = clamp(1 - Math.abs(sunDir.y) * 4, 0, 1) * smoothstep(-0.25, 0.05, sunDir.y);

      // horizon color = fog color (dusk-tinted, like the dome's horizon band)
      sky.lerpColors(NIGHT_HORIZON, DAY_HORIZON, dayLight);
      sky.lerp(DUSK, glow * 0.5);

      dome.visible = !underwater;
      dome.position.copy(camera.position);
      domeUniforms.zenith.value.lerpColors(NIGHT_ZENITH, DAY_ZENITH, dayLight);
      domeUniforms.horizon.value.copy(sky);
      domeUniforms.sunDir.value.copy(sunDir);
      domeUniforms.glow.value = glow;

      sun.position.copy(camera.position).addScaledVector(sunDir, 420);
      sun.material.color.setRGB(1, 1 - glow * 0.25, 1 - glow * 0.45); // redden at dusk
      moon.position.copy(camera.position).addScaledVector(sunDir, -420);
      for (const l of starLayers) {
        l.mat.opacity = (1 - dayLight) * l.maxOpacity;
        l.points.position.copy(camera.position);
        l.points.rotation.z = -angle * 0.5;
      }

      // Clouds track the camera; texture offset compensates so they stay world-fixed
      if (lastCamX !== null) {
        cloudTex.offset.x += (camera.position.x - lastCamX) * (6 / 2000);
        cloudTex.offset.y -= (camera.position.z - lastCamZ) * (6 / 2000);
      }
      lastCamX = camera.position.x; lastCamZ = camera.position.z;
      clouds.position.x = camera.position.x;
      clouds.position.z = camera.position.z;
      cloudTex.offset.x += dt * 0.002; // wind
      cloudMat.opacity = 0.12 + 0.42 * dayLight;

      return { dayLight, sky, glow };
    },
  };
}
