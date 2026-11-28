// Slip pipeline: image -> (shrink, hash, QR ref, OCR text) -> fields -> what to do with it.
// The reader is isolated in readSlipText() so another slip-reading engine can be plugged in later.
import { DB, view, revision } from './store.js?v=1128d';
import { match } from './match.js?v=1128d';
import { loadScript, sha256Hex, round2, today, dayDiff, nz, MS, MF, uid } from './util.js?v=1128d';

const V = 'vendor/';
let worker = null;
async function getWorker(onProgress) {
  if (worker) return worker;
  await loadScript(V + 'tesseract/tesseract.min.js');
  const base = new URL(V + 'tesseract/', location.href).href;
  worker = await window.Tesseract.createWorker(['tha', 'eng'], 1, {
    workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', gzip: true,
    logger: m => { if (onProgress && m.status === 'recognizing text') onProgress(m.progress); },
  });
  return worker;
}
export async function readSlipText(canvas, onProgress) {
  const w = await getWorker(onProgress);
  const { data } = await w.recognize(canvas);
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
async function readAccountsAgain(canvas, variant = 0) {
  const w = await getWorker(), sx = 0, sy = Math.round(canvas.height * 0.05), sw = Math.round(canvas.width * 0.74), sh = Math.round(canvas.height * 0.62);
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
    if (!out.bulk && (m = l.match(/รายการทั้งหมด\s*(\d+)\s*รายการ/))) out.bulk = { n: +m[1], name: (lines[lines.indexOf(l) - 1] || '').replace(/^[^A-Za-zก-๙]+/, '') }; // one transfer paid to a saved group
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
export function findDuplicate(hash, ref) {
  for (const t of view().list) for (const s of t.s || []) if ((s.h && s.h === hash) || (ref && s.ref === ref)) return t;
  return null;
}

// ---------- one file -> slip draft ----------
export async function processFile(file, onProgress, accounts = []) {
  const buf = await file.arrayBuffer(); const hash = (await sha256Hex(buf)).slice(0, 24);
  const img = await loadImage(file); const canvas = draw(img, 1600);
  const blob = await toBlob(draw(img, 1100), 0.6); // stored copy: small but still easy to read
  const slip = { id: uid('s'), name: file.name, hash, blob, url: URL.createObjectURL(blob), ref: '', text: '', amount: NaN, date: '', time: '', memo: '', acct: '', acctName: '', type: 'o', problems: [] };
  const qr = await readQr(canvas); slip.ref = qrRef(qr);
  try { slip.text = await readSlipText(canvas, onProgress); Object.assign(slip, pick(parseSlipText(slip.text), slip.ref)); }
  catch (e) { slip.problems.push('อ่านตัวอักษรไม่สำเร็จ กรอกยอดและวันที่เอง'); slip.readFailed = true; }
  // Account check, second opinion: unless the first read already shows the company account as sender, look again.
  if (accounts.length && !slip.readFailed && accountStatus(slip, accounts) !== 'mine' && (slip.amount > 0 || slip.accts?.length || /สำเร็จ|โอนเงิน|จำนวน|transfer|amount/i.test(slip.text))) {
    const again = async v => { const t = await readAccountsAgain(canvas, v); return { t, a: acctTokens(t.split(/\n+/)).map(x => x.d) }; };
    try {
      const r2 = await again(0); slip.text2 = r2.t; slip.accts2 = r2.a;
      // Third opinion when the second read found nothing or disagrees with the first.
      if (accountStatus(slip, accounts) === 'unsure' || globalThis.__allReads) { const r3 = await again(1); slip.text3 = r3.t; slip.accts3 = r3.a; }
    } catch { if (!slip.accts2) slip.accts2 = null; }
  }
  // Is this picture a transfer slip at all? Count independent signs; a photo of something else has at most one.
  const signs = (slip.amount > 0) + !!slip.acct + !!qr + !!slip.date + /สำเร็จ|โอนเงิน|จำนวน|ธรรมเนียม|อ้างอิง|transfer|successful|amount|fee/i.test(slip.text);
  slip.notSlip = !slip.readFailed && signs <= 1 && !/\d{3,}/.test(slip.acct || '');
  if (!(slip.amount > 0)) slip.problems.push('อ่านยอดเงินไม่ได้');
  if (!slip.date) { slip.date = today(); slip.dateGuess = true; slip.problems.push('อ่านวันที่ไม่ได้ ใช้วันนี้แทน'); }
  slip.imgId = slip.id; // several entries can share one slip image (see splitSlip)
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
  const { list, catById } = view();
  for (const t of list) for (const s of t.s || []) if ((s.h && s.h === slip.hash) || (slip.ref && s.ref === slip.ref)) return { kind: 'dup', target: t, why: 'สลิปใบนี้เคยอัปโหลดแล้ว' };
  if (batch.some(b => b !== slip && b.imgId !== slip.imgId && ((b.hash === slip.hash) || (slip.ref && b.ref === slip.ref)) && batch.indexOf(b) < batch.indexOf(slip))) return { kind: 'dup', why: 'ซ้ำกับสลิปอีกใบในชุดนี้' };
  if (!(slip.amount > 0)) return { kind: 'new', why: '' };
  const at = slip.time ? slip.date + ' ' + slip.time : '', sure = !!slip.cat && slip.catScore >= 0.8;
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
    // Dates already covered by the imported books: a slip with no matching entry is more likely part of an existing
    // entry than a new expense, so never add it silently.
    // The last imported day itself is NOT covered: the books stop part-way through it, so later slips that day are new.
    if (slip.type === 'o' && slip.date < lastImported()) {
      const day = list.filter(t => t.d === slip.date && t.t === 'o' && catById.get(t.c)?.type !== 'wd').map(t => ({ t, dd: 0, part: true, loose: true })).sort((a, b) => (b.t.c === slip.cat) - (a.t.c === slip.cat));
      return { kind: 'ask', cands: day.slice(0, 14), covered: true, why: 'สลิปนี้ลงวันที่ก่อนวันสุดท้ายที่นำเข้าจาก Excel และไม่พบรายการที่ยอดตรงกัน อาจรวมอยู่ในรายการอื่นของวันนั้น หรือเป็นรายการที่ยังไม่เคยลง' };
    }
    return { kind: 'new', why: '' };
  }
  cands.sort((a, b) => a.dd - b.dd || (a.part - b.part));
  const twin = cands.find(c => c.twin);
  if (twin) return { kind: 'ask', cands, twin: true, why: 'มีรายการยอดและเวลาโอนเดียวกันพร้อมสลิปอยู่แล้ว อาจเป็นสลิปซ้ำ' };
  const dayAll = cands.filter(c => c.dd === 0), sameDay = dayAll.filter(c => !c.part);
  const conflict = c => slip.cat && slip.catScore >= 0.8 && c.t.c !== slip.cat;
  if (!slip.dateGuess && sameDay.length === 1 && dayAll.length === 1 && !conflict(sameDay[0])) return { kind: 'attach', target: sameDay[0].t, cands, why: 'ยอดและวันที่ตรงกับรายการที่บันทึกไว้แล้ว' };
  if (!slip.dateGuess && dayAll.length === 1 && dayAll[0].part && !conflict(dayAll[0])) return { kind: 'attach', target: dayAll[0].t, cands, part: true, why: dayAll[0].sub ? 'วันและหมวดตรงกับรายการที่บันทึกไว้ และยอดรวมอยู่ในรายการนั้นได้' : 'ยอดและวันที่ตรงกับยอดย่อยของรายการที่บันทึกไว้แล้ว' };
  const pref = sure && !slip.dateGuess ? dayAll.filter(c => c.t.c === slip.cat && !c.sub) : []; // several matches that day: the memo's category decides
  if (pref.length === 1) return { kind: 'attach', target: pref[0].t, cands, part: pref[0].part, why: 'ยอด วันที่ และหมวดตรงกับรายการที่บันทึกไว้แล้ว' };
  const why = dayAll.length > 1 ? 'มีมากกว่าหนึ่งรายการที่ยอดและวันที่ตรงกัน'
    : sameDay.length === 1 ? 'ยอดและวันที่ตรงกัน แต่หมวดจากโน้ตไม่ตรงกับรายการเดิม'
      : cands[0].part ? 'ยอดนี้ตรงกับยอดย่อยในหมายเหตุของรายการเดิม' : slip.dateGuess ? 'ยอดตรงกับรายการเดิม แต่อ่านวันที่จากสลิปไม่ได้' : 'ยอดตรงกับรายการเดิม แต่วันที่ต่างกัน';
  return { kind: 'ask', cands, why };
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
export function splitSlip(slip) {
  if (!(slip.amount > 0) || !slip.memo) return [slip];
  const parts = []; let rest = slip.memo;
  for (const m of slip.memo.matchAll(/([^\d=,+]+?)\s*[=:]?\s*(\d[\d,]*(?:\.\d{1,2})?)(?=[\s,+;/]|$)/g)) { parts.push({ label: m[1].replace(/^[\s,+;/]+/, '').trim(), amt: parseFloat(m[2].replace(/,/g, '')) }); rest = rest.replace(m[0], ''); }
  if (parts.length < 2 || parts.some(p => !p.label || !(p.amt > 0)) || /[A-Za-zก-๙]/.test(rest) || Math.abs(parts.reduce((s, p) => s + p.amt, 0) - slip.amount) > 0.005) return [slip];
  return parts.map((p, i) => ({ ...slip, id: slip.id + '-' + (i + 1), imgId: slip.id, amount: round2(p.amt), memo: p.label, split: { i: i + 1, n: parts.length, total: slip.amount }, problems: [...slip.problems] }));
}
let liRev = -1, liDate = '';
function lastImported() { if (liRev !== revision()) { liRev = revision(); liDate = ''; for (const t of view().list) if (t.src === 'excel' && t.d > liDate) liDate = t.d; } return liDate; }
export function categorize(slip) {
  if (slip.bulk && !slip.memo) { // a group transfer: the saved group's name says what it is (e.g. "รายวัน 1")
    const g = slip.bulk.name ? match(slip.bulk.name, slip.amount, slip.type)[0] : null;
    if (g && g.s >= 0.8) { slip.res = { c: g.c, s: g.s, why: 'ชื่อกลุ่มโอน “' + slip.bulk.name + '”: ' + g.why }; slip.cat = g.c; slip.catScore = g.s; slip.catOk = true; return; }
  }
  const bc = slip.bulk && !slip.memo && DB.settings.bulkCat && view().catById.get(DB.settings.bulkCat);
  if (bc) { slip.res = { c: bc.id, s: 1, why: 'สลิปโอนกลุ่มที่ไม่มีโน้ต จัดเข้าหมวดที่ตั้งไว้' }; slip.cat = bc.id; slip.catScore = 1; slip.catOk = true; return; }
  const r = match(slip.memo, slip.amount, slip.type)[0];
  slip.res = r || null; slip.cat = r && r.s >= 0.5 ? r.c : ''; slip.catScore = r ? r.s : 0; slip.catOk = !!r && r.s >= 0.8; // below 0.8 the user is asked before saving
}
export async function stopReader() { if (worker) { try { await worker.terminate(); } catch { } worker = null; } }
