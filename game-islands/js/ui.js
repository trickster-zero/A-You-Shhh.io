// Hot-seat UI. Everything the game decides comes from the engine; this file only draws and collects input.
import { createGame, applyAction, legalActions, actorOf, replay, playable } from './state.js';
import * as R from './rules.js';
import { A } from './actions.js';
import { hexCorners, seaHexes } from './board.js';
import * as FX from './animate.js';
import { viewFor } from './view.js';
import * as NET from './net.js';
import * as TX from './textures.js';
import { getQuality, setQuality, LEVELS } from './quality.js';

const S = 56;                       // pixels per hex unit
const SVGNS = 'http://www.w3.org/2000/svg';
const SAVE_KEY = 'islands.save.v1';
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

/* ---------- small DOM helpers ---------- */
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  setAttrs(e, attrs);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
  return e;
}
function s(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(SVGNS, tag);
  setAttrs(e, attrs);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
function setAttrs(e, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.setAttribute('class', v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
}
const f = n => Math.round(n * 100) / 100;

/* ---------- assets: draw a plain fallback when a file is missing ---------- */
const ASSETS = ['icon-timber', 'icon-clay', 'icon-fleece', 'icon-grain', 'icon-iron', 'icon-barrens', 'piece-settlement', 'piece-city', 'piece-road'];
const have = {};
function checkAssets() {
  return Promise.all(ASSETS.map(name => new Promise(done => {
    const img = new Image();
    img.onload = () => { have[name] = true; done(); };
    img.onerror = () => { have[name] = false; console.warn(`Missing image: images/${name}.png. Drawing a plain fallback instead.`); done(); };
    img.src = `images/${name}.png`;
  })));
}
function resIcon(res, cls = '') {
  const t = app.config.terrains[res] || {};
  return have[`icon-${res}`]
    ? h('img', { src: `images/icon-${res}.png`, alt: '', class: cls })
    : h('span', { class: `ico ${cls}`, style: `background:${t.fill}`, 'aria-hidden': 'true' });
}

/* ---------- app state ---------- */
const app = {
  config: null,
  game: null,
  names: [],
  viewer: null,        // the player whose private hand is on screen
  mode: null,          // 'road' | 'settlement' | 'city' while choosing a spot
  seen: new Set(),     // pieces already drawn, so only new ones animate
  lastDice: null,
  busy: false,         // true while the animation queue plays
  display: null,       // panel numbers shown during animations; they catch up as each effect lands
  logRendered: 0,
  quality: 'medium',   // 'low' | 'medium' | 'high' (js/quality.js)
  net: null,           // online play: { role, code, seat, send, leave, online }
  awaiting: false,     // a guest's move is on its way to the host
  inbox: [],           // views that arrived while animations were playing
  view: { minX: 0, minY: 0 }
};
const resLabel = r => app.config.terrains[r]?.label ?? r;
/* Online and same-device play share one UI. Online, app.game is this seat's view and carries its own legal moves. */
const online = () => !!app.net;
const legalNow = () => app.game.legal ?? legalActions(app.game);
const actorNow = () => ('actor' in app.game ? app.game.actor : actorOf(app.game));
const mySeat = () => (online() ? app.net.seat : app.viewer);
const iCanAct = () => (online() ? app.game.phase !== 'over' && legalNow().length > 0 : app.viewer !== null && app.viewer === actorOf(app.game));
const cardCount = pl => pl.handCount ?? R.handSize(pl.hand);
const devCount = pl => pl.cardCount ?? pl.cards.length;
const locked = () => app.busy || app.awaiting;
const nameOf = p => app.game.players[p].name;
const colorOf = p => app.config.colors[p].hex;
const letterOf = p => app.config.colors[p].letter;
const chip = (p, big = false) => h('span', { class: `chip${big ? ' big' : ''}`, style: `background:${colorOf(p)}`, 'aria-hidden': 'true' }, letterOf(p));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const handText = c => Object.entries(c).filter(([, n]) => n > 0).map(([r, n]) => `${n} ${resLabel(r)}`).join(', ');

/* ---------- theme (night is the default; day is opt-in and remembered in this browser) ---------- */
const THEME_KEY = 'islands.theme';
function setTheme(t) {
  if (t === 'day') document.documentElement.dataset.theme = 'day'; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  document.querySelectorAll('.theme-toggle').forEach(b => {
    b.textContent = t === 'day' ? 'Switch to night' : 'Switch to day';
    b.setAttribute('aria-label', t === 'day' ? 'Switch to the night theme' : 'Switch to the day theme');
  });
}
function initTheme() {
  let t = 'night';
  try { t = localStorage.getItem(THEME_KEY) || 'night'; } catch { /* ignore */ }
  if (params.get('theme') === 'day' || params.get('theme') === 'night') t = params.get('theme');
  document.querySelectorAll('.theme-toggle').forEach(b => { b.onclick = () => setTheme(document.documentElement.dataset.theme === 'day' ? 'night' : 'day'); });
  setTheme(t);
}

/* ---------- quality (js/quality.js) ---------- */
function applyQuality(level, { save = true } = {}) {
  app.quality = save ? setQuality(level) : level;
  document.documentElement.dataset.quality = app.quality;
  const noise = document.querySelector('.sea-noise');
  if (noise) noise.style.backgroundImage = app.quality === 'low' ? 'none' : `url("${TX.seaNoiseUri()}")`;
  document.querySelectorAll('.quality-picker button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.level === app.quality)));
  if (app.game && !$('app').hidden) { buildBoard(); render(); }
}
function initQualityPicker() {
  const sea = document.querySelector('.sea');
  if (sea && !sea.querySelector('.sea-noise')) sea.prepend(h('div', { class: 'sea-noise' }));
  applyQuality(app.quality, { save: false });
  if (document.querySelector('.display-menu')) return;
  const labels = { low: 'Low', medium: 'Medium', high: 'High' };
  const picker = h('div', { class: 'quality-picker', role: 'group', 'aria-label': 'Detail' },
    LEVELS.map(level => h('button', { type: 'button', class: 'btn ghost', 'data-level': level, 'aria-pressed': String(level === app.quality), onclick: () => applyQuality(level) }, labels[level])));
  const head = document.querySelector('.panel-head .head-actions');
  const themeBtn = head.querySelector('.theme-toggle');
  const menu = h('details', { class: 'display-menu' },
    h('summary', { class: 'btn ghost head-btn' }, 'Display'),
    h('div', { class: 'display-pop' },
      h('p', { class: 'pop-label' }, 'Theme'), themeBtn,
      h('p', { class: 'pop-label' }, 'Detail'), picker,
      h('p', { class: 'pop-note' }, 'Lower detail runs smoother on older phones.')));
  head.append(menu);
  // close on Escape or a click elsewhere
  menu.addEventListener('keydown', ev => { if (ev.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
  document.addEventListener('pointerdown', ev => { if (menu.open && !menu.contains(ev.target)) menu.open = false; });
}

/* ---------- start ---------- */
async function init() {
  const [config, costs] = await Promise.all(['config', 'costs'].map(n => fetch(`data/${n}.json`).then(r => r.json())));
  app.config = { ...config, costs };
  app.config.colors.forEach((c, i) => document.documentElement.style.setProperty(`--p${i}`, c.hex));
  applyQuality(getQuality({ forced: params.get('quality') }), { save: false });
  await checkAssets();
  initTheme();
  initQualityPicker();
  $('new-game').onclick = confirmNewGame;

  if (params.has('test')) return runTestPage();

  if (params.get('join')) return openJoin(NET.normalizeCode(params.get('join')));
  if (params.get('host')) return openHost(NET.normalizeCode(params.get('host')));
  const names = params.get('names')?.split(',').map(x => x.trim()).filter(Boolean);
  if (names?.length) return start(params.get('seed') || 'frontier', names, { ready: params.has('ready') });
  showStart();
}

function showStart() {
  if (online()) leaveOnline();
  $('lobby').hidden = true;
  $('app').hidden = true;
  $('start').hidden = false;
  const list = $('name-list');
  const defaults = ['Isla', 'Corin', 'Wren', 'Bram', 'Juno'];
  const row = i => h('li', {}, chip(i, true), h('input', { 'aria-label': `Player ${i + 1} name`, value: defaults[i], maxlength: 18, required: true }));
  const sync = () => {
    $('add-player').disabled = list.children.length >= app.config.players.max;
    $('remove-player').disabled = list.children.length <= app.config.players.min;
  };
  list.replaceChildren(...[0, 1, 2].map(row));
  $('add-player').onclick = () => { if (list.children.length < app.config.players.max) list.append(row(list.children.length)); sync(); };
  $('remove-player').onclick = () => { if (list.children.length > app.config.players.min) list.lastElementChild.remove(); sync(); };
  sync();
  $('seed').value = params.get('seed') || `isle-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const saved = loadSave();
  $('resume').hidden = !saved;
  $('resume').onclick = () => resume(saved);
  $('start-form').onsubmit = ev => {
    ev.preventDefault();
    const names = [...list.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
    start($('seed').value.trim() || 'frontier', names);
  };
  $('host-online').onclick = () => openHost(null, list.querySelector('input')?.value.trim());
  list.querySelector('input')?.focus();
}

function start(seed, names, { ready = false } = {}) {
  try { app.game = createGame(app.config, seed, names); }
  catch (err) { toast(err.message); return; }
  app.names = names; app.mode = null; app.seen = new Set(); app.lastDice = null; app.logRendered = 0; FX.removeBanner();
  app.viewer = ready ? actorOf(app.game) : null;
  enterGame();
}
function resume(saved) {
  try { app.game = replay(app.config, saved.seed, saved.names, saved.history); }
  catch (err) { console.warn('Saved game could not be replayed:', err.message); clearSave(); toast('That saved game could not be loaded.'); return; }
  app.names = saved.names; app.mode = null; app.viewer = null; app.lastDice = JSON.stringify(app.game.dice); app.logRendered = 0; FX.removeBanner();
  app.seen = new Set(pieceKeys(app.game));
  enterGame();
}
function enterGame() {
  $('start').hidden = true;
  $('lobby').hidden = true;
  $('app').hidden = false;
  buildBoard();
  update();
}

/* ---------- saving (per browser; the engine needs only seed, names and actions) ---------- */
function save() {
  if (online()) return;
  try {
    if (app.game.phase === 'over') localStorage.removeItem(SAVE_KEY);
    else localStorage.setItem(SAVE_KEY, JSON.stringify({ seed: app.game.seed, names: app.names, history: app.game.history }));
  } catch { /* storage unavailable: play on without saving */ }
}
function loadSave() { try { const v = JSON.parse(localStorage.getItem(SAVE_KEY)); return v?.history ? v : null; } catch { return null; } }
function clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch { /* ignore */ } }

/* ---------- acting ---------- */
function act(action) {
  if (locked()) return false;
  if (online()) {   // the host applies it; the new view comes back through receiveView()
    app.mode = null;
    app.awaiting = true;
    render();
    const sent = app.net.send(action);
    if (!sent) { app.awaiting = false; render(); }
    return sent;
  }
  const prev = app.game;
  try { app.game = applyAction(prev, action); }
  catch (err) { toast(err.message); return false; }
  app.mode = null;
  save();
  present(prev, app.game);
  return true;
}

let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3800);
}

/* ---------- board: static layer ---------- */
function buildBoard() {
  const svg = $('board');
  const { board } = app.game;
  const sea = seaHexes(board.radius);
  const pts = sea.flatMap(x => hexCorners(x.q, x.r));
  const minX = Math.min(...pts.map(p => p.x)) * S - 4, maxX = Math.max(...pts.map(p => p.x)) * S + 4;
  const minY = Math.min(...pts.map(p => p.y)) * S - 4, maxY = Math.max(...pts.map(p => p.y)) * S + 4;
  svg.setAttribute('viewBox', `${f(minX)} ${f(minY)} ${f(maxX - minX)} ${f(maxY - minY)}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  const q = app.quality, rich = q !== 'low';
  const defs = s('defs', {},
    // Soft inner shadow for hexes (Medium and High)
    rich && s('filter', { id: 'inner', x: '-10%', y: '-10%', width: '120%', height: '120%' },
      s('feFlood', { 'flood-color': '#000', 'flood-opacity': '.55' }),
      s('feComposite', { in2: 'SourceAlpha', operator: 'out' }),
      s('feGaussianBlur', { stdDeviation: 5 }),
      s('feOffset', { dx: 0, dy: 2 }),
      s('feComposite', { in2: 'SourceAlpha', operator: 'in', result: 'shadow' }),
      s('feMerge', {}, s('feMergeNode', { in: 'SourceGraphic' }), s('feMergeNode', { in: 'shadow' }))),
    s('linearGradient', { id: 'bevel', x1: 0, y1: 0, x2: 0, y2: 1 },
      s('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '.38' }),
      s('stop', { offset: '.5', 'stop-color': '#fff', 'stop-opacity': '0' }),
      s('stop', { offset: '.5', 'stop-color': '#000', 'stop-opacity': '0' }),
      s('stop', { offset: '1', 'stop-color': '#000', 'stop-opacity': '.45' })),
    s('radialGradient', { id: 'token-shade', cx: '.4', cy: '.35', r: '.75' },
      s('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '.25' }),
      s('stop', { offset: '1', 'stop-color': '#000', 'stop-opacity': '.18' })),
    // Dark outline so tinted pieces read on any terrain (Medium and High; Low draws a plain outline instead)
    rich && s('filter', { id: 'piece-edge', x: '-30%', y: '-30%', width: '160%', height: '160%' },
      s('feMorphology', { in: 'SourceAlpha', operator: 'dilate', radius: 1.4, result: 'fat' }),
      s('feFlood', { 'flood-color': '#0a0e13', 'flood-opacity': '.9' }),
      s('feComposite', { in2: 'fat', operator: 'in', result: 'edge' }),
      s('feDropShadow', { in: 'edge', dx: 0, dy: 2, stdDeviation: 1.5, 'flood-opacity': '.6', result: 'drop' }),
      s('feMerge', {}, s('feMergeNode', { in: 'drop' }), s('feMergeNode', { in: 'SourceGraphic' }))),
    ...['settlement', 'city', 'road'].map(k => s('mask', { id: `mask-${k}`, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse', x: -40, y: -40, width: 80, height: 80 },
      s('image', { href: `images/piece-${k}.png`, x: -PIECE[k] / 2, y: -PIECE[k] / 2, width: PIECE[k], height: PIECE[k] }))),
    // Island shadow and the per-hex hover shadow are blurred once here, then only faded (Medium and High)
    rich && s('filter', { id: 'soft-shadow', x: '-20%', y: '-20%', width: '140%', height: '140%' }, s('feGaussianBlur', { stdDeviation: 4 })),
    rich && s('filter', { id: 'lift-shadow', x: '-30%', y: '-30%', width: '160%', height: '160%' }, s('feGaussianBlur', { stdDeviation: 6 }))
  );
  // Procedural textures (js/textures.js): terrain patterns and paper at every level; grain as specks or turbulence.
  defs.insertAdjacentHTML('beforeend', [
    ...TX.TERRAINS.map(tn => TX.terrainPattern(tn)),
    TX.paperPattern({ grain: rich }),
    rich ? TX.grainPattern() : '',
    q === 'high' ? TX.grainFilter() : ''
  ].join(''));

  const seaLayer = s('g', { class: 'sea-hexes', 'aria-hidden': 'true' },
    sea.map(x => s('polygon', { points: poly(hexCorners(x.q, x.r)), fill: 'rgba(143,211,255,.035)', stroke: 'rgba(143,211,255,.08)', 'stroke-width': 1 })));

  const beach = s('g', { id: 'beach', 'aria-hidden': 'true' }, board.hexes.map(hx => {
    const cs = hexCorners(hx.q, hx.r).map(c => ({ x: hx.x + (c.x - hx.x) * 1.2, y: hx.y + (c.y - hx.y) * 1.2 }));
    return s('polygon', { points: poly(cs), fill: '#ead9ad', stroke: '#ead9ad', 'stroke-width': 6, 'stroke-linejoin': 'round' });
  }));
  // One soft shadow under the whole island, offset down and right (Medium and High)
  const islandShadow = rich ? s('g', { id: 'island-shadow', 'aria-hidden': 'true', filter: 'url(#soft-shadow)', transform: 'translate(3 3)' },
    board.hexes.map(hx => s('polygon', { points: poly(hexCorners(hx.q, hx.r)), fill: 'rgba(0,0,0,.42)' }))) : null;
  const hexLayer = s('g', { id: 'hexes' }, board.hexes.map(drawHex));
  // Paper grain over the board: turbulence on High, static specks on Medium, none on Low
  const vb = svg.viewBox.baseVal;
  // Grain is clipped to the island and its beach, so no rectangle edge shows over the sea
  if (rich) defs.append(s('clipPath', { id: 'island-clip' }, board.hexes.map(hx => s('polygon', {
    points: poly(hexCorners(hx.q, hx.r).map(c => ({ x: hx.x + (c.x - hx.x) * 1.2, y: hx.y + (c.y - hx.y) * 1.2 })))
  }))));
  const grain = q === 'high'
    ? s('rect', { class: 'board-grain', x: vb.x, y: vb.y, width: vb.width, height: vb.height, filter: 'url(#grain)', 'clip-path': 'url(#island-clip)', 'pointer-events': 'none', 'aria-hidden': 'true' })
    : q === 'medium' ? s('rect', { class: 'board-grain', x: vb.x, y: vb.y, width: vb.width, height: vb.height, fill: 'url(#grain-dots)', 'clip-path': 'url(#island-clip)', 'pointer-events': 'none', 'aria-hidden': 'true' }) : null;
  const harborLayer = s('g', { id: 'harbors', 'aria-hidden': 'true' }, board.harbors.map(drawHarbor));
  const edgeLayer = s('g', { id: 'edge-targets' }, Object.values(board.edges).map(drawEdgeTarget));
  const vertexLayer = s('g', { id: 'vertex-targets' }, Object.values(board.vertices).map(drawVertexTarget));
  svg.replaceChildren(...[defs, seaLayer, beach, islandShadow, harborLayer, hexLayer, grain].filter(Boolean),
    s('g', { id: 'roads', 'aria-hidden': 'true' }), s('g', { id: 'buildings', 'aria-hidden': 'true' }),
    drawRobber(), s('g', { id: 'ghost', 'aria-hidden': 'true' }), edgeLayer, vertexLayer);
  svg.onkeydown = arrowNav;
}
const PIECE = { settlement: 30, city: 38, road: 48 };

/** A tinted piece with an outline: the filter on Medium/High, a dark masked copy behind it on Low. */
function pieceBody(body, size, kind) {
  if (app.quality !== 'low') return s('g', { filter: 'url(#piece-edge)' }, body);
  const edge = have[`piece-${kind}`]
    ? s('rect', { x: -size * .55, y: -size * .55, width: size * 1.1, height: size * 1.1, fill: '#0a0e13', opacity: '.85', mask: `url(#mask-${kind})`, transform: 'scale(1.08)' })
    : null;
  return s('g', {}, edge, body);
}

/** A small pennant in the owner's colour on top of a city; it sways on High. */
function pennant(color, vid) {
  const delay = (parseInt(vid.replace(/\D/g, '').slice(-3), 10) % 40) / 10;
  return s('g', { class: 'pennant', style: `animation-delay:-${delay}s`, 'aria-hidden': 'true' },
    s('line', { x1: 7, y1: -12, x2: 7, y2: -27, stroke: '#2a2219', 'stroke-width': 1.4, 'stroke-linecap': 'round' }),
    s('path', { d: 'M7.6,-27 L18,-24 L7.6,-20.5 Z', fill: color, stroke: '#0a0e13', 'stroke-width': .8, 'stroke-linejoin': 'round' }));
}

/** Smoke rises from one settlement: the current player's newest, else the newest on the board. */
function smokeVertex(g) {
  const order = [];
  for (const a of g.history || []) if (a.type === 'placeSettlement' || a.type === 'buildSettlement') order.push(a);
  const live = order.filter(a => g.buildings[a.vertex]?.kind === 'settlement');
  const mine = live.filter(a => a.player === g.current);
  const pick = (mine.length ? mine : live).at(-1);
  if (pick) return pick.vertex;
  return Object.keys(g.buildings).find(v => g.buildings[v].kind === 'settlement') ?? null;   // views carry no history
}
function smoke() {
  return s('g', { class: 'smoke', 'aria-hidden': 'true', transform: 'translate(5 -15)' },
    [0, 1, 2].map(i => s('circle', { cx: 0, cy: 0, r: 3, fill: 'rgba(233,228,218,.75)', style: `animation-delay:${i * 2}s` })));
}
const poly = corners => corners.map(c => `${f(c.x * S)},${f(c.y * S)}`).join(' ');

function hexLabel(hx) { return `${app.config.terrains[hx.terrain].label}${hx.token ? ` ${hx.token}` : ''}`; }

function drawHex(hx) {
  const t = app.config.terrains[hx.terrain];
  const cx = hx.x * S, cy = hx.y * S;
  const corners = hexCorners(hx.q, hx.r);
  const inset = corners.map(c => ({ x: hx.x + (c.x - hx.x) * .93, y: hx.y + (c.y - hx.y) * .93 }));
  const hot = app.config.hotNumbers.includes(hx.token);
  const rich = app.quality !== 'low';
  const g = s('g', { class: 'hex', id: `hex-${hx.id}`, 'data-terrain': hx.terrain, role: 'button', 'data-x': cx, 'data-y': cy, 'data-hex': hx.id, tabindex: -1 },
    // Pre-blurred shadow that fades in as the hex lifts (Medium and High)
    rich ? s('polygon', { class: 'hex-shadow', points: poly(corners), fill: 'rgba(0,0,0,.55)', filter: 'url(#lift-shadow)', transform: 'translate(4 7)' }) : null,
    s('polygon', { class: 'hex-fill', points: poly(corners), fill: t.fill, filter: rich ? 'url(#inner)' : null }),
    s('polygon', { class: 'hex-pattern', points: poly(corners), fill: `url(#pat-${hx.terrain})`, 'pointer-events': 'none' }),
    s('polygon', { points: poly(inset), fill: 'none', stroke: 'url(#bevel)', 'stroke-width': 4 }),
    s('polygon', { class: 'hex-ring', points: poly(corners) }),
    s('polygon', { class: 'hex-glow', points: poly(inset), fill: 'rgba(232,176,75,.32)', stroke: '#e8b04b', 'stroke-width': 3, opacity: 0 }),
    have[`icon-${hx.terrain}`]
      ? s('image', { class: 'terrain-icon', href: `images/icon-${hx.terrain}.png`, x: cx - 16, y: cy - 34, width: 32, height: 32 })
      : s('circle', { class: 'terrain-icon', cx, cy: cy - 18, r: 11, fill: 'rgba(10,14,19,.25)', stroke: 'rgba(233,228,218,.4)' }),
    hx.terrain === 'barrens'
      ? s('text', { x: cx, y: cy + 16, 'text-anchor': 'middle', 'font-size': 11, fill: '#3b2f1e', 'font-style': 'italic', style: 'font-family:var(--serif);font-weight:600' }, 'The Barrens')
      : null,
    hx.token ? s('g', { class: 'token' },
      s('circle', { class: 'token-disc', cx, cy: cy + 13, r: 15.5, fill: 'url(#paper)', stroke: hot ? '#e8b04b' : 'rgba(10,14,19,.45)', 'stroke-width': hot ? 2.2 : 1 }),
      s('circle', { cx, cy: cy + 13, r: 15.5, fill: 'url(#token-shade)' }),
      s('text', { class: 'token-num', x: cx, y: cy + 18, 'text-anchor': 'middle', 'font-size': 17, fill: hot ? '#a5650f' : '#2a2219' }, hx.token),
      s('g', {}, Array.from({ length: R.pips(hx.token) }, (_, i) => s('circle', { cx: cx + (i - (R.pips(hx.token) - 1) / 2) * 3.4, cy: cy + 23.5, r: 1.1, fill: hot ? '#a5650f' : '#2a2219' })))
    ) : null
  );
  g.addEventListener('click', () => clickHex(hx.id));
  g.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); clickHex(hx.id); } });
  return g;
}

function drawHarbor(hb) {
  const V = app.game.board.vertices;
  const a = V[hb.vertices[0]], b = V[hb.vertices[1]];
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, len = Math.hypot(mx, my);
  const bx = (mx + mx / len * .62) * S, by = (my + my / len * .62) * S;
  const label = hb.kind === 'any' ? `${hb.rate}:1` : `${hb.rate}:1`;
  return s('g', { class: 'harbor' },
    [a, b].map(v => s('line', { x1: v.x * S, y1: v.y * S, x2: bx, y2: by, stroke: '#c9a57a', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-dasharray': '1 4', opacity: '.85' })),
    s('circle', { class: 'harbor-badge', cx: bx, cy: by, r: 15, fill: '#111820', stroke: '#c9a57a', 'stroke-width': 1.2 }),
    hb.kind !== 'any'
      ? (have[`icon-${hb.kind}`] ? s('image', { href: `images/icon-${hb.kind}.png`, x: bx - 8, y: by - 14, width: 16, height: 16 })
        : s('circle', { cx: bx, cy: by - 6, r: 5, fill: app.config.terrains[hb.kind].fill }))
      : s('text', { x: bx, y: by - 3, 'text-anchor': 'middle', 'font-size': 7, fill: '#868b93', 'font-style': 'italic' }, 'Any'),
    s('text', { class: 'harbor-rate', x: bx, y: by + (hb.kind === 'any' ? 7 : 9), 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 600, fill: '#e8dcc4' }, label)
  );
}

function drawEdgeTarget(e) {
  const V = app.game.board.vertices;
  const a = V[e.a], b = V[e.b];
  const mx = (a.x + b.x) / 2 * S, my = (a.y + b.y) / 2 * S;
  const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  const r = s('rect', { class: 'edg', id: `edge-${e.id}`, role: 'button', tabindex: -1, 'data-x': mx, 'data-y': my, 'data-edge': e.id,
    x: -17, y: -6, width: 34, height: 12, rx: 5, transform: `translate(${f(mx)} ${f(my)}) rotate(${f(ang)})` });
  r.addEventListener('click', () => clickEdge(e.id));
  ghostHandlers(r, () => ({ kind: 'road', x: mx, y: my, ang }));
  r.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); clickEdge(e.id); } });
  return r;
}
function drawVertexTarget(v) {
  const c = s('circle', { class: 'vtx', id: `vtx-${v.id}`, role: 'button', tabindex: -1, 'data-x': v.x * S, 'data-y': v.y * S, 'data-vertex': v.id, cx: f(v.x * S), cy: f(v.y * S), r: 11 });
  c.addEventListener('click', () => clickVertex(v.id));
  ghostHandlers(c, () => ({ kind: app.mode === 'city' ? 'city' : 'settlement', x: v.x * S, y: v.y * S, ang: 0 }));
  c.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); clickVertex(v.id); } });
  return c;
}
function drawRobber() {
  return s('g', { id: 'robber', 'aria-hidden': 'true' }, s('g', { id: 'robber-body' },
    s('ellipse', { cx: 0, cy: 17, rx: 14, ry: 3.5, fill: 'rgba(0,0,0,.45)' }),
    s('path', { d: 'M0,-21 C9,-21 13,-13 13,-5 C13,3 16,10 17,17 L-17,17 C-16,10 -13,3 -13,-5 C-13,-13 -9,-21 0,-21 Z', fill: '#151b23', stroke: '#3a4350', 'stroke-width': 1.2 }),
    s('path', { d: 'M0,-15 C5,-15 7,-10 7,-6 C7,-1 4,2 0,2 C-4,2 -7,-1 -7,-6 C-7,-10 -5,-15 0,-15 Z', fill: '#05070a' }),
    s('path', { d: 'M-13,-5 C-8,0 8,0 13,-5', fill: 'none', stroke: '#2a323d', 'stroke-width': 1 })));
}

/* ---------- board: dynamic layer ---------- */
function pieceKeys(g) {
  return [...Object.entries(g.buildings).map(([v, b]) => `b:${v}:${b.kind}`), ...Object.keys(g.roads).map(e => `r:${e}`)];
}
function targets() {
  const g = app.game;
  const legal = legalNow();
  const t = { hexes: new Set(), vertices: new Set(), edges: new Set(), legal };
  for (const a of legal) {
    if (a.type === 'moveRobber') t.hexes.add(a.hex);
    if (g.phase === 'setup' && a.type === 'placeSettlement') t.vertices.add(a.vertex);
    if (g.phase === 'setup' && a.type === 'placeRoad') t.edges.add(a.edge);
    if (g.phase === 'charter' && a.type === 'buildRoad') t.edges.add(a.edge);
    if (g.phase === 'main' && app.mode === 'road' && a.type === 'buildRoad') t.edges.add(a.edge);
    if (g.phase === 'main' && app.mode === 'settlement' && a.type === 'buildSettlement') t.vertices.add(a.vertex);
    if (g.phase === 'main' && app.mode === 'city' && a.type === 'buildCity') t.vertices.add(a.vertex);
  }
  return t;
}

const motionOn = () => !FX.prefersReducedMotion();
const pendingClass = key => (!app.seen.has(key) && app.busy && motionOn() ? 'fx-pending' : '');

function renderBoard(t) {
  const g = app.game, B = g.board;
  const hidden = !iCanAct();
  // Pieces
  const roads = $('roads'), builds = $('buildings');
  roads.replaceChildren(...Object.entries(g.roads).map(([eid, p]) => {
    const e = B.edges[eid], a = B.vertices[e.a], b = B.vertices[e.b];
    const mx = (a.x + b.x) / 2 * S, my = (a.y + b.y) / 2 * S, ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    const key = `r:${eid}`;
    const body = have['piece-road']
      ? s('rect', { x: -PIECE.road / 2, y: -PIECE.road / 2, width: PIECE.road, height: PIECE.road, fill: colorOf(p), mask: 'url(#mask-road)' })
      : s('rect', { x: -21, y: -5, width: 42, height: 10, rx: 4, fill: colorOf(p) });
    const shade = have['piece-road']
      ? s('rect', { x: -PIECE.road / 2 + 1.5, y: -PIECE.road / 2 + 2, width: PIECE.road, height: PIECE.road, fill: 'rgba(0,0,0,.35)', mask: 'url(#mask-road)' })
      : s('rect', { x: -20, y: -3, width: 42, height: 10, rx: 4, fill: 'rgba(0,0,0,.35)' });
    return s('g', { transform: `translate(${f(mx)} ${f(my)}) rotate(${f(ang)})` },
      s('g', { class: pendingClass(key), 'data-key': key }, shade, pieceBody(body, PIECE.road, 'road')));
  }));
  const smokeAt = app.quality === 'high' ? smokeVertex(g) : null;
  builds.replaceChildren(...Object.entries(g.buildings).map(([vid, b]) => {
    const v = B.vertices[vid], x = v.x * S, y = v.y * S, k = b.kind, size = PIECE[k];
    const key = `b:${vid}:${k}`;
    const body = have[`piece-${k}`]
      ? s('rect', { x: -size / 2, y: -size / 2, width: size, height: size, fill: colorOf(b.player), mask: `url(#mask-${k})` })
      : s('path', { d: k === 'city' ? 'M-15,13 L-15,-3 L-6,-11 L3,-3 L3,-6 L15,-6 L15,13 Z' : 'M-11,11 L-11,-2 L0,-12 L11,-2 L11,11 Z', fill: colorOf(b.player) });
    return s('g', { transform: `translate(${f(x)} ${f(y)})` },
      s('g', { class: pendingClass(key), 'data-key': key },
        s('ellipse', { class: 'contact', cx: 1, cy: size * .36, rx: size * .44, ry: 3.6, fill: 'rgba(0,0,0,.38)' }),
        pieceBody(body, size, k),
        k === 'city' && app.quality === 'high' ? pennant(colorOf(b.player), vid) : null,
        smokeAt === vid ? smoke() : null,
        s('circle', { cx: size * .3, cy: size * .3, r: 7, fill: '#0a0e13', stroke: colorOf(b.player), 'stroke-width': 1.5 }),
        s('text', { x: size * .3, y: size * .3 + 3.2, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 600, fill: '#e9e4da' }, letterOf(b.player))));
  }));
  for (const k of pieceKeys(g)) app.seen.add(k);

  // Robber
  const rob = B.hexes.find(x => x.id === B.robber);
  $('robber').style.transform = `translate(${f(rob.x * S)}px, ${f(rob.y * S - 16)}px)`;

  // Hexes
  for (const hx of B.hexes) {
    const el = $(`hex-${hx.id}`);
    const legal = !hidden && t.hexes.has(hx.id);
    el.classList.toggle('legal', legal);
    el.classList.toggle('robbed', hx.id === B.robber);
    el.setAttribute('aria-label', `${hexLabel(hx)} hex${hx.id === B.robber ? ', the robber is here' : ''}${legal ? '. Move the robber here' : ''}`);
    el.setAttribute('aria-disabled', legal ? 'false' : 'true');
  }
  // Vertices
  for (const v of Object.values(B.vertices)) {
    const el = $(`vtx-${v.id}`);
    const legal = !hidden && t.vertices.has(v.id);
    const b = g.buildings[v.id];
    const harbor = B.harbors.find(hb => hb.vertices.includes(v.id));
    el.classList.toggle('legal', legal);
    el.setAttribute('aria-label', [
      `Corner touching ${v.hexes.map(id => hexLabel(B.hexes.find(x => x.id === id))).join(', ')}`,
      harbor ? `harbor ${harbor.rate} to 1${harbor.kind === 'any' ? '' : ` for ${resLabel(harbor.kind)}`}` : null,
      b ? `${nameOf(b.player)}'s ${b.kind}` : null,
      legal ? (app.mode === 'city' ? 'Upgrade to a city here' : 'Build a settlement here') : null
    ].filter(Boolean).join('. '));
    el.setAttribute('aria-disabled', legal ? 'false' : 'true');
  }
  // Edges
  for (const e of Object.values(B.edges)) {
    const el = $(`edge-${e.id}`);
    const legal = !hidden && t.edges.has(e.id);
    const owner = g.roads[e.id];
    el.classList.toggle('legal', legal);
    el.setAttribute('aria-label', [
      `Edge ${e.hexes.length > 1 ? 'between' : 'on the coast of'} ${e.hexes.map(id => hexLabel(B.hexes.find(x => x.id === id))).join(' and ')}`,
      owner != null ? `${nameOf(owner)}'s road` : null,
      legal ? 'Build a road here' : null
    ].filter(Boolean).join('. '));
    el.setAttribute('aria-disabled', legal ? 'false' : 'true');
  }
  // Tab order: every legal target is a tab stop; otherwise one entry point per group, arrows do the rest.
  for (const [layer, sel] of [['hexes', '.hex'], ['vertex-targets', '.vtx'], ['edge-targets', '.edg']]) {
    const all = [...$(layer).querySelectorAll(sel)];
    const legal = all.filter(x => x.classList.contains('legal'));
    all.forEach(x => x.setAttribute('tabindex', '-1'));
    (legal.length ? legal : layer === 'hexes' ? [all[0]] : []).forEach(x => x.setAttribute('tabindex', '0'));
  }
}

function arrowNav(ev) {
  const dirs = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  if (ev.key === 'Escape' && app.mode) { app.mode = null; update(); return; }
  const d = dirs[ev.key];
  const cur = document.activeElement;
  if (!d || !cur?.dataset?.x) return;
  ev.preventDefault();
  const cls = cur.classList.contains('hex') ? '.hex' : cur.classList.contains('vtx') ? '.vtx' : '.edg';
  const x0 = +cur.dataset.x, y0 = +cur.dataset.y;
  let best = null, bestScore = Infinity;
  for (const el of $('board').querySelectorAll(cls)) {
    if (el === cur) continue;
    const dx = +el.dataset.x - x0, dy = +el.dataset.y - y0;
    const along = dx * d[0] + dy * d[1];
    if (along <= 4) continue;
    const across = Math.abs(dx * d[1] - dy * d[0]);
    const score = along + across * 2;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  best?.focus();
}

/* ---------- board clicks ---------- */
function clickVertex(v) {
  const g = app.game;
  if (locked() || !iCanAct()) return;
  const a = targets().legal.find(x => x.vertex === v && (
    (g.phase === 'setup' && x.type === 'placeSettlement') ||
    (app.mode === 'settlement' && x.type === 'buildSettlement') ||
    (app.mode === 'city' && x.type === 'buildCity')));
  if (a) act(a);
}
function clickEdge(e) {
  const g = app.game;
  if (locked() || !iCanAct()) return;
  const a = targets().legal.find(x => x.edge === e && (
    (g.phase === 'setup' && x.type === 'placeRoad') ||
    (g.phase === 'charter' && x.type === 'buildRoad') ||
    (app.mode === 'road' && x.type === 'buildRoad')));
  if (a) act(a);
}
function clickHex(hexId) {
  const g = app.game;
  if (locked() || !iCanAct() || g.phase !== 'robber') return;
  const options = legalNow().filter(a => a.type === 'moveRobber' && a.hex === hexId);
  if (!options.length) return;
  if (options.length === 1) { act(options[0]); return; }
  dialog({
    title: 'Take a card from',
    body: [h('p', {}, 'Choose a player beside this hex. You take one of their cards at random.'),
      h('div', { class: 'choices' }, options.map(o => h('button', { class: 'choice', type: 'button', onclick: () => { closeDialog(); act(o); } },
        chip(o.victim), nameOf(o.victim), h('small', {}, plural(cardCount(g.players[o.victim]), 'card')))))],
    actions: [{ label: 'Choose another hex', onClick: closeDialog }]
  });
}

/* ---------- panel ---------- */
function update() {
  const g = app.game;
  if (g.phase === 'over') { if (!online()) app.viewer = null; render(); showGameOver(); return; }
  if (online()) { render(); openDiscardIfNeeded(); return; }
  const actor = actorOf(g);
  if (actor !== app.viewer) { render(); showPass(actor); return; }
  render();
}

function render() {
  const g = app.game;
  const t = targets();
  hideGhost();
  renderBoard(t);
  renderPanel(t);
}

function waitingText(g, who) {
  const n = nameOf(who);
  switch (g.phase) {
    case 'setup': return `Waiting for ${n} to place a ${g.setup.step}.`;
    case 'roll': return `Waiting for ${n} to roll.`;
    case 'discard': return `Waiting for ${Object.keys(g.pending.discards).map(i => nameOf(+i)).join(' and ')} to discard.`;
    case 'robber': return `Waiting for ${n} to move the robber.`;
    case 'charter': return `Waiting for ${n} to build charter roads.`;
    case 'trade': return g.trade.from === mySeat() ? `Waiting for ${nameOf(g.trade.to)} to answer your offer.` : `${nameOf(g.trade.from)} has offered ${nameOf(g.trade.to)} a trade.`;
    case 'main': return `Waiting for ${n} to finish their turn.`;
    default: return '';
  }
}

function prompt(g, actor) {
  if (online() && !iCanAct() && g.phase !== 'over') return waitingText(g, actor);
  const p = g.players[actor]?.name;
  switch (g.phase) {
    case 'setup': {
      const first = g.setup.index < g.players.length;
      return g.setup.step === 'settlement'
        ? `Place your ${first ? 'first' : 'second'} settlement on a <em>highlighted corner</em>.${first ? '' : ' It collects one of each resource around it.'}`
        : 'Place a road on a <em>highlighted edge</em> beside it.';
    }
    case 'roll': return 'Roll the dice to start your turn.';
    case 'discard': return `The robber came. Discard <em>${g.pending.discards[actor]}</em> cards.`;
    case 'robber': return 'Move the robber: choose a <em>highlighted hex</em>.';
    case 'charter': return `Charter: build up to ${g.freeRoads} free road${g.freeRoads === 1 ? '' : 's'} on a <em>highlighted edge</em>.`;
    case 'trade': return `${nameOf(g.trade.from)} offers you ${handText(g.trade.give)} for ${handText(g.trade.get)}.`;
    case 'main':
      if (app.mode) return `Choose a <em>highlighted ${app.mode === 'road' ? 'edge' : 'corner'}</em> for your ${app.mode}. Press Esc to cancel.`;
      return 'Build, trade or play a card, then end your turn.';
    case 'over': return `${p} has won.`;
    default: return '';
  }
}

function renderPanel(t) {
  const g = app.game;
  const actor = actorNow();
  const me = mySeat();
  const shown = online() ? me !== null : me !== null && me === actor;
  $('panel').style.setProperty('--turn-color', colorOf(g.current));
  const d = app.display || displayFrom(g);
  const where = online() ? `room ${app.net.code}` : `seed ${g.seed}`;
  $('turn-info').textContent = g.phase === 'setup' ? `Setup · ${where}` : `Turn ${g.turn} · ${where}`;
  renderNetStatus();

  // Current
  const who = actor ?? g.current;
  $('current').replaceChildren(
    h('div', { class: 'who' }, chip(who, true), h('span', { class: 'name' }, nameOf(who)),
      who !== g.current ? h('span', { class: 'meta', style: 'color:var(--muted);font-size:12px' }, `(on ${nameOf(g.current)}'s turn)`) : null),
    (() => { const pEl = h('p', { class: 'prompt' }); pEl.innerHTML = prompt(g, who); return pEl; })());

  // Players
  $('players').replaceChildren(...g.players.map((pl, i) => {
    const pub = R.publicPoints(g, i), hid = R.hiddenPoints(g, i);
    const awards = Object.keys(g.config.awards).filter(k => g.awards[k]?.player === i);
    const showHidden = shown && i === me && hid > 0;
    return h('li', { class: i === g.current ? 'turn' : '', 'data-player': i, 'aria-label': `${pl.name}: ${pub} victory points${showHidden ? ` plus ${hid} hidden` : ''}, ${cardCount(pl)} resource cards, ${devCount(pl)} development cards${awards.length ? `, holds ${awards.map(k => g.config.awards[k].label).join(' and ')}` : ''}${i === g.current ? ', taking this turn' : ''}` },
      chip(i),
      h('div', {},
        h('div', { class: 'pname' }, pl.name, i === g.current ? h('small', {}, 'Playing') : null, online() && i === me ? h('small', { class: 'you' }, 'You') : null,
          online() && app.net.online?.[i] === false ? h('small', { class: 'away' }, 'Offline') : null),
        h('div', { class: 'meta' }, h('span', { 'data-count': i }, plural(d.cards[i], 'card')), ' · ', h('span', { 'data-dev': i }, `${d.dev[i]} dev`), ` · ${plural(pl.played.privateer, 'privateer')}`,
          awards.map(k => h('span', { class: 'award', title: g.config.awards[k].label }, g.config.awards[k].label)))),
      h('div', { class: 'vp' }, h('span', { 'data-vp': i }, String(d.vp[i] + (showHidden ? hid : 0))), h('small', {}, showHidden ? `VP (${hid} hidden)` : 'VP')));
  }));

  // Hand
  const hand = shown ? g.players[me].hand : null;
  $('hand').classList.toggle('hidden-hand', !shown);
  $('hand').setAttribute('aria-label', shown ? `${nameOf(me)}'s hand` : 'Hand hidden');
  $('tiles').replaceChildren(...g.config.resources.map(r => {
    const n = hand ? (d.hand && d.viewer === me ? d.hand[r] : hand[r]) : 0;
    return h('div', { class: `tile${n ? '' : ' zero'}`, 'data-tile': r, role: 'img', 'aria-label': shown ? `${resLabel(r)}: ${n}` : `${resLabel(r)}: hidden` },
      resIcon(r), h('span', { class: 'rname' }, resLabel(r)), h('span', { class: 'count' }, shown ? String(n) : '–'));
  }));
  const cards = shown ? groupCards(g.players[me].cards) : [];
  $('cards').replaceChildren(...cards.map(([type, list]) => {
    const def = g.config.cards[type];
    const can = playable(g, me, type) && ['roll', 'main'].includes(g.phase);
    const fresh = list.every(c => c.turn >= g.turn);
    return h('div', { class: 'card-row' },
      h('div', {}, h('span', { class: 'cname' }, `${def.label}${list.length > 1 ? ` ×${list.length}` : ''}`), h('span', { class: 'ctext' }, def.text)),
      type === 'monument' ? h('span', { class: 'meta', style: 'font-size:11px;color:var(--brass)' }, `+${list.length} VP`)
        : h('button', { class: 'btn', type: 'button', disabled: !can || locked(), title: fresh ? 'Bought this turn: play it from your next turn.' : g.cardPlayed ? 'One card per turn.' : '', onclick: () => playCard(type) }, 'Play'));
  }));

  // Dice
  const dkey = JSON.stringify(g.dice);
  app.lastDice = dkey;
  [0, 1].forEach(i => drawDie($(`die${i}`), g.dice?.[i]));
  $('dice').setAttribute('aria-label', g.dice ? `Dice: ${g.dice[0]} and ${g.dice[1]}` : 'Dice not rolled this turn');
  $('dice-total').replaceChildren(...(g.dice ? [String(g.dice[0] + g.dice[1]), h('small', {}, g.dice[0] + g.dice[1] === 7 ? 'The robber moves' : 'rolled')] : [h('small', {}, g.phase === 'setup' ? 'Setup' : 'Not rolled')]));

  // Actions
  $('actions').replaceChildren(...(shown && iCanAct() ? actionButtons(g, me, t) : [h('p', { class: 'hint' }, online() ? waitingText(g, actor ?? g.current) : 'Waiting for the next player.')]));

  // Log
  renderLog(g);
}
function groupCards(cards) {
  const m = new Map();
  for (const c of cards) { if (!m.has(c.type)) m.set(c.type, []); m.get(c.type).push(c); }
  return [...m.entries()];
}
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
function drawDie(el, v) {
  el.replaceChildren(...Array.from({ length: 9 }, (_, i) => h('i', { style: v && PIPS[v].includes(i) ? 'visibility:visible' : '' })));
  el.classList.toggle('blank', !v);
}

function actionButtons(g, me, t) {
  const L = t.legal;
  const has = type => L.some(a => a.type === type);
  const btn = (label, onClick, { primary = false, disabled = false, wide = false, cost = null, on = false, title = '' } = {}) =>
    h('button', { class: `btn${primary ? ' primary' : ''}${wide ? ' wide' : ''}${on ? ' on' : ''}`, type: 'button', disabled: disabled || locked(), title: title || null, 'aria-pressed': on ? 'true' : null, onclick: onClick },
      label, cost ? h('span', { class: 'cost' }, cost) : null);
  const cost = k => R.costLabel(g, g.config.costs[k]);
  switch (g.phase) {
    case 'setup': return [h('p', { class: 'hint' }, g.setup.step === 'settlement' ? 'Settlements must be at least two edges apart.' : 'Roads join your settlement to the coast and to new corners.')];
    case 'roll': return [btn('Roll the dice', () => act(A.roll(me)), { primary: true, wide: true }),
      has('playCard') ? h('p', { class: 'hint' }, 'You can play a Privateer before you roll.') : null].filter(Boolean);
    case 'discard': return [btn(`Choose ${g.pending.discards[me]} cards to discard`, () => discardDialog(), { primary: true, wide: true })];
    case 'robber': return [h('p', { class: 'hint' }, 'Hexes you can move the robber to are outlined. Players beside your choice can be robbed.')];
    case 'charter': return [btn('Finish the charter', () => act(A.finishCharter(me)), { wide: true })];
    case 'trade': {
      const canAccept = L.some(a => a.type === 'respondTrade' && a.accept);
      return [btn('Accept', () => act(A.respondTrade(me, true)), { primary: true, disabled: !canAccept, title: canAccept ? '' : "You don't have those cards." }),
        btn('Decline', () => act(A.respondTrade(me, false)))];
    }
    case 'main': {
      const modeBtn = (k, type) => btn(app.mode === k ? `Cancel ${k}` : `Build ${k}`, () => { app.mode = app.mode === k ? null : k; render(); focusFirstTarget(); },
        { disabled: !has(type) && app.mode !== k, cost: cost(k), on: app.mode === k });
      return [
        modeBtn('road', 'buildRoad'), modeBtn('settlement', 'buildSettlement'), modeBtn('city', 'buildCity'),
        btn('Buy a card', () => act(A.buyCard(me)), { disabled: !has('buyCard'), cost: `${cost('card')} · ${g.deckCount ?? g.deck.length} left` }),
        btn('Trade with the bank', () => bankDialog(), { disabled: !has('maritimeTrade'), cost: rateSummary(g, me) }),
        btn('Offer a trade', () => offerDialog(), { disabled: !has('proposeTrade'), cost: 'to another player' }),
        btn('End turn', () => act(A.endTurn(me)), { primary: true, wide: true })
      ];
    }
    default: return [];
  }
}
function rateSummary(g, p) {
  const rates = g.config.resources.map(r => R.tradeRate(g, p, r));
  const min = Math.min(...rates);
  return min === g.config.harbors.bankRate ? `${min} for 1` : `best ${min} for 1`;
}
function focusFirstTarget() {
  requestAnimationFrame(() => $('board').querySelector('.vtx.legal, .edg.legal, .hex.legal')?.focus());
}

/* ---------- cards ---------- */
function playCard(type) {
  const g = app.game, me = mySeat();
  if (type === 'windfall') {
    return stepperDialog({ title: 'Windfall', text: 'Take any 2 resources from the bank.', total: 2, max: () => 2,
      onOk: picks => act(A.playCard(me, 'windfall', { resources: Object.entries(picks).flatMap(([r, n]) => Array(n).fill(r)) })) });
  }
  if (type === 'embargo') {
    return dialog({
      title: 'Embargo', body: [h('p', {}, 'Name a resource. Every other player gives you all of theirs.'),
        h('div', { class: 'choices' }, g.config.resources.map(r => h('button', { class: 'choice', type: 'button', onclick: () => { closeDialog(); act(A.playCard(me, 'embargo', { resource: r })); } }, resIcon(r), resLabel(r))))],
      actions: [{ label: 'Cancel', onClick: closeDialog }]
    });
  }
  act(A.playCard(me, type));
  if (app.game.phase === 'robber' || app.game.phase === 'charter') focusFirstTarget();
}

/* ---------- dialogs ---------- */
let lastFocus = null;
function dialog({ title, body, actions, cancellable = true }) {
  lastFocus = document.activeElement;
  $('modal-title').textContent = title;
  $('modal-body').replaceChildren(...[body].flat());
  $('modal-actions').replaceChildren(...actions.map(a => h('button', { class: `btn${a.primary ? ' primary' : ''}`, type: 'button', id: a.id || null, disabled: a.disabled || null, onclick: a.onClick }, a.label)));
  const m = $('modal');
  m.hidden = false;
  m.onkeydown = ev => {
    if (ev.key === 'Escape' && cancellable) closeDialog();
    if (ev.key === 'Tab') trapTab(ev, m);
  };
  requestAnimationFrame(() => m.querySelector('button:not(:disabled), input')?.focus());
}
function closeDialog() { $('modal').hidden = true; lastFocus?.focus?.(); }
function trapTab(ev, root) {
  const els = [...root.querySelectorAll('button:not(:disabled), input, [tabindex="0"]')];
  if (!els.length) return;
  const first = els[0], last = els[els.length - 1];
  if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
  else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
}

/** Steppers for each resource. `max(r)` caps each row; `total` (if set) must be met exactly. */
function steppers(state, max, onChange, sub = () => '') {
  return h('div', { class: 'steps' }, app.config.resources.map(r => {
    const out = h('output', { 'aria-live': 'polite' }, '0');
    const minus = h('button', { type: 'button', 'aria-label': `One less ${resLabel(r)}`, disabled: true }, '−');
    const plus = h('button', { type: 'button', 'aria-label': `One more ${resLabel(r)}` }, '+');
    const sync = () => { out.textContent = state[r]; minus.disabled = state[r] <= 0; plus.disabled = state[r] >= max(r); onChange(); };
    minus.onclick = () => { if (state[r] > 0) { state[r]--; sync(); syncAll(); } };
    plus.onclick = () => { if (state[r] < max(r)) { state[r]++; sync(); syncAll(); } };
    syncers.push(sync);
    return h('div', { class: 'step' }, resIcon(r), h('span', { class: 'rname' }, resLabel(r), h('small', {}, sub(r))), minus, out, plus);
  }));
}
let syncers = [];
function syncAll() { syncers.forEach(fn => fn()); }

function stepperDialog({ title, text, total, max, onOk, cancellable = true, sub }) {
  const pick = R.emptyHand(app.config.resources);
  syncers = [];
  const sum = () => R.handSize(pick);
  const okId = 'dlg-ok';
  const capped = r => Math.min(max(r), pick[r] + (total - sum()));
  const body = [h('p', {}, text), steppers(pick, capped, () => { const b = $(okId); if (b) b.disabled = sum() !== total; }, sub)];
  dialog({ title, body, cancellable, actions: [
    ...(cancellable ? [{ label: 'Cancel', onClick: closeDialog }] : []),
    { label: 'Confirm', primary: true, id: okId, disabled: true, onClick: () => { if (sum() !== total) return; closeDialog(); onOk({ ...pick }); } }
  ] });
  syncAll();
}

function discardDialog() {
  const g = app.game, me = mySeat(), need = g.pending.discards[me], hand = g.players[me].hand;
  stepperDialog({ title: `Discard ${need} cards`, text: `You hold ${R.handSize(hand)} cards. Choose ${need} to give up.`, total: need, cancellable: false,
    max: r => hand[r], sub: r => `of ${hand[r]}`, onOk: cards => act(A.discard(me, cards)) });
}

function bankDialog() {
  const g = app.game, me = mySeat(), hand = g.players[me].hand;
  let give = null, get = null;
  const okBtn = () => $('dlg-ok');
  const giveRow = h('div', { class: 'choices', role: 'group', 'aria-label': 'Give' });
  const getRow = h('div', { class: 'choices', role: 'group', 'aria-label': 'Get' });
  const draw = () => {
    giveRow.replaceChildren(...g.config.resources.map(r => {
      const rate = R.tradeRate(g, me, r);
      return h('button', { class: 'choice', type: 'button', 'aria-pressed': String(give === r), disabled: hand[r] < rate, onclick: () => { give = r; if (get === r) get = null; draw(); } },
        resIcon(r), resLabel(r), h('small', {}, `${rate} for 1`));
    }));
    getRow.replaceChildren(...g.config.resources.map(r => h('button', { class: 'choice', type: 'button', 'aria-pressed': String(get === r), disabled: r === give, onclick: () => { get = r; draw(); } }, resIcon(r), resLabel(r))));
    if (okBtn()) okBtn().disabled = !(give && get);
  };
  dialog({ title: 'Trade with the bank', body: [h('p', {}, 'Harbors you have built on improve your rate.'), h('div', { class: 'sub' }, 'Give'), giveRow, h('div', { class: 'sub' }, 'Get 1'), getRow],
    actions: [{ label: 'Cancel', onClick: closeDialog }, { label: 'Trade', primary: true, id: 'dlg-ok', disabled: true, onClick: () => { closeDialog(); act(A.maritimeTrade(me, give, get)); } }] });
  draw();
}

function offerDialog() {
  const g = app.game, me = mySeat(), hand = g.players[me].hand;
  let to = null;
  const give = R.emptyHand(g.config.resources), get = R.emptyHand(g.config.resources);
  const valid = () => to !== null && R.handSize(give) > 0 && R.handSize(get) > 0;
  const refresh = () => { const b = $('dlg-ok'); if (b) b.disabled = !valid(); };
  const who = h('div', { class: 'choices', role: 'group', 'aria-label': 'Trade with' });
  const drawWho = () => who.replaceChildren(...g.players.filter(p => p.id !== me).map(p =>
    h('button', { class: 'choice', type: 'button', 'aria-pressed': String(to === p.id), onclick: () => { to = p.id; drawWho(); refresh(); } }, chip(p.id), p.name, h('small', {}, plural(cardCount(p), 'card')))));
  drawWho();
  syncers = [];
  const giveSteps = steppers(give, r => hand[r], refresh, r => `of ${hand[r]}`);
  const getSteps = steppers(get, () => 19, refresh);
  dialog({ title: 'Offer a trade', body: [h('p', {}, 'The other player sees your offer when the device is passed to them.'),
    h('div', { class: 'sub' }, 'With'), who, h('div', { class: 'sub' }, 'You give'), giveSteps, h('div', { class: 'sub' }, 'You get'), getSteps],
  actions: [{ label: 'Cancel', onClick: closeDialog }, { label: 'Send offer', primary: true, id: 'dlg-ok', disabled: true, onClick: () => { if (!valid()) return; closeDialog(); act(A.proposeTrade(me, to, { ...give }, { ...get })); } }] });
  syncAll();
}

/* ---------- pass the device ---------- */
function showPass(p) {
  const g = app.game;
  $('modal').hidden = true;
  const reason = {
    setup: 'Place a settlement and a road.',
    roll: "It's your turn.",
    discard: `The robber came. You must discard ${g.pending.discards[p]} cards.`,
    trade: `${g.trade ? nameOf(g.trade.from) : 'A player'} has a trade offer for you.`,
    main: 'Back to your turn.',
    robber: 'Move the robber.',
    charter: 'Build your free roads.'
  }[g.phase] || '';
  const card = $('pass').querySelector('.pass-card');
  card.querySelector('.chip')?.remove();
  card.prepend(chip(p, true));
  $('pass-name').textContent = nameOf(p);
  $('pass-reason').textContent = reason;
  $('pass-last').textContent = g.log.at(-1) || '';
  $('pass').hidden = false;
  $('app').setAttribute('aria-hidden', 'true');
  $('pass-ready').onclick = () => {
    $('pass').hidden = true;
    $('app').removeAttribute('aria-hidden');
    app.viewer = p;
    render();
    if (g.phase === 'discard') discardDialog();
    else (document.querySelector('#actions .btn.primary') || $('board').querySelector('.legal') || $('panel')).focus();
  };
  requestAnimationFrame(() => $('pass-ready').focus());
}

function showGameOver() {
  const g = app.game;
  if (online()) clearRoom(app.net.code); else clearSave();
  const rows = g.players.map((p, i) => ({ i, pub: R.publicPoints(g, i), hid: R.hiddenPoints(g, i) })).sort((a, b) => (b.pub + b.hid) - (a.pub + a.hid));
  dialog({
    title: `${nameOf(g.winner)} wins`,
    cancellable: false,
    body: [h('p', {}, g.log.at(-1)),
      h('ol', { class: 'standings' }, rows.map(r => h('li', {}, chip(r.i), nameOf(r.i), h('b', {}, `${r.pub + r.hid} VP${r.hid ? ` (${r.hid} from Monuments)` : ''}`))))],
    actions: [{ label: 'View the board', onClick: closeDialog }, { label: 'New game', primary: true, onClick: confirmNewGame }]
  });
}

/* ---------- online play ---------- */
const ROOM_KEY = code => `islands.room.${code}`;
const JOIN_KEY = code => `islands.join.${code}`;
const store = {
  get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* play on without saving */ } },
  del: k => { try { localStorage.removeItem(k); } catch { /* ignore */ } }
};
const clearRoom = code => store.del(ROOM_KEY(code));

/** Keeps ?peer= and ?theme= so a local test server and the chosen theme carry over. */
function pageUrl(extra) {
  const q = new URLSearchParams();
  for (const k of ['peer', 'theme']) if (params.get(k)) q.set(k, params.get(k));
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return `${location.origin}${location.pathname}?${q}`;
}
const inviteLink = code => pageUrl({ join: code });

function lobbyScreen({ eyebrow, title, askName, nameValue = '', goLabel, onGo }) {
  $('start').hidden = true; $('app').hidden = true; $('lobby').hidden = false;
  $('lobby-eyebrow').textContent = eyebrow;
  $('lobby-title').textContent = title;
  $('lobby-error').hidden = true;
  $('lobby-name-form').hidden = !askName;
  $('lobby-room').hidden = askName;
  if (askName) {
    $('lobby-name').value = nameValue;
    $('lobby-go').textContent = goLabel;
    $('lobby-go').disabled = false;
    $('lobby-name-form').onsubmit = ev => { ev.preventDefault(); const n = $('lobby-name').value.trim(); if (n) onGo(n); };
    requestAnimationFrame(() => $('lobby-name').focus());
  }
  $('lobby-back').onclick = () => { leaveOnline(); location.href = pageUrl({}); };
}
function lobbyError(message) {
  $('lobby').hidden = false; $('app').hidden = true;
  $('lobby-name-form').hidden = true; $('lobby-room').hidden = true;
  $('lobby-error').hidden = false;
  $('lobby-error-text').textContent = message;
  $('lobby-go').disabled = false;
}
function lobbyBusy(text) { $('lobby-go').disabled = true; $('lobby-go').textContent = text; }

function renderLobby(lobby) {
  if (!app.net || app.game) return;
  const isHost = app.net.role === 'host';
  $('lobby-name-form').hidden = true;
  $('lobby-room').hidden = false;
  $('lobby-code').textContent = lobby.code;
  $('lobby-link').value = inviteLink(lobby.code);
  $('lobby-invite').hidden = false;
  const min = app.config.players.min, max = app.config.players.max, n = lobby.players.length;
  $('lobby-list').replaceChildren(...lobby.players.map((pl, i) => h('li', {},
    h('span', { class: 'chip big lobby-chip', 'aria-hidden': 'true' }, pl.name[0]?.toUpperCase() || '?'),
    h('span', { class: 'lobby-name' }, pl.name, pl.isHost ? h('small', {}, 'Host') : null, !pl.connected ? h('small', { class: 'away' }, 'Offline') : null,
      app.net.role === 'guest' && pl.name === app.net.name ? h('small', { class: 'you' }, 'You') : null),
    isHost && !pl.isHost ? h('button', { class: 'btn ghost', type: 'button', onclick: () => app.net.host.remove(app.net.host.members[i].token) }, 'Remove') : null)));
  $('lobby-seed-field').hidden = !isHost;
  $('lobby-start').hidden = !isHost;
  $('lobby-start').disabled = n < min;
  $('lobby-status').textContent = isHost
    ? (n < min ? `Waiting for players: ${n} of at least ${min}. Send your friends the link.` : `${n} of up to ${max} players. Seats are shuffled when the game starts.`)
    : `Waiting for ${lobby.players.find(p => p.isHost)?.name ?? 'the host'} to start the game. Seats are shuffled at the start.`;
}

function wireInvite() {
  $('lobby-copy').onclick = async () => {
    const link = $('lobby-link').value;
    try { await navigator.clipboard.writeText(link); toast('Invite link copied.'); }
    catch { $('lobby-link').select(); toast('Select the link and copy it.'); }
  };
  $('lobby-share').hidden = !navigator.share;
  $('lobby-share').onclick = () => navigator.share?.({ title: 'The Frontier Archipelago', text: 'Join my island game', url: $('lobby-link').value }).catch(() => {});
}

async function peerLib() {
  try { return await NET.loadPeerJS(); }
  catch (err) { lobbyError(err.message); return null; }
}

/** Host a room: a fresh one (code null) or the one in ?host= (after a reload). */
async function openHost(code, suggestedName = '') {
  const saved = code ? store.get(ROOM_KEY(code)) : null;
  const begin = async name => {
    lobbyBusy('Opening room…');
    const Peer = await peerLib();
    if (!Peer) return;
    let room = code || NET.makeCode(), transport;
    for (let tries = 0; ; tries++) {
      transport = NET.peerHost(Peer, room, NET.peerOptions(location.search));
      try { await transport.ready; break; }
      catch (err) {
        transport.destroy();
        if (err.code === 'taken' && !code && tries < 3) { room = NET.makeCode(); continue; }
        return lobbyError(err.message);
      }
    }
    const hooks = {
      onLobby: lobby => renderLobby(lobby),
      onState: (view, flags) => { app.net.seat = host.hostSeat; receiveView(view, flags); },
      onPresence: flags => { if (app.net) app.net.online = flags; if (app.game && !$('app').hidden) render(); },
      onError: msg => { app.awaiting = false; if (app.game) render(); toast(msg); },
      save: snap => store.set(ROOM_KEY(room), snap)
    };
    const opts = { config: app.config, code: room, hostName: name, transport, timers: NET.browserTimers, hooks };
    const host = saved ? NET.Host.resume(opts, saved) : new NET.Host(opts);
    host.hooks = hooks;
    app.net = { role: 'host', code: room, host, name, seat: null, online: [], status: 'connected',
      send: a => host.act(a), leave: () => { host.close(); setTimeout(() => transport.destroy(), 700); } };
    history.replaceState(null, '', pageUrl({ host: room }));
    wireInvite();
    $('lobby-start').onclick = () => {
      try {
        const seed = $('lobby-seed').value.trim() || NET.makeCode(Math.random, 12);
        const order = host.start(seed);
        toast(`Seats were shuffled: ${order.join(', ')}.`);
      } catch (err) { toast(err.message); }
    };
    if (host.started) {   // the host reloaded mid-game
      app.net.seat = host.hostSeat;
      const view = viewFor(host.full, host.hostSeat);
      view.events = [];
      receiveView(view, host.online());
    } else host.announce();
  };
  if (saved) {
    lobbyScreen({ eyebrow: 'Online game', title: `Room ${code}`, askName: false });
    return begin(saved.members.find(m => m.isHost).name);
  }
  lobbyScreen({ eyebrow: 'Online game', title: 'Host an online game', askName: true, nameValue: suggestedName, goLabel: 'Create room', onGo: begin });
}

/** Join a room from an invite link. A saved token puts a returning player back in their seat. */
async function openJoin(code) {
  const saved = store.get(JOIN_KEY(code));
  const begin = async name => {
    lobbyBusy('Joining…');
    const Peer = await peerLib();
    if (!Peer) return;
    const transport = NET.peerGuest(Peer, code, NET.peerOptions(location.search));
    const guest = new NET.Guest({ transport, name, token: saved?.token ?? null, timers: NET.browserTimers, hooks: {
      onWelcome: msg => { app.net.name = msg.name; store.set(JOIN_KEY(code), { token: msg.token, name: msg.name }); },
      onLobby: lobby => renderLobby(lobby),
      onState: (view, flags) => { app.net.seat = view.viewer; receiveView(view, flags); },
      onPresence: flags => { if (app.net) app.net.online = flags; if (app.game && !$('app').hidden) render(); },
      onError: (msg, codeName) => {
        app.awaiting = false;
        if (['started', 'full', 'version', 'name'].includes(codeName)) { if (codeName !== 'name') store.del(JOIN_KEY(code)); return lobbyError(msg); }
        if (app.game) render();
        toast(msg);
      },
      onKicked: msg => { store.del(JOIN_KEY(code)); lobbyError(msg); },
      onStatus: status => {
        if (!app.net) return;
        app.net.status = status;
        if (status === 'reconnecting' && !app.game) $('lobby-status').textContent = 'Looking for the host… (they need to keep their game open)';
        renderNetStatus();
      }
    } });
    app.net = { role: 'guest', code, guest, name, seat: null, online: [], status: 'connecting',
      send: a => guest.act(a), leave: () => { guest.leave(); setTimeout(() => transport.destroy(), 300); } };
    wireInvite();
    $('lobby-room').hidden = false; $('lobby-name-form').hidden = true;
    $('lobby-invite').hidden = true; $('lobby-list').replaceChildren(); $('lobby-seed-field').hidden = true; $('lobby-start').hidden = true;
    $('lobby-status').textContent = 'Connecting to the host…';
    guest.connect();
  };
  if (saved?.token) { lobbyScreen({ eyebrow: 'Online game', title: `Room ${code}`, askName: false }); return begin(saved.name); }
  lobbyScreen({ eyebrow: 'You are invited', title: `Join room ${code}`, askName: true, goLabel: 'Join game', onGo: begin });
}

/** A new view from the host. The first one starts the game screen. */
function receiveView(view, flags) {
  if (!app.net) return;
  if (flags) app.net.online = flags;
  app.awaiting = false;
  if (!app.game) {
    app.game = view;
    app.names = view.players.map(p => p.name);
    app.mode = null; app.lastDice = JSON.stringify(view.dice); app.logRendered = 0;
    app.seen = new Set(pieceKeys(view));
    FX.removeBanner();
    enterGame();
    return;
  }
  if (app.busy) { app.inbox.push(view); return; }
  const prev = app.game;
  app.game = view;
  present(prev, view);
}

function openDiscardIfNeeded() {
  const need = legalNow().find(a => a.type === 'discard');
  if (need && $('modal').hidden && !locked()) discardDialog();
}

function renderNetStatus() {
  const el = $('net-status');
  if (!online()) { el.hidden = true; return; }
  el.hidden = false;
  const flags = app.net.online || [];
  const connected = flags.filter(Boolean).length;
  const status = app.net.role === 'host' ? 'connected' : app.net.status;
  el.className = `net-status ${status}`;
  el.textContent = status === 'reconnecting' ? 'Reconnecting to the host…'
    : status === 'connecting' ? 'Connecting…'
      : `${app.net.role === 'host' ? 'Hosting' : 'Online'} · ${connected} of ${flags.length} connected${app.net.role === 'host' ? ' · keep this tab open' : ''}`;
}

function leaveOnline({ keepSeat = false } = {}) {
  if (!app.net) return;
  try { app.net.leave(); } catch { /* already gone */ }
  if (app.net.role === 'guest' && !keepSeat) store.del(JOIN_KEY(app.net.code));
  if (app.net.role === 'host' && !keepSeat) clearRoom(app.net.code);
  app.net = null;
  app.game = null;
  app.inbox = [];
  app.awaiting = false;
}

/* ---------- new game from the panel ---------- */
function confirmNewGame() {
  const g = app.game;
  const over = g?.phase === 'over';
  const toStart = opts => { closeDialog(); FX.removeBanner(); leaveOnline(opts); history.replaceState(null, '', pageUrl({})); showStart(); };
  if (over) return toStart();
  if (!online()) {
    return dialog({ title: 'Start a new game?',
      body: [h('p', {}, 'This game is saved in this browser. You can pick it up again with "Resume saved game" on the start screen.')],
      actions: [{ label: 'Keep playing', onClick: closeDialog }, { label: 'New game', primary: true, onClick: () => toStart() }] });
  }
  if (app.net.role === 'host') {
    return dialog({ title: 'End this game?',
      body: [h('p', {}, "You're the host, so leaving ends the game for everyone and closes the room.")],
      actions: [{ label: 'Keep playing', onClick: closeDialog }, { label: 'End game for everyone', primary: true, onClick: () => toStart() }] });
  }
  dialog({ title: 'Leave this game?',
    body: [h('p', {}, `The others will wait for you, since nobody can play your seat. Open the invite link again in this browser to come back to room ${app.net.code}.`)],
    actions: [{ label: 'Keep playing', onClick: closeDialog }, { label: 'Leave game', primary: true, onClick: () => toStart({ keepSeat: true }) }] });
}

/* ---------- log ---------- */
function lineColor(line) {
  if (/^It's /.test(line)) return null;
  const p = app.game.players.find(pl => line.startsWith(`${pl.name} `) || line.startsWith(`${pl.name}'`));
  return p ? colorOf(p.id) : null;
}
function renderLog(g) {
  const log = $('log');
  const total = g.log.length;
  const fresh = app.logRendered > 0 && app.logRendered <= total && log.children.length;
  const lineEl = (line, cls = '') => { const c = lineColor(line); return h('li', { class: cls, style: c ? `--bar:${c}` : null }, line); };
  if (!fresh) {
    log.replaceChildren(...g.log.slice(-60).map(l => lineEl(l)));
  } else if (total > app.logRendered) {
    log.querySelectorAll('li.fresh').forEach(li => li.classList.remove('fresh'));
    const added = g.log.slice(app.logRendered);
    added.forEach((l, i) => log.append(lineEl(l, `new${i === added.length - 1 ? ' fresh' : ''}`)));
    while (log.children.length > 60) log.firstElementChild.remove();
  }
  app.logRendered = total;
  log.scrollTop = log.scrollHeight;
}

/* ---------- ghost pieces on hover ---------- */
function ghostHandlers(el, where) {
  const show = () => { if (el.classList.contains('legal') && !app.busy) showGhost(where()); };
  el.addEventListener('pointerenter', show);
  el.addEventListener('focus', show);
  el.addEventListener('pointerleave', hideGhost);
  el.addEventListener('blur', hideGhost);
}
function showGhost({ kind, x, y, ang }) {
  const who = online() ? app.net.seat : actorOf(app.game);
  if (who == null) return;
  const size = PIECE[kind], color = colorOf(who);
  const body = have[`piece-${kind}`]
    ? s('rect', { x: -size / 2, y: -size / 2, width: size, height: size, fill: color, mask: `url(#mask-${kind})` })
    : kind === 'road' ? s('rect', { x: -21, y: -5, width: 42, height: 10, rx: 4, fill: color })
      : s('path', { d: kind === 'city' ? 'M-15,13 L-15,-3 L-6,-11 L3,-3 L3,-6 L15,-6 L15,13 Z' : 'M-11,11 L-11,-2 L0,-12 L11,-2 L11,11 Z', fill: color });
  $('ghost').replaceChildren(s('g', { transform: `translate(${f(x)} ${f(y)}) rotate(${f(ang)})`, opacity: .4 }, body));
}
function hideGhost() { $('ghost')?.replaceChildren(); }

/* ---------- animation and feedback ---------- */
const vpShown = (g, i) => R.publicPoints(g, i);
function displayFrom(g) {
  const me = mySeat();
  return {
    viewer: me,
    cards: g.players.map(cardCount),
    dev: g.players.map(devCount),
    vp: g.players.map((_, i) => vpShown(g, i)),
    hand: me != null ? { ...g.players[me].hand } : null
  };
}
const sumCards = c => Object.values(c || {}).reduce((a, b) => a + b, 0);
const rowEl = p => document.querySelector(`#players li[data-player="${p}"]`);
const countEl = p => document.querySelector(`[data-count="${p}"]`);
const tileEl = r => document.querySelector(`[data-tile="${r}"]`);
const handVisible = p => (online() ? p === app.net.seat : app.viewer === p && actorOf(app.game) === p);
const iconSrc = r => (have[`icon-${r}`] ? `images/icon-${r}.png` : null);

/** Move panel numbers toward the final state. `bump` pulses what changed. */
function shift(p, cardsDelta, { hand = null, vp = 0, dev = 0, bump = true } = {}) {
  const d = app.display;
  if (!d) return;
  if (cardsDelta) {
    d.cards[p] += cardsDelta;
    const el = countEl(p);
    if (el) { el.textContent = plural(d.cards[p], 'card'); if (bump) FX.pulse(el); }
  }
  if (hand && d.hand && d.viewer === p) {
    for (const [r, n] of Object.entries(hand)) {
      d.hand[r] += n;
      const t = tileEl(r);
      if (t && handVisible(p)) { t.querySelector('.count').textContent = String(d.hand[r]); t.classList.toggle('zero', !d.hand[r]); if (bump) FX.pulse(t, 1.12); }
    }
  }
  if (vp) {
    d.vp[p] += vp;
    const el = document.querySelector(`[data-vp="${p}"]`);
    if (el) { el.textContent = String(d.vp[p] + (handVisible(p) ? R.hiddenPoints(app.game, p) : 0)); if (bump) FX.pulse(el, 1.4); }
  }
  if (dev) {
    d.dev[p] += dev;
    const el = document.querySelector(`[data-dev="${p}"]`);
    if (el) { el.textContent = `${d.dev[p]} dev`; if (bump) FX.pulse(el); }
  }
}
const neg = c => Object.fromEntries(Object.entries(c).map(([r, n]) => [r, -n]));
const addC = (a, b) => { const o = { ...a }; for (const [r, n] of Object.entries(b)) o[r] = (o[r] || 0) + n; return o; };
const pieceVp = ev => (ev.kind === 'road' ? 0 : 1);   // a city replaces a settlement: net +1

/** The end result of one event, with no motion. */
function settle({ event: ev }) {
  const opt = { bump: false };
  switch (ev.type) {
    case 'production': for (const po of ev.payouts) shift(po.player, po.amount, { ...opt, hand: { [po.resource]: po.amount } }); break;
    case 'card_gained': shift(ev.player, sumCards(ev.cards), { ...opt, hand: ev.cards }); break;
    case 'card_lost': shift(ev.player, -sumCards(ev.cards), { ...opt, hand: neg(ev.cards) }); break;
    case 'steal': shift(ev.victim, -1, { ...opt, hand: ev.resource ? { [ev.resource]: -1 } : null }); shift(ev.player, 1, { ...opt, hand: ev.resource ? { [ev.resource]: 1 } : null }); break;
    case 'trade':
      shift(ev.from, sumCards(ev.get) - sumCards(ev.give), { ...opt, hand: addC(neg(ev.give), ev.get) });
      if (ev.to !== 'bank') shift(ev.to, sumCards(ev.give) - sumCards(ev.get), { ...opt, hand: addC(neg(ev.get), ev.give) });
      break;
    case 'piece_built': shift(ev.player, 0, { ...opt, vp: pieceVp(ev) }); break;
    case 'dev_card_bought': shift(ev.player, 0, { ...opt, dev: 1 }); break;
    case 'card_played': shift(ev.player, 0, { ...opt, dev: -1 }); break;
    case 'award_changed':
      if (ev.from != null) shift(ev.from, 0, { ...opt, vp: -ev.points });
      if (ev.to != null) shift(ev.to, 0, { ...opt, vp: ev.points });
      break;
    case 'robber_moved': $('robber-body')?.classList.remove('fx-pending'); break;
    case 'victory': FX.banner(`${nameOf(ev.player)} wins`, colorOf(ev.player), { animate: false }); break;
    default: break;
  }
  if (ev.type === 'piece_built') document.querySelector(`[data-key="${pieceKey(ev)}"]`)?.classList.remove('fx-pending');
}
const pieceKey = ev => (ev.kind === 'road' ? `r:${ev.edge}` : `b:${ev.vertex}:${ev.kind}`);

/** Where a player's cards land: their hand tiles if they hold the device, else their row. */
function landingRect(p, resource) {
  const t = resource && handVisible(p) ? tileEl(resource) : null;
  const r = (t || countEl(p) || rowEl(p))?.getBoundingClientRect();
  return r && FX.onScreen(r) ? r : null;
}
function floatChanges(p, cards, sign, { at = null } = {}) {
  const entries = Object.entries(cards).filter(([, n]) => n > 0);
  return Promise.all(entries.map(([r, n], i) => {
    const rect = at || landingRect(p, r);
    return rect ? FX.floatText(rect, `${sign}${n}`, colorOf(p), { delay: i * 90, icon: iconSrc(r) }) : null;
  }));
}

/** Collecting resources is the moment players watch most, so it runs slower than other effects (ms, before SPEED). */
const PRODUCTION = { flight: 650, stagger: 260, glow: 1100 };

/** Play one event. Resolves when its motion is done. */
async function run(item) {
  const ev = item.event;
  const g = app.game;
  switch (ev.type) {
    case 'roll':
      return FX.rollDice([$('die0'), $('die1')], ev.dice, drawDie);
    case 'production': {
      const hexes = [...new Set(ev.payouts.map(po => po.hex))];
      const glow = FX.glowHexes(hexes.map(id => document.querySelector(`#hex-${id} .hex-glow`)).filter(Boolean), PRODUCTION.glow);
      const flights = ev.payouts.map((po, i) => {
        const from = document.querySelector(`#hex-${po.hex} .token-disc`)?.getBoundingClientRect();
        const to = landingRect(po.player, po.resource);
        const land = () => { shift(po.player, po.amount, { hand: { [po.resource]: po.amount } }); return FX.floatText(to || from, `+${po.amount}`, colorOf(po.player), { icon: iconSrc(po.resource) }); };
        if (!from || !to) return new Promise(r => setTimeout(r, FX.T(PRODUCTION.stagger * i))).then(land);
        return FX.flyCard(from, to, { icon: iconSrc(po.resource), color: colorOf(po.player), duration: PRODUCTION.flight + (i % 3) * 60, delay: PRODUCTION.stagger * i, arc: 60 }).then(land);
      });
      return Promise.all([glow, ...flights]);
    }
    case 'card_gained':
      shift(ev.player, sumCards(ev.cards), { hand: ev.cards });
      return floatChanges(ev.player, ev.cards, '+');
    case 'card_lost':
      shift(ev.player, -sumCards(ev.cards), { hand: neg(ev.cards) });
      return floatChanges(ev.player, ev.cards, '−');
    case 'robber_moved': {
      const body = $('robber-body');
      body.classList.remove('fx-pending');
      const rect = document.querySelector(`#hex-${ev.to} .hex-fill`)?.getBoundingClientRect();
      return FX.dropRobber(body, rect ? { left: rect.left + rect.width / 2 - 20, top: rect.top + rect.height / 2 - 18, width: 40, height: 20, right: 0, bottom: 0 } : null);
    }
    case 'steal': {
      const from = landingRect(ev.victim), to = landingRect(ev.player);
      const land = () => {
        shift(ev.victim, -1, { hand: ev.resource ? { [ev.resource]: -1 } : null });
        shift(ev.player, 1, { hand: ev.resource ? { [ev.resource]: 1 } : null });
        return Promise.all([from && FX.floatText(from, '−1', colorOf(ev.victim)), to && FX.floatText(to, '+1', colorOf(ev.player))]);
      };
      if (!from || !to) return land();
      return FX.flyCard(from, to, { back: true, color: colorOf(ev.player), duration: 480, arc: 30 }).then(land);
    }
    case 'piece_built': {
      const el = document.querySelector(`[data-key="${pieceKey(ev)}"]`);
      const anim = el ? FX.buildPiece(el, ev.kind) : Promise.resolve();
      return anim.then(() => shift(ev.player, 0, { vp: pieceVp(ev) }));
    }
    case 'dev_card_bought': {
      shift(ev.player, 0, { dev: 1 });
      const at = landingRect(ev.player);
      return at ? FX.floatText(at, '+1 card', colorOf(ev.player)) : null;
    }
    case 'card_played': {
      shift(ev.player, 0, { dev: -1 });
      const at = landingRect(ev.player);
      return at ? FX.floatText(at, g.config.cards[ev.card].label, colorOf(ev.player)) : null;
    }
    case 'trade': {
      const give = Object.keys(ev.give)[0], get = Object.keys(ev.get)[0];
      const a = landingRect(ev.from);
      const b = ev.to === 'bank' ? document.querySelector('.panel-head h1')?.getBoundingClientRect() : landingRect(ev.to);
      const land = () => {
        shift(ev.from, sumCards(ev.get) - sumCards(ev.give), { hand: addC(neg(ev.give), ev.get) });
        if (ev.to !== 'bank') shift(ev.to, sumCards(ev.give) - sumCards(ev.get), { hand: addC(neg(ev.get), ev.give) });
      };
      if (!a || !b) { land(); return; }
      const colorB = ev.to === 'bank' ? '#c9a57a' : colorOf(ev.to);
      await Promise.all([
        FX.flyCard(a, b, { icon: iconSrc(give), color: colorOf(ev.from), duration: 500, arc: 70 }),
        FX.flyCard(b, a, { icon: iconSrc(get), color: colorB, duration: 500, arc: -50 })
      ]);
      land();
      return;
    }
    case 'award_changed': {
      if (ev.from != null) shift(ev.from, 0, { vp: -ev.points });
      if (ev.to == null) return;
      shift(ev.to, 0, { vp: ev.points });
      const at = landingRect(ev.to);
      return at ? FX.floatText(at, g.config.awards[ev.award].label, colorOf(ev.to)) : null;
    }
    case 'turn_ended': {
      await FX.turnWipe({ color: colorOf(ev.next), letter: letterOf(ev.next), name: nameOf(ev.next) });
      const panel = $('panel');
      panel.style.setProperty('--turn-color', colorOf(ev.next));
      const phone = matchMedia('(max-width: 760px)').matches;
      return panel.animate([{ transform: phone ? 'scaleX(0)' : 'scaleY(0)' }, { transform: 'none' }], { duration: FX.T(320), easing: 'cubic-bezier(.2,.7,.2,1)', pseudoElement: '::before' }).finished.catch(() => {});
    }
    case 'victory':
      return Promise.all([
        FX.confetti([...g.config.colors.map(c => c.hex), '#e8b04b', '#c9a57a', '#e8dcc4', '#8fd3ff']),
        FX.banner(`${nameOf(ev.player)} wins`, colorOf(ev.player))
      ]);
    default:
      return null;
  }
}

const queue = FX.createQueue({ run, settle, reducedMotion: FX.prefersReducedMotion });

/** Draw the new state, then play its events. Buttons stay disabled until the queue is empty. */
function present(prev, next) {
  const events = next.events || [];
  if (!events.length) { update(); return; }
  app.busy = true;
  document.body.classList.add('animating');
  app.display = displayFrom(prev);
  // the viewer's hand count lives in the same display; only the viewer's own hand is ever shown
  if (motionOn() && events.some(e => e.type === 'robber_moved')) $('robber-body').classList.add('fx-pending');
  render();
  queue.push(events.map(event => ({ event })));
  queue.whenIdle().then(() => {
    app.busy = false;
    document.body.classList.remove('animating');
    app.display = null;
    $('robber-body')?.classList.remove('fx-pending');
    update();
    if (app.inbox.length) receiveView(app.inbox.shift());
  });
}

/* ---------- test page ---------- */
async function runTestPage() {
  $('tests').hidden = false;
  const { runTests, layoutTest, runEventTests, runQueueTests, runViewTests, runNetTests, runQualityTests, lowQualityTest, runTextureTests } = await import('./tests.js');
  const list = $('test-list');
  const show = r => list.append(h('li', { class: r.pass ? 'pass' : 'fail' }, h('span', { class: 'tag' }, r.pass ? 'PASS' : 'FAIL'), h('b', {}, r.name), h('p', {}, r.details)));
  const results = runTests(app.config);
  results.forEach(show);
  $('tests-summary').textContent = 'Engine tests done. Running the layout test…';
  const layout = await layoutTest();
  show(layout);
  results.push(layout);
  const parseSvg = src => { const d = new DOMParser().parseFromString(src, 'image/svg+xml'); return d.querySelector('parsererror') ? 'parse error' : null; };
  const more = [...runEventTests(app.config), ...(await runQueueTests(app.config)), runViewTests(app.config), await runNetTests(app.config),
    runQualityTests(), await lowQualityTest(), runTextureTests(parseSvg)];
  more.forEach(show);
  results.push(...more);
  const passed = results.filter(r => r.pass).length;
  $('tests-summary').textContent = `${passed} of ${results.length} tests pass.`;
  document.body.dataset.tests = passed === results.length ? 'pass' : 'fail';
  console.log(`[tests] ${passed}/${results.length} pass`);
}

init().catch(err => { console.error(err); document.body.append(h('p', { style: 'padding:24px' }, `Could not start: ${err.message}. Serve this folder over http (see README).`)); });
