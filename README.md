# POS F&B (jaringan lokal)

POS untuk kafe/restoran yang berjalan di satu komputer dan dibuka dari HP, tablet, atau laptop lain di Wi-Fi yang sama. Tidak butuh internet dan tidak perlu `npm install`.

## Instalasi (Windows)

Cukup dilakukan sekali di komputer yang menjadi server (biasanya komputer kasir).

1. Salin folder `POS` ke komputer tersebut, misalnya ke `C:\POS`. Hindari folder Downloads atau Desktop yang sering dibersihkan.
2. Klik dua kali **`install.bat`**, lalu pilih **Yes** saat Windows meminta izin Administrator.
3. Ikuti jendela installer. Installer akan:
   - memeriksa Node.js dan memasang Node.js LTS lewat `winget` jika belum ada (butuh internet untuk langkah ini saja);
   - membuat file `.env` dari `.env.example`;
   - membuka port 3000 di Windows Firewall untuk jaringan Private;
   - membuat shortcut **POS FnB** di Desktop;
   - menanyakan apakah POS dijalankan otomatis saat Windows menyala (`y` untuk ya).
4. Jawab `Y` di pertanyaan terakhir untuk langsung menjalankan POS.

Jika muncul pesan *"winget tidak tersedia"*, pasang Node.js LTS secara manual dari <https://nodejs.org> (versi 22.5 atau lebih baru), lalu jalankan `install.bat` lagi. Jika Node.js baru terpasang tetapi belum terdeteksi, tutup jendela installer dan jalankan `install.bat` sekali lagi.

**Instalasi manual** (tanpa installer): pasang Node.js 22.5+, salin `.env.example` menjadi `.env`, lalu jalankan `npm start` di folder ini. Tidak perlu `npm install`.

**Memindahkan ke komputer lain:** salin seluruh folder `POS` (termasuk folder `data` yang berisi database dan foto menu), lalu jalankan `install.bat` di komputer baru.

## Menjalankan

1. Klik dua kali shortcut **POS FnB** di Desktop (atau `start-pos.bat`). Browser akan terbuka otomatis. Biarkan jendela hitam server tetap terbuka selama POS dipakai.
2. Layar akan menampilkan alamat seperti `http://192.168.1.11:3000`. Buka alamat itu di browser HP/tablet. Tombol **Koneksi LAN** di aplikasi juga menampilkan QR code.

### Jika HP tidak bisa membuka alamat
- Pastikan HP dan komputer berada di Wi-Fi yang sama, dan router tidak memakai "AP/client isolation".
- Izinkan port di Windows Firewall (PowerShell sebagai Administrator):
  `New-NetFirewallRule -DisplayName "POS FnB" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private`
- Atur jaringan Wi-Fi di Windows sebagai **Private**, bukan Public.

## Akun awal (segera ganti PIN di Kelola > Staf)
| Staf | Peran | PIN |
|---|---|---|
| Admin Outlet | Admin | 1234 |
| Kasir 1 | Kasir | 1111 |
| Waiter 1 | Waiter | 2222 |
| Dapur 1 | Dapur | 3333 |

## Fitur
- **Kasir**: menu per kategori, pencarian, pilihan tambahan (level pedas, suhu, dll.), makan di tempat atau bawa pulang.
- **Meja & Pesanan**: status meja, tambah item ke pesanan terbuka, tandai diantar, batalkan item, void.
- **Dapur**: antrean real-time per stasiun (dapur/bar), timer, notifikasi suara.
- **Pembayaran**: tunai (hitung kembalian), QRIS, debit, transfer, diskon, cetak struk.
- **Laporan** (admin): omzet harian, per metode bayar, menu terlaris, riwayat, unduh CSV.
- **Kelola** (admin): menu, kategori, meja, staf dan PIN, pajak, biaya layanan, info struk.

Semua perangkat tersinkron otomatis. Data tersimpan di `data/pos.db` (SQLite) dan foto menu di `data/images/`; salin seluruh folder `data` untuk backup.

## Suara pesanan dapur (Gemini, bahasa Indonesia)

1. Buat API key gratis di <https://aistudio.google.com/apikey>, lalu isi `GEMINI_API_KEY` di file `.env` (installer sudah membuat file ini). Suara bisa diganti lewat `GEMINI_VOICE` (misalnya `Kore`, `Puck`, `Aoede`).
2. Restart server. Suara aktif secara default; bahasa **Indonesia** atau **English** bisa dipilih di layar Dapur atau Meja (pilihan disimpan per perangkat).

Kapan suara berbunyi:

- **Ke dapur**: setiap pesanan baru dan tambahan item dibacakan di layar **Dapur** (mengikuti filter stasiun Dapur/Bar).
- **Dari dapur**: saat dapur menandai item **Siap**, perangkat kasir/waiter (layar Kasir atau Meja) membacakan "Pesanan siap diantar".
- **Putar ulang**: admin membuka **Kelola → Suara** untuk melihat riwayat pengumuman per tanggal dan menekan **▶ Putar**.

API key hanya disimpan di komputer server. Server butuh internet untuk Gemini; jika gagal, dapur otomatis memakai suara bawaan browser.

Ganti port: `set PORT=3001 && node server.js`. Jalankan tes: `npm test`.
