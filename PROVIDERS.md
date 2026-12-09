# Provider video (adapter)

Prompt generator + UI tidak terikat satu vendor. Detail request/response vendor dikumpulkan di
`providers.js`; `server.js` hanya memanggil 3 fungsi: `upload`, `generate`, `job`.

## Konfigurasi (`.env`)

Salin `.env.example` → `.env` (sudah di-`.gitignore`). Semua nilai opsional.

| Variabel | Default | Fungsi |
|---|---|---|
| `GEMINI_BASE` | `https://generativelanguage.googleapis.com/v1beta` | base URL AI teks |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | model AI teks |
| `VIDEO_PROVIDER` | `vidgen` | nama adapter di `providers.js`: `vidgen` atau `nexabot` |
| `VIDEO_BASE` | default provider | base URL API video |
| `VIDEO_MODEL` | default provider | model video |
| `VIDEO_PUBLIC_BASE` | default provider | dipakai kalau provider mengembalikan URL relatif (asset/referensi) |
| `VIDEO_REF_STYLE` | ikut provider (`vidgen`=`ref`, `nexabot`=`image`) | gaya token referensi di prompt: `ref` (`Ref 1: Bimo`) atau `image` (`image 1 is Bimo`) |
| `VIDEO_BG_AS_START_FRAME` | `on` | background dipakai sebagai **frame pertama (00:00)** di prompt; `off` = perilaku lama (`image 3 is the background`) |
| `VIDEO_RESOLUTION` | ikut provider (`vidgen`=720p, `nexabot`=1080) | resolusi video yang dikirim ke vendor; nilai sah `720` / `1080` |
| `PORT` | `3000` | port server |

`server.js` membaca `.env` sendiri (parser 10 baris, tanpa dependency). Env dari shell menang.

## Provider yang tersedia

| Provider | Auth | Aset | Mode | Hasil | Token ref |
|---|---|---|---|---|---|
| `vidgen` | `Authorization: Bearer` | upload sekali → `assetId` (reuse) | prompt + `references[]` | JSON `job.result.url` | `Ref 1: Bimo` / `Ref 3: Angkringan 2` |
| `nexabot` | `x-api-key` | **inline base64** (`media[]`), tanpa upload | auto `t2v`→`sfv`→`i2v` dari jumlah gambar | endpoint download (file), kedaluwarsa 30 menit → di-cache server | `image 1 is Bimo` / `image 3 is the background.` (nama bg tidak dikirim) |

### Nexabot

Docs: <https://nexabot.id/developers>. Ringkas dari dokumentasi resmi:

- Base URL `https://nexabot.id`, base API `https://nexabot.id/api/v1`.
- Header `x-api-key: nxb_...`.
- Submit: `POST /api/v1/api` body `{ model:'omni_flash', mode, prompt, ratio, resolution, duration, media[] }` → **202** `{ job_id }`.
- `mode`: `t2v` (tanpa gambar), `sfv` (1 start-frame), `i2v` (1–5 gambar = ingredients). Adapter memilih otomatis dari jumlah referensi.
- `media[]`: base64 data URI (`data:image/jpeg;base64,...`), JPG/PNG/WEBP, maks 10 MB/gambar, body maks 80 MB.
  **Urutan `media[]` = urutan `Ref 1..N` di prompt.**
- `ratio`: `1` = 16:9, `2` = 9:16 (numerik, bukan string). `resolution`: `720` / `1080`. `duration`: 3–15 detik.
- Status: `GET /api/v1/jobs/:id` → `{ job: { status: queued|processing|done|failed, progress, error } }`, poll 2–5 detik.
- Hasil: `GET /api/v1/jobs/:id/download` (file). File dihapus 30 menit setelah selesai.
- Biaya: 0.15 kredit/request, 0.3 kredit/video; gratis dengan plan API Unlimited.

Konsekuensi di proyek ini:

- `assetId` **tidak dipakai**; server mengisi `base64` dari `characters.base64` / `backgrounds.base64`
  (`inlineRefData()`), jadi frontend tidak perlu berubah.
  Resolusi berlapis: **id DB → name → kolom assetId** (assetId beda namespace dengan id).
  Frontend mengirim `{ id, name, assetId, url, kind }`; kalau base64 tak ketemu → **400**
  (bukan diam-diam jadi `t2v`), dan adapter juga menolak bila `media[]` kosong.
- Tombol **⟳ upload ulang aset** disembunyikan (UI membaca `capabilities.upload === false`).
- Klien **tidak** memanggil `/api/vidgen/upload` sama sekali saat `capabilities.upload === false`
  (termasuk untuk karakter/background yang belum punya `assetId`): referensi dikirim sebagai
  `{ id, name, kind }` dan base64 diisi server. Tanpa ini, generate gagal di langkah upload.
- Status kartu menampilkan `(gambar siap - inline)` alih-alih `(belum ada assetId)`.
- Hasil video diunduh server ke `uploads/vid_<jobId>.mp4` dan disajikan di `/uploads/...`,
  supaya tidak hilang saat vendor menghapus file setelah 30 menit (`downloadToCache()`).
- `.env`: `VIDEO_PROVIDER=nexabot`, `VIDEO_MODEL=omni_flash`.
- Token referensi otomatis bergaya `image N` (`image 1 is Bimo` / `image 3 is the background.`,
  nama background **tidak** dikirim). Vidgen tetap `Ref N` + nama background.
  Override manual: `VIDEO_REF_STYLE=ref|image` di `.env`.


1. Tulis satu objek adapter di `providers.js` (lihat kerangka `example` di komentar):

```js
const vendorX = {
  name: 'vendorx',
  defaultBase: 'https://api.vendorx.com/v1',
  defaultModel: 'model-video-x',
  defaultPublicBase: 'https://cdn.vendorx.com',
  async upload({ key, base64, mimeType, model, base }) { /* ... */ return { assetId, assetUrl, raw }; },
  async generate({ key, base, model, prompt, references, duration, ratio, resolution, publicBase }) { /* ... */ return { jobId, status, raw }; },
  async job({ key, base, jobId }) { /* ... */ return { status: 'succeeded'|'running'|'failed', resultUrl, errorMessage, raw }; }
};
const PROVIDERS = { vidgen, vendorx };
```

2. Set `VIDEO_PROVIDER=vendorx` (+ `VIDEO_BASE`/`VIDEO_MODEL` bila perlu).
3. Tidak ada perubahan di `server.js`, `app.js`, `index.html`, maupun DB.

## Blok referensi: selalu satu blok

Prompt boleh datang dalam bentuk apa pun (blok `Ref N` lama, blok `image N`, atau keduanya,
termasuk nomor dobel) — `toProviderStyle()` merapikannya:

- semua baris deklarasi referensi dikumpulkan, **dedupe per nomor**, dicetak sebagai satu blok;
- urut nomor (wajah dulu, background terakhir);
- gaya `image`: nama background dibuang (`image 3 is the background.`);
- gaya `ref`: nama background dipertahankan (`Ref 3: Angkringan 2`);
- baris deklarasi yang nyelip setelah `Blok 1` dibuang.

Prompt episode lama di SQLite juga dirapikan saat dibuka (`normalizeLoadedDramaPrompts()`),
jadi textbox langsung bersih; DB baru berubah kalau Anda menekan **Simpan Episode**.

## Resolusi

- Default per provider: `vidgen` -> `720p`, `nexabot` -> `1080` (output 1080x1920 untuk `9:16`).
- Override global lewat `.env`: `VIDEO_RESOLUTION=720` atau `1080`.
- Urutan prioritas: `resolution` dari payload -> `VIDEO_RESOLUTION` -> default provider. Hasil selalu dibatasi ke 720/1080.
- Klien (`app.js`) tidak mengirim `resolution`, jadi yang berlaku adalah default provider / `.env`.
- `GET /api/video/provider` menampilkan nilai efektif di field `resolution`.

## Kontrak normalisasi

- `job()` **wajib** mengembalikan `status` ternormalisasi: `succeeded`, `running`, `failed`.
  Helper `normalizeStatus()` sudah menangani `Succeeded/success/completed/done/...` dan `failed/error/canceled`.
- `resultUrl` diambil dari beberapa kemungkinan field (`result.url`, `resultUrl`, `video.url`, `output[0].url`, `url`).
- Error dipetakan ke HTTP: `err.status` dipakai kalau ada (rate limit/401 dari vendor), selain itu 500.

## Endpoint

| Endpoint | Keterangan |
|---|---|
| `GET /api/video/provider` (alias `/api/vidgen/provider`) | `{ provider, model, base, providers[] }` — dipakai UI untuk info panel API keys |
| `POST /api/vidgen/upload` | body `{ vidgenApiKey \| videoApiKey, file: { base64, mimeType } }` |
| `POST /api/vidgen/generate` | body `{ vidgenApiKey, prompt, references[], duration, ratio, resolution }` |
| `GET /api/vidgen/jobs/:id` | query `?vidgenApiKey=` / `?videoApiKey=` / header `x-video-key` |

Nama route `/api/vidgen/*` dipertahankan demi kompatibilitas frontend; maknanya kini
"endpoint video" apa pun provider-nya.

## Batasan yang perlu diketahui

- **`assetId` tidak portabel antar vendor.** `characters.assetId` / `backgrounds.assetId` disimpan
  di SQLite dan hanya berlaku untuk vendor saat diunggah. Setelah ganti `VIDEO_PROVIDER`, pakai
  tombol **⟳ upload ulang aset** di kartu Library, atau kosongkan `assetId` lewat DB.
- **Bentuk API vendor berbeda.** Adapter harus menerjemahkan dukungan image-reference, parameter
  durasi/ratio, dan mekanisme polling vendor tersebut. Vendor tanpa polling perlu adapter yang
  mensimulasikan `job()`.
- `VIDEO_MODEL` jangan disamakan antar vendor.
- Parser `.env` sederhana: tidak mendukung multi-baris, ekspansi variabel, atau `${...}`.

## Background sebagai frame pertama

Dengan `VIDEO_BG_AS_START_FRAME=on` (default), baris referensi background menjadi:

```
image 3 is the EXACT starting frame (frame 00:00) and exact initial scene. Generate the video
continuing naturally from image 3 without altering the first frame, character positions, or
camera angle. Use image 3 ONLY for the background and first frame, NEVER for a face.
```

Gaya `ref` (Vidgen): `Ref 3: EXACT starting frame (frame 00:00) and exact initial scene of <nama>.`

Instruksi ke Gemini juga menambah: *Blok 1 starts EXACTLY at frame 00:00 of the background ref:
do not change framing, character positions, or camera angle in the first block.*

Urutan `references` **tidak** berubah (wajah dulu, background terakhir), jadi background tetap
`image 3` / `Ref 3`. Normalisasi idempoten: prompt lama `image 3 is the background` otomatis
dinaikkan ke bentuk start-frame saat dikirim.

## Verifikasi yang sudah dilakukan

- `STUB_PROVIDER_PASSED`: server dijalankan dengan `VIDEO_PROVIDER=stub` + `.env` berisi
  `GEMINI_MODEL=gemini-test-model`; upload/generate/polling lewat adapter stub, `GET /api/video/provider`
  mengembalikan `stub`, dan **tidak ada** panggilan ke domain vendor nyata.
- `VIDGEN_ADAPTER_PASSED`: adapter `vidgen` menghasilkan URL, header, dan body yang sama seperti
  implementasi lama (`/upload`, `/generate`, `/jobs/:id`), termasuk `idempotencyKey` dan
  `reference_images`.
- `NEXABOT_ADAPTER_PASSED`: adapter `nexabot` mengirim `x-api-key`, body `{ model, mode, ratio:2,
  resolution:720, duration:15, media[] }`; mode otomatis `t2v`/`sfv`/`i2v`; durasi di-clamp ke 15;
  `upload()` menolak; `done` → `succeeded` + `resultUrl` download + `cacheRequired`.
- `NEXABOT_E2E_PASSED`: server dengan `VIDEO_PROVIDER=nexabot` mengisi `media[]` base64 dari
  `characters`/`backgrounds` SQLite (tanpa `assetId`), `capabilities.upload=false`, lalu hasil
  di-cache ke `uploads/vid_<jobId>.mp4`, disajikan sebagai `/uploads/vid_<jobId>.mp4`, dan
  panggilan berikutnya memakai cache (tidak mengunduh ulang).
- `REF_BLOCK_DEDUP_PASSED`: prompt berisi dua blok (`Ref N` + `image N`) dan `image 3` dobel -> output hanya satu blok, 3 baris, `image 3` sekali, nama background dibuang (nexabot); `REF_BLOCK_DEDUP_VIDGEN_PASSED`: `Ref 1..3` + nama background utuh (vidgen) -> satu blok `Ref N: Nama`, tanpa token `image N`.
- `CLIENT_REF_BLOCK_PASSED`: `sanitizeDramaPrompt()` (frontend) melakukan dedupe per nomor + membuang blok ganda untuk kedua gaya.
- `RESOLUTION_PASSED`: adapter nexabot mengirim `resolution: 1080` (default), `720` bila payload atau `VIDEO_RESOLUTION=720`; tanpa override tetap 1080.
- `BG_START_FRAME_PASSED`: `VIDEO_BG_AS_START_FRAME=on` -> `image 3 is the EXACT starting frame (frame 00:00)…`; `=off` -> `image 3 is the background.` (perilaku lama); prompt lama dinaikkan & idempoten.
- `NO_UPLOAD_FOR_INLINE_PROVIDER_PASSED`: provider inline + karakter/background tanpa `assetId` -> **0** panggilan `/api/vidgen/upload`, refs `{id,name,kind}`, base64 diisi server. `VIDGEN_UPLOAD_STILL_WORKS_PASSED`: provider `vidgen` tetap upload 2 aset dan memakai `assetId` hasilnya.
- `CHARACTER_INLINE_MEDIA_PASSED`: payload `{id,name,assetId,kind}` -> `media[]` berisi 3 gambar asli (544 KB / 311 KB / 4.1 MB base64), mode `i2v`; fallback by `name` dan by `assetId` juga jalan; referensi yang tidak ada di DB -> HTTP 400 dengan pesan jelas.
