# ARCHITECTURE

## Bentuk sistem

Monolit 3 berkas tanpa layer. `server.js` memegang routing, builder prompt, sanitizer,
akses SQLite, dan integrasi AI dalam satu closure global. Frontend memanggil fungsi
global lewat atribut `onclick=` inline di `index.html`.

```
browser (index.html + app.js)
  |  fetch JSON  (API key ikut di body request)
  v
Express server.js  --better-sqlite3-->  characters.db
  |
  +--> Gemini  generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite
  +--> Vidgen  vidgen.id/api/v1  (/upload, /generate, /jobs/:id)
```

## Struktur UI (`index.html`)

| Baris | Elemen | Isi |
|---|---|---|
| 352 | `<h2>API keys</h2>` | panel key, di luar tab (dipakai bersama) |
| 370 | `#tab-mv` | tab `Upload Video` |
| 374 | `<h2>Karakter</h2>` | slot karakter + library grid + pencarian |
| 396 | `<h2>Sumber</h2>` | video/lirik; `#videoOutput` (baris 409) hasil analisa |
| 435 | `<h2>Palette</h2>` | palette terkunci (`lockedPalette`) |
| 447 | `<h2>Scene</h2>` | `#chunk0-prompt` (457), `#chunk1-prompt` (465) |
| 479 | `<h2>Generate video</h2>` | 2 tombol Scene → Vidgen |
| 492 | `#tab-drama` | tab `Buat Drama` |
| 497 | `<h2>Drama & Episode</h2>` | dropdown drama/season/episode + durasi + aspect + sinopsis |
| 599 | `<h2>Karakter, Background & Voice Lock</h2>` | Library karakter, Library background, voice lock |
| 661 | `<h2>Prompt Clip & Simpan Episode</h2>` | `#dramaClip1` (672), `#dramaClip2` (680), `#dramaWarnings` (687) |
| 693 | `<h2>Generate video</h2>` | 2 tombol Scene → Vidgen |

## Skema database (dibaca dari `sqlite_master`)

```sql
characters  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
            gender TEXT, type TEXT, remark TEXT,
            assetId TEXT, assetUrl TEXT, base64 TEXT, thumbnail TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            -- + UNIQUE INDEX idx_characters_name_unique(name)

dramas      id TEXT PRIMARY KEY, title TEXT, description TEXT

backgrounds id TEXT PRIMARY KEY, name TEXT UNIQUE, drama_id TEXT,
            assetId TEXT, assetUrl TEXT, base64 TEXT, thumbnail TEXT

episodes    id TEXT PRIMARY KEY, drama_id TEXT REFERENCES dramas(id),
            season TEXT, episode_number TEXT, title TEXT, synopsis TEXT,
            prompt_clip1 TEXT, prompt_clip2 TEXT, duration TEXT,
            characters TEXT, background_id TEXT
```

Catatan penting:

- **Foreign key tidak ditegakkan**: `server.js:23` tidak menjalankan `PRAGMA foreign_keys = ON`.
  `REFERENCES dramas(id)` hanya dokumentasi. Konsistensi episode saat drama dihapus
  dilakukan manual (transaksi) di `DELETE /api/dramas/:id`.
- **Tidak ada `UNIQUE(drama_id, season, episode_number)`**. Proteksi "episode sudah ada"
  murni di level aplikasi (`409` + `existingId`), bukan constraint DB.
- Migrasi = `ALTER TABLE ... ADD COLUMN` dibungkus `try { } catch(e) {}` saat boot
  (`server.js:37-40`, `69`). Tidak ada tabel versi skema.
- `episodes.characters` dan `background_id` = daftar ID dipisah koma (TEXT), sengaja
  bukan FK supaya 1 episode bisa punya banyak karakter/background.

## Endpoint (23)

| Grup | Endpoint |
|---|---|
| Static | `GET /` |
| Gemini / MV | `POST /api/analyze-frames`, `/api/make-palette`, `/api/make-mv`, `/api/make-mv-scene` |
| Vidgen | `POST /api/vidgen/upload`, `POST /api/vidgen/generate`, `GET /api/vidgen/jobs/:id` |
| Karakter | `GET/POST /api/characters`, `GET/DELETE /api/characters/:id` |
| Drama | `GET/POST /api/dramas`, `DELETE /api/dramas/:id`, `GET /api/dramas/:dramaId/seasons`, `GET /api/dramas/:dramaId/episodes` |
| Background | `GET/POST /api/backgrounds`, `GET/DELETE /api/backgrounds/:id` |
| Episode | `GET /api/episodes/:id`, `POST /api/episodes` |
| Prompt drama | `POST /api/drama/generate` |

## State global (in-memory, hilang saat reload)

Frontend (`app.js`): `mvCharacters` (+ `window.mvCharacters`), `lockedPalette`,
`geminiKeys`, `geminiApiKey`, `geminiKeyIndex`, `vidgenApiKey`, `_promptOriginal{}`,
`dramaSelectedChars`, `dramaSelectedBackgrounds`, `dramaListCache`,
`currentDramaEpisodeId`, `lastVidgenBtn`, dan `btn.__vidgen {jobId, timer, label}`.

Backend (`server.js`): `db`, `lastGeminiTruncated` (module-level, dibaca lintas request).
