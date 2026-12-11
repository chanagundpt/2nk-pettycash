// Thin GitHub REST client used as the data store: JSON files and slip images live in a private repo.
import { b64ToUtf8, utf8ToB64, bytesToB64, b64ToBytes } from './util.js?v=1211a';

export class Conflict extends Error { }
export class RateLimit extends Error { constructor(wait) { super('GitHub จำกัดความเร็วชั่วคราว'); this.wait = wait; } }
export class GH {
  constructor(token, api = 'https://api.github.com') { this.token = token; this.api = api; }
  async req(method, path, body, accept, extra) {
    const r = await fetch(this.api + path, {
      method, cache: 'no-store',
      headers: { Authorization: 'Bearer ' + this.token, Accept: accept || 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(extra || {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r;
  }
  async repo(owner, repo) {
    const r = await this.req('GET', `/repos/${owner}/${repo}`);
    if (r.status === 401) throw new Error('โทเคนไม่ถูกต้องหรือหมดอายุ');
    if (r.status === 404 || r.status === 403) throw new Error(`เข้าถึง ${owner}/${repo} ไม่ได้ ตรวจชื่อ repo และสิทธิ์ของโทเคน`);
    if (!r.ok) throw new Error('GitHub ตอบกลับผิดพลาด ' + r.status);
    return r.json();
  }
  // -> [{name, sha, size}] ([] when the folder or the repo is still empty)
  // tag = {etag}: pass the same object each time; returns null when nothing changed since the last call (a free request)
  async list(owner, repo, dir, tag) {
    const r = await this.req('GET', `/repos/${owner}/${repo}/contents/${dir}`, null, null, tag && tag.etag ? { 'If-None-Match': tag.etag } : null);
    if (r.status === 304) return null;
    if (tag) tag.etag = r.headers.get('etag') || '';
    if (r.status === 404) return [];
    if (!r.ok) throw new Error('อ่านรายการไฟล์ไม่สำเร็จ ' + r.status);
    const j = await r.json(); return Array.isArray(j) ? j.map(f => ({ name: f.name, sha: f.sha, size: f.size })) : [];
  }
  // -> {text, sha} or null
  async getText(owner, repo, path) {
    const r = await this.req('GET', `/repos/${owner}/${repo}/contents/${encodeURI(path)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('อ่านไฟล์ไม่สำเร็จ ' + r.status);
    const j = await r.json();
    if (j.content) return { text: b64ToUtf8(j.content), sha: j.sha };
    const b = await this.req('GET', `/repos/${owner}/${repo}/git/blobs/${j.sha}`); // files over 1 MB
    if (!b.ok) throw new Error('อ่านไฟล์ไม่สำเร็จ ' + b.status);
    return { text: b64ToUtf8((await b.json()).content), sha: j.sha };
  }
  async getBytes(owner, repo, path) {
    const r = await this.req('GET', `/repos/${owner}/${repo}/contents/${encodeURI(path)}`, null, 'application/vnd.github.raw+json');
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('อ่านไฟล์ไม่สำเร็จ ' + r.status);
    return new Uint8Array(await r.arrayBuffer());
  }
  async put(owner, repo, path, b64, sha, message) {
    const r = await this.req('PUT', `/repos/${owner}/${repo}/contents/${encodeURI(path)}`, { message, content: b64, ...(sha ? { sha } : {}) });
    if (r.status === 409 || r.status === 422) { const c = new Conflict('ไฟล์ถูกแก้จากเครื่องอื่น'); c.status = r.status; throw c; }
    if (r.status === 429 || (r.status === 403 && (r.headers.get('retry-after') || r.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(await r.clone().text())))) {
      const reset = +r.headers.get('x-ratelimit-reset') || 0, ra = +r.headers.get('retry-after') || 0;
      throw new RateLimit(Math.min(3600, Math.max(60, ra, reset ? reset - Date.now() / 1000 : 0)));
    }
    if (!r.ok) throw new Error('บันทึกไฟล์ไม่สำเร็จ ' + r.status);
    return (await r.json()).content.sha;
  }
  putText(owner, repo, path, text, sha, message) { return this.put(owner, repo, path, utf8ToB64(text), sha, message); }
  putBytes(owner, repo, path, bytes, sha, message) { return this.put(owner, repo, path, bytesToB64(bytes), sha, message); }
}
export { b64ToBytes };
