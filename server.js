// server.js - Video to Prompt + MV + Palette + Video provider (default: Vidgen) + SQLite Library
// Konfigurasi vendor lewat .env (lihat .env.example). Default = perilaku lama (vidgen + gemini).
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Parser .env mini (tanpa dependency). Tidak menimpa env yang sudah di-set shell.
(() => {
  const envFile = path.join(__dirname, '.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || /^\s*#/.test(line)) continue;
    if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const upload = multer({ dest: 'uploads/' });
const GEMINI_BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const VIDEO_PROVIDER = process.env.VIDEO_PROVIDER || 'vidgen';
const VIDEO_BASE = process.env.VIDEO_BASE || '';
const VIDEO_MODEL = process.env.VIDEO_MODEL || '';
const VIDEO_PUBLIC_BASE = process.env.VIDEO_PUBLIC_BASE || '';
const { getProvider, PROVIDERS, refLabel, faceRefLine, bgRefLine, toProviderStyle } = require('./providers');
const videoProvider = getProvider(VIDEO_PROVIDER);
const videoBase = VIDEO_BASE || videoProvider.defaultBase;
const videoModel = VIDEO_MODEL || videoProvider.defaultModel;
const videoPublicBase = VIDEO_PUBLIC_BASE || videoProvider.defaultPublicBase;
// Gaya token referensi di prompt: 'ref' (Ref 1) atau 'image' (image 1). Kosong = ikut provider.
const VIDEO_REF_STYLE = process.env.VIDEO_REF_STYLE || videoProvider.defaultRefStyle || 'ref';
const REF_STYLE = VIDEO_REF_STYLE === 'image' ? 'image' : 'ref';
// Background dipakai sebagai frame pertama (00:00) di prompt. Matikan dengan VIDEO_BG_AS_START_FRAME=off.
const BG_AS_START_FRAME = String(process.env.VIDEO_BG_AS_START_FRAME || 'on').toLowerCase() !== 'off';
const BG_OPTS = { startFrame: BG_AS_START_FRAME };
// Resolusi default per provider (nexabot 1080, vidgen 720p). Override: VIDEO_RESOLUTION=720|1080.
const VIDEO_RESOLUTION = String(process.env.VIDEO_RESOLUTION || videoProvider.defaultResolution || '').trim();

// ===== SQLite Character Library =====
let db = null;
try {
  const Database = require('better-sqlite3');
  db = new Database(path.join(__dirname, 'characters.db'));
  db.exec(`CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    gender TEXT,
    type TEXT,
    remark TEXT,
    assetId TEXT,
    assetUrl TEXT,
    base64 TEXT,
    thumbnail TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migrasi kalau tabel lama belum ada kolom type / remark / thumbnail / unique name
  try { db.exec(`ALTER TABLE characters ADD COLUMN type TEXT`); } catch(e){}
  try { db.exec(`ALTER TABLE characters ADD COLUMN remark TEXT`); } catch(e){}
  try { db.exec(`ALTER TABLE characters ADD COLUMN thumbnail TEXT`); } catch(e){}
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_characters_name_unique ON characters(name)`); } catch(e){}

  db.exec(`CREATE TABLE IF NOT EXISTS dramas (
    id TEXT PRIMARY KEY,
    title TEXT,
    description TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS backgrounds (
    id TEXT PRIMARY KEY,
    name TEXT UNIQUE,
    drama_id TEXT,
    assetId TEXT,
    assetUrl TEXT,
    base64 TEXT,
    thumbnail TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS episodes (
    id TEXT PRIMARY KEY,
    drama_id TEXT REFERENCES dramas(id),
    season TEXT,
    episode_number TEXT,
    title TEXT,
    synopsis TEXT,
    prompt_clip1 TEXT,
    prompt_clip2 TEXT,
    duration TEXT,
    characters TEXT,
    background_id TEXT
  )`);
  try { db.exec(`ALTER TABLE episodes ADD COLUMN background_id TEXT`); } catch(e){}
  console.log('SQLite characters.db siap (characters, dramas, episodes)');
} catch(e) {
  console.log('SQLite gagal, pakai memory saja:', e.message);
  db = null;
}

let lastGeminiTruncated = false;
async function callGemini(apiKey, prompt, images=[], maxTokens=1200) {
  const parts = [{ text: prompt }];
  // Terima string base64 (lama) atau {data, mimeType, label} (baru).
  // `label` jadi teks penanda sebelum gambarnya, biar Gemini bisa bedain
  // frame video vs character sheet. Tanpa b64 = cuma teks penanda.
  for (const img of images) {
    if (!img) continue;
    const b64 = typeof img === 'string' ? img : img.data;
    const mimeType = typeof img === 'string' ? 'image/jpeg' : (img.mimeType || 'image/jpeg');
    const label = typeof img === 'string' ? null : img.label;
    if (label) parts.push({ text: label });
    if (b64) parts.push({ inlineData: { mimeType, data: b64 } });
  }
  const res = await fetch(`${GEMINI_BASE}/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.5 }
    })
  });
  const data = await res.json();
  // SEMUA error di-throw, jangan di-return jadi text. Biar frontend bisa pindah key.
  if (data.error) {
    const msg = data.error.message || JSON.stringify(data.error);
    if (msg.toLowerCase().includes('rate limit') || String(data.error.code) === '429') {
      throw new Error('RATE_LIMIT: ' + msg);
    }
    if (msg.includes('API key not valid') || String(data.error.code) === '401' || data.error.status === 'UNAUTHENTICATED') {
      throw new Error('API key not valid: ' + msg);
    }
    throw new Error(msg);
  }
  // Flag: output Gemini kepotong karena batas token (dipakai buat warning di UI).
  lastGeminiTruncated = data.candidates?.[0]?.finishReason === 'MAX_TOKENS';
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

// ===== Aturan suara: SATU-SATUNYA, cuma lihat gambar. Manusia atau bukan. =====
const VOICE_RULE = `VOICE RULE (decide per character, ONLY from the character sheet image provided in this request):
- If the character in the image is a HUMAN: allowed to speak, max 5-6 words, format: says in Indonesian: "..."
- If the character in the image is NOT a human (ANY non-human: snake, cat, any animal, creature, robot, object): NEVER use says. NEVER use dialog. NEVER use "says in Indonesian". Use ONLY the sound that species makes, matching the image. Examples: snake = [hiss], cat = [miaw], dog = [guk], bird = [chirp].
Decide human or not from the image ALONE. Never from the name, never from gender, never from any metadata.`;

// Ambil gambar character sheet dari SQLite berdasarkan nama, buat dikirim ke Gemini.
function getCharacterImages(names) {
  if (!db) return [];
  try {
    const stmt = db.prepare('SELECT name, base64, thumbnail FROM characters WHERE name = ? LIMIT 1');
    const out = [];
    for (const n of (names || [])) {
      if (!n) continue;
      const row = stmt.get(n);
      // Pakai yang full (base64). Thumbnail 150px terlalu kecil buat Gemini baca spesies.
      const b64 = (row && row.base64) || (row && row.thumbnail) || '';
      if (b64) out.push({ data: b64, mimeType: 'image/jpeg', name: row.name });
    }
    return out;
  } catch(e) {
    console.log('Gagal ambil gambar karakter:', e.message);
    return [];
  }
}

app.post('/api/analyze-frames', async (req, res) => {
  try {
    const { geminiApiKey, frames, characters } = req.body; // <-- characters-nya diambil di sini, biar gak undefined
    if (!geminiApiKey) return res.status(400).json({ error: 'Gemini API Key wajib' });
    const charList = (characters||[]).map(c=>c.name).filter(Boolean).join(', ') || 'karakter dari character sheet';
    const charImages = getCharacterImages((characters||[]).map(c=>c.name));
    const prompt = `Analisis frames video ini. Video ini CUMA referensi gerakan / aksi / kamera / transisi. JANGAN pakai nama / wujud yang ada di video.
Yang main di SEMUA scene, Scene 1 DAN Scene 2, HANYA karakter dari character sheet ini: ${charList}.
DILARANG pakai nama yang ada di video kalau nama itu tidak ada di character sheet. Kalau video-nya Kams tapi character sheet-nya Zaku, maka Scene 1 DAN Scene 2 HARUS Zaku, bukan Kams. Jangan bikin Scene 1 Kams, Scene 2 Zaku. Semua Zaku.
Buat 2 scene, tiap scene 3x5 detik.
Format per scene: Scene 1 (0-15s): [5s 1] Deskripsi + transisi (8-10 kata) ...
JANGAN terlalu literal. Pakai visual sinematik + metafora, bukan CCTV. Aksi utamanya tetep sama kayak di video, yang diganti cuma SIAPA yang ngelakuinnya.
${VOICE_RULE}
Akhiri tiap scene dengan: No music, no voice-over, no text, no subtitles, no watermark, no logo.`;
    // Frames video dulu, lalu character sheet. Keduanya dikasih penanda teks biar Gemini
    // gak ketuker antara frame video (referensi gerakan) dan gambar karakter (penentu spesies).
    const allImages = [
      { data: null, label: `=== ${(frames||[]).length} FRAME VIDEO (referensi gerakan/camera SAJA, bukan penentu siapa yang main) ===` },
      ...(frames||[]).map(b64 => ({ data: b64, mimeType: 'image/jpeg' })),
      { data: null, label: `=== CHARACTER SHEET (INI penentu siapa yang main & suaranya) ===` },
      ...charImages.map(c => ({ data: c.data, mimeType: c.mimeType, label: `character sheet: ${c.name}` }))
    ];
    const text = await callGemini(geminiApiKey, prompt, allImages);
    res.json({ text });
  } catch(e){ 
    if (String(e.message).includes('RATE_LIMIT')) return res.status(429).json({ error: e.message });
    if (String(e.message).includes('API key not valid')) return res.status(401).json({ error: e.message });
    res.status(500).json({ error: e.message });   
  }
});

app.post('/api/make-palette', async (req, res) => {
  try {
    const { geminiApiKey, songData, lyrics, characters } = req.body;
    if (!geminiApiKey) return res.status(400).json({ error: 'Gemini API Key wajib' });
    const charImages = getCharacterImages((characters||[]).map(c=>c.name));
    const prompt = `Buat color palette untuk lagu ini. Song data: ${songData||''}. Lyrics (cuplikan): ${(lyrics||'').slice(0,500)}.
Balas HANYA JSON: {"palette": ["#HEX1","#HEX2","#HEX3","#HEX4","#HEX5"], "reason": "1 kalimat"}.
Palette harus sesuai mood lagu, bukan default. 5 warna HEX.
${VOICE_RULE}`;
    const text = await callGemini(geminiApiKey, prompt, charImages);
    const m = text.match(/\{[\s\S]*\}/);
    res.json(m ? JSON.parse(m[0]) : { palette: ['#FF1D8E','#FF6B1A','#00F0FF','#1B143F','#FFD600'], reason: 'Fallback' });
  } catch(e){ 
    if (String(e.message).includes('RATE_LIMIT')) return res.status(429).json({ error: e.message });
    if (String(e.message).includes('API key not valid')) return res.status(401).json({ error: e.message });
    res.status(500).json({ error: e.message }); 
}
});

app.post('/api/make-mv', async (req, res) => {
  try {
    const { geminiApiKey, lyrics, characters, perspective, relationship, songData, palette } = req.body;
    if (!geminiApiKey) return res.status(400).json({ error: 'Gemini API Key wajib' });
    const charList = (characters||[]).map(c=>c.name).filter(Boolean).join(', ') || '1 karakter';
    const charImages = getCharacterImages((characters||[]).map(c=>c.name));
    const paletteLine = palette && palette.length ? `Color grading: [${palette.join(', ')}], consistent color grading across all scenes, do not change palette.` : '';
    const prompt = `Write the entire MV prompt in English. Visual descriptions in English. Dialog (if any) stays in Indonesian.
Buat MV prompt untuk lagu ini.
Karakter: ${charList}. Perspektif: ${perspective||''}. Relationship: ${relationship||''}.
Song data: ${songData||''}.
Lyrics: ${lyrics}
${paletteLine}
${VOICE_RULE}
Aturan: 2 scene, tiap scene 3x5 detik. Tiap 5s: 1-2 aksi utama + breathing pause + transisi 8-10 kata, max 1 Fade per scene.
Jangan terlalu literal dari lirik, pakai metafora sinematik. Jangan kunci metafora ke kesepian / kursi kosong / kopi dingin / dll.
Akhiri tiap scene dengan: No music, no voice-over, no text, no subtitles, no watermark, no logo.
Jangan hardcode nama karakter / jumlah karakter / gender / emosi / palet di template.`;
    let text = await callGemini(geminiApiKey, prompt, charImages);

    // Cuma 1 tambalan, yang paling aman: kalau ada Scene 2, tempel palet ke Scene 1 juga. Kalau gak ada Scene 2, biarin apa adanya, jangan dihapus, jangan di-retry
    if (palette && palette.length && text.includes('Scene 2') && !text.split(/Scene 2/i)[0].includes('Color grading')) {
      const parts = text.split(/(?=Scene 2)/i);
      const line = `\n\nColor grading: [${palette.join(', ')}], consistent color grading across all scenes, do not change palette.`;
      text = parts[0].trim() + line + `\n\n---\n\n` + parts.slice(1).join('').trim();
    }
    res.json({ text, palette: palette||[] });
  } catch(e){ 
    if (String(e.message).includes('RATE_LIMIT')) return res.status(429).json({ error: e.message });
    if (String(e.message).includes('API key not valid')) return res.status(401).json({ error: e.message });
    res.status(500).json({ error: e.message }); }
});

// MV per-scene, biar Gemini gak lemot + gak kepotong
app.post('/api/make-mv-scene', async (req, res) => {
  try {
    const { geminiApiKey, lyrics, characters, perspective, relationship, palette, scene } = req.body;
    if (!geminiApiKey) return res.status(400).json({ error: 'Gemini API Key wajib' });
    const charList = (characters||[]).map(c=>c.name).filter(Boolean).join(', ') || '1 karakter';
    const paletteLine = palette && palette.length ? `Color grading: [${palette.join(', ')}], consistent color grading across all scenes, do not change palette.` : '';

    const isScene1 = scene === 1;
    const charImages = getCharacterImages((characters||[]).map(c=>c.name));
    const prompt = `Write MV prompt in English, dialog in Indonesian.
Characters: ${charList}. Perspective: ${perspective||''}. Relationship: ${relationship||''}.
Lyrics (short): ${(lyrics||'').slice(0,800)}
${paletteLine}
${VOICE_RULE}
Rules: ONLY 1 scene, ${isScene1 ? 'Scene 1, time 00:00-00:15' : 'Scene 2, time 00:15-00:30, continuation from Scene 1'}. 3x5s only. Each 5s: 1 action + breathing pause + transition 8-10 words, max 1 Fade.
ALL Visual + Breathing + Transition MUST be in English. NEVER write Transition in Indonesian. Do NOT write Dialog: "..." or Transition in Indonesian.
Format:
${isScene1 ? 'Scene 1' : 'Scene 2'}
${isScene1 ? '[00:00-00:05] Visual: ... Breathing: ... Transition: ...\n[00:05-00:10] ...\n[00:10-00:15] ...' : '[00:15-00:20] Visual: ... Breathing: ... Transition: ...\n[00:20-00:25] ...\n[00:25-00:30] ...'}
No music, no voice-over, no text, no subtitles, no watermark, no logo.
Do not be too literal from lyrics.`;

    let text = await callGemini(geminiApiKey, prompt, charImages);
    // Server yang tempel palet, jangan percaya Gemini. Kalau belum ada, tempel. Kalau udah ada, biarin.
    if (palette && palette.length && !text.includes('Color grading')) {
      text = text.trim() + `\n\nColor grading: [${palette.join(', ')}], consistent color grading across all scenes, do not change palette.`;
    }
    res.json({ text, palette: palette||[] });
  } catch(e){ 
    if (String(e.message).includes('RATE_LIMIT')) return res.status(429).json({ error: e.message });
    if (String(e.message).includes('RATE_LIMIT')) return res.status(429).json({ error: e.message });
    if (String(e.message).includes('API key not valid')) return res.status(401).json({ error: e.message });
    res.status(500).json({ error: e.message }); 
  }
});

// ===== VIDEO PROVIDER (vendor-agnostik; detail vendor di providers.js) =====
// Route lama /api/vidgen/* dipertahankan supaya frontend lama tetap jalan.
const providerInfo = (req, res) => res.json({
  provider: VIDEO_PROVIDER,
  model: videoModel,
  base: videoBase,
  providers: Object.keys(PROVIDERS),
  refStyle: REF_STYLE,
  bgAsStartFrame: BG_AS_START_FRAME,
  resolution: VIDEO_RESOLUTION || (videoProvider.defaultResolution || null),
  capabilities: { upload: videoProvider.canUpload !== false, inlineMedia: !!videoProvider.needsInlineMedia }
});
app.get('/api/video/provider', providerInfo);
app.get('/api/vidgen/provider', providerInfo);

// Cache hasil video di disk (vendor seperti nexabot menghapus file 30 menit setelah selesai).
const MEDIA_DIR = path.join(__dirname, 'uploads');
const mediaCache = new Map(); // jobId -> { file, at }
function cacheFileName(jobId) {
  return `vid_${String(jobId).replace(/[^A-Za-z0-9_-]/g, '_')}.mp4`;
}
async function downloadToCache(jobId, url, key) {
  const hit = mediaCache.get(jobId);
  if (hit && fs.existsSync(hit.file)) return `/uploads/${path.basename(hit.file)}`;
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const headers = {};
  if (key) {
    // Vendor bisa minta x-api-key (nexabot) atau Bearer (vidgen).
    headers['x-api-key'] = key;
    headers.Authorization = `Bearer ${key}`;
  }
  const r = await fetch(url, { headers, redirect: 'follow' });
  if (!r.ok) throw new Error(`Gagal mengunduh hasil (${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) throw new Error('Hasil kosong');
  const file = path.join(MEDIA_DIR, cacheFileName(jobId));
  fs.writeFileSync(file, buf);
  mediaCache.set(jobId, { file, at: Date.now() });
  return `/uploads/${path.basename(file)}`;
}
// Bagikan folder uploads (sebelumnya tidak pernah dipakai).
app.use('/uploads', express.static(MEDIA_DIR, { maxAge: '1h' }));

// Kalau provider mengirim media inline (tanpa assetId), lengkapi base64-nya dari SQLite.
// Resolusi berlapis: id DB -> name -> kolom assetId (assetId beda namespace dengan id!).
function lookupMediaRow(r) {
  if (!db) return null;
  const isBg = r.kind === 'background' || r.backgroundId || r.bgId;
  const table = isBg ? 'backgrounds' : 'characters';
  const key = (v) => (v === undefined || v === null ? '' : String(v).trim());
  const queries = [];
  if (key(r.id)) queries.push([`SELECT base64, thumbnail, name FROM ${table} WHERE id = ? LIMIT 1`, key(r.id)]);
  if (key(r.name)) queries.push([`SELECT base64, thumbnail, name FROM ${table} WHERE name = ? LIMIT 1`, key(r.name)]);
  const assetKey = key(r.assetId);
  if (assetKey) queries.push([`SELECT base64, thumbnail, name FROM ${table} WHERE assetId = ? LIMIT 1`, assetKey]);
  for (const [sql, val] of queries) {
    try {
      const row = db.prepare(sql).get(val);
      if (row) return row;
    } catch (e) { /* lanjut ke kandidat berikutnya */ }
  }
  return null;
}
function inlineRefData(refs) {
  return (refs || []).map(r => {
    if (typeof r === 'string') r = { assetId: r };
    if (r.dataUri || r.base64) return r;
    const row = lookupMediaRow(r);
    const b64 = row && (row.base64 || row.thumbnail);
    return { ...r, name: r.name || (row && row.name) || undefined, base64: b64 || undefined };
  });
}

app.post('/api/vidgen/upload', async (req, res) => {
  try {
    const { vidgenApiKey, videoApiKey, file } = req.body;
    const key = vidgenApiKey || videoApiKey;
    if (!key) return res.status(400).json({ error: 'Video API Key wajib diisi' });
    if (!file?.base64) return res.status(400).json({ error: 'File base64 wajib' });
    const out = await videoProvider.upload({ key, base64: file.base64, mimeType: file.mimeType, model: videoModel, base: videoBase });
    console.log('Video upload:', VIDEO_PROVIDER, out.assetId, JSON.stringify(out.raw || {}).slice(0, 300));
    // Bentuk respons lama (frontend membaca asset.id/asset.file_url atau id/file_url).
    res.json({ asset: { id: out.assetId, file_url: out.assetUrl, url: out.assetUrl }, id: out.assetId, file_url: out.assetUrl, url: out.assetUrl, provider: VIDEO_PROVIDER, raw: out.raw });
  } catch(e){ console.error(e); res.status(e.status || 500).json({ error: e.message, detail: e.detail }); }
});

app.post('/api/vidgen/generate', async (req, res) => {
  try {
    const { vidgenApiKey, videoApiKey, prompt, references, duration, ratio, resolution } = req.body;
    const key = vidgenApiKey || videoApiKey;
    if (!key) return res.status(400).json({ error: 'Video API Key wajib' });
    // SATU template: frontend sudah bangun prompt final. Server tidak menempel prefix apa pun.
    const bgIdx = (() => {
      const arr = Array.isArray(references) ? references : [];
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i] && arr[i].kind === 'background') return i + 1;
      return null;
    })();
    const finalPrompt = toProviderStyle(prompt || '', REF_STYLE, bgIdx, BG_OPTS);
    console.log('Video generate prompt:', finalPrompt.slice(0, 500));
    // Provider tanpa /upload (mis. nexabot) butuh base64: dilengkapi dari SQLite di sini.
    const refsToSend = videoProvider.needsInlineMedia ? inlineRefData(references) : references;
    if (videoProvider.needsInlineMedia) {
      const missing = (refsToSend || []).filter(r => !r.base64 && !r.dataUri);
      console.log('Video inline media:', refsToSend.length - missing.length, '/', refsToSend.length, 'referensi');
      if (missing.length) {
        const names = missing.map(r => r.name || r.id || r.assetId || '?').join(', ');
        return res.status(400).json({
          error: `Gambar referensi tidak ditemukan untuk: ${names}. Buka Library dan pastikan gambar/character sheet ada (atau upload ulang asetnya).`
        });
      }
    }
    const out = await videoProvider.generate({
      key, base: videoBase, model: videoModel, publicBase: videoPublicBase,
      prompt: finalPrompt, references: refsToSend, duration, ratio, resolution,
      defaultResolution: VIDEO_RESOLUTION
    });
    if (!out.jobId) return res.status(502).json({ error: 'Provider tidak mengembalikan jobId', detail: out.raw });
    res.json({ jobId: out.jobId, status: out.status, provider: VIDEO_PROVIDER, raw: out.raw });
  } catch(e){ console.error(e); res.status(e.status || 500).json({ error: e.message, detail: e.detail }); }
});

app.get('/api/vidgen/jobs/:id', async (req, res) => {
  try {
    const key = req.query.vidgenApiKey || req.query.videoApiKey || req.headers['x-vidgen-key'] || req.headers['x-video-key'];
    if (!key) return res.status(400).json({ error: 'Video API Key wajib' });
    const out = await videoProvider.job({ key, base: videoBase, jobId: req.params.id });
    // 'succeeded' | 'running' | 'failed' (dinormalisasi adapter, bentuk vendor apa pun).
    // Hasil berupa endpoint download vendor (mis. nexabot) -> cache ke /uploads supaya tidak kedaluwarsa.
    let resultUrl = out.resultUrl;
    if (resultUrl && out.cacheRequired) {
      resultUrl = await downloadToCache(req.params.id, resultUrl, key);
    }
    res.json({ status: out.status, resultUrl, errorMessage: out.errorMessage, progress: out.progress || null, provider: VIDEO_PROVIDER, raw: out.raw });
  } catch(e){ res.status(e.status || 500).json({ error: e.message }); }
});

// ===== CHARACTER LIBRARY (SQLite) =====
app.get('/api/characters', (req, res) => {
  try {
    if (!db) return res.json({ characters: [] });
    // List doang, JANGAN kirim base64 full, biar enteng. Base64 cuma dikirim pas GET /:id aja
    const rows = db.prepare('SELECT id, name, gender, type, remark, assetId, assetUrl, thumbnail, created_at FROM characters ORDER BY created_at DESC').all();
    // Potong thumbnail yang kegedean kalau ada yang ke-save full dulu
    rows.forEach(r => { if (r.thumbnail && r.thumbnail.length > 30000) r.thumbnail = ''; });
    res.json({ characters: rows });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.post('/api/characters', (req, res) => {
  try {
    const { name, gender, type, remark, assetId, assetUrl, base64, thumbnail } = req.body;
    if (!name) return res.status(400).json({ error: 'Nama wajib' });
    if (!db) return res.json({ ok: true, id: Date.now() });
    const existing = db.prepare('SELECT * FROM characters WHERE name = ?').get(name);
    if (existing) {
      const nextGender = (gender !== undefined) ? (gender || '') : (existing.gender || '');
      const nextType = (type !== undefined) ? (type || '') : (existing.type || '');
      const nextRemark = (remark !== undefined) ? (remark || '') : (existing.remark || '');
      const hasNewImg = typeof base64 === 'string' && base64.length > 0;
      const nextBase64 = hasNewImg ? base64 : (existing.base64 || '');
      const nextThumb = (typeof thumbnail === 'string' && thumbnail.length > 0) ? thumbnail : (hasNewImg ? '' : (existing.thumbnail || ''));
      const nextAssetId = (assetId !== undefined) ? (assetId || '') : (hasNewImg && base64 !== existing.base64 ? '' : (existing.assetId || ''));
      const nextAssetUrl = (assetUrl !== undefined) ? (assetUrl || '') : (hasNewImg && base64 !== existing.base64 ? '' : (existing.assetUrl || ''));
      db.prepare('UPDATE characters SET gender=?, type=?, remark=?, assetId=?, assetUrl=?, base64=?, thumbnail=? WHERE id=?').run(
        nextGender, nextType, nextRemark, nextAssetId, nextAssetUrl, nextBase64, nextThumb, existing.id
      );
      return res.json({ ok: true, id: existing.id, updated: true });
    }
    const info = db.prepare('INSERT INTO characters (name, gender, type, remark, assetId, assetUrl, base64, thumbnail) VALUES (?,?,?,?,?,?,?,?)').run(
      name, gender||'', type||'', remark||'', assetId||'', assetUrl||'', base64||'', thumbnail||''
    );
    res.json({ ok: true, id: info.lastInsertRowid });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/characters/:id', (req, res) => {
  try {
    if (!db) return res.status(404).json({ error: 'DB tidak ada' });
    const row = db.prepare('SELECT * FROM characters WHERE id=?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Tidak ketemu' });
    res.json({ character: row });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.delete('/api/characters/:id', (req, res) => {
  try {
    if (db) db.prepare('DELETE FROM characters WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

// ===== DRAMA BUILDER (SQLite + Gemini, non-locked TEXT schema) =====
function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

// Pecah list characters (string koma "1,2" / "pak_arya,dimas" atau array) lalu cari satu-satu di tabel characters.
function resolveDramaCharacters(charsInput) {
  if (!db) return [];
  const rawList = Array.isArray(charsInput)
    ? charsInput.map(c => (typeof c === 'object' && c !== null) ? (c.id ?? c.name ?? '') : String(c || ''))
    : String(charsInput || '').split(',');
  const tokens = rawList.map(s => String(s || '').trim()).filter(Boolean);
  const byToken = db.prepare(`
    SELECT id, name, gender, type, remark, assetId, assetUrl, thumbnail, base64
    FROM characters
    WHERE CAST(id AS TEXT) = ? OR LOWER(name) = LOWER(?) OR LOWER(REPLACE(name, ' ', '_')) = LOWER(?)
    LIMIT 1
  `);
  const out = [];
  const seen = new Set();
  for (const tok of tokens) {
    const row = byToken.get(tok, tok, tok);
    if (row && !seen.has(String(row.id))) {
      seen.add(String(row.id));
      out.push(row);
    }
  }
  return out;
}

function buildVoiceLockLines(chars) {
  return (chars || [])
    .filter(c => c && c.remark && c.remark.trim())
    .map(c => {
      // Label HARUS nama karakter aktif, bukan archetype/tipenya.
      let body = c.remark.trim().replace(/^voice\s*:\s*/i, '');
      const first = body.split(',')[0].trim();
      if (first && first.toLowerCase() !== String(c.name).toLowerCase()) {
        // Buang segmen pertama yang berupa archetype ("Anak Kuliahan, Indonesian male, ...").
        body = body.replace(/^[^,]*,?\s*/, '');
      }
      const out = `Voice: ${c.name}, ${body}`.replace(/\.+$/, '').trim();
      return /same voice style every time/i.test(out) ? out : `${out}. Same voice style every time.`;
    });
}

app.get('/api/dramas', (req, res) => {
  try {
    if (!db) return res.json({ dramas: [] });
    const rows = db.prepare('SELECT id, title, description FROM dramas ORDER BY rowid ASC').all();
    res.json({ dramas: rows });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.post('/api/dramas', (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'DB tidak tersedia' });
    const title = String(req.body.title || '').trim();
    const description = String(req.body.description || '').trim();
    if (!title) return res.status(400).json({ error: 'Judul drama wajib' });
    const id = req.body.id ? String(req.body.id) : makeId('drama');
    const existing = db.prepare('SELECT id FROM dramas WHERE id = ?').get(id);
    if (existing) {
      db.prepare('UPDATE dramas SET title = ?, description = ? WHERE id = ?').run(title, description, id);
    } else {
      db.prepare('INSERT INTO dramas (id, title, description) VALUES (?, ?, ?)').run(id, title, description);
    }
    res.json({ ok: true, drama: { id, title, description } });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

// Hapus drama + semua episode/season-nya. Karakter & background TIDAK dihapus (Library lintas drama).
app.delete('/api/dramas/:id', (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'DB tidak tersedia' });
    const id = String(req.params.id);
    const epCount = db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE drama_id = ?').get(id)?.n || 0;
    db.transaction(() => {
      db.prepare('DELETE FROM episodes WHERE drama_id = ?').run(id);
      db.prepare('DELETE FROM dramas WHERE id = ?').run(id);
    })();
    res.json({ ok: true, deletedEpisodes: epCount });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

// ===== BACKGROUND LIBRARY (SQLite, gambar acuan visual) =====
function resolveDramaBackgrounds(bgInput) {
  if (!db) return [];
  const rawList = Array.isArray(bgInput)
    ? bgInput.map(b => (typeof b === 'object' && b !== null) ? (b.id ?? b.name ?? '') : String(b || ''))
    : String(bgInput || '').split(',');
  const tokens = rawList.map(s => String(s || '').trim()).filter(Boolean);
  const byToken = db.prepare(`
    SELECT id, name, drama_id, assetId, assetUrl, thumbnail, base64
    FROM backgrounds
    WHERE id = ? OR LOWER(name) = LOWER(?)
    LIMIT 1
  `);
  const out = [];
  const seen = new Set();
  for (const tok of tokens) {
    const row = byToken.get(tok, tok);
    if (row && !seen.has(row.id)) {
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}

app.get('/api/backgrounds', (req, res) => {
  try {
    if (!db) return res.json({ backgrounds: [] });
    const rows = db.prepare('SELECT id, name, drama_id, assetId, assetUrl, thumbnail FROM backgrounds ORDER BY rowid DESC').all();
    rows.forEach(r => { if (r.thumbnail && r.thumbnail.length > 30000) r.thumbnail = ''; });
    res.json({ backgrounds: rows });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.post('/api/backgrounds', (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'DB tidak tersedia' });
    const { name, drama_id, assetId, assetUrl, base64, thumbnail } = req.body;
    const cleanName = String(name || '').trim();
    if (!cleanName) return res.status(400).json({ error: 'Nama background wajib' });
    const existing = db.prepare('SELECT * FROM backgrounds WHERE name = ?').get(cleanName);
    if (existing) {
      const nextDramaId = (drama_id !== undefined) ? String(drama_id || '') : (existing.drama_id || '');
      const hasNewImg = typeof base64 === 'string' && base64.length > 0;
      const nextBase64 = hasNewImg ? base64 : (existing.base64 || '');
      const nextThumb = (typeof thumbnail === 'string' && thumbnail.length > 0) ? thumbnail : (hasNewImg ? '' : (existing.thumbnail || ''));
      const nextAssetId = (assetId !== undefined) ? (assetId || '') : (hasNewImg && base64 !== existing.base64 ? '' : (existing.assetId || ''));
      const nextAssetUrl = (assetUrl !== undefined) ? (assetUrl || '') : (hasNewImg && base64 !== existing.base64 ? '' : (existing.assetUrl || ''));
      db.prepare('UPDATE backgrounds SET drama_id=?, assetId=?, assetUrl=?, base64=?, thumbnail=? WHERE id=?').run(
        nextDramaId, nextAssetId, nextAssetUrl, nextBase64, nextThumb, existing.id
      );
      return res.json({
        ok: true, updated: true,
        background: { id: existing.id, name: cleanName, drama_id: nextDramaId, assetId: nextAssetId, assetUrl: nextAssetUrl, thumbnail: nextThumb }
      });
    }
    const id = req.body.id ? String(req.body.id) : makeId('bg');
    db.prepare('INSERT INTO backgrounds (id, name, drama_id, assetId, assetUrl, base64, thumbnail) VALUES (?,?,?,?,?,?,?)').run(
      id, cleanName, String(drama_id || ''), assetId || '', assetUrl || '', base64 || '', thumbnail || ''
    );
    res.json({
      ok: true,
      background: { id, name: cleanName, drama_id: String(drama_id || ''), assetId: assetId || '', assetUrl: assetUrl || '', thumbnail: thumbnail || '' }
    });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/backgrounds/:id', (req, res) => {
  try {
    if (!db) return res.status(404).json({ error: 'DB tidak ada' });
    const row = db.prepare('SELECT * FROM backgrounds WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Background tidak ketemu' });
    res.json({ background: row });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.delete('/api/backgrounds/:id', (req, res) => {
  try {
    if (db) db.prepare('DELETE FROM backgrounds WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/dramas/:dramaId/seasons', (req, res) => {
  try {
    if (!db) return res.json({ seasons: [] });
    const rows = db.prepare(`
      SELECT DISTINCT season FROM episodes
      WHERE drama_id = ? AND season IS NOT NULL AND season != ''
      ORDER BY CAST(season AS INTEGER), season
    `).all(req.params.dramaId);
    res.json({ seasons: rows.map(r => r.season) });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/dramas/:dramaId/episodes', (req, res) => {
  try {
    if (!db) return res.json({ episodes: [] });
    const season = req.query.season ? String(req.query.season) : null;
    const rows = season
      ? db.prepare('SELECT * FROM episodes WHERE drama_id = ? AND season = ? ORDER BY CAST(episode_number AS INTEGER), episode_number').all(req.params.dramaId, season)
      : db.prepare('SELECT * FROM episodes WHERE drama_id = ? ORDER BY CAST(season AS INTEGER), season, CAST(episode_number AS INTEGER), episode_number').all(req.params.dramaId);
    res.json({ episodes: rows });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.get('/api/episodes/:id', (req, res) => {
  try {
    if (!db) return res.status(404).json({ error: 'DB tidak ada' });
    const ep = db.prepare('SELECT * FROM episodes WHERE id = ?').get(req.params.id);
    if (!ep) return res.status(404).json({ error: 'Episode tidak ketemu' });
    const resolvedChars = resolveDramaCharacters(ep.characters).map(c => ({
      id: c.id, name: c.name, gender: c.gender, type: c.type || '', remark: c.remark || '',
      assetId: c.assetId || '', assetUrl: c.assetUrl || '',
      thumbnail: (c.thumbnail && c.thumbnail.length < 30000) ? c.thumbnail : ''
    }));
    const resolvedBackgrounds = resolveDramaBackgrounds(ep.background_id).map(b => ({
      id: b.id, name: b.name, drama_id: b.drama_id || '',
      assetId: b.assetId || '', assetUrl: b.assetUrl || '',
      thumbnail: (b.thumbnail && b.thumbnail.length < 30000) ? b.thumbnail : ''
    }));
    res.json({ episode: ep, resolvedCharacters: resolvedChars, resolvedBackgrounds });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.post('/api/episodes', (req, res) => {
  try {
    if (!db) return res.status(500).json({ error: 'DB tidak tersedia' });
    const {
      id, drama_id, season, episode_number, title,
      synopsis, prompt_clip1, prompt_clip2, duration, characters, background_id
    } = req.body;
    if (!drama_id) return res.status(400).json({ error: 'drama_id wajib' });
    const seasonStr = String(season || '').trim();
    const epNumStr = String(episode_number || '').trim();
    if (!seasonStr || !epNumStr) return res.status(400).json({ error: 'season dan episode_number wajib' });

    const allowedDurations = ['15', '30', '45', '60', '90'];
    const rawDur = String(duration || '30').trim();
    const numDur = parseInt(rawDur, 10);
    if (!allowedDurations.includes(rawDur) || numDur > 90) {
      return res.status(400).json({ error: 'Durasi harus 15, 30, 45, 60, atau maksimal 90 detik' });
    }

    const charIdsText = Array.isArray(characters)
      ? characters.map(c => String((typeof c === 'object' && c !== null) ? (c.id ?? c.name) : c).trim()).filter(Boolean).join(',')
      : String(characters || '').split(',').map(s => s.trim()).filter(Boolean).join(',');

    const bgIdsText = Array.isArray(background_id)
      ? background_id.map(b => String((typeof b === 'object' && b !== null) ? (b.id ?? b.name) : b).trim()).filter(Boolean).join(',')
      : String(background_id || '').split(',').map(s => s.trim()).filter(Boolean).join(',');

    let epId = id ? String(id) : '';
    const byId = epId ? db.prepare('SELECT id FROM episodes WHERE id = ?').get(epId) : null;
    const byKey = !byId
      ? db.prepare('SELECT id FROM episodes WHERE drama_id = ? AND season = ? AND episode_number = ?').get(drama_id, seasonStr, epNumStr)
      : null;

    // Jangan menimpa episode lain tanpa izin eksplisit. Frontend selalu kirim `id`
    // saat episode dibuka, jadi alur "simpan ulang" tetap UPDATE lewat byId.
    if (!byId && byKey && req.body.allow_overwrite !== true) {
      return res.status(409).json({
        error: `Episode ${epNumStr} Season ${seasonStr} sudah ada. Buka episode itu untuk mengubah, atau pakai nomor lain.`,
        existingId: byKey.id
      });
    }

    if (byId || byKey) {
      epId = (byId || byKey).id;
      db.prepare(`
        UPDATE episodes
        SET drama_id=?, season=?, episode_number=?, title=?, synopsis=?, prompt_clip1=?, prompt_clip2=?, duration=?, characters=?, background_id=?
        WHERE id=?
      `).run(
        drama_id, seasonStr, epNumStr, String(title || ''), String(synopsis || ''),
        String(prompt_clip1 || ''), String(prompt_clip2 || ''), rawDur, charIdsText, bgIdsText, epId
      );
    } else {
      epId = epId || makeId('ep');
      db.prepare(`
        INSERT INTO episodes (id, drama_id, season, episode_number, title, synopsis, prompt_clip1, prompt_clip2, duration, characters, background_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        epId, drama_id, seasonStr, epNumStr, String(title || ''), String(synopsis || ''),
        String(prompt_clip1 || ''), String(prompt_clip2 || ''), rawDur, charIdsText, bgIdsText
      );
    }
    const saved = db.prepare('SELECT * FROM episodes WHERE id = ?').get(epId);
    res.json({ ok: true, episode: saved });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.post('/api/drama/generate', async (req, res) => {
  try {
    const {
      geminiApiKey, dramaTitle, dramaDescription,
      season, episodeNumber, episodeTitle, synopsis, duration, characters, background_id, aspectRatio
    } = req.body;
    if (!geminiApiKey) return res.status(400).json({ error: 'Gemini API Key wajib' });
    if (!synopsis || !String(synopsis).trim()) return res.status(400).json({ error: 'Sinopsis wajib diisi' });

    const allowedRatios = ['9:16', '16:9', '1:1', '4:5', '3:4', '2:3', '21:9'];
    const ratio = allowedRatios.includes(String(aspectRatio || '').trim()) ? String(aspectRatio).trim() : '9:16';

    const durNum = Math.min(90, Math.max(15, parseInt(duration, 10) || 30));
    const singleClip = durNum === 15;
    const resolvedChars = resolveDramaCharacters(characters);
    const resolvedBgs = resolveDramaBackgrounds(background_id);
    const charSummary = resolvedChars.length
      ? resolvedChars.map(c => `${c.name}${c.type ? ` (role/type: ${c.type})` : ''}${c.gender ? ` [${c.gender}]` : ''}`).join(', ')
      : (Array.isArray(characters) ? characters.join(', ') : String(characters || 'karakter dari character sheet'));

    const allImages = [];
    const charImgs = resolvedChars
      .map(c => ({ data: c.base64 || c.thumbnail || '', mimeType: 'image/jpeg', label: `character sheet: ${c.name}` }))
      .filter(img => img.data);
    if (charImgs.length) {
      allImages.push({ data: null, label: '=== CHARACTER SHEETS (penentu wujud & spesies karakter) ===' }, ...charImgs);
    }
    const bgImgs = resolvedBgs
      .map(b => ({ data: b.base64 || b.thumbnail || '', mimeType: 'image/jpeg', label: `background reference: ${b.name}` }))
      .filter(img => img.data);
    if (bgImgs.length) {
      allImages.push({ data: null, label: '=== BACKGROUND REFERENCE IMAGES (acuan visual lokasi/setting yang HARUS konsisten di tiap scene & tiap 5 detik) ===' }, ...bgImgs);
    }

    const voiceLines = buildVoiceLockLines(resolvedChars);
    const voiceHeader = voiceLines.join('\n');
    const nChars = resolvedChars.length;
    // Ref 1..n = muka karakter. Ref N+1 = background, HANYA kalau background dipilih.
    const faceRefs = resolvedChars.map((c, i) => ({ ref: i + 1, name: c.name }));
    const hasBg = resolvedBgs.length > 0;
    const bgRef = hasBg ? nChars + 1 : null;
    const bgName = hasBg ? resolvedBgs.map(b => b.name).join(', ') : '';
    // ===== TEMPLATE MINIMALIS (format yang terbukti jalan di Vidgen) =====
    // Tanpa header panjang, tanpa Camera/Position/Tone/Voice/Timeline/STRICT RULES.
    const clipSkeleton = `${faceRefs.map(r => faceRefLine(r.ref, r.name, REF_STYLE)).join('\n')}${hasBg ? `\n${bgRefLine(bgRef, bgName, REF_STYLE, BG_OPTS)}` : ''}

Blok 1
Focus on {speaker_1}. {action_1}.
{speaker_1} says in Indonesian, ONLY, say ONCE, do NOT repeat: "{dialog_1}"
After speaking, {speaker_1} settles naturally with subtle breathing. Only {speaker_1}'s mouth moves during speech. {listener_1} listens with natural blinking, lips closed, silent.

Blok 2
Focus shifts smoothly to {speaker_2}. {action_2}.
{speaker_2} says in Indonesian, ONLY, say ONCE, do NOT repeat: "{dialog_2}"
After speaking, {speaker_2} settles naturally with subtle breathing. Only {speaker_2}'s mouth moves during speech. {listener_2} listens with natural blinking, lips closed, silent.

Blok 3
Focus on {closing_subject}. {closing_action_3}.
No dialogue. Both mouths closed. No extra dialogue.
No music of any kind: no background music, no score, no soundtrack, no song, no beat, no instruments, no humming, no ambient music.
No voice-over, no narrator.
No text, no subtitles, no captions, no watermark, no logo.
Only natural {ambient_sound_type} sound, only dialogue above. No other speech.`;


    const prompt = `Write ${singleClip ? 'exactly ONE prompt' : 'exactly TWO prompts'} for a ${durNum}-second episode. Each prompt is ONE 15-second clip for OmniFlash 1.2. NEVER write more than ${singleClip ? 'one' : 'two'} prompts.

OUTPUT SHAPE (mandatory, minimal - no extra sections):
- Start with the Ref list, one per line, format "Ref 1: Name". NO title, NO intro sentence.
- Then exactly 3 blocks: "Blok 1", "Blok 2", "Blok 3" (no timestamps, no colons after the label).
- ${singleClip ? 'Only ONE clip, so only 3 blocks total.' : 'Clip 2 also restarts at "Blok 1", "Blok 2", "Blok 3" (NOT Blok 4-6) because Vidgen renders each clip separately.'}
- NEVER write headers or sections: no "Generate ONE continuous...", no Camera:, no Position:, no Tone:, no Voice:, no Voice profile:, no Staging, no Timeline:, no STRICT RULES:, no "===CLIP n===".
- Do NOT write "===CLIP 3===" or any further clip.

REF LIST (mandatory, consistent):
- ${nChars} character(s) selected, so faces are ${refLabel(1, REF_STYLE)}..${refLabel(nChars, REF_STYLE)}${hasBg ? ` and background is ${refLabel(bgRef, REF_STYLE)}. Face refs and background ref MUST use different numbers.` : '. NO background image was provided, so NEVER write a background ref (no ' + refLabel(nChars + 1, REF_STYLE) + ').'}
${hasBg ? `- WRONG: ${refLabel(1, REF_STYLE)} = background + ${refLabel(1, REF_STYLE)} = [nama]. RIGHT: ${refLabel(1, REF_STYLE)} = [nama], ${refLabel(bgRef, REF_STYLE)} = background.
- ${refLabel(bgRef, REF_STYLE)} must be a WIDE SHOT showing all characters + background. NEVER a close-up.
- ${BG_AS_START_FRAME ? `Blok 1 starts EXACTLY at frame 00:00 of the background ref: do not change framing, character positions, or camera angle in the first block.` : ''}
- If the scene moves to a new location, do NOT reuse the old background ref: leave it empty or supply a photo of the new location.
` : ''}- Exact lines to write: ${faceRefs.map(r => faceRefLine(r.ref, r.name, REF_STYLE)).join(' / ')}${hasBg ? ` / ${bgRefLine(bgRef, bgName, REF_STYLE, BG_OPTS)}` : ''}

EXACT BLOCK SHAPE (copy this structure, fill placeholders from the synopsis / edited text box):
${clipSkeleton}

BOTH CLIPS MUST HAVE THE SAME SHAPE: same Ref list, same 3 blocks, same 4 audio/text lines at the end of Blok 3. Only block content differs.

RULES:
- Never write "room / street" or any slash pair in the ambient sound line: pick exactly ONE value that matches the scene location (street OR room).
- 1 clip = max 3 dialogues, max 18 words total. 1 dialogue = 1 person, 1 sentence, max 6 words.
- NEVER use "..." for pauses. Use commas. For long pauses split the block content instead.
- NEVER use talk triggers: talking, chatting, conversation, ngobrol, berdiskusi. Use "[Nama] speaks, [other name] listens".
- Dialogue appears ONLY inside the "says in Indonesian" line of Blok 1 and Blok 2. Never duplicate dialogue elsewhere.
- ALWAYS write "say ONCE, do NOT repeat". If dialogue is too short, extend it to 5-6 words.
- Dialogue order MUST be chronological. Never write an answer before the offer.
- Do NOT invent new dialogue. Only use dialogue from synopsis / edited text box. Do not paraphrase or cut lines into something that no longer connects.
- Consistency check: name in visual = name in "says" = name in "Only ...'s mouth moves". Never label the speaker with another character's name.
- Blok 3 is silent: it MUST contain "No dialogue. Both mouths closed. No extra dialogue." plus ONE specific physical action taken from the synopsis / text box (pouring, wiping, walking, drinking, lifting a glass, sitting down, etc.) - never just blinking or breathing, so the model has no room to invent speech.
- Never hardcode topics, food, menu, location, or any example: everything (topics, objects, actions) comes from the synopsis + selected characters + selected background. If the synopsis mentions a topic, the characters MAY talk about it; if not, they must not invent it.
- Avoid over-using the word "LOCK" (it freezes poses). Give one small body trigger per block (shoulder shift, slight bow, breath) so the 15 seconds feel alive.
- With a background ref, keep the main background and layout without redesigning it. Do NOT describe a crowded/warm/cheerful atmosphere - that invites the AI to add its own dialogue.
- Heavy action (riding a motorbike, walking, removing a helmet) must NOT be combined with long dialogue. Put it in Blok 3 or before dialogue starts.

Drama: ${dramaTitle || ''} ${dramaDescription ? `(${dramaDescription})` : ''}
Season ${season || '1'}, Episode ${episodeNumber || '1'}: ${episodeTitle || ''}
Aspect ratio: ${ratio} (vertical framing if 9:16).
Characters (in Ref order): ${charSummary}
Background Library: ${bgName}
Total episode duration: ${durNum} seconds (${singleClip ? '1 clip' : '2 clips x 15 seconds'}).
Synopsis: ${synopsis}

${VOICE_RULE}

${voiceHeader ? `Voice lock metadata (use the pitch/speed/energy of each character when writing their action, but NEVER print a "Voice:" line):\n${voiceHeader}\n` : ''}Output format EXACTLY:
===CLIP 1===
(Ref list, then Blok 1, Blok 2, Blok 3)
${singleClip ? '' : '===CLIP 2===\n(SAME Ref list + SAME 3-block shape, only block content differs)'}`;

    const raw = await callGemini(geminiApiKey, prompt, allImages, 4200);
    // Buang header CLIP 3..6 dan judul clip berlebih kalau model masih nakal.
    const cleaned = raw
      .replace(/===CLIP\s*[3-9]\s*===/gi, '\n')
      .replace(/\n\s*CLIP\s*[3-9]\s*:?[^\n]*/gi, '');
    let clip1 = '';
    let clip2 = '';
    if (singleClip) {
      clip1 = cleaned.replace(/===CLIP 1===/i, '').split(/===CLIP 2===/i)[0].trim();
    } else if (/===CLIP 2===/i.test(cleaned)) {
      const parts = cleaned.split(/===CLIP 2===/i);
      clip1 = parts[0].replace(/===CLIP 1===/i, '').trim();
      clip2 = parts.slice(1).join('').trim();
    } else {
      const parts = cleaned.split(/(?=Clip 2|Scene 2)/i);
      clip1 = (parts[0] || cleaned).replace(/===CLIP 1===/i, '').trim();
      clip2 = (parts.slice(1).join('') || '').trim();
    }

    // ===== Normalisasi label blok: semua varian -> "Blok N" (tanpa timestamp) =====
    const BLOCK_LABELS = ['Blok 1', 'Blok 2', 'Blok 3'];
    const LABEL_RE = /^\s*(?:\[\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}\s*\]|(?:blok|block|scene)\s*\d\s*:?|(?:\d{1,2}\s*-\s*\d{1,2})\s*(?:(?:seconds|second|detik|secs?|s)\b|:))\s*:?\s*/i;
    const labelIndex = (lab) => {
      const low = lab.toLowerCase();
      const blok = low.match(/(?:blok|block|scene)\s*(\d)/);
      if (blok) return Number(blok[1]) - 1;
      const secs = low.match(/(\d{1,2})\s*-\s*(\d{1,2})/);
      if (secs) return Math.max(0, Math.min(2, Math.round(parseInt(secs[1], 10) / 5)));
      return -1; // bracket [mm:ss-mm:ss] -> pakai urutan kemunculan
    };
    const normalizeClipLabels = (txt) => {
      if (!txt) return '';
      let seen = 0;
      return txt.split('\n').map(line => {
        let idx = -1, rest = line;
        for (let guard = 0; guard < 4; guard++) {
          const m = rest.match(LABEL_RE);
          if (!m) break;
          const got = labelIndex(m[0]);
          idx = got >= 0 ? got : Math.min(seen, 2);
          if (got < 0) seen += 1;
          rest = rest.slice(m[0].length);
        }
        if (idx < 0) return line;
        const body = rest.trim();
        return body ? `${BLOCK_LABELS[Math.min(idx, 2)]}\n${body}` : BLOCK_LABELS[Math.min(idx, 2)];
      }).join('\n');
    };
    clip1 = normalizeClipLabels(clip1);
    clip2 = normalizeClipLabels(clip2);

    // ===== Sanitizer final: satu bentuk output minimalis =====
    const audioLines = (ambient) => [
      'No music of any kind: no background music, no score, no soundtrack, no song, no beat, no instruments, no humming, no ambient music.',
      'No voice-over, no narrator.',
      'No text, no subtitles, no captions, no watermark, no logo.',
      `Only natural ${ambient} sound, only dialogue above. No other speech.`
    ];
    const sanitizeFinal = (txt) => {
      if (!txt) return '';
      let out = String(txt);

      // (1) Buang header/section yang tidak boleh ada di output minimalis.
      out = out.split('\n')
        .filter(line => !/^\s*(?:Generate ONE continuous|Camera:|Position\b|Tone:|Voice\b|Staging\b|Timeline:|STRICT RULES|===CLIP|-\s*[^:\n]{1,60}:)/i.test(line))
        .join('\n');

      // (2) Token referensi dinormalisasi ke gaya provider (Ref N / image N).
      out = out.replace(/@image\s*(\d+)/gi, (m, n) => refLabel(n, REF_STYLE));
      const REF_LINE_RE = /^(?:Ref|image)\s*(\d+)\s*(?:is|=|:)\s*(.+)$/i;
      const faceNumByName = new Map(faceRefs.map(r => [String(r.name).toLowerCase(), String(r.ref)]));
      const nameByLower = new Map([...faceRefs.map(r => [String(r.name).toLowerCase(), r.name]), ...(hasBg ? [[String(bgName).toLowerCase(), bgName]] : [])]);
      const bgRe = /^(the\s+)?(exact\s+)?(background|wide shot|starting frame)\b/i;
      const numMap = new Map();
      out = out.split('\n').map(line => {
        const m = line.trim().match(REF_LINE_RE);
        if (!m) return line;
        const oldNum = m[1];
        const rawName = m[2].split(/\.\s|\.$|,|;|\bUse (?:Ref|image)\b/i)[0].trim();
        if (bgRe.test(rawName) || /background/i.test(rawName)) {
          if (!hasBg) return null;
          numMap.set(oldNum, String(bgRef));
          return bgRefLine(bgRef, bgName, REF_STYLE, BG_OPTS);
        }
        const hit = nameByLower.get(rawName.toLowerCase());
        if (!hit) return null; // nama tidak dipilih -> tidak ada gambar referensinya
        const n = faceNumByName.get(hit.toLowerCase()) || (hasBg ? String(bgRef) : null);
        if (!n) return null;
        numMap.set(oldNum, n);
        return faceRefLine(n, hit, REF_STYLE);
      }).filter(l => l !== null).join('\n');

      // Nomor referensi di body ikut nomor baru (placeholder dulu, hindari tabrakan 1->2 & 2->1).
      if (numMap.size) {
        out = out.replace(/\b(?:Ref|image)\s+(\d+)\b/gi, (m, n) => (numMap.has(n) ? `\u0000${numMap.get(n)}\u0000` : m));
        out = out.replace(/\u0000(\d+)\u0000/g, (m, n) => refLabel(n, REF_STYLE));
      }

      // Daftar referensi wajib lengkap + dedupe per NOMOR (bukan per teks), urut nomor.
      const required = [...faceRefs.map(r => faceRefLine(r.ref, r.name, REF_STYLE)), ...(hasBg ? [bgRefLine(bgRef, bgName, REF_STYLE, BG_OPTS)] : [])];
      const isRefLine = (t) => /^(?:Ref\s*\d+\s*:|image\s*\d+\s+(?:is|=))/i.test(t);
      const refByNum = new Map();
      let beforeBlock = true;
      for (const line of out.split('\n')) {
        const t = line.trim();
        if (/^Blok\s*[123]\b/i.test(t)) { beforeBlock = false; continue; }
        if (!isRefLine(t)) continue;
        const n = (t.match(/\d+/) || [])[0];
        if (!n) continue;
        if (!refByNum.has(n)) refByNum.set(n, beforeBlock ? t : null); // baris ref setelah Blok 1 dibuang
      }
      for (const line of required) {
        const n = (line.match(/\d+/) || [])[0];
        if (n && !refByNum.get(n)) refByNum.set(n, line);
      }
      const refs = [...refByNum.keys()].sort((a, b) => Number(a) - Number(b))
        .map(n => refByNum.get(n))
        .filter(Boolean);

      // (3) Placeholder kurung siku/kurawal dibuang.
      out = out.replace(/\{[^{}\n]*\}/g, '').replace(/\[[^\]\n]{0,80}\]/g, '').replace(/[\[\]{}]/g, '');

      // (4) Dialog: elipsis -> koma; kata pemicu obrolan -> speaks/listens.
      out = out.replace(/(says in Indonesian[^\n"]*")([^"\n]*)(")/gi,
        (m, a, d, c) => a + d.replace(/\.{2,}|…+/g, ',').replace(/\s*,\s*,+/g, ',').trim() + c);
      out = out.replace(/\b(talking|chatting|ngobrol|berdiskusi)\b/gi, 'speaks');
      out = out.replace(/\bconversation\b/gi, 'speech');
      out = out.replace(/\s*\.{3,}\s*/g, ', ').replace(/\s*,\s*,+/g, ',');
      out = out.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:])/g, '$1');

      // (5) Buang baris ekor yang terpotong (mis. "... No other speech. Both").
      const rawLines = out.split('\n');
      while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
      const tailLine = (rawLines[rawLines.length - 1] || '').trim();
      if (tailLine && !/[.!?"”')]$/.test(tailLine)) rawLines.pop();
      out = rawLines.join('\n');

      // (6) Susun ulang: Blok 1/2/3 bersih, Blok 3 diem, lalu 4 baris rules SEKALI.
      const ambient = /street|jalan|road|outdoor|sidewalk|terminal|pasar|alun|trotoar/i.test(`${out} ${bgName}`) ? 'street' : 'room';
      const RULE_RE = /^(No music of any kind|No voice-over|No narrator|No text,|Only natural .{0,40}sound)/i;
      const blocks = [];
      let cur = null;
      for (const line of out.split('\n')) {
        const t = line.trim();
        if (/^Blok\s*[123]$/i.test(t)) {
          cur = { label: `Blok ${t.match(/\d/)[0]}`, lines: [] };
          blocks.push(cur);
          continue;
        }
        if (!cur) continue;                                            // teks sebelum Blok 1 dibuang
        if (!t || RULE_RE.test(t) || isRefLine(t)) continue;
        cur.lines.push(t);
      }
      if (!blocks.length) return '';
      const lastBlock = blocks[blocks.length - 1];
      if (!lastBlock.lines.some(l => /^No dialogue\.?\s*Both mouths closed/i.test(l))) {
        lastBlock.lines.push('No dialogue. Both mouths closed. No extra dialogue.');
      }
      const seenLines = new Set();
      const body = blocks.map(b => {
        const lines = b.lines.filter(l => {
          const k = l.toLowerCase();
          if (k.length >= 15 && seenLines.has(k)) return false;   // dedupe lintas blok juga
          if (k.length >= 15) seenLines.add(k);
          return true;
        });
        return `${b.label}\n${lines.join('\n')}`;
      }).join('\n\n');
      return toProviderStyle(`${refs.join('\n')}\n\n${body}\n${audioLines(ambient).join('\n')}`, REF_STYLE, hasBg ? bgRef : null, BG_OPTS);
    };
    clip1 = sanitizeFinal(clip1);
    clip2 = singleClip ? '' : sanitizeFinal(clip2);

    // (4) Validasi: dialog < 5 kata per blok 5 detik -> warning di UI.
    const dialogWarnings = (txt) => {
      const warn = [];
      for (const m of String(txt || '').matchAll(/says in Indonesian[^\n]*?"([^"\n]*)"\s*$/gim)) {
        const words = m[1].trim().split(/\s+/).filter(Boolean).length;
        if (words > 0 && words < 5) warn.push(`Dialog terlalu pendek (${words} kata): "${m[1].trim()}". Tambahkan sapaan/keterangan agar AI tidak menambah kata sendiri.`);
      }
      return warn;
    };
    const warnings = [...dialogWarnings(clip1), ...dialogWarnings(clip2)];
    if (lastGeminiTruncated) {
      warnings.push('Output Gemini terpotong (MAX_TOKENS). Tekan Generate sekali lagi, atau pendekkan sinopsis.');
    }

    res.json({
      prompt_clip1: clip1,
      prompt_clip2: singleClip ? '' : clip2,
      warnings,
      voiceLock: voiceHeader,
      aspectRatio: ratio,
      characters: resolvedChars.map(c => ({ id: c.id, name: c.name, type: c.type || '', remark: c.remark || '', assetId: c.assetId || '' })),
      backgrounds: resolvedBgs.map(b => ({ id: b.id, name: b.name, assetId: b.assetId || '' }))
    });
  } catch(e){
    if (String(e.message).includes('RATE_LIMIT')) return res.status(429).json({ error: e.message });
    if (String(e.message).includes('API key not valid')) return res.status(401).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, ()=> console.log('Server jalan di http://localhost:'+PORT));

