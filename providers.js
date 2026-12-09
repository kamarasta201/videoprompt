// providers.js - adapter video provider. Satu kontrak, banyak vendor.
// Tambah vendor baru = tulis satu objek adapter di bawah (3 fungsi), lalu set VIDEO_PROVIDER di .env.
// Server TIDAK boleh tahu bentuk request/response vendor: semua dinormalisasi di sini.
//
// Kontrak:
//   upload({ key, base64, mimeType, model, base })  -> { assetId, assetUrl, raw }
//   generate({ key, base, model, prompt, references, duration, ratio, resolution }) -> { jobId, status, raw }
//   job({ key, base, jobId })                       -> { status: 'succeeded'|'running'|'failed', resultUrl, errorMessage, raw }

function joinUrl(base, path) {
  return `${String(base).replace(/\/$/, '')}${path}`;
}

function pick(obj, paths) {
  for (const p of paths) {
    const v = p.split('.').reduce((a, o) => (a && o ? a[o] : undefined), obj);
    if (v) return v;
  }
  return null;
}

function normalizeStatus(s) {
  const v = String(s || '').toLowerCase();
  if (['succeeded', 'success', 'completed', 'complete', 'done', 'finished'].includes(v)) return 'succeeded';
  if (['failed', 'error', 'canceled', 'cancelled'].includes(v)) return 'failed';
  return 'running';
}

// ===== Format token referensi (beda vendor: "Ref N" vs "image N") =====
// style 'ref'   -> Ref 1: Bimo            + Ref 3: Angkringan 2
// style 'image' -> image 1 is Bimo. ...   + image 3 is the background. (nama TIDAK dikirim)
function refLabel(n, style) {
  return style === 'image' ? `image ${n}` : `Ref ${n}`;
}
function faceRefLine(n, name, style) {
  return style === 'image'
    ? `image ${n} is ${name}. Use image ${n} ONLY for ${name}'s face.`
    : `Ref ${n}: ${name}`;
}
function bgRefLine(n, name, style, opts) {
  const asStart = !!(opts && opts.startFrame);
  if (style === 'image') {
    return asStart
      ? `image ${n} is the EXACT starting frame (frame 00:00) and exact initial scene. Generate the video continuing naturally from image ${n} without altering the first frame, character positions, or camera angle. Use image ${n} ONLY for the background and first frame, NEVER for a face.`
      : `image ${n} is the background. Use image ${n} ONLY for the background, NEVER for a face.`;
  }
  return asStart
    ? `Ref ${n}: EXACT starting frame (frame 00:00) and exact initial scene of ${name}. Keep the first frame, positions, and camera angle unchanged.`
    : `Ref ${n}: ${name}`;
}
// Konversi dua arah Ref N <-> image N, gabungkan deklarasi jadi SATU blok, dedupe per nomor.
function toProviderStyle(text, style, bgIndex, opts) {
  let out = String(text || '');
  const bgNum = bgIndex ? String(bgIndex) : null;
  const rfOpts = { startFrame: !!(opts && opts.startFrame) };
  out = out.replace(/@image\s*(\d+)/gi, (m, n) => refLabel(n, style));
  // Token di body ikut gaya provider.
  if (style === 'image') out = out.replace(/\bRef\s+(\d+)\b/gi, 'image $1');
  else out = out.replace(/\bimage\s+(\d+)\b/gi, (m, n) => `Ref ${n}`);

  // Kumpulkan SEMUA baris deklarasi referensi (di mana pun), dedupe per nomor,
  // lalu cetak satu blok saja di posisi kemunculan pertama.
  const declRe = /^(?:Ref|image)\s*(\d+)\s*(?::|is|=)\s*(?:the\s+)?(.+)$/i;
  const refLines = new Map(); // nomor -> baris kanonik
  const kept = [];
  let blockPrinted = false;
  for (const line of out.split('\n')) {
    const t = line.trim();
    const m = t.match(declRe);
    if (!m) { kept.push(line); continue; }
    const n = String(m[1]);
    const rest = m[2];
    const isBg = /background|wide shot|exact starting frame/i.test(rest) || (bgNum && n === bgNum);
    const name = rest.split(/\.\s|\.$|,|;|\bUse (?:Ref|image)\b/i)[0].trim();
    // Baris background lama (gaya manapun) dinormalkan ke bentuk start-frame kalau opsinya aktif.
    const alreadyStart = /exact starting frame|EXACT starting frame|frame 00:00/i.test(line);
    const keepRaw = isBg && rfOpts.startFrame && alreadyStart;
    if (!refLines.has(n)) refLines.set(n, isBg ? bgRefLine(n, name || 'background', style, rfOpts) : faceRefLine(n, name, style));
    if (keepRaw) refLines.set(n, line.trim().replace(/\s+/g, ' '));
    if (!blockPrinted) { kept.push('\u0000REFS\u0000'); blockPrinted = true; }
  }
  if (!refLines.size) return out.replace(/\n{3,}/g, '\n\n');

  const refsText = [...refLines.keys()]
    .sort((a, b) => Number(a) - Number(b))
    .map(n => refLines.get(n))
    .join('\n');
  let joined = kept.join('\n').replace('\u0000REFS\u0000', refsText);
  if (!joined.includes(refsText)) joined = `${refsText}\n\n${joined}`;
  return joined.replace(/\n{3,}/g, '\n\n').trim();
}

const vidgen = {
  name: 'vidgen',
  defaultBase: 'https://vidgen.id/api/v1',
  defaultModel: 'gemini-omni-1.2-unlimited',
  defaultPublicBase: 'https://vidgen.id',
  defaultRefStyle: 'ref',
  defaultResolution: '720p',

  async upload({ key, base64, mimeType, model, base }) {
    const buf = Buffer.from(base64, 'base64');
    const form = new FormData();
    form.append('file', new Blob([buf], { type: mimeType || 'image/jpeg' }), 'reference.jpg');
    if (model) form.append('model', model);
    const r = await fetch(joinUrl(base, '/upload'), {
      method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.message || data.error || 'Upload gagal'), { status: r.status, detail: data });
    return {
      assetId: pick(data, ['asset.id', 'id', 'assetId']),
      assetUrl: pick(data, ['asset.file_url', 'asset.url', 'file_url', 'url']),
      raw: data
    };
  },

  async generate({ key, base, model, prompt, references, duration, ratio, resolution, publicBase }) {
    const pb = publicBase || this.defaultPublicBase;
    const refs = (references || []).map(r => {
      const id = typeof r === 'string' ? r : (r.assetId || r.id);
      const url = typeof r === 'object' && r.url ? r.url : null;
      const fullUrl = url ? (String(url).startsWith('http') ? url : `${pb}${url}`) : `${pb}/api/media/${id}`;
      return { type: 'image', assetId: id, url: fullUrl, file_url: fullUrl };
    });
    const body = {
      model: model || undefined,
      prompt: prompt || '',
      parameters: { duration: duration || '15', ratio: ratio || '16:9', resolution: resolution || '720p' },
      references: refs,
      reference_images: refs.map(r => r.url),
      images: refs.map(r => r.url),
      idempotencyKey: 'idm_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
    };
    const r = await fetch(joinUrl(base, '/generate'), {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.message || data.error || 'Generate gagal'), { status: r.status, detail: data });
    const job = data.job || data;
    return { jobId: job.id || job.jobId || null, status: job.status || null, raw: data };
  },

  async job({ key, base, jobId }) {
    const r = await fetch(joinUrl(base, `/jobs/${encodeURIComponent(jobId)}`), {
      headers: { Authorization: `Bearer ${key}` }
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.message || data.error || 'Job gagal dibaca'), { status: r.status, detail: data });
    const job = data.job || data;
    return {
      status: normalizeStatus(job.status),
      resultUrl: pick(job, ['result.url', 'resultUrl', 'video.url', 'output.0.url', 'url']),
      errorMessage: job.errorMessage || job.error || null,
      raw: data
    };
  }
};

// Nexabot (https://nexabot.id/developers) — auth `x-api-key`, media inline base64 (tanpa assetId),
// submit `POST /api/v1/api` -> { job_id }, status `GET /api/v1/jobs/:id` (status: queued|processing|done|failed),
// hasil `GET /api/v1/jobs/:id/download` (file, dihapus 30 menit setelah selesai).
const nexabot = {
  name: 'nexabot',
  defaultBase: 'https://nexabot.id',
  defaultModel: 'omni_flash',
  defaultPublicBase: '',
  defaultRefStyle: 'image',
  defaultResolution: '1080',
  needsInlineMedia: true,   // tidak ada /upload: gambar dikirim base64 per request
  canUpload: false,

  async upload() {
    throw Object.assign(new Error('Provider nexabot tidak memakai upload aset; gambar dikirim inline (base64).'), { status: 400 });
  },

  async generate({ key, base, model, prompt, references, duration, ratio, resolution, defaultResolution }) {
    const media = (references || [])
      .map(r => (typeof r === 'object' ? (r.dataUri || r.base64) : null))
      .filter(Boolean)
      .map(d => (String(d).startsWith('data:') ? d : `data:image/jpeg;base64,${d}`));
    if ((references || []).length && !media.length) {
      throw Object.assign(new Error('Tidak ada gambar referensi yang bisa dikirim (base64 kosong).'), { status: 400 });
    }
    // 0 gambar -> t2v, 1 gambar -> sfv, 2-5 gambar -> i2v (urutan media = urutan image 1..N)
    const mode = media.length === 0 ? 't2v' : (media.length === 1 ? 'sfv' : 'i2v');
    const ratioNum = /^\s*9\s*:\s*16/.test(String(ratio || '')) ? 2 : 1;
    const durNum = Math.min(15, Math.max(3, parseInt(duration, 10) || 15));
    // Default 1080 untuk nexabot; bisa diturunkan lewat VIDEO_RESOLUTION=720. Dibatasi 720/1080.
    const requestedRes = parseInt(resolution, 10) || parseInt(defaultResolution, 10) || 1080;
    const resNum = requestedRes >= 1080 ? 1080 : 720;
    const body = {
      model: model || 'omni_flash',
      mode,
      prompt: prompt || '',
      ratio: ratioNum,
      resolution: resNum,
      duration: durNum,
      ...(media.length ? { media } : {})
    };
    console.log('Nexabot media:', media.length, 'item, mode:', mode);
    const r = await fetch(joinUrl(base, '/api/v1/api'), {
      method: 'POST',
      headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || data.message || 'Generate gagal'), { status: r.status, detail: data });
    const jobId = data.job_id || data.jobId || data.job?.id || data.id || null;
    return { jobId, status: data.job?.status || 'queued', raw: data };
  },

  async job({ key, base, jobId }) {
    const r = await fetch(joinUrl(base, `/api/v1/jobs/${encodeURIComponent(jobId)}`), {
      headers: { 'x-api-key': key }
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || data.message || 'Job gagal dibaca'), { status: r.status, detail: data });
    const job = data.job || data;
    const status = normalizeStatus(job.status);
    return {
      status,
      // Hasil = endpoint download (file). Server mem-proxy + cache sendiri sebelum dikirim ke browser.
      resultUrl: status === 'succeeded' ? joinUrl(base, `/api/v1/jobs/${encodeURIComponent(jobId)}/download`) : null,
      errorMessage: job.error || null,
      progress: job.progress || null,
      cacheRequired: true,   // hasil = endpoint download, harus diunduh ke /uploads
      raw: data
    };
  }
};

// Contoh kerangka vendor lain (belum aktif; isi saat mau pakai):
// const example = {
//   name: 'example',
//   defaultBase: 'https://api.example.com/v1',
//   defaultPublicBase: 'https://cdn.example.com',
//   async upload({ key, base64, mimeType, base }) { /* ... */ return { assetId, assetUrl, raw }; },
//   async generate({ key, base, model, prompt, references }) { /* ... */ return { jobId, status, raw }; },
//   async job({ key, base, jobId }) { /* ... */ return { status: 'running', resultUrl: null, errorMessage: null, raw: {} }; }
// };

const PROVIDERS = { vidgen, nexabot /* , example */ };

function getProvider(name) {
  const p = PROVIDERS[name];
  if (!p) throw new Error(`VIDEO_PROVIDER "${name}" tidak dikenal. Pilihan: ${Object.keys(PROVIDERS).join(', ')}`);
  return p;
}

module.exports = { PROVIDERS, getProvider, normalizeStatus, refLabel, faceRefLine, bgRefLine, toProviderStyle };
