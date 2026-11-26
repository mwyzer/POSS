import { h, api, rupiah, dateTimeLabel, openDialog, dialogHead, field, toast, copyText } from './lib.js';
import { qrSvg } from './qr.js';
import { S, METHOD_LABEL, activeItems, tableById } from './state.js';

const $ = (id) => document.getElementById(id);

export function confirmDialog({ title, text, confirmLabel = 'Ya, lanjutkan', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('modal-confirm');
    let result = false;
    openDialog(dlg, [
      dialogHead(dlg, 'confirm-title', title),
      h('div', { class: 'dialog__body' }, h('p', {}, text)),
      h('div', { class: 'dialog__foot' },
        h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Batal'),
        h('button', { type: 'button', class: `btn ${danger ? 'btn--danger' : 'btn--primary'}`, onclick: () => { result = true; dlg.close(); } }, confirmLabel)),
    ], { onClose: () => resolve(result) });
  });
}

export function formDialog({ title, fields, submitLabel = 'Simpan', onSubmit, wide = false, note }) {
  const dlg = $('modal-form');
  const alertBox = h('div', { class: 'dialog__alert', role: 'alert', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, submitLabel);
  const form = h('form', {
    class: 'dialog__form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      alertBox.hidden = true;
      submit.disabled = true;
      try {
        await onSubmit(new FormData(form), form);
        dlg.close();
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.hidden = false;
        submit.disabled = false;
      }
    },
  },
  h('div', { class: 'dialog__body' }, note && h('p', { class: 'muted' }, note), ...fields, alertBox),
  h('div', { class: 'dialog__foot' },
    h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Batal'),
    submit));
  openDialog(dlg, [dialogHead(dlg, 'form-title', title), form], { wide });
  form.querySelector('input:not([type="checkbox"]), select, textarea')?.focus();
}

/* ---------- Struk ---------- */
export function buildReceipt(o) {
  const s = S.boot.settings;
  const row = (a, b, strong = false) => h('div', { class: 'receipt__row' }, strong ? h('strong', {}, a) : h('span', {}, a), strong ? h('strong', {}, b) : h('span', {}, b));
  const table = o.table_id ? (o.table_name || tableById(o.table_id)?.name || '') : '';
  const lines = [];
  for (const i of activeItems(o)) {
    lines.push(row(`${i.qty}x ${i.name}`, rupiah(i.price * i.qty)));
    if (i.modifiers_text) lines.push(h('div', { class: 'receipt__mods' }, i.modifiers_text));
    if (i.note) lines.push(h('div', { class: 'receipt__mods' }, `Catatan: ${i.note}`));
  }
  return h('div', { class: 'receipt' },
    h('div', { class: 'receipt__center' }, h('strong', {}, s.outlet_name), s.outlet_address && h('div', {}, s.outlet_address), s.outlet_phone && h('div', {}, s.outlet_phone)),
    h('hr', { class: 'receipt__rule' }),
    row(`No. ${o.code}`, o.type === 'dine_in' ? `Meja ${table}` : 'Bawa pulang'),
    row('Waktu', dateTimeLabel(o.paid_at || o.created_at)),
    o.created_by_name && row('Petugas', o.created_by_name),
    h('hr', { class: 'receipt__rule' }),
    ...lines,
    h('hr', { class: 'receipt__rule' }),
    row('Subtotal', rupiah(o.subtotal)),
    o.service > 0 && row('Layanan', rupiah(o.service)),
    o.tax > 0 && row('Pajak', rupiah(o.tax)),
    o.discount > 0 && row('Diskon', `-${rupiah(o.discount)}`),
    row('TOTAL', rupiah(o.total), true),
    o.payment_method && row(METHOD_LABEL[o.payment_method] || o.payment_method, rupiah(o.cash_received ?? o.total)),
    o.payment_method === 'cash' && row('Kembali', rupiah(o.change_amount || 0)),
    h('hr', { class: 'receipt__rule' }),
    h('div', { class: 'receipt__center' }, s.receipt_footer));
}

window.addEventListener('beforeprint', () => {
  const box = $('print-receipt');
  box.replaceChildren(S.receipt ? buildReceipt(S.receipt) : '');
});
window.addEventListener('afterprint', () => $('print-receipt').replaceChildren());

export function openReceipt(order) {
  const dlg = $('modal-receipt');
  S.receipt = order;
  openDialog(dlg, [
    dialogHead(dlg, 'receipt-title', `Struk No. ${order.code}`),
    h('div', { class: 'dialog__body' }, buildReceipt(order)),
    h('div', { class: 'dialog__foot' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Tutup'),
      h('button', { type: 'button', class: 'btn btn--primary', onclick: () => window.print() }, 'Cetak struk')),
  ], { onClose: () => { S.receipt = null; } });
}

/* ---------- Pembayaran ---------- */
export async function openPayment(orderId) {
  try { await S.hooks.refresh(false); } catch { /* tetap pakai data terakhir */ }
  const o = S.orders.find((x) => x.id === orderId);
  if (!o) { toast('Pesanan tidak ditemukan atau sudah dibayar.', 'error'); return; }
  if (!activeItems(o).length) { toast('Pesanan kosong, tidak bisa dibayar.', 'error'); return; }
  const gross = o.subtotal + o.service + o.tax;
  const dlg = $('modal-payment');
  let method = 'cash';

  const discountField = field({
    id: 'pay-discount', label: 'Diskon (Rp)', type: 'number', value: 0, min: 0, max: gross, step: 1, inputmode: 'numeric',
    hint: 'Isi 0 jika tidak ada diskon.', error: `Diskon harus bilangan antara 0 dan ${rupiah(gross)}.`,
  });
  const discountEl = discountField.querySelector('input');
  const cashField = field({
    id: 'pay-cash', label: 'Uang diterima (Rp)', type: 'number', value: '', min: gross, step: 1, inputmode: 'numeric', required: true,
    error: 'Uang diterima kurang dari total tagihan.',
  });
  const cashEl = cashField.querySelector('input');
  const discountLine = h('dd', { class: 'num' }, rupiah(0));
  const totalLine = h('dd', { class: 'num' }, rupiah(gross));
  const changeLabel = h('span', {}, 'Kembalian');
  const changeVal = h('span', { class: 'num' }, rupiah(0));
  const changeBox = h('div', { class: 'change-box', 'data-short': 'false' }, changeLabel, changeVal);
  const presets = h('div', { class: 'row' });
  const cashBlock = h('div', { class: 'stack' }, cashField, presets, changeBox);
  const alertBox = h('div', { class: 'dialog__alert', role: 'alert', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn--primary btn--lg' }, 'Konfirmasi bayar');

  const discount = () => Math.min(gross, Math.max(0, Math.floor(Number(discountEl.value) || 0)));
  const total = () => gross - discount();

  function update() {
    const t = total();
    discountLine.textContent = `-${rupiah(discount())}`;
    totalLine.textContent = rupiah(t);
    cashEl.min = String(t);
    cashEl.required = method === 'cash';
    cashBlock.hidden = method !== 'cash';
    const given = Math.floor(Number(cashEl.value) || 0);
    const short = method === 'cash' && given < t;
    changeBox.dataset.short = String(short && cashEl.value !== '');
    changeLabel.textContent = short && cashEl.value !== '' ? 'Kurang' : 'Kembalian';
    changeVal.textContent = rupiah(short ? t - given : given - t);
    if (cashEl.value === '' || !short) changeVal.textContent = rupiah(cashEl.value === '' ? 0 : given - t);
    submit.disabled = method === 'cash' && short;
    const ups = [...new Set([Math.ceil(t / 10000) * 10000, Math.ceil(t / 50000) * 50000, Math.ceil(t / 100000) * 100000])].filter((v) => v >= t);
    presets.replaceChildren(
      h('button', { type: 'button', class: 'btn', onclick: () => { cashEl.value = String(t); update(); } }, 'Uang pas'),
      ...ups.filter((v) => v !== t).map((v) => h('button', { type: 'button', class: 'btn', onclick: () => { cashEl.value = String(v); update(); } }, rupiah(v))));
  }
  discountEl.addEventListener('input', update);
  cashEl.addEventListener('input', update);

  const methods = h('fieldset', { class: 'field' },
    h('legend', { class: 'label' }, 'Metode bayar'),
    h('div', { class: 'choice-group' }, Object.entries(METHOD_LABEL).map(([key, label]) =>
      h('label', { class: 'choice' },
        h('input', { type: 'radio', name: 'pay-method', value: key, checked: key === 'cash', onchange: () => { method = key; update(); } }),
        label))));

  const form = h('form', {
    class: 'dialog__form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      alertBox.hidden = true;
      submit.disabled = true;
      try {
        const body = { payment_method: method, discount_amount: discount() };
        if (method === 'cash') body.cash_received = Math.floor(Number(cashEl.value));
        const { order } = await api('POST', `/api/orders/${o.id}/pay`, body);
        dlg.close();
        toast(`Pembayaran lunas untuk pesanan ${order.code}.`);
        await S.hooks.afterPaid(order);
        openReceipt(order);
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.hidden = false;
        submit.disabled = false;
      }
    },
  },
  h('div', { class: 'dialog__body' },
    h('p', { class: 'muted' }, o.type === 'dine_in' ? `Meja ${o.table_name || ''}, pesanan No. ${o.code}` : `Bawa pulang, pesanan No. ${o.code}`),
    h('dl', { class: 'totals' },
      h('div', {}, h('dt', {}, 'Subtotal'), h('dd', { class: 'num' }, rupiah(o.subtotal))),
      o.service > 0 && h('div', {}, h('dt', {}, 'Layanan'), h('dd', { class: 'num' }, rupiah(o.service))),
      o.tax > 0 && h('div', {}, h('dt', {}, 'Pajak'), h('dd', { class: 'num' }, rupiah(o.tax))),
      h('div', {}, h('dt', {}, 'Diskon'), discountLine),
      h('div', { class: 'grand' }, h('dt', {}, 'Total'), totalLine)),
    discountField, methods, cashBlock, alertBox),
  h('div', { class: 'dialog__foot' },
    h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Batal'),
    submit));

  openDialog(dlg, [dialogHead(dlg, 'payment-title', 'Pembayaran'), form]);
  update();
  cashEl.focus();
}

/* ---------- Koneksi LAN ---------- */
export async function openLan() {
  const dlg = $('modal-lan');
  const body = h('div', { class: 'dialog__body' }, h('div', { class: 'state' }, h('div', { class: 'spinner', role: 'status', 'aria-label': 'Memuat' }), h('p', { class: 'state__text' }, 'Memuat alamat jaringan...')));
  openDialog(dlg, [dialogHead(dlg, 'lan-title', 'Buka dari HP atau tablet'), body, h('div', { class: 'dialog__foot' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Tutup'))]);
  try {
    const info = await api('GET', '/api/network-info');
    if (!info.urls.length) {
      body.replaceChildren(h('div', { class: 'state state--error' },
        h('p', { class: 'state__title' }, 'Jaringan lokal belum terdeteksi'),
        h('p', { class: 'state__text' }, 'Komputer server belum tersambung ke Wi-Fi atau kabel LAN. Sambungkan dulu, lalu buka jendela ini lagi.')));
      return;
    }
    const qrBox = h('div', { class: 'qr-box' });
    const show = (url) => {
      qrBox.innerHTML = qrSvg(url, { scale: 6, label: `Kode QR untuk ${url.replace(/[^\w:./-]/g, '')}` });
      qrBox.append(h('p', { class: 'muted', style: 'color:#333' }, `Pindai untuk membuka ${url}`));
    };
    show(info.primary);
    const items = info.urls.map((u) => h('div', { class: 'url-item' },
      h('code', {}, u.url),
      h('span', { class: 'muted' }, u.virtual ? `${u.name} (adaptor virtual, biasanya bukan jalur untuk HP)` : `${u.name} (disarankan)`),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: async () => toast(await copyText(u.url) ? 'Alamat disalin.' : 'Gagal menyalin. Salin manual dari tulisan alamat.', 'ok') }, 'Salin alamat'),
        h('button', { type: 'button', class: 'btn', onclick: () => show(u.url) }, 'Tampilkan QR'))));
    body.replaceChildren(
      h('p', {}, 'Pastikan HP atau tablet tersambung ke Wi-Fi atau jaringan yang sama dengan komputer server, lalu buka salah satu alamat ini di browser.'),
      h('div', { class: 'url-list' }, items),
      qrBox,
      h('p', { class: 'muted' }, `Jika alamat tidak bisa dibuka, izinkan port ${info.port} di Windows Firewall (lihat README) dan pastikan Wi-Fi tidak memakai mode isolasi perangkat.`));
  } catch (err) {
    body.replaceChildren(h('div', { class: 'state state--error' },
      h('p', { class: 'state__title' }, 'Alamat jaringan gagal dimuat'),
      h('p', { class: 'state__text' }, err.message),
      h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); openLan(); } }, 'Coba lagi')));
  }
}
