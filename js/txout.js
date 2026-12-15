// The entries list printed or saved as Excel: the chosen entries as a table, optionally followed by their documents
// (slips, tax invoices or both). doc: 'none' | 's' | 'v' | 'all'.
import { DB, slipUrl, catName } from './store.js?v=1215g';
import { esc, f2, dS, dL, loadScript, download, today, $ } from './util.js?v=1215g';

export const PAPERS = [['A4', 'A4'], ['A5', 'A5'], ['A3', 'A3'], ['letter', 'Letter'], ['legal', 'Legal']];
const wantS = doc => doc === 's' || doc === 'all', wantV = doc => doc === 'v' || doc === 'all';
const heads = t => (t.v || []).filter(x => !x.g);
const pagesOf = (t, h) => [h, ...(t.v || []).filter(x => x.g === h.id)];
const invLine = h => ['ใบกำกับภาษี' + (h.no ? ' เลขที่ ' + h.no : ''), h.dt ? dS(h.dt) : '', h.amt ? 'ยอด ' + f2(h.amt) : '', h.sel || ''].filter(Boolean).join(' · ');
const docCell = t => [(t.s || []).length ? 'สลิป ' + t.s.length : '', ...heads(t).map(h => 'ใบกำกับ' + (h.no ? ' ' + h.no : ''))].filter(Boolean).join(', ');
const sum = (rows, k) => Math.round(rows.reduce((s, t) => s + (t.t === k ? t.a : 0), 0) * 100) / 100;
// ASCII only, like the voucher files: some browsers drop non-Latin download names
const fileName = rows => { const ds = rows.map(t => t.d).sort(); return `PettyCash_Entries_${ds[0]}${ds.at(-1) !== ds[0] ? '_' + ds.at(-1) : ''}`; };

// Every picture to include, entry by entry: [{ t, n, items: [{ kind, cap, rec }] }]
function docsOf(rows, doc) {
  const out = [];
  rows.forEach((t, k) => {
    const items = [];
    if (wantS(doc)) (t.s || []).forEach((s, i) => items.push({ kind: 's', cap: 'สลิป' + (t.s.length > 1 ? ` ${i + 1}/${t.s.length}` : '') + (s.at ? ' · ' + dS(s.at.slice(0, 10)) + (s.at.length > 10 ? ' ' + s.at.slice(11, 16) + ' น.' : '') : ''), rec: s }));
    if (wantV(doc)) heads(t).forEach(h => { const ps = pagesOf(t, h); ps.forEach((r, i) => items.push({ kind: 'v', cap: invLine(h) + (ps.length > 1 ? ` · หน้า ${i + 1}/${ps.length}` : ''), rec: r })); });
    if (items.length) out.push({ t, n: k + 1, items });
  });
  return out;
}
const entryLine = (t, n) => `#${n} · ${dL(t.d)}${t._tm ? ' ' + t._tm + ' น.' : ''} · ${catName(t.c)} · ${t.t === 'i' ? 'รับเข้า' : 'จ่ายออก'} ${f2(t.a)}${t.n ? ' · ' + t.n : ''}`;

export async function printTx(rows, { what, doc, paper, land }) {
  const docs = docsOf(rows, doc);
  for (const d of docs) for (const it of d.items) it.url = await slipUrl(it.rec).catch(() => '');
  const s = DB.settings, tin = sum(rows, 'i'), tout = sum(rows, 'o');
  let host = $('#txprint'); if (!host) { host = document.createElement('div'); host.id = 'txprint'; document.body.appendChild(host); }
  host.innerHTML = `<h1>${esc(s.company || '')} · รายการรับ-จ่ายเงินสดย่อย${s.dept ? ' · แผนก' + esc(s.dept) : ''}</h1>
   <div class="m">${esc(what)} · ${rows.length.toLocaleString()} รายการ · รับเข้า ${f2(tin)} · จ่ายออก ${f2(tout)} · พิมพ์วันที่ ${dL(today())}</div>
   <table><thead><tr><th>#</th><th>วันที่</th><th>หมวด</th><th>หมายเหตุ</th><th class="r">รับเข้า</th><th class="r">จ่ายออก</th><th class="r">คงเหลือ</th><th>เอกสาร</th></tr></thead><tbody>
   ${rows.map((t, k) => `<tr><td class="c">${k + 1}</td><td class="nw c">${dS(t.d)}${t._tm ? '<br>' + t._tm + ' น.' : ''}</td><td class="c">${esc(catName(t.c))}</td><td class="c">${esc(t.n || '')}</td><td class="r">${t.t === 'i' ? f2(t.a) : ''}</td><td class="r">${t.t === 'o' ? f2(t.a) : ''}</td><td class="r">${f2(t._b)}</td><td class="c">${esc(docCell(t))}</td></tr>`).join('')}
   </tbody><tfoot><tr><td colspan="4">รวม</td><td class="r">${f2(tin)}</td><td class="r">${f2(tout)}</td><td></td><td></td></tr></tfoot></table>
   ${docs.length ? `<h2>เอกสารแนบ</h2>${docs.map(d => `<section><div class="cap">${esc(entryLine(d.t, d.n))}</div><div class="imgs">${d.items.map(it => `<figure class="${it.kind}">${it.url ? `<img src="${it.url}" alt="">` : '<div class="miss">ไม่พบรูปในเครื่องนี้</div>'}<figcaption>${esc(it.cap)}</figcaption></figure>`).join('')}</div></section>`).join('')}` : ''}`;
  await Promise.all([...host.querySelectorAll('img')].map(i => i.decode().catch(() => { })));
  let pg = $('#txpage'); if (!pg) { pg = document.createElement('style'); pg.id = 'txpage'; document.head.appendChild(pg); }
  pg.textContent = `@page{size:${paper} ${land ? 'landscape' : 'portrait'};margin:10mm}`;
  document.body.classList.add('ptx'); const title = document.title; document.title = fileName(rows);
  const done = () => { document.body.classList.remove('ptx'); pg.textContent = ''; host.innerHTML = ''; document.title = title; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done); window.print();
}

const dataUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
const sizeOf = url => new Promise(res => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.onerror = () => res([0, 0]); i.src = url; });

export async function xlsxTx(rows, { what, doc }) {
  await loadScript('vendor/exceljs.min.js');
  const s = DB.settings, wb = new window.ExcelJS.Workbook(), F = 'Tahoma', money = '#,##0.00', ACC = 'FF0F7A63';
  const ws = wb.addWorksheet('รายการ', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }, views: [{ state: 'frozen', ySplit: 4 }] });
  const invCols = wantV(doc), sCols = wantS(doc);
  const cols = [['#', 5], ['วันที่', 12], ['เวลา', 8], ['หมวด', 22], ['หมายเหตุ', 40], ['รับเข้า', 14], ['จ่ายออก', 14], ['คงเหลือ', 14],
    ...(sCols ? [['จำนวนสลิป', 11]] : []), ...(invCols ? [['เลขที่ใบกำกับ', 18], ['วันที่ใบกำกับ', 13], ['ผู้ขาย', 34], ['เลขผู้เสียภาษีผู้ขาย', 18], ['ยอดใบกำกับ', 14]] : [])];
  ws.columns = cols.map(c => ({ width: c[1] }));
  ws.getCell('A1').value = `${s.company || ''} · รายการรับ-จ่ายเงินสดย่อย${s.dept ? ' · แผนก' + s.dept : ''}`; ws.getCell('A1').font = { name: F, size: 14, bold: true, color: { argb: ACC } };
  ws.getCell('A2').value = `${what} · ${rows.length} รายการ · ดึงข้อมูลวันที่ ${dL(today())}`; ws.getCell('A2').font = { name: F, size: 10, color: { argb: 'FF5D6A78' } };
  const hd = ws.getRow(4); cols.forEach((c, i) => { const cell = hd.getCell(i + 1); cell.value = c[0]; cell.font = { name: F, bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ACC } }; cell.alignment = { vertical: 'middle', horizontal: 'center' }; });
  const at = d => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)); };
  let r = 5;
  rows.forEach((t, k) => {
    const hs = heads(t), lines = invCols ? Math.max(1, hs.length) : 1;
    for (let j = 0; j < lines; j++) {
      const h = hs[j], row = ws.getRow(r++);
      const base = j ? ['', '', '', '', '', null, null, null] : [k + 1, at(t.d), t._tm || '', catName(t.c), t.n || '', t.t === 'i' ? t.a : null, t.t === 'o' ? t.a : null, t._b];
      const v = [...base, ...(sCols ? [j ? '' : (t.s || []).length || ''] : []), ...(invCols ? [h?.no || '', h?.dt ? at(h.dt) : '', h?.sel || '', h?.tx || '', h?.amt || null] : [])];
      row.values = v; row.font = { name: F, size: 10 }; row.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      [2, ...(invCols ? [cols.length - 3] : [])].forEach(c => { row.getCell(c).numFmt = 'dd/mm/yyyy'; });
      [6, 7, 8, ...(invCols ? [cols.length] : [])].forEach(c => { row.getCell(c).numFmt = money; row.getCell(c).alignment = { horizontal: 'right', vertical: 'middle' }; });
    }
  });
  const tot = ws.getRow(r); tot.getCell(5).value = 'รวม'; tot.getCell(6).value = sum(rows, 'i'); tot.getCell(7).value = sum(rows, 'o');
  tot.font = { name: F, bold: true }; [6, 7].forEach(c => { tot.getCell(c).numFmt = money; tot.getCell(c).border = { top: { style: 'thin' }, bottom: { style: 'double' } }; });
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: r - 1, column: cols.length } };

  // the pictures, on their own sheet: a caption line per entry, then each picture below it
  const docs = docsOf(rows, doc);
  if (docs.length) {
    const wd = wb.addWorksheet('เอกสารแนบ'); wd.columns = [{ width: 3 }, { width: 120 }]; let y = 1;
    for (const d of docs) {
      const c = wd.getCell(y, 2); c.value = entryLine(d.t, d.n); c.font = { name: F, bold: true, size: 11, color: { argb: ACC } }; y++;
      for (const it of d.items) {
        wd.getCell(y, 2).value = it.cap; wd.getCell(y, 2).font = { name: F, size: 9, color: { argb: 'FF5D6A78' } }; y++;
        const url = await slipUrl(it.rec).catch(() => '');
        if (!url) { wd.getCell(y, 2).value = '(ไม่พบรูปในเครื่องนี้)'; y += 2; continue; }
        const [w0, h0] = await sizeOf(url), W = it.kind === 'v' ? 620 : 300, w = w0 ? Math.min(W, w0) : W, h = w0 ? Math.round(h0 * w / w0) : W;
        const id = wb.addImage({ base64: await dataUrl(await (await fetch(url)).blob()), extension: 'jpeg' });
        wd.addImage(id, { tl: { col: 1, row: y - 1 }, ext: { width: w, height: h } });
        y += Math.ceil(h / 20) + 1;
      }
      y++;
    }
  }
  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName(rows) + '.xlsx');
}
