// server.js - Video to Prompt + MV + Palette + Vidgen + SQLite Library
// Model Gemini: gemini-3.5-flash-lite
// Model Vidgen: gemini-omni-1.2-unlimited, Base URL https://vidgen.id/api/v1
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const upload = multer({ dest: 'uploads/' });
const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const VIDGEN_BASE = 'https://vidgen.id/api/v1';
const VIDGEN_MODEL = 'gemini-omni-1.2-unlimited';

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

// ===== Aturan mouth control + template Ref-based: cegah OmniFlash nambah dialog liar =====
// Semua placeholder diisi dari sinopsis / karakter Library / background Library / text box yang diedit.
// JANGAN hardcode nama, tempat, atau jumlah karakter di sini.
const MOUTH_RULE = `MOUTH / DIALOG RULES (wajib, biar tidak ada dialog liar):
- SATU blok 5 detik = MAKSIMAL SATU dialog. Jangan pernah taruh 2 atau 3 dialog di blok yang sama.
- SETIAP blok 5 detik WAJIB punya kunci mulut, baik ada dialog maupun tidak.
- Blok yang ADA dialog: formatnya persis begini (kalimat kontrol bahasa Inggris, dialog tetap bahasa Indonesia):
[Nama yang bicara] says in Indonesian, ONLY, say ONCE, do NOT repeat: "<dialog dari sinopsis / dari text box, max 5-6 kata>"
After speaking, [Nama yang bicara] remains silent.
Only [Nama yang bicara]'s mouth moves. [Nama karakter lain]'s lips closed.
- Blok yang TIDAK ada dialog (blok diem): tulis TEPAT baris ini, bukan dialog, plus SATU aksi fisik spesifik dari sinopsis/text box (tuang, lap, jalan, minum, angkat gelas, duduk, dll) - bukan cuma blinking:
No dialogue. Both mouths closed. No extra dialogue.
- Kalau ada lebih dari 2 karakter, sebut SEMUA karakter lain di kalimat "[nama-nama lain]'s lips closed" (boleh "lips closed" untuk masing-masing).
- Do NOT invent new dialogue. Only use dialogue from synopsis / from edited text box. No other speech.
- DILARANG menambah sapaan, basa-basi, atau reaksi yang tidak tertulis di sinopsis. DILARANG juga mengarang topik/objek/menu/lokasi yang tidak ada di sinopsis - kalau sinopsis menyebut suatu hal, boleh dibahas; kalau tidak, jangan ditambah.`;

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
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`, {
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

// ===== VIDGEN =====
app.post('/api/vidgen/upload', async (req, res) => {
  try {
    const { vidgenApiKey, file } = req.body;
    if (!vidgenApiKey) return res.status(400).json({ error: 'Vidgen API Key wajib diisi' });
    if (!file?.base64) return res.status(400).json({ error: 'File base64 wajib' });
    const buf = Buffer.from(file.base64, 'base64');
    const form = new FormData();
    form.append('file', new Blob([buf], { type: 'image/jpeg' }), 'character.jpg');
    form.append('model', VIDGEN_MODEL);
    const r = await fetch(`${VIDGEN_BASE}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${vidgenApiKey}` }, body: form });
    const data = await r.json();
    console.log('Vidgen upload:', r.status, JSON.stringify(data).slice(0,500));
    if (!r.ok) return res.status(r.status).json({ error: data.message || data.error || 'Upload gagal', detail: data });
    res.json(data);
  } catch(e){ console.error(e); res.status(500).json({ error: e.message }); }
});

app.post('/api/vidgen/generate', async (req, res) => {
  try {
    const { vidgenApiKey, prompt, references, duration, ratio, resolution } = req.body;
    if (!vidgenApiKey) return res.status(400).json({ error: 'Vidgen API Key wajib' });
    // SATU template: frontend sudah bangun prompt final (Ref/@image konsisten + mapping benar).
    // Server JANGAN menempel prefix Ref/@image lagi biar tidak dobel.
    const finalPrompt = prompt || '';
    const formattedRefs = (references||[]).map(r => {
      const id = typeof r === 'string' ? r : (r.assetId || r.id);
      const url = typeof r === 'object' && r.url ? r.url : null;
      const fullUrl = url ? (url.startsWith('http') ? url : `https://vidgen.id${url}`) : `https://vidgen.id/api/media/${id}`;
      return { type: 'image', assetId: id, url: fullUrl, file_url: fullUrl };
    });
    const idempotencyKey = 'idm_' + Math.random().toString(36).slice(2,10) + Date.now().toString(36);
    const body = { model: VIDGEN_MODEL, prompt: finalPrompt, parameters: { duration: duration||'15', ratio: ratio||'16:9', resolution: resolution||'720p' }, references: formattedRefs, reference_images: formattedRefs.map(r=>r.url), images: formattedRefs.map(r=>r.url), idempotencyKey };
    console.log('Vidgen generate prompt:', finalPrompt.slice(0,500));
    console.log('Vidgen references:', JSON.stringify(formattedRefs));
    const r = await fetch(`${VIDGEN_BASE}/generate`, { method: 'POST', headers: { Authorization: `Bearer ${vidgenApiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json();
    console.log('Vidgen generate:', r.status, JSON.stringify(data).slice(0,800));
    if (!r.ok) return res.status(r.status).json({ error: data.message || data.error || 'Generate gagal', detail: data });
    const job = data.job || data;
    res.json({ jobId: job.id || job.jobId, status: job.status, raw: data });
  } catch(e){ console.error(e); res.status(500).json({ error: e.message }); }
});

app.get('/api/vidgen/jobs/:id', async (req, res) => {
  try {
    const key = req.query.vidgenApiKey || req.headers['x-vidgen-key'];
    if (!key) return res.status(400).json({ error: 'Vidgen API Key wajib' });
    const r = await fetch(`${VIDGEN_BASE}/jobs/${req.params.id}`, { headers: { Authorization: `Bearer ${key}` } });
    const data = await r.json();
    const job = data.job || data;
    res.json({ status: job.status, resultUrl: job.result?.url || job.resultUrl || null, errorMessage: job.errorMessage || job.error || null, raw: data });
  } catch(e){ res.status(500).json({ error: e.message }); }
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
      const r = c.remark.trim();
      const hasPrefix = /^voice\s*:/i.test(r);
      const hasLock = /same voice style every time/i.test(r);
      const body = hasPrefix ? r : `Voice: ${c.name}, ${r}`;
      return hasLock ? body : `${body.replace(/\.+$/, '')}. Same voice style every time.`;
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
    // Voice lock per karakter (dari remark Library), dipakai di blok "Voice profile:".
    const voiceLockFor = (name) => {
      const hit = voiceLines.find(l => l.toLowerCase().includes(String(name).toLowerCase()));
      const body = (hit || `Voice: ${name}, same voice style every time.`)
        .replace(/^voice\s*:\s*/i, '')
        .trim();
      // Buang nama karakter di awal ("Pak Arya, Indonesian male, ...") biar tidak dobel di "- Pak Arya: ...".
      const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return body.replace(new RegExp(`^${esc}\\s*,?\\s*`, 'i'), '').trim() || 'same voice style every time.';
    };

    const nChars = resolvedChars.length;
    // Ref 1..n = muka karakter, Ref terakhir = background (nomor BEDA, tidak boleh dobel).
    const faceRefs = resolvedChars.map((c, i) => ({ ref: i + 1, name: c.name }));
    const bgRef = nChars + 1;
    const bgName = resolvedBgs.length
      ? resolvedBgs.map(b => b.name).join(', ')
      : '[background dari Library Background yang dipilih]';
    const refDecls = faceRefs
      .map(r => `Ref ${r.ref} is ${r.name}. Use Ref ${r.ref} ONLY for ${r.name}'s face.`)
      .join('\n') + `\nRef ${bgRef} is the WIDE SHOT screenshot of the exact background and exact starting frame (all characters + background visible, NOT a close-up). Use Ref ${bgRef} ONLY for background and starting frame, NEVER for a face.`;

    // Tidak ada contoh hardcode (sate/makanan/menu/lokasi): semua dari sinopsis + background + karakter.
    const positionLine = `Position / Seating: <posisi tiap karakter>, isi dari sinopsis / text box. Write "NOT side by side" when they must face each other, and write "NOT ..." for any forbidden position.`;
    const toneLine = `Tone: <tone/suasana>, isi dari sinopsis / text box editan, natural candid phone video look, soft shadows, natural skin tone, not overexposed, no cinematic bright lighting.`;

    const speaker = '[Nama yang bicara]';
    const listener = '[Nama yang mendengar]';
    const dialogBlock = `${speaker} says in Indonesian, ONLY, say ONCE, do NOT repeat: "[dialog dari sinopsis / text box, max 6 kata]"
After speaking, ${speaker} settles naturally with subtle breathing. Only ${speaker}'s mouth moves during speech. ${listener} listens with natural blinking, lips closed, silent.`;
    // Blok diem WAJIB aksi berat spesifik dari sinopsis/text box (tuang, lap, jalan, minum, angkat gelas, dll),
    // bukan cuma blinking — biar AI tidak mengisi sendiri dengan dialog.
    const silentBlock = 'No dialogue. Both mouths closed. No extra dialogue. Fill this block with ONE specific physical action taken from the synopsis / text box (pouring, wiping, walking, drinking, lifting a glass, sitting down, etc.) - never just blinking or breathing.';

    const blockSkeleton = [
      '[00:00-00:05] Focus on [nama blok 1]. [aksi fisik spesifik dari sinopsis atau No dialogue].',
      '[00:05-00:10] Focus shifts smoothly to [nama blok 2]. [reaksi / jeda fisik spesifik].',
      '[00:10-00:15] [aksi fisik penutup dari sinopsis, atau no dialogue dengan aksi spesifik].'
    ].join('\n');

    // MASTER TEMPLATE (satu-satunya struktur output). Placeholder diisi dari sinopsis/text box.
    const clipSkeleton = `Generate ONE continuous 15-second video, continuing naturally from Ref ${bgRef}, no hard cuts, no jump cuts.

Ref ${bgRef} is EXACT background and EXACT starting frame. Keep {scene_objects_and_lighting} consistent with Ref ${bgRef}. Do NOT redesign, do NOT move major objects.
Camera: Same general framing as Ref ${bgRef} with a very slow, subtle push-in, natural shallow depth of field.

${faceRefs.map(r => `Ref ${r.ref} is ${r.name}. Use Ref ${r.ref} ONLY for ${r.name}'s face.`).join('\n')}

Position: {spatial_position_and_not_rules}.
Tone: {tone_atmosphere}, natural candid phone video look, soft shadows, natural skin tone, not overexposed, no cinematic bright lighting.

Voice profile:
${faceRefs.map(r => `- ${r.name}: ${voiceLockFor(r.name)}`).join('\n')}

Timeline:
0-5 seconds: Focus on {speaker_1}. {action_0_5}.
{speaker_1} says in Indonesian, ONLY, say ONCE, do NOT repeat: "{dialog_1}"
After speaking, {speaker_1} stays subtle with natural breathing. Only {speaker_1}'s mouth moves during speech. {listener_1} listens with natural blinking, lips closed, silent.

5-10 seconds: Focus shifts smoothly to {speaker_2}. {action_5_10}.
{speaker_2} says in Indonesian, ONLY, say ONCE, do NOT repeat: "{dialog_2}"
After speaking, {speaker_2} stays subtle with natural breathing. Only {speaker_2}'s mouth moves during speech. {speaker_1} stays silent with soft blinking, lips closed.

10-15 seconds: {closing_action_10_15}. Natural blinking and breathing, no extra speech.

STRICT RULES:
No music of any kind: no background music, no score, no soundtrack, no song, no beat, no instruments, no humming, no ambient music.
No voice-over, no narrator.
No text, no subtitles, no captions, no watermark, no logo.
Only natural {ambient_sound_type} sound, only dialogue above. No other speech.`;

    const prompt = `Write ${singleClip ? 'exactly ONE prompt' : 'exactly TWO prompts'} for a ${durNum}-second episode. Each prompt is ONE 15-second clip for OmniFlash 1.2. NEVER write more than ${singleClip ? 'one' : 'two'} prompts.

CLIP STRUCTURE (mandatory):
- 1 Clip = 15 seconds = 3 blocks (5 seconds each).
- Clip 1 blocks: [00:00-00:05] Blok 1, [00:05-00:10] Blok 2, [00:10-00:15] Blok 3.
${singleClip ? '- Only ONE clip, so only 3 blocks total.' : '- Clip 2 blocks: [00:00-00:05] Blok 1, [00:05-00:10] Blok 2, [00:10-00:15] Blok 3. Timeline RESTARTS at 00:00 (NOT 00:15-00:30) because Vidgen renders each clip separately.'}
- Do NOT write "===CLIP 3===", "===CLIP 4===", or any further clip. No per-5-second clips.
- Inside each clip use block headers only: "[00:00-00:05] Blok 1" etc.

REF MAPPING (MANDATORY, CONSISTENT):
- ${nChars} character(s) selected, so faces are Ref 1..Ref ${nChars} and background is Ref ${bgRef}. Face refs and background ref MUST use different numbers.
- WRONG: Ref 1 = background + Ref 1 = [nama]. RIGHT: Ref 1 = [nama], Ref ${bgRef} = background.
- ${refDecls}
- Ref ${bgRef} must be a WIDE SHOT showing all characters + background. NEVER a close-up.
- If the scene moves to a new location, do NOT reuse the old background ref: leave it empty or supply a photo of the new location.

STRUCTURE ORDER (exactly this order in every clip, never duplicate, never reorder):
${clipSkeleton}

BOTH CLIPS MUST HAVE IDENTICAL STRUCTURE: same Ref mapping, same Background lock, same Voice lock, same Tone, same STRICT RULES, same mouth control. Only block content differs.

DIALOG & ACTION RULES:
- 1 clip = max 3 dialogues, max 18 words total. 1 dialogue = 1 person, 1 sentence, max 6 words.
- NEVER use "..." for pauses. Use commas. For long pauses split the timeline (e.g. 5-7s dialogue, 7-9s PAUSE with no dialogue, 9-12s dialogue).
- NEVER use talk triggers: talking, chatting, conversation, ngobrol, berdiskusi. Use "[Nama] speaks, [other name] listens".
- Write dialogue ONLY in the Timeline. Never duplicate dialogue elsewhere.
- While one character speaks: "Only [Nama]'s mouth moves during speech." Non-speakers get light life-like motion with lips closed.
- On every speaker change, direct camera focus clearly to the character being shown so voices never swap.
- ALWAYS write "say ONCE, do NOT repeat, do NOT loop". If dialogue is too short, extend it to 5-6 words or shorten the time range.
- Dialogue order MUST be chronological. Never write an answer before the offer.
- Non-verbal action gets its own block, never stacked on another person's dialogue.
- Do NOT invent new dialogue. Only use dialogue from synopsis / edited text box. Do not paraphrase or cut lines into something that no longer connects.
- Consistency check: name in visual = name in "says" = name in "Only ...'s mouth moves". Never label the speaker with another character's name.
- Silent block MUST contain exactly: No dialogue. Both mouths closed. No extra dialogue. It must also contain ONE specific physical action taken from the synopsis / text box (pouring, wiping, walking, drinking, lifting a glass, sitting down, etc.) - never just blinking or breathing, so the model has no room to invent speech.
- Do NOT invent new dialogue. Only use dialogue from synopsis / text box. No other speech. No extra dialogue.
- Never hardcode topics, food, menu, location, or any example: everything (topics, objects, actions) comes from the synopsis + selected characters + selected background. If the synopsis mentions a topic, the characters MAY talk about it; if not, they must not invent it.
- Avoid over-using the word "LOCK" (it freezes poses). Prefer "Keep [element] consistent with Ref ${bgRef}" and "Do NOT redesign...". Give one small body trigger per block (shoulder shift, slight bow, breath) so the 15 seconds feel alive.

BACKGROUND / POSITION / EFFECTS:
- With a background ref, keep the main background and layout without redesigning it.
- Do NOT describe a crowded/warm/cheerful atmosphere - that invites the AI to add its own dialogue.
- Heavy action (riding a motorbike, walking, removing a helmet) must NOT be combined with long dialogue. Put it in a No dialogue block or before dialogue starts.

Drama: ${dramaTitle || ''} ${dramaDescription ? `(${dramaDescription})` : ''}
Season ${season || '1'}, Episode ${episodeNumber || '1'}: ${episodeTitle || ''}
Aspect ratio: ${ratio} (vertical framing if 9:16).
Characters (in Ref order): ${charSummary}
Background Library: ${bgName}
Total episode duration: ${durNum} seconds (${singleClip ? '1 clip' : '2 clips x 15 seconds'}).
Synopsis: ${synopsis}

${VOICE_RULE}

${MOUTH_RULE}

${voiceHeader ? `Voice lock metadata (MUST appear identically in ${singleClip ? 'the clip' : 'BOTH clips'}):\n${voiceHeader}\n` : ''}
HOW TO FILL + OUTPUT RULES:
- Fill EVERY placeholder from the Synopsis / user-edited prompt text box only. Never hardcode names, places, or character counts.
- Every block MUST contain a mouth-lock line. No block may skip it.
- Block WITH dialog MUST use this exact shape:
${dialogBlock}
- Block WITHOUT dialog MUST contain exactly: No dialogue. Both mouths closed. No extra dialogue.
- Do NOT invent new dialogue. Only use dialogue from synopsis / from edited text box.
- Never write 2 or 3 dialogs in one block.
- Keep the visual setting, layout and lighting identical to the locked background ref in ALL blocks.
- Frame for ${ratio} aspect ratio. Consistent color palette across the episode.
- Output format EXACTLY:
===CLIP 1===
(Clip 1: full structure above, Timeline 00:00-00:15)
${singleClip ? '' : '===CLIP 2===\n(Clip 2: SAME Ref mapping + Background lock + Voice lock + Tone + STRICT RULES, Timeline ALSO 00:00-00:15, only block content differs)'}`;

    const raw = await callGemini(geminiApiKey, prompt, allImages, 2600);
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

    // Normalisasi timeline: tiap Clip selalu 00:00-00:15 (Vidgen render per clip).
    const normalizeClipTimeline = (txt) => {
      if (!txt) return '';
      let out = txt.replace(/\[(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\]/g, (m, h1, m1, h2, m2) => {
        let s1 = parseInt(h1, 10) * 60 + parseInt(m1, 10);
        let s2 = parseInt(h2, 10) * 60 + parseInt(m2, 10);
        // Wrap offset episode (mis. 15-30) kembali ke 0-15.
        const wrapped = ((n) => ((n % 15) + 15) % 15);
        s1 = wrapped(s1); s2 = wrapped(s2);
        if (s2 <= s1) s2 = s1 + 5;
        const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        return `[${fmt(s1)}-${fmt(s2)}]`;
      });
      return out;
    };
    clip1 = normalizeClipTimeline(clip1);
    clip2 = normalizeClipTimeline(clip2);

    // ===== Sanitizer final: satu template, tanpa placeholder, tanpa halu/loop =====
    const TONE_FALLBACK = 'Warm, slightly dim indoor lighting';
    const sanitizeFinal = (txt) => {
      if (!txt) return '';
      let out = txt;

      // (2) Token referensi seragam: @imageN -> Ref N.
      out = out.replace(/@image\s*(\d+)/gi, (m, n) => `Ref ${n}`);

      // (1) Buang header injeksi ganda (manifest/prefix) kalau masih ikut ke output.
      out = out.replace(/^Image references:[^\n]*\n*/i, '');
      out = out.replace(/^Use Ref \d+ as [^\n]*Keep the exact face[^\n]*\n*/i, '');
      // Voice:/Tone: yang nempel di atas header utama -> buang (nanti muncul sekali di posisinya).
      const headIdxRaw = out.indexOf('Generate ONE continuous');
      if (headIdxRaw > 0) {
        const top = out.slice(0, headIdxRaw)
          .split('\n')
          .filter(l => !/^\s*(Voice|Tone|Voice lock|Voice profile|Image references|Use Ref)\b/i.test(l));
        out = top.filter(l => l.trim()).join('\n') + (top.some(l => l.trim()) ? '\n' : '') + out.slice(headIdxRaw);
      }
      // Pastikan header utama jadi baris pertama.
      const headIdx = out.indexOf('Generate ONE continuous');
      if (headIdx > 0) out = out.slice(headIdx);

      // (3) Placeholder kurung siku -> fallback / buang. Cek dulu sebelum bracket dibersihkan.
      out = out.replace(new RegExp('^Tone:.*$', 'gm'), (line) => {
        // Baris Tone yang masih placeholder ([...] atau {...}) -> fallback default.
        if (/[[{][^\]}]*[\]}]/.test(line)) return `Tone: ${TONE_FALLBACK}, natural candid phone video look, soft shadows, natural skin tone, not overexposed, no cinematic bright lighting.`;
        return line;
      });
      out = out.replace(/\{[^{}\n]*\}/g, ''); // sisa kurung kurawal template
      // Sisa placeholder lain (mis. [aksi], [nama A]) dibuang, bukan ditinggal.
      out = out.replace(/\[[^\]\n]{0,80}\]/g, '');
      // Bersihkan kurung siku yatim hasil pembersihan (mis. "Position: .").
      out = out.replace(/[\[\]{}]/g, '');
      out = out.replace(/^(Position|Tone|Camera):\s*[.,]\s*$/gim, '');

      // (4) Elipsis di dialog -> koma; kata pemicu obrolan -> speaks/listens.
      out = out.replace(/(says in Indonesian[^\n"]*")([^"\n]*)(")/gi,
        (m, a, d, c) => a + d.replace(/\.{2,}|…+/g, ',').replace(/\s*,\s*,+/g, ',').trim() + c);
      out = out.replace(/\b(talking|chatting|ngobrol|berdiskusi)\b/gi, 'speaks');
      out = out.replace(/\bconversation\b/gi, 'speech');
      out = out.replace(/\s*\.{3,}\s*/g, ', ');
      out = out.replace(/\s*,\s*,+/g, ',');

      // (3/sisa) Rapi-rapikan spasi.
      out = out.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:])/g, '$1');
      out = out.replace(/\n{3,}/g, '\n\n').trim();
      return out;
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

    // JANGAN prepend Voice/Ref/Tone: clip dari Gemini sudah memuat semuanya (clipSkeleton).
    // Menempel lagi = header dobel. Cukup pastikan footer STRICT RULES lengkap kalau model memotong.
    const ensureFooter = (txt) => {
      if (!txt) return '';
      // Baris wajib STRICT RULES (4 baris). Tempel hanya yang belum ada, biar tidak dobel.
      const footer = [
        ['no music of any kind', 'No music of any kind: no background music, no score, no soundtrack, no song, no beat, no instruments, no humming, no ambient music.'],
        ['no voice-over', 'No voice-over, no narrator.'],
        ['no watermark', 'No text, no subtitles, no captions, no watermark, no logo.'],
        ['only natural', 'Only natural room / street sound, only dialogue above. No other speech.']
      ];
      const low = txt.toLowerCase();
      const need = footer.filter(([probe]) => !low.includes(probe)).map(([, line]) => line);
      return need.length ? `${txt}\n${need.join('\n')}` : txt;
    };

    res.json({
      prompt_clip1: ensureFooter(clip1),
      prompt_clip2: singleClip ? '' : ensureFooter(clip2),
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

