// Login with username + password.
// Each user entry holds the connection details (GitHub token, repo names) encrypted with that user's password,
// so the public auth.json never contains a readable token. Wrong password = decryption fails = no access.
import { encryptJSON, decryptJSON, ls } from './util.js?v=1224b';
import { GH } from './github.js?v=1224b';

const K_AUTH = 'pc.auth', K_SESS = 'pc.session';
export const normUser = u => String(u || '').trim().toLowerCase();

export async function loadAuth() {
  let remote = null;
  try { const r = await fetch('./auth.json', { cache: 'no-store' }); if (r.ok) remote = await r.json(); } catch { }
  const local = ls.get(K_AUTH);
  const users = [...(remote?.users || [])];
  (local?.users || []).forEach(u => { if (!users.some(x => x.u === u.u)) users.push(u); });
  return { v: 1, users };
}

export function getSession() {
  try {
    const raw = sessionStorage.getItem(K_SESS) || localStorage.getItem(K_SESS);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (s.exp && s.exp < Date.now()) { logout(); return null; }
    return s;
  } catch { return null; }
}
function setSession(sess, remember) {
  const raw = JSON.stringify({ ...sess, exp: remember ? Date.now() + 30 * 864e5 : 0 });
  try { sessionStorage.setItem(K_SESS, raw); if (remember) localStorage.setItem(K_SESS, raw); else localStorage.removeItem(K_SESS); } catch { }
}
// The computer that works in the background: every use starts the 30 days again, so it only has to log in again
// after being off for 30 days. Not for someone taken off the user list, and never for a login that was not remembered.
export async function keepSession() {
  let cfg; try { const r = await fetch('./auth.json', { cache: 'no-store' }); if (!r.ok) return false; cfg = await r.json(); } catch { return false; }
  try {
    const s = JSON.parse(localStorage.getItem(K_SESS) || 'null');
    if (!s || !s.exp || s.exp < Date.now() || s.exp > Date.now() + 29 * 864e5 || !(cfg.users || []).some(u => u.u === s.u)) return false;
    const { exp, ...sess } = s; setSession(sess, true); return true;
  } catch { return false; }
}
export function logout() { try { sessionStorage.removeItem(K_SESS); localStorage.removeItem(K_SESS); } catch { } }

export async function login(cfg, username, password, remember) {
  const u = cfg.users.find(x => x.u === normUser(username));
  if (!u) throw new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  let payload;
  try { payload = await decryptJSON(u.enc, password); } catch { throw new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'); }
  const sess = { u: u.u, name: u.n, role: u.role, ...payload };
  setSession(sess, remember);
  return sess;
}

// conn = {mode:'github', token, owner, repo, appOwner, appRepo} | {mode:'local'}
export async function makeUser(conn, username, name, role, password) {
  return { u: normUser(username), n: name || username, role, enc: await encryptJSON(conn, password) };
}

// Save the user list: always on this device, and to auth.json in the app repo when we can (so every device can log in).
export async function saveAuth(cfg, conn) {
  ls.set(K_AUTH, cfg);
  if (conn.mode !== 'github' || !conn.appRepo) return { published: false, reason: 'local' };
  try {
    const gh = new GH(conn.token);
    const cur = await gh.getText(conn.appOwner, conn.appRepo, 'auth.json');
    await gh.putText(conn.appOwner, conn.appRepo, 'auth.json', JSON.stringify(cfg, null, 1), cur?.sha, 'update users');
    return { published: true };
  } catch (e) { return { published: false, reason: e.message }; }
}

export function connOf(sess) {
  return sess.mode === 'github'
    ? { mode: 'github', token: sess.token, owner: sess.owner, repo: sess.repo, appOwner: sess.appOwner, appRepo: sess.appRepo }
    : { mode: 'local' };
}
// Guess the app repo from a GitHub Pages address: https://<owner>.github.io/<repo>/
export function guessPages() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  return m ? { owner: m[1], repo: location.pathname.split('/').filter(Boolean)[0] || m[1] + '.github.io' } : { owner: '', repo: '' };
}
export function passwordProblem(pw) {
  if (pw.length < 8) return 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร';
  if (!/[a-zA-Zก-๙]/.test(pw) || !/\d/.test(pw)) return 'รหัสผ่านต้องมีทั้งตัวอักษรและตัวเลข';
  return '';
}
