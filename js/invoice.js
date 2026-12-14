// Tax invoices (ใบกำกับภาษี): file (photo or PDF) -> pages + text -> fields -> which entry it belongs to.
// A PDF that carries its own text is read straight from it (instant, exact); a scan or photo is read by the OCR pool.
import { DB, view } from './store.js?v=1214a';
import { withReader, draw, toBlob, loadImage, monthOf } from './slip.js?v=1214a';
import { sha256Hex, round2, today, ymd, dayDiff, addDays, nz, uid, bahtText } from './util.js?v=1214a';

const MAX_PAGES = 4;
let pdfLib = null;
async function pdfjs() {
  if (!pdfLib) pdfLib = import(new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href).then(m => { m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href; return m; }).catch(e => { pdfLib = null; throw e; });
  return pdfLib;
}
export const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');

// The text layer of one PDF page, put back into lines (items on the same baseline, left to right).
function pdfLines(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue; const y = it.transform[5], x = it.transform[4], h = Math.abs(it.transform[3]) || it.height || 8;
    let r = rows.find(r => Math.abs(r.y - y) <= Math.max(2, h * 0.45)); if (!r) rows.push(r = { y, h, items: [] });
    r.items.push({ x, w: it.width || 0, s: it.str });
  }
  return rows.sort((a, b) => b.y - a.y).map(r => { r.items.sort((a, b) => a.x - b.x); let out = '', end = -1e9; for (const it of r.items) { if (out && it.x - end > r.h * 0.3) out += it.x - end > r.h * 2.5 ? '    ' : ' '; out += it.s; end = it.x + it.w; } return out; }).join('\n');
}

// One file -> { hash, pages: [jpeg blobs], text } . Pages are stored as pictures so every device can show them.
async function load(file, onProgress) {
  const buf = await file.arrayBuffer(), hash = (await sha256Hex(buf)).slice(0, 24);
  const pages = [], texts = [], toRead = [];
  if (isPdf(file)) {
    const lib = await pdfjs(), base = new URL('../vendor/pdfjs/', import.meta.url).href;
    const doc = await lib.getDocument({ data: new Uint8Array(buf), cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', isEvalSupported: false }).promise;
    try {
      for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
        const pg = await doc.getPage(n), vp1 = pg.getViewport({ scale: 1 }), scale = Math.min(3, 2200 / Math.max(vp1.width, vp1.height)), vp = pg.getViewport({ scale });
        const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: g, viewport: vp }).promise;
        pages.push(await toBlob(draw(c, 1600), 0.72));
        const tl = pdfLines((await pg.getTextContent()).items);
        texts.push(tl); toRead.push(c); // the canvas is OCR'd only when the text layer is missing or garbled
      }
    } finally { doc.destroy(); }
  } else {
    const img = await loadImage(file), c = draw(img, 2400);
    pages.push(await toBlob(draw(img, 1600), 0.72)); texts.push(''); toRead.push(c);
  }
  return { hash, pages, texts, toRead, onProgress };
}

// ---------- reading the words ----------
const MONEY = /(?<![\d.,])\d{1,3}(?:,\d{3})+\.\d{2}(?!\d)|(?<![\d.,])\d+\.\d{2}(?!\d)/g;
const money = l => [...l.matchAll(MONEY)].map(m => parseFloat(m[0].replace(/,/g, ''))).filter(n => n > 0 && n < 1e8);
// OCR habits on printed numbers: "1 ,070 .00", "1.070,00" is not Thai style so is left alone.
// On a total line OCR also loses the decimal point or turns the comma into a dot: "1.000 00", "321 00" -> 1,000.00, 321.00
const loose = l => l.replace(/(^|\s{2,}|[^\d\s.,])(\d{1,3})[.,](\d{3}) (\d{2})(?=\s{2,}|\s*$|[^\d.,])/g, '$1$2,$3.$4').replace(/(^|\s{2,}|[^\d\s.,])(\d{1,6}) (\d{2})(?=\s{2,}|\s*$|[^\d.,])/g, '$1$2.$3');
const tidyNums = l => l.replace(/(\d)\s*,\s*(\d{3})/g, '$1,$2').replace(/(\d)\s+\.\s*(\d{2})(?!\d)/g, '$1.$2').replace(/(\d)\.\s+(\d{2})(?!\d)/g, '$1.$2')
  .replace(/(^|[^\d.,])(\d{1,3}) (\d{3}\.\d{2})(?!\d)/g, '$1$2,$3');
// Thai PDF fonts often place tone marks and vowels with private-use glyphs (U+F700..F71A); put the real letters back.
const PUA = { 0xF700: 'ฐ', 0xF701: 'ญ', 0xF705: '่', 0xF706: '้', 0xF707: '๊', 0xF708: '๋', 0xF709: '์', 0xF70A: '่', 0xF70B: '้', 0xF70C: '๊', 0xF70D: '๋', 0xF70E: '์', 0xF70F: 'ญ', 0xF710: 'ั', 0xF711: 'ํ', 0xF712: '็', 0xF713: '่', 0xF714: '้', 0xF715: '๊', 0xF716: '๋', 0xF717: '์', 0xF718: 'ุ', 0xF719: 'ู', 0xF71A: 'ฺ' };
const thaiFix = s => s.replace(/[\uF700-\uF71A]/g, c => PUA[c.charCodeAt(0)] || '').replace(/ํา/g, 'ำ').replace(/ํ\s*า/g, 'ำ'); // ํ + า (as OCR and many PDF fonts write it) is ำ
const compact = s => thaiFix(s).replace(/\s+/g, '');
export const INV_WORD = /ใบกำกับภาษี|ใบกำกับภา|กำกับภาษี|taxinvoice|taxinv0ice|tax1nvoice/i;
export const looksInvoice = text => INV_WORD.test(compact(text || ''));
const GRAND = /รวม.?[ทห]ั้ง.?สิ้น|[ทห]ั้งสิ้น|ยอดสุ.?ธิ|รวมสุ.?ธิ|ยอดรวมสุทธิ|จำนวนเงินรวม|รวมเป็นเงิน|ยอดชำระ|ยอดที่ต้องชำระ|grandtotal|totalamount|nettotal|netamount|amountdue|totaldue|totalpayment|รวมเงินทั้งหมด/i;
const NOT_TOTAL = /ก่อน(ภาษี|vat)|ไม่รวม|exclud|before|ส่วนลด|discount|มูลค่าสินค้า|subtotal|มัดจำ|deposit|หักภาษี|withholding|ณที่จ่าย|เงินทอน|change|รับเงิน(สด)?$/i;
const VAT = /ภาษีมูลค่าเพิ่ม|ภาษี|vat/i, SUB = /ก่อน(ภาษี|vat)|ไม่รวมภาษี|มูลค่าสินค้า|subtotal|exclud|รวมเงิน|ราคาสินค้า/i;
const SELF = () => new RegExp(['2\\s*n\\s*k', ...(DB.settings.company && !/^2nk$/i.test(DB.settings.company) ? [DB.settings.company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : [])].join('|'), 'i');

function readDate(lines) {
  const ok = d => d && d >= addDays(today(), -550) && d <= addDays(today(), 7);
  const year = y => { y = +y; if (y < 100) y += y >= 50 ? 2500 : 2000; if (y > 2400) y -= 543; return y; };
  const mk = (y, m, d) => { if (m < 0 || m > 11 || d < 1 || d > 31) return ''; const s = ymd(new Date(year(y), m, d)); return +s.slice(8) === d ? s : ''; };
  const find = l => {
    for (const m of l.matchAll(/(?<!\d)(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2})(?!\d)/g)) { const d = mk(m[3], +m[2] - 1, +m[1]); if (ok(d)) return d; }
    for (const m of l.matchAll(/(?<!\d)(\d{1,2})\s*([A-Za-zก-๙.]{2,12})\s*,?\s*(\d{4}|\d{2})(?!\d)/g)) { const d = mk(m[3], monthOf(m[2]), +m[1]); if (ok(d)) return d; }
    for (const m of l.matchAll(/(?<!\d)(\d{4})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?!\d)/g)) { const d = mk(m[1], +m[2] - 1, +m[3]); if (ok(d)) return d; }
    return '';
  };
  // the date next to "วันที่ / Date" first (an invoice also prints due dates and print dates)
  for (let i = 0; i < lines.length; i++) if (/วันที่|date|ลงวันที่/i.test(lines[i]) && !/ครบกำหนด|due|พิมพ์|print|ส่งของ|delivery/i.test(lines[i])) { const d = find(lines[i]) || find(lines[i + 1] || ''); if (d) return d; }
  for (const l of lines) { if (/ครบกำหนด|due/i.test(l)) continue; const d = find(l); if (d) return d; }
  return '';
}

export function parseInvoice(text) {
  const raw = thaiFix(text || ''), lines = raw.split(/\n/).map(l => tidyNums(l.replace(/[|]/g, ' ').replace(/[ \t]+/g, m => m.length >= 3 ? '   ' : ' ').trim())).filter(Boolean);
  const all = compact(raw), out = { isInv: INV_WORD.test(all) || /TAX\s*INVOICE/i.test(raw), short: /อย่างย่อ/.test(all), total: 0, sure: false, vat: 0, sub: 0, date: '', no: '', seller: '' };
  // ---- total ----
  const grand = [], subs = [], vats = [], weak = [];
  lines.forEach((l, i) => {
    const k = compact(l), labelled = GRAND.test(k) || SUB.test(k) || VAT.test(k) || /รวม|total/i.test(k), m = s => money(labelled ? loose(s) : s);
    const vals = m(l).length ? m(l).slice(-1) : !/\d/.test(l.replace(/\d{1,2}\s*%/, '')) ? m(lines[i + 1] || '').slice(-1) : [];
    if (!vals.length) return;
    if (GRAND.test(k) && !NOT_TOTAL.test(k)) grand.push(vals[0]);
    else if (SUB.test(k)) subs.push(vals[0]);
    else if (VAT.test(k) && !/ผู้เสียภาษี|ใบกำกับ|taxid/i.test(k)) vats.push(vals[0]);
    else if (/รวม|total/i.test(k) && !NOT_TOTAL.test(k)) weak.push(vals[0]);
  });
  const nums = lines.filter(l => !/เงินสด|cash|รับเงิน|รับมา|เงินทอน|ทอน|change|ผู้เสียภาษี/i.test(compact(l))).flatMap(l => money(loose(l))), has = v => nums.some(n => Math.abs(n - v) < 0.005);
  // two figures that check each other: subtotal + VAT = total, or VAT 7% already inside the total (short tax invoices)
  const sumOk = v => subs.some(s => vats.some(x => Math.abs(s + x - v) < 0.015)) || vats.some(x => x > 0 && Math.abs(round2(v * 7 / 107) - x) < 0.015);
  const inWords = v => { try { return all.includes(compact(bahtText(v)).replace(/ถ้วน$/, '')); } catch { return false; } };
  const pickBest = list => list.sort((a, b) => (sumOk(b) - sumOk(a)) || (inWords(b) - inWords(a)) || b - a)[0];
  if (grand.length) out.total = pickBest([...new Set(grand)]);
  else { const viaSum = subs.flatMap(s => vats.map(x => round2(s + x))).find(has); out.total = viaSum || (weak.length ? Math.max(...weak) : 0); }
  if (out.total) {
    const biggest = Math.max(...nums), agree = sumOk(out.total) || inWords(out.total);
    // sure: two independent signs agree (sub + VAT = total, or the amount written in words), or one clean labelled total that is also the largest figure
    const clash = (subs.length && vats.length && !agree) || subs.some(x => x > out.total + 0.005); // a subtotal and VAT were read but do not add up to it: one of them is misread
    out.sure = agree || (!clash && new Set(grand).size === 1 && grand[0] === out.total && out.total >= biggest - 0.005);
    out.vat = vats.find(x => subs.some(s => Math.abs(s + x - out.total) < 0.015) || Math.abs(round2(out.total * 7 / 107) - x) < 0.015) || 0;
    out.sub = out.vat ? round2(out.total - out.vat) : 0;
  }
  out.date = readDate(lines);
  // ---- number ----
  for (const l of lines) {
    if (/ผู้เสียภาษี|tax\s*id|เลขประจำตัว|โทร|tel|fax|บัญชี|account/i.test(l)) continue;
    const m = l.match(/(?:เลขที่(?:ใบกำกับ(?:ภาษี)?|เอกสาร)?|invoice\s*no\.?|inv\.?\s*no\.?|doc(?:ument)?\s*no\.?|\bno\.)\s*[:.#]?\s*([A-Za-z]{0,6}[-\/]?\d[A-Za-z0-9\-\/]{2,20})/i);
    if (m && !/^\d{13}$/.test(m[1])) { out.no = m[1].replace(/[-\/]$/, ''); break; }
  }
  // ---- seller: the first company name that is not us ----
  const self = SELF();
  for (const l of lines.slice(0, 25)) {
    if (self.test(l) || /ลูกค้า|ผู้ซื้อ|customer|bill\s*to|sold\s*to|ship\s*to|ชื่อผู้ซื้อ/i.test(l)) continue;
    if (/บริษัท|บจก|ห้างหุ้นส่วน|หจก|จำกัด|co\.?,?\s*ltd|company|limited|corporation|ร้าน/i.test(compact(l)) || /co\.?,?\s*ltd|limited|corporation/i.test(l)) {
      out.seller = l.split(/\s{3,}/).find(x => /[A-Za-zก-๙]{3,}/.test(x) && !self.test(x))?.replace(/^(ผู้ขาย|seller|from|จาก)\s*[:.]?\s*/i, '').replace(/\s*(เลขประจำตัว|tax\s*id|โทร|tel|เลขที่|invoice\s*no|no\.).*$/i, '').slice(0, 70).trim() || ''; if (out.seller) break;
    }
  }
  return out;
}

// Make a page easy for the reader:
//  1. straight: a phone photo is usually a few degrees off; the angle whose rows of ink line up best is undone
//  2. big enough: a document needs ~2000 px across
//  3. black text on white, judged against each spot's own surroundings (shadows, grey paper, noise)
//  4. table borders erased: the reader treats a ruled table as a picture and drops every number inside it
const grayOf = (g, W, H) => { const d = g.getImageData(0, 0, W, H).data, n = W * H, out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 151 + d[i * 4 + 2] * 28) >> 8; return out; };
function skewOf(src) {
  const k = Math.min(1, 900 / src.width), W = Math.round(src.width * k), H = Math.round(src.height * k);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, W, H);
  const gray = grayOf(g, W, H); let mean = 0; for (const v of gray) mean += v; mean /= gray.length;
  const xs = [], ys = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (gray[y * W + x] < mean * 0.72) { xs.push(x); ys.push(y); }
  if (xs.length < 200) return 0;
  const step = Math.max(1, Math.floor(xs.length / 60000)), score = a => { const t = Math.tan(a * Math.PI / 180), bins = new Float64Array(H * 2 + 2); for (let i = 0; i < xs.length; i += step) { const b = Math.round(ys[i] - xs[i] * t) + H; if (b >= 0 && b < bins.length) bins[b]++; } let s = 0; for (let i = 1; i < bins.length; i++) s += (bins[i] - bins[i - 1]) ** 2; return s; };
  let best = 0, bs = score(0); for (let a = -6; a <= 6; a += 0.5) { const v = score(a); if (v > bs) { bs = v; best = a; } }
  for (let a = best - 0.4; a <= best + 0.4; a += 0.1) { const v = score(a); if (v > bs) { bs = v; best = a; } }
  return Math.abs(best) < 0.15 ? 0 : best;
}
function prep(src) {
  const ang = skewOf(src), k = Math.min(3, Math.max(1, 2000 / src.width)), W = Math.round(src.width * k), H = Math.round(src.height * k);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.imageSmoothingQuality = 'high';
  if (ang) { g.translate(W / 2, H / 2); g.rotate(-ang * Math.PI / 180); g.translate(-W / 2, -H / 2); }
  g.drawImage(src, 0, 0, W, H); g.setTransform(1, 0, 0, 1, 0, 0);
  const n = W * H, gray = grayOf(g, W, H), sum = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += gray[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; } }
  const r = Math.max(8, Math.round(W / 40)), ink = new Uint8Array(n);
  for (let y = 0; y < H; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1); for (let x = 0; x < W; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), area = (y1 - y0) * (x1 - x0), s = sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0]; ink[y * W + x] = gray[y * W + x] * area < s * 0.82 ? 1 : 0; } }
  const L = Math.max(60, Math.round(W * 0.05)), erase = new Uint8Array(n);
  // a border is a long run; allow 1-pixel gaps and a 1-pixel wobble so a slightly bent line still counts
  for (let y = 0; y < H; y++) { let run = 0, gap = 0; for (let x = 0; x <= W; x++) { const on = x < W && (ink[y * W + x] || (y > 0 && ink[(y - 1) * W + x]) || (y < H - 1 && ink[(y + 1) * W + x])); if (on) { run++; gap = 0; } else if (run && ++gap <= 1 && x < W) run++; else { if (run >= L) for (let j = x - run; j < x; j++) erase[y * W + j] = 1; run = 0; gap = 0; } } }
  for (let x = 0; x < W; x++) { let run = 0, gap = 0; for (let y = 0; y <= H; y++) { const on = y < H && (ink[y * W + x] || (x > 0 && ink[y * W + x - 1]) || (x < W - 1 && ink[y * W + x + 1])); if (on) { run++; gap = 0; } else if (run && ++gap <= 1 && y < H) run++; else { if (run >= L) for (let j = y - run; j < y; j++) erase[j * W + x] = 1; run = 0; gap = 0; } } }
  const im = g.createImageData(W, H), d = im.data;
  for (let i = 0; i < n; i++) { const v = ink[i] && !erase[i] ? 0 : 255; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  g.putImageData(im, 0, 0); return c;
}
const score = q => (q.isInv ? 2 : 0) + (q.total > 0 ? 2 : 0) + (q.sure ? 1 : 0) + (q.date ? 0.5 : 0);
const ocr = (c, onProgress) => withReader(async h => { h.onProgress = onProgress; const { data } = await h.w.recognize(c); return data.text || ''; });

// One file -> invoice draft. Reads the PDF's own text first; OCR only the pages whose text says nothing useful.
export async function readInvoice(file, onProgress) {
  const L = await load(file, onProgress);
  let text = L.texts.join('\n'), p = parseInvoice(text), via = text.trim() ? 'pdf' : 'ocr';
  if (!(p.total > 0 && p.isInv && p.sure)) {
    // a scan, a picture, or a PDF whose fonts give garbled Thai: read the pages themselves
    const read = [];
    for (const c of L.toRead) read.push(await ocr(prep(c), onProgress));
    let t2 = read.join('\n'), q = parseInvoice(t2);
    if (!(q.isInv && q.total > 0 && q.sure) && L.toRead.length === 1) { // the cleaning can hurt a faint or colour print: also read it as it is
      const t3 = await ocr(L.toRead[0], onProgress), q3 = parseInvoice(t3);
      if (score(q3) > score(q)) t2 = t3 + '\n' + t2; // keep both readings; the parser takes the labelled total and the sure fields from either
    }
    const p2 = parseInvoice(t2);
    if (score(p2) > score(p)) { p = { ...p2, no: p2.no || p.no, seller: p2.seller || p.seller, date: p2.date || p.date }; text = t2; via = 'ocr'; }
    else { p = { ...p, isInv: p.isInv || p2.isInv, no: p.no || p2.no, seller: p.seller || p2.seller, date: p.date || p2.date }; }
  }
  return { id: uid('v'), name: file.name, hash: L.hash, pages: L.pages, urls: L.pages.map(b => URL.createObjectURL(b)), text, via, ...p };
}

// ---------- which entry ----------
const same = (a, b) => Math.abs(a - b) < 0.005;
export const invOf = t => (t.v || []).filter(x => !x.g); // the first page of each attached invoice
export function findInvoice(hash) { for (const t of view().list) if ((t.v || []).some(x => x.h === hash)) return t; return null; }
// Expense entries whose amount is exactly the invoice total, near its date (an invoice is issued from ~2 weeks before
// to ~2 months after the payment); the closest first, entries that have no invoice yet before those that do.
export function invoiceCands(total, date) {
  if (!(total > 0)) return [];
  const { list, catById } = view();
  return list.filter(t => t.t === 'o' && catById.get(t.c)?.type !== 'wd' && same(t.a, total) && (date ? dayDiff(t.d, date) >= -15 && dayDiff(t.d, date) <= 60 : dayDiff(today(), t.d) <= 180))
    .map(t => ({ t, dd: date ? Math.abs(dayDiff(t.d, date)) : 0, has: invOf(t).length }))
    .sort((a, b) => (a.has > 0) - (b.has > 0) || a.dd - b.dd);
}
// What to do with a read invoice: attach on its own only when nothing is in doubt, else ask the user.
export function decideInvoice(inv) {
  if (findInvoice(inv.hash)) return { kind: 'dup', t: findInvoice(inv.hash) };
  const c = invoiceCands(inv.total, inv.date), free = c.filter(x => !x.has);
  if (!inv.isInv) return { kind: 'ask', why: 'ไม่พบคำว่า “ใบกำกับภาษี” ในเอกสารนี้', c };
  if (!(inv.total > 0)) return { kind: 'ask', why: 'อ่านยอดรวมในเอกสารไม่ได้', c };
  if (!inv.sure) return { kind: 'ask', why: 'ยอดรวมที่อ่านได้ยังไม่แน่ชัด โปรดตรวจ', c };
  if (!c.length) return { kind: 'ask', why: 'ไม่พบรายการจ่ายที่ยอดตรงกัน' + (inv.date ? ' ในช่วงวันที่ของเอกสาร' : ''), c };
  if (!inv.date) return { kind: 'ask', why: 'อ่านวันที่ในเอกสารไม่ได้', c };
  if (free.length === 1 && c.length === 1 && free[0].dd <= 10) return { kind: 'auto', t: free[0].t };
  if (free.length === 1 && c.length === 1) return { kind: 'ask', why: `รายการที่ยอดตรงห่างจากวันที่ในเอกสาร ${free[0].dd} วัน`, c };
  if (!free.length) return { kind: 'ask', why: 'รายการที่ยอดตรงมีใบกำกับภาษีแนบอยู่แล้ว', c };
  return { kind: 'ask', why: `มี ${c.length} รายการที่ยอดตรงกัน`, c };
}
