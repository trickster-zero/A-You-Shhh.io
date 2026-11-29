// Online play. The host's browser runs the engine; guests send actions and receive their own view.
// Host and Guest talk through a small transport interface, so tests can use an in-memory network
// and the game uses PeerJS (WebRTC). No DOM here except in the PeerJS loader at the bottom.
import { createGame, applyAction, replay } from './state.js';
import { createRng } from './rng.js';
import { viewFor } from './view.js';

export const PROTOCOL = 1;
export const MAX_PLAYERS = 5;
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no O/0 or I/1
const HEARTBEAT_MS = 4000, TIMEOUT_MS = 14000;

export function makeCode(random = Math.random, length = 6) {
  return Array.from({ length }, () => CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)]).join('');
}
export const normalizeCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
export const peerIdFor = code => `frontier-archipelago-${normalizeCode(code).toLowerCase()}`;

/** Seats are shuffled from the seed, so the same seed and the same players always give the same order. */
export function seatOrder(members, seed) {
  return createRng(`seats:${seed}`).shuffle([...members]);
}

/* ------------------------------------------------------------------ */
/* Host                                                               */
/* ------------------------------------------------------------------ */
/**
 * transport: { onConnection(fn(conn)) }   conn: { id, send(obj), onMessage(fn), onClose(fn), close() }
 * hooks: onLobby(lobby), onState(view), onPresence(online), onError(message), save(snapshot), timers { every, clear }
 */
export class Host {
  constructor({ config, code, hostName, transport, makeToken, hooks = {}, timers = null }) {
    this.config = config;
    this.code = normalizeCode(code);
    this.makeToken = makeToken || (() => makeCode(Math.random, 16));
    this.hooks = hooks;
    this.timers = timers;
    this.members = [{ token: this.makeToken(), name: hostName, isHost: true, connected: true }];
    this.links = new Map();       // conn.id -> { conn, token, seen }
    this.full = null;             // the authoritative game state
    this.seats = {};              // token -> seat
    this.outbox = [];             // every message sent to guests (tests inspect this)
    this.recording = false;
    transport.onConnection(conn => this.attach(conn));
    if (timers) this.beat = timers.every(() => this.heartbeat(timers.now()), HEARTBEAT_MS);
  }

  get hostToken() { return this.members[0].token; }
  get started() { return this.full !== null; }
  get hostSeat() { return this.started ? this.seats[this.hostToken] : null; }

  static resume(opts, saved) {
    const host = new Host({ ...opts, code: saved.code, hostName: saved.members.find(m => m.isHost).name });
    host.members = saved.members.map(m => ({ ...m, connected: !!m.isHost }));
    if (saved.history) {
      host.full = replay(opts.config, saved.seed, saved.names, saved.history);
      host.seats = Object.fromEntries(saved.members.filter(m => m.seat != null).map(m => [m.token, m.seat]));
      host.seed = saved.seed;
    }
    return host;
  }

  attach(conn) {
    const link = { conn, token: null, seen: 0 };
    this.links.set(conn.id, link);
    conn.onMessage(msg => { link.seen = this.timers?.now() ?? 0; this.receive(link, msg); });
    conn.onClose(() => this.detach(link));
  }

  detach(link) {
    if (!this.links.has(link.conn.id)) return;
    this.links.delete(link.conn.id);
    const m = this.members.find(x => x.token === link.token);
    if (m && ![...this.links.values()].some(l => l.token === m.token)) {
      m.connected = false;
      this.announce();
    }
  }

  /** Close after a refusal has had time to arrive. */
  closeSoon(link) {
    const close = () => { link.conn.close(); this.detach(link); };
    if (this.timers) this.timers.after(close, 600); else Promise.resolve().then(close);
  }

  send(link, msg) {
    if (this.recording) this.outbox.push({ token: link.token, msg: JSON.parse(JSON.stringify(msg)) });
    try { link.conn.send(msg); } catch { /* a dropped connection is handled by onClose */ }
  }

  receive(link, msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'ping': return this.send(link, { t: 'pong' });
      case 'hello': return this.hello(link, msg);
      case 'resync': return link.token in this.seats ? this.send(link, this.stateMessage(this.seats[link.token], true)) : undefined;
      case 'action': return this.guestAction(link, msg);
      case 'leave': {
        if (!this.started) { this.members = this.members.filter(m => m.token !== link.token); }
        link.conn.close(); this.detach(link); this.announce();
        return;
      }
      default: return undefined;
    }
  }

  hello(link, { name, token, protocol }) {
    if (protocol !== PROTOCOL) { this.send(link, { t: 'error', code: 'version', message: 'This game was made with a different version. Reload the page and try again.' }); return this.closeSoon(link); }
    let m = token && this.members.find(x => x.token === token && !x.isHost);
    if (!m) {
      if (this.started) { this.send(link, { t: 'error', code: 'started', message: 'This game has already started.' }); return this.closeSoon(link); }
      if (this.members.length >= MAX_PLAYERS) { this.send(link, { t: 'error', code: 'full', message: `This room is full (${MAX_PLAYERS} players).` }); return this.closeSoon(link); }
      const clean = String(name || '').trim().slice(0, 18);
      if (!clean) { this.send(link, { t: 'error', code: 'name', message: 'Please enter a name.' }); return this.closeSoon(link); }
      m = { token: this.makeToken(), name: this.uniqueName(clean), isHost: false, connected: true };
      this.members.push(m);
    }
    // One live connection per seat: a reconnect replaces the old one.
    for (const [id, l] of this.links) if (l !== link && l.token === m.token) { this.links.delete(id); l.conn.close(); }
    link.token = m.token;
    m.connected = true;
    this.send(link, { t: 'welcome', token: m.token, name: m.name, code: this.code, protocol: PROTOCOL });
    this.announce();
    if (this.started) this.send(link, this.stateMessage(this.seats[m.token], true));
  }

  uniqueName(name) {
    const taken = new Set(this.members.map(m => m.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
  }

  lobby() {
    return { code: this.code, started: this.started, players: this.members.map(m => ({ name: m.name, isHost: m.isHost, connected: m.connected, seat: this.seats[m.token] ?? null })) };
  }
  online() {
    if (!this.started) return [];
    const out = [];
    for (const m of this.members) if (m.token in this.seats) out[this.seats[m.token]] = m.connected;
    return out;
  }
  announce() {
    const lobby = this.lobby();
    for (const l of this.links.values()) if (l.token) this.send(l, { t: 'lobby', lobby });
    this.hooks.onLobby?.(lobby);
    if (this.started) {
      const online = this.online();
      for (const l of this.links.values()) if (l.token) this.send(l, { t: 'presence', online });
      this.hooks.onPresence?.(online);
    }
  }

  remove(token) {
    if (this.started) throw new Error('Players can only be removed before the game starts.');
    const m = this.members.find(x => x.token === token);
    if (!m || m.isHost) return;
    this.members = this.members.filter(x => x !== m);
    for (const l of [...this.links.values()]) if (l.token === token) { this.send(l, { t: 'kicked', message: 'The host removed you from this room.' }); l.token = null; this.closeSoon(l); }
    this.announce();
  }

  start(seed) {
    if (this.started) throw new Error('The game has already started.');
    if (this.members.length < this.config.players.min) throw new Error(`You need at least ${this.config.players.min} players.`);
    this.seed = String(seed);
    const order = seatOrder(this.members, this.seed);
    this.full = createGame(this.config, this.seed, order.map(m => m.name));
    this.seats = Object.fromEntries(order.map((m, i) => [m.token, i]));
    this.persist();
    this.broadcast(true);
    this.announce();
    return order.map(m => m.name);
  }

  /** The board layout never changes, so it travels only in a fresh state; later ones carry just the robber. */
  stateMessage(seat, fresh = false) {
    const view = viewFor(this.full, seat);
    if (fresh) view.events = [];
    else view.board = { robber: view.board.robber };
    return { t: 'state', view, online: this.online(), fresh };
  }

  broadcast(fresh = false) {
    for (const l of this.links.values()) if (l.token in this.seats) this.send(l, this.stateMessage(this.seats[l.token], fresh));
    const mine = viewFor(this.full, this.hostSeat);
    if (fresh) mine.events = [];
    this.hooks.onState?.(mine, this.online());
  }

  /** Apply an action for `seat`. Throws a readable Error when it isn't allowed. */
  apply(seat, action) {
    if (!this.started) throw new Error('The game has not started yet.');
    if (!action || action.player !== seat) throw new Error("That move isn't for your seat.");
    this.full = applyAction(this.full, action);
    this.persist();
    this.broadcast();
  }

  /** The host's own moves. */
  act(action) {
    try { this.apply(this.hostSeat, action); return true; }
    catch (err) { this.hooks.onError?.(err.message); return false; }
  }

  guestAction(link, { action, id }) {
    if (!link.token) return;
    try { this.apply(this.seats[link.token], action); }
    catch (err) { this.send(link, { t: 'error', code: 'action', message: err.message, id }); }
  }

  heartbeat(now) {
    for (const l of [...this.links.values()]) {
      if (l.seen && now - l.seen > TIMEOUT_MS) { l.conn.close(); this.detach(l); }
    }
  }

  snapshot() {
    return {
      code: this.code,
      seed: this.seed ?? null,
      names: this.full ? this.full.players.map(p => p.name) : null,
      history: this.full ? this.full.history : null,
      members: this.members.map(m => ({ token: m.token, name: m.name, isHost: m.isHost, seat: this.seats[m.token] ?? null }))
    };
  }
  persist() { this.hooks.save?.(this.snapshot()); }

  close() {
    for (const l of [...this.links.values()]) { this.send(l, { t: 'closed', message: 'The host closed this room.' }); this.closeSoon(l); }
    this.timers?.clear?.(this.beat);
  }
}

/* ------------------------------------------------------------------ */
/* Guest                                                              */
/* ------------------------------------------------------------------ */
/**
 * transport: { connect() -> Promise<conn> }
 * hooks: onWelcome, onLobby, onState(view, online), onPresence, onError(message, code), onStatus('connecting'|'connected'|'reconnecting'|'closed'), onKicked(message)
 * timers: { after(fn, ms), every(fn, ms), clear(id), now() }
 */
export class Guest {
  constructor({ transport, name, token = null, hooks = {}, timers = null }) {
    this.transport = transport;
    this.name = name;
    this.token = token;
    this.hooks = hooks;
    this.timers = timers;
    this.conn = null;
    this.closed = false;
    this.attempt = 0;
    this.lastSeen = 0;
    this.nextId = 1;
  }

  async connect() {
    if (this.closed) return;
    this.hooks.onStatus?.(this.attempt ? 'reconnecting' : 'connecting');
    let conn;
    try { conn = await this.transport.connect(); }
    catch (err) { return this.retry(err); }
    if (this.closed) return conn.close();
    this.conn = conn;
    this.attempt = 0;
    this.lastSeen = this.timers?.now() ?? 0;
    conn.onMessage(msg => { this.lastSeen = this.timers?.now() ?? 0; this.receive(msg); });
    conn.onClose(() => { if (this.conn === conn) { this.conn = null; this.retry(); } });
    conn.send({ t: 'hello', name: this.name, token: this.token, protocol: PROTOCOL });
    if (this.timers && !this.beat) {
      this.beat = this.timers.every(() => {
        if (!this.conn) return;
        if (this.timers.now() - this.lastSeen > TIMEOUT_MS) { const c = this.conn; this.conn = null; c.close(); this.retry(); return; }
        this.conn.send({ t: 'ping' });
      }, HEARTBEAT_MS);
    }
  }

  retry(err) {
    if (this.closed) return;
    this.attempt++;
    this.hooks.onStatus?.('reconnecting', err?.message);
    const wait = Math.min(1000 * 2 ** Math.min(this.attempt - 1, 3), 8000);
    if (this.timers) this.timers.after(() => this.connect(), wait);
  }

  receive(msg) {
    switch (msg?.t) {
      case 'welcome': this.token = msg.token; this.name = msg.name; this.hooks.onStatus?.('connected'); this.hooks.onWelcome?.(msg); break;
      case 'lobby': this.hooks.onLobby?.(msg.lobby); break;
      case 'state': {
        if (msg.fresh || msg.view.board.hexes) this.board = msg.view.board;
        else if (this.board) msg.view.board = { ...this.board, robber: msg.view.board.robber };
        else { this.conn?.send({ t: 'resync' }); break; }   // missed the layout: ask again
        this.hooks.onState?.(msg.view, msg.online);
        break;
      }
      case 'presence': this.hooks.onPresence?.(msg.online); break;
      case 'error':
        this.hooks.onError?.(msg.message, msg.code, msg.id);
        if (['started', 'full', 'version', 'name'].includes(msg.code)) this.stop('closed');
        break;
      case 'kicked': this.hooks.onKicked?.(msg.message); this.stop('closed'); break;
      case 'closed': this.hooks.onKicked?.(msg.message); this.stop('closed'); break;
      default: break;
    }
  }

  act(action) {
    if (!this.conn) { this.hooks.onError?.('Not connected to the host right now. Reconnecting…', 'offline'); return false; }
    this.conn.send({ t: 'action', action, id: this.nextId++ });
    return true;
  }

  leave() { this.conn?.send({ t: 'leave' }); this.stop('closed'); }
  stop(status) {
    this.closed = true;
    const c = this.conn; this.conn = null; c?.close();
    if (this.beat != null) this.timers?.clear(this.beat);
    this.hooks.onStatus?.(status);
  }
}

/* ------------------------------------------------------------------ */
/* In-memory transport (tests)                                         */
/* ------------------------------------------------------------------ */
export function memoryNetwork() {
  let hostHandler = null, nextId = 1, reachable = true;
  const live = [];
  const later = fn => Promise.resolve().then(fn);
  function link() {
    const ends = [{ on: [], off: [], open: true }, { on: [], off: [], open: true }];
    const id = `m${nextId++}`;
    const end = (me, other) => ({
      id,
      send: msg => {
        if (!ends[me].open) throw new Error('closed');
        const copy = JSON.parse(JSON.stringify(msg));   // the wire only carries JSON
        later(() => ends[other].on.forEach(h => h(copy)));   // in flight: arrives even if the link closes now
      },
      onMessage: fn => ends[me].on.push(fn),
      onClose: fn => ends[me].off.push(fn),
      close: () => { for (const e of ends) if (e.open) { e.open = false; const fns = e.off; later(() => fns.forEach(f => f())); } }
    });
    return [end(0, 1), end(1, 0)];
  }
  return {
    host: { onConnection: fn => { hostHandler = fn; } },
    guest: () => ({
      connect: () => new Promise((resolve, reject) => {
        if (!reachable || !hostHandler) return reject(new Error('host unavailable'));
        const [g, h] = link();
        live.push(g);
        hostHandler(h);
        resolve(g);
      })
    }),
    drop: conn => conn.close(),
    get live() { return live; },
    setReachable: v => { reachable = v; }
  };
}

/* ------------------------------------------------------------------ */
/* PeerJS transport (browser)                                          */
/* ------------------------------------------------------------------ */
export const PEERJS_URL = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';

let peerLib = null;
export function loadPeerJS() {
  if (globalThis.Peer) return Promise.resolve(globalThis.Peer);
  peerLib ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PEERJS_URL;
    s.async = true;
    s.onload = () => (globalThis.Peer ? resolve(globalThis.Peer) : reject(new Error('PeerJS did not load.')));
    s.onerror = () => { peerLib = null; reject(new Error("Couldn't load the online play library. Check your connection and try again.")); };
    document.head.append(s);
  });
  return peerLib;
}

/** `?peer=host:port` points at a self-hosted PeerServer (used by the local end-to-end check). */
export function peerOptions(search = '') {
  const p = new URLSearchParams(search).get('peer');
  if (!p) return { debug: 0 };
  const [host, port] = p.split(':');
  return { host, port: Number(port) || 9000, path: '/', secure: false, debug: 0 };
}

let connSeq = 0;
function wrapConn(c) {
  const id = `p${++connSeq}`;
  return {
    id,
    send: msg => c.send(msg),
    onMessage: fn => c.on('data', fn),
    onClose: fn => {
      let done = false;
      const once = () => { if (!done) { done = true; fn(); } };
      c.on('close', once);
      c.on('error', err => console.warn('Connection problem:', err?.type || err));
      c.peerConnection?.addEventListener?.('connectionstatechange', () => { if (['failed', 'closed'].includes(c.peerConnection.connectionState)) once(); });
    },
    close: () => { try { c.close(); } catch { /* already closed */ } }
  };
}

/** Opens the room on the signalling server. Resolves once the room code is registered. */
export function peerHost(Peer, code, options) {
  const peer = new Peer(peerIdFor(code), options);
  let handler = null;
  const ready = new Promise((resolve, reject) => {
    peer.on('open', () => resolve());
    peer.on('error', err => {
      if (err.type === 'unavailable-id') reject(Object.assign(new Error('This room is already open in another tab or on another device.'), { code: 'taken' }));
      else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') reject(new Error("Couldn't reach the matchmaking service. Check your connection and try again."));
    });
  });
  peer.on('connection', c => c.on('open', () => handler?.(wrapConn(c))));
  peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => { try { peer.reconnect(); } catch { /* retry later */ } }, 2000); });
  return { ready, onConnection: fn => { handler = fn; }, destroy: () => peer.destroy() };
}

/** A guest's way in: each connect() opens a fresh data channel to the host. */
export function peerGuest(Peer, code, options) {
  let peer = null;
  const open = () => new Promise((resolve, reject) => {
    if (peer && !peer.destroyed && peer.open) return resolve(peer);
    peer?.destroy();
    peer = new Peer(options);
    peer.on('open', () => resolve(peer));
    peer.on('error', err => reject(err));
  });
  return {
    connect: async () => {
      const p = await open();
      return new Promise((resolve, reject) => {
        const c = p.connect(peerIdFor(code), { reliable: true });   // binary: PeerJS splits large messages
        const fail = err => { cleanup(); reject(err || new Error('Could not reach the host.')); };
        const onErr = err => { if (err.type === 'peer-unavailable') fail(new Error('The host is not online right now.')); };
        const timer = setTimeout(() => fail(new Error('The host did not answer.')), 12000);
        const cleanup = () => { clearTimeout(timer); p.off?.('error', onErr); };
        p.on('error', onErr);
        c.on('open', () => { cleanup(); resolve(wrapConn(c)); });
        c.on('error', () => fail());
      });
    },
    destroy: () => peer?.destroy()
  };
}

export const browserTimers = {
  after: (fn, ms) => setTimeout(fn, ms),
  every: (fn, ms) => setInterval(fn, ms),
  clear: id => { clearTimeout(id); clearInterval(id); },
  now: () => Date.now()
};
