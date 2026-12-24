// Category matcher: memo text + amount -> best categories.
// Signals, strongest first: (1) corrections the user made before, (2) category names and their keywords,
// (3) generic synonyms (Thai/English spellings), (4) labels learned from past notes ("The Mall=1700"),
// (5) how often this exact amount went to a category. Fuzzy matching tolerates typos.
import { DB, view, revision } from './store.js?v=1224a';
import { nz, fmt } from './util.js?v=1224a';

// OCR often drops Thai tone marks and confuses similar vowels, so matching ignores both (น้ำดื่ม = นำดืม, ตีกลับ = ติกลับ)
const mz = s => nz(s).replace(/[\u0e47-\u0e4e]/g, '').replace(/[\u0e35\u0e36\u0e37]/g, '\u0e34').replace(/\u0e39/g, '\u0e38').replace(/\u0e33/g, '\u0e32').replace(/\u0e43/g, '\u0e42'); // also vowel pairs OCR mixes up (ี/ิ, ื/ึ, ู/ุ, ำ/า: น้ำ = น้า, ใ/โ)

// Spelling variants that mean the same thing. If a category name or keyword contains one, the others match too.
const SYN = [
  ['lalamove', 'ลาล่ามูฟ', 'ลาลามูฟ', 'ลาล่า'], ['watsons', 'watson', 'วัตสัน'], ['flash', 'แฟลช'], ['kerry', 'เคอรี่', 'เคอรี'],
  ['ems', 'ไปรษณีย์'], ['j&t', 'jt', 'เจแอนด์ที'], ['shopee', 'ช้อปปี้', 'spx'], ['beautrium', 'บิวเทรียม'],
  ['eve&boy', 'eveandboy', 'eveboy', 'อีฟแอนด์บอย'], ['konvy', 'คอนวี่'], ['boots', 'บู๊ทส์', 'บูทส์'], ['themall', 'เดอะมอลล์'],
  ['tsuruha', 'สึรุฮะ', 'ซูรูฮะ'], ['donki', 'ดองกิ', 'ดองกี้'], ['makro', 'แม็คโคร', 'แมคโคร'], ['officemate', 'ออฟฟิศเมท', 'ofm'],
  ['blogger', 'bg', 'บล็อกเกอร์', 'kol', 'influencer'], ['fda', 'อย.', 'ค่าอย', 'ขึ้นทะเบียน'],
  ['food&drink', 'food', 'อาหาร', 'ข้าว', 'เครื่องดื่ม', 'น้ำดื่ม', 'กาแฟ', 'ขนม'], ['รายวัน', 'ค่าแรง', 'ค่าจ้าง', 'โอที'],
  ['ตีกลับ', 'ของตีกลับ', 'return'], ['คืนลูกค้า', 'คืนเงินลูกค้า', 'refund'], ['อุปกรณ์สำนักงาน', 'เครื่องเขียน', 'officemate'],
  ['พาเลท', 'pallet'], ['เงินทอน', 'ทอน'],
].map(g => g.map(mz));

const bigrams = s => { const o = []; for (let i = 0; i < s.length - 1; i++) o.push(s.slice(i, i + 2)); return o; };
function dice(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a), B = bigrams(b); let h = 0;
  for (const x of A) { const j = B.indexOf(x); if (j >= 0) { h++; B.splice(j, 1); } }
  return 2 * h / (A.length + bigrams(b).length);
}
const isShortAscii = k => k.length <= 3 && /^[a-z0-9]+$/.test(k);

let built = null, builtRev = -1;
function build() {
  if (built && builtRev === revision()) return built;
  const { cats, list } = view(); const alias = [];
  const add = (c, raw, w, n) => { const key = mz(raw); if (key.length >= 2) alias.push({ c, raw, key, w, n }); };
  for (const c of cats) {
    add(c.id, c.name, 1); (c.kw || []).forEach(k => add(c.id, k, 1));
    const keys = [c.name, ...(c.kw || [])].map(mz);
    for (const g of SYN) if (g.some(s => keys.some(k => k.includes(s) && s.length >= 3 || k === s))) g.forEach(s => add(c.id, s, 0.97));
  }
  // labels learned from notes like "The Mall=1700, Tsuruha=1600"
  const lab = new Map(), amt = new Map();
  for (const t of list) {
    if (t.t === 'o') { const k = t.a.toFixed(2); if (!amt.has(k)) amt.set(k, {}); amt.get(k)[t.c] = (amt.get(k)[t.c] || 0) + 1; }
    if (!t.n) continue;
    for (const part of t.n.split(/,\s*/)) {
      const label = (part.includes('=') ? part.split('=')[0] : part).replace(/\s+/g, ' ').trim();
      if (label.length < 2 || /^[\d.,+\s]+$/.test(label)) continue;
      if (!lab.has(label)) lab.set(label, {}); lab.get(label)[t.c] = (lab.get(label)[t.c] || 0) + 1;
    }
  }
  for (const [label, by] of lab) { const tot = Object.values(by).reduce((s, x) => s + x, 0); for (const c in by) add(c, label, (0.62 + 0.38 * by[c] / tot) * (by[c] >= 3 ? 1 : by[c] === 2 ? 0.93 : 0.86), by[c]); } // a label seen once is weak evidence
  built = { alias, amt, catType: new Map(cats.map(c => [c.id, c.type])) }; builtRev = revision();
  return built;
}

// -> [{c, s (0..1), why}] best first, max 3. type: 'o' (expense) | 'i' (income)
let lnRev = -1, ln = null;
function learnedAs(key) { if (lnRev !== revision()) { lnRev = revision(); ln = new Map(); for (const [k, v] of Object.entries(DB.learned)) { const m = mz(k), o = ln.get(m); if (!o || (v.u || 0) > (o.u || 0)) ln.set(m, v); } } return ln.get(key); }
let memoRev = -1; const memoCache = new Map();
export function match(memo, amount, type = 'o') {
  if (memoRev !== revision()) { memoRev = revision(); memoCache.clear(); }
  const ck = type + '|' + (amount || 0) + '|' + (memo || ''); let hit = memoCache.get(ck);
  if (!hit) { hit = matchNow(memo, amount, type); memoCache.set(ck, hit); }
  return hit;
}
function matchNow(memo, amount, type) {
  const { alias, amt, catType } = build(); const raw = String(memo || '').toLowerCase(), t = mz(memo);
  const ok = c => type === 'o' ? catType.get(c) === 'out' : catType.get(c) !== 'out';
  const sc = {}, why = {};
  const learned = t && (DB.learned[nz(memo)] || learnedAs(t)); // also when an older reading of the same note had a mark wrong
  if (learned && catType.has(learned.c) && ok(learned.c)) { sc[learned.c] = 1; why[learned.c] = 'คุณเคยเลือกหมวดนี้ให้โน้ตนี้'; }
  if (t) for (const a of alias) {
    if (!ok(a.c)) continue; let s = 0, exact = false;
    if (isShortAscii(a.key)) { if (new RegExp('(^|[^a-z0-9])' + a.key + '([^a-z0-9]|$)').test(raw)) { s = 0.93 * a.w; exact = true; } }
    else if (t.includes(a.key)) { s = (0.86 + Math.min(0.12, a.key.length * 0.012)) * a.w; exact = true; }
    else if (a.key.length >= 4) {
      let best = 0;
      for (let L = a.key.length - 1; L <= a.key.length + 1; L++) for (let i = 0; i + L <= t.length; i++) { const d = dice(a.key, t.substr(i, L)); if (d > best) best = d; }
      if (best >= 0.6) s = best * 0.84 * a.w;
    }
    if (s > (sc[a.c] || 0)) { sc[a.c] = s; why[a.c] = (exact ? 'พบคำ ' : 'ใกล้เคียงคำ ') + '“' + a.raw + '”' + (a.n ? ' จากประวัติ ' + a.n + ' ครั้ง' : ''); }
  }
  const am = amount && type === 'o' ? amt.get(Number(amount).toFixed(2)) : null;
  if (am) {
    const tot = Object.values(am).reduce((s, x) => s + x, 0);
    for (const c in am) {
      if (!ok(c)) continue; const p = am[c] / tot;
      if (sc[c]) { sc[c] = Math.min(0.99, sc[c] + 0.12 * p); why[c] += ' · ยอดนี้เคยอยู่หมวดนี้ ' + am[c] + ' ครั้ง'; }
      else if (am[c] >= 3) { sc[c] = 0.5 * p * Math.min(1, am[c] / 8); why[c] = 'ยอด ' + fmt(+amount) + ' เคยอยู่หมวดนี้ ' + am[c] + ' ครั้ง (เดาจากยอดอย่างเดียว)'; }
    }
  }
  return Object.keys(sc).map(c => ({ c, s: sc[c], why: why[c] })).sort((x, y) => y.s - x.s).slice(0, 3);
}
export const level = s => s >= 0.8 ? 'ok' : s >= 0.5 ? 'warn' : 'bad';
