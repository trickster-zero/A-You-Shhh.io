// speechSynthesis wrapper: play, pause, resume, stop, speed, voice.
// Text is always passed to onCaption first, so the words are on screen even when speech is off or unavailable.
// To sound less robotic it picks the most natural voice on the device, reads one sentence at a time,
// pauses briefly between sentences and longer between points, and rewrites symbols the way a person says them.

const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|ralph|fred|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley)\b/i;

/** Higher is better: natural or premium English voices first, novelty voices last. */
export function voiceScore(v) {
  if (!/^en\b|^en[-_]/i.test(v.lang)) return -100;
  let s = 0;
  const n = v.name;
  if (/premium|enhanced|neural|natural|siri/i.test(n)) s += 50;
  if (/^google\b/i.test(n)) s += 40;                       // Chrome's online voices
  if (/microsoft .*online/i.test(n)) s += 45;              // Edge's natural voices
  if (/samantha|ava|allison|susan|zoe|evan|nathan|serena|daniel|karen|moira|tessa/i.test(n)) s += 15;
  if (/compact/i.test(n)) s -= 20;
  if (NOVELTY.test(n)) s -= 80;
  if (/en[-_]US/i.test(v.lang)) s += 6; else if (/en[-_](GB|AU|IE|CA)/i.test(v.lang)) s += 4; else if (/en[-_]IN/i.test(v.lang)) s += 3;
  if (v.localService === false) s += 2;
  return s;
}

/** Rewrites text the way an interviewer would say it. */
export function speakable(text) {
  return String(text)
    .replace(/[•●▪◦‣]\s*/g, '')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/\be\.g\.,?/gi, 'for example,').replace(/\bi\.e\.,?/gi, 'that is,').replace(/\betc\.?/gi, 'and so on')
    .replace(/\bvs\.?\b/gi, 'versus').replace(/\s&\s/g, ' and ').replace(/~\s*(?=\d)/g, 'about ')
    .replace(/\$\s?(\d[\d,.]*)\s?(k|K)\b/g, '$1 thousand dollars')
    .replace(/\$\s?(\d[\d,.]*)\s?(m|M|mm|MM|mn)\b/g, '$1 million dollars')
    .replace(/\$\s?(\d[\d,.]*)\s?(b|B|bn)\b/g, '$1 billion dollars')
    .replace(/(\d)\s?%/g, '$1 percent')
    .replace(/\/\s?(yr|year)\b/gi, ' per year').replace(/\/\s?(mo|month)\b/gi, ' per month').replace(/\/\s?unit\b/gi, ' per unit')
    .replace(/\bYoY\b/g, 'year over year').replace(/\bCAGR\b/g, 'compound annual growth rate')
    .replace(/[“”"]/g, '').replace(/\s{2,}/g, ' ').trim();
}

/** Sentence-sized pieces, each with the pause that should follow it (a longer one after a line or point). */
export function pieces(text) {
  const out = [];
  for (const line of String(text).split(/\n+/).map(l => l.trim()).filter(Boolean)) {
    const said = speakable(line);
    // A sentence ends at . ! ? followed by a space (so 1.2 and $0.80 stay whole); ; and : give a shorter pause.
    const parts = said.split(/(?<=[.!?]["')\]]?)\s+|(?<=;)\s+/);
    const kept = parts.map(p => p.trim()).filter(Boolean);
    kept.forEach((p, i) => out.push({ text: p, pause: i === kept.length - 1 ? 520 : /[;:]$/.test(p) ? 220 : 320 }));
  }
  return out;
}

export function createSpeech({ onCaption = () => {}, onState = () => {}, voiceName = '' } = {}) {
  const synth = globalThis.speechSynthesis;
  const supported = !!(synth && globalThis.SpeechSynthesisUtterance);
  let rate = 1, enabled = true, voice = null, wanted = voiceName, last = '', gap = null;
  let queue = [], current = null, state = 'idle';

  const set = s => { state = s; onState(s); };
  const all = () => (supported ? synth.getVoices() : []);

  function pickVoice() {
    if (!supported) return;
    const voices = all();
    voice = (wanted && voices.find(v => v.name === wanted)) || voices.slice().sort((a, b) => voiceScore(b) - voiceScore(a))[0] || null;
    if (voice && voiceScore(voice) < -50) voice = null;
  }
  if (supported) { pickVoice(); synth.addEventListener?.('voiceschanged', pickVoice); }

  function next() {
    clearTimeout(gap);
    current = queue.shift() || null;
    if (!current) { set('idle'); return; }
    const u = new SpeechSynthesisUtterance(current.text);
    u.rate = rate;
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.onstart = () => { onCaption(current?.caption ?? '', true); set('speaking'); };
    const after = current.pause / Math.max(0.6, rate);
    u.onend = () => { if (state === 'idle') return; gap = setTimeout(next, after); };
    u.onerror = () => next();
    synth.speak(u);
  }

  return {
    supported,
    get state() { return state; },
    get rate() { return rate; },
    get enabled() { return enabled; },
    get voiceName() { return voice?.name || ''; },
    /** English voices on this device, best first. */
    voices() { return all().filter(v => voiceScore(v) > -50).sort((a, b) => voiceScore(b) - voiceScore(a)).map(v => ({ name: v.name, lang: v.lang })); },
    setVoice(name) { wanted = name || ''; pickVoice(); },
    /** Queue text to be read. Always captioned. */
    speak(text) {
      if (!text) return;
      last = text;
      onCaption(text, false);
      if (!supported || !enabled) return;
      for (const p of pieces(text)) queue.push({ ...p, caption: text });
      if (state === 'idle') next();
    },
    replay() { if (last) { this.stop(); this.speak(last); } },
    pause() { if (supported && state === 'speaking') { clearTimeout(gap); synth.pause(); set('paused'); } },
    resume() { if (supported && state === 'paused') { synth.resume(); set('speaking'); if (!synth.speaking) next(); } },
    stop() { queue = []; current = null; clearTimeout(gap); if (supported) synth.cancel(); set('idle'); },
    setRate(r) { rate = Math.min(2, Math.max(0.5, +r || 1)); },
    setEnabled(on) { enabled = !!on; if (!enabled) this.stop(); }
  };
}
