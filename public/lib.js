/* Pembantu umum: DOM, API, dialog, validasi, format. */

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') el[k] = true;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  if (value !== undefined) el.value = value;
  return el;
}

const ICONS = {
  pos: 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6',
  meja: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  dapur: 'M4 11h16v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z M8 7c0-2 2-2 2-4 M14 7c0-2 2-2 2-4',
  laporan: 'M5 20V10 M12 20V4 M19 20v-7',
  kelola: 'M4 7h10 M18 7h2 M4 17h2 M10 17h10 M14 4v6 M6 14v6',
};
export function icon(name, size = 24) {
  const span = document.createElement('span');
  span.className = 'nav__icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name] || ''}"/></svg>`;
  return span;
}

const rupiahFmt = new Intl.NumberFormat('id-ID');
export const rupiah = (n) => `Rp ${rupiahFmt.format(Math.round(Number(n) || 0))}`;
export const pad2 = (n) => String(n).padStart(2, '0');
export const timeHM = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
export const dateTimeLabel = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${timeHM(ms)}`;
};
export const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`; };

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    const e = new Error('Tidak bisa terhubung ke server. Periksa Wi-Fi atau kabel jaringan, lalu coba lagi.');
    e.network = true;
    throw e;
  }
  let data = null;
  try { data = await res.json(); } catch { /* bukan JSON */ }
  if (!res.ok) {
    const e = new Error(data?.error || `Permintaan gagal (${res.status}).`);
    e.status = res.status;
    e.data = data;
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new CustomEvent('auth:expired'));
    throw e;
  }
  return data;
}

let announceTimer;
export function announce(msg) {
  const el = document.getElementById('aria-announcer');
  if (!el) return;
  clearTimeout(announceTimer);
  el.textContent = '';
  announceTimer = setTimeout(() => { el.textContent = msg; }, 60);
}

export function toast(msg, type = 'ok') {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: `toast${type === 'error' ? ' toast--error' : ''}`, role: 'status' }, msg);
  document.body.append(t);
  announce(msg);
  setTimeout(() => t.remove(), type === 'error' ? 6000 : 3500);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;inset-block-start:0;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/* ---------- Dialog ---------- */
export function initDialogs() {
  for (const dlg of document.querySelectorAll('dialog')) {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      dlg.addEventListener('click', (event) => {
        if (event.target !== dlg) return;
        const r = dlg.getBoundingClientRect();
        const inside = r.top <= event.clientY && event.clientY <= r.top + r.height && r.left <= event.clientX && event.clientX <= r.left + r.width;
        if (!inside) dlg.close();
      });
    }
    dlg.addEventListener('close', () => {
      const back = dlg._returnFocus;
      dlg.replaceChildren();
      if (typeof dlg._onClose === 'function') dlg._onClose();
      dlg._onClose = null;
      if (back && document.contains(back)) back.focus();
    });
  }
}

export function openDialog(dlg, children, { wide = false, onClose = null } = {}) {
  dlg.replaceChildren(...children);
  dlg.classList.toggle('dialog--wide', wide);
  dlg._onClose = onClose;
  if (!dlg.open) {
    dlg._returnFocus = document.activeElement;
    dlg.showModal();
  }
}

export function dialogHead(dlg, id, title) {
  return h('div', { class: 'dialog__head' },
    h('h2', { id }, title),
    h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => dlg.close() }, 'Tutup'));
}

/* Mengembalikan fokus ke elemen bertanda data-fk setelah render ulang. */
export function withFocus(fn) {
  const a = document.activeElement;
  const key = a?.dataset?.fk;
  const caret = a && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  fn();
  if (!key) return;
  const next = document.querySelector(`[data-fk="${CSS.escape(key)}"]`);
  if (next) {
    next.focus({ preventScroll: true });
    if (caret && 'setSelectionRange' in next) { try { next.setSelectionRange(caret[0], caret[1]); } catch { /* tipe tidak mendukung */ } }
  }
}

/* ---------- Formulir ---------- */
export function field({ id, label, type = 'text', value = '', required, min, max, step, pattern, maxlength, hint, error, inputmode, autocomplete, rows, options, name, autofocus }) {
  const hintId = hint ? `${id}-hint` : null;
  const errId = `${id}-error`;
  const common = { id, name: name || id, required, 'aria-describedby': hintId, 'data-error': errId, 'aria-invalid': 'false' };
  let control;
  if (options) {
    control = h('select', { class: 'select', ...common }, options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label)));
  } else if (rows) {
    control = h('textarea', { class: 'textarea', rows, maxlength, ...common });
    control.value = value;
  } else {
    control = h('input', { class: 'input', type, inputmode, autocomplete, min, max, step, pattern, maxlength, autofocus, ...common });
    control.value = value;
  }
  return h('div', { class: 'field' },
    h('label', { for: id }, label),
    hint && h('span', { id: hintId, class: 'hint' }, hint),
    control,
    h('div', { id: errId, class: 'error-msg' }, error || 'Isian ini belum benar.'));
}

export function checkboxField({ id, label, checked }) {
  return h('label', { class: 'choice', for: id }, h('input', { type: 'checkbox', id, name: id, checked }), label);
}

/* Sinkronkan aria-invalid dengan :user-invalid, dan hubungkan pesan galat hanya saat tampil. */
export function initValidation() {
  const linkError = (el, shown) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter((i) => i && i !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const dirty = new WeakMap();
  const state = (el) => {
    const invalid = supportsUserInvalid ? el.matches(':user-invalid') : (dirty.get(el)?.touched && !el.validity.valid);
    if (!supportsUserInvalid) {
      el.classList.toggle('user-invalid-fallback', !!invalid);
      el.classList.toggle('user-valid-fallback', !invalid && !!dirty.get(el)?.touched);
    }
    el.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    linkError(el, !!invalid);
    return !!invalid;
  };
  const isField = (el) => el.matches?.('input, select, textarea') && el.dataset.error;
  let announceTimer;
  const announceError = (el) => {
    const err = document.getElementById(el.dataset.error);
    const label = el.labels?.[0]?.textContent || '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => announce(`${label}: ${err?.textContent || ''}`), 500);
  };
  document.addEventListener('blur', (e) => {
    if (!isField(e.target)) return;
    if (!supportsUserInvalid) dirty.set(e.target, { touched: true });
    if (state(e.target)) announceError(e.target);
  }, true);
  document.addEventListener('input', (e) => { if (isField(e.target)) { if (!supportsUserInvalid) dirty.set(e.target, { touched: true }); state(e.target); } });
  document.addEventListener('change', (e) => { if (isField(e.target)) state(e.target); }, true);
  document.addEventListener('invalid', (e) => {
    if (!isField(e.target)) return;
    if (!supportsUserInvalid) dirty.set(e.target, { touched: true });
    state(e.target);
  }, true);
}
