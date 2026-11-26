import { api } from './lib.js';

export const S = {
  user: null,
  boot: null,
  orders: [],
  offset: 0,
  loaded: false,
  loadError: null,
  view: null,
  hooks: { render() {}, refresh: async () => {} },
  cart: { type: 'dine_in', tableId: null, appendId: null, lines: [], note: '' },
  filters: { cat: 'all', q: '', area: 'Semua', station: 'all' },
  rep: { date: null, loading: false, error: null, data: null, orders: [] },
  adminTab: 'menu',
  adminUsers: { loading: false, error: null, list: null },
  receipt: null,
  sound: false,
};

export const ROLE_LABEL = { admin: 'Admin', cashier: 'Kasir', waiter: 'Waiter', kitchen: 'Dapur' };
export const STATUS_LABEL = { pending: 'Menunggu', preparing: 'Dimasak', ready: 'Siap saji', served: 'Diantar' };
export const STATUS_BADGE = { pending: '', preparing: 'badge--warn', ready: 'badge--ok', served: '' };
export const METHOD_LABEL = { cash: 'Tunai', qris: 'QRIS', debit: 'Debit', transfer: 'Transfer' };

export const nowMs = () => Date.now() + S.offset;

export async function loadBoot() {
  const d = await api('GET', '/api/bootstrap');
  S.boot = d;
  S.offset = d.server_now - Date.now();
}

export async function loadOrders() {
  const d = await api('GET', '/api/orders?active=1');
  S.orders = d.orders;
  S.offset = d.server_now - Date.now();
}

export const rates = () => ({
  service: Number(S.boot?.settings?.service_rate || 0),
  tax: Number(S.boot?.settings?.tax_rate || 0),
});

export const tableById = (id) => S.boot?.tables.find((t) => t.id === id) || null;
export const orderForTable = (id) => S.orders.find((o) => o.table_id === id) || null;
export const activeItems = (o) => o.items.filter((i) => !i.cancelled);
export const isCashier = () => S.user && (S.user.role === 'cashier' || S.user.role === 'admin');
