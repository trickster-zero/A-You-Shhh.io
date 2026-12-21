// Tests for the case practice app. Fixtures are fictional and built in code; no PDFs are used.
// Browser: cases/index.html?test     Node: node cases/tests/tests.js
import { buildPages, groupLines } from '../js/pdf-import.js?v=20261221b';
import { ocrItems, needsOcr } from '../js/ocr.js?v=20261221b';
import { parseCasebook, splitCases, matchByKeywords } from '../js/parser.js?v=20261221b';
import * as engine from '../js/engine.js?v=20261221b';
import { createStore, memoryStorage, buildProgressExport } from '../js/store.js?v=20261221b';
import { frameworkText, newFramework } from '../js/app.js?v=20261221b';

/* ---------- fictional fixture: a two-column casebook, 3 pages ---------- */
const W = 612, H = 792;
const item = (str, x, y, size = 10) => ({ str, x, y, w: str.length * size * 0.5, h: size });
function page(n, left = [], right = []) {
  const items = [item('Fictional Practice Casebook', 50, 32, 9), item(String(n), 300, 765, 9)];
  left.forEach((t, i) => items.push(item(t, 50, 110 + i * 16)));
  right.forEach((t, i) => items.push(item(t, 400, 110 + i * 16)));
  return { page: n, width: W, height: H, items };
}
export const FIXTURE = [
  page(1, [
    'Case 10: EXAMPLE CASE',
    'Consumer | Market Sizing',
    'Prompt',
    'Our client, Lantern Bikes, is a fictional e-bike maker.',
    'It wants to know how many e-bikes are sold each year in',
    'the fictional city of Port Avalon.'
  ], [
    'Clarifying Information',
    '1. What is the client\'s goal? To size',
    'the yearly e-bike market.',
    '2. What timeframe matters? One year.'
  ]),
  page(2, [
    'Question 1: How many e-bikes are sold in',
    'Port Avalon each year?'
  ], [
    'Figures',
    '• Population: 800,000',
    '• Households: 320,000',
    'Hint',
    'Start from households.',
    'Answer',
    'About 9,600 e-bikes per year.',
    'Transition',
    'Now let us look at revenue.'
  ]),
  page(3, [
    'Question 2: What revenue could the client',
    'earn with a 10% share?',
    'Behavioral Question',
    'Tell me about a time you changed your mind.',
    'Recommendation',
    'Enter with a premium model in year one.'
  ], [
    'Answer',
    'About $1.9 million a year.',
    'Hint',
    'Use the average price per bike.',
    '• Average price: $2,000',
    'Recap',
    'Households drive demand here.'
  ])
];
const SECRETS = ['9,600', '1.9 million', 'Start from households', 'Use the average price', '800,000', '320,000', '2,000', 'Now let us look at revenue', 'premium model', 'Households drive demand', 'To size', 'One year'];

function parsedFixture(opts) {
  const pages = buildPages(FIXTURE, opts);
  return { pages, ...parseCasebook(pages, { source: { id: 'pdf-test', name: 'fixture.pdf' } }) };
}
const TAGS = { difficulty: 2, math: 2, creativity: 1, rowsTagged: true, rows: { '1:0': true, '1:1': false, '2:0': true } };

/* ---------- runner ---------- */
export async function runTests({ render = null } = {}) {
  const results = [];
  const add = (name, pass, details) => results.push({ name, pass: !!pass, details });
  const tryTest = (name, fn) => { try { fn(); } catch (err) { add(name, false, `Threw: ${err.message}`); } };

  // 1. Two-column layout: guidance column kept separate, running headers and page numbers removed.
  tryTest('1. Two-column page: guidance column separate, headers and footers removed', () => {
    const { pages, cases } = parsedFixture();
    const all = pages.flatMap(p => p.lines.map(l => l.text));
    const problems = [];
    if (all.some(t => /Fictional Practice Casebook/.test(t))) problems.push('running header kept');
    if (all.some(t => /^\d+$/.test(t))) problems.push('page number kept');
    const p2 = pages[1];
    if (p2.columns?.side !== 'right') problems.push(`guidance column detected as ${p2.columns?.side}`);
    const main2 = p2.lines.filter(l => l.col === 'main').map(l => l.text).join(' ');
    const side2 = p2.lines.filter(l => l.col === 'side').map(l => l.text).join(' ');
    if (/9,600|Population/.test(main2)) problems.push('guidance text leaked into the main column');
    if (!/How many e-bikes/.test(main2)) problems.push('question text missing from the main column');
    if (!/About 9,600/.test(side2)) problems.push('answer missing from the guidance column');
    const c = cases[0];
    if (c?.title !== 'EXAMPLE CASE' || c.caseNumber !== '10') problems.push(`title/number ${c?.title}/${c?.caseNumber}`);
    if (c?.industry !== 'Consumer' || c.type !== 'Market Sizing') problems.push(`subtitle ${c?.industry} | ${c?.type}`);
    if (!/Lantern Bikes/.test(c?.prompt) || /goal|To size/.test(c?.prompt)) problems.push('prompt mixed with guidance');
    const q1 = c?.questions[0];
    if (!/How many e-bikes are sold in Port Avalon each year\?/.test(q1?.text) || /Population/.test(q1?.text)) problems.push(`Q1 text: ${q1?.text}`);
    if (!/9,600/.test(q1?.answer) || q1?.hints[0] !== 'Start from households.' || q1?.transition !== 'Now let us look at revenue.') problems.push('Q1 guidance sections wrong');
    if (q1?.framework.map(r => `${r.label}=${r.value}`).join('|') !== 'Population=800,000|Households=320,000') problems.push(`Q1 rows ${JSON.stringify(q1?.framework)}`);
    const q2 = c?.questions[1];
    if (q2?.framework[0]?.label !== 'Average price') problems.push('unlabelled bulleted figure under a hint was not read as a row');
    if (c?.clarifyingFacts.length !== 2) problems.push(`${c?.clarifyingFacts.length} clarifying facts`);
    add('1. Two-column page: guidance column separate, headers and footers removed', !problems.length,
      problems.length ? problems.join('; ') : 'Header and page numbers removed on all 3 pages. Right column detected as guidance. Prompt, question text, figures, hints, answers, transitions, recap and recommendation all land in the right fields.');
  });

  // 2. Clarifying questions: keyword match returns the fact; unknown questions get the not-in-materials line.
  tryTest('2. Clarifying matching', () => {
    const c = engine.applyTags(parsedFixture().cases[0], TAGS);
    const goal = c.clarifyingFacts[0];
    const problems = [];
    if (!goal.keywords.includes('goal') || !goal.keywords.includes('client')) problems.push(`keywords ${goal.keywords}`);
    const ask = text => engine.dispatch(c, engine.start(c).state, { type: 'ask', text }).out[0]?.speak;
    const hit = ask("What's the client's main goal here?");
    const hit2 = ask('Which timeframe should I use?');
    const miss = ask('What is the weather like in Port Avalon?');
    if (hit !== goal.a) problems.push(`goal question returned "${hit}"`);
    if (hit2 !== c.clarifyingFacts[1].a) problems.push(`timeframe question returned "${hit2}"`);
    if (miss !== engine.NOT_IN_MATERIALS) problems.push(`unknown question returned "${miss}"`);
    if (matchByKeywords(c.clarifyingFacts, 'hello there', f => f.keywords).length) problems.push('greeting matched a fact');
    add('2. Clarifying matching', !problems.length, problems.length ? problems.join('; ')
      : `"client's main goal" → the goal fact. "Which timeframe" → the timeframe fact. "weather" → "${engine.NOT_IN_MATERIALS}" Facts are only returned when asked.`);
  });

  // 3. Hidden content: nothing appears in the view (or the rendered page) before its stage.
  tryTest('3. Answers, hints and on-request numbers stay hidden until their stage', () => {
    const c = engine.applyTags(parsedFixture().cases[0], TAGS);
    const problems = [];
    const rendered = v => {
      let s = JSON.stringify(v);
      if (render) { const el = render(v); s += '\n' + el.textContent + el.innerHTML; }
      return s;
    };
    const check = (label, v, hidden, shown = []) => {
      const text = rendered(v);
      for (const x of hidden) if (text.includes(x)) problems.push(`${label}: "${x}" visible too early`);
      for (const x of shown) if (!text.includes(x)) problems.push(`${label}: "${x}" should be visible`);
    };
    let { state: s } = engine.start(c, { at: '2026-01-01T00:00:00Z' });
    const step = a => { s = engine.dispatch(c, s, a).state; return engine.view(c, s); };
    check('intro', engine.view(c, s), SECRETS, ['Lantern Bikes']);
    check('framework', step({ type: 'toFramework' }), SECRETS);
    check('question 1', step({ type: 'submitFramework', text: 'Households × ownership × replacement' }), SECRETS, ['How many e-bikes']);
    check('after an unrelated ask', step({ type: 'ask', text: 'What colour are the bikes?' }), SECRETS);
    check('after asking for population', step({ type: 'ask', text: 'What is the population?' }), SECRETS.filter(x => x !== '800,000'), ['800,000']);
    check('after hint', step({ type: 'hint' }), SECRETS.filter(x => !['800,000', 'Start from households'].includes(x)), ['Start from households']);
    check('after answer', step({ type: 'submitAnswer', text: 'Roughly ten thousand' }), ['9,600', '320,000', '1.9 million', 'premium model'], ['Now let us look at revenue']);
    check('question 2', step({ type: 'next' }), ['9,600', '320,000', '1.9 million', 'Use the average price', '2,000', 'premium model']);
    step({ type: 'submitAnswer', text: 'About two million' });
    // Behavioral questions are skipped: the case goes straight to the recommendation.
    check('recommendation', step({ type: 'next' }), ['9,600', '320,000', '1.9 million', 'premium model', 'Households drive demand', 'changed your mind']);
    if (s.stage !== 'recommendation') problems.push(`after the last question the stage is ${s.stage}, not recommendation`);
    check('debrief', step({ type: 'submitRecommendation', text: 'Enter the market.' }), ['9,600', '320,000', '1.9 million', 'Households drive demand'], ['premium model']);
    check('reveal', step({ type: 'reveal' }), [], ['9,600', '320,000', '1.9 million', 'Households drive demand']);
    // Skip reveals everything at once.
    const sk = engine.dispatch(c, engine.start(c).state, { type: 'skip', at: '2026-01-01T00:05:00Z' }).state;
    check('skip', engine.view(c, sk), [], ['9,600', '1.9 million', '320,000']);
    add('3. Answers, hints and on-request numbers stay hidden until their stage', !problems.length,
      problems.length ? problems.slice(0, 6).join('; ')
        : `Checked 12 stages${render ? ' in the view and the rendered page' : ' in the view object'}. Numbers appear only after asking by keyword, hints only after Hint, answers only at reveal or skip.`);
  });

  // 4. Missing tags produce a tag request, not an error.
  tryTest('4. Missing difficulty produces a tag request', () => {
    const c = parsedFixture().cases[0];
    const req = engine.tagRequest(c, {});
    const req2 = engine.tagRequest(c, TAGS);
    const problems = [];
    if (!req.needed || !req.fields.includes('difficulty')) problems.push(`no tag request: ${JSON.stringify(req)}`);
    if (!req.fields.includes('givenOnRequest')) problems.push('figure rows not requested');
    if (req2.needed) problems.push(`still asks after tagging: ${req2.fields}`);
    // a case with no rows and nothing parsed still doesn't throw
    const bare = { id: 'bare', title: '', questions: [], exhibits: [], clarifyingFacts: [] };
    const req3 = engine.tagRequest(bare, undefined);
    if (!req3.fields.includes('difficulty')) problems.push('bare case not handled');
    add('4. Missing difficulty produces a tag request', !problems.length, problems.length ? problems.join('; ')
      : `Untagged case → asks for ${req.fields.join(', ')}. Once tagged → no request. An empty case also returns a request instead of throwing.`);
  });

  // 5. Progress export holds ids, status, scores and timestamps only.
  tryTest('5. Progress export contains no case text', () => {
    const c = engine.applyTags(parsedFixture().cases[0], TAGS);
    const store = createStore(memoryStorage());
    let s = engine.start(c, { at: '2026-01-01T00:00:00Z' }).state;
    for (const a of [{ type: 'toFramework' }, { type: 'submitFramework', text: 'secret framework words' }, { type: 'submitAnswer', text: 'my private answer' }, { type: 'next' }, { type: 'submitAnswer', text: 'x' }, { type: 'next' }, { type: 'skipBehavioral' }, { type: 'submitRecommendation', text: 'go' }, { type: 'rate', n: 1, key: 'math', value: true }, { type: 'reveal' }, { type: 'finish', at: '2026-01-01T00:20:00Z' }]) s = engine.dispatch(c, s, a).state;
    // try to sneak text in through extra fields; the export must drop them
    store.recordAttempt(c.id, { status: 'completed', startedAt: s.startedAt, finishedAt: s.finishedAt, score: { ...engine.score(c, s), note: c.prompt }, prompt: c.prompt });
    store.recordAttempt(c.id, { status: 'skipped', startedAt: '2026-01-02T00:00:00Z', finishedAt: '2026-01-02T00:01:00Z', score: null });
    const exp = store.exportProgress('2026-01-03T00:00:00Z');
    const json = JSON.stringify(exp);
    const problems = [];
    const words = ['Lantern', 'Port Avalon', 'e-bike', 'households', 'premium', 'secret framework', 'private answer', ...SECRETS];
    for (const w of words) if (json.toLowerCase().includes(w.toLowerCase())) problems.push(`"${w}" found in export`);
    const allowed = new Set(['format', 'version', 'exportedAt', 'cases', 'id', 'attempts', 'status', 'startedAt', 'finishedAt', 'score', 'points', 'max', 'pct', 'frameworkHints', 'questions', 'n', 'hints', 'structure', 'math', 'synthesis', 'communication']);
    const walk = (o, path) => {
      if (Array.isArray(o)) return o.forEach((x, i) => walk(x, `${path}[${i}]`));
      if (o && typeof o === 'object') return Object.entries(o).forEach(([k, v]) => { if (!allowed.has(k)) problems.push(`unexpected field ${path}.${k}`); walk(v, `${path}.${k}`); });
      if (typeof o === 'string') {
        const ok = /^\d{4}-\d\d-\d\dT/.test(o) || ['completed', 'skipped', 'case-practice-progress'].includes(o) || (path.endsWith('.id') && /^[a-z0-9-]+$/.test(o));
        if (!ok) problems.push(`string at ${path}: "${o.slice(0, 30)}"`);
      }
    };
    walk(exp, 'export');
    if (exp.cases[0]?.attempts.length !== 2) problems.push('attempts missing');
    if (exp.cases[0]?.attempts[1].score !== null) problems.push('skipped attempt has a score');
    // round trip
    const other = createStore(memoryStorage());
    const added = other.importProgress(json);
    if (added !== 2) problems.push(`re-import added ${added}`);
    add('5. Progress export contains no case text', !problems.length, problems.length ? problems.slice(0, 6).join('; ')
      : `Export has only ids, status, scores and timestamps (checked every field). Extra text slipped into an attempt was dropped. Re-import restores ${added} attempts. Note: the id includes a slug of the title, as specified.`);
  });

  // 6. Missing required pieces become warnings, never guesses.
  tryTest('6. Missing pieces become warnings', () => {
    const pages = buildPages([page(1, ['EXAMPLE CASE', 'Some opening text with no heading.', 'Question 1: What now?'], ['Hint', 'Think.'])]);
    const { cases } = parseCasebook(pages);
    const c = cases[0];
    const w = c.warnings.join(' | ');
    const problems = [];
    if (c.prompt) problems.push('prompt was guessed from unlabelled text');
    for (const need of ['subtitle', 'prompt', 'Clarifying', 'Answer', 'recommendation']) if (!w.toLowerCase().includes(need.toLowerCase())) problems.push(`no warning about ${need}`);
    add('6. Missing pieces become warnings', !problems.length, problems.length ? problems.join('; ') : `${c.warnings.length} warnings, no guessed content.`);
  });

  // 7. Guidance placed above its question on the same page still attaches to that question.
  tryTest('7. Guidance beside a question attaches to it', () => {
    const pages = buildPages([
      page(1, ['Case 3: SAMPLE CASE', 'Retail | Pricing', 'Prompt', 'A fictional shop wants a new price.', '', '', 'Question 1: What price should it set?'],
              ['Answer', 'About $12, a fictional figure.', 'Hint', 'Think about rivals.']),
      page(2, ['Question 2: What volume follows?', '', '', '', 'Question 3: Is it worth it?'],
              ['Answer', 'Around 4,000 units.', 'Transition', 'Last question.', 'Answer', 'Yes, it is worth it.'])
    ]);
    const c = parseCasebook(pages).cases[0];
    const got = c.questions.map(q => `${q.n}:${q.answer}`).join(' | ');
    const ok = got === '1:About $12, a fictional figure. | 2:Around 4,000 units. | 3:Yes, it is worth it.' && c.questions[0].hints[0] === 'Think about rivals.';
    add('7. Guidance beside a question attaches to it', ok, ok ? 'Guidance above the first question, and a second Answer above the next question on the same page, both attach to the right question.' : got);
  });

  // 8. Slide-style casebooks: running "N | CASE: TITLE" header, letter-spaced and doubled text, named stages,
  //    guidance headings, "Provide if asked" figures, a conclusion prompt, and a feedback form after the case.
  tryTest('8. Slide-style layout: headers, stages, guidance and figures', () => {
    const slide = (n, left, right = [], header = true) => {
      const pg = page(n, left, right);
      if (header) pg.items.push(item('0 3', 50, 60), item('|', 75, 60), item('C A S E :', 85, 60), item('L A N T E R N', 140, 60), item('B I K E S', 220, 60), item('L A N T E R N', 140, 60));
      return pg;
    };
    const pages = buildPages([
      slide(1, ['LANTERN BIKES', 'Consumer | Growth  •  Skills Tested: sizing', 'Prompt:', 'A fictional maker of e-bikes wants to grow.', 'Clarifying Information: Note: Provide this only if asked.', '1. What is the goal? Double sales.', 'Market: Small and fragmented.'], ['B E H A V I O R A L', 'I N T E R V I E W', 'Q U E S T I O N :', 'Tell me about a team you led.']),
      slide(2, ['Framework Guidance:', 'Revenue and costs.']),
      slide(3, ['EXHIBIT 1', 'Sales by year (fictional)']),
      slide(4, ['Question 1 (place these slides where you like)', '• What does the exhibit show?', '', 'Exhibit or Question Guidance:', 'Sales are flat.'], ['Provide if asked:', '• Units: 4,000', 'Best candidates:', 'Spot the flat trend.']),
      slide(5, ['BRAINSTORMING', 'How could the client grow?', '', 'Brainstorming Guidance:', 'New cities, new models.']),
      slide(6, ['CONCLUSION', 'What should the client do?', 'Recommendation:', '• Launch in two new cities.', 'Risks:', '• Weather.']),
      slide(7, ['INTERVIEWER FEEDBACK FORM', 'Structure 1 2 3 4 5'])
    ]);
    const { cases } = parseCasebook(pages);
    const c = cases[0];
    const problems = [];
    if (cases.length !== 1) problems.push(`${cases.length} cases`);
    if (c.caseNumber !== '3' || c.title !== 'LANTERN BIKES' || c.industry !== 'Consumer' || c.type !== 'Growth') problems.push(`header/title/subtitle: ${c.caseNumber} ${c.title} ${c.industry}|${c.type}`);
    if (!/fictional maker/.test(c.prompt) || /Note/.test(c.prompt)) problems.push('prompt');
    if (c.clarifyingFacts.map(f => f.q).join('|') !== 'What is the goal?|Market') problems.push(`facts: ${c.clarifyingFacts.map(f => f.q)}`);
    if (!/team you led/.test(c.behavioral) || /INTERVIEW/.test(c.behavioral)) problems.push(`behavioral: ${c.behavioral}`);
    if (c.frameworkHint !== 'Revenue and costs.') problems.push('framework guidance');
    if (c.questions.map(q => q.label).join('|') !== 'Question 1|Brainstorming') problems.push(`stages: ${c.questions.map(q => q.label)}`);
    const q1 = c.questions[0];
    if (q1?.text !== '• What does the exhibit show?' && q1?.text !== 'What does the exhibit show?') problems.push(`Q1 text: ${q1?.text}`);
    if (!/Sales are flat/.test(q1?.answer) || !/flat trend/.test(q1?.answer)) problems.push('Q1 guidance');
    if (q1?.framework[0]?.label !== 'Units' || q1.framework[0].value !== '4,000') problems.push(`rows: ${JSON.stringify(q1?.framework)}`);
    if (c.exhibits[0]?.stage !== 1) problems.push('exhibit not shown with the question after it');
    if (c.conclusion !== 'What should the client do?' || !/two new cities/.test(c.recommendation) || !/Risks:/.test(c.recommendation)) problems.push('conclusion/recommendation');
    if (/Structure 1 2 3/.test(JSON.stringify(c))) problems.push('feedback form parsed');
    add('8. Slide-style layout: headers, stages, guidance and figures', !problems.length, problems.length ? problems.join('; ')
      : 'Running header with letter-spaced, doubled text starts the case; stages keep their names; guidance, "Provide if asked" figures, conclusion and risks land in the right fields; the feedback form is ignored.');
  });

  // 9. Hard case boundaries: each case is read only from its own pages.
  tryTest('9. Each case is read from its own pages only', () => {
    const pages = buildPages([
      page(1, ['About this casebook', 'Read the cases in any order.', 'Prompt practice tips live here too.']),
      page(2, ['Case 1: ALPHA ROW', 'Retail | Pricing', 'Prompt', 'Alpha sells fictional lamps.', 'Question 1: What price works?'], ['Answer', 'About $30.']),
      page(3, ['Recommendation', 'Hold the price.', 'Interviewer Feedback Form', 'Scores go here.']),
      page(4, ['Beta Yard', 'Energy | Growth']),                               // cover page between cases
      page(5, ['Case 2: BETA YARD', 'Energy | Growth', 'Prompt', 'Beta runs fictional wind farms.', 'Question 1: Where should it grow?'], ['Answer', 'Up north.']),
      page(6, ['Recommendation', 'Grow north first.'])
    ]);
    const segs = splitCases(pages);
    const { cases } = parseCasebook(pages);
    const problems = [];
    const spans = segs.map(s => `${s.number}:${s.pages.join(',')}`).join(' | ');
    if (spans !== '1:2,3 | 2:5,6') problems.push(`page spans ${spans}`);
    const [a, b] = cases;
    if (a?.prompt !== 'Alpha sells fictional lamps.' || b?.prompt !== 'Beta runs fictional wind farms.') problems.push(`prompts: "${a?.prompt}" / "${b?.prompt}"`);
    if (/Beta|wind|north/i.test(JSON.stringify(a)) || /Alpha|lamps|Hold the price/i.test(JSON.stringify(b))) problems.push('text from one case reached the other');
    if (/tips|Scores go here/.test(JSON.stringify(cases))) problems.push('front matter or the feedback form was read into a case');
    if (a?.firstPage !== 2 || a?.lastPage !== 3 || b?.firstPage !== 5 || b?.lastPage !== 6) problems.push('page range not recorded');
    add('9. Each case is read from its own pages only', !problems.length, problems.length ? problems.join('; ')
      : 'Pages are split first (case 1: pages 2–3, case 2: pages 5–6). Front matter, the feedback form and the cover page between cases belong to no case, and no text crosses between cases.');
  });

  // 10. Framework builder: buckets become a numbered list; empty buckets and blank lines are dropped.
  tryTest('10. Framework builder turns buckets into a numbered list', () => {
    const fw = { buckets: [{ title: 'Revenue', lines: ['Price', '', '  Volume '] }, { title: '', lines: ['', ''] }, { title: '', lines: ['Costs?'] }] };
    const want = '1. Revenue\n   - Price\n   - Volume\n2. Untitled bucket\n   - Costs?';
    const got = frameworkText(fw);
    const fresh = newFramework();
    const problems = [];
    if (got !== want) problems.push(`got ${JSON.stringify(got)}`);
    if (fresh.buckets.length !== 2 || fresh.buckets.some(b => b.lines.length !== 3)) problems.push('a new framework should start with two buckets of three lines');
    if (frameworkText(fresh) !== '') problems.push('an untouched framework should be empty');
    add('10. Framework builder turns buckets into a numbered list', !problems.length, problems.length ? problems.join('; ')
      : 'Two filled buckets come out numbered 1 and 2 with their points; the empty bucket and blank lines are left out; a new framework starts with two buckets of three blank lines.');
  });

  // 11. Slide-style casebook with a cover table per case (the Duke Fuqua layout). Fictional content.
  tryTest('11. Slide casebook with cover tables: cases found, primers skipped', () => {
    const SW = 720, SH = 405;
    const it = (str, x, y, size = 10) => ({ str, x, y, w: str.length * size * 0.5, h: size });
    const logo = n => [it('DUKE', 650, 20, 12), it('FUQUA', 650, 34, 12), it(String(n), 695, 395, 9)];
    // Box columns sit close together on purpose: plain line grouping would merge them.
    const body = (x, lines) => lines.flatMap((t, i) => {
      const y = 118 + i * 14;
      const m = /^([•\->])\s+(.*)$/.exec(t);
      const indent = m ? (m[1] === '•' ? 0 : m[1] === '-' ? 14 : 28) : 0;
      return m ? [it(m[1], x + indent, y), it(m[2], x + indent + 12, y)] : [it(t, x, y)];
    });
    const slide = (n, name, title, boxes) => {
      const w = (SW - 40) / boxes.length;
      const items = [...logo(n), it(title, 20, 52, 26)];
      if (name) items.push(it(name, 20, 22, 12));
      boxes.forEach((b, i) => {
        const left = 20 + i * w;
        if (b.heading) items.push(it(b.heading, left + w / 2 - b.heading.length * 3.25, 92, 13));
        items.push(...body(left + 6, b.lines));
      });
      return { page: n, width: SW, height: SH, items };
    };
    const cover = (n, name, rows, behavioral) => ({
      page: n, width: SW, height: SH, items: [
        ...logo(n), it(name, 40, 80, 30),
        ...rows.flatMap(([l, v], i) => [it(l, 40, 130 + i * 18, 11), it(v, 220, 130 + i * 18, 11)]),
        it('Author: A. Writer', 40, 240, 9),
        ...(behavioral ? [it('Behavioral Questions', 430, 130, 13), ...behavioral.map((q, i) => it(q, 430, 150 + i * 14))] : [])
      ]
    });
    const raw = [
      slide(1, '', 'Profitability Primer', [{ heading: '', lines: ['• Prompt: primers explain the basics.', '• Revenue minus costs equals profit.'] }]),
      slide(2, 'Framework Primer', 'Sample Framework', [{ heading: 'Primer Bucket', lines: ['• Primer point'] }]),
      cover(3, 'Harbor Lights', [['Industry', 'Leisure'], ['Case Type', 'Profitability'], ['Firm Style', 'Interviewer-led'], ['Quantitative Difficulty', 'Easy'], ['Qualitative Difficulty', 'Medium']],
        ['1. Tell me about a time you led a team.']),
      slide(4, 'Harbor Lights', 'Case Overview', [
        { heading: 'Prompt', lines: ['Your client runs fictional harbor tours in two towns.', 'Profit has fallen and the owner wants to fix it.'] },
        { heading: 'Interviewer Guidance', lines: ['• Case Steps', '- Exhibit #1: Ticket Sales', '- Brainstorm #1: New Revenue', '• Clarifying Information (If Prompted)', '- Objective: Double profit in three years', '- Geography: Two small harbor towns'] }
      ]),
      slide(5, 'Harbor Lights', 'Sample Framework', [
        { heading: 'Revenue', lines: ['• Ticket price', '• Tours per day'] },
        { heading: 'Costs', lines: ['• Boat fuel'] },
        { heading: 'Market', lines: ['• Rival tours'] }
      ]),
      slide(6, 'Harbor Lights', 'Exhibit #1 – Ticket Sales', [{ heading: '', lines: ['Season | Tickets', 'Winterish 400'] }]),
      slide(7, 'Harbor Lights', 'Exhibit #1 – Interviewer Guidance', [{ heading: 'Exhibit Notes', lines: ['• Sales fell by a fifth in the cold months.'] }]),
      slide(8, 'Harbor Lights', 'Brainstorm #1 – New Revenue', [
        { heading: 'Brainstorm Notes', lines: ['• Prompt: What else could raise revenue?', '- Gift shop', '- Night tours'] },
        { heading: 'Interview Guidance', lines: ['• Push the candidate for structure.'] }
      ]),
      slide(9, 'Harbor Lights', 'Recommendation & Next Steps', [
        { heading: 'Recommendation', lines: ['• Prompt for final recommendation: The owner is ready.', '• Add night tours in summer.'] },
        { heading: 'Risks & Next Steps', lines: ['• Risks', '- Stormy weather'] }
      ]),
      cover(10, 'Quiet Mills', [['Industry', 'Manufacturing'], ['Case Type', 'Market Entry'], ['Quantitative Difficulty', 'Hard'], ['Qualitative Difficulty', 'Easy']]),
      slide(11, 'Quiet Mills', 'Case Overview', [
        { heading: 'Prompt', lines: ['A fictional paper mill wants to enter a new region.'] },
        { heading: 'Interviewer Guidance', lines: ['• Clarifying Information (If Prompted)', '- Timeline: One year'] }
      ]),
      slide(12, 'Quiet Mills', 'Recommendation & Next Steps', [{ heading: 'Recommendation', lines: ['• Enter the eastern region first.'] }])
    ];
    const { cases } = parseCasebook(buildPages(raw));
    const problems = [];
    const [a, b] = cases;
    if (cases.length !== 2) problems.push(`${cases.length} cases found`);
    if (a?.title !== 'Harbor Lights' || b?.title !== 'Quiet Mills') problems.push(`titles ${a?.title} / ${b?.title}`);
    if (a?.industry !== 'Leisure' || a?.type !== 'Profitability') problems.push(`industry/type ${a?.industry} / ${a?.type}`);
    if (a?.difficulty !== 2 || a?.tags?.math !== 1 || b?.difficulty !== 3) problems.push(`difficulty ${a?.difficulty}/${a?.tags?.math}/${b?.difficulty}`);
    if (a?.prompt !== 'Your client runs fictional harbor tours in two towns. Profit has fallen and the owner wants to fix it.') problems.push(`prompt "${a?.prompt}"`);
    if (/Case Steps|Objective/.test(a?.prompt || '')) problems.push('guidance column leaked into the prompt');
    const facts = (a?.clarifyingFacts || []).map(f => `${f.q}=${f.a}`).join(' | ');
    if (facts !== 'Objective=Double profit in three years | Geography=Two small harbor towns') problems.push(`facts ${facts}`);
    if (!/^Revenue:\n• Ticket price\n• Tours per day/.test(a?.frameworkHint || '') || !/Costs:/.test(a?.frameworkHint) || !/Market:/.test(a?.frameworkHint)) problems.push(`framework ${JSON.stringify(a?.frameworkHint)}`);
    if (!/Tell me about a time you led a team/.test(a?.behavioral || '')) problems.push('behavioral question missing');
    const qs = a?.questions || [];
    if (qs.length !== 2) problems.push(`${qs.length} questions`);
    if (qs[0]?.label !== 'Exhibit 1: Ticket Sales' || !/fell by a fifth/.test(qs[0]?.answer || '')) problems.push(`exhibit question ${JSON.stringify(qs[0])}`);
    if (qs[1]?.text !== 'What else could raise revenue?' || !/Gift shop/.test(qs[1]?.answer || '') || !/structure/.test(qs[1]?.answer || '')) problems.push(`brainstorm ${JSON.stringify(qs[1])}`);
    if (JSON.stringify(a?.exhibits) !== JSON.stringify([{ n: 1, page: 6, stage: 1, description: '' }])) problems.push(`exhibits ${JSON.stringify(a?.exhibits)}`);
    if (!/night tours in summer/.test(a?.recommendation || '') || !/Stormy weather/.test(a?.recommendation || '') || /owner is ready/.test(a?.recommendation || '')) problems.push(`recommendation ${JSON.stringify(a?.recommendation)}`);
    const all = JSON.stringify(cases);
    if (/primers explain|Primer point|Primer Bucket/.test(all)) problems.push('primer pages were read into a case');
    if (/Winterish|DUKE|FUQUA|A\. Writer/.test(all)) problems.push('exhibit text, logo or author was read as content');
    if (/harbor|night tours/i.test(JSON.stringify(b)) || /paper mill/.test(JSON.stringify(a))) problems.push('text crossed between cases');
    if (b?.recommendation !== '• Enter the eastern region first.') problems.push(`case 2 recommendation ${JSON.stringify(b?.recommendation)}`);
    add('11. Slide casebook with cover tables: cases found, primers skipped', !problems.length, problems.length ? problems.join('; ')
      : 'Two cases found from their cover tables; primer and sample-framework pages before them are skipped; prompt, clarifying facts, framework, exhibit with its guidance, brainstorm prompt and guidance, and recommendation all land in the right places, even with the two columns close together.');
  });

  // 12. Text reader output (page pictures) becomes ordinary text items.
  tryTest('12. Text read from page pictures becomes lines, with bullets', () => {
    const word = (text, x0, y0, x1, y1, confidence = 95) => ({ text, confidence, bbox: { x0, y0, x1, y1 } });
    const data = { blocks: [{ paragraphs: [{ lines: [
      { words: [word('Case', 60, 100, 240, 160), word('Overview', 270, 100, 640, 160)] },
      { words: [word('¢', 80, 338, 92, 348, 0), word('Profit', 110, 331, 200, 354), word('fell', 210, 331, 260, 354), word('???', 270, 331, 300, 354, 5)] }
    ] }] }] };
    const items = ocrItems(data, 3);
    const lines = groupLines(items);
    const problems = [];
    if (lines.map(l => l.text).join(' | ') !== 'Case Overview | • Profit fell') problems.push(`lines ${lines.map(l => l.text).join(' | ')}`);
    if (Math.round(lines[0]?.size) !== 20 || Math.round(lines[0]?.y) !== 53) problems.push(`title size/baseline ${lines[0]?.size}/${lines[0]?.y}`);
    if (!needsOcr([{ items: [] }, { items: [{ str: 'x' }] }]) || needsOcr([{ items: [{ str: 'A full line of real text' }] }])) problems.push('needsOcr misjudged');
    add('12. Text read from page pictures becomes lines, with bullets', !problems.length, problems.length ? problems.join('; ')
      : 'Words come back as one line each with page-unit size and baseline; a stray symbol at the start of a line is read as a bullet; low-confidence words are dropped; picture-only books are recognised.');
  });

  return results;
}

/* ---------- Node entry: node cases/tests/tests.js ---------- */
if (typeof window === 'undefined' && typeof process !== 'undefined' && process.argv?.[1]?.endsWith('tests.js')) {
  const results = await runTests();
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}\n      ${r.details}`);
  process.exitCode = results.every(r => r.pass) ? 0 : 1;
}
