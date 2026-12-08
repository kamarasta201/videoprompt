# TESTING_STATUS

## Kondisi hari ini: tidak ada test otomatis di repo

| Item | Status | Bukti |
|---|---|---|
| Folder `test/`, `*.test.js`, `*.spec.js` | **tidak ada** | `find . -name '*test*' -not -path './node_modules/*'` → kosong |
| `scripts` di `package.json` | **tidak ada** | `package.json` hanya `name`, `version`, `main`, `dependencies` |
| CI (GitHub Actions / lain) | **tidak ada** | tidak ada `.github/`, tidak ada config CI |
| Test runner terpasang | tidak ada | `dependencies` hanya better-sqlite3, cors, express, multer |
| Fixture / golden file | tidak ada | — |

## Yang pernah dipakai (tapi tidak tersimpan)

Selama pengembangan, verifikasi dilakukan dengan skrip ad-hoc di `/tmp`
(harness `vm` untuk `app.js` + stub server Gemini), lalu **dihapus** setelah dipakai.
Artinya tidak ada regresi yang bisa diulang hari ini.

## Jaring pengaman yang tersedia sekarang

1. `node --check server.js` dan `node --check app.js` — hanya sintaks.
2. Uji manual endpoint murah tanpa biaya AI:
   - `GET /api/dramas`, `GET /api/characters`, `GET /api/backgrounds`
   - `POST /api/dramas`, `POST /api/episodes` (durasi divalidasi server)
   - `DELETE /api/dramas/:id`, `DELETE /api/characters/:id`, `DELETE /api/backgrounds/:id`
3. Prompt builder bisa diuji **tanpa biaya** dengan menyalin project ke `/tmp`,
   mengganti `callGemini` dengan stub, dan menjalankan server di `PORT` bebas
   (DB asli tidak tersentuh karena salinan memakai `characters.db` sendiri).
4. Uji perilaku UI bisa dilakukan via `vm` + DOM stub (pola yang sudah terbukti
   dipakai untuk tombol hapus, pencarian, dan upload-ulang aset).

## Cakupan yang belum diuji sama sekali

| Area | Risiko |
|---|---|
| `POST /api/drama/generate` (builder + `sanitizeFinal` + `normalizeClipTimeline`) | tinggi — 150+ baris regex berurutan |
| `sanitizeDramaPrompt()` (renumber `Ref`, buang background) | tinggi — sumber bug historis |
| `POST /api/episodes` (upsert, `409`, `allow_overwrite`, durasi) | tinggi — pernah menimpa episode |
| Reuse `assetId` (tidak upload ulang) | sedang |
| `GET /api/episodes/:id` (resolve `characters` + `background_id`) | sedang |
| `DELETE /api/dramas/:id` (cascade episode) | sedang |
| 4 endpoint MV (`analyze-frames`, `make-palette`, `make-mv`, `make-mv-scene`) | sedang |
| Polling job Vidgen (state per tombol, guard polling basi) | sedang |
| Semua jalur UI (tab, dropdown, library, pencarian) | sedang |

## Kebutuhan untuk Harness Engineering

Tanpa dependency baru pun cukup:

- **Runner**: `node:test` + `node:assert` (bawaan Node), dijalankan lewat `npm test`.
- **Isolasi DB**: salin `characters.db` ke direktori sementara
  (`fs.mkdtempSync`) lalu jalankan server dengan `cwd` salinan → DB asli aman.
- **Stub AI**: ganti `fetch` global atau sediakan titik injeksi; tidak boleh ada
  panggilan berbayar di test.
- **Golden file**: simpan input sinopsis/kasus + output prompt yang diharapkan di
  `tests/fixtures/` supaya perubahan template terdeteksi sebagai diff.

## UNKNOWN

- Apakah ada test/verifikasi di mesin atau lingkungan lain di luar repo ini.
- Apakah pernah ada percobaan CI yang dihapus (tidak ada jejak di git history).

---

# Rekomendasi Rancangan Harness Engineering

Berbasis kondisi aktual: risiko terbesar ada di **prompt builder + sanitizer** dan
**konsistensi DB**, bukan di UI. Jadi harness difokuskan ke sana, dan wajib
**nol panggilan API berbayar**.

## Prinsip

1. Tanpa dependency baru. Pakai `node:test` + `node:assert` (bawaan Node) dan `npx`-free.
2. Semua test jalan tanpa jaringan: `fetch` ke Gemini/Vidgen distub.
3. DB asli tidak pernah disentuh: setiap test memakai salinan di `fs.mkdtempSync()`.
4. Golden file, bukan assert longgar: perubahan template harus muncul sebagai diff.

## Lapis 1 — Golden prompt test (nilai tertinggi)

Kasus minimum di `tests/fixtures/`:

| Fixture | Yang diuji |
|---|---|
| `drama-2char-bg.json` | 2 karakter + background → Ref 1,2 wajah; Ref 3 background |
| `drama-2char-nobg.json` | 2 karakter tanpa background → nol `Ref 3` |
| `drama-3char-bg.json` | 3 karakter + background → Ref 1..3 wajah, Ref 4 background |
| `drama-1char-nobg.json` | 1 karakter → hanya Ref 1 |
| `drama-durasi-15.json` | 15 detik → 1 clip, tanpa `prompt_clip2` |
| `drama-sinopsis-tanpa-dialog.json` | semua blok `No dialogue. Both mouths closed.` |

Asersi wajib (satu test per aturan, bukan satu test raksasa):
`Ref` berurutan tanpa dobel · nol `@image` · nol `[`, `]`, `{`, `}` · `starting frame` tidak muncul ·
`STRICT RULES:` tepat 1× di baris terakhir · label `0-5/5-10/10-15 seconds:` tanpa dobel ·
`Voice profile:` 1×, `Tone:` 1×, keduanya sebelum `Timeline:` · dialog hanya di dalam Timeline.

Cara menjalankan tanpa biaya: salin `server.js` + `app.js` ke direktori sementara,
jalankan server di `PORT` acak, dan stub `global.fetch` di dalam proses test
untuk URL Gemini/Vidgen.

## Lapis 2 — Contract test endpoint (tanpa AI)

Boot server dengan DB salinan. Uji:
`POST /api/dramas` → `GET /api/dramas` · `POST /api/episodes` (durasi 120 → `400`) ·
duplikat (drama, season, ep) tanpa `id` → `409` + `existingId` · simpan dengan `id` → `200` update ·
`allow_overwrite: true` → menimpa · `DELETE /api/dramas/:id` menghapus episode, karakter &
background tetap · `GET /api/episodes/:id` me-resolve `characters` + `background_id` ·
`POST`/`DELETE /api/characters` dan `/api/backgrounds` (upsert by `name`, `assetId` lama dipertahankan).

## Lapis 3 — Unit test sanitizer

`sanitizeDramaPrompt` (frontend) dan `normalizeClipTimeline` + `sanitizeFinal` (server)
diuji langsung sebagai fungsi dengan input "nakal" yang pernah menghasilkan bug:
`Ref 3 = Bimo` / `Ref 3 = Pak Arya` / `Ref 3 = Angkringan 2` → `Ref 1/2/3`;
`[00:00-00:05] Blok 1:` → `0-5 seconds:` sekali; output berakhir `... no extra speech. Both`
→ ekor dibuang; `Tone: [tone/suasana]` → fallback `Warm, slightly dim indoor lighting`.

## Lapis 4 — Smoke test frontend tanpa browser

Harness `vm` + DOM stub (pola yang sudah terbukti dipakai) untuk:
semua `onclick="fn(...)"` di `index.html` punya definisi di `app.js` (deteksi rename senyap) ·
`nextDramaEpisodeNumber()` saat dropdown `-- Episode Baru --` · `unpickDramaChar` /
`unpickDramaBg` tidak memanggil API · `reuploadCharacterAsset` memakai `assetId` baru.

## Lapis 5 — Guardrail non-test

- `npm run check` = `node --check server.js && node --check app.js && node --test`.
- `npm test` dijalankan sebelum commit; tambahkan ke `.gitignore`-plan: `characters.db`.
- Satu smoke script manual untuk uji asap ke vendor (ditandai eksplisit "biaya API"),
  tidak pernah dipanggil otomatis.

## Urutan eksekusi yang disarankan

1. Lapis 3 (sanitizer) — termurah, langsung menutup bug historis.
2. Lapis 1 (golden prompt) — paling melindungi nilai produk.
3. Lapis 2 (contract) — melindungi data pengguna (episode tidak tertimpa).
4. Lapis 4 (smoke UI) — menutup regresi tombol/fungsi.
5. Baru setelah itu: refactor `sanitizeFinal` / pemisahan template.

## Yang TIDAK disarankan sekarang

Refactor besar `server.js`, memecah template MV, atau mengubah skema DB **sebelum**
Lapis 1-3 ada — tanpa jaring pengaman, refactor pada area ini berulang kali
menghasilkan regresi prompt.

