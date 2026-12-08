# TECHNICAL_DEBT

Disusun berdasarkan kondisi kode aktual. Urutan = prioritas dampak.

## Prioritas TINGGI

### 1. `characters.db` masuk git dan tumbuh setiap commit
- `characters.db` (11.9 MB) ter-track; diff terakhir `3821568 → 11923456 bytes`.
- Penyebab: `base64` character sheet disimpan sebagai TEXT di DB (264–544 KB per baris),
  dan setiap perubahan data ikut ter-commit.
- `.gitignore` hanya meng-ignore `.env`, `.env.local`, `*.key`, `node_modules/`.

### 2. Database tersaji publik tanpa auth
- `app.use(express.static(__dirname))` (`server.js:12`) menyajikan seluruh direktori,
  termasuk `GET /characters.db` → siapa pun yang bisa menjangkau port bisa mengunduh
  seluruh library (wajah + assetId).
- Aplikasi tidak punya autentikasi/otorisasi sama sekali; `cors()` wildcard.

### 3. `sanitizeFinal` — ~150 baris regex berurutan dalam satu route
- 7 tahap saling bergantung (header, lock Ref, placeholder, `@image`, dialog, dedupe,
  pemindahan STRICT RULES, pemotongan baris ekor) di dalam `POST /api/drama/generate`
  (~300 baris). Mengubah satu tahap bisa merusak tahap lain.
- Riwayat: beberapa bug produksi berasal dari sini (Ref dobel, timestamp dobel,
  STRICT RULES ganda, ekor terpotong).

### 4. Dua sumber kebenaran untuk prompt
- Template Drama di `server.js` (`/api/drama/generate`) dan `sanitizeDramaPrompt()`
  di `app.js` harus sepakat soal penomoran Ref dan penghapusan background.
- Template MV terpisah lagi (`/api/make-mv`, `/api/make-mv-scene`) dengan aturan berbeda.

### 5. Tidak ada test otomatis
- Lihat `TESTING_STATUS.md`. Semua jaminan mutu hari ini = `node --check` + uji manual.

## Prioritas SEDANG

### 6. Dependency dan folder yang tidak terpakai
- `multer` dipakai untuk membuat `upload` (`server.js:14`) yang tidak pernah dipanggil;
  `uploads/` kosong. Sisa dari alur lama.

### 7. Flag global lintas request
- `lastGeminiTruncated` (`server.js:92`) di-set per panggilan `callGemini` dan dibaca
  setelahnya. Dua request bersamaan dapat saling menimpa → warning `MAX_TOKENS`
  bisa muncul/hilang tanpa korelasi.

### 8. Integritas DB bergantung pada kode aplikasi
- Tidak ada `PRAGMA foreign_keys = ON` → `REFERENCES dramas(id)` tidak ditegakkan.
- Tidak ada `UNIQUE(drama_id, season, episode_number)` → duplikat hanya dicegah
  oleh pengecekan aplikasi (`409`) yang tidak atomik terhadap request paralel.

### 9. Campuran kunci id dan nama
- `characters.id` INTEGER, tetapi `episodes.characters` menyimpan ID hasil split koma.
- Sebagian jalur memakai `name` sebagai kunci (upsert `POST /api/characters`,
  `getCharacterImages(names)`, `refMap`), sebagian lain `id`.
- Rename karakter → baris baru (karena `name` UNIQUE), `assetId` lama tertinggal.

### 10. Body besar tanpa validasi skema
- `express.json({ limit: '50mb' })`; gambar dikirim/dikembalikan sebagai base64.
- Tidak ada validator skema (zod/joi). Validasi manual tersebar: durasi, ratio,
  `drama_id`, `season`, `episode_number`, `synopsis`.

### 11. Polling tanpa pembersihan saat konteks berubah
- `setInterval` 5000 ms disimpan pada `btn.__vidgen`; hanya dibersihkan saat tombol
  yang sama diklik lagi atau saat status akhir. Pindah tab / reload meninggalkan timer
  (sampai halaman di-unload).

### 12. Side effect otomatis yang tidak terlihat
- `saveCharacterToLibrary(idx)` terpicu setiap kali nama/remark slot berubah
  (`app.js:148-150`), sehingga setiap ketikan `change` menulis ke SQLite.

## Prioritas RENDAH

### 13. Logging minim
- `console.log`/`console.error`: 10 di `server.js`, 9 di `app.js`.
- Tidak ada level log, request log, durasi, atau ID korelasi. Prompt dicetak
  500 karakter pertama (`/api/vidgen/generate`), beberapa log memuat JSON respons vendor.
- Tidak ada redaksi: payload yang dicetak dapat memuat data sensitif.

### 14. Handler inline di HTML
- ~700 baris HTML dengan `onclick="fn(...)"`. Rename/penghapusan fungsi di `app.js`
  tidak memicu error saat load, hanya gagal senyap saat diklik.

### 15. Duplikasi penanganan error
- `/api/make-mv-scene` memeriksa `RATE_LIMIT` dua kali berturut-turut (baris berurutan
  di blok `catch`). Pola pemetaan error 429/401 disalin di 6 route.

### 16. Artefak tooling ikut repo
- `.claude/skills/frontend-design/` + `skills-lock.json` tidak dipakai runtime.

### 17. Ukuran file sumber
- Satu file 1500 baris (`app.js`) dan satu file 1140 baris (`server.js`) tanpa modul.
  Bukan masalah hari ini, tapi memperbesar biaya setiap perubahan.

## Hal yang sudah baik (jangan dirusak saat refactor)

- Validasi sisi server untuk durasi (`15/30/45/60/90`, maks 90) dan rasio aspek.
- `409` + `existingId` saat episode duplikat, dengan `allow_overwrite` eksplisit.
- Reuse `assetId` (upload Vidgen hanya sekali per aset) dan tombol upload-ulang manual.
- Guard polling per tombol (`st.jobId !== myJob`) yang mencegah hasil basi menimpa UI.
- Pemisahan `promptText()` (`.value`) vs `._promptOriginal` untuk tombol Reset.
- `sanitizeDramaPrompt` memakai peta `nomorLama → nomorBaru` satu pass
  (menggantikan pendekatan lookahead yang menyebabkan semua Ref jadi `Ref 3`).

