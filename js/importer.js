// Import the existing "เงินออฟฟิส" workbook: every sheet named like "Nov_26(เงินออฟฟิส)".
// Columns: A date, B category, C money in, D money out, E note. K4 = opening balance of that month.
import { DB, view, putCat, putManyTx, setSettings } from './store.js?v=1203a';
import { loadScript, round2, nz } from './util.js?v=1203a';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const val = cell => {
  let v = cell.value; if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') { if (v.result !== undefined) v = v.result; else if (v.richText) v = v.richText.map(r => r.text).join(''); else if (v.text !== undefined) v = v.text; else return null; }
  if (v && typeof v === 'object' && !(v instanceof Date)) return null; // formula error
  return v;
};
const num = v => { if (v == null || v === '') return 0; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, '')); return Number.isFinite(n) ? round2(n) : 0; };
const p2 = n => String(n).padStart(2, '0');
const noteSum = n => { const m = [...String(n).matchAll(/=\s*([\d.,+\s]+)/g)]; if (!m.length) return null; return round2(m.flatMap(x => x[1].split('+').map(y => parseFloat(y.replace(/[,\s]/g, '')))).filter(Number.isFinite).reduce((s, x) => s + x, 0)); };

export function guessGroup(name, type) {
  const k = nz(name);
  if (type !== 'out') return 'รายรับ';
  if (/flash|ems|kerry|j&?t|shopee|lalamove|ค่าส่ง|ขนส่ง|express/.test(k)) return 'ขนส่ง';
  if (/watsons|beautrium|eveboy|konvy|boots|puppeary|ssnp/.test(k)) return 'ห้างและช่องทางขาย';
  if (/รายวัน|ค่าแรง/.test(k)) return 'ค่าแรงคลัง';
  if (/^(พี่|คุณ)/.test(name)) return 'บุคคล';
  if (/คืนลูกค้า/.test(k)) return 'ลูกค้า';
  if (/blogger|kol/.test(k)) return 'การตลาด';
  return 'ออฟฟิศและทั่วไป';
}

export async function parseWorkbook(buf) {
  await loadScript('vendor/exceljs.min.js');
  const wb = new window.ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const sheets = wb.worksheets.map(ws => ({ ws, m: ws.name.match(/^([A-Za-z]{3})_(\d{2})\s*\(\s*เงินออฟฟิ[สศ]\s*\)$/) })).filter(x => x.m && MONTHS.includes(x.m[1].toLowerCase()))
    .map(x => ({ ws: x.ws, month: MONTHS.indexOf(x.m[1].toLowerCase()), year: 2000 + +x.m[2] })).sort((a, b) => a.year - b.year || a.month - b.month);
  if (!sheets.length) throw new Error('ไม่พบแท็บชื่อแบบ "Nov_26(เงินออฟฟิส)" ในไฟล์นี้');
  const names = []; const addName = n => { n = String(n || '').trim(); if (n && !names.some(x => nz(x) === nz(n))) names.push(n); };
  const list = wb.worksheets.find(ws => ws.name.trim().toLowerCase() === 'list');
  if (list) list.eachRow(r => addName(val(r.getCell(1))));
  const rows = [], notes = []; let opening = null, running = null;
  for (const s of sheets) {
    const k4 = num(val(s.ws.getCell('K4')));
    if (opening === null) { opening = k4; running = k4; }
    else if (Math.abs(running - k4) > 0.01) notes.push(`ยอดตั้งต้นแท็บ ${s.ws.name} (${k4.toLocaleString()}) ไม่ต่อกับยอดคงเหลือเดือนก่อน (${running.toLocaleString()})`);
    const ym = s.year + '-' + p2(s.month + 1); let lastDate = ym + '-01';
    for (let r = 4; r <= s.ws.rowCount; r++) {
      const row = s.ws.getRow(r); let d = val(row.getCell(1)); const cat = String(val(row.getCell(2)) ?? '').trim();
      const inc = num(val(row.getCell(3))), out = num(val(row.getCell(4))); const note = String(val(row.getCell(5)) ?? '').trim();
      if (!cat || (!inc && !out)) continue;
      if (d instanceof Date && d < new Date(Date.UTC(1900, 2, 1))) d = new Date(d.getTime() + 864e5); // Excel counts a 29 Feb 1900 that never existed
      const flags = [];
      let date = d instanceof Date ? d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()) : '';
      if (!date.startsWith(ym)) {
        const fixed = d instanceof Date && d.getUTCDate() <= 31 ? ym + '-' + p2(d.getUTCDate()) : lastDate;
        flags.push(`วันที่ในไฟล์เดิมเป็น "${d instanceof Date ? p2(d.getUTCDate()) + '/' + p2(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() : (d ?? 'ว่าง')}" ระบบแก้เป็น ${fixed.split('-').reverse().join('/')} โปรดยืนยัน`);
        date = fixed;
      }
      lastDate = date;
      const known = names.find(x => nz(x) === nz(cat));
      if (known && known !== cat) flags.push(`ชื่อหมวดในไฟล์เดิมสะกด "${cat}" รวมเข้ากับ "${known}" แล้ว`);
      addName(cat);
      if (inc && out) flags.push('แถวนี้มีทั้งยอดรับและยอดจ่าย ระบบบันทึกเฉพาะยอดจ่าย');
      const amt = out || inc, ns = note ? noteSum(note) : null;
      const fv = row.getCell(out ? 4 : 3).value, fx = fv && typeof fv === 'object' && typeof fv.formula === 'string' ? fv.formula.replace(/^=/, '') : '';
      const parts = /^[\d.\s]+(\+[\d.\s]+)+$/.test(fx) ? fx.split('+').map(x => round2(parseFloat(x))).filter(x => x > 0) : [];
      if (ns !== null && Math.abs(ns - amt) >= 0.01) flags.push(`ยอด ${amt.toLocaleString()} แต่หมายเหตุรวมได้ ${ns.toLocaleString()} (ต่างกัน ${round2(Math.abs(ns - amt)).toLocaleString()} บาท)`);
      rows.push({ id: `x${String(s.year).slice(2)}${p2(s.month + 1)}-${r}`, d: date, o: r, cat: known || cat, a: amt, p: parts, t: out ? 'o' : 'i', n: note, r: flags.join(' · '), src: 'excel' });
      running = round2(running + (out ? -out : inc));
    }
  }
  const cats = names.map(name => {
    const mine = rows.filter(r => nz(r.cat) === nz(name)); const hasIn = mine.some(r => r.t === 'i'), hasOut = mine.some(r => r.t === 'o');
    const type = hasIn && !hasOut ? (/เบิก/.test(name) ? 'wd' : 'in') : 'out';
    return { name, type, group: guessGroup(name, type) };
  });
  return { rows, cats, opening, notes, sheets: sheets.map(s => s.ws.name), flagged: rows.filter(r => r.r).length, closing: running };
}

export function applyImport(parsed) {
  const idOf = new Map();
  for (const c of parsed.cats) {
    const ex = view().cats.find(x => nz(x.name) === nz(c.name));
    idOf.set(nz(c.name), ex ? ex.id : putCat(c).id);
  }
  const fresh = !DB.tx.length;
  const added = putManyTx(parsed.rows.map(r => ({ id: r.id, d: r.d, o: r.o, c: idOf.get(nz(r.cat)), a: r.a, t: r.t, n: r.n, r: r.r, src: 'excel', ...(r.p.length ? { p: r.p } : {}) })));
  if (fresh) { // the imported books are reconciled up to the day before their last day (that last day may still be open)
    const last = parsed.rows.reduce((m, r) => r.d > m ? r.d : m, ''), d = last ? new Date(last + 'T00:00:00') : null; if (d) d.setDate(d.getDate() - 1);
    setSettings({ opening: parsed.opening, ...(d ? { lockDate: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') } : {}) });
  }
  return { added, skipped: parsed.rows.length - added };
}
