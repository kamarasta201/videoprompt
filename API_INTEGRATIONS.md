# API_INTEGRATIONS

## Ringkasan vendor

| Vendor | Base | Model | Auth |
|---|---|---|---|
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.5-flash-lite` | API key di **query string** |
| Vidgen | `https://vidgen.id/api/v1` | `gemini-omni-1.2-unlimited` | `Authorization: Bearer <key>` |

Konfigurasi ada di `.env` (lihat `PROVIDERS.md` dan `.env.example`). Adapter vendor ada di `providers.js`.

## 1. Gemini `generateContent`

```
POST /v1beta/models/gemini-3.5-flash-lite:generateContent?key=<GEMINI_API_KEY>
body: { contents:[{parts:[{text}, {text:label}, {inlineData:{mimeType,data}}]}],
        generationConfig:{ maxOutputTokens, temperature:0.5 } }
```

Implementasi: `callGemini()` (`server.js:93`).

- `parts` disusun: teks prompt → untuk tiap gambar, opsional teks `label`
  (penanda "frame video" vs "character sheet"), lalu `inlineData` base64.
- `maxTokens` default `1200`; `POST /api/drama/generate` memakai ±`4200`.
- `temperature` tetap `0.5`, tidak dapat dikonfigurasi dari UI.
- `lastGeminiTruncated` di-set dari `finishReason === 'MAX_TOKENS'` (global, lintas request).
- Error dipetakan: `RATE_LIMIT`/`429` → `429`, `API key not valid`/`401`/`UNAUTHENTICATED` → `401`,
  lainnya `500`. **Semua error di-throw**, tidak pernah di-return sebagai teks.

Pemakai:

| Endpoint | Input | Keluaran |
|---|---|---|
| `POST /api/analyze-frames` | 12 frame base64 + character sheet | teks 2 scene (MV) |
| `POST /api/make-palette` | lirik + songData | daftar warna hex |
| `POST /api/make-mv` | lirik, karakter, perspektif, relationship, palette | teks 2 scene |
| `POST /api/make-mv-scene` | idem + `scene: 1|2` | 1 scene (3 blok) |
| `POST /api/drama/generate` | sinopsis, karakter, background, durasi, ratio | 2 prompt clip |

Gambar yang dikirim ke Gemini diambil dari SQLite: `getCharacterImages()` (`server.js:137`),
`base64` penuh (fallback `thumbnail`), plus gambar `backgrounds` untuk jalur drama.

## 2. Vidgen

### 2a. Upload aset

```
POST /api/v1/upload            (server: POST /api/vidgen/upload)
multipart: file=<jpeg>, model=gemini-omni-1.2-unlimited
header: Authorization: Bearer <VIDGEN_KEY>
```

- Base64 dari body JSON diubah ke `Buffer` → `Blob('image/jpeg')`.
- Nama file selalu `character.jpg` (juga untuk background).
- Respons dipakai defensif: `uploadData.asset.id || uploadData.id`,
  URL dari `asset.file_url || asset.url || file_url || url`.
- `assetId` **disimpan balik** ke SQLite (`characters`/`backgrounds`) agar tidak upload ulang.

### 2b. Generate video

```
POST /api/v1/generate          (server: POST /api/vidgen/generate)
body: {
  model: 'gemini-omni-1.2-unlimited',
  prompt: <teks final dari frontend, apa adanya>,
  parameters: { duration:'15', ratio:'9:16'|input, resolution:'720p' },
  references: [{ type:'image', assetId, url, file_url }],
  reference_images: [url...], images: [url...],
  idempotencyKey: 'idm_<rand><ts>'
}
```

- Server **tidak** menempel prefix `Ref`/`@image` lagi — satu template di frontend
  (`sanitizeDramaPrompt`) + satu di server (`/api/drama/generate`) untuk prompt-nya.
- URL referensi: kalau bukan `http`, ditempeli `https://vidgen.id`; kalau `assetId`
  tanpa URL → `https://vidgen.id/api/media/<id>`.
- `idempotencyKey` dibuat acak tiap request (tidak dipakai untuk dedupe di sisi kita).
- Respons: `{ jobId: job.id || job.jobId, status, raw }`.

### 2c. Polling job

```
GET /api/v1/jobs/:id?vidgenApiKey=<key>     (server: GET /api/vidgen/jobs/:id)
```

- Dipoll frontend tiap **5000 ms**; status `Succeeded`/`succeeded` → tampilkan `<video>`,
  `Failed`/`failed` → pesan error, selain itu teks status.

## 3. Pengelolaan API key

- Diisi di panel `API keys` (`index.html:352`), disimpan di `localStorage`:
  `geminiKeys` (array, satu key per baris), `geminiApiKey`, `vidgenApiKey`.
- Gemini: `getNextGeminiKey()` round-robin; frontend retry hanya untuk
  `rate limit`/`429`/`API key not valid`/`401`.
- Key dikirim **setiap request** ke backend kita sendiri, lalu diteruskan ke vendor.
  Tidak ada kolom/env server untuk key; tidak ada enkripsi di `localStorage`.
- Gemini key berada di URL (query string), sehingga tercatat di log akses/proxy apa pun.

## 4. Yang tidak terintegrasi (tapi terkait)

- `multer` + folder `uploads/`: tidak dipakai. Tidak ada file yang tersimpan di disk
  untuk gambar/dokumen; semua lewat base64 di SQLite/JSON.
- Tidak ada webhook/callback dari Vidgen; semuanya polling.

## UNKNOWN

- Skema lengkap respons Vidgen (`/upload`, `/generate`, `/jobs/:id`) — kode membacanya
  secara defensif, bukan dari dokumentasi resmi yang tersimpan di repo.
- Batas kuota / rate limit / harga kedua vendor.
- Perilaku resmi `assetId` saat API key/akun Vidgen berganti (kode mengasumsikan aset
  tetap valid sampai di-upload ulang manual).
