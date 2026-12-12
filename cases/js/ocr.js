// Text reader for PDFs whose pages are pictures (scanned books, or slides saved as images).
// Uses Tesseract (vendored in cases/vendor/tesseract, nothing is sent anywhere): each page is drawn to a canvas,
// read, and turned into the same { str, x, y, w, h } text items that pdf.js gives for a normal PDF, so every
// casebook format the importer knows works on picture-only PDFs too.
// ocrItems() and needsOcr() are pure so the tests can run them in Node.

const BULLET_GUESS = /^[•●▪◦‣«»©®°*eoa¢§]$/;

/** True when most pages have no text layer, so the book has to be read from its page pictures. */
export function needsOcr(pages) {
  if (!pages.length) return false;
  const bare = pages.filter(p => (p.items || []).reduce((n, it) => n + (it.str || '').trim().length, 0) < 15).length;
  return bare / pages.length >= 0.5;
}

/**
 * Turns a Tesseract result (with blocks, read in sparse-text mode) into text items in PDF page units.
 * scale: canvas pixels per PDF unit. Words of one line share that line's baseline and size, so they group back
 * into one line; a word's own box keeps its x, so side-by-side columns still split where they should.
 */
export function ocrItems(data, scale, { minConfidence = 30 } = {}) {
  const items = [];
  for (const block of data?.blocks || []) for (const para of block.paragraphs || []) for (const line of para.lines || []) {
    const all = (line.words || []).filter(w => w.text && w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (!all.length) continue;
    // A bullet is often read as a stray symbol, with low confidence, on its own at the start of a line.
    const first = all[0], fw = first.bbox.x1 - first.bbox.x0, fh = first.bbox.y1 - first.bbox.y0;
    const bullet = all.length > 1 && first.text.trim().length <= 2 && fw <= fh * 1.3 && all[1].bbox.x0 - first.bbox.x1 > fw * 0.8
      && (BULLET_GUESS.test(first.text.trim()) || (first.confidence ?? 100) < 50);
    const words = all.filter((w, i) => (i === 0 && bullet) || (w.confidence ?? 100) >= minConfidence);
    if (!words.length) continue;
    // Size: the tallest word, ascender to descender, is close to the font size.
    // Baseline: the highest word bottom, which is a word without descenders.
    const size = Math.max(4, Math.max(...words.map(w => w.bbox.y1 - w.bbox.y0)) / scale);
    const base = Math.min(...words.map(w => w.bbox.y1)) / scale;
    words.forEach((w, i) => {
      const str = i === 0 && bullet ? '•' : w.text.trim().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
      items.push({ str, x: w.bbox.x0 / scale, y: base, w: (w.bbox.x1 - w.bbox.x0) / scale, h: size });
    });
  }
  return items;
}

/* ======================= Browser only ======================= */

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;

function loadTesseract() {
  if (globalThis.Tesseract) return Promise.resolve(globalThis.Tesseract);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${BASE}tesseract.min.js`;
    s.onload = () => globalThis.Tesseract ? resolve(globalThis.Tesseract) : reject(new Error('The text reader loaded but did not start.'));
    s.onerror = () => reject(new Error('Could not load the text reader. Check your connection and try again.'));
    document.head.append(s);
  });
}

/**
 * Reads the given pages of an open pdf.js document from their pictures.
 * Returns Map(pageNo -> items). onProgress(done, total) after each page.
 */
export async function ocrPages(doc, pageNos, { onProgress, signal } = {}) {
  const T = await loadTesseract();
  const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1, pageNos.length));
  const opts = { workerPath: `${BASE}worker.min.js`, corePath: BASE, langPath: BASE, gzip: true, cacheMethod: 'write' };
  const workers = await Promise.all(Array.from({ length: n }, async () => {
    const w = await T.createWorker('eng', 1, opts);
    await w.setParameters({ tessedit_pageseg_mode: '11' });   // sparse text: slides put blocks anywhere on the page
    return w;
  }));
  const out = new Map();
  let next = 0, done = 0;
  const render = async pageNo => {
    const page = await doc.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(4, Math.max(1.5, 2200 / base.width));      // about 2200 px across: small print stays readable
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    page.cleanup();
    return { canvas, scale };
  };
  const run = async w => {
    while (next < pageNos.length) {
      if (signal?.aborted) throw new DOMException('Import stopped.', 'AbortError');
      const pageNo = pageNos[next++];
      const { canvas, scale } = await render(pageNo);
      const { data } = await w.recognize(canvas, {}, { blocks: true, text: false });
      out.set(pageNo, ocrItems(data, scale));
      canvas.width = canvas.height = 0;
      onProgress?.(++done, pageNos.length);
    }
  };
  try { await Promise.all(workers.map(run)); }
  finally { await Promise.all(workers.map(w => w.terminate().catch(() => {}))); }
  return out;
}
