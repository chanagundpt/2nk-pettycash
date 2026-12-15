// Petty cash voucher: one per cycle. Builds A4 pages for screen/print, and exports PDF + Excel.
import { DB, view, catName } from './store.js?v=1215f';
import { esc, f2, dN, be, bahtText, round2, loadScript, download, $ } from './util.js?v=1215f';

export const voucherNo = c => 'PC-' + be(+c.start.slice(0, 4)) + '-' + String(c.yno || c.no).padStart(3, '0');

export function voucherModel(c, group) {
  const lines = [];
  for (const t of c.items) {
    const name = catName(t.c);
    if (group) {
      const g = lines.find(l => l.d === t.d && l.name === name);
      const label = t.n ? (t.n.includes('=') ? t.n : t.n + '=' + (Number.isInteger(t.a) ? t.a : t.a.toFixed(2))) : '';
      if (g) { g.amt = round2(g.amt + t.a); if (label) g.note = g.note ? g.note + ', ' + label : label; g.n++; continue; }
      lines.push({ d: t.d, name, note: t.n, amt: t.a, n: 1, _first: label });
    } else lines.push({ d: t.d, name, note: t.n, amt: t.a, n: 1 });
  }
  if (group) lines.forEach(l => { if (l.n > 1 && l._first && !l.note.startsWith(l._first)) l.note = l.note.replace(/^[^,]*/, l._first); });
  return { no: voucherNo(c), cycle: c, start: c.start, end: c.end, open: c.open, wd: c.wd, inc: c.inc, out: c.out, close: c.close, lines, incs: c.incs.map(t => ({ d: t.d, name: catName(t.c), note: t.n, amt: t.a })) };
}

const head = (m, s) => `<div class="vh"><div><div class="vlogo">${esc(s.company)}</div><div class="vm">แผนก${esc(s.dept)}</div></div>
 <div class="vr"><h3>ใบขอเบิกเงินสดย่อย</h3><div class="vm">Petty Cash Requisition</div><div>เลขที่ <b>${m.no}</b></div></div></div>
 <div class="vmeta"><div><small>ชื่อผู้ขอเบิก</small><b>${esc(s.requester || '-')}</b></div><div><small>แผนก</small><b>${esc(s.dept)}</b></div><div><small>ช่วงวันที่ใช้จ่าย</small><b class="num">${dN(m.start)} ถึง ${dN(m.end)}</b></div>
 <div class="wide"><small>เหตุผล</small>${esc(s.reason)}</div></div>
 <div class="vsum num"><div><small>ยอดเงินตั้งต้น</small><b>${f2(m.open)}</b></div><div><small>ยอดเบิก</small><b>${f2(m.wd)}</b></div><div><small>รับเข้าอื่นๆ</small><b>${f2(m.inc)}</b></div><div><small>รวมจ่าย</small><b>${f2(m.out)}</b></div><div class="hl"><small>ยอดคงเหลือ</small><b>${f2(m.close)}</b></div></div>`;
const contHead = (m, s) => `<div class="vh cont"><div class="vlogo sm">${esc(s.company)}</div><div class="vr">ใบขอเบิกเงินสดย่อย <b>${m.no}</b> (ต่อ)</div></div>`;
const thead = '<thead><tr><th style="width:36px">#</th><th style="width:64px">วันที่</th><th style="width:150px">รายการ</th><th>หมายเหตุ</th><th class="r" style="width:96px">จำนวนเงิน</th></tr></thead>';
const row = (l, i) => `<tr><td class="vm num">${i + 1}</td><td class="num">${dN(l.d).slice(0, 5)}</td><td>${esc(l.name)}</td><td class="vm">${esc(l.note)}</td><td class="r num">${f2(l.amt)}</td></tr>`;
const foot = (m, s) => `<div class="vfoot"><div class="vtotal"><span class="vm">(${bahtText(m.out)})</span><span>รวมจำนวนเงิน</span><b class="num">${f2(m.out)}</b></div>
 ${m.incs.length ? '<div class="vinc"><b>รับเข้าอื่นๆ ในรอบนี้:</b> ' + m.incs.map(x => `${dN(x.d).slice(0, 5)} ${esc(x.note || x.name)} ${f2(x.amt)}`).join(' · ') + '</div>' : ''}
 <div class="vsig" style="grid-template-columns:repeat(${Math.max(1, s.signers.length)},1fr)">${s.signers.map(n => `<div>${esc(n)}<br><span class="vm">วันที่ ____/____/____</span></div>`).join('')}</div></div>`;

// Measure once in a hidden A4 page, then split rows across pages so nothing is cut.
export function buildPages(m) {
  const s = DB.settings; let host = $('#vmeasure');
  if (!host) { host = document.createElement('div'); host.id = 'vmeasure'; host.className = 'voffscreen'; document.body.appendChild(host); }
  host.innerHTML = `<div class="vpage"><div class="vbody">${head(m, s)}<div id="vm-ch">${contHead(m, s)}</div><table class="vtable">${thead}<tbody>${m.lines.map(row).join('')}</tbody></table><div id="vm-f">${foot(m, s)}</div></div></div>`;
  const body = $('.vbody', host), H = 1123 - 6 - 2 * 36 - 22; // page height minus padding and page-number line
  const hHead = $('.vsum', host).getBoundingClientRect().bottom - body.getBoundingClientRect().top + 14;
  const hCont = $('#vm-ch', host).offsetHeight + 8, hTh = $('thead', host).offsetHeight, hFoot = $('#vm-f', host).offsetHeight + 6;
  const rh = [...host.querySelectorAll('tbody tr')].map(tr => tr.getBoundingClientRect().height);
  host.innerHTML = '';
  const pages = []; let cur = [], used = hHead + hTh;
  rh.forEach((h, i) => { if (used + h > H && cur.length) { pages.push(cur); cur = []; used = hCont + hTh; } cur.push(i); used += h; });
  pages.push(cur);
  if (used + hFoot > H) pages.push([]); // footer needs its own page
  return pages.map((idx, p) => `<div class="vpage"><div class="vbody">${p === 0 ? head(m, s) : contHead(m, s)}
   ${idx.length ? `<table class="vtable">${thead}<tbody>${idx.map(i => row(m.lines[i], i)).join('')}</tbody></table>` : ''}${p === pages.length - 1 ? foot(m, s) : ''}</div>
   <div class="vpn">${esc(s.company)} · ${m.no} · หน้า ${p + 1}/${pages.length}</div></div>`).join('');
}

const fileBase = m => `PettyCash_${m.no}_${m.end}`; // ASCII only: some browsers drop non-Latin download names

export async function exportPdf(m) {
  await Promise.all([loadScript('vendor/html2canvas.min.js'), loadScript('vendor/jspdf.umd.min.js')]);
  const host = document.createElement('div'); host.className = 'voffscreen vprintable'; host.innerHTML = buildPages(m); document.body.appendChild(host);
  try {
    await document.fonts.ready;
    const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
    const pages = [...host.querySelectorAll('.vpage')];
    for (let i = 0; i < pages.length; i++) {
      const canvas = await window.html2canvas(pages[i], { scale: 2, backgroundColor: '#ffffff', logging: false });
      if (i) pdf.addPage();
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }
    download(pdf.output('blob'), fileBase(m) + '.pdf');
  } finally { host.remove(); }
}

export async function exportXlsx(m) {
  await loadScript('vendor/exceljs.min.js');
  const s = DB.settings, wb = new window.ExcelJS.Workbook(), ws = wb.addWorksheet('ใบขอเบิกเงินสดย่อย', { pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } }, views: [{ showGridLines: false }] });
  const F = 'Tahoma', ACC = 'FF0F7A63', SOFT = 'FFE7F5F0', LINE = 'FFD5DDDA', MUTE = 'FF5D6A78', money = '#,##0.00';
  ws.columns = [{ width: 5 }, { width: 11 }, { width: 24 }, { width: 40 }, { width: 20 }];
  const font = (o = {}) => ({ name: F, size: 10, ...o });
  const put = (addr, v, o = {}) => { const c = ws.getCell(addr); c.value = v; c.font = font(o.font); if (o.align) c.alignment = o.align; if (o.fmt) c.numFmt = o.fmt; if (o.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: o.fill } }; return c; };
  ws.mergeCells('A1:C1'); put('A1', s.company, { font: { size: 20, bold: true, color: { argb: ACC } } });
  ws.mergeCells('D1:E1'); put('D1', 'ใบขอเบิกเงินสดย่อย', { font: { size: 16, bold: true }, align: { horizontal: 'right' } });
  ws.mergeCells('A2:C2'); put('A2', 'แผนก' + s.dept, { font: { color: { argb: MUTE } } });
  ws.mergeCells('D2:E2'); put('D2', 'Petty Cash Requisition · เลขที่ ' + m.no, { font: { color: { argb: MUTE } }, align: { horizontal: 'right' } });
  ws.getRow(1).height = 30; ws.getRow(3).height = 6;
  for (const col of 'ABCDE') ws.getCell(col + '3').border = { bottom: { style: 'medium', color: { argb: ACC } } };
  ws.mergeCells('A5:B5'); put('A5', 'ชื่อผู้ขอเบิก', { font: { color: { argb: MUTE }, size: 9 } }); put('C5', s.requester || '-', { font: { bold: true } });
  put('D5', 'ช่วงวันที่ใช้จ่าย   ' + dN(m.start) + ' ถึง ' + dN(m.end), { align: { horizontal: 'right' } }); ws.mergeCells('D5:E5');
  ws.mergeCells('A6:B6'); put('A6', 'แผนก', { font: { color: { argb: MUTE }, size: 9 } }); put('C6', s.dept, { font: { bold: true } });
  ws.mergeCells('A7:B7'); put('A7', 'เหตุผล', { font: { color: { argb: MUTE }, size: 9 } }); ws.mergeCells('C7:E7'); put('C7', s.reason);
  // summary block
  const sum = [['ยอดเงินตั้งต้น', m.open], ['ยอดเบิก', m.wd], ['รับเข้าอื่นๆ', m.inc], ['ยอดคงเหลือ', null]];
  ws.mergeCells('A9:B9'); ws.mergeCells('A10:B10');
  const first = 13;
  const last = first + Math.max(m.lines.length, 1) - 1, totalRow = last + 1;
  const boxes = [['A', sum[0]], ['C', sum[1]], ['D', sum[2]], ['E', sum[3]]];
  boxes.forEach(([col, [label, v]], i) => {
    put(col + '9', label, { font: { size: 9, color: { argb: MUTE } }, fill: i === 3 ? SOFT : undefined, align: { horizontal: 'right' } });
    const c = put(col + '10', v, { font: { size: 12, bold: true }, fmt: money, fill: i === 3 ? SOFT : undefined, align: { horizontal: 'right' } });
    if (label === 'ยอดคงเหลือ') c.value = { formula: `A10+C10+D10-E${totalRow}`, result: m.close };
    for (const r of [9, 10]) ws.getCell(col + r).border = { top: r === 9 ? { style: 'thin', color: { argb: LINE } } : undefined, bottom: r === 10 ? { style: 'thin', color: { argb: LINE } } : undefined, left: { style: 'thin', color: { argb: LINE } }, right: { style: 'thin', color: { argb: LINE } } };
  });
  // table
  ['#', 'วันที่', 'รายการ', 'หมายเหตุ', 'จำนวนเงิน'].forEach((h, i) => { put('ABCDE'[i] + '12', h, { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: ACC, align: { horizontal: i === 4 ? 'right' : 'center', vertical: 'middle' } }); });
  ws.getRow(12).height = 20;
  m.lines.forEach((l, i) => {
    const r = first + i;
    put('A' + r, i + 1, { font: { color: { argb: MUTE } }, align: { horizontal: 'center', vertical: 'middle' } }); put('B' + r, dN(l.d).slice(0, 5), { align: { horizontal: 'center', vertical: 'middle' } }); put('C' + r, l.name, { align: { horizontal: 'center', vertical: 'middle', wrapText: true } });
    put('D' + r, l.note, { font: { color: { argb: MUTE } }, align: { horizontal: 'center', vertical: 'middle', wrapText: true } }); put('E' + r, l.amt, { fmt: money, align: { horizontal: 'right', vertical: 'middle' } });
    for (const col of 'ABCDE') ws.getCell(col + r).border = { bottom: { style: 'hair', color: { argb: LINE } } };
  });
  ws.mergeCells(`A${totalRow}:C${totalRow}`); put('A' + totalRow, '(' + bahtText(m.out) + ')', { font: { size: 9, color: { argb: MUTE } } });
  put('D' + totalRow, 'รวมจำนวนเงิน', { font: { bold: true }, align: { horizontal: 'right' } });
  const tc = put('E' + totalRow, null, { font: { bold: true, size: 11 }, fmt: money }); tc.value = { formula: `SUM(E${first}:E${last})`, result: m.out };
  for (const col of 'ABCDE') ws.getCell(col + totalRow).border = { top: { style: 'medium', color: { argb: 'FF16202B' } } };
  let r = totalRow + 1;
  if (m.incs.length) { ws.mergeCells(`A${r}:E${r}`); put('A' + r, 'รับเข้าอื่นๆ ในรอบนี้: ' + m.incs.map(x => `${dN(x.d).slice(0, 5)} ${x.note || x.name} ${f2(x.amt)}`).join(' · '), { font: { size: 9, color: { argb: MUTE } }, align: { wrapText: true } }); r++; }
  r += 3;
  const sigCols = [['A', 'C'], ['D', 'D'], ['E', 'E']];
  s.signers.slice(0, 3).forEach((n, i) => {
    const [a, b] = sigCols[i]; if (a !== b) ws.mergeCells(`${a}${r}:${b}${r}`), ws.mergeCells(`${a}${r + 1}:${b}${r + 1}`);
    put(a + r, n, { align: { horizontal: 'center' } }); put(a + (r + 1), 'วันที่ ____/____/____', { font: { size: 9, color: { argb: MUTE } }, align: { horizontal: 'center' } });
    for (let c = a.charCodeAt(0); c <= b.charCodeAt(0); c++) ws.getCell(String.fromCharCode(c) + r).border = { top: { style: 'dotted', color: { argb: 'FF7C8794' } } };
  });
  ws.pageSetup.printArea = `A1:E${r + 1}`;
  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileBase(m) + '.xlsx');
}

export function printVoucher(m) {
  let host = $('#vprint'); if (!host) { host = document.createElement('div'); host.id = 'vprint'; host.className = 'vprintable'; document.body.appendChild(host); }
  host.innerHTML = buildPages(m); document.title = fileBase(m);
  const done = () => { document.title = '2NK เงินสดย่อย'; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done); window.print();
}
