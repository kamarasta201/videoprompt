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
    name TEXT,
    gender TEXT,
    remark TEXT,
    assetId TEXT,
    assetUrl TEXT,
    base64 TEXT,
    thumbnail TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migrasi kalau tabel lama belum ada kolom remark / thumbnail
  try { db.exec(`ALTER TABLE characters ADD COLUMN remark TEXT`); } catch(e){}
  try { db.exec(`ALTER TABLE characters ADD COLUMN thumbnail TEXT`); } catch(e){}
  console.log('SQLite characters.db siap');
} catch(e) {
  console.log('SQLite gagal, pakai memory saja:', e.message);
  db = null;
}

async function callGemini(apiKey, prompt, images=[]) {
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
      generationConfig: { maxOutputTokens: 1200, temperature: 0.5 }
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
    const { vidgenApiKey, prompt, references, characterNames, duration, ratio, resolution, palette } = req.body;
    if (!vidgenApiKey) return res.status(400).json({ error: 'Vidgen API Key wajib' });
    let finalPrompt = prompt || '';
    const names = characterNames || [];
    if (names.length && !finalPrompt.includes('@image')) {
      finalPrompt = `Use ${names.map((n,i)=>`@image${i+1} as ${n}`).join(', ')}. Keep the exact face, hair, outfit from the reference. Do not change the character face. ` + finalPrompt;
    } else {
      names.forEach((n, i) => {
        const tag = `@image${i+1}`;
        if (finalPrompt.includes(n) && !finalPrompt.includes(tag)) finalPrompt = finalPrompt.replaceAll(n, `${n} ${tag}`);
      });
      const missing = names.filter((n,i)=>!finalPrompt.includes(`@image${i+1}`));
      if (missing.length) {
        const prefix = 'Use ' + missing.map((n,i)=>`@image${names.indexOf(n)+1} as ${n}`).join(', ') + '. Keep the exact face, hair, outfit from the reference. ';
        finalPrompt = prefix + finalPrompt;
      }
    }
    if (palette && palette.length && !finalPrompt.includes('Color grading')) {
      finalPrompt += `\n\nColor grading: [${palette.join(', ')}], consistent color grading across all scenes, do not change palette.`;
    }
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
    const rows = db.prepare('SELECT id, name, gender, remark, assetId, assetUrl, thumbnail, created_at FROM characters ORDER BY created_at DESC').all();
    // Potong thumbnail yang kegedean kalau ada yang ke-save full dulu
    rows.forEach(r => { if (r.thumbnail && r.thumbnail.length > 30000) r.thumbnail = ''; });
    res.json({ characters: rows });
  } catch(e){ res.status(500).json({ error: e.message }); }
});

app.post('/api/characters', (req, res) => {
  try {
    const { name, gender, remark, assetId, assetUrl, base64, thumbnail } = req.body;
    if (!name) return res.status(400).json({ error: 'Nama wajib' });
    if (!db) return res.json({ ok: true, id: Date.now() });
    const existing = db.prepare('SELECT id FROM characters WHERE name = ? AND COALESCE(remark,?) = COALESCE(remark,?)').get(name, remark||'', remark||'');
    if (existing) {
      db.prepare('UPDATE characters SET gender=?, remark=?, assetId=?, assetUrl=?, base64=?, thumbnail=? WHERE id=?').run(gender||'', remark||'', assetId||'', assetUrl||'', base64||'', thumbnail||'', existing.id);
      return res.json({ ok: true, id: existing.id, updated: true });
    }
    const info = db.prepare('INSERT INTO characters (name, gender, remark, assetId, assetUrl, base64, thumbnail) VALUES (?,?,?,?,?,?,?)').run(name, gender||'', remark||'', assetId||'', assetUrl||'', base64||'', thumbnail||'');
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

const PORT = 3000;
app.listen(PORT, ()=> console.log('Server jalan di http://localhost:'+PORT));

