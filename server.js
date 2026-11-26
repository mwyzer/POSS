import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './src/db.js';
import { createApi, networkUrls } from './src/api.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ---------- Gemini TTS (proxy, API key tetap di server) ---------- */
const TTS_KEY = process.env.GEMINI_API_KEY || '';
const TTS_VOICE = process.env.GEMINI_VOICE || 'Kore';
const TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
const ttsCache = new Map();

// Gemini mengirim PCM 16-bit mono mentah; bungkus jadi WAV agar bisa diputar browser.
function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

async function handleTts(req, res, url, api) {
  if (!api.sessionUser(api.cookieToken(req))) return sendJson(res, 401, { error: 'Sesi berakhir. Silakan masuk lagi.' });
  if (url.pathname === '/api/tts/status') return sendJson(res, 200, { cloud: !!TTS_KEY });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Metode tidak diizinkan.' });
  if (!TTS_KEY) return sendJson(res, 503, { error: 'GEMINI_API_KEY belum diatur.' });
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 4000) return sendJson(res, 413, { error: 'Teks terlalu panjang.' }); }
  let text, lang;
  try {
    const body = JSON.parse(raw);
    text = String(body.text || '').trim().slice(0, 600);
    lang = body.lang === 'en' ? 'en' : 'id';
  } catch { return sendJson(res, 400, { error: 'Format tidak valid.' }); }
  if (!text) return sendJson(res, 400, { error: 'Teks kosong.' });
  const instruction = lang === 'en' ? 'Read this aloud in clear, friendly English' : 'Bacakan dalam bahasa Indonesia dengan jelas dan ramah';
  const cacheKey = `${lang}|${text}`;
  try {
    let audio = ttsCache.get(cacheKey);
    if (!audio) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(TTS_MODEL)}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': TTS_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${instruction}: ${text}` }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: TTS_VOICE } } },
          },
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) {
        const detail = await r.text().catch(() => '');
        console.error(`Gemini TTS gagal (${r.status}): ${detail.slice(0, 300)}`);
        return sendJson(res, 502, { error: `Gemini TTS gagal (${r.status}).` });
      }
      const part = (await r.json())?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      if (!part) return sendJson(res, 502, { error: 'Gemini tidak mengirim audio.' });
      const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType || '')?.[1]) || 24000;
      audio = pcmToWav(Buffer.from(part.inlineData.data, 'base64'), rate);
      ttsCache.set(cacheKey, audio);
      if (ttsCache.size > 100) ttsCache.delete(ttsCache.keys().next().value);
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
    res.end(audio);
  } catch (e) {
    console.error('Gemini TTS tidak terjangkau:', e.message);
    sendJson(res, 502, { error: 'Gemini tidak terjangkau. Periksa internet.' });
  }
}

export function createPosServer({ dbPath = path.join(ROOT, 'data', 'pos.db'), port = 0, host = '0.0.0.0' } = {}) {
  const db = openDb(dbPath);
  const clients = new Set();
  let actualPort = port;
  const emit = (event, payload) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) res.write(msg);
  };
  const imageDir = dbPath === ':memory:' ? undefined : path.join(path.dirname(dbPath), 'images');
  const api = createApi(db, { emit, getPort: () => actualPort, imageDir });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');

    if (url.pathname === '/api/events' && req.method === 'GET') {
      if (!api.sessionUser(api.cookieToken(req))) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Sesi berakhir. Silakan masuk lagi.' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 3000\n\n');
      res.write(`event: hello\ndata: {}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (url.pathname === '/api/tts' || url.pathname === '/api/tts/status') {
      handleTts(req, res, url, api);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      api.handle(req, res, url);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const img = /^\/menu-img\/(\d+)$/.exec(url.pathname);
    if (img) {
      fs.readFile(api.menuImagePath(img[1]), (err, data) => {
        if (err) { res.writeHead(404).end(); return; }
        const sig = data.subarray(0, 4).toString('hex');
        const type = sig.startsWith('ffd8') ? 'image/jpeg' : sig === '89504e47' ? 'image/png' : 'image/webp';
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
      return;
    }
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
    if (rel === '/') rel = '/index.html';
    const file = path.resolve(PUBLIC_DIR, '.' + rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Halaman tidak ditemukan.');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  });

  const heartbeat = setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25_000);
  heartbeat.unref();

  return {
    server,
    db,
    listen: () => new Promise((resolve) => {
      server.listen(port, host, () => {
        actualPort = server.address().port;
        resolve(actualPort);
      });
    }),
    close: () => new Promise((resolve) => {
      clearInterval(heartbeat);
      for (const res of clients) res.end();
      clients.clear();
      server.close(() => { try { db.close(); } catch {} resolve(); });
      server.closeAllConnections?.();
    }),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const app = createPosServer({ port });
  app.server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`Port ${port} sudah dipakai program lain. Tutup program itu atau jalankan dengan PORT=3001.`);
    else console.error(err);
    process.exit(1);
  });
  app.listen().then((p) => {
    console.log('\nPOS F&B berjalan.\n');
    console.log(`  Di komputer ini : http://localhost:${p}`);
    const urls = networkUrls(p);
    if (!urls.length) console.log('  Jaringan lokal  : tidak terdeteksi, sambungkan ke Wi-Fi atau LAN dulu.');
    for (const u of urls) console.log(`  ${u.virtual ? 'Adaptor virtual ' : 'HP / Tablet     '}: ${u.url}  (${u.name})`);
    console.log('\nBuka alamat HP / Tablet di browser perangkat lain yang tersambung ke jaringan yang sama.');
    console.log('Tekan Ctrl+C untuk menghentikan server.\n');
  });
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
