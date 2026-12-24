// Slip pipeline: image -> (shrink, hash, QR ref, OCR text) -> fields -> what to do with it.
// The reader is isolated in readSlipText() so another slip-reading engine can be plugged in later.
import { DB, view, revision } from './store.js?v=1224b';
import { match } from './match.js?v=1224b';
import { loadScript, sha256Hex, round2, today, ymd, dayDiff, addDays, nz, MS, MF, uid } from './util.js?v=1224b';

const V = 'vendor/';
// A small pool of readers so several slips are read at the same time (2 on phones, up to 4 on computers).
const POOL = [], waiters = []; let stopT;
const poolMax = () => { const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent || ''), cores = navigator.hardwareConcurrency || 2; return mobile ? 2 : Math.min(4, Math.max(1, Math.floor(cores / 2))); };
export const readerCount = poolMax;
async function makeReader(h) {
  await loadScript(V + 'tesseract/tesseract.min.js');
  const base = new URL(V + 'tesseract/', location.href).href;
  h.w = await window.Tesseract.createWorker(['tha', 'eng'], 1, {
    workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', gzip: true,
    logger: m => { if (h.onProgress && m.status === 'recognizing text') h.onProgress(m.progress); },
  });
}
async function acquire() {
  clearTimeout(stopT);
  const idle = POOL.find(x => !x.busy); if (idle) { idle.busy = true; return idle; }
  if (POOL.length < poolMax()) {
    const h = { busy: true, w: null, onProgress: null }; POOL.push(h);
    try { await makeReader(h); return h; }
    catch (e) { POOL.splice(POOL.indexOf(h), 1); if (!POOL.length) throw e; } // an extra reader is optional; the first one is not
  }
  return new Promise(res => waiters.push(res));
}
function release(h) {
  h.onProgress = null; const next = waiters.shift();
  if (next) return next(h);
  h.busy = false; if (POOL.every(x => !x.busy)) { clearTimeout(stopT); stopT = setTimeout(stopReader, 90000); } // keep warm for the next batch
}
export async function stopReader() { clearTimeout(stopT); if (POOL.some(x => x.busy)) return; for (const h of POOL.splice(0)) { try { await h.w?.terminate(); } catch { } } const t = thaiW, l = latinW; thaiW = latinW = null; for (const x of [t, l]) try { (await x)?.terminate(); } catch { } }
// A Thai-only reader, for a second look at a memo the mixed Thai+English reader got wrong. On small slip images the
// mixed reader sometimes turns Thai into English look-alikes ("ตีกลับ" -> "ANAL", "อฟ" -> "an"); Thai-only cannot.
// It is only asked when the first reading names no known category, so English memos (FDA, The Mall) never reach it.
let thaiW = null, thaiQ = Promise.resolve();
function thaiReader() {
  if (!thaiW) thaiW = (async () => { await loadScript(V + 'tesseract/tesseract.min.js'); const base = new URL(V + 'tesseract/', location.href).href;
    return window.Tesseract.createWorker(['tha'], 1, { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', gzip: true }); })().catch(e => { thaiW = null; throw e; });
  return thaiW;
}
export async function readMemoThai(canvas) { const run = thaiQ.then(async () => readMemoAgain(canvas, { w: await thaiReader() })); thaiQ = run.catch(() => {}); return run; } // one at a time
// An English-only reader set to one line of capitals and digits: a document number cut out of the page.
let latinW = null, latinQ = Promise.resolve();
function latinReader() {
  if (!latinW) latinW = (async () => { await loadScript(V + 'tesseract/tesseract.min.js'); const base = new URL(V + 'tesseract/', location.href).href;
    const w = await window.Tesseract.createWorker(['eng'], 1, { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', gzip: true });
    await w.setParameters(CODE_SET); return w; })().catch(e => { latinW = null; throw e; });
  return latinW;
}
export async function readCode(canvas) { const run = latinQ.then(async () => { const { data } = await (await latinReader()).recognize(canvas); return data.text || ''; }); latinQ = run.catch(() => {}); return run; }
export async function readThai(canvas) { const run = thaiQ.then(async () => { const { data } = await (await thaiReader()).recognize(canvas); return data.text || ''; }); thaiQ = run.catch(() => {}); return run; } // a Thai-only look at one cropped line
export async function readSlipText(canvas, onProgress, h) {
  h.onProgress = onProgress; const { data } = await h.w.recognize(canvas);
  return data.text || '';
}

export function draw(img, maxSide) {
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height); return c;
}
export const toBlob = (canvas, q = 0.82) => new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
export async function loadImage(file) {
  if (window.createImageBitmap) { try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { } }
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('เปิดรูปไม่ได้')); i.src = URL.createObjectURL(file); });
}
async function readQr(canvas) {
  try {
    await loadScript(V + 'jsQR.js');
    const scan = (sx, sy, sw, sh, scale) => {
      const c = document.createElement('canvas'); c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
      const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingEnabled = false; x.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const r = window.jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height); return r && r.data;
    };
    const w = canvas.width, h = canvas.height;
    return scan(0, 0, w, h, 1) || scan(0, h / 2, w, h / 2, 1.5) || scan(w / 2, h / 2, w / 2, h / 2, 2) || '';
  } catch { return ''; }
}
// Thai bank slip "mini QR": TLV; tag 00 holds sub-tags, the longest is the transaction reference.
function qrRef(data) {
  if (!data) return '';
  try {
    const tlv = s => { const o = {}; for (let i = 0; i + 4 <= s.length;) { const t = s.substr(i, 2), l = +s.substr(i + 2, 2); o[t] = s.substr(i + 4, l); i += 4 + l; } return o; };
    const sub = tlv(tlv(data)['00'] || ''); const ref = Object.values(sub).sort((a, b) => b.length - a.length)[0];
    if (ref && ref.length >= 10) return ref;
  } catch { }
  return data.length <= 120 ? data : data.slice(0, 120);
}

// ---------- text -> fields ----------
const MON = [...MS.map((m, i) => [nz(m), i]), ...MF.map((m, i) => [nz(m), i]),
...['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].map((m, i) => [m, i])];
export function monthOf(word) {
  const k = nz(word).replace(/[^a-zก-๙]/g, ''); if (k.length < 2) return -1;
  for (const [m, i] of MON) if (k === m || (m.length >= 3 && k.startsWith(m)) ) return i;
  // OCR often drops marks: compare consonant skeletons of Thai short names
  const sk = s => s.replace(/[ะ-ฺเ-๎]/g, '');
  for (let i = 0; i < 12; i++) if (sk(k) === sk(nz(MS[i])) && sk(k).length >= 2) return i;
  return -1;
}
function acctTokens(lines) {
  const out = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/[^\s]*[-–—][^\s]*[-–—][^\s]*/g)) {
      const tok = m[0]; if (tok.length < 8 || tok.length > 24) continue;
      const mask = tok.replace(/[\d\-–—]/g, '').length, runs = (tok.match(/\d+/g) || []).filter(r => r.length >= 3 && r.length <= 6).sort((a, b) => b.length - a.length);
      if (mask >= 3 && runs.length) out.push({ d: runs[0], i, index: m.index });
    }
  });
  return out;
}
// Second, focused look at the account lines only: the upper part of the slip, enlarged, high contrast, and the reader
// restricted to the characters an account number can contain. Used whenever the first read does not show the company account.
async function readAccountsAgain(canvas, variant = 0, h) {
  const w = h.w, sx = 0, sy = Math.round(canvas.height * 0.05), sw = Math.round(canvas.width * 0.74), sh = Math.round(canvas.height * 0.62);
  const k = Math.min(variant ? 3 : 2.2, (variant ? 2800 : 2200) / sw), c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const im = x.getImageData(0, 0, c.width, c.height), p = im.data, n = p.length / 4;
  if (!variant) { // variant 0: grey + strong contrast
    for (let i = 0; i < p.length; i += 4) { let g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; g = Math.max(0, Math.min(255, (g - 128) * 1.8 + 128)); p[i] = p[i + 1] = p[i + 2] = g; }
  } else {        // variant 1: larger, pure black on white (Otsu threshold) — a genuinely different look at the same lines
    const hist = new Uint32Array(256), gray = new Uint8Array(n);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) { gray[j] = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) | 0; hist[gray[j]]++; }
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0, wB = 0, best = 0, thr = 127;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sumB += t * hist[t]; const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; thr = t; } }
    for (let i = 0, j = 0; i < p.length; i += 4, j++) p[i] = p[i + 1] = p[i + 2] = gray[j] > thr ? 255 : 0;
  }
  x.putImageData(im, 0, 0);
  await w.setParameters({ tessedit_char_whitelist: '0123456789xX-' }); // page layout mode is left untouched: changing it reorders lines on later slips
  try { const { data } = await w.recognize(c); return data.text || ''; }
  finally { await w.setParameters({ tessedit_char_whitelist: '' }); }
}
// K PLUS transaction numbers carry the moment of the transfer: 01 Y DDD HHMMSS ... (Y = last digit of the year,
// DDD = day of the year). The same number is inside the QR code, so the date needs no text reading at all.
export function refDate(ref, strict) {
  const m = String(ref || '').match(strict ? /^01(\d)(\d{3})(\d{2})(\d{2})(\d{2})[A-Z]{3}\d{5}$/ : /^01(\d)(\d{3})(\d{2})(\d{2})(\d{2})/); if (!m) return null;
  const doy = +m[2], hh = +m[3], mi = +m[4]; if (doy < 1 || doy > 366 || hh > 23 || mi > 59 || +m[5] > 59) return null;
  const cy = new Date().getFullYear(); let y = Math.floor(cy / 10) * 10 + +m[1]; if (y > cy + 1) y -= 10; else if (y < cy - 8) y += 10; // the year ending in that digit nearest to now
  const d = new Date(y, 0, doy); if (d.getFullYear() !== y) return null;
  return { date: ymd(d), time: String(hh).padStart(2, '0') + ':' + String(mi).padStart(2, '0') };
}
const refDateInText = text => { for (const m of String(text || '').matchAll(/(?<!\d)01\d{10}[A-Za-z0-9]{0,10}/g)) { const r = refDate(m[0]); if (r) return r; } return null; };
// Focused look at the header (the line with the date and time), enlarged and with more contrast.
async function readHeaderAgain(canvas, h) {
  const sx = Math.round(canvas.width * 0.05), sy = Math.round(canvas.height * 0.03), sw = Math.round(canvas.width * 0.78), sh = Math.round(canvas.height * 0.24);
  const k = Math.min(2.4, 2200 / sw), c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const im = x.getImageData(0, 0, c.width, c.height), p = im.data;
  for (let i = 0; i < p.length; i += 4) { let g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; g = Math.max(0, Math.min(255, (g - 128) * 1.8 + 128)); p[i] = p[i + 1] = p[i + 2] = g; }
  x.putImageData(im, 0, 0);
  const { data } = await h.w.recognize(c); return data.text || '';
}
// Focused look at the foot of the slip, where the memo is printed. On some slip themes it sits on a coloured band
// that the full-page read misses, so the strip is enlarged and its contrast stretched before reading.
function memoStrip(canvas, from = 0.86) {
  const sy = Math.round(canvas.height * from), sh = canvas.height - sy, k = Math.min(3, 2600 / canvas.width), c = document.createElement('canvas'); c.width = Math.round(canvas.width * k); c.height = Math.round(sh * k);
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, c.width, c.height);
  const im = x.getImageData(0, 0, c.width, c.height), p = im.data, n = p.length / 4, hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) hist[(0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) | 0]++;
  let lo = 0, hi = 255, acc = 0; for (let t = 0; t < 256; t++) { acc += hist[t]; if (acc >= n * 0.01) { lo = t; break; } } acc = 0; for (let t = 255; t >= 0; t--) { acc += hist[t]; if (acc >= n * 0.3) { hi = t; break; } } // the background (most of the strip) goes to white
  const span = Math.max(24, hi - lo);
  for (let i = 0; i < p.length; i += 4) { const g = Math.max(0, Math.min(255, ((0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) - lo) / span * 255)); p[i] = p[i + 1] = p[i + 2] = g; }
  x.putImageData(im, 0, 0); return c;
}
export async function readMemoAgain(canvas, h, from) { const { data } = await h.w.recognize(memoStrip(canvas, from)); return data.text || ''; }

// ---------- the memo, word by word ----------
// Memos mix Thai and English ("Tsuruha 1600 ค่าส่ง 90"). The Thai+English reader sometimes writes an English word in
// Thai letters that look alike ("Tsuruha" -> "โรนหนทล"), and loses tone marks. So the memo's own line is cut out and read
// by three readers (mixed, English only, Thai only); each printed word is then taken from the reading that saw it best.
const CODE_SET = { tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/.', tessedit_pageseg_mode: '7' };
const oneLine = async (get, c, back) => { const w = await get(); await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '' }); try { return (await w.recognize(c)).data; } finally { await w.setParameters(back); } }; // back: how the reader's other users expect to find it
const MLABEL = /^.{0,3}(บันทึก([ชหท][่้๋]?วย?จ[ำา]?)?|ช[่้๋]?วยจ[ำา]|หมายเหตุ|memo|note|ข้อความ)[:：.\-;]*$/i;
const am = t => t.replace(/\u0e4d([\u0e48-\u0e4b]?)\u0e32/g, '$1\u0e33').replace(/([\u0e48-\u0e4b])\u0e4d\u0e32/g, '$1\u0e33'); // sara am often comes back as two marks
const wordsOf = data => { const out = []; for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) { const ws = (l.words || []).filter(w => w.text && w.text.trim()).map(w => ({ t: w.text.trim(), c: w.confidence, x0: w.bbox.x0, x1: w.bbox.x1, y0: w.bbox.y0, y1: w.bbox.y1 })).sort((a, b) => a.x0 - b.x0); if (ws.length) out.push(ws); } return out; };
// The reader gives Thai back letter by letter; its line text says which letters belong together.
const toksOf = (data, from = -1e9) => { const out = []; for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
  const ws = (l.words || []).filter(w => w.text && w.text.trim()), want = String(l.text || '').trim().split(/\s+/); let k = 0, cur = null;
  for (const w of ws) { const t = w.text.trim(); if (!cur) out.push(cur = { t: '', c: 0, n: 0, x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 }); cur.t += t; cur.c += w.confidence * t.length; cur.n += t.length; cur.x0 = Math.min(cur.x0, w.bbox.x0); cur.x1 = Math.max(cur.x1, w.bbox.x1); cur.y0 = Math.min(cur.y0, w.bbox.y0); cur.y1 = Math.max(cur.y1, w.bbox.y1); if (cur.t.length >= (want[k] || '').length) { cur = null; k++; } }
} return out.map(w => ({ ...w, c: w.c / w.n })).filter(w => (w.x0 + w.x1) / 2 > from); };
const skel = t => t.replace(/\u0e33/g, 'า').replace(/[ัิ-ฺ็-๎]/g, ''), nMarks = t => t.replace(/\u0e33/g, 'ําา').length; // Thai without its small marks, the part that is read reliably
// Small marks the readers lose again and again in words that have only one sensible spelling.
const WATER = 'มัน|ยา|ดื่ม|แข็ง|เปล่า|ปลา|ตาล|หวาน|หอม|ผึ้ง|ส้ม';
export const tidyThai = m => am(m || '').replace(/ต[ิีึื]กลับ/g, 'ตีกลับ').replace(/(^|\s)(ข้าว)?(?:นำ|น้า|นํ้า|นา)(?=\s*(?:อฟ|ออฟฟิศ))/g, '$1$2น้ำ').replace(/ค่า(?:นำ|น้า)(?=\s|$)/g, 'ค่าน้ำ').replace(/(^|\s|ขนม|ข้าว|น้ำ|นำ|ให้)(?:พี|พื่)(?!ช|ระ)(?=[ก-ฮเแโไ][ก-๙]{2})/g, '$1พี่').replace(/(^|\s)นำพี่/g, '$1น้ำพี่').replace(/(^|\s)(ข้าว)?นำ(?=\s|$)/g, '$1$2น้ำ').replace(new RegExp('(^|\\s|ค่า|ข้าว)(?:นำ|น้า)(?=' + WATER + ')', 'g'), '$1น้ำ').replace(/รถต[ู้]*(?=\s|\d|$)/g, 'รถตู้');
// The full-page reading of the same memo is one more witness for the small marks: same letters, more marks -> take it.
export function mergeMarks(memo, other) {
  const a = (memo || '').split(' '), b = am(other || '').split(' '); if (a.length !== b.length) return memo;
  return a.map((t, i) => /[ก-๙]/.test(t) && skel(t) === skel(b[i]) && nMarks(b[i]) > nMarks(t) ? b[i] : t).join(' ');
}
export async function readMemoFused(canvas, h, from) {
  const c = memoStrip(canvas, from), { data } = await h.w.recognize(c), text = data.text || '', res = { text, memo: '', dbg: null };
  // the label's line, and where on it the memo starts
  let line = null, x0 = 0;
  const all = wordsOf(data);
  for (const ws of all) {
    let acc = '', end = -1; // the longest run of words that is nothing but the label ("บันทึก" "ช่วยจำ" ":")
    for (let i = 0; i < ws.length && i < 24; i++) { acc = am(acc + ws[i].t); if (MLABEL.test(acc)) end = i; }
    if (end >= 0) { line = ws; x0 = end + 1 < ws.length ? (ws[end].x1 + ws[end + 1].x0) / 2 : ws[end].x1; break; }
  }
  if (!line) return res;
  // a long memo runs on to the next line, which starts under the label; a group transfer lists its recipients there instead
  const hOf = ws => { const a = ws.map(w => w.y1 - w.y0).sort((p, q) => p - q); return a[a.length >> 1] || 40; }, parts = [[line, x0]]; let prev = line;
  for (const ws of all.slice(all.indexOf(line) + 1)) {
    const t = am(ws.map(w => w.t).join('')), y = Math.min(...ws.map(w => w.y0)), py = Math.max(...prev.map(w => w.y1));
    if (parts.length > 2 || y - py > hOf(line) * 1.3 || Math.abs(ws[0].x0 - line[0].x0) > hOf(line) * 1.2 || /[xX×]{2,}|บาท|^(นาย|นาง|น\.?ส|บริษัท|บจก|หจก|ธ\.)|สแกน|ตรวจสอบ|สลิป/.test(t) || t.length < 2) break;
    parts.push([ws, ws[0].x0 - 4]); prev = ws;
  }
  const flat = am(text.replace(/\s+/g, ' ')), got = [], dbg = [];
  for (const [ws, from] of parts) { const m = await fuseLine(c, data, ws, from, flat, dbg); if (m) got.push(m); }
  res.memo = tidyThai(fixLookalikes(got.join(' '))); res.dbg = dbg; return res;
}
async function fuseLine(c, data, line, x0, flat, dbg) {
  const hs = line.map(w => w.y1 - w.y0).sort((a, b) => a - b), hh = hs[hs.length >> 1] || 40, ys = line.filter(w => w.x0 >= x0 - 2);
  const yy = ys.length ? ys : line, top = Math.max(0, Math.min(...yy.map(w => w.y0)) - hh * 0.45), bot = Math.min(c.height, Math.max(...yy.map(w => w.y1)) + hh * 0.4), W = c.width - x0;
  if (W < 20 || bot - top < 8) return '';
  const pad = Math.round(hh * 0.5), cut = document.createElement('canvas'); cut.width = Math.round(W + pad * 2); cut.height = Math.round(bot - top + pad); const g = cut.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, cut.width, cut.height); g.drawImage(c, x0, top, W, bot - top, pad, pad / 2, W, bot - top);
  // printed words: runs of ink separated by a gap (letters of one word are closer together than words are)
  const px = g.getImageData(0, 0, cut.width, cut.height).data, col = new Uint16Array(cut.width);
  for (let y = 0; y < cut.height; y++) for (let x = 0; x < cut.width; x++) if (px[(y * cut.width + x) * 4] < 140) col[x]++;
  const chunks = []; let a = -1, last = -1; const gap = hh * 0.3;
  for (let x = 0; x < cut.width; x++) if (col[x]) { if (a < 0) a = x; else if (x - last > gap) { chunks.push([a, last]); a = x; } last = x; }
  if (a >= 0) chunks.push([a, last]);
  if (!chunks.length || chunks.length > 24) return '';
  const mix = line.filter(w => w.x0 >= x0 - 2).map(w => ({ ...w, x0: w.x0 - x0 + pad, x1: w.x1 - x0 + pad }));
  const look = (q, get, back) => { const run = q.then(() => oneLine(get, cut, back)); return [run.catch(() => null), run.catch(() => { })]; };
  const [e, eq] = look(latinQ, latinReader, CODE_SET), [th, tq] = look(thaiQ, thaiReader, { tessedit_pageseg_mode: '3' }); latinQ = eq; thaiQ = tq;
  const [eng, tha] = await Promise.all([e, th]);
  const over = (w, [l, r]) => Math.min(w.x1, r) - Math.max(w.x0, l), W3 = [toksOf(data, x0).map(w => ({ ...w, x0: w.x0 - x0 + pad, x1: w.x1 - x0 + pad, y: w.y0 })).filter(w => w.y < bot && w.y1 > top), eng ? toksOf(eng) : [], tha ? toksOf(tha) : []];
  const spans = w => chunks.map((k, i) => over(w, k) > (k[1] - k[0]) * 0.6 ? i : -1).filter(i => i >= 0);
  for (let i = chunks.length - 2; i >= 0; i--) if (W3.filter(ws => ws.some(w => over(w, chunks[i]) > (chunks[i][1] - chunks[i][0]) * 0.6 && over(w, chunks[i + 1]) > (chunks[i + 1][1] - chunks[i + 1][0]) * 0.6)).length >= 2) chunks.splice(i, 2, [chunks[i][0], chunks[i + 1][1]]); // two readers saw one word there
  const read = ws => { // every word goes to the piece it covers most; a word that runs over two pieces is not used
    const by = chunks.map(() => []); for (const w of ws) { if (spans(w).length > 1) continue; let b = -1, bo = -1e9; chunks.forEach((k, i) => { const o = over(w, k); if (o > bo) { bo = o; b = i; } }); if (b >= 0) by[b].push(w); }
    return by.map(l => ({ t: am(l.map(w => w.t).join('')), c: l.length ? l.reduce((s, w) => s + w.c * (w.x1 - w.x0 + 1), 0) / l.reduce((s, w) => s + w.x1 - w.x0 + 1, 0) : 0 }));
  };
  const R = W3.map(read), V = memoVocab();
  const out = [];
  chunks.forEach((_, i) => {
    const cand = R.map((r, k) => r[i] && r[i].t ? { k, c: r[i].c, ...wordScore(r[i].t, r[i].c, V) } : null).filter(Boolean); if (!cand.length) return;
    const base = cand.map(x => x.t.toLowerCase());
    cand.forEach((x, a) => cand.forEach((y, b) => { if (a === b) return; if (base[a] === base[b]) x.s += x.k + y.k === 1 && /[A-Za-z]/.test(x.t) && !x.hit && Math.min(x.c, y.c) < 85 ? 4 : 12; else if (/[ก-๙]/.test(x.t) && skel(x.t) === skel(y.t) && nMarks(x.t) > nMarks(y.t)) x.s += 14; })); // readers agree (mixed and English are close relatives); small marks get lost, not invented
    cand.sort((p, q) => q.s - p.s || p.k - q.k); dbg.push(cand.map(x => 'MET'[x.k] + ':' + x.t + '=' + Math.round(x.s)).join(' ')); out.push(cand[0]);
  });
  const thaiEnd = /[ก-๙]$/, thaiStart = /^[ก-๙]/; // Thai pieces are one word unless the full reading has a space there
  return out.reduce((m, x, i) => m + (i && !(thaiEnd.test(m) && thaiStart.test(x.t) && !flat.includes(out[i - 1].t + ' ' + x.t) && flat.includes(out[i - 1].t + x.t)) ? ' ' : '') + x.t, '').replace(/\s+([.,)])/g, '$1').trim();
}
// How believable one reading of one printed word is: the reader's own confidence, adjusted by what the word looks like
// and by whether it is a word this company has written before (category names, their keywords, the notes in the books).
function wordScore(t, c, V) {
  let s = c || 0; t = t.replace(/^[|_~`'"“”‘’\]\[{}<>*^]+|[|_~`'"“”‘’\]\[{}<>*^]+$/g, '') || t;
  const lat = /[A-Za-z]/.test(t), thai = /[ก-๙]/.test(t), bare = t.replace(/[.,:;()\-\/&+=]/g, '');
  if (!bare) return { t, s: s - 40 };
  if (lat && thai) s -= 30;
  if (/[|!@#$^*_~`\\{}<>\[\]?]/.test(t)) s -= 25;
  if (thai) { if (/^[ะัาำิีึืฺุู็-๎]/.test(t) || /[่-๋]{2}|[ิีึืุู]{2}|[ัิีึืุู][ัิีึืุู]|[เแโใไ]$|[เแโใไ][^ก-ฮ]/.test(t)) s -= 30; if (/[ก-๙]ใก(?!ล)/.test(t)) s -= 30; }
  if (lat && !thai) { if (/[a-z][A-Z]/.test(bare.replace(/^(Mc|Mac|By)/, '')) && !V.has(bare.toLowerCase())) s -= 15; if (bare.length >= 3 && !/[aeiouyAEIOUY0-9]/.test(bare) && bare !== bare.toUpperCase()) s -= 15; }
  if (thai && /[ก-ฮ]{5}/.test(t) && !/^(ถนน|ขนม|ตลก)/.test(t)) s -= 20; // no vowel for that long: usually an English word in Thai clothes
  const k = bare.toLowerCase(), hit = V.get(k);
  if (hit) return { t, s: lat && !thai && k.length >= 5 ? Math.max(s + 40, 130) : s + 40, hit: 1 }; // a long English name we know cannot come out of Thai print by chance
  if (thai && !lat) { const w = V.thai(skel(bare)); if (w) return { t: t.replace(bare, w), s: s + 38, hit: 3 }; } // same letters, one small mark off
  if (lat && !thai && k.length >= 4 && c < 80) { // only a word the reader itself doubted
    const near = V.near(k); if (near) return { t: t.replace(bare, near), s: k.length >= 6 ? Math.max(s + 25, 118) : s + 25, hit: 2 }; }
  if (thai && V.starts(bare)) s += 8;
  return { t, s };
}
let vRev = -1, vocab = null;
export function memoVocab() {
  if (vRev === revision() && vocab) return vocab;
  const m = new Map(), n = new Map(), th = new Map(), put = (w, sure) => { w = w.replace(/^[.,:;()\-\/&+=]+|[.,:;()\-\/&+=]+$/g, ''); if (w.length < (/[A-Za-z]/.test(w) ? 3 : 2) || /\d/.test(w)) return; w = am(w); const k = w.toLowerCase(); if (sure) { if (/^[ก-๙]+$/.test(w)) { const q = skel(w), o = th.get(q) || th.set(q, new Map()).get(q); o.set(w, (o.get(w) || 0) + 1); } if (!m.has(k)) m.set(k, w); } else if (/^[A-Za-z]/.test(w)) n.set(k, (n.get(k) || []).concat(w)); };
  const split = s => String(s || '').split(/[\s,/=+]+/);
  for (const c of DB.cats) if (!c.x) { split(c.name).forEach(w => put(w, true)); (c.kw || []).forEach(k => split(k).forEach(w => put(w, true))); }
  for (const t of view().list) { const own = t.src === 'slip' && (t.s || []).some(x => (x.m || '').includes(t.n || '~')); if (t.n) split(t.n).forEach(w => put(w, !own)); } // a note equal to its slip's memo is the reader's own work: it counts only in English and seen twice (a misreading into Thai repeats itself)
  for (const [k, ws] of n) if (!m.has(k) && ws.length >= 2) m.set(k, ws[0]);
  const lat = [...m.keys()].filter(k => /^[a-z&'-]+$/.test(k) && k.length >= 4);
  const near = k => { let best = null, bd = 9; for (const w of lat) { const max = w.length >= 7 ? 2 : 1; if (Math.abs(w.length - k.length) > max) continue; const d = lev(w, k, max); if (d <= max && d < bd) { bd = d; best = w; } } return best ? m.get(best) : ''; };
  vRev = revision(); return (vocab = { has: k => m.has(k), get: k => m.get(k), near, starts: w => { for (let n = Math.min(w.length - 1, 12); n >= 3; n--) if (m.has(w.slice(0, n))) return true; return false; }, thai: q => { const o = th.get(q); if (!o || q.length < 3) return ''; const l = [...o].sort((a, b) => b[1] - a[1]); return l.length === 1 || l[0][1] >= l[1][1] * 4 ? l[0][0] : ''; } });
}
function lev(a, b, max) { let p = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const q = [i]; let lo = i; for (let j = 1; j <= b.length; j++) { q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); lo = Math.min(lo, q[j]); } if (lo > max) return 9; p = q; } return p[b.length]; }
export async function withReader(fn) { const h = await acquire(); try { return await fn(h); } finally { release(h); } } // for tools and tests
const fixYear = y => { y = +y; if (y < 100) { y += 2500; } return y > 2400 ? y - 543 : y < 1970 ? y + 2000 : y; };
export function parseSlipText(text) {
  text = String(text || '').replace(/\u0e4d\u0e32/g, '\u0e33'); // OCR often splits sara am into two marks
  const rawLines = String(text || '').split(/\n+/).filter(l => l.trim()), lines = rawLines.map(l => l.replace(/\s+/g, ' ').trim());
  const out = { amount: NaN, date: '', time: '', memo: '', ref: '', acct: '', acctName: '', bulk: null, payee: '' };
  // amount
  const cand = [];
  lines.forEach((l, i) => {
    const amtLine = /จำนวน|amount|ยอด/i.test((lines[i - 1] || '') + ' ' + l) || /บาท|thb|baht/i.test(l);
    const s = (amtLine ? l.replace(/(^|[^\d.,])(\d{1,3})\s+(\d{3})(?=\s*[.,]\s*\d{2}(?!\d))/g, '$1$2,$3') : l) // the thousands comma is sometimes not read at all: "4 500.00 บาท"
      .replace(/(\d)\s*[.,]{1,2}\s*(\d{3})(?=\s*[.,]\s*\d{2}(?!\d))/g, '$1,$2') // the thousands comma is often read as a dot, or doubled: 1.270.00, 4,.500.00
      .replace(/(\d)\s*,\s*(\d{3})/g, '$1,$2').replace(/(\d)\s*\.\s*(\d{2})(?!\d)/g, '$1.$2');
    for (const m of s.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?!\d)/g)) {
      const v = parseFloat(m[0].replace(/,/g, '')); if (!(v > 0)) continue;
      const ctx = (lines[i - 1] || '') + ' ' + l; let w = 0;
      if (/จำนวน|amount|ยอด/i.test(ctx)) w += 3; if (/บาท|thb|baht/i.test(l)) w += 2;
      if (/ธรรมเนียม|fee|คงเหลือ|balance/i.test(l)) w -= 5;
      cand.push({ v, w });
    }
  });
  cand.sort((a, b) => b.w - a.w || b.v - a.v); if (cand.length) out.amount = round2(cand[0].v);
  // date + time
  for (const l of lines) {
    let m;
    if (!out.date && (m = l.match(/(\d{1,2})\s*([A-Za-zก-๙.]{2,12})\s*(\d{4}|\d{2})(?!\d)/))) {
      const mo = monthOf(m[2]); if (mo >= 0 && +m[1] >= 1 && +m[1] <= 31) out.date = fixYear(m[3]) + '-' + String(mo + 1).padStart(2, '0') + '-' + String(+m[1]).padStart(2, '0');
    }
    if (!out.date && (m = l.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4}|\d{2})(?!\d)/)) && +m[2] <= 12 && +m[1] <= 31)
      out.date = fixYear(m[3]) + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[1]).padStart(2, '0');
    if (!out.time && (m = l.match(/(?:^|\D)([01]?\d|2[0-3])\s*[:.]\s*([0-5]\d)(?:\s*[:.]\s*[0-5]\d)?(?!\d)/)) && !/\d\.\d{2}\s*(บาท|thb)/i.test(l) && /:|น\./.test(l)) out.time = m[1].padStart(2, '0') + ':' + m[2];
    if (!out.ref && (m = l.match(/(?:อ้างอิง|รายการ|ref)[^A-Za-z0-9]{0,12}([A-Za-z0-9]{10,})/i))) out.ref = m[1];
    if (!out.ref && (m = l.match(/^(\d{9,}[A-Z]{2,4}\d{4,})\b/))) out.ref = m[1]; // reference printed on its own line
  }
  // sender account: the first masked account number on the slip (e.g. xxx-x-x1234-x); the receiver's comes second
  const BANK = /^(ธ\.|ธนาคาร|bank|กสิกร|ไทยพาณิชย์|กรุงเทพ|กรุงไทย|กรุงศรี|ออมสิน|ทหารไทย|ttb|scb|kbank|พร้อมเพย์|promptpay)/i;
  // An account is printed masked, e.g. xxx-x-x4428-x. OCR often misreads the x's (as X, %, *, ...), so a token is
  // recognised by its shape instead: two or more dashes, a run of 3-6 digits, and at least three masking characters.
  const toks = acctTokens(lines); out.accts = toks.map(t => t.d);
  if (toks.length) {
    const { i, index } = toks[0]; out.acct = toks[0].d; // the first one is the sender; also pick up the sender's name
    const before = lines[i].slice(0, index).replace(/^(จาก|from)\s*/i, '').trim();
    const first = k => k >= 0 && rawLines[k] ? rawLines[k].trim().split(/\s{3,}/)[0].replace(/\s+/g, ' ') : ''; // stickers beside the name are far to the right
    const up = [before, first(i - 1), first(i - 2)].filter(x => x && x.length >= 3 && !BANK.test(x.trim()) && !/\d{2}[:.]\d{2}|สำเร็จ|successful/i.test(x));
    const nm = (up[0] || '').match(/(นาย|นางสาว|นาง|น\.ส\.|บจก\.?|บริษัท|หจก\.?|mr\.?|mrs\.?|ms\.?|miss)\s*[^\d]{2,40}/i);
    out.acctName = (nm ? nm[0] : (up[0] || '')).replace(/^(จาก|from)\s*/i, '').trim();
  }
  // A transfer to a saved group ("รายวัน 1 · ทำรายการทั้งหมด 6 รายการ"). Recognised by the slip's structure, not only by
  // reading that line: several recipient accounts, or several amount lines and no memo.
  const bl = lines.findIndex(l => /ทั้งหมด/.test(l) || /รายการ.{0,8}\d+.{0,6}ราย/.test(l)), amtLines = lines.filter(l => /\d\.\d{2}\s*(บาท|thb)/i.test(l)).length;
  if (bl >= 0 || out.accts.length >= 3 || (amtLines >= 4 && !/ช่วย\s*จำ|memo/i.test(text))) {
    const clean = k => k >= 0 && rawLines[k] ? rawLines[k].trim().split(/\s{3,}/).map(x => x.replace(/^[^A-Za-zก-๙]+/, '').trim()).find(x => /[A-Za-zก-๙]{3,}/.test(x)) || '' : '';
    let name = bl > 0 ? clean(bl - 1) : '';
    if (!name && toks.length) for (let k = toks[0].i + 1; k < Math.min(lines.length, toks[0].i + 4) && !name; k++) { const c = clean(k); if (c && !BANK.test(c) && !/จำนวน|ธรรมเนียม|บาท|\d{3}/.test(c)) name = c; }
    out.bulk = { n: (bl >= 0 && +(lines[bl].match(/(\d+)\s*ราย/) || [])[1]) || Math.max(0, out.accts.length - 1), name };
  }
  // A bill payment has no memo; the biller's name (e.g. "FDA") says what it was for. It is the line under the paying
  // account, and the line just above the bill's reference number (a long run of digits). The second way still works
  // when the account line was misread. An icon in front of the name is often read as a stray mark ("๐9  FDA").
  if (/จ่าย\s*บิล|ชำระ\s*(บิล|ค่า|เงิน)|bill\s*payment/i.test(lines.slice(0, 4).join(' '))) {
    const tidy = raw => (raw || '').trim().split(/\s{3,}/).map(x => x.replace(/^[^A-Za-zก-๙]+/, '').replace(/^(?:(?:[^A-Za-zก-ฮ\s]+|[A-Za-zก-๙])\s+)+(?=\S)/, '').trim()).find(x => /[A-Za-zก-๙]{3,}/.test(x)) || '';
    const okName = c => c && !BANK.test(c) && !/จำนวน|ธรรมเนียม|บาท|รายการ|สำเร็จ|\d{4}/.test(c) && !/^(นาย|นางสาว|นาง|น\.ส\.)/.test(c);
    if (toks.length) for (let k = toks[0].i + 1; k < Math.min(lines.length, toks[0].i + 3) && !out.payee; k++) { const c = tidy(rawLines[k]); if (okName(c)) out.payee = c; }
    const refLine = lines.findIndex((l, i) => i >= 2 && /^\D{0,3}\d{12,}/.test(l));
    for (let k = refLine - 1; refLine > 0 && k >= Math.max(2, refLine - 2) && !out.payee; k--) { const c = tidy(rawLines[k]); if (okName(c)) out.payee = c; }
  }
  // memo
  const key = /(บันทึก\s*ช[่้๋]?วย\s*จ[ำา]|ช[่้๋]?วย\s*จ[ำา]|บันทึก|หมายเหตุ|memo|note|ข้อความ)\s*[:：.\-]*\s*(.*)$/i; // the tone mark of ช่วย is often lost
  for (let i = 0; i < lines.length && !out.memo; i++) {
    const m = lines[i].match(key);
    if (m) out.memo = (m[2] || '').trim() || (lines[i + 1] && !/สแกน|ตรวจสอบ|scan|verify/i.test(lines[i + 1]) ? lines[i + 1] : '');
  }
  out.memo = fixLookalikes(out.memo);
  return out;
}

// The OCR reads Thai and English together, so a short Thai word in a Thai memo sometimes comes out as English
// letters that look alike: "น้ำ อฟ" -> "นำ an". Only fix whole words, and only when the memo has Thai in it.
const LOOKALIKE = { an: 'อฟ', aw: 'อฟ', au: 'อฟ', oW: 'อฟ', 'aฟ': 'อฟ', 'อw': 'อฟ' };
export function fixLookalikes(memo) {
  if (!memo || !/[\u0e00-\u0e7f]/.test(memo)) return memo;
  return memo.replace(/(^|\s)([A-Za-z\u0e00-\u0e7f]{2})(?=\s|$)/g, (all, sp, w) => sp + (LOOKALIKE[w] || LOOKALIKE[w.toLowerCase()] || w));
}

// Shrink + fingerprint only (no text reading): used when a slip is attached straight to a known entry.
export async function quickSlip(file) {
  const buf = await file.arrayBuffer(); const hash = (await sha256Hex(buf)).slice(0, 24);
  const canvas = draw(await loadImage(file), 1600);
  return { id: uid('s'), hash, blob: await toBlob(draw(canvas, 1100), 0.6), ref: qrRef(await readQr(canvas)) };
}

// Lookups rebuilt once per data revision: slips by fingerprint, entries by date.
let ixRev = -1, IX = null;
function index() {
  if (ixRev === revision() && IX) return IX;
  const byHash = new Map(), byRef = new Map(), byDate = new Map(), push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const t of view().list) { push(byDate, t.d, t); for (const s of t.s || []) { if (s.h) push(byHash, s.h, { rec: s, tx: t }); if (s.ref) push(byRef, s.ref, { rec: s, tx: t }); } }
  ixRev = revision(); return (IX = { byHash, byRef, byDate });
}
const priorRecs = (hash, ref) => { const I = index(); return I.byHash.get(hash) || (ref && I.byRef.get(ref)) || null; };
export function findDuplicate(hash, ref) { const r = priorRecs(hash, ref); return r ? r[0].tx : null; }
export const findSlip = (hash, ref) => priorRecs(hash, ref) || []; // every entry this picture is attached to: [{rec, tx}]

// ---------- one file -> slip draft ----------
export async function processFile(file, onProgress, accounts = []) {
  const buf = await file.arrayBuffer(); const hash = (await sha256Hex(buf)).slice(0, 24);
  const img = await loadImage(file); const canvas = draw(img, 1600);
  const blob = await toBlob(draw(img, 1100), 0.6); // stored copy: small but still easy to read
  const slip = { id: uid('s'), name: file.name, hash, blob, url: URL.createObjectURL(blob), ref: '', text: '', amount: NaN, date: '', time: '', memo: '', acct: '', acctName: '', type: 'o', problems: [] };
  slip.imgId = slip.id; // several entries can share one slip image (see splitSlip)
  const qr = await readQr(canvas); slip.ref = qrRef(qr);
  // Already in the books (every part of it)? Then there is nothing to read: skip the slow text reading entirely.
  const prior = priorRecs(hash, slip.ref);
  const paid = prior ? prior.reduce((s, r) => s + (r.rec.amt || 0), 0) : 0; // (parts that share an entry are stored as one attachment, so count money as well as parts)
  if (prior && (prior.length >= (prior[0].rec.sp || 1) || (prior[0].rec.tot > 0 && paid >= prior[0].rec.tot - 0.005))) { slip.fastDup = true; slip.date = prior[0].tx.d; slip.amount = round2(prior.reduce((s, r) => s + (r.rec.amt || 0), 0)); slip.catOk = true; return slip; }
  const h = await acquire();
  try {
    try { slip.text = await readSlipText(canvas, onProgress, h); Object.assign(slip, pick(parseSlipText(slip.text), slip.ref)); }
    catch (e) { slip.problems.push('อ่านตัวอักษรไม่สำเร็จ กรอกยอดและวันที่เอง'); slip.readFailed = true; }
    // Date and time, most reliable source first: the QR's transaction number, then the printed number, then the header text.
    const fromQr = refDate(qrRef(qr), true), fromNo = refDate(slip.ref) || refDateInText(slip.text), read = slip.date ? { date: slip.date, time: slip.time } : null;
    if (fromQr) { slip.date = fromQr.date; slip.time = fromQr.time; slip.dateSrc = 'qr'; }
    else if (read && fromNo && read.date === fromNo.date) { slip.time = read.time || fromNo.time; slip.dateSrc = 'both'; }
    else if (!slip.readFailed && (!read || !fromNo)) {
      // only one source (or none): take a focused second look at the header before trusting it
      let hd = null; try { hd = parseSlipText(await readHeaderAgain(canvas, h)); } catch { }
      const one = read || fromNo;
      if (one && hd && hd.date === one.date) { slip.date = one.date; slip.time = one.time || hd.time; slip.dateSrc = 'confirmed'; }
      else if (one && !(hd && hd.date)) { slip.date = one.date; slip.time = one.time || ''; slip.dateSrc = read ? 'text' : 'number'; }
      else if (!one && hd && hd.date) { slip.date = hd.date; slip.time = hd.time; slip.dateSrc = 'header'; }
      else if (one && hd && hd.date) { slip.date = one.date; slip.time = one.time || ''; slip.dateGuess = true; slip.problems.push('อ่านวันที่ได้ไม่ตรงกันสองรอบ โปรดตรวจ'); }
      else slip.date = '';
    } else if (read && fromNo) { // text and number disagree: the header decides, otherwise a person does
      let hd = null; try { hd = parseSlipText(await readHeaderAgain(canvas, h)); } catch { }
      const win = hd && hd.date === fromNo.date ? fromNo : hd && hd.date === read.date ? read : null;
      if (win) { slip.date = win.date; slip.time = win.time || slip.time; slip.dateSrc = 'confirmed'; }
      else { slip.date = fromNo.date; slip.time = fromNo.time; slip.dateGuess = true; slip.problems.push('วันที่ในหัวสลิปกับเลขที่รายการไม่ตรงกัน โปรดตรวจ'); }
    }
    // Memo, second opinion: the foot of the slip read on its own (enlarged, contrast stretched). The better of the two
    // readings is kept: the one whose amounts add up to the slip, then the one whose words are recognised.
    if (!slip.readFailed && !(slip.bulk && slip.memo)) {
      let fused = '';
      try { const f = await readMemoFused(canvas, h), m2 = parseSlipText(f.text).memo; fused = f.memo; slip.memoDbg = f.dbg; slip.memo1 = slip.memo; slip.memo2 = m2; slip.memoF = fused;
        slip.memo = betterMemo(slip.memo, m2, slip.amount, slip.type);
        if (fused && (addsUp(fused, slip.amount) || !addsUp(slip.memo, slip.amount))) slip.memo = fused;
        slip.memo = tidyThai(mergeMarks(mergeMarks(slip.memo, slip.memo1), m2)); } catch { }
      // Third look, Thai only, when the memo still names nothing we know. Its reading is taken only if it names a category confidently.
      const sure = m => !!m && (!!DB.learned[nz(m)] || (match(m, 0, slip.type)[0]?.s || 0) >= 0.8);
      if (!fused && !sure(slip.memo)) {
        try { const m3 = fixLookalikes(parseSlipText(await readMemoThai(canvas)).memo); slip.memo3 = m3;
          if (m3 && m3 !== slip.memo && sure(m3) && !memoParts(slip.memo).parts) slip.memo = m3; } catch { }
      }
    }
    // Account check, second opinion: unless the first read already shows the company account as sender, look again.
    if (accounts.length && !slip.readFailed && accountStatus(slip, accounts) !== 'mine' && (slip.amount > 0 || slip.accts?.length || /สำเร็จ|โอนเงิน|จำนวน|transfer|amount/i.test(slip.text))) {
      const again = async v => { const t = await readAccountsAgain(canvas, v, h); return { t, a: acctTokens(t.split(/\n+/)).map(x => x.d) }; };
      try {
        const r2 = await again(0); slip.text2 = r2.t; slip.accts2 = r2.a;
        // Third opinion when the second read found nothing or disagrees with the first.
        if (accountStatus(slip, accounts) === 'unsure' || globalThis.__allReads) { const r3 = await again(1); slip.text3 = r3.t; slip.accts3 = r3.a; }
      } catch { if (!slip.accts2) slip.accts2 = null; }
    }
  } finally { release(h); }
  // Is this picture a transfer slip at all? Count independent signs; a photo of something else has at most one.
  const signs = (slip.amount > 0) + !!slip.acct + !!qr + !!slip.date + /สำเร็จ|โอนเงิน|จำนวน|ธรรมเนียม|อ้างอิง|transfer|successful|amount|fee/i.test(slip.text);
  slip.notSlip = !slip.readFailed && signs <= 1 && !/\d{3,}/.test(slip.acct || '');
  if (!(slip.amount > 0)) slip.problems.push('อ่านยอดเงินไม่ได้');
  if (!slip.date) { slip.date = today(); slip.dateGuess = true; slip.problems.push('อ่านวันที่ไม่ได้ ใช้วันนี้แทน'); }
  else if (!slip.dateGuess && (slip.date > addDays(today(), 1) || dayDiff(today(), slip.date) > 730)) { slip.dateGuess = true; slip.problems.push('วันที่ที่อ่านได้ดูผิดปกติ โปรดตรวจ'); } // a misread year
  return slip;
}
const pick = (p, qr) => ({ amount: p.amount, date: p.date, time: p.time, memo: p.memo, ref: qr || p.ref, acct: p.acct, accts: p.accts, acctName: p.acctName, bulk: p.bulk, payee: p.payee });

// ---------- decide: duplicate / attach to an existing entry / ask / new ----------
const noteAmounts0 = n => [...String(n || '').matchAll(/=\s*([\d.,+\s]+)/g)].flatMap(m => m[1].split('+').map(x => parseFloat(x.replace(/[,\s]/g, '')))).filter(x => x > 0);
const same = (a, b) => Math.abs(a - b) < 0.005;
// partial amounts inside one entry: from the Excel formula (=110+985+110) when imported, else from the note (A=110, B=985)
const partsOf = t => (t.p && t.p.length ? t.p : noteAmounts0(t.n));

// How a slip's purpose (from its memo, group name or biller) relates to an entry's category.
//  'agree'    the memo confidently names this category (or the user picked it)
//  'agree'    ... or the entry's note contains the memo's words ("เรียนทำอาหาร" ~ note "ค่าเรียนทำอาหาร=2600")
//  'conflict' the memo confidently names a different category
//  'unknown'  the memo is empty or says nothing recognisable
export function relOf(slip, t) {
  if (slip.catManual) return slip.cat === t.c ? 'agree' : 'conflict';
  const m = nz(slip.memo); if (m.length >= 3 && t.n && nz(t.n).includes(m)) return 'agree'; // the entry's own note says the same words
  const g = slip.alts || []; // what the words alone say (no guessing from the amount)
  if ((slip.cat === t.c && slip.catScore >= 0.8) || g.some(x => x.c === t.c && x.s >= 0.8)) return 'agree';
  if (g.length && g[0].s >= 0.8 && !g.some(x => x.c === t.c && x.s >= 0.5)) return 'conflict';
  return 'unknown';
}
// ---------- the matcher ----------
// All waiting slips are judged together, strongest evidence first, so a weak guess never takes a place that a
// better-fitting slip needs. A slip is attached by itself only when the evidence leaves no reasonable doubt:
//   1. amount, day and purpose all agree with one entry
//   2. it is the only entry of that day with exactly this amount, and the memo does not point elsewhere
//   3. same day, same purpose, and the slips of that day add up to the entry's total exactly
//   4. exact amount and same purpose one day apart (booked the day before/after it was paid), nothing on the day itself
//   5. same day, same purpose, and the amount fits inside what is still open in that entry
// Everything else waits for a person. The slips on an entry never add up to more than the entry.
// rows: [{amount,date,dateGuess,time,memo,ref,hash,imgId,type,cat,catScore,alts,choice}] -> Map(row -> decision)
export function plan(rows) {
  const { catById, byId } = view(), I = index(), out = new Map();
  const claimed = new Map(), claim = (id, amt) => { const a = claimed.get(id); if (a) a.push(amt); else claimed.set(id, [amt]); };
  const used = t => (t.s || []).reduce((s, x) => s + (x.amt || 0), 0) + (claimed.get(t.id) || []).reduce((s, x) => s + x, 0);
  const closedOf = s => s.type === 'o' && isClosed(s.date);
  let todo = []; const seen = new Map();
  for (const s of rows) {
    let dupInBatch = false;
    for (const k of ['h:' + s.hash, s.ref ? 'r:' + s.ref : '']) { if (!k) continue; const first = seen.get(k); if (first === undefined) seen.set(k, s.imgId); else if (first !== s.imgId) dupInBatch = true; }
    if (s.choice && !s.probe) { if (s.choice.kind === 'attach') claim(s.choice.id, s.amount); continue; }
    // Same picture already attached? For a slip split into several entries each part is judged by its own amount,
    // so a part saved earlier does not block the parts still waiting.
    const prior = priorRecs(s.hash, s.ref), hit = prior && (prior.find(r => !s.split || same(r.rec.amt || 0, s.amount)) || (prior.reduce((x, r) => x + (r.rec.amt || 0), 0) >= s.split.total - 0.005 ? prior[0] : null));
    if (hit) { out.set(s, { kind: 'dup', target: hit.tx, why: 'สลิปใบนี้เคยอัปโหลดแล้ว' }); continue; }
    if (dupInBatch) { out.set(s, { kind: 'dup', why: 'ซ้ำกับสลิปอีกใบในชุดนี้' }); continue; }
    if (!(s.amount > 0)) { out.set(s, { kind: 'new', why: '' }); continue; }
    todo.push(s);
  }
  // Entries near the slip's day that could take it, given what is already attached or claimed.
  const candsOf = s => {
    const cands = [], at = s.time ? s.date + ' ' + s.time : '';
    for (let k = -3; k <= 3; k++) for (const t of I.byDate.get(addDays(s.date, k)) || []) {
      if (t.t !== s.type || (catById.get(t.c)?.type === 'wd' && s.type === 'o')) continue;
      const dd = Math.abs(k), slips = t.s || [], taken = claimed.get(t.id) || [], rel = relOf(s, t), room = t.a - used(t) + 0.005;
      if (same(t.a, s.amount)) {
        if (!slips.length && !taken.length) cands.push({ t, dd, rel, exact: true, part: false });
        else if (at && slips.some(x => x.at === at && same(x.amt || t.a, s.amount))) cands.push({ t, dd, rel, exact: true, part: false, twin: true });
      } else if (t.a > s.amount && s.amount <= room) {
        const parts = partsOf(t), need = parts.filter(x => same(x, s.amount)).length, have = slips.filter(x => same(x.amt || 0, s.amount)).length + taken.filter(x => same(x, s.amount)).length;
        if (need > have) cands.push({ t, dd, rel, exact: true, part: true });
        else if (dd <= 1 && rel === 'agree') cands.push({ t, dd, rel, exact: false, part: true, sub: true });
      }
    }
    return cands.sort((a, b) => a.dd - b.dd || (b.exact - a.exact) || ((a.rel === 'conflict') - (b.rel === 'conflict')) || (a.part - b.part));
  };
  const attach = (s, c, why, cands) => { out.set(s, { kind: 'attach', target: c.t, cands: cands || [c], part: c.part, sub: c.sub, why }); claim(c.t.id, s.amount); };
  const run = rule => { const rest = []; for (const s of todo) { const c = s.dateGuess ? null : candsOf(s), r = c && !c.some(x => x.twin) ? rule(s, c) : null; if (r) attach(s, r[0], r[1], c); else rest.push(s); } todo = rest; };
  // 1. amount, day and purpose
  // (two entries of the same category on the same day with this amount are interchangeable: the whole entry first, then book order)
  run((s, c) => { const x = c.filter(k => k.dd === 0 && k.exact && k.rel === 'agree'); return x.length && x.every(k => k.t.c === x[0].t.c) ? [x.find(k => !k.part) || x[0], 'ยอด วันที่ และหมวดตรงกับรายการที่บันทึกไว้แล้ว'] : null; });
  // 2. the only exact amount that day, memo not pointing elsewhere
  run((s, c) => { const x = c.filter(k => k.dd === 0 && k.exact); return x.length === 1 && x[0].rel !== 'conflict' ? [x[0], x[0].part ? 'ยอดและวันที่ตรงกับยอดย่อยของรายการที่บันทึกไว้แล้ว' : 'ยอดและวันที่ตรงกับรายการที่บันทึกไว้แล้ว'] : null; });
  // 2b. another part of the same slip already sits in an entry of that day, and this part is exactly one of that entry's
  //     amounts or exactly what is left of it: the slip as a whole pays that entry
  run((s, c) => {
    if (!s.split) return null; const homes = new Set(); for (const [r, d] of out) if (r.imgId === s.imgId && d.kind === 'attach' && d.target.d === s.date) homes.add(d.target.id);
    const x = c.filter(k => k.dd === 0 && homes.has(k.t.id) && (k.exact || same(k.t.a - used(k.t), s.amount)));
    if (x.length !== 1) { const t = homes.size === 1 && byId.get([...homes][0]); if (!x.length && t && same(t.a - used(t), s.amount)) return [{ t, dd: 0, rel: relOf(s, t), part: true, sub: true }, 'อีกส่วนของสลิปใบเดียวกันอยู่ในรายการนี้ และยอดนี้เท่ากับยอดที่เหลือของรายการพอดี']; return null; }
    return [x[0], 'อีกส่วนของสลิปใบเดียวกันอยู่ในรายการนี้ และยอดตรงกับยอดย่อยของรายการ'];
  });
  // 3. the day's slips of one purpose add up to the entry exactly (all of them, or the one combination that does)
  const groups = new Map();
  for (const s of todo) {
    if (s.dateGuess) continue; const c = candsOf(s); if (c.some(x => x.twin)) continue;
    const day = c.filter(k => k.dd === 0 && k.rel === 'agree'); if (day.length !== 1) continue; // one entry of that purpose that day
    const g = groups.get(day[0].t.id); if (g) g.push(s); else groups.set(day[0].t.id, [s]);
  }
  for (const [id, g] of groups) {
    const t = byId.get(id), room = round2(t.a - used(t)), total = round2(g.reduce((x, s) => x + s.amount, 0)); let pick = null;
    if (same(total, room)) pick = g;
    else if (total > room && g.length <= 18) { // the one combination that fills the entry exactly
      const sols = new Map(), amt = g.map(s => Math.round(s.amount * 100)), goal = Math.round(room * 100);
      (function walk(i, sum, set) { if (sols.size > 1 || sum > goal) return; if (sum === goal && set.length) { sols.set(set.map(k => amt[k]).sort((a, b) => a - b).join(','), set); return; } for (let k = i; k < g.length; k++) walk(k + 1, sum + amt[k], [...set, k]); })(0, 0, []);
      if (sols.size === 1) pick = [...sols.values()][0].map(k => g[k]);
    }
    if (pick) for (const s of pick) { attach(s, { t, part: !same(t.a, s.amount), sub: true }, 'วันและหมวดตรงกับรายการ และยอดสลิปของวันนั้นรวมกันเท่ากับยอดรายการพอดี'); todo.splice(todo.indexOf(s), 1); }
  }
  // 4. booked a day before or after it was paid (daily wages are): exact amount, same purpose, nothing exact on the day itself
  run((s, c) => { if (!closedOf(s) || c.some(k => k.dd === 0 && k.exact && k.rel !== 'conflict')) return null; const x = c.filter(k => k.dd === 1 && k.exact && k.rel === 'agree'); return x.length === 1 ? [x[0], 'ยอดและหมวดตรงกับรายการที่ลงไว้ต่างกัน 1 วัน และไม่มีรายการอื่นที่ยอดตรง'] : null; });
  // 5. same day, same purpose, fits inside the entry's total
  run((s, c) => { if (c.some(k => k.exact && (k.dd === 0 || (k.dd === 1 && k.rel !== 'conflict')))) return null; const x = c.filter(k => k.dd === 0 && k.sub && (closedOf(s) || k.t.src === 'excel')); return x.length === 1 ? [x[0], 'วันและหมวดตรงกับรายการที่บันทึกไว้ และยอดรวมอยู่ในรายการนั้นได้'] : null; });
  // The rest: a person decides.
  for (const s of todo) {
    const closed = closedOf(s), all = candsOf(s), cands = all.filter(c => closed || c.dd <= 1 || c.rel === 'agree');
    if (!cands.length) {
      // Reconciled period: a slip with no match is part of some existing entry, so it waits for a person and is never
      // added as a new expense. (The last imported day itself is open: the books stop part-way through it.)
      out.set(s, closed ? { kind: 'ask', cands: roomFor(s, claimed), covered: true, locked: true, why: 'สลิปนี้อยู่ในช่วงที่ยอดปิดแล้ว และไม่พบรายการที่ยอด วัน และหมวดเข้ากัน' } : { kind: 'new', why: '' }); continue;
    }
    const twin = cands.find(c => c.twin), day = cands.filter(c => c.dd === 0 && c.exact), top = cands[0];
    const why = twin ? 'มีรายการยอดและเวลาโอนเดียวกันพร้อมสลิปอยู่แล้ว อาจเป็นสลิปซ้ำ'
      : s.dateGuess ? 'ยอดตรงกับรายการเดิม แต่อ่านวันที่จากสลิปไม่ได้'
        : day.length > 1 ? 'มีมากกว่าหนึ่งรายการที่ยอดและวันที่ตรงกัน'
          : day.length === 1 && day[0].rel === 'conflict' ? 'ยอดและวันที่ตรงกับรายการเดิม แต่โน้ตในสลิปชี้ไปอีกหมวด (' + (catById.get(s.cat)?.name || '') + ')'
            : top.sub ? 'วันและหมวดตรงกับรายการเดิม แต่ยังไม่แน่ใจว่ายอดนี้รวมอยู่ในรายการไหน'
              : top.dd ? 'ยอดตรงกับรายการเดิม แต่วันที่ต่างกัน' : 'ยอดนี้ตรงกับยอดย่อยของรายการเดิม';
    const extra = closed ? roomFor(s, claimed).filter(x => !cands.some(c => c.t.id === x.t.id)) : [];
    out.set(s, { kind: 'ask', cands: [...cands, ...extra], twin: !!twin, why, locked: closed });
  }
  return out;
}
// Decide every waiting row (rows the user already answered keep their answer and their claim).
export function decideAll(rows) { const m = plan(rows); for (const [s, d] of m) s.dec = d; return m; }
// What the matcher thinks of one row, ignoring the answer the user gave earlier (for the review dialog).
export function decideFor(slip, rows) { const probe = { ...slip, probe: true }; return plan(rows.map(r => r === slip ? probe : r)).get(probe) || { kind: 'new', why: '' }; }
// Which bank account paid? 'mine' = the company's account, 'other' = clearly another account (discard),
// 'unsure' = could not read it or it is one digit off (ask the user), 'none' = no account configured yet.
const editDist1 = (a, b) => { if (a === b) return false; if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, d = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; } else { if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } } } return true; };
export function accountStatus(slip, accounts) {
  if (!accounts || !accounts.length) return 'none';
  const a1 = slip.accts && slip.accts.length ? slip.accts : (slip.acct ? [slip.acct] : []), a2 = slip.accts2 || [], a3 = slip.accts3 || [];
  const is = d => accounts.some(a => a.d === d), near = d => accounts.some(a => editDist1(a.d, d) || (a.d.length >= 4 && d.includes(a.d)) || (d.length >= 4 && a.d.includes(d)));
  const seen = t => accounts.some(a => new RegExp('(^|[^\\d.,])' + a.d + '(?!\\d)').test(t || ''));
  if (is(a1[0]) || is(a2[0]) || is(a3[0])) return 'mine';              // any read shows the company account as the sender
  // Money coming IN: another account sends, the company account is the receiver (the second account, lower on the slip).
  // Every read that found two accounts must agree, and at least two reads must say so. The owner keys income in by hand.
  const pairs = [a1, a2, a3].filter(a => a.length >= 2);
  if (pairs.length >= 2 && pairs.every(a => !is(a[0]) && !near(a[0]) && is(a[1]))) return 'in';
  // Any trace of the company account anywhere, or a near miss: a person decides.
  const all = [...a1, ...a2, ...a3];
  if (all.some(is) || all.some(near) || seen(slip.text) || seen(slip.text2) || seen(slip.text3)) return 'unsure';
  if (!all.length) return 'unsure';                                    // no account could be read at all
  if (!slip.accts2) return a1.length >= 2 ? 'other' : 'unsure';        // focused reads unavailable: only an unambiguous first read counts
  // Discard only when the focused reads point at one and the same other sender, and something confirms it:
  // the first read, the other focused read, or a second account read cleanly beside it.
  const F = [a2[0], a3[0]].filter(Boolean);
  if (F.length && F.every(x => x === F[0]) && (F[0] === a1[0] || F.length === 2 || a2.length >= 2 || a3.length >= 2)) return 'other';
  return 'unsure';
}
const addsUp = (m, amount) => { const { parts } = memoParts(m || ''); return !!parts && parts.length > 1 && parts.every(p => p.amt != null) && Math.abs(parts.reduce((s, p) => s + p.amt, 0) - amount) < 0.005; };
// Two readings of the same memo: which one to believe.
export function betterMemo(a, b, amount, type = 'o') {
  a = (a || '').trim(); b = (b || '').trim(); if (!a || !b || a === b) return b || a;
  const q = m => { const { parts } = memoParts(m); let v = (match(m, 0, type)[0]?.s || 0);
    if (parts && parts.length > 1 && parts.every(p => p.amt != null) && Math.abs(parts.reduce((s, p) => s + p.amt, 0) - amount) < 0.005) v += 2; // its amounts add up to the slip
    return v; };
  const qa = q(a), qb = q(b);
  if (qa < 2 && qb < 2) { // neither adds up: a number that only one reading sees is a misread word ("น้ำ" read as "11")
    const na = memoParts(a), nb = memoParts(b);
    if (na.words.length === nb.words.length && !na.parts !== !nb.parts) return na.parts ? b : a;
  }
  return qa > qb + 0.02 ? a : b; // nothing between them: the enlarged reading
}
// One slip, several purposes: a memo like "Shipping 490 bg 210" whose numbers add up to the slip total
// becomes one row per purpose, all pointing at the same slip image.
// an amount, or a small sum written out: 264 · 1,425.50 · 56+61 · 1425-14
const NUM = /^(\d[\d,]*(?:\.\d{1,2})?(?:[+\-]\d[\d,]*(?:\.\d{1,2})?)*)(?:บาท|บ\.?|฿|\.-)?$/;
const numVal = w => { let v = 0; for (const m of w.match(NUM)[1].replace(/,/g, '').matchAll(/([+\-]?)(\d+(?:\.\d+)?)/g)) v += (m[1] === '-' ? -1 : 1) * parseFloat(m[2]); return round2(v); };
const UNIT = /^(items?|pcs?|ea|ชิ้น|อัน|กล่อง|ใบ|คน|วัน|ตัว|ชุด|รายการ|ขวด|แพ็ค|แพค|ลัง|เดือน|ครั้ง|รอบ|เครื่อง|ถุง|ม้วน|แผ่น|เล่ม|คู่|ห่อ|ซอง|โหล|คัน|เที่ยว)$/i;
function memoParts(memo) {
  const raw = String(memo).replace(/[=:]/g, ' ').replace(/(\d)\s*([+\-])\s*(?=\d)/g, '$1$2').split(/[\s,;/&]+/).filter(w => w && !/^[+\-]+$/.test(w)), isNum = w => NUM.test(w), val = numVal;
  const words = []; for (let i = 0; i < raw.length; i++) { if (isNum(raw[i]) && /^\d+$/.test(raw[i]) && UNIT.test(raw[i + 1] || '')) { words.push(raw[i] + '\u00a0' + raw[++i]); } else words.push(raw[i]); } // "5 item" is a count
  if (!words.some(isNum)) return { words, parts: null };
  const parts = [];
  if (isNum(words[0])) { let cur = null; for (const w of words) { if (isNum(w)) { cur = { label: '', amt: val(w) }; parts.push(cur); } else cur.label += (cur.label ? ' ' : '') + w; } } // "490 shipping 210 bg"
  else { let label = []; for (const w of words) { if (isNum(w)) { parts.push({ label: label.join(' '), amt: val(w) }); label = []; } else label.push(w); } if (label.length) parts.push({ label: label.join(' '), amt: null }); } // "shipping 490 bg 210", "ems 37 ตีกลับ"
  return { words, parts };
}
// Labels with no amounts ("ems ตีกลับ"): cut the memo into pieces that each name a different category with confidence.
function labelSegments(words, type) {
  const n = words.length; if (n < 2 || n > 7) return null; let best = null;
  for (let mask = 1; mask < (1 << (n - 1)); mask++) {
    const segs = []; let cur = [words[0]];
    for (let i = 1; i < n; i++) { if ((mask >> (i - 1)) & 1) { segs.push(cur.join(' ')); cur = [words[i]]; } else cur.push(words[i]); }
    segs.push(cur.join(' '));
    const ms = segs.map(s => match(s, 0, type)[0]);
    if (ms.some(m => !m || m.s < 0.8) || ms.some((m, i) => i && m.c === ms[i - 1].c)) continue;
    const score = Math.min(...ms.map(m => m.s)) - segs.length * 0.001;
    if (!best || score > best.score) best = { score, segs, cats: ms.map(m => m.c) };
  }
  return best;
}
// One slip, several purposes -> one row per purpose, all pointing at the same slip image.
//  1. amounts written in the memo that add up to the slip ("Shipping 490 bg 210", "490 shipping 210 bg")
//  2. one amount left out: it is the remainder ("ems 37 ตีกลับ")
//  3. no amounts at all: accepted only when that day's entries in those categories add up to the slip exactly
export function splitSlip(slip) {
  if (!(slip.amount > 0) || !slip.memo || slip.split) return [slip];
  slip.multi = null;
  const rows = parts => parts.map((p, i) => ({ ...slip, multi: null, id: slip.id + '-' + (i + 1), imgId: slip.imgId || slip.id, amount: round2(p.amt), memo: p.label, split: { i: i + 1, n: parts.length, total: slip.amount, memo: slip.memo }, problems: [...slip.problems], res: undefined, dec: undefined, choice: undefined }));
  const { words, parts } = memoParts(slip.memo);
  if (parts) {
    if (parts.length < 2 || parts.some(p => !p.label || !/[A-Za-zก-๙]/.test(p.label) || (p.amt != null && !(p.amt > 0)))) return [slip];
    const missing = parts.filter(p => p.amt == null), sum = parts.reduce((s, p) => s + (p.amt || 0), 0);
    if (!missing.length && Math.abs(sum - slip.amount) < 0.005) return rows(parts);
    if (missing.length === 1 && slip.amount - sum > 0.004) {
      if (parts.length === 2) { // "ข้าว 11 อฟ": one number and a rest that names nothing, while the words alone are one known purpose
        const rest = match(missing[0].label, 0, slip.type)[0], whole = match(words.filter(w => !NUM.test(w)).join(' '), 0, slip.type)[0];
        if (!(rest && rest.s >= 0.5) && !/\d/.test(missing[0].label) && whole && whole.s >= 0.8) return [slip];
      }
      missing[0].amt = round2(slip.amount - sum); return rows(parts);
    }
    return [slip];
  }
  if (DB.learned[nz(slip.memo)]) return [slip];                       // the user already said what this memo is
  const seg = labelSegments(words, slip.type); if (!seg) return [slip];
  slip.multi = seg.segs;                                              // names several categories; amounts still unknown
  if (slip.dateGuess) return [slip];
  const day = (index().byDate.get(slip.date) || []).filter(t => t.t === slip.type);
  // what each named category still has open that day: a whole entry without slips, or any part of it not yet covered
  const options = seg.cats.map(c => {
    const o = new Set();
    for (const t of day) {
      if (t.c !== c) continue; const slips = t.s || [], room = t.a - slips.reduce((x, y) => x + (y.amt || 0), 0) + 0.005, parts = partsOf(t);
      if (!slips.length) o.add(round2(t.a));
      for (const x of parts) if (x <= room && parts.filter(y => same(y, x)).length > slips.filter(y => same(y.amt || 0, x)).length) o.add(round2(x));
    }
    return [...o];
  });
  if (options.some(o => !o.length)) return [slip];
  const combos = []; (function walk(i, pick, sum) { if (combos.length > 1) return; if (i === options.length) { if (Math.abs(sum - slip.amount) < 0.005) combos.push(pick); return; } for (const a of options[i]) walk(i + 1, [...pick, a], sum + a); })(0, [], 0);
  if (combos.length !== 1) return [slip];
  slip.multi = null; return rows(combos[0].map((a, i) => ({ label: seg.segs[i], amt: a })));
}
// Last date covered by the imported books (cached per data revision).
let liRev = -1, liDate = '';
function lastImported() { if (liRev !== revision()) { liRev = revision(); liDate = ''; for (const t of view().list) if (t.src === 'excel' && t.d > liDate) liDate = t.d; } return liDate; }
// Books that are already reconciled: everything up to the lock date set in Settings, and in any case everything
// before the last day of the Excel import. A slip dated in there documents an existing entry; it can be attached
// to one, never added as a new expense.
export const beforeImport = date => date < lastImported();
export const isClosed = date => (!!DB.settings.lockDate && date <= DB.settings.lockDate) || beforeImport(date);
// For the review dialog: entries of that day (and same-purpose ones a day either side) that still have room for this slip.
// Entries whose category the memo agrees with come first; ones it contradicts come last.
function roomFor(slip, claimed) {
  const { catById } = view(), I = index(), out = [], rank = { agree: 0, unknown: 1, conflict: 2 };
  for (const k of [0, -1, 1]) for (const t of I.byDate.get(addDays(slip.date, k)) || []) {
    if (t.t !== 'o' || catById.get(t.c)?.type === 'wd') continue; const rel = relOf(slip, t); if (k && rel !== 'agree') continue;
    const used = (t.s || []).reduce((s, x) => s + (x.amt || 0), 0) + (claimed.get(t.id) || []).reduce((s, x) => s + x, 0);
    if (used + slip.amount <= t.a + 0.005) out.push({ t, dd: Math.abs(k), rel, part: true, loose: true });
  }
  return out.sort((a, b) => rank[a.rel] - rank[b.rel] || a.dd - b.dd).slice(0, 14);
}
export function categorize(slip) {
  slip.alts = [];
  if (slip.bulk && !slip.memo) { // a group transfer: the saved group's name says what it is (e.g. "รายวัน 1")
    const g = slip.bulk.name ? match(slip.bulk.name, slip.amount, slip.type)[0] : null;
    if (g && g.s >= 0.6) { slip.res = { c: g.c, s: g.s, why: 'ชื่อกลุ่มโอน “' + slip.bulk.name + '”: ' + g.why }; slip.cat = g.c; slip.catScore = g.s; slip.catOk = true; slip.alts = [{ c: g.c, s: Math.max(g.s, 0.8) }]; return; }
  }
  if (slip.multi && !slip.catManual) { // several purposes in one memo but no amounts: a person splits it or picks one category
    const r = match(slip.memo, slip.amount, slip.type)[0];
    slip.res = r ? { ...r, why: 'โน้ตมีหลายรายการ (' + slip.multi.join(', ') + ') แต่ไม่มียอดแยก' } : null; slip.cat = ''; slip.catScore = 0; slip.catOk = false; return;
  }
  const bc = slip.bulk && !slip.memo && DB.settings.bulkCat && view().catById.get(DB.settings.bulkCat);
  if (bc) { slip.res = { c: bc.id, s: 1, why: 'สลิปโอนกลุ่มที่ไม่มีโน้ต จัดเข้าหมวดที่ตั้งไว้' }; slip.cat = bc.id; slip.catScore = 1; slip.catOk = true; slip.alts = [{ c: bc.id, s: 1 }]; return; }
  if (!slip.memo && slip.payee) { // a bill payment: the biller's name stands in for the memo
    const g = match(slip.payee, 0, slip.type)[0];
    if (g && g.s >= 0.8) { slip.res = { c: g.c, s: g.s, why: 'จ่ายบิลให้ “' + slip.payee + '”: ' + g.why }; slip.cat = g.c; slip.catScore = g.s; slip.catOk = true; slip.alts = [{ c: g.c, s: g.s }]; return; }
  }
  const r = match(slip.memo, slip.amount, slip.type)[0];
  slip.alts = slip.memo ? match(slip.memo, 0, slip.type) : [];
  slip.res = r || null; slip.cat = r && r.s >= 0.5 ? r.c : ''; slip.catScore = r ? r.s : 0; slip.catOk = !!r && r.s >= 0.8; // below 0.8 the user is asked before saving
}
