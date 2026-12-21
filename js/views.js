// All screens. Pure functions returning HTML strings from the store's derived view + UI state S.
import { DB, view, aggregate, reviewCount, catName, sync, isRemote, isEmpty, pool, revision, invPool } from './store.js?v=1221c';
import { invoiceCands } from './invoice.js?v=1221c';
import { match, level } from './match.js?v=1221c';
import { isClosed, beforeImport } from './slip.js?v=1221c';
import { voucherModel, buildPages, voucherNo } from './voucher.js?v=1221c';
import { BUILD, buildWhen, esc, fmt, f2, MS, MF, dS, dDM, dL, dFull, today, be, nz, ym } from './util.js?v=1221c';

const now = today();
export const S = {
  page: 'home', period: 'month', year: +now.slice(0, 4), month: +now.slice(5, 7) - 1,
  f: { cat: '', q: '', type: '', review: false, src: '', recent: false }, cyc: null, cycMore: false, vGroup: null, vpop: false, from: '', to: '',
  sel: new Set(), slips: [], busy: null, memo: '', amt: '', session: null, authCfg: null, authNote: '',
};

const I = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>', list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  slip: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>', cycle: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5"/>',
  doc: '<path d="M14 2H6a1 1 0 0 0-1 1v18a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V7z"/><path d="M14 2v5h5M9 13h6M9 17h6"/>', tag: '<path d="M3 3h8l10 10-8 8L3 11z"/><circle cx="7.5" cy="7.5" r="1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>', l: '<path d="M15 6l-6 6 6 6"/>', r: '<path d="M9 6l6 6-6 6"/>',
  print: '<path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2"/><path d="M6 14h12v7H6z"/>', up: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  dl: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>', check: '<path d="M5 12l5 5 9-10"/>', gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.3l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2.2-1.3L14 3h-4l-.4 2.500a7 7 0 0 0-2.200 1.300l-2.300-1-2 3.400 2 1.500A7 7 0 0 0 5 12c0 .400 0 .900.100 1.300l-2 1.500 2 3.400 2.300-1a7 7 0 0 0 2.200 1.300L10 21h4l.400-2.500a7 7 0 0 0 2.200-1.300l2.300 1 2-3.400-2-1.500c.100-.400.100-.900.100-1.300z"/>',
  out: '<path d="M9 21H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h4M16 17l5-5-5-5M21 12H9"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.500h.01"/>',
};
export const ic = n => '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + I[n] + '</svg>';
export const PAGES = [['home', 'ภาพรวม', 'home'], ['tx', 'รายการรับ-จ่าย', 'list'], ['slip', 'อัปโหลดสลิป/ใบกำกับภาษี', 'slip'], ['cyc', 'รอบเบิกและใบเบิก', 'cycle'], ['cat', 'หมวดหมู่และคำจับคู่', 'tag'], ['set', 'ตั้งค่า', 'gear']];

const inMonth = t => t.d.startsWith(S.year + '-' + String(S.month + 1).padStart(2, '0'));
const inYear = t => t.d.startsWith(S.year + '-');
const inRange = t => t.d >= S.from && t.d <= S.to;
const label = () => S.period === 'range' ? (S.from === S.to ? dL(S.from) : dDM(S.from) + (S.from.slice(0, 4) !== S.to.slice(0, 4) ? ' ' + be(+S.from.slice(0, 4)) : '') + ' ถึง ' + dL(S.to)) : S.period === 'year' ? 'ปี ' + be(S.year) : MF[S.month] + ' ' + be(S.year);
// One period control shared by every page that filters by time: month, year, or a custom date range.
const initRange = () => { if (!S.from) { S.from = S.year + '-' + String(S.month + 1).padStart(2, '0') + '-01'; const l = view().last; S.to = l && l.d >= S.from ? l.d : today(); if (S.to < S.from) S.to = S.from; } };
const periodPred = () => S.period === 'range' ? (initRange(), inRange) : S.period === 'year' ? inYear : inMonth;
const periodBar = () => {
  const rg = S.period === 'range', yr = S.period === 'year'; if (rg) initRange();
  return `<div class="row pbar"><div class="pills"><button data-act="period" data-v="month" aria-pressed="${!yr && !rg}">รายเดือน</button><button data-act="period" data-v="year" aria-pressed="${yr}">รายปี</button><button data-act="period" data-v="range" aria-pressed="${rg}">กำหนดเอง</button></div>
    ${rg ? `<div class="row range" style="gap:6px;flex-wrap:nowrap"><input class="field auto" type="date" id="r-from" value="${S.from}" aria-label="ตั้งแต่วันที่"><span class="sub">ถึง</span><input class="field auto" type="date" id="r-to" value="${S.to}" min="${S.from}" aria-label="ถึงวันที่"></div>` : stepper()}</div>`;
};
const stepper = () => `<div class="stepper"><button data-act="prev" aria-label="ก่อนหน้า">${ic('l')}</button><b>${label()}</b><button data-act="next" aria-label="ถัดไป">${ic('r')}</button></div>`;
export const catOptions = (sel, type) => view().cats.filter(c => !type || (type === 'o' ? c.type === 'out' : c.type !== 'out')).map(c => `<option value="${c.id}"${sel === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
export const confCell = r => {
  if (!r) return '<span class="chip bad">ไม่พบหมวด เลือกเอง</span>';
  const p = Math.round(r.s * 100), lv = level(r.s);
  return `<span class="conf"><span class="m"><i style="width:${p}%;background:var(--${lv})"></i></span><span class="num">${p}%</span><span class="chip ${lv}">${lv === 'ok' ? 'มั่นใจ' : lv === 'warn' ? 'ควรตรวจ' : 'ไม่แน่ใจ'}</span></span>`;
};

// ---------- home ----------
function onboarding() {
  return `<div class="card"><h2>เริ่มต้นใช้งาน</h2><p class="sub">ยังไม่มีข้อมูลในระบบ เลือกวิธีเริ่มต้นได้ 2 แบบ</p>
  <div class="row"><button class="btn pri" data-act="import-xlsx" data-w>${ic('up')}นำเข้าไฟล์ Excel ย้อนหลัง</button><button class="btn" data-go="set" data-w>เริ่มใหม่ ตั้งยอดยกมาเอง</button></div>
  <p class="sub">ไฟล์ Excel ต้องมีแท็บชื่อแบบ “Nov_26(เงินออฟฟิส)” ระบบจะอ่านเฉพาะแท็บเหล่านี้ และใช้แท็บ List เป็นรายชื่อหมวด</p></div>`;
}
function vHome() {
  const v = view(), rg = S.period === 'range', yr = S.period === 'year', pred = periodPred();
  const chartYear = rg ? +S.to.slice(0, 4) : S.year, days = rg ? Math.round((new Date(S.to) - new Date(S.from)) / 864e5) + 1 : 0;
  const A = aggregate(pred);
  const prevKey = S.month === 0 ? (S.year - 1) + '-12' : S.year + '-' + String(S.month).padStart(2, '0');
  const P = yr || rg ? null : aggregate(t => t.d.startsWith(prevKey));
  const within = v.list.filter(pred), last = within[within.length - 1];
  const cyN = v.cycles.filter(c => !c.pre && pred({ d: c.start })).length;
  const real = v.cycles.filter(c => !c.pre), cur = real[real.length - 1], prev = real[real.length - 2];
  const head = `<div class="head"><div><h1>ภาพรวม</h1><div class="sub">สวัสดี คุณ${esc(S.session?.name || '')} · ${dFull(today())}</div></div>
   ${periodBar()}</div>`;
  if (isEmpty()) return head + onboarding();
  const nRev = reviewCount();
  // Entries added (not imported) inside the period the Excel books already cover almost always double an existing amount.
  const dupes = v.list.filter(t => t.src !== 'excel' && t.t === 'o' && beforeImport(t.d)), dupSum = dupes.reduce((s, t) => s + t.a, 0);
  const dupAlert = dupes.length || v.balance < -0.005 ? `<div class="alert">${ic('warn')}<div><b>${dupes.length ? `มี ${dupes.length} รายการที่ถูกเพิ่มในช่วงที่นำเข้าจาก Excel แล้ว รวม ${fmt(dupSum, 2)}` : 'ยอดคงเหลือติดลบ'}</b><span class="sub">${dupes.length ? 'รายจ่ายช่วงนั้นอยู่ใน Excel ครบแล้ว รายการเหล่านี้จึงน่าจะซ้ำและทำให้ยอดคงเหลือต่ำกว่าจริง' : 'น่าจะมีรายการซ้ำหรือยอดเบิกที่ยังไม่ได้ลง'} เปิดดูแล้วลบรายการที่ซ้ำ</span></div><button class="btn bad sm" data-act="frecent-go">ดูรายการ</button></div>` : '';
  const nPool = pool().length;
  const full = S.session?.role === 'viewer' ? [] : usage().filter(x => x.lv);
  const alert = full.map(x => `<div class="alert${x.lv === 1 ? ' warn' : ''}">${ic('warn')}<div><b>พื้นที่${x.k === 'gh' ? ' GitHub' : ' Google Drive'} ${x.lv === 2 ? 'เต็มแล้ว' : 'ใกล้เต็ม'} · ${x.line}</b><span class="sub">${x.fix}</span></div><button class="btn sm" data-go="set">ดูพื้นที่</button></div>`).join('') + (S.driveNote ? `<div class="alert">${ic('cycle')}<div><b>${esc(S.driveNote)}</b><span class="sub">อ่านเสร็จแล้วบันทึกให้เอง ไม่ต้องรอที่หน้านี้${(() => { const b = bgState(); return b?.stale && Date.now() - b.t < 7 * 864e5 ? ' · คอมเบื้องหลังไม่ได้ทำงานตั้งแต่ ' + when(b.t) : ''; })()}</span></div><button class="btn sm" data-go="slip">ดูความคืบหน้า</button></div>` : '') + (dupAlert) + (nPool ? `<div class="alert warn">${ic('slip')}<div><b>มีสลิป ${nPool} ใบรอตรวจสอบ</b><span class="sub">ระบบไม่แน่ใจยอด วันที่ บัญชี หรือรายการที่ต้องแนบ จึงยังไม่ลงให้ ไม่มีผลต่อยอดคงเหลือ</span></div><button class="btn sm" data-go="slip">ตรวจสอบ</button></div>` : '') + (nRev ? `<div class="alert">${ic('warn')}<div><b>มี ${nRev} รายการที่ต้องตรวจสอบ</b><span class="sub">ระบบติดป้ายไว้ เช่น หมวดที่ไม่แน่ใจ วันที่ผิดปกติ หรือยอดไม่ตรงกับหมายเหตุ</span></div><button class="btn bad sm" data-act="review">ตรวจสอบเลย</button></div>` : '');
  let hero = '';
  if (cur) {
    const avail = cur.open + cur.wd + cur.inc, pct = avail > 0 ? Math.min(100, cur.out / avail * 100) : 0;
    const closed = real.filter(c => !c.live), avg = closed.length ? closed.reduce((s, c) => s + c.out, 0) / closed.length : 0;
    hero = `<div class="card hero"><div><div class="eyebrow">รอบเบิกปัจจุบัน · รอบที่ ${cur.no} <span class="chip ok">กำลังใช้</span></div><div class="big num">${fmt(v.balance, 2)}</div>
      <div class="sub">เงินสดย่อยคงเหลือ · เบิกล่าสุด ${fmt(cur.wd)} เมื่อ ${dL(cur.start)}</div>
      <div style="margin:14px 0 6px" class="meter" role="img" aria-label="ใช้ไป ${pct.toFixed(0)}%"><i style="width:${pct}%"></i></div><div class="sub num">ใช้ไป ${fmt(cur.out)} จาก ${fmt(avail, 2)} (${pct.toFixed(0)}%) · ${cur.items.length} รายการ</div></div>
     <div><div class="kv num"><span>ยอดยกมาจากรอบก่อน</span><b>${fmt(cur.open, 2)}</b><span>ยอดเบิกรอบนี้</span><b>${fmt(cur.wd, 2)}</b>${prev ? `<span>รอบก่อนหน้า (รอบที่ ${prev.no}) ใช้ไป</span><b>${fmt(prev.out, 2)}</b>` : ''}<span>เฉลี่ยใช้ต่อรอบ</span><b>${fmt(avg, 2)}</b></div>
      <div class="row" style="margin-top:14px"><button class="btn pri sm" data-go="slip" data-w>${ic('up')}อัปโหลดสลิป</button><button class="btn sm" data-go="cyc">ดูรอบเบิก</button>${prev ? `<button class="btn sm" data-act="vopen" data-v="${prev.no}">ใบเบิกรอบที่ ${prev.no}</button>` : ''}</div></div></div>`;
  } else hero = `<div class="card hero"><div><div class="eyebrow">เงินสดย่อยคงเหลือ</div><div class="big num">${fmt(v.balance, 2)}</div><div class="sub">ยังไม่มีรอบเบิก กด “เบิกรอบใหม่” เพื่อเริ่มรอบแรก</div></div><div><button class="btn pri" data-act="newcyc" data-w>${ic('plus')}เบิกรอบใหม่</button></div></div>`;
  const dd = (c, p) => { if (rg) return `ช่วง ${days} วัน · เฉลี่ยวันละ ${fmt(c / Math.max(1, days))}`; if (yr) return 'ทั้งปี ' + be(S.year); if (!p) return 'ไม่มีข้อมูลเดือนก่อน'; const d = (c - p) / p * 100; return `<span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(1)}%</span> จากเดือนก่อน`; };
  const months = MS.map((_, i) => aggregate(t => t.d.startsWith(chartYear + '-' + String(i + 1).padStart(2, '0'))));
  const mx = Math.max(1, ...months.map(x => Math.max(x.wd + x.oi, x.out)));
  const raw = mx / 4, pw = Math.pow(10, Math.floor(Math.log10(raw))), top = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 10].find(k => k * pw >= raw) * pw * 4;
  const tick = f => { const n = top * f; return n >= 1000 ? (n / 1000) + 'k' : n; };
  const cats = Object.keys(A.by).map(c => [c, A.by[c]]).sort((a, b) => b[1] - a[1]), show = cats.slice(0, 8), rest = cats.slice(8);
  return head + alert + hero +
    `<div class="grid g4">
    <div class="card kpi"><div class="l"><i class="dot" style="background:var(--c-in)"></i>เงินรับเข้า · ${label()}</div><div class="v num">${fmt(A.wd + A.oi)}</div><div class="d">เบิก ${fmt(A.wd)} · อื่นๆ ${fmt(A.oi)}</div></div>
    <div class="card kpi"><div class="l"><i class="dot" style="background:var(--c-out)"></i>จ่ายออก</div><div class="v num">${fmt(A.out)}</div><div class="d">${dd(A.out, P && P.out)}</div></div>
    <div class="card kpi"><div class="l">คงเหลือสิ้นงวด</div><div class="v num">${last ? fmt(last._b) : '-'}</div><div class="d">รับ ลบ จ่าย ${fmt(A.wd + A.oi - A.out)}</div></div>
    <div class="card kpi"><div class="l">จำนวนรอบเบิก</div><div class="v num">${cyN} รอบ</div><div class="d">${A.n.toLocaleString()} รายการ</div></div></div>
   <div class="grid g21"><div class="card"><div class="head"><div><h2>รับเข้าและจ่ายออก รายเดือน ปี ${be(chartYear)}</h2><div class="sub">แตะแท่งเพื่อดูเดือนนั้น</div></div><div class="legend"><span><i class="sq" style="background:var(--c-in)"></i>รับเข้า</span><span><i class="sq" style="background:var(--c-out)"></i>จ่ายออก</span></div></div>
     <div class="bars"><div class="y">${[0, .25, .5, .75, 1].map(f => `<span style="bottom:${f * 100}%">${tick(f)}</span>`).join('')}</div>${[.25, .5, .75, 1].map(f => `<div class="gridl" style="bottom:${f * 100}%"></div>`).join('')}
      ${months.map((x, i) => `<button class="col" data-act="msel" data-v="${i}" aria-pressed="${!yr && !rg && i === S.month}" aria-label="${MF[i]}" data-tip="${MF[i]} ${be(chartYear)}\nรับเข้า ${fmt(x.wd + x.oi)}\nจ่ายออก ${fmt(x.out)}"><i style="height:${(x.wd + x.oi) / top * 100}%;background:var(--c-in)"></i><i style="height:${x.out / top * 100}%;background:var(--c-out)"></i></button>`).join('')}</div>
     <div class="xl"><span></span>${MS.map((s, i) => `<span class="${!yr && !rg && i === S.month ? 'on' : ''}">${s}</span>`).join('')}</div></div>
    <div class="card"><h2>ค่าใช้จ่ายตามหมวด</h2><div class="sub">${label()} · รวม ${fmt(A.out)}</div><div class="hb">
     ${show.length ? show.map(x => `<div data-tip="${esc(catName(x[0]))}\n${fmt(x[1], 2)} (${(x[1] / A.out * 100).toFixed(1)}%)"><div class="t"><span>${esc(catName(x[0]))}</span><span class="num"><b>${fmt(x[1])}</b><em>${(x[1] / A.out * 100).toFixed(0)}%</em></span></div><div class="b"><i style="width:${x[1] / show[0][1] * 100}%"></i></div></div>`).join('') : '<div class="sub">ยังไม่มีรายจ่ายในช่วงนี้</div>'}
     ${rest.length ? `<div class="sub">และอีก ${rest.length} หมวด รวม ${fmt(rest.reduce((s, x) => s + x[1], 0))}</div>` : ''}</div></div></div>
   <div class="card"><div class="head"><h2>รายการล่าสุด</h2><button class="btn sm" data-go="tx">ดูทั้งหมด</button></div>${txTable(v.list.slice(-8).reverse())}</div>`;
}

// ---------- transactions ----------
// The slip buttons of every row take the same room: an invisible copy of the widest case ("ดูสลิป 88" and the + button)
// sets the two column widths, so "ดูสลิป", "ดูสลิป 4" and "แนบสลิป" all line up.
const slipSizer = () => `<span class="btn sm sz" aria-hidden="true">${ic('slip')}ดูสลิป 88</span><span class="btn sm ghost sz add" aria-hidden="true">${ic('plus')}</span>`;
// The table's slip cell: [blank | button | +] with equal side columns, so "ดูสลิป" and "แนบสลิป" sit exactly under the centred header.
const slipCell = t => `<span class="sbx t"><i></i>${(t.s || []).length
  ? `<button class="btn sm" data-act="slipview" data-v="${t.id}">${ic('slip')}ดูสลิป${t.s.length > 1 ? ' ' + t.s.length : ''}</button><button class="btn sm ghost add" data-act="slipadd" data-v="${t.id}" data-w aria-label="แนบสลิปเพิ่ม" data-tip="แนบสลิปเพิ่ม (เลือกได้หลายใบ)">${ic('plus')}</button>`
  : `<button class="btn sm ghost" data-act="slipadd" data-v="${t.id}" data-w>${ic('plus')}แนบสลิป</button><i></i>`}<i></i><span class="btn sm sz" aria-hidden="true">${ic('slip')}ดูสลิป 88</span><i></i></span>`;
// Tax invoices sit in a third column, right of the slip buttons: "ดูใบกำกับ", or for an expense a button to attach one.
const slipBtn = (t, inv = true) => { const any = inv, nv = (t.v || []).filter(x => !x.g).length; return `<span class="sbx${any ? ' w3' : ''}">${(t.s || []).length
  ? `<button class="btn sm" data-act="slipview" data-v="${t.id}">${ic('slip')}ดูสลิป${t.s.length > 1 ? ' ' + t.s.length : ''}</button><button class="btn sm ghost add" data-act="slipadd" data-v="${t.id}" data-w aria-label="แนบสลิปเพิ่ม" data-tip="แนบสลิปเพิ่ม (เลือกได้หลายใบ)">${ic('plus')}</button>`
  : `<button class="btn sm ghost one" data-act="slipadd" data-v="${t.id}" data-w>แนบสลิป</button>`}${inv && nv ? `<button class="btn sm inv" data-act="invview" data-v="${t.id}" aria-label="ดูใบกำกับภาษี">${ic('doc')}ดูใบกำกับ${nv > 1 ? ' ' + nv : ''}</button>` : inv && t.t === 'o' ? `<button class="btn sm ghost" data-act="pick-inv" data-v="${t.id}" data-w aria-label="แนบใบกำกับภาษี">${ic('plus')}ใบกำกับ</button>` : any ? '<i></i>' : ''}${slipSizer()}${any ? `<span class="btn sm sz" aria-hidden="true">${ic('doc')}ดูใบกำกับ 8</span>` : ''}</span>`; };
// The table has its own "ใบกำกับภาษี" column: the invoice button, or a quiet + to attach one to an expense.
const invBtn = t => { const nv = (t.v || []).filter(x => !x.g).length; return nv ? `<button class="btn sm inv" data-act="invview" data-v="${t.id}">${ic('doc')}ดูใบกำกับ${nv > 1 ? ' ' + nv : ''}</button>`
  : t.t === 'o' ? `<button class="btn sm ghost add" data-act="pick-inv" data-v="${t.id}" data-w aria-label="แนบใบกำกับภาษี" data-tip="แนบใบกำกับภาษี (รูปหรือ PDF)">${ic('plus')}</button>` : ''; };
// The background computer's last report (data/bg.json). null = none has ever reported.
const hm = t => new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.';
const when = t => (new Date(t).toDateString() === new Date().toDateString() ? '' : new Date(t).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) + ' ') + hm(t);
export const bgState = () => { const b = sync.bg; if (!b?.t) return null; return { ...b, stale: Date.now() - b.t > 45 * 60_000 }; };
const bgLine = () => { const b = bgState(); if (!b) return '<div class="note">ยังไม่มีคอมเครื่องไหนรายงานว่าทำงานเบื้องหลัง</div>';
  if (b.stale) return `<div class="note" style="color:var(--warn)">คอมเบื้องหลังไม่ได้รายงานตัวตั้งแต่ ${when(b.t)} (เครื่องปิด เข้าโหมดพัก หรือตัวเบื้องหลังไม่ได้เปิด)</div>`;
  return b.err ? `<div class="note" style="color:var(--bad)">คอมเบื้องหลังทำงานอยู่ แต่ดึงสลิปไม่สำเร็จ: ${esc(b.err)} · ${hm(b.t)}</div>` : `<div class="note" style="color:var(--ok)">คอมเบื้องหลังทำงานอยู่ · รายงานล่าสุด ${hm(b.t)}</div>`; };
const bgOn = () => { try { return localStorage.getItem('pc.bg') === 'true'; } catch { return false; } };
const SRC = { slip: 'เพิ่มจากสลิป', manual: 'กรอกเอง', excel: 'นำเข้าจาก Excel' };
const addedAt = t => { const ms = t.cr || (t.src !== 'excel' ? t.u : 0); if (!ms) return ''; const d = new Date(ms); return ' · บันทึกเมื่อ ' + d.getDate() + ' ' + MS[d.getMonth()] + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const ck = (t, lbl) => `<input type="checkbox" class="ck" data-act="sel" data-v="${t.id}" aria-label="${lbl}"${S.sel.has(t.id) ? ' checked' : ''}>`;
function txTable(rows, showSrc, all = rows) {
  let last = ''; const nOn = all.reduce((n, t) => n + (S.sel.has(t.id) ? 1 : 0), 0); const tag = t => showSrc ? `<div class="note"><span class="chip ${t.src === 'excel' ? 'mute' : ''}">${SRC[t.src] || t.src}</span>${addedAt(t)}</div>` : '';
  return `<div class="scroll"><table class="tbl resp"><thead><tr><th class="ckc c"><input type="checkbox" class="ck" data-act="sel-all" aria-label="เลือกทุกรายการในตัวกรองนี้"${nOn && nOn === all.length ? ' checked' : ''}${nOn && nOn < all.length ? ' data-mixed' : ''}></th><th>วันที่</th><th>รายการ</th><th>หมายเหตุ</th><th class="r">รับเข้า</th><th class="r">จ่ายออก</th><th class="r">คงเหลือ</th><th>สลิป</th><th>ใบกำกับภาษี</th></tr></thead><tbody>
  ${rows.map(t => `<tr class="click${S.sel.has(t.id) ? ' on' : ''}" data-act="edit" data-v="${t.id}"><td class="ckc c">${ck(t, 'เลือกรายการนี้')}</td><td class="num c" style="white-space:nowrap">${dS(t.d)}${t._tm ? `<div class="note">${t._tm} น.</div>` : ''}</td><td class="c"><span class="chip ${t.t === 'i' ? '' : 'mute'}">${esc(catName(t.c))}</span>${t.r ? ' <span class="chip bad">ต้องตรวจสอบ</span>' : ''}</td>
    <td class="note c">${esc(t.n)}${t.r ? `<div style="color:var(--bad)">${esc(t.r)}</div>` : ''}${tag(t)}</td><td class="r num in">${t.t === 'i' ? f2(t.a) : ''}</td><td class="r num out">${t.t === 'o' ? f2(t.a) : ''}</td><td class="r num note">${f2(t._b)}</td><td class="c">${slipCell(t)}</td><td class="c" style="white-space:nowrap">${invBtn(t)}</td></tr>`).join('')}</tbody></table></div>
  <div class="list"><label class="li-all"><input type="checkbox" class="ck" data-act="sel-all"${nOn && nOn === all.length ? ' checked' : ''}${nOn && nOn < all.length ? ' data-mixed' : ''}>เลือกทั้งหมด ${all.length.toLocaleString()} รายการ</label>${rows.map(t => { const h = t.d !== last ? `<div class="day">${dL(last = t.d)}</div>` : ''; return h + `<div class="li${S.sel.has(t.id) ? ' on' : ''}" data-act="edit" data-v="${t.id}">${ck(t, 'เลือกรายการนี้')}<div style="flex:1;min-width:0"><b>${esc(catName(t.c))}</b>${t.r ? ' <span class="chip bad">ต้องตรวจสอบ</span>' : ''}${t.n ? `<div class="note">${esc(t.n)}</div>` : ''}${t.r ? `<div class="note" style="color:var(--bad)">${esc(t.r)}</div>` : ''}${tag(t)}<div style="margin-top:5px">${slipBtn(t)}</div></div><div class="num ${t.t === 'i' ? 'in' : 'out'}" style="text-align:right">${t.t === 'i' ? '+' : '-'}${f2(t.a)}<div class="note" style="font-weight:400">${t._tm ? t._tm + ' น. · ' : ''}เหลือ ${f2(t._b)}</div></div></div>`; }).join('')}</div>`;
}
// Filter by the documents an entry carries: its slips, its tax invoices, or the lack of them.
const DOCS = [['', 'ทุกเอกสาร'], ['s', 'มีสลิป'], ['v', 'มีใบกำกับภาษี'], ['-s', 'ยังไม่มีสลิป'], ['-v', 'จ่ายที่ยังไม่มีใบกำกับ']];
const docOk = (t, d) => !d || (d === 's' ? (t.s || []).length > 0 : d === 'v' ? (t.v || []).length > 0 : d === '-s' ? !(t.s || []).length : t.t === 'o' && !(t.v || []).length);
// The entries the list shows under the current filters, in the list's order (newest first), with what the filters mean in words.
export function txRows() {
  const f = S.f, q = nz(f.q), v = view(), pred = periodPred();
  let rows = v.list.filter(t => (f.review ? t.r : f.recent ? t.src !== 'excel' : pred(t)) && (!f.src || t.src === f.src) && docOk(t, f.doc) && (!f.cat || t.c === f.cat) && (!f.type || t.t === f.type) && (!q || nz(catName(t.c) + t.n + t.a).includes(q)));
  rows = f.recent ? rows.slice().sort((a, b) => (b.cr || b.u || 0) - (a.cr || a.u || 0)) : rows.slice().reverse();
  const what = [f.recent ? 'เพิ่มหลังนำเข้า Excel' : f.review ? 'ต้องตรวจสอบ' : label(), f.cat ? catName(f.cat) : '', f.type ? { i: 'รับ', o: 'จ่าย' }[f.type] : '', f.src ? SRC[f.src] : '', f.doc ? DOCS.find(d => d[0] === f.doc)[1] : '', f.q ? '“' + f.q + '”' : ''].filter(Boolean).join(' · ');
  return { rows, what };
}
function vTx() {
  const f = S.f, v = view(), lim = S.txShow || 300;
  const all = f.review || f.recent; // these two views look across every period
  const { rows } = txRows();
  const tin = rows.reduce((s, t) => s + (t.t === 'i' ? t.a : 0), 0), tout = rows.reduce((s, t) => s + (t.t === 'o' ? t.a : 0), 0);
  const nSel = S.sel.size;
  const nNew = v.list.reduce((n, t) => n + (t.src !== 'excel' ? 1 : 0), 0);
  return `<div class="head"><div><h1>รายการรับ-จ่าย</h1><div class="sub">ทั้งหมด ${v.list.length.toLocaleString()} รายการ · แตะรายการเพื่อแก้ไข</div></div>
   <div class="row"><button class="btn pri" data-act="manual" data-w>${ic('plus')}บันทึกรายการ</button>${all ? '' : periodBar()}</div></div>
  <div class="card"><div class="row" style="margin-bottom:12px"><input class="field" id="q" placeholder="ค้นหา หมวด โน้ต ยอด" value="${esc(f.q)}" style="flex:1 1 140px">
   <select class="field catsel" id="fcat" style="flex:0 1 150px"><option value="">ทุกหมวด</option>${catOptions(f.cat)}</select>
   <select class="field" id="fsrc" style="flex:0 1 140px" aria-label="ที่มาของรายการ">${[['', 'ทุกที่มา'], ['slip', 'เพิ่มจากสลิป'], ['manual', 'กรอกเอง'], ['excel', 'นำเข้าจาก Excel']].map(o => `<option value="${o[0]}"${f.src === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
   <select class="field" id="fdoc" style="flex:0 1 175px" aria-label="เอกสารที่แนบ">${DOCS.map(o => `<option value="${o[0]}"${(f.doc || '') === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
   <div class="pills">${[['', 'ทั้งหมด'], ['i', 'รับ'], ['o', 'จ่าย']].map(o => `<button data-act="ftype" data-v="${o[0]}" aria-pressed="${f.type === o[0]}">${o[1]}</button>`).join('')}</div>
   <button class="btn sm" data-act="freview" aria-pressed="${f.review}" style="${f.review ? 'background:var(--bad-soft);border-color:var(--bad);color:var(--bad)' : ''}">${ic('warn')}ต้องตรวจสอบ ${reviewCount()}</button>
   <button class="btn sm" data-act="frecent" aria-pressed="${f.recent}" style="${f.recent ? 'background:var(--pri-soft);border-color:var(--pri);color:var(--pri-text)' : ''}" data-tip="รายการที่เพิ่มหลังนำเข้า Excel ทุกช่วงเวลา เรียงจากที่เพิ่มล่าสุด">${ic('plus')}เพิ่มล่าสุด ${nNew}</button></div>
   <div class="row sub num" style="margin-bottom:6px"><span>${f.recent ? 'เพิ่มหลังนำเข้า Excel ทุกช่วงเวลา เรียงจากล่าสุด · ' : f.review ? 'ทุกช่วงเวลา · ' : label() + ' · '}${rows.length.toLocaleString()} รายการ</span><span>รับเข้า <b class="in">${fmt(tin, 2)}</b></span><span>จ่ายออก <b style="color:var(--text)">${fmt(tout, 2)}</b></span><span style="flex:1"></span>
    ${nSel ? `<span class="chip ok">เลือกแล้ว ${nSel.toLocaleString()} รายการ</span><button class="btn sm ghost" data-act="sel-clear">ล้างที่เลือก</button>` : '<span class="note">ติ๊กเลือกรายการเพื่อพิมพ์หรือโหลดเฉพาะที่เลือก</span>'}
    <button class="btn sm" data-act="tx-out" data-v="print">${ic('print')}พิมพ์</button><button class="btn sm" data-act="tx-out" data-v="xlsx">${ic('dl')}Excel</button></div>
   ${rows.length ? txTable(rows.slice(0, lim), f.recent || !!f.src, rows) + (rows.length > lim ? `<div style="text-align:center;padding-top:12px"><button class="btn sm" data-act="tx-more">แสดงเพิ่ม (เหลืออีก ${(rows.length - lim).toLocaleString()})</button></div>` : '') : '<div class="empty">ไม่พบรายการตามเงื่อนไขนี้</div>'}</div>`;
}

// ---------- slip upload ----------
const txLine = t => `${dS(t.d)} · ${esc(catName(t.c))} · ${f2(t.a)}${t.n ? ' · ' + esc(t.n) : ''}`;
// ready = can be saved now · hold = needs a person first · off = duplicate/skipped, nothing to save
export function slipState(s) {
  const k = s.choice?.kind || s.dec?.kind;
  if (k === 'dup' || k === 'skip') return 'off';
  if (s.acctAsk || s.dateGuess || (!s.choice && k === 'ask')) return 'hold';
  if (k === 'new' && (!s.catOk || !(s.amount > 0) || !s.cat || !s.date)) return 'hold';
  if (k === 'new' && s.type === 'o' && isClosed(s.date)) return 'hold'; // reconciled period: never a new expense
  return 'ready';
}
export function slipStatus(s) {
  const k = s.choice?.kind || s.dec?.kind;
  if (s.acctAsk && k !== 'skip' && k !== 'dup') return `<span class="chip warn">${ic('warn')}ไม่แน่ใจบัญชีผู้โอน</span><span class="note">${s.acct ? 'อ่านได้ ' + esc(s.acct) : 'อ่านเลขบัญชีไม่ได้'}</span><button class="btn sm" data-act="slip-acct" data-v="${s.id}">ตรวจสอบ</button>`;
  if (k === 'skip') return `<span class="chip mute">ข้ามใบนี้</span>`;
  if (s.dateGuess && k !== 'dup') return `<span class="chip warn">${ic('warn')}อ่านวันที่ไม่ได้</span><span class="note">ระบบใส่วันนี้ให้ก่อน แก้วันที่ในช่องด้านบน หรือยืนยันว่าเป็นวันนี้</span><button class="btn sm" data-act="slip-dateok" data-v="${s.id}">ยืนยันวันที่นี้</button>`;
  if (k === 'dup') return `<span class="chip bad">สลิปซ้ำ ไม่บันทึก</span><span class="note">${esc(s.dec.why)}${s.dec.target ? ' (' + txLine(s.dec.target) + ')' : ''}</span>`;
  if (k === 'attach') { const t = view().byId.get(s.choice?.id || s.dec.target.id); return `<span class="chip ok">${ic('check')}แนบกับรายการเดิม${!s.choice && s.dec.part ? ' (ยอดย่อย)' : ''}</span><span class="note">${t ? txLine(t) : ''}</span><button class="btn link sm" data-act="slip-ask" data-v="${s.id}">เปลี่ยน</button>`; }
  if (k === 'ask') return `<span class="chip warn">${ic('warn')}ต้องตรวจสอบ</span><span class="note">${esc(s.dec.why)}</span><button class="btn sm" data-act="slip-ask" data-v="${s.id}">ตรวจสอบ</button>`;
  if (s.acctAsk) return `<span class="chip warn">${ic('warn')}ไม่แน่ใจบัญชีผู้โอน</span><span class="note">${s.acct ? 'อ่านได้ ' + esc(s.acct) : 'อ่านเลขบัญชีไม่ได้'}</span><button class="btn sm" data-act="slip-acct" data-v="${s.id}">ตรวจสอบ</button>`;
  if (k === 'new' && s.type === 'o' && isClosed(s.date)) return `<span class="chip warn">${ic('warn')}ช่วงที่ยอดปิดแล้ว</span><span class="note">ลงเป็นรายการใหม่ไม่ได้ เลือกรายการที่สลิปนี้รวมอยู่</span><button class="btn sm" data-act="slip-ask" data-v="${s.id}">ตรวจสอบ</button>`;
  if (!s.catOk) return `<span class="chip warn">${ic('warn')}ไม่แน่ใจโน้ต</span><span class="note">${esc(s.res?.why || (s.memo ? 'ไม่มีคำที่ตรงกับหมวดใด' : 'อ่านโน้ตไม่ได้'))}</span><button class="btn sm" data-act="slip-memo" data-v="${s.id}">ตรวจสอบ</button>`;
  return `<span class="chip">รายการใหม่</span>${confCell(s.res)}<span class="note">${esc(s.res?.why || 'ไม่มีคำหรือยอดที่ตรงกับประวัติ')}</span>${s.choice ? `<button class="btn link sm" data-act="slip-ask" data-v="${s.id}">เปลี่ยน</button>` : ''}`;
}
function slipRow(s) {
  const k = s.choice?.kind || s.dec?.kind, off = k === 'dup' || k === 'skip', att = k === 'attach';
  return `<div class="sr ${off ? 'dup' : ''}" data-slip="${s.id}"><img src="${s.url}" alt="สลิป" data-act="zoom" data-v="${s.url}">
   <div><div class="f"><label>วันที่<input class="field" type="date" data-sf="date" value="${s.date}"></label><label>ยอดเงิน<input class="field num" inputmode="decimal" data-sf="amount" value="${s.amount > 0 ? s.amount : ''}" placeholder="0.00"></label>
    <label>บันทึกช่วยจำ<input class="field" data-sf="memo" value="${esc(s.memo)}" placeholder="โน้ตในสลิป"></label>
    <label>หมวด${att ? ' (ใช้ของรายการเดิม)' : ''}<select class="field catsel" data-sf="cat" ${att || off ? 'disabled' : ''}><option value="">เลือกหมวด</option>${catOptions(s.cat, s.type)}</select></label></div>
    ${s.split || s.bulk ? `<div class="note" style="margin-top:6px">${s.split ? `<span class="chip mute">แบ่งจากสลิป ${f2(s.split.total)} (${s.split.i}/${s.split.n})</span> ` : ''}${s.bulk ? `<span class="chip mute">โอนกลุ่ม ${s.bulk.n} รายการ${s.bulk.name ? ' · ' + esc(s.bulk.name) : ''}</span>` : ''}</div>` : ''}
    ${s.problems.length ? `<div class="note" style="color:var(--warn);margin-top:6px">${esc(s.problems.join(' · '))}</div>` : ''}
    <div class="act">${slipStatus(s)}<button class="btn link sm" style="margin-left:auto;color:var(--muted)" data-act="slip-del" data-v="${s.id}">${ic('x')}เอาออก</button></div></div></div>`;
}
export function tryRes() {
  const res = S.memo || S.amt ? match(S.memo, S.amt) : [];
  if (!S.memo && !S.amt) return '<div class="sub">พิมพ์โน้ตเพื่อดูว่าระบบจะจัดเข้าหมวดไหน</div>';
  if (!res.length) return '<div class="sub">ยังไม่พบหมวดที่ใกล้เคียง รายการแบบนี้ระบบจะให้คุณเลือกหมวดเอง แล้วจำไว้ใช้ครั้งหน้า</div>';
  return '<table class="tbl"><tbody>' + res.map((r, i) => `<tr><td>${i === 0 ? '<b>' + esc(catName(r.c)) + '</b>' : esc(catName(r.c))}<div class="note">${esc(r.why)}</div></td><td style="width:1%">${confCell(r)}</td></tr>`).join('') + '</tbody></table>';
}
// Stored slips that are attached to no entry yet (synced, so every device sees the same list).
function poolCard() {
  const wait = pool(), lim = S.poolShow || 20; if (!wait.length) return '';
  return `<div class="card" style="border-color:var(--warn)"><div class="head"><div><h2>${ic('slip')} สลิปรอตรวจสอบ ${wait.length} ใบ</h2><div class="sub">เก็บรูปไว้ในระบบแล้ว แต่ระบบไม่แน่ใจจึงยังไม่ลงรายการให้ (เหตุผลอยู่ใต้แต่ละใบ) · ไม่มีผลต่อยอดคงเหลือ · เห็นเหมือนกันทุกเครื่อง · แตะ “ตรวจสอบ” เพื่อแนบกับรายการเดิม ลงเป็นรายการใหม่ หรือลบทิ้ง</div></div></div>
   ${wait.slice(0, lim).map(p => `<div class="row" style="justify-content:space-between;flex-wrap:nowrap;gap:10px;padding:9px 0;border-top:1px solid var(--line)"><div style="min-width:0"><b>${dS(p.d)}${p.s[0].at && p.s[0].at.length > 10 ? ' ' + p.s[0].at.slice(11) + ' น.' : ''} · <span class="num">${f2(p.a)}</span></b>${p.n ? ' · ' + esc(p.n) : ''}${p.r ? `<div class="note">${esc(p.r)}</div>` : ''}</div><button class="btn sm" data-act="pool-pick" data-v="${p.id}" data-w style="flex:none">ตรวจสอบ</button></div>`).join('')}
   ${wait.length > lim ? `<div style="text-align:center;padding-top:12px"><button class="btn sm" data-act="pool-more">แสดงเพิ่ม (เหลืออีก ${wait.length - lim})</button></div>` : ''}</div>`;
}
// Tax invoices with no entry yet. An entry with the same amount added later shows up as "มีรายการยอดตรงแล้ว".
function invPoolCard() {
  const wait = invPool(); if (!wait.length) return '';
  return `<div class="card" style="border-color:var(--warn)"><div class="head"><div><h2>${ic('doc')} ใบกำกับภาษีรอตรวจสอบ ${wait.length} ใบ</h2><div class="sub">เป็นใบกำกับภาษี แต่ยังไม่พบรายการจ่ายที่ยอดตรงกัน หรืออ่านยอดไม่ได้ เก็บรูปไว้ในระบบแล้ว ไม่มีผลต่อยอดคงเหลือ</div></div></div>
   ${wait.slice(0, 60).map(p => { const hit = p.a > 0 && invoiceCands(p.a, (p.v.find(r => !r.g) || {}).dt || '').length; return `<div class="row" style="justify-content:space-between;flex-wrap:nowrap;gap:10px;padding:9px 0;border-top:1px solid var(--line)"><div style="min-width:0"><b>${dS(p.d)} · <span class="num">${p.a > 0 ? f2(p.a) : 'อ่านยอดไม่ได้'}</span></b>${p.n ? ' · ' + esc(p.n) : ''}${hit ? ' <span class="chip ok">มีรายการยอดตรงแล้ว</span>' : ''}${p.r ? `<div class="note">${esc(p.r)}</div>` : ''}</div>
     <div class="row" style="flex-wrap:nowrap;flex:none"><button class="btn sm" data-act="invq-view" data-v="${p.id}">ดู</button><button class="btn sm" style="color:var(--bad)" data-act="invq-del" data-v="${p.id}" data-w aria-label="ลบใบกำกับใบนี้">${ic('x')}ลบ</button><button class="btn sm ${hit ? 'pri' : ''}" data-act="invq-pick" data-v="${p.id}" data-w>จับคู่</button></div></div>`; }).join('')}</div>`;
}
// What the last batch did on its own: every entry it saved, so a wrong one is one tap away.
function autoCard() {
  const a = S.auto; if (!a) return '';
  const byId = view().byId, rows = [...a.saved.map(id => [id, false]), ...a.flag.map(id => [id, true])].map(([id, f]) => [byId.get(id), f]).filter(x => x[0]);
  return `<div class="card"><div class="head"><div><h2>${ic('check')} บันทึกให้อัตโนมัติแล้ว</h2><div class="sub">รายการใหม่ ${a.saved.length} · แนบกับรายการเดิม ${a.att}${a.flag.length ? ' · บันทึกแต่ไม่แน่ใจหมวด ' + a.flag.length : ''}${a.pool ? ' · รอตรวจสอบ ' + a.pool + ' ใบ' : ''}${a.skip ? ' · ข้ามสลิปที่เคยบันทึก ' + a.skip : ''} · แตะรายการเพื่อแก้ไข</div></div><button class="btn sm" data-act="auto-ok">รับทราบ</button></div>
   ${rows.slice(0, 40).map(([t, f]) => `<div class="row" data-act="edit" data-v="${t.id}" style="justify-content:space-between;flex-wrap:nowrap;gap:10px;padding:9px 0;border-top:1px solid var(--line);cursor:pointer"><div style="min-width:0"><b>${txLine(t)}</b>${f ? `<div class="note" style="color:var(--bad)">${esc(t.r || 'ต้องตรวจสอบ')}</div>` : ''}</div>${f ? '<span class="chip bad" style="flex:none">ต้องตรวจสอบ</span>' : '<span class="chip ok" style="flex:none">บันทึกแล้ว</span>'}</div>`).join('')}</div>`;
}
// ---------- storage ----------
// level: 0 fine · 1 getting full (warn) · 2 full (act now)
const MB = 1e6, GB = 1e9, sz = b => b >= GB ? (b / GB).toFixed(2) + ' GB' : Math.round(b / MB) + ' MB';
export function usage() {
  const u = S.usage || {}, out = [];
  if (u.gh != null) { const lv = u.gh >= GB ? 2 : u.gh >= 0.8 * GB ? 1 : 0;
    out.push({ k: 'gh', lv, pct: Math.min(100, u.gh / GB * 100), name: 'GitHub (ข้อมูลและรูปสลิป)', line: `${sz(u.gh)} จากที่แนะนำ 1 GB`,
      fix: lv === 2 ? 'เกินขนาดที่ GitHub แนะนำแล้ว ระบบยังใช้ได้ (ไม่ควรเกิน 5 GB) ควรย้ายสลิปปีเก่าไปเก็บที่อื่น แจ้งผู้ดูแลระบบ' : 'ใกล้ 1 GB ที่ GitHub แนะนำ เริ่มวางแผนย้ายสลิปปีเก่าไปเก็บที่อื่น' }); }
  if (u.drive && u.drive.limit > 0) { const r = u.drive.used / u.drive.limit, lv = r >= 0.95 ? 2 : r >= 0.85 ? 1 : 0;
    out.push({ k: 'drive', lv, pct: Math.min(100, r * 100), name: 'Google Drive (บัญชีที่รับสลิป)', line: `${sz(u.drive.used)} จาก ${sz(u.drive.limit)} (${Math.round(r * 100)}%)`,
      fix: lv === 2 ? 'เกือบเต็มแล้ว มือถือจะส่งสลิปขึ้นไม่ได้ ลบโฟลเดอร์ “สลิป 2NK/อ่านแล้ว” หรือไฟล์อื่นใน Drive/Gmail' : 'ใกล้เต็ม ลบรูปในโฟลเดอร์ “สลิป 2NK/อ่านแล้ว” ได้เลย (เป็นสำเนา สลิปตัวจริงเก็บใน GitHub แล้ว)' }); }
  return out;
}
const usageRows = () => usage().map(x => `<div style="margin-top:8px"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span>${x.name}</span><b class="num" style="${x.lv ? 'color:var(--' + (x.lv === 2 ? 'bad' : 'warn') + ')' : ''}">${x.line}</b></div><div class="prog" style="margin-top:6px"><i style="width:${x.pct.toFixed(1)}%;${x.lv ? 'background:var(--' + (x.lv === 2 ? 'bad' : 'warn') + ')' : ''}"></i></div>${x.lv ? `<div class="note" style="margin-top:4px">${x.fix}</div>` : ''}</div>`).join('');
function vSlip() {
  const n = S.slips.length, acc = DB.settings.accounts[0];
  const ready = S.slips.filter(s => slipState(s) === 'ready'), hold = S.slips.filter(s => slipState(s) === 'hold'), off = S.slips.filter(s => slipState(s) === 'off');
  const nAtt = ready.filter(s => (s.choice?.kind || s.dec?.kind) === 'attach').length, lim = S.slipShow || 30;
  const dr = S.dropped?.items || [], byWhy = {}; dr.forEach(d => { const k = d.dropWhy === 'notslip' ? 'ไม่ใช่สลิป' : d.dropWhy === 'in' ? 'โอนเข้าบัญชีบริษัท' : d.acct ? 'บัญชีลงท้าย ' + d.acct : 'อ่านบัญชีไม่ได้'; byWhy[k] = (byWhy[k] || 0) + 1; });
  const dropped = dr.length ? `<div class="card" style="border-color:color-mix(in srgb,var(--pri) 40%,var(--line))"><div class="head"><div><h2>คัดออก ${dr.length} รูป</h2><div class="sub">${Object.entries(byWhy).map(([k, c]) => esc(k) + ' ' + c + ' รูป').join(' · ')} · รูปเหล่านี้จะไม่ถูกบันทึก ถ้าคัดผิดกด “นำกลับ”</div></div>
    <div class="row"><button class="btn sm" data-act="drop-show">${S.dropShow ? 'ซ่อนรูป' : 'ดูรูปที่คัดออก'}</button><button class="btn sm" data-act="drop-ok">ทิ้งทั้งหมด</button></div></div>
    ${S.dropShow ? `<div class="dropgrid">${dr.slice(0, 120).map(d => `<figure><img src="${d.url}" alt="รูปที่คัดออก" data-act="zoom" data-v="${d.url}"><figcaption>${d.dropWhy === 'notslip' ? 'ไม่ใช่สลิป' : d.dropWhy === 'in' ? 'โอนเข้าบัญชีบริษัท' : d.acct ? 'บัญชี ' + esc(d.acct) : 'อ่านบัญชีไม่ได้'}${d.amount > 0 ? '<br>' + f2(d.amount) : ''}</figcaption><button class="btn sm" data-act="drop-restore" data-v="${d.id}">นำกลับ</button></figure>`).join('')}</div>${dr.length > 120 ? `<div class="sub">แสดง 120 รูปแรก จาก ${dr.length}</div>` : ''}` : ''}</div>` : '';
  // While the batch is being read only the progress is shown; the slips appear once every one of them is done.
  const pct = S.busy ? Math.floor(S.busy.done / S.busy.total * 100) : 0;
  const busy = S.busy ? `<div class="card" id="slip-busy"><div class="row" style="justify-content:space-between;align-items:baseline;flex-wrap:nowrap"><b>กำลังอ่านสลิป</b><b class="num" id="slip-pct" style="font-size:22px">${pct}%</b></div>
    <div class="prog" style="margin-top:10px"><i style="width:${pct}%"></i></div>
    <div class="sub" style="margin-top:10px"><span id="slip-count">อ่านแล้ว ${S.busy.done} จาก ${S.busy.total} ใบ</span> · อ่านพร้อมกัน ${S.busy.par} ใบ · สลิปที่เคยบันทึกแล้วจะถูกข้ามทันที · ครั้งแรกใช้เวลาโหลดตัวอ่านสักครู่</div>
    <div class="sub">อ่านครบทุกใบแล้วระบบจะแสดงผลให้เลือกจัดการ ระหว่างนี้เพิ่มรูปได้อีก</div></div>` : '';
  const more = (list, shown) => list.length > shown ? `<div style="text-align:center;padding-top:12px"><button class="btn sm" data-act="slip-more">แสดงเพิ่ม (เหลืออีก ${list.length - shown})</button></div>` : '';
  // After reading: one filter decides which group is on screen.
  const groups = { sure: ready, hold, off }, tab = groups[S.slipTab]?.length ? S.slipTab : ready.length ? 'sure' : hold.length ? 'hold' : 'off';
  const pills = [['sure', 'มั่นใจ', ready.length], ['hold', 'ต้องตรวจสอบ', hold.length], ['off', 'ซ้ำ / ข้าม', off.length]].filter(o => o[2] || o[0] !== 'off')
    .map(o => `<button data-act="slip-tab" data-v="${o[0]}" aria-pressed="${tab === o[0]}" ${o[2] ? '' : 'disabled'}>${o[1]} ${o[2]}</button>`).join('');
  const body = tab === 'sure' ? `<div class="row" style="justify-content:space-between;margin-top:12px"><div class="sub" style="flex:1;min-width:200px">ระบบมั่นใจว่าถูกต้อง · แนบกับรายการเดิม ${nAtt} · รายการใหม่ ${ready.length - nAtt} · แก้ยอด วันที่ โน้ต หรือหมวดได้ แตะรูปเพื่อขยาย</div><button class="btn pri" data-act="slip-save" ${!(ready.length + off.length) ? 'disabled' : ''}>${ic('check')}บันทึก ${ready.length} รายการ</button></div>
      ${ready.length ? ready.slice(0, lim).map(slipRow).join('') + more(ready, lim) : '<div class="empty" style="padding:14px 0">ยังไม่มีรายการที่พร้อมบันทึก</div>'}`
    : tab === 'hold' ? `<div class="row" style="justify-content:space-between;margin-top:12px"><div class="sub" style="flex:1;min-width:200px">ระบบไม่แน่ใจ จึงแยกไว้และยังไม่บันทึก บันทึกกลุ่ม “มั่นใจ” ไปก่อนได้ แล้วค่อยกลับมาตรวจกลุ่มนี้ทีหลัง (เก็บไว้ในเครื่องนี้จนกว่าจะตรวจหรือล้าง)</div><button class="btn pri" data-act="slip-review">${ic('warn')}ตรวจทีละใบ</button></div>
      ${hold.slice(0, lim).map(slipRow).join('')}${more(hold, lim)}`
      : `<div class="sub" style="margin-top:12px">สลิปที่เคยบันทึกแล้วหรือที่เลือกข้าม จะไม่ถูกบันทึกซ้ำ</div>${off.slice(0, lim).map(slipRow).join('')}${more(off, lim)}`;
  const out = n && !S.busy ? `<div class="card" style="${tab === 'hold' ? 'border-color:var(--warn)' : ''}"><div class="head"><div><h2>อ่านครบแล้ว ${n} รายการ</h2><div class="sub">เลือกกลุ่มที่จะจัดการ</div></div><button class="btn sm" data-act="slip-clear">ล้างทั้งหมด</button></div>
    <div class="pills" style="max-width:100%;flex-wrap:wrap;margin-top:10px">${pills}</div>${body}</div>` : '';
  return `<div class="head"><div><h1>อัปโหลดสลิป/ใบกำกับภาษี</h1><div class="sub">ส่งสลิปที่โอนแล้วและใบกำกับภาษีรวมกันได้เลย ระบบแยกให้เอง อ่านยอดเงิน วันที่ และโน้ต จัดหมวดให้ และตรวจว่าซ้ำกับรายการที่บันทึกไว้หรือไม่</div></div><div class="row"><button class="btn sm" data-act="manual" data-w>${ic('plus')}กรอกเอง</button></div></div>
   ${S.driveNote && !S.busy ? `<div class="alert">${ic('cycle')}<div><b>${esc(S.driveNote)}</b></div></div>` : ''}${busy}${S.busy ? '' : autoCard() + dropped + out + poolCard() + invPoolCard()}
   <div class="grid g2"><div class="card"><div class="drop" id="drop" data-act="pick-slips" role="button" tabindex="0">${ic('up')}<b>ลากสลิปหรือใบกำกับภาษีมาวาง หรือแตะเพื่อเลือกไฟล์</b><span style="font-size:12.5px">รูปหรือ PDF ส่งปนกันได้ ระบบแยกให้เองว่าใบไหนเป็นสลิป ใบไหนเป็นใบกำกับภาษี · เลือกกี่ไฟล์ก็ได้ บนมือถือเลือกจากคลังภาพหรือถ่ายใหม่ได้</span></div>
     <ul class="sub" style="margin:12px 0 0;padding-left:18px"><li>${acc ? 'เก็บเฉพาะสลิปที่โอนจากบัญชี 2NK ลงท้าย <b>' + esc(acc.d) + '</b> สลิปจากบัญชีอื่นจะถูกทิ้ง' : 'ครั้งแรกระบบจะให้เลือกว่าบัญชีไหนเป็นของ 2NK แล้วทิ้งสลิปจากบัญชีอื่น'}</li><li>รูปที่ไม่ใช่สลิปจะถูกคัดออกให้ รูปที่คัดออกดูและนำกลับได้</li>${acc ? '<li>อ่านเสร็จแล้ว<b>บันทึกให้เองทันที</b> ไม่ต้องกดบันทึก</li><li>ใบที่ไม่แน่ใจยอด วันที่ หรือบัญชี จะไม่ลงให้ แต่ไปอยู่ที่ “สลิปรอตรวจสอบ” · ใบที่ไม่แน่ใจแค่หมวด บันทึกไว้พร้อมป้าย “ต้องตรวจสอบ” · ทุกเครื่องเห็นที่หน้าภาพรวม</li>' : '<li>ถ้าไม่แน่ใจ ระบบจะขึ้นกล่องให้คุณเลือกก่อนบันทึก</li>'}<li>ถ้ายอดและวันที่ตรงกับรายการที่บันทึกไว้แล้ว ระบบจะแนบรูปสลิปเข้ารายการนั้น ไม่ลงรายการซ้ำ</li><li>สลิปใบเดิมที่อัปโหลดซ้ำจะถูกข้าม</li><li>ใบกำกับภาษี (รูปหรือ PDF) ส่งรวมกับสลิปที่นี่ได้เลย ระบบดูจากหัวเอกสาร “ใบกำกับภาษี” แล้วแนบกับรายการจ่ายที่ยอดตรงกัน ใบที่ไม่แน่ใจจะถามก่อน ใบที่ยังไม่มียอดตรงเก็บไว้ที่ “ใบกำกับภาษีรอตรวจสอบ” เอกสารที่ไม่ใช่ใบกำกับภาษีถูกคัดออก</li></ul></div>
    <div class="card"><h2>ลองพิมพ์โน้ต</h2><div class="sub">ดูว่าโน้ตแบบนี้ระบบจะจัดเข้าหมวดไหน ตัวจับคู่เรียนรู้จากรายการทั้งหมดของคุณ</div>
     <div class="row" style="margin:12px 0;flex-wrap:nowrap"><input class="field" id="memo" placeholder="เช่น bg ส่งของ" value="${esc(S.memo)}" style="flex:2"><input class="field num" id="amt" inputmode="decimal" placeholder="ยอดเงิน" value="${esc(S.amt)}" style="flex:1"></div><div id="tryres">${tryRes()}</div></div></div>`;
}

// ---------- cycles ----------
function vCyc() {
  const v = view(), all = v.cycles.slice().reverse(), list = all.slice(0, S.cycMore ? 9999 : 14), real = v.cycles.filter(c => !c.pre);
  const rowBtn = c => c.pre ? '' : `<button class="btn sm" data-act="vopen" data-v="${c.no}">${ic('doc')}${c.live ? 'ร่างใบเบิก' : 'ใบเบิก'}</button>`;
  const nm = c => c.pre ? 'ก่อนรอบแรก' : c.no;
  return `<div class="head"><div><h1>รอบเบิกเงินสดย่อย</h1><div class="sub">หนึ่งรอบเริ่มเมื่อเบิกเงิน และปิดเมื่อเบิกครั้งถัดไป · เบิกแล้ว ${real.length} รอบ รวม ${fmt(real.reduce((s, c) => s + c.wd, 0))}</div></div><button class="btn pri" data-act="newcyc" data-w>${ic('plus')}เบิกรอบใหม่</button></div>
  <div class="card"><div class="steps"><div class="step"><b>เบิกเงิน</b><span>เปิดรอบใหม่ ยกยอดเหลือมาให้</span></div><div class="step"><b>ใช้จ่าย</b><span>อัปโหลดสลิปหรือกรอกเอง</span></div><div class="step"><b>ตรวจรายการ</b><span>แก้หมวดที่ระบบไม่แน่ใจ</span></div><div class="step"><b>ปิดรอบ</b><span>เบิกครั้งถัดไป รอบเดิมปิดเอง</span></div><div class="step"><b>ออกใบเบิก</b><span>กดปุ่มใบเบิกของรอบนั้น</span></div></div></div>
  <div class="card"><h2>ทุกรอบ ล่าสุดอยู่บน</h2>${all.length ? `<div class="scroll" style="margin-top:8px"><table class="tbl resp"><thead><tr><th>รอบ</th><th>ช่วงวันที่</th><th class="r">ยกมา</th><th class="r">ยอดเบิก</th><th class="r">รับอื่นๆ</th><th class="r">ใช้ไป</th><th class="r">คงเหลือ</th><th>สถานะ</th><th></th></tr></thead><tbody>
   ${list.map(c => `<tr><td class="num"><b>${nm(c)}</b></td><td style="white-space:nowrap">${dS(c.start)} ถึง ${dS(c.end)}</td><td class="r num note">${f2(c.open)}</td><td class="r num in">${c.wd ? f2(c.wd) : ''}</td><td class="r num">${c.inc ? f2(c.inc) : ''}</td><td class="r num out">${f2(c.out)}</td><td class="r num">${f2(c.close)}</td><td>${c.live ? '<span class="chip ok">กำลังใช้</span>' : '<span class="chip mute">ปิดแล้ว</span>'}</td><td class="c">${rowBtn(c)}</td></tr>`).join('')}</tbody></table></div>
   <div class="list">${list.map(c => `<div class="li"><div><b>${c.pre ? nm(c) : 'รอบที่ ' + c.no}</b> ${c.live ? '<span class="chip ok">กำลังใช้</span>' : ''}<div class="note">${dS(c.start)} ถึง ${dS(c.end)} · เบิก ${fmt(c.wd)} · ${c.items.length} รายการ</div><div style="margin-top:6px">${rowBtn(c)}</div></div><div class="num" style="text-align:right"><b>-${f2(c.out)}</b><div class="note">เหลือ ${f2(c.close)}</div></div></div>`).join('')}</div>
   ${S.cycMore || all.length <= 14 ? '' : `<div style="text-align:center;margin-top:10px"><button class="btn sm" data-act="cycmore">แสดงทั้ง ${all.length} รอบ</button></div>`}` : '<div class="empty">ยังไม่มีรอบเบิก</div>'}</div>`;
}

// ---------- voucher ----------
export function currentVoucher() {
  const real = view().cycles.filter(c => !c.pre); if (!real.length) return null;
  const c = real.find(x => x.no === S.cyc) || real.filter(x => !x.live).pop() || real[real.length - 1];
  S.cyc = c.no; return voucherModel(c, S.vGroup ?? DB.settings.voucherGroup);
}
// The voucher opens as a full-window pop-up from the cycle list (no menu entry of its own).
export function voucherPop() {
  const real = view().cycles.filter(c => !c.pre), m = currentVoucher(), grp = S.vGroup ?? DB.settings.voucherGroup; if (!m) return '';
  const i = real.findIndex(c => c.no === S.cyc);
  return `<div class="vbar"><div style="min-width:0"><b>ใบเบิกเงินสดย่อย รอบที่ ${m.cycle.no}</b><div class="sub">${dDM(m.start)} ถึง ${dL(m.end)} · ${voucherNo(m.cycle)} · ${m.lines.length} บรรทัด${m.cycle.live ? ' · <span style="color:var(--warn)">รอบนี้ยังไม่ปิด เป็นฉบับร่าง</span>' : ''}</div></div>
    <div class="stepper"><button data-act="vnav" data-v="-1" ${i <= 0 ? 'disabled' : ''} aria-label="รอบก่อนหน้า">${ic('l')}</button><button data-act="vnav" data-v="1" ${i >= real.length - 1 ? 'disabled' : ''} aria-label="รอบถัดไป">${ic('r')}</button></div>
    <label class="row" style="gap:6px;cursor:pointer;font-size:13px"><input type="checkbox" id="vgroup" ${grp ? 'checked' : ''}>รวมหมวดเดียวกันในวันเดียวกัน</label>
    <span style="flex:1"></span><button class="btn" data-act="vprint">${ic('print')}พิมพ์</button><button class="btn" data-act="vpdf">${ic('dl')}PDF</button><button class="btn" data-act="vxlsx">${ic('dl')}Excel</button><button class="btn pri" data-act="vclose">${ic('x')}ปิด</button></div>
   <div class="vscroll"><div class="vwrap"><div class="vzoom" id="vzoom">${buildPages(m)}</div></div></div>`;
}

// ---------- categories ----------
function vCat() {
  const v = view(), cnt = {}, tot = {}, learned = {};
  for (const t of v.list) {
    cnt[t.c] = (cnt[t.c] || 0) + 1; tot[t.c] = (tot[t.c] || 0) + t.a;
    if (t.n) for (const p of t.n.split(/,\s*/)) { const l = (p.includes('=') ? p.split('=')[0] : p).trim(); if (l.length >= 2 && !/^[\d.,+\s]+$/.test(l)) { (learned[t.c] ||= {})[l] = (learned[t.c][l] || 0) + 1; } }
  }
  const groups = {}; v.cats.forEach(c => (groups[c.group || 'ทั่วไป'] ||= []).push(c));
  const typeName = { out: 'รายจ่าย', in: 'รายรับ', wd: 'เบิกเงินสดย่อย' };
  return `<div class="head"><div><h1>หมวดหมู่และคำจับคู่</h1><div class="sub">แตะหมวดเพื่อแก้ชื่อ กลุ่ม หรือคำจับคู่ คำจับคู่คือคำในโน้ตที่ทำให้ระบบจัดเข้าหมวดนั้น เช่น “bg” เข้าหมวด Blogger</div></div><button class="btn pri" data-act="cat-new" data-w>${ic('plus')}เพิ่มหมวด</button></div>
  ${Object.keys(groups).length ? Object.keys(groups).map(g => `<div class="card"><h2>${esc(g)}</h2><div class="scroll" style="margin-top:6px"><table class="tbl"><thead><tr><th>หมวด</th><th>ประเภท</th><th>รายการ</th><th class="r">ยอดรวม</th><th>คำจับคู่</th></tr></thead><tbody>
   ${groups[g].map(c => { const lr = Object.entries(learned[c.id] || {}).sort((a, b) => b[1] - a[1]); return `<tr class="click" data-act="cat-edit" data-v="${c.id}"><td style="white-space:nowrap"><b>${esc(c.name)}</b></td><td class="note" style="white-space:nowrap">${typeName[c.type]}</td><td class="num c">${cnt[c.id] || 0}</td><td class="r num">${f2(tot[c.id] || 0)}</td>
     <td><div class="kw">${(c.kw || []).map(k => `<span style="border-color:var(--pri);color:var(--pri-text)">${esc(k)}</span>`).join('')}${lr.slice(0, 7).map(k => `<span>${esc(k[0])}</span>`).join('')}${lr.length > 7 ? `<span>+${lr.length - 7} คำจากประวัติ</span>` : ''}${!(c.kw || []).length && !lr.length ? '<span style="opacity:.6">ใช้ชื่อหมวด</span>' : ''}</div></td></tr>`; }).join('')}</tbody></table></div></div>`).join('') : '<div class="card"><div class="empty">ยังไม่มีหมวด กด “เพิ่มหมวด” หรือนำเข้า Excel ในหน้าตั้งค่า</div></div>'}
  <div class="sub">คำกรอบสีเขียวคือคำที่คุณกำหนดเอง คำสีเทาระบบเรียนรู้จากหมายเหตุของรายการที่ผ่านมา</div>`;
}

// ---------- settings ----------
function vSet() {
  const s = DB.settings, sess = S.session || {}, admin = sess.role === 'admin';
  const syncTxt = { idle: 'ซิงก์แล้ว', saving: 'กำลังบันทึก…', offline: 'ออฟไลน์ จะส่งเมื่อกลับมาออนไลน์', error: 'ซิงก์ไม่สำเร็จ: ' + sync.msg, local: 'เก็บในเครื่องนี้เท่านั้น' }[sync.state];
  const mode = document.documentElement.dataset.mode || 'auto';
  return `<div class="head"><div><h1>ตั้งค่า</h1><div class="sub">ข้อมูลในใบเบิก ผู้ใช้ การนำเข้า และการสำรองข้อมูล</div></div></div>
  <div class="grid g2">
   <div class="card form"><h2>ข้อมูลในใบเบิก</h2>
    <div class="two"><label>ชื่อบริษัท<input class="field" id="s-company" value="${esc(s.company)}"></label><label>แผนก<input class="field" id="s-dept" value="${esc(s.dept)}"></label></div>
    <label>ชื่อผู้ขอเบิก<input class="field" id="s-requester" value="${esc(s.requester)}"></label>
    <label>เหตุผล<input class="field" id="s-reason" value="${esc(s.reason)}"></label>
    <label>ช่องลงนาม (สูงสุด 3 ช่อง เว้นว่างเพื่อไม่แสดง)<div class="row" style="flex-wrap:nowrap">${[0, 1, 2].map(i => `<input class="field" id="s-sign${i}" value="${esc(s.signers[i] || '')}">`).join('')}</div></label>
    <div class="two"><label>ปุ่มลัดยอดเบิก (คั่นด้วยจุลภาค)<input class="field" id="s-quick" value="${s.quick.join(', ')}"></label><label>ยอดยกมาเริ่มต้นของระบบ<input class="field num" id="s-opening" inputmode="decimal" value="${s.opening}"></label></div>
    <div class="two"><label>บัญชี 2NK สำหรับคัดสลิป (เลขที่มองเห็นในสลิป)<input class="field num" id="s-acct" inputmode="numeric" placeholder="เช่น 1234" value="${esc(s.accounts[0]?.d || '')}"></label><label>ชื่อผู้โอนของบัญชีนี้ (ไม่บังคับ)<input class="field" id="s-acctname" value="${esc(s.accounts[0]?.n || '')}"></label></div>
    <div class="sub">สลิปที่โอนจากบัญชีอื่นจะถูกทิ้งตอนอัปโหลด เว้นว่างไว้ถ้าต้องการเก็บทุกใบ</div>
    <label>ล็อกยอดถึงวันที่ (ช่วงที่ยอดตรงกับบัญชีจริงแล้ว สลิปในช่วงนี้แนบได้อย่างเดียว ลงเป็นรายการใหม่ไม่ได้)<input class="field" type="date" id="s-lock" value="${esc(s.lockDate || '')}"></label>
    <label>สลิปโอนกลุ่มที่ไม่มีโน้ต ให้จัดเข้าหมวด<select class="field catsel" id="s-bulk"><option value="">ไม่ตั้ง (ถามทุกครั้ง)</option>${catOptions(s.bulkCat, 'o')}</select></label>
    <div class="row" style="justify-content:flex-end"><button class="btn pri" data-act="set-save" data-w>บันทึก</button></div></div>
   <div style="display:flex;flex-direction:column;gap:16px">
    ${admin ? `<div class="card form"><h2>รับสลิปจาก Google Drive</h2><div class="sub">มือถือส่งรูปสลิปเข้าโฟลเดอร์ “สลิป 2NK” ใน Google Drive แล้วแอปดึงมาอ่านและบันทึกเองทุกครั้งที่เปิด (และทุก 5 นาทีระหว่างเปิดค้าง) · วิธีตั้งค่าอยู่ใน README หัวข้อ “รับสลิปจาก Google Drive”${DB.settings.accounts.length ? '' : ' · <b>ต้องตั้งบัญชี 2NK ก่อน</b> (อัปโหลดสลิปเองสักครั้ง ระบบจะให้เลือก)'}</div>
     <label>Web app URL ของ Apps Script<input class="field" id="d-url" autocapitalize="none" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(DB.settings.drive?.url || '')}"></label>
     <label>รหัสลับ (KEY ในสคริปต์)<input class="field" id="d-key" type="password" autocomplete="off" value="${esc(DB.settings.drive?.key || '')}"></label>
     ${DB.settings.drive ? `<div class="sub">${S.driveErr ? '<span style="color:var(--bad)">ครั้งล่าสุดไม่สำเร็จ: ' + esc(S.driveErr) + '</span>' : S.driveAt ? 'เครื่องนี้ดึงล่าสุด ' + new Date(S.driveAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.' : 'เชื่อมต่อแล้ว'}</div>` : ''}
     <div class="row" style="justify-content:flex-end">${DB.settings.drive ? `<button class="btn" data-act="drive-now">${ic('cycle')}ดึงสลิปตอนนี้</button>` : ''}<button class="btn pri" data-act="drive-save" data-w>บันทึกและทดสอบ</button></div>
     ${DB.settings.drive ? `<label class="row" style="flex-direction:row;flex-wrap:nowrap;gap:10px;align-items:center;cursor:pointer"><input type="checkbox" class="ck" id="s-bg"${bgOn() ? ' checked' : ''}><span><b>ให้เครื่องนี้ทำงานเบื้องหลัง</b><span class="note" style="display:block">ดึงและอ่านสลิปจาก Google Drive ทุก 5 นาที แม้ย่อหน้าต่างไว้ เหมาะกับคอมที่เปิดแอปค้างไว้ (ตั้งแยกแต่ละเครื่อง)</span></span></label>${bgLine()}` : ''}</div>` : ''}
    <div class="card form"><h2>นำเข้าและสำรองข้อมูล</h2><div class="sub">นำเข้า Excel ซ้ำได้ ระบบข้ามแถวที่เคยนำเข้าแล้ว</div>
     <div class="row"><button class="btn" data-act="import-xlsx" data-w>${ic('up')}นำเข้า Excel ย้อนหลัง</button><button class="btn" data-act="backup">${ic('dl')}ดาวน์โหลดไฟล์สำรอง</button><button class="btn" data-act="restore" data-w>${ic('up')}กู้จากไฟล์สำรอง</button></div></div>
    <div class="card form"><h2>ที่เก็บข้อมูล</h2>
     <div class="kv"><span>แหล่งข้อมูล</span><b>${isRemote() ? 'GitHub · ' + esc(sess.owner + '/' + sess.repo) : 'เครื่องนี้เท่านั้น'}</b><span>สถานะ</span><b>${esc(syncTxt)}</b></div>
     ${isRemote() ? `${usageRows() || '<div class="sub">ยังไม่ได้เช็กพื้นที่</div>'}${S.usage?.at ? `<div class="note">เช็กล่าสุด ${new Date(S.usage.at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น.${DB.settings.drive && S.usage.driveErr ? ' · Google Drive เช็กไม่ได้: ' + esc(S.usage.driveErr) : DB.settings.drive && !S.usage.drive ? ' · Google Drive: กด “เช็กพื้นที่” อีกครั้ง' : ''}</div>` : ''}<div class="row"><button class="btn sm" data-act="sync-now">${ic('cycle')}ซิงก์ตอนนี้</button><button class="btn sm" data-act="usage-now">เช็กพื้นที่</button></div>` : '<div class="sub">โหมดนี้ข้อมูลอยู่ในเบราว์เซอร์เครื่องนี้ เครื่องอื่นจะไม่เห็น ควรดาวน์โหลดไฟล์สำรองเป็นระยะ</div>'}</div>
    <div class="card form"><h2>การแสดงผล</h2><div class="pills" style="align-self:flex-start">${[['auto', 'มืด'], ['light', 'สว่าง']].map(o => `<button data-act="mode" data-v="${o[0]}" aria-pressed="${(mode === 'dark' ? 'auto' : mode) === o[0]}">${o[1]}</button>`).join('')}</div></div>
   </div></div>
  <div class="row" style="align-items:center"><span class="sub">เวอร์ชันโปรแกรม ${esc(BUILD)}${buildWhen() ? ' · อัปเดตล่าสุด ' + buildWhen() : ''}</span><button class="btn sm" data-act="upd-check">${ic('cycle')}อัปเดตตอนนี้</button></div>
  <div class="card form"><div class="head"><div><h2>ผู้ใช้</h2><div class="sub">เข้าสู่ระบบด้วยชื่อผู้ใช้และรหัสผ่าน${admin ? '' : ' · เฉพาะผู้ดูแลจัดการผู้ใช้ได้'}</div></div><div class="row"><button class="btn sm" data-act="pw-change">เปลี่ยนรหัสผ่านของฉัน</button>${admin ? `<button class="btn pri sm" data-act="user-new">${ic('plus')}เพิ่มผู้ใช้</button>` : ''}</div></div>
   ${S.authNote ? `<div class="alert warn">${ic('warn')}<div><b>รายชื่อผู้ใช้ยังไม่ถูกเผยแพร่</b><span class="sub">${esc(S.authNote)} เครื่องอื่นจะยังเข้าสู่ระบบไม่ได้จนกว่าจะแก้</span></div><button class="btn sm" data-act="auth-show">ดูไฟล์ auth.json</button></div>` : ''}
   <div class="scroll"><table class="tbl"><thead><tr><th>ชื่อผู้ใช้</th><th>ชื่อที่แสดง</th><th>สิทธิ์</th><th></th></tr></thead><tbody>
   ${(S.authCfg?.users || []).map(u => `<tr><td><b>${esc(u.u)}</b>${u.u === sess.u ? ' <span class="chip">คุณ</span>' : ''}</td><td>${esc(u.n)}</td><td>${{ admin: 'ผู้ดูแล', editor: 'บันทึกได้', viewer: 'ดูอย่างเดียว' }[u.role] || u.role}</td><td class="c">${admin && u.u !== sess.u ? `<button class="btn sm" data-act="user-del" data-v="${esc(u.u)}">ลบ</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
}

const VIEWS = { home: vHome, tx: vTx, slip: vSlip, cyc: vCyc, cat: vCat, set: vSet };

export function renderApp() {
  const sess = S.session || {}, nRev = reviewCount(), nPool = pool().length;
  const nav = PAGES.map(p => `<a data-go="${p[0]}" ${S.page === p[0] ? 'aria-current="page"' : ''}>${ic(p[2])}<span>${p[1]}</span>${p[0] === 'tx' && nRev ? `<span class="badge">${nRev}</span>` : ''}${p[0] === 'slip' && nPool ? `<span class="badge">${nPool}</span>` : ''}</a>`);
  const st = { idle: 'ซิงก์แล้ว', saving: 'กำลังบันทึก…', offline: 'ออฟไลน์', error: 'ซิงก์ไม่สำเร็จ', local: 'เก็บในเครื่องนี้' }[sync.state];
  const tabs = [['home', 'ภาพรวม', 'home'], ['tx', 'รายการ', 'list'], ['slip', 'สลิป/ใบกำกับ', 'up'], ['cyc', 'รอบเบิก', 'cycle'], ['cat', 'หมวดหมู่', 'tag']];
  return `<div class="app"><aside class="nav"><div class="brand"><div class="logo">${esc((DB.settings.company || '2NK').slice(0, 3))}</div><div class="brand-t"><b>${esc(DB.settings.company)} เงินสดย่อย</b><small>แผนก${esc(DB.settings.dept)}</small></div></div>
    <button class="btn pri" data-act="manual" data-w>${ic('plus')}บันทึกรายการ</button>${nav.slice(0, 4).join('')}<div class="nav-h">ระบบ</div>${nav.slice(4).join('')}
    <div class="syncbox" data-tip="${esc(sync.msg || st)}"><i class="syncdot ${sync.state}"></i><span id="sync-txt">${sync.state === 'saving' && sync.msg ? esc(sync.msg) : st}</span></div>
    <div class="who"><div class="ava">${esc((sess.name || '?').slice(0, 1))}</div><div><b>${esc(sess.name || '')}</b><br><small>${{ admin: 'ผู้ดูแล', editor: 'บันทึกได้', viewer: 'ดูอย่างเดียว' }[sess.role] || ''}</small></div><button data-act="logout" aria-label="ออกจากระบบ" data-tip="ออกจากระบบ">${ic('out')}</button></div></aside>
   <div class="mhead"><div class="logo" style="width:30px;height:30px;font-size:11px">${esc((DB.settings.company || '2NK').slice(0, 3))}</div><b>${PAGES.find(p => p[0] === S.page)[1]}</b><i class="syncdot ${sync.state}"></i><button data-go="set" aria-label="ตั้งค่า">${ic('gear')}</button><button data-act="logout" aria-label="ออกจากระบบ">${ic('out')}</button></div>
   <main class="main" id="main"><div class="page" data-page="${S.page}">${VIEWS[S.page]()}</div></main>
   <nav class="tabs">${tabs.map(p => `<a data-go="${p[0]}" class="${p[0] === 'slip' ? 'fab' : ''}" ${S.page === p[0] ? 'aria-current="page"' : ''}>${p[0] === 'slip' ? '<span>' + ic(p[2]) + '</span>' : ic(p[2])}${p[1]}</a>`).join('')}</nav></div>`;
}
