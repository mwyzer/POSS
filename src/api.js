import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PINS, getSettings, hashPin, tx, verifyPin } from './db.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const SESSION_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'pos_session';
const ROLES = ['admin', 'cashier', 'waiter', 'kitchen'];
const METHODS = ['cash', 'qris', 'debit', 'transfer'];
const ALL = ['admin', 'cashier', 'waiter', 'kitchen'];
const FLOOR = ['admin', 'cashier', 'waiter'];
const CASH = ['admin', 'cashier'];
const KDS = ['admin', 'kitchen'];

export function localDay(ms = Date.now()) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function str(v, label, { max = 120, min = 0, allowEmpty = true } = {}) {
  const s = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  if (!allowEmpty && s.length === 0) throw new HttpError(400, `${label} wajib diisi.`);
  if (s.length < min) throw new HttpError(400, `${label} minimal ${min} karakter.`);
  if (s.length > max) throw new HttpError(400, `${label} maksimal ${max} karakter.`);
  return s;
}

function int(v, label, { min = 0, max = 1_000_000_000 } = {}) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label} harus bilangan bulat antara ${min} dan ${max}.`);
  return n;
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function validModifiers(text) {
  let arr;
  try { arr = JSON.parse(text); } catch { throw new HttpError(400, 'Format pilihan tambahan tidak valid.'); }
  if (!Array.isArray(arr)) throw new HttpError(400, 'Format pilihan tambahan tidak valid.');
  return arr
    .filter((g) => g && typeof g.name === 'string' && Array.isArray(g.options))
    .map((g) => ({ name: g.name.trim().slice(0, 40), options: g.options.map((o) => String(o).trim().slice(0, 40)).filter(Boolean).slice(0, 12) }))
    .filter((g) => g.name && g.options.length)
    .slice(0, 8);
}

export function networkUrls(port) {
  const virtual = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|vbox|tailscale|zerotier/i;
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      list.push({ name, address: a.address, url: `http://${a.address}:${port}`, virtual: virtual.test(name) });
    }
  }
  list.sort((x, y) => Number(x.virtual) - Number(y.virtual));
  return list;
}

export function createApi(db, { emit = () => {}, getPort = () => 3000, imageDir = path.join(os.tmpdir(), 'pos-images') } = {}) {
  const menuImagePath = (id) => path.join(imageDir, `menu-${Number(id)}.img`);
  const failures = new Map();

  const q = {
    userById: db.prepare('SELECT id, name, role, active FROM users WHERE id = ?'),
    orderById: db.prepare('SELECT o.*, t.name AS table_name, u.name AS created_by_name FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id LEFT JOIN users u ON u.id = o.created_by WHERE o.id = ?'),
    itemsByOrder: db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id'),
    itemById: db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?'),
    menuById: db.prepare('SELECT * FROM menu_items WHERE id = ? AND archived = 0'),
    openForTable: db.prepare("SELECT id FROM orders WHERE table_id = ? AND status = 'open'"),
  };

  function serializeOrder(o) {
    if (!o) return null;
    return { ...o, items: q.itemsByOrder.all(o.id) };
  }
  const getOrder = (id) => serializeOrder(q.orderById.get(id));

  function mustOpenOrder(id) {
    const o = q.orderById.get(id);
    if (!o) throw new HttpError(404, 'Pesanan tidak ditemukan.');
    if (o.status !== 'open') throw new HttpError(409, 'Pesanan ini sudah ditutup.');
    return o;
  }

  function recalc(orderId) {
    const s = getSettings(db);
    const row = db.prepare('SELECT COALESCE(SUM(price * qty), 0) AS sub FROM order_items WHERE order_id = ? AND cancelled = 0').get(orderId);
    const subtotal = Number(row.sub);
    const service = Math.round((subtotal * Number(s.service_rate || 0)) / 100);
    const tax = Math.round(((subtotal + service) * Number(s.tax_rate || 0)) / 100);
    const cur = db.prepare('SELECT discount FROM orders WHERE id = ?').get(orderId);
    const total = Math.max(0, subtotal + service + tax - Number(cur.discount));
    db.prepare('UPDATE orders SET subtotal = ?, service = ?, tax = ?, total = ? WHERE id = ?').run(subtotal, service, tax, total, orderId);
  }

  function addItems(orderId, items) {
    if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, 'Pilih minimal satu menu.');
    if (items.length > 60) throw new HttpError(400, 'Terlalu banyak baris menu dalam satu kiriman.');
    const ins = db.prepare('INSERT INTO order_items (order_id, menu_item_id, name, price, qty, modifiers_text, note, station, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const now = Date.now();
    const added = [];
    for (const it of items) {
      const menu = q.menuById.get(int(it.menu_item_id, 'Menu'));
      if (!menu) throw new HttpError(400, 'Ada menu yang sudah tidak tersedia di daftar.');
      if (!menu.available) throw new HttpError(409, `Menu "${menu.name}" sedang habis.`);
      const row = { name: menu.name, qty: int(it.qty, 'Jumlah', { min: 1, max: 99 }), modifiers_text: str(it.modifiers_text, 'Pilihan', { max: 200 }), note: str(it.note, 'Catatan item', { max: 200 }), station: menu.station };
      ins.run(orderId, menu.id, menu.name, menu.price, row.qty, row.modifiers_text, row.note, row.station, now);
      added.push(row);
    }
    recalc(orderId);
    return added;
  }

  // Pengumuman suara: disimpan agar admin bisa memutar ulang, lalu disiarkan ke semua perangkat.
  function announce(kind, orderId, items) {
    if (!items.length) return;
    const o = q.orderById.get(orderId);
    const payload = {
      type: o.type, table_name: o.table_name || null, code: o.code,
      items: items.map((i) => ({ name: i.name, qty: i.qty, modifiers_text: i.modifiers_text || '', note: i.note || '', station: i.station })),
    };
    const now = Date.now();
    const r = db.prepare('INSERT INTO announcements (kind, order_id, payload_json, created_at, day) VALUES (?, ?, ?, ?, ?)').run(kind, orderId, JSON.stringify(payload), now, localDay(now));
    emit('announce', { id: Number(r.lastInsertRowid), kind, order_id: orderId, created_at: now, ...payload });
  }

  const routes = [];
  const route = (method, pattern, roles, handler) => routes.push({ method, pattern, roles, handler });

  // ---------- public ----------
  route('GET', /^\/api\/health$/, null, () => ({ ok: true, time: Date.now() }));
  route('GET', /^\/api\/network-info$/, null, () => {
    const port = getPort();
    const urls = networkUrls(port);
    return { port, urls, primary: (urls.find((u) => !u.virtual) || urls[0] || { url: `http://localhost:${port}` }).url };
  });
  route('GET', /^\/api\/auth\/roles$/, null, () => {
    const users = db.prepare('SELECT id, name, role, pin_default FROM users WHERE active = 1 ORDER BY id').all();
    return { users: users.map((u) => ({ id: u.id, name: u.name, role: u.role, pin_hint: u.pin_default ? DEFAULT_PINS[u.role] : null })) };
  });
  route('POST', /^\/api\/auth\/login$/, null, ({ body, ip, setCookie }) => {
    const key = ip;
    const f = failures.get(key);
    if (f && f.until > Date.now()) throw new HttpError(429, `Terlalu banyak PIN salah. Coba lagi dalam ${Math.ceil((f.until - Date.now()) / 1000)} detik.`);
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(Number(body.user_id));
    const ok = user && typeof body.pin === 'string' && /^\d{4,8}$/.test(body.pin) && verifyPin(body.pin, user.pin_salt, user.pin_hash);
    if (!ok) {
      const n = (f?.n || 0) + 1;
      failures.set(key, { n, until: n >= 5 ? Date.now() + 30_000 : 0 });
      if (n >= 5) failures.set(key, { n: 0, until: Date.now() + 30_000 });
      throw new HttpError(401, 'PIN salah. Periksa kembali lalu coba lagi.');
    }
    failures.delete(key);
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, user.id, Date.now());
    setCookie(`${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}`);
    return { user: { id: user.id, name: user.name, role: user.role } };
  });
  route('POST', /^\/api\/auth\/logout$/, null, ({ token, setCookie }) => {
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    setCookie(`${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return { ok: true };
  });

  // ---------- session ----------
  route('GET', /^\/api\/auth\/me$/, ALL, ({ user }) => ({ user }));

  route('GET', /^\/api\/bootstrap$/, ALL, ({ user }) => {
    const categories = db.prepare('SELECT * FROM categories ORDER BY sort, id').all();
    const menu = db.prepare('SELECT * FROM menu_items WHERE archived = 0 ORDER BY category_id, id').all()
      .map((m) => ({ ...m, modifiers: JSON.parse(m.modifiers_json || '[]') }));
    const tables = db.prepare('SELECT * FROM dining_tables WHERE archived = 0 ORDER BY id').all().map((t) => {
      const o = db.prepare("SELECT id, code, total, created_at FROM orders WHERE table_id = ? AND status = 'open'").get(t.id);
      let ready = 0, items = 0;
      if (o) {
        const c = db.prepare("SELECT COALESCE(SUM(CASE WHEN kitchen_status = 'ready' THEN 1 ELSE 0 END),0) AS ready, COUNT(*) AS items FROM order_items WHERE order_id = ? AND cancelled = 0").get(o.id);
        ready = Number(c.ready); items = Number(c.items);
      }
      return { ...t, order: o || null, ready_count: ready, item_count: items };
    });
    const s = getSettings(db);
    const settings = user.role === 'admin' ? s : { outlet_name: s.outlet_name, outlet_address: s.outlet_address, outlet_phone: s.outlet_phone, tax_rate: s.tax_rate, service_rate: s.service_rate, receipt_footer: s.receipt_footer };
    return { categories, menu, tables, settings, server_now: Date.now(), today: localDay() };
  });

  route('GET', /^\/api\/orders$/, ALL, ({ query, user }) => {
    let rows;
    if (query.get('active') === '1') {
      rows = db.prepare("SELECT id FROM orders WHERE status = 'open' ORDER BY created_at, id").all();
    } else {
      const date = query.get('date') || localDay();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Format tanggal harus YYYY-MM-DD.');
      if (user.role !== 'admin' && date !== localDay()) throw new HttpError(403, 'Hanya admin yang boleh melihat tanggal lain.');
      if (!CASH.includes(user.role)) throw new HttpError(403, 'Peran ini tidak boleh melihat riwayat transaksi.');
      rows = db.prepare("SELECT id FROM orders WHERE status IN ('paid','void') AND COALESCE(paid_day, day) = ? ORDER BY COALESCE(paid_at, created_at) DESC, id DESC").all(date);
    }
    return { orders: rows.map((r) => getOrder(r.id)), server_now: Date.now() };
  });

  route('POST', /^\/api\/orders$/, FLOOR, ({ body, user }) => {
    const type = body.type === 'takeaway' ? 'takeaway' : body.type === 'dine_in' ? 'dine_in' : null;
    if (!type) throw new HttpError(400, 'Jenis pesanan harus dine_in atau takeaway.');
    let tableId = null;
    if (type === 'dine_in') {
      tableId = int(body.table_id, 'Meja', { min: 1 });
      const t = db.prepare('SELECT id FROM dining_tables WHERE id = ? AND archived = 0').get(tableId);
      if (!t) throw new HttpError(400, 'Meja tidak ditemukan.');
      const open = q.openForTable.get(tableId);
      if (open) throw new HttpError(409, 'Meja ini masih punya pesanan terbuka. Tambahkan item ke pesanan tersebut.', { order_id: open.id });
    }
    let added = [];
    const id = tx(db, () => {
      const now = Date.now();
      const day = localDay(now);
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE day = ?').get(day);
      const code = String(Number(n) + 1).padStart(3, '0');
      const r = db.prepare('INSERT INTO orders (code, type, table_id, note, created_by, created_at, day) VALUES (?, ?, ?, ?, ?, ?, ?)').run(code, type, tableId, str(body.note, 'Catatan pesanan', { max: 200 }), user.id, now, day);
      const oid = Number(r.lastInsertRowid);
      added = addItems(oid, body.items);
      return oid;
    });
    emit('order:changed', { id });
    announce('new', id, added);
    return { order: getOrder(id) };
  });

  route('POST', /^\/api\/orders\/(\d+)\/items$/, FLOOR, ({ params, body }) => {
    const id = Number(params[0]);
    mustOpenOrder(id);
    const added = tx(db, () => addItems(id, body.items));
    emit('order:changed', { id });
    announce('added', id, added);
    return { order: getOrder(id) };
  });

  route('PATCH', /^\/api\/orders\/(\d+)\/items\/(\d+)$/, ALL, ({ params, body, user }) => {
    const orderId = Number(params[0]);
    mustOpenOrder(orderId);
    const item = q.itemById.get(Number(params[1]), orderId);
    if (!item) throw new HttpError(404, 'Item tidak ditemukan.');
    let readyItems = [];
    if (body.cancel === true) {
      if (!FLOOR.includes(user.role)) throw new HttpError(403, 'Peran ini tidak boleh membatalkan item.');
      if (user.role === 'waiter' && item.kitchen_status !== 'pending') throw new HttpError(403, 'Item yang sudah diproses hanya bisa dibatalkan kasir atau admin.');
      tx(db, () => {
        db.prepare('UPDATE order_items SET cancelled = 1 WHERE id = ?').run(item.id);
        recalc(orderId);
      });
    } else {
      const to = body.kitchen_status;
      if (!['pending', 'preparing', 'ready', 'served'].includes(to)) throw new HttpError(400, 'Status dapur tidak dikenal.');
      if (to === 'served') {
        if (!FLOOR.includes(user.role)) throw new HttpError(403, 'Hanya waiter, kasir, atau admin yang boleh menandai item diantar.');
        if (item.kitchen_status !== 'ready') throw new HttpError(409, 'Item belum siap saji.');
      } else {
        if (!KDS.includes(user.role)) throw new HttpError(403, 'Hanya dapur atau admin yang boleh mengubah status masak.');
        if (item.kitchen_status === 'served') throw new HttpError(409, 'Item sudah diantar.');
      }
      db.prepare('UPDATE order_items SET kitchen_status = ? WHERE id = ?').run(to, item.id);
      if (to === 'ready' && item.kitchen_status !== 'ready') readyItems = [item];
    }
    emit('order:changed', { id: orderId });
    announce('ready', orderId, readyItems);
    return { order: getOrder(orderId) };
  });

  route('PATCH', /^\/api\/orders\/(\d+)\/kitchen-status$/, ALL, ({ params, body, user }) => {
    const id = Number(params[0]);
    mustOpenOrder(id);
    const to = body.to;
    const from = { preparing: ['pending'], ready: ['pending', 'preparing'], served: ['ready'] }[to];
    if (!from) throw new HttpError(400, 'Status tujuan harus preparing, ready, atau served.');
    if (to === 'served' ? !FLOOR.includes(user.role) : !KDS.includes(user.role)) throw new HttpError(403, 'Peran ini tidak boleh mengubah status tersebut.');
    const station = body.station === 'kitchen' || body.station === 'bar' ? body.station : null;
    const marks = from.map(() => '?').join(',');
    const sql = `UPDATE order_items SET kitchen_status = ? WHERE order_id = ? AND cancelled = 0 AND kitchen_status IN (${marks})${station ? ' AND station = ?' : ''}`;
    const args = [to, id, ...from, ...(station ? [station] : [])];
    const readyItems = to === 'ready'
      ? db.prepare(`SELECT * FROM order_items WHERE order_id = ? AND cancelled = 0 AND kitchen_status IN (${marks})${station ? ' AND station = ?' : ''}`).all(...args.slice(1))
      : [];
    db.prepare(sql).run(...args);
    emit('order:changed', { id });
    announce('ready', id, readyItems);
    return { order: getOrder(id) };
  });

  route('POST', /^\/api\/orders\/(\d+)\/pay$/, CASH, ({ params, body }) => {
    const id = Number(params[0]);
    mustOpenOrder(id);
    const method = body.payment_method;
    if (!METHODS.includes(method)) throw new HttpError(400, 'Metode bayar tidak dikenal.');
    const active = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND cancelled = 0').get(id);
    if (Number(active.n) === 0) throw new HttpError(400, 'Pesanan kosong, tidak bisa dibayar. Batalkan pesanan jika tidak jadi.');
    tx(db, () => {
      db.prepare('UPDATE orders SET discount = 0 WHERE id = ?').run(id);
      recalc(id);
      const o = q.orderById.get(id);
      const gross = o.subtotal + o.service + o.tax;
      const discount = int(body.discount_amount ?? 0, 'Diskon', { min: 0, max: gross });
      db.prepare('UPDATE orders SET discount = ? WHERE id = ?').run(discount, id);
      recalc(id);
      const fin = q.orderById.get(id);
      let received = fin.total;
      if (method === 'cash') {
        received = int(body.cash_received, 'Uang diterima', { min: 0 });
        if (received < fin.total) throw new HttpError(400, 'Uang diterima kurang dari total tagihan.');
      }
      const now = Date.now();
      db.prepare("UPDATE orders SET status = 'paid', payment_method = ?, cash_received = ?, change_amount = ?, paid_at = ?, paid_day = ? WHERE id = ?")
        .run(method, received, received - fin.total, now, localDay(now), id);
    });
    emit('order:changed', { id });
    return { order: getOrder(id) };
  });

  route('POST', /^\/api\/orders\/(\d+)\/void$/, CASH, ({ params }) => {
    const id = Number(params[0]);
    mustOpenOrder(id);
    db.prepare("UPDATE orders SET status = 'void', paid_at = ?, paid_day = ? WHERE id = ?").run(Date.now(), localDay(), id);
    emit('order:changed', { id });
    return { order: getOrder(id) };
  });

  // ---------- reports ----------
  function buildReport(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Format tanggal harus YYYY-MM-DD.');
    const sums = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(subtotal),0) AS gross, COALESCE(SUM(service),0) AS service, COALESCE(SUM(tax),0) AS tax, COALESCE(SUM(discount),0) AS discount, COALESCE(SUM(total),0) AS net FROM orders WHERE status = 'paid' AND paid_day = ?").get(date);
    const byMethod = db.prepare("SELECT payment_method AS method, COUNT(*) AS count, SUM(total) AS total FROM orders WHERE status = 'paid' AND paid_day = ? GROUP BY payment_method ORDER BY total DESC").all(date).map((r) => ({ method: r.method, count: Number(r.count), total: Number(r.total) }));
    const topItems = db.prepare("SELECT i.name AS name, SUM(i.qty) AS qty, SUM(i.price * i.qty) AS revenue FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.status = 'paid' AND o.paid_day = ? AND i.cancelled = 0 GROUP BY i.name ORDER BY qty DESC, revenue DESC LIMIT 10").all(date).map((r) => ({ name: r.name, qty: Number(r.qty), revenue: Number(r.revenue) }));
    const orders = db.prepare("SELECT o.*, t.name AS table_name FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id WHERE o.status = 'paid' AND o.paid_day = ? ORDER BY o.paid_at DESC, o.id DESC").all(date);
    return {
      date,
      orderCount: Number(sums.n),
      grossSales: Number(sums.gross),
      serviceTotal: Number(sums.service),
      taxTotal: Number(sums.tax),
      discountTotal: Number(sums.discount),
      netRevenue: Number(sums.net),
      byMethod,
      topItems,
      orders,
    };
  }
  route('GET', /^\/api\/reports\/daily$/, ['admin'], ({ query }) => buildReport(query.get('date') || localDay()));
  route('GET', /^\/api\/reports\/daily\.csv$/, ['admin'], ({ query }) => {
    const r = buildReport(query.get('date') || localDay());
    const head = ['kode', 'waktu_bayar', 'jenis', 'meja', 'metode', 'subtotal', 'layanan', 'pajak', 'diskon', 'total'];
    const lines = [head.join(',')];
    for (const o of r.orders) {
      lines.push([o.code, new Date(o.paid_at).toISOString(), o.type === 'dine_in' ? 'makan di tempat' : 'bawa pulang', o.table_name || '', o.payment_method, o.subtotal, o.service, o.tax, o.discount, o.total].map(csvCell).join(','));
    }
    return { __raw: true, contentType: 'text/csv; charset=utf-8', filename: `laporan-${r.date}.csv`, body: '\uFEFF' + lines.join('\r\n') + '\r\n' };
  });

  // ---------- admin ----------
  const ADMIN = ['admin'];
  const changed = () => emit('catalog:changed', {});

  route('POST', /^\/api\/admin\/categories$/, ADMIN, ({ body }) => {
    const name = str(body.name, 'Nama kategori', { max: 40, allowEmpty: false });
    const { m } = db.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM categories').get();
    db.prepare('INSERT INTO categories (name, sort) VALUES (?, ?)').run(name, Number(m) + 1);
    changed();
    return { ok: true };
  });
  route('PUT', /^\/api\/admin\/categories\/(\d+)$/, ADMIN, ({ params, body }) => {
    const r = db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(str(body.name, 'Nama kategori', { max: 40, allowEmpty: false }), Number(params[0]));
    if (!r.changes) throw new HttpError(404, 'Kategori tidak ditemukan.');
    changed();
    return { ok: true };
  });
  route('DELETE', /^\/api\/admin\/categories\/(\d+)$/, ADMIN, ({ params }) => {
    const used = db.prepare('SELECT COUNT(*) AS n FROM menu_items WHERE category_id = ? AND archived = 0').get(Number(params[0]));
    if (Number(used.n) > 0) throw new HttpError(409, 'Kategori masih berisi menu. Pindahkan atau hapus menunya dulu.');
    db.prepare('DELETE FROM menu_items WHERE category_id = ?').run(Number(params[0]));
    db.prepare('DELETE FROM categories WHERE id = ?').run(Number(params[0]));
    changed();
    return { ok: true };
  });

  function menuFields(body) {
    const category = int(body.category_id, 'Kategori', { min: 1 });
    if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(category)) throw new HttpError(400, 'Kategori tidak ditemukan.');
    const station = body.station === 'bar' ? 'bar' : 'kitchen';
    const mods = Array.isArray(body.modifiers) ? JSON.stringify(validModifiers(JSON.stringify(body.modifiers))) : '[]';
    return [category, str(body.name, 'Nama menu', { max: 80, allowEmpty: false }), int(body.price, 'Harga', { min: 0, max: 100_000_000 }), station, body.available === false || body.available === 0 ? 0 : 1, mods];
  }
  route('POST', /^\/api\/admin\/menu$/, ADMIN, ({ body }) => {
    const r = db.prepare('INSERT INTO menu_items (category_id, name, price, station, available, modifiers_json) VALUES (?, ?, ?, ?, ?, ?)').run(...menuFields(body));
    changed();
    return { ok: true, id: Number(r.lastInsertRowid) };
  });
  // Gambar menu: body { data: "data:image/jpeg;base64,..." } untuk pasang, { data: null } untuk hapus.
  route('GET', /^\/api\/admin\/announcements$/, ADMIN, ({ query }) => {
    const date = query.get('date') || localDay();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Format tanggal harus YYYY-MM-DD.');
    const rows = db.prepare('SELECT * FROM announcements WHERE day = ? ORDER BY id DESC LIMIT 300').all(date);
    return { date, announcements: rows.map(({ payload_json, ...r }) => ({ ...r, ...JSON.parse(payload_json) })) };
  });
  route('PUT', /^\/api\/admin\/menu\/(\d+)\/image$/, ADMIN, ({ params, body }) => {
    const id = Number(params[0]);
    const row = db.prepare('SELECT image_ver FROM menu_items WHERE id = ? AND archived = 0').get(id);
    if (!row) throw new HttpError(404, 'Menu tidak ditemukan.');
    const file = menuImagePath(id);
    if (body.data == null) {
      fs.rmSync(file, { force: true });
      db.prepare('UPDATE menu_items SET image_ver = 0 WHERE id = ?').run(id);
    } else {
      const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data));
      if (!m) throw new HttpError(400, 'Format gambar tidak didukung. Gunakan JPG, PNG, atau WebP.');
      const buf = Buffer.from(m[2], 'base64');
      const sig = buf.subarray(0, 12).toString('hex');
      const ok = { jpeg: sig.startsWith('ffd8ff'), png: sig.startsWith('89504e47'), webp: sig.startsWith('52494646') && sig.endsWith('57454250') }[m[1]];
      if (!ok) throw new HttpError(400, 'File bukan gambar yang valid.');
      fs.mkdirSync(imageDir, { recursive: true });
      fs.writeFileSync(file, buf);
      db.prepare('UPDATE menu_items SET image_ver = ? WHERE id = ?').run(Date.now(), id);
    }
    changed();
    return { ok: true };
  });
  route('PUT', /^\/api\/admin\/menu\/(\d+)$/, ADMIN, ({ params, body }) => {
    const r = db.prepare('UPDATE menu_items SET category_id = ?, name = ?, price = ?, station = ?, available = ?, modifiers_json = ? WHERE id = ? AND archived = 0').run(...menuFields(body), Number(params[0]));
    if (!r.changes) throw new HttpError(404, 'Menu tidak ditemukan.');
    changed();
    return { ok: true };
  });
  route('DELETE', /^\/api\/admin\/menu\/(\d+)$/, ADMIN, ({ params }) => {
    const id = Number(params[0]);
    const used = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE menu_item_id = ?').get(id);
    if (Number(used.n) > 0) db.prepare('UPDATE menu_items SET archived = 1 WHERE id = ?').run(id);
    else { db.prepare('DELETE FROM menu_items WHERE id = ?').run(id); fs.rmSync(menuImagePath(id), { force: true }); }
    changed();
    return { ok: true };
  });

  route('POST', /^\/api\/admin\/tables$/, ADMIN, ({ body }) => {
    db.prepare('INSERT INTO dining_tables (name, area) VALUES (?, ?)').run(str(body.name, 'Nama meja', { max: 20, allowEmpty: false }), str(body.area, 'Area', { max: 30, allowEmpty: false }));
    changed();
    return { ok: true };
  });
  route('PUT', /^\/api\/admin\/tables\/(\d+)$/, ADMIN, ({ params, body }) => {
    const r = db.prepare('UPDATE dining_tables SET name = ?, area = ? WHERE id = ? AND archived = 0').run(str(body.name, 'Nama meja', { max: 20, allowEmpty: false }), str(body.area, 'Area', { max: 30, allowEmpty: false }), Number(params[0]));
    if (!r.changes) throw new HttpError(404, 'Meja tidak ditemukan.');
    changed();
    return { ok: true };
  });
  route('DELETE', /^\/api\/admin\/tables\/(\d+)$/, ADMIN, ({ params }) => {
    const id = Number(params[0]);
    if (q.openForTable.get(id)) throw new HttpError(409, 'Meja masih punya pesanan terbuka.');
    const used = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE table_id = ?').get(id);
    if (Number(used.n) > 0) db.prepare('UPDATE dining_tables SET archived = 1 WHERE id = ?').run(id);
    else db.prepare('DELETE FROM dining_tables WHERE id = ?').run(id);
    changed();
    return { ok: true };
  });

  route('GET', /^\/api\/admin\/users$/, ADMIN, () => ({
    users: db.prepare('SELECT id, name, role, active, pin_default FROM users ORDER BY id').all(),
  }));
  function pinOf(v, required) {
    if (v == null || v === '') {
      if (required) throw new HttpError(400, 'PIN wajib diisi.');
      return null;
    }
    if (typeof v !== 'string' || !/^\d{4,8}$/.test(v)) throw new HttpError(400, 'PIN harus 4 sampai 8 angka.');
    return v;
  }
  route('POST', /^\/api\/admin\/users$/, ADMIN, ({ body }) => {
    const role = ROLES.includes(body.role) ? body.role : null;
    if (!role) throw new HttpError(400, 'Peran tidak dikenal.');
    const { salt, hash } = hashPin(pinOf(body.pin, true));
    db.prepare('INSERT INTO users (name, role, pin_hash, pin_salt, pin_default) VALUES (?, ?, ?, ?, 0)').run(str(body.name, 'Nama staf', { max: 40, allowEmpty: false }), role, hash, salt);
    changed();
    return { ok: true };
  });
  route('PUT', /^\/api\/admin\/users\/(\d+)$/, ADMIN, ({ params, body, user }) => {
    const id = Number(params[0]);
    const cur = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!cur) throw new HttpError(404, 'Staf tidak ditemukan.');
    const role = ROLES.includes(body.role) ? body.role : cur.role;
    const active = body.active === false || body.active === 0 ? 0 : 1;
    if (id === user.id && (!active || role !== 'admin')) throw new HttpError(409, 'Anda tidak bisa menonaktifkan atau menurunkan peran akun sendiri.');
    if (cur.role === 'admin' && (!active || role !== 'admin')) {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?").get(id);
      if (Number(n) === 0) throw new HttpError(409, 'Harus ada minimal satu admin aktif.');
    }
    const pin = pinOf(body.pin, false);
    tx(db, () => {
      db.prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?').run(str(body.name, 'Nama staf', { max: 40, allowEmpty: false }), role, active, id);
      if (pin) {
        const { salt, hash } = hashPin(pin);
        db.prepare('UPDATE users SET pin_hash = ?, pin_salt = ?, pin_default = 0 WHERE id = ?').run(hash, salt, id);
      }
      if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    });
    changed();
    return { ok: true };
  });

  route('PUT', /^\/api\/admin\/settings$/, ADMIN, ({ body }) => {
    const set = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    tx(db, () => {
      set.run('outlet_name', str(body.outlet_name, 'Nama outlet', { max: 60, allowEmpty: false }));
      set.run('outlet_address', str(body.outlet_address, 'Alamat', { max: 160 }));
      set.run('outlet_phone', str(body.outlet_phone, 'Telepon', { max: 30 }));
      set.run('tax_rate', String(int(body.tax_rate, 'Pajak', { min: 0, max: 100 })));
      set.run('service_rate', String(int(body.service_rate, 'Biaya layanan', { min: 0, max: 100 })));
      set.run('receipt_footer', str(body.receipt_footer, 'Catatan struk', { max: 160 }));
    });
    changed();
    return { ok: true };
  });

  // ---------- dispatcher ----------
  function sessionUser(token) {
    if (!token) return null;
    const row = db.prepare('SELECT s.created_at, u.id, u.name, u.role, u.active FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token);
    if (!row || !row.active) return null;
    if (Date.now() - row.created_at > SESSION_MS) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return { id: row.id, name: row.name, role: row.role };
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 3 * 1024 * 1024) throw new HttpError(413, 'Data terlalu besar.');
      chunks.push(c);
    }
    if (!size) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'Isi permintaan bukan JSON yang valid.'); }
  }

  return {
    menuImagePath,
    sessionUser,
    cookieToken: (req) => parseCookies(req.headers.cookie)[COOKIE] || null,
    async handle(req, res, url) {
      const send = (status, payload, headers = {}) => {
        const data = JSON.stringify(payload);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
        res.end(data);
      };
      const cookies = [];
      try {
        const match = routes.map((r) => ({ r, m: r.method === req.method ? url.pathname.match(r.pattern) : null })).find((x) => x.m);
        if (!match) {
          if (routes.some((r) => r.pattern.test(url.pathname))) throw new HttpError(405, 'Metode tidak diizinkan.');
          throw new HttpError(404, 'Endpoint tidak ditemukan.');
        }
        const token = parseCookies(req.headers.cookie)[COOKIE] || null;
        const user = sessionUser(token);
        if (match.r.roles) {
          if (!user) throw new HttpError(401, 'Sesi berakhir. Silakan masuk lagi.');
          if (!match.r.roles.includes(user.role)) throw new HttpError(403, 'Peran Anda tidak punya akses ke fitur ini.');
        }
        let body = {};
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          if (!/application\/json/i.test(req.headers['content-type'] || '') && Number(req.headers['content-length'] || 0) > 0) throw new HttpError(415, 'Gunakan Content-Type application/json.');
          body = await readBody(req);
        }
        const out = await match.r.handler({
          req, user, token, body, query: url.searchParams, params: match.m.slice(1),
          ip: req.socket.remoteAddress || 'unknown',
          setCookie: (c) => cookies.push(c),
        });
        if (out && out.__raw) {
          res.writeHead(200, { 'Content-Type': out.contentType, 'Content-Disposition': `attachment; filename="${out.filename}"`, 'Cache-Control': 'no-store' });
          res.end(out.body);
          return;
        }
        send(200, out, cookies.length ? { 'Set-Cookie': cookies } : {});
      } catch (err) {
        if (err instanceof HttpError) return send(err.status, { error: err.message, ...err.extra });
        console.error(err);
        send(500, { error: 'Terjadi kesalahan di server. Coba lagi.' });
      }
    },
  };
}
