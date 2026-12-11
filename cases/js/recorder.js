// Audio recordings of your framework and recommendation. Recorded with the browser's MediaRecorder
// and kept in IndexedDB on this device, so they can be played back and downloaded later. Nothing is uploaded.

const DB = 'case-practice-recordings', STORE = 'clips';

export const recordingSupported = () =>
  typeof globalThis.MediaRecorder === 'function' && !!globalThis.navigator?.mediaDevices?.getUserMedia;

function idb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('This browser has no storage for recordings.'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

/** All recordings, newest first. Pass a case id to get only that case's. */
export async function listRecordings(caseId = null) {
  const all = (await tx('readonly', s => s.getAll())) || [];
  return all.filter(r => !caseId || r.caseId === caseId).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
export const deleteRecording = id => tx('readwrite', s => s.delete(id));
export const forgetRecordings = () => tx('readwrite', s => s.clear()).catch(() => null);

const EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };
export function fileNameFor(r) {
  const base = (r.caseTitle || 'case').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'case';
  const type = String(r.mime || '').split(';')[0];
  return `${base}-${r.kind}-${String(r.at).slice(0, 16).replace(/[:T]/g, '-')}.${EXT[type] || 'webm'}`;
}

/**
 * Starts recording from the microphone. Returns { stop() } where stop() resolves to the saved recording.
 * meta: { caseId, caseTitle, kind: 'framework' | 'recommendation' }
 */
export async function startRecording(meta) {
  if (!recordingSupported()) throw new Error("This browser can't record audio.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  const started = Date.now();
  rec.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
  rec.start(1000);
  return {
    startedAt: started,
    stop: () => new Promise((resolve, reject) => {
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
        const r = {
          id: `${meta.caseId}-${meta.kind}-${started}`, caseId: meta.caseId, caseTitle: meta.caseTitle || '',
          kind: meta.kind, at: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000),
          mime: blob.type, blob
        };
        try { await tx('readwrite', s => s.put(r)); resolve(r); } catch (err) { reject(err); }
      };
      rec.onerror = e => { stream.getTracks().forEach(t => t.stop()); reject(e.error || new Error('Recording failed.')); };
      if (rec.state !== 'inactive') rec.stop(); else rec.onstop();
    }),
    cancel: () => { try { rec.onstop = null; rec.stop(); } catch { /* already stopped */ } stream.getTracks().forEach(t => t.stop()); }
  };
}
