// Per-player views for online play. Pure: no DOM, no clock, no randomness.
// A view is what one seat may know: their own hand and cards, public board and log, counts for everyone else.
import { legalActions, actorOf } from './state.js';
import * as R from './rules.js';

/** Legal actions for one seat. During discards every pending player may act at once. */
export function legalFor(state, seat) {
  if (state.phase === 'over') return [];
  if (state.phase === 'discard') {
    return seat in state.pending.discards ? [{ type: 'discard', player: seat, template: true, count: state.pending.discards[seat] }] : [];
  }
  return actorOf(state) === seat ? legalActions(state) : [];
}

/** Events as one seat should see them: a stolen card's resource is known only to the thief and the victim. */
export function eventsFor(events = [], seat) {
  return events.map(e => (e.type === 'steal' && seat !== e.player && seat !== e.victim ? { ...e, resource: null } : { ...e }));
}

/**
 * What `seat` may see. Other players' hands and development cards become counts; the deck becomes a count;
 * the random-number position, the seed and the action history are removed, so dice and steals can't be predicted.
 * When the game is over, hands and cards are revealed.
 */
export function viewFor(state, seat) {
  const v = JSON.parse(JSON.stringify(state));
  const over = state.phase === 'over';
  delete v.rng;
  delete v.history;
  v.seed = null;
  v.deckCount = state.deck.length;
  v.deck = [];
  v.players.forEach((pl, i) => {
    pl.handCount = R.handSize(pl.hand);
    pl.cardCount = pl.cards.length;
    if (i === seat || over) return;
    pl.hand = R.emptyHand(state.config.resources);
    pl.cards = [];
  });
  v.events = eventsFor(state.events, seat);
  v.viewer = seat;
  v.actor = actorOf(state);
  v.legal = legalFor(state, seat);
  return v;
}
