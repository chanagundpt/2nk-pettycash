// Small shared helpers: formatting, dates (always 'YYYY-MM-DD' strings), ids, crypto, script loading.
export const BUILD = '1224a'; // set by tools/stamp.py
export const BUILD_AT = '2026-12-24T02:36:01Z'; // when this build was made (UTC), set by tools/stamp.py
// "3 ธ.ค. 2569 13:45 น." in Thai time, whatever the device's own time zone is
export const buildWhen = () => { const d = new Date(BUILD_AT); if (!BUILD_AT || isNaN(d)) return ''; const t = new Date(d.getTime() + 7 * 36e5), p = n => String(n).padStart(2, '0'); return t.getUTCDate() + ' ' + MS[t.getUTCMonth()] + ' ' + (t.getUTCFullYear() + 543) + ' ' + p(t.getUTCHours()) + ':' + p(t.getUTCMinutes()) + ' น.'; };
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
export const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

export const MS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
export const MF = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
export const DW = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

export const f2 = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmt = (n, dp) => {
  const x = Math.abs(round2(n || 0));
  const whole = Number.isInteger(x);
  return (n < 0 ? '-' : '') + '฿' + x.toLocaleString('en-US', { minimumFractionDigits: dp ?? (whole ? 0 : 2), maximumFractionDigits: 2 });
};
export const parseAmount = s => { const n = parseFloat(String(s ?? '').replace(/[,\s฿]/g, '')); return Number.isFinite(n) ? round2(n) : NaN; };

const p2 = n => String(n).padStart(2, '0');
export const ymd = (d = new Date()) => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
export const today = () => ymd(new Date());
export const parts = s => { const [y, m, d] = s.split('-').map(Number); return { y, m: m - 1, d }; };
export const toDate = s => { const p = parts(s); return new Date(p.y, p.m, p.d); };
export const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return ymd(d); };
export const dayDiff = (a, b) => Math.round((toDate(a) - toDate(b)) / 864e5);
export const be = y => y + 543;
// Short date with the Buddhist year in two digits, as printed on bank slips: 15 ธ.ค. 69
export const dS = s => { const p = parts(s); return p.d + ' ' + MS[p.m] + ' ' + String(be(p.y)).slice(-2); };
export const dDM = s => { const p = parts(s); return p.d + ' ' + MS[p.m]; }; // day and month only, when the year follows
export const dL = s => { const p = parts(s); return p.d + ' ' + MS[p.m] + ' ' + be(p.y); };
export const dN = s => { const p = parts(s); return p2(p.d) + '/' + p2(p.m + 1) + '/' + be(p.y); };
export const dFull = s => { const p = parts(s); return 'วัน' + DW[toDate(s).getDay()] + 'ที่ ' + p.d + ' ' + MF[p.m] + ' ' + be(p.y); };
export const ym = s => s.slice(0, 7);

export const uid = (prefix = '') => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// normalise text for fuzzy comparison: lower-case, strip spaces and punctuation
export const nz = s => String(s ?? '').toLowerCase().replace(/[\s\-_.&+\/,()'"“”:;=*]/g, '');

export function bahtText(n) {
  const D = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'], U = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
  const rd = s => {
    s = String(+s); if (s.length > 6) return rd(s.slice(0, -6)) + 'ล้าน' + (+s.slice(-6) ? rd(s.slice(-6)) : '');
    let o = '';
    for (let i = 0; i < s.length; i++) {
      const d = +s[i], p = s.length - i - 1; if (!d) continue;
      if (p === 0 && d === 1 && s.length > 1) o += 'เอ็ด'; else if (p === 1 && d === 2) o += 'ยี่สิบ'; else if (p === 1 && d === 1) o += 'สิบ'; else o += D[d] + U[p];
    }
    return o;
  };
  const [b, s] = Math.abs(n).toFixed(2).split('.');
  if (!+b && !+s) return 'ศูนย์บาทถ้วน';
  return (+b ? rd(b) + 'บาท' : '') + (+s ? rd(s) + 'สตางค์' : 'ถ้วน');
}

// ---- bytes / base64 ----
export const bytesToB64 = bytes => { let s = ''; const b = new Uint8Array(bytes); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
export const b64ToBytes = b64 => { const s = atob(b64.replace(/\s/g, '')); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
export const utf8ToB64 = str => bytesToB64(new TextEncoder().encode(str));
export const b64ToUtf8 = b64 => new TextDecoder().decode(b64ToBytes(b64));
export async function sha256Hex(buf) { const h = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join(''); }

// ---- password-based encryption (PBKDF2 + AES-GCM) ----
const ITER = 310000;
async function keyFrom(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function encryptJSON(obj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(password, salt, ITER);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { s: bytesToB64(salt), i: ITER, v: bytesToB64(iv), c: bytesToB64(ct) };
}
export async function decryptJSON(rec, password) {
  const key = await keyFrom(password, b64ToBytes(rec.s), rec.i);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(rec.v) }, key, b64ToBytes(rec.c)); // throws on wrong password
  return JSON.parse(new TextDecoder().decode(pt));
}

// ---- lazy script loading for the heavy vendor libraries ----
const loaded = {};
export function loadScript(src) {
  return loaded[src] ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('โหลดไฟล์ไม่สำเร็จ: ' + src)); };
    document.head.appendChild(s);
  });
}
export function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const ls = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem(k); } catch { } },
};
