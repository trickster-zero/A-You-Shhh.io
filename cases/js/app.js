// UI wiring only. Rules live in engine.js, parsing in parser.js, storage in store.js.
// During a session the page is built only from engine.view(), so it can't show anything early.
import { readPdf, buildPages, sourceIdFor, rememberPdf, recallPdf, openPdf, renderPageImage, forgetPdfs } from './pdf-import.js?v=20261221b';
import { parseCasebook } from './parser.js?v=20261221b';
import * as engine from './engine.js?v=20261221b';
import { createStore } from './store.js?v=20261221b';
import { createSpeech } from './speech.js?v=20261221b';
import { recordingSupported, startRecording, listRecordings, deleteRecording, forgetRecordings, fileNameFor } from './recorder.js?v=20261221b';

/* ======================= DOM helpers ======================= */
export function h(tag, attrs = {}, kids = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of [].concat(kids)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const btn = (label, onclick, attrs = {}) => h('button', { type: 'button', class: 'btn', onclick, ...attrs }, label);

function textForm({ id, label, multiline = false, submit, onSubmit, note, primary = false }) {
  const field = multiline
    ? h('textarea', { id, rows: 5, 'aria-describedby': note ? `${id}-note` : null })
    : h('input', { id, type: 'text', autocomplete: 'off', 'aria-describedby': note ? `${id}-note` : null });
  if (primary) field.dataset.primary = '1';
  const form = h('form', {
    class: 'text-form',
    onsubmit: e => {
      e.preventDefault();
      const t = field.value.trim();
      if (!t) { field.focus(); return; }
      field.dataset.sent = '1';   // tells the re-render not to keep this text as a draft
      onSubmit(t);
      delete field.dataset.sent;
    }
  }, [
    h('label', { for: id }, label),
    note ? h('p', { class: 'field-note', id: `${id}-note` }, note) : null,
    h('div', { class: multiline ? 'field-stack' : 'field-row' }, [field, h('button', { type: 'submit', class: 'btn btn-primary' }, submit)])
  ]);
  if (multiline) field.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
  });
  return form;
}

/* ======================= Session view (pure render of engine.view) ======================= */
const topicName = id => engine.TOPICS.find(t => t.id === id)?.label || id;
const KIND_LABEL = { hint: 'Hint', data: 'Data', fact: 'Clarification', transition: 'Transition', recommendation: 'Recommendation', behavioral: 'Behavioral', question: 'Question', prompt: 'Prompt' };

/**
 * Builds the session screen from a view object. Handlers are optional, so tests can render without wiring.
 * ui holds screen-only state the engine doesn't care about: which material tab is open and the scratch notes.
 */
export function renderView(v, on = {}, ui = {}) {
  const ended = v.stage === 'done' || v.stage === 'skipped';
  const meta = [[v.case.industry, v.case.type].filter(Boolean).join(' | '), v.case.caseNumber && `Case ${v.case.caseNumber}`, v.case.difficulty && `Difficulty ${v.case.difficulty}`, v.mode === 'practice' ? 'Practice mode' : 'Study mode'].filter(Boolean);

  const root = h('section', { class: 'session', 'aria-labelledby': 'session-title' }, [
    h('header', { class: 'session-head' }, [
      h('div', { class: 'head-title' }, [
        h('p', { class: 'eyebrow' }, meta.join(' · ')),
        h('h1', { class: 'display', id: 'session-title' }, v.case.title || 'Untitled case')
      ]),
      h('div', { class: 'head-actions' }, [
        ended ? null : btn('Skip case', () => on.skip?.(), { class: 'btn btn-quiet', title: 'Reveals everything and records no score' }),
        btn(ended ? 'Back to cases' : 'Leave case', () => on.exit?.(), { class: 'btn btn-quiet' })
      ]),
      trail(v)
    ])
  ]);

  const mat = material(v, on, ui);
  const transcript = h('ol', { class: 'transcript', 'aria-live': 'polite', 'aria-label': 'Interview transcript' }, v.log.map(entry => {
    if (entry.kind === 'exhibit') {
      return h('li', { class: 'msg msg-exhibit' }, [
        h('p', { class: 'who' }, 'Interviewer · Exhibit'),
        h('p', { class: 'msg-text' }, `Here is Exhibit ${entry.n}.${entry.text ? ` ${entry.text}` : ''}`),
        btn(`View Exhibit ${entry.n}`, () => mat.select(`ex-${entry.n}`, true), { class: 'btn btn-quiet btn-small' })
      ]);
    }
    const mine = entry.who === 'you';
    if (entry.kind === 'prompt' && !mine) {
      return h('li', { class: 'msg msg-interviewer kind-prompt' }, [
        h('p', { class: 'who' }, 'Interviewer · Prompt'),
        h('p', { class: 'msg-text msg-pointer' }, 'Here is your case. The full prompt is under Case facts.'),
        btn('Show prompt', () => mat.select('facts', true), { class: 'btn btn-quiet btn-small' })
      ]);
    }
    const topic = entry.topics?.length ? ` · ${entry.topics.map(topicName).join(', ')}` : '';
    return h('li', { class: `msg ${mine ? 'msg-you' : 'msg-interviewer'} kind-${entry.kind}` }, [
      h('p', { class: 'who' }, mine ? `You${topic}` : `Interviewer${KIND_LABEL[entry.kind] ? ` · ${KIND_LABEL[entry.kind]}` : ''}${topic}`),
      h('p', { class: 'msg-text' }, entry.text)
    ]);
  }));

  root.append(h('div', { class: 'session-body' }, [
    mat.el,
    h('div', { class: 'conversation' }, [
      h('div', { class: 'transcript-wrap' }, transcript),
      h('div', { class: 'controls' }, controls(v, on, ui))
    ])
  ]));

  if (v.debrief && !ended) root.append(rubric(v, on));
  if (v.stage === 'done' && v.score) root.append(scorePanel(v));
  if (v.reveal) root.append(revealPanel(v));
  if (v.stage === 'done') root.append(rubric(v, on, true));
  if (ended) root.append(downloadPanel(on, ui));
  return root;
}

/* The material pane: what you'd have on the desk in a real interview. Case facts so far, each exhibit, and scratch paper. */
const FACT_KINDS = new Set(['prompt', 'question', 'fact', 'data']);
function material(v, on, ui) {
  const facts = v.log.filter(e => e.who === 'interviewer' && FACT_KINDS.has(e.kind));
  const fwOpen = v.stage === 'framework';
  const showFw = ui.framework && (fwOpen || frameworkText(ui.framework));
  const tabs = [
    { id: 'facts', label: 'Case facts' },
    ...(showFw ? [{ id: 'framework', label: fwOpen ? 'Framework builder' : 'Your framework' }] : []),
    ...v.exhibits.map(e => ({ id: `ex-${e.n}`, label: `Exhibit ${e.n}`, ex: e })),
    { id: 'notes', label: 'Notes' }
  ];
  let current = tabs.some(t => t.id === ui.tab) ? ui.tab : 'facts';

  const panelFor = t => {
    if (t.id === 'facts') {
      return facts.length ? h('ol', { class: 'fact-list' }, facts.map(e => {
        const li = h('li', { class: `fact kind-${e.kind}` }, [
          h('p', { class: 'who' }, KIND_LABEL[e.kind] || 'Interviewer'),
          h('p', { class: 'msg-text' }, e.text)
        ]);
        if (e.kind === 'prompt' && e.text.length > 320) {
          const open = ui.promptOpen;
          li.classList.toggle('is-folded', !open);
          const fold = h('button', { type: 'button', class: 'fold-btn', 'aria-expanded': open ? 'true' : 'false' }, open ? 'Show less' : 'Show full prompt');
          fold.addEventListener('click', () => {
            const nowOpen = li.classList.toggle('is-folded') === false;
            fold.textContent = nowOpen ? 'Show less' : 'Show full prompt';
            fold.setAttribute('aria-expanded', String(nowOpen));
            on.promptFold?.(nowOpen);
          });
          li.append(fold);
        }
        return li;
      })) : h('p', { class: 'empty' }, 'Nothing yet.');
    }
    if (t.id === 'framework') return frameworkBuilder(ui.framework, { editable: fwOpen, onChange: () => on.fwChange?.() });
    if (t.id === 'notes') {
      const pad = h('textarea', { id: 'scratch', class: 'scratch', spellcheck: 'false', 'aria-label': 'Notes for this case', placeholder: 'Framework sketch, math, numbers you were given…', value: ui.notes || '' });
      pad.addEventListener('input', () => on.notes?.(pad.value));
      return h('div', { class: 'notes' }, [pad, h('p', { class: 'field-note' }, 'Saved on this device for this case.')]);
    }
    const e = t.ex;
    const fig = h('figure', { class: 'exhibit fit-width', 'data-n': e.n, 'data-page': e.page ?? '' }, [
      e.question?.text && !/^exhibit\s*#?\s*\d+\b/i.test(e.question.text) && e.question.text !== v.current?.text ? h('div', { class: 'exhibit-question' }, [h('p', { class: 'who' }, `${e.question.label} · for Exhibit ${e.n}`), h('p', { class: 'exhibit-question-text' }, e.question.text)]) : null,
      h('div', { class: 'exhibit-tools' }, [
        h('span', { class: 'exhibit-name' }, [h('strong', {}, `Exhibit ${e.n}`), e.page ? ` · PDF page ${e.page}` : '']),
        btn('Fit height', () => { const w = fig.classList.toggle('fit-width'); fitBtn.textContent = w ? 'Fit height' : 'Fit width'; }, { class: 'btn btn-quiet btn-small' }),
        btn('Full screen', () => on.expand?.(e.n), { class: 'btn btn-small btn-primary', disabled: e.page ? null : true })
      ]),
      h('div', { class: 'exhibit-img' }, e.page ? `Loading page ${e.page}…` : 'No page was found for this exhibit.'),
      e.description ? h('figcaption', {}, e.description) : null
    ]);
    const fitBtn = fig.querySelector('.exhibit-tools .btn');
    return fig;
  };

  const tabEls = new Map();
  const panels = new Map();
  const el = h('aside', { class: 'material', 'aria-label': 'Case material' });
  const list = h('div', { class: 'mat-tabs', role: 'tablist', 'aria-label': 'Case material' });
  for (const t of tabs) {
    const tab = h('button', { type: 'button', role: 'tab', id: `tab-${t.id}`, class: 'mat-tab', 'aria-controls': `panel-${t.id}` }, t.label);
    tab.addEventListener('click', () => select(t.id));
    tab.addEventListener('keydown', e => {
      const i = tabs.findIndex(x => x.id === t.id);
      const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
      if (j == null) return;
      e.preventDefault();
      const next = tabs[(j + tabs.length) % tabs.length].id;
      select(next);
      tabEls.get(next).focus();
    });
    tabEls.set(t.id, tab);
    list.append(tab);
    const panel = h('div', { role: 'tabpanel', id: `panel-${t.id}`, class: 'mat-panel', 'aria-labelledby': `tab-${t.id}` }, panelFor(t));
    panels.set(t.id, panel);
  }
  const cq = v.current?.text ? h('div', { class: 'current-question', 'aria-live': 'polite' }, [h('p', { class: 'who' }, v.current.label), h('p', { class: 'current-question-text' }, v.current.text)]) : null;
  el.append(...[cq, list, ...panels.values()].filter(Boolean));

  function select(id, reveal = false) {
    if (!panels.has(id)) return;
    current = id;
    for (const [k, tab] of tabEls) {
      const on1 = k === id;
      tab.setAttribute('aria-selected', on1 ? 'true' : 'false');
      tab.tabIndex = on1 ? 0 : -1;
      panels.get(k).hidden = !on1;
    }
    on.tab?.(id);
    if (reveal && el.scrollIntoView && globalThis.matchMedia?.('(max-width: 999px)').matches) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  select(current);
  return { el, select };
}

function trail(v) {
  const short = l => /^Question (\d+)$/.test(l) ? `Q${l.slice(9)}` : l;
  const steps = ['intro', 'framework', ...v.progress.numbers.map(n => `q${n}`), ...(v.hasBehavioral ? ['behavioral'] : []), 'recommendation', 'debrief'];
  const names = ['Intro', 'Framework', ...v.progress.labels.map(short), ...(v.hasBehavioral ? ['Behavioral'] : []), 'Recommendation', 'Debrief'];
  const cur = v.stage === 'question' ? `q${v.progress.numbers[v.progress.index]}` : ['reveal', 'done'].includes(v.stage) ? 'debrief' : v.stage;
  const at = steps.indexOf(cur);
  return h('ol', { class: 'trail', 'aria-label': 'Interview stages' }, steps.map((s, i) => h('li', {
    class: i < at ? 'is-past' : i === at ? 'is-current' : '',
    'aria-current': i === at ? 'step' : null
  }, names[i])));
}

/* Clarifying questions by topic: GBOT first, then any other area you've asked about. */
function topicChecklist(v) {
  const asked = new Set(v.clarify?.asked || []);
  const list = (v.clarify?.topics || []).filter(t => t.gbot || asked.has(t.id));
  return h('div', { class: 'topic-check' }, [
    h('p', { class: 'field-note' }, 'Topics you have asked about. Most interviews start with GBOT: geography, business model, objective, timeline.'),
    h('ul', { class: 'topic-list' }, list.map(t => h('li', { class: asked.has(t.id) ? 'is-done' : '' }, [asked.has(t.id) ? '✓ ' : '', t.label])))
  ]);
}

function controls(v, on, ui = {}) {
  switch (v.stage) {
    case 'intro':
      return [
        h('div', { class: 'next-step' }, [
          h('p', {}, 'Have what you need? Move on to your framework.'),
          btn('Ready to structure', () => on.toFramework?.(), { class: 'btn btn-primary' })
        ]),
        textForm({ id: 'ask', label: 'Ask a clarifying question', submit: 'Ask', onSubmit: t => on.ask?.(t), primary: true }),
        topicChecklist(v)
      ];
    case 'framework':
      return [
        stepTimer('Framework time'),
        frameworkForm(on, ui),
        recBlock('framework', on, ui),
        hintBlock(v, v.framework.hintAvailable, 'Framework hint', () => on.hint?.()),
        textForm({ id: 'ask', label: 'Ask a clarifying question', submit: 'Ask', onSubmit: t => on.ask?.(t) })
      ];
    case 'question':
      if (v.phase === 'answered') {
        const last = v.progress.index >= v.progress.total - 1;
        return [h('div', { class: 'row' }, btn(last ? 'Continue' : 'Next question', () => on.next?.(), { class: 'btn btn-primary', 'data-primary': '1' }))];
      }
      const storm = v.current.kind === 'brainstorm';
      return [
        storm ? stepTimer('Brainstorm time') : null,
        h('p', { class: 'step-label' }, `${v.current.label} · step ${v.progress.index + 1} of ${v.progress.total}`),
        textForm({ id: 'ask', label: v.current.canAskData ? 'Ask for data or clarification' : 'Ask a clarifying question', submit: 'Ask', onSubmit: t => on.ask?.(t), note: 'Numbers are given only when you ask for them.' }),
        hintBlock(v, v.current.hintsLeft > 0, `Hint (${v.current.hintsLeft} left)`, () => on.hint?.()),
        textForm({ id: 'answer', label: 'Your answer', multiline: true, submit: 'Submit answer', onSubmit: t => on.submitAnswer?.(t), primary: true }),
        storm ? recBlock('brainstorm', on, ui) : null
      ].filter(Boolean);
    case 'behavioral':
      return [
        textForm({ id: 'behavioral', label: 'Your response', multiline: true, submit: 'Submit response', onSubmit: t => on.submitBehavioral?.(t), primary: true }),
        h('div', { class: 'row' }, btn('Skip the behavioral question', () => on.skipBehavioral?.(), { class: 'btn btn-quiet' }))
      ];
    case 'recommendation':
      return [
        textForm({ id: 'recommendation', label: 'Your recommendation', multiline: true, submit: 'Give recommendation', onSubmit: t => on.submitRecommendation?.(t), primary: true, note: 'You can also say it out loud and record it below. Type at least a line so it can be scored.' }),
        recBlock('recommendation', on, ui)
      ];
    case 'debrief':
      return [h('p', { class: 'step-label' }, 'Score each question below, then reveal the answers.'), recList(ui)];
    case 'reveal':
      return [h('p', { class: 'step-label' }, 'Answers revealed. Adjust your scores if needed, then save.'), recList(ui)];
    case 'skipped':
      return [h('p', { class: 'step-label' }, 'Case skipped. No score was recorded. Everything is shown below.'), recList(ui)];
    case 'done':
      return [recList(ui)];
    default:
      return [];
  }
}

/* ---------- framework builder: buckets you add, each with a few lines under it ---------- */
export const newBucket = (lines = 3) => ({ title: '', lines: Array.from({ length: lines }, () => '') });
export const newFramework = () => ({ buckets: [newBucket(), newBucket()] });

/** The framework as plain text, the way you'd say it: each bucket, then its points. Empty buckets and lines are left out. */
export function frameworkText(fw) {
  return (fw?.buckets || [])
    .map(b => ({ title: b.title.trim(), lines: b.lines.map(l => l.trim()).filter(Boolean) }))
    .filter(b => b.title || b.lines.length)
    .map((b, i) => [`${i + 1}. ${b.title || 'Untitled bucket'}`, ...b.lines.map(l => `   - ${l}`)].join('\n'))
    .join('\n');
}

function frameworkBuilder(fw, { editable, onChange }) {
  const box = h('div', { class: `fw-builder${editable ? '' : ' is-locked'}` });
  const draw = focusSel => {
    if (!editable) {
      box.replaceChildren(frameworkText(fw)
        ? h('div', { class: 'fw-buckets' }, fw.buckets.filter(b => b.title.trim() || b.lines.some(l => l.trim())).map(b => h('section', { class: 'fw-bucket' }, [
            h('h3', { class: 'fw-title-ro' }, b.title.trim() || 'Untitled bucket'),
            h('ul', { class: 'fw-lines-ro' }, b.lines.filter(l => l.trim()).map(l => h('li', {}, l)))
          ])))
        : h('p', { class: 'empty' }, 'No framework was built.'));
      return;
    }
    const buckets = fw.buckets.map((b, bi) => {
      const title = h('input', { type: 'text', class: 'fw-title', id: `fw-t-${bi}`, value: b.title, autocomplete: 'off', placeholder: bi === 0 ? 'Bucket, e.g. Revenue' : 'Bucket', 'aria-label': `Bucket ${bi + 1} name`, 'data-primary': bi === 0 && !b.title ? '1' : null });
      title.addEventListener('input', () => { b.title = title.value; onChange(); });
      title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); box.querySelector(`#fw-l-${bi}-0`)?.focus(); } });
      const lines = b.lines.map((l, li) => {
        const inp = h('input', { type: 'text', class: 'fw-line', id: `fw-l-${bi}-${li}`, value: l, autocomplete: 'off', placeholder: 'Point', 'aria-label': `Bucket ${bi + 1}, line ${li + 1}` });
        inp.addEventListener('input', () => { b.lines[li] = inp.value; onChange(); });
        inp.addEventListener('keydown', e => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const next = box.querySelector(`#fw-l-${bi}-${li + 1}`);
          if (next) return next.focus();
          b.lines.push(''); onChange(); draw(`#fw-l-${bi}-${li + 1}`);
        });
        return h('li', { class: 'fw-line-row' }, [inp,
          btn('×', () => { b.lines.splice(li, 1); if (!b.lines.length) b.lines.push(''); onChange(); draw(`#fw-l-${bi}-${Math.max(0, li - 1)}`); },
            { class: 'btn btn-quiet btn-icon', 'aria-label': `Remove line ${li + 1} of bucket ${bi + 1}`, title: 'Remove line' })]);
      });
      return h('section', { class: 'fw-bucket' }, [
        h('div', { class: 'fw-head' }, [
          h('span', { class: 'fw-num', 'aria-hidden': 'true' }, String(bi + 1)), title,
          btn('×', () => { fw.buckets.splice(bi, 1); onChange(); draw('.fw-add'); }, { class: 'btn btn-quiet btn-icon', 'aria-label': `Remove bucket ${bi + 1}`, title: 'Remove bucket' })
        ]),
        h('ol', { class: 'fw-lines' }, lines),
        btn('+ Add line', () => { b.lines.push(''); onChange(); draw(`#fw-l-${bi}-${b.lines.length - 1}`); }, { class: 'btn btn-quiet btn-small fw-add-line' })
      ]);
    });
    box.replaceChildren(
      h('p', { class: 'field-note' }, 'Add a bucket for each part of your structure and list the points under it. Enter moves to the next line or adds one.'),
      h('div', { class: 'fw-buckets' }, buckets),
      h('div', { class: 'row' }, [
        btn('+ Add bucket', () => { fw.buckets.push(newBucket()); onChange(); draw(`#fw-t-${fw.buckets.length - 1}`); }, { class: 'btn btn-primary btn-small fw-add' })
      ])
    );
    if (focusSel) box.querySelector(focusSel)?.focus();
  };
  draw();
  return box;
}

function frameworkForm(on, ui) {
  const extra = h('textarea', { id: 'framework', rows: 3, 'aria-describedby': 'fw-note' });
  const err = h('p', { class: 'status is-error', role: 'alert' });
  const form = h('form', {
    class: 'text-form',
    onsubmit: e => {
      e.preventDefault();
      const text = [frameworkText(ui.framework), extra.value.trim()].filter(Boolean).join('\n\n');
      if (!text) { err.textContent = 'Add at least one bucket or a line of text first.'; return; }
      extra.dataset.sent = '1';
      on.submitFramework?.(text);
      delete extra.dataset.sent;
    }
  }, [
    h('p', { class: 'step-label' }, 'Build your structure in the Framework builder on the left and share it, or skip this step.'),
    h('label', { for: 'framework' }, 'Anything else to add (optional)'),
    h('p', { class: 'field-note', id: 'fw-note' }, 'For example, the hypothesis you want to test first.'),
    extra, err,
    h('div', { class: 'row' }, [
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Share framework'),
      btn('Skip framework', () => on.skipFramework?.(), { class: 'btn btn-quiet', title: 'Go straight to the first question' })
    ])
  ]);
  extra.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } });
  return form;
}

/* ---------- audio recording ---------- */
const KIND_NAME = { framework: 'framework', recommendation: 'recommendation', brainstorm: 'brainstorm' };
const KIND_TITLE = { framework: 'Framework', recommendation: 'Recommendation', brainstorm: 'Brainstorm' };
const stepTimer = name => h('div', { class: 'fw-timer', id: 'fw-timer', role: 'timer', 'aria-live': 'off', 'data-name': name }, [h('span', { class: 'fw-timer-label' }, name), h('strong', { class: 'fw-timer-value' }, '')]);
const clock = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function recBlock(kind, on, ui) {
  const r = ui.rec || {};
  if (!r.supported) return h('p', { class: 'field-note' }, "This browser can't record audio, so recording is off.");
  const mine = r.active === kind;
  return h('div', { class: 'rec-block' }, [
    h('p', { class: 'label-like' }, `Record your ${KIND_NAME[kind]} out loud`),
    h('div', { class: 'row' }, mine
      ? [h('span', { class: 'rec-live', role: 'status' }, [h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), 'Recording ', h('span', { id: 'rec-timer' }, clock((Date.now() - r.startedAt) / 1000))]),
         btn('Stop and save', () => on.recStop?.(), { class: 'btn btn-primary btn-small' })]
      : [btn(r.busy ? 'Starting…' : `Record ${KIND_NAME[kind]}`, () => on.recStart?.(kind), { class: 'btn btn-quiet btn-small', disabled: r.active || r.busy ? true : null })]),
    r.error ? h('p', { class: 'status is-error' }, r.error) : null,
    recList(ui, kind)
  ]);
}

function recList(ui, kind = null) {
  const list = (ui.rec?.list || []).filter(x => !kind || x.kind === kind);
  if (!list.length) return null;
  return h('ul', { class: 'rec-list', 'aria-label': 'Your recordings' }, list.map(x => h('li', {}, [
    h('p', { class: 'rec-meta' }, `${KIND_TITLE[x.kind] || 'Recording'} · ${clock(x.seconds || 0)} · ${new Date(x.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`),
    h('audio', { controls: true, preload: 'metadata', src: x.url }),
    h('a', { class: 'btn btn-quiet btn-small', href: x.url, download: x.name }, 'Download')
  ])));
}

function hintBlock(v, available, label, onHint) {
  return h('div', { class: 'hint-block' }, [
    btn(label, onHint, { class: 'btn btn-quiet', disabled: !available, 'aria-describedby': 'hint-note' }),
    h('p', { class: 'field-note', id: 'hint-note' }, v.hintNote)
  ]);
}

function rubric(v, on, readOnly = false) {
  const d = v.debrief;
  const box = h('section', { class: 'panel rubric', 'aria-labelledby': 'rubric-title' }, [
    h('h2', { class: 'display', id: 'rubric-title' }, readOnly ? 'Your scores' : 'Debrief'),
    d.framework ? h('div', { class: 'your-answer' }, [h('p', { class: 'who' }, `Your framework${d.frameworkHints ? ` · ${d.frameworkHints} hint used` : ''}`), h('p', { class: 'msg-text' }, d.framework)]) : null
  ]);
  for (const q of d.questions) {
    box.append(h('fieldset', { class: 'rubric-q' }, [
      h('legend', {}, q.label),
      h('p', { class: 'q-text' }, q.text),
      h('div', { class: 'your-answer' }, [h('p', { class: 'who' }, `Your answer${q.hintsUsed ? ` · ${q.hintsUsed} hint${q.hintsUsed > 1 ? 's' : ''} used` : ''}`), h('p', { class: 'msg-text' }, q.yourAnswer || '(no answer)')]),
      h('div', { class: 'checks' }, engine.RUBRIC.map(k => {
        const id = `rate-${q.n}-${k}`;
        return h('label', { class: 'check', for: id }, [
          h('input', { type: 'checkbox', id, checked: q.rubric[k] ? true : null, disabled: readOnly ? true : null, onchange: e => on.rate?.(q.n, k, e.target.checked) }),
          k[0].toUpperCase() + k.slice(1)
        ]);
      }))
    ]));
  }
  if (d.recommendation) box.append(h('div', { class: 'your-answer' }, [h('p', { class: 'who' }, 'Your recommendation'), h('p', { class: 'msg-text' }, d.recommendation)]));
  if (!readOnly) {
    box.append(h('div', { class: 'row' }, v.stage === 'debrief'
      ? btn('Reveal answers', () => on.reveal?.(), { class: 'btn btn-primary', 'data-primary': '1' })
      : btn('Save and finish', () => on.finish?.(), { class: 'btn btn-primary', 'data-primary': '1' })));
  }
  return box;
}

function downloadPanel(on, ui) {
  const box = h('textarea', { id: 'reflection', rows: 5, placeholder: 'What went well, what you would do differently, what to practise next…', value: ui.reflection || '' });
  box.addEventListener('input', () => on.reflection?.(box.value));
  const status = h('p', { class: 'status', role: 'status' });
  return h('section', { class: 'panel download', 'aria-labelledby': 'download-title' }, [
    h('h2', { class: 'display', id: 'download-title' }, 'Keep a copy of this case'),
    h('p', { class: 'field-note' }, 'One file with the case, everything you typed, your recordings and your reflection. It opens in any browser.'),
    h('div', { class: 'download-row' }, [
      h('div', { class: 'field reflection-field' }, [h('label', { for: 'reflection' }, 'Self reflection (optional)'), box]),
      btn('Download case file', async () => { status.textContent = 'Preparing your file…'; try { await on.download?.(box.value); status.textContent = 'Downloaded.'; } catch (err) { status.textContent = `The file couldn't be made: ${err?.message || err}`; } }, { class: 'btn btn-primary download-btn' })
    ]),
    status
  ]);
}

function scorePanel(v) {
  const s = v.score;
  return h('section', { class: 'panel score' }, [
    h('h2', { class: 'display' }, `${s.points} of ${s.max} points`),
    h('p', {}, `${s.pct}%${v.mode === 'practice' && (s.frameworkHints || s.questions.some(q => q.hints)) ? ', after hint deductions' : ''}. Saved to your progress on this device.`)
  ]);
}

function revealPanel(v) {
  const r = v.reveal;
  const sec = (title, body) => body ? h('section', { class: 'reveal-sec' }, [h('h3', {}, title), body]) : null;
  const para = t => t ? h('p', { class: 'msg-text' }, t) : null;
  return h('section', { class: 'panel reveal', 'aria-labelledby': 'reveal-title' }, [
    h('h2', { class: 'display', id: 'reveal-title' }, 'The full case'),
    sec('Prompt', para(r.prompt)),
    sec('Clarifying information', r.clarifyingFacts.length ? h('dl', { class: 'facts' }, r.clarifyingFacts.flatMap(f => [h('dt', {}, f.q), h('dd', {}, f.a)])) : null),
    sec('Framework hint', para(r.frameworkHint)),
    ...r.questions.map(q => h('section', { class: 'reveal-sec' }, [
      h('h3', {}, q.label),
      para(q.text),
      q.framework.length ? h('table', { class: 'rows' }, [
        h('thead', {}, h('tr', {}, [h('th', { scope: 'col' }, 'Figure'), h('th', { scope: 'col' }, 'Value'), h('th', { scope: 'col' }, 'Given on request')])),
        h('tbody', {}, q.framework.map(f => h('tr', {}, [h('td', {}, f.label), h('td', {}, f.value), h('td', {}, f.givenOnRequest ? 'Yes' : 'No')])))
      ]) : null,
      q.hints.length ? h('div', {}, [h('p', { class: 'who' }, 'Hints'), h('ul', {}, q.hints.map(x => h('li', {}, x)))]) : null,
      q.answer ? h('div', {}, [h('p', { class: 'who' }, 'Answer'), para(q.answer)]) : null,
      q.transition ? h('div', {}, [h('p', { class: 'who' }, 'Transition'), para(q.transition)]) : null,
      q.notes ? h('div', {}, [h('p', { class: 'who' }, 'Other notes'), para(q.notes)]) : null
    ])),
    sec('Behavioral question', para(r.behavioral)),
    sec('Recommendation', para(r.recommendation)),
    sec('Recap', para(r.recap))
  ]);
}

/* ======================= App controller (browser only) ======================= */
const app = { store: null, speech: null, session: null, report: null, filters: { industry: '', type: '', difficulty: '' }, exhibits: new Map(), confirmClear: false };
let main;
const now = () => new Date().toISOString();
const pageRange = c => (c.firstPage ? (c.lastPage && c.lastPage !== c.firstPage ? `pages ${c.firstPage}–${c.lastPage}` : `page ${c.firstPage}`) : '');
const mount = (...nodes) => main.replaceChildren(...nodes.filter(Boolean));

/* Light or dark: your choice is kept on this device; with none saved it follows the system setting. */
function setupTheme() {
  const root = document.documentElement;
  const saved = (() => { try { return localStorage.getItem('cases-theme'); } catch { return null; } })();
  const theme = saved || (matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  root.dataset.theme = theme;
  const b = h('button', { type: 'button', class: 'theme-toggle' });
  const label = () => { const light = root.dataset.theme === 'light'; b.textContent = light ? 'Dark mode' : 'Light mode'; b.setAttribute('aria-label', light ? 'Switch to dark mode' : 'Switch to light mode'); };
  b.addEventListener('click', () => { root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light'; try { localStorage.setItem('cases-theme', root.dataset.theme); } catch {} label(); });
  label();
  document.body.append(b);
}

function boot() {
  main = document.getElementById('cases-app');
  setupTheme();
  if (new URLSearchParams(location.search).has('test')) return runBrowserTests();
  app.store = createStore();
  const settings = app.store.settings();
  app.speech = createSpeech({
    onCaption: text => { if (app.ui?.caption) app.ui.caption.textContent = text; },
    onState: s => updateSpeechBar(s),
    voiceName: settings.voice || ''
  });
  app.speech.setRate(settings.rate);
  app.speech.setEnabled(settings.readAloud);
  // The voice stops on Esc, and as soon as you start typing your own answer.
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && app.speech.state !== 'idle') { app.speech.stop(); e.preventDefault(); } });
  document.addEventListener('input', e => { if (app.speech.state !== 'idle' && e.target.matches?.('textarea, input[type="text"]')) app.speech.stop(); });
  window.addEventListener('pagehide', () => { app.speech.stop(); clearTimeout(app.notesTimer); saveNotes(); });
  renderLibrary();
}

/* ---------- library ---------- */
function renderLibrary() {
  if (app.session) { clearTimeout(app.notesTimer); saveNotes(); if (app.session.recorder) stopRecording(); }
  app.session = null;
  app.speech?.stop();
  closeViewer();
  main.classList.remove('wrap-wide');
  document.body.classList.remove('in-session');
  const { store } = app;
  const settings = store.settings();
  const lib = store.library();
  const progress = store.progress();
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' }, '');

  const file = h('input', { type: 'file', id: 'pdf-file', accept: 'application/pdf,.pdf' });
  file.addEventListener('change', () => { if (file.files[0]) onImport(file.files[0], status, file); });
  const side = h('select', { id: 'side-col', onchange: e => store.setSettings({ sideColumn: e.target.value }) },
    [['auto', 'Detect automatically'], ['right', 'Right column'], ['left', 'Left column'], ['none', 'No guidance column']]
      .map(([v, t]) => h('option', { value: v, selected: settings.sideColumn === v ? true : null }, t)));

  const tagsOf = id => store.tags(id);
  const diffOf = c => tagsOf(c.id).difficulty ?? c.difficulty ?? null;
  const uniq = key => [...new Set(lib.map(c => c[key]).filter(Boolean))].sort();
  const f = app.filters;
  const filtered = lib.filter(c => (!f.industry || c.industry === f.industry) && (!f.type || c.type === f.type) &&
    (!f.difficulty || (f.difficulty === 'untagged' ? !diffOf(c) : String(diffOf(c)) === f.difficulty)));

  const sel = (id, label, key, options) => h('div', { class: 'field' }, [
    h('label', { for: id }, label),
    h('select', { id, onchange: e => { app.filters[key] = e.target.value; renderLibrary(); document.getElementById(id)?.focus(); } },
      [h('option', { value: '' }, 'Any'), ...options.map(([v, t]) => h('option', { value: v, selected: f[key] === v ? true : null }, t))])
  ]);

  const statusOf = id => {
    const a = progress[id]?.attempts?.at(-1);
    if (!a) return 'New';
    return a.status === 'skipped' ? 'Skipped' : `Completed · ${a.score?.pct ?? 0}%`;
  };

  const caseRows = filtered.map(c => h('tr', {}, [
    h('th', { scope: 'row' }, [c.caseNumber ? h('span', { class: 'num' }, `${c.caseNumber}. `) : '', c.title || 'Untitled case',
      c.warnings?.length ? h('details', { class: 'warn' }, [h('summary', {}, `${c.warnings.length} import warning${c.warnings.length > 1 ? 's' : ''}`), h('ul', {}, c.warnings.map(w => h('li', {}, w)))]) : null]),
    h('td', {}, [[c.industry, c.type].filter(Boolean).join(' | ') || '—', h('span', { class: 'pages' }, pageRange(c))]),
    h('td', {}, diffOf(c) ? String(diffOf(c)) : 'Untagged'),
    h('td', {}, statusOf(c.id)),
    h('td', { class: 'actions' }, [
      btn('Start', () => startCase(c.id), { class: 'btn btn-primary', 'aria-label': `Start ${c.title || 'case'}` }),
      btn('Tags', () => renderTagForm(store.getCase(c.id), { then: renderLibrary }), { class: 'btn btn-quiet', 'aria-label': `Edit tags for ${c.title || 'case'}` }),
      btn('Remove', () => { store.removeCase(c.id); renderLibrary(); }, { class: 'btn btn-quiet', 'aria-label': `Remove ${c.title || 'case'} from this browser` })
    ])
  ]));

  const history = Object.entries(progress).flatMap(([id, p]) => p.attempts.map(a => ({ id, ...a })))
    .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));

  const mode = h('select', { id: 'mode', onchange: e => store.setSettings({ mode: e.target.value }) },
    [['practice', 'Practice (hints cost points)'], ['study', 'Study (hints are free)']].map(([v, t]) => h('option', { value: v, selected: settings.mode === v ? true : null }, t)));
  const read = h('input', { type: 'checkbox', id: 'read-aloud', checked: settings.readAloud ? true : null, onchange: e => { store.setSettings({ readAloud: e.target.checked }); app.speech.setEnabled(e.target.checked); } });

  const progressFile = h('input', { type: 'file', id: 'progress-file', accept: 'application/json,.json', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true' });
  progressFile.addEventListener('change', async () => {
    try { const n = store.importProgress(await progressFile.files[0].text()); renderLibrary(); announce(`Imported ${n} attempt${n === 1 ? '' : 's'}.`); }
    catch (err) { announce(err.message, true); }
  });

  mount(
    h('header', { class: 'page-head' }, [
      h('p', { class: 'eyebrow' }, 'Practice room'),
      h('h1', { class: 'display' }, 'Case interview practice'),
      h('p', { class: 'lede' }, 'Import your own casebook PDF and run its cases as a mock interview. The PDF is read in this browser and stays on this device.')
    ]),
    h('p', { class: 'status', id: 'announce', role: 'status', 'aria-live': 'polite' }),
    app.speech.supported ? null : h('p', { class: 'banner', role: 'note' }, "This browser can't read text aloud. The interviewer's lines will appear as text instead."),

    h('section', { class: 'panel', 'aria-labelledby': 'import-title' }, [
      h('h2', { class: 'display', id: 'import-title' }, 'Import a casebook'),
      h('div', { class: 'grid-2' }, [
        h('div', { class: 'field' }, [h('label', { for: 'pdf-file' }, 'Casebook PDF'), file]),
        h('div', { class: 'field' }, [h('label', { for: 'side-col' }, 'Interviewer guidance column'), side])
      ]),
      h('p', { class: 'field-note' }, 'Nothing is uploaded. Parsed cases are saved in this browser only.'),
      status,
      app.report ? reportView(app.report) : null
    ]),

    h('section', { class: 'panel', 'aria-labelledby': 'pick-title' }, [
      h('h2', { class: 'display', id: 'pick-title' }, 'Pick a case'),
      lib.length ? h('div', { class: 'quick-start' }, [
        btn('Start a random case', () => randomCase(filtered, progress), { class: 'btn btn-primary btn-big', disabled: !filtered.length }),
        h('p', { class: 'field-note' }, 'Picks a case you haven’t done yet, from all cases or the filters below, and starts it right away.')
      ]) : null,
      lib.length ? h('div', { class: 'filters' }, [
        sel('f-industry', 'Industry', 'industry', uniq('industry').map(x => [x, x])),
        sel('f-type', 'Type', 'type', uniq('type').map(x => [x, x])),
        sel('f-diff', 'Difficulty', 'difficulty', [['1', '1'], ['2', '2'], ['3', '3'], ['untagged', 'Untagged']]),
      ]) : null,
      lib.length ? h('div', { class: 'grid-2 settings' }, [
        h('div', { class: 'field' }, [h('label', { for: 'mode' }, 'Mode'), mode]),
        h('div', { class: 'field check' }, [read, h('label', { for: 'read-aloud' }, 'Read the interviewer aloud')])
      ]) : null,
      lib.length
        ? (filtered.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'cases' }, [
            h('caption', { class: 'visually-hidden' }, 'Cases in this browser'),
            h('thead', {}, h('tr', {}, ['Case', 'Industry | Type', 'Difficulty', 'Status', 'Actions'].map(t => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, caseRows)
          ])) : h('p', { class: 'empty' }, 'No cases match these filters.'))
        : h('p', { class: 'empty' }, 'No cases yet. Import a casebook PDF above to get started.')
    ]),

    recordingsPanel(lib),

    h('section', { class: 'panel', 'aria-labelledby': 'history-title' }, [
      h('h2', { class: 'display', id: 'history-title' }, 'Completed and skipped'),
      history.length ? h('ul', { class: 'history' }, history.map(a => {
        const c = lib.find(x => x.id === a.id);
        return h('li', {}, [
          h('span', { class: 'h-title' }, c ? c.title || 'Untitled case' : `Case not in this browser (${a.id})`),
          h('span', { class: `chip ${a.status}` }, a.status === 'skipped' ? 'Skipped' : `${a.score?.points ?? 0}/${a.score?.max ?? 0} · ${a.score?.pct ?? 0}%`),
          h('time', { datetime: a.finishedAt || '' }, a.finishedAt ? new Date(a.finishedAt).toLocaleString() : '')
        ]);
      })) : h('p', { class: 'empty' }, 'Nothing yet.'),
      h('div', { class: 'row' }, [
        btn('Export progress', exportProgress, { class: 'btn btn-quiet' }),
        h('label', { class: 'btn btn-quiet', for: 'progress-file', tabindex: '0', role: 'button', onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); progressFile.click(); } } }, 'Import progress'),
        progressFile,
        btn(app.confirmClear ? 'Click again to delete everything' : 'Delete all case data', async () => {
          if (!app.confirmClear) { app.confirmClear = true; renderLibrary(); document.querySelector('.btn-danger')?.focus(); return; }
          app.confirmClear = false; store.clearAll(); await forgetPdfs(); await forgetRecordings(); app.report = null; renderLibrary(); announce('All case data was deleted from this browser.');
        }, { class: 'btn btn-quiet btn-danger' })
      ]),
      h('p', { class: 'field-note' }, 'The export holds case IDs, completed or skipped status, scores and dates. It contains no case text.')
    ])
  );
}

function recordingsPanel(lib) {
  if (!recordingSupported()) return null;
  const body = h('div', {}, h('p', { class: 'empty' }, 'Loading…'));
  const panel = h('section', { class: 'panel', 'aria-labelledby': 'rec-title' }, [
    h('h2', { class: 'display', id: 'rec-title' }, 'Your recordings'),
    h('p', { class: 'field-note' }, 'Framework and recommendation recordings, kept on this device. Download any you want to keep elsewhere.'),
    body
  ]);
  listRecordings().then(list => {
    if (!list.length) { body.replaceChildren(h('p', { class: 'empty' }, 'No recordings yet. Use Record during the framework or recommendation step.')); return; }
    body.replaceChildren(h('ul', { class: 'rec-list rec-library' }, list.map(r => {
      const x = recordingView(r);
      const title = lib.find(c => c.id === r.caseId)?.title || r.caseTitle || 'Case';
      return h('li', {}, [
        h('p', { class: 'rec-meta' }, [h('strong', {}, title), ` · ${r.kind === 'framework' ? 'Framework' : 'Recommendation'} · ${clock(r.seconds || 0)} · ${new Date(r.at).toLocaleString()}`]),
        h('audio', { controls: true, preload: 'metadata', src: x.url }),
        h('div', { class: 'row' }, [
          h('a', { class: 'btn btn-quiet btn-small', href: x.url, download: x.name }, 'Download'),
          btn('Delete', async () => { await deleteRecording(r.id); urlCache.delete(r.id); renderLibrary(); }, { class: 'btn btn-quiet btn-small btn-danger', 'aria-label': `Delete ${r.kind} recording for ${title}` })
        ])
      ]);
    })));
  }).catch(() => body.replaceChildren(h('p', { class: 'empty' }, "Recordings couldn't be loaded in this browser.")));
  return panel;
}

function announce(text, error = false) {
  const el = document.getElementById('announce');
  if (el) { el.textContent = text; el.classList.toggle('is-error', error); }
}

function reportView(r) {
  return h('div', { class: 'report' }, [
    h('p', {}, `${r.cases.length} case${r.cases.length === 1 ? '' : 's'} found in ${r.name}. Each case is read from its own pages only.`),
    r.ocr ? h('p', {}, 'The text was read from page pictures, so a few words may be wrong. Each exhibit still shows its original page.') : null,
    r.cases.length ? h('details', { class: 'warn' }, [
      h('summary', {}, 'Pages per case'),
      h('ul', {}, r.cases.map(c => h('li', {}, `${c.caseNumber ? `${c.caseNumber}. ` : ''}${c.title || 'Untitled case'}: ${pageRange(c)}`)))
    ]) : null,
    r.warnings.length ? h('details', { class: 'warn' }, [
      h('summary', {}, `${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}`),
      h('ul', {}, r.warnings.map(w => h('li', {}, `${w.title || 'Case'}: ${w.message}`)))
    ]) : h('p', {}, 'No warnings.')
  ]);
}

async function onImport(file, status, input) {
  const say = (t, err = false) => { status.textContent = t; status.classList.toggle('is-error', err); };
  input.disabled = true;
  try {
    say(`Reading ${file.name}…`);
    const { bytes, numPages, pages: raw, ocr } = await readPdf(file, {
      onProgress: (n, t) => say(`Reading page ${n} of ${t}…`),
      onOcrProgress: (n, t) => say(n ? `This PDF is page pictures, so the text is being read from them: page ${n} of ${t}. Large books take several minutes; keep this tab open.` : 'This PDF is page pictures. Loading the text reader…')
    });
    const sourceId = sourceIdFor(file.name, file.size, numPages);
    const pages = buildPages(raw, { sideColumn: app.store.settings().sideColumn });
    const { cases, warnings } = parseCasebook(pages, { source: { id: sourceId, name: file.name } });
    app.store.replaceSource(sourceId, cases);
    await rememberPdf(sourceId, bytes);
    app.report = { name: file.name, ocr, cases: cases.map(c => ({ id: c.id, title: c.title, caseNumber: c.caseNumber, firstPage: c.firstPage, lastPage: c.lastPage })), warnings };
    renderLibrary();
    announce(cases.length ? `Imported ${cases.length} case${cases.length === 1 ? '' : 's'} from ${file.name}.` : `No cases were found in ${file.name}.`, !cases.length);
  } catch (err) {
    say(err.message || 'The PDF could not be read.', true);
    input.disabled = false;
  }
}

function exportProgress() {
  const data = app.store.exportProgress(now());
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `case-practice-progress-${now().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

function randomCase(filtered, progress) {
  const fresh = filtered.filter(c => !progress[c.id]?.attempts?.length);
  const pool = fresh.length ? fresh : filtered;
  if (pool.length) startCase(pool[Math.floor(Math.random() * pool.length)].id);
}

/* ---------- tagging ---------- */
function startCase(id) {
  const c = app.store.getCase(id);
  if (!c) return;
  // Tags are optional: a case starts straight away, and Tags in the list sets them when you want to.
  // Untagged figures use what the casebook marks as given on request.
  beginSession(id);
}

function renderTagForm(c, { then, required = null }) {
  const t = app.store.tags(c.id);
  const level = (name, label, labels, value) => h('fieldset', { class: 'levels' }, [
    h('legend', {}, label),
    ...[1, 2, 3].map(n => h('label', { class: 'check' }, [
      h('input', { type: 'radio', name, value: String(n), checked: value === n ? true : null }),
      `${n} · ${labels[n - 1]}`
    ]))
  ]);
  const qsWithRows = c.questions.filter(q => q.framework?.length);
  const reveal = h('input', { type: 'checkbox', id: 'show-values', onchange: e => form.classList.toggle('show-values', e.target.checked) });

  const form = h('form', {
    class: 'panel tag-form',
    onsubmit: e => {
      e.preventDefault();
      const fd = new FormData(form);
      const rows = {};
      for (const q of qsWithRows) q.framework.forEach((r, i) => { rows[engine.rowKey(q.n, i)] = fd.get(`row-${q.n}-${i}`) === 'on'; });
      const exhibits = {};
      for (const ex of c.exhibits) { const d = String(fd.get(`ex-${ex.n}`) || '').trim(); if (d) exhibits[ex.n] = d; }
      app.store.setTags(c.id, {
        ...Object.fromEntries(['difficulty', 'math', 'creativity'].filter(k => fd.get(k)).map(k => [k, +fd.get(k)])),
        rows, rowsTagged: true, exhibits, ...(c.recap ? {} : { recap: String(fd.get('recap') || '').trim() })
      });
      then();
    }
  }, [
    h('p', { class: 'eyebrow' }, required ? 'Before you start' : 'Edit tags'),
    h('h1', { class: 'display' }, c.title || 'Untitled case'),
    h('p', { class: 'lede' }, "All optional. Difficulty, math and creativity aren't in the PDF, so you can set them here to filter cases later. They're saved on this device."),
    h('div', { class: 'grid-3' }, [
      level('difficulty', 'Difficulty', ['Easy', 'Medium', 'Hard'], t.difficulty ?? c.difficulty),
      level('math', 'Math', ['Light', 'Moderate', 'Heavy'], t.math ?? c.tags?.math),
      level('creativity', 'Creativity', ['Low', 'Medium', 'High'], t.creativity ?? c.tags?.creativity)
    ]),
    h('h2', { class: 'display' }, 'Numbers given on request'),
    qsWithRows.length ? h('div', {}, [
      h('p', { class: 'field-note' }, 'Tick the figures the interviewer gives only when asked (the gray rows in your casebook). The rest stay hidden until the debrief.'),
      h('div', { class: 'field check' }, [reveal, h('label', { for: 'show-values' }, 'Show the values (spoilers)')]),
      ...qsWithRows.map(q => h('fieldset', { class: 'rows-tag' }, [
        h('legend', {}, q.label || `Question ${q.n}`),
        ...q.framework.map((r, i) => h('label', { class: 'check' }, [
          h('input', { type: 'checkbox', name: `row-${q.n}-${i}`, checked: (t.rows ? t.rows[engine.rowKey(q.n, i)] : r.givenOnRequest) ? true : null }),
          h('span', {}, r.label), h('span', { class: 'spoiler' }, r.value)
        ]))
      ]))
    ]) : h('p', { class: 'field-note' }, 'No figure rows were found in this case.'),
    c.exhibits.length ? h('div', {}, [
      h('h2', { class: 'display' }, 'Exhibit descriptions (optional)'),
      h('p', { class: 'field-note' }, 'Written descriptions are read aloud when the exhibit appears.'),
      ...c.exhibits.map(ex => h('div', { class: 'field' }, [
        h('label', { for: `ex-${ex.n}` }, `Exhibit ${ex.n}${ex.page ? ` (PDF page ${ex.page})` : ''}`),
        h('textarea', { id: `ex-${ex.n}`, name: `ex-${ex.n}`, rows: 2, value: t.exhibits?.[ex.n] || '' })
      ]))
    ]) : null,
    c.recap ? null : h('div', { class: 'field' }, [
      h('h2', { class: 'display' }, 'Recap (optional)'),
      h('label', { for: 'recap' }, 'No recap was found in the PDF. Write one for the debrief if you like.'),
      h('textarea', { id: 'recap', name: 'recap', rows: 3, value: t.recap || '' })
    ]),
    h('div', { class: 'row' }, [
      h('button', { type: 'submit', class: 'btn btn-primary' }, required ? 'Save and start' : 'Save tags'),
      btn('Cancel', renderLibrary, { class: 'btn btn-quiet' })
    ])
  ]);
  main.classList.remove('wrap-wide');
  document.body.classList.remove('in-session');
  main.replaceChildren(form);
  form.querySelector('input[name="difficulty"]')?.focus();
}

/* ---------- session ---------- */
const BEHAVIORAL = /\bbehaviou?ral\b|\bfit question\b|tell me about a time/i;
function beginSession(id) {
  const raw = engine.applyTags(app.store.getCase(id), app.store.tags(id));
  // Behavioral questions are left out of practice.
  const c = { ...raw, behavioral: '', questions: raw.questions.filter(q => !BEHAVIORAL.test(`${q.label} ${String(q.text || '').slice(0, 120)}`)) };
  app.speech.stop();
  app.session = { c, state: null, started: false, tab: 'facts', seenExhibits: 0, notes: app.store.notes(id), lastStage: null,
    reflection: loadReflection(id),
    framework: newFramework(), rec: { supported: recordingSupported(), active: null, startedAt: 0, list: [], error: '' }, recorder: null };
  renderStartScreen();
}

/* A clear screen before the case: one button to start, and a choice to have the prompt read out. */
function renderStartScreen() {
  const ses = app.session;
  const { c } = ses;
  const meta = [[c.industry, c.type].filter(Boolean).join(' | '), c.caseNumber && `Case ${c.caseNumber}`, c.difficulty && `Difficulty ${c.difficulty}`].filter(Boolean);
  const read = h('input', { type: 'checkbox', id: 'read-prompt', checked: app.speech.supported && app.store.settings().readPrompt !== false ? true : null, disabled: app.speech.supported ? null : true });
  const go = () => {
    const readIt = read.checked;
    app.store.setSettings({ readPrompt: readIt });
    const { state, out } = engine.start(ses.c, { mode: app.store.settings().mode, at: now() });
    ses.state = state; ses.started = true;
    renderSession();
    refreshRecordings();
    if (readIt) { if (!app.speech.enabled) { app.speech.setEnabled(true); app.store.setSettings({ readAloud: true }); } speakAll(out); }
  };
  const start = btn('Start case', go, { class: 'btn btn-primary btn-start', 'data-primary': '1' });
  main.classList.add('wrap-wide');
  document.body.classList.add('in-session');
  main.replaceChildren(h('section', { class: 'start-screen', 'aria-labelledby': 'start-title' }, [
    h('p', { class: 'eyebrow' }, meta.join(' · ')),
    h('h1', { class: 'display', id: 'start-title' }, c.title || 'Untitled case'),
    h('p', { class: 'start-note' }, 'Take a breath. The prompt appears when you start, and the clock is yours.'),
    start,
    h('div', { class: 'field check start-choice' }, [read, h('label', { for: 'read-prompt' }, 'Read the prompt out loud')]),
    btn('Back to cases', () => renderLibrary(), { class: 'btn btn-quiet btn-small' })
  ]));
  start.focus();
}
const reflectionKey = id => `case-reflection:${id}`;
function loadReflection(id) { try { return localStorage.getItem(reflectionKey(id)) || ''; } catch { return ''; } }

function act(type, extra = {}) {
  if (!app.session) return;
  const { c, state } = app.session;
  const { state: next, out } = engine.dispatch(c, state, { type, ...extra, at: now() });
  if (next === state) return;
  if (app.session.recorder && ['submitFramework', 'skipFramework', 'submitAnswer', 'next', 'submitRecommendation', 'skip'].includes(type)) stopRecording();
  app.session.state = next;
  if (next.stage === 'done' && state.stage !== 'done') {
    app.store.recordAttempt(c.id, { status: 'completed', startedAt: next.startedAt, finishedAt: next.finishedAt, score: engine.score(c, next) });
  }
  if (next.stage === 'skipped' && state.stage !== 'skipped') {
    app.speech.stop();
    app.store.recordAttempt(c.id, { status: 'skipped', startedAt: next.startedAt, finishedAt: next.finishedAt, score: null });
  }
  renderSession();
  speakAll(out);
}

const handlers = {
  promptFold: open => { if (app.session) app.session.promptOpen = open; },
  ask: t => act('ask', { text: t }),
  toFramework: () => act('toFramework'),
  hint: () => act('hint'),
  submitFramework: t => act('submitFramework', { text: t }),
  skipFramework: () => act('skipFramework'),
  submitAnswer: t => act('submitAnswer', { text: t }),
  next: () => act('next'),
  submitBehavioral: t => act('submitBehavioral', { text: t }),
  skipBehavioral: () => act('skipBehavioral'),
  submitRecommendation: t => act('submitRecommendation', { text: t }),
  rate: (n, key, value) => act('rate', { n, key, value }),
  reveal: () => act('reveal'),
  finish: () => act('finish'),
  skip: () => act('skip'),
  exit: () => renderLibrary(),
  reflection: text => { if (!app.session) return; app.session.reflection = text; try { localStorage.setItem(reflectionKey(app.session.c.id), text); } catch {} },
  download: text => downloadCase(text),
  tab: id => { if (app.session) app.session.tab = id; },
  notes: text => { if (!app.session) return; app.session.notes = text; clearTimeout(app.notesTimer); app.notesTimer = setTimeout(() => saveNotes(), 400); },
  expand: n => openViewer(n),
  fwChange: () => {},
  recStart: kind => beginRecording(kind),
  recStop: () => stopRecording()
};

/* ---------- recording controller ---------- */
const urlCache = new Map();
function recordingView(r) {
  if (!urlCache.has(r.id)) urlCache.set(r.id, URL.createObjectURL(r.blob));
  return { id: r.id, kind: r.kind, at: r.at, seconds: r.seconds, url: urlCache.get(r.id), name: fileNameFor(r) };
}
async function refreshRecordings() {
  const ses = app.session;
  if (!ses?.rec.supported) return;
  try { ses.rec.list = (await listRecordings(ses.c.id)).map(recordingView); } catch { ses.rec.list = []; }
  if (app.session === ses) renderSession();
}
async function beginRecording(kind) {
  const ses = app.session;
  if (!ses || ses.recorder || ses.rec.busy) return;
  ses.rec.busy = true; ses.rec.error = '';
  renderSession();
  try {
    ses.recorder = await startRecording({ caseId: ses.c.id, caseTitle: ses.c.title, kind });
    ses.rec.active = kind; ses.rec.startedAt = ses.recorder.startedAt;
    clearInterval(app.recTimer);
    app.recTimer = setInterval(() => {
      const el = document.getElementById('rec-timer');
      if (el && ses.rec.active) { const t = Math.floor((Date.now() - ses.rec.startedAt) / 1000); el.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; }
    }, 500);
  } catch (err) {
    ses.rec.error = err?.name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in your browser’s site settings and try again.' : (err?.message || 'Recording could not start.');
  }
  ses.rec.busy = false;
  if (app.session === ses) renderSession();
}
async function stopRecording() {
  const ses = app.session;
  const recorder = ses?.recorder;
  if (!recorder) return;
  ses.recorder = null; ses.rec.active = null;
  clearInterval(app.recTimer);
  try { await recorder.stop(); } catch (err) { ses.rec.error = `The recording couldn't be saved: ${err?.message || err}`; }
  if (app.session === ses) { renderSession(); refreshRecordings(); }
}

/* ---------- the case file: one HTML page with the case, your work, your recordings and your reflection ---------- */
const esc = t => String(t ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const blobToDataUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
async function downloadCase(reflection = '') {
  const ses = app.session;
  if (!ses) return;
  const { c, state } = ses;
  const v = engine.view(c, state);
  let clips = [];
  try { clips = ses.rec.supported ? await listRecordings(c.id) : []; } catch { clips = []; }
  const audio = [];
  for (const r of clips.slice().reverse()) audio.push({ kind: KIND_TITLE[r.kind] || r.kind, at: r.at, seconds: r.seconds, src: await blobToDataUrl(r.blob) });
  const p = t => `<p>${esc(t).replace(/\n/g, '<br>')}</p>`;
  const meta = [[c.industry, c.type].filter(Boolean).join(' | '), c.caseNumber && `Case ${c.caseNumber}`, c.difficulty && `Difficulty ${c.difficulty}`].filter(Boolean).join(' · ');
  const log = state.log.map(e => {
    const who = e.who === 'you' ? 'You' : `Interviewer${KIND_LABEL[e.kind] ? ` · ${KIND_LABEL[e.kind]}` : ''}`;
    const topic = e.topics?.length ? ` · ${e.topics.map(topicName).join(', ')}` : '';
    const body = e.kind === 'exhibit' ? `Exhibit ${e.n}${e.page ? ` (PDF page ${e.page})` : ''}${e.text ? `: ${e.text}` : ''}` : e.text;
    return `<li class="${e.who}"><b>${esc(who + topic)}</b>${p(body)}</li>`;
  }).join('');
  const sc = v.score ? `<p><b>Score:</b> ${v.score.points} of ${v.score.max} points (${v.score.pct}%)</p>` : '';
  const ans = (v.debrief?.questions || c.questions.map(q => ({ label: q.label || `Question ${q.n}`, text: q.text, yourAnswer: state.answers.q[q.n] || '' })))
    .map(q => `<h3>${esc(q.label)}</h3>${p(q.text)}<div class="mine"><b>Your answer</b>${p(q.yourAnswer || '(no answer)')}</div>${c.questions.find(x => (x.label || '') === q.label)?.answer ? `<details><summary>Case answer</summary>${p(c.questions.find(x => (x.label || '') === q.label).answer)}</details>` : ''}`).join('');
  const rec = audio.length ? audio.map(a => `<figure><figcaption>${esc(a.kind)} · ${esc(clock(a.seconds || 0))} · ${esc(new Date(a.at).toLocaleString())}</figcaption><audio controls src="${a.src}"></audio></figure>`).join('') : '<p>No recordings.</p>';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(c.title)} · case practice</title>
<style>body{font:16px/1.6 -apple-system,"Segoe UI",Inter,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1d2128;background:#f8f5ef}h1{font-family:Georgia,serif;font-weight:400;margin:4px 0 0}h2{font-family:Georgia,serif;font-weight:400;border-top:1px solid #d4ccbe;padding-top:18px;margin-top:32px}.meta{color:#5d636c;font-size:.85rem;letter-spacing:.08em;text-transform:uppercase}ol{padding-left:0;list-style:none}li{padding:8px 12px;margin:8px 0;border-left:3px solid #8a5a2b;background:#fff}li.you{border-color:#1f5f99}li b{font-size:.75rem;letter-spacing:.08em;text-transform:uppercase;color:#5d636c}.mine{border-left:3px solid #1f5f99;background:#fff;padding:6px 12px}audio{width:100%}figure{margin:12px 0}figcaption{font-size:.85rem;color:#5d636c}details{margin:8px 0}</style></head><body>
<p class="meta">${esc(meta)}</p><h1>${esc(c.title)}</h1><p class="meta">Practised ${esc(new Date(state.startedAt || Date.now()).toLocaleString())}</p>
<h2>Prompt</h2>${p(c.prompt)}
<h2>Your framework</h2>${p(state.answers.framework || frameworkText(ses.framework) || '(none shared)')}
<h2>Your answers</h2>${ans}
<h2>Your recommendation</h2>${p(state.answers.recommendation || '(none given)')}
${c.recommendation ? `<details><summary>The case's recommendation</summary>${p(c.recommendation)}</details>` : ''}
${sc}
<h2>Self reflection</h2>${p(reflection || '(none written)')}
<h2>Your recordings</h2>${rec}
<h2>Full conversation</h2><ol>${log}</ol>
${ses.notes ? `<h2>Your notes</h2>${p(ses.notes)}` : ''}
</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = h('a', { href: url, download: `${(c.title || 'case').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-practice.html` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function saveNotes() {
  const s = app.session;
  if (!s) return;
  try { app.store.setNotes(s.c.id, s.notes); } catch (err) { announce(err.message, true); }
}

function renderSession() {
  const ses = app.session;
  if (!ses.started) return renderStartScreen();
  const { c, state } = ses;
  const activeId = document.activeElement?.id;
  // Keep half-typed text (an answer you were drafting while you asked for data) across the re-render.
  const drafts = new Map([...main.querySelectorAll('.controls textarea, .controls input[type="text"]')]
    .filter(f => f.value && !f.dataset.sent).map(f => [f.id, f.value]));
  const v = engine.view(c, state);
  // A new exhibit opens in the material pane by itself, the way an interviewer slides it across the table.
  if (v.exhibits.length > ses.seenExhibits) ses.tab = `ex-${v.exhibits.at(-1).n}`;
  ses.seenExhibits = v.exhibits.length;
  // The framework step opens the builder in the big pane.
  if (v.stage === 'framework' && ses.lastStage !== 'framework') ses.tab = 'framework';
  if (ses.lastStage === 'framework' && v.stage !== 'framework' && ses.tab === 'framework') ses.tab = 'facts';
  ses.lastStage = v.stage;
  // Step timer for the framework and for brainstorms: starts 3 seconds after the step opens, stops when you leave it.
  const timerKey = v.stage === 'framework' ? 'framework' : v.stage === 'question' && v.phase === 'ask' && v.current?.kind === 'brainstorm' ? `q${v.current.n}` : null;
  if (timerKey !== ses.timerKey) { ses.timerKey = timerKey; ses.timerStart = timerKey ? Date.now() + 3000 : null; }
  const view = renderView(v, handlers, { tab: ses.tab, notes: ses.notes, framework: ses.framework, rec: ses.rec, promptOpen: ses.promptOpen, reflection: ses.reflection });
  main.classList.add('wrap-wide');
  document.body.classList.add('in-session');
  main.replaceChildren(view);
  view.querySelector('.head-actions')?.prepend(speechBar());
  for (const [id, val] of drafts) { const f = view.querySelector(`.controls #${CSS.escape(id)}`); if (f && !f.value) f.value = val; }
  const list = view.querySelector('.transcript');
  if (list) list.scrollTop = list.scrollHeight;
  const keep = activeId && document.getElementById(activeId);
  const target = keep && !keep.disabled && (keep.matches('input[type="checkbox"]') || keep.id === 'ask' || /^fw-/.test(keep.id)) ? keep : view.querySelector('[data-primary]') || view.querySelector('#ask') || view.querySelector('.head-actions > .btn');
  target?.focus();
  fillExhibits(view, c);
  runFwTimer(ses);
}

function runFwTimer(ses) {
  clearInterval(app.fwTimer);
  const el = document.getElementById('fw-timer');
  if (!el || ses.timerStart == null) return;
  const name = el.dataset.name || 'Time';
  const val = el.querySelector('.fw-timer-value'), label = el.querySelector('.fw-timer-label');
  const tick = () => {
    if (!el.isConnected) { clearInterval(app.fwTimer); return; }
    const ms = Date.now() - ses.timerStart;
    if (ms < 0) { label.textContent = 'Timer starts in'; val.textContent = String(Math.ceil(-ms / 1000)); el.classList.add('is-waiting'); return; }
    const t = Math.floor(ms / 1000);
    label.textContent = name; el.classList.remove('is-waiting');
    val.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  tick();
  app.fwTimer = setInterval(tick, 250);
}

function speakAll(out) { for (const o of out) app.speech.speak(o.speak); }

function speechBar() {
  const s = app.speech;
  const ui = app.ui = {};
  const settings = app.store.settings();
  ui.play = btn('Repeat', () => s.replay(), { class: 'btn btn-quiet', 'aria-label': 'Read the last line again' });
  ui.pause = btn('Pause', () => s.pause(), { class: 'btn btn-quiet' });
  ui.resume = btn('Resume', () => s.resume(), { class: 'btn btn-quiet' });
  ui.stop = btn('Stop voice', () => s.stop(), { class: 'btn btn-quiet speech-stop', 'aria-keyshortcuts': 'Escape', title: 'Stop reading (Esc)' });
  const rate = h('select', { id: 'rate', onchange: e => { s.setRate(e.target.value); app.store.setSettings({ rate: +e.target.value }); } },
    [0.8, 1, 1.2, 1.5].map(r => h('option', { value: String(r), selected: settings.rate === r ? true : null }, `${r}×`)));
  const on = h('input', { type: 'checkbox', id: 'read-toggle', checked: s.enabled ? true : null, onchange: e => { s.setEnabled(e.target.checked); app.store.setSettings({ readAloud: e.target.checked }); updateSpeechBar(s.state); } });
  const bar = h('div', { class: 'speech-bar', role: 'group', 'aria-label': 'Read aloud' }, s.supported ? [
    h('div', { class: 'field check' }, [on, h('label', { for: 'read-toggle' }, 'Read aloud')]),
    ui.play, ui.pause, ui.resume, ui.stop,
    h('div', { class: 'field inline' }, [h('label', { for: 'rate' }, 'Speed'), rate]),
    voicePicker(s)
  ] : [h('p', { class: 'banner' }, "This browser can't read text aloud, so the interviewer's lines appear as text only.")]);
  updateSpeechBar(s.state);
  return bar;
}

/* Voices on this device, most natural first. Kept on this device once chosen. */
function voicePicker(s) {
  const list = s.voices().slice(0, 15);
  if (list.length < 2) return null;
  const sel = h('select', { id: 'voice', onchange: e => { s.setVoice(e.target.value); app.store.setSettings({ voice: e.target.value }); s.stop(); s.speak('This is how I will sound in your case.'); } },
    list.map(v => h('option', { value: v.name, selected: v.name === s.voiceName ? true : null }, `${v.name} · ${v.lang}`)));
  return h('div', { class: 'field inline' }, [h('label', { for: 'voice' }, 'Voice'), sel]);
}

function updateSpeechBar(state) {
  const ui = app.ui;
  if (!ui?.pause) return;
  const enabled = app.speech.enabled;
  ui.stop.closest('.speech-bar')?.classList.toggle('is-speaking', enabled && state !== 'idle');
  ui.play.disabled = !enabled;
  ui.pause.disabled = !enabled || state !== 'speaking';
  ui.resume.disabled = !enabled || state !== 'paused';
  ui.stop.disabled = !enabled || state === 'idle';
  if (state === 'idle' && ui.caption) ui.caption.textContent = '';
}

/* ---------- exhibits: page images rendered from the PDF kept on this device ---------- */
async function fillExhibits(root, c) {
  for (const fig of root.querySelectorAll('figure.exhibit[data-page]')) {
    const page = +fig.dataset.page;
    const box = fig.querySelector('.exhibit-img');
    if (!page) continue;
    try {
      const url = await exhibitUrl(c, page);
      if (!url) { box.replaceChildren(reopenPrompt(c)); continue; }
      if (!box.isConnected) return;
      box.replaceChildren(h('img', { src: url, alt: `Exhibit ${fig.dataset.n}, page ${page} of ${c.source?.name || 'the imported PDF'}`, title: 'Click for full screen', onclick: () => openViewer(+fig.dataset.n) }));
    } catch (err) {
      box.textContent = `Couldn't show page ${page}: ${err.message}`;
    }
  }
}

/** Renders a PDF page once, sharp enough for a full screen, and caches it. Null when the PDF isn't on this device. */
async function exhibitUrl(c, page) {
  const key = `${c.source?.id}:${page}`;
  let url = app.exhibits.get(key);
  if (url) return url;
  const bytes = await recallPdf(c.source?.id);
  if (!bytes) return null;
  const doc = await openPdf(c.source.id, bytes);
  url = await renderPageImage(doc, page, Math.max(1600, globalThis.screen?.width || 0));
  app.exhibits.set(key, url);
  return url;
}

/* Full-screen exhibit viewer. Esc closes; arrow keys move between the exhibits shown so far. */
function closeViewer() { app.viewer?.close(); app.viewer?.remove(); app.viewer = null; }

function openViewer(n) {
  const ses = app.session;
  if (!ses) return;
  const shown = engine.view(ses.c, ses.state).exhibits.filter(e => e.page);
  let i = Math.max(0, shown.findIndex(e => e.n === n));
  closeViewer();
  const img = h('img', { alt: '' });
  const title = h('p', { class: 'viewer-title' });
  const stage = h('div', { class: 'viewer-stage fit' }, img);
  const sizeBtn = btn('Actual size', () => { const fit = stage.classList.toggle('fit'); sizeBtn.textContent = fit ? 'Actual size' : 'Fit to screen'; }, { class: 'btn btn-quiet btn-small' });
  const prev = btn('Previous', () => go(-1), { class: 'btn btn-quiet btn-small', 'aria-label': 'Previous exhibit' });
  const next = btn('Next', () => go(1), { class: 'btn btn-quiet btn-small', 'aria-label': 'Next exhibit' });
  const dlg = h('dialog', { class: 'viewer', 'aria-label': 'Exhibit, full screen' }, [
    h('div', { class: 'viewer-bar' }, [title, shown.length > 1 ? prev : null, shown.length > 1 ? next : null, sizeBtn, btn('Close', closeViewer, { class: 'btn btn-primary btn-small' })]),
    stage
  ]);
  dlg.addEventListener('close', () => { if (app.viewer === dlg) { dlg.remove(); app.viewer = null; } });
  dlg.addEventListener('keydown', e => {
    if (e.target.closest('button') && (e.key === 'Enter' || e.key === ' ')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
  });
  async function show() {
    const e = shown[i];
    title.textContent = `Exhibit ${e.n} · ${i + 1} of ${shown.length}`;
    img.alt = `Exhibit ${e.n}, page ${e.page} of ${ses.c.source?.name || 'the imported PDF'}`;
    try { img.src = (await exhibitUrl(ses.c, e.page)) || ''; } catch { img.removeAttribute('src'); }
  }
  function go(d) { if (shown.length < 2) return; i = (i + d + shown.length) % shown.length; show(); }
  document.body.append(dlg);
  app.viewer = dlg;
  dlg.showModal();
  show();
}

function reopenPrompt(c) {
  const id = `reopen-${Math.random().toString(36).slice(2, 7)}`;
  const input = h('input', { type: 'file', id, accept: 'application/pdf,.pdf' });
  input.addEventListener('change', async () => {
    const f = input.files[0];
    if (!f) return;
    await rememberPdf(c.source.id, new Uint8Array(await f.arrayBuffer()));
    if (app.session) renderSession();
  });
  return h('div', { class: 'reopen' }, [
    h('p', {}, `The PDF isn't stored in this browser. Choose ${c.source?.name || 'the casebook PDF'} again to show this exhibit.`),
    h('label', { for: id }, 'Casebook PDF'), input
  ]);
}

/* ---------- ?test ---------- */
async function runBrowserTests() {
  main.replaceChildren(h('p', { class: 'loading' }, 'Running tests…'));
  const { runTests } = await import('../tests/tests.js?v=20261221b');
  const results = await runTests({ render: v => renderView(v, {}) });
  const passed = results.filter(r => r.pass).length;
  main.replaceChildren(
    h('h1', { class: 'display' }, `Tests: ${passed} of ${results.length} passed`),
    h('ul', { class: 'tests' }, results.map(r => h('li', { class: r.pass ? 'pass' : 'fail' }, [
      h('strong', {}, `${r.pass ? 'PASS' : 'FAIL'} ${r.name}`), h('p', {}, r.details)
    ])))
  );
}

if (typeof document !== 'undefined' && document.body?.dataset.app === 'cases') boot();
