// Boot, login gate, event wiring, dialogs.
import { BUILD, $, $$, debounce, esc, fmt, f2, dS, dL, today, ym, parseAmount, ls, download, round2, MF, be } from './util.js?v=1201d';
import { loadAuth, getSession, login, logout, makeUser, saveAuth, connOf, guessPages, passwordProblem, normUser } from './auth.js?v=1201d';
import { GH } from './github.js?v=1201d';
import { DB, view, initStore, onChange, perm, sync, putTx, delTx, putCat, setSettings, learn, addSlipBlob, slipUrl, pull, flush, exportBackup, importBackup, catName, isRemote } from './store.js?v=1201d';
import { match } from './match.js?v=1201d';
import { processFile, quickSlip, findDuplicate, decide, categorize, accountStatus, splitSlip, readerCount, isClosed } from './slip.js?v=1201d';
import { parseWorkbook, applyImport } from './importer.js?v=1201d';
import { exportPdf, exportXlsx, printVoucher } from './voucher.js?v=1201d';
import { S, ic, renderApp, catOptions, tryRes, currentVoucher, confCell, voucherPop, slipState } from './views.js?v=1201d';

import * as storeMod from './store.js?v=1201d';
import * as viewsMod from './views.js?v=1201d';
import * as slipMod from './slip.js?v=1201d';

import { idbGet, idbSet } from './idb.js?v=1201d';
import { requestAnim, afterRender, animating, animEndsIn, easeTheme } from './anim.js?v=1201d';
import * as animMod from './anim.js?v=1201d';
const root = $('#root'), layer = $('#layer');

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
function viewer(urls, i = 0, opts = {}) {
  const el = document.createElement('div'); el.className = 'viewer';
  const draw = () => { el.innerHTML = `<img src="${urls[i]}" alt="สลิป"><div class="row">${urls.length > 1 ? `<button class="btn sm" data-v="-1">${ic('l')}</button><span>${i + 1} / ${urls.length}</span><button class="btn sm" data-v="1">${ic('r')}</button>` : ''}<a class="btn sm" href="${urls[i]}" download="slip-${i + 1}.jpg">${ic('dl')}ดาวน์โหลด</a>${opts.onDelete && !perm.readOnly ? `<button class="btn sm" data-del>ลบสลิปนี้</button>` : ''}<button class="btn sm" data-x>${ic('x')}ปิด</button></div>`; };
  draw(); let armed = false;
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (e.target.closest('a')) return;
    if (!b) { if (e.target === el) el.remove(); return; }
    if (b.dataset.v) { i = (i + +b.dataset.v + urls.length) % urls.length; armed = false; draw(); }
    else if (b.hasAttribute('data-del')) { if (!armed) { armed = true; b.textContent = 'กดอีกครั้งเพื่อยืนยันลบ'; b.classList.add('bad'); } else { opts.onDelete(i); el.remove(); } }
    else el.remove();
  });
  document.body.appendChild(el);
}

// ---------- render ----------
let lastPage = '', pendingRender = false, deferT = 0, seenLocal = 0;
function render() {
  if (!S.session) return;
  const main = $('#main'), sc = main && lastPage === S.page ? main.scrollTop : 0;
  const act = document.activeElement, keep = act && root.contains(act) && act.id ? { id: act.id, pos: act.selectionStart } : null;
  document.body.classList.toggle('ro', perm.readOnly);
  root.innerHTML = renderApp(); lastPage = S.page; pendingRender = false; seenLocal = storeMod.localChanges(); clearTimeout(deferT);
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
   <label class="row" style="flex-direction:row;gap:8px;font-size:13px"><input type="checkbox" id="g-rem"> จำการเข้าสู่ระบบในเครื่องนี้ 30 วัน</label>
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
  const st = { type: t?.t || preset.t || 'o', catManual: !!t, slips: [...(t?.s || [])], added: [], armed: false };
  const cyc = t ? view().cycles.find(c => c.no === t._cy) : null;
  openModal(`<h2>${t ? 'แก้ไขรายการ' : 'บันทึกรายการ'}</h2>
   ${t?.r ? `<div class="alert">${ic('warn')}<div><b>ต้องตรวจสอบ</b><span class="sub">${esc(t.r)}</span></div><button class="btn sm" data-m="ok" data-w>ยืนยันว่าถูกต้อง</button></div>` : ''}
   <div class="form"><div class="pills" style="align-self:flex-start"><button data-m="type" data-v="o" aria-pressed="${st.type === 'o'}">จ่ายออก</button><button data-m="type" data-v="i" aria-pressed="${st.type === 'i'}">รับเข้า</button></div>
   <div class="two three"><label>วันที่<input class="field" type="date" id="m-date" value="${t?.d || preset.d || today()}"></label><label>เวลา (ไม่บังคับ ใช้เรียงลำดับในวัน)<input class="field" type="time" id="m-time" value="${t?.tm || ''}"></label><label>ยอดเงิน<input class="field num" id="m-amt" inputmode="decimal" placeholder="0.00" value="${t ? t.a : ''}"></label></div>
   <label>หมายเหตุ<input class="field" id="m-note" placeholder="เช่น ทางด่วน=45 หรือ bg ส่งของ" value="${esc(t?.n || '')}"></label>
   <label>หมวด<select class="field" id="m-cat"><option value="">เลือกหมวด</option>${catOptions(t?.c, st.type)}</select></label><div class="note" id="m-hint"></div>
   <div><div class="sub" style="margin-bottom:6px">สลิป</div><div class="thumbs" id="m-thumbs"></div></div>
   ${t ? `<div class="note">${cyc && !cyc.pre ? 'อยู่ในรอบเบิกที่ ' + cyc.no + ' · ' : ''}ที่มา: ${{ excel: 'นำเข้าจาก Excel', slip: 'อัปโหลดสลิป', manual: 'กรอกเอง' }[t.src] || t.src}</div>` : ''}
   <div class="err" id="m-err"></div>
   <div class="row">${t ? `<button class="btn" data-m="del" data-w style="color:var(--bad)">ลบรายการ</button>` : ''}<span style="flex:1"></span><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="save" data-w>บันทึก</button></div></div>`, {
    acts: {
      type(el) { st.type = el.dataset.v; $$('[data-m=type]', layer).forEach(b => b.setAttribute('aria-pressed', b === el)); $('#m-cat').innerHTML = '<option value="">เลือกหมวด</option>' + catOptions('', st.type); st.catManual = false; suggest(); },
      ok() { putTx({ id: t.id, r: '' }); closeModal(); toast('ยืนยันแล้ว'); },
      del(el) { if (!st.armed) { st.armed = true; el.textContent = 'กดอีกครั้งเพื่อยืนยันลบ'; return; } delTx(t.id); closeModal(); toast('ลบรายการแล้ว'); },
      attach() { pickOne(async file => { const q = await quickSlip(file); const dup = findDuplicate(q.hash, q.ref) || st.added.find(a => a.hash === q.hash); if (dup) return toast('สลิปใบนี้เคยอัปโหลดแล้ว' + (dup.d ? ' (' + dS(dup.d) + ' ' + catName(dup.c) + ' ' + f2(dup.a) + ')' : '')); q.url = URL.createObjectURL(q.blob); st.added.push(q); thumbs(); }); },
      zoom(el) { viewer([el.dataset.v]); },
      unslip(el) { const k = el.dataset.v; st.slips = st.slips.filter(s => s.id !== k); st.added = st.added.filter(s => s.id !== k); thumbs(); },
      async save() {
        const d = $('#m-date').value, a = parseAmount($('#m-amt').value), c = $('#m-cat').value, n = $('#m-note').value.trim();
        if (!d) return err('เลือกวันที่'); if (!(a > 0)) return err('กรอกยอดเงินให้ถูกต้อง');
        if (!t && st.type === 'o' && isClosed(d) && !st.lockOk) { st.lockOk = true; return err('วันที่นี้อยู่ในช่วงที่ล็อกยอดแล้ว (ตรงกับบัญชีจริง) การเพิ่มรายการใหม่จะทำให้ยอดคงเหลือลดลง ' + f2(a) + ' ถ้าแน่ใจ กดบันทึกอีกครั้ง'); } if (!c) return err('เลือกหมวด');
        try {
          const slips = [...st.slips];
          for (const q of st.added) slips.push({ id: q.id, ref: q.ref, h: q.hash, at: '', amt: a, p: await addSlipBlob(q.id, q.blob, ym(d)) });
          putTx({ id: t?.id, d, a, c, n, t: st.type, s: slips, tm: $('#m-time').value || '', src: t?.src || 'manual', ...(t ? {} : { r: '' }) });
          if (st.catManual && n) learn(n, c);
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
function pickOne(fn) { onePick = fn; const el = $('#pick-one'); el.value = ''; el.click(); }

async function showSlips(id) {
  const t = view().byId.get(id); if (!t || !(t.s || []).length) return;
  try {
    const urls = await Promise.all(t.s.map(slipUrl));
    viewer(urls, 0, { onDelete: i => { putTx({ id: t.id, s: t.s.filter((_, k) => k !== i) }); toast('ลบสลิปออกจากรายการแล้ว'); } });
  } catch (e) { fail(e); }
}
function attachTo(id) {
  pickOne(async file => {
    const t = view().byId.get(id); if (!t) return; toast('กำลังเตรียมรูป…');
    const q = await quickSlip(file), dup = findDuplicate(q.hash, q.ref);
    if (dup) return toast(`สลิปใบนี้เคยแนบแล้วกับรายการ ${dS(dup.d)} ${catName(dup.c)} ${f2(dup.a)}`, 5000);
    putTx({ id, s: [...(t.s || []), { id: q.id, ref: q.ref, h: q.hash, at: '', amt: t.a, p: await addSlipBlob(q.id, q.blob, ym(t.d)) }] });
    toast('แนบสลิปแล้ว'); flush();
  });
}

// ---------- slip batch ----------
function redecide(except) {
  const claimed = new Map(), claim = (id, amt) => { if (!claimed.has(id)) claimed.set(id, []); claimed.get(id).push(amt); };
  for (const s of S.slips) {
    if (s === except) continue;
    if (s.choice?.kind === 'new' && s.type === 'o' && isClosed(s.date)) delete s.choice; // an old answer that the lock no longer allows
    if (s.choice) { if (s.choice.kind === 'attach') claim(s.choice.id, s.amount); continue; }
    s.dec = decide(s, claimed, S.slips); if (s.dec.kind === 'attach') claim(s.dec.target.id, s.amount);
  }
  persistQueue();
  return claimed;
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
const fileQueue = [];
async function handleSlipFiles(files) {
  files = [...files].filter(f => f.type.startsWith('image/')); if (!files.length) return;
  if (perm.readOnly) return toast('บัญชีนี้ดูได้อย่างเดียว');
  if (!view().cats.some(c => c.type === 'out')) return toast('ยังไม่มีหมวดรายจ่าย เพิ่มหมวดหรือนำเข้า Excel ก่อน');
  fileQueue.push(...files);
  if (S.busy) { S.busy.total += files.length; render(); return; } // a batch is already running: just join it
  const par = Math.min(readerCount(), fileQueue.length);
  S.page = 'slip'; S.busy = { done: 0, total: fileQueue.length, par }; render(); let lastDraw = Date.now();
  const one = async f => {
    try {
      const slip = await processFile(f, null, DB.settings.accounts);
      if (slip.fastDup) S.slips.push(slip);
      else if (slip.notSlip) drop(slip, 'notslip');
      else { for (const row of splitSlip(slip)) { categorize(row); row.fresh = true; S.slips.push(row); } if (DB.settings.accounts.length) sortByAccount(); }
    } catch (e) { toast('อ่านไฟล์ ' + f.name + ' ไม่สำเร็จ: ' + e.message, 5000); }
    S.busy.done++;
    try { // one bad picture must never stall the rest of the batch
      redecide();
      if (Date.now() - lastDraw > 1500 || S.slips.length < 12) { render(); lastDraw = Date.now(); } // big batches: redraw sparingly
      else { const bar = $('.prog i'); if (bar) bar.style.width = (S.busy.done / S.busy.total * 100).toFixed(0) + '%'; }
    } catch (e) { console.error(e); }
  };
  try { await Promise.all(Array.from({ length: par }, async () => { while (fileQueue.length) await one(fileQueue.shift()); })); }
  finally { S.busy = null; fileQueue.length = 0; }
  if (!DB.settings.accounts.length && S.slips.some(s => s.fresh)) return accountPicker();
  sortByAccount(); redecide(); render();
  const h = S.slips.filter(s => slipState(s) === 'hold').length;
  if (h) toast(`อ่านครบแล้ว · มี ${h} รายการที่แยกไว้รอตรวจสอบ บันทึกรายการที่พร้อมไปก่อนได้`, 6000);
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
    noFocus: true, onClose() { S.slips.forEach(s => { s.fresh = false; }); redecide(); render(); },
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
   <label class="form" style="font-size:12px;color:var(--muted)">หรือเลือกหมวดอื่น<select class="field" id="k-cat"><option value="">เลือกหมวด</option>${catOptions('', slip.type)}</select></label>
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
  const others = new Map(); for (const x of S.slips) { if (x === slip) continue; const id = x.choice?.kind === 'attach' ? x.choice.id : (!x.choice && x.dec?.kind === 'attach' ? x.dec.target.id : null); if (id) { if (!others.has(id)) others.set(id, []); others.get(id).push(x.amount); } }
  const d = decide(slip, others, S.slips);
  const cands = d.cands || []; const cur = slip.choice || (d.kind === 'attach' ? { kind: 'attach', id: d.target.id } : d.twin ? { kind: 'skip' } : null);
  const opt = (val, body, on) => `<label class="cand"><input type="radio" name="ask" value="${val}" ${on ? 'checked' : ''}><div>${body}</div></label>`;
  openModal(`<h2>${ic('warn')} ตรวจสอบก่อนบันทึก</h2>
   <div class="alert warn">${ic('warn')}<div><b>${d.covered ? 'สลิปย้อนหลัง: ไม่พบรายการที่ยอดตรงกัน' : 'สลิปนี้อาจเป็นรายการที่บันทึกไว้แล้ว'}</b><span class="sub">${esc(d.why || slip.dec?.why || '')}</span></div></div>
   <div class="row" style="align-items:flex-start;flex-wrap:nowrap"><img src="${slip.url}" alt="สลิป" style="width:110px;border-radius:8px;border:1px solid var(--line);cursor:zoom-in" data-m="zoom" data-v="${slip.url}">
    <div class="kv" style="flex:1"><span>วันที่ในสลิป</span><b>${dL(slip.date)}${slip.time ? ' ' + slip.time : ''}</b><span>ยอดเงิน</span><b class="num">${f2(slip.amount)}</b><span>โน้ต</span><b>${esc(slip.memo || '-')}</b></div></div>
   <div class="form">${cands.map(c => opt('a:' + c.t.id, `<b>แนบสลิปเข้ารายการนี้</b> ${c.twin ? '<span class="chip bad">มีสลิปเวลาเดียวกันแล้ว</span>' : c.loose ? `<span class="chip mute">${c.dd ? 'ต่างกัน 1 วัน' : 'วันเดียวกัน'} · ยังมีที่ว่างพอสำหรับยอดนี้</span>` : c.sub ? '<span class="chip warn">รวมอยู่ในยอดนี้ได้</span>' : c.part ? '<span class="chip warn">ตรงกับยอดย่อย</span>' : c.dd === 0 ? '<span class="chip ok">วันเดียวกัน</span>' : `<span class="chip warn">ต่างกัน ${c.dd} วัน</span>`}<div class="note">${dL(c.t.d)} · ${esc(catName(c.t.c))} · ${f2(c.t.a)}${c.t.n ? ' · ' + esc(c.t.n) : ''}${(c.t.s || []).length ? ' · มีสลิปแล้ว ' + c.t.s.length + ' ใบ' : ''}</div>`, cur?.kind === 'attach' && cur.id === c.t.id)).join('')}
    ${d.locked ? `<div class="alert info">${ic('info')}<div><b>ลงเป็นรายการใหม่ไม่ได้ในช่วงนี้</b><span class="sub">ยอดถึงวันที่ ${DB.settings.lockDate ? dL(DB.settings.lockDate) : 'สุดท้ายของ Excel'} ปิดและตรงกับบัญชีจริงแล้ว สลิปย้อนหลังจึงแนบได้อย่างเดียว ถ้ายังไม่รู้ว่ารวมอยู่ในรายการไหน กดยกเลิกเพื่อเก็บไว้ในกลุ่มรอตรวจสอบก่อน · ถ้ารายจ่ายนี้ตกหล่นจาก Excel จริง ให้เลื่อนวันล็อกยอดในหน้าตั้งค่า</span></div></div>` : opt('new', '<b>เป็นคนละรายการ บันทึกเป็นรายการใหม่</b> <span class="chip warn">ยอดคงเหลือจะลดลง ' + f2(slip.amount) + '</span>', cur?.kind === 'new')}${opt('skip', '<b>ข้ามสลิปใบนี้ ไม่บันทึก</b>', cur?.kind === 'skip')}</div>
   <div class="err" id="m-err"></div><div class="row" style="justify-content:flex-end"><button class="btn" data-m="close">ยกเลิก</button><button class="btn pri" data-m="confirm">ยืนยัน</button></div>`, {
    noFocus: true,
    acts: {
      zoom(el) { viewer([el.dataset.v]); },
      confirm() {
        const v = $('input[name=ask]:checked', layer)?.value; if (!v) { $('#m-err').textContent = 'เลือกหนึ่งข้อก่อนยืนยัน'; return; }
        slip.choice = v.startsWith('a:') ? { kind: 'attach', id: v.slice(2) } : { kind: v };
        closeModal(); redecide(); render(); after?.();
      },
    },
  }, true);
}
// Saves what is ready. Rows the system is unsure about stay behind in "รอตรวจสอบ" and never block the rest.
async function saveSlips() {
  redecide();
  const state = new Map(S.slips.map(s => [s, slipState(s)])), ready = S.slips.filter(s => state.get(s) === 'ready'), nSkip = S.slips.filter(s => state.get(s) === 'off').length;
  if (!ready.length && !nSkip) return toast('ยังไม่มีรายการที่พร้อมบันทึก กด “ตรวจทีละใบ” ในกลุ่มรอตรวจสอบก่อน', 4500);
  let nNew = 0, nAtt = 0; const paths = new Map(); // one stored image per slip, even when it is split into several entries
  try {
    for (const s of ready) {
      const k = s.choice?.kind || s.dec.kind;
      if (!paths.has(s.imgId)) paths.set(s.imgId, await addSlipBlob(s.imgId, s.blob, ym(s.date)));
      const rec = { id: s.imgId, ref: s.ref, h: s.hash, at: s.time ? s.date + ' ' + s.time : '', amt: s.amount, p: paths.get(s.imgId), ...(s.split ? { sp: s.split.n } : {}) };
      if (k === 'attach') { const t = view().byId.get(s.choice?.id || s.dec.target.id); putTx({ id: t.id, s: [...(t.s || []), rec] }); nAtt++; }
      else {
        putTx({ d: s.date, a: s.amount, c: s.cat, n: s.memo, t: s.type, s: [rec], src: 'slip', r: '' });
        if (s.catManual && s.memo) learn(s.memo, s.cat); nNew++;
      }
    }
    const keepUrls = new Set(); S.slips.forEach(s => { if (state.get(s) === 'hold') keepUrls.add(s.url); });
    S.slips.forEach(s => { if (state.get(s) !== 'hold' && !keepUrls.has(s.url)) URL.revokeObjectURL(s.url); });
    S.slips = S.slips.filter(s => state.get(s) === 'hold'); S.slipShow = 30;
    if (!S.slips.length) clearDropped();
    redecide(); render(); flush();
    toast(`บันทึกรายการใหม่ ${nNew} · แนบกับรายการเดิม ${nAtt}${nSkip ? ' · ข้ามสลิปซ้ำ ' + nSkip : ''}${S.slips.length ? ' · เหลือรอตรวจสอบ ' + S.slips.length : ''}`, 6000);
  } catch (e) { fail(e); }
}
// Walk through the held rows one at a time; stopping half-way keeps the rest for later.
function reviewNext() {
  redecide(); render();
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
const ACT = {
  prev() { stepMonth(-1); }, next() { stepMonth(1); },
  period(el) { S.period = el.dataset.v; S.txShow = 300; }, 'tx-more'() { S.txShow = (S.txShow || 300) + 600; }, msel(el) { S.month = +el.dataset.v; S.period = 'month'; },
  review() { S.page = 'tx'; S.f = { cat: '', q: '', type: '', review: true, src: '', recent: false }; },
  ftype(el) { S.f.type = el.dataset.v; }, freview() { S.f.review = !S.f.review; if (S.f.review) S.f.recent = false; },
  'frecent-go'() { S.page = 'tx'; S.f = { cat: '', q: '', type: '', review: false, src: '', recent: true }; S.txShow = 300; },
  frecent() { S.f.recent = !S.f.recent; if (S.f.recent) S.f.review = false; S.txShow = 300; }, cycmore() { S.cycMore = true; },
  vopen(el) { S.cyc = +el.dataset.v; S.vpop = true; }, vclose() { S.vpop = false; },
  vnav(el) { const real = view().cycles.filter(c => !c.pre), i = real.findIndex(c => c.no === S.cyc) + +el.dataset.v; if (real[i]) { S.cyc = real[i].no; const sc = $('#vpop .vscroll'); if (sc) sc.scrollTop = 0; } },
  manual() { txModal(null); return false; }, edit(el) { txModal(el.dataset.v); return false; },
  slipview(el) { showSlips(el.dataset.v); return false; }, slipadd(el) { attachTo(el.dataset.v); return false; },
  zoom(el) { viewer([el.dataset.v]); return false; },
  'pick-slips'() { const el = $('#pick-slips'); el.value = ''; el.click(); return false; },
  'slip-ask'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) askModal(s); return false; },
  'slip-del'(el) { S.slips = S.slips.filter(x => x.id !== el.dataset.v); redecide(); },
  'slip-clear'() { S.slips.forEach(s => URL.revokeObjectURL(s.url)); S.slips = []; clearDropped(); persistQueue(); }, 'slip-review'() { reviewNext(); return false; },
  'slip-dateok'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) { s.dateGuess = false; s.problems = s.problems.filter(p => !p.includes('วันที่')); if (!s.split && !s.catManual) { const rows = splitSlip(s); if (rows.length > 1) { rows.forEach(r => categorize(r)); S.slips.splice(S.slips.indexOf(s), 1, ...rows); } else categorize(s); } redecide(); } }, 'slip-save'() { saveSlips(); return false; },
  'slip-memo'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) memoAskModal(s); return false; },
  'slip-acct'(el) { const s = S.slips.find(x => x.id === el.dataset.v); if (s) acctAskModal(s); return false; },
  'drop-ok'() { clearDropped(); }, 'drop-show'() { S.dropShow = !S.dropShow; }, 'drop-restore'(el) { restoreDropped(el.dataset.v); }, 'slip-more'() { S.slipShow = (S.slipShow || 30) + 60; },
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
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'pick-slips') return handleSlipFiles(t.files);
  if (t.id === 'pick-one') { const f = t.files[0], fn = onePick; onePick = null; if (f && fn) Promise.resolve(fn(f)).catch(fail); return; }
  if (t.id === 'pick-xlsx') { if (t.files[0]) importXlsx(t.files[0]); return; }
  if (t.id === 'pick-json') { const f = t.files[0]; if (f) f.text().then(x => { importBackup(JSON.parse(x)); toast('กู้ข้อมูลจากไฟล์สำรองแล้ว'); flush(); }).catch(() => toast('ไฟล์สำรองไม่ถูกต้อง')); return; }
  if (M && layer.contains(t)) return M.onChange?.(t);
  if (t.id === 'fcat') { S.f.cat = t.value; requestAnim(); render(); }
  else if (t.id === 'fsrc') { S.f.src = t.value; S.txShow = 300; requestAnim(); render(); }
  else if (t.id === 'r-from' || t.id === 'r-to') { const v = t.value; if (v) { if (t.id === 'r-from') { S.from = v; if (S.to < v) S.to = v; } else { S.to = v; if (S.from > v) S.from = v; } requestAnim(); render(); } }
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
// A newer build on the server? Offer one tap to switch; the new address bypasses every cached file.
async function checkBuild() {
  try {
    const r = await fetch('./version.json?' + Date.now(), { cache: 'no-store' }); if (!r.ok) return; const v = (await r.json()).build;
    if (v && v !== BUILD && BUILD !== 'dev' && !$('#newver')) {
      const el = document.createElement('button'); el.id = 'newver'; el.className = 'newver'; el.textContent = 'มีเวอร์ชันใหม่ แตะเพื่ออัปเดต';
      el.onclick = () => { location.replace(location.pathname + '?v=' + encodeURIComponent(v)); }; document.body.appendChild(el);
    }
  } catch { }
}
setInterval(checkBuild, 5 * 60000); document.addEventListener('visibilitychange', () => { if (!document.hidden) checkBuild(); });
window.__pc = { BUILD, store: storeMod, views: viewsMod, slip: slipMod, anim: animMod }; // build id, visible from the console when reporting a problem
boot().then(checkBuild).catch(fail);
