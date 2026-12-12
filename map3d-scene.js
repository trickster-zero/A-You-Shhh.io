/* The base as a 3D miniature: a clifftop fortress over the sea at dusk.
   Pure scene building, no DOM: map3d.js adds the renderer, camera and controls.
   THREE is passed in, so the same code runs in the browser and in a headless preview. */

// Where each building stands, in world units (x east, z south). Matches the 2D map's layout.
// A building added to data/buildings.json without an entry here is placed from its hotspot.
export const PLACES = {
  'central-plaza':     { x: 0,     z: 0.5 },
  'command-office':    { x: 0.4,   z: -9.2 },
  'summoning-chamber': { x: -9.4,  z: -8.4 },
  'armory':            { x: 9.4,   z: -6.6 },
  'dormitories':       { x: 13.2,  z: 0.8 },
  'warehouse':         { x: 6.4,   z: 8.0 },
  'training-yard':     { x: -10.0, z: -0.6 },
  'sunken-cave':       { x: -13.4, z: 9.8 }
};

const PAL = {
  grass: 0x56703a, grass2: 0x667f43, moss: 0x3f5a2c, rock: 0x7d756a, rockDark: 0x5b554e,
  cobble: 0xb5a385, cobbleDark: 0x948468, dirt: 0x9a7a55, timber: 0x6a4730, timberDark: 0x4a3122,
  plaster: 0xd8c7a6, stone: 0x9c9384, stoneLight: 0xb8ae9c, slate: 0x46536a, slateDark: 0x35405a,
  banner: 0x2f4f8f, gold: 0xc9a24a, canvas: 0xe6dcc4, water: 0x245a6c, lamp: 0xffb65c,
  portal: 0x8fd3ff, ember: 0xff8a3a, leaf: [0x3f6b34, 0x4c7a3a, 0x355d2e, 0x5a8442]
};

// Island outline: an irregular ellipse. The wall follows it at WALL of the radius.
const RX = 19, RZ = 14.2, WALL = 0.9;
const rim = t => 1 + 0.045 * Math.sin(3 * t + 1.1) + 0.03 * Math.sin(7 * t + 0.4) + 0.02 * Math.sin(13 * t);
const edge = (t, f = 1) => ({ x: Math.cos(t) * RX * rim(t) * f, z: Math.sin(t) * RZ * rim(t) * f });

function rng(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function buildScene(THREE, buildings = [], { reduceMotion = false, quality = 'high' } = {}) {
  const scene = new THREE.Scene();
  const rand = rng(7);
  const mats = new Map();
  const mat = (color, extra = {}) => {
    const key = `${color}|${JSON.stringify(extra)}`;
    if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.88, metalness: 0, flatShading: true, ...extra }));
    return mats.get(key);
  };
  const glow = (color, intensity = 2) => mat(color, { emissive: color, emissiveIntensity: intensity, roughness: 0.6 });
  const mesh = (geo, material, x = 0, y = 0, z = 0, cast = true) => {
    const m = new THREE.Mesh(geo, material);
    m.position.set(x, y, z);
    m.castShadow = cast; m.receiveShadow = true;
    return m;
  };
  const box = (w, h, d, material, x = 0, y = 0, z = 0) => mesh(new THREE.BoxGeometry(w, h, d), material, x, y + h / 2, z);
  const cyl = (rt, rb, h, seg, material, x = 0, y = 0, z = 0) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), material, x, y + h / 2, z);
  const cone = (r, h, seg, material, x = 0, y = 0, z = 0) => mesh(new THREE.ConeGeometry(r, h, seg), material, x, y + h / 2, z);
  // Gable roof: a triangular prism, ridge along z.
  const roof = (w, h, d, material, x = 0, y = 0, z = 0) => {
    const s = new THREE.Shape([new THREE.Vector2(-w / 2, 0), new THREE.Vector2(w / 2, 0), new THREE.Vector2(0, h)]);
    const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
    g.translate(0, 0, -d / 2);
    return mesh(g, material, x, y, z);
  };
  const animated = [];      // { update(t) }
  const pickables = [];     // meshes with userData.id
  const anchors = {};       // id -> Vector3 where the name plaque points
  const footprints = [];    // { x, z, r } kept clear of trees

  /* ---------- island, cliffs and sea ---------- */
  const pts = [];
  const N = 72;
  for (let i = 0; i < N; i++) { const p = edge((i / N) * Math.PI * 2); pts.push(new THREE.Vector2(p.x, -p.z)); }
  const DEPTH = 7;
  const island = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: DEPTH, steps: 5, bevelEnabled: false, curveSegments: 1 });
  island.rotateX(-Math.PI / 2);
  island.translate(0, -DEPTH, 0);
  // Rough the cliff faces: the same position always moves the same way, so no cracks open.
  const pos = island.attributes.position;
  const hash = (a, b, c) => { const s = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return s - Math.floor(s); };
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > -0.05) continue;
    const k = Math.round(x * 50), l = Math.round(y * 50), m = Math.round(z * 50);
    const spread = 1 + (-y / DEPTH) * 0.12 + (hash(k, l, m) - 0.5) * 0.09;
    pos.setXYZ(i, x * spread, y + (hash(m, k, l) - 0.5) * 0.5, z * spread);
  }
  island.computeVertexNormals();
  const ground = new THREE.Mesh(island, [mat(PAL.grass), mat(PAL.rock)]);
  ground.receiveShadow = true; ground.castShadow = false;
  scene.add(ground);

  // Ledges and boulders round the foot of the cliff
  for (let i = 0; i < 26; i++) {
    const t = rand() * Math.PI * 2;
    const p = edge(t, 1.13 + rand() * 0.1);
    const r = 0.5 + rand() * 1.0;
    const b = mesh(new THREE.DodecahedronGeometry(r, 0), mat(rand() < 0.5 ? PAL.rock : PAL.rockDark), p.x, -6.5 + r * 0.3, p.z);
    b.rotation.set(rand() * 3, rand() * 3, rand() * 3);
    b.scale.y = 0.6 + rand() * 0.8;
    scene.add(b);
  }
  const sea = new THREE.Mesh(new THREE.CircleGeometry(160, 48), mat(PAL.water, { roughness: 0.3, metalness: 0.15, flatShading: false }));
  sea.rotation.x = -Math.PI / 2; sea.position.y = -6.4; sea.receiveShadow = true;
  scene.add(sea);
  const foamRing = [];
  for (let i = 0; i <= 96; i++) { const t = (i / 96) * Math.PI * 2, p = edge(t, 1.13); foamRing.push(new THREE.Vector2(p.x, p.z)); }
  const foamShape = new THREE.Shape(foamRing.map(v => new THREE.Vector2(v.x * 1.06, -v.y * 1.06)));
  foamShape.holes.push(new THREE.Path(foamRing.map(v => new THREE.Vector2(v.x * 0.96, -v.y * 0.96))));
  const foamMesh = new THREE.Mesh(new THREE.ShapeGeometry(foamShape), new THREE.MeshBasicMaterial({ color: 0xbfd8de, transparent: true, opacity: 0.18, depthWrite: false }));
  foamMesh.rotation.x = -Math.PI / 2; foamMesh.position.y = -6.37;
  scene.add(foamMesh);

  // Waterfalls down the west cliff
  const fallMat = new THREE.MeshStandardMaterial({ color: 0xdff0f6, emissive: 0xa8d4e6, emissiveIntensity: 0.6, transparent: true, opacity: 0.82, roughness: 0.3, side: THREE.DoubleSide });
  for (const [t, w] of [[Math.PI * 1.04, 1.4], [Math.PI * 0.9, 0.9], [Math.PI * 1.22, 1.1]]) {
    const p = edge(t, 1.0);
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.4, 6.8, 1, 6), fallMat);
    fall.position.set(p.x * 1.09, -3.3, p.z * 1.09);
    fall.lookAt(p.x * 3, -3.2, p.z * 3);
    scene.add(fall);
    const foam = mesh(new THREE.CircleGeometry(w * 0.9, 10), mat(0xe8f2f4, { roughness: 0.5 }), p.x * 1.07, -6.35, p.z * 1.07, false);
    foam.rotation.x = -Math.PI / 2;
    scene.add(foam);
    animated.push({ update: t2 => { fall.material.emissiveIntensity = 0.55 + 0.1 * Math.sin(t2 * 3 + w * 5); } });
  }

  /* ---------- paths ---------- */
  const cob = mat(PAL.cobble), cobDark = mat(PAL.cobbleDark);
  const place = b => PLACES[b.id] || { x: ((b.hotspot.x + b.hotspot.w / 2) / 100 - 0.5) * 34, z: ((b.hotspot.y + b.hotspot.h / 2) / 100 - 0.5) * 25 };
  const plaza = PLACES['central-plaza'];
  const path = (a, b, w = 1.4) => {
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
    const p = mesh(new THREE.BoxGeometry(w, 0.06, len), cob, (a.x + b.x) / 2, 0.03, (a.z + b.z) / 2, false);
    p.rotation.y = Math.atan2(dx, dz);
    scene.add(p);
  };

  /* ---------- buildings ---------- */
  const W = { stone: mat(PAL.stone), stoneL: mat(PAL.stoneLight), timber: mat(PAL.timber), timberD: mat(PAL.timberDark), plaster: mat(PAL.plaster),
    slate: mat(PAL.slate), slateD: mat(PAL.slateDark), banner: mat(PAL.banner, { side: THREE.DoubleSide }), gold: mat(PAL.gold, { metalness: 0.4, roughness: 0.5 }),
    window: glow(PAL.lamp, 1.6), canvas: mat(PAL.canvas, { side: THREE.DoubleSide }), dirt: mat(PAL.dirt) };
  const lights = [];
  const pointLight = (color, intensity, dist, x, y, z) => {
    const l = new THREE.PointLight(color, intensity, dist, 2);
    l.position.set(x, y, z);
    lights.push(l);
    return l;
  };
  const windows = (g, w, h, d, y, n = 2) => {
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + (w / (n + 1)) * (i + 1);
      g.add(box(0.32, 0.42, 0.06, W.window, x, y, d / 2 + 0.01));
    }
  };
  const lamp = (x, z, h = 1.5) => {
    const g = new THREE.Group();
    g.add(cyl(0.05, 0.07, h, 5, W.timberD, 0, 0, 0));
    const bulb = mesh(new THREE.IcosahedronGeometry(0.16, 0), glow(PAL.lamp, 2.4), 0, h + 0.1, 0, false);
    g.add(bulb);
    g.position.set(x, 0, z);
    if (!reduceMotion) { const ph = rand() * 6; animated.push({ update: t => { bulb.material.emissiveIntensity = 2.1 + 0.4 * Math.sin(t * 7 + ph) * Math.sin(t * 2.3 + ph); } }); }
    return g;
  };
  // Lamp glow materials must not be shared, or every lamp would flicker together.
  const lampAt = (x, z, h) => { const l = lamp(x, z, h); l.children[1].material = l.children[1].material.clone(); return l; };

  const BUILD = {
    'central-plaza'(g) {
      g.add(cyl(4.4, 4.4, 0.08, 40, cob, 0, 0, 0));
      g.add(cyl(3.0, 3.0, 0.1, 40, cobDark, 0, 0, 0));
      g.add(cyl(2.2, 2.2, 0.12, 40, cob, 0, 0, 0));
      for (let i = 0; i < 6; i++) {           // planters in a ring
        const a = (i / 6) * Math.PI * 2 + 0.5;
        g.add(cyl(0.55, 0.6, 0.35, 8, W.stone, Math.cos(a) * 3.6, 0, Math.sin(a) * 3.6));
        g.add(mesh(new THREE.IcosahedronGeometry(0.5, 0), mat(PAL.leaf[i % 4]), Math.cos(a) * 3.6, 0.7, Math.sin(a) * 3.6));
      }
      g.add(box(1.6, 0.35, 1.6, W.stone, 0, 0.12, 0));
      g.add(box(1.1, 0.35, 1.1, W.stoneL, 0, 0.47, 0));
      const ob = cone(0.42, 3.6, 4, W.stoneL, 0, 0.8, 0); ob.rotation.y = Math.PI / 4; g.add(ob);
      g.add(box(0.06, 2.6, 0.06, W.timberD, 0.75, 0.8, 0));
      const flag = mesh(new THREE.PlaneGeometry(0.7, 1.1, 4, 1), W.banner, 1.12, 2.7, 0); g.add(flag);
      if (!reduceMotion) animated.push({ update: t => { flag.rotation.y = 0.25 * Math.sin(t * 1.6); } });
      for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2 + Math.PI / 4; g.add(lampAt(Math.cos(a) * 2.6, Math.sin(a) * 2.6, 1.3)); }
      g.add(pointLight(PAL.lamp, 18, 9, 0, 2.2, 0));
      return 4.6;
    },
    'command-office'(g) {
      // Great hall: timber and plaster under a slate roof, a tower at each corner, banners and stairs.
      g.add(box(7.6, 0.6, 5.0, W.stone, 0, 0, 0));
      g.add(box(7.0, 2.8, 4.2, W.plaster, 0, 0.6, 0));
      for (const x of [-3.4, -1.15, 1.15, 3.4]) g.add(box(0.22, 2.8, 4.3, W.timber, x, 0.6, 0));
      const r = roof(4.6, 2.6, 7.6, W.slate, 0, 3.4, 0); r.rotation.y = Math.PI / 2; g.add(r);
      g.add(box(2.2, 3.4, 1.4, W.plaster, 0, 0.6, 2.4));       // entrance hall
      const r2 = roof(2.6, 1.6, 1.8, W.slateD, 0, 4.0, 2.4); g.add(r2);
      g.add(box(1.0, 1.6, 0.08, mat(0x2a1c12), 0, 0.6, 3.12));
      windows(g, 7.0, 2.8, 4.2, 1.9, 4);
      for (const [x, z] of [[-3.8, -2.3], [3.8, -2.3], [-3.8, 2.3], [3.8, 2.3]]) {
        g.add(cyl(0.7, 0.75, 4.6, 8, W.stone, x, 0, z));
        g.add(cone(0.95, 1.9, 8, W.slate, x, 4.6, z));
        g.add(box(0.26, 0.4, 0.06, W.window, x, 3.6, z + 0.72));
      }
      for (const x of [-1.6, 1.6]) g.add(mesh(new THREE.PlaneGeometry(0.7, 1.9), W.banner, x, 2.2, 2.13));
      for (let i = 0; i < 4; i++) g.add(box(2.4 + i * 0.5, 0.2, 0.5, W.stoneL, 0, 0.6 - (i + 1) * 0.15, 3.35 + i * 0.45));
      g.add(pointLight(PAL.lamp, 14, 7, 0, 1.6, 4.0));
      return 5.2;
    },
    'summoning-chamber'(g) {
      // Stone shrine with an arched portal that glows blue.
      g.add(box(4.4, 0.5, 4.0, W.stone, 0, 0, 0));
      g.add(box(3.8, 3.4, 3.0, W.stoneL, 0, 0.5, -0.3));
      const r = roof(4.2, 1.8, 3.4, W.slateD, 0, 3.9, -0.3); r.rotation.y = Math.PI / 2; g.add(r);
      for (const x of [-1.9, 1.9]) { g.add(cyl(0.32, 0.38, 4.6, 6, W.stone, x, 0.5, 1.25)); g.add(cone(0.45, 1.4, 6, W.slate, x, 5.1, 1.25)); }
      const arch = mesh(new THREE.TorusGeometry(1.05, 0.22, 6, 14, Math.PI), W.stone, 0, 2.2, 1.3); g.add(arch);
      for (const x of [-1.05, 1.05]) g.add(box(0.44, 1.7, 0.44, W.stone, x, 0.5, 1.3));
      const portalMat = new THREE.MeshStandardMaterial({ color: PAL.portal, emissive: PAL.portal, emissiveIntensity: 2.2, transparent: true, opacity: 0.92, side: THREE.DoubleSide });
      const portal = new THREE.Mesh(new THREE.CircleGeometry(0.86, 24, 0, Math.PI), portalMat);
      portal.position.set(0, 2.2, 1.3);
      const lower = new THREE.Mesh(new THREE.PlaneGeometry(1.72, 1.7), portalMat);
      lower.position.set(0, 1.35, 1.3);
      g.add(portal, lower);
      const pl = pointLight(PAL.portal, 26, 9, 0, 2.0, 2.4);
      g.add(pl);
      if (!reduceMotion) animated.push({ update: t => { const k = 0.5 + 0.5 * Math.sin(t * 1.4); portalMat.emissiveIntensity = 1.6 + k * 1.4; pl.intensity = 18 + k * 16; } });
      for (let i = 0; i < 4; i++) g.add(box(2.4 - i * 0.2, 0.18, 0.45, W.stoneL, 0, 0.5 - (i + 1) * 0.12, 2.25 + i * 0.4));
      return 3.6;
    },
    'armory'(g) {
      // Workshop: an open-fronted timber shed with a forge, an anvil and a tall chimney.
      g.add(box(6.2, 0.3, 4.2, W.stone, 0, 0, 0));
      g.add(box(6.0, 2.6, 0.3, W.timber, 0, 0.3, -1.9));
      for (const x of [-2.9, 2.9]) g.add(box(0.3, 2.6, 4.0, W.timber, x, 0.3, 0));
      for (const x of [-2.9, -1, 1, 2.9]) g.add(box(0.28, 2.7, 0.28, W.timberD, x, 0.3, 1.9));
      const r = roof(4.8, 1.9, 6.8, W.slate, 0, 2.9, 0); r.rotation.y = Math.PI / 2; g.add(r);
      g.add(box(0.9, 4.6, 0.9, W.stone, 2.2, 0.3, -1.4));
      g.add(box(1.6, 0.9, 1.2, W.stone, 1.8, 0.3, -0.6));
      const fire = mesh(new THREE.BoxGeometry(1.0, 0.25, 0.7), glow(PAL.ember, 3), 1.8, 1.3, -0.4, false);
      g.add(fire);
      g.add(box(0.7, 0.5, 0.35, mat(0x2b2b2e, { metalness: 0.6, roughness: 0.4 }), -0.6, 0.6, 0.4));
      g.add(box(0.35, 0.6, 0.35, W.timberD, -0.6, 0.3, 0.4));
      for (let i = 0; i < 3; i++) g.add(box(0.06, 1.2, 0.06, mat(0x8a8f96, { metalness: 0.7, roughness: 0.35 }), -2.4 + i * 0.25, 0.9, -1.7));
      const fl = pointLight(PAL.ember, 22, 7, 1.8, 1.8, 0.4);
      g.add(fl);
      if (!reduceMotion) animated.push({ update: t => { const k = Math.sin(t * 9) * Math.sin(t * 3.7); fire.material.emissiveIntensity = 2.6 + k * 0.8; fl.intensity = 20 + k * 6; } });
      return 4.2;
    },
    'dormitories'(g) {
      // Two cottages with chimneys and lit windows.
      for (const [x, z, s] of [[-1.6, -1.9, 1], [1.4, 2.0, 0.9]]) {
        const c = new THREE.Group();
        c.add(box(3.2, 0.3, 2.6, W.stone, 0, 0, 0));
        c.add(box(3.0, 2.0, 2.4, W.plaster, 0, 0.3, 0));
        for (const xx of [-1.45, 1.45]) c.add(box(0.16, 2.0, 2.5, W.timber, xx, 0.3, 0));
        const r = roof(3.0, 1.7, 3.5, W.slate, 0, 2.3, 0); r.rotation.y = Math.PI / 2; c.add(r);
        c.add(box(0.5, 1.6, 0.5, W.stone, 0.9, 2.6, -0.5));
        windows(c, 3.0, 2.0, 2.4, 1.2, 2);
        c.add(box(0.6, 1.1, 0.06, mat(0x2a1c12), 0, 0.3, 1.22));
        c.position.set(x, 0, z); c.scale.setScalar(s);
        g.add(c);
      }
      g.add(pointLight(PAL.lamp, 12, 6, 0, 1.4, 0.4));
      return 4.4;
    },
    'warehouse'(g) {
      // The gallery: a long storehouse with a canvas awning, crates and framed prints leaning outside.
      g.add(box(6.4, 0.3, 3.6, W.stone, 0, 0, 0));
      g.add(box(6.0, 2.4, 3.2, W.timber, 0, 0.3, 0));
      const r = roof(3.8, 1.6, 6.6, W.slateD, 0, 2.7, 0); r.rotation.y = Math.PI / 2; g.add(r);
      windows(g, 6.0, 2.4, 3.2, 1.6, 3);
      const awn = mesh(new THREE.PlaneGeometry(3.4, 2.0), W.canvas, 1.2, 2.0, 2.3); awn.rotation.x = -Math.PI / 2 + 0.38; g.add(awn);
      for (const x of [-0.4, 2.8]) g.add(box(0.1, 1.8, 0.1, W.timberD, x, 0.3, 3.1));
      for (let i = 0; i < 6; i++) g.add(box(0.6, 0.6, 0.6, mat(i % 2 ? PAL.timber : 0x8a6440), -2.6 + (i % 3) * 0.7, 0.3 + Math.floor(i / 3) * 0.6, 2.3 + (i % 2) * 0.1));
      // Framed photographs on easels, a nod to the gallery inside
      for (const [x, c] of [[0.6, 0x7fa6c8], [1.6, 0xd59a5b], [2.5, 0x5f7f5a]]) {
        const f = new THREE.Group();
        f.add(box(0.7, 0.55, 0.06, W.gold, 0, 0, 0));
        f.add(mesh(new THREE.PlaneGeometry(0.56, 0.42), mat(c, { roughness: 0.5 }), 0, 0.275, 0.035, false));
        f.position.set(x, 0.75, 2.6); f.rotation.x = -0.18;
        g.add(f);
        g.add(box(0.05, 0.9, 0.05, W.timberD, x, 0.3, 2.5));
      }
      g.add(pointLight(PAL.lamp, 12, 6, 1.4, 1.8, 2.8));
      return 4.2;
    },
    'training-yard'(g) {
      // Fenced dirt ring with practice dummies and archery targets.
      g.add(cyl(4.0, 4.0, 0.06, 32, W.dirt, 0, 0, 0));
      const N2 = 28;
      for (let i = 0; i < N2; i++) {
        const a = (i / N2) * Math.PI * 2;
        if (Math.abs(a - Math.PI * 0.05) < 0.18) continue;            // gate toward the plaza
        g.add(box(0.12, 0.9, 0.12, W.timberD, Math.cos(a) * 4.0, 0, Math.sin(a) * 4.0));
        const b = Math.PI * 2 / N2;
        const rail = mesh(new THREE.BoxGeometry(0.06, 0.08, 4.0 * b * 1.02), W.timber, Math.cos(a + b / 2) * 4.0, 0.7, Math.sin(a + b / 2) * 4.0);
        rail.rotation.y = -(a + b / 2);
        g.add(rail);
      }
      const rr = rng(3);
      for (let i = 0; i < 7; i++) {
        const a = rr() * Math.PI * 2, d = 0.8 + rr() * 2.2;
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        g.add(cyl(0.06, 0.06, 1.0, 5, W.timberD, x, 0, z));
        g.add(cyl(0.22, 0.26, 0.6, 6, mat(0xb89466), x, 0.8, z));
        g.add(mesh(new THREE.IcosahedronGeometry(0.2, 0), mat(0xb89466), x, 1.58, z));
        const arm = box(0.9, 0.08, 0.08, W.timberD, x, 1.15, z); arm.rotation.y = rr() * 3; g.add(arm);
      }
      for (const a of [2.4, 2.9, 3.4]) {
        const t = new THREE.Group();
        [[0.5, 0xf1e9d8], [0.36, 0xb8322e], [0.2, 0xf1e9d8], [0.09, 0xb8322e]].forEach(([r, c], j) => {
          const d = mesh(new THREE.CylinderGeometry(r, r, 0.08, 18), mat(c), 0, 0, j * 0.012);
          d.rotation.x = Math.PI / 2; t.add(d);
        });
        t.position.set(Math.cos(a) * 3.3, 0.9, Math.sin(a) * 3.3);
        t.lookAt(0, 0.9, 0);
        g.add(t);
        g.add(box(0.08, 0.9, 0.08, W.timberD, Math.cos(a) * 3.4, 0, Math.sin(a) * 3.4));
      }
      for (const a of [1.5, 4.6]) g.add(mesh(new THREE.PlaneGeometry(0.6, 1.5), W.banner, Math.cos(a) * 4.3, 1.4, Math.sin(a) * 4.3));
      return 4.4;
    },
    'sunken-cave'(g, b, p) {
      // Docks: a timber pier that runs off the cliff, stairs down, and a cave mouth at the waterline.
      const out = Math.atan2(p.z, p.x);
      g.rotation.y = -out + Math.PI / 2;      // local +z points out to sea
      g.userData.noFace = true;
      g.add(box(3.4, 0.25, 3.0, W.timber, 0, 0, 0.2));
      for (const x of [-1.5, 1.5]) for (const z of [-1, 1.5]) g.add(box(0.2, 0.9, 0.2, W.timberD, x, 0, z));
      // Stairs down the cliff face to a jetty at the water
      for (let i = 0; i < 12; i++) g.add(box(1.4, 0.2, 0.55, W.timber, 0.9, -0.5 - i * 0.48, 2.2 + i * 0.36));
      g.add(box(4.4, 0.25, 2.2, W.timber, 0.4, -6.1, 7.0));
      for (const x of [-1.6, 2.4]) for (const z of [6.1, 7.9]) g.add(box(0.24, 1.6, 0.24, W.timberD, x, -6.6, z));
      const boat = new THREE.Group();
      boat.add(box(0.9, 0.35, 2.4, W.timber, 0, 0, 0));
      boat.add(box(0.1, 1.6, 0.1, W.timberD, 0, 0.35, 0));
      const sail = mesh(new THREE.PlaneGeometry(0.9, 1.1), W.canvas, 0, 1.4, 0.1); sail.rotation.y = Math.PI / 2; boat.add(sail);
      boat.position.set(-2.3, -6.45, 7.4);
      g.add(boat);
      if (!reduceMotion) animated.push({ update: t => { boat.position.y = -6.45 + 0.05 * Math.sin(t * 1.3); boat.rotation.z = 0.04 * Math.sin(t * 1.1); } });
      const mouth = mesh(new THREE.CircleGeometry(1.7, 12, 0, Math.PI), mat(0x0b0d10, { roughness: 1 }), 3.2, -6.35, 5.6, false);
      mouth.rotation.y = 0.2;
      g.add(mouth);
      g.add(lampAt(-1.2, 1.4, 1.2));
      g.add(pointLight(PAL.ember, 14, 6, 3.2, -5.4, 6.4));
      anchors[b.id] = new THREE.Vector3(0, 1.6, 0);
      return 3.2;
    }
  };

  const groups = {};
  for (const b of buildings) {
    const p = place(b);
    const g = new THREE.Group();
    g.position.set(p.x, 0, p.z);
    const make = BUILD[b.id];
    let r = 3;
    if (make) r = make(g, b, p);
    else {                                   // a building with no model yet: a small tent marks the spot
      g.add(box(2, 1.4, 2, W.plaster, 0, 0, 0));
      g.add(cone(1.8, 1.4, 4, W.slate, 0, 1.4, 0));
    }
    if (b.id !== 'central-plaza' && !g.userData.noFace) {
      g.rotation.y = Math.atan2(plaza.x - p.x, plaza.z - p.z);   // fronts face the plaza
      path(p, plaza);
    }
    if (b.status === 'locked') g.traverse(o => { if (o.isMesh && o.material === W.plaster) o.material = mat(0xb9ab92); });
    footprints.push({ x: p.x, z: p.z, r: r + 0.6 });
    g.updateMatrixWorld(true);
    const local = anchors[b.id] || new THREE.Vector3(0, new THREE.Box3().setFromObject(g).max.y + 0.6, 0);
    anchors[b.id] = b.id === 'sunken-cave' ? g.localToWorld(local.clone()) : new THREE.Vector3(p.x, local.y, p.z);
    g.traverse(o => { if (o.isMesh) { o.userData.id = b.id; pickables.push(o); } });
    groups[b.id] = g;
    scene.add(g);
  }
  // A ring path round the plaza joins the spokes
  const ring = mesh(new THREE.RingGeometry(4.4, 5.4, 40), cob, plaza.x, 0.035, plaza.z, false);
  ring.rotation.x = -Math.PI / 2;
  scene.add(ring);

  /* ---------- palisade wall and watchtowers ---------- */
  const dock = place({ id: 'sunken-cave' });
  const gapAt = Math.atan2(dock.z / RZ, dock.x / RX);
  const POSTS = quality === 'high' ? 300 : 200;
  const postGeo = new THREE.CylinderGeometry(0.16, 0.19, 1.8, 5);
  postGeo.translate(0, 0.9, 0);
  const posts = new THREE.InstancedMesh(postGeo, W.timber, POSTS);
  posts.castShadow = true; posts.receiveShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s3 = new THREE.Vector3(), v3 = new THREE.Vector3();
  let n = 0;
  for (let i = 0; i < POSTS; i++) {
    const t = (i / POSTS) * Math.PI * 2;
    let d = Math.abs(t - gapAt); d = Math.min(d, Math.PI * 2 - d);
    if (d < 0.11) continue;
    const p = edge(t, WALL);
    s3.set(1, 0.85 + rand() * 0.3, 1);
    m4.compose(v3.set(p.x, 0, p.z), q.identity(), s3);
    posts.setMatrixAt(n++, m4);
  }
  posts.count = n;
  scene.add(posts);
  for (let i = 0; i < 8; i++) {
    const t = (i / 8) * Math.PI * 2 + 0.2;
    let d = Math.abs(t - gapAt); d = Math.min(d, Math.PI * 2 - d);
    if (d < 0.25) continue;
    const p = edge(t, WALL);
    const tw = new THREE.Group();
    tw.add(box(1.5, 3.2, 1.5, W.stone, 0, 0, 0));
    tw.add(box(1.8, 0.9, 1.8, W.timber, 0, 3.2, 0));
    tw.add(box(0.4, 0.4, 0.06, W.window, 0, 3.4, 0.92));
    tw.add(cone(1.5, 1.4, 4, W.slate, 0, 4.1, 0));
    tw.children[3].rotation.y = Math.PI / 4;
    tw.position.set(p.x, 0, p.z);
    tw.rotation.y = Math.atan2(-p.x, -p.z);
    scene.add(tw);
    footprints.push({ x: p.x, z: p.z, r: 1.4 });
  }

  /* ---------- trees ---------- */
  const TREES = quality === 'high' ? 95 : 65;
  const crownGeo = new THREE.IcosahedronGeometry(0.85, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.1, 0.14, 0.9, 5); trunkGeo.translate(0, 0.45, 0);
  const crowns = PAL.leaf.map(c => new THREE.InstancedMesh(crownGeo, mat(c), TREES));
  const trunks = new THREE.InstancedMesh(trunkGeo, W.timberD, TREES);
  const counts = crowns.map(() => 0);
  let tn = 0;
  const clear = (x, z) => footprints.every(f => Math.hypot(x - f.x, z - f.z) > f.r) && Math.hypot(x - plaza.x, z - plaza.z) > 5.8;
  for (let tries = 0; tn < TREES && tries < TREES * 30; tries++) {
    const t = rand() * Math.PI * 2;
    // Most trees crowd the inside of the wall; a few stand outside it on the cliff top.
    const f = rand() < 0.75 ? 0.62 + rand() * 0.24 : 0.93 + rand() * 0.05;
    const p = edge(t, f);
    if (!clear(p.x, p.z)) continue;
    // Keep the spokes between buildings and the plaza clear
    if (buildings.some(b => { const a = place(b); return b.id !== 'central-plaza' && distToSeg(p, a, plaza) < 1.3; })) continue;
    const sc = 0.6 + rand() * 0.55;
    m4.compose(v3.set(p.x, 0, p.z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6), s3.set(sc, sc, sc));
    trunks.setMatrixAt(tn, m4);
    const k = Math.floor(rand() * crowns.length);
    m4.compose(v3.set(p.x, 0.9 * sc + 0.55 * sc, p.z), q, s3.set(sc, sc * (0.9 + rand() * 0.5), sc));
    crowns[k].setMatrixAt(counts[k]++, m4);
    tn++;
  }
  trunks.count = tn;
  crowns.forEach((c, i) => { c.count = counts[i]; c.castShadow = true; c.receiveShadow = true; scene.add(c); });
  trunks.castShadow = true; scene.add(trunks);

  // Lamps along the spokes
  for (const b of buildings) {
    if (b.id === 'central-plaza') continue;
    const a = place(b);
    const mx = (a.x + plaza.x) / 2, mz = (a.z + plaza.z) / 2;
    const dx = a.x - plaza.x, dz = a.z - plaza.z, L = Math.hypot(dx, dz);
    scene.add(lampAt(mx - (dz / L) * 1.1, mz + (dx / L) * 1.1, 1.4));
  }

  // People of the base walking slow loops round the plaza and along the spokes
  const walkers = [];
  const cloaks = [0x2f4f8f, 0x8a3b2e, 0x4f6b3a, 0x6a5a8a, 0xb08a4a];
  for (let i = 0; i < 6; i++) {
    const w = new THREE.Group();
    w.add(cyl(0.12, 0.2, 0.55, 6, mat(cloaks[i % cloaks.length]), 0, 0, 0));
    w.add(mesh(new THREE.IcosahedronGeometry(0.12, 0), mat(0xe0b994), 0, 0.68, 0));
    w.castShadow = true;
    const radius = 4.9 + (i % 2) * 0.3, speed = (0.05 + rand() * 0.05) * (i % 2 ? 1 : -1), phase = rand() * Math.PI * 2;
    const step = t => {
      const a = phase + t * speed;
      w.position.set(plaza.x + Math.cos(a) * radius, 0.05 + (reduceMotion ? 0 : Math.abs(Math.sin(t * 6 + i)) * 0.04), plaza.z + Math.sin(a) * radius);
      w.rotation.y = -a + (speed > 0 ? 0 : Math.PI);
    };
    step(0);
    if (!reduceMotion) animated.push({ update: step });
    walkers.push(w);
    scene.add(w);
  }

  /* ---------- light ---------- */
  // Dusk: a low warm sun from the west, a cool sky above, and lamps coming on.
  const hemi = new THREE.HemisphereLight(0x9fb4d8, 0x3b2d20, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffc48a, 2.6);
  sun.position.set(-26, 20, 10);
  sun.castShadow = true;
  const SH = quality === 'high' ? 2048 : 1024;
  sun.shadow.mapSize.set(SH, SH);
  Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 18, bottom: -18, near: 1, far: 80 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x6f86c0, 0.5);
  fill.position.set(20, 12, -18);
  scene.add(fill);
  for (const l of lights) if (!l.parent) scene.add(l);

  scene.fog = new THREE.Fog(0x1a2436, 55, 140);

  // Highlight ring laid on the ground under the building in focus
  const hl = new THREE.Mesh(new THREE.RingGeometry(1, 1.12, 48), new THREE.MeshBasicMaterial({ color: 0xe8b04b, transparent: true, opacity: 0, depthWrite: false }));
  hl.rotation.x = -Math.PI / 2; hl.position.y = 0.09;
  scene.add(hl);
  const radii = Object.fromEntries(footprints.slice(0, buildings.length).map((f, i) => [buildings[i].id, f.r - 0.4]));
  let hlTarget = 0;
  const highlight = id => {
    if (!id || !groups[id]) { hlTarget = 0; return; }
    const g = groups[id];
    const p = id === 'sunken-cave' ? anchors[id] : g.position;
    hl.position.x = p.x; hl.position.z = p.z;
    hl.scale.setScalar(radii[id] || 3);
    hlTarget = 0.85;
  };

  const update = t => {
    for (const a of animated) a.update(t);
    hl.material.opacity += (hlTarget - hl.material.opacity) * (reduceMotion ? 1 : 0.15);
  };
  update(0);

  return { scene, anchors, pickables, update, highlight, sun };
}

function distToSeg(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}
