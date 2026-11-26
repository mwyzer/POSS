import { h, api, icon, rupiah, timeHM, mmss, toast, announce, initDialogs, initValidation, openDialog, dialogHead, field, checkboxField, withFocus } from './lib.js';
import { S, ROLE_LABEL, STATUS_LABEL, STATUS_BADGE, METHOD_LABEL, nowMs, loadBoot, loadOrders, rates, tableById, orderForTable, activeItems, isCashier } from './state.js';
import { confirmDialog, formDialog, openReceipt, openPayment, openLan } from './dialogs.js';

const $ = (id) => document.getElementById(id);
const main = () => $('main-content');

const VIEWS = {
  pos: { label: 'Kasir', icon: 'pos', roles: ['admin', 'cashier', 'waiter'] },
  meja: { label: 'Meja & Pesanan', icon: 'meja', roles: ['admin', 'cashier', 'waiter'] },
  dapur: { label: 'Dapur', icon: 'dapur', roles: ['admin', 'kitchen'] },
  laporan: { label: 'Laporan', icon: 'laporan', roles: ['admin'] },
  kelola: { label: 'Kelola', icon: 'kelola', roles: ['admin'] },
};
const allowed = () => Object.keys(VIEWS).filter((k) => VIEWS[k].roles.includes(S.user.role));

/* ================= Login ================= */
async function showLogin() {
  S.user = null;
  closeEvents();
  $('app').hidden = true;
  $('login').hidden = false;
  const body = $('login-body');
  body.replaceChildren(h('div', { class: 'state' }, h('div', { class: 'spinner' }), h('p', { class: 'state__text' }, 'Memuat daftar staf...')));
  try {
    const { users } = await api('GET', '/api/auth/roles');
    body.replaceChildren(h('div', { class: 'user-grid' }, users.map((u) =>
      h('button', { type: 'button', class: 'user-card', onclick: () => pinPad(u) },
        h('span', { class: 'user-card__name' }, u.name),
        h('span', { class: 'user-card__role' }, ROLE_LABEL[u.role]),
        u.pin_hint && h('span', { class: 'user-card__hint' }, `PIN awal: ${u.pin_hint}`)))));
  } catch (err) {
    body.replaceChildren(h('div', { class: 'state state--error' }, h('p', { class: 'state__title' }, 'Server tidak terjangkau'), h('p', { class: 'state__text' }, err.message),
      h('button', { type: 'button', class: 'btn', onclick: showLogin }, 'Coba lagi')));
  }
}

function pinPad(u) {
  let pin = '';
  const body = $('login-body');
  const dots = h('div', { class: 'pin-dots', 'aria-hidden': 'true' });
  const err = h('div', { class: 'login-error', role: 'alert', hidden: true });
  const draw = () => dots.replaceChildren(...Array.from({ length: Math.max(4, pin.length) }, (_, i) => h('span', { class: 'pin-dot', 'data-filled': String(i < pin.length) })));
  const submit = async () => {
    if (pin.length < 4) { err.textContent = 'PIN minimal 4 angka.'; err.hidden = false; return; }
    try {
      const { user } = await api('POST', '/api/auth/login', { user_id: u.id, pin });
      S.user = user;
      document.removeEventListener('keydown', onKey);
      await startApp();
    } catch (e) { pin = ''; draw(); err.textContent = e.message; err.hidden = false; }
  };
  const press = (k) => {
    err.hidden = true;
    if (k === 'del') pin = pin.slice(0, -1);
    else if (k === 'ok') return submit();
    else if (pin.length < 8) pin += k;
    draw();
    announce(`${pin.length} angka`);
  };
  const onKey = (e) => {
    if ($('login').hidden) { document.removeEventListener('keydown', onKey); return; }
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
    else if (e.key === 'Enter') { e.preventDefault(); press('ok'); }
  };
  document.addEventListener('keydown', onKey);
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'];
  body.replaceChildren(h('div', { class: 'stack' },
    h('p', {}, h('strong', {}, u.name), ` · ${ROLE_LABEL[u.role]}`),
    dots, err,
    h('div', { class: 'keypad' }, keys.map((k) => h('button', { type: 'button', class: `key${k.length > 1 ? ' key--text' : ''}`, onclick: () => press(k) }, k === 'del' ? 'Hapus' : k === 'ok' ? 'Masuk' : k))),
    h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { document.removeEventListener('keydown', onKey); showLogin(); } }, 'Ganti staf')));
  draw();
}

/* ================= App shell ================= */
async function startApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  $('user-badge').textContent = `${S.user.name} (${ROLE_LABEL[S.user.role]})`;
  try { await Promise.all([loadBoot(), loadOrders()]); S.loaded = true; S.loadError = null; }
  catch (e) { S.loadError = e.message; }
  openEvents();
  go(location.hash.slice(1));
}

function go(view) {
  const list = allowed();
  if (!list.includes(view)) view = list[0];
  S.view = view;
  if (location.hash.slice(1) !== view) history.replaceState(null, '', `#${view}`);
  $('nav').replaceChildren(...list.map((k) => h('a', { href: `#${k}`, class: 'nav__link', 'aria-current': k === view ? 'page' : null }, icon(VIEWS[k].icon), h('span', { class: 'nav__label' }, VIEWS[k].label))));
  $('screen-title').textContent = VIEWS[view].label;
  render();
  if (view === 'laporan') loadReport();
  if (view === 'kelola' && S.adminTab === 'staf') loadUsers();
}
window.addEventListener('hashchange', () => { if (S.user) go(location.hash.slice(1)); });

function render() {
  if (!S.user) return;
  const m = main();
  m.classList.remove('has-cartbar');
  if (S.loadError) {
    m.replaceChildren(h('div', { class: 'state state--error' }, h('p', { class: 'state__title' }, 'Data gagal dimuat'), h('p', { class: 'state__text' }, S.loadError),
      h('button', { type: 'button', class: 'btn', onclick: () => refresh(true) }, 'Coba lagi')));
    return;
  }
  withFocus(() => m.replaceChildren(...[].concat(({ pos: viewPos, meja: viewMeja, dapur: viewDapur, laporan: viewLaporan, kelola: viewKelola })[S.view]())));
}

async function refresh(full = true) {
  try {
    await Promise.all([full ? loadBoot() : null, loadOrders()]);
    S.loadError = null;
  } catch (e) { if (!S.loaded) S.loadError = e.message; throw e; }
  S.loaded = true;
  render();
}
S.hooks.render = render;
S.hooks.refresh = refresh;
S.hooks.afterPaid = async () => { await refresh(true).catch(() => {}); };

/* ---------- Realtime (SSE) ---------- */
let es = null, refreshTimer = null;
function setConn(state, text) { $('conn-status').dataset.state = state; $('conn-text').textContent = text; }
function openEvents() {
  closeEvents();
  setConn('connecting', 'Menyambung');
  es = new EventSource('/api/events');
  const schedule = (full) => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refresh(full).catch(() => {}), 150);
  };
  es.addEventListener('hello', () => { setConn('online', 'Terhubung'); schedule(true); });
  es.addEventListener('order:changed', () => { schedule(true); if (S.view === 'laporan') loadReport(); });
  es.addEventListener('catalog:changed', () => schedule(true));
  es.addEventListener('announce', (e) => {
    let a; try { a = JSON.parse(e.data); } catch { return; }
    onAnnounce(a);
    if (S.view === 'kelola' && S.adminTab === 'suara') loadAnnouncements();
  });
  es.onerror = () => {
    setConn('offline', 'Terputus');
    api('GET', '/api/auth/me').catch(() => {});
  };
}
function closeEvents() { if (es) { es.close(); es = null; } }

/* ---------- Suara (TTS) untuk pesanan baru di Dapur ---------- */
const ttsOk = 'speechSynthesis' in window;
const TTS_TEXT = {
  id: { tag: 'id-ID', newOrder: 'Pesanan baru', addedOrder: 'Tambahan pesanan', ready: 'Pesanan siap diantar', table: 'Meja', takeaway: 'Bawa pulang, nomor', note: 'catatan', on: 'Suara pesanan aktif.', test: 'Tes suara. Pesanan baru. Meja M1. 2 Nasi Goreng Spesial.' },
  en: { tag: 'en-US', newOrder: 'New order', addedOrder: 'Additional order', ready: 'Order ready to serve', table: 'Table', takeaway: 'Takeaway, number', note: 'note', on: 'Order voice is on.', test: 'Sound test. New order. Table M1. 2 Nasi Goreng Spesial.' },
};
const ttsT = () => TTS_TEXT[S.ttsLang] || TTS_TEXT.id;
function pickVoice(lang) {
  const voices = speechSynthesis.getVoices();
  if (lang === 'en') return voices.find((v) => /^en/i.test(v.lang)) || null;
  return voices.find((v) => /^id/i.test(v.lang)) || voices.find((v) => /indonesia/i.test(v.name)) || null;
}
let eleven = null; // null = belum dicek
const ttsQueue = [];
let ttsBusy = false;
async function checkEleven() {
  try { eleven = (await api('GET', '/api/tts/status')).cloud; } catch { eleven = false; }
}
function speak(text) {
  ttsQueue.push({ text, lang: S.ttsLang });
  if (!ttsBusy) drainTts();
}
async function drainTts() {
  ttsBusy = true;
  while (ttsQueue.length) {
    const { text, lang } = ttsQueue.shift();
    if (eleven === null) await checkEleven();
    let done = false;
    if (eleven) {
      try {
        const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang }), credentials: 'same-origin' });
        if (!r.ok) throw new Error(String(r.status));
        const url = URL.createObjectURL(await r.blob());
        const audio = new Audio(url);
        await new Promise((res, rej) => { audio.onended = res; audio.onerror = rej; audio.play().catch(rej); });
        URL.revokeObjectURL(url);
        done = true;
      } catch { /* jatuh ke suara browser */ }
    }
    if (!done) await new Promise((res) => browserSpeak(text, lang, res));
  }
  ttsBusy = false;
}
function browserSpeak(text, lang, onEnd) {
  if (!ttsOk) { onEnd(); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = (TTS_TEXT[lang] || TTS_TEXT.id).tag;
  const v = pickVoice(lang);
  if (v) u.voice = v;
  u.rate = 0.95;
  u.onend = onEnd;
  u.onerror = onEnd;
  speechSynthesis.speak(u);
}
// Kalimat pengumuman dibuat dari data terstruktur, jadi bisa dibacakan ulang dalam bahasa apa pun.
function announcementText(a, lang = S.ttsLang, items = a.items) {
  const t = TTS_TEXT[lang] || TTS_TEXT.id;
  const head = { new: t.newOrder, added: t.addedOrder, ready: t.ready }[a.kind];
  const where = a.type === 'dine_in' ? `${t.table} ${a.table_name}` : `${t.takeaway} ${Number(a.code)}`;
  const list = items.map((i) => `${i.qty} ${i.name}${i.modifiers_text ? `, ${i.modifiers_text.replace(/:/g, '')}` : ''}${i.note ? `, ${t.note} ${i.note}` : ''}`).join('. ');
  return `${head}. ${where}. ${list}.`;
}
// Ke dapur (new/added) diputar di layar Dapur; dari dapur (ready) diputar di perangkat kasir/waiter.
function onAnnounce(a) {
  if (!S.sound || !S.user) return;
  if (a.kind === 'ready') {
    if (S.view === 'dapur' || !['admin', 'cashier', 'waiter'].includes(S.user.role)) return;
    speak(announcementText(a));
  } else {
    if (S.view !== 'dapur') return;
    const st = S.filters.station;
    const items = a.items.filter((i) => st === 'all' || i.station === st);
    if (items.length) speak(announcementText(a, S.ttsLang, items));
  }
}
function soundControls() {
  return [
    h('button', { type: 'button', class: 'btn', 'aria-pressed': String(S.sound), onclick: () => {
      S.sound = !S.sound;
      try { localStorage.setItem('pos-tts', S.sound ? '1' : '0'); } catch { /* abaikan */ }
      if (S.sound) speak(ttsT().on); else { ttsQueue.length = 0; if (ttsOk) speechSynthesis.cancel(); }
      render();
    } }, S.sound ? 'Suara: aktif' : 'Suara: mati'),
    S.sound && h('div', { class: 'seg', role: 'group', 'aria-label': 'Bahasa suara' }, [['id', 'Indonesia'], ['en', 'English']].map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(S.ttsLang === k), onclick: () => {
      S.ttsLang = k;
      try { localStorage.setItem('pos-tts-lang', k); } catch { /* abaikan */ }
      render();
    } }, l))),
    S.sound && h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => speak(ttsT().test) }, 'Tes suara'),
  ];
}

/* ================= POS / Kasir ================= */
const cartQty = (menuId) => S.cart.lines.filter((l) => l.menu_item_id === menuId).reduce((a, l) => a + l.qty, 0);
function cartTotals() {
  const sub = S.cart.lines.reduce((a, l) => a + l.price * l.qty, 0);
  const r = rates();
  const service = Math.round((sub * r.service) / 100);
  const tax = Math.round(((sub + service) * r.tax) / 100);
  return { sub, service, tax, total: sub + service + tax };
}
function addToCart(m, modifiers_text = '', note = '') {
  const same = S.cart.lines.find((l) => l.menu_item_id === m.id && l.modifiers_text === modifiers_text && l.note === note);
  if (same) same.qty = Math.min(99, same.qty + 1);
  else S.cart.lines.push({ key: crypto.randomUUID?.() || String(Math.random()), menu_item_id: m.id, name: m.name, price: m.price, qty: 1, modifiers_text, note });
  announce(`${m.name} ditambahkan. ${cartQty(m.id)} di keranjang.`);
  render();
  if ($('modal-cart').open) openCart();
}
function resetCart() { S.cart = { type: 'dine_in', tableId: null, appendId: null, lines: [], note: '' }; }

function pickMenu(m) {
  if (!m.modifiers?.length) { addToCart(m); return; }
  const dlg = $('modal-modifier');
  const groups = m.modifiers.map((g, gi) => h('fieldset', { class: 'field' },
    h('legend', { class: 'label' }, g.name),
    h('div', { class: 'choice-group' }, g.options.map((o, oi) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: `mod-${gi}`, value: o, checked: oi === 0 }), o)))));
  const note = field({ id: 'mod-note', label: 'Catatan (opsional)', maxlength: 200, hint: 'Contoh: tanpa bawang, pedas sedang.' });
  const form = h('form', {
    class: 'dialog__form',
    onsubmit: (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const text = m.modifiers.map((g, gi) => `${g.name}: ${fd.get(`mod-${gi}`)}`).join(', ');
      dlg.close();
      addToCart(m, text, String(fd.get('mod-note') || '').trim());
    },
  }, h('div', { class: 'dialog__body' }, h('p', { class: 'muted' }, rupiah(m.price)), ...groups, note),
  h('div', { class: 'dialog__foot' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Batal'), h('button', { type: 'submit', class: 'btn btn--primary' }, 'Tambahkan')));
  openDialog(dlg, [dialogHead(dlg, 'modifier-title', m.name), form]);
}

function viewPos() {
  const { categories, menu } = S.boot;
  const q = S.filters.q.trim().toLowerCase();
  const items = menu.filter((m) => (S.filters.cat === 'all' || m.category_id === S.filters.cat) && (!q || m.name.toLowerCase().includes(q)));
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Kategori' },
    [{ id: 'all', name: 'Semua' }, ...categories].map((c) => h('button', { type: 'button', class: 'tab', 'aria-pressed': String(S.filters.cat === c.id), onclick: () => { S.filters.cat = c.id; render(); } }, c.name)));
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Cari menu...', 'aria-label': 'Cari menu', 'data-fk': 'pos-search', value: S.filters.q, oninput: (e) => { S.filters.q = e.target.value; render(); } });
  const grid = items.length
    ? h('div', { class: 'menu-grid' }, items.map((m) => {
      const n = cartQty(m.id);
      return h('button', { type: 'button', class: 'menu-card', disabled: !m.available, 'data-fk': `menu-${m.id}`, onclick: () => pickMenu(m) },
        n > 0 && h('span', { class: 'menu-card__qty', 'aria-label': `${n} di keranjang` }, n),
        m.image_ver ? h('img', { class: 'menu-card__img', src: menuImgUrl(m), alt: '', loading: 'lazy', decoding: 'async' }) : null,
        h('span', { class: 'menu-card__name' }, m.name),
        h('span', { class: 'menu-card__row' }, h('span', { class: 'menu-card__price' }, rupiah(m.price)),
          h('span', { class: 'menu-card__meta' }, !m.available ? 'Habis' : m.modifiers.length ? 'Ada pilihan' : m.station === 'bar' ? 'Bar' : '')));
    }))
    : h('div', { class: 'state' }, h('p', { class: 'state__title' }, 'Menu tidak ditemukan'), h('p', { class: 'state__text' }, 'Coba kata kunci atau kategori lain.'));

  const out = [h('div', { class: 'pos' },
    h('section', { class: 'pos__menu', 'aria-label': 'Daftar menu' }, search, tabs, grid),
    h('aside', { class: 'pos__ticket panel', 'aria-label': 'Pesanan' }, ticket()))];
  const { total } = cartTotals();
  const count = S.cart.lines.reduce((a, l) => a + l.qty, 0);
  if (count) {
    main().classList.add('has-cartbar');
    out.push(h('div', { class: 'cartbar' }, h('div', {}, h('strong', {}, `${count} item`), h('div', { class: 'num' }, rupiah(total))),
      h('button', { type: 'button', class: 'btn btn--primary btn--lg', onclick: openCart }, 'Lihat pesanan')));
  }
  return out;
}

function openCart() {
  const dlg = $('modal-cart');
  openDialog(dlg, [dialogHead(dlg, 'cart-title', 'Pesanan'), h('div', { class: 'dialog__body' }, ticket(true))]);
}

function ticket(inDialog = false) {
  const c = S.cart;
  const append = c.appendId ? S.orders.find((o) => o.id === c.appendId) : null;
  if (c.appendId && !append) c.appendId = null;
  const rerender = () => { render(); if (inDialog && $('modal-cart').open) openCart(); };

  const head = h('div', { class: 'ticket__head' });
  if (append) {
    head.append(h('h2', { class: 'ticket__title' }, `Tambah ke pesanan No. ${append.code}`),
      h('p', { class: 'muted' }, append.type === 'dine_in' ? `Meja ${append.table_name}` : 'Bawa pulang'),
      h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { c.appendId = null; rerender(); } }, 'Jadikan pesanan baru'));
  } else {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Jenis pesanan' },
      [['dine_in', 'Makan di tempat'], ['takeaway', 'Bawa pulang']].map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(c.type === k), onclick: () => { c.type = k; rerender(); } }, l)));
    head.append(h('h2', { class: 'ticket__title' }, 'Pesanan baru'), seg);
    if (c.type === 'dine_in') {
      const sel = h('select', { class: 'select', id: `cart-table${inDialog ? '-d' : ''}`, 'data-fk': `cart-table${inDialog ? '-d' : ''}`, onchange: (e) => { c.tableId = Number(e.target.value) || null; rerender(); } },
        h('option', { value: '' }, 'Pilih meja...'),
        S.boot.tables.map((t) => h('option', { value: t.id, selected: c.tableId === t.id }, `${t.name} · ${t.area}${t.order ? ' (terisi, item ditambahkan)' : ''}`)));
      head.append(h('div', { class: 'field' }, h('label', { for: sel.id }, 'Meja'), sel));
    }
  }

  const lines = h('div', { class: 'ticket__lines' }, c.lines.length ? c.lines.map((l) => h('div', { class: 'line' },
    h('div', { class: 'line__top' }, h('span', { class: 'line__name' }, l.name), h('span', { class: 'num line__price' }, rupiah(l.price * l.qty))),
    (l.modifiers_text || l.note) && h('div', { class: 'line__mods' }, [l.modifiers_text, l.note && `Catatan: ${l.note}`].filter(Boolean).join(' · ')),
    h('div', { class: 'line__ctrl' }, h('div', { class: 'qty' },
      h('button', { type: 'button', class: 'btn', 'aria-label': `Kurangi ${l.name}`, onclick: () => { l.qty -= 1; if (l.qty < 1) c.lines = c.lines.filter((x) => x !== l); rerender(); } }, '−'),
      h('span', { class: 'qty__val', 'aria-live': 'polite' }, l.qty),
      h('button', { type: 'button', class: 'btn', 'aria-label': `Tambah ${l.name}`, onclick: () => { l.qty = Math.min(99, l.qty + 1); rerender(); } }, '+')),
    h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { c.lines = c.lines.filter((x) => x !== l); rerender(); } }, 'Hapus'))))
    : h('p', { class: 'muted' }, 'Belum ada item. Ketuk menu untuk menambahkan.'));

  const t = cartTotals();
  const r = rates();
  const send = h('button', { type: 'button', class: 'btn btn--primary btn--lg btn--block', disabled: !c.lines.length, onclick: () => sendOrder(send) },
    append ? 'Kirim tambahan ke dapur' : 'Kirim ke dapur');
  const foot = h('div', { class: 'ticket__foot' },
    h('dl', { class: 'totals' },
      h('div', {}, h('dt', {}, 'Subtotal'), h('dd', { class: 'num' }, rupiah(t.sub))),
      r.service > 0 && h('div', {}, h('dt', {}, `Layanan ${r.service}%`), h('dd', { class: 'num' }, rupiah(t.service))),
      r.tax > 0 && h('div', {}, h('dt', {}, `Pajak ${r.tax}%`), h('dd', { class: 'num' }, rupiah(t.tax))),
      h('div', { class: 'grand' }, h('dt', {}, 'Total'), h('dd', { class: 'num' }, rupiah(t.total)))),
    h('div', { class: 'ticket__actions' }, send,
      c.lines.length > 0 && h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { c.lines = []; rerender(); } }, 'Kosongkan')));
  return h('div', { class: 'ticket' }, head, lines, foot);
}

async function sendOrder(btn) {
  const c = S.cart;
  const items = c.lines.map((l) => ({ menu_item_id: l.menu_item_id, qty: l.qty, modifiers_text: l.modifiers_text, note: l.note }));
  let targetId = c.appendId;
  if (!targetId && c.type === 'dine_in') {
    if (!c.tableId) { toast('Pilih meja dulu.', 'error'); return; }
    targetId = orderForTable(c.tableId)?.id || null;
  }
  btn.disabled = true;
  try {
    let order;
    try {
      ({ order } = targetId
        ? await api('POST', `/api/orders/${targetId}/items`, { items })
        : await api('POST', '/api/orders', { type: c.type, table_id: c.tableId, items }));
    } catch (e) {
      if (e.status === 409 && e.data?.order_id) ({ order } = await api('POST', `/api/orders/${e.data.order_id}/items`, { items }));
      else throw e;
    }
    resetCart();
    $('modal-cart').open && $('modal-cart').close();
    toast(`Pesanan No. ${order.code} terkirim ke dapur.`);
    await refresh(true).catch(() => {});
    if (order.type === 'takeaway' && isCashier()) openPayment(order.id);
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
  }
}

/* ================= Meja & Pesanan ================= */
function viewMeja() {
  const areas = ['Semua', ...new Set(S.boot.tables.map((t) => t.area))];
  if (!areas.includes(S.filters.area)) S.filters.area = 'Semua';
  const tables = S.boot.tables.filter((t) => S.filters.area === 'Semua' || t.area === S.filters.area);
  const takeaways = S.orders.filter((o) => o.type === 'takeaway');
  const card = (title, sub, o) => {
    const ready = o ? activeItems(o).filter((i) => i.kitchen_status === 'ready').length : 0;
    return h('div', { class: 'table-card', 'data-state': !o ? 'free' : ready ? 'ready' : 'busy' },
      h('div', { class: 'row row--between' }, h('span', { class: 'table-card__name' }, title),
        o ? h('span', { class: `badge ${ready ? 'badge--ok' : 'badge--warn'}` }, ready ? `${ready} siap saji` : 'Terisi') : h('span', { class: 'badge' }, 'Kosong')),
      h('div', { class: 'muted' }, o ? `No. ${o.code} · ${timeHM(o.created_at)} · ${rupiah(o.total)}` : sub),
      h('div', { class: 'table-card__actions' },
        o ? [
          h('button', { type: 'button', class: 'btn', onclick: () => openOrder(o.id) }, 'Detail'),
          h('button', { type: 'button', class: 'btn', onclick: () => { resetCart(); S.cart.appendId = o.id; location.hash = 'pos'; } }, 'Tambah item'),
          isCashier() && h('button', { type: 'button', class: 'btn btn--primary', onclick: () => openPayment(o.id) }, 'Bayar'),
        ] : null));
  };
  return [
    h('div', { class: 'view-head' }, h('h2', {}, 'Meja'),
      h('div', { class: 'row' }, soundControls()),
      h('div', { class: 'tabs', role: 'group', 'aria-label': 'Area' }, areas.map((a) => h('button', { type: 'button', class: 'tab', 'aria-pressed': String(S.filters.area === a), onclick: () => { S.filters.area = a; render(); } }, a)))),
    h('div', { class: 'table-grid' }, tables.map((t) => {
      const o = orderForTable(t.id);
      const el = card(t.name, t.area, o);
      if (!o) el.querySelector('.table-card__actions').replaceChildren(h('button', { type: 'button', class: 'btn btn--primary', onclick: () => { resetCart(); S.cart.tableId = t.id; location.hash = 'pos'; } }, 'Buat pesanan'));
      return el;
    })),
    h('div', { class: 'view-head', style: 'margin-block-start:20px' }, h('h2', {}, 'Bawa pulang'),
      h('button', { type: 'button', class: 'btn', onclick: () => { resetCart(); S.cart.type = 'takeaway'; location.hash = 'pos'; } }, 'Pesanan bawa pulang baru')),
    takeaways.length ? h('div', { class: 'table-grid' }, takeaways.map((o) => card(`No. ${o.code}`, '', o)))
      : h('div', { class: 'state' }, h('p', { class: 'state__text' }, 'Tidak ada pesanan bawa pulang yang terbuka.')),
  ];
}

function openOrder(id) {
  const o = S.orders.find((x) => x.id === id);
  const dlg = $('modal-form');
  if (!o) { if (dlg.open) dlg.close(); return; }
  const act = async (fn) => { try { await fn(); await refresh(true); openOrder(id); } catch (e) { toast(e.message, 'error'); } };
  const lines = o.items.map((i) => h('div', { class: `line${i.cancelled ? ' line--cancelled' : ''}` },
    h('div', { class: 'line__top' }, h('span', { class: 'line__name' }, `${i.qty}x ${i.name}`), h('span', { class: 'num line__price' }, rupiah(i.price * i.qty))),
    (i.modifiers_text || i.note) && h('div', { class: 'line__mods' }, [i.modifiers_text, i.note && `Catatan: ${i.note}`].filter(Boolean).join(' · ')),
    !i.cancelled && h('div', { class: 'line__ctrl' },
      h('span', { class: `badge ${STATUS_BADGE[i.kitchen_status]}` }, STATUS_LABEL[i.kitchen_status]),
      i.kitchen_status === 'ready' && h('button', { type: 'button', class: 'btn', onclick: () => act(() => api('PATCH', `/api/orders/${o.id}/items/${i.id}`, { kitchen_status: 'served' })) }, 'Tandai diantar'),
      (isCashier() || i.kitchen_status === 'pending') && h('button', { type: 'button', class: 'btn btn--quiet', onclick: async () => {
        if (await confirmDialog({ title: 'Batalkan item?', text: `${i.qty}x ${i.name} akan dibatalkan dari pesanan.`, confirmLabel: 'Batalkan item', danger: true })) act(() => api('PATCH', `/api/orders/${o.id}/items/${i.id}`, { cancel: true }));
        else openOrder(id);
      } }, 'Batalkan'))));
  openDialog(dlg, [
    dialogHead(dlg, 'form-title', `Pesanan No. ${o.code}`),
    h('div', { class: 'dialog__body' },
      h('p', { class: 'muted' }, `${o.type === 'dine_in' ? `Meja ${o.table_name}` : 'Bawa pulang'} · dibuat ${timeHM(o.created_at)} oleh ${o.created_by_name || '-'}`),
      h('div', { class: 'ticket__lines' }, lines),
      h('dl', { class: 'totals' }, h('div', { class: 'grand' }, h('dt', {}, 'Total'), h('dd', { class: 'num' }, rupiah(o.total))))),
    h('div', { class: 'dialog__foot' },
      isCashier() && h('button', { type: 'button', class: 'btn btn--danger', onclick: async () => {
        if (await confirmDialog({ title: 'Batalkan seluruh pesanan?', text: `Pesanan No. ${o.code} akan ditutup tanpa pembayaran (void).`, confirmLabel: 'Void pesanan', danger: true })) {
          try { await api('POST', `/api/orders/${o.id}/void`); toast(`Pesanan No. ${o.code} dibatalkan.`); await refresh(true); } catch (e) { toast(e.message, 'error'); }
        }
      } }, 'Void'),
      activeItems(o).some((i) => i.kitchen_status === 'ready') && h('button', { type: 'button', class: 'btn', onclick: () => act(() => api('PATCH', `/api/orders/${o.id}/kitchen-status`, { to: 'served' })) }, 'Semua siap → diantar'),
      isCashier() && h('button', { type: 'button', class: 'btn btn--primary', onclick: () => { dlg.close(); openPayment(o.id); } }, 'Bayar')),
  ], { wide: true });
}

/* ================= Dapur (KDS) ================= */
let kdsTimer = null;
function viewDapur() {
  clearInterval(kdsTimer);
  kdsTimer = setInterval(() => { if (S.view === 'dapur' && !document.querySelector('dialog[open]')) render(); else if (S.view !== 'dapur') clearInterval(kdsTimer); }, 15000);
  const st = S.filters.station;
  const inStation = (i) => !i.cancelled && (st === 'all' || i.station === st) && (i.kitchen_status === 'pending' || i.kitchen_status === 'preparing' || i.kitchen_status === 'ready');
  const tickets = S.orders.map((o) => ({ o, items: o.items.filter(inStation) })).filter((t) => t.items.some((i) => i.kitchen_status !== 'ready') || t.items.length);
  const act = async (url, body) => { try { await api('PATCH', url, body); await refresh(false); } catch (e) { toast(e.message, 'error'); } };
  const stationBody = st === 'all' ? {} : { station: st };
  return [
    h('div', { class: 'view-head' }, h('h2', {}, `Antrian (${tickets.length})`),
      h('div', { class: 'row' },
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Stasiun' }, [['all', 'Semua'], ['kitchen', 'Dapur'], ['bar', 'Bar']].map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(st === k), onclick: () => { S.filters.station = k; render(); } }, l))),
        soundControls())),
    tickets.length ? h('div', { class: 'kds-grid' }, tickets.map(({ o, items }) => {
      const oldest = Math.min(...items.map((i) => i.created_at));
      const age = nowMs() - oldest;
      const waiting = items.some((i) => i.kitchen_status === 'pending');
      const cooking = items.some((i) => i.kitchen_status === 'preparing');
      return h('article', { class: 'kds-ticket', 'data-late': String(age > 15 * 60000 && (waiting || cooking)) },
        h('div', { class: 'kds-ticket__head' },
          h('div', {}, h('div', { class: 'kds-ticket__title' }, o.type === 'dine_in' ? `Meja ${o.table_name}` : 'Bawa pulang'), h('div', { class: 'muted' }, `No. ${o.code} · ${timeHM(oldest)}`)),
          h('span', { class: 'kds-ticket__timer', 'aria-label': `Menunggu ${mmss(age)}` }, mmss(age))),
        h('div', { class: 'kds-items' }, items.map((i) => h('div', { class: 'kds-item' },
          h('div', { class: 'kds-item__top' }, h('span', { class: 'kds-item__name' }, `${i.qty}x ${i.name}`), h('span', { class: `badge ${STATUS_BADGE[i.kitchen_status]}` }, STATUS_LABEL[i.kitchen_status])),
          (i.modifiers_text || i.note) && h('div', { class: 'kds-item__note' }, [i.modifiers_text, i.note && `Catatan: ${i.note}`].filter(Boolean).join(' · ')),
          i.kitchen_status !== 'ready' && h('div', { class: 'row' },
            i.kitchen_status === 'pending' && h('button', { type: 'button', class: 'btn', onclick: () => act(`/api/orders/${o.id}/items/${i.id}`, { kitchen_status: 'preparing' }) }, 'Mulai'),
            h('button', { type: 'button', class: 'btn', onclick: () => act(`/api/orders/${o.id}/items/${i.id}`, { kitchen_status: 'ready' }) }, 'Siap'))))),
        h('div', { class: 'kds-ticket__foot' },
          waiting && h('button', { type: 'button', class: 'btn', onclick: () => act(`/api/orders/${o.id}/kitchen-status`, { to: 'preparing', ...stationBody }) }, 'Masak semua'),
          (waiting || cooking) && h('button', { type: 'button', class: 'btn btn--primary', onclick: () => act(`/api/orders/${o.id}/kitchen-status`, { to: 'ready', ...stationBody }) }, 'Semua siap'),
          !waiting && !cooking && h('span', { class: 'muted' }, 'Menunggu diantar waiter')));
    })) : h('div', { class: 'state' }, h('p', { class: 'state__title' }, 'Antrian kosong'), h('p', { class: 'state__text' }, 'Pesanan baru akan muncul otomatis di sini.')),
  ];
}

/* ================= Laporan ================= */
async function loadReport() {
  const date = S.rep.date || S.boot?.today;
  S.rep.date = date;
  S.rep.loading = true; S.rep.error = null;
  if (S.view === 'laporan') render();
  try {
    const [data, hist] = await Promise.all([api('GET', `/api/reports/daily?date=${date}`), api('GET', `/api/orders?date=${date}`)]);
    S.rep.data = data; S.rep.orders = hist.orders;
  } catch (e) { S.rep.error = e.message; }
  S.rep.loading = false;
  if (S.view === 'laporan') render();
}

function viewLaporan() {
  const r = S.rep;
  const head = h('div', { class: 'view-head' }, h('h2', {}, 'Laporan harian'),
    h('div', { class: 'toolbar' },
      h('div', { class: 'field' }, h('label', { for: 'rep-date' }, 'Tanggal'),
        h('input', { class: 'input', type: 'date', id: 'rep-date', 'data-fk': 'rep-date', value: r.date || '', max: S.boot.today, onchange: (e) => { if (e.target.value) { S.rep.date = e.target.value; loadReport(); } } })),
      h('a', { class: 'btn', href: `/api/reports/daily.csv?date=${r.date}`, download: `laporan-${r.date}.csv` }, 'Unduh CSV')));
  if (r.error) return [head, h('div', { class: 'state state--error' }, h('p', { class: 'state__title' }, 'Laporan gagal dimuat'), h('p', { class: 'state__text' }, r.error), h('button', { type: 'button', class: 'btn', onclick: loadReport }, 'Coba lagi'))];
  if (!r.data) return [head, h('div', { class: 'state' }, h('div', { class: 'spinner' }), h('p', { class: 'state__text' }, 'Memuat laporan...'))];
  const d = r.data;
  const metric = (label, value, mainM) => h('div', { class: `metric${mainM ? ' metric--main' : ''}` }, h('span', { class: 'metric__label' }, label), h('span', { class: 'metric__value num' }, value));
  return [head,
    h('div', { class: 'metrics' },
      metric('Pendapatan bersih', rupiah(d.netRevenue), true),
      metric('Transaksi', d.orderCount),
      metric('Rata-rata / transaksi', rupiah(d.orderCount ? d.netRevenue / d.orderCount : 0)),
      metric('Penjualan kotor', rupiah(d.grossSales)),
      metric('Pajak', rupiah(d.taxTotal)),
      metric('Layanan', rupiah(d.serviceTotal)),
      metric('Diskon', rupiah(d.discountTotal))),
    h('div', { class: 'two-col', style: 'margin-block-start:16px' },
      h('section', { class: 'panel panel__pad' }, h('h3', { class: 'section-title' }, 'Per metode bayar'),
        d.byMethod.length ? h('ul', { class: 'list-plain' }, d.byMethod.map((m) => h('li', {}, h('span', {}, `${METHOD_LABEL[m.method] || m.method} (${m.count})`), h('strong', { class: 'num' }, rupiah(m.total))))) : h('p', { class: 'muted' }, 'Belum ada transaksi.')),
      h('section', { class: 'panel panel__pad' }, h('h3', { class: 'section-title' }, 'Menu terlaris'),
        d.topItems.length ? h('ol', { class: 'list-plain' }, d.topItems.map((m) => h('li', {}, h('span', {}, `${m.name} · ${m.qty}x`), h('strong', { class: 'num' }, rupiah(m.revenue))))) : h('p', { class: 'muted' }, 'Belum ada data.'))),
    h('div', { class: 'table-wrapper', style: 'margin-block-start:16px' }, h('table', {},
      h('caption', {}, `Riwayat transaksi (${r.orders.length})`),
      h('thead', {}, h('tr', {}, ['No.', 'Waktu', 'Jenis', 'Status', 'Metode', 'Total', ''].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, r.orders.map((o) => h('tr', {},
        h('th', { scope: 'row' }, o.code),
        h('td', { 'data-label': 'Waktu' }, timeHM(o.paid_at || o.created_at)),
        h('td', { 'data-label': 'Jenis' }, o.type === 'dine_in' ? `Meja ${o.table_name || ''}` : 'Bawa pulang'),
        h('td', { 'data-label': 'Status' }, h('span', { class: `badge ${o.status === 'paid' ? 'badge--ok' : 'badge--err'}` }, o.status === 'paid' ? 'Lunas' : 'Void')),
        h('td', { 'data-label': 'Metode' }, METHOD_LABEL[o.payment_method] || '-'),
        h('td', { 'data-label': 'Total', class: 'is-num num' }, rupiah(o.total)),
        h('td', { 'data-label': 'Struk' }, o.status === 'paid' && h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => openReceipt(o) }, 'Struk'))))))),
  ];
}

/* ================= Kelola (admin) ================= */
async function loadUsers() {
  S.adminUsers.loading = true;
  try { S.adminUsers.list = (await api('GET', '/api/admin/users')).users; S.adminUsers.error = null; }
  catch (e) { S.adminUsers.error = e.message; }
  S.adminUsers.loading = false;
  if (S.view === 'kelola') render();
}
const saved = async (msg) => { toast(msg); await refresh(true).catch(() => {}); };

function viewKelola() {
  const tabs = [['menu', 'Menu'], ['kategori', 'Kategori'], ['meja', 'Meja'], ['staf', 'Staf'], ['suara', 'Suara'], ['pengaturan', 'Pengaturan']];
  const bar = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Bagian' }, tabs.map(([k, l]) => h('button', { type: 'button', class: 'tab', 'aria-pressed': String(S.adminTab === k), onclick: () => { S.adminTab = k; render(); if (k === 'staf') loadUsers(); if (k === 'suara') loadAnnouncements(); } }, l)));
  const body = { menu: adminMenu, kategori: adminCats, meja: adminTables, staf: adminStaff, suara: adminSound, pengaturan: adminSettings }[S.adminTab]();
  return [bar, h('div', { style: 'margin-block-start:12px' }, body)];
}

const tableOf = (caption, cols, rows) => h('div', { class: 'table-wrapper' }, h('table', {}, h('caption', {}, caption),
  h('thead', {}, h('tr', {}, cols.map((c) => h('th', { scope: 'col' }, c)))), h('tbody', {}, rows)));
const del = async (what, url, msg) => {
  if (!await confirmDialog({ title: `Hapus ${what}?`, text: 'Data yang sudah dipakai di transaksi tetap tersimpan di riwayat.', confirmLabel: 'Hapus', danger: true })) return;
  try { await api('DELETE', url); saved(msg); } catch (e) { toast(e.message, 'error'); }
};

/* ---------- Riwayat suara (putar ulang) ---------- */
const annState = { loading: false, error: null, list: null, date: null };
const todayStr = () => S.boot?.today || new Date().toISOString().slice(0, 10);
async function loadAnnouncements() {
  annState.date ||= todayStr();
  annState.loading = true; annState.error = null;
  try { annState.list = (await api('GET', `/api/admin/announcements?date=${annState.date}`)).announcements; }
  catch (e) { annState.error = e.message; }
  annState.loading = false;
  if (S.view === 'kelola' && S.adminTab === 'suara') render();
}
const ANN_LABEL = { new: 'Ke dapur: pesanan baru', added: 'Ke dapur: tambahan', ready: 'Dari dapur: siap saji' };
function adminSound() {
  const date = h('input', { type: 'date', class: 'input', value: annState.date || todayStr(), max: todayStr(), 'aria-label': 'Tanggal',
    onchange: (e) => { annState.date = e.target.value; loadAnnouncements(); } });
  const list = annState.list;
  return h('div', { class: 'stack' },
    h('div', { class: 'row' }, date, ...soundControls()),
    annState.error && h('p', { class: 'error-msg', role: 'alert' }, annState.error),
    !list ? h('p', { class: 'muted' }, annState.loading ? 'Memuat…' : '') :
      !list.length ? h('p', { class: 'muted' }, 'Belum ada pengumuman suara pada tanggal ini.') :
        tableOf(`Pengumuman (${list.length})`, ['Waktu', 'Jenis', 'Isi', 'Putar'], list.map((a) => h('tr', {},
          h('th', { scope: 'row', class: 'num' }, timeHM(a.created_at)),
          h('td', { 'data-label': 'Jenis' }, h('span', { class: `badge ${a.kind === 'ready' ? 'badge--ok' : ''}` }, ANN_LABEL[a.kind])),
          h('td', { 'data-label': 'Isi' }, announcementText(a)),
          h('td', { 'data-label': 'Putar' }, h('button', { type: 'button', class: 'btn', 'aria-label': `Putar ulang pengumuman ${timeHM(a.created_at)}`, onclick: () => speak(announcementText(a)) }, '▶ Putar'))))));
}

const menuImgUrl = (m) => `/menu-img/${m.id}?v=${m.image_ver}`;

// Perkecil foto di browser (maks 480px, JPEG) agar ringan dibuka dari HP.
function shrinkImage(file, max = 480) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('File tidak bisa dibaca sebagai gambar.')); };
    img.src = url;
  });
}

function imageField(m) {
  const state = { data: undefined }; // undefined = tidak berubah, null = hapus, string = gambar baru
  const preview = h('img', { class: 'img-field__preview', alt: 'Pratinjau foto menu', hidden: !m?.image_ver, src: m?.image_ver ? menuImgUrl(m) : '' });
  const empty = h('span', { class: 'img-field__empty muted', hidden: !!m?.image_ver }, 'Belum ada foto');
  const remove = h('button', { type: 'button', class: 'btn btn--quiet', hidden: !m?.image_ver, onclick: () => {
    state.data = null; preview.hidden = true; empty.hidden = false; remove.hidden = true; input.value = '';
  } }, 'Hapus foto');
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      state.data = await shrinkImage(f);
      preview.src = state.data; preview.hidden = false; empty.hidden = true; remove.hidden = false;
    } catch (e) { toast(e.message, 'error'); input.value = ''; }
  } });
  const el = h('div', { class: 'field' },
    h('span', {}, 'Foto (opsional)'),
    h('div', { class: 'img-field' }, preview, empty,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => input.click() }, m?.image_ver ? 'Ganti foto' : 'Pilih foto'), input, remove)));
  return { el, state };
}

function menuForm(m) {
  const cats = S.boot.categories;
  if (!cats.length) { toast('Buat kategori dulu di tab Kategori.', 'error'); return; }
  const img = imageField(m);
  const modsText = (m?.modifiers || []).map((g) => `${g.name}: ${g.options.join(', ')}`).join('\n');
  formDialog({
    title: m ? `Ubah ${m.name}` : 'Menu baru', wide: true,
    fields: [
      img.el,
      field({ id: 'f-name', label: 'Nama menu', value: m?.name || '', required: true, maxlength: 80 }),
      field({ id: 'f-price', label: 'Harga (Rp)', type: 'number', value: m?.price ?? '', required: true, min: 0, step: 1, inputmode: 'numeric', error: 'Harga harus angka 0 atau lebih.' }),
      field({ id: 'f-cat', label: 'Kategori', value: m?.category_id || cats[0].id, options: cats.map((c) => ({ value: c.id, label: c.name })) }),
      field({ id: 'f-station', label: 'Dibuat di', value: m?.station || 'kitchen', options: [{ value: 'kitchen', label: 'Dapur' }, { value: 'bar', label: 'Bar (minuman)' }] }),
      field({ id: 'f-mods', label: 'Pilihan tambahan (opsional)', rows: 3, value: modsText, maxlength: 800, hint: 'Satu grup per baris. Contoh: Suhu: Panas, Dingin' }),
      checkboxField({ id: 'f-avail', label: 'Tersedia (hilangkan centang jika habis)', checked: m ? !!m.available : true }),
    ],
    onSubmit: async (fd) => {
      const modifiers = String(fd.get('f-mods') || '').split('\n').map((line) => line.split(':')).filter((p) => p.length >= 2)
        .map(([name, ...rest]) => ({ name: name.trim(), options: rest.join(':').split(',').map((s) => s.trim()).filter(Boolean) }));
      const body = { name: fd.get('f-name'), price: Number(fd.get('f-price')), category_id: Number(fd.get('f-cat')), station: fd.get('f-station'), available: fd.get('f-avail') === 'on', modifiers };
      const r = await api(m ? 'PUT' : 'POST', m ? `/api/admin/menu/${m.id}` : '/api/admin/menu', body);
      const id = m ? m.id : r.id;
      if (img.state.data !== undefined && id) await api('PUT', `/api/admin/menu/${id}/image`, { data: img.state.data });
      saved('Menu disimpan.');
    },
  });
}
function adminMenu() {
  const catName = (id) => S.boot.categories.find((c) => c.id === id)?.name || '-';
  return h('div', { class: 'stack' },
    h('div', {}, h('button', { type: 'button', class: 'btn btn--primary', onclick: () => menuForm(null) }, 'Tambah menu')),
    tableOf(`Menu (${S.boot.menu.length})`, ['Nama', 'Kategori', 'Harga', 'Status', 'Aksi'], S.boot.menu.map((m) => h('tr', {},
      h('th', { scope: 'row' }, h('span', { class: 'row' },
        m.image_ver ? h('img', { class: 'menu-thumb', src: menuImgUrl(m), alt: '', loading: 'lazy' }) : h('span', { class: 'menu-thumb menu-thumb--empty', 'aria-hidden': 'true' }),
        m.name)),
      h('td', { 'data-label': 'Kategori' }, catName(m.category_id)),
      h('td', { 'data-label': 'Harga', class: 'is-num num' }, rupiah(m.price)),
      h('td', { 'data-label': 'Status' }, h('button', { type: 'button', class: `btn btn--quiet`, onclick: async () => {
        try { await api('PUT', `/api/admin/menu/${m.id}`, { ...m, available: !m.available }); saved(`${m.name} ${m.available ? 'ditandai habis' : 'tersedia lagi'}.`); } catch (e) { toast(e.message, 'error'); }
      } }, h('span', { class: `badge ${m.available ? 'badge--ok' : 'badge--err'}` }, m.available ? 'Tersedia' : 'Habis'))),
      h('td', { 'data-label': 'Aksi' }, h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => menuForm(m) }, 'Ubah'),
        h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => del(m.name, `/api/admin/menu/${m.id}`, 'Menu dihapus.') }, 'Hapus')))))));
}
function adminCats() {
  const form = (c) => formDialog({ title: c ? 'Ubah kategori' : 'Kategori baru', fields: [field({ id: 'f-name', label: 'Nama kategori', value: c?.name || '', required: true, maxlength: 40 })],
    onSubmit: async (fd) => { await api(c ? 'PUT' : 'POST', c ? `/api/admin/categories/${c.id}` : '/api/admin/categories', { name: fd.get('f-name') }); saved('Kategori disimpan.'); } });
  return h('div', { class: 'stack' },
    h('div', {}, h('button', { type: 'button', class: 'btn btn--primary', onclick: () => form(null) }, 'Tambah kategori')),
    tableOf('Kategori', ['Nama', 'Jumlah menu', 'Aksi'], S.boot.categories.map((c) => h('tr', {},
      h('th', { scope: 'row' }, c.name),
      h('td', { 'data-label': 'Jumlah menu', class: 'is-num' }, S.boot.menu.filter((m) => m.category_id === c.id).length),
      h('td', { 'data-label': 'Aksi' }, h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => form(c) }, 'Ubah'),
        h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => del(`kategori ${c.name} beserta menunya`, `/api/admin/categories/${c.id}`, 'Kategori dihapus.') }, 'Hapus')))))));
}
function adminTables() {
  const form = (t) => formDialog({ title: t ? 'Ubah meja' : 'Meja baru', fields: [
    field({ id: 'f-name', label: 'Nama meja', value: t?.name || '', required: true, maxlength: 20, hint: 'Contoh: M7' }),
    field({ id: 'f-area', label: 'Area', value: t?.area || 'Indoor', required: true, maxlength: 30 })],
  onSubmit: async (fd) => { await api(t ? 'PUT' : 'POST', t ? `/api/admin/tables/${t.id}` : '/api/admin/tables', { name: fd.get('f-name'), area: fd.get('f-area') }); saved('Meja disimpan.'); } });
  return h('div', { class: 'stack' },
    h('div', {}, h('button', { type: 'button', class: 'btn btn--primary', onclick: () => form(null) }, 'Tambah meja')),
    tableOf('Meja', ['Nama', 'Area', 'Aksi'], S.boot.tables.map((t) => h('tr', {},
      h('th', { scope: 'row' }, t.name), h('td', { 'data-label': 'Area' }, t.area),
      h('td', { 'data-label': 'Aksi' }, h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => form(t) }, 'Ubah'),
        h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => del(`meja ${t.name}`, `/api/admin/tables/${t.id}`, 'Meja dihapus.') }, 'Hapus')))))));
}
function adminStaff() {
  const u = S.adminUsers;
  if (u.error) return h('div', { class: 'state state--error' }, h('p', { class: 'state__text' }, u.error), h('button', { type: 'button', class: 'btn', onclick: loadUsers }, 'Coba lagi'));
  if (!u.list) return h('div', { class: 'state' }, h('div', { class: 'spinner' }), h('p', { class: 'state__text' }, 'Memuat staf...'));
  const roles = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));
  const form = (x) => formDialog({ title: x ? `Ubah ${x.name}` : 'Staf baru', fields: [
    field({ id: 'f-name', label: 'Nama', value: x?.name || '', required: true, maxlength: 40 }),
    field({ id: 'f-role', label: 'Peran', value: x?.role || 'cashier', options: roles }),
    field({ id: 'f-pin', label: x ? 'PIN baru (kosongkan jika tidak diganti)' : 'PIN', type: 'password', inputmode: 'numeric', pattern: '\\d{4,8}', required: !x, autocomplete: 'new-password', error: 'PIN harus 4 sampai 8 angka.' }),
    x && checkboxField({ id: 'f-active', label: 'Aktif (bisa masuk)', checked: !!x.active })].filter(Boolean),
  onSubmit: async (fd) => {
    const body = { name: fd.get('f-name'), role: fd.get('f-role'), pin: fd.get('f-pin') || undefined, active: x ? fd.get('f-active') === 'on' : true };
    await api(x ? 'PUT' : 'POST', x ? `/api/admin/users/${x.id}` : '/api/admin/users', body);
    toast('Staf disimpan.');
    loadUsers();
  } });
  return h('div', { class: 'stack' },
    h('div', {}, h('button', { type: 'button', class: 'btn btn--primary', onclick: () => form(null) }, 'Tambah staf')),
    tableOf('Staf', ['Nama', 'Peran', 'Status', 'Aksi'], u.list.map((x) => h('tr', {},
      h('th', { scope: 'row' }, x.name), h('td', { 'data-label': 'Peran' }, ROLE_LABEL[x.role]),
      h('td', { 'data-label': 'Status' }, h('span', { class: `badge ${x.active ? 'badge--ok' : ''}` }, x.active ? 'Aktif' : 'Nonaktif'), x.pin_default ? h('span', { class: 'badge badge--warn' }, ' PIN awal, segera ganti') : null),
      h('td', { 'data-label': 'Aksi' }, h('button', { type: 'button', class: 'btn', onclick: () => form(x) }, 'Ubah'))))));
}
function adminSettings() {
  const s = S.boot.settings;
  const form = h('form', { class: 'panel panel__pad stack', onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      await api('PUT', '/api/admin/settings', { outlet_name: fd.get('s-name'), outlet_address: fd.get('s-addr'), outlet_phone: fd.get('s-phone'), tax_rate: Number(fd.get('s-tax')), service_rate: Number(fd.get('s-svc')), receipt_footer: fd.get('s-foot') });
      saved('Pengaturan disimpan.');
    } catch (err) { toast(err.message, 'error'); }
  } },
  field({ id: 's-name', label: 'Nama outlet', value: s.outlet_name, required: true, maxlength: 60 }),
  field({ id: 's-addr', label: 'Alamat', value: s.outlet_address, maxlength: 160 }),
  field({ id: 's-phone', label: 'Telepon', value: s.outlet_phone, maxlength: 30, inputmode: 'tel' }),
  field({ id: 's-tax', label: 'Pajak (%)', type: 'number', value: s.tax_rate, min: 0, max: 100, step: 1, required: true }),
  field({ id: 's-svc', label: 'Biaya layanan (%)', type: 'number', value: s.service_rate, min: 0, max: 100, step: 1, required: true }),
  field({ id: 's-foot', label: 'Catatan bawah struk', value: s.receipt_footer, maxlength: 160 }),
  h('div', {}, h('button', { type: 'submit', class: 'btn btn--primary' }, 'Simpan pengaturan')));
  return form;
}

/* ================= Boot ================= */
function initTheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const isDark = () => meta.content === 'dark' || (meta.content === 'light dark' && matchMedia('(prefers-color-scheme: dark)').matches);
  const label = () => { $('theme-label').textContent = isDark() ? 'Terang' : 'Gelap'; };
  $('btn-theme').addEventListener('click', () => {
    meta.content = isDark() ? 'light' : 'dark';
    try { localStorage.setItem('color-scheme', meta.content); } catch { /* abaikan */ }
    label();
  });
  label();
}

S.sound = true; // suara aktif secara default; bisa dimatikan per perangkat
try { if (localStorage.getItem('pos-tts') === '0') S.sound = false; } catch { /* abaikan */ }
S.ttsLang = 'id';
try { if (localStorage.getItem('pos-tts-lang') === 'en') S.ttsLang = 'en'; } catch { /* abaikan */ }
if (ttsOk) speechSynthesis.getVoices();
initDialogs();
initValidation();
initTheme();
$('btn-lan').addEventListener('click', openLan);
$('btn-logout').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout'); } catch { /* tetap keluar */ }
  resetCart();
  showLogin();
});
window.addEventListener('auth:expired', () => { if (S.user) { toast('Sesi berakhir. Silakan masuk lagi.', 'error'); showLogin(); } });

api('GET', '/api/auth/me').then(({ user }) => { S.user = user; startApp(); }).catch(() => showLogin());
