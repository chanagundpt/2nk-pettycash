// Motion layer. It never changes what is shown, only how it arrives.
// Rules it follows:
//  - plays on the first data load and when the user changes page / month / period / filter (requestAnim()),
//    never on saves, background sync or routine redraws
//  - is skipped entirely when the user asked for reduced motion
//  - removes its classes about 3.2 s later so everything rests in its normal state
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
export const motionOff = () => !mq || mq.matches;

const HOLD = 15000, LIFE = 2400, MAX = 30, STEP_CAP = 10; // fewer, quicker steps: the page settles sooner and stays smooth
let want = 0, until = 0, cleanT = 0, lastBadge = null;

export const requestAnim = () => { want = Date.now(); };          // the user just asked for a different view
export const animating = () => Date.now() < until;                // redraws that are not user actions wait for this
export const animEndsIn = () => Math.max(0, until - Date.now());

// Call after every redraw. `loading` = the view is still a placeholder; the request is kept (up to 15 s) for the real one.
export function afterRender(root, loading) {
  bumpBadge(root); glide(root);
  if (motionOff()) { want = 0; return; }
  if (!want || loading) return;
  if (Date.now() - want > HOLD) { want = 0; return; }
  want = 0; play(root);
}

const shown = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

function play(root) {
  const page = root.querySelector('.page'); if (!page) return;
  // 1. reveal — whole blocks first, then rows, 48 at most, in reading order
  const blocks = [...page.querySelectorAll('.alert,.card')].filter(shown);
  const rows = [...page.querySelectorAll('.step,.hb > div,.tbl tbody tr,.li,.sr,.dropgrid figure')].filter(shown);
  const pick = new Set(blocks.slice(0, MAX)); for (const r of rows) { if (pick.size >= MAX) break; pick.add(r); }
  [...page.querySelectorAll('.alert,.card,.step,.hb > div,.tbl tbody tr,.li,.sr,.dropgrid figure')].filter(el => pick.has(el))
    .forEach((el, i) => { el.style.setProperty('--mo-i', Math.min(i, STEP_CAP)); el.classList.add('mo-rv'); });
  // 3. bars
  page.querySelectorAll('.hb .b i,.meter i').forEach((el, i) => { el.style.setProperty('--mo-i', Math.min(i, 16)); el.classList.add('mo-gx'); });
  page.querySelectorAll('.bars .col i').forEach((el, i) => { el.style.setProperty('--mo-i', Math.min(i, 24)); el.classList.add('mo-gy'); });
  // 2. numbers in the summary boxes
  page.querySelectorAll('.kpi .v,.hero .big').forEach(el => countUp(el)); // not forEach(countUp): that would pass the index as the delay
  until = Date.now() + LIFE; clearTimeout(cleanT); cleanT = setTimeout(() => settle(root), LIFE);
}
function settle(root) {
  until = 0;
  root.querySelectorAll('.mo-rv,.mo-gx,.mo-gy').forEach(el => { el.classList.remove('mo-rv', 'mo-gx', 'mo-gy'); el.style.removeProperty('--mo-i'); });
}

// ---- 2. count-up ----
// Works on the text as written: every number in it runs from 0 to its value, everything else (currency sign,
// units, "/", "%", trailing words) is left exactly where it is. The last frame is always the original text.
const NUM = /\d[\d,]*(?:\.\d+)?/g;
const easeOutQuart = p => 1 - Math.pow(1 - p, 4);
export function frameText(final, p) {
  return final.replace(NUM, tok => {
    const v = parseFloat(tok.replace(/,/g, '')); if (!(v > 0)) return tok;                    // zeros do not run
    const dec = (tok.split('.')[1] || '').length;
    return (v * p).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: tok.includes(',') });
  });
}
export function countUp(el, delay = 150, dur = 1100) {
  if (el.children.length) return;                                                             // plain text only
  const final = el.textContent; const nums = final.match(NUM);
  if (!nums || !nums.some(t => parseFloat(t.replace(/,/g, '')) > 0)) return;
  let done = false; const finish = () => { if (done) return; done = true; if (el.isConnected) { el.textContent = final; el.removeAttribute('aria-label'); } };
  el.setAttribute('aria-label', final);                                                       // assistive tech hears the real value, not the run
  el.textContent = frameText(final, 0);
  const t0 = performance.now() + delay;
  const tick = now => {
    if (done) return; if (!el.isConnected) { done = true; return; }                           // the view was redrawn: nothing left to animate
    const p = (now - t0) / dur;
    if (p >= 1) return finish();
    if (p > 0) el.textContent = frameText(final, easeOutQuart(p));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  setTimeout(finish, delay + dur + 120);                                                      // the browser may pause frames in the background; the value still lands
}

// ---- 7. badge ----
// Only when the count changed because of something the user just did, never from background saving or syncing
// (slips pulled from Google Drive, another device's changes).
let touchedAt = 0;
for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { touchedAt = Date.now(); }, true);
function bumpBadge(root) {
  const now = {}; for (const el of root.querySelectorAll('.nav .badge')) now[el.parentNode.dataset.go] = el;
  const cur = Object.fromEntries(Object.entries(now).map(([k, el]) => [k, el.textContent.trim()]));
  if (lastBadge !== null && Date.now() - touchedAt < 3000 && !motionOff())
    for (const k in now) if (cur[k] !== lastBadge[k]) now[k].classList.add('mo-bump');
  lastBadge = cur;
}

// ---- 8. light / dark ----
let themeT = 0;
export function easeTheme() {
  if (motionOff()) return; const h = document.documentElement;
  h.classList.add('mo-theming'); clearTimeout(themeT); themeT = setTimeout(() => h.classList.remove('mo-theming'), 480);
}
if (typeof matchMedia === 'function') { try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', easeTheme); } catch { } }

// ---------- menu highlight that slides to the chosen page (side menu on PC, bottom bar on phones) ----------
// The whole screen is redrawn on every change, so the pill is re-created each time: it starts where the
// last one was and slides to the new item. It only moves when the chosen page changed.
const glidePos = {};
function glide(root) {
  for (const [key, sel] of [['nav', '.nav'], ['tabs', '.tabs']]) {
    const box = root.querySelector(sel); if (!box) continue;
    const on = box.querySelector('a[aria-current="page"]');
    const pill = document.createElement('span'); pill.className = 'navpill'; pill.setAttribute('aria-hidden', 'true');
    box.prepend(pill); box.classList.add('glide');
    if (!on || on.classList.contains('fab') || !shown(on)) { pill.style.opacity = '0'; glidePos[key] = null; continue; }
    const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight, id: on.dataset.go };
    const set = r => { pill.style.width = r.w + 'px'; pill.style.height = r.h + 'px'; pill.style.transform = `translate3d(${r.x}px,${r.y}px,0)`; };
    const from = glidePos[key];
    if (from && from.id !== to.id && !motionOff()) {
      set(from); void pill.offsetWidth;                          // start at the old item…
      pill.classList.add('go'); requestAnimationFrame(() => set(to)); // …and slide to the new one
    } else set(to);
    glidePos[key] = to;
  }
  // pill switches (month / year / range, filters, tabs): same slide inside each group
  const page = root.querySelector('.page')?.dataset.page || '';
  // the period bar sits at the right edge: the date boxes are wider than the month stepper, so the switch
  // moves left when "range" is chosen. Slide it there from where it was instead of letting it jump.
  const pb = root.querySelector('.pbar'), sw = pb?.querySelector('.pills');
  if (sw) {
    const x = sw.getBoundingClientRect().left, prev = glidePos['pbar:' + page], kind = pb.querySelector('.range') ? 'range' : 'step';
    if (prev && prev.kind !== kind && Math.abs(prev.x - x) > 1 && !motionOff()) {
      sw.style.transform = `translate3d(${prev.x - x}px,0,0)`; void sw.offsetWidth;
      sw.classList.add('mo-slide'); requestAnimationFrame(() => { sw.style.transform = ''; });
      const other = pb.querySelector('.range,.stepper'); if (other) other.classList.add('mo-swap');
    }
    glidePos['pbar:' + page] = { x, kind };
  }
  root.querySelectorAll('.pills').forEach((box, i) => {
    const btns = [...box.querySelectorAll(':scope > button')], on = btns.find(b => b.getAttribute('aria-pressed') === 'true');
    const key = 'p:' + page + ':' + i + ':' + btns.length;
    const pill = document.createElement('span'); pill.className = 'navpill'; pill.setAttribute('aria-hidden', 'true');
    box.prepend(pill); box.classList.add('glide');
    if (!on || !shown(on)) { pill.style.opacity = '0'; glidePos[key] = null; return; }
    const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight, id: btns.indexOf(on) };
    const set = r => { pill.style.width = r.w + 'px'; pill.style.height = r.h + 'px'; pill.style.transform = `translate3d(${r.x}px,${r.y}px,0)`; };
    const from = glidePos[key];
    if (from && from.id !== to.id && !motionOff()) { set(from); void pill.offsetWidth; pill.classList.add('go'); requestAnimationFrame(() => set(to)); }
    else set(to);
    glidePos[key] = to;
  });
}
if (typeof window !== 'undefined') window.addEventListener('resize', () => {
  for (const [key, sel] of [['nav', '.nav'], ['tabs', '.tabs']]) {
    const box = document.querySelector(sel), pill = box?.querySelector('.navpill'), on = box?.querySelector('a[aria-current="page"]');
    if (!pill || !on || on.classList.contains('fab')) continue;
    pill.classList.remove('go'); pill.style.width = on.offsetWidth + 'px'; pill.style.height = on.offsetHeight + 'px';
    pill.style.transform = `translate3d(${on.offsetLeft}px,${on.offsetTop}px,0)`;
    glidePos[key] = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight, id: on.dataset.go };
  }
});

// ---------- pill switches inside pop-ups ----------
// Pop-ups flip aria-pressed in place instead of redrawing, so watch for that and slide the pill.
function pillTo(box, animate) {
  let pill = box.querySelector(':scope > .navpill');
  const on = [...box.querySelectorAll(':scope > button')].find(b => b.getAttribute('aria-pressed') === 'true');
  if (!pill) { pill = document.createElement('span'); pill.className = 'navpill'; pill.setAttribute('aria-hidden', 'true'); box.prepend(pill); box.classList.add('glide'); animate = false; }
  if (!on || !shown(on)) { pill.style.opacity = '0'; return; }
  pill.style.opacity = '';
  if (animate && !motionOff()) pill.classList.add('go'); else pill.classList.remove('go');
  pill.style.width = on.offsetWidth + 'px'; pill.style.height = on.offsetHeight + 'px';
  pill.style.transform = `translate3d(${on.offsetLeft}px,${on.offsetTop}px,0)`;
}
export function watchPills(host) {
  new MutationObserver(list => {
    const fresh = new Set(), moved = new Set();
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(n => n.querySelectorAll && n.querySelectorAll('.pills').forEach(b => fresh.add(b)));
      else if (m.attributeName === 'aria-pressed') { const b = m.target.parentElement; if (b?.classList.contains('pills')) moved.add(b); }
    }
    fresh.forEach(b => pillTo(b, false));
    moved.forEach(b => { if (!fresh.has(b)) pillTo(b, true); });
  }).observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed'] });
}
