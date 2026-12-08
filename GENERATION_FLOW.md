# GENERATION_FLOW

## Ringkasan

Ada dua jalur independen. Keduanya berakhir di titik yang sama:
`POST /api/vidgen/generate` → polling `GET /api/vidgen/jobs/:id` → `<video>`.

```
Jalur A (MV)     : video/lirik -> Gemini -> chunk0/1 (textarea) -> Vidgen
Jalur B (Drama)  : sinopsis + karakter + background -> Gemini -> dramaClip1/2 -> Vidgen
```

## Jalur A — Upload Video → MV (`#tab-mv`)

1. `analyzeVideo()` (`app.js:389`)
   - Ambil `File` lokal, buat `<video>` + `<canvas>` 320×180.
   - Seek 12 titik dalam 30 detik pertama, `toDataURL('image/jpeg', 0.6)`.
   - **Tidak ada upload file ke server**; frame dikirim sebagai base64 di body JSON.
2. `POST /api/analyze-frames` (`server.js:156`)
   - Validasi `geminiApiKey`; `charList` dari `characters[]` request.
   - `getCharacterImages()` ambil `base64` (fallback `thumbnail`) per nama dari SQLite.
   - Prompt menempel `VOICE_RULE` (manusia = boleh bicara; non-manusia = suara spesies saja).
   - `callGemini()` → teks 2 scene.
3. `SET` hasil: `#videoOutput`, lalu split regex `(?=Scene 2)` → `#chunk0-prompt`, `#chunk1-prompt`.
   `setPrompt()` menyimpan `_promptOriginal[id]` sebagai versi "asli" untuk tombol Reset.
4. Jalur prompt alternatif:
   - `makePalette()` → `POST /api/make-palette` → `lockedPalette` (in-memory).
   - `makeMV()` → `POST /api/make-mv` (server menambal baris `Color grading:` bila hilang).
   - `makeMVScene(1|2)` → `POST /api/make-mv-scene` (hanya scene terpilih yang ditimpa).
5. `generateVidgenVideo(sceneIndex)` (`app.js:564`)
   - Validasi: Vidgen key, isi textarea (`promptText` → `.value`, bukan `.innerText`).
   - Karakter dari slot (`mvCharacters`) yang punya `name` + (`assetId` | `base64`).
   - `assetId` ada → **reuse**, tanpa upload. Kosong → `POST /api/vidgen/upload` sekali,
     lalu `POST /api/characters` menyimpan `assetId`/`assetUrl` untuk generate berikutnya.
   - `POST /api/vidgen/generate` (`prompt`, `references[]`, `duration:'15'`, `ratio:'9:16'`).
   - Polling `setInterval` 5 detik; state per tombol (`btn.__vidgen`) supaya Scene 1 & 2
     tidak saling menimpa; guard `st.jobId !== myJob` membuang hasil polling basi.

## Jalur B — Buat Drama (`#tab-drama`)

1. Hierarki data: `loadDramas` → `onDramaChange` → `loadDramaSeasons` →
   `onDramaSeasonChange` → `loadDramaEpisodes` → `onDramaEpisodeChange`
   (memuat sinopsis, `prompt_clip1/2`, karakter tersimpan, background tersimpan).
2. Karakter: pilih dari Library SQLite (`renderDramaCharacterLibrary`), **bukan upload ulang**.
   `renderDramaVoiceLock` menampilkan `remark` karakter sebagai voice lock.
3. Background: Library gambar terpisah (`backgrounds`), multi-pilih, reuse `assetId`.
4. `generateDramaPrompt()` (`app.js:1221`) mengirim:
   `geminiApiKey` (round-robin `geminiKeys`), `dramaTitle`, `dramaDescription`,
   `season`, `episodeNumber` (`currentDramaEpisodeNumber()`), `episodeTitle`, `synopsis`,
   `duration` (`15/30/45/60/90`, default `30`), `characters` (ID), `background_id`,
   `aspectRatio` (default `9:16`).
5. Server `POST /api/drama/generate` (`server.js:663`)
   - Validasi: key, sinopsis tidak kosong, `ratio` whitelist
     (`9:16, 16:9, 1:1, 4:5, 3:4, 2:3, 21:9`).
   - Resolve karakter by ID → `name`, `type`, `remark`, `assetId`; resolve background by ID.
   - Bangun master template: header `Generate ONE continuous 15-second video...`,
     blok `Ref 1..N` (wajah) + `Ref N+1` (**hanya bila background dipilih**),
     `Camera:`, `Position:`, `Tone:`, `Voice profile:` (dari `remark`),
     `Timeline:` 3 blok (`0-5`/`5-10`/`10-15 seconds:`), `STRICT RULES` di paling bawah.
   - `callGemini(..., maxTokens ~4200)` → teks mentah berisi 2 clip.
6. Sanitasi berlapis (semua di `server.js`, setelah respons Gemini):
   - `normalizeClipTimeline()` — label jadi `N-M seconds:`, offset clip 2 di-wrap ke 0-15.
   - `sanitizeFinal()` — 7 tahap: header wajib di baris pertama, lock `Ref` wajib ada,
     pembuangan `[...]`/`{...}` + fallback tone, `@imageN → Ref N`, elipsis → koma,
     dedupe kalimat, pemindahan semua aturan audio ke satu `STRICT RULES` di akhir,
     pembuangan baris ekor yang terpotong.
7. Respons: `{ prompt_clip1, prompt_clip2, warnings[], voiceLock, aspectRatio,
   characters[], backgrounds[] }`.
   `warnings` = dialog < 5 kata per blok dan/atau `MAX_TOKENS`.
8. UI: `setPrompt('dramaClip1'|'dramaClip2')` + `showDramaWarnings()`.
   Kedua prompt **editable** (dialog boleh dihapus manual).
9. `[Simpan Episode]` → `saveDramaEpisode()` → `POST /api/episodes`
   - `id` dikirim bila episode dibuka dari dropdown; `undefined` bila episode baru.
   - Server: validasi durasi (`15/30/45/60/90`, maks 90), normalisasi `characters`
     & `background_id` jadi CSV, lalu UPDATE by `id` atau INSERT.
   - Bila `(drama_id, season, episode_number)` sudah ada tanpa `allow_overwrite` → `409`.
10. `[Generate Video]` → `generateDramaVideo(sceneIndex)` (`app.js:1394`)
    - `sanitizeDramaPrompt()` merapikan token `Ref` dari **deklarasi** (bukan kedekatan nama).
    - `references` = wajah (maks 3) lalu background; `assetId` dipakai ulang.
    - Kirim `ratio` dari input `#dramaAspect` (bukan hardcode) → polling 5 detik.

## Titik rawan pada alur

- **Dua sumber kebenaran prompt**: template di `server.js` dan `sanitizeDramaPrompt`
  di `app.js` harus sepakat soal penomoran Ref. Keduanya bisa saling merusak.
- **Penentuan nomor episode** bergantung pada dropdown (`data-epnum`) dan
  `currentDramaEpisodeId`. Keduanya wajib sinkron, kalau tidak Save akan menimpa episode lain.
- **`assetId` tidak terikat API key** Vidgen. Key/akun berganti = aset tidak dikenali,
  tanpa peringatan otomatis (harus upload ulang manual).
- **Editing manual tidak tervalidasi**: isi textarea dikirim apa adanya ke Vidgen.
