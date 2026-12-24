// Tax invoices (ใบกำกับภาษี): file (photo or PDF) -> pages + text -> fields -> which entry it belongs to.
// A PDF that carries its own text is read straight from it (instant, exact); a scan or photo is read by the OCR pool.
import { DB, view, invPool } from './store.js?v=1224b';
import { withReader, readThai, readCode, draw, toBlob, loadImage, monthOf } from './slip.js?v=1224b';
import { sha256Hex, round2, today, ymd, dayDiff, addDays, nz, uid, bahtText } from './util.js?v=1224b';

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
const tidyNums = l => l.replace(/(?<![\d.,])(\d{1,3})\.(\d{3})\.\s?(\d{2})(?!\d)/g, '$1,$2.$3').replace(/(\d)\s*,\s*(\d{3})/g, '$1,$2').replace(/(\d)\s+\.\s*(\d{2})(?!\d)/g, '$1.$2').replace(/(\d)\.\s+(\d{2})(?!\d)/g, '$1.$2')
  .replace(/(^|[^\d.,])(\d{1,3}) (\d{3}\.\d{2})(?!\d)/g, '$1$2,$3');
// Thai PDF fonts often place tone marks and vowels with private-use glyphs (U+F700..F71A); put the real letters back.
const PUA = { 0xF700: 'ฐ', 0xF701: 'ญ', 0xF705: '่', 0xF706: '้', 0xF707: '๊', 0xF708: '๋', 0xF709: '์', 0xF70A: '่', 0xF70B: '้', 0xF70C: '๊', 0xF70D: '๋', 0xF70E: '์', 0xF70F: 'ญ', 0xF710: 'ั', 0xF711: 'ํ', 0xF712: '็', 0xF713: '่', 0xF714: '้', 0xF715: '๊', 0xF716: '๋', 0xF717: '์', 0xF718: 'ุ', 0xF719: 'ู', 0xF71A: 'ฺ' };
const thaiFix = s => s.replace(/[\uF700-\uF71A]/g, c => PUA[c.charCodeAt(0)] || '').replace(/ํา/g, 'ำ').replace(/ํ\s*า/g, 'ำ'); // ํ + า (as OCR and many PDF fonts write it) is ำ
const compact = s => thaiFix(s).replace(/\s+/g, '');
export const INV_WORD = /ใบกำกับภาษี|ใบกำกับภา|กำกับภาษี|[ใไ][บน]ก[ำา].{1,3}ภาษี|taxinvoice|taxinv0ice|tax1nvoice/i;
// Is this document a tax invoice? The words must stand as its title ("ใบกำกับภาษี / TAX INVOICE", "ใบเสร็จรับเงิน/ใบกำกับภาษี"),
// not inside a sentence ("ขอสงวนสิทธิ์ในการแก้ไขใบกำกับภาษี..." on a billing note), and never "ไม่ใช่ใบกำกับภาษี".
const TITLE_WORDS = /ใบกำกับภาษี|ใบกำกับภา|กำกับภาษี|[ใไ][บน]ก[ำา].{1,3}ภาษี|อย[่]?างย[่]?อ|อย[่]?างต[่]?อ|taxinvoice|taxinv0ice|tax1nvoice|ใบเสร็จรับเงิน|ใบเสร็จ|ใบส่งสินค้า|ใบส่งของ|ใบกำกับสินค้า|ใบแจ้งหนี้|ใบส่งของ|receipt|deliveryorder|deliverynote|invoice|ต้นฉบับ|original|อย่างย่อ|abb\.?|เอกสารออกเป็นชุด|[\/()\[\]|:.,\-–—_'"`~*]/gi;
const NOT_INV = /ไม่ใ.{0,2}ใบ.?ก.?.?กับ|ไม่ใ.{0,2}ใบกำกับ|notataxinvoice/i;
function invTitle(text) {
  const raw = thaiFix(text || '');
  if (NOT_INV.test(compact(raw))) return false;
  return raw.split(/\n|\s{3,}/).some(seg => { const k = compact(seg); return (INV_WORD.test(k) || /TAX\s*INVOICE/i.test(seg)) && k.replace(TITLE_WORDS, '').length <= 14; });
}
export const looksInvoice = invTitle;
// A one-page PDF that is a transfer slip (a bank's e-slip saved as PDF), not a document: its page as a picture, so it
// goes through the slip reader like a photo. null when it is a document (a title, several pages, or text but no slip words).
export async function pdfSlip(file) {
  const lib = await pdfjs(), base = new URL('../vendor/pdfjs/', import.meta.url).href;
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', isEvalSupported: false }).promise;
  try {
    if (doc.numPages > 1) return null;
    const pg = await doc.getPage(1), text = thaiFix(pdfLines((await pg.getTextContent()).items));
    if (invTitle(text) || (text.trim().length > 20 && !/โอน|สำเร็จ|successful|transfer|รายการ|อ้างอิง|ref|พร้อมเพย์|promptpay|ชำระ|payment/i.test(text))) return null;
    return await pageImage(pg, file);
  } finally { doc.destroy(); }
}
async function pageImage(pg, file) {
  const vp1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: Math.min(4, 2000 / Math.max(vp1.width, vp1.height)) });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: g, viewport: vp }).promise;
  return Object.assign(new File([await toBlob(c, 0.9)], file.name.replace(/\.pdf$/i, '') + '.jpg', { type: 'image/jpeg' }), { pdf: file });
}
// The first page of any PDF as a picture: for "attach a slip to this entry", where the user already said it is a slip.
export async function pdfImage(file) {
  const lib = await pdfjs(), base = new URL('../vendor/pdfjs/', import.meta.url).href;
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', isEvalSupported: false }).promise;
  try { return await pageImage(await doc.getPage(1), file); } finally { doc.destroy(); }
}
const GRAND = /รวม.?[ทห]ั้ง.?สิ้น|[ทห]ั้งสิ้น|ยอดสุ.?ธิ|รวมสุ.?ธิ|ยอดรวมสุทธิ|[ชข]ำระ.?ส.?.?ทธิ|ราคารวม|netamt|totalamt|จำนวนเงินรวม|รวมเป็นเงิน|ยอดชำระ|ยอดที่ต้องชำระ|grandtotal|totalamount|nettotal|netamount|amountdue|totaldue|totalpayment|รวมเงินทั้งหมด/i;
const NOT_TOTAL = /ก่อน(ภาษี|vat)|ไม่รวม|exclud|before|ส่วนลด|discount|มูลค่าสินค้า|subtotal|มัดจำ|deposit|หักภาษี|withholding|ณที่จ่าย|เงินทอน|change|รับเงิน(สด)?$/i;
const VAT = /ภาษีมูลค่าเพิ่ม|ภาษี|vat/i, SUB = /ก่อน(ภาษี|vat)|ไม่รวมภาษี|มูลค่าสินค้า|subtotal|exclud|รวมเงิน|ราคาสินค้า/i;
const SELF = () => new RegExp(['2\\s*n\\s*k', '2\\s*[เแ]?[อยฮ]็?[นม]\\s*เค', 'ทูเอ็นเค', '[เแ][อคฮ]เจนซ[ีิ]', ...(DB.settings.company && !/^2nk$/i.test(DB.settings.company) ? [DB.settings.company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : [])].join('|'), 'i');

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

const CO = /บริษัท|ริษัท|รษัท|บจก|ห้างหุ้นส่วน|หจก|ร้าน|สถานี|co\.?,?\s*ltd|limited|corporation|company/i, CO_TH = /บริษัท|ริษัท|รษัท|บรษท|บริษท|บจก|ห้างหุ้นส่วน|หจก|ร้าน|สถานี/;
function cleanName(seg) {
  let name = thaiFix(seg).replace(/^(ผู้ขาย|seller|from|จาก)\s*[:.]?\s*/i, '').replace(/\s*(เลขประจำตัว|tax\s*id|โทร|tel|เลขที่|invoice\s*no|no\.).*$/i, '');
  const th = name.search(CO_TH);
  name = th >= 0 ? name.slice(th).replace(/^(บ?ร?ิ?ษ[ัิ]?ท)/, 'บริษัท') : name.replace(/^(?:\S{1,3}\s+)+(?=[A-Z]{2})/, '');
  name = name.replace(/[|]/g, ' ').replace(/(?:^|\s)(?:[๐oO0]{2}|C0|CO)?\s*[.,]+\s*(?=LTD)/i, ' CO., ').replace(/(?<=[ก-๙]),/g, '.').replace(/น[่้]?[ำา]มัน/g, 'น้ำมัน');
  return name.replace(/\(?\s*สำนักงานใหญ่\s*\)?|\(?\s*head\s*office\s*\)?/ig, '').replace(/^(บริษัท.*?)จ[ำา]ก[ัิ]?ด(\s*\(?\s*มหาชน\s*\)?)?.*$/, (m, a, b) => a + 'จำกัด' + (b ? ' (มหาชน)' : '')).replace(/\s*\(\s*\)\s*/g, ' ').replace(/[^A-Za-zก-๙.)]+$/, '').replace(/\s+/g, ' ').slice(0, 70).trim();
}
const nameOk = n => n.replace(/(co\.?,?\s*)?ltd\.?|limited|company|corporation|บริษัท|จำกัด|มหาชน|ห้างหุ้นส่วน|head|office/gi, '').replace(/[^A-Za-zก-๙]/g, '').length >= 3;
export function parseInvoice(text) {
  const raw = thaiFix(text || ''), lines = raw.split(/\n/).map(l => tidyNums(l.replace(/[|]/g, ' ').replace(/[ \t]+/g, m => m.length >= 3 ? '   ' : ' ').trim())).filter(Boolean);
  const all = compact(raw), out = { isInv: invTitle(raw), short: /อย่างย่อ/.test(all), total: 0, sure: false, vat: 0, sub: 0, date: '', no: '', seller: '', tx: '' };
  // ---- total ----
  const grand = [], subs = [], vats = [], weak = [];
  lines.forEach((l, i) => {
    const k = compact(l), labelled = GRAND.test(k) || SUB.test(k) || VAT.test(k) || /รวม|total/i.test(k), m = s => money(labelled ? loose(s) : s);
    const nx = lines[i + 1] || '', vals = m(l).length ? m(l).slice(-1) : !/\d/.test(l.replace(/\d{1,2}\s*%/, '')) && !/[A-Za-zก-๙]{2}/.test(nx) ? m(nx).slice(-1) : [];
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
  // ---- number: the figure after "เลขที่ / No." in the same column (the line also holds other columns) ----
  const NO_LABEL = /(?:เลขที่(?:ใบกำกับ(?:ภาษี)?|เอกสาร|ใบเสร็จ(?:รับเงิน)?)?|invoice\s*no\.?|bill\s*no\.?|doc(?:ument)?\s*no\.?|\bno\b\.?|number)\s*[:.#]?\s*/i;
  const tok = x => ((x || '').match(/(?:^|\s)([A-Z]{0,4}[ .\-\/]?\d[A-Z0-9\-\/.]{2,24})/i) || [])[1]?.replace(/\s/g, '').replace(/[.\-\/]$/, '');
  const okNo = x => x && x.replace(/\D/g, '').length >= 3 && !/^\d{13}$/.test(x.replace(/\D/g, '')) && !/^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}$/.test(x) && !/^0\d{1,2}-\d{3}/.test(x) && !/^\d+\.\d{2}$/.test(x);
  for (let i = 0; i < lines.length && !out.no; i++) {
    const segs = lines[i].split(/\s{3,}/);
    for (let j = 0; j < segs.length && !out.no; j++) {
      const mm = segs[j].match(NO_LABEL); if (!mm) continue;
      if (/ผู้เสียภาษี|เลขประจำตัว|tax\s*id|บัญชี|account|โทร|tel|fax|ใบสั่ง|p\/?o\b|s\/?o\b/i.test(segs[j].slice(0, mm.index + mm[0].length + 2)) || /หมู่|ถนน|ซอย|ซ\.|ชั้น|อาคาร|แขวง|ตำบล|road|floor|moo/i.test(thaiFix(segs[j]))) continue;
      const c = [segs[j].slice(mm.index + mm[0].length), segs[j + 1]].map(tok).find(okNo); if (c) out.no = c;
    }
  }
  // ---- tax IDs (13 digits): ours sits next to our name (the buyer; usually just after it); the seller's is the other one ----
  const self0 = SELF(), selfAt = lines.map((l, i) => self0.test(l) ? i : -1).filter(i => i >= 0), ids = [];
  lines.forEach((l, i) => { for (const m of l.matchAll(/(?<![\d])\d(?:[\- ]?\d){12}(?![\d])/g)) { const d = m[0].replace(/\D/g, ''); if (d.length === 13 && !ids.some(x => x.d === d)) ids.push({ d, i, near: selfAt.length ? Math.min(...selfAt.map(s => i >= s ? i - s : (s - i) * 1.5)) : 99 }); } });
  // ours: the one labelled as the customer's, else the first just after our name (the seller's header comes first)
  const buyer = ids.find(x => /ลูกค้า|ผู้ซื้อ|ขายให้|customer|soldto|billto/i.test(compact(lines[x.i]).replace(/ฉบับ.?ลูกค้า|สำเนา.?ลูกค้า/g, ''))) || ids.find(x => selfAt.some(s => x.i >= s && x.i - s <= 4)) || ids.reduce((a, b) => (!a || b.near < a.near ? b : a), null);
  if (ids.length > 1) { out.tx = ids.find(x => x !== buyer)?.d || ''; }
  else if (ids.length === 1 && ids[0].near > 4 && !/ลูกค้า|ผู้ซื้อ|ขายให้|customer|soldto|billto/i.test(compact(lines[ids[0].i]))) out.tx = ids[0].d;
  // ---- seller: the first company name that is not us (the buyer, 2NK, is printed on every invoice too) ----
  const self = self0;
  for (const l of lines.slice(0, 25)) {
    if (self.test(l) || /ลูกค้า|ผู้ซื้อ|customer|bill\s*to|sold\s*to|ship\s*to|ขายให้|ส่งที่|ชำระเงินเข้าบัญชี/i.test(l)) continue;
    const seg = l.split(/\s{3,}/).find(x => CO.test(compact(x)) && !self.test(x)); if (!seg) continue;
    out.seller = cleanName(seg);
    if (out.seller.length >= 4 && nameOk(out.seller)) break; out.seller = '';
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
  g.putImageData(im, 0, 0); c.src = src; c.k = k; c.ang = ang; return c; // kept so a word can be cut out of the original picture
}
// ---------- where things are on the page (the reader gives every word's box) ----------
// Columns and boxes defeat line-by-line text: the number often sits under its label ("เลขที่ / No." above, value
// below) or across a gap. With the boxes the value is looked for where a person would look: right of the label,
// then just below it. The value and the seller's name are then cut out and read again, enlarged, by the reader
// that suits them (numbers and capitals only / Thai only), which fixes most of the look-alike mistakes.
function layOf(data, c) {
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const raw = (l.words || []).filter(w => w.text && w.text.trim()).map(w => ({ t: w.text.trim(), x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 })).sort((a, b) => a.x0 - b.x0);
    if (!raw.length) continue;
    const hs = raw.filter(w => /[A-Za-z0-9ก-ฮ]/.test(w.t)).map(w => w.y1 - w.y0).sort((a, b) => a - b), h = hs[hs.length >> 1] || raw[0].y1 - raw[0].y0, words = [];
    // Thai comes back a letter or a syllable at a time: letters closer than a small gap are one word again
    for (const w of raw) { const p = words[words.length - 1], gap = p ? w.x0 - p.x1 : 1e9; if (p && (gap < h * 0.22 || (/[ก-๙]$/.test(p.t) && /^[ก-๙]/.test(w.t) && gap < h * 0.4))) { p.t += w.t; p.x1 = Math.max(p.x1, w.x1); p.y0 = Math.min(p.y0, w.y0); p.y1 = Math.max(p.y1, w.y1); } else words.push({ ...w }); }
    lines.push({ words, y0: Math.min(...words.map(w => w.y0)), y1: Math.max(...words.map(w => w.y1)), h });
  }
  return { W: c.width, H: c.height, c, lines };
}
const key = s => compact(s).replace(/[^A-Za-z0-9ก-๙]/g, '').toLowerCase();
const boxOf = ws => ({ x0: Math.min(...ws.map(w => w.x0)), y0: Math.min(...ws.map(w => w.y0)), x1: Math.max(...ws.map(w => w.x1)), y1: Math.max(...ws.map(w => w.y1)) });
const NO_LABELS = [[/^เลขที่?ใบก[ำา]กับ(ภาษี)?$|^taxinvoiceno$/, 5], [/^(เลขที่?เอกสาร|เลขที่?ใบเสร็จ(รับเงิน)?|เลขที่?บิล|invoiceno|invno|docno|documentno|billno|receiptno)$/, 4], [/^เลขท[ีิ]?่?$/, 3], [/^(no|number)$/, 2]];
const NOT_NO = /^(ประจ|บัญชี|ใบสั่ง|ใบส่ง|ผู้เสีย|โทร|สาขา|ที่อยู่)/, NOT_NO_BEFORE = /^(id|taxid|tel|fax|po|order|item|page|account|ac|customer|code|branch|ref|contract|so)$/;
const ADDR = /หมู่|ถนน|ซอย|ซ\.|ชั้น|อาคาร|แขวง|ตำบล|road|floor|moo|soi/i;
const okNo = x => x && !/,/.test(x) && x.length >= 3 && x.length <= 25 && x.replace(/\D/g, '').length >= 3 && !/^\d{13}$/.test(x.replace(/\D/g, '')) && !/^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}$/.test(x) && !/^0\d{1,2}-\d{3}/.test(x) && !/^[\d,]+\.\d{2}$/.test(x);
const noText = ws => fixNo(ws.map(w => w.t).join(''));
// a document number is capitals and digits: a lower-case letter is the reader's mistake ("1v2612" is "IV2612")
const fixNo = x => x.replace(/^[^A-Za-z0-9ก-๙]+|[^A-Za-z0-9ก-๙]+$/g, '').replace(/^[1lI|][vV](?=\d)/, 'IV').replace(/[a-z]/g, c => c.toUpperCase());
function findNo(lay) {
  const found = [], { W } = lay, valueish = w => /\d/.test(w.t) && !/,/.test(w.t) && (!/[ก-๙]/.test(w.t) || ((w.t.match(/\d/g) || []).length >= 5 && (w.t.match(/[ก-๙]/g) || []).length <= 3));
  for (const L of lay.lines) {
    const ws = L.words;
    for (const w of ws) { // "เลขที่IV6912-0045": the reader ran the label into the value
      const m = thaiFix(w.t).match(/^(เลขท[ีิ]?่?(?:ใบก[ำา]กับ(?:ภาษี)?|เอกสาร)?|No\.?)[:.#]?[ก-๙]{0,2}([A-Za-z0-9][A-Za-z0-9\-\/.]{2,24})$/i);
      if (!m || !/\d{3}/.test(m[2])) continue;
      const t = fixNo(m[2]), cut0 = w.x0 + (w.x1 - w.x0) * (1 - m[2].length / thaiFix(w.t).length);
      if (okNo(t) && !readDate([t])) found.push({ no: t, box: { x0: cut0, y0: w.y0, x1: w.x1, y1: w.y1 }, score: (/ใบก/.test(m[1]) ? 5 : /เอกสาร/.test(m[1]) ? 4 : /^No/i.test(m[1]) ? 2 : 3) * 10 - L.y0 / lay.H * 4 });
    }
    for (let i = 0; i < ws.length; i++) for (let n = Math.min(4, ws.length - i); n >= 1; n--) {
      const k = key(ws.slice(i, i + n).map(w => w.t).join('')), hit = NO_LABELS.find(([re]) => re.test(k)); if (!hit) continue;
      if (i && NOT_NO_BEFORE.test(key(ws[i - 1].t))) break; if (ws[i + n] && NOT_NO.test(key(ws[i + n].t))) break;
      const lab = boxOf(ws.slice(i, i + n)), h = L.h || (lab.y1 - lab.y0);
      if (lay.lines.some(M => M.y1 <= L.y0 + h * 0.3 && M.y1 > L.y0 - h * 5 && M.words.some(w => w.x1 > lab.x0 - Math.max(lab.x1 - lab.x0, h * 4) && w.x0 < lab.x1 + h * 4 && /ใบส่ง|ใบแจ้งหนี้|ใบสั่ง/.test(compact(w.t)) && !/ใบก[ำา]กับ/.test(compact(w.t))))) break; // "เลขที่ใบส่งสินค้า" above "Invoice No."
      const take = (row, k0) => { // the value word, the words joined to it, and a short letter prefix ("T 1961")
        const v = [row[k0]]; for (let k = k0 + 1; k < row.length && row[k].x0 - row[k - 1].x1 < h * 0.8 && /^[A-Z0-9\-\/.]+$/.test(row[k].t) && /[A-Z0-9]/.test(row[k].t); k++) v.push(row[k]);
        if (k0 > 0 && /^[A-Z]{1,4}[.\-]?$/.test(row[k0 - 1].t) && row[k0].x0 - row[k0 - 1].x1 < h * 1.6 && row[k0 - 1].x0 > lab.x1 - 2) v.unshift(row[k0 - 1]);
        // the cut-out for the second reading runs on over words the reader garbled ("B0183-V" + Thai look-alikes)
        let e = v[v.length - 1], ri = row.indexOf(e); const ext = [...v]; for (let k = ri + 1; k < row.length && row[k].x0 - row[k - 1].x1 < h * 1.0 && Math.abs(row[k].y0 + row[k].y1 - v[0].y0 - v[0].y1) < h * 1.2 && !/[ก-๙]{3}|:/.test(row[k].t) && row[k].x1 - v[0].x0 < W * 0.4; k++) ext.push(row[k]);
        v.ext = boxOf(ext); return v;
      };
      const vs = []; // where a person would look, in order: right of the label, across a gap, then under it
      for (let k = i + n; k < ws.length; k++) { if (ws[k].x0 - lab.x1 > W * 0.4) break; if (valueish(ws[k])) { vs.push(take(ws, k)); break; } if (/[ก-๙]{3}/.test(ws[k].t) && !/^(เลข|ที่)/.test(ws[k].t)) break; }
      const across = lay.lines.filter(M => M !== L && (M.y0 + M.y1) / 2 > L.y0 - h * 0.4 && (M.y0 + M.y1) / 2 < L.y1 + h * 0.4).flatMap(M => M.words).filter(w => w.x0 > lab.x1 && w.x0 - lab.x1 < W * 0.35).sort((a, b) => a.x0 - b.x0);
      const ka = across.findIndex(valueish); if (ka >= 0) vs.push(take(across, ka));
      const lw = lab.x1 - lab.x0, lo = lab.x0 - Math.max(lw, h * 3), hi = lab.x1 + Math.max(lw * 1.5, h * 6);
      for (const M of lay.lines.filter(M => M.y0 > L.y0 + h * 0.5 && M.y0 < L.y1 + h * 4.5).sort((a, b) => a.y0 - b.y0)) {
        const row = M.words.slice().sort((a, b) => a.x0 - b.x0); row.forEach((w, k) => { if (valueish(w) && w.x1 > lo && w.x0 < hi) vs.push(take(row, k)); });
      }
      for (const v of vs) {
        const t = noText(v), after = ws.slice(i + n, i + n + 4).map(w => w.t).join(' '), row = lay.lines.find(M => M.words.includes(v[v.length - 1])), vi = row ? row.words.indexOf(v[v.length - 1]) : -1;
        const next = vi >= 0 ? row.words.slice(vi + 1, vi + 4).map(w => w.t).join(' ') : '';
        if (okNo(t) && !ADDR.test(thaiFix(after)) && !ADDR.test(thaiFix(next)) && !readDate([t])) { found.push({ no: t, box: v.ext, score: hit[1] * 10 - L.y0 / lay.H * 4 }); break; }
      }
      break;
    }
  }
  return found.sort((a, b) => b.score - a.score)[0] || null;
}
// The seller's name: usually the biggest company name near the top that is not ours.
function findSeller(lay) {
  const self = SELF(), cand = [];
  lay.lines.forEach((L, li) => {
    if (L.y0 > lay.H * 0.45) return;
    const txt = L.words.map(w => w.t).join(' '), k = compact(txt);
    if (self.test(txt) || /ลูกค้า|ผู้ซื้อ|customer|billto|soldto|shipto|ขายให้|ส่งที่|ชำระเงินเข้าบัญชี|ผู้รับ/i.test(k)) return;
    const EN = /^(co\.?,?ltd|ltd|limited|company|corporation)\b/i, s = L.words.findIndex((w, j) => CO_TH.test(compact(w.t)) || EN.test(w.t) || (/^co\b/i.test(w.t) && /^ltd/i.test(L.words[j + 1]?.t || ''))); if (s < 0) return;
    let a = s; if (!CO_TH.test(compact(L.words[s].t))) while (a > 0 && (/^[A-Z0-9&.,\-()]+$/i.test(L.words[a - 1].t) || /^[^ก-ฮ]{1,3}$/.test(L.words[a - 1].t)) && L.words[a].x0 - L.words[a - 1].x1 < L.h * 1.5) a--; // English: the name is before "CO.,LTD."
    const ws = [L.words[a]]; for (let j = a + 1; j < L.words.length && L.words[j].x0 - L.words[j - 1].x1 < L.h * 2.2 && !/^(เลข|โทร|tel|tax|no\b|invoice|ใบก)/i.test(compact(L.words[j].t)); j++) ws.push(L.words[j]);
    const last = L.words.findIndex((w, j) => j > a && /จ[ำา]ก[ัิ]?ด|ltd|limited/i.test(compact(w.t)) && w.x0 - L.words[a].x1 < L.h * 30);
    for (let j = a + ws.length; j <= last; j++) ws.push(L.words[j]); // a stamp or a stain can open a gap inside the name
    const name = ws.map(w => w.t).join(' '), th = (name.match(/[ก-๙]/g) || []).length, en = (name.match(/[A-Za-z]/g) || []).length;
    if (!nameOk(cleanName(name))) return; // "CO.,LTD." with no name before it
    cand.push({ name, ws, thai: th >= en, score: L.h * (th >= en ? 1.6 : 1) * (/ผู้ขาย|seller/i.test(k) ? 3 : 1) - L.y0 / lay.H * L.h });
  });
  return cand.sort((a, b) => b.score - a.score)[0] || null;
}
// Cut a box (in the cleaned page's coordinates) out of the original picture, enlarged, grey, contrast stretched.
function cut(c, b, padX, padY, target = 56, plain = false) {
  if (c.src && !plain) {
    const { src, k, ang } = c, cx = c.width / 2, cy = c.height / 2, t = ang * Math.PI / 180, back = (x, y) => [((x - cx) * Math.cos(t) - (y - cy) * Math.sin(t) + cx) / k, ((x - cx) * Math.sin(t) + (y - cy) * Math.cos(t) + cy) / k];
    const pts = [back(b.x0 - padX, b.y0 - padY), back(b.x1 + padX, b.y0 - padY), back(b.x0 - padX, b.y1 + padY), back(b.x1 + padX, b.y1 + padY)];
    const x0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p[0])))), y0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p[1])))), x1 = Math.min(src.width, Math.ceil(Math.max(...pts.map(p => p[0])))), y1 = Math.min(src.height, Math.ceil(Math.max(...pts.map(p => p[1]))));
    const w = x1 - x0, h = y1 - y0, kk = Math.max(1, Math.min(4, target / Math.max(1, (b.y1 - b.y0) / k))), z = document.createElement('canvas'); z.width = Math.round(w * kk) + 40; z.height = Math.round(h * kk) + 40;
    const g = z.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, z.width, z.height); g.imageSmoothingQuality = 'high';
    if (ang) { g.translate(z.width / 2, z.height / 2); g.rotate(-t); g.translate(-z.width / 2, -z.height / 2); }
    g.drawImage(src, x0, y0, w, h, 20, 20, w * kk, h * kk); g.setTransform(1, 0, 0, 1, 0, 0);
    const im = g.getImageData(0, 0, z.width, z.height), d = im.data, gray = new Uint8Array(d.length / 4); let lo = 255, hi = 0;
    for (let i = 0; i < gray.length; i++) { gray[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 151 + d[i * 4 + 2] * 28) >> 8; }
    const inner = []; for (let y = 24; y < z.height - 24; y += 2) for (let x = 24; x < z.width - 24; x += 2) inner.push(gray[y * z.width + x]); // not the white margin
    inner.sort((a, b) => a - b); lo = inner[Math.floor(inner.length * 0.02)] ?? 0; hi = inner[Math.floor(inner.length * 0.55)] ?? 255;
    const span = Math.max(30, hi - lo); for (let i = 0; i < gray.length; i++) { const v = Math.max(0, Math.min(255, (gray[i] - lo) / span * 255)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; }
    // a box border caught at the sides reads as "I" or "|": columns dark from top to bottom go white
    const Z = z.width, rows = z.height - 48;
    for (let x = 0; x < Z; x++) { if (x > Z * 0.15 && x < Z * 0.85) continue; let n = 0; for (let y = 24; y < z.height - 24; y++) if (d[(y * Z + x) * 4] < 110) n++; if (n > rows * 0.7) for (let y = 0; y < z.height; y++) d[(y * Z + x) * 4] = d[(y * Z + x) * 4 + 1] = d[(y * Z + x) * 4 + 2] = 255; }
    g.putImageData(im, 0, 0); return z;
  }
  const x0 = Math.max(0, Math.round(b.x0 - padX)), y0 = Math.max(0, Math.round(b.y0 - padY)), w = Math.min(c.width, Math.round(b.x1 + padX)) - x0, h = Math.min(c.height, Math.round(b.y1 + padY)) - y0;
  const k = Math.max(1, Math.min(3, target / Math.max(1, b.y1 - b.y0))), z = document.createElement('canvas'); z.width = Math.round(w * k) + 40; z.height = Math.round(h * k) + 40;
  const g = z.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, z.width, z.height); g.imageSmoothingQuality = 'high'; g.drawImage(c, x0, y0, w, h, 20, 20, w * k, h * k); return z;
}
const lev = (a, b) => { let p = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; } return p[b.length]; };
async function readNoAgain(c, box, plain, pad) {
  const h = box.y1 - box.y0, z = cut(c, box, h * pad, h * 0.3, 48, plain);
  return readCode(z);
}
// Number and seller from the word boxes, each read a second time from its own cut-out.
async function refine(lay, p) {
  const out = {};
  const n = findNo(lay);
  if (n) {
    out.no = n.no;
    try {
      const d1 = n.no.replace(/\D/g, '');
      const got = [];
      for (const [plain, pad] of [[false, 1.2], [false, 0.6], [true, 0.6]]) { // three cut-outs (the photo itself, two margins; the cleaned page): the reading most of them agree on wins
        const again = (await readNoAgain(lay.c, n.box, plain, pad)).split('\n').map(s => s.trim().replace(/^[I1|.\-]\s+(?=\S{4})/, '').replace(/\s+/g, '').replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, '')).filter(Boolean).sort((a, b) => b.length - a.length)[0] || '', d2 = again.replace(/\D/g, '');
        if (okNo(again) && d2.length >= d1.length - 3 && again.length >= n.no.length - 1) got.push(fixNo(again));
      }
      if (got.length && !/[ก-๙]/.test(n.no)) got.push(n.no); // the first reading votes too (last, so a tie goes to a second reading)
      if (got.length) out.no = got.map(x => [x, got.reduce((s, y) => s + lev(x, y), 0)]).sort((a, b) => a[1] - b[1])[0][0]; // the one closest to the others
    } catch { }
    if (/[ก-๙]/.test(out.no)) delete out.no; // still holds Thai look-alikes: not trusted
  }
  const s = findSeller(lay);
  if (s) {
    out.seller = cleanName(s.name);
    if (s.thai) try {
      const b = boxOf(s.ws), h = b.y1 - b.y0, again = cleanName((await readThai(cut(lay.c, b, h * 0.5, h * 0.3, 52))).split('\n').filter(l => CO_TH.test(compact(l)))[0] || '');
      if (again.length >= 4 && CO_TH.test(again) && !/[A-Za-z]{2,}/.test(again.replace(/\((ไทย|thai)\)/ig, ''))) out.seller = again;
    } catch { }
  }
  return out;
}
// Names learnt from invoices already saved: the same seller tax ID names the same seller. A name the user typed wins.
export function knownSeller(tx) {
  if (!tx) return '';
  const votes = new Map(); let typed = '';
  for (const t of [...view().list, ...invPool()]) for (const r of t.v || []) if (!r.g && r.tx === tx && r.sel) { if (r.sc) typed = r.sel; votes.set(r.sel, (votes.get(r.sel) || 0) + 1); }
  if (typed) return typed;
  const best = [...votes].sort((a, b) => b[1] - a[1])[0]; return best && best[1] >= 2 ? best[0] : '';
}

const score = q => (q.isInv ? 2 : 0) + (q.total > 0 ? 2 : 0) + (q.sure ? 1 : 0) + (q.date ? 0.5 : 0);
const ocr = (c, onProgress) => withReader(async h => { h.onProgress = onProgress; const { data } = await h.w.recognize(c); return { text: data.text || '', lay: layOf(data, c) }; });

// One file -> invoice draft. Reads the PDF's own text first; OCR only the pages whose text says nothing useful.
export async function readInvoice(file, onProgress) {
  const L = await load(file, onProgress);
  let text = L.texts.join('\n'), p = parseInvoice(text), via = text.trim() ? 'pdf' : 'ocr', lay = null;
  if (!(p.total > 0 && p.isInv && p.sure)) {
    // a scan, a picture, or a PDF whose fonts give garbled Thai: read the pages themselves
    const read = [];
    for (const c of L.toRead) read.push(await ocr(prep(c), onProgress));
    lay = read[0].lay;
    let t2 = read.map(r => r.text).join('\n'), q = parseInvoice(t2), q3 = null;
    if (!(q.isInv && q.total > 0 && q.sure && q.date) && L.toRead.length === 1) { // the cleaning can hurt a faint or colour print: also read it as it is
      const t3 = (await ocr(L.toRead[0], onProgress)).text; q3 = parseInvoice(t3);
      if (score(q3) > score(q)) t2 = t3 + '\n' + t2; // keep both readings; the parser takes the labelled total and the sure fields from either
    }
    if (!(parseInvoice(t2).total > 0 && parseInvoice(t2).sure)) {
      // the totals box, read on its own: lower half of the last page, right 65%, enlarged. Small print there is what fails most.
      const c = L.toRead[L.toRead.length - 1], x0 = Math.round(c.width * 0.35), y0 = Math.round(c.height * 0.45), w = c.width - x0, h = Math.round(c.height * 0.52);
      const z = document.createElement('canvas'), k = Math.min(2.5, 2200 / w); z.width = Math.round(w * k); z.height = Math.round(h * k);
      const g = z.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(c, x0, y0, w, h, 0, 0, z.width, z.height);
      try { t2 += '\n' + (await ocr(prep(z), onProgress)).text; } catch { }
    }
    const p2 = parseInvoice(t2);
    if (q3) for (const k of ['date', 'no', 'seller', 'tx']) p2[k] = p2[k] || q3[k]; // what the plain reading found and the cleaned one missed
    if (score(p2) > score(p)) { p = { ...p2, no: p2.no || p.no, seller: p2.seller || p.seller, date: p2.date || p.date, tx: p2.tx || p.tx }; text = t2; via = 'ocr'; }
    else { p = { ...p, isInv: p.isInv || p2.isInv, no: p.no || p2.no, seller: p.seller || p2.seller, date: p.date || p2.date, tx: p.tx || p2.tx }; }
  }
  if (lay && via === 'ocr' && p.isInv) { const r = await refine(lay, p); p.no = r.no || p.no; p.seller = r.seller || p.seller; }
  if (p.no) p.no = fixNo(p.no);
  try { p.seller = knownSeller(p.tx) || p.seller; } catch { }
  return { id: uid('v'), name: file.name, hash: L.hash, pages: L.pages, urls: L.pages.map(b => URL.createObjectURL(b)), text, via, ...p };
}

// ---------- which entry ----------
const same = (a, b) => Math.abs(a - b) < 0.005;
export const invOf = t => (t.v || []).filter(x => !x.g); // the first page of each attached invoice
export function findInvoice(hash) { for (const t of [...view().list, ...invPool()]) if ((t.v || []).some(x => x.h === hash)) return t; return null; }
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
  if (!inv.isInv) return { kind: 'drop' }; // not a tax invoice (billing note, delivery note, cash bill...): not kept
  if (!(inv.total > 0)) return { kind: 'hold', why: 'อ่านยอดรวมในเอกสารไม่ได้', c };
  if (!c.length) return { kind: 'hold', why: 'ไม่พบรายการจ่ายยอด ' + inv.total.toLocaleString('en-US', { minimumFractionDigits: 2 }) + (inv.date ? ' ในช่วงวันที่ของเอกสาร' : ''), c };
  if (!inv.sure) return { kind: 'ask', why: 'ยอดรวมที่อ่านได้ยังไม่แน่ชัด โปรดตรวจ', c };
  if (!inv.date) return { kind: 'ask', why: 'อ่านวันที่ในเอกสารไม่ได้', c };
  if (free.length === 1 && c.length === 1 && free[0].dd <= 10) return { kind: 'auto', t: free[0].t };
  if (free.length === 1 && c.length === 1) return { kind: 'ask', why: `รายการที่ยอดตรงห่างจากวันที่ในเอกสาร ${free[0].dd} วัน`, c };
  if (!free.length) return { kind: 'ask', why: 'รายการที่ยอดตรงมีใบกำกับภาษีแนบอยู่แล้ว', c };
  return { kind: 'ask', why: `มี ${c.length} รายการที่ยอดตรงกัน`, c };
}
