// Boot, login gate, event wiring, dialogs.
import { BUILD, $, $$, debounce, esc, fmt, f2, dS, dL, today, ym, parseAmount, ls, download, round2, dayDiff, MF, be } from './util.js?v=1224b';
import { loadAuth, getSession, keepSession, login, logout, makeUser, saveAuth, connOf, guessPages, passwordProblem, normUser } from './auth.js?v=1224b';
import { GH } from './github.js?v=1224b';
import { DB, view, initStore, onChange, perm, sync, putTx, delTx, putCat, setSettings, learn, addSlipBlob, slipUrl, pull, flush, exportBackup, importBackup, catName, isRemote, postBg, pool, addPool, setPool, invPool, addInvPool } from './store.js?v=1224b';
import { match } from './match.js?v=1224b';
import { processFile, quickSlip, findDuplicate, findSlip, decideAll, decideFor, relOf, categorize, accountStatus, splitSlip, readerCount, isClosed } from './slip.js?v=1224b';
import { parseWorkbook, applyImport } from './importer.js?v=1224b';
import { readInvoice, decideInvoice, invoiceCands, findInvoice, isPdf, looksInvoice, pdfSlip, pdfImage } from './invoice.js?v=1224b';
import { printTx, xlsxTx, PAPERS } from './txout.js?v=1224b';
import { exportPdf, exportXlsx, printVoucher } from './voucher.js?v=1224b';
import { S, ic, txRows, renderApp, catOptions, tryRes, currentVoucher, confCell, voucherPop, slipState, usage } from './views.js?v=1224b';

import * as storeMod from './store.js?v=1224b';
import * as viewsMod from './views.js?v=1224b';
import * as slipMod from './slip.js?v=1224b';

import { idbGet, idbSet } from './idb.js?v=1224b';
import { requestAnim, afterRender, animating, animEndsIn, easeTheme, watchPills } from './anim.js?v=1224b';
import * as animMod from './anim.js?v=1224b';
import {} from './picker.js?v=1224b'; // written with "from" so tools/stamp.py updates it
const root = $('#root'), layer = $('#layer');
// The startup shortcut opens the app with ?bg=1, and a window-less (headless) browser is always a background computer.
try { if (new URLSearchParams(location.search).get('bg') === '1') ls.set('pc.bg', true); } catch { }
const bgDevice = () => ls.get('pc.bg', false) || /Headless/i.test(navigator.userAgent || '');
watchPills(layer);

// ---------- small UI helpers ----------
let toastT;
function toast(msg, ms = 3200) {
  let el = $('#toast'); if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, ms);
}
const fail = e => { console.error(e); toast(e.message || String(e), 5000); };
let M = null; // current modal: {acts, onInput, onChange, onClose}
function openModal(html, handlers = {}, wide = false) {
  layer.innerHTML = `<div class="ov" data-ov><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
  M = handlers; const f = $('input:not([type=hidden]),select,textarea', layer); if (f && !handlers.noFocus) f.focus();
}
function closeModal() { const m = M; M = null; layer.innerHTML = ''; m?.onClose?.(); }
function applyMode(m) { if (m === undefined) m = ls.get('pc.mode', 'auto'); else ls.set('pc.mode', m); if (m === 'auto') delete document.documentElement.dataset.mode; else document.documentElement.dataset.mode = m; }
// Full-screen slip viewer. items: urls, or {url, cap} with a caption (which slip, its time, amount and memo).
// − / + zoom the picture; while zoomed in, hold and drag (mouse or finger) to move to the part to read.
const ZOOMS = [1, 1.5, 2, 3, 4, 6];
function viewer(items, i = 0, opts = {}) {
  items = items.map(x => typeof x === 'string' ? { url: x } : x);
  const el = document.createElement('div'); el.className = 'viewer';
  let z = 0, tx = 0, ty = 0, drag = null;
  const stage = () => $('.vstage', el), img = () => $('.vstage img', el);
  const place = (anim) => {
    const s = stage(), im = img(); if (!s || !im) return; const k = ZOOMS[z];
    const W = s.clientWidth, H = s.clientHeight, f = im.naturalWidth ? Math.min(W / im.naturalWidth, H / im.naturalHeight) : 1; // drawn size inside the stage
    const cw = im.naturalWidth ? im.naturalWidth * f : W, ch = im.naturalHeight ? im.naturalHeight * f : H;
    const mx = Math.max(0, cw * k - W) / 2, my = Math.max(0, ch * k - H) / 2; // the picture's edge never leaves the screen's edge
    tx = Math.max(-mx, Math.min(mx, tx)); ty = Math.max(-my, Math.min(my, ty));
    im.classList.toggle('anim', !!anim); im.style.transform = k > 1 ? `translate(${tx}px,${ty}px) scale(${k})` : '';
    s.classList.toggle('zoomed', k > 1);
    $('[data-zl]', el).textContent = Math.round(k * 100) + '%';
    $('[data-z="-1"]', el).disabled = z === 0; $('[data-z="1"]', el).disabled = z === ZOOMS.length - 1;
  };
  const zoomTo = n => { n = Math.max(0, Math.min(ZOOMS.length - 1, n)); if (n === z) return; const r = ZOOMS[n] / ZOOMS[z]; tx *= r; ty *= r; z = n; place(true); };
  const draw = () => {
    const it = items[i]; z = 0; tx = ty = 0;
    el.innerHTML = `${it.url ? `<div class="vstage"><img src="${it.url}" alt="${opts.alt || 'สลิป'}" draggable="false"></div>` : '<div class="vcap">ยังโหลดรูปนี้ไม่ได้ (อาจยังส่งมาไม่ถึงจากอีกเครื่อง)</div>'}${it.cap ? `<div class="vcap">${it.cap}</div>` : ''}
     <div class="row">${it.url ? `<span class="vz"><button class="btn sm" data-z="-1" aria-label="ซูมออก">${ic('minus')}</button><button class="btn sm ghost" data-zl aria-label="กลับขนาดเดิม">100%</button><button class="btn sm" data-z="1" aria-label="ซูมเข้า">${ic('plus')}</button></span>` : ''}${items.length > 1 ? `<button class="btn sm" data-v="-1" aria-label="ก่อนหน้า">${ic('l')}</button><span>${i + 1} / ${items.length}</span><button class="btn sm" data-v="1" aria-label="ถัดไป">${ic('r')}</button>` : ''}${it.url ? `<a class="btn sm" href="${it.url}" download="${opts.file || 'slip'}-${i + 1}.jpg">${ic('dl')}ดาวน์โหลด</a>` : ''}${opts.onAdd && !perm.readOnly ? `<button class="btn sm" data-add>${ic('plus')}${opts.addLabel || 'แนบสลิปเพิ่ม'}</button>` : ''}${opts.onDelete && !perm.readOnly ? `<button class="btn sm" data-del>${opts.delLabel || 'ลบสลิปนี้'}</button>` : ''}<button class="btn sm" data-x>${ic('x')}ปิด</button></div>`;
    if (it.url) place(false);
  };
  draw(); let armed = false;
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (e.target.closest('a')) return;
    if (!b) { if (e.target === el || (e.target.classList.contains('vstage') && z === 0)) el.remove(); return; }
    if (b.dataset.z) zoomTo(z + +b.dataset.z);
    else if (b.hasAttribute('data-zl')) { tx = ty = 0; z = 0; place(true); }
    else if (b.dataset.v) { i = (i + +b.dataset.v + items.length) % items.length; armed = false; draw(); }
    else if (b.hasAttribute('data-add')) { el.remove(); opts.onAdd(); }
    else if (b.hasAttribute('data-del')) { if (!armed) { armed = true; b.textContent = 'กดอีกครั้งเพื่อยืนยัน'; b.classList.add('bad'); } else { opts.onDelete(i); el.remove(); } }
    else el.remove();
  });
  el.addEventListener('pointerdown', e => {
    const s = e.target.closest('.vstage'); if (!s || z === 0 || e.button) return;
    e.preventDefault(); s.setPointerCapture(e.pointerId); drag = { x: e.clientX - tx, y: e.clientY - ty, id: e.pointerId }; s.classList.add('grab');
  });
  el.addEventListener('pointermove', e => { if (!drag || e.pointerId !== drag.id) return; tx = e.clientX - drag.x; ty = e.clientY - drag.y; place(false); });
  const end = e => { if (!drag || e.pointerId !== drag.id) return; drag = null; stage()?.classList.remove('grab'); };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  document.body.appendChild(el);
}
const confirmModal = (title, body, ok = 'ยืนยัน') => new Promise(res => {
  let done = false;
  openModal(`<h2>${title}</h2><div class="sub" style="line-height:1.6">${body}</div><div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="ok">${ok}</button></div>`,
    { noFocus: true, acts: { ok() { done = true; closeModal(); res(true); } }, onClose() { if (!done) res(false); } });
});

// ---------- render ----------
let lastPage = '', pendingRender = false, deferT = 0, seenLocal = 0;
function render() {
  if (!S.session) return;
  const main = $('#main'), sc = main && lastPage === S.page ? main.scrollTop : 0;
  const act = document.activeElement, keep = act && root.contains(act) && act.id ? { id: act.id, pos: act.selectionStart } : null;
  document.body.classList.toggle('ro', perm.readOnly);
  root.innerHTML = renderApp(); $$('[data-mixed]', root).forEach(e => { e.indeterminate = true; }); lastPage = S.page; pendingRender = false; seenLocal = storeMod.localChanges(); clearTimeout(deferT);
  if (sc) $('#main').scrollTop = sc;
  if (keep) { const el = document.getElementById(keep.id); if (el) { el.focus(); try { el.setSelectionRange(keep.pos, keep.pos); } catch { } } }
  drawPop();
  afterRender(root, false); // motion only; decides by itself whether this redraw was asked for by the user
}
function drawPop() {
  let el = $('#vpop');
  if (!S.vpop || !currentVoucher()) { el?.remove(); S.vpop = false; return; }
  if (!el) { el = document.createElement('div'); el.id = 'vpop'; el.className = 'vpop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'ใบเบิกเงินสดย่อย'); document.body.appendChild(el); }
  const sc = $('.vscroll', el)?.scrollTop || 0; el.innerHTML = voucherPop(); fitVoucher(); if (sc) $('.vscroll', el).scrollTop = sc;
}
function fitVoucher() {
  const z = $('#vzoom'); if (!z) return; const wrap = z.parentElement, cs = getComputedStyle(wrap), pad = parseFloat(cs.paddingLeft);
  const avail = wrap.clientWidth - pad * 2, k = Math.min(1, avail / 794);
  z.style.width = '794px'; z.style.transform = `scale(${k})`; z.style.marginLeft = Math.max(0, (avail - 794 * k) / 2) + 'px';
  wrap.style.height = (z.offsetHeight * k + pad * 2) + 'px';
}
window.addEventListener('resize', () => { if (S.vpop) fitVoucher(); });
function storeChanged() {
  const a = document.activeElement;
  if (a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { // don't wipe what the user is typing
    pendingRender = true; const dot = $$('.syncdot'); dot.forEach(d => d.className = 'syncdot ' + sync.state); return;
  }
  // A background redraw (sync, status) must not cut an entrance that is still playing: let it finish first.
  // The user's own edits are never held back.
  if (animating() && storeMod.localChanges() === seenLocal) { clearTimeout(deferT); deferT = setTimeout(() => requestAnimationFrame(render), animEndsIn() + 60); return; }
  requestAnimationFrame(render);
}
root.addEventListener('focusout', () => { if (pendingRender) setTimeout(() => { const a = document.activeElement; if (!(a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) render(); }, 0); });

// ---------- slip pictures on their way to the server ----------
// A bar while pictures are still being sent (from this device, or from another one), and a pop-up when all have arrived.
// Both live outside the page so redraws never disturb them.
let upSeen = 0;
function upBar() {
  let el = $('#upbar'); const mine = sync.up > 0, o = !mine && sync.other;
  if (!mine && !o) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'upbar'; el.className = 'upbar'; el.setAttribute('role', 'status'); el.innerHTML = '<div><b></b><span class="sub"></span></div><div class="prog"><i></i></div>'; document.body.appendChild(el); }
  const total = mine ? Math.max(sync.upTotal, sync.up) : o.total, left = mine ? sync.up : o.n, done = Math.max(0, total - left); if (mine) upSeen = Math.max(upSeen, total);
  $('b', el).textContent = mine ? `กำลังส่งรูปสลิปขึ้นระบบ ${done} / ${total}` : `${o.who}กำลังส่งรูปสลิป ${done} / ${total}`;
  $('.sub', el).textContent = mine ? 'เปิดแอปค้างไว้จนครบ รายการบันทึกแล้ว เหลือแต่รูป' : `อัปเดตล่าสุด ${new Date(o.t).toTimeString().slice(0, 5)} น. · รูปที่ยังมาไม่ถึงจะเปิดดูไม่ได้ชั่วคราว`;
  $('.prog i', el).style.width = (total ? done / total * 100 : 0).toFixed(0) + '%';
}
function upDone(who) {
  $('#upbar')?.remove(); const n = who ? 0 : upSeen; upSeen = 0; $('#updone')?.remove();
  const el = document.createElement('div'); el.id = 'updone'; el.className = 'updone'; el.setAttribute('role', 'alertdialog');
  el.innerHTML = `<div class="logo" style="border-radius:50%">${ic('check')}</div><div><b>${who ? esc(who) + 'ส่งรูปสลิปครบแล้ว' : 'ส่งรูปสลิปขึ้นระบบครบแล้ว' + (n ? ' ' + n + ' รูป' : '')}</b><div class="sub">${who ? 'เปิดดูสลิปจากเครื่องนี้ได้แล้ว' : 'เปิดดูได้จากทุกเครื่อง ปิดแอปได้'}</div></div><button class="btn pri sm">ตกลง</button>`;
  el.querySelector('button').onclick = () => el.remove(); document.body.appendChild(el);
}

// ---------- login / first-time setup ----------
function gate(html) { S.session = null; root.innerHTML = `<div class="gate"><form class="card form" id="gate" autocomplete="on">${html}</form></div>`; }
function loginScreen(msg = '') {
  gate(`<div class="row"><div class="logo">2NK</div><div><h1 style="font-size:20px">2NK เงินสดย่อย</h1><div class="sub">เข้าสู่ระบบเพื่อใช้งาน</div></div></div>
   <label>ชื่อผู้ใช้<input class="field" id="g-user" autocomplete="username" autocapitalize="none" required></label>
   <label>รหัสผ่าน<input class="field" id="g-pass" type="password" autocomplete="current-password" required></label>
   <label class="row" style="flex-direction:row;gap:8px;font-size:13px"><input type="checkbox" id="g-rem"${bgDevice() ? ' checked' : ''}> จำการเข้าสู่ระบบในเครื่องนี้ ${bgDevice() ? '(เครื่องเบื้องหลัง: ต่ออายุเอง)' : '30 วัน'}</label>
   <div class="err" id="g-err">${esc(msg)}</div><button class="btn pri" id="g-go">เข้าสู่ระบบ</button>`);
  $('#gate').onsubmit = async e => {
    e.preventDefault(); const b = $('#g-go'); b.disabled = true; b.textContent = 'กำลังตรวจสอบ…';
    try { await start(await login(S.authCfg, $('#g-user').value, $('#g-pass').value, $('#g-rem').checked)); }
    catch (err) { if ($('#g-err')) { $('#g-err').textContent = err.message; b.disabled = false; b.textContent = 'เข้าสู่ระบบ'; } else fail(err); }
  };
  $('#g-user').focus();
}
function setupScreen() {
  const g = guessPages(); let mode = 'github';
  const draw = () => {
    gate(`<div class="row"><div class="logo">2NK</div><div><h1 style="font-size:20px">ตั้งค่าครั้งแรก</h1><div class="sub">สร้างบัญชีผู้ดูแล และเลือกที่เก็บข้อมูล</div></div></div>
    <div class="pills" style="align-self:flex-start"><button type="button" data-m="github" aria-pressed="${mode === 'github'}">เก็บใน GitHub (ใช้ได้ทุกเครื่อง)</button><button type="button" data-m="local" aria-pressed="${mode === 'local'}">เครื่องนี้เท่านั้น</button></div>
    ${mode === 'github' ? `<div class="two"><label>เจ้าของ (GitHub user)<input class="field" id="u-owner" value="${esc(g.owner)}" autocapitalize="none" required></label><label>repo เก็บข้อมูล (private)<input class="field" id="u-repo" value="2nk-pettycash-data" autocapitalize="none" required></label></div>
     <label>repo ของตัวโปรแกรม (ที่เปิดเว็บนี้)<input class="field" id="u-app" value="${esc(g.repo)}" autocapitalize="none" placeholder="เช่น 2nk-pettycash"></label>
     <label>GitHub token (fine-grained, สิทธิ์ Contents: Read and write ของทั้งสอง repo)<input class="field" id="u-token" type="password" autocomplete="off" required></label>
     <div class="sub">โทเคนจะถูกเข้ารหัสด้วยรหัสผ่านของคุณก่อนบันทึก วิธีสร้างโทเคนอยู่ในไฟล์ README</div>`
        : '<div class="sub">ข้อมูลจะอยู่ในเบราว์เซอร์เครื่องนี้เท่านั้น เหมาะสำหรับทดลองใช้ ย้ายไป GitHub ภายหลังได้ด้วยไฟล์สำรอง</div>'}
    <div class="two"><label>ชื่อผู้ใช้<input class="field" id="u-user" autocomplete="username" autocapitalize="none" required></label><label>ชื่อที่แสดง<input class="field" id="u-name" required></label></div>
    <div class="two"><label>รหัสผ่าน<input class="field" id="u-pass" type="password" autocomplete="new-password" required></label><label>ยืนยันรหัสผ่าน<input class="field" id="u-pass2" type="password" autocomplete="new-password" required></label></div>
    <div class="err" id="g-err"></div><button class="btn pri" id="g-go">เริ่มใช้งาน</button>`);
    $$('[data-m]', root).forEach(b => b.onclick = () => { mode = b.dataset.m; draw(); });
    $('#gate').onsubmit = async e => {
      e.preventDefault(); const err = m => { $('#g-err').textContent = m; b.disabled = false; b.textContent = 'เริ่มใช้งาน'; };
      const b = $('#g-go'); b.disabled = true; b.textContent = 'กำลังตั้งค่า…';
      try {
        const pw = $('#u-pass').value, prob = passwordProblem(pw);
        if (prob) return err(prob); if (pw !== $('#u-pass2').value) return err('รหัสผ่านสองช่องไม่ตรงกัน');
        let conn = { mode: 'local' };
        if (mode === 'github') {
          conn = { mode: 'github', token: $('#u-token').value.trim(), owner: $('#u-owner').value.trim(), repo: $('#u-repo').value.trim(), appOwner: $('#u-owner').value.trim(), appRepo: $('#u-app').value.trim() };
          const info = await new GH(conn.token).repo(conn.owner, conn.repo);
          if (!info.private) return err('repo เก็บข้อมูลต้องเป็น Private เพื่อไม่ให้คนอื่นเห็นข้อมูลการเงิน');
        }
        const user = await makeUser(conn, $('#u-user').value, $('#u-name').value.trim(), 'admin', pw);
        S.authCfg = { v: 1, users: [user] };
        const res = await saveAuth(S.authCfg, conn);
        S.authNote = conn.mode === 'github' && !res.published ? 'บันทึก auth.json ลง repo ของโปรแกรมไม่สำเร็จ (' + res.reason + ')' : '';
        await start(await login(S.authCfg, user.u, pw, false));
        if (!DB.settings.requester) setSettings({ requester: user.n });
      } catch (ex) { if ($('#g-err')) err(ex.message); else fail(ex); }
    };
  };
  draw();
}
async function start(sess) {
  S.session = sess; perm.readOnly = sess.role === 'viewer';
  root.innerHTML = '<div class="gate"><div class="sub">กำลังโหลดข้อมูล…</div></div>';
  try { await initStore(connOf(sess)); } catch (e) { fail(e); }
  await loadQueue();
  const last = view().last; const t = today();
  S.year = +t.slice(0, 4); S.month = +t.slice(5, 7) - 1;
  if (last && last.d < t.slice(0, 7)) { S.year = +last.d.slice(0, 4); S.month = +last.d.slice(5, 7) - 1; }
  storeMod.onUploadsDone(upDone); onChange(upBar);
  requestAnim(); // first view after the data arrived
  onChange(storeChanged); storeMod.onRemoteChange(() => toast('อัปเดตข้อมูลล่าสุดจากหน้าจออื่นแล้ว', 2500)); render();
  autoCommit(); // rows left waiting on this device by an older version
  driveSync(); setTimeout(() => checkUsage(), 8000);
}
async function boot() {
  applyMode();
  if (!window.crypto?.subtle) { root.innerHTML = '<div class="gate"><div class="card">ต้องเปิดผ่าน https หรือ localhost เท่านั้น ระบบจึงจะเข้ารหัสรหัสผ่านได้</div></div>'; return; }
  S.authCfg = await loadAuth();
  const sess = getSession();
  if (sess && S.authCfg.users.some(u => u.u === sess.u)) return start(sess);
  S.authCfg.users.length ? loginScreen() : setupScreen();
}

// ---------- entry dialog (new / edit) ----------
function txModal(id, preset = {}) {
  const t = id ? view().byId.get(id) : null; if (id && !t) return;
  const st = { type: t?.t || preset.t || 'o', catManual: !!t || !!preset.c, slips: [...(t?.s || preset.slips || [])], added: [], armed: false };
  const cyc = t ? view().cycles.find(c => c.no === t._cy) : null;
  openModal(`<h2>${t ? 'แก้ไขรายการ' : 'บันทึกรายการ'}</h2>
   ${t?.r ? `<div class="alert">${ic('warn')}<div><b>ต้องตรวจสอบ</b><span class="sub">${esc(t.r)}</span></div><button class="btn sm" data-m="ok" data-w>ยืนยันว่าถูกต้อง</button></div>` : ''}
   <div class="form"><div class="pills" style="align-self:flex-start"><button data-m="type" data-v="o" aria-pressed="${st.type === 'o'}">จ่ายออก</button><button data-m="type" data-v="i" aria-pressed="${st.type === 'i'}">รับเข้า</button></div>
   <div class="two three"><label>วันที่<input class="field" type="date" id="m-date" value="${t?.d || preset.d || today()}"></label><label title="ไม่บังคับ ใช้เรียงลำดับรายการในวันเดียวกัน">เวลา (ไม่บังคับ)<input class="field" type="time" id="m-time" value="${t?.tm || ''}"></label><label>ยอดเงิน<input class="field num" id="m-amt" inputmode="decimal" placeholder="0.00" value="${t ? t.a : preset.a > 0 ? preset.a : ''}"></label></div>
   <label>หมายเหตุ<input class="field" id="m-note" placeholder="เช่น ทางด่วน=45 หรือ bg ส่งของ" value="${esc(t?.n || preset.n || '')}"></label>
   <label>หมวด<select class="field catsel" id="m-cat"><option value="">เลือกหมวด</option>${catOptions(t?.c || preset.c, st.type)}</select></label><div class="note" id="m-hint"></div>
   <div><div class="sub" style="margin-bottom:6px">สลิป</div><div class="thumbs" id="m-thumbs"></div></div>
   ${t ? `<div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="sub">ใบกำกับภาษี: ${(t.v || []).filter(x => !x.g).length ? (t.v || []).filter(x => !x.g).map(x => esc(x.no || 'ไม่มีเลขที่') + (x.amt ? ' (' + f2(x.amt) + ')' : '')).join(', ') : 'ยังไม่มี'}</span><span class="row" style="flex-wrap:nowrap">${(t.v || []).length ? `<button class="btn sm" data-m="invview">${ic('doc')}ดู</button>` : ''}<button class="btn sm ghost" data-m="invadd" data-w>${ic('plus')}แนบ</button></span></div>` : ''}
   ${t ? `<div class="note">${cyc && !cyc.pre ? 'อยู่ในรอบเบิกที่ ' + cyc.no + ' · ' : ''}ที่มา: ${{ excel: 'นำเข้าจาก Excel', slip: 'อัปโหลดสลิป', manual: 'กรอกเอง' }[t.src] || t.src}</div>` : ''}
   <div class="err" id="m-err"></div>
   <div class="row">${t ? `<button class="btn" data-m="del" data-w style="color:var(--bad)">ลบรายการ</button>` : ''}<span style="flex:1"></span><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="save" data-w>บันทึก</button></div></div>`, {
    acts: {
      type(el) { st.type = el.dataset.v; $$('[data-m=type]', layer).forEach(b => b.setAttribute('aria-pressed', b === el)); $('#m-cat').innerHTML = '<option value="">เลือกหมวด</option>' + catOptions('', st.type); st.catManual = false; suggest(); },
      ok() { if (/^ไม่แน่ใจหมวด/.test(t.r || '') && t.n && t.c) learn(t.n, t.c); putTx({ id: t.id, r: '' }); closeModal(); toast('ยืนยันแล้ว'); },
      del(el) { if (!st.armed) { st.armed = true; el.textContent = 'กดอีกครั้งเพื่อยืนยันลบ'; return; } delTx(t.id); closeModal(); toast('ลบรายการแล้ว'); },
      attach() {
        pickOne(async file => {
          toast('กำลังอ่านสลิป…', 30000); const q = await quickSlip(file), dup = findDuplicate(q.hash, q.ref) || st.added.find(x => x.hash === q.hash);
          if (dup) return toast('สลิปใบนี้เคยอัปโหลดแล้ว' + (dup.d ? ' (' + dS(dup.d) + ' ' + catName(dup.c) + ' ' + f2(dup.a) + ') ถ้าสลิปใบเดียวจ่ายหลายรายการ ใช้ปุ่ม + ข้างปุ่มดูสลิปในหน้ารายการ' : ''), 6000);
          const sl = await processFile(file, null, []); $('#toast').hidden = true; // read properly: its own amount, time and memo
          st.added.push({ id: sl.id, hash: sl.hash, ref: sl.ref, blob: sl.blob, url: sl.url, amount: sl.amount, at: sl.time && !sl.dateGuess ? sl.date + ' ' + sl.time : '', memo: sl.memo }); thumbs();
        });
      },
      zoom(el) { viewer([el.dataset.v]); },
      invview() { closeModal(); showInv(t.id).catch(fail); }, invadd() { closeModal(); pickInv(t.id); },
      unslip(el) { const k = el.dataset.v; st.slips = st.slips.filter(s => s.id !== k); st.added = st.added.filter(s => s.id !== k); thumbs(); },
      async save() {
        const d = $('#m-date').value, a = parseAmount($('#m-amt').value), c = $('#m-cat').value, n = $('#m-note').value.trim();
        if (!d) return err('เลือกวันที่'); if (!(a > 0)) return err('กรอกยอดเงินให้ถูกต้อง');
        if (!t && st.type === 'o' && isClosed(d) && !st.lockOk) { st.lockOk = true; return err('วันที่นี้อยู่ในช่วงที่ล็อกยอดแล้ว (ตรงกับบัญชีจริง) การเพิ่มรายการใหม่จะทำให้ยอดคงเหลือลดลง ' + f2(a) + ' ถ้าแน่ใจ กดบันทึกอีกครั้ง'); } if (!c) return err('เลือกหมวด');
        try {
          const slips = [...st.slips];
          let left = round2(a - slips.reduce((x, y) => x + (y.amt || 0), 0));
          for (const q of st.added) { // each slip counts for its own amount; together never more than the entry
            const amt = q.amount > 0 && q.amount <= left + 0.005 ? q.amount : left > 0.005 ? left : a; left = round2(Math.max(0, left - amt));
            slips.push({ id: q.id, ref: q.ref, h: q.hash, at: q.at || '', amt, p: await addSlipBlob(q.id, q.blob, ym(d)), ...(q.memo ? { m: q.memo } : {}), ...(q.amount > 0 && Math.abs(q.amount - amt) > 0.005 ? { tot: q.amount } : {}) });
          }
          if (preset.fromPool) slips.forEach(x => { if (x.id === preset.slips?.[0]?.id) x.amt = Math.min(a, x.tot || preset.a || a); });
          const doubt = /^ไม่แน่ใจหมวด/.test(t?.r || ''); // saving the form means the person has looked at this entry and its category
          putTx({ id: t?.id, d, a, c, n, t: st.type, s: slips, tm: $('#m-time').value || '', src: t?.src || (preset.fromPool ? 'slip' : 'manual'), r: '' });
          if (preset.fromPool) delTx(preset.fromPool); // the waiting slip now has its entry
          if ((st.catManual || doubt) && n) learn(n, c); // next slip with this note goes to this category
          closeModal(); toast(t ? 'บันทึกการแก้ไขแล้ว' : 'บันทึกรายการแล้ว'); flush();
        } catch (e) { err(e.message); }
      },
    },
    onInput(el) { if (el.id === 'm-note' || el.id === 'm-amt') suggest(); },
    onChange(el) { if (el.id === 'm-cat') { st.catManual = true; $('#m-hint').textContent = ''; } },
  });
  const err = m => { $('#m-err').textContent = m; };
  function suggest() {
    if (st.catManual) return; const r = match($('#m-note').value, parseAmount($('#m-amt').value), st.type)[0];
    if (r && r.s >= 0.5) { $('#m-cat').value = r.c; $('#m-hint').textContent = 'ระบบเลือกหมวดให้: ' + r.why; } else $('#m-hint').textContent = '';
  }
  async function thumbs() {
    const box = $('#m-thumbs'); if (!box) return;
    const items = await Promise.all([...st.slips.map(async s => ({ id: s.id, url: await slipUrl(s).catch(() => '') })), ...st.added.map(s => ({ id: s.id, url: s.url }))]);
    if (!$('#m-thumbs')) return;
    box.innerHTML = items.map(x => `<figure>${x.url ? `<img src="${x.url}" alt="สลิป" data-m="zoom" data-v="${x.url}">` : '<div class="note" style="width:84px">โหลดรูปไม่ได้</div>'}<button data-m="unslip" data-v="${x.id}" data-w aria-label="เอาสลิปออก">×</button></figure>`).join('') + `<button class="btn ghost" data-m="attach" data-w style="height:112px">${ic('plus')}แนบสลิป</button>`;
  }
  thumbs();
}
let onePick = null;
function pickOne(fn, many = false) { onePick = fn; onePick.many = many; const el = $('#pick-one'); el.multiple = many; el.value = ''; el.click(); }

const sameAmt = (a, b) => Math.abs((a || 0) - (b || 0)) < 0.005;
const slipCap = (s, k, n) => [n > 1 ? `สลิป ${k + 1} จาก ${n}` : '', s.at ? dS(s.at.slice(0, 10)) + (s.at.length > 10 ? ' ' + s.at.slice(11) + ' น.' : '') : '',
  s.tot && !sameAmt(s.tot, s.amt) ? `ยอดสลิป ${f2(s.tot)} · นับในรายการนี้ ${f2(s.amt)}` : s.amt ? 'ยอด ' + f2(s.amt) : '', s.m ? 'โน้ต: ' + esc(s.m) : ''].filter(Boolean).join(' · ');
// Every slip of one entry, with what each one is. A slip taken off the entry is not deleted: it goes to "สลิปรอจับคู่".
async function showSlips(id, start = 0) {
  const t = view().byId.get(id); if (!t || !(t.s || []).length) return;
  const urls = await Promise.all(t.s.map(s => slipUrl(s).catch(() => '')));
  viewer(t.s.map((s, k) => ({ url: urls[k], cap: slipCap(s, k, t.s.length) })), Math.min(start, t.s.length - 1), {
    delLabel: 'เอาออกจากรายการนี้', onAdd: () => attachTo(id),
    onDelete: i => {
      const cur = view().byId.get(id), s = cur.s[i]; putTx({ id, s: cur.s.filter((_, k) => k !== i) });
      const elsewhere = view().list.some(x => (x.s || []).some(y => y.id === s.id)) || pool().some(x => x.s[0].id === s.id);
      if (!elsewhere) addPool(s, { d: s.at ? s.at.slice(0, 10) : cur.d, a: s.tot || s.amt || 0, n: s.m || '', why: `เอาออกจากรายการ ${dS(cur.d)} ${catName(cur.c)} ${f2(cur.a)}` });
      toast(elsewhere ? 'เอาสลิปออกจากรายการนี้แล้ว (ยังแนบอยู่กับรายการอื่น)' : 'เอาสลิปออกจากรายการนี้แล้ว · เก็บไว้ที่ “สลิปรอจับคู่” ในหน้าอัปโหลดสลิป', 5000); flush();
    },
  });
}
// Attach one or several slips straight to an entry. Each one is read properly (amount, time, memo) so the entry shows
// what every slip is. A slip that already sits on another entry can be shared: one transfer that paid several entries.
function attachTo(id) { pickOne(files => attachFiles(id, files), true); }
async function attachFiles(id, files) {
  let n = 0, extra = 0;
  for (const file of files) {
    let t = view().byId.get(id); if (!t) return;
    toast(`กำลังอ่านสลิป ${files.length > 1 ? (files.indexOf(file) + 1) + ' จาก ' + files.length : ''}…`, 30000);
    const q = await quickSlip(file), prior = findSlip(q.hash, q.ref), room = round2(t.a - (t.s || []).reduce((x, y) => x + (y.amt || 0), 0));
    if (prior.some(r => r.tx.id === id)) { toast('สลิปใบนี้แนบกับรายการนี้อยู่แล้ว', 4000); continue; }
    if (prior.length) { // already on another entry: share the same picture
      $('#toast').hidden = true;
      const ok = await confirmModal(`${ic('info')} สลิปใบนี้แนบอยู่กับรายการอื่นแล้ว`, `${prior.map(r => `${dL(r.tx.d)} · ${esc(catName(r.tx.c))} · ${f2(r.tx.a)}`).join('<br>')}<br><br>ถ้าสลิปใบเดียวจ่ายหลายรายการ แนบกับรายการนี้ด้วยได้ (${dL(t.d)} · ${esc(catName(t.c))} · ${f2(t.a)}) รูปเดียวกันจะแสดงในทุกรายการที่เกี่ยวข้อง`, 'แนบกับรายการนี้ด้วย');
      if (!ok) continue; t = view().byId.get(id); const r0 = prior[0].rec, tot = r0.tot || round2(prior.reduce((x, r) => x + (r.rec.amt || 0), 0));
      const full = Math.max(tot, r0.tot || 0), amt = room > 0.005 ? Math.min(room, full) : (t.s || []).length ? 0 : Math.min(t.a, full); // never more than the entry still lacks
      putTx({ id, s: [...(t.s || []), { ...r0, amt, tot: full }] }); n++; if (!amt) extra++; continue;
    }
    const sl = await processFile(file, null, []); URL.revokeObjectURL(sl.url);
    const amt = sl.amount > 0 && sl.amount <= room + 0.005 ? sl.amount : room > 0.005 ? room : (t.s || []).length ? 0 : t.a; // the slips of an entry never add up to more than the entry
    if (!amt) extra++;
    const rec = { id: sl.id, ref: sl.ref, h: sl.hash, at: sl.time && !sl.dateGuess ? sl.date + ' ' + sl.time : '', amt, p: await addSlipBlob(sl.id, sl.blob, ym(t.d)), ...(sl.memo ? { m: sl.memo } : {}), ...(sl.amount > 0 && !sameAmt(sl.amount, amt) ? { tot: sl.amount } : {}) };
    t = view().byId.get(id); putTx({ id, s: [...(t.s || []), rec] }); unpool(sl.hash, sl.ref); n++;
  }
  if (n) { toast((n > 1 ? `แนบสลิปแล้ว ${n} ใบ` : 'แนบสลิปแล้ว') + (extra ? ' · รายการนี้มีสลิปครบยอดอยู่แล้ว ใบที่เพิ่มจึงแนบเป็นเอกสารประกอบ (ไม่นับยอดซ้ำ)' : ''), extra ? 6500 : 2600); flush(); } else if (!M) $('#toast').hidden = true;
}
// A slip that has just found its entry no longer waits in the pool.
function unpool(hash, ref) { for (const p of pool()) { const r = p.s[0]; if ((hash && r.h === hash) || (ref && r.ref === ref)) delTx(p.id); } }
// Choose the entry (or entries) for a waiting slip.
async function poolModal(pid) {
  const p = pool().find(x => x.id === pid); if (!p) return; const rec = p.s[0], url = await slipUrl(rec).catch(() => '');
  const pseudo = { amount: p.a, date: p.d, memo: p.n, type: p.t || 'o', hash: rec.h, ref: rec.ref }; categorize(pseudo);
  const { list, catById } = view(), rank = { agree: 0, unknown: 1, conflict: 2 };
  const amts = [p.a, ...[...String(p.n || '').matchAll(/\d[\d,]*(?:\.\d{1,2})?/g)].map(m => parseAmount(m[0]))].filter(a => a > 0 && a <= p.a + 0.005); // what the slip could count for
  const cands = list.filter(t => t.t === 'o' && catById.get(t.c)?.type !== 'wd' && Math.abs(dayDiff(t.d, p.d)) <= 1).map(t => ({ t, dd: Math.abs(dayDiff(t.d, p.d)), rel: relOf(pseudo, t), room: round2(t.a - (t.s || []).reduce((x, y) => x + (y.amt || 0), 0)) }))
    .map(c => ({ ...c, hit: amts.find(a => c.room + 0.005 >= a && (sameAmt(c.t.a, a) || (c.t.p || []).some(x => sameAmt(x, a)))) || 0 })).map(c => ({ ...c, exact: c.hit > 0 })) // the slip's amount, or one written in its memo, is this entry or one of its parts, and still open
    .sort((a, b) => (b.exact - a.exact) || rank[a.rel] - rank[b.rel] || a.dd - b.dd || b.room - a.room);
  const suggest = c => c.hit || (c.room > 0.005 ? Math.min(c.room, p.a) : 0);
  openModal(`<h2>${ic('slip')} เลือกรายการให้สลิปนี้</h2>
   <div class="row" style="align-items:flex-start;flex-wrap:nowrap">${url ? `<img src="${url}" alt="สลิป" style="width:clamp(76px,24vw,110px);flex:none;border-radius:8px;border:1px solid var(--line);cursor:zoom-in" data-m="zoom" data-v="${url}">` : ''}
    <div class="kv" style="flex:1;grid-template-columns:auto 1fr"><span>วันที่โอน</span><b>${dL(p.d)}${rec.at && rec.at.length > 10 ? ' ' + rec.at.slice(11) : ''}</b><span>ยอดรอจับคู่</span><b class="num">${f2(p.a)}</b><span>โน้ต</span><b>${esc(p.n || '-')}</b>${p.r ? `<span>เหตุผล</span><b style="font-weight:400">${esc(p.r)}</b>` : ''}</div></div>
   <div class="sub" style="margin:10px 0 6px">รายการของวันเดียวกันและห่างกัน 1 วัน (รายการที่ยอดตรงหรือหมวดตรงกับโน้ตอยู่บนสุด)</div>
   <div class="form" style="max-height:38vh;overflow:auto;flex:none">${cands.map(c => `<label class="cand"><input type="radio" name="pp" value="${c.t.id}" data-amt="${suggest(c)}"><div><b>${dL(c.t.d)} · ${esc(catName(c.t.c))} · ${f2(c.t.a)}</b> ${c.exact ? '<span class="chip ok">ยอดตรง</span> ' : ''}${c.rel === 'agree' ? '<span class="chip ok">หมวดตรงกับโน้ต</span>' : ''}${c.dd ? ' <span class="chip warn">ต่างกัน 1 วัน</span>' : ''}
     <div class="note">${c.t.n ? esc(c.t.n) + ' · ' : ''}${(c.t.s || []).length ? 'มีสลิปแล้ว ' + c.t.s.length + ' ใบ รวม ' + f2(c.t.a - c.room) : 'ยังไม่มีสลิป'}${c.room > 0.005 ? ' · ยังขาดอีก ' + f2(c.room) : ''}</div></div></label>`).join('') || '<div class="empty">ไม่มีรายการในวันนั้น</div>'}</div>
   <label style="display:block;margin-top:10px">ยอดของสลิปที่นับในรายการนี้<input class="field num" id="pp-amt" inputmode="decimal" value="${p.a || ''}"></label>
   <div class="note">ถ้าสลิปใบนี้จ่ายหลายรายการ ใส่เฉพาะยอดของรายการที่เลือก ส่วนที่เหลือจะรอจับคู่ต่อ</div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:space-between"><button class="btn" data-m="del" data-w style="color:var(--bad)">ลบสลิปนี้ทิ้ง</button><span><button class="btn" data-m="fresh" data-w>ลงเป็นรายการใหม่</button> <button class="btn pri" data-m="ok">แนบกับรายการที่เลือก</button></span></div>`, {
    noFocus: true,
    acts: {
      fresh() { closeModal(); txModal(null, { d: p.d, a: p.a, n: p.n, c: p.c || pseudo.cat || '', t: p.t || 'o', slips: [{ ...rec, amt: p.a }], fromPool: p.id }); },
      zoom(el) { viewer([el.dataset.v]); },
      del(el) { if (!el.dataset.armed) { el.dataset.armed = 1; el.textContent = 'กดอีกครั้งเพื่อยืนยันลบ'; return; } delTx(p.id); closeModal(); toast('ลบสลิปที่รอจับคู่แล้ว'); flush(); },
      ok() {
        const pick = $('input[name=pp]:checked', layer), amt = parseAmount($('#pp-amt').value), err = m => { $('#m-err').textContent = m; };
        if (!pick) return err('เลือกรายการก่อน'); if (!(amt > 0)) return err('กรอกยอดให้ถูกต้อง'); if (p.a > 0 && amt > p.a + 0.005) return err('ยอดเกินยอดของสลิป (' + f2(p.a) + ')');
        const t = view().byId.get(pick.value); if (!t) return err('ไม่พบรายการนี้แล้ว');
        if ((t.s || []).some(x => x.id === rec.id)) return err('สลิปใบนี้แนบกับรายการนี้อยู่แล้ว');
        const room = round2(t.a - (t.s || []).reduce((x, y) => x + (y.amt || 0), 0)); // the slips of an entry never add up to more than the entry
        if (amt > room + 0.005) return err(room > 0.005 ? 'ยอดเกินที่รายการนี้ยังขาดอยู่ (' + f2(room) + ')' : 'รายการนี้มีสลิปครบยอดแล้ว เลือกรายการอื่น หรือเอาสลิปที่ไม่ใช่ออกจากรายการนั้นก่อน');
        const tot = rec.tot || Math.max(p.a, amt), left = round2(p.a - amt);
        putTx({ id: t.id, s: [...(t.s || []), { ...rec, amt, ...(sameAmt(tot, amt) ? {} : { tot }) }] });
        if (left > 0.005) setPool(p.id, { a: left, s: [{ ...rec, tot }] }); else delTx(p.id);
        closeModal(); toast(left > 0.005 ? `แนบแล้ว · สลิปนี้ยังเหลือ ${f2(left)} รอจับคู่` : 'แนบสลิปกับรายการแล้ว', 4500); flush();
      },
    },
    onChange(el) { if (el.name === 'pp') $('#pp-amt').value = el.dataset.amt; },
  }, true);
}

// ---------- tax invoices (ใบกำกับภาษี) ----------
// Attached to an entry as t.v: one record per page; the first page carries what was read (h, amt, no, dt, sel),
// later pages point to it with g. Pages are stored exactly like slip pictures, so they sync the same way.
const invCap = (r, k, n) => ['ใบกำกับภาษี' + (r.no ? ' เลขที่ ' + esc(r.no) : ''), r.dt ? dL(r.dt) : '', r.amt ? 'ยอด ' + f2(r.amt) : '', r.sel ? esc(r.sel) : '', n > 1 ? `หน้า ${k + 1} จาก ${n}` : ''].filter(Boolean).join(' · ');
async function showInv(id) {
  const t = view().byId.get(id); if (!t || !(t.v || []).length) return;
  const urls = await Promise.all(t.v.map(r => slipUrl(r).catch(() => ''))), grp = r => r.g || r.id;
  viewer(t.v.map((r, k) => { const pages = t.v.filter(x => grp(x) === grp(r)); return { url: urls[k], cap: invCap(pages[0], pages.indexOf(r), pages.length) }; }), 0, {
    alt: 'ใบกำกับภาษี', file: 'tax-invoice', addLabel: 'แนบใบกำกับเพิ่ม', delLabel: 'เอาใบกำกับนี้ออก', onAdd: () => pickInv(id),
    onDelete: i => { const cur = view().byId.get(id), g = grp(cur.v[i]); putTx({ id, v: cur.v.filter(x => grp(x) !== g) }); toast('เอาใบกำกับภาษีออกจากรายการนี้แล้ว'); flush(); },
  });
}
// Print or Excel of the list: the ticked entries or everything the filters show, with which documents to include
// and (print only) the paper. The choices are remembered on this device.
function txOut(mode) {
  const { rows, what } = txRows(), sel = view().list.filter(t => S.sel.has(t.id)).reverse(); // newest first, as listed
  const o = { scope: sel.length ? 'sel' : 'all', doc: ls.get('pc.outdoc', 'all'), paper: ls.get('pc.paper', 'A4'), land: ls.get('pc.land', false) };
  const pick = () => o.scope === 'sel' ? sel : rows;
  const nPics = () => pick().reduce((n, t) => n + (o.doc === 's' || o.doc === 'all' ? (t.s || []).length : 0) + (o.doc === 'v' || o.doc === 'all' ? (t.v || []).length : 0), 0);
  const pills = (k, opts) => `<div class="pills">${opts.map(x => `<button type="button" data-m="pick" data-k="${k}" data-v="${x[0]}" aria-pressed="${String(o[k]) === String(x[0])}"${x[2] ? ' disabled' : ''}>${x[1]}</button>`).join('')}</div>`;
  const note = () => { const n = pick().length, p = nPics(); return `${n.toLocaleString()} รายการ${o.doc === 'none' ? '' : ` · รูปเอกสาร ${p.toLocaleString()} รูป`}${p > 150 ? ' · รูปเยอะ อาจใช้เวลาสักครู่' : ''}`; };
  openModal(`<h2>${ic(mode === 'print' ? 'print' : 'dl')} ${mode === 'print' ? 'พิมพ์รายการรับ-จ่าย' : 'ดาวน์โหลด Excel'}</h2>
   <div class="outf"><span>รายการ</span>${pills('scope', [['sel', `ที่ติ๊กเลือก ${sel.length.toLocaleString()}`, !sel.length], ['all', `ทั้งหมดตามตัวกรอง ${rows.length.toLocaleString()}`]])}
    <span>เอกสาร</span>${pills('doc', [['none', 'ไม่แนบรูป'], ['s', 'สลิป'], ['v', 'ใบกำกับภาษี'], ['all', 'ทั้งหมด']])}
    ${mode === 'print' ? `<span>กระดาษ</span>${pills('paper', PAPERS)}<span>แนว</span>${pills('land', [['false', 'แนวตั้ง'], ['true', 'แนวนอน']])}` : ''}</div>
   <div class="note" id="out-note" style="margin-top:10px">${note()}</div>
   <div class="note">${mode === 'print' ? 'ตารางรายการอยู่ก่อน ตามด้วยรูปเอกสารของแต่ละรายการ (อ้างอิงด้วยเลข # ในตาราง)' : 'แท็บ “รายการ” เป็นตาราง' + ' · ถ้าเลือกเอกสาร จะมีแท็บ “เอกสารแนบ” ใส่รูปไว้ให้ และเลขที่ใบกำกับ ผู้ขาย อยู่ในตาราง'}</div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="go">${mode === 'print' ? ic('print') + 'พิมพ์' : ic('dl') + 'ดาวน์โหลด'}</button></div>`, {
    noFocus: true,
    acts: {
      pick(el) {
        const k = el.dataset.k; o[k] = k === 'land' ? el.dataset.v === 'true' : el.dataset.v;
        el.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === el)));
        $('#out-note').innerHTML = note();
      },
      async go(el) {
        const list = pick(); if (!list.length) return void ($('#m-err').textContent = 'ไม่มีรายการให้' + (mode === 'print' ? 'พิมพ์' : 'ดาวน์โหลด'));
        ls.set('pc.outdoc', o.doc); if (mode === 'print') { ls.set('pc.paper', o.paper); ls.set('pc.land', o.land); }
        const label = o.scope === 'sel' ? `${what} · เฉพาะที่เลือก` : what;
        el.disabled = true; el.textContent = 'กำลังเตรียม…';
        try { if (mode === 'print') { closeModal(); await printTx(list, { what: label, doc: o.doc, paper: o.paper, land: o.land }); } else { await xlsxTx(list, { what: label, doc: o.doc }); closeModal(); toast('ดาวน์โหลด Excel แล้ว'); } }
        catch (e) { if (M) { el.disabled = false; el.textContent = 'ลองอีกครั้ง'; } fail(e); }
      },
    },
  });
}
// Store a read document's pages; the first page's record carries what was read.
async function invRecs(inv, month, total = inv.total) {
  const recs = [];
  for (let k = 0; k < inv.pages.length; k++) {
    const id = k ? inv.id + '-' + (k + 1) : inv.id, p = await addSlipBlob(id, inv.pages[k], month);
    recs.push(k ? { id, p, g: inv.id } : { id, p, h: inv.hash, amt: total || 0, ...(inv.no ? { no: inv.no } : {}), ...(inv.date ? { dt: inv.date } : {}), ...(inv.seller ? { sel: inv.seller } : {}), ...(inv.tx ? { tx: inv.tx } : {}), ...(inv.sc ? { sc: 1 } : {}) });
  }
  return recs;
}
async function invAttach(t, inv, total = inv.total) { const recs = await invRecs(inv, ym(t.d), total), cur = view().byId.get(t.id); putTx({ id: t.id, v: [...(cur.v || []), ...recs] }); }
// A tax invoice with no entry to go to waits in "ใบกำกับรอตรวจสอบ" (seen on every device) instead of being lost.
async function invHold(inv, why, total = inv.total) {
  const d = inv.date || today(), recs = await invRecs(inv, ym(d), total);
  addInvPool(recs, { d, a: total || 0, n: [inv.seller, inv.no ? 'เลขที่ ' + inv.no : ''].filter(Boolean).join(' · '), why });
}
let invTarget = null, invRun = Promise.resolve();
function pickInv(id = null) { if (perm.readOnly) return toast('บัญชีนี้ดูได้อย่างเดียว'); invTarget = id; const el = $('#pick-inv'); el.value = ''; el.click(); }
function handleInvoiceFiles(files) {
  files = [...files].filter(f => f.type.startsWith('image/') || isPdf(f)); if (!files.length) return;
  if (perm.readOnly) return toast('บัญชีนี้ดูได้อย่างเดียว');
  return (invRun = invRun.then(() => readInvoices(files)).catch(fail));
}
// Read every file (a few at a time). Then: not a tax invoice -> left out; sure and one entry -> attached;
// no entry with that amount -> kept for review; several possible entries or a doubtful reading -> asked one by one.
async function readInvoices(files) {
  const got = [], queue = [...files], log = []; let done = 0;
  const at = t => `${dL(t.d)} · ${esc(catName(t.c))} · ${f2(t.a)}`, who = inv => [inv.seller, inv.no ? 'เลขที่ ' + inv.no : '', inv.total > 0 ? 'ยอด ' + f2(inv.total) : ''].filter(Boolean).map(esc).join(' · ');
  const tick = () => toast(`กำลังอ่านใบกำกับภาษี ${done} จาก ${files.length}…`, 120000); tick();
  await Promise.all(Array.from({ length: Math.min(readerCount(), files.length) }, async () => {
    while (queue.length) { const f = queue.shift(); try { got.push(await readInvoice(f)); } catch (e) { console.error(e); log.push({ name: f.name, k: 'bad', msg: 'อ่านไฟล์ไม่สำเร็จ: ' + esc(e.message || e), f }); } done++; tick(); }
  }));
  const n = { auto: 0, dup: 0, held: 0, saved: 0 }, dropped = [], asks = [];
  const settle = async (inv, d) => {
    if (d.kind === 'dup') { n.dup++; log.push({ name: inv.name, k: 'dup', msg: 'เคยแนบแล้วกับ ' + (d.t.x ? 'ใบกำกับรอตรวจสอบ' : at(d.t)) }); }
    else if (d.kind === 'drop') { dropped.push(inv.name); log.push({ name: inv.name, k: 'drop', msg: 'ไม่ใช่ใบกำกับภาษี (ไม่พบหัวเอกสาร “ใบกำกับภาษี”)', inv }); }
    else if (d.kind === 'auto') { await invAttach(d.t, inv); n.auto++; log.push({ name: inv.name, k: 'ok', msg: 'แนบกับ ' + at(d.t) + ' · ' + who(inv) }); }
    else if (d.kind === 'hold') { await invHold(inv, d.why); n.held++; log.push({ name: inv.name, k: 'held', msg: esc(d.why) + ' · ' + who(inv) }); } else return false;
    return true;
  };
  for (const inv of got) if (!(await settle(inv, decideInvoice(inv)))) asks.push(inv);
  if (n.auto + n.held) { flush(); render(); }
  $('#toast').hidden = true;
  for (let i = 0; i < asks.length; i++) {
    const inv = asks[i], d = decideInvoice(inv); if (await settle(inv, d)) continue; // an earlier answer may have settled it
    await modalFree();
    const r = await invAsk(inv, d.why, i + 1, asks.length); invEdit(inv, r);
    if (r.t) { await invAttach(r.t, inv, r.total); n.saved++; log.push({ name: inv.name, k: 'ok', msg: 'แนบกับ ' + at(r.t) + ' · ' + who(inv) }); } else { await invHold(inv, d.why, r.total); n.held++; log.push({ name: inv.name, k: 'held', msg: esc(d.why) + ' · ' + who(inv) }); }
  }
  if (asks.length) { flush(); render(); }
  const kept = new Set(log.filter(x => x.k === 'drop').map(x => x.inv));
  got.forEach(inv => { if (!kept.has(inv)) inv.urls.forEach(u => URL.revokeObjectURL(u)); });
  await modalFree(); invReport(log);
  const msg = [n.auto + n.saved ? `แนบใบกำกับภาษีแล้ว ${n.auto + n.saved} ใบ` : '', n.held ? `รอตรวจสอบ ${n.held} ใบ` : '', dropped.length ? `คัดออก ${dropped.length} ใบ (ไม่ใช่ใบกำกับภาษี: ${dropped.slice(0, 3).join(', ')}${dropped.length > 3 ? ' …' : ''})` : '', n.dup ? `เคยแนบแล้ว ${n.dup} ใบ` : ''].filter(Boolean).join(' · ');
  if (msg) toast(msg, 9000);
}
// Slips and invoices can be uploaded together: an invoice dialog waits until the slips' own dialog is closed.
const modalFree = () => new Promise(res => { const t = () => (M || $('.viewer') ? setTimeout(t, 400) : res()); t(); });
// Every file of an upload and what happened to it, so none goes missing unseen. A document left out as "not a tax
// invoice" can still be kept for review from here (the reader may have missed its title).
function invReport(log) {
  if (!log.length) return;
  const K = { ok: ['ok', 'แนบแล้ว'], held: ['warn', 'รอตรวจสอบ'], drop: ['mute', 'คัดออก'], dup: ['mute', 'เคยแนบแล้ว'], bad: ['bad', 'อ่านไม่ได้'] }, order = ['bad', 'drop', 'held', 'ok', 'dup'];
  const rows = log.map((x, i) => [x, i]).sort((a, b) => order.indexOf(a[0].k) - order.indexOf(b[0].k));
  const done = () => log.forEach(x => x.inv && x.k === 'drop' && x.inv.urls.forEach(u => URL.revokeObjectURL(u)));
  openModal(`<h2>${ic('doc')} ผลการอ่านใบกำกับภาษี ${log.length} ไฟล์</h2>
   <div class="form" style="max-height:60vh;overflow:auto;flex:none">${rows.map(([x, i]) => `<div class="cand" style="cursor:default"><div style="min-width:0;flex:1"><b style="overflow-wrap:anywhere">${esc(x.name)}</b> <span class="chip ${K[x.k][0]}">${K[x.k][1]}</span><div class="note">${x.msg}</div></div>${x.k === 'drop' ? `<button class="btn sm" data-m="keep" data-i="${i}">เก็บไว้ตรวจ</button>` : x.k === 'bad' ? `<button class="btn sm" data-m="retry" data-i="${i}">ลองใหม่</button>` : ''}</div>`).join('')}</div>
   <div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn pri" data-m="close">ปิด</button></div>`, {
    noFocus: true,
    acts: {
      async keep(el) { const x = log[+el.dataset.i]; el.disabled = true; await invHold({ ...x.inv, isInv: true }, 'ระบบคิดว่าไม่ใช่ใบกำกับภาษี โปรดตรวจ'); x.inv.urls.forEach(u => URL.revokeObjectURL(u)); x.k = 'held'; el.replaceWith(Object.assign(document.createElement('span'), { className: 'chip warn', textContent: 'เก็บไว้รอตรวจสอบแล้ว' })); flush(); render(); },
      retry(el) { const x = log[+el.dataset.i]; closeModal(); handleInvoiceFiles([x.f]); },
    },
    onClose: done,
  }, true);
}
// What the user typed over the reading: the number as given; a seller name they fixed is remembered (sc) for that seller's tax ID.
function invEdit(inv, r) { inv.no = r.no; if (r.sc) { inv.seller = r.seller; inv.sc = 1; } else if (!r.seller) inv.seller = ''; }
// One document the system is not sure about: show what was read and the entries with the same amount; the user picks.
// Resolves {t, total} with the chosen entry, or {t: null, total} when kept for later.
function invAsk(inv, why, i, n, keepLabel = 'เก็บไว้ตรวจทีหลัง') {
  return new Promise(res => {
    let total = inv.total > 0 ? inv.total : 0, done = false, ed = { no: inv.no || '', seller: inv.seller || '' };
    const edits = () => ({ no: ed.no.trim(), seller: ed.seller.trim(), sc: ed.seller.trim() !== (inv.seller || '') && !!ed.seller.trim() });
    const list = () => { const c = invoiceCands(total, inv.date); return c.length ? c.map(x => `<label class="cand"><input type="radio" name="iv" value="${x.t.id}" ${c.length === 1 && !x.has ? 'checked' : ''}><div><b>${dL(x.t.d)} · ${esc(catName(x.t.c))} · ${f2(x.t.a)}</b> <span class="chip ok">ยอดตรง</span>${inv.date && x.dd ? ` <span class="chip ${x.dd > 10 ? 'warn' : 'mute'}">ห่าง ${x.dd} วัน</span>` : ''}${x.has ? ' <span class="chip warn">มีใบกำกับแล้ว</span>' : ''}
      <div class="note">${[esc(x.t.n || ''), (x.t.s || []).length ? 'มีสลิป ' + x.t.s.length + ' ใบ' : 'ยังไม่มีสลิป'].filter(Boolean).join(' · ')}</div></div></label>`).join('')
      : `<div class="empty" style="padding:12px 0">${total > 0 ? `ไม่มีรายการจ่ายยอด ${f2(total)} ${inv.date ? 'ในช่วงวันที่ของเอกสาร' : 'ใน 6 เดือนที่ผ่านมา'} · ถ้ายอดที่อ่านได้ผิด แก้ในช่องด้านบน` : 'กรอกยอดรวมของเอกสารเพื่อหารายการ'}</div>`; };
    openModal(`<h2>${ic('doc')} ใบกำกับภาษีนี้เป็นของรายการไหน${n > 1 ? ` <span class="sub" style="font-weight:400">(${i} จาก ${n})</span>` : ''}</h2>
     <div class="alert warn">${ic('warn')}<div><b>${esc(why)}</b></div></div>
     <div class="row" style="align-items:flex-start;flex-wrap:nowrap">${inv.urls[0] ? `<img src="${inv.urls[0]}" alt="ใบกำกับภาษี" style="width:clamp(84px,26vw,130px);flex:none;border-radius:8px;border:1px solid var(--line);cursor:zoom-in;background:#fff" data-m="zoom">` : ''}
      <div class="kv" style="flex:1;grid-template-columns:auto 1fr;min-width:0;align-items:center">${inv.name ? `<span>ไฟล์</span><b style="overflow-wrap:anywhere">${esc(inv.name)}</b>` : ''}<span>ประเภท</span><b>${inv.short ? 'ใบกำกับภาษีอย่างย่อ' : 'ใบกำกับภาษี'}</b><span>วันที่</span><b>${inv.date ? dL(inv.date) : 'อ่านไม่ได้'}</b>${inv.vat ? `<span>ภาษีมูลค่าเพิ่ม</span><b class="num">${f2(inv.vat)}</b>` : ''}</div></div>
     <div class="ivf"><label>เลขที่<input class="field" id="iv-no" value="${esc(inv.no || '')}" placeholder="ไม่พบเลขที่"></label><label>ผู้ขาย<input class="field" id="iv-sel" value="${esc(inv.seller || '')}" placeholder="ไม่พบชื่อผู้ขาย"></label><label>ยอดรวมทั้งสิ้น<input class="field num" id="iv-amt" inputmode="decimal" value="${total ? total.toFixed(2) : ''}"></label></div>
     <div class="note">ถ้าระบบอ่านยอด เลขที่ หรือชื่อผู้ขายผิด แก้ได้เลย ชื่อผู้ขายที่แก้แล้วระบบจะจำไว้ใช้กับใบกำกับใบต่อไปของผู้ขายรายนี้</div>
     <div class="sub" style="margin:10px 0 6px">รายการจ่ายที่ยอดตรงกัน (ใกล้วันที่ในเอกสารอยู่บนสุด)</div>
     <div class="form" id="iv-list" style="max-height:34vh;overflow:auto;flex:none">${list()}</div>
     <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">${keepLabel}</button><button class="btn pri" data-m="ok" data-w>แนบกับรายการที่เลือก</button></div>`, {
      noFocus: true,
      acts: {
        zoom() { viewer(inv.urls.map((url, k) => ({ url, cap: inv.urls.length > 1 ? `หน้า ${k + 1} จาก ${inv.urls.length}` : '' })), 0, { alt: 'ใบกำกับภาษี', file: 'tax-invoice' }); },
        ok() {
          const pick = $('input[name=iv]:checked', layer), err = m => { $('#m-err').textContent = m; };
          if (!pick) return err(`เลือกรายการก่อน หรือกด “${keepLabel}”`); const t = view().byId.get(pick.value); if (!t) return err('ไม่พบรายการนี้แล้ว');
          if (!sameAmt(t.a, total)) return err('ยอดต้องตรงกับรายการ');
          done = true; const e = edits(); closeModal(); res({ t, total, ...e });
        },
      },
      onInput(el) { if (el.id === 'iv-no') ed.no = el.value; if (el.id === 'iv-sel') ed.seller = el.value; if (el.id === 'iv-amt') { const v = parseAmount(el.value); total = v > 0 ? v : 0; $('#iv-list').innerHTML = list(); } },
      onClose() { if (!done) res({ t: null, total, ...edits() }); },
    }, true);
  });
}
// A held invoice, from the review card: choose its entry now (an entry with that amount may have been added since).
async function invPoolPick(pid) {
  const p = invPool().find(x => x.id === pid); if (!p) return; const head = p.v.find(r => !r.g) || p.v[0];
  const urls = await Promise.all(p.v.map(r => slipUrl(r).catch(() => '')));
  const r = await invAsk({ urls: urls.filter(Boolean), total: p.a, date: head.dt || '', no: head.no, seller: head.sel, vat: 0 }, p.r || 'รอตรวจสอบ', 1, 1, 'ปิด');
  const fix = x => { const y = { ...x, amt: r.total }; if (r.no) y.no = r.no; else delete y.no; if (r.sc) { y.sel = r.seller; y.sc = 1; } else if (!r.seller) delete y.sel; return y; };
  if (!r.t) { if (r.no !== (head.no || '') || r.sc) putTx({ id: p.id, v: p.v.map(x => x.g ? x : fix(x)), n: [r.seller, r.no ? 'เลขที่ ' + r.no : ''].filter(Boolean).join(' · ') }); return; } // what was typed is kept even when closed
  const cur = view().byId.get(r.t.id);
  putTx({ id: cur.id, v: [...(cur.v || []), ...p.v.map(x => x.g ? x : fix(x))] }); delTx(p.id); toast('แนบใบกำกับภาษีกับรายการแล้ว'); flush();
}
// Delete a held invoice straight from its row (one confirm, no need to open it first).
async function invPoolDel(pid) {
  if (perm.readOnly) return toast('บัญชีนี้ดูได้อย่างเดียว');
  const p = invPool().find(x => x.id === pid); if (!p) return;
  if (!(await confirmModal(`${ic('warn')} ลบใบกำกับภาษีที่รอตรวจสอบ`, `${dL(p.d)} · ${f2(p.a)}${p.n ? ' · ' + esc(p.n) : ''}<br><br>รูปของใบนี้จะถูกลบออกจากระบบ ไม่มีผลกับรายการรับ-จ่ายและยอดคงเหลือ`, 'ลบ'))) return;
  delTx(p.id); toast('ลบใบกำกับที่รอตรวจสอบแล้ว'); flush(); render();
}
async function invPoolView(pid) {
  const p = invPool().find(x => x.id === pid); if (!p) return; const head = p.v.find(r => !r.g) || p.v[0];
  const urls = await Promise.all(p.v.map(r => slipUrl(r).catch(() => '')));
  viewer(p.v.map((r, k) => ({ url: urls[k], cap: invCap(head, k, p.v.length) })), 0, { alt: 'ใบกำกับภาษี', file: 'tax-invoice', delLabel: 'ลบใบนี้ทิ้ง', onDelete: () => { delTx(p.id); toast('ลบใบกำกับที่รอตรวจสอบแล้ว'); flush(); } });
}
// From one entry's own buttons: the user already chose the entry, so only a doubt about the document is asked.
async function invAttachFiles(id, files) {
  let n = 0;
  for (const f of [...files].filter(f => f.type.startsWith('image/') || isPdf(f))) {
    toast('กำลังอ่านเอกสาร…', 120000); let inv;
    try { inv = await readInvoice(f); } catch (e) { toast('อ่านไฟล์ ' + f.name + ' ไม่สำเร็จ: ' + (e.message || e), 5000); continue; }
    const t = view().byId.get(id); if (!t) return; const other = findInvoice(inv.hash);
    if (other) { toast(other.id === id ? 'ใบกำกับนี้แนบกับรายการนี้อยู่แล้ว' : `ใบกำกับนี้แนบอยู่กับรายการ ${dL(other.d)} · ${catName(other.c)} · ${f2(other.a)} แล้ว`, 5000); continue; }
    $('#toast').hidden = true;
    const doubts = [!inv.isInv && 'ไม่พบคำว่า “ใบกำกับภาษี” ในเอกสารนี้', !(inv.total > 0) ? 'อ่านยอดรวมในเอกสารไม่ได้' : !sameAmt(inv.total, t.a) && `ยอดในเอกสาร ${f2(inv.total)} ไม่ตรงกับยอดรายการ ${f2(t.a)}`].filter(Boolean);
    if (doubts.length && !(await confirmModal(`${ic('warn')} ตรวจก่อนแนบ`, `<img src="${inv.urls[0]}" alt="ใบกำกับภาษี" style="width:110px;float:right;margin:0 0 8px 10px;border-radius:8px;border:1px solid var(--line);background:#fff">${doubts.join('<br>')}<br><br>รายการ: ${dL(t.d)} · ${esc(catName(t.c))} · ${f2(t.a)}`, 'แนบต่อ'))) { inv.urls.forEach(u => URL.revokeObjectURL(u)); continue; }
    await invAttach(view().byId.get(id), inv); inv.urls.forEach(u => URL.revokeObjectURL(u)); n++;
  }
  if (n) { toast(n > 1 ? `แนบใบกำกับภาษีแล้ว ${n} ใบ` : 'แนบใบกำกับภาษีแล้ว'); flush(); } else if (!M) $('#toast').hidden = true;
}

// ---------- slip batch ----------
function redecide() {
  for (const s of S.slips) if (s.choice?.kind === 'new' && s.type === 'o' && isClosed(s.date)) delete s.choice; // an old answer that the lock no longer allows
  decideAll(S.slips); // all waiting slips are matched together, strongest evidence first
  persistQueue();
}
// Rows still waiting (not saved yet) survive closing the app: kept on this device until reviewed or cleared.
const persistQueue = debounce(() => { idbSet('kv', 'reviewQueue', S.slips.map(s => { const { url, dec, res, fresh, ...rest } = s; return rest; })).catch(() => { }); }, 600);
async function loadQueue() {
  const q = await idbGet('kv', 'reviewQueue').catch(() => null); if (!q || !q.length) return;
  S.slips = q.filter(s => s.blob).map(s => ({ ...s, url: URL.createObjectURL(s.blob) }));
  S.slips.forEach(s => { if (!s.fastDup && !s.catManual) categorize(s); }); redecide();
}
// A memo edited into several amounts ("ems 37 ตีกลับ 72") becomes several rows on the spot.
function resplit(s) {
  if (s.split) return false; const rows = splitSlip(s); if (rows.length < 2) return false;
  rows.forEach(r => { categorize(r); r.acctAsk = s.acctAsk; }); S.slips.splice(S.slips.indexOf(s), 1, ...rows); return true;
}
// ---------- slips from Google Drive ----------
// The phone puts every new slip into a Google Drive folder (tools/drive-inbox.gs serves it). Whenever the app is open
// it takes the waiting pictures, reads and saves them like an upload. Each picture is handed to one device only.
let driveRun = null;
const driveCfg = () => { const d = DB.settings.drive || {}; return d.url && d.key ? d : null; };
// This device's claim tag. When Google loses the answer to "list", the pictures already sit in "กำลังอ่าน" marked
// with this tag, and the next "list" from this device gets them back at once instead of after the 10-minute hand-back.
const driveClaim = (() => { try { let c = localStorage.getItem('pc2nk:driveClaim'); if (!c) { c = Math.random().toString(36).slice(2, 12); localStorage.setItem('pc2nk:driveClaim', c); } return c; } catch { return Math.random().toString(36).slice(2, 12); } })();
// Google's script link sometimes never answers. Give up after 40 s and try once more, so the app never waits forever.
// A "list" that was cut off leaves its pictures in "กำลังอ่าน"; the script hands them back after 30 minutes.
async function driveCall(params, cfg = driveCfg(), tries = 2) {
  const u = new URL(cfg.url); u.searchParams.set('key', cfg.key); for (const k in params) u.searchParams.set(k, params[k]);
  let r;
  for (let i = 1; ; i++) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 40_000);
    try { r = await fetch(u, { redirect: 'follow', signal: ac.signal }); break; }
    catch (e) { if (e.name !== 'AbortError') throw e; if (i >= tries) throw new Error('Google Drive ไม่ตอบ (รอเกิน 40 วินาที) ลองกดอีกครั้ง'); }
    finally { clearTimeout(t); }
  }
  if (!r.ok) throw new Error('Google Drive ตอบกลับ ' + r.status);
  const j = await r.json().catch(() => { throw new Error('ลิงก์ไม่ใช่สคริปต์รับสลิป (ตรวจว่า Deploy เป็น Web app และ Who has access: Anyone)'); });
  if (j.error) throw new Error(j.error); return j;
}
function driveSync(manual = false) {
  if (driveRun) { if (manual) toast(S.driveNote ? S.driveNote + ' · ดูความคืบหน้าที่หน้าอัปโหลดสลิป' : 'กำลังดึงสลิปจาก Google Drive อยู่', 4500); return driveRun; }
  const cfg = driveCfg(), why = !cfg ? 'ยังไม่ได้ตั้งลิงก์และรหัสลับ' : perm.readOnly ? 'บัญชีนี้ดูได้อย่างเดียว' : !DB.settings.accounts.length ? 'ยังไม่ได้ตั้งบัญชี 2NK (อัปโหลดสลิปเองสักครั้ง ระบบจะให้เลือก)' : S.busy ? 'กำลังอ่านสลิปชุดอื่นอยู่ รอให้เสร็จก่อน' : '';
  if (why) { if (manual) toast('ยังดึงสลิปจาก Google Drive ไม่ได้: ' + why, 6000); else if (cfg && !S.busy && bgDevice()) postBg({ n: 0, b: BUILD, hl: /Headless/i.test(navigator.userAgent || ''), err: why }); return Promise.resolve(); }
  if (!manual && document.hidden && !bgDevice()) return Promise.resolve(); // a hidden window works only on a computer set to run in the background
  if (manual) toast('กำลังดูสลิปใหม่ใน Google Drive…', 3000);
  return (driveRun = (async () => {
    let total = 0;
    try {
      for (let round = 0; round < 25; round++) { // 25 × 8 pictures per visit at most; the rest waits for the next one
        const r = await driveCall({ action: 'list', claim: driveClaim }); if (!r.files?.length) break;
        const files = r.files.map(x => { const b = Uint8Array.from(atob(x.data), c => c.charCodeAt(0)); const f = new File([b], x.name, { type: x.type || 'image/jpeg' }); f.driveId = x.id; return f; });
        S.driveNote = `กำลังอ่านสลิปจาก Google Drive ${files.length + (r.more || 0)} ใบ`; total += files.length;
        if (manual && round === 0) toast(S.driveNote + ' · ดูความคืบหน้าที่หน้าอัปโหลดสลิป', 5000);
        await handleSlipFiles(files, true);
        const bad = files.filter(f => f.bad).map(f => f.driveId), ok = files.filter(f => !f.bad).map(f => f.driveId);
        if (ok.length) await driveCall({ action: 'done', ids: ok.join(',') });
        if (bad.length) await driveCall({ action: 'bad', ids: bad.join(',') });
        if (!r.more) break;
      }
      S.driveNote = ''; S.driveAt = Date.now(); S.driveErr = '';
      if (!manual && bgDevice()) postBg({ n: total, b: BUILD, hl: /Headless/i.test(navigator.userAgent || '') });
      if (manual) toast(total ? `อ่านสลิปจาก Google Drive ${total} ใบแล้ว · ใบที่ซ้ำกับรายการเดิมข้ามให้` : 'ไม่มีสลิปใหม่ใน Google Drive', 5000);
    } catch (e) { S.driveNote = ''; S.driveErr = e.message; if (!manual && bgDevice()) postBg({ n: total, b: BUILD, hl: /Headless/i.test(navigator.userAgent || ''), err: e.message }); if (manual) toast('ดึงสลิปจาก Google Drive ไม่สำเร็จ: ' + e.message, 6000); }
    finally { driveRun = null; render(); }
  })());
}
setInterval(() => driveSync(), 5 * 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (S.driveAt || 0) > 60_000) driveSync(); });

// ---------- storage ----------
// Twice a day each device asks how full the data repo (GitHub) and the slip folder's Google account are.
// GitHub: keep the repo under 1 GB (its advice), never over 5 GB. Google Drive: the account's quota (Gmail shares it).
const USAGE_KEY = 'pc2nk:usage';
S.usage = (() => { try { return JSON.parse(localStorage.getItem(USAGE_KEY)) || {}; } catch { return {}; } })();
async function checkUsage(force = false) {
  if (!S.session) return;
  if (!force && Date.now() - (S.usage.at || 0) < 12 * 3600_000) return usagePop();
  const u = { at: Date.now(), gh: S.usage.gh ?? null, drive: S.usage.drive ?? null };
  try { const b = await storeMod.repoBytes(); if (b != null) u.gh = b; } catch { }
  try { if (driveCfg()) { const r = await driveCall({ action: 'count' }); if (r.used != null) { u.drive = { used: r.used, limit: r.limit || 0 }; u.driveErr = ''; } else u.driveErr = 'สคริปต์ยังเป็นเวอร์ชันเก่า (ตอน Deploy ต้องเลือก Version: New version ในรายการเดิม)'; } } catch (e) { u.driveErr = e.message; }
  S.usage = u; try { localStorage.setItem(USAGE_KEY, JSON.stringify(u)); } catch { }
  render(); usagePop();
}
// A pop-up so nobody misses it: "getting full" once every 3 days, "full" once a day, per device.
// Waits (retries in a minute) while another pop-up or slip reading is on screen.
const POP_KEY = 'pc2nk:usagePop';
function usagePop() {
  if (S.session?.role === 'viewer') return;
  let seen = {}; try { seen = JSON.parse(localStorage.getItem(POP_KEY)) || {}; } catch { }
  const due = usage().filter(x => x.lv && Date.now() - (seen[x.k + x.lv] || 0) > (x.lv === 2 ? 1 : 3) * 86400_000);
  if (!due.length) return;
  if (M || layer.innerHTML || S.busy) { setTimeout(usagePop, 60_000); return; }
  const bad = due.some(x => x.lv === 2);
  openModal(`<h2>${ic('warn')} พื้นที่เก็บข้อมูล${bad ? 'เต็มแล้ว' : 'ใกล้เต็ม'}</h2>${due.map(x => `<div class="alert${x.lv === 1 ? ' warn' : ''}" style="margin-top:10px">${ic('warn')}<div><b>${x.name}</b><div class="sub num">${x.line}</div><div class="sub" style="margin-top:4px">${x.fix}</div></div></div>`).join('')}
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-m="close">รับทราบ</button><button class="btn pri" data-m="set">ดูพื้นที่</button></div>`,
    { noFocus: true, acts: { set() { closeModal(); S.page = 'set'; requestAnim(); render(); $('#main').scrollTop = 0; } } });
  due.forEach(x => seen[x.k + x.lv] = Date.now()); try { localStorage.setItem(POP_KEY, JSON.stringify(seen)); } catch { }
}

// ---------- hands-off saving ----------
// Once the company account is known, nothing waits for a "save" press: what the system is sure of is saved straight away.
// A row it is unsure of is still stored, never left on this device: saved with a "ต้องตรวจสอบ" flag when only its
// category is in doubt, otherwise kept in "สลิปรอตรวจสอบ" (no effect on the balance). Both are synced, so whoever opens
// the app on any device sees them on the home page.
const recOf = (s, p) => { const memo = s.split ? s.split.memo : s.memo, tot = s.split ? s.split.total : 0;
  return { id: s.imgId, ref: s.ref, h: s.hash, at: s.time && !s.dateGuess ? s.date + ' ' + s.time : '', amt: s.amount > 0 ? s.amount : 0, p, ...(s.split ? { sp: s.split.n } : {}), ...(memo ? { m: memo } : {}), ...(tot ? { tot } : {}) }; };
function holdWhy(s) {
  const k = s.choice?.kind || s.dec?.kind;
  if (s.acctAsk) return 'ไม่แน่ใจว่าโอนจากบัญชี 2NK' + (s.acct ? ' (อ่านได้ ' + s.acct + ')' : ' (อ่านเลขบัญชีไม่ได้)') + ' ถ้าไม่ใช่ ลบสลิปนี้ทิ้ง';
  if (s.dateGuess) return (s.problems.find(p => p.includes('วันที่')) || 'อ่านวันที่ไม่ได้') + ' ตรวจวันที่ก่อนลงรายการ';
  if (!s.choice && k === 'ask') return s.dec.why || 'ไม่แน่ใจว่าเป็นรายการใหม่หรือของรายการเดิม';
  if (!(s.amount > 0)) return 'อ่านยอดเงินไม่ได้ ดูยอดจากรูปแล้วกรอกเอง';
  if (k === 'new' && s.type === 'o' && isClosed(s.date)) return 'อยู่ในช่วงที่ปิดยอดแล้ว ต้องแนบกับรายการเดิม';
  return 'ไม่แน่ใจหมวด: ' + (s.res?.why || (s.memo ? 'โน้ตไม่ตรงกับหมวดใด' : 'อ่านโน้ตไม่ได้'));
}
const onlyCatDoubt = s => (s.choice?.kind || s.dec?.kind) === 'new' && !s.acctAsk && !s.dateGuess && s.amount > 0 && !!s.cat && !!s.date && !(s.type === 'o' && isClosed(s.date));
const autoOn = () => !perm.readOnly && DB.settings.accounts.length > 0;
let committing = false;
async function autoCommit() {
  if (!autoOn() || S.busy || committing || !S.slips.length) return;
  committing = true; try { await commitNow(); } finally { committing = false; }
}
async function commitNow() {
  redecide();
  const mine = new Set(S.slips), done = new Set(); // only these rows are cleared afterwards: rows read meanwhile stay
  const hold = S.slips.filter(s => slipState(s) === 'hold'), before = pool();
  const waiting = s => before.some(p => (s.hash && p.s[0].h === s.hash) || (s.ref && p.s[0].ref === s.ref));
  const r = await saveSlips(true); if (!r) return;
  try {
    const paths = new Map(), img = async s => { if (!paths.has(s.imgId)) paths.set(s.imgId, await addSlipBlob(s.imgId, s.blob, ym(s.date))); return paths.get(s.imgId); };
    for (const s of hold) {
      if (waiting(s)) { r.skip++; done.add(s); continue; } // this slip already waits for review
      const why = holdWhy(s), rec = recOf(s, await img(s));
      if (onlyCatDoubt(s)) r.flag.push(putTx({ d: s.date, a: s.amount, c: s.cat, n: s.memo, t: s.type, s: [rec], src: 'slip', r: why }).id);
      else { addPool(rec, { d: s.date, a: s.amount > 0 ? s.amount : 0, n: s.memo, why, c: s.cat || '', t: s.type }); r.pool++; }
      done.add(s);
    }
  } catch (e) { fail(e); for (const s of hold) if (!done.has(s)) mine.delete(s); } // a row that failed stays on this device and is tried again
  const keep = S.slips.filter(s => !mine.has(s)), urls = new Set(keep.map(s => s.url));
  S.slips.forEach(s => { if (mine.has(s) && !urls.has(s.url)) URL.revokeObjectURL(s.url); }); S.slips = keep; S.slipShow = 30; S.slipTab = null;
  S.auto = { at: Date.now(), ...r }; persistQueue(); render(); flush();
  const doubt = r.flag.length + r.pool;
  toast(`บันทึกให้แล้ว ${r.saved.length + r.att} รายการ${doubt ? ` · ไม่แน่ใจ ${doubt} รายการ รอตรวจสอบ` : ''}${r.skip ? ' · ข้ามสลิปที่เคยบันทึก ' + r.skip : ''}`, 6500);
}
const fileQueue = [];
async function handleSlipFiles(files, bg = false) { // bg: pulled from Google Drive, so the screen stays where the user is
  // A PDF is a document (to the invoice reader), unless it is a bank's one-page e-slip: then its page is read as a slip.
  const pdfs = bg ? [] : [...files].filter(isPdf), docs = [], asSlip = [];
  for (const f of pdfs) { try { const img = await pdfSlip(f); (img ? asSlip : docs).push(img || f); } catch (e) { console.error(e); docs.push(f); } }
  if (docs.length) handleInvoiceFiles(docs);
  files = [...[...files].filter(f => f.type.startsWith('image/')), ...asSlip]; if (!files.length) return;
  if (perm.readOnly) return toast('บัญชีนี้ดูได้อย่างเดียว');
  if (!view().cats.some(c => c.type === 'out')) return toast('ยังไม่มีหมวดรายจ่าย เพิ่มหมวดหรือนำเข้า Excel ก่อน');
  fileQueue.push(...files);
  if (!bg) S.page = 'slip';
  // A batch is already running: join it, and resolve only when these files are read and saved too
  // (Google Drive marks a picture "read" when this resolves, so it must never resolve early).
  if (batchRun) { if (S.busy) S.busy.total += files.length; render(); return batchRun; }
  return (batchRun = (async () => { try { while (fileQueue.length && !perm.readOnly) await readBatch(); } finally { batchRun = null; } })());
}
let batchRun = null;
async function readBatch() {
  const par = Math.min(readerCount(), fileQueue.length);
  S.busy = { done: 0, total: fileQueue.length, par }; S.slipTab = null; render();
  // While reading, only the progress moves; the slips are shown when every one of them has been read.
  const tick = () => { const p = Math.floor(S.busy.done / S.busy.total * 100), bar = $('#slip-busy .prog i'); if (!bar) return; bar.style.width = p + '%'; $('#slip-pct').textContent = p + '%'; $('#slip-count').textContent = `อ่านแล้ว ${S.busy.done} จาก ${S.busy.total} ใบ`; };
  const one = async f => {
    try {
      const slip = await processFile(f, null, DB.settings.accounts);
      if (slip.fastDup) S.slips.push(slip);
      else if (looksInvoice(slip.text) && !/สำเร็จ|successful/i.test(slip.text)) { URL.revokeObjectURL(slip.url); invFiles.push(f.pdf || f); } // a tax invoice dropped among the slips (it has an amount and a date too, so it can look like a slip)
      else if (slip.notSlip) drop(slip, 'notslip');
      else { for (const row of splitSlip(slip)) { categorize(row); row.fresh = true; S.slips.push(row); } if (DB.settings.accounts.length) sortByAccount(); }
    } catch (e) { f.bad = true; toast('อ่านไฟล์ ' + f.name + ' ไม่สำเร็จ: ' + e.message, 5000); }
    S.busy.done++;
    try { tick(); } catch (e) { console.error(e); } // one bad picture must never stall the rest of the batch
  };
  const invFiles = [];
  try { await Promise.all(Array.from({ length: par }, async () => { while (fileQueue.length) await one(fileQueue.shift()); })); }
  finally { S.busy = null; }
  if (invFiles.length) handleInvoiceFiles(invFiles);
  if (!DB.settings.accounts.length && S.slips.some(s => s.fresh)) { redecide(); render(); return accountPicker(); }
  sortByAccount(); redecide(); render();
  if (autoOn()) return autoCommit();
  const h = S.slips.filter(s => slipState(s) === 'hold').length, ok = S.slips.filter(s => slipState(s) === 'ready').length;
  toast(`อ่านครบแล้ว · มั่นใจ ${ok} รายการ${h ? ` · ต้องตรวจสอบ ${h} รายการ` : ''}`, 6000);
}
// Keep only slips paid from the company's account. Slips from any other account are dropped on the spot:
// their image is released and nothing about them is stored.
function drop(s, why) { const d = S.dropped ||= { items: [] }; s.dropWhy = why; d.items.push(s); }
function clearDropped() { for (const s of S.dropped?.items || []) if (!S.slips.some(x => x.url === s.url)) URL.revokeObjectURL(s.url); S.dropped = null; S.dropShow = false; }
function restoreDropped(id) {
  const d = S.dropped, s = d?.items.find(x => x.id === id); if (!s) return;
  d.items = d.items.filter(x => x !== s); if (!d.items.length) S.dropped = null;
  s.acctAsk = false; s.fresh = false; s.notSlip = false; s.kept = true;
  for (const row of (s.res === undefined ? splitSlip(s) : [s])) { if (row.res === undefined) categorize(row); row.kept = true; S.slips.push(row); }
  redecide();
}
function sortByAccount() {
  const acc = DB.settings.accounts; if (!acc.length) return;
  S.slips = S.slips.filter(s => {
    if (!s.fresh) return true; s.fresh = false;
    const st = accountStatus(s, acc);
    if (st === 'other') { drop(s, 'other'); return false; }
    if (st === 'in') { drop(s, 'in'); return false; }   // โอนเข้าบัญชีบริษัท: เจ้าของคีย์รับเงินเอง
    s.acctAsk = st === 'unsure'; return true;
  });
}
function accountPicker() {
  const groups = new Map();
  for (const s of S.slips.filter(x => x.fresh)) { const k = s.acct || ''; if (!groups.has(k)) groups.set(k, { d: k, n: s.acctName, c: 0, url: s.url }); groups.get(k).c++; }
  const list = [...groups.values()].filter(g => g.d).sort((a, b) => b.c - a.c), unread = groups.get('')?.c || 0;
  openModal(`<h2>เลือกบัญชีของ 2NK</h2><div class="sub">สลิปชุดนี้มาจาก ${list.length} บัญชีผู้โอน เลือกบัญชีที่ใช้จ่ายสำหรับ 2NK ระบบจะจำไว้ ครั้งต่อไปจะคัดให้เอง สลิปจากบัญชีอื่นจะถูกทิ้ง ไม่บันทึกเข้าระบบ</div>
   <div class="form">${list.map((g, i) => `<label class="cand"><input type="radio" name="acct" value="${esc(g.d)}" ${list.length === 1 && i === 0 ? 'checked' : ''}><img src="${g.url}" alt="" style="width:44px;height:60px;object-fit:cover;border-radius:6px;border:1px solid var(--line)"><div><b>บัญชีลงท้าย ${esc(g.d)}</b><div class="note">${esc(g.n || 'อ่านชื่อผู้โอนไม่ได้')} · ${g.c} ใบ</div></div></label>`).join('') || '<div class="alert warn">' + ic('warn') + '<div>อ่านเลขบัญชีผู้โอนจากสลิปชุดนี้ไม่ได้เลย</div></div>'}
    <label class="cand"><input type="radio" name="acct" value=""><div><b>ยังไม่ตั้งตอนนี้</b><div class="note">เก็บทุกใบไว้ตรวจเอง ตั้งบัญชีทีหลังได้ในหน้าตั้งค่า</div></div></label></div>
   ${unread ? `<div class="sub">มี ${unread} ใบที่อ่านเลขบัญชีไม่ได้ ระบบจะถามทีละใบก่อนบันทึก</div>` : ''}
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn pri" data-m="ok">ยืนยัน</button></div>`, {
    noFocus: true, onClose() { S.slips.forEach(s => { s.fresh = false; }); redecide(); render(); autoCommit(); },
    acts: { ok() {
      const el = $('input[name=acct]:checked', layer); if (!el) { $('#m-err').textContent = 'เลือกหนึ่งข้อ'; return; }
      if (el.value) { const g = groups.get(el.value); setSettings({ accounts: [{ d: g.d, n: g.n || '' }] }); sortByAccount(); }
      closeModal(); if (S.dropped?.items.length) toast(`คัดออก ${S.dropped.items.length} รูป กดดูรูปที่คัดออกเพื่อตรวจได้`, 5000);
    } },
  });
}
function acctAskModal(slip, after) {
  const a = DB.settings.accounts[0];
  openModal(`<h2>${ic('warn')} ไม่แน่ใจบัญชีผู้โอน</h2><div class="alert warn">${ic('warn')}<div><b>${slip.acct ? 'เลขบัญชีในสลิปอ่านได้ ' + esc(slip.acct) + ' ใกล้เคียงกับบัญชี 2NK (' + esc(a.d) + ')' : 'อ่านเลขบัญชีผู้โอนจากสลิปนี้ไม่ได้'}</b><span class="sub">ดูรูปแล้วเลือกว่าสลิปนี้โอนจากบัญชี 2NK หรือไม่</span></div></div>
   <img src="${slip.url}" alt="สลิป" style="max-height:46vh;object-fit:contain;border-radius:8px;border:1px solid var(--line);cursor:zoom-in" data-m="zoom" data-v="${slip.url}">
   <div class="row" style="justify-content:flex-end"><button class="btn" data-m="no">ไม่ใช่ ทิ้งใบนี้</button><button class="btn pri" data-m="yes">ใช่ บัญชี 2NK</button></div>`, {
    noFocus: true, acts: {
      zoom(el) { viewer([el.dataset.v]); },
      yes() { slip.acctAsk = false; closeModal(); render(); after?.(); },
      no() { drop(slip, 'other'); S.slips = S.slips.filter(x => x !== slip); closeModal(); redecide(); render(); after?.(); },
    },
  }, true);
}
function memoAskModal(slip, after) {
  const sug = match(slip.memo, slip.amount, slip.type);
  openModal(`<h2>${ic('warn')} ไม่แน่ใจโน้ตของสลิปนี้</h2><div class="alert warn">${ic('warn')}<div><b>${slip.memo ? 'ระบบไม่แน่ใจว่าโน้ตนี้ควรอยู่หมวดไหน' : 'อ่านโน้ตจากสลิปนี้ไม่ได้'}</b><span class="sub">ตรวจโน้ตและเลือกหมวดก่อนบันทึก ระบบจะจำไว้ใช้กับโน้ตแบบนี้ครั้งหน้า</span></div></div>
   <div class="row" style="align-items:flex-start;flex-wrap:nowrap"><img src="${slip.url}" alt="สลิป" style="width:110px;border-radius:8px;border:1px solid var(--line);cursor:zoom-in" data-m="zoom" data-v="${slip.url}">
    <div class="form" style="flex:1"><div class="kv"><span>วันที่</span><b>${dL(slip.date)}</b><span>ยอดเงิน</span><b class="num">${f2(slip.amount || 0)}</b></div>
     <label>โน้ต (แก้ได้ถ้าระบบอ่านผิด ถ้าสลิปนี้จ่ายหลายรายการ พิมพ์ยอดแยกได้ เช่น ems 37 ตีกลับ 72)<input class="field" id="k-memo" value="${esc(slip.memo)}"></label></div></div>
   <div class="form" id="k-opts">${memoOpts(sug, slip.cat)}</div>
   <label class="form" style="font-size:12px;color:var(--muted)">หรือเลือกหมวดอื่น<select class="field catsel" id="k-cat"><option value="">เลือกหมวด</option>${catOptions('', slip.type)}</select></label>
   <div class="err" id="m-err"></div><div class="row"><button class="btn" data-m="skip">ข้ามใบนี้ ไม่บันทึก</button><span style="flex:1"></span><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="ok">ยืนยัน</button></div>`, {
    noFocus: true,
    onInput(el) { if (el.id === 'k-memo') $('#k-opts').innerHTML = memoOpts(match(el.value, slip.amount, slip.type), ''); },
    onChange(el) { if (el.id === 'k-cat' && el.value) $$('input[name=kc]', layer).forEach(r => { r.checked = false; }); else if (el.name === 'kc') $('#k-cat').value = ''; },
    acts: {
      zoom(el) { viewer([el.dataset.v]); },
      skip() { slip.choice = { kind: 'skip' }; closeModal(); redecide(); render(); after?.(); },
      ok() {
        const c = $('#k-cat').value || $('input[name=kc]:checked', layer)?.value, multi = splitSlip({ ...slip, memo: $('#k-memo').value.trim(), split: undefined }).length > 1;
        if (!c && !multi) { $('#m-err').textContent = 'เลือกหมวดก่อนยืนยัน'; return; }
        slip.memo = $('#k-memo').value.trim();
        if (!resplit(slip)) { slip.cat = c; slip.catManual = true; slip.catOk = true; slip.catScore = 1; }
        closeModal(); redecide(); render(); after?.();
      },
    },
  }, true);
}
const memoOpts = (sug, sel) => sug.map((r, i) => `<label class="cand"><input type="radio" name="kc" value="${r.c}" ${sel ? (sel === r.c ? 'checked' : '') : ''}><div><b>${esc(catName(r.c))}</b> ${confCell(r)}<div class="note">${esc(r.why)}</div></div></label>`).join('') || '<div class="sub">ไม่มีหมวดที่ใกล้เคียง เลือกหมวดจากรายการด้านล่าง</div>';
function askModal(slip, after) {
  const d = decideFor(slip, S.slips);
  const cands = d.cands || []; const cur = slip.choice || (d.kind === 'attach' ? { kind: 'attach', id: d.target.id } : d.twin ? { kind: 'skip' } : null);
  const opt = (val, body, on) => `<label class="cand"><input type="radio" name="ask" value="${val}" ${on ? 'checked' : ''}><div>${body}</div></label>`;
  const relChip = c => { const r = c.rel || relOf(slip, c.t); return r === 'agree' ? ' <span class="chip ok">หมวดตรงกับโน้ต</span>' : r === 'conflict' ? ' <span class="chip bad">โน้ตเป็นคนละหมวด</span>' : ''; };
  openModal(`<h2>${ic('warn')} ตรวจสอบก่อนบันทึก</h2>
   <div class="alert warn">${ic('warn')}<div><b>${d.covered ? 'สลิปย้อนหลัง: ไม่พบรายการที่ยอดตรงกัน' : 'สลิปนี้อาจเป็นรายการที่บันทึกไว้แล้ว'}</b><span class="sub">${esc(d.why || slip.dec?.why || '')}</span></div></div>
   <div class="row" style="align-items:flex-start;flex-wrap:nowrap"><img src="${slip.url}" alt="สลิป" style="width:110px;border-radius:8px;border:1px solid var(--line);cursor:zoom-in" data-m="zoom" data-v="${slip.url}">
    <div class="kv" style="flex:1"><span>วันที่ในสลิป</span><b>${dL(slip.date)}${slip.time ? ' ' + slip.time : ''}</b><span>ยอดเงิน</span><b class="num">${f2(slip.amount)}</b><span>โน้ต</span><b>${esc(slip.memo || '-')}</b></div></div>
   <div class="form">${cands.map(c => opt('a:' + c.t.id, `<b>แนบสลิปเข้ารายการนี้</b> ${c.twin ? '<span class="chip bad">มีสลิปเวลาเดียวกันแล้ว</span>' : c.loose ? `<span class="chip mute">${c.dd ? 'ต่างกัน 1 วัน' : 'วันเดียวกัน'} · ยังมีที่ว่างพอสำหรับยอดนี้</span>` : `<span class="chip ${c.dd === 0 && c.exact ? 'ok' : 'warn'}">${c.sub ? 'รวมอยู่ในยอดนี้ได้' : c.part ? 'ยอดตรงกับยอดย่อย' : 'ยอดตรง'} · ${c.dd === 0 ? 'วันเดียวกัน' : 'ต่างกัน ' + c.dd + ' วัน'}</span>`}${relChip(c)}<div class="note">${dL(c.t.d)} · ${esc(catName(c.t.c))} · ${f2(c.t.a)}${c.t.n ? ' · ' + esc(c.t.n) : ''}${(c.t.s || []).length ? ' · มีสลิปแล้ว ' + c.t.s.length + ' ใบ' : ''}</div>`, cur?.kind === 'attach' && cur.id === c.t.id)).join('')}
    ${d.locked ? `<div class="alert info">${ic('info')}<div><b>ลงเป็นรายการใหม่ไม่ได้ในช่วงนี้</b><span class="sub">ยอดถึงวันที่ ${DB.settings.lockDate ? dL(DB.settings.lockDate) : 'สุดท้ายของ Excel'} ปิดและตรงกับบัญชีจริงแล้ว สลิปย้อนหลังจึงแนบได้อย่างเดียว ถ้ายังไม่รู้ว่ารวมอยู่ในรายการไหน กดยกเลิกเพื่อเก็บไว้ในกลุ่มรอตรวจสอบก่อน · ถ้ารายจ่ายนี้ตกหล่นจาก Excel จริง ให้เลื่อนวันล็อกยอดในหน้าตั้งค่า</span></div></div>` : opt('new', '<b>เป็นคนละรายการ บันทึกเป็นรายการใหม่</b> <span class="chip warn">ยอดคงเหลือจะลดลง ' + f2(slip.amount) + '</span>', cur?.kind === 'new')}${opt('skip', '<b>ข้ามสลิปใบนี้ ไม่บันทึก</b>', cur?.kind === 'skip')}</div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="confirm">ยืนยัน</button></div>`, {
    noFocus: true,
    acts: {
      zoom(el) { viewer([el.dataset.v]); },
      confirm() {
        const v = $('input[name=ask]:checked', layer)?.value; if (!v) { $('#m-err').textContent = 'เลือกหนึ่งข้อก่อนยืนยัน'; return; }
        slip.choice = v.startsWith('a:') ? { kind: 'attach', id: v.slice(2) } : { kind: v };
        // a memo the system could not place at all: remember which category the user put it with
        const t = slip.choice.kind === 'attach' && view().byId.get(slip.choice.id);
        if (t && slip.memo && slip.memo.length >= 3 && !slip.multi && !slip.catManual && !(slip.alts || []).some(g => g.s >= 0.5)) learn(slip.memo, t.c);
        closeModal(); redecide(); render(); after?.();
      },
    },
  }, true);
}
// Saves what is ready. Rows the system is unsure about stay behind in "รอตรวจสอบ" and never block the rest.
async function saveSlips(auto = false) {
  redecide();
  const state = new Map(S.slips.map(s => [s, slipState(s)])), ready = S.slips.filter(s => state.get(s) === 'ready'), nSkip = S.slips.filter(s => state.get(s) === 'off').length;
  if (!auto && !ready.length && !nSkip) return toast('ยังไม่มีรายการที่พร้อมบันทึก กด “ตรวจทีละใบ” ในกลุ่มรอตรวจสอบก่อน', 4500);
  let nNew = 0, nAtt = 0; const paths = new Map(), saved = []; // one stored image per slip, even when it is split into several entries
  try {
    for (const s of ready) {
      const k = s.choice?.kind || s.dec.kind;
      if (!paths.has(s.imgId)) paths.set(s.imgId, await addSlipBlob(s.imgId, s.blob, ym(s.date)));
      // what the slip itself says travels with it: its memo, and its full amount when only part of it counts here
      const memo = s.split ? s.split.memo : s.memo, tot = s.split ? s.split.total : 0;
      const rec = { id: s.imgId, ref: s.ref, h: s.hash, at: s.time ? s.date + ' ' + s.time : '', amt: s.amount, p: paths.get(s.imgId), ...(s.split ? { sp: s.split.n } : {}), ...(memo ? { m: memo } : {}), ...(tot ? { tot } : {}) };
      if (k === 'attach') {
        const t = view().byId.get(s.choice?.id || s.dec.target.id), mine = (t.s || []).find(x => x.id === rec.id);
        // two parts of one slip that land on the same entry are one attachment, not the same picture twice
        const join = x => { const y = { ...x, amt: round2((x.amt || 0) + rec.amt) }; if (y.tot && sameAmt(y.tot, y.amt)) delete y.tot; return y; };
        putTx({ id: t.id, s: mine ? t.s.map(x => x === mine ? join(x) : x) : [...(t.s || []), rec] }); nAtt++;
      }
      else {
        saved.push(putTx({ d: s.date, a: s.amount, c: s.cat, n: s.memo, t: s.type, s: [rec], src: 'slip', r: '' }).id);
        if (s.catManual && s.memo) learn(s.memo, s.cat); nNew++;
      }
      unpool(s.hash, s.ref);
    }
    if (auto) return { saved, att: nAtt, skip: nSkip, flag: [], pool: 0 };
    const keepUrls = new Set(); S.slips.forEach(s => { if (state.get(s) === 'hold') keepUrls.add(s.url); });
    S.slips.forEach(s => { if (state.get(s) !== 'hold' && !keepUrls.has(s.url)) URL.revokeObjectURL(s.url); });
    S.slips = S.slips.filter(s => state.get(s) === 'hold'); S.slipShow = 30; S.slipTab = null;
    if (!S.slips.length) clearDropped();
    redecide(); render(); flush();
    toast(`บันทึกรายการใหม่ ${nNew} · แนบกับรายการเดิม ${nAtt}${nSkip ? ' · ข้ามสลิปซ้ำ ' + nSkip : ''}${S.slips.length ? ' · เหลือรอตรวจสอบ ' + S.slips.length : ''}`, 6000);
  } catch (e) { fail(e); return null; }
}
// Walk through the held rows one at a time; stopping half-way keeps the rest for later.
function reviewNext() {
  S.slipTab = 'hold'; redecide(); render(); // the slip being reviewed has to be on screen
  const s = S.slips.find(x => slipState(x) === 'hold'); if (!s) return toast('ตรวจครบแล้ว กดบันทึกได้เลย');
  const k = s.choice?.kind || s.dec.kind;
  if (s.acctAsk) return acctAskModal(s, reviewNext);
  if (s.dateGuess) { toast('อ่านวันที่ของสลิปนี้ไม่ได้: แก้วันที่ หรือกด “ยืนยันวันที่นี้”', 5000); return $(`[data-slip="${s.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  if (!s.choice && k === 'ask') return askModal(s, reviewNext);
  if (k === 'new' && !s.catOk && s.amount > 0) return memoAskModal(s, reviewNext);
  toast('รายการนี้ยังไม่ครบ: กรอกยอดเงิน วันที่ และหมวด', 4500); $(`[data-slip="${s.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---------- other dialogs ----------
function newCycleModal() {
  const v = view(), real = v.cycles.filter(c => !c.pre), cur = real[real.length - 1], s = DB.settings;
  openModal(`<h2>เบิกรอบใหม่${cur ? ' (รอบที่ ' + (cur.no + 1) + ')' : ''}</h2><div class="sub">${cur ? `ระบบจะปิดรอบที่ ${cur.no} และยกยอดคงเหลือ ${fmt(v.balance, 2)} ไปรอบใหม่ ใบเบิกของรอบที่ ${cur.no} จะพร้อมพิมพ์ทันที` : 'เริ่มรอบแรกของระบบ'}</div>
   <div class="form"><div class="two"><label>วันที่เบิก<input class="field" type="date" id="n-date" value="${today()}"></label><label>เวลาที่เบิก<input class="field" type="time" id="n-time" value="${new Date().toTimeString().slice(0, 5)}"></label><label>ยอดที่เบิก<input class="field num" id="n-amt" inputmode="decimal" value="${cur?.wd || s.quick[0] || ''}"></label></div>
   <div class="row">${s.quick.map(q => `<button class="btn sm" data-m="amt" data-v="${q}">${q.toLocaleString()}</button>`).join('')}</div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="save">${cur ? 'ปิดรอบและเบิกใหม่' : 'เริ่มรอบแรก'}</button></div></div>`, {
    acts: {
      amt(el) { $('#n-amt').value = el.dataset.v; },
      save() {
        const a = parseAmount($('#n-amt').value), d = $('#n-date').value; if (!(a > 0) || !d) { $('#m-err').textContent = 'กรอกวันที่และยอดเบิกให้ถูกต้อง'; return; }
        let wd = view().cats.find(c => c.type === 'wd'); if (!wd) wd = putCat({ name: 'เบิกเงินสดย่อย', type: 'wd', group: 'รายรับ' });
        putTx({ d, a, c: wd.id, t: 'i', n: '', tm: $('#n-time').value || '', src: 'manual' }); closeModal(); S.page = 'cyc'; render(); toast('เปิดรอบใหม่แล้ว ใบเบิกของรอบก่อนพร้อมแล้ว'); flush();
      },
    },
  });
}
function catModal(id) {
  const c = id ? view().catById.get(id) : null, used = c ? view().list.some(t => t.c === c.id) : false; let armed = false;
  const groups = [...new Set(view().cats.map(x => x.group).filter(Boolean))];
  openModal(`<h2>${c ? 'แก้ไขหมวด' : 'เพิ่มหมวด'}</h2><div class="form">
   <label>ชื่อหมวด<input class="field" id="c-name" value="${esc(c?.name || '')}"></label>
   <div class="two"><label>ประเภท<select class="field" id="c-type">${[['out', 'รายจ่าย'], ['in', 'รายรับอื่นๆ'], ['wd', 'เบิกเงินสดย่อย (เปิดรอบใหม่)']].map(o => `<option value="${o[0]}"${(c?.type || 'out') === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select></label>
    <label>กลุ่ม (พิมพ์ชื่อใหม่ได้)<input class="field" id="c-group" list="c-groups" value="${esc(c?.group || '')}"><datalist id="c-groups">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist></label></div>
   <label>คำจับคู่ (คั่นด้วยจุลภาค) เช่น bg, บล็อกเกอร์<textarea class="field" id="c-kw">${esc((c?.kw || []).join(', '))}</textarea></label>
   <div class="err" id="m-err"></div>
   <div class="row">${c ? `<button class="btn" data-m="del" style="color:var(--bad)" ${used ? 'disabled data-tip="หมวดนี้มีรายการอยู่ จึงลบไม่ได้"' : ''}>ลบหมวด</button>` : ''}<span style="flex:1"></span><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="save">บันทึก</button></div></div>`, {
    acts: {
      save() {
        const name = $('#c-name').value.trim(); if (!name) { $('#m-err').textContent = 'กรอกชื่อหมวด'; return; }
        if (view().cats.some(x => x.id !== c?.id && x.name.toLowerCase() === name.toLowerCase())) { $('#m-err').textContent = 'มีหมวดชื่อนี้อยู่แล้ว'; return; }
        const type = $('#c-type').value;
        putCat({ id: c?.id, name, type, group: $('#c-group').value.trim() || (type === 'out' ? 'ทั่วไป' : 'รายรับ'), kw: $('#c-kw').value.split(/[,\n]/).map(x => x.trim()).filter(Boolean) });
        closeModal(); toast('บันทึกหมวดแล้ว');
      },
      del(el) { if (!armed) { armed = true; el.textContent = 'กดอีกครั้งเพื่อยืนยันลบ'; return; } putCat({ id: c.id, x: 1 }); closeModal(); toast('ลบหมวดแล้ว'); },
    },
  });
}
async function importXlsx(file) {
  toast('กำลังอ่านไฟล์ Excel…', 20000);
  try {
    const p = await parseWorkbook(await file.arrayBuffer()); $('#toast').hidden = true;
    const have = new Set(DB.tx.map(t => t.id)), fresh = p.rows.filter(r => !have.has(r.id)).length;
    openModal(`<h2>นำเข้าจาก Excel</h2><div class="kv num"><span>แท็บที่อ่าน</span><b>${p.sheets.length} แท็บ</b><span>รายการในไฟล์</span><b>${p.rows.length.toLocaleString()}</b><span>รายการใหม่ที่จะเพิ่ม</span><b>${fresh.toLocaleString()}</b><span>หมวด</span><b>${p.cats.length}</b>
      <span>ยอดยกมาเริ่มต้น</span><b>${f2(p.opening)}</b><span>ยอดคงเหลือท้ายไฟล์</span><b>${f2(p.closing)}</b><span>รายการที่ต้องตรวจสอบ</span><b>${p.flagged}</b></div>
     <div class="sub">${esc(p.sheets[0])} ถึง ${esc(p.sheets[p.sheets.length - 1])}</div>
     ${p.notes.length ? `<div class="alert warn">${ic('warn')}<div>${p.notes.map(esc).join('<br>')}</div></div>` : ''}
     ${DB.tx.length ? '<div class="sub">ระบบมีข้อมูลอยู่แล้ว จะเพิ่มเฉพาะแถวที่ยังไม่เคยนำเข้า และไม่แก้ยอดยกมาเริ่มต้น</div>' : ''}
     <div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="go" ${fresh ? '' : 'disabled'}>นำเข้า ${fresh.toLocaleString()} รายการ</button></div>`, {
      acts: { go() { const r = applyImport(p); closeModal(); const last = view().last; if (last) { S.year = +last.d.slice(0, 4); S.month = +last.d.slice(5, 7) - 1; } S.page = 'home'; render(); toast(`นำเข้าแล้ว ${r.added.toLocaleString()} รายการ${r.skipped ? ' · ข้าม ' + r.skipped + ' ที่มีอยู่แล้ว' : ''}`, 5000); flush(); } },
    });
  } catch (e) { fail(e); }
}
async function publishAuth() {
  const res = await saveAuth(S.authCfg, connOf(S.session));
  S.authNote = S.session.mode === 'github' && !res.published ? 'บันทึก auth.json ลง repo ของโปรแกรมไม่สำเร็จ (' + res.reason + ')' : '';
  render(); return res;
}
function userModal() {
  openModal(`<h2>เพิ่มผู้ใช้</h2><div class="form"><div class="two"><label>ชื่อผู้ใช้<input class="field" id="x-user" autocapitalize="none"></label><label>ชื่อที่แสดง<input class="field" id="x-name"></label></div>
   <label>สิทธิ์<select class="field" id="x-role"><option value="editor">บันทึกได้</option><option value="viewer">ดูอย่างเดียว</option><option value="admin">ผู้ดูแล</option></select></label>
   <div class="two"><label>รหัสผ่าน<input class="field" id="x-pass" type="password" autocomplete="new-password"></label><label>ยืนยันรหัสผ่าน<input class="field" id="x-pass2" type="password" autocomplete="new-password"></label></div>
   <div class="sub">หลังเพิ่มแล้ว รอประมาณ 1 นาทีให้เว็บอัปเดต ผู้ใช้ใหม่จึงเข้าสู่ระบบจากเครื่องอื่นได้</div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="save">เพิ่มผู้ใช้</button></div></div>`, {
    acts: {
      async save(el) {
        const err = m => { $('#m-err').textContent = m; el.disabled = false; };
        const u = normUser($('#x-user').value), pw = $('#x-pass').value; el.disabled = true;
        if (!u) return err('กรอกชื่อผู้ใช้'); if (S.authCfg.users.some(x => x.u === u)) return err('มีชื่อผู้ใช้นี้แล้ว');
        const prob = passwordProblem(pw); if (prob) return err(prob); if (pw !== $('#x-pass2').value) return err('รหัสผ่านสองช่องไม่ตรงกัน');
        S.authCfg.users.push(await makeUser(connOf(S.session), u, $('#x-name').value.trim() || u, $('#x-role').value, pw));
        closeModal(); const r = await publishAuth(); toast(r.published || S.session.mode !== 'github' ? 'เพิ่มผู้ใช้แล้ว' : 'เพิ่มในเครื่องนี้แล้ว แต่ยังเผยแพร่ไม่ได้', 5000);
      },
    },
  });
}
function pwModal() {
  openModal(`<h2>เปลี่ยนรหัสผ่าน</h2><div class="form"><label>รหัสผ่านเดิม<input class="field" id="p-old" type="password" autocomplete="current-password"></label>
   <div class="two"><label>รหัสผ่านใหม่<input class="field" id="p-new" type="password" autocomplete="new-password"></label><label>ยืนยันรหัสผ่านใหม่<input class="field" id="p-new2" type="password" autocomplete="new-password"></label></div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="save">เปลี่ยนรหัสผ่าน</button></div></div>`, {
    acts: {
      async save(el) {
        const err = m => { $('#m-err').textContent = m; el.disabled = false; }; el.disabled = true;
        const me = S.authCfg.users.find(x => x.u === S.session.u), pw = $('#p-new').value;
        try { await login({ users: [me] }, me.u, $('#p-old').value, !!localStorage.getItem('pc.session')); } catch { return err('รหัสผ่านเดิมไม่ถูกต้อง'); }
        const prob = passwordProblem(pw); if (prob) return err(prob); if (pw !== $('#p-new2').value) return err('รหัสผ่านสองช่องไม่ตรงกัน');
        Object.assign(me, await makeUser(connOf(S.session), me.u, me.n, me.role, pw));
        closeModal(); await publishAuth(); toast('เปลี่ยนรหัสผ่านแล้ว');
      },
    },
  });
}

// ---------- actions ----------
const VIEW_ACTS = new Set(['prev', 'next', 'period', 'msel', 'ftype', 'freview', 'frecent', 'frecent-go', 'review', 'cycmore']);
const stepMonth = n => { S.txShow = 300; if (S.period === 'year') { S.year += n; return; } let m = S.month + n; if (m < 0) { m = 11; S.year--; } if (m > 11) { m = 0; S.year++; } S.month = m; };
// Settings: check the Drive link before keeping it. The screen is redrawn only once it worked, so a failed try keeps what was typed.
async function driveSave() {
  const url = $('#d-url').value.trim(), key = $('#d-key').value.trim();
  if (!url && !key) { setSettings({ drive: null }); toast('ปิดการรับสลิปจาก Google Drive แล้ว'); return; }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return toast('ลิงก์ต้องเป็น Web app URL ของ Apps Script (ขึ้นต้น https://script.google.com/macros/s/ ลงท้าย /exec)', 6000);
  if (key.length < 12) return toast('รหัสลับสั้นเกินไป ใช้อย่างน้อย 12 ตัว', 4500);
  try { const r = await driveCall({ action: 'count' }, { url, key }); setSettings({ drive: { url, key } }); flush(); toast(`เชื่อมต่อ Google Drive แล้ว · มีสลิปรออ่าน ${r.waiting} ใบ`, 5000); if (r.waiting) driveSync(true); }
  catch (e) { toast('เชื่อมต่อไม่สำเร็จ: ' + e.message, 7000); }
}
const ACT = {
  prev() { stepMonth(-1); }, next() { stepMonth(1); },
  period(el) { S.period = el.dataset.v; S.txShow = 300; }, 'tx-more'() { S.txShow = (S.txShow || 300) + 600; }, msel(el) { S.month = +el.dataset.v; S.period = 'month'; },
  review() { S.page = 'tx'; S.f = { cat: '', q: '', type: '', review: true, src: '', doc: '', recent: false }; },
  ftype(el) { S.f.type = el.dataset.v; },
  sel(el) { const id = el.dataset.v; if (!S.sel.delete(id)) S.sel.add(id); },
  'sel-all'() { const { rows } = txRows(), on = rows.length && rows.every(t => S.sel.has(t.id)); rows.forEach(t => on ? S.sel.delete(t.id) : S.sel.add(t.id)); },
  'sel-clear'() { S.sel.clear(); },
  'tx-out'(el) { txOut(el.dataset.v); return false; }, freview() { S.f.review = !S.f.review; if (S.f.review) S.f.recent = false; },
  'frecent-go'() { S.page = 'tx'; S.f = { cat: '', q: '', type: '', review: false, src: '', doc: '', recent: true }; S.txShow = 300; },
  frecent() { S.f.recent = !S.f.recent; if (S.f.recent) S.f.review = false; S.txShow = 300; }, cycmore() { S.cycMore = true; },
  vopen(el) { S.cyc = +el.dataset.v; S.vpop = true; }, vclose() { S.vpop = false; },
  vnav(el) { const real = view().cycles.filter(c => !c.pre), i = real.findIndex(c => c.no === S.cyc) + +el.dataset.v; if (real[i]) { S.cyc = real[i].no; const sc = $('#vpop .vscroll'); if (sc) sc.scrollTop = 0; } },
  manual() { txModal(null); return false; }, edit(el) { txModal(el.dataset.v); return false; },
  slipview(el) { showSlips(el.dataset.v).catch(fail); return false; }, slipadd(el) { attachTo(el.dataset.v); return false; },
  invview(el) { showInv(el.dataset.v).catch(fail); return false; }, 'invq-pick'(el) { invPoolPick(el.dataset.v).catch(fail); return false; }, 'invq-view'(el) { invPoolView(el.dataset.v).catch(fail); return false; }, 'invq-del'(el) { invPoolDel(el.dataset.v).catch(fail); return false; }, 'pick-inv'(el) { pickInv(el.dataset.v || null); return false; },
  'pool-pick'(el) { poolModal(el.dataset.v).catch(fail); return false; }, 'pool-more'() { S.poolShow = (S.poolShow || 20) + 60; },
  zoom(el) { viewer([el.dataset.v]); return false; },
  'pick-slips'() { const el = $('#pick-slips'); el.value = ''; el.click(); return false; },
  'slip-ask'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) askModal(s); return false; },
  'slip-del'(el) { S.slips = S.slips.filter(x => x.id !== el.dataset.v); redecide(); },
  'slip-clear'() { S.slips.forEach(s => URL.revokeObjectURL(s.url)); S.slips = []; clearDropped(); persistQueue(); }, 'slip-review'() { reviewNext(); return false; },
  'slip-dateok'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) { s.dateGuess = false; s.problems = s.problems.filter(p => !p.includes('วันที่')); if (!s.split && !s.catManual) { const rows = splitSlip(s); if (rows.length > 1) { rows.forEach(r => categorize(r)); S.slips.splice(S.slips.indexOf(s), 1, ...rows); } else categorize(s); } redecide(); } }, 'slip-save'() { saveSlips(); return false; }, 'auto-ok'() { S.auto = null; }, 'usage-now'() { toast('กำลังเช็กพื้นที่…', 2500); checkUsage(true).then(() => { const u = S.usage; toast(u.driveErr && driveCfg() ? 'GitHub เช็กแล้ว · Google Drive เช็กไม่ได้: ' + u.driveErr : 'เช็กพื้นที่แล้ว', u.driveErr ? 9000 : 3000); }); return false; }, 'drive-now'() { driveSync(true); return false; },
  'drive-save'() { driveSave(); return false; }, // the screen is redrawn only once it worked, so a failed try keeps what was typed
  'slip-memo'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) memoAskModal(s); return false; },
  'slip-acct'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) acctAskModal(s); return false; },
  'drop-ok'() { clearDropped(); }, 'drop-show'() { S.dropShow = !S.dropShow; }, 'drop-restore'(el) { restoreDropped(el.dataset.v); autoCommit(); }, 'slip-more'() { S.slipShow = (S.slipShow || 30) + 60; }, 'slip-tab'(el) { S.slipTab = el.dataset.v; S.slipShow = 30; },
  newcyc() { newCycleModal(); return false; },
  vprint() { printVoucher(currentVoucher()); return false; },
  vpdf(el) { busyBtn(el, () => exportPdf(currentVoucher())); return false; }, vxlsx(el) { busyBtn(el, () => exportXlsx(currentVoucher())); return false; },
  'cat-new'() { catModal(null); return false; }, 'cat-edit'(el) { if (!perm.readOnly) catModal(el.dataset.v); return false; },
  'set-save'() {
    const g = id => $('#' + id).value.trim(), op = parseAmount(g('s-opening'));
    setSettings({ company: g('s-company') || '2NK', dept: g('s-dept'), requester: g('s-requester'), reason: g('s-reason'), signers: [0, 1, 2].map(i => g('s-sign' + i)).filter(Boolean),
      quick: g('s-quick').split(',').map(parseAmount).filter(x => x > 0).slice(0, 6), opening: Number.isFinite(op) ? op : DB.settings.opening, bulkCat: $('#s-bulk').value, lockDate: $('#s-lock').value || '',
      accounts: g('s-acct').replace(/\D/g, '') ? [{ d: g('s-acct').replace(/\D/g, ''), n: g('s-acctname') }] : [] });
    toast('บันทึกการตั้งค่าแล้ว');
  },
  'import-xlsx'() { const el = $('#pick-xlsx'); el.value = ''; el.click(); return false; },
  backup() { download(new Blob([JSON.stringify(exportBackup())], { type: 'application/json' }), `2nk-pettycash-backup-${today()}.json`); return false; },
  restore() { const el = $('#pick-json'); el.value = ''; el.click(); return false; },
  'sync-now'() { pull().then(flush).then(() => toast(sync.state === 'idle' ? 'ซิงก์เรียบร้อย' : 'ซิงก์ไม่สำเร็จ: ' + sync.msg)); return false; },
  mode(el) { easeTheme(); applyMode(el.dataset.v); $$('[data-act=mode]').forEach(b => b.setAttribute('aria-pressed', b === el)); return false; }, // no redraw: the surfaces ease to the new colours
  logout() { logout(); location.reload(); return false; },
  'user-new'() { userModal(); return false; }, 'pw-change'() { pwModal(); return false; },
  'user-del'(el) { if (el.dataset.armed) { S.authCfg.users = S.authCfg.users.filter(u => u.u !== el.dataset.v); publishAuth().then(() => toast('ลบผู้ใช้แล้ว')); } else { el.dataset.armed = 1; el.textContent = 'ยืนยันลบ'; } return false; },
  'auth-show'() { openModal(`<h2>ไฟล์ auth.json</h2><div class="sub">สร้างไฟล์ชื่อ auth.json ไว้ที่โฟลเดอร์หลักของ repo โปรแกรม แล้ววางเนื้อหานี้ลงไป (ข้อมูลเชื่อมต่อถูกเข้ารหัสด้วยรหัสผ่านของแต่ละคนแล้ว)</div><textarea class="field" style="min-height:220px;font-family:monospace;font-size:12px" readonly>${esc(JSON.stringify(S.authCfg, null, 1))}</textarea><div class="row" style="justify-content:flex-end"><button class="btn" data-m="retry">ลองเผยแพร่อีกครั้ง</button><button class="btn pri" data-m="close">ปิด</button></div>`, { acts: { retry() { closeModal(); publishAuth().then(r => toast(r.published ? 'เผยแพร่แล้ว' : 'ยังไม่สำเร็จ: ' + r.reason, 5000)); } } }, true); return false; },
};
async function busyBtn(el, fn) { const html = el.innerHTML; el.disabled = true; el.textContent = 'กำลังสร้างไฟล์…'; try { await fn(); } catch (e) { fail(e); } el.disabled = false; el.innerHTML = html; }

document.addEventListener('click', e => {
  if (M) {
    const m = e.target.closest('[data-m]');
    if (m && layer.contains(m)) { e.preventDefault(); if (m.dataset.m === 'close') return closeModal(); const fn = M.acts?.[m.dataset.m]; if (fn) Promise.resolve(fn(m)).catch(fail); return; }
    if (e.target.hasAttribute?.('data-ov')) return closeModal();
    if (layer.contains(e.target)) return;
  }
  if (!S.session) return;
  const act = e.target.closest('[data-go],[data-act]'); if (!act) return;
  if (act.dataset.go) { S.page = act.dataset.go; requestAnim(); render(); $('#main').scrollTop = 0; return; }
  const fn = ACT[act.dataset.act]; if (!fn) return;
  if (VIEW_ACTS.has(act.dataset.act)) requestAnim(); // the user changed page, month, period or filter
  try { if (fn(act) !== false) render(); } catch (err) { fail(err); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { const v = $('.viewer'); if (v) v.remove(); else if (M) closeModal(); else if (S.vpop) { S.vpop = false; render(); } }
  if (e.key === 'Enter' && e.target.id === 'drop') ACT['pick-slips']();
});
document.addEventListener('input', e => {
  const t = e.target;
  if (M && layer.contains(t)) return M.onInput?.(t);
  if (t.id === 'memo' || t.id === 'amt') { S[t.id] = t.value; $('#tryres').innerHTML = tryRes(); }
  else if (t.id === 'q') { S.f.q = t.value; render(); }
  // "to" day: some browsers only send "change" when the box loses focus, so the page waited for a click elsewhere.
  // A day picked from the calendar applies at once; a day typed on the keyboard applies after a short pause.
  else if (t.id === 'r-to' && okDay(t.value)) { clearTimeout(rangeT); rangeT = setTimeout(applyRange, Date.now() - keyAt < 400 ? 900 : 0); }
});
let rangeT = 0, keyAt = 0;
document.addEventListener('keydown', () => { keyAt = Date.now(); }, true);
const okDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && v >= '2000';
// Take both range boxes as they stand now; a box left empty falls back to the other end.
function applyRange() {
  const a = document.getElementById('r-from'), b = document.getElementById('r-to'); if (!a || !b) return;
  let f = okDay(a.value) ? a.value : S.from, t = okDay(b.value) ? b.value : f;
  if (t < f) t = f;
  if (f === S.from && t === S.to) return;
  S.from = f; S.to = t; requestAnim(); render();
}
// closing the "to" calendar without choosing keeps the old end day but still applies the new start
root.addEventListener('focusout', e => { if (e.target.id === 'r-to') setTimeout(() => { if (document.activeElement?.id !== 'r-from') applyRange(); }, 0); });
document.addEventListener('change', e => {
  if (e.target.id === 's-bg') { ls.set('pc.bg', e.target.checked); toast(e.target.checked ? 'เครื่องนี้จะดึงและอ่านสลิปต่อแม้ย่อหน้าต่างไว้' : 'ปิดการทำงานเบื้องหลังของเครื่องนี้แล้ว', 4000); if (e.target.checked) driveSync(); return; }
  const t = e.target;
  if (t.id === 'pick-slips') return handleSlipFiles(t.files);
  if (t.id === 'pick-inv') { const id = invTarget; invTarget = null; return id ? invAttachFiles(id, t.files).catch(fail) : handleInvoiceFiles(t.files); }
  if (t.id === 'pick-one') { const fn = onePick; onePick = null; if (t.files.length && fn) Promise.all([...t.files].map(f => isPdf(f) ? pdfImage(f) : f)).then(fs => fn(fn.many ? fs : fs[0])).catch(fail); return; } // a PDF slip is read as the picture of its first page
  if (t.id === 'pick-xlsx') { if (t.files[0]) importXlsx(t.files[0]); return; }
  if (t.id === 'pick-json') { const f = t.files[0]; if (f) f.text().then(x => { importBackup(JSON.parse(x)); toast('กู้ข้อมูลจากไฟล์สำรองแล้ว'); flush(); }).catch(() => toast('ไฟล์สำรองไม่ถูกต้อง')); return; }
  if (M && layer.contains(t)) return M.onChange?.(t);
  if (t.id === 'fcat') { S.f.cat = t.value; requestAnim(); render(); }
  else if (t.id === 'fsrc') { S.f.src = t.value; S.txShow = 300; requestAnim(); render(); }
  else if (t.id === 'fdoc') { S.f.doc = t.value; S.txShow = 300; requestAnim(); render(); }
  else if (t.id === 'r-from') {
    // pick the start day, then the "to" calendar opens by itself; the page reloads once both ends are set
    const v = t.value, to = document.getElementById('r-to'); if (!okDay(v) || !to) return;
    to.min = v; if (to.value && to.value < v) to.value = '';
    to.focus(); try { to.showPicker(); } catch (e) { }
  }
  else if (t.id === 'r-to') { if (okDay(t.value)) { clearTimeout(rangeT); applyRange(); } }
  else if (t.id === 'vgroup') { S.vGroup = t.checked; if (!perm.readOnly) setSettings({ voucherGroup: t.checked }); render(); }
  else if (t.dataset.sf) {
    const s = S.slips.find(x => x.id === t.closest('[data-slip]').dataset.slip); if (!s) return; const f = t.dataset.sf;
    if (f === 'date') { s.date = t.value || s.date; s.dateGuess = false; s.problems = s.problems.filter(p => !p.includes('วันที่'));  if (!s.split && s.multi && resplit(s)) { redecide(); render(); return; } }
    else if (f === 'amount') { s.amount = parseAmount(t.value); if (s.amount > 0) s.problems = s.problems.filter(p => !p.includes('ยอดเงิน')); }
    else if (f === 'memo') { s.memo = t.value.trim(); if (resplit(s)) { redecide(); render(); return; } }
    else if (f === 'cat') { s.cat = t.value; s.catManual = !!t.value; s.catOk = !!t.value; s.catScore = 1; }
    if ((f === 'memo' || f === 'amount') && !s.catManual) categorize(s);
    if (f !== 'cat') delete s.choice;
    redecide(); render();
  }
});
// drag & drop slips anywhere on the upload page
document.addEventListener('dragover', e => { if (S.session && e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); $('#drop')?.classList.add('over'); } });
document.addEventListener('dragleave', () => $('#drop')?.classList.remove('over'));
document.addEventListener('drop', e => { if (!S.session || !e.dataTransfer?.files?.length) return; e.preventDefault(); $('#drop')?.classList.remove('over'); const fs = [...e.dataTransfer.files]; if (fs.length === 1 && /\.xlsx$/i.test(fs[0].name)) importXlsx(fs[0]); else handleSlipFiles(fs); });
// no pinch-zoom of the app itself (iOS ignores the viewport flag, so block the gesture too)
['gesturestart', 'gesturechange'].forEach(ev => document.addEventListener(ev, e => e.preventDefault(), { passive: false }));
// tooltips
const tip = $('#tip');
document.addEventListener('pointermove', e => {
  const el = e.pointerType === 'mouse' && e.target.closest?.('[data-tip]'); if (!el) { tip.hidden = true; return; }
  tip.textContent = el.dataset.tip; tip.hidden = false; const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, e.clientX + 12)) + 'px'; tip.style.top = Math.max(8, e.clientY - h - 10) + 'px';
});
void confCell; void be; void MF; void round2; void isRemote;
// A newer build on the server? Pop up the shared update window (updpop in index.html); the new address bypasses every cached file.
// auto (app opened or brought back to the screen): when nothing is in progress, switch to the new build straight away so
// every device (phone and computer) runs the same version; once per build, so a server still sending the old files cannot loop.
async function checkBuild(auto = false) {
  try {
    const r = await fetch('./version.json?' + Date.now(), { cache: 'no-store' }); if (!r.ok) return; const v = (await r.json()).build;
    if (v && v !== BUILD && BUILD !== 'dev' && auto && !M && !$('.viewer') && !S.busy && !batchRun && sessionStorage.getItem('pc.autoupd') !== v) {
      sessionStorage.setItem('pc.autoupd', v); try { await flush(); } catch { }
      return location.replace(location.pathname + '?v=' + encodeURIComponent(v) + location.hash);
    }
    if (v && v !== BUILD && BUILD !== 'dev' && window.updpopShow) {
      window.updpopShow(v, () => { location.replace(location.pathname + '?v=' + encodeURIComponent(v) + location.hash); }, 'เวอร์ชัน ' + v);
    }
  } catch { }
}
// From Settings: look for a newer build now and, if there is one, switch to it straight away (no pop-up to wait for).
async function updateNow(el) {
  if (el) { el.disabled = true; el.lastChild.textContent = 'กำลังตรวจ…'; }
  try {
    const r = await fetch('./version.json?' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); const v = (await r.json()).build;
    if (v && v !== BUILD && BUILD !== 'dev') { toast('พบเวอร์ชัน ' + v + ' กำลังอัปเดต…', 8000); try { await flush(); } catch { } location.replace(location.pathname + '?v=' + encodeURIComponent(v) + location.hash); return; }
    toast('ใช้เวอร์ชันล่าสุดอยู่แล้ว (' + BUILD + ')');
  } catch (e) { toast('ตรวจเวอร์ชันไม่สำเร็จ: ' + (e.message || e) + ' ลองใหม่อีกครั้ง', 5000); }
  if (el && el.isConnected) { el.disabled = false; el.lastChild.textContent = 'อัปเดตตอนนี้'; }
}
ACT['upd-check'] = el => { updateNow(el); return false; };
const keepBg = () => { if (bgDevice()) keepSession(); }; keepBg(); setInterval(keepBg, 6 * 3600e3);
setInterval(() => checkBuild(bgDevice()), 5 * 60000); document.addEventListener('visibilitychange', () => { if (!document.hidden) checkBuild(true); }); setTimeout(() => checkBuild(true), 2000);
window.__pc = { BUILD, store: storeMod, views: viewsMod, slip: slipMod, anim: animMod }; // build id, visible from the console when reporting a problem
boot().then(checkBuild).catch(fail);
