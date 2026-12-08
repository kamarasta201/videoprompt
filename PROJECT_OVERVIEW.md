# PROJECT_OVERVIEW

> Audit read-only, dibuat dari kondisi kode aktual (bukan asumsi). Tanggal audit: 8 Des 2026.
> Semua angka baris/file diverifikasi dengan `wc -l`, `grep`, dan pembacaan `sqlite_master`.

## Identitas

| Item | Nilai |
|---|---|
| Nama paket | `video-to-prompt-baru` (package.json, v1.0.0) |
| Judul UI | "Video to Prompt — Storyboard" |
| Fungsi | Generator prompt video (Vidgen / OmniFlash) + library karakter & drama dari SQLite |
| Entry point | `server.js` (`main` di package.json) |
| Port | `process.env.PORT` atau `3000` |
| Tab UI | `Upload Video` (MV dari lagu/video) · `Buat Drama` |

## Ukuran berkas

| Berkas | Baris | Ukuran | Catatan |
|---|---|---|---|
| `index.html` | 709 | 33 KB | CSS inline, tanpa framework, `onclick=` inline |
| `app.js` | 1533 | 77 KB | vanilla JS, 64 fungsi global |
| `server.js` | 1143 | 66 KB | Express + builder prompt + akses DB |
| `characters.db` | — | 11.9 MB | SQLite, **ikut ter-commit di git** |

## Teknologi (dari package.json + import)

| Lapis | Teknologi |
|---|---|
| Backend | Node.js + Express `^4.21.2` (satu file, tanpa layer) |
| Database | `better-sqlite3 ^11.10.0`, file `characters.db` |
| Upload | `multer ^2.0.1` — `multer({dest:'uploads/'})` dideklarasikan, **tidak pernah dipakai** |
| CORS | `cors ^2.8.5`, wildcard (`app.use(cors())`) |
| Frontend | HTML + CSS inline + JS vanilla, tanpa bundler/build step |
| AI teks | Google Gemini `gemini-3.5-flash-lite` |
| AI video | Vidgen `gemini-omni-1.2-unlimited` (`https://vidgen.id/api/v1`) |
| Skrip npm | **tidak ada** (`package.json` tanpa `scripts`) |
| Test runner | **tidak ada** |

## Isi database saat audit

| Tabel | Jumlah baris |
|---|---|
| `characters` | 7 |
| `dramas` | 1 |
| `episodes` | 3 |
| `backgrounds` | 1 |

Penyebab ukuran DB besar: kolom `base64` menyimpan character sheet penuh
(264 KB – 544 KB per karakter, total ~2.4 MB base64 + overhead).

## Status git

- Branch `main`, 5 commit terakhir: `017ced2 search char`, `621bfb0 Fix Character Library`, `67e5d68 fix regenerate`, `43c064c generate from video`, `43f2707 first commit`.
- Working tree **kotor**: `app.js`, `server.js`, `characters.db` modified (belum commit).
- `.gitignore` hanya berisi: `.env`, `.env.local`, `*.key`, `node_modules/`.
  → **`characters.db` tidak di-ignore** dan naik 3.8 MB → 11.9 MB di diff terakhir.

## Yang TIDAK dipakai runtime

- `uploads/` (kosong) + middleware `multer`.
- `.claude/skills/frontend-design` dan `skills-lock.json` (tooling editor).

## UNKNOWN

- Cara deployment produksi (hanya ada `PORT`), tidak ada Dockerfile/PM2/systemd di repo.
- Apakah `characters.db` sengaja di-commit (tidak ada dokumentasi).
- Apakah ada test/verifikasi di mesin lain di luar repo.
