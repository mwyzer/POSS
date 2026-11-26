import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createPosServer } from '../server.js';

let app, base, tmp;

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].startsWith('pos_session=') && set.split(';')[0] !== 'pos_session=' ? set.split(';')[0] : '';
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  };
}

async function login(role, pin) {
  const c = client();
  const roles = (await c('GET', '/api/auth/roles')).data.users;
  const u = roles.find((x) => x.role === role);
  const r = await c('POST', '/api/auth/login', { user_id: u.id, pin });
  assert.equal(r.status, 200, `login ${role}`);
  return c;
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-test-'));
  app = createPosServer({ dbPath: path.join(tmp, 'test.db'), port: 0, host: '127.0.0.1' });
  const port = await app.listen();
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('health and network-info are public', async () => {
  const c = client();
  assert.equal((await c('GET', '/api/health')).data.ok, true);
  const n = (await c('GET', '/api/network-info')).data;
  assert.equal(typeof n.port, 'number');
  assert.ok(Array.isArray(n.urls));
  assert.match(n.primary, /^http:\/\//);
});

test('login rejects wrong PIN and protects routes', async () => {
  const c = client();
  const users = (await c('GET', '/api/auth/roles')).data.users;
  assert.equal(users.length, 4);
  assert.equal((await c('GET', '/api/bootstrap')).status, 401);
  const bad = await c('POST', '/api/auth/login', { user_id: users[0].id, pin: '9999' });
  assert.equal(bad.status, 401);
  const ok = await c('POST', '/api/auth/login', { user_id: users[0].id, pin: '1234' });
  assert.equal(ok.status, 200);
  assert.equal((await c('GET', '/api/auth/me')).data.user.role, 'admin');
});

test('role permissions are enforced', async () => {
  const waiter = await login('waiter', '2222');
  const kitchen = await login('kitchen', '3333');
  const cashier = await login('cashier', '1111');
  assert.equal((await waiter('GET', '/api/admin/users')).status, 403);
  assert.equal((await waiter('POST', '/api/orders/1/pay', { payment_method: 'cash', cash_received: 1 })).status, 403);
  assert.equal((await kitchen('POST', '/api/orders', { type: 'takeaway', items: [] })).status, 403);
  assert.equal((await cashier('GET', '/api/reports/daily')).status, 403);
  assert.equal((await cashier('GET', '/api/orders?date=2020-01-01')).status, 403);
});

test('full order flow: create, append, kitchen, serve, pay, report, csv', async () => {
  const cashier = await login('cashier', '1111');
  const waiter = await login('waiter', '2222');
  const kitchen = await login('kitchen', '3333');
  const admin = await login('admin', '1234');

  const boot = (await waiter('GET', '/api/bootstrap')).data;
  const m1 = boot.tables.find((t) => t.name === 'M1');
  const nasi = boot.menu.find((m) => m.name === 'Nasi Goreng Spesial');
  const kopi = boot.menu.find((m) => m.name === 'Kopi Susu');
  assert.equal(boot.tables.filter((t) => t.order).length, 0);

  const created = await waiter('POST', '/api/orders', { type: 'dine_in', table_id: m1.id, items: [{ menu_item_id: nasi.id, qty: 2, modifiers_text: 'Pedas', note: '' }] });
  assert.equal(created.status, 200);
  const order = created.data.order;
  assert.equal(order.subtotal, 56000);
  assert.equal(order.tax, 5600);
  assert.equal(order.total, 61600);

  const dup = await waiter('POST', '/api/orders', { type: 'dine_in', table_id: m1.id, items: [{ menu_item_id: nasi.id, qty: 1 }] });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.order_id, order.id);

  const appended = await waiter('POST', `/api/orders/${order.id}/items`, { items: [{ menu_item_id: kopi.id, qty: 1, modifiers_text: 'Es, Normal' }] });
  assert.equal(appended.data.order.subtotal, 78000);
  assert.equal(appended.data.order.total, 85800);

  const first = appended.data.order.items[0];
  assert.equal((await waiter('PATCH', `/api/orders/${order.id}/items/${first.id}`, { kitchen_status: 'preparing' })).status, 403);
  assert.equal((await kitchen('PATCH', `/api/orders/${order.id}/items/${first.id}`, { kitchen_status: 'preparing' })).status, 200);
  assert.equal((await waiter('PATCH', `/api/orders/${order.id}/items/${first.id}`, { kitchen_status: 'served' })).status, 409);
  await kitchen('PATCH', `/api/orders/${order.id}/kitchen-status`, { to: 'ready' });
  const ticket = (await kitchen('GET', '/api/orders?active=1')).data.orders.find((o) => o.id === order.id);
  assert.ok(ticket.items.every((i) => i.kitchen_status === 'ready'));
  const tableNow = (await waiter('GET', '/api/bootstrap')).data.tables.find((t) => t.name === 'M1');
  assert.equal(tableNow.ready_count, 2);
  const served = await waiter('PATCH', `/api/orders/${order.id}/kitchen-status`, { to: 'served' });
  assert.ok(served.data.order.items.every((i) => i.kitchen_status === 'served'));

  assert.equal((await cashier('POST', `/api/orders/${order.id}/pay`, { payment_method: 'cash', cash_received: 1000 })).status, 400);
  assert.equal((await cashier('POST', `/api/orders/${order.id}/pay`, { payment_method: 'bitcoin' })).status, 400);
  const paid = await cashier('POST', `/api/orders/${order.id}/pay`, { payment_method: 'cash', cash_received: 100000, discount_amount: 5800 });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.order.status, 'paid');
  assert.equal(paid.data.order.total, 80000);
  assert.equal(paid.data.order.change_amount, 20000);
  assert.equal((await cashier('POST', `/api/orders/${order.id}/pay`, { payment_method: 'qris' })).status, 409);

  const freed = (await waiter('GET', '/api/bootstrap')).data.tables.find((t) => t.name === 'M1');
  assert.equal(freed.order, null);

  const today = boot.today;
  const rep = (await admin('GET', `/api/reports/daily?date=${today}`)).data;
  assert.equal(rep.orderCount, 1);
  assert.equal(rep.netRevenue, 80000);
  assert.equal(rep.grossSales, 78000);
  assert.equal(rep.discountTotal, 5800);
  assert.equal(rep.byMethod[0].method, 'cash');
  assert.equal(rep.topItems[0].name, 'Nasi Goreng Spesial');
  assert.equal(rep.topItems[0].qty, 2);

  const csv = await admin('GET', `/api/reports/daily.csv?date=${today}`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /laporan-/);
  const lines = csv.data.replace('\uFEFF', '').trim().split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith(',80000'));
  assert.equal((await cashier('GET', '/api/orders')).data.orders.length, 1);
});

test('takeaway order can be voided and cancelled items drop from totals', async () => {
  const cashier = await login('cashier', '1111');
  const waiter = await login('waiter', '2222');
  const boot = (await cashier('GET', '/api/bootstrap')).data;
  const teh = boot.menu.find((m) => m.name === 'Teh Manis');
  const air = boot.menu.find((m) => m.name === 'Air Mineral');
  const o = (await cashier('POST', '/api/orders', { type: 'takeaway', items: [{ menu_item_id: teh.id, qty: 1 }, { menu_item_id: air.id, qty: 1 }] })).data.order;
  assert.equal(o.table_id, null);
  const cancelled = await waiter('PATCH', `/api/orders/${o.id}/items/${o.items[1].id}`, { cancel: true });
  assert.equal(cancelled.data.order.subtotal, 8000);
  const voided = await cashier('POST', `/api/orders/${o.id}/void`, {});
  assert.equal(voided.data.order.status, 'void');
  assert.equal((await cashier('POST', `/api/orders/${o.id}/pay`, { payment_method: 'qris' })).status, 409);
});

test('admin CRUD for menu, table, staff, settings', async () => {
  const admin = await login('admin', '1234');
  const boot = (await admin('GET', '/api/bootstrap')).data;
  const cat = boot.categories[0];

  assert.equal((await admin('POST', '/api/admin/menu', { category_id: cat.id, name: '', price: 1000 })).status, 400);
  assert.equal((await admin('POST', '/api/admin/menu', { category_id: cat.id, name: 'Menu Uji', price: -5 })).status, 400);
  assert.equal((await admin('POST', '/api/admin/menu', { category_id: cat.id, name: 'Menu Uji', price: 12000, station: 'bar', modifiers: [{ name: 'Ukuran', options: ['S', 'L'] }] })).status, 200);
  let menu = (await admin('GET', '/api/bootstrap')).data.menu;
  const made = menu.find((m) => m.name === 'Menu Uji');
  assert.equal(made.station, 'bar');
  assert.deepEqual(made.modifiers, [{ name: 'Ukuran', options: ['S', 'L'] }]);
  assert.equal((await admin('PUT', `/api/admin/menu/${made.id}`, { category_id: cat.id, name: 'Menu Uji 2', price: 13000, station: 'kitchen', available: false })).status, 200);
  menu = (await admin('GET', '/api/bootstrap')).data.menu;
  assert.equal(menu.find((m) => m.id === made.id).available, 0);
  const waiter = await login('waiter', '2222');
  const blocked = await waiter('POST', '/api/orders', { type: 'takeaway', items: [{ menu_item_id: made.id, qty: 1 }] });
  assert.equal(blocked.status, 409);
  assert.equal((await admin('DELETE', `/api/admin/menu/${made.id}`)).status, 200);
  assert.ok(!(await admin('GET', '/api/bootstrap')).data.menu.some((m) => m.id === made.id));

  assert.equal((await admin('POST', '/api/admin/tables', { name: 'VIP1', area: 'VIP' })).status, 200);
  let tables = (await admin('GET', '/api/bootstrap')).data.tables;
  const vip = tables.find((t) => t.name === 'VIP1');
  assert.equal((await admin('PUT', `/api/admin/tables/${vip.id}`, { name: 'VIP2', area: 'VIP' })).status, 200);
  assert.equal((await admin('DELETE', `/api/admin/tables/${vip.id}`)).status, 200);

  assert.equal((await admin('POST', '/api/admin/users', { name: 'Waiter Baru', role: 'waiter', pin: '12' })).status, 400);
  assert.equal((await admin('POST', '/api/admin/users', { name: 'Waiter Baru', role: 'waiter', pin: '5555' })).status, 200);
  const users = (await admin('GET', '/api/admin/users')).data.users;
  const nw = users.find((u) => u.name === 'Waiter Baru');
  const fresh = client();
  assert.equal((await fresh('POST', '/api/auth/login', { user_id: nw.id, pin: '5555' })).status, 200);
  assert.equal((await admin('PUT', `/api/admin/users/${nw.id}`, { name: 'Waiter Baru', role: 'waiter', pin: '6666' })).status, 200);
  assert.equal((await client()('POST', '/api/auth/login', { user_id: nw.id, pin: '5555' })).status, 401);
  assert.equal((await client()('POST', '/api/auth/login', { user_id: nw.id, pin: '6666' })).status, 200);
  const adminUser = users.find((u) => u.role === 'admin');
  assert.equal((await admin('PUT', `/api/admin/users/${adminUser.id}`, { name: 'Admin Outlet', role: 'admin', active: false })).status, 409);

  const set = await admin('PUT', '/api/admin/settings', { outlet_name: 'Kopi Uji', outlet_address: 'Jl. Uji 1', outlet_phone: '', tax_rate: 11, service_rate: 5, receipt_footer: 'Sampai jumpa' });
  assert.equal(set.status, 200);
  assert.equal((await admin('GET', '/api/bootstrap')).data.settings.outlet_name, 'Kopi Uji');
  assert.equal((await admin('PUT', '/api/admin/settings', { outlet_name: 'X', tax_rate: 200, service_rate: 0 })).status, 400);
});

test('SSE pushes order changes to authenticated clients', async () => {
  const c = client();
  const users = (await c('GET', '/api/auth/roles')).data.users;
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: users.find((u) => u.role === 'cashier').id, pin: '1111' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(base + '/api/events')).status, 401);
  const ctrl = new AbortController();
  const stream = await fetch(base + '/api/events', { headers: { Cookie: cookie }, signal: ctrl.signal });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const dec = new TextDecoder();
  let seen = '';
  const pump = (async () => {
    while (!seen.includes('order:changed')) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += dec.decode(value);
    }
  })();
  const boot = (await fetch(base + '/api/bootstrap', { headers: { Cookie: cookie } }).then((r) => r.json()));
  await fetch(base + '/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ type: 'takeaway', items: [{ menu_item_id: boot.menu[0].id, qty: 1 }] }) });
  await Promise.race([pump, new Promise((_, rej) => setTimeout(() => rej(new Error('SSE timeout')), 4000))]);
  ctrl.abort();
  assert.match(seen, /event: order:changed/);
});

test('static files are served and path traversal is blocked', async () => {
  const bad = await fetch(base + '/..%2f..%2fpackage.json');
  assert.ok([400, 403, 404].includes(bad.status));
  const missing = await fetch(base + '/tidak-ada.js');
  assert.equal(missing.status, 404);
});

test('voice announcements are logged for kitchen and ready, admin can list them', async () => {
  const waiter = await login('waiter', '2222');
  const kitchen = await login('kitchen', '3333');
  const admin = await login('admin', '1234');
  const boot = (await admin('GET', '/api/bootstrap')).data;
  const food = boot.menu.find((m) => m.station === 'kitchen');
  const r = await waiter('POST', '/api/orders', { type: 'takeaway', items: [{ menu_item_id: food.id, qty: 2, note: 'tanpa bawang' }] });
  assert.equal(r.status, 200);
  const oid = r.data.order.id;
  assert.equal((await waiter('POST', `/api/orders/${oid}/items`, { items: [{ menu_item_id: food.id, qty: 1 }] })).status, 200);
  assert.equal((await kitchen('PATCH', `/api/orders/${oid}/kitchen-status`, { to: 'ready' })).status, 200);
  const list = (await admin('GET', '/api/admin/announcements')).data.announcements.filter((a) => a.order_id === oid);
  assert.deepEqual(list.map((a) => a.kind).sort(), ['added', 'new', 'ready']);
  const ready = list.find((a) => a.kind === 'ready');
  assert.equal(ready.items.reduce((s, i) => s + i.qty, 0), 3);
  assert.equal(list.find((a) => a.kind === 'new').items[0].note, 'tanpa bawang');
  assert.equal((await waiter('GET', '/api/admin/announcements')).status, 403);
});
