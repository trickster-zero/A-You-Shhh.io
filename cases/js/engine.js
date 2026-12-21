// Interview flow as a pure state machine. No DOM, no storage, no timers.
// The UI renders only view(caseObj, state). Anything the stage doesn't allow never enters the view,
// so answers, hints and numbers cannot reach the page early.
import { matchByKeywords } from './parser.js?v=20261221b';

export const NOT_IN_MATERIALS = "That isn't in the case materials.";
export const RUBRIC = ['structure', 'math', 'synthesis', 'communication'];
export const HINT_NOTE = 'Each hint costs 1 point in practice mode.';
export const MODES = ['practice', 'study'];
const ENDED = new Set(['done', 'skipped']);
const REVEALED = new Set(['reveal', 'done', 'skipped']);

/* ======================= Tags ======================= */

const rowKey = (qn, i) => `${qn}:${i}`;

/** What the user still needs to tag before this case can run. Never throws. */
export function tagRequest(c, tags = {}) {
  const fields = [];
  const t = tags || {};
  if (!isLevel(t.difficulty ?? c.difficulty)) fields.push('difficulty');
  if (!isLevel(t.math ?? c.tags?.math)) fields.push('math');
  if (!isLevel(t.creativity ?? c.tags?.creativity)) fields.push('creativity');
  const hasRows = (c.questions || []).some(q => q.framework?.length);
  if (hasRows && t.rowsTagged !== true) fields.push('givenOnRequest');
  const optional = [];
  if (!c.recap && !t.recap) optional.push('recap');
  if ((c.exhibits || []).some(e => !e.description && !t.exhibits?.[e.n])) optional.push('exhibitDescriptions');
  return { needed: fields.length > 0, fields, optional };
}
const isLevel = v => v === 1 || v === 2 || v === 3;

/** Returns a copy of the case with the user's tags applied. */
export function applyTags(c, tags = {}) {
  const t = tags || {};
  return {
    ...c,
    difficulty: t.difficulty ?? c.difficulty ?? null,
    tags: { ...c.tags, ...(isLevel(t.math) ? { math: t.math } : {}), ...(isLevel(t.creativity) ? { creativity: t.creativity } : {}) },
    recap: c.recap || t.recap || '',
    exhibits: (c.exhibits || []).map(e => ({ ...e, description: e.description || t.exhibits?.[e.n] || '' })),
    questions: (c.questions || []).map(q => ({
      ...q,
      framework: (q.framework || []).map((r, i) => ({ ...r, givenOnRequest: t.rows ? !!t.rows[rowKey(q.n, i)] : !!r.givenOnRequest }))
    }))
  };
}
export { rowKey };

/* ======================= Clarifying topics ======================= */
// Most candidates open with GBOT: Geography, Business model, Objective, Timeline. The rest are the other
// usual clarifying areas. A question or a case fact can touch more than one.
export const TOPICS = [
  { id: 'geography', label: 'Geography', gbot: true, re: /\b(geograph\w*|region\w*|countr\w*|cit(?:y|ies)|state|states|local|locat\w*|where|market\s+(?:they|it)\s+(?:serve|operate)|international|global|domestic|national\w*|abroad|overseas|us|u\.s\.|europe|asia|area|territor\w*)\b/i },
  { id: 'business', label: 'Business model', gbot: true, re: /\b(business model|how (?:do|does) (?:they|it|the company|the client) make money|revenue (?:model|stream\w*)|make money|sell\w*|product\w*|service\w*|offering\w*|segment\w*|channel\w*|pric(?:e|ing)|b2b|b2c|subscription|operat(?:e|es|ions)|value chain|portfolio)\b/i },
  { id: 'objective', label: 'Objective', gbot: true, re: /\b(objective\w*|goal\w*|target\w*|aim\w*|success|succeed|measure\w*|metric\w*|kpi\w*|trying to|want(?:s|ed)? to|looking to|hope\w*|break ?even|return|roi|profit target|definition of)\b/i },
  { id: 'timeline', label: 'Timeline', gbot: true, re: /\b(timeline\w*|time ?frame|time ?horizon|when|by when|how long|how many (?:years|months|weeks)|deadline|(?:within|in|over|next) (?:the next )?\d+ (?:years?|months?|weeks?)|by \d{4}|soon|short[- ]term|long[- ]term|horizon)\b/i },
  { id: 'customers', label: 'Customers', re: /\b(customer\w*|client base|consumer\w*|buyer\w*|user\w*|patient\w*|guest\w*|demand|who (?:buys|uses))\b/i },
  { id: 'competition', label: 'Competition', re: /\b(compet\w*|rival\w*|market share|player\w*|incumbent\w*|substitut\w*)\b/i },
  { id: 'financials', label: 'Financials', re: /\b(revenue\w*|sales|cost\w*|profit\w*|margin\w*|ebitda|budget\w*|invest\w*|capital|fund\w*|cash|spend\w*|price\w*|financ\w*)\b/i },
  { id: 'constraints', label: 'Constraints', re: /\b(constrain\w*|limit\w*|capacit\w*|regulat\w*|legal|restrict\w*|capabilit\w*|resource\w*|risk\w*)\b/i },
  { id: 'market', label: 'Market', re: /\b(market size|industry|market growth|trend\w*|growing|declin\w*|landscape)\b/i }
];
/** Which clarifying topics a piece of text is about, most specific first. */
export function topicsOf(text) {
  const t = String(text || '');
  return TOPICS.filter(x => x.re.test(t)).map(x => x.id);
}
const topicLabel = id => TOPICS.find(x => x.id === id)?.label || id;

/* ======================= Session ======================= */

/**
 * start(caseObj, { mode, at }) -> { state, out }
 * out is a list of { speak } lines for the speech layer. The case should already have tags applied.
 */
export function start(c, { mode = 'practice', at = null } = {}) {
  const s = {
    caseId: c.id, mode: MODES.includes(mode) ? mode : 'practice',
    stage: 'intro', qi: -1, phase: null,
    log: [], hints: { framework: 0, q: {} }, rows: {}, exhibitsShown: [],
    answers: { framework: '', q: {}, behavioral: '', recommendation: '' },
    rubric: {}, startedAt: at, finishedAt: null, asked: [], dataShown: {}
  };
  const out = [];
  say(s, out, c.prompt || 'This case has no prompt. Check the import warnings for this case.', 'prompt');
  showExhibits(c, s, out, 0);
  return { state: s, out };
}

/** Applies one action. Returns a new state and the lines to read aloud. Invalid actions return the state unchanged. */
export function dispatch(c, prev, action) {
  const s = clone(prev);
  const out = [];
  const a = action || {};
  if (ENDED.has(s.stage) && a.type !== 'noop') return { state: prev, out };

  switch (a.type) {
    case 'ask': {
      const text = String(a.text || '').trim();
      if (!text || !['intro', 'framework', 'question'].includes(s.stage)) break;
      you(s, text, 'ask');
      if (s.stage === 'question') {
        const q = c.questions[s.qi];
        const rows = (q.framework || []).map((r, i) => ({ ...r, i })).filter(r => r.givenOnRequest);
        const hits = matchByKeywords(rows, text, r => r.keywords || [], { all: true });
        if (hits.length) {
          const shown = new Set(s.rows[q.n] || []);
          for (const r of hits) shown.add(r.i);
          s.rows[q.n] = [...shown].sort((x, y) => x - y);
          say(s, out, hits.map(r => (r.value ? `${r.label}: ${r.value}` : r.label)).join('\n'), 'data');
          break;
        }
      }
      const topics = topicsOf(text);
      s.asked = s.asked || [];
      for (const t of topics) if (!s.asked.includes(t)) s.asked.push(t);
      s.log[s.log.length - 1].topics = topics;
      let fact = matchByKeywords(c.clarifyingFacts || [], text, f => f.keywords || [])[0];
      // No word-for-word match: answer from a case fact on the same topic, if there is one.
      if (!fact && topics.length) {
        const facts = c.clarifyingFacts || [];
        for (const t of topics) { fact = facts.find(f => topicsOf(f.q).includes(t)); if (fact) break; }   // the fact's own topic line, not its whole answer
      }
      if (fact) { say(s, out, fact.a, 'fact'); s.log[s.log.length - 1].topics = topicsOf(fact.q).filter(t => topics.includes(t)).slice(0, 2); }
      else say(s, out, topics.length ? `${NOT_IN_MATERIALS} (${topics.map(topicLabel).join(', ')})` : NOT_IN_MATERIALS, 'none');
      break;
    }
    case 'toFramework':
      if (s.stage !== 'intro') break;
      s.stage = 'framework';
      say(s, out, 'Take a moment to structure your approach, then share your framework.', 'cue');
      break;
    case 'hint': {
      if (s.stage === 'framework') {
        if (s.hints.framework > 0 || !c.frameworkHint) { say(s, out, c.frameworkHint ? 'That was the only framework hint.' : 'There is no framework hint in the case materials.', 'cue'); break; }
        s.hints.framework = 1;
        say(s, out, c.frameworkHint, 'hint');
      } else if (s.stage === 'question' && s.phase === 'ask') {
        const q = c.questions[s.qi];
        const used = s.hints.q[q.n] || 0;
        if (used >= (q.hints || []).length) { say(s, out, q.hints?.length ? 'No more hints for this question.' : 'There are no hints for this question.', 'cue'); break; }
        s.hints.q[q.n] = used + 1;
        say(s, out, q.hints[used], 'hint');
      }
      break;
    }
    case 'submitFramework': {
      const text = String(a.text || '').trim();
      if (s.stage !== 'framework' || !text) break;
      s.answers.framework = text;
      you(s, text, 'framework');
      advanceToQuestion(c, s, out, 0);
      break;
    }
    case 'skipFramework': {
      if (s.stage !== 'framework') break;
      advanceToQuestion(c, s, out, 0);
      break;
    }
    case 'submitAnswer': {
      const text = String(a.text || '').trim();
      if (s.stage !== 'question' || s.phase !== 'ask' || !text) break;
      const q = c.questions[s.qi];
      s.answers.q[q.n] = text;
      you(s, text, 'answer');
      s.phase = 'answered';
      if (q.transition) say(s, out, q.transition, 'transition');
      break;
    }
    case 'next':
      if (s.stage !== 'question' || s.phase !== 'answered') break;
      advanceToQuestion(c, s, out, s.qi + 1);
      break;
    case 'submitBehavioral':
    case 'skipBehavioral': {
      if (s.stage !== 'behavioral') break;
      const text = String(a.text || '').trim();
      if (a.type === 'submitBehavioral') { if (!text) break; s.answers.behavioral = text; you(s, text, 'behavioral'); }
      toRecommendation(s, out, c);
      break;
    }
    case 'submitRecommendation': {
      const text = String(a.text || '').trim();
      if (s.stage !== 'recommendation' || !text) break;
      s.answers.recommendation = text;
      you(s, text, 'recommendation');
      say(s, out, c.recommendation ? `Here is the recommendation from the case: ${c.recommendation}` : 'There is no recommendation in the case materials.', 'recommendation');
      s.stage = 'debrief';
      break;
    }
    case 'rate': {
      if (!['debrief', 'reveal'].includes(s.stage) || !RUBRIC.includes(a.key)) break;
      const n = +a.n;
      if (!c.questions.some(q => q.n === n)) break;
      s.rubric[n] = { ...(s.rubric[n] || {}), [a.key]: !!a.value };
      break;
    }
    case 'reveal':
      if (s.stage === 'debrief') s.stage = 'reveal';
      break;
    case 'finish':
      if (s.stage !== 'reveal') break;
      s.stage = 'done';
      s.finishedAt = a.at ?? null;
      break;
    case 'skip':
      s.stage = 'skipped';
      s.finishedAt = a.at ?? null;
      break;
    default:
      return { state: prev, out };
  }
  return { state: s, out };
}

function advanceToQuestion(c, s, out, i) {
  if (i < c.questions.length) {
    const q = c.questions[i];
    s.stage = 'question'; s.qi = i; s.phase = 'ask';
    say(s, out, `${labelOf(q)}. ${q.text || '(No question text was found in the PDF.)'}`, 'question');
    const exs = showExhibits(c, s, out, q.n, q);
    giveNumbers(c, s, out, q, exs);
  } else {
    toRecommendation(s, out, c);
  }
}
function toRecommendation(s, out, c) {
  s.stage = 'recommendation'; s.qi = -1; s.phase = null;
  say(s, out, c?.conclusion || 'Please give your recommendation.', 'cue');
}
const labelOf = q => q.label || `Question ${q.n}`;
function showExhibits(c, s, out, stage, q = null) {
  const shown = [];
  const ask = q ? { label: labelOf(q), text: String(q.text || '').split(/\n\s*\n/)[0].trim() } : null;
  for (const e of c.exhibits || []) {
    if (e.stage !== stage || s.exhibitsShown.includes(e.n)) continue;
    s.exhibitsShown.push(e.n);
    s.log.push({ who: 'interviewer', kind: 'exhibit', n: e.n, page: e.page, text: e.description || '', question: ask });
    out.push({ speak: e.description ? `Exhibit ${e.n}. ${e.description}` : `Here is Exhibit ${e.n}.` });
    shown.push(e.n);
  }
  if (shown.length > 1) {
    const names = `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
    say(s, out, `Exhibits ${names} are open together. Use the tabs at the top of the left panel to switch between them.`, 'cue');
  }
  return shown;
}
/** Numbers the interviewer would hand over for this step: the interviewer's information and any data rows. */
function giveNumbers(c, s, out, q, exs) {
  const info = String(q.info || '').split('\n').map(l => l.replace(/^[•\-–*]\s*/, '').replace(/^(?:show|give|hand) (?:the )?(?:interviewee|candidate) (?:exhibit|exhibits)\s*\d+(?:\s*(?:and|&)\s*\d+)?\s*[.:]?\s*/i, '').trim()).filter(Boolean);
  // On-request figures are handed over only when an exhibit opens with this question; otherwise you ask for them.
  const rows = exs.length ? (q.framework || []).map((r, i) => ({ ...r, i })).filter(r => r.givenOnRequest && /\d/.test(`${r.label} ${r.value}`)) : [];
  const lines = [...info, ...rows.map(r => (r.value ? `${r.label}: ${r.value}` : r.label))];
  if (!lines.length) return;
  if (rows.length) s.rows[q.n] = [...new Set([...(s.rows[q.n] || []), ...rows.map(r => r.i)])].sort((x, y) => x - y);
  const numeric = lines.some(l => /\d/.test(l));
  const head = exs.length && numeric ? `Use these numbers for Exhibit ${exs.join(' and ')}:` : numeric ? 'Use these numbers for this question:' : 'From the interviewer:';
  say(s, out, `${head}\n${lines.map(l => `• ${l}`).join('\n')}`, 'data');
}
function say(s, out, text, kind) { s.log.push({ who: 'interviewer', kind, text }); out.push({ speak: text }); }
function you(s, text, kind) { s.log.push({ who: 'you', kind, text }); }
const clone = o => JSON.parse(JSON.stringify(o));

/* ======================= Scoring ======================= */

/** Rubric checks per question minus hints used (practice mode). Framework hints come off the total. */
export function score(c, s) {
  const practice = s.mode === 'practice';
  const questions = c.questions.map(q => {
    const r = s.rubric[q.n] || {};
    return { n: q.n, structure: !!r.structure, math: !!r.math, synthesis: !!r.synthesis, communication: !!r.communication, hints: s.hints.q[q.n] || 0 };
  });
  const max = questions.length * RUBRIC.length;
  let points = questions.reduce((sum, q) => sum + Math.max(0, RUBRIC.filter(k => q[k]).length - (practice ? q.hints : 0)), 0);
  if (practice) points = Math.max(0, points - s.hints.framework);
  return { points, max, pct: max ? Math.round((points / max) * 100) : 0, frameworkHints: s.hints.framework, questions };
}

/* ======================= View ======================= */

/** The only data the UI may render. Built from what the current stage allows. */
export function view(c, s) {
  const q = s.stage === 'question' ? c.questions[s.qi] : null;
  const v = {
    case: { id: c.id, title: c.title, caseNumber: c.caseNumber, industry: c.industry, type: c.type, difficulty: c.difficulty ?? null },
    stage: s.stage, mode: s.mode, phase: s.phase,
    progress: { index: s.qi, total: c.questions.length, numbers: c.questions.map(x => x.n), labels: c.questions.map(labelOf) },
    hasBehavioral: false,
    clarify: { asked: [...(s.asked || [])], topics: TOPICS.map(t => ({ id: t.id, label: t.label, gbot: !!t.gbot })) },
    log: s.log.map(e => ({ ...e })),
    current: q ? {
      n: q.n, label: labelOf(q), text: /^exhibit\s*#?\s*\d+\b[^\n]*$/i.test(String(q.text || '').split(/\n\s*\n/)[0].trim()) ? '' : String(q.text || '').split(/\n\s*\n/)[0].trim(), kind: /brainstorm/i.test(`${q.label} ${q.text}`.slice(0, 80)) ? 'brainstorm' : 'question',
      hintsLeft: Math.max(0, (q.hints || []).length - (s.hints.q[q.n] || 0)),
      hintsUsed: s.hints.q[q.n] || 0,
      canAskData: (q.framework || []).some(r => r.givenOnRequest)
    } : null,
    framework: s.stage === 'framework' ? { hintAvailable: !!c.frameworkHint && s.hints.framework === 0, hintsUsed: s.hints.framework } : null,
    hintNote: s.mode === 'practice' ? HINT_NOTE : 'Hints are free in study mode.',
    exhibits: s.exhibitsShown.map(n => { const e = c.exhibits.find(x => x.n === n); const lg = s.log.find(x => x.kind === 'exhibit' && x.n === n); return { n, page: e?.page ?? null, description: e?.description || '', question: lg?.question || null }; }),
    debrief: null, reveal: null, score: null
  };
  if (['debrief', 'reveal', 'done'].includes(s.stage)) {
    v.debrief = {
      framework: s.answers.framework,
      frameworkHints: s.hints.framework,
      questions: c.questions.map(x => ({
        n: x.n, label: labelOf(x), text: x.text, yourAnswer: s.answers.q[x.n] || '',
        hintsUsed: s.hints.q[x.n] || 0,
        rubric: Object.fromEntries(RUBRIC.map(k => [k, !!s.rubric[x.n]?.[k]]))
      })),
      behavioral: s.answers.behavioral, recommendation: s.answers.recommendation
    };
  }
  if (REVEALED.has(s.stage)) {
    v.reveal = {
      prompt: c.prompt,
      clarifyingFacts: (c.clarifyingFacts || []).map(f => ({ q: f.q, a: f.a })),
      frameworkHint: c.frameworkHint || '',
      questions: c.questions.map(x => ({
        n: x.n, label: labelOf(x), text: x.text, answer: x.answer, hints: [...(x.hints || [])], transition: x.transition || '', notes: x.notes || '',
        framework: (x.framework || []).map(r => ({ label: r.label, value: r.value, givenOnRequest: !!r.givenOnRequest }))
      })),
      behavioral: c.behavioral || '', recommendation: c.recommendation || '', recap: c.recap || '',
      exhibits: (c.exhibits || []).map(e => ({ n: e.n, page: e.page, description: e.description || '' }))
    };
  }
  if (s.stage === 'done') v.score = score(c, s);
  return v;
}
