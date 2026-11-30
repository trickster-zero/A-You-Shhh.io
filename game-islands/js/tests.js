// Tests. Browser: index.html?test (includes the layout test). Node: node game-islands/js/tests.js
import { createRng, rollDice, step } from './rng.js';
import { generateBoard } from './board.js';
import { createGame, applyAction, legalActions, actorOf, replay } from './state.js';
import * as R from './rules.js';
import { A, ACTION_TYPES } from './actions.js';
import { createQueue } from './animate.js';
import { viewFor, legalFor } from './view.js';
import { Host, Guest, memoryNetwork, seatOrder } from './net.js';
import { getQuality, setQuality, autoQuality, QUALITY_KEY } from './quality.js';
import * as TX from './textures.js';

const NAMES = ['Isla', 'Corin', 'Wren'];

/** Searches rng positions for one whose next roll totals `total`. Keeps tests on the real dice path. */
export function positionFor(total, from = 1) {
  for (let pos = from; pos < from + 100000; pos++) { const r = rollDice(pos).dice; if (r[0] + r[1] === total) return pos; }
  throw new Error('no position found');
}

/** A seeded bot: picks legal actions and fills templates. Used to drive games in tests. */
export function botAction(state, rng) {
  const acts = state.legal ?? legalActions(state);   // a view carries its own legal list
  const pri = acts.filter(a => !['endTurn', 'proposeTrade', 'maritimeTrade'].includes(a.type));
  let a = pri.length && rng.next() < 0.85 ? rng.pick(pri) : rng.pick(acts);
  if (!a.template) return a;
  const hand = state.players[a.player].hand, res = state.config.resources;
  if (a.type === 'discard') {
    const cards = {};
    for (const r of rng.shuffle(res.flatMap(r => Array(hand[r]).fill(r))).slice(0, a.count)) cards[r] = (cards[r] || 0) + 1;
    return { type: 'discard', player: a.player, cards };
  }
  if (a.card === 'windfall') return A.playCard(a.player, 'windfall', { resources: [rng.pick(res), rng.pick(res)] });
  const give = res.find(r => hand[r] > 0);
  return A.proposeTrade(a.player, (a.player + 1) % state.players.length, { [give]: 1 }, { [rng.pick(res.filter(r => r !== give))]: 1 });
}
export function playBot(config, seed, steps, names = NAMES) {
  const rng = createRng(`bot:${seed}`);
  let s = createGame(config, seed, names);
  const states = [s];
  for (let i = 0; i < steps && s.phase !== 'over'; i++) { s = applyAction(s, botAction(s, rng)); states.push(s); }
  return { state: s, states };
}

function deepFreeze(o) { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
function plainJsonEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b) ? false : a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => plainJsonEqual(a[k], b[k]));
}
const pct = x => `${(x * 100).toFixed(2)}%`;

export function runTests(config) {
  const results = [];
  const add = (name, pass, details) => results.push({ name, pass: !!pass, details });
  const tryTest = (name, fn) => { try { fn(); } catch (err) { add(name, false, `Threw: ${err.message}`); } };

  tryTest('1. RNG: same seed, same numbers; different seeds differ', () => {
    const seq = seed => { const r = createRng(seed); return Array.from({ length: 50 }, () => r.next()); };
    const same = JSON.stringify(seq('alpha')) === JSON.stringify(seq('alpha'));
    const differ = JSON.stringify(seq('alpha')) !== JSON.stringify(seq('beta')) && JSON.stringify(seq(1)) !== JSON.stringify(seq(2));
    const range = seq('gamma').every(v => v >= 0 && v < 1);
    const pure = step(12345).value === step(12345).value;
    add('1. RNG: same seed, same numbers; different seeds differ', same && differ && range && pure, `Same seed matches: ${same}. Different seeds differ: ${differ}. Values in [0, 1): ${range}. step() is pure: ${pure}.`);
  });

  tryTest('2. Board: 19 land hexes, one desert, no adjacent 6/8 (1000 seeds)', () => {
    const problems = [];
    let fallbacks = 0, maxAttempts = 0;
    const tokensWanted = JSON.stringify([...config.numberTokens].sort((a, b) => a - b));
    for (let i = 0; i < 1000 && problems.length < 5; i++) {
      const { board } = generateBoard(config, `board:${i}`);
      const tag = `seed ${i}`;
      if (board.hexes.length !== 19) problems.push(`${tag}: ${board.hexes.length} hexes`);
      const barrens = board.hexes.filter(h => h.terrain === 'barrens');
      if (barrens.length !== 1) problems.push(`${tag}: ${barrens.length} desert hexes`);
      if (board.robber !== barrens[0]?.id) problems.push(`${tag}: robber not on the Barrens`);
      if (barrens[0]?.token != null) problems.push(`${tag}: the Barrens has a token`);
      const byId = Object.fromEntries(board.hexes.map(h => [h.id, h]));
      for (const h of board.hexes) if ([6, 8].includes(h.token) && h.neighbors.some(n => [6, 8].includes(byId[n].token))) problems.push(`${tag}: 6/8 adjacent at ${h.id}`);
      if (JSON.stringify(board.hexes.map(h => h.token).filter(t => t != null).sort((a, b) => a - b)) !== tokensWanted) problems.push(`${tag}: wrong tokens`);
      const hv = board.harbors.flatMap(h => h.vertices);
      if (board.harbors.length !== 9 || new Set(hv).size !== hv.length) problems.push(`${tag}: harbors share a vertex`);
      for (const t of Object.keys(config.terrains)) if (board.hexes.filter(h => h.terrain === t).length !== config.terrains[t].count) problems.push(`${tag}: ${t} count`);
      if (board.tokenAttempts > config.tokenShuffleAttempts) fallbacks++;
      maxAttempts = Math.max(maxAttempts, board.tokenAttempts);
    }
    add('2. Board: 19 land hexes, one desert, no adjacent 6/8 (1000 seeds)', !problems.length, problems.length ? problems.join('; ')
      : `All 1000 boards: 19 land hexes, terrain counts as configured, one Barrens holding the robber, 18 tokens, no 6 or 8 side by side, 9 harbors with no shared vertex. Most shuffles needed: ${maxAttempts}. Fallback used: ${fallbacks} times.`);
  });

  tryTest('3. Production: a known board and roll pay the right amounts', () => {
    let s = createGame(config, 'production', NAMES);
    const hex = s.board.hexes.find(h => h.token === 2) || s.board.hexes.find(h => h.token === 12);
    const total = hex.token;
    const res = config.terrains[hex.terrain].resource;
    const [v0, , v2] = hex.vertices;
    s = JSON.parse(JSON.stringify(s));
    Object.assign(s, { phase: 'roll', current: 0, turn: 1, buildings: { [v0]: { player: 0, kind: 'settlement' }, [v2]: { player: 1, kind: 'city' } } });
    s.board.robber = s.board.hexes.find(h => h.id !== hex.id && h.token !== total).id;
    const expected = { 0: { [res]: 1 }, 1: { [res]: 2 } };
    const direct = R.production(s, total);
    s.rng = positionFor(total);
    const after = applyAction(s, A.roll(0));
    const got = [0, 1, 2].map(i => after.players[i].hand[res]);
    const robbed = JSON.parse(JSON.stringify(s)); robbed.board.robber = hex.id;
    const blocked = R.production(robbed, total);
    const ok = plainJsonEqual(direct, expected) && got.join() === '1,2,0' && Object.keys(blocked).length === 0;
    add('3. Production: a known board and roll pay the right amounts', ok,
      `Roll ${total} on a ${config.terrains[hex.terrain].label} hex: settlement gets 1, city gets 2, neighbour without a building gets 0 → ${got.join(', ')}. With the robber on that hex: ${Object.keys(blocked).length ? 'paid' : 'nothing paid'}.`);
  });

  tryTest('4. Robber: a 7 forces discards at 8+ cards and moves the robber', () => {
    let s = JSON.parse(JSON.stringify(createGame(config, 'robber', NAMES)));
    const target = s.board.hexes.find(h => h.id !== s.board.robber && h.token);
    s.phase = 'roll'; s.current = 0; s.turn = 1;
    s.buildings = { [target.vertices[0]]: { player: 1, kind: 'settlement' } };
    const hand = n => { const h = R.emptyHand(config.resources); for (let i = 0; i < n; i++) h[config.resources[i % 5]]++; return h; };
    s.players[0].hand = hand(9); s.players[1].hand = hand(8); s.players[2].hand = hand(7);
    s.rng = positionFor(7);
    let t = applyAction(s, A.roll(0));
    const problems = [];
    if (t.phase !== 'discard' || t.pending.discards[0] !== 4 || t.pending.discards[1] !== 4 || 2 in t.pending.discards) problems.push(`pending ${JSON.stringify(t.pending.discards)}`);
    let threw = false;
    try { applyAction(t, A.discard(0, { timber: 1 })); } catch { threw = true; }
    if (!threw) problems.push('wrong discard count accepted');
    t = applyAction(t, A.discard(1, { timber: 2, clay: 2 }));
    t = applyAction(t, A.discard(0, { timber: 2, clay: 2 }));
    if (t.phase !== 'robber') problems.push(`phase after discards: ${t.phase}`);
    const before = R.handSize(t.players[1].hand);
    t = applyAction(t, A.moveRobber(0, target.id, 1));
    if (t.board.robber !== target.id) problems.push('robber did not move');
    if (R.handSize(t.players[1].hand) !== before - 1 || R.handSize(t.players[0].hand) !== 6) problems.push('no card stolen');
    if (t.phase !== 'main') problems.push(`phase after robber: ${t.phase}`);
    add('4. Robber: a 7 forces discards at 8+ cards and moves the robber', !problems.length, problems.length ? problems.join('; ')
      : 'Players with 9 and 8 cards each discard 4; the player with 7 keeps them. A wrong count is refused. The robber moves and one card changes hands.');
  });

  tryTest('5. Victory: 10 on your own turn wins; on another turn it does not', () => {
    const s = JSON.parse(JSON.stringify(createGame(config, 'victory', NAMES)));
    s.phase = 'main'; s.current = 0; s.turn = 5;
    const vs = Object.keys(s.board.vertices).sort();
    const B = {};
    [0, 2, 4].forEach(i => { B[vs[i * 6]] = { player: 0, kind: 'city' }; });
    [1, 3, 5].forEach(i => { B[vs[i * 6]] = { player: 0, kind: 'settlement' }; });
    s.buildings = B; s.players[0].built = { road: 0, settlement: 3, city: 3 };
    s.players[0].hand = { ...R.emptyHand(config.resources), ...config.costs.city };
    const nine = R.totalPoints(s, 0);
    const won = applyAction(s, A.buildCity(0, vs[6]));
    // Player 1 reaches 10 during player 0's turn: no win until player 1's own turn starts.
    const o = JSON.parse(JSON.stringify(s));
    o.buildings = {}; [0, 1, 2, 3, 4].forEach(i => { o.buildings[vs[40 + i * 2]] = { player: 1, kind: 'city' }; });
    o.players[0].hand = R.emptyHand(config.resources);
    const stillPlaying = applyAction(o, A.endTurn(0));
    const midTurn = (() => { const m = JSON.parse(JSON.stringify(o)); m.players[0].hand.timber = 4; return applyAction(m, A.maritimeTrade(0, 'timber', 'clay')); })();
    const ok = nine === 9 && won.winner === 0 && won.phase === 'over' && midTurn.winner === null && stillPlaying.winner === 1;
    add('5. Victory: 10 on your own turn wins; on another turn it does not', ok,
      `Player at ${nine} builds a city on their turn → winner ${won.winner}. Another player sitting at 10 during someone else's turn → winner ${midTurn.winner} after that turn's action; when their own turn starts → winner ${stillPlaying.winner}.`);
  });

  tryTest('6. Immutability: applyAction never changes its input', () => {
    const { states } = playBot(config, 'immutable', 250);
    const problems = [];
    let checked = 0;
    const rng = createRng('imm');
    for (const s of states.filter((_, i) => i % 5 === 0)) {
      if (s.phase === 'over') continue;
      const before = JSON.stringify(s);
      const frozen = deepFreeze(JSON.parse(before));
      try { applyAction(frozen, botAction(frozen, rng)); } catch (e) { if (/read.only|frozen|not extensible|Cannot (assign|add|delete)/i.test(e.message)) problems.push(e.message); }
      if (JSON.stringify(frozen) !== before) problems.push('input changed');
      checked++;
    }
    add('6. Immutability: applyAction never changes its input', !problems.length, problems.length ? problems.slice(0, 3).join('; ')
      : `${checked} states from a seeded game were deep-frozen and acted on: no write was attempted and every input is byte-identical afterwards.`);
  });

  tryTest('7. Serialization: state and actions round-trip through JSON', () => {
    const { state, states } = playBot(config, 'json', 400);
    const problems = [];
    for (const s of states) if (!plainJsonEqual(JSON.parse(JSON.stringify(s)), s)) { problems.push(`state at step ${s.history.length} changed`); break; }
    for (const a of state.history) if (!plainJsonEqual(JSON.parse(JSON.stringify(a)), a)) { problems.push('an action changed'); break; }
    const replayed = replay(config, 'json', NAMES, JSON.parse(JSON.stringify(state.history)));
    if (JSON.stringify(replayed) !== JSON.stringify(state)) problems.push('replay from the history differs');
    add('7. Serialization: state and actions round-trip through JSON', !problems.length, problems.length ? problems.join('; ')
      : `${states.length} states and ${state.history.length} actions survive JSON unchanged. Replaying the history from the seed rebuilds the exact same state.`);
  });

  tryTest('8. Fairness: 10,000 rolls match 2d6 within ±1 percentage point', () => {
    const counts = {};
    let pos = 1;
    for (let i = 0; i < 10000; i++) { const r = rollDice(pos); pos = r.position; const t = r.dice[0] + r.dice[1]; counts[t] = (counts[t] || 0) + 1; }
    const rows = Object.entries(R.DICE_PROBABILITY).map(([t, p]) => ({ t, p, got: (counts[t] || 0) / 10000 }));
    const worst = Math.max(...rows.map(r => Math.abs(r.got - r.p)));
    add('8. Fairness: 10,000 rolls match 2d6 within ±1 percentage point', worst <= 0.01,
      `Worst gap ${(worst * 100).toFixed(2)} pp. ${rows.map(r => `${r.t}: ${pct(r.got)} vs ${pct(r.p)}`).join(', ')}.`);
  });

  return results;
}

/* ---------- Tests 10–13: events and the animation queue ---------- */
const clone = o => JSON.parse(JSON.stringify(o));
const keyOf = a => a.type === 'playCard' ? `playCard:${a.card}` : a.type === 'respondTrade' ? `respondTrade:${a.accept ? 'accept' : 'decline'}` : a.type;

/** Collects events for every action type: seeded bot games, plus hand-made states for cards and trade answers. */
function eventSamples(config) {
  const seen = {};
  const note = (action, next) => { (seen[keyOf(action)] ||= []).push(next.events); };
  for (let i = 0; i < 12; i++) {
    const rng = createRng(`ev-bot:${i}`);
    let st = createGame(config, `ev:${i}`, NAMES);
    for (let k = 0; k < 500 && st.phase !== 'over'; k++) { const a = botAction(st, rng); const n = applyAction(st, a); note(a, n); st = n; }
  }
  // A main-phase position with every card ready to play and resources to spare
  const rng = createRng('ev-setup');
  let st = createGame(config, 'ev-cards', NAMES);
  while (st.phase === 'setup') st = applyAction(st, botAction(st, rng));
  const main = clone(st);
  Object.assign(main, { phase: 'main', current: 0, turn: 6, cardPlayed: false });
  main.players.forEach(pl => { pl.hand = Object.fromEntries(config.resources.map(r => [r, 5])); });
  main.players[0].cards = ['privateer', 'charter', 'windfall', 'embargo', 'monument'].map(type => ({ type, turn: 1 }));
  const tryAct = (state, action) => { const n = applyAction(state, action); note(action, n); return n; };
  const priv = tryAct(main, A.playCard(0, 'privateer'));
  tryAct(priv, legalActions(priv)[0]);
  const ch = tryAct(main, A.playCard(0, 'charter'));
  tryAct(ch, A.finishCharter(0));
  tryAct(main, A.playCard(0, 'windfall', { resources: ['iron', 'grain'] }));
  tryAct(main, A.playCard(0, 'embargo', { resource: 'clay' }));
  const offer = tryAct(main, A.proposeTrade(0, 1, { timber: 1 }, { iron: 1 }));
  tryAct(offer, A.respondTrade(1, true));
  tryAct(offer, A.respondTrade(1, false));
  tryAct(main, A.maritimeTrade(0, 'timber', 'clay'));
  tryAct(main, A.buyCard(0));
  for (const type of ['buildRoad', 'buildSettlement', 'buildCity']) { const a = legalActions(main).find(x => x.type === type); if (a) tryAct(main, a); }
  tryAct(main, A.endTurn(0));
  // One step from victory: 3 cities + 3 settlements, then a city
  const win = clone(main);
  const vs = Object.keys(win.board.vertices).sort();
  win.buildings = {}; win.roads = {};
  [0, 2, 4].forEach(i => { win.buildings[vs[i * 6]] = { player: 0, kind: 'city' }; });
  [1, 3, 5].forEach(i => { win.buildings[vs[i * 6]] = { player: 0, kind: 'settlement' }; });
  win.players[0].built = { road: 0, settlement: 3, city: 3 };
  win.players[0].cards = [];
  win.awards = { longestRoad: null, harborMastery: null, largestFleet: null };
  tryAct(win, A.buildCity(0, vs[6]));
  return seen;
}

export function runEventTests(config) {
  const results = [];
  const add = (name, pass, details) => results.push({ name, pass: !!pass, details });
  const guard = (name, fn) => { try { fn(); } catch (err) { add(name, false, `Threw: ${err.message}`); } };
  let samples = null;

  guard('10. Events: every action type returns an events array', () => {
    samples = eventSamples(config);
    const wanted = [...ACTION_TYPES.filter(t => !['playCard', 'respondTrade'].includes(t)),
      ...['privateer', 'charter', 'windfall', 'embargo'].map(c => `playCard:${c}`), 'respondTrade:accept', 'respondTrade:decline'];
    const missing = wanted.filter(k => !samples[k]);
    const empty = wanted.filter(k => samples[k]?.some(evs => !Array.isArray(evs) || !evs.length));
    const types = new Set(Object.values(samples).flat(2).map(e => e.type));
    add('10. Events: every action type returns an events array', !missing.length && !empty.length,
      missing.length || empty.length ? `Never seen: ${missing.join(', ') || 'none'}. Empty events: ${empty.join(', ') || 'none'}.`
        : `${wanted.length} action kinds checked across ${Object.values(samples).reduce((n, l) => n + l.length, 0)} actions; each one returns a non-empty events array. Event types seen: ${[...types].sort().join(', ')}.`);
  });

  guard('11. Events: JSON-safe and they never affect the rules', () => {
    samples ||= eventSamples(config);
    const all = Object.values(samples).flat();
    const jsonOk = all.every(evs => plainJsonEqual(JSON.parse(JSON.stringify(evs)), evs));
    // Strip events before every action: the rules must reach the same state.
    const rng1 = createRng('strip'), rng2 = createRng('strip');
    let a = createGame(config, 'strip', NAMES), b = createGame(config, 'strip', NAMES);
    let same = true, steps = 0;
    for (; steps < 400 && a.phase !== 'over'; steps++) {
      const act = botAction(a, rng1); botAction(b, rng2);
      a = applyAction(a, act);
      const bb = clone(b); delete bb.events; bb.events = [{ type: 'noise', junk: true }];
      b = applyAction(bb, act);
      const x = clone(a), y = clone(b); delete x.events; delete y.events;
      if (JSON.stringify(x) !== JSON.stringify(y)) { same = false; break; }
    }
    add('11. Events: JSON-safe and they never affect the rules', jsonOk && same,
      `All ${all.length} event lists round-trip through JSON: ${jsonOk}. Over ${steps} actions, replacing the events with junk before each action gives the same rules state: ${same}. Tests 1–8 above run unchanged.`);
  });
  return results;
}

/** A tiny model of what the panel shows, moved only by events. Used to prove the events are complete. */
function panelModel(state) {
  return { cards: state.players.map(p => R.handSize(p.hand)), dev: state.players.map(p => p.cards.length), vp: state.players.map((_, i) => R.publicPoints(state, i)) };
}
function settleModel(m, ev) {
  const sum = c => Object.values(c || {}).reduce((a, b) => a + b, 0);
  switch (ev.type) {
    case 'production': ev.payouts.forEach(po => { m.cards[po.player] += po.amount; }); break;
    case 'card_gained': m.cards[ev.player] += sum(ev.cards); break;
    case 'card_lost': m.cards[ev.player] -= sum(ev.cards); break;
    case 'steal': m.cards[ev.victim]--; m.cards[ev.player]++; break;
    case 'trade': m.cards[ev.from] += sum(ev.get) - sum(ev.give); if (ev.to !== 'bank') m.cards[ev.to] += sum(ev.give) - sum(ev.get); break;
    case 'piece_built': if (ev.kind !== 'road') m.vp[ev.player]++; break;
    case 'award_changed': if (ev.from != null) m.vp[ev.from] -= ev.points; if (ev.to != null) m.vp[ev.to] += ev.points; break;
    case 'dev_card_bought': m.dev[ev.player]++; break;
    case 'card_played': m.dev[ev.player]--; break;
    default: break;
  }
}

export async function runQueueTests(config) {
  const results = [];
  // 12. Order and one at a time, including items pushed while the queue is running
  try {
    const log = [], pushed = [];
    let active = 0, overlap = false;
    const push = list => { pushed.push(...list.map(i => String(i.id))); q.push(list); };
    const q = createQueue({
      run: async item => {
        active++; if (active > 1) overlap = true;
        log.push(`start ${item.id}`);
        await new Promise(r => setTimeout(r, item.ms));
        if (item.spawn) push(item.spawn);
        log.push(`end ${item.id}`);
        active--;
      }
    });
    const ms = [9, 1, 6, 0, 4, 2, 7, 3];
    push(ms.slice(0, 4).map((m, i) => ({ id: i, ms: m, spawn: i === 1 ? [{ id: 'late', ms: 2 }] : null })));
    const busyAfterPush = q.busy;
    await new Promise(r => setTimeout(r, 3));
    push(ms.slice(4).map((m, i) => ({ id: i + 4, ms: m })));
    await q.whenIdle();
    const order = log.filter(x => x.startsWith('start')).map(x => x.slice(6));
    const expected = pushed;  // first in, first out, including items pushed mid-play
    const alternates = log.every((x, i) => x.startsWith(i % 2 ? 'end' : 'start'));
    const pass = !overlap && alternates && q.maxActive === 1 && JSON.stringify(order) === JSON.stringify(expected) && busyAfterPush && !q.busy;
    results.push({ name: '12. Queue: plays in order, one at a time', pass,
      details: `Played ${order.join(', ')} (expected ${expected.join(', ')}). Every start is followed by its end before the next starts: ${alternates}. Most running at once: ${q.maxActive}. Busy while playing: ${busyAfterPush}; idle after: ${!q.busy}.` });
  } catch (err) { results.push({ name: '12. Queue: plays in order, one at a time', pass: false, details: `Threw: ${err.message}` }); }

  // 13. Reduced motion: everything settles synchronously and the panel ends on the engine's state
  try {
    let ran = 0, model = null, mismatches = 0, notInstant = 0, steps = 0;
    const q = createQueue({ run: async () => { ran++; }, settle: item => settleModel(model, item.event), reducedMotion: () => true });
    const rng = createRng('still');
    let st = createGame(config, 'still', NAMES);
    for (; steps < 600 && st.phase !== 'over'; steps++) {
      const next = applyAction(st, botAction(st, rng));
      model = panelModel(st);
      q.push(next.events.map(event => ({ event })));
      if (q.busy) notInstant++;
      if (JSON.stringify(model) !== JSON.stringify(panelModel(next))) mismatches++;
      st = next;
    }
    let resolved = false;
    q.whenIdle().then(() => { resolved = true; });
    await Promise.resolve();
    const pass = ran === 0 && notInstant === 0 && mismatches === 0 && resolved;
    results.push({ name: '13. Reduced motion: the queue finishes at once with the right state', pass,
      details: `${steps} actions. Animations played: ${ran}. Pushes still busy afterwards: ${notInstant}. Panel numbers (cards, dev cards, victory points) rebuilt only from events, compared with the engine after every action: ${mismatches} differences.` });
  } catch (err) { results.push({ name: '13. Reduced motion: the queue finishes at once with the right state', pass: false, details: `Threw: ${err.message}` }); }
  return results;
}

/* ---------- Tests 14–15: online play ---------- */
const zeroHand = h => Object.values(h).every(n => n === 0);

/** Checks one view against the full state it came from. Returns a list of leaks. */
function viewLeaks(full, view, seat) {
  const out = [];
  if ('rng' in view || 'history' in view || view.seed !== null) out.push('rng, history or seed present');
  if (view.deck.length) out.push('deck order present');
  if (full.phase !== 'over') {
    view.players.forEach((pl, i) => {
      if (i === seat) return;
      if (!zeroHand(pl.hand)) out.push(`${pl.name}'s hand visible`);
      if (pl.cards.length) out.push(`${pl.name}'s cards visible`);
    });
  }
  for (const e of view.events || []) if (e.type === 'steal' && seat !== e.player && seat !== e.victim && e.resource !== null) out.push('stolen resource visible');
  return out;
}

export function runViewTests(config) {
  const name = '14. Views: each seat sees only its own cards';
  try {
    const { states } = playBot(config, 'views', 700, ['Isla', 'Corin', 'Wren', 'Bram']);
    const leaks = [], legalWrong = [];
    let views = 0, steals = 0, counts = 0;
    for (const st of states) {
      for (let seat = 0; seat < st.players.length; seat++) {
        const v = viewFor(st, seat);
        views++;
        leaks.push(...viewLeaks(st, v, seat));
        if (JSON.stringify(v.players[seat].hand) !== JSON.stringify(st.players[seat].hand)) leaks.push('own hand wrong');
        v.players.forEach((pl, i) => { if (pl.handCount !== R.handSize(st.players[i].hand) || pl.cardCount !== st.players[i].cards.length) counts++; });
        if ((st.events || []).some(e => e.type === 'steal')) steals++;
        const expect = st.phase === 'discard' ? (seat in st.pending.discards ? 1 : 0) : actorOf(st) === seat ? legalActions(st).length : 0;
        if (v.legal.length !== expect) legalWrong.push(`${st.phase} seat ${seat}`);
      }
    }
    // Game over reveals everything
    const done = JSON.parse(JSON.stringify(states.at(-1))); done.phase = 'over';
    const reveal = viewFor(done, 0).players.every((pl, i) => JSON.stringify(pl.hand) === JSON.stringify(done.players[i].hand));
    const pass = !leaks.length && !legalWrong.length && !counts && reveal;
    return { name, pass, details: pass
      ? `${views} views from a seeded 4-player game: no other player's hand or development cards, no deck order, seed, dice state or history. Stolen resources hidden from bystanders (${steals} steals). Card counts always right. Legal moves offered only to the seat that may act. At game over, hands are revealed.`
      : `Leaks: ${[...new Set(leaks)].slice(0, 4).join('; ') || 'none'}. Wrong legal lists: ${legalWrong.slice(0, 4).join('; ') || 'none'}. Wrong counts: ${counts}. Reveal at end: ${reveal}.` };
  } catch (err) { return { name, pass: false, details: `Threw: ${err.message}` }; }
}

const tick = () => new Promise(r => setTimeout(r, 0));
async function settleNet(n = 6) { for (let i = 0; i < n; i++) await tick(); }

export async function runNetTests(config) {
  const name = '15. Online: a host and guests play a full game';
  try {
    const net = memoryNetwork();
    let k = 0;
    const timers = { after: (fn) => setTimeout(fn, 0), every: () => 0, clear: () => {}, now: () => 0 };
    const host = new Host({ config, code: 'TEST42', hostName: 'Isla', transport: net.host, makeToken: () => `tok${++k}` });
    host.recording = true;
    const views = {}, errors = {};
    let hostView = null;
    host.hooks.onState = v => { hostView = v; };
    const join = nm => {
      const g = new Guest({ transport: net.guest(), name: nm, timers, hooks: {
        onState: v => { views[nm] = v; }, onError: (msg, code) => { (errors[nm] ||= []).push(code); }
      } });
      g.connect();
      return g;
    };
    const guests = Object.fromEntries(['Corin', 'Wren', 'Bram', 'Juno'].map(nm => [nm, join(nm)]));
    await settleNet();
    const sixth = join('Late');
    await settleNet();
    const fullRejected = (errors.Late || []).includes('full') && host.members.length === 5;
    host.remove(host.members.find(m => m.name === 'Juno').token);
    await settleNet();
    const removed = host.members.length === 4 && !host.members.some(m => m.name === 'Juno');
    void sixth;

    const seatNames = host.start('net-seed');
    await settleNet();
    const expectedOrder = seatOrder(['Isla', 'Corin', 'Wren', 'Bram'].map(n => ({ name: n })), 'net-seed').map(m => m.name);
    const seatsOk = JSON.stringify(seatNames) === JSON.stringify(expectedOrder) && new Set(seatNames).size === 4;

    // A late joiner is turned away
    join('Late2');
    await settleNet();
    const lateRejected = (errors.Late2 || []).includes('started');

    // Wrong-seat move is refused
    const corinSeat = host.seats[host.members.find(m => m.name === 'Corin').token];
    guests.Corin.act({ type: 'endTurn', player: (corinSeat + 1) % 4 });
    await settleNet();
    const wrongSeat = (errors.Corin || []).includes('action');

    // Play: whoever has legal moves acts through their own client
    const rng = createRng('net-bot');
    const clientFor = nm => (nm === 'Isla' ? { act: a => host.act(a), view: () => hostView } : { act: a => guests[nm].act(a), view: () => views[nm] });
    let steps = 0, reconnected = null;
    for (; steps < 450 && host.full.phase !== 'over'; steps++) {
      const ready = ['Isla', 'Corin', 'Wren', 'Bram'].filter(nm => clientFor(nm).view()?.legal?.length);
      if (!ready.length) break;
      const nm = ready[steps % ready.length];
      const before = host.full.history.length;
      clientFor(nm).act(botAction(clientFor(nm).view(), rng));
      await settleNet();
      if (host.full.history.length === before) throw new Error(`${nm}'s move was not applied: ${(errors[nm] || []).join(', ')}`);
      if (steps === 150) {   // Wren drops and comes back
        const wrenSeat = host.seats[host.members.find(m => m.name === 'Wren').token];
        const wrenToken = host.members.find(m => m.name === 'Wren').token;
        const link = [...host.links.values()].find(l => l.token === wrenToken);
        link.conn.close();
        await Promise.resolve(); await Promise.resolve();
        const offline = host.online()[wrenSeat] === false;
        await settleNet(10);
        reconnected = offline && host.online()[wrenSeat] === true && views.Wren && JSON.stringify(views.Wren.players) === JSON.stringify(viewFor(host.full, wrenSeat).players);
      }
    }
    await settleNet();

    // Every client ends on exactly its own view of the host's state
    const synced = ['Isla', 'Corin', 'Wren', 'Bram'].every(nm => {
      const seat = host.seats[host.members.find(m => m.name === nm).token];
      const mine = viewFor(host.full, seat);
      const got = clientFor(nm).view();
      const strip = v => { const c = JSON.parse(JSON.stringify(v)); delete c.events; return c; };
      return JSON.stringify(strip(got)) === JSON.stringify(strip(mine));
    });
    // Nothing sent to a guest ever carried another seat's hand
    let leaks = 0, stateMsgs = 0;
    for (const { token, msg } of host.outbox) {
      if (msg.t !== 'state') continue;
      stateMsgs++;
      const seat = host.seats[token];
      if (msg.view.phase !== 'over') leaks += viewLeaks({ phase: msg.view.phase }, msg.view, seat).length;
    }
    // The host can reload: the saved snapshot rebuilds the same game
    const again = Host.resume({ config, transport: memoryNetwork().host }, JSON.parse(JSON.stringify(host.snapshot())));
    const resumed = JSON.stringify(again.full) === JSON.stringify(host.full) && Object.keys(host.seats).every(tk => again.seats[tk] === host.seats[tk]) && Object.keys(again.seats).length === Object.keys(host.seats).length;

    const pass = fullRejected && removed && seatsOk && lateRejected && wrongSeat && reconnected && synced && !leaks && resumed && steps > 100;
    return { name, pass, details:
      `Lobby: a 6th player is turned away: ${fullRejected}; the host removes a player: ${removed}. Seats shuffled from the seed: ${seatNames.join(', ')} (${seatsOk ? 'as expected' : 'unexpected'}). ` +
      `Late joiner refused: ${lateRejected}. A move for someone else's seat is refused: ${wrongSeat}. ${steps} moves played from 4 devices${host.full.phase === 'over' ? ' to a win' : ''}. ` +
      `A guest who drops rejoins the same seat with the current game: ${reconnected}. Every device ends on its own correct view: ${synced}. ` +
      `${stateMsgs} state messages sent to guests, ${leaks} containing another seat's cards. Host reload rebuilds the same game: ${resumed}.` };
  } catch (err) { return { name, pass: false, details: `Threw: ${err.message}` }; }
}

/* ---------- Test 9: layout (browser only) ---------- */
const overlap = (a, b, pad = 0) => a.left < b.right - pad && b.left < a.right - pad && a.top < b.bottom - pad && b.top < a.bottom - pad;
const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };

/** Every focusable element must match a :focus-visible rule. SVG controls need their own rule (outline alone does not draw on SVG shapes). */
export function focusStyleGaps(doc) {
  const rules = [];
  const walk = list => { for (const r of list) { if (r.cssRules && !r.selectorText) walk(r.cssRules); else if (r.selectorText?.includes(':focus-visible')) rules.push(...r.selectorText.split(',').filter(x => x.includes(':focus-visible')).map(x => x.trim())); } };
  for (const sh of doc.styleSheets) { try { walk(sh.cssRules); } catch { /* cross-origin font sheet */ } }
  // ".hex:focus-visible .hex-ring" styles a focused ".hex"; a bare ":focus-visible" is universal.
  const base = rules.map(sel => {
    const head = sel.slice(0, sel.indexOf(':focus-visible')).trim();
    const universal = !head || /[\s>+~]$/.test(sel.slice(0, sel.indexOf(':focus-visible')));
    return { base: universal ? `${head} *`.trim() : head, universal };
  });
  const els = [...doc.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')];
  const gaps = [];
  for (const el of els) {
    const isSvg = el instanceof doc.defaultView.SVGElement;
    const ok = base.some(b => { if (isSvg && b.universal) return false; try { return el.matches(b.base); } catch { return false; } });
    if (!ok) gaps.push(el.id || el.getAttribute('class') || el.tagName);
  }
  return { checked: els.length, gaps };
}

async function frameAt(w, hgt) {
  const frame = document.createElement('iframe');
  frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${hgt}px;border:0;`;
  frame.src = 'index.html?seed=layout-check&names=Isla,Corin,Wren,Bram,Juno&ready=1';
  document.body.append(frame);
  await new Promise(res => frame.addEventListener('load', res, { once: true }));
  const doc = frame.contentDocument;
  for (let i = 0; i < 200 && !doc.querySelector('#hexes .hex'); i++) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 150));
  return frame;
}

export async function layoutTest() {
  const name = '9. Layout at 1280 x 800 and 390 x 844, focus styles';
  const problems = [], notes = [];
  for (const [w, hgt] of [[1280, 800], [390, 844]]) {
    const frame = await frameAt(w, hgt);
    const doc = frame.contentDocument, win = frame.contentWindow;
    const tag = `${w}x${hgt}`;
    const board = doc.getElementById('board').getBoundingClientRect();
    const panel = doc.getElementById('panel').getBoundingClientRect();
    if (doc.documentElement.scrollWidth > win.innerWidth + 1) problems.push(`${tag}: page scrolls sideways`);
    if (w >= 1000) {
      if (doc.documentElement.scrollHeight > win.innerHeight + 1) problems.push(`${tag}: page scrolls`);
      if (overlap(board, panel)) problems.push(`${tag}: board overlaps the panel`);
      if (board.bottom > win.innerHeight + 1 || board.right > win.innerWidth + 1) problems.push(`${tag}: board leaves the viewport`);
      if (Math.abs(panel.width - 320) > 2) problems.push(`${tag}: panel is ${panel.width}px wide`);
    } else {
      if (panel.top < board.bottom - 1) problems.push(`${tag}: panel is not below the board`);
      for (const b of doc.querySelectorAll('#app button')) if (visible(b)) { const r = b.getBoundingClientRect(); if (r.height < 44 || r.width < 44) problems.push(`${tag}: button "${b.textContent.trim()}" is ${Math.round(r.width)}x${Math.round(r.height)}`); }
    }
    // Board pieces: tokens, harbors and icons never overlap each other
    const marks = [...doc.querySelectorAll('.token-disc, .harbor-badge')].map(e => e.getBoundingClientRect());
    let hits = 0;
    for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) if (overlap(marks[i], marks[j], 0.5)) hits++;
    if (hits) problems.push(`${tag}: ${hits} board labels overlap`);
    const hexes = [...doc.querySelectorAll('.hex-fill')].map(e => e.getBoundingClientRect());
    const size = Math.min(...hexes.map(r => r.width));
    if (size < 30) problems.push(`${tag}: hexes are only ${Math.round(size)}px wide`);
    // Panel sections never overlap each other
    const secs = [...doc.querySelectorAll('#panel > *')].filter(visible).map(e => e.getBoundingClientRect());
    for (let i = 0; i < secs.length; i++) for (let j = i + 1; j < secs.length; j++) if (overlap(secs[i], secs[j], 0.5)) problems.push(`${tag}: panel sections ${i} and ${j} overlap`);
    const focus = focusStyleGaps(doc);
    if (focus.gaps.length) problems.push(`${tag}: no focus style for ${[...new Set(focus.gaps)].slice(0, 5).join(', ')}`);
    notes.push(`${tag}: board ${Math.round(board.width)}x${Math.round(board.height)}, hexes ${Math.round(size)}px, ${marks.length} labels clear, ${focus.checked} focusable elements styled`);
    frame.remove();
  }
  return { name, pass: !problems.length, details: problems.length ? problems.join('; ') : `${notes.join('. ')}. No sideways scroll; desktop fits without scrolling; phone panel sits below the board with buttons at least 44px.` };
}

/* ---------- Tests 16–18: quality setting and procedural textures ---------- */
function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), dump: () => Object.fromEntries(m) };
}

export function runQualityTests() {
  const name = '16. Quality: defaults to medium and remembers a change';
  try {
    const store = memoryStorage();
    const plain = {};   // no media queries, no width: an ordinary environment
    const first = getQuality({ storage: store, env: plain });
    const set = setQuality('high', { storage: store });
    const after = getQuality({ storage: store, env: plain });
    const saved = store.dump()[QUALITY_KEY];
    const ignored = setQuality('ultra', { storage: store }) === 'high' && getQuality({ storage: store, env: plain }) === 'high';
    store.setItem(QUALITY_KEY, 'nonsense');
    const badSaved = getQuality({ storage: store, env: plain }) === 'medium';
    const reduced = autoQuality({ matchMedia: q => ({ matches: q.includes('reduce') }) }) === 'low';
    const narrow = autoQuality({ matchMedia: q => ({ matches: q.includes('max-width') }) }) === 'low';
    const wide = autoQuality({ matchMedia: () => ({ matches: false }) }) === 'medium';
    const forced = getQuality({ storage: store, env: plain, forced: 'low' }) === 'low';
    const pass = first === 'medium' && set === 'high' && after === 'high' && saved === 'high' && ignored && badSaved && reduced && narrow && wide && forced;
    return { name, pass, details: `Default: ${first}. After choosing High: ${after} (saved as "${saved}"). Unknown level ignored: ${ignored}. Bad saved value falls back: ${badSaved}. Reduced motion picks low: ${reduced}; under 640 px picks low: ${narrow}; wide screen picks medium: ${wide}. ?quality= forces a level: ${forced}.` };
  } catch (err) { return { name, pass: false, details: `Threw: ${err.message}` }; }
}

export function runTextureTests(parse = null) {
  const name = '18. Textures: valid SVG patterns for all six terrains';
  try {
    const problems = [];
    const sizes = [];
    for (const terrain of TX.TERRAINS) {
      const svg = TX.terrainPattern(terrain);
      const why = TX.xmlProblem(svg);
      if (why) problems.push(`${terrain}: ${why}`);
      const root = svg.match(/^<pattern id="pat-([a-z]+)" patternUnits="userSpaceOnUse" width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)">/);
      if (!root || root[1] !== terrain || !(+root[2] > 0) || !(+root[3] > 0)) problems.push(`${terrain}: not a sized <pattern>`);
      if (!/<(circle|path|polyline|rect)\b/.test(svg)) problems.push(`${terrain}: no marks`);
      if (TX.terrainPattern(terrain) !== svg) problems.push(`${terrain}: not repeatable`);
      if (parse) { const why2 = parse(`<svg xmlns="http://www.w3.org/2000/svg"><defs>${svg}</defs></svg>`); if (why2) problems.push(`${terrain}: browser parser: ${why2}`); }
      sizes.push(`${terrain} ${root?.[2]}x${root?.[3]}`);
    }
    for (const [label, svg] of [['paper', TX.paperPattern()], ['grain specks', TX.grainPattern()], ['grain filter', TX.grainFilter()]]) {
      const why = TX.xmlProblem(svg);
      if (why) problems.push(`${label}: ${why}`);
    }
    let rejectsBad = false;
    try { TX.terrainPattern('lava'); } catch { rejectsBad = true; }
    const parserCatches = TX.xmlProblem('<pattern><rect></pattern>') !== null && TX.xmlProblem('<a x=1/>') !== null;
    const pass = !problems.length && rejectsBad && parserCatches;
    return { name, pass, details: pass
      ? `All six patterns are well-formed, sized, contain marks and are identical on every call (${sizes.join(', ')}). Paper and grain textures are well-formed too. ${parse ? 'The browser\'s SVG parser accepts them. ' : ''}An unknown terrain is refused, and the checker rejects broken SVG.`
      : `${problems.slice(0, 5).join('; ') || 'none'}. Unknown terrain refused: ${rejectsBad}. Checker rejects broken SVG: ${parserCatches}.` };
  } catch (err) { return { name, pass: false, details: `Threw: ${err.message}` }; }
}

/** Browser only: Low draws no SVG filters and no drop shadows; Medium and High do. */
export async function lowQualityTest() {
  const name = '17. Low quality: no filters or shadow elements';
  const counts = {};
  try {
    for (const q of ['low', 'medium', 'high']) {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1280px;height:800px;border:0;';
      frame.src = `index.html?seed=quality-check&names=Isla,Corin,Wren&ready=1&quality=${q}`;
      document.body.append(frame);
      await new Promise(res => frame.addEventListener('load', res, { once: true }));
      const doc = frame.contentDocument;
      for (let i = 0; i < 200 && !doc.querySelector('#hexes .hex'); i++) await new Promise(r => setTimeout(r, 25));
      // place a settlement and a road so pieces are on the board
      for (let i = 0; i < 2; i++) { doc.querySelector('#board .legal')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 400)); }
      const board = doc.getElementById('board');
      const filtersStyled = [...board.querySelectorAll('*')].filter(el => { const f = frame.contentWindow.getComputedStyle(el).filter; return f && f !== 'none'; }).length;
      counts[q] = {
        filterEls: board.querySelectorAll('filter').length,
        filterAttrs: board.querySelectorAll('[filter]').length,
        styled: filtersStyled,
        shadows: board.querySelectorAll('.hex-shadow, #island-shadow').length,
        pieces: board.querySelectorAll('#buildings [data-key], #roads [data-key]').length
      };
      frame.remove();
    }
    const low = counts.low, med = counts.medium;
    const pass = low.filterEls === 0 && low.filterAttrs === 0 && low.styled === 0 && low.shadows === 0 && low.pieces > 0 && med.filterEls > 0 && med.shadows > 0;
    const fmt = c => `${c.filterEls} filters, ${c.filterAttrs} filtered elements, ${c.styled} CSS filters, ${c.shadows} shadow layers, ${c.pieces} pieces`;
    return { name, pass, details: `Low: ${fmt(low)}. Medium: ${fmt(med)}. High: ${fmt(counts.high)}.` };
  } catch (err) { return { name, pass: false, details: `Threw: ${err.message}` }; }
}

/* ---------- Node entry ---------- */
if (typeof window === 'undefined' && typeof process !== 'undefined' && process.argv?.[1]?.endsWith('tests.js')) {
  const { readFileSync } = await import('node:fs');
  const load = n => JSON.parse(readFileSync(new URL(`../data/${n}.json`, import.meta.url), 'utf8'));
  const config = { ...load('config'), costs: load('costs') };
  const results = [...runTests(config), ...runEventTests(config), ...(await runQueueTests(config)), runViewTests(config), await runNetTests(config), runQualityTests(), runTextureTests()];
  results.splice(15, 0, { name: '17. Low quality: no filters or shadow elements', pass: true, details: 'Browser only: open index.html?test.', browserOnly: true });
  results.splice(8, 0, { name: '9. Layout at 1280 x 800 and 390 x 844, focus styles', pass: true, details: 'Browser only: open index.html?test.', browserOnly: true });
  for (const r of results) console.log(`${r.browserOnly ? 'SKIP' : r.pass ? 'PASS' : 'FAIL'}  ${r.name}\n      ${r.details}`);
  process.exitCode = results.every(r => r.pass) ? 0 : 1;
}
