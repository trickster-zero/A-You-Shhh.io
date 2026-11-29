# The Frontier Archipelago — Phase A

An original hex-based island trading game for 3 to 5 players, played hot-seat on one device.
Phase A is the rules engine, a hot-seat UI and the tests. There is no networking yet; the engine is built so Phase B can sync it (see below).

## Run it

ES modules and `fetch` need http, so serve the repository (or this folder) and open `game-islands/index.html`:

```
python3 -m http.server 8000
# then open http://localhost:8000/game-islands/
```

- `index.html?seed=abc` fills in the seed on the start screen.
- `index.html?seed=abc&names=Ana,Ben,Cy` starts a game straight away.
- `index.html?test` runs all tests in the browser, including the layout test.
- `index.html?join=CODE` joins an online room; `index.html?host=CODE` reopens a room you host.
- `node game-islands/js/tests.js` runs tests 1–8 and 10–15 in Node (test 9 needs a browser).

A game in progress is saved in the browser as seed + names + action list, and the start screen offers to resume it.

## Play online with friends

1. On the start screen choose **Host an online game**, enter your name and press **Create room**.
2. Send the invite link (**Copy link** or **Share**). Friends open it, type a name and press **Join game**.
3. When 3 to 5 players are in, press **Start game**. Seats are shuffled from the seed.
4. Everyone plays on their own device and sees only their own cards.

Good to know:
- **The host's tab is the game.** Keep it open. If it closes or the device sleeps, the game pauses; reopening the same address (it ends in `?host=CODE`) resumes it, and guests reconnect on their own.
- **Guests can refresh or drop out.** Opening the invite link again in the same browser puts them back in their seat.
- **Connections are direct (WebRTC).** The free PeerJS service only introduces the devices. Some strict work or school networks block direct connections; switching that player to phone data usually helps.
- **Secrets.** Guests receive only their own hand; other hands and the deck order arrive as counts. The seed is kept from guests so dice can't be predicted. The host's browser holds the full game.
- PeerJS 1.5.4 is loaded from unpkg, only when you host or join.

## How to play

| | |
|---|---|
| Resources | Timber (forest), Clay (pits), Fleece (pasture), Grain (fields), Iron (hills). The Barrens produce nothing. |
| Setup | Snake order: each player places a settlement and a road, then again in reverse. The second settlement pays one of each resource around it. |
| Turn | Roll 2d6. Every hex with that number pays: 1 per settlement, 2 per city. The robber's hex pays nothing. |
| A 7 | Anyone holding 8 or more cards discards half (rounded down). The roller moves the robber and takes a random card from a player beside it. |
| Build | Road: Timber + Clay. Settlement: Timber + Clay + Fleece + Grain. City (upgrade): 2 Grain + 3 Iron. Card: Fleece + Grain + Iron. Settlements need two edges of space and must touch your road. |
| Trade | Offer any trade to one player, or trade with the bank at 4:1, 3:1 at an "any" harbor, 2:1 at a resource harbor. |
| Cards | Privateer ×14 (move the robber and steal; can be played before rolling), Charter ×2 (2 free roads), Windfall ×2 (any 2 resources), Embargo ×2 (name a resource; everyone hands theirs to you), Monument ×5 (1 hidden victory point). One card per turn, never on the turn it was bought. |
| Points | Settlement 1, city 2, Monument 1. Awards worth 2 each: Longest Road (5+ roads in a chain), Harbor Mastery (buildings on 3+ harbors), Largest Fleet (3+ Privateers played). An award passes only to a player who strictly beats the holder. |
| Winning | 10 victory points, checked only on your own turn. |

All numbers above live in `data/config.json` and `data/costs.json`.

## Files

```
index.html          hot-seat UI and test panel (?test)
css/islands.css     all styles; palette as CSS variables
js/rng.js           seeded RNG (mulberry32); the position is stored in the state
js/board.js         hex grid, board generation, harbors
js/rules.js         pure rule helpers: placement, production, trade rates, longest road, awards, points
js/actions.js       action constructors and readable error messages
js/state.js         createGame, legalActions, applyAction, replay
js/ui.js            the hot-seat interface (DOM only, no rules)
js/animate.js       animation queue (DOM-free) and effects: dice, card flights, pieces, robber, turn wipe, confetti
js/view.js          what one seat may see: filtered state, filtered events, legal moves per seat
js/net.js           online play: Host (runs the engine), Guest, in-memory and PeerJS transports
js/tests.js         tests 1–8 and 10–15 (Node and browser) and 9 (browser layout)
data/config.json    players, terrains, tokens, harbors, pieces, points, awards, cards, colors
data/costs.json     build costs
images/             textures, resource icons and piece silhouettes
```

## Engine API

```js
import { createGame, legalActions, applyAction, replay } from './js/state.js';
const config = { ...configJson, costs: costsJson };
let state = createGame(config, 'my-seed', ['Ana', 'Ben', 'Cy']);
legalActions(state);                 // what the player who must act can do now
state = applyAction(state, action);  // returns a new state, or throws an Error with a readable message
```

- **Pure.** No DOM, no clock, no randomness except the seeded RNG. The RNG position is part of the state, so dice and steals are reproducible.
- **Never mutates.** `applyAction` deep-copies the input; tests deep-freeze inputs to prove it.
- **JSON-safe.** State and actions are plain JSON. `state.history` holds every action; `replay(config, seed, names, history)` rebuilds the exact same state.
- **Who acts.** `actorOf(state)` is the player who must act now: the turn owner, a player who must discard, or the target of a trade offer.
- **Events.** `state.events` lists what the last action changed (`roll`, `production`, `card_gained`, `card_lost`, `steal`, `robber_moved`, `piece_built`, `trade`, `turn_ended`, `award_changed`, `victory` and a few more). It is replaced on every action, is plain JSON, and no rule reads it. The UI turns events into animations.
- **Templates.** Some legal actions are templates for the UI to fill in: `discard` (`count`), Windfall (`choose: 2`) and `proposeTrade`.

### Online design

The host's browser keeps the authoritative state. Guests send actions; the host checks the seat, runs `applyAction`, and sends each seat `viewFor(state, seat)` with that action's events. The board layout is sent once; later updates carry only the robber. The host saves seed, names, seats and the action list in its browser, so a reload replays the game exactly.

## Assets

All art is original to this project. Missing images are replaced by plain shapes and fills, with a `console.warn`, and the game keeps running. Piece images are white silhouettes tinted to the owner's color with an SVG mask; settlements and cities also carry the owner's letter, so color is never the only signal.

## Animation

`js/animate.js` holds a strict one-at-a-time queue. Each action's events become queue items; the board shows the new state at once while panel numbers catch up as each effect lands. Action buttons and board clicks are locked until the queue is empty. Effects use only transform and opacity (Web Animations API), and the confetti canvas removes itself. With `prefers-reduced-motion`, every item settles instantly and the final state is shown.

## Accessibility

Every hex, corner and edge is a focusable button with a spoken label. Places you can build are tab stops; arrow keys move between neighbours; Enter or Space acts; Esc cancels a build. Focus rings are amber. Animations switch off under `prefers-reduced-motion`.
