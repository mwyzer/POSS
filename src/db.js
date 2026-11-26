import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_PINS = { admin: '1234', cashier: '1111', waiter: '2222', kitchen: '3333' };

export function hashPin(pin, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pin), salt, 32);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

export function verifyPin(pin, saltHex, hashHex) {
  const { hash } = hashPin(pin, saltHex);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(hashHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','cashier','waiter','kitchen')),
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  pin_default INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  station TEXT NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar')),
  available INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  modifiers_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS dining_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT 'Indoor',
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('dine_in','takeaway')),
  table_id INTEGER REFERENCES dining_tables(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  note TEXT NOT NULL DEFAULT '',
  subtotal INTEGER NOT NULL DEFAULT 0,
  service INTEGER NOT NULL DEFAULT 0,
  tax INTEGER NOT NULL DEFAULT 0,
  discount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT,
  cash_received INTEGER,
  change_amount INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  day TEXT NOT NULL,
  paid_at INTEGER,
  paid_day TEXT
);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id),
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  modifiers_text TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  station TEXT NOT NULL,
  kitchen_status TEXT NOT NULL DEFAULT 'pending' CHECK (kitchen_status IN ('pending','preparing','ready','served')),
  cancelled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_paid_day ON orders(paid_day);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
`;

const mods = (arr) => JSON.stringify(arr);
const PEDAS = { name: 'Level pedas', options: ['Tidak pedas', 'Sedang', 'Pedas'] };
const SUHU = { name: 'Suhu', options: ['Es', 'Panas'] };
const GULA = { name: 'Gula', options: ['Normal', 'Kurang manis', 'Tanpa gula'] };

const SEED_MENU = [
  ['Makanan Utama', 'Nasi Goreng Spesial', 28000, 'kitchen', [PEDAS]],
  ['Makanan Utama', 'Mie Goreng', 26000, 'kitchen', [PEDAS]],
  ['Makanan Utama', 'Ayam Bakar dan Nasi', 32000, 'kitchen', [PEDAS]],
  ['Makanan Utama', 'Soto Ayam', 25000, 'kitchen', []],
  ['Minuman Kopi', 'Kopi Susu', 22000, 'bar', [SUHU, GULA]],
  ['Minuman Kopi', 'Americano', 18000, 'bar', [SUHU]],
  ['Minuman Kopi', 'Cappuccino', 24000, 'bar', [SUHU, GULA]],
  ['Minuman Non-Kopi', 'Teh Manis', 8000, 'bar', [SUHU]],
  ['Minuman Non-Kopi', 'Jeruk Peras', 14000, 'bar', [SUHU, GULA]],
  ['Minuman Non-Kopi', 'Air Mineral', 5000, 'bar', []],
  ['Camilan', 'Kentang Goreng', 18000, 'kitchen', []],
  ['Camilan', 'Pisang Goreng', 15000, 'kitchen', []],
];

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const cols = db.prepare('PRAGMA table_info(menu_items)').all().map((c) => c.name);
  if (!cols.includes('image_ver')) db.exec('ALTER TABLE menu_items ADD COLUMN image_ver INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('new','added','ready')),
    order_id INTEGER NOT NULL REFERENCES orders(id),
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    day TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_announcements_day ON announcements(day, id);`);
  seedIfEmpty(db);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function seedIfEmpty(db) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  if (n > 0) return;
  tx(db, () => {
    const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    setSetting.run('outlet_name', '[NAMA OUTLET]');
    setSetting.run('outlet_address', 'Alamat outlet (ubah di Kelola, tab Pengaturan)');
    setSetting.run('outlet_phone', '');
    setSetting.run('tax_rate', '10');
    setSetting.run('service_rate', '0');
    setSetting.run('receipt_footer', 'Terima kasih atas kunjungan Anda.');

    const addUser = db.prepare('INSERT INTO users (name, role, pin_hash, pin_salt, pin_default) VALUES (?, ?, ?, ?, 1)');
    for (const [name, role] of [['Admin Outlet', 'admin'], ['Kasir 1', 'cashier'], ['Waiter 1', 'waiter'], ['Dapur 1', 'kitchen']]) {
      const { salt, hash } = hashPin(DEFAULT_PINS[role]);
      addUser.run(name, role, hash, salt);
    }

    const catIds = new Map();
    const addCat = db.prepare('INSERT INTO categories (name, sort) VALUES (?, ?)');
    ['Makanan Utama', 'Minuman Kopi', 'Minuman Non-Kopi', 'Camilan'].forEach((name, i) => {
      catIds.set(name, Number(addCat.run(name, i).lastInsertRowid));
    });
    const addItem = db.prepare('INSERT INTO menu_items (category_id, name, price, station, modifiers_json) VALUES (?, ?, ?, ?, ?)');
    for (const [cat, name, price, station, m] of SEED_MENU) addItem.run(catIds.get(cat), name, price, station, mods(m));

    const addTable = db.prepare('INSERT INTO dining_tables (name, area) VALUES (?, ?)');
    for (let i = 1; i <= 6; i++) addTable.run(`M${i}`, 'Indoor');
    for (let i = 1; i <= 2; i++) addTable.run(`T${i}`, 'Teras');
  });
}

export function getSettings(db) {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}
