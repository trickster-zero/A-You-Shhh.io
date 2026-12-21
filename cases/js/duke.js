// Slide-style casebooks (the Duke Fuqua layout, and others built the same way).
// Each case opens with a cover slide: the case name and a small table (Industry, Case Type, Firm Style,
// Quantitative / Qualitative Difficulty), often with behavioral questions. Every later slide has a header band:
// the case name in small type over the slide title ("Case Overview", "Sample Framework", "Exhibit #1 – …",
// "Exhibit #1 – Interviewer Guidance", "Brainstorm #1 – …", "Recommendation & Next Steps").
// Under the header, boxed column headings ("Prompt", "Interviewer Guidance") split the slide into columns.
// Primers, sample frameworks and other pages that don't belong to a case are skipped.
// Pure functions, no DOM. Pages come from buildPages() and carry their raw text items.
import { groupLines, fnv } from './pdf-import.js?v=20261221a';
import { parseClarifying, joinText } from './parser.js?v=20261221a';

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
  for (const q of c.questions) {
    if (!q.text) q.text = q.label;
    if (q._info) q.info = q._info;                                   // what the interviewer tells the candidate
    delete q._kind; delete q._num; delete q._title; delete q._info; delete q._base;
  }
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

/* ======================= Ross-style casebooks ======================= */
// Each case opens with a cover slide: "Case N", the case name in large type, "Industry | Case type", who leads
// ("Interviewee Led"), and "Ratings: Quant - 2, Qual - 2, Overall - 2". Every later slide carries a small header
// "Case N – Name" and a large slide title: Prompt, Clarifying Information, Potential Framework, Exhibit N,
// Exhibit N Guidance, a calculation or brainstorming title, Conclusion. Inside, "Information Provided by
// Interviewer" is what the candidate is told, and "Solution From Interviewee" is the answer.

const ROSS_HEAD = /^case\s*#?\s*(\d{1,3})\s*[–—-]\s*(.+)$/i;
const ROSS_COVER = /^case\s*#?\s*(\d{1,3})$/i;
const ROSS_INFO = /^(?:information provided (?:by|to) (?:the )?interview(?:er|ee)|information for (?:the )?interviewee|data (?:provided|to provide))\b/i;
const ROSS_ANSWER = /^(?:solution(?: from (?:the )?interviewee)?|(?:sample |possible |potential )?(?:answers?|solution)s?|notes? (?:for|to) (?:the )?interviewer|interviewer notes?|guidance)\s*:?\s*$/i;
const PAGE_NUM = l => /^\d{1,4}$/.test(l.text);

function rossHeader(p, lines) {
  for (const l of lines) if (l.y < p.height * 0.16) { const m = ROSS_HEAD.exec(l.text); if (m) return { num: +m[1], name: m[2].trim(), line: l }; }
  return null;
}

function rossCover(p, lines) {
  const label = lines.find(l => l.y < p.height * 0.2 && ROSS_COVER.test(l.text));
  if (!label) return null;
  const all = lines.map(l => l.text).join('\n');
  if (!/ratings?\s*:|\bquant\w*\s*[-–:]\s*\d|\|/i.test(all)) return null;
  const rate = re => { const m = re.exec(all); return m ? Math.max(1, Math.min(3, +m[1])) : null; };
  const quant = rate(/\bquant\w*\.?\s*[-–:=]\s*(\d)/i), qual = rate(/\bqual\w*\.?\s*[-–:=]\s*(\d)/i), overall = rate(/\boverall\s*[-–:=]\s*(\d)/i);
  const style = (/\b(interviewe[er])\s*[- ]?led\b/i.exec(all) || [])[0] || '';
  const pipe = lines.find(l => l.text.includes('|'));
  const [industry = '', type = ''] = pipe ? pipe.text.replace(/\binterviewe[er]\s*[- ]?led\b/ig, '').split('|').map(s => s.trim()) : [];
  const big = Math.max(...lines.filter(l => l !== label && !PAGE_NUM(l)).map(l => l.size));
  const name = lines.filter(l => l !== label && l.size >= big * 0.8).sort((a, b) => a.y - b.y)
    .map(l => l.text.replace(/\s*interviewe[er]\s*[- ]?led\b/ig, '').trim()).filter(Boolean).join(' ');
  return { num: +ROSS_COVER.exec(label.text)[1], name, industry, type, style, quant, qual, difficulty: overall ?? (quant || qual ? Math.max(quant || 0, qual || 0) : null) };
}

/** True when several slides carry a "Case N – Name" header. */
export function isRossCasebook(pages) {
  let n = 0;
  for (const p of pages) if (rossHeader(p, pageLines(p))) n++;
  return n >= 3;
}

export function parseRossCasebook(pages, { source = { id: 'local', name: 'casebook.pdf' } } = {}) {
  const cases = [];
  let cur = null;
  for (const p of pages) {
    const lines = pageLines(p);
    const h = rossHeader(p, lines);
    if (!h) {
      const cover = rossCover(p, lines);
      if (cover) {
        cur = newCase(cover, p.page, source);
        cur.caseNumber = String(cover.num);
        cur._style = cover.style;
        cases.push(cur);
      }
      continue;                                                      // front matter, primers, index
    }
    if (cur && cur._hname && letters(cur._hname) !== letters(h.name)) cur = null;
    if (!cur) { cur = newCase({ name: h.name }, p.page, source); cases.push(cur); }
    if (!cur._hname) { cur._hname = h.name; cur.title = h.name; cur.caseNumber = String(h.num); }
    readRossSlide(cur, p, lines.filter(l => l !== h.line && !(PAGE_NUM(l) && l.y > p.height * 0.85)));
  }
  const done = cases.map(c => { const s = c._style; delete c._style; delete c._hname; delete c._last; delete c._ask; const f = finish(c); if (s) f.style = s; return f; })
    .filter(c => c.prompt || c.questions.length);
  if (!done.length) return null;
  const warnings = done.flatMap(c => c.warnings.map(message => ({ caseId: c.id, title: c.title, message })));
  return { cases: done, warnings };
}

/** Clarifying facts written as plain statements: the first few words name the topic, the statement is the answer. */
function addClar(c, entries) {
  for (const e of entries) {
    const t = strip(e);
    if (!t || /^information$/i.test(t)) continue;
    if (/\?/.test(t)) { c._clar.push(t); continue; }
    const topic = t.split(/[,.;(]/)[0].split(/\s+/).slice(0, 6).join(' ').replace(/[:?]/g, '').trim();
    c._clar.push(`${topic.length > 38 ? topic.slice(0, 38).replace(/\s+\S*$/, '') : topic}: ${t}`);
  }
}

function readRossSlide(c, p, lines) {
  c.pages.push(p.page);
  c.lastPage = p.page;
  if (!lines.length) return;
  // Title: the largest type near the top; a title set over two lines ("Clarifying" / "Information") is joined.
  const top = lines.filter(l => l.y < p.height * 0.3);
  const first = (top.length ? top : lines).slice().sort((a, b) => b.size - a.size || a.y - b.y)[0];
  const bodySize = median(lines.filter(l => l !== first).map(l => l.size)) || first.size;
  const titleLines = first.size >= bodySize * 1.4
    ? lines.filter(l => Math.abs(l.size - first.size) < first.size * 0.1 && Math.abs(l.y - first.y) < first.size * 2.6).sort((a, b) => a.y - b.y)
    : [];
  const title = titleLines.map(l => l.text).join(' ').replace(/\s+/g, ' ').trim();
  const body = lines.filter(l => !titleLines.includes(l));
  const text = blockText(body);
  const entries = text.split('\n').filter(e => e.trim());
  let m;
  // A line in quotes on a notes or framework slide is what the interviewer says next, often the question for the
  // exhibit on the following slide ("…let them…, then provide the following info: “Based on the following exhibit…”").
  if (!/^(?:case\s+)?prompt\b|^exhibit\b/i.test(title)) { const qm = /[“"]([^”"]{30,600})[”"]/.exec(text.replace(/\n/g, ' ')); if (qm) c._ask = qm[1].trim(); }

  if (/^(?:case\s+)?prompt\b|^(?:case\s+)?(?:background|introduction|overview)$/i.test(title)) {
    // Some prompt slides also carry "Clarifying Information" lower down, under its own large heading.
    const big = l => l.size >= bodySize * 1.4;
    const ch = body.find(l => big(l) && /^clarifying\b/i.test(strip(l.text)));
    const before = ch ? body.filter(l => l.y < ch.y - 1 && !big(l)) : body;
    c.prompt = joinText(c.prompt, blockText(before).split('\n').filter(e => e.trim()).map(strip).join('\n'), true);
    if (ch) addClar(c, blockText(body.filter(l => l.y >= ch.y - 1 && !big(l))).split('\n').filter(e => e.trim()));
    return;
  }
  if (/^clarifying\b|^additional information\b/i.test(title)) { addClar(c, entries); return; }
  if (/^interviewer (?:information|notes?|guide)|^(?:case )?notes? (?:for|to) (?:the )?interviewer|^general information$/i.test(title)) {
    c.recap = joinText(c.recap, `${title}:\n${text}`, true);
    return;
  }
  if (/\bframework\b|\bstructure\b|\bapproach\b/i.test(title) && !/^exhibit\b/i.test(title)) {
    const bx = boxes(p, body);
    c.frameworkHint = joinText(c.frameworkHint, bx.map(b => [b.heading && `${b.heading}:`, blockText(b.lines)].filter(Boolean).join('\n')).join('\n\n'), true);
    return;
  }
  if (/^(?:conclusion|(?:final )?recommendation|summary|wrap[- ]?up)\b|sample summary|conclusion for the case/i.test(title)) {
    const bx = boxes(p, body);
    const out = bx.map(b => [b.heading && !/^recommendation/i.test(b.heading) && `${b.heading}:`, blockText(b.lines)].filter(Boolean).join('\n')).join('\n').trim();
    if (out) c.recommendation = joinText(c.recommendation, out, true);
    return;
  }
  // Questions: "Exhibit N", "Exhibit N Guidance", calculations, market sizing, brainstorming and the rest.
  // Lines before "Information Provided by Interviewer" / "Solution From Interviewee" are the question itself.
  // The sub-headings are found line by line first, so the text after one is never merged into it.
  const seg = { ask: [], info: [], answer: [] };
  let mode = 'ask';
  for (const l of body.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
    const t = strip(l.text.replace(/^[•●▪◦‣]\s*/, ''));
    if (ROSS_INFO.test(t)) { mode = 'info'; continue; }
    if (ROSS_ANSWER.test(t)) { mode = 'answer'; continue; }
    seg[mode].push(l);
  }
  const ask = [], info = blockText(seg.info).split('\n').filter(e => e.trim()), answer = blockText(seg.answer).split('\n').filter(e => e.trim());
  for (const e of blockText(seg.ask).split('\n').filter(e => e.trim())) {
    const pm = /^(?:prompt|question)\s*:\s*(.*)$/i.exec(strip(e));
    ask.push(pm ? pm[1] : e);
  }
  // Guidance slides: "Exhibit 1 Guidance", "Interviewer Guidance - Exhibit 1", "Guidance for Brainstorming", "Cost Breakdown – Solution".
  const GUIDE = /\bguidance\b|\banswers?\b|\bsolutions?\b|\bsolving\b|[–—-]\s*calculations?$/i;
  const addGuide = q => {
    if (info.length) q._info = joinText(q._info || '', info.map(strip).join('\n'), true);
    const ans = [...ask, ...answer].join('\n').trim();
    if (ans) q.answer = joinText(q.answer, ans, true);
  };
  if (GUIDE.test(title) && !/^exhibit\s*#?\s*\d+\s*$/i.test(title)) {
    const ex = /\bexhibit\s*#?\s*(\d{1,2})\b/i.exec(title);
    if (ex) { const q = step(c, 'exhibit', +ex[1], ''); c._last = q; addGuide(q); return; }
    if (c._last && !(/brainstorm/i.test(title) && c._last._kind !== 'brainstorm')) { addGuide(c._last); return; }
  }
  if ((m = /^exhibit\s*#?\s*(\d{1,2})\b\s*[:.\-–—]?\s*(.*)$/i.exec(title))) {
    const n = +m[1], rest = m[2].trim();
    const guide = /\bguidance\b|\bnotes?\b|\banswers?\b|\bsolution\b/i.test(rest);
    const q = step(c, 'exhibit', n, guide ? '' : rest);
    c._last = q;
    if (!guide && !q.text && c._ask) { q.text = c._ask; c._ask = ''; }
    if (!guide) {
      if (!c.exhibits.some(e => e.n === n)) c.exhibits.push({ n, page: p.page, stage: null, description: '', _q: q });
      return;                                                        // the exhibit is shown as a picture of its page
    }
    if (info.length) q._info = joinText(q._info || '', info.map(strip).join('\n'), true);
    const ans = [...ask, ...answer].join('\n').trim();
    if (ans) q.answer = joinText(q.answer, ans, true);
    return;
  }
  const base = title.replace(/\s*\((?:cont(?:inued|\.)?|\d)\)\s*$/i, '').trim() || 'Question';
  let q = c._last && c._last._base === base && /\(cont/i.test(title) ? c._last : null;
  if (!q) {
    q = { n: 0, label: base, text: '', framework: [], answer: '', hints: [], transition: '', notes: '', _kind: /brainstorm/i.test(base) ? 'brainstorm' : 'question', _num: 0, _title: '', _base: base };
    c.questions.push(q);
  }
  c._last = q;
  if (!q.text && c._ask && !ask.length) { q.text = c._ask; c._ask = ''; }
  const asked = ask.map(strip).join(' ').trim();
  if (asked && !q.text) q.text = asked;
  if (info.length) q._info = joinText(q._info || '', info.map(strip).join('\n'), true);
  if (answer.length || (!info.length && asked && q.text !== asked)) q.answer = joinText(q.answer, (answer.length ? answer : ask).join('\n').trim(), true);
}

/* ======================= Darden-style casebooks ======================= */
// A cover slide per case ("Firm | Round 1 | Industry"), then slides that each carry "01 | CASE: NAME" and
// labelled blocks: Clarifying Information (question? answer), Prompt, How to Move Forward, Framework Guidance,
// Question N, Answer / Guidance, EXHIBIT N, Exhibit Guidance, BRAINSTORM, CONCLUSION, Recommendation.
// The index table near the front gives each case's difficulty (Quant / Qual / Overall) and first page.

const DARDEN_HEAD = /^(\d\s?\d)\s*\|\s*(?:CASES?\s*:?\s*)?([A-Z][A-Z .&'’\-]*)$/;
const DARDEN_COVER = /^([^|]{2,40})\|\s*((?:[a-z]+\s+)?round(?:\s*\d)?|\d)\s*\|\s*(.{2,40})$/i;
const DARDEN_NOISE = /^(?:uva\s+)?darden school of business\b.*casebook$|^(?:uva )?darden case book\b/i;
const DH = [
  ['skip', /^interviewer feedback form\b/i],
  ['behavioral', /^(?:.*\s)?behaviou?ral\s*$|^(?:.*\s)?behaviou?ral\s+interview\b/i],
  ['clar', /^clarifying (?:information|questions?)\s*:?\s*(.*)$/i],
  ['prompt', /^(?:case\s+)?prompt\s*(?:#\s*\d+)?\s*:?\s*(.*)$/i],
  ['moveon', /^how to move forward\s*:?\s*(.*)$/i],
  ['fw', /^framework guidance\s*:?\s*(.*)$/i],
  ['bsguide', /^brainstorming guidance\s*:?\s*(.*)$/i],
  ['bsprompt', /^brainstorming prompt\s*:?\s*(.*)$/i],
  ['exguide', /^(?:exhibit\s*(\d{1,2})?\s*(?:&\s*question\s*)?guidance|exhibit & question guidance)\s*:?\s*(.*)$/i],
  ['qguide', /^(?:question\s*\d{1,2}[a-z]?\s+guidance|conclusion guidance)\s*:?\s*(.*)$/i],
  ['answer', /^(?:answer|guidance|solution)\s*:?\s*(.*)$/i],
  ['bonus', /^bonus question\s*:?\s*(.*)$/i],
  ['question', /^question\s*(\d{1,2}[a-z]?)\s*:?\s*(.*)$/i],
  ['exhibit', /^exhibit\s*(\d{1,2})\b\s*[:\-–—]?\s*(.*)$/i],
  ['brainstorm', /^brainstorm(?:ing)?\s*:?\s*$/i],
  ['conclusion', /^conclusion\s*:?\s*$/i],
  ['rec', /^recommendation\s*:?\s*(.*)$/i]
];
const QUOTE = /[“"]([^”"]{30,600})[”"]/;

export function isDardenCasebook(pages) {
  let n = 0;
  for (const p of pages) if (pageLines(p).some(l => DARDEN_HEAD.test(l.text.trim()))) n++;
  return n >= 3;
}

function dardenIndex(pages) {
  // "National Express Trucking (N)* Bain & Co. Transportation 1 1 2 1 48" -> page 48: quant 1, qual 2, overall 1
  const byPage = {};
  for (const p of pages.slice(0, 12)) for (const l of pageLines(p)) {
    const m = /^(.+?)\s+(\d)\s+(\d)\s+(\d)\s+(\d)\s+(\d{1,3})$/.exec(l.text.trim());
    if (m) byPage[+m[6]] = { round: +m[2], quant: +m[3], qual: +m[4], overall: +m[5], name: m[1].replace(/\s*\([NR]\)\*?/g, '').trim() };
  }
  return byPage;
}

export function parseDardenCasebook(pages, { source = { id: 'local', name: 'casebook.pdf' } } = {}) {
  const index = dardenIndex(pages);
  const cases = [];
  let cur = null;
  for (const p of pages) {
    // The raw page, not the cleaned one: the cleaner drops lines that repeat on many pages, like "Question 3:".
    const lines = pageLines(p).map(l => l.text.trim()).filter(Boolean);
    const head = lines.map(t => DARDEN_HEAD.exec(t)).find(Boolean);
    const coverLine = lines.length <= 5 ? lines.find(t => DARDEN_COVER.test(t)) : null;
    if (coverLine && !head) {
      const m = DARDEN_COVER.exec(coverLine);
      const name = lines.find(t => t !== coverLine && !PAGE_NO.test(t)) || '';
      const ix = index[p.page] || {};
      cur = newCase({ name: name.trim(), industry: m[3].trim(), type: '', difficulty: ix.overall ?? null, quant: ix.quant }, p.page, source);
      cur._firm = m[1].trim(); cur._round = m[2]; cur._mode = null; cur._q = null; cur._pendingEx = []; cur._ask = '';
      cases.push(cur);
      continue;
    }
    if (!cur || !head) { if (cur && lines.some(t => /^interviewer feedback form/i.test(t))) cur._mode = 'skip'; continue; }
    if (!cur.caseNumber) cur.caseNumber = String(+head[1].replace(/\s/g, ''));
    const raw = pageLines(p);
    const panel = raw.find(l => /^behaviou?ral\b/i.test(l.text.trim()) && l.x > p.width * 0.55);
    const kept = panel ? raw.filter(l => l.x < panel.x - 10).map(l => l.text.trim()).filter(Boolean) : lines;
    readDardenPage(cur, p, kept.filter(t => !DARDEN_HEAD.test(t) && !DARDEN_NOISE.test(t) && !DARDEN_COVER.test(t) && !PAGE_NO.test(t)));
  }
  const done = cases.map(c => {
    // An exhibit never followed by a question becomes a step of its own.
    for (const e of c._pendingEx) { const q = step(c, 'exhibit', e.n, e.title); e._q = q; if (!q.text && c._ask) { q.text = c._ask; c._ask = ''; } }
    if (!c.prompt) {
      // No "Prompt" heading: the text under the title is the prompt. In some files that text reads after the
      // clarifying facts, so a fact that runs into a sentence about the client is split there.
      let loose = typeof c._loose === 'string' ? c._loose.replace(/\(see the next page[^)]*\)/i, '').trim() : '';
      if (!loose && c.title) {
        const name = c.title.split(/\s+/)[0];
        for (let i = 0; i < c._clar.length; i++) {
          // The last place where a sentence about the client starts and runs on for a paragraph.
          const re = new RegExp(`\\s${name}\\b[^.?]{0,60}?\\b(?:is|was|has|makes|manufactures|sells|operates|owns|runs)\\b`, 'gi');
          let at = -1, m;
          while ((m = re.exec(c._clar[i]))) if (c._clar[i].length - m.index > 150) at = m.index;
          if (at > 0) { loose = c._clar[i].slice(at).replace(/\(see the next page[^)]*\)/i, '').trim(); c._clar[i] = c._clar[i].slice(0, at).trim(); break; }
        }
      }
      if (loose) { c.prompt = loose; c.warnings.push('No "Prompt" heading: the text under the title was used as the prompt.'); }
    }
    delete c._loose;
    c.type = c.type || guessType(c);
    for (const k of ['_firm', '_round', '_mode', '_q', '_pendingEx', '_ask']) delete c[k];
    return finish(c);
  });
  if (!done.length) return null;
  const warnings = done.flatMap(c => c.warnings.map(message => ({ caseId: c.id, title: c.title, message })));
  return { cases: done, warnings };
}

function guessType(c) {
  const t = `${c.prompt} ${c.frameworkHint}`.toLowerCase();
  return /acqui|buy (?:a|the|out)|merger|private equity|invest in/.test(t) ? 'M&A / Investment'
    : /enter|entry|new market|launch/.test(t) ? 'Market entry'
    : /profit|cost|margin|revenue/.test(t) ? 'Profitability'
    : /grow|growth/.test(t) ? 'Growth strategy' : '';
}

function readDardenPage(c, p, lines) {
  c.pages.push(p.page);
  c.lastPage = p.page;
  if (c._mode === 'skip') return;
  const add = (field, text) => { if (text) c[field] = joinText(c[field], text, true); };
  const toQ = (key, text) => { if (!text) return; const q = c._q; if (!q) { add('recap', text); return; } q[key] = joinText(q[key], text, true); };
  const quote = text => { const m = QUOTE.exec(text || ''); if (m) c._ask = m[1].trim(); };
  const newQ = (label, text, kind = 'question') => {
    const q = { n: 0, label, text: text || '', framework: [], answer: '', hints: [], transition: '', notes: '', _kind: kind, _num: 0, _title: '' };
    c.questions.push(q);
    c._q = q;
    // Exhibits shown just before this question belong to it.
    for (const e of c._pendingEx) e._q = q;
    c._pendingEx = [];
    if (!q.text && c._ask) { q.text = c._ask; c._ask = ''; }
    return q;
  };
  for (const raw of lines) {
    const t = raw.replace(/^[•●▪]\s*/, '');
    let hit = null;
    for (const [mode, re] of DH) { const m = re.exec(raw.trim()); if (m) { hit = { mode, m }; break; } }
    if (hit) {
      const { mode, m } = hit;
      if (mode === 'skip') { c._mode = 'skip'; return; }
      c._mode = mode;
      if (mode === 'question') {
        // "Question 2B" continues question 2 as a new step; a question line with its text on the same line keeps it.
        newQ(`Question ${m[1].toUpperCase()}`, m[2]);
        c._mode = 'qtext';
      } else if (mode === 'exhibit') {
        const n = +m[1];
        if (!c.exhibits.some(e => e.n === n)) {
          const e = { n, page: p.page, stage: null, description: m[2] ? m[2].replace(/^[:\-–—]\s*/, '') : '', _q: null, title: m[2] };
          c.exhibits.push(e);
          // An exhibit right after a question that has no answer yet goes with that question; otherwise with the next one.
          if (c._q && !c._q.answer && c._q._kind !== 'exhibit') e._q = c._q; else c._pendingEx.push(e);
        }
        c._mode = 'exhibit';
      } else if (mode === 'exguide') {
        // Guidance for an exhibit that no question claimed: the exhibit becomes its own step.
        const n = m[1] ? +m[1] : c._pendingEx.at(-1)?.n ?? c.exhibits.at(-1)?.n;
        const pend = c._pendingEx.find(e => e.n === n);
        if (pend) { const q = step(c, 'exhibit', n, pend.title || ''); pend._q = q; c._pendingEx = c._pendingEx.filter(e => e !== pend); c._q = q; if (!q.text && c._ask) { q.text = c._ask; c._ask = ''; } }
        c._mode = 'answer';
        toQ('answer', m[2]);
      } else if (mode === 'brainstorm') { newQ('Brainstorm', '', 'brainstorm'); c._mode = 'bstext'; }
      else if (mode === 'bsprompt') { if (!c._q || c._q._kind !== 'brainstorm') newQ('Brainstorm', '', 'brainstorm'); c._mode = 'bstext'; if (m[1]) c._q.text = joinText(c._q.text, m[1]); }
      else if (mode === 'bsguide' || mode === 'qguide' || mode === 'answer') { c._mode = 'answer'; toQ('answer', m[m.length - 1]); }
      else if (mode === 'bonus') { c._mode = 'answer'; toQ('answer', `Bonus question: ${m[1] || ''}`.trim()); }
      else if (mode === 'clar') { /* a note may follow on the same line */ if (m[1] && !/^note\b/i.test(m[1])) c._clar.push(m[1]); }
      else if (mode === 'prompt') add('prompt', m[1]);
      else if (mode === 'fw' || mode === 'moveon') { const tx = m[1]; if (!c.questions.length) add('frameworkHint', tx); else toQ('transition', tx); quote(tx); }
      else if (mode === 'rec') add('recommendation', m[1]);
      continue;
    }
    switch (c._mode) {
      case 'behavioral': break;                                    // behavioral questions are left out
      case null: case undefined:
        // Text under the title with no heading of its own: kept, and used as the prompt if the case has no "Prompt".
        if (!c.questions.length && !/^\(?see the next page/i.test(t) && !/^[A-Z0-9\s&.,'’\-]{2,50}$/.test(t) && letters(t) !== letters(c.title)) c._loose = joinText(c._loose || '', t);
        break;
      case 'clar':
        if (/^note\s*:/i.test(t)) break;
        if (/^(?:your|our) client\b/i.test(t)) { c._mode = 'prompt'; add('prompt', t); break; }   // a prompt with no heading
        if (/\?/.test(t)) { c._clar.push(`Q: ${t}`); break; }
        {
          const dm = /^([A-Z][^–—:?]{1,38}?)\s*[–—:]\s*(.+)$/.exec(t);                // "Product – The device…"
          const last = c._clar[c._clar.length - 1];
          // A wrapped line continues the item above; a new sentence starting with a capital starts a new fact.
          if (dm) c._clar.push(`Q: ${dm[1].trim()}? ${dm[2]}`);
          else if (last && !/^[•●▪\-–]\s/.test(raw) && (!/[.!)]$/.test(last) || /^[a-z(]/.test(t))) c._clar[c._clar.length - 1] = joinText(last, t);
          else { const topic = t.split(/[,.;(]/)[0].split(/\s+/).slice(0, 6).join(' '); c._clar.push(`Q: ${topic}? ${t}`); }
        }
        break;
      case 'prompt': add('prompt', t); break;
      case 'fw': case 'moveon':
        if (!c.questions.length) add('frameworkHint', raw); else toQ('transition', raw);
        quote(`${c.questions.length ? c._q?.transition : c.frameworkHint}`);
        break;
      case 'qtext': {
        // The question's own words come first; a "Candidate should ask…" line is guidance.
        if (/^(?:candidate|interviewee|the candidate|if the candidate|interviewer)\b/i.test(t)) { c._mode = 'answer'; toQ('answer', t); break; }
        c._q.text = joinText(c._q.text, t);
        break;
      }
      case 'bstext': {
        const q = c._q;
        // The brainstorm prompt is the opening sentence or two; what follows is the sample answer.
        if (!q.text || (!/[.?]$/.test(q.text.trim()) && q.text.length < 400)) q.text = joinText(q.text, t);
        else q.answer = joinText(q.answer, raw, true);
        break;
      }
      case 'answer': toQ('answer', raw); break;
      case 'exhibit': break;                                       // the exhibit is shown as a picture of its page
      case 'conclusion': case 'rec': add('recommendation', raw); break;
      default: break;
    }
  }
}
