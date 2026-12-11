// Sync safety tests. Run: node --test --test-force-exit tests/
// The store runs here against an in-memory stand-in for IndexedDB and for the GitHub API (no network, no real data).
import test from 'node:test';
import assert from 'node:assert/strict';

// ---- stand-ins for the browser ----
const mem = new Map();
globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
const dbs = new Map();
globalThis.indexedDB = {
  open(name) {
    const rq = {}; queueMicrotask(() => {
      let stores = dbs.get(name); const fresh = !stores; if (fresh) dbs.set(name, stores = {});
      rq.result = {
        createObjectStore: n => { stores[n] = new Map(); },
        transaction(n) {
          const t = {}, done = r => { queueMicrotask(() => t.oncomplete && t.oncomplete()); return r; };
          t.objectStore = () => ({ get: k => done({ result: stores[n].get(k) }), put: (v, k) => done((stores[n].set(k, v), {})), delete: k => done((stores[n].delete(k), {})), clear: () => done((stores[n].clear(), {})) });
          return t;
        },
      };
      if (fresh) rq.onupgradeneeded(); rq.onsuccess();
    }); return rq;
  },
};
// ---- stand-in for the GitHub contents API ----
const files = new Map(); let seq = 0, hook = null; const calls = [];
const put = (path, text) => files.set(path, { content: Buffer.from(text).toString('base64'), sha: 's' + (++seq) });
const res = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: k => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body), clone() { return this; }, arrayBuffer: async () => new ArrayBuffer(0) });
globalThis.fetch = async (url, opt = {}) => {
  const path = decodeURIComponent(new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, '')), m = opt.method || 'GET';
  calls.push(m + ' ' + path);
  const h = hook && hook(m, path); if (h) return h;
  if (m === 'GET') {
    const f = files.get(path); if (f) return res(200, f);
    const dir = [...files.keys()].filter(k => k.startsWith(path + '/'));
    if (!dir.length) return res(404, {});
    const etag = dir.map(k => files.get(k).sha).join();
    if ((opt.headers || {})['If-None-Match'] === etag) return res(304, null, { etag });
    return res(200, dir.map(k => ({ name: k.split('/').pop(), sha: files.get(k).sha, size: 1 })), { etag });
  }
  const b = JSON.parse(opt.body), f = files.get(path);
  if (f && !b.sha) return res(422, {}); if (f && b.sha !== f.sha) return res(409, {});
  files.set(path, { content: b.content, sha: 's' + (++seq) }); return res(200, { content: { sha: files.get(path).sha } });
};
const remote = path => JSON.parse(Buffer.from(files.get(path).content, 'base64').toString());

const store = await import('../js/store.js');
const { loadAuth } = await import('../js/auth.js');
const conn = repo => ({ mode: 'github', token: 't', owner: 'o', repo });
const seed = () => {
  files.clear();
  put('data/meta.json', JSON.stringify({ v: 1, settings: { company: 'ACME', accounts: [{ d: '1234', n: '' }], drive: { url: 'u', key: 'k' }, u: 5 }, cats: [{ id: 'c1', name: 'Food', type: 'out', u: 1 }], learned: {} }));
  put('data/tx-2025.json', JSON.stringify({ v: 1, tx: [{ id: 'a', d: '2025-12-01', o: 1, c: 'c1', a: 50, t: 'o', n: '', s: [], u: 1 }] }));
  put('data/tx-2026.json', JSON.stringify({ v: 1, tx: [{ id: 'b', d: '2026-12-01', o: 1, c: 'c1', a: 100, t: 'o', n: '', s: [], u: 1 }] }));
};

test('a file that failed to load is asked for again on the next sync (not skipped as "nothing new")', async () => {
  seed(); let failed = 0; hook = (m, p) => m === 'GET' && p === 'data/tx-2025.json' && !failed++ ? res(500, {}) : null;
  await store.initStore(conn('r1')); hook = null;
  assert.equal(store.sync.state, 'error');
  await store.pull();
  assert.equal(store.sync.state, 'idle');
  assert.equal(store.view().list.length, 2);
  assert.equal(store.view().balance, -150);
});

test('nothing can be saved over the books while they have never been read on this device', async () => {
  seed(); hook = (m, p) => m === 'GET' && p.startsWith('data') ? res(500, {}) : null;
  await store.initStore(conn('r2'));
  assert.equal(store.isLoaded(), false);
  assert.throws(() => store.setSettings({ voucherGroup: true }));
  assert.throws(() => store.putTx({ d: '2026-12-02', a: 1, c: 'c1', t: 'o' }));
  hook = null; await store.pull(); await store.flush();
  assert.equal(store.isLoaded(), true);
  const s = remote('data/meta.json').settings; // the shared settings are untouched
  assert.deepEqual([s.company, s.accounts.length, !!s.drive], ['ACME', 1, true]);
  store.setSettings({ voucherGroup: true }); await store.flush(); // and saving works once the data is in
  assert.equal(remote('data/meta.json').settings.company, 'ACME');
  assert.equal(remote('data/meta.json').settings.voucherGroup, true);
});

test('a slip picture refused with 409 (another device saving at the same moment) is sent again, not dropped', async () => {
  seed(); hook = null; await store.initStore(conn('r3'));
  let hit = 0; hook = (m, p) => m === 'PUT' && p.startsWith('slips/') && !hit++ ? res(409, {}) : null;
  const p = await store.addSlipBlob('s1', new Blob([new Uint8Array(10)]), '2026-12');
  store.putTx({ d: '2026-12-03', a: 10, c: 'c1', t: 'o', s: [{ id: 's1', p, amt: 10 }] });
  await store.flush();
  for (let i = 0; i < 50 && store.sync.up; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(hit, 2); // one refusal, then the resend
  assert.ok(files.has('slips/2026-12/s1.jpg'));
  assert.equal(store.sync.up, 0);
});

test('a picture that is already in the repo (422) is not sent twice and does not block the queue', async () => {
  seed(); hook = null; await store.initStore(conn('r4')); put('slips/2026-12/s2.jpg', 'x');
  await store.addSlipBlob('s2', new Blob([new Uint8Array(10)]), '2026-12'); store.putTx({ d: '2026-12-03', a: 10, c: 'c1', t: 'o' });
  await store.flush(); for (let i = 0; i < 30 && store.sync.up; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(store.sync.up, 0);
});

test('user list: unreachable is told apart from "not set up yet"', async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new TypeError('offline'); }; assert.equal((await loadAuth()).failed, true);
    globalThis.fetch = async () => res(503, {}); assert.equal((await loadAuth()).failed, true);
    globalThis.fetch = async () => res(404, {}); assert.equal((await loadAuth()).failed, undefined);
    globalThis.fetch = async () => res(200, { users: [{ u: 'a' }] }); const c = await loadAuth(); assert.equal(c.failed, undefined); assert.equal(c.users.length, 1);
  } finally { globalThis.fetch = real; }
});
