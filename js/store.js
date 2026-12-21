// Data model + persistence.
// Everything lives in memory (DB), is cached in IndexedDB for instant/offline loading, and — when a GitHub
// data repo is connected — is synced as JSON files: data/meta.json and data/tx-<year>.json.
// Sync is per-record last-write-wins (field `u` = updated ms), deletions are tombstones (x:1), so two devices
// editing at once never overwrite each other's new rows.
import { openIdb, idbGet, idbSet, idbDel, idbClear } from './idb.js?v=1221c';
import { GH, Conflict, RateLimit } from './github.js?v=1221c';
import { round2, uid, nz, debounce, today } from './util.js?v=1221c';

export const DEFAULT_SETTINGS = {
  company: '2NK', dept: 'คลังสินค้า', requester: '', reason: 'ใช้สำหรับค่าใช้จ่ายในคลังสินค้า',
  signers: ['ผู้ขอเบิก', 'ผู้ตรวจสอบ', 'ผู้อนุมัติ'], quick: [20000, 30000, 40000, 50000],
  opening: 0, voucherGroup: false, accounts: [], bulkCat: '', lockDate: '', u: 0, // lockDate: books reconciled up to and including this day // accounts: [{d: visible digits on the slip, n: sender name}]
};
export const DB = { settings: { ...DEFAULT_SETTINGS }, cats: [], tx: [], learned: {} };
export const sync = { state: 'local', at: 0, msg: '', pending: 0, up: 0, upTotal: 0, other: null, bg: null }; // up: slip pictures this device still has to send; other: {n, t, who} = another device's unsent pictures
export const perm = { readOnly: false };

let conn = null, gh = null, shas = {}, dirty = new Map(), pendingSlips = [], rev = 0, cache = null;
const subs = new Set();
export const onChange = fn => subs.add(fn);
const emit = () => subs.forEach(fn => fn());
const META = 'data/meta.json', txPath = y => `data/tx-${y}.json`;

// ---------- load ----------
export async function initStore(connection) {
  conn = connection; gh = conn.mode === 'github' ? new GH(conn.token) : null;
  await openIdb('pc2nk:' + (gh ? conn.owner + '/' + conn.repo : 'local'));
  const st = await idbGet('kv', 'state');
  if (st) {
    DB.settings = { ...DEFAULT_SETTINGS, ...st.DB.settings }; DB.cats = st.DB.cats || []; DB.tx = st.DB.tx || []; DB.learned = st.DB.learned || {};
    shas = st.shas || {}; dirty = new Map(st.dirty || []); pendingSlips = st.pendingSlips || [];
  }
  bump(false);
  sync.state = gh ? 'idle' : 'local';
  if (gh) { await pull(); flushSoon(); }
  started = true;
}
let started = false;
let bc = null; const tellTabs = () => { try { bc?.postMessage(1); } catch { } };
const saveCache = debounce(() => idbSet('kv', 'state', { DB, shas, dirty: [...dirty], pendingSlips }).then(() => { if (!gh && localDirty) { localDirty = false; tellTabs(); } }).catch(() => { }), 300);
let localDirty = false;
function bump(save = true) { rev++; cache = null; if (save) saveCache(); emit(); }
export const isEmpty = () => !DB.tx.length && !DB.cats.length;
export const isRemote = () => !!gh;
// Size of the data repo in bytes (GitHub updates this figure every so often, close enough for a warning).
export async function repoBytes() { if (!gh) return null; const r = await gh.repo(conn.owner, conn.repo); return (r.size || 0) * 1024; }

// ---------- merge / serialize ----------
function mergeRecs(local, remote) {
  let changed = false; const idx = new Map(local.map((r, i) => [r.id, i]));
  for (const r of remote || []) {
    const i = idx.get(r.id);
    if (i === undefined) { idx.set(r.id, local.push(r) - 1); changed = true; }
    else if ((r.u || 0) > (local[i].u || 0)) { local[i] = r; changed = true; }
  }
  return changed;
}
function mergeIn(path, obj) {
  let ch = false;
  if (path === META) {
    if (obj.settings && (obj.settings.u || 0) > (DB.settings.u || 0)) { DB.settings = { ...DEFAULT_SETTINGS, ...obj.settings }; ch = true; }
    ch = mergeRecs(DB.cats, obj.cats) || ch;
    for (const k in obj.learned || {}) if (!DB.learned[k] || (obj.learned[k].u || 0) > (DB.learned[k].u || 0)) { DB.learned[k] = obj.learned[k]; ch = true; }
  } else ch = mergeRecs(DB.tx, obj.tx);
  return ch;
}
function serialize(path) {
  if (path === META) return JSON.stringify({ v: 1, settings: DB.settings, cats: DB.cats, learned: DB.learned }, null, 1);
  const y = path.match(/tx-(\d{4})/)[1];
  return '{"v":1,"tx":[\n' + DB.tx.filter(t => t.d.startsWith(y)).map(t => JSON.stringify(t, strip)).join(',\n') + '\n]}';
}
const strip = (k, v) => k[0] === '_' ? undefined : v; // _b/_cy are derived, never stored
const mark = path => { dirty.set(path, (dirty.get(path) || 0) + 1); };

// ---------- sync (serialised through one queue) ----------
let chain = Promise.resolve();
const queue = fn => (chain = chain.then(fn, fn));
const setSync = (state, msg = '') => { const p = dirty.size + pendingSlips.length, same = sync.state === state && sync.msg === msg && sync.pending === p; sync.state = state; sync.msg = msg; sync.pending = p; sync.up = pendingSlips.length; if (sync.up > sync.upTotal) sync.upTotal = sync.up; if (!sync.up) sync.upTotal = 0; if (state === 'idle') sync.at = Date.now(); if (!same) emit(); };
const listTag = { etag: '' }; const remoteSubs = new Set();
// Slip pictures travel separately from the entries, so another screen can see an entry before its picture has arrived.
// The sending device therefore publishes how many pictures it still holds (data/uploading.json): at the start, every 20
// pictures, and when it is done. Other screens show that number, and when it was last updated.
const UP = 'data/uploading.json', doneSubs = new Set(); let upPosted = -1;
export const onUploadsDone = fn => doneSubs.add(fn);
const deviceId = (() => { try { let d = localStorage.getItem('pc.dev'); if (!d) { d = uid('d'); localStorage.setItem('pc.dev', d); } return d; } catch { return 'd0'; } })();
const deviceName = () => /iPhone|iPad|Android/i.test(navigator.userAgent || '') ? 'มือถือ' : 'คอมพิวเตอร์';
async function postUp(n) {
  if (n === upPosted || (n > 0 && upPosted > 0 && Math.abs(upPosted - n) < 20)) return;
  const put = () => gh.putText(conn.owner, conn.repo, UP, JSON.stringify({ id: deviceId, who: deviceName(), n, total: Math.max(n, sync.upTotal), t: Date.now() }), shas[UP], 'slip upload status');
  try { shas[UP] = await put(); upPosted = n; }
  catch (e) { if (e instanceof Conflict) { try { const got = await gh.getText(conn.owner, conn.repo, UP); if (got) shas[UP] = got.sha; else delete shas[UP]; shas[UP] = await put(); upPosted = n; } catch { } } } // best effort only
}
// A computer left running the app in the background (data/bg.json) reports in after each automatic Drive check, at
// most every 30 minutes, so every screen can show whether it is still working and what went wrong if not.
const BG = 'data/bg.json'; let bgPosted = 0, bgErr = '';
export async function postBg(info) {
  if (!gh || perm.readOnly || (Date.now() - bgPosted < 30 * 60_000 && (info.err || '') === bgErr)) return;
  bgErr = info.err || '';
  const body = () => JSON.stringify({ id: deviceId, who: deviceName(), t: Date.now(), ...info });
  try { shas[BG] = await gh.putText(conn.owner, conn.repo, BG, body(), shas[BG], 'background check'); bgPosted = Date.now(); }
  catch (e) { if (e instanceof Conflict) { try { const got = await gh.getText(conn.owner, conn.repo, BG); if (got) shas[BG] = got.sha; else delete shas[BG]; shas[BG] = await gh.putText(conn.owner, conn.repo, BG, body(), shas[BG], 'background check'); bgPosted = Date.now(); } catch { } } }
  sync.bg = JSON.parse(body()); emit();
}
export const onRemoteChange = fn => remoteSubs.add(fn); // another device or tab changed the data

export function pull() {
  if (!gh) return Promise.resolve();
  return queue(async () => {
    try {
      const files = await gh.list(conn.owner, conn.repo, 'data', listTag);
      if (files === null) { if (sync.state === 'error' || sync.state === 'offline') setSync(dirty.size || pendingSlips.length ? 'saving' : 'idle'); return; } // nothing new
      let changed = false;
      for (const f of files) {
        const path = 'data/' + f.name;
        if (f.name === 'uploading.json' && shas[path] !== f.sha) { // another device's progress with its slip pictures
          const got = await gh.getText(conn.owner, conn.repo, path); shas[path] = f.sha;
          if (got) { try { const u = JSON.parse(got.text), was = sync.other; sync.other = u.id !== deviceId && u.n > 0 ? { n: u.n, total: Math.max(u.total || 0, u.n), t: u.t, who: u.who || 'อีกเครื่อง' } : null; if (u.id !== deviceId && was && !sync.other) doneSubs.forEach(fn => fn(u.who || 'อีกเครื่อง')); emit(); } catch { } }
          continue;
        }
        if (f.name === 'bg.json') { if (shas[path] !== f.sha) { const got = await gh.getText(conn.owner, conn.repo, path); shas[path] = f.sha; if (got) { try { sync.bg = JSON.parse(got.text); emit(); } catch { } } } continue; }
        if (!/^(meta|tx-\d{4})\.json$/.test(f.name) || shas[path] === f.sha) continue;
        const got = await gh.getText(conn.owner, conn.repo, path);
        if (!got) continue;
        changed = mergeIn(path, JSON.parse(got.text)) || changed; shas[path] = got.sha;
      }
      if (changed) { bump(); if (started) remoteSubs.forEach(fn => fn()); } else saveCache();
      setSync(dirty.size || pendingSlips.length ? 'saving' : 'idle');
    } catch (e) { setSync(navigator.onLine === false ? 'offline' : 'error', e.message); }
  });
}
export function flush() {
  if (!gh) return Promise.resolve();
  return queue(async () => {
    if (!dirty.size && !pendingSlips.length) return;
    if (Date.now() < holdUntil) { setSync('saving', 'GitHub จำกัดความเร็ว จะส่งรูปสลิปต่อเองอัตโนมัติ'); return; }
    setSync('saving');
    try {
      // 1) the entries themselves first: small, and what every device needs
      for (const path of [...dirty.keys()]) {
        for (let attempt = 0; ; attempt++) {
          const ver = dirty.get(path);
          try {
            shas[path] = await gh.putText(conn.owner, conn.repo, path, serialize(path), shas[path], 'update ' + path.replace('data/', ''));
            if (dirty.get(path) === ver) dirty.delete(path);
            tellTabs(); break;
          } catch (e) {
            if (!(e instanceof Conflict) || attempt >= 4) throw e;
            const got = await gh.getText(conn.owner, conn.repo, path);
            if (got) { if (mergeIn(path, JSON.parse(got.text))) bump(); shas[path] = got.sha; } else delete shas[path];
          }
        }
      }
      // 2) slip images: any number can queue up; send a few per turn so saving and syncing are never blocked
      const hadSlips = pendingSlips.length; if (hadSlips) await postUp(hadSlips);
      for (let k = 0; k < 4 && pendingSlips.length; k++) {
        const s = pendingSlips[0], blob = await idbGet('slips', s.id);
        if (blob) {
          try { await gh.putBytes(conn.owner, conn.repo, s.path, await blob.arrayBuffer(), null, 'slip ' + s.id); }
          catch (e) { if (!(e instanceof Conflict)) throw e; } // already uploaded
          idbDel('slips', s.id).catch(() => { }); // uploaded: free this device's storage, it is fetched again on demand
        }
        pendingSlips.shift(); saveCache(); sync.up = pendingSlips.length; emit();
        if (pendingSlips.length > 20) await new Promise(r => setTimeout(r, 800)); // stay under GitHub's write pace
      }
      if (hadSlips && !pendingSlips.length) { await postUp(0); doneSubs.forEach(fn => fn('')); }
      saveCache(); const more = dirty.size || pendingSlips.length;
      setSync(more ? 'saving' : 'idle', pendingSlips.length ? `กำลังส่งรูปสลิป เหลือ ${pendingSlips.length} รูป` : '');
      if (more) setTimeout(() => flush(), 50);
    } catch (e) {
      if (e instanceof RateLimit) { holdUntil = Date.now() + e.wait * 1000; setSync('saving', `GitHub จำกัดความเร็ว จะส่งต่อเองในอีกประมาณ ${Math.ceil(e.wait / 60)} นาที (เหลือ ${pendingSlips.length} รูป)`); clearTimeout(retryT); retryT = setTimeout(() => flush(), e.wait * 1000 + 500); }
      else { setSync(navigator.onLine === false ? 'offline' : 'error', e.message); retryLater(); }
    }
  });
}
let holdUntil = 0;
const flushSoon = debounce(() => flush(), 1200);
let retryT; const retryLater = () => { clearTimeout(retryT); retryT = setTimeout(() => flush(), 20000); };
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { pull(); flush(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  // Other open screens follow along: every 15 s ask GitHub whether anything changed (an unchanged answer costs nothing),
  // and tabs on this same device tell each other immediately.
  setInterval(() => { if (!document.hidden || localStorage.getItem('pc.bg') === 'true') pull(); }, 15000); // pc.bg: this computer keeps working while minimised
  window.addEventListener('focus', () => pull());
  try {
    bc = new BroadcastChannel('pc2nk');
    bc.onmessage = async () => {
      if (gh) return pull();
      const st = await idbGet('kv', 'state').catch(() => null); if (!st) return; // same-device storage mode: reload what the other tab saved
      DB.settings = { ...DEFAULT_SETTINGS, ...st.DB.settings }; DB.cats = st.DB.cats || []; DB.tx = st.DB.tx || []; DB.learned = st.DB.learned || {};
      bump(false); remoteSubs.forEach(fn => fn());
    };
  } catch { }
  window.addEventListener('beforeunload', e => { if (gh && (dirty.size || pendingSlips.length)) { e.preventDefault(); e.returnValue = ''; } });
}
let nLocal = 0; export const localChanges = () => nLocal; // edits made on this screen (as opposed to data arriving from elsewhere)
function changed(paths) { paths.forEach(mark); localDirty = true; nLocal++; bump(); if (gh) { setSync('saving'); flushSoon(); } }

// ---------- mutations ----------
const guard = () => { if (perm.readOnly) throw new Error('บัญชีนี้ดูได้อย่างเดียว'); };
const yearOf = t => t.d.slice(0, 4);
export function nextOrder(date) { let m = 0; for (const t of DB.tx) if (t.d === date && !t.x && t.o > m) m = t.o; return m + 1; }

// tx = {id?, d, c, a, t:'i'|'o', n, s?:[], r?, src?}
export function putTx(tx) {
  guard();
  const paths = new Set(); const now = Date.now();
  const i = tx.id ? DB.tx.findIndex(t => t.id === tx.id) : -1;
  if (i >= 0) {
    const old = DB.tx[i]; paths.add(txPath(yearOf(old)));
    const next = { ...old, ...tx, a: round2(tx.a ?? old.a), u: now };
    if (next.d !== old.d && tx.o === undefined) next.o = nextOrder(next.d);
    DB.tx[i] = next; paths.add(txPath(yearOf(next)));
    changed(paths); return next;
  }
  const rec = { id: tx.id || uid('t'), d: tx.d, o: tx.o ?? nextOrder(tx.d), c: tx.c, a: round2(tx.a), t: tx.t, n: tx.n || '', s: tx.s || [], r: tx.r || '', src: tx.src || 'manual', ...(tx.tm ? { tm: tx.tm } : {}), cr: now, u: now }; // cr = when it was added to the system
  DB.tx.push(rec); changed([txPath(yearOf(rec))]); return rec;
}
export function putManyTx(list) { // bulk import, existing ids are skipped
  guard(); const have = new Set(DB.tx.map(t => t.id)), paths = new Set(), now = Date.now(); let n = 0;
  for (const t of list) { if (have.has(t.id)) continue; DB.tx.push({ s: [], r: '', n: '', ...t, a: round2(t.a), u: now }); paths.add(txPath(yearOf(t))); n++; }
  if (n) changed(paths); return n;
}
export function delTx(id) { guard(); const t = DB.tx.find(x => x.id === id); if (!t) return; t.x = 1; t.u = Date.now(); changed([txPath(yearOf(t))]); }
// ---------- slips waiting for an entry ----------
// A stored slip picture that is attached to no entry (taken off an entry it did not belong to, or never matched).
// It is kept as a record marked x:'p'. Every build treats a record with x set as "not an entry", so a waiting slip
// never touches the balance, on any device.
export const pool = () => DB.tx.filter(t => t.x === 'p').sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : (a.cr || 0) - (b.cr || 0));
export function addPool(rec, { d, a, n = '', why = '', c = '', t = 'o' }) { guard(); const now = Date.now(), r = { id: uid('p'), d, o: 0, c, a: round2(a || 0), t, n, s: [rec], r: why, src: 'pool', x: 'p', cr: now, u: now }; DB.tx.push(r); changed([txPath(yearOf(r))]); return r; }
// Tax invoices that found no entry (no expense with the same amount, or the total could not be read): kept as x:'q'
// records holding the stored pages, so every device shows them for review. Like the slip pool, they never touch the balance.
export const invPool = () => DB.tx.filter(t => t.x === 'q').sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : (a.cr || 0) - (b.cr || 0));
export function addInvPool(v, { d, a, n = '', why = '' }) { guard(); const now = Date.now(), r = { id: uid('q'), d, o: 0, c: '', a: round2(a || 0), t: 'o', n, s: [], v, r: why, src: 'inv', x: 'q', cr: now, u: now }; DB.tx.push(r); changed([txPath(yearOf(r))]); return r; }
export function setPool(id, patch) { guard(); const t = DB.tx.find(x => x.id === id && x.x === 'p'); if (!t) return; Object.assign(t, patch, { u: Date.now() }); changed([txPath(yearOf(t))]); }
export function swapOrder(a, b) { guard(); const x = DB.tx.find(t => t.id === a), y = DB.tx.find(t => t.id === b); if (!x || !y) return; const o = x.o; x.o = y.o; y.o = o; if (x.o === y.o) y.o += 0.5; x.u = y.u = Date.now(); changed([txPath(yearOf(x))]); }
export function putCat(cat) {
  guard(); const now = Date.now(); const i = cat.id ? DB.cats.findIndex(c => c.id === cat.id) : -1;
  if (i >= 0) DB.cats[i] = { ...DB.cats[i], ...cat, u: now }; else DB.cats.push({ id: cat.id || uid('c'), name: cat.name, type: cat.type || 'out', group: cat.group || 'ทั่วไป', kw: cat.kw || [], u: now });
  changed([META]); return i >= 0 ? DB.cats[i] : DB.cats[DB.cats.length - 1];
}
export function setSettings(patch) { guard(); DB.settings = { ...DB.settings, ...patch, u: Date.now() }; changed([META]); }
export function learn(memo, catId) { const k = nz(memo); if (k.length < 2 || perm.readOnly) return; DB.learned[k] = { c: catId, u: Date.now() }; changed([META]); }
export function importBackup(obj) {
  guard(); const paths = new Set([META]);
  mergeIn(META, obj); mergeRecs(DB.tx, obj.tx);
  DB.tx.forEach(t => paths.add(txPath(yearOf(t)))); changed(paths);
}
export const exportBackup = () => ({ v: 1, exported: new Date().toISOString(), settings: DB.settings, cats: DB.cats, learned: DB.learned, tx: JSON.parse(JSON.stringify(DB.tx, strip)) });
export async function wipeLocal() { await idbClear('kv'); await idbClear('slips'); }

// ---------- slips ----------
const urls = new Map();
export async function addSlipBlob(id, blob, month) {
  await idbSet('slips', id, blob);
  const path = `slips/${month}/${id}.jpg`;
  if (gh) { pendingSlips.push({ id, path }); sync.up = pendingSlips.length; if (sync.up > sync.upTotal) sync.upTotal = sync.up; saveCache(); }
  return path;
}
export async function slipUrl(slip) {
  if (urls.has(slip.id)) return urls.get(slip.id);
  let blob = await idbGet('slips', slip.id);
  if (!blob && gh && slip.p) {
    const bytes = await gh.getBytes(conn.owner, conn.repo, slip.p);
    if (bytes) blob = new Blob([bytes], { type: 'image/jpeg' }); // kept in memory for this visit only
  }
  if (!blob) throw new Error(sync.other ? `รูปนี้ยังมาไม่ถึง: ${sync.other.who}ยังส่งรูปสลิปไม่ครบ เหลือประมาณ ${sync.other.n} รูป เปิดแอปบนเครื่องนั้นค้างไว้จนส่งครบ` : pendingSlips.some(p => p.id === slip.id) ? 'รูปนี้ยังรอส่งจากเครื่องนี้อยู่' : 'ยังไม่พบรูปสลิปนี้ในระบบ ถ้าเพิ่งอัปโหลดจากอีกเครื่อง ให้เปิดแอปบนเครื่องนั้นค้างไว้จนขึ้นว่าส่งรูปครบ');
  const u = URL.createObjectURL(blob); urls.set(slip.id, u); return u;
}

// ---------- derived view (memoised per revision) ----------
export const revision = () => rev;
export function view() {
  if (cache) return cache;
  const catById = new Map(DB.cats.map(c => [c.id, c]));
  const list = DB.tx.filter(t => !t.x).sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : (a.o - b.o) || (a.id < b.id ? -1 : 1));
  // Within a day, entries that know their time (a time typed in, or the transfer time on their slip) are put in
  // time order. Entries without a time — the imported Excel rows, a withdrawal typed in without one — stay exactly
  // where they are and act as fences, so past cycles and the imported running balance never shift.
  for (const t of list) { t._tm = ''; if (t.src === 'excel') continue; t._tm = t.tm || ''; if (!t._tm) for (const s of t.s || []) if (s.at && s.at.slice(0, 10) === t.d && s.at.length >= 16 && (!t._tm || s.at.slice(11, 16) < t._tm)) t._tm = s.at.slice(11, 16); }
  for (let i = 0; i < list.length;) {
    if (!list[i]._tm) { i++; continue; }
    let j = i; while (j < list.length && list[j]._tm && list[j].d === list[i].d) j++;
    if (j - i > 1) { const seg = list.slice(i, j).sort((a, b) => a._tm < b._tm ? -1 : a._tm > b._tm ? 1 : (a.o - b.o) || (a.id < b.id ? -1 : 1)); for (let k = 0; k < seg.length; k++) list[i + k] = seg[k]; }
    i = j;
  }
  const byId = new Map(); const cycles = []; let bal = round2(DB.settings.opening || 0);
  let cur = { no: 0, pre: true, start: list[0]?.d || today(), end: list[0]?.d || today(), open: bal, wd: 0, out: 0, inc: 0, items: [], incs: [] };
  const yearCount = {};
  for (const t of list) {
    const cat = catById.get(t.c);
    if (cat?.type === 'wd' && t.t === 'i') {
      cur.close = bal; if (!cur.pre || cur.items.length || cur.incs.length) cycles.push(cur);
      const y = t.d.slice(0, 4); yearCount[y] = (yearCount[y] || 0) + 1;
      cur = { no: cycles.filter(c => !c.pre).length + 1, yno: yearCount[y], start: t.d, end: t.d, open: bal, wd: t.a, wdTx: t, out: 0, inc: 0, items: [], incs: [] };
    } else {
      if (t.t === 'o') { cur.out = round2(cur.out + t.a); cur.items.push(t); } else { cur.inc = round2(cur.inc + t.a); cur.incs.push(t); }
      cur.end = t.d;
    }
    bal = round2(bal + (t.t === 'i' ? t.a : -t.a));
    byId.set(t.id, t); t._b = bal; t._cy = cur.no;
  }
  cur.close = bal; cur.live = true; if (!cur.pre || cur.items.length || cur.incs.length) cycles.push(cur);
  const years = [...new Set(list.map(t => +t.d.slice(0, 4)))]; if (!years.length) years.push(+today().slice(0, 4));
  cache = { list, byId, catById, cycles, balance: bal, years, cats: DB.cats.filter(c => !c.x), last: list[list.length - 1] };
  return cache;
}
export const catName = id => view().catById.get(id)?.name || '(ไม่มีหมวด)';
export const reviewCount = () => view().list.reduce((n, t) => n + (t.r ? 1 : 0), 0);
export function aggregate(pred) {
  let wd = 0, oi = 0, out = 0, n = 0; const by = {}; const { catById } = view();
  for (const t of view().list) {
    if (!pred(t)) continue; n++;
    if (t.t === 'i') { if (catById.get(t.c)?.type === 'wd') wd += t.a; else oi += t.a; } else { out += t.a; by[t.c] = (by[t.c] || 0) + t.a; }
  }
  return { wd: round2(wd), oi: round2(oi), out: round2(out), n, by };
}
