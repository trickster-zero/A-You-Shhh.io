// Procedural textures as SVG strings. Pure: no DOM, no image files.
// Marks are drawn in translucent black and white over the terrain colour, so they read as a darker and a
// lighter shade of whatever fill sits underneath (night or day theme alike).
// Placement is seeded per terrain, so every board looks the same on every device.
import { createRng } from './rng.js';

export const TERRAINS = ['timber', 'clay', 'fleece', 'grain', 'iron', 'barrens'];
const DARK = a => `rgba(10,14,19,${a})`;
const LIGHT = a => `rgba(255,248,232,${a})`;
const n = x => Math.round(x * 100) / 100;

function pattern(id, w, h, body) {
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${w}" height="${h}">${body}</pattern>`;
}

/** Marks for one tile; repeated over the hex. */
const BUILDERS = {
  // Small tree dots: a dark crown with a light highlight
  timber: rng => {
    const out = [];
    for (let i = 0; i < 6; i++) {
      const x = n(3 + rng.next() * 30), y = n(3 + rng.next() * 30), r = n(1.8 + rng.next() * 1.4);
      out.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${DARK(0.26)}"/>`, `<circle cx="${n(x - r * 0.35)}" cy="${n(y - r * 0.35)}" r="${n(r * 0.45)}" fill="${LIGHT(0.18)}"/>`);
    }
    return { w: 36, h: 36, body: out.join('') };
  },
  // Short crack strokes
  clay: rng => {
    const out = [];
    for (let i = 0; i < 5; i++) {
      let x = 4 + rng.next() * 32, y = 4 + rng.next() * 32;
      const pts = [[x, y]];
      for (let k = 0; k < 2; k++) { x += (rng.next() - 0.5) * 9; y += 2 + rng.next() * 5; pts.push([x, y]); }
      out.push(`<polyline points="${pts.map(p => `${n(p[0])},${n(p[1])}`).join(' ')}" fill="none" stroke="${DARK(0.28)}" stroke-width="0.9" stroke-linecap="round"/>`);
    }
    return { w: 40, h: 40, body: out.join('') };
  },
  // Soft curved strokes, like tufts of wool
  fleece: rng => {
    const out = [];
    for (let i = 0; i < 5; i++) {
      const x = n(2 + rng.next() * 26), y = n(4 + rng.next() * 26), s = n(3 + rng.next() * 3);
      out.push(`<path d="M${x} ${y} q${s} ${-s} ${n(s * 2)} 0" fill="none" stroke="${LIGHT(0.34)}" stroke-width="1.3" stroke-linecap="round"/>`);
    }
    return { w: 32, h: 32, body: out.join('') };
  },
  // Fine diagonal lines
  grain: () => ({ w: 7, h: 7, body: `<path d="M0 7 L7 0 M-1 1 L1 -1 M6 8 L8 6" stroke="${DARK(0.16)}" stroke-width="0.8"/>` }),
  // Fine grid
  iron: () => ({ w: 10, h: 10, body: `<path d="M0 0.5 H10 M0.5 0 V10" stroke="${LIGHT(0.14)}" stroke-width="0.7"/><path d="M0 1.4 H10 M1.4 0 V10" stroke="${DARK(0.12)}" stroke-width="0.5"/>` }),
  // Dune arcs
  barrens: rng => {
    const out = [];
    for (let i = 0; i < 2; i++) {
      const y = n(9 + i * 13 + rng.next() * 3);
      out.push(`<path d="M0 ${y} q12 -7 24 0 t24 0" fill="none" stroke="${DARK(0.16)}" stroke-width="1.1"/>`, `<path d="M0 ${n(y - 1.6)} q12 -7 24 0 t24 0" fill="none" stroke="${LIGHT(0.22)}" stroke-width="0.7"/>`);
    }
    return { w: 48, h: 28, body: out.join('') };
  }
};

/** The SVG <pattern> for one terrain. id defaults to "pat-<terrain>". */
export function terrainPattern(terrain, { id = `pat-${terrain}` } = {}) {
  const build = BUILDERS[terrain];
  if (!build) throw new Error(`No pattern for terrain "${terrain}".`);
  const { w, h, body } = build(createRng(`texture:${terrain}`));
  return pattern(id, w, h, body);
}

/** Static paper grain made of seeded specks: no filter, so it suits Medium. */
export function grainPattern({ id = 'grain-dots', size = 64, count = 140 } = {}) {
  const rng = createRng('texture:grain-dots');
  const out = [];
  for (let i = 0; i < count; i++) {
    const dark = rng.next() < 0.6;
    out.push(`<rect x="${n(rng.next() * size)}" y="${n(rng.next() * size)}" width="${n(0.6 + rng.next() * 0.9)}" height="${n(0.6 + rng.next() * 0.9)}" fill="${dark ? DARK(n(0.05 + rng.next() * 0.1)) : LIGHT(n(0.05 + rng.next() * 0.12))}"/>`);
  }
  return pattern(id, size, size, out.join(''));
}

/** Parchment for number tokens: a flat tone plus specks (specks only when `grain`). */
export function paperPattern({ id = 'paper', grain = true } = {}) {
  const rng = createRng('texture:paper');
  const specks = grain
    ? Array.from({ length: 60 }, () => `<circle cx="${n(rng.next() * 40)}" cy="${n(rng.next() * 40)}" r="${n(0.3 + rng.next() * 0.5)}" fill="rgba(110,80,40,${n(0.08 + rng.next() * 0.12)})"/>`).join('')
    : '';
  return pattern(id, 40, 40, `<rect width="40" height="40" fill="#e8dcc4"/>${specks}`);
}

/** feTurbulence paper grain for the board background (High). */
export function grainFilter({ id = 'grain', frequency = 0.85, strength = 0.38 } = {}) {
  return `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
    `<feTurbulence type="fractalNoise" baseFrequency="${frequency}" numOctaves="2" seed="7" stitchTiles="stitch"/>` +
    '<feColorMatrix type="saturate" values="0"/>' +
    `<feComponentTransfer><feFuncA type="table" tableValues="0 ${strength}"/></feComponentTransfer></filter>`;
}

/** A tile of sea noise as a data URI, used by a CSS layer that drifts with transform only. */
export function seaNoiseUri({ size = 220, frequency = 0.012 } = {}) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<filter id="s" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="${frequency} ${frequency * 2.4}" numOctaves="3" seed="3" stitchTiles="stitch"/>` +
    '<feColorMatrix values="0 0 0 0 0.56  0 0 0 0 0.83  0 0 0 0 1  0 0 0 1.1 -0.45"/></filter>' +
    `<rect width="${size}" height="${size}" filter="url(#s)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/* ------------- a tiny strict XML check (Node has no SVG parser) ------------- */
/** Returns null when `src` is well-formed XML with quoted attributes, otherwise a reason. */
export function xmlProblem(src) {
  const stack = [];
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<>]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  let m, last = 0;
  while ((m = re.exec(src))) {
    if (m.index !== last) return `unexpected text at ${last}`;
    last = re.lastIndex;
    if (m[6]) return `bad tag at ${m.index}`;
    if (m[5]) { if (!stack.length && m[5].trim()) return 'text outside the root'; continue; }
    const [, close, name, , self] = m;
    if (close) { if (stack.pop() !== name) return `mismatched </${name}>`; if (!stack.length && re.lastIndex !== src.length) return 'content after the root'; }
    else if (!self) stack.push(name);
    else if (!stack.length && re.lastIndex !== src.length) return 'content after the root';
  }
  if (last !== src.length) return 'trailing characters';
  return stack.length ? `unclosed <${stack.at(-1)}>` : null;
}
