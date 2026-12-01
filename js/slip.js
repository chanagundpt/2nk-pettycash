// Slip pipeline: image -> (shrink, hash, QR ref, OCR text) -> fields -> what to do with it.
// The reader is isolated in readSlipText() so another slip-reading engine can be plugged in later.
import { DB, view, revision } from './store.js?v=1201d';
import { match } from './match.js?v=1201d';
import { loadScript, sha256Hex, round2, today, ymd, dayDiff, addDays, nz, MS, MF, uid } from './util.js?v=1201d';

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
export async function stopReader() { clearTimeout(stopT); if (POOL.some(x => x.busy)) return; for (const h of POOL.splice(0)) { try { await h.w?.terminate(); } catch { } } }
export async function readSlipText(canvas, onProgress, h) {
  h.onProgress = onProgress; const { data } = await h.w.recognize(canvas);
  return data.text || '';
}

function draw(img, maxSide) {
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height); return c;
}
const toBlob = (canvas, q = 0.82) => new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
async function loadImage(file) {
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
function monthOf(word) {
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
  const cy = new Date().getFullYear(); let y = Math.floor(cy / 10) * 10 + +m[1]; if (y > cy) y -= 10;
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
const fixYear = y => { y = +y; if (y < 100) { y += 2500; } return y > 2400 ? y - 543 : y < 1970 ? y + 2000 : y; };
export function parseSlipText(text) {
  text = String(text || '').replace(/\u0e4d\u0e32/g, '\u0e33'); // OCR often splits sara am into two marks
  const rawLines = String(text || '').split(/\n+/).filter(l => l.trim()), lines = rawLines.map(l => l.replace(/\s+/g, ' ').trim());
  const out = { amount: NaN, date: '', time: '', memo: '', ref: '', acct: '', acctName: '', bulk: null };
  // amount
  const cand = [];
  lines.forEach((l, i) => {
    const s = l.replace(/(\d)\s*,\s*(\d{3})/g, '$1,$2').replace(/(\d)\s*\.\s*(\d{2})(?!\d)/g, '$1.$2');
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
  // memo
  const key = /(บันทึก\s*ช่วย\s*จำ|ช่วย\s*จำ|บันทึก|หมายเหตุ|memo|note|ข้อความ)\s*[:：.\-]*\s*(.*)$/i;
  for (let i = 0; i < lines.length && !out.memo; i++) {
    const m = lines[i].match(key);
    if (m) out.memo = (m[2] || '').trim() || (lines[i + 1] && !/สแกน|ตรวจสอบ|scan|verify/i.test(lines[i + 1]) ? lines[i + 1] : '');
  }
  return out;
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
  if (prior && prior.length >= (prior[0].rec.sp || 1)) { slip.fastDup = true; slip.date = prior[0].tx.d; slip.amount = round2(prior.reduce((s, r) => s + (r.rec.amt || 0), 0)); slip.catOk = true; return slip; }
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
  return slip;
}
const pick = (p, qr) => ({ amount: p.amount, date: p.date, time: p.time, memo: p.memo, ref: qr || p.ref, acct: p.acct, accts: p.accts, acctName: p.acctName, bulk: p.bulk });

// ---------- decide: duplicate / attach to an existing entry / ask / new ----------
const noteAmounts0 = n => [...String(n || '').matchAll(/=\s*([\d.,+\s]+)/g)].flatMap(m => m[1].split('+').map(x => parseFloat(x.replace(/[,\s]/g, '')))).filter(x => x > 0);
const same = (a, b) => Math.abs(a - b) < 0.005;
// partial amounts inside one entry: from the Excel formula (=110+985+110) when imported, else from the note (A=110, B=985)
const partsOf = t => (t.p && t.p.length ? t.p : noteAmounts0(t.n));

// slip: {amount,date,dateGuess,time,memo,ref,hash,type,cat}; claimed: Map txId -> [amounts] already taken by other slips of this batch
export function decide(slip, claimed = new Map(), batch = []) {
  const { catById } = view(), I = index();
  // Same picture already attached? For a slip split into several entries each part is judged by its own amount,
  // so a part saved earlier does not block the parts still waiting.
  const prior = priorRecs(slip.hash, slip.ref), hit = prior && prior.find(r => !slip.split || same(r.rec.amt || 0, slip.amount));
  if (hit) return { kind: 'dup', target: hit.tx, why: 'สลิปใบนี้เคยอัปโหลดแล้ว' };
  const list = []; for (let k = -3; k <= 3; k++) { const day = I.byDate.get(addDays(slip.date, k)); if (day) list.push(...day); }
  if (batch.some(b => b !== slip && b.imgId !== slip.imgId && ((b.hash === slip.hash) || (slip.ref && b.ref === slip.ref)) && batch.indexOf(b) < batch.indexOf(slip))) return { kind: 'dup', why: 'ซ้ำกับสลิปอีกใบในชุดนี้' };
  if (!(slip.amount > 0)) return { kind: 'new', why: '' };
  const at = slip.time ? slip.date + ' ' + slip.time : '', sure = !!slip.cat && slip.catScore >= 0.8, closed = slip.type === 'o' && isClosed(slip.date);
  const cands = [];
  for (const t of list) {
    if (t.t !== slip.type || (catById.get(t.c)?.type === 'wd' && slip.type === 'o')) continue;
    const taken = claimed.get(t.id) || [];
    const dd = Math.abs(dayDiff(t.d, slip.date)); if (dd > 3) continue;
    const slips = t.s || [];
    if (same(t.a, slip.amount)) {
      if (taken.length) continue;
      if (!slips.length) cands.push({ t, dd, part: false });
      else if (at && slips.some(s => s.at === at && same(s.amt || t.a, slip.amount))) cands.push({ t, dd, part: false, twin: true });
    } else if (t.a > slip.amount) {
      const parts = partsOf(t), need = parts.filter(x => same(x, slip.amount)).length, have = slips.filter(s => same(s.amt || 0, slip.amount)).length + taken.filter(x => same(x, slip.amount)).length;
      if (need > have) cands.push({ t, dd, part: true });
      // a typed total with no breakdown (imported from Excel): same day, same category, and the slips still fit inside it
      else if (!parts.length && dd === 0 && t.src === 'excel' && sure && t.c === slip.cat && slips.reduce((s, x) => s + (x.amt || 0), 0) + taken.reduce((s, x) => s + x, 0) + slip.amount <= t.a + 0.005) cands.push({ t, dd, part: true, sub: true });
    }
  }
  if (!cands.length) {
    // Reconciled period: a slip with no exact match is part of some existing entry, so it waits for a person and is
    // never added as a new expense. (The last imported day itself is open: the books stop part-way through it.)
    if (closed) return { kind: 'ask', cands: roomFor(slip, claimed), covered: true, locked: true, why: 'สลิปนี้อยู่ในช่วงที่ยอดปิดแล้ว และไม่พบรายการที่ยอดตรงกัน น่าจะรวมอยู่ในรายการใดรายการหนึ่งของวันนั้น' };
    return { kind: 'new', why: '' };
  }
  // An exact amount on the day or a day away is better evidence than "would fit inside a larger total".
  if (cands.some(c => !c.sub && c.dd <= 1)) for (let i = cands.length - 1; i >= 0; i--) if (cands[i].sub) cands.splice(i, 1);
  cands.sort((a, b) => a.dd - b.dd || (a.part - b.part));
  const twin = cands.find(c => c.twin);
  if (twin) return { kind: 'ask', cands, twin: true, locked: closed, why: 'มีรายการยอดและเวลาโอนเดียวกันพร้อมสลิปอยู่แล้ว อาจเป็นสลิปซ้ำ' };
  const dayAll = cands.filter(c => c.dd === 0), sameDay = dayAll.filter(c => !c.part);
  // In the reconciled period the amount and the day are facts while the memo's category is only a guess,
  // so a category mismatch does not stand in the way of a unique match there.
  const conflict = c => !closed && slip.cat && slip.catScore >= 0.8 && c.t.c !== slip.cat;
  if (!slip.dateGuess && sameDay.length === 1 && dayAll.length === 1 && !conflict(sameDay[0])) return { kind: 'attach', target: sameDay[0].t, cands, why: 'ยอดและวันที่ตรงกับรายการที่บันทึกไว้แล้ว' };
  if (!slip.dateGuess && dayAll.length === 1 && dayAll[0].part && !conflict(dayAll[0])) return { kind: 'attach', target: dayAll[0].t, cands, part: true, why: dayAll[0].sub ? 'วันและหมวดตรงกับรายการที่บันทึกไว้ และยอดรวมอยู่ในรายการนั้นได้' : 'ยอดและวันที่ตรงกับยอดย่อยของรายการที่บันทึกไว้แล้ว' };
  const pref = sure && !slip.dateGuess ? dayAll.filter(c => c.t.c === slip.cat && !c.sub) : []; // several matches that day: the memo's category decides
  if (pref.length === 1) return { kind: 'attach', target: pref[0].t, cands, part: pref[0].part, why: 'ยอด วันที่ และหมวดตรงกับรายการที่บันทึกไว้แล้ว' };
  // Paid a day after it was booked (daily wages are): one exact amount a day away, nothing on the day itself.
  const d1 = cands.filter(c => c.dd === 1);
  if (closed && !slip.dateGuess && !dayAll.length && d1.length === 1 && !d1[0].part && !(sure && d1[0].t.c !== slip.cat)) return { kind: 'attach', target: d1[0].t, cands, why: 'ยอดตรงกับรายการที่ลงไว้ต่างกัน 1 วัน และไม่มีรายการอื่นที่ยอดตรง' };
  const why = dayAll.length > 1 ? 'มีมากกว่าหนึ่งรายการที่ยอดและวันที่ตรงกัน'
    : sameDay.length === 1 ? 'ยอดและวันที่ตรงกัน แต่หมวดจากโน้ตไม่ตรงกับรายการเดิม'
      : cands[0].part ? 'ยอดนี้ตรงกับยอดย่อยในหมายเหตุของรายการเดิม' : slip.dateGuess ? 'ยอดตรงกับรายการเดิม แต่อ่านวันที่จากสลิปไม่ได้' : 'ยอดตรงกับรายการเดิม แต่วันที่ต่างกัน';
  return { kind: 'ask', cands, why, locked: closed };
}
// Which bank account paid? 'mine' = the company's account, 'other' = clearly another account (discard),
// 'unsure' = could not read it or it is one digit off (ask the user), 'none' = no account configured yet.
const editDist1 = (a, b) => { if (a === b) return false; if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, d = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; } else { if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } } } return true; };
export function accountStatus(slip, accounts) {
  if (!accounts || !accounts.length) return 'none';
  const a1 = slip.accts && slip.accts.length ? slip.accts : (slip.acct ? [slip.acct] : []), a2 = slip.accts2 || [], a3 = slip.accts3 || [];
  const is = d => accounts.some(a => a.d === d), near = d => accounts.some(a => editDist1(a.d, d) || (a.d.length >= 4 && d.includes(a.d)) || (d.length >= 4 && a.d.includes(d)));
  const seen = t => accounts.some(a => new RegExp('(^|[^\\d.,])' + a.d + '(?!\\d)').test(t || ''));
  if (is(a1[0]) || is(a2[0]) || is(a3[0])) return 'mine';              // any read shows the company account as the sender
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
// One slip, several purposes: a memo like "Shipping 490 bg 210" whose numbers add up to the slip total
// becomes one row per purpose, all pointing at the same slip image.
// an amount, or a small sum written out: 264 · 1,425.50 · 56+61 · 1425-14
const NUM = /^(\d[\d,]*(?:\.\d{1,2})?(?:[+\-]\d[\d,]*(?:\.\d{1,2})?)*)(?:บาท|บ\.?|฿|\.-)?$/;
const numVal = w => { let v = 0; for (const m of w.match(NUM)[1].replace(/,/g, '').matchAll(/([+\-]?)(\d+(?:\.\d+)?)/g)) v += (m[1] === '-' ? -1 : 1) * parseFloat(m[2]); return round2(v); };
function memoParts(memo) {
  const words = String(memo).replace(/[=:]/g, ' ').replace(/(\d)\s*([+\-])\s*(?=\d)/g, '$1$2').split(/[\s,;/&]+/).filter(w => w && !/^[+\-]+$/.test(w)), isNum = w => NUM.test(w), val = numVal;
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
  const rows = parts => parts.map((p, i) => ({ ...slip, multi: null, id: slip.id + '-' + (i + 1), imgId: slip.imgId || slip.id, amount: round2(p.amt), memo: p.label, split: { i: i + 1, n: parts.length, total: slip.amount }, problems: [...slip.problems], res: undefined, dec: undefined, choice: undefined }));
  const { words, parts } = memoParts(slip.memo);
  if (parts) {
    if (parts.length < 2 || parts.some(p => !p.label || !/[A-Za-zก-๙]/.test(p.label) || (p.amt != null && !(p.amt > 0)))) return [slip];
    const missing = parts.filter(p => p.amt == null), sum = parts.reduce((s, p) => s + (p.amt || 0), 0);
    if (!missing.length && Math.abs(sum - slip.amount) < 0.005) return rows(parts);
    if (missing.length === 1 && slip.amount - sum > 0.004) { missing[0].amt = round2(slip.amount - sum); return rows(parts); }
    return [slip];
  }
  if (DB.learned[nz(slip.memo)]) return [slip];                       // the user already said what this memo is
  const seg = labelSegments(words, slip.type); if (!seg) return [slip];
  slip.multi = seg.segs;                                              // names several categories; amounts still unknown
  if (slip.dateGuess) return [slip];
  const day = (index().byDate.get(slip.date) || []).filter(t => t.t === slip.type);
  const options = seg.cats.map(c => day.filter(t => t.c === c && !(t.s || []).length)); if (options.some(o => !o.length)) return [slip];
  const combos = []; (function walk(i, pick, sum) { if (combos.length > 1) return; if (i === options.length) { if (Math.abs(sum - slip.amount) < 0.005) combos.push(pick); return; } for (const t of options[i]) walk(i + 1, [...pick, t], sum + t.a); })(0, [], 0);
  if (combos.length !== 1) return [slip];
  slip.multi = null; return rows(combos[0].map((t, i) => ({ label: seg.segs[i], amt: t.a })));
}
// Last date covered by the imported books (cached per data revision).
let liRev = -1, liDate = '';
function lastImported() { if (liRev !== revision()) { liRev = revision(); liDate = ''; for (const t of view().list) if (t.src === 'excel' && t.d > liDate) liDate = t.d; } return liDate; }
// Books that are already reconciled: everything up to the lock date set in Settings, and in any case everything
// before the last day of the Excel import. A slip dated in there documents an existing entry; it can be attached
// to one, never added as a new expense.
export const beforeImport = date => date < lastImported();
export const isClosed = date => (!!DB.settings.lockDate && date <= DB.settings.lockDate) || beforeImport(date);
// Entries of that day (and same-category ones a day either side) that still have room for this slip.
function roomFor(slip, claimed) {
  const { catById } = view(), I = index(), out = [];
  for (const k of [0, -1, 1]) for (const t of I.byDate.get(addDays(slip.date, k)) || []) {
    if (t.t !== 'o' || catById.get(t.c)?.type === 'wd' || (k && t.c !== slip.cat)) continue;
    const used = (t.s || []).reduce((s, x) => s + (x.amt || 0), 0) + (claimed.get(t.id) || []).reduce((s, x) => s + x, 0);
    if (used + slip.amount <= t.a + 0.005) out.push({ t, dd: Math.abs(k), part: true, loose: true });
  }
  return out.sort((a, b) => (b.t.c === slip.cat) - (a.t.c === slip.cat) || a.dd - b.dd).slice(0, 14);
}
export function categorize(slip) {
  if (slip.bulk && !slip.memo) { // a group transfer: the saved group's name says what it is (e.g. "รายวัน 1")
    const g = slip.bulk.name ? match(slip.bulk.name, slip.amount, slip.type)[0] : null;
    if (g && g.s >= 0.6) { slip.res = { c: g.c, s: g.s, why: 'ชื่อกลุ่มโอน “' + slip.bulk.name + '”: ' + g.why }; slip.cat = g.c; slip.catScore = g.s; slip.catOk = true; return; }
  }
  if (slip.multi && !slip.catManual) { // several purposes in one memo but no amounts: a person splits it or picks one category
    const r = match(slip.memo, slip.amount, slip.type)[0];
    slip.res = r ? { ...r, why: 'โน้ตมีหลายรายการ (' + slip.multi.join(', ') + ') แต่ไม่มียอดแยก' } : null; slip.cat = ''; slip.catScore = 0; slip.catOk = false; return;
  }
  const bc = slip.bulk && !slip.memo && DB.settings.bulkCat && view().catById.get(DB.settings.bulkCat);
  if (bc) { slip.res = { c: bc.id, s: 1, why: 'สลิปโอนกลุ่มที่ไม่มีโน้ต จัดเข้าหมวดที่ตั้งไว้' }; slip.cat = bc.id; slip.catScore = 1; slip.catOk = true; return; }
  const r = match(slip.memo, slip.amount, slip.type)[0];
  slip.res = r || null; slip.cat = r && r.s >= 0.5 ? r.c : ''; slip.catScore = r ? r.s : 0; slip.catOk = !!r && r.s >= 0.8; // below 0.8 the user is asked before saving
}

