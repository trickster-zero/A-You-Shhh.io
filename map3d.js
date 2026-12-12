/* Home map in 3D: the base as a miniature you can turn.
   Builds the scene from map3d-scene.js and the buildings from data/buildings.json.
   If WebGL or the 3D files aren't available, the flat map (map.js + npcs.js) loads instead. */

const DATA_URL = 'data/buildings.json';
const NAV_DELAY = 800;
const GIVE_UP_MS = 9000;

const map = document.getElementById('map');
const stage = document.getElementById('map-stage');
const layer = document.getElementById('hotspots');
const card = document.getElementById('map-card');
const hint = document.getElementById('map-hint');
const warp = document.getElementById('warp');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = matchMedia('(max-width: 640px)');
const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
const force2d = new URLSearchParams(location.search).has('flat');

const STATUS = {
  open:   { kicker: 'Enter',              aria: 'open' },
  locked: { kicker: 'Under construction', aria: 'under construction' },
  hub:    { kicker: 'Central plaza',      aria: 'site introduction' }
};

let settled = false;
function fallback(reason) {
  if (settled) return;
  settled = true;
  if (reason) console.warn('map3d: showing the flat map.', reason);
  document.body.classList.remove('is-3d', 'is-3d-loading');
  stage.querySelector('canvas.map-canvas')?.remove();
  layer.replaceChildren();
  for (const src of ['map.js', 'npcs.js']) {
    const s = document.createElement('script');
    s.src = src;
    document.body.appendChild(s);
  }
}

function webglOk() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2'));
  } catch { return false; }
}

if (force2d || !webglOk()) fallback(force2d ? null : 'WebGL 2 is not available.');
else start().catch(err => fallback(err));
setTimeout(() => { if (!settled) fallback('3D took too long to load.'); }, GIVE_UP_MS);

async function start() {
  document.body.classList.add('is-3d-loading');
  const [THREE, { OrbitControls }, { buildScene }, buildings] = await Promise.all([
    import('./vendor/three/three.module.min.js'),
    import('./vendor/three/OrbitControls.js'),
    import('./map3d-scene.js?v=20261212b'),
    fetch(DATA_URL, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status} for ${DATA_URL}`); return r.json(); })
  ]);
  if (settled) return;

  const small = Math.min(innerWidth, innerHeight) < 700;
  const quality = small ? 'low' : 'high';
  const canvas = document.createElement('canvas');
  canvas.className = 'map-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, small ? 1.75 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setClearColor(0x000000, 0);

  const { scene, anchors, pickables, update, highlight } = buildScene(THREE, buildings, { reduceMotion, quality });
  const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 400);
  const target = new THREE.Vector3(0, -0.6, 0.8);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, {
    enableDamping: true, dampingFactor: 0.08, enablePan: false, rotateSpeed: 0.6, zoomSpeed: 0.7,
    minPolarAngle: 0.12, maxPolarAngle: 1.22
  });
  controls.target.copy(target);

  // Camera distance that keeps the whole island in view at this aspect ratio.
  let fitR = 64;
  const resize = () => {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const hfov = 2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    fitR = Math.max(60, (23 / Math.tan(hfov / 2)) * 1.02);
    controls.minDistance = fitR * 0.42;
    controls.maxDistance = fitR * 1.25;
  };
  stage.appendChild(canvas);
  resize();

  // Opening: start straight above, like the flat map, then tilt down into the 3D view.
  const FINAL = { polar: 0.88, az: 0.0 };
  const START = { polar: 0.13, az: -0.35 };
  const setOrbit = (polar, az, r) => {
    camera.position.set(target.x + r * Math.sin(polar) * Math.sin(az), target.y + r * Math.cos(polar), target.z + r * Math.sin(polar) * Math.cos(az));
    camera.lookAt(target);
  };
  let intro = reduceMotion ? null : { t0: null, dur: 2600 };
  setOrbit(intro ? START.polar : FINAL.polar, intro ? START.az : FINAL.az, fitR * (intro ? 1.06 : 1));
  controls.update();
  controls.enabled = !intro;

  /* ---------- plaques: the keyboard and screen-reader way in ---------- */
  let activeEl = null, armedId = null, lastPointer = 'mouse', navigating = false;
  const plaques = new Map();
  const make = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text != null) n.textContent = text; return n; };
  buildings.forEach((b, i) => {
    const s = STATUS[b.status] || STATUS.locked;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `hotspot hotspot-3d is-${b.status}`;
    el.dataset.id = b.id;
    el.setAttribute('aria-label', `${b.label}, ${s.aria}`);
    if (b.status === 'locked') el.setAttribute('aria-disabled', 'true');
    const plaque = make('span', 'plaque');
    plaque.setAttribute('aria-hidden', 'true');
    plaque.style.setProperty('--i', i);
    plaque.append(make('span', 'plaque-mark'), make('span', 'plaque-name', b.label));
    el.appendChild(plaque);
    el.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; });
    el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') showCard(b); });
    el.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && document.activeElement !== el && hovered !== b.id) hideCard(); });
    el.addEventListener('focus', () => showCard(b));
    el.addEventListener('blur', () => { if (!el.matches(':hover')) hideCard(); });
    el.addEventListener('click', e => activate(b, e.detail === 0 ? 'keyboard' : lastPointer));
    layer.appendChild(el);
    plaques.set(b.id, { el, b, anchor: anchors[b.id] });
  });
  if (!finePointer.matches) hint.textContent = 'Tap a building, drag to turn';
  else hint.textContent = 'Select a building, drag to turn';

  function activate(b, pointer) {
    if (navigating) return;
    const canGo = b.status === 'open' && b.href;
    if (pointer === 'touch' && canGo && armedId !== b.id) { armedId = b.id; showCard(b, { armed: true }); return; }
    armedId = null;
    if (canGo) return go(b);
    showCard(b, { nudge: b.status === 'locked' });
  }

  function showCard(b, opts = {}) {
    const p = plaques.get(b.id);
    const s = STATUS[b.status] || STATUS.locked;
    if (activeEl && activeEl !== p.el) activeEl.classList.remove('is-active');
    activeEl = p.el;
    p.el.classList.add('is-active');
    hint.classList.add('is-dismissed');
    highlight(b.id);
    card.dataset.status = b.status;
    card.replaceChildren(make('p', 'map-card-kicker', s.kicker), make('h2', 'map-card-title display', b.label), make('p', 'map-card-desc', b.description));
    if (b.status === 'open' && b.href) card.appendChild(make('p', 'map-card-hint', opts.armed ? 'Tap again to enter' : 'Select to enter'));
    card.classList.add('show');
    positionCard();
    if (opts.nudge && !reduceMotion) { card.classList.remove('nudge'); void card.offsetWidth; card.classList.add('nudge'); }
  }
  function hideCard() {
    card.classList.remove('show', 'nudge');
    if (activeEl) activeEl.classList.remove('is-active');
    activeEl = null; armedId = null;
    highlight(null);
  }
  function positionCard() {
    if (!activeEl || narrow.matches) { card.style.left = ''; card.style.top = ''; return; }
    const m = map.getBoundingClientRect(), r = activeEl.getBoundingClientRect();
    const cw = card.offsetWidth, ch = card.offsetHeight, gap = 14, pad = 10;
    let left = r.left - m.left + r.width / 2 - cw / 2;
    left = Math.max(pad, Math.min(left, m.width - cw - pad));
    let top = r.bottom - m.top + gap;
    if (top + ch > m.height - pad) top = r.top - m.top - ch - gap - 40;
    top = Math.max(pad, Math.min(top, m.height - ch - pad));
    card.style.left = `${left}px`; card.style.top = `${top}px`;
  }
  function go(b) {
    navigating = true;
    if (reduceMotion) { location.href = b.href; return; }
    const r = plaques.get(b.id).el.getBoundingClientRect();
    warp.style.left = `${r.left + r.width / 2}px`;
    warp.style.top = `${r.top + r.height / 2}px`;
    warp.classList.remove('go'); void warp.offsetWidth; warp.classList.add('go');
    setTimeout(() => { location.href = b.href; }, NAV_DELAY);
  }

  /* ---------- pointing at the model itself ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let hovered = null, down = null;
  const pick = e => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pickables, false)[0];
    return hit ? hit.object.userData.id : null;
  };
  const byId = id => buildings.find(b => b.id === id);
  canvas.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const id = pick(e);
    if (id === hovered) return;
    hovered = id;
    canvas.style.cursor = id && byId(id).status !== 'hub' ? 'pointer' : '';
    if (id) showCard(byId(id)); else if (!activeEl?.matches(':focus')) hideCard();
  });
  canvas.addEventListener('pointerleave', () => { if (hovered) { hovered = null; hideCard(); } });
  canvas.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', e => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }   // a drag turns the view
    down = null;
    const id = pick(e);
    if (id) activate(byId(id), e.pointerType || 'mouse'); else hideCard();
  });
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.hotspot') && e.target !== canvas) hideCard(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideCard(); });
  addEventListener('pageshow', e => { if (e.persisted) { navigating = false; warp.classList.remove('go'); hideCard(); } });
  controls.addEventListener('start', () => hint.classList.add('is-dismissed'));

  /* ---------- loop ---------- */
  const v = new THREE.Vector3();
  const placePlaques = () => {
    const w = stage.clientWidth, h = stage.clientHeight;
    const camDir = camera.getWorldDirection(new THREE.Vector3());
    for (const { el, anchor } of plaques.values()) {
      v.copy(anchor).project(camera);
      const behind = v.z > 1 || camDir.dot(new THREE.Vector3().subVectors(anchor, camera.position)) < 0;
      el.classList.toggle('is-offscreen', behind || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05);
      el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%, -50%)`;
    }
    if (activeEl && !narrow.matches) positionCard();
  };
  const ease = t => 1 - Math.pow(1 - t, 3);
  let first = true;
  const clock = new THREE.Clock();
  const frame = () => {
    const t = clock.getElapsedTime();
    if (intro) {
      if (intro.t0 === null) intro.t0 = performance.now();
      const k = Math.min(1, (performance.now() - intro.t0) / intro.dur), e = ease(k);
      setOrbit(START.polar + (FINAL.polar - START.polar) * e, START.az + (FINAL.az - START.az) * e, fitR * (1.06 - 0.06 * e));
      if (k >= 1) { intro = null; controls.enabled = true; controls.update(); }
    } else controls.update();
    update(t);
    renderer.render(scene, camera);
    placePlaques();
    if (first) {
      first = false;
      settled = true;
      document.body.classList.remove('is-3d-loading');
      document.body.classList.add('is-3d');
      map.classList.add('is-ready');
    }
  };
  renderer.setAnimationLoop(frame);

  let rz = 0;
  addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { const before = fitR; resize(); if (!intro) { camera.position.sub(target).multiplyScalar(fitR / before).add(target); controls.update(); } }); });
  // Lost GPU context (a phone under memory pressure, say): fall back to the flat map.
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); renderer.setAnimationLoop(null); settled = false; fallback('WebGL context lost.'); });
}
