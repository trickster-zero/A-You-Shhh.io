// Slide-style casebooks (the Duke Fuqua layout, and others built the same way).
// Each case opens with a cover slide: the case name and a small table (Industry, Case Type, Firm Style,
// Quantitative / Qualitative Difficulty), often with behavioral questions. Every later slide has a header band:
// the case name in small type over the slide title ("Case Overview", "Sample Framework", "Exhibit #1 – …",
// "Exhibit #1 – Interviewer Guidance", "Brainstorm #1 – …", "Recommendation & Next Steps").
// Under the header, boxed column headings ("Prompt", "Interviewer Guidance") split the slide into columns.
// Primers, sample frameworks and other pages that don't belong to a case are skipped.
// Pure functions, no DOM. Pages come from buildPages() and carry their raw text items.
import { groupLines, fnv } from './pdf-import.js?v=20261211c';
import { parseClarifying, joinText } from './parser.js?v=20261211c';

const LOGO = /^(?:duke|fuqua|duke\s*fuqua|school of business|duke\s*fuqua\s*school of business)$/i;
const PAGE_NO = /^(?:page\s*)?\d{1,4}$/i;
const COVER_LABELS = [
  ['industry', /^industry\b\s*:?\s*(.*)$/i],
  ['type', /^case\s*type\b\s*:?\s*(.*)$/i],
  ['style', /^(?:firm|interview)\s*style\b\s*:?\s*(.*)$/i],
  ['quant', /^quant(?:itative)?\.?\s*difficulty\b\s*:?\s*(.*)$/i],
  ['qual', /^qual(?:itative)?\.?\s*difficulty\b\s*:?\s*(.*)$/i],
  ['difficulty', /^(?:overall\s+)?difficulty\b\s*:?\s*(.*)$/i]
];
const isLabel = t => COVER_LABELS.some(([, re]) => re.test(t));
const STEP = /^(exhibit|brainstorm(?:ing)?|question|math|calculation|chart|analysis|creative|curveball)\s*(?:#|no\.?)?\s*(\d{1,2})\b\s*(?:[:.\-–—|]\s*(.*))?$/i;
const GUIDANCE = /\b(?:interviewer|interview)\s+guidance\b|^guidance$|\bnotes?\s*$|\banswers?\b|\bsolution\b|\bcalculations?\b/i;
const BULLET = /^\s*([•●▪◦‣\-–*>»]|\d{1,2}[.)])\s+(.*)$/;
const letters = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const levelOf = t => /\b(?:hard|high|difficult|advanced|3)\b/i.test(t) ? 3 : /\b(?:medium|moderate|intermediate|2)\b/i.test(t) ? 2 : /\b(?:easy|low|basic|beginner|1)\b/i.test(t) ? 1 : null;

/** Lines of a page, top to bottom, with logo text and the page number left out. Side-by-side blocks stay separate. */
function pageItems(p) {
  return (p.items && p.items.length) ? p.items : (p.lines || []).map(l => ({ str: l.text, x: l.x || 0, y: l.y, w: (l.text.length * (l.size || 10) * 0.5), h: l.size || 10 }));
}
const clean = (p, lines) => lines.filter(l => !LOGO.test(l.text) && !(PAGE_NO.test(l.text) && l.y > p.height * 0.85));
function pageLines(p) { return clean(p, groupLines(pageItems(p))); }

/** Cover slide: returns { name, industry, type, style, quant, qual, difficulty, behavioral, author } or null. */
function readCover(p, lines) {
  const found = {};
  const used = new Set();
  for (const l of lines) {
    for (const [key, re] of COVER_LABELS) {
      const m = re.exec(l.text);
      if (!m || found[key] !== undefined) continue;
      used.add(l);
      let value = m[1].trim();
      if (!value) {
        // The value sits in the next cell: on the same baseline to the right, or just below.
        const right = lines.filter(o => o !== l && !used.has(o) && Math.abs(o.y - l.y) < l.size * 0.7 && o.x > l.x && !isLabel(o.text)).sort((a, b) => a.x - b.x)[0];
        const below = lines.filter(o => o !== l && !used.has(o) && o.y > l.y && o.y - l.y < l.size * 2.5 && Math.abs(o.x - l.x) < p.width * 0.05 && !isLabel(o.text)).sort((a, b) => a.y - b.y)[0];
        const v = right || below;
        if (v) { value = v.text; used.add(v); }
      }
      found[key] = value;
      break;
    }
  }
  if (found.industry === undefined || found.type === undefined) return null;
  const bi = lines.findIndex(l => /^behaviou?ral(?:\s+interview)?\s+questions?\b/i.test(l.text));
  const author = lines.find(l => /^(?:case\s+)?(?:author|written by|prepared by)s?\b/i.test(l.text));
  const nameLine = lines
    .filter(l => !used.has(l) && !isLabel(l.text) && l !== author && l !== lines[bi] && /[A-Za-z]/.test(l.text) && !/^(?:case\s*(?:#|no\.?)?\s*\d+)$/i.test(l.text))
    .sort((a, b) => b.size - a.size || a.y - b.y)[0];
  let behavioral = '';
  if (bi >= 0) {
    const h = lines[bi];
    const under = lines.filter(l => l.y > h.y + 1 && l.x >= h.x - p.width * 0.08 && !used.has(l) && l !== author && l !== nameLine && !isLabel(l.text));
    behavioral = blockText(under);
  }
  const quant = levelOf(found.quant || ''), qual = levelOf(found.qual || ''), overall = levelOf(found.difficulty || '');
  return {
    name: nameLine ? nameLine.text : '', industry: found.industry || '', type: found.type || '', style: found.style || '',
    quant, qual, difficulty: overall ?? (quant || qual ? Math.max(quant || 0, qual || 0) : null), behavioral
  };
}

/** Header band: the slide title (largest type near the top) and the case name in small type above it. */
function readHeader(p, lines) {
  const top = lines.filter(l => l.y < p.height * 0.28);
  if (!top.length) return null;
  const title = top.slice().sort((a, b) => b.size - a.size || a.y - b.y)[0];
  const body = lines.filter(l => l.y > title.y + title.size * 0.3);
  const bodySize = median(body.map(l => l.size)) || title.size * 0.6;
  if (title.size < bodySize * 1.4) return null;                               // no header band on this page
  // Bold and regular runs of one title ("Exhibit #2" + "– Positioning") can land in separate segments.
  const titleText = top.filter(l => Math.abs(l.y - title.y) < title.size * 0.5).sort((a, b) => a.x - b.x).map(l => l.text).join(' ').replace(/\s+/g, ' ').trim();
  const above = top.filter(l => l.y < title.y - title.size * 0.5 && l.size < title.size).sort((a, b) => a.y - b.y);
  const name = above.map(l => l.text).join(' ').trim();
  return { title: titleText, name, body };
}

/**
 * Splits a slide body into its boxes. Boxed headings share the first row of the body; each later line goes to
 * the box whose heading starts at or left of it. Returns [{ heading, lines }].
 */
function boxes(p, body) {
  if (!body.length) return [];
  const first = body.slice().sort((a, b) => a.y - b.y)[0];
  const row = body.filter(l => Math.abs(l.y - first.y) < first.size * 0.6).sort((a, b) => a.x - b.x);
  const headed = row.length > 1 || (row[0].size >= median(body.map(l => l.size)) && !BULLET.test(row[0].text) && row[0].text.length <= 40);
  const heads = headed ? row : [];
  const out = heads.length ? heads.map(h => ({ heading: h.text, x: h.x, items: [] })) : [{ heading: '', x: 0, items: [] }];
  // Columns are cut from the raw text items, not from joined lines: two columns on one baseline can sit
  // close enough to be read as one line.
  const top = first.y - first.size * 0.6, below = heads.length ? first.y + first.size * 0.6 : top;
  // Box headings are centred over their boxes, so a column ends halfway between two heading centres.
  const centre = h => h.x + (h.w || h.text.length * h.size * 0.5) / 2;
  const cuts = heads.slice(1).map((h, i) => (centre(heads[i]) + centre(h)) / 2);
  for (const it of pageItems(p)) {
    if (!it.str || !it.str.trim() || it.y <= below || it.y < top) continue;
    let i = 0;
    while (i < cuts.length && it.x >= cuts[i]) i++;
    out[i].items.push(it);
  }
  return out.map(b => ({ heading: b.heading, lines: clean(p, groupLines(b.items)) }));
}

/** Joins a box's lines into text: one entry per bullet or paragraph, cells on one baseline joined with " | ". */
function blockText(lines) {
  const rows = [];
  for (const l of lines.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(r.y - l.y) < Math.min(r.size, l.size) * 0.5) { r.cells.push(l); continue; }
    rows.push({ y: l.y, size: l.size, x: l.x, cells: [l] });
  }
  const entries = [];
  let prev = null;
  for (const r of rows) {
    const text = r.cells.sort((a, b) => a.x - b.x).map(c => c.text).join(' | ');
    const bm = BULLET.exec(text);
    const lone = /^[•●▪◦‣\-–*>»]$/.test(text.trim());
    if (lone) { prev = null; continue; }
    const gap = prev ? r.y - prev.y : Infinity;
    const cont = prev && !bm && r.cells.length === 1 && prev.cells.length === 1 && gap < r.size * 1.9 && r.x >= prev.x - 3;
    if (cont) entries[entries.length - 1] = joinText(entries[entries.length - 1], text);
    else entries.push(bm ? `${bm[1] === '>' || bm[1] === '»' ? '  ' : ''}• ${bm[2]}` : text);
    prev = r;
  }
  return entries.join('\n');
}

function median(a) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
const strip = t => t.replace(/^\s*•\s*/, '').trim();

/** True when the PDF looks like a slide-style casebook: a cover table and a "Case Overview" style slide. */
export function isSlideCasebook(pages) {
  let covers = 0, overviews = 0;
  for (const p of pages) {
    const lines = pageLines(p);
    if (readCover(p, lines)) covers++;
    const h = readHeader(p, lines);
    if (h && /^case overview\b|^(?:case\s+)?prompt$|^case introduction\b/i.test(h.title)) overviews++;
  }
  return covers > 0 && overviews > 0;
}

/** parseSlideCasebook(pages, { source }) -> { cases, warnings }, or null when no case was found. */
export function parseSlideCasebook(pages, { source = { id: 'local', name: 'casebook.pdf' } } = {}) {
  const cases = [];
  let cur = null;
  const close = () => { cur = null; };
  for (const p of pages) {
    const lines = pageLines(p);
    const cover = readCover(p, lines);
    if (cover) {
      cur = newCase(cover, p.page, source);
      cases.push(cur);
      continue;
    }
    const h = readHeader(p, lines);
    if (!h) { if (cur) cur._loose++; continue; }
    const sameCase = cur && h.name && (letters(h.name) === letters(cur.title) || letters(cur.title).includes(letters(h.name)) || letters(h.name).includes(letters(cur.title)));
    const opens = /^case overview\b|^case introduction\b/i.test(h.title);
    if (cur && h.name && !sameCase) close();
    if (!cur && opens && h.name) {                                    // a case with no cover slide
      cur = newCase({ name: h.name }, p.page, source);
      cases.push(cur);
    }
    if (!cur || (!h.name && !opens)) continue;                       // primers, glossary and other front matter
    readSlide(cur, p, h);
  }
  const done = cases.map(finish).filter(c => c.prompt || c.questions.length);
  if (!done.length) return null;
  const warnings = done.flatMap(c => c.warnings.map(message => ({ caseId: c.id, title: c.title, message })));
  return { cases: done, warnings };
}

function newCase(cover, page, source) {
  return {
    id: '', title: cover.name || '', caseNumber: '', industry: cover.industry || '', type: cover.type || '',
    difficulty: cover.difficulty ?? null, tags: cover.quant ? { math: cover.quant } : {},
    prompt: '', clarifyingFacts: [], behavioral: cover.behavioral || '', frameworkHint: '',
    questions: [], exhibits: [], conclusion: '', recap: '', recommendation: '',
    pages: [page], firstPage: page, lastPage: page,
    source: { id: source.id, name: source.name, firstPage: page },
    warnings: [], _clar: [], _steps: new Map(), _loose: 0
  };
}

function step(c, kind, n, title) {
  const key = `${kind}:${n}`;
  let q = c._steps.get(key);
  if (!q) {
    const label = `${kind[0].toUpperCase()}${kind.slice(1)} ${n}`;
    q = { n: 0, label, text: '', framework: [], answer: '', hints: [], transition: '', notes: '', _kind: kind, _num: n, _title: title || '' };
    c._steps.set(key, q);
    c.questions.push(q);
  }
  return q;
}

function readSlide(c, p, h) {
  c.pages.push(p.page);
  c.lastPage = p.page;
  const title = h.title;
  const bx = boxes(p, h.body);
  const text = b => blockText(b.lines);
  let m;

  if (/^case overview\b|^case introduction\b/i.test(title)) {
    for (const b of bx) {
      if (/^(?:case\s+)?prompt\b/i.test(b.heading) || (!b.heading && !c.prompt)) { c.prompt = joinText(c.prompt, text(b).split('\n').map(strip).join('\n'), true); continue; }
      // Guidance box: "Clarifying Information (If Prompted)" holds the facts; "Case Steps" only lists the slides.
      let mode = null;
      for (const e of text(b).split('\n')) {
        const t = strip(e);
        if (/^clarifying (?:information|questions?|facts)\b/i.test(t)) { mode = 'clar'; continue; }
        if (/^case (?:steps|flow|structure|outline)\b/i.test(t)) { mode = 'steps'; continue; }
        if (/^(?:interviewer )?(?:notes?|guidance)\b\s*:?\s*$/i.test(t)) { mode = null; continue; }
        if (mode === 'clar') c._clar.push(t);
        else if (mode === 'steps') { const s = STEP.exec(t); if (s) step(c, kindOf(s[1]), +s[2], (s[3] || '').trim()); }
      }
    }
    return;
  }
  if (/\bframework\b|\bstructure\b/i.test(title) && !STEP.test(title)) {
    c.frameworkHint = joinText(c.frameworkHint, bx.map(b => [b.heading && `${b.heading}:`, text(b)].filter(Boolean).join('\n')).join('\n\n'), true);
    return;
  }
  if ((m = STEP.exec(title))) {
    const kind = kindOf(m[1]), n = +m[2], rest = (m[3] || '').trim();
    const q = step(c, kind, n, GUIDANCE.test(rest) ? '' : rest);
    if (kind === 'exhibit' && !GUIDANCE.test(rest)) {
      // The exhibit itself: shown as a picture of the page, so its text is not read.
      if (!c.exhibits.some(e => e.n === n)) c.exhibits.push({ n, page: p.page, stage: null, description: '', _q: q });
      if (rest) q._title = rest;
      return;
    }
    // Notes and guidance: a "Prompt:" line is the question; everything else is the interviewer's answer.
    for (const b of bx) {
      const lines = text(b).split('\n');
      const keep = [];
      for (const e of lines) {
        const pm = /^(?:prompt|question)\s*:\s*(.*)$/i.exec(strip(e));
        if (pm && !q.text) q.text = pm[1].trim();
        else keep.push(e);
      }
      const body = keep.join('\n').trim();
      if (!body) continue;
      q.answer = joinText(q.answer, [b.heading && `${b.heading}:`, body].filter(Boolean).join('\n'), true);
    }
    return;
  }
  if (/^(?:final\s+)?recommendation|^conclusion|^wrap[- ]?up/i.test(title)) {
    for (const b of bx) {
      const keep = [];
      for (const e of text(b).split('\n')) {
        if (/^(?:prompt(?: for (?:the )?(?:final )?recommendation)?|question)\s*:/i.test(strip(e))) continue;  // the app asks for the recommendation itself
        keep.push(e);
      }
      const body = keep.join('\n').trim();
      if (!body) continue;
      const label = /^recommendation/i.test(b.heading) ? '' : b.heading;
      c.recommendation = joinText(c.recommendation, [label && `${label}:`, body].filter(Boolean).join('\n'), true);
    }
    return;
  }
  // Anything else inside a case (a recap, a teaching note) is kept as the recap.
  const all = bx.map(b => [b.heading && `${b.heading}:`, text(b)].filter(Boolean).join('\n')).join('\n');
  if (all.trim()) c.recap = joinText(c.recap, `${title}:\n${all}`, true);
}

const kindOf = w => { const k = w.toLowerCase(); return k.startsWith('brainstorm') ? 'brainstorm' : k; };

function finish(c) {
  const w = c.warnings;
  // Steps without any slide of their own (listed in "Case Steps" only) are dropped.
  c.questions = c.questions.filter(q => q.text || q.answer || c.exhibits.some(e => e._q === q));
  c.questions.forEach((q, i) => {
    q.n = i + 1;
    if (q._title) q.label = `${q.label}: ${q._title}`;
    if (!q.text && q._kind === 'exhibit') q.text = `Exhibit ${q._num}${q._title ? `: ${q._title}` : ''}`;
  });
  for (const e of c.exhibits) { e.stage = e._q && c.questions.includes(e._q) ? e._q.n : 0; delete e._q; }
  c.exhibits.sort((a, b) => a.n - b.n);
  for (const q of c.questions) { delete q._kind; delete q._num; delete q._title; }
  c.clarifyingFacts = parseClarifying(c._clar, w);
  c.pages = [...new Set(c.pages)].sort((a, b) => a - b);
  c.lastPage = c.pages[c.pages.length - 1];
  if (!c.title) w.push('No title found.');
  if (!c.industry || !c.type) w.push('No industry or case type found on the cover slide.');
  if (!c.prompt) w.push('No prompt found.');
  if (!c.clarifyingFacts.length) w.push('No "Clarifying Information" found.');
  if (!c.questions.length) w.push('No exhibits or brainstorms found.');
  for (const q of c.questions) if (!q.answer) w.push(`${q.label} has no guidance slide.`);
  if (!c.recommendation) w.push('No recommendation found.');
  c.id = `${slug(c.title || 'case')}-${fnv([c.title, c.industry, c.type, c.prompt.slice(0, 200)].join('|')).slice(0, 4)}`;
  delete c._clar; delete c._steps; delete c._loose;
  return c;
}
const slug = t => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'case';
