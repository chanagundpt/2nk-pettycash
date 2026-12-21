// Category picker: every <select class="catsel"> opens this pop-up (a search box and a scrolling list) instead of the
// browser's own long drop-down. The <select> stays in the page and keeps its value, so the code that reads it or
// listens for "change" works as before; the select itself ignores the pointer (CSS) and this module opens the pop-up.
import { view } from './store.js?v=1221c';
import { esc } from './util.js?v=1221c';

const norm = s => String(s || '').toLowerCase().normalize('NFC').replace(/\s+/g, '');
let open = null;

function choose(sel, v) {
  if (sel.value !== v) { sel.value = v; sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); }
  close(); sel.focus({ preventScroll: true });
}
function close() { if (!open) return; const o = open; open = null; o.el.remove(); document.removeEventListener('keydown', o.key, true); }

export function openPicker(sel) {
  if (sel.disabled || open) return;
  const { catById } = view();
  const items = [...sel.options].filter(o => o.value || !/^เลือก/.test(o.text)).map(o => {
    const c = catById.get(o.value); return { v: o.value, t: o.text, g: c?.group || '', k: norm(o.text + ' ' + (c?.group || '') + ' ' + (c?.kw || []).join(' ')) };
  });
  const gi = new Map(); items.forEach(x => { if (!gi.has(x.g)) gi.set(x.g, gi.size); }); // one heading per group, in the order groups first appear
  items.sort((a, b) => (a.v ? 1 : 0) - (b.v ? 1 : 0) || gi.get(a.g) - gi.get(b.g));
  const title = (sel.closest('label')?.firstChild?.textContent || '').trim() || 'เลือกหมวด';
  const el = document.createElement('div'); el.className = 'ov pick-ov';
  el.innerHTML = `<div class="modal pick" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="pick-h"><b>${esc(title)}</b><button class="btn sm ghost" data-pk="x" aria-label="ปิด">ปิด</button></div>
    <input class="field pick-q" type="search" placeholder="พิมพ์ค้นหาหมวด…" autocomplete="off" enterkeyhint="done">
    <div class="pick-l" role="listbox"><i class="pick-hl" aria-hidden="true"></i><div class="pick-rows"></div></div></div>`;
  document.body.appendChild(el);
  const q = el.querySelector('.pick-q'), list = el.querySelector('.pick-l'), rows = el.querySelector('.pick-rows'), hl = el.querySelector('.pick-hl');
  let shown = [], act = -1;
  const place = (anim = true) => {
    const r = rows.querySelector(`[data-i="${act}"]`); if (!r) { hl.style.opacity = '0'; return; }
    if (!anim) hl.style.transition = 'none';
    hl.style.opacity = '1'; hl.style.height = r.offsetHeight + 'px'; hl.style.transform = `translateY(${r.offsetTop}px)`;
    if (!anim) { void hl.offsetWidth; hl.style.transition = ''; }
  };
  const setAct = (i, scroll, anim = true) => {
    act = Math.max(-1, Math.min(shown.length - 1, i)); rows.querySelectorAll('.pick-o').forEach(b => b.classList.toggle('on', +b.dataset.i === act)); place(anim);
    const r = rows.querySelector(`[data-i="${act}"]`); if (r && scroll) r.scrollIntoView({ block: 'nearest' });
  };
  const draw = () => {
    const k = norm(q.value); shown = items.filter(x => !k || x.k.includes(k));
    let g = null, html = '';
    shown.forEach((x, i) => {
      if (!k && x.g && x.g !== g) html += `<div class="pick-g">${esc(g = x.g)}</div>`;
      html += `<button type="button" class="pick-o${x.v === sel.value ? ' sel' : ''}" role="option" aria-selected="${x.v === sel.value}" data-i="${i}">${esc(x.t)}${x.v === sel.value ? '<span class="pick-ck" aria-hidden="true">✓</span>' : ''}</button>`;
    });
    rows.innerHTML = html || '<div class="pick-none">ไม่พบหมวดที่ตรงกับคำค้น</div>';
    const cur = shown.findIndex(x => x.v === sel.value); setAct(k ? 0 : cur, true, false);
  };
  const key = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); sel.focus({ preventScroll: true }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAct(act + (e.key === 'ArrowDown' ? 1 : -1), true); }
    else if (e.key === 'Enter' && e.target === q) { e.preventDefault(); if (shown[act]) choose(sel, shown[act].v); }
  };
  document.addEventListener('keydown', key, true);
  open = { el, key };
  q.addEventListener('input', draw);
  el.addEventListener('click', e => {
    const o = e.target.closest('.pick-o'); if (o) return choose(sel, shown[+o.dataset.i].v);
    if (e.target === el || e.target.closest('[data-pk=x]')) { close(); sel.focus({ preventScroll: true }); }
  });
  rows.addEventListener('pointermove', e => { const o = e.target.closest('.pick-o'); if (o && e.pointerType === 'mouse' && +o.dataset.i !== act) setAct(+o.dataset.i, false); });
  draw();
  if (matchMedia('(pointer:fine)').matches) q.focus({ preventScroll: true }); // on a phone the keyboard would hide the list
}

// The select ignores the pointer, so a click lands on whatever is under it: find the category select at that point.
document.addEventListener('click', e => {
  if (open || e.button) return;
  for (const s of document.querySelectorAll('select.catsel')) {
    const r = s.getBoundingClientRect();
    if (r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { e.preventDefault(); e.stopPropagation(); openPicker(s); return; }
  }
}, true);
document.addEventListener('keydown', e => {
  const s = e.target; if (open || !s.matches?.('select.catsel')) return;
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); openPicker(s); }
});
