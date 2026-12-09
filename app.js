// app.js - Video to Prompt + SQLite Library + Remark + Thumbnail Kompress - FIXED
let mvCharacters = []; window.mvCharacters = mvCharacters;
let lockedPalette = [];
let vidgenApiKey = localStorage.getItem('vidgenApiKey') || '';
// Kemampuan provider video aktif (diisi dari /api/video/provider). Default: anggap bisa upload.
let videoCapabilities = { upload: true, inlineMedia: false, refStyle: 'ref' };
let geminiKeys = JSON.parse(localStorage.getItem('geminiKeys') || '[]');
if (!geminiKeys.length && localStorage.getItem('geminiApiKey')) geminiKeys = [localStorage.getItem('geminiApiKey')];
let geminiApiKey = geminiKeys[0] || '';
let geminiKeyIndex = 0;
function getNextGeminiKey(){
  if (!geminiKeys.length) return geminiApiKey;
  const k = geminiKeys[geminiKeyIndex % geminiKeys.length];
  geminiKeyIndex = (geminiKeyIndex + 1) % geminiKeys.length;
  return k;
}

// ===== Prompt editable: textarea + Copy + Reset ke asli =====
// _promptOriginal[id] = teks asli dari Gemini/analisa, disimpan waktu pertama ditulis.
// Reset mengembalikan ke teks itu. Kalau user edit, origin-nya TIDAK ikut berubah.
const _promptOriginal = {};

// Baca isi terkini. .value, BUKAN .textContent/.innerText:
// di <textarea>, .textContent/.innerText = teks default (bukan hasil editan user).
function promptText(id){
  const el = document.getElementById(id);
  if (!el) return '';
  return (typeof el.value === 'string') ? el.value : (el.textContent || '');
}

// Tulis prompt baru + simpan sebagai "asli" untuk Reset.
// Pakai .value juga, biar editan sebelumnya benar-benar tertimpa.
function setPrompt(id, text){
  const el = document.getElementById(id);
  if (!el) return;
  const val = text || '';
  if (el.tagName === 'TEXTAREA') { el.value = val; _promptOriginal[id] = val; }
  else { el.textContent = val; _promptOriginal[id] = val; }
}

async function copyPrompt(id){
  const text = promptText(id);
  if (!text.trim()) return alert('Prompt masih kosong.');
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      // fallback: browser tanpa Clipboard API (mis. http non-localhost)
      const ta = document.getElementById(id);
      ta.select(); document.execCommand('copy');
      window.getSelection().removeAllRanges();
    }
    flashButton(id, 'Tersalin!');
  } catch(e){
    alert('Gagal copy: '+e.message+'\nBlok manual aja isinya, semua sudah terseleksi.');
    const ta = document.getElementById(id); if (ta && ta.select) ta.select();
  }
}

function resetPrompt(id){
  const orig = _promptOriginal[id];
  if (typeof orig === 'undefined') return alert('Belum ada versi asli untuk dibalikin.');
  if (!confirm('Balikin prompt ini ke versi asli dari Gemini? Editan kamu akan hilang.')) return;
  const el = document.getElementById(id);
  if (el && el.tagName === 'TEXTAREA') el.value = orig; else if (el) el.textContent = orig;
}

// Umpan balik kecil di tombol Copy, biar user tahu berhasil.
// Pakai nextElementSibling, JANGAN querySelector dari parentElement:
// untuk #mvOutput parent-nya <section>, jadi querySelector bisa nemu
// .prompt-actions milik Scene 1 dan salah tombol yang kedip.
function flashButton(id, msg){
  const ta = document.getElementById(id);
  const box = ta && ta.nextElementSibling;
  if (!box || !box.classList || !box.classList.contains('prompt-actions')) return;
  const copyBtn = box.querySelector('button');
  if (!copyBtn) return;
  const asli = copyBtn.textContent;
  copyBtn.textContent = msg; copyBtn.disabled = true;
  setTimeout(()=>{ copyBtn.textContent = asli; copyBtn.disabled = false; }, 1200);
}

// HANYA 1 saveKeys - yang split per baris. Yang lama sudah dihapus.
function saveKeys(){
  const gRaw = document.getElementById('geminiKey')?.value || '';
  geminiKeys = gRaw.split('\n').map(s=>s.trim()).filter(Boolean);
  if (geminiKeys.length) { localStorage.setItem('geminiKeys', JSON.stringify(geminiKeys)); geminiApiKey = geminiKeys[0]; }
  const v = document.getElementById('vidgenKey')?.value;
  if(v){ vidgenApiKey=v; localStorage.setItem('vidgenApiKey', v); }
  alert(`Key tersimpan: ${geminiKeys.length} Gemini key`);
}
window.mvCharacters = mvCharacters;

function makeThumbnail(dataUrl, maxSize=150, quality=0.7){
  return new Promise((resolve, reject)=>{
    const img = new Image();
    img.onload = ()=>{
      const canvas = document.createElement('canvas');
      let w = img.width, h = img.height;
      if (w > h) { if (w > maxSize) { h = h * maxSize / w; w = maxSize; } }
      else { if (h > maxSize) { w = w * maxSize / h; h = maxSize; } }
      canvas.width = Math.round(w); canvas.height = Math.round(h);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const out = canvas.toDataURL('image/jpeg', quality);
      resolve(out.split(',')[1]);
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

async function saveCharacterToLibrary(idx){
  const c = mvCharacters[idx];
  if (!c || !c.name || !c.base64) return;
  try {
    let thumbToSave = c.thumbnail || '';
    if (!thumbToSave || thumbToSave.length > 30000) {
      try {
        thumbToSave = await makeThumbnail('data:image/jpeg;base64,' + c.base64, 150, 0.7);
        c.thumbnail = thumbToSave;
      } catch(e){ thumbToSave = ''; }
    }
    const r = await fetch('/api/characters', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: c.name, gender: c.gender||'', remark: c.remark||'', assetId: c.assetId||'', assetUrl: c.assetUrl||'', base64: c.base64, thumbnail: thumbToSave })
    });
    const d = await r.json();
    console.log('Tersimpan ke SQLite:', c.name, c.remark, d);
    loadCharacterLibrary();
  } catch(e){ console.log('Gagal save ke SQLite:', e.message); }
}

function addCharacterSlot(){
  const wrap = document.getElementById('charactersWrap');
  const idx = mvCharacters.length;
  mvCharacters.push({ name:'', gender:'', remark:'', base64:'', thumbnail:'', assetId:'', assetUrl:'' });
  window.mvCharacters = mvCharacters;
  const div = document.createElement('div');
  div.className='char-slot'; div.style.cssText='border:1px solid #ddd;padding:10px;margin:8px 0;border-radius:8px';
  div.innerHTML = `<b>Karakter ${idx+1}</b><br>
    <select class="char-library" style="width:100%;padding:6px;margin:4px 0" onchange="pickFromLibrary(this, this.value)"><option value="">-- Pilih dari Library (SQLite) --</option></select>
    <div class="char-library-list" style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0"></div>
    <input type="text" placeholder="Nama, misal Kams" class="char-name" style="width:45%;padding:6px;margin:4px">
    <input type="text" placeholder="Gender / pronoun, misal he/him" class="char-gender" style="width:45%;padding:6px;margin:4px"><br>
    <input type="text" placeholder="Remark, misal: topi biru, rambut berantakan, versi hujan" class="char-remark" style="width:95%;padding:6px;margin:4px"><br>
    <input type="file" accept="image/*" class="char-sheet">
    <span class="char-status" style="font-size:12px;color:#666">Belum upload</span>
    <br><button type="button" onclick="saveCharacterToLibrary(${idx})" style="margin-top:6px;padding:6px 10px">Simpan ke Library (SQLite)</button>`;
  div.querySelector('.char-name').addEventListener('change', e=>{ mvCharacters[idx].name=e.target.value; window.mvCharacters=mvCharacters; refreshPerspective(); saveCharacterToLibrary(idx); });
  div.querySelector('.char-gender').addEventListener('input', e=>{ mvCharacters[idx].gender=e.target.value; });
  div.querySelector('.char-remark').addEventListener('change', e=>{ mvCharacters[idx].remark=e.target.value; saveCharacterToLibrary(idx); });
  div.querySelector('.char-sheet').addEventListener('change', async e=>{
    const f=e.target.files[0]; if(!f) return;
    const r=new FileReader();
    r.onload=async()=>{
      const fullBase64 = r.result.split(',')[1];
      mvCharacters[idx].base64 = fullBase64;
      mvCharacters[idx].assetId = ''; mvCharacters[idx].assetUrl = '';
      window.mvCharacters = mvCharacters;
      // Gambar baru = karakter baru: buang video lama dari layar.
      clearVidgenResults();
      div.querySelector('.char-status').textContent='OK: '+f.name;
      try {
        const thumb = await makeThumbnail(r.result, 150, 0.7);
        mvCharacters[idx].thumbnail = thumb;
        saveCharacterToLibrary(idx);
        let img = div.querySelector('.char-thumb-preview');
        if (!img) { img = document.createElement('img'); img.className='char-thumb-preview'; img.style.cssText='width:72px;height:72px;object-fit:cover;border-radius:8px;border:1px solid #ccc;margin-top:6px;display:block'; div.appendChild(img); }
        img.src = 'data:image/jpeg;base64,' + thumb;
      } catch(err){ console.log('Thumbnail gagal:', err.message); }
    };
    r.readAsDataURL(f);
  });
  wrap.appendChild(div);
  refreshPerspective();
  loadCharacterLibrary();
}
function refreshPerspective(){
  const sel=document.getElementById('perspective');
  if(!sel) return;
  const cur=sel.value;
  sel.innerHTML='<option value="">Pilih perspektif</option>';
  mvCharacters.forEach(c=>{ if(c.name){ const o=document.createElement('option'); o.value=c.name; o.textContent=c.name; sel.appendChild(o); } });
  if(cur) sel.value=cur;
}
async function loadCharacterLibrary(){
  try {
    const r = await fetch('/api/characters');
    const d = await r.json();
    const list = d.characters || [];
    window._characterLibraryList = list;
    // Filter pencarian (#charLibSearch) — dropdown tetap berisi semua.
    const q = (document.getElementById('charLibSearch')?.value || '').trim().toLowerCase();
    const shown = q ? list.filter(c => String(c.name || '').toLowerCase().includes(q)) : list;
    const countEl = document.getElementById('libCount');
    if (countEl) countEl.textContent = q
      ? `Library: ${shown.length} dari ${list.length} karakter (cari: "${q}")`
      : `Library: ${list.length} karakter di DB`;
    document.querySelectorAll('.char-library').forEach(sel => {
      const cur = sel.value;
      sel.innerHTML = '<option value="">-- Pilih dari Library (SQLite) --</option>';
      list.forEach(c => {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = c.type ? `${c.name} - ${c.type}` : c.name;
        sel.appendChild(o);
      });
      if (cur) sel.value = cur;
    });
    try {
      const allSlots = Array.from(document.querySelectorAll('.char-slot'));
      document.querySelectorAll('.char-library-list').forEach(box => {
        box.innerHTML = '';
        const slotEl = box.closest('.char-slot');
        const slotIdx = allSlots.indexOf(slotEl);
        const selChar = mvCharacters[slotIdx];
        if (!shown.length) {
          const empty = document.createElement('span');
          empty.style.cssText = 'font-size:12px;color:var(--dim)';
          empty.textContent = q ? `Tidak ada karakter yang cocok dengan "${q}".` : 'Belum ada karakter di Library.';
          box.appendChild(empty);
          return;
        }
        shown.forEach(c => {
          const item = document.createElement('div');
          const isSelected = selChar && selChar.name === c.name && selChar.remark === c.remark;
          item.className = 'mv-char-item' + (isSelected ? ' selected' : '');
          const thumb = (c.thumbnail && c.thumbnail.length < 30000) ? c.thumbnail : '';
          item.innerHTML = `${thumb ? `<img src="data:image/jpeg;base64,${thumb}" alt="${escHtml(c.name)}">` : `<div class="no-thumb">No thumb</div>`}`
            + `<button type="button" class="mv-chip-x" title="Hapus karakter" aria-label="Hapus ${escHtml(c.name)}">&times;</button>`
            + (videoCapabilities.upload ? `<button type="button" class="mv-chip-re" title="Upload ulang aset ke provider video" aria-label="Upload ulang aset ${escHtml(c.name)}">&#8635;</button>` : '')
            + `<div class="mv-char-name">${escHtml(c.name)}</div>`
            + `<div class="mv-char-state" style="color:${isSelected ? '#16a34a' : '#999'}">${isSelected ? 'Terpilih' : 'Klik untuk pilih'}</div>`;
          const x = item.querySelector('.mv-chip-x');
          if (x) x.onclick = (e) => { e.stopPropagation(); deleteCharacterFromLibrary(c.id, c.name); };
          const re = item.querySelector('.mv-chip-re');
          if (re) re.onclick = (e) => { e.stopPropagation(); reuploadCharacterAsset(c.id, c.name); };
          item.onclick = (e) => { pickFromLibrary(e.currentTarget, c.id); };
          box.appendChild(item);
        });
      });
    } catch(e){ console.log('Thumbnail list error:', e.message); }
    if (typeof renderDramaCharacterLibrary === 'function') renderDramaCharacterLibrary();
  } catch(e){ console.log('Load Library gagal:', e.message); }
}

// Hapus karakter permanen dari Library (tab Upload Video & grid Drama ikut refresh).
// Kalau karakter sedang dipakai di slot, slot dikosongkan; prompt yang sudah tampil dibiarkan.
async function deleteCharacterFromLibrary(id, name){
  if (!confirm(`Hapus ${name} dari Library?`)) return;
  try {
    const r = await fetch(`/api/characters/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || 'Gagal hapus');

    // Kosongkan slot yang memakai karakter ini (nama-based, sama seperti pencocokan Library).
    let freed = 0;
    mvCharacters.forEach((c, i) => {
      if (c.name !== name) return;
      mvCharacters[i] = { name:'', gender:'', remark:'', base64:'', thumbnail:'', assetId:'', assetUrl:'' };
      const slot = document.querySelectorAll('.char-slot')[i];
      if (slot) {
        const nEl = slot.querySelector('.char-name'); if (nEl) nEl.value = '';
        const gEl = slot.querySelector('.char-gender'); if (gEl) gEl.value = '';
        const rEl = slot.querySelector('.char-remark'); if (rEl) rEl.value = '';
        const sEl = slot.querySelector('.char-sheet'); if (sEl) sEl.value = '';
        const stEl = slot.querySelector('.char-status');
        if (stEl) stEl.textContent = `${name} sudah dihapus dari Library. Isi ulang atau pilih karakter lain.`;
      }
      freed++;
    });
    window.mvCharacters = mvCharacters;
    if (freed) refreshPerspective();
    // Buang juga dari daftar Terpilih di tab Buat Drama.
    if (typeof unpickDramaChar === 'function') unpickDramaChar(id);
    await loadCharacterLibrary();
  } catch(e){ alert('Gagal hapus karakter: ' + e.message); }
}

// Upload ulang aset karakter ke Vidgen (manual). Dipakai saat assetId lama tidak dikenal
// akun/key Vidgen yang sekarang. Generate TIDAK memanggil ini otomatis.
async function reuploadCharacterAsset(id, name){
  const apiKey = vidgenApiKey || localStorage.getItem('vidgenApiKey') || document.getElementById('vidgenKey')?.value;
  if (!apiKey) return alert('Isi Video API Key dulu');
  if (!confirm(`Upload ulang aset ${name} ke Vidgen?`)) return;
  try {
    const det = await (await fetch(`/api/characters/${encodeURIComponent(id)}`)).json();
    const b64 = det?.character?.base64;
    if (!b64) throw new Error('Karakter belum punya gambar character sheet.');
    const upRes = await fetch('/api/vidgen/upload', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vidgenApiKey: apiKey, file: { base64: b64 } })
    });
    const upData = await upRes.json();
    if (!upData.asset && !upData.id) throw new Error(upData.error || 'Upload gagal');
    const assetId = (upData.asset && upData.asset.id) || upData.id;
    const assetUrl = (upData.asset && (upData.asset.file_url || upData.asset.url)) || upData.file_url || upData.url;
    // Simpan ke baris yang sama (server pertahankan base64/thumbnail lama).
    const saved = await (await fetch('/api/characters', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, assetId, assetUrl })
    })).json();
    if (saved.error) throw new Error(saved.error);
    // Sinkronkan ke pilihan aktif di tab Buat Drama.
    dramaSelectedChars.forEach(c => {
      if (String(c.id) === String(id) || String(c.name) === String(name)) { c.assetId = assetId; c.assetUrl = assetUrl; }
    });
    renderDramaSelectedChars();
    await loadCharacterLibrary();
  } catch(e){ alert('Gagal upload ulang aset: ' + e.message); }
}

// Upload ulang aset background ke Vidgen (manual), alur sama dengan karakter.
async function reuploadBackgroundAsset(id, name){
  const apiKey = vidgenApiKey || localStorage.getItem('vidgenApiKey') || document.getElementById('vidgenKey')?.value;
  if (!apiKey) return alert('Isi Video API Key dulu');
  if (!confirm(`Upload ulang aset background ${name} ke Vidgen?`)) return;
  try {
    const det = await (await fetch(`/api/backgrounds/${encodeURIComponent(id)}`)).json();
    const b64 = det?.background?.base64;
    if (!b64) throw new Error('Background belum punya gambar.');
    const upRes = await fetch('/api/vidgen/upload', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vidgenApiKey: apiKey, file: { base64: b64 } })
    });
    const upData = await upRes.json();
    if (!upData.asset && !upData.id) throw new Error(upData.error || 'Upload gagal');
    const assetId = (upData.asset && upData.asset.id) || upData.id;
    const assetUrl = (upData.asset && (upData.asset.file_url || upData.asset.url)) || upData.file_url || upData.url;
    const saved = await (await fetch('/api/backgrounds', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, assetId, assetUrl })
    })).json();
    if (saved.error) throw new Error(saved.error);
    dramaSelectedBackgrounds.forEach(b => {
      if (String(b.id) === String(id) || String(b.name) === String(name)) { b.assetId = assetId; b.assetUrl = assetUrl; }
    });
    renderDramaSelectedBgs();
    await loadBackgroundLibrary();
  } catch(e){ alert('Gagal upload ulang aset background: ' + e.message); }
}

async function pickFromLibrary(elOrIdx, id){
  if (!id) return;
  let idx = -1; let slot = null;
  if (typeof elOrIdx === 'number') { idx = elOrIdx; slot = document.querySelectorAll('.char-slot')[idx]; }
  else { slot = elOrIdx.closest ? elOrIdx.closest('.char-slot') : null; if (!slot && elOrIdx.parentElement) slot = elOrIdx.parentElement.closest('.char-slot'); const allSlots = Array.from(document.querySelectorAll('.char-slot')); idx = allSlots.indexOf(slot); }
  if (idx < 0 || !slot) return;
  const r = await fetch(`/api/characters/${id}`);
  const d = await r.json();
  const c = d.character; if (!c) return;
  mvCharacters[idx].id = c.id; mvCharacters[idx].name = c.name; mvCharacters[idx].gender = c.gender || ''; mvCharacters[idx].remark = c.remark || ''; mvCharacters[idx].assetId = c.assetId; mvCharacters[idx].assetUrl = c.assetUrl; mvCharacters[idx].base64 = c.base64; mvCharacters[idx].thumbnail = c.thumbnail;
  window.mvCharacters = mvCharacters;
  const nameEl = slot.querySelector('.char-name'); const genderEl = slot.querySelector('.char-gender'); const remarkEl = slot.querySelector('.char-remark'); const statusEl = slot.querySelector('.char-status');
  if (nameEl) nameEl.value = c.name; if (genderEl) genderEl.value = c.gender || ''; if (remarkEl) remarkEl.value = c.remark || ''; if (statusEl) statusEl.textContent = 'OK dari Library: ' + c.name + ' (' + (c.remark||'') + ') - assetId sudah ada';
  let img = slot.querySelector('.char-thumb-preview');
  if (!img) { img = document.createElement('img'); img.className='char-thumb-preview'; img.style.cssText='width:72px;height:72px;object-fit:cover;border-radius:8px;border:1px solid #ccc;margin-top:6px;display:block'; slot.appendChild(img); }
  if (c.thumbnail && c.thumbnail.length < 30000) img.src = 'data:image/jpeg;base64,' + c.thumbnail;
  refreshPerspective();
  // Karakter di slot ganti lewat Library -> buang video lama, biar
  // Generate Scene 1/2 pakai karakter BARU, bukan hasil generate sebelumnya.
  clearVidgenResults();
}

async function makePalette(){
  const lyrics=document.getElementById('lyrics')?.value||'';
  const songData=document.getElementById('songData')?.value||'';
  if(!geminiKeys.length && !geminiApiKey) return alert('Isi Gemini API Key dulu');
  const btn=document.getElementById('paletteBtn'); btn.disabled=true; btn.textContent='Membuat palette...';
  try{
    let d = null;
    const keysToTry = geminiKeys.length ? [...geminiKeys] : [geminiApiKey];
    for (let i = 0; i < keysToTry.length; i++) {
      const keyToUse = getNextGeminiKey();
      btn.textContent = `Membuat palette (Key ${i+1}/${keysToTry.length})...`;
      const r = await fetch('/api/make-palette', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({geminiApiKey: keyToUse, songData, lyrics})});
      d = await r.json();
      if (!d.error) break;
      if (String(d.error).toLowerCase().includes('rate limit') || String(d.error).includes('429') || String(d.error).includes('API key not valid') || String(d.error).includes('401')) continue;
      break;
    }
    if (d?.error) throw new Error(d.error);
    lockedPalette=d.palette||[];
    const box=document.getElementById('paletteBox');
    box.innerHTML = lockedPalette.map(h=>`<div style="display:inline-block;margin:4px;text-align:center"><div style="width:48px;height:48px;background:${h};border-radius:8px;border:1px solid #ccc"></div><div style="font-size:11px">${h}</div><button onclick="navigator.clipboard.writeText('${h}')">Copy</button></div>`).join('') + `<div style="font-size:12px;color:#555;margin-top:6px">${d.reason||''} - Palette terkunci, akan dipakai di MV.</div>`;
  }catch(e){ alert('Error: '+e.message); }
  btn.disabled=false; btn.textContent='Buat Palette (Step 1)';
}

async function analyzeVideo(){
  const file = document.getElementById('videoFile')?.files[0];
  if (!file) return alert('Pilih video dulu (max 30 detik)');
  if (!geminiKeys.length && !geminiApiKey) return alert('Isi Gemini API Key dulu');
  const btn = document.getElementById('analyzeBtn'); btn.disabled=true; btn.textContent='Ekstrak frames...';
  const frames = await new Promise((resolve)=>{
    const video = document.createElement('video');
    video.src = URL.createObjectURL(file);
    video.muted = true; video.playsInline = true;
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    const ctx = canvas.getContext('2d');
    const out = [];
    const preview = document.getElementById('framesPreview');
    const status = document.getElementById('framesStatus');
    if (preview) preview.innerHTML='';
    if (status) status.textContent='';
    video.onloadedmetadata = async ()=>{
      const dur = Math.min(video.duration, 30);
      for (let i=0; i<12; i++) {
        const t = (dur / 12) * i + 0.5;
        await new Promise(res=>{ video.onseeked = ()=>res(); video.currentTime = t; });
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
        out.push(dataUrl.split(',')[1]);
        if (preview) { const img = document.createElement('img'); img.src = dataUrl; img.style.cssText='width:120px;height:68px;object-fit:cover;border-radius:6px;border:1px solid #ccc'; preview.appendChild(img); }
        if (status) status.textContent = `Frame ${i+1}/12 - ${t.toFixed(1)}s`;
      }
      resolve(out);
    };
  });
  btn.textContent='Analisa ke Gemini (round robin)...';
  try{
    // INI YANG DITAMBAHIN: ambil karakter dari slot (character sheet), bukan dari video
    const charsForAnalyze = mvCharacters.filter(c=>c.name).map(c=>({name:c.name, gender:c.gender, remark:c.remark}));
    console.log('Analyze pakai karakter:', charsForAnalyze);
    let d = null;
    const keysToTry = geminiKeys.length ? [...geminiKeys] : [geminiApiKey];
    for (let i=0; i<keysToTry.length; i++) {
      const keyToUse = getNextGeminiKey();
      btn.textContent = `Analisa ke Gemini (Key ${i+1}/${keysToTry.length})...`;
      const r = await fetch('/api/analyze-frames', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({geminiApiKey: keyToUse, frames, characters: charsForAnalyze})});
      d = await r.json();
      if (!d.error) break;
      if (String(d.error).toLowerCase().includes('rate limit') || String(d.error).includes('429') || String(d.error).includes('API key not valid') || String(d.error).includes('401')) continue;
      break;
    }
    if (d?.error) throw new Error(d.error);
    setPrompt('videoOutput', d.text||'');
    const parts = (d.text||'').split(/(?=Scene 2)/i);
    setPrompt('chunk0-prompt', parts[0]||d.text||'');
    setPrompt('chunk1-prompt', parts[1] ? ('Scene 2'+parts[1]) : '');
  }catch(e){ alert('Error: '+e.message); }
  btn.disabled=false; btn.textContent='Analisa Video (Split 2 Scenes)';
}

async function makeMV(){
  const lyrics=document.getElementById('lyrics')?.value||'';
  const songData=document.getElementById('songData')?.value||'';
  const perspective=document.getElementById('perspective')?.value||'';
  const relationship=document.getElementById('relationship')?.value||'';
  if(!geminiKeys.length && !geminiApiKey) return alert('Isi Gemini API Key dulu');
  if(!lockedPalette.length) return alert('Buat Palette dulu (Step 1), baru Buat Prompt MV (Step 2)');
  const chars=mvCharacters.filter(c=>c.name).map(c=>({name:c.name,gender:c.gender}));
  const btn=document.getElementById('mvBtn'); btn.disabled=true; btn.textContent='Membuat MV...';
  try{
    let d = null;
    const keysToTry = geminiKeys.length ? [...geminiKeys] : [geminiApiKey];
    for (let i=0; i<keysToTry.length; i++) {
      const keyToUse = getNextGeminiKey();
      btn.textContent = `Membuat MV (Key ${i+1}/${keysToTry.length})...`;
      const r=await fetch('/api/make-mv',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({geminiApiKey:keyToUse,lyrics,characters:chars,perspective,relationship,songData,palette:lockedPalette})});
      d=await r.json();
      if (!d.error) break;
      if (String(d.error).toLowerCase().includes('rate limit') || String(d.error).includes('429') || String(d.error).includes('API key not valid') || String(d.error).includes('401')) continue;
      break;
    }
    if (d?.error) throw new Error(d.error);
    let displayText = d.text||'';
    setPrompt('mvOutput', displayText);
    const parts=(displayText||'').split(/(?=Scene 2)/i);
    setPrompt('chunk0-prompt', parts[0]||displayText||'');
    setPrompt('chunk1-prompt', parts[1] ? ('Scene 2'+parts[1]) : '');
  }catch(e){ alert('Error: '+e.message); }
  btn.disabled=false; btn.textContent='Buat Prompt MV (Step 2)';
}

async function makeMVScene(sceneNum){
  const lyrics=document.getElementById('lyrics')?.value||'';
  const perspective=document.getElementById('perspective')?.value||'';
  const relationship=document.getElementById('relationship')?.value||'';
  if(!geminiKeys.length && !geminiApiKey) return alert('Isi Gemini API Key dulu');
  if(!lockedPalette.length) return alert('Buat Palette dulu (Step 1)');
  const chars=mvCharacters.filter(c=>c.name).map(c=>({name:c.name,gender:c.gender}));
  const btn=document.getElementById(sceneNum===1 ? 'mvBtn1' : 'mvBtn2');
  if(!btn) return alert('Tombol Scene tidak ketemu');
  btn.disabled=true; btn.textContent='Membuat Scene '+sceneNum+'...';
  try{
    let d = null;
    const keysToTry = geminiKeys.length ? [...geminiKeys] : [geminiApiKey];
    for (let i = 0; i < keysToTry.length; i++) {
      const keyToUse = getNextGeminiKey();
      btn.textContent = `Membuat Scene ${sceneNum} (Key ${i+1}/${keysToTry.length})...`;
      const r = await fetch('/api/make-mv-scene', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({geminiApiKey: keyToUse, lyrics, characters: chars, perspective, relationship, palette: lockedPalette, scene: sceneNum})});
      d = await r.json();
      if (!d.error) break;
      if (String(d.error).toLowerCase().includes('rate limit') || String(d.error).includes('429') || String(d.error).includes('API key not valid') || String(d.error).includes('401')) continue;
      break;
    }
    if (d?.error) throw new Error(d.error);
    // Cuma scene yang diminta yang ditimpa. Scene lain dibiarkan apa adanya,
    // jadi editan user di scene sebelah tidak ikut terhapus.
    setPrompt(sceneNum===1 ? 'chunk0-prompt' : 'chunk1-prompt', d.text||'');
    setPrompt('mvOutput', promptText('chunk0-prompt') + '\n\n---\n\n' + promptText('chunk1-prompt'));
  }catch(e){ alert('Error: '+e.message); }
  btn.disabled=false; btn.textContent='Buat Scene '+sceneNum;
}

// ===== Generate Video: 1 jalur dari #chunk0-prompt / #chunk1-prompt, karakter dari slot (Library / assetId) =====
let lastVidgenBtn = null;
document.addEventListener('click', (e) => {
  const t = (e.target && e.target.closest) ? e.target.closest('button[onclick^="generateVidgenVideo"]') : null;
  if (t) lastVidgenBtn = t;
}, true);

// State PER TOMBOL, biar Scene 1 & Scene 2 gak saling nimpa.
function vidgenState(btn){
  if (!btn.__vidgen) btn.__vidgen = { jobId:null, timer:null, label:btn.textContent };
  return btn.__vidgen;
}
// Kotak hasil ditaruh di akhir .run-group (full width), JANGAN di dalam <button>.
// Kalau <video> dimasukkan ke dalam tombol, klik berikutnya kena <video>, bukan tombolnya,
// dan label tombol hilang permanen -> itu penyebab "tombol jadi ga ada / ga jalan".
function vidgenResultBox(btn, sceneIndex){
  const host = btn.closest('.run-group') || btn.parentElement || btn;
  let box = host.querySelector('.vidgen-result[data-scene="'+sceneIndex+'"]');
  if (!box) {
    box = document.createElement('div');
    box.className = 'vidgen-result';
    box.setAttribute('data-scene', String(sceneIndex));
    box.style.cssText = 'margin-top:12px';
    host.appendChild(box);
  }
  return box;
}
// Balikin tombol ke keadaan normal: label asli, gak disabled, timer mati.
function vidgenRestore(btn){
  const st = vidgenState(btn);
  if (st.timer) { clearInterval(st.timer); st.timer = null; }
  st.jobId = null;
  btn.disabled = false;
  btn.textContent = st.label;
}
// Buang semua hasil lama. Dipanggil waktu karakter di slot ganti lewat Library,
// biar video Kams yang lama gak nyangkut pas slotnya udah jadi Zaku.
function clearVidgenResults(){
  document.querySelectorAll('.vidgen-result').forEach(el => { el.innerHTML = ''; });
  document.querySelectorAll('button[onclick^="generateVidgenVideo"]').forEach(b => {
    if (b.__vidgen) vidgenRestore(b);
  });
}

// Tampilkan hasil video di kotak terpisah (BUKAN di dalam tombol).
// Dipakai inline style karena index.html (opsi C) tidak boleh diubah.
function vidgenShowResult(box, url){
  if (!url) { box.textContent = 'Selesai, tapi URL video kosong.'; return; }
  const safe = String(url).replace(/"/g,'&quot;');
  box.innerHTML =
    '<video controls src="'+safe+'" style="width:100%;display:block;border-radius:10px;background:#1A191F"></video>' +
    '<a href="'+safe+'" target="_blank" rel="noopener" ' +
    'style="display:inline-block;margin-top:10px;padding:9px 15px;border:1px solid #1A191F;border-radius:9px;' +
    'background:#FCFCFA;color:#1A191F;font-family:inherit;font-size:13px;font-weight:600;text-decoration:none">' +
    'Download</a>';
}

async function generateVidgenVideo(sceneIndex){
  // Tombol yang diklik: dari rekaman capture, atau event.currentTarget kalau ada.
  // event.target bisa jadi <video>/<a> hasil generate sebelumnya -> jangan dipakai.
  const ev = (typeof window !== 'undefined' && window.event) || null;
  let btn = (ev && ev.currentTarget && ev.currentTarget.tagName === 'BUTTON') ? ev.currentTarget : null;
  if (!btn && lastVidgenBtn && lastVidgenBtn.isConnected) btn = lastVidgenBtn;
  if (!btn) btn = document.querySelector('button[onclick="generateVidgenVideo(' + sceneIndex + ')"]');
  if (!btn) return alert('Tombol Generate tidak ketemu');
  const st = vidgenState(btn);

  const apiKey = vidgenApiKey || localStorage.getItem('vidgenApiKey') || document.getElementById('vidgenKey')?.value;
  if(!apiKey) return alert('Isi Video API Key dulu');
  // Ambil isi TERKINI dari textarea. WAJIB .value, bukan .innerText:
  // innerText di <textarea> mengembalikan teks default, BUKAN yang sudah diedit user.
  const promptChunks = [promptText('chunk0-prompt'), promptText('chunk1-prompt')];
  if(!promptChunks[sceneIndex] || !promptChunks[sceneIndex].trim()) return alert('Prompt tidak ditemukan - Buat Scene dulu');

  // Sumber SAMA kayak Analisa + Buat Prompt: slot karakter yang kepilih.
  // Cukup nama + (assetId ATAU base64). Gak butuh file input Browse sama sekali,
  // jadi karakter dari Library jalan walau Browse-nya "No file selected".
  const chars=(window.mvCharacters||mvCharacters||[]).filter(c=>c.name && (c.assetId || c.base64));
  if(chars.length===0) return alert('Pilih karakter dari Library dulu (klik salah satu), atau upload character sheet baru lalu isi Nama.');

  const charsToSend=chars.slice(0,3);
  const charNames=charsToSend.map(c=>c.name);
  const box = vidgenResultBox(btn, sceneIndex);

  // Bunuh poll lama + buang video lama, biar karakter sebelumnya gak ke-cache di layar.
  if (st.timer) { clearInterval(st.timer); st.timer = null; }
  st.jobId = null;
  box.innerHTML = '';
  btn.disabled=true; btn.textContent='Uploading to Vidgen...';
  try{
    const references=[];
    for(const ch of charsToSend){
      // Reuse assetId yang udah ada, JANGAN upload ulang ke Vidgen.
      if (ch.assetId || !videoCapabilities.upload) { references.push({id: ch.id, name: ch.name, assetId: ch.assetId || '', url: ch.assetUrl || ''}); continue; }
      // Cuma karakter baru (belum ada assetId) yang diupload sekali.
      const uploadRes=await fetch('/api/vidgen/upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({vidgenApiKey:apiKey,file:{base64:ch.base64}})});
      const uploadData=await uploadRes.json();
      if(!uploadData.asset && !uploadData.id) throw new Error('Upload failed untuk '+ch.name+': '+(uploadData.error||JSON.stringify(uploadData).slice(0,200)));
      const assetId=(uploadData.asset&&uploadData.asset.id)||uploadData.id;
      const assetUrl=(uploadData.asset&& (uploadData.asset.file_url || uploadData.asset.url)) || uploadData.file_url || uploadData.url;
      ch.assetId = assetId; ch.assetUrl = assetUrl;
      try { await fetch('/api/characters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: ch.name, gender: ch.gender||'', remark: ch.remark||'', assetId, assetUrl, base64: ch.base64, thumbnail: ch.thumbnail||'' }) }); loadCharacterLibrary(); } catch(e){ console.log('Gagal simpan ke library:', e.message); }
      references.push({id: ch.id, name: ch.name, assetId, url: assetUrl});
    }
    const generateRes=await fetch('/api/vidgen/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({vidgenApiKey:apiKey,prompt:promptChunks[sceneIndex],references,characterNames:charNames,duration:'15',ratio:'9:16',palette:lockedPalette})});
    const genData=await generateRes.json();
    if(!genData.jobId) throw new Error(genData.error||'Generate gagal');
    st.jobId=genData.jobId;
    box.textContent='Queued...';
    const myJob=st.jobId;
    st.timer=setInterval(async()=>{
      // Poll lama yang udah diganti: buang, jangan nulis ke layar.
      if (st.jobId !== myJob) { clearInterval(st.timer); st.timer = null; return; }
      try{
        const jobRes=await fetch(`/api/vidgen/jobs/${myJob}?vidgenApiKey=${apiKey}`);
        const jobData=await jobRes.json();
        if (st.jobId !== myJob) return;
        const status=jobData.status||'Processing...';
        if(status==='Succeeded'||status==='succeeded'){
          clearInterval(st.timer); st.timer=null; st.jobId=null;
          btn.disabled=false; btn.textContent=st.label;
          vidgenShowResult(box, jobData.resultUrl);
        }
        else if(status==='Failed'||status==='failed'){
          clearInterval(st.timer); st.timer=null; st.jobId=null;
          btn.disabled=false; btn.textContent=st.label;
          box.textContent='Error: '+(jobData.errorMessage||'Gagal generate');
        }
        else { box.textContent=status; }
      }catch(e){
        clearInterval(st.timer); st.timer=null; st.jobId=null;
        btn.disabled=false; btn.textContent=st.label;
        box.textContent='Poll error: '+e.message;
      }
    },5000);
  }catch(err){
    if (st.timer) { clearInterval(st.timer); st.timer=null; }
    st.jobId=null;
    btn.disabled=false; btn.textContent=st.label;
    box.textContent='Error: '+err.message;
  }
}
// ===== TAB SWITCHER + BUAT DRAMA =====
function switchTab(tabName){
  const mvEl = document.getElementById('tab-mv');
  const dramaEl = document.getElementById('tab-drama');
  if (mvEl) mvEl.style.display = (tabName === 'mv') ? '' : 'none';
  if (dramaEl) dramaEl.style.display = (tabName === 'drama') ? '' : 'none';
  document.querySelectorAll('.tab-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
  });
  if (tabName === 'drama') {
    renderDramaCharacterLibrary();
    renderDramaBgLibrary();
    if (!dramaListCache.length) loadDramas();
    if (!dramaBgLibraryCache.length) loadBackgroundLibrary();
  }
}

let dramaListCache = [];
let dramaSelectedChars = [];
let dramaBgLibraryCache = [];
let dramaSelectedBackgrounds = [];
let currentDramaEpisodeId = '';

function escHtml(s){
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function toggleDramaBox(id, forceState){
  const el = document.getElementById(id);
  if (!el) return;
  if (typeof forceState === 'boolean') el.classList.toggle('open', forceState);
  else el.classList.toggle('open');
}

async function loadDramas(selectId){
  try {
    const r = await fetch('/api/dramas');
    const d = await r.json();
    dramaListCache = d.dramas || [];
    const sel = document.getElementById('dramaSelect');
    if (!sel) return;
    const prev = selectId || sel.value;
    sel.innerHTML = '<option value="">-- Pilih Drama --</option>';
    dramaListCache.forEach(dr => {
      const o = document.createElement('option');
      o.value = dr.id; o.textContent = dr.title;
      sel.appendChild(o);
    });
    if (prev && dramaListCache.some(dr => dr.id === prev)) sel.value = prev;
  } catch(e){ console.log('Load dramas gagal:', e.message); }
}

async function createDrama(){
  const title = (document.getElementById('newDramaTitle')?.value || '').trim();
  const description = (document.getElementById('newDramaDesc')?.value || '').trim();
  if (!title) return alert('Judul drama wajib diisi');
  const r = await fetch('/api/dramas', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, description })
  });
  const d = await r.json();
  if (d.error) return alert('Gagal simpan drama: ' + d.error);
  document.getElementById('newDramaTitle').value = '';
  document.getElementById('newDramaDesc').value = '';
  toggleDramaBox('newDramaBox', false);
  await loadDramas(d.drama.id);
  await onDramaChange();
}

async function deleteCurrentDrama(){
  const sel = document.getElementById('dramaSelect');
  const id = sel?.value || '';
  if (!id) return alert('Pilih drama dulu.');
  const title = (sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '') || 'drama ini';
  if (!confirm(`Hapus drama "${title}" beserta semua season & episode-nya?\n\nKarakter & background tetap ada di Library.`)) return;

  const btn = document.getElementById('dramaDeleteBtn');
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Menghapus...'; }
  try {
    const r = await fetch(`/api/dramas/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || 'Gagal hapus drama');

    // Reset state form ke kondisi "belum pilih drama".
    currentDramaEpisodeId = '';
    clearDramaEpisodeFields();
    dramaSelectedChars = [];
    dramaSelectedBackgrounds = [];
    setPrompt('dramaClip1', '');
    setPrompt('dramaClip2', '');
    renderDramaSelectedChars();
    renderDramaCharacterLibrary();
    renderDramaSelectedBgs();
    renderDramaBgLibrary();
    const seasonSel = document.getElementById('dramaSeasonSelect');
    if (seasonSel) seasonSel.innerHTML = '<option value="">-- Pilih Season --</option>';
    const epSel = document.getElementById('dramaEpisodeSelect');
    if (epSel) epSel.innerHTML = '<option value="">-- Episode Baru --</option>';
    await loadDramas();
    const st = document.getElementById('dramaSaveStatus');
    if (st) st.textContent = `Drama "${title}" dihapus (${d.deletedEpisodes || 0} episode).`;
  } catch(e){
    alert('Gagal hapus drama: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label || 'Hapus Drama'; }
  }
}

async function onDramaChange(){
  const dramaId = document.getElementById('dramaSelect')?.value || '';
  currentDramaEpisodeId = '';
  clearDramaEpisodeFields();
  const epSel = document.getElementById('dramaEpisodeSelect');
  if (epSel) epSel.innerHTML = '<option value="">-- Episode Baru --</option>';
  await loadDramaSeasons(dramaId);
}

async function loadDramaSeasons(dramaId, selectSeason){
  const sel = document.getElementById('dramaSeasonSelect');
  if (!sel) return;
  const prev = selectSeason || sel.value;
  sel.innerHTML = '<option value="">-- Pilih Season --</option>';
  if (!dramaId) return;
  const r = await fetch(`/api/dramas/${encodeURIComponent(dramaId)}/seasons`);
  const d = await r.json();
  const seasons = d.seasons || [];
  if (prev && !seasons.includes(prev)) seasons.push(prev);
  seasons.forEach(s => {
    const o = document.createElement('option');
    o.value = s; o.textContent = `Season ${s}`;
    sel.appendChild(o);
  });
  if (prev) sel.value = prev;
  else if (seasons.length === 1) { sel.value = seasons[0]; await onDramaSeasonChange(); }
}

async function addDramaSeason(){
  const dramaId = document.getElementById('dramaSelect')?.value || '';
  if (!dramaId) return alert('Pilih atau buat Drama dulu.');
  const val = (document.getElementById('newSeasonInput')?.value || '').trim();
  if (!val) return alert('Isi nomor/nama season.');
  document.getElementById('newSeasonInput').value = '';
  toggleDramaBox('newSeasonBox', false);
  await loadDramaSeasons(dramaId, val);
  await onDramaSeasonChange();
}

async function onDramaSeasonChange(){
  const dramaId = document.getElementById('dramaSelect')?.value || '';
  const season = document.getElementById('dramaSeasonSelect')?.value || '';
  currentDramaEpisodeId = '';
  clearDramaEpisodeFields();
  await loadDramaEpisodes(dramaId, season);
}

async function loadDramaEpisodes(dramaId, season, selectEpVal){
  const sel = document.getElementById('dramaEpisodeSelect');
  if (!sel) return;
  sel.innerHTML = '<option value="">-- Episode Baru --</option>';
  currentDramaEpisodeId = '';
  if (!dramaId || !season) return;
  const r = await fetch(`/api/dramas/${encodeURIComponent(dramaId)}/episodes?season=${encodeURIComponent(season)}`);
  const d = await r.json();
  const eps = d.episodes || [];
  eps.forEach(ep => {
    const o = document.createElement('option');
    o.value = ep.id;
    o.setAttribute('data-epnum', ep.episode_number);
    o.textContent = `Ep ${ep.episode_number}${ep.title ? ' — ' + ep.title : ''}`;
    sel.appendChild(o);
  });
  if (selectEpVal) {
    const match = eps.find(ep => ep.id === selectEpVal || ep.episode_number === selectEpVal);
    if (match) {
      sel.value = match.id;
      // Sinkronkan state: save berikutnya = UPDATE episode ini (kirim id eksplisit).
      currentDramaEpisodeId = match.id;
    } else {
      const o = document.createElement('option');
      o.value = `new:${selectEpVal}`;
      o.setAttribute('data-epnum', selectEpVal);
      o.textContent = `Ep ${selectEpVal} (Baru)`;
      sel.appendChild(o);
      sel.value = o.value;
      currentDramaEpisodeId = '';
    }
  }
}

async function addDramaEpisode(){
  const dramaId = document.getElementById('dramaSelect')?.value || '';
  const season = document.getElementById('dramaSeasonSelect')?.value || '';
  if (!dramaId || !season) return alert('Pilih Drama & Season dulu.');
  const epNum = (document.getElementById('newEpisodeInput')?.value || '').trim();
  if (!epNum) return alert('Isi nomor episode.');
  document.getElementById('newEpisodeInput').value = '';
  toggleDramaBox('newEpisodeBox', false);
  currentDramaEpisodeId = '';
  clearDramaEpisodeFields();
  await loadDramaEpisodes(dramaId, season, epNum);
}

function clearDramaEpisodeFields(){
  const epTitle = document.getElementById('dramaEpTitle');
  const syn = document.getElementById('dramaSynopsis');
  const dur = document.getElementById('dramaDuration');
  if (epTitle) epTitle.value = '';
  if (syn) syn.value = '';
  if (dur) dur.value = '30';
  const aspectEl = document.getElementById('dramaAspect');
  if (aspectEl) aspectEl.value = '9:16';
  setPrompt('dramaClip1', '');
  setPrompt('dramaClip2', '');
  dramaSelectedChars = [];
  dramaSelectedBackgrounds = [];
  renderDramaSelectedChars();
  renderDramaCharacterLibrary();
  renderDramaSelectedBgs();
  renderDramaBgLibrary();
  const st = document.getElementById('dramaSaveStatus');
  if (st) st.textContent = '';
}

async function onDramaEpisodeChange(){
  const sel = document.getElementById('dramaEpisodeSelect');
  const val = sel?.value || '';
  if (!val || val.startsWith('new:')) {
    currentDramaEpisodeId = '';
    clearDramaEpisodeFields();
    return;
  }
  const r = await fetch(`/api/episodes/${encodeURIComponent(val)}`);
  const d = await r.json();
  if (d.error) return alert(d.error);
  const ep = d.episode;
  currentDramaEpisodeId = ep.id;
  document.getElementById('dramaEpTitle').value = ep.title || '';
  document.getElementById('dramaSynopsis').value = ep.synopsis || '';
  document.getElementById('dramaDuration').value = ep.duration || '30';
  setPrompt('dramaClip1', ep.prompt_clip1 || '');
  setPrompt('dramaClip2', ep.prompt_clip2 || '');
  dramaSelectedChars = (d.resolvedCharacters || []).map(c => ({ ...c }));
  dramaSelectedBackgrounds = (d.resolvedBackgrounds || []).map(b => ({ ...b }));
  renderDramaSelectedChars();
  renderDramaCharacterLibrary();
  renderDramaSelectedBgs();
  renderDramaBgLibrary();
  // Prompt lama (bisa masih gaya Ref / dobel) dirapikan sesuai provider aktif sebelum tampil.
  normalizeLoadedDramaPrompts();
  const st = document.getElementById('dramaSaveStatus');
  if (st) st.textContent = `Episode ${ep.episode_number} dimuat dari SQLite.`;
}

// Rapikan prompt yang dimuat dari SQLite agar cocok dengan gaya provider aktif
// (tanpa mengubah DB sampai user menekan Simpan Episode).
function normalizeLoadedDramaPrompts(){
  const refMap = [
    ...dramaSelectedChars.slice(0, 3).map(c => ({ kind: 'face', name: c.name })),
    ...dramaSelectedBackgrounds.map(b => ({ kind: 'background', name: b.name }))
  ];
  for (const id of ['dramaClip1', 'dramaClip2']) {
    const cur = promptText(id);
    if (!cur.trim()) continue;
    // Hanya rapikan kalau memang ada baris referensi (jangan sentuh prompt tanpa Ref).
    if (!/(?:^|\n)\s*(?:Ref|image)\s*\d+/i.test(cur)) continue;
    const fixed = sanitizeDramaPrompt(cur, refMap);
    if (fixed && fixed !== cur) { const el = document.getElementById(id); if (el) el.value = fixed; }
  }
}

function renderDramaCharacterLibrary(){
  const box = document.getElementById('dramaCharLibrary');
  if (!box) return;
  const all = window._characterLibraryList || [];
  const q = (document.getElementById('dramaCharSearch')?.value || '').trim().toLowerCase();
  const isPicked = (c) => dramaSelectedChars.some(s => String(s.id) === String(c.id));
  // Saat mencari, chip yang sudah Terpilih tetap ditampilkan biar tidak "hilang".
  const list = q ? all.filter(c => String(c.name || '').toLowerCase().includes(q) || isPicked(c)) : all;
  if (!all.length) {
    box.innerHTML = '<span style="font-size:12.5px;color:var(--dim)">Belum ada karakter di Library SQLite. Tambah di bawah atau lewat tab Upload Video + Buat MV.</span>';
    return;
  }
  if (!list.length) {
    box.innerHTML = `<span style="font-size:12.5px;color:var(--dim)">Tidak ada karakter yang cocok dengan "${escHtml(q)}".</span>`;
    return;
  }
  box.innerHTML = '';
  list.forEach(c => {
    const isSel = isPicked(c);
    const chip = document.createElement('div');
    chip.className = 'drama-char-chip' + (isSel ? ' selected' : '');
    const thumb = (c.thumbnail && c.thumbnail.length < 30000) ? c.thumbnail : '';
    chip.innerHTML = `${thumb ? `<img src="data:image/jpeg;base64,${thumb}" alt="${escHtml(c.name)}">` : `<div class="no-thumb">No thumb</div>`}`
      + `<button type="button" class="drama-chip-x" title="Hapus karakter" aria-label="Hapus ${escHtml(c.name)}">&times;</button>`
      + (videoCapabilities.upload ? `<button type="button" class="drama-chip-re" title="Upload ulang aset ke provider video" aria-label="Upload ulang aset ${escHtml(c.name)}">&#8635;</button>` : '')
      + `<div style="font-size:12px;font-weight:600">${escHtml(c.name)}</div>`
      + `<div style="font-size:10.5px;color:var(--dim)">${escHtml(c.type || 'Bebas')}</div>`
      + `<div style="font-size:10px;color:${isSel ? '#16a34a' : '#777'}">${isSel ? 'Terpilih' : (c.assetId ? 'assetId OK' : 'Belum upload')}</div>`
      + (isSel ? `<button type="button" class="drama-chip-unpick">Batal Pilih</button>` : '');
    // Klik X = hapus (DB) / hapus slot placeholder. Klik Batal Pilih = unpick saja.
    const x = chip.querySelector('.drama-chip-x');
    if (x) x.onclick = (e) => { e.stopPropagation(); deleteDramaCharEntry(c.id, c.name); };
    const re = chip.querySelector('.drama-chip-re');
    if (re) re.onclick = (e) => { e.stopPropagation(); reuploadCharacterAsset(c.id, c.name); };
    const unpick = chip.querySelector('.drama-chip-unpick');
    if (unpick) unpick.onclick = (e) => { e.stopPropagation(); unpickDramaChar(c.id); };
    chip.onclick = () => toggleDramaChar(c);
    box.appendChild(chip);
  });
}

// Batal pilih: keluarkan dari Terpilih, karakter tetap ada di Library.
function unpickDramaChar(id){
  dramaSelectedChars = dramaSelectedChars.filter(s => String(s.id) !== String(id));
  renderDramaSelectedChars();
  renderDramaCharacterLibrary();
}

// Hapus dari grid Library.
// - Karakter DB (punya record di /api/characters): konfirmasi + DELETE /api/characters/:id.
// - Slot placeholder (belum ada di DB): hilangkan dari grid saja, tanpa API.
async function deleteDramaCharEntry(id, name){
  const list = window._characterLibraryList || [];
  const inDb = list.some(x => String(x.id) === String(id));
  if (!inDb) {
    // Slot placeholder: cukup hilangkan dari grid, tanpa API.
    window._characterLibraryList = list.filter(x => String(x.id) !== String(id));
    unpickDramaChar(id);
    return;
  }
  if (!confirm(`Hapus ${name} dari Library?`)) return;
  try {
    const r = await fetch(`/api/characters/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || 'Gagal hapus');
    window._characterLibraryList = (window._characterLibraryList || []).filter(x => String(x.id) !== String(id));
    // Kalau sedang terpilih, batalkan juga pilihannya.
    unpickDramaChar(id);
    await loadCharacterLibrary();
  } catch(e){ alert('Gagal hapus: ' + e.message); }
}

function toggleDramaChar(c){
  const idx = dramaSelectedChars.findIndex(s => String(s.id) === String(c.id));
  if (idx >= 0) dramaSelectedChars.splice(idx, 1);
  else dramaSelectedChars.push({ ...c });
  renderDramaSelectedChars();
  renderDramaCharacterLibrary();
}

function renderDramaSelectedChars(){
  const wrap = document.getElementById('dramaSelectedChars');
  if (!wrap) return;
  wrap.innerHTML = '';
  dramaSelectedChars.forEach((c, idx) => {
    const card = document.createElement('div');
    card.className = 'drama-selected-card';
    card.innerHTML = `
      <div class="drama-selected-head">
        <strong>${escHtml(c.name)} <span style="font-size:11px;font-weight:400;color:var(--dim)">${videoCapabilities.upload ? (c.assetId ? '(assetId: '+escHtml(c.assetId)+')' : '(belum ada assetId)') : '(gambar siap - inline)'}</span></strong>
        <button type="button" class="btn-mini" onclick="removeDramaChar(${idx})">Hapus</button>
      </div>
      <label>Tipe Karakter (teks bebas)</label>
      <input type="text" value="${escHtml(c.type || '')}" placeholder="misal: Pemilik Angkringan / Ojol / Misteri" oninput="dramaSelectedChars[${idx}].type=this.value">
      <label style="margin-top:8px">Remark / Voice Lock</label>
      <textarea rows="2" placeholder="misal: Indonesian male, 60 years old, LOW pitch..." oninput="dramaSelectedChars[${idx}].remark=this.value;renderDramaVoiceLock()">${escHtml(c.remark || '')}</textarea>
      <div class="prompt-actions">
        <button type="button" class="btn-mini" onclick="updateDramaCharInLibrary(${idx})">Update ke Library</button>
      </div>
    `;
    wrap.appendChild(card);
  });
  renderDramaVoiceLock();
}

function removeDramaChar(idx){
  dramaSelectedChars.splice(idx, 1);
  renderDramaSelectedChars();
  renderDramaCharacterLibrary();
}

function renderDramaVoiceLock(){
  const box = document.getElementById('dramaVoiceLockPreview');
  if (!box) return;
  const lines = dramaSelectedChars
    .filter(c => c.remark && c.remark.trim())
    .map(c => {
      const r = c.remark.trim();
      const hasPrefix = /^voice\s*:/i.test(r);
      const hasLock = /same voice style every time/i.test(r);
      const body = hasPrefix ? r : `Voice: ${c.name}, ${r}`;
      return hasLock ? body : `${body.replace(/\.+$/, '')}. Same voice style every time.`;
    });
  box.textContent = lines.length ? lines.join('\n') : 'Voice lock otomatis muncul dari remark karakter yang dipilih.';
}

async function updateDramaCharInLibrary(idx){
  const c = dramaSelectedChars[idx];
  if (!c) return;
  const r = await fetch('/api/characters', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: c.name, gender: c.gender || '', type: c.type || '', remark: c.remark || '' })
  });
  const d = await r.json();
  if (d.error) return alert('Gagal update karakter: ' + d.error);
  await loadCharacterLibrary();
  alert(`Karakter ${c.name} tersimpan ke Library.`);
}

async function saveNewDramaCharacter(){
  const name = (document.getElementById('dramaNewCharName')?.value || '').trim();
  const gender = (document.getElementById('dramaNewCharGender')?.value || '').trim();
  const type = (document.getElementById('dramaNewCharType')?.value || '').trim();
  const remark = (document.getElementById('dramaNewCharRemark')?.value || '').trim();
  const file = document.getElementById('dramaNewCharSheet')?.files[0];
  if (!name) return alert('Nama karakter wajib diisi');
  let base64 = '', thumbnail = '';
  if (file) {
    const dataUrl = await new Promise((res, rej) => {
      const rd = new FileReader(); rd.onload = () => res(rd.result); rd.onerror = rej; rd.readAsDataURL(file);
    });
    base64 = dataUrl.split(',')[1];
    try { thumbnail = await makeThumbnail(dataUrl, 150, 0.7); } catch(e){}
  }
  const r = await fetch('/api/characters', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, gender, type, remark, base64, thumbnail })
  });
  const d = await r.json();
  if (d.error) return alert('Gagal simpan karakter: ' + d.error);
  document.getElementById('dramaNewCharName').value = '';
  document.getElementById('dramaNewCharGender').value = '';
  document.getElementById('dramaNewCharType').value = '';
  document.getElementById('dramaNewCharRemark').value = '';
  document.getElementById('dramaNewCharSheet').value = '';
  toggleDramaBox('dramaNewCharBox', false);
  await loadCharacterLibrary();
  const added = (window._characterLibraryList || []).find(x => x.name === name);
  if (added && !dramaSelectedChars.some(s => String(s.id) === String(added.id))) {
    dramaSelectedChars.push({ ...added });
    renderDramaSelectedChars();
    renderDramaCharacterLibrary();
  }
}

async function loadBackgroundLibrary(){
  try {
    const r = await fetch('/api/backgrounds');
    const d = await r.json();
    dramaBgLibraryCache = d.backgrounds || [];
    renderDramaBgLibrary();
  } catch(e){ console.log('Load Background Library gagal:', e.message); }
}

function renderDramaBgLibrary(){
  const box = document.getElementById('dramaBgLibrary');
  if (!box) return;
  const all = dramaBgLibraryCache || [];
  const q = (document.getElementById('dramaBgSearch')?.value || '').trim().toLowerCase();
  const isPicked = (b) => dramaSelectedBackgrounds.some(s => String(s.id) === String(b.id));
  const list = q ? all.filter(b => String(b.name || '').toLowerCase().includes(q) || isPicked(b)) : all;
  if (!all.length) {
    box.innerHTML = '<span style="font-size:12.5px;color:var(--dim)">Belum ada gambar background di Library. Klik Upload Background Baru di bawah.</span>';
    return;
  }
  if (!list.length) {
    box.innerHTML = `<span style="font-size:12.5px;color:var(--dim)">Tidak ada background yang cocok dengan "${escHtml(q)}".</span>`;
    return;
  }
  box.innerHTML = '';
  list.forEach(b => {
    const isSel = isPicked(b);
    const chip = document.createElement('div');
    chip.className = 'drama-char-chip' + (isSel ? ' selected' : '');
    const thumb = (b.thumbnail && b.thumbnail.length < 30000) ? b.thumbnail : '';
    chip.innerHTML = `${thumb ? `<img src="data:image/jpeg;base64,${thumb}" alt="${escHtml(b.name)}">` : `<div class="no-thumb">No thumb</div>`}`
      + `<button type="button" class="drama-chip-x" title="Hapus background" aria-label="Hapus ${escHtml(b.name)}">&times;</button>`
      + (videoCapabilities.upload ? `<button type="button" class="drama-chip-re" title="Upload ulang aset ke provider video" aria-label="Upload ulang aset ${escHtml(b.name)}">&#8635;</button>` : '')
      + `<div style="font-size:12px;font-weight:600">${escHtml(b.name)}</div>`
      + `<div style="font-size:10px;color:${isSel ? '#16a34a' : '#777'}">${isSel ? 'Terpilih' : (b.assetId ? 'assetId OK' : 'Belum upload')}</div>`
      + (isSel ? `<button type="button" class="drama-chip-unpick">Batal Pilih</button>` : '');
    const x = chip.querySelector('.drama-chip-x');
    if (x) x.onclick = (e) => { e.stopPropagation(); deleteDramaBackground(b.id, b.name); };
    const re = chip.querySelector('.drama-chip-re');
    if (re) re.onclick = (e) => { e.stopPropagation(); reuploadBackgroundAsset(b.id, b.name); };
    const unpick = chip.querySelector('.drama-chip-unpick');
    if (unpick) unpick.onclick = (e) => { e.stopPropagation(); unpickDramaBg(b.id); };
    chip.onclick = () => toggleDramaBg(b);
    box.appendChild(chip);
  });
}

// Batal pilih background: keluarkan dari Terpilih, tetap ada di Library.
function unpickDramaBg(id){
  dramaSelectedBackgrounds = dramaSelectedBackgrounds.filter(s => String(s.id) !== String(id));
  renderDramaSelectedBgs();
  renderDramaBgLibrary();
}

// Hapus background permanen dari Library (konfirmasi dulu), lalu refresh grid + detail.
async function deleteDramaBackground(id, name){
  if (!confirm(`Hapus background ${name} dari Library?`)) return;
  try {
    const r = await fetch(`/api/backgrounds/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || 'Gagal hapus');
    dramaBgLibraryCache = (dramaBgLibraryCache || []).filter(x => String(x.id) !== String(id));
    unpickDramaBg(id);
    await loadBackgroundLibrary();
  } catch(e){ alert('Gagal hapus background: ' + e.message); }
}

function toggleDramaBg(b){
  const idx = dramaSelectedBackgrounds.findIndex(s => String(s.id) === String(b.id));
  if (idx >= 0) dramaSelectedBackgrounds.splice(idx, 1);
  else dramaSelectedBackgrounds.push({ ...b });
  renderDramaSelectedBgs();
  renderDramaBgLibrary();
}

function removeDramaBg(idx){
  dramaSelectedBackgrounds.splice(idx, 1);
  renderDramaSelectedBgs();
  renderDramaBgLibrary();
}

function renderDramaSelectedBgs(){
  const wrap = document.getElementById('dramaSelectedBgs');
  if (!wrap) return;
  wrap.innerHTML = '';
  dramaSelectedBackgrounds.forEach((b, idx) => {
    const card = document.createElement('div');
    card.className = 'drama-selected-card';
    card.innerHTML = `
      <div class="drama-selected-head">
        <strong>${escHtml(b.name)} <span style="font-size:11px;font-weight:400;color:var(--dim)">${videoCapabilities.upload ? (b.assetId ? '(assetId: '+escHtml(b.assetId)+')' : '(belum ada assetId)') : '(gambar siap - inline)'}</span></strong>
        <button type="button" class="btn-mini" onclick="removeDramaBg(${idx})">Hapus</button>
      </div>
    `;
    wrap.appendChild(card);
  });
}

async function saveNewBackground(){
  const name = (document.getElementById('dramaNewBgName')?.value || '').trim();
  const file = document.getElementById('dramaNewBgFile')?.files[0];
  const drama_id = document.getElementById('dramaSelect')?.value || '';
  if (!name) return alert('Nama background wajib diisi');
  if (!file) return alert('Pilih file gambar background dulu');
  const dataUrl = await new Promise((res, rej) => {
    const rd = new FileReader(); rd.onload = () => res(rd.result); rd.onerror = rej; rd.readAsDataURL(file);
  });
  const base64 = dataUrl.split(',')[1];
  let thumbnail = '';
  try { thumbnail = await makeThumbnail(dataUrl, 150, 0.7); } catch(e){}
  const r = await fetch('/api/backgrounds', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, drama_id, base64, thumbnail })
  });
  const d = await r.json();
  if (d.error) return alert('Gagal simpan background: ' + d.error);
  document.getElementById('dramaNewBgName').value = '';
  document.getElementById('dramaNewBgFile').value = '';
  toggleDramaBox('dramaNewBgBox', false);
  await loadBackgroundLibrary();
  const added = d.background || (dramaBgLibraryCache || []).find(x => x.name === name);
  if (added && !dramaSelectedBackgrounds.some(s => String(s.id) === String(added.id))) {
    dramaSelectedBackgrounds.push({ ...added });
    renderDramaSelectedBgs();
    renderDramaBgLibrary();
  }
}

// Nomor episode berikutnya = max(data-epnum yang ada) + 1. JANGAN fallback ke '1',
// karena itu bikin episode baru menimpa Episode 1 (server upsert by key).
function nextDramaEpisodeNumber(){
  const sel = document.getElementById('dramaEpisodeSelect');
  const nums = Array.from((sel && sel.options) || [])
    .map(o => parseInt(o.getAttribute('data-epnum') || '', 10))
    .filter(n => Number.isFinite(n));
  return String(nums.length ? Math.max(...nums) + 1 : 1);
}

function currentDramaEpisodeNumber(){
  const sel = document.getElementById('dramaEpisodeSelect');
  const opt = sel && sel.selectedOptions && sel.selectedOptions[0];
  const fromOpt = opt ? (opt.getAttribute('data-epnum') || '') : '';
  return fromOpt || nextDramaEpisodeNumber();
}

async function generateDramaPrompt(){
  if (!geminiKeys.length && !geminiApiKey) return alert('Isi Gemini API Key dulu');
  const synopsis = (document.getElementById('dramaSynopsis')?.value || '').trim();
  if (!synopsis) return alert('Isi sinopsis episode dulu');
  const dramaId = document.getElementById('dramaSelect')?.value || '';
  const dramaObj = dramaListCache.find(d => d.id === dramaId) || {};
  const season = document.getElementById('dramaSeasonSelect')?.value || '1';
  const epNum = currentDramaEpisodeNumber();
  const epTitle = (document.getElementById('dramaEpTitle')?.value || '').trim();
  const duration = document.getElementById('dramaDuration')?.value || '30';
  const charTokens = dramaSelectedChars.map(c => String(c.id || c.name));
  const bgIds = dramaSelectedBackgrounds.map(b => String(b.id || b.name)).join(',');
  const aspectRatio = (document.getElementById('dramaAspect')?.value || '9:16').trim() || '9:16';

  for (const c of dramaSelectedChars) {
    try {
      await fetch('/api/characters', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: c.name, gender: c.gender || '', type: c.type || '', remark: c.remark || '' })
      });
    } catch(e){}
  }

  const btn = document.getElementById('dramaGenBtn');
  btn.disabled = true; btn.textContent = 'Generating...';
  try {
    let d = null;
    const keysToTry = geminiKeys.length ? [...geminiKeys] : [geminiApiKey];
    for (let i = 0; i < keysToTry.length; i++) {
      const keyToUse = getNextGeminiKey();
      btn.textContent = `Generating (Key ${i+1}/${keysToTry.length})...`;
      const r = await fetch('/api/drama/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          geminiApiKey: keyToUse,
          dramaTitle: dramaObj.title || '',
          dramaDescription: dramaObj.description || '',
          season,
          episodeNumber: epNum,
          episodeTitle: epTitle,
          synopsis,
          duration,
          characters: charTokens,
          background_id: bgIds,
          aspectRatio
        })
      });
      d = await r.json();
      if (!d.error) break;
      if (String(d.error).toLowerCase().includes('rate limit') || String(d.error).includes('429') || String(d.error).includes('API key not valid') || String(d.error).includes('401')) continue;
      break;
    }
    if (d?.error) throw new Error(d.error);
    setPrompt('dramaClip1', d.prompt_clip1 || '');
    setPrompt('dramaClip2', d.prompt_clip2 || '');
    showDramaWarnings(d.warnings);
  } catch(e){ alert('Error: ' + e.message); }
  btn.disabled = false; btn.textContent = 'Generate';
}

// Warning generator (mis. dialog < 5 kata) ditampilkan di bawah kotak prompt Clip.
function showDramaWarnings(list){
  const box = document.getElementById('dramaWarnings');
  if (!box) return;
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  box.innerHTML = arr.length
    ? '<strong>Perhatian:</strong><ul>' + arr.map(w => `<li>${String(w).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</li>`).join('') + '</ul>'
    : '';
  box.style.display = arr.length ? 'block' : 'none';
}

async function saveDramaEpisode(){
  const drama_id = document.getElementById('dramaSelect')?.value || '';
  const season = document.getElementById('dramaSeasonSelect')?.value || '';
  if (!drama_id) return alert('Pilih atau buat Drama dulu.');
  if (!season) return alert('Pilih atau tambah Season dulu.');
  const episode_number = currentDramaEpisodeNumber();
  const title = (document.getElementById('dramaEpTitle')?.value || '').trim();
  const synopsis = promptText('dramaSynopsis');
  const prompt_clip1 = promptText('dramaClip1');
  const prompt_clip2 = promptText('dramaClip2');
  const duration = document.getElementById('dramaDuration')?.value || '30';
  const characters = dramaSelectedChars.map(c => String(c.id)).join(',');
  const background_id = dramaSelectedBackgrounds.map(b => String(b.id)).join(',');

  const btn = document.getElementById('dramaSaveEpBtn');
  btn.disabled = true; btn.textContent = 'Menyimpan...';
  try {
    const r = await fetch('/api/episodes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: currentDramaEpisodeId || undefined,
        drama_id, season, episode_number, title, synopsis,
        prompt_clip1, prompt_clip2, duration, characters, background_id
      })
    });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    currentDramaEpisodeId = d.episode.id;
    await loadDramaSeasons(drama_id, season);
    await loadDramaEpisodes(drama_id, season, d.episode.id);
    const st = document.getElementById('dramaSaveStatus');
    if (st) st.textContent = `Tersimpan: Season ${d.episode.season} Ep ${d.episode.episode_number}`;
  } catch(e){ alert('Gagal simpan episode: ' + e.message); }
  btn.disabled = false; btn.textContent = 'Simpan Episode';
}

// Rapikan output prompt drama ke bentuk minimalis: daftar "Ref N: Nama" (Ref 1..N wajah,
// lalu background), tanpa header/section (Generate ONE..., Camera:, Position:, Tone:, Voice:, Timeline:).
// Mapping DARI DEKLARASI ("Ref N is Nama" / "Ref N = Nama" / "Ref N: Nama"), bukan kedekatan nama.
function refToken(n, style){
  return style === 'image' ? `image ${n}` : `Ref ${n}`;
}
function faceRefText(n, name, style){
  return style === 'image' ? `image ${n} is ${name}. Use image ${n} ONLY for ${name}'s face.` : `Ref ${n}: ${name}`;
}
function bgRefText(n, name, style){
  return style === 'image' ? `image ${n} is the background. Use image ${n} ONLY for the background, NEVER for a face.` : `Ref ${n}: ${name}`;
}
function sanitizeDramaPrompt(prompt, refMap) {
  let out = String(prompt || '');
  if (!out.trim()) return out;
  const style = (videoCapabilities && videoCapabilities.refStyle === 'image') ? 'image' : 'ref';

  out = out.replace(/@image\s*(\d+)/gi, (m, n) => refToken(n, style));
  // Buang header/section yang tidak boleh ada di output minimalis.
  out = out.split('\n')
    .filter(line => !/^\s*(?:Generate ONE continuous|Camera:|Position\b|Tone:|Voice\b|Staging\b|Timeline:|STRICT RULES|===CLIP|-\s*[^:\n]{1,60}:)/i.test(line))
    .join('\n');
  // Dialog: elipsis "..." -> koma (biar tidak looping saat dibacakan).
  out = out.replace(/(says in Indonesian[^\n"]*")([^"\n]*)(")/gi,
    (m, a, d, c) => a + d.replace(/\.{2,}|…+/g, ',').replace(/\s*,\s*,+/g, ',').trim() + c);
  out = out.replace(/\s*\.{3,}\s*/g, ', ').replace(/\s*,\s*,+/g, ',');
  // Rapikan jarak: satu baris kosong sebelum tiap "Blok N".
  out = out.replace(/\n*(?=^\s*Blok\s*\d)/gim, '\n\n').replace(/\n{3,}/g, '\n\n').trim();

  if (!refMap || !refMap.length) return out;

  const faceNames = refMap.filter(r => r.kind === 'face').map(r => r.name);
  const bgNames = refMap.filter(r => r.kind === 'background').map(r => r.name);
  const order = [];
  for (const n of faceNames) if (!order.includes(n)) order.push(n);
  for (const n of bgNames) if (!order.includes(n)) order.push(n);
  const numOf = (n) => order.indexOf(n) + 1;
  const known = (list, name) => {
    const low = String(name).toLowerCase();
    // Nama terpanjang dulu: "Angkringan 2" jangan ketuker jadi "Angkringan".
    return list.slice().sort((a, b) => b.length - a.length).find(n => String(n).toLowerCase() === low);
  };

  const declRe = /^(?:Ref|image)\s*(\d+)\s*(?:is|=|:)\s*([^.\n]+)(?:\.[^\n]*)?$/gim;
  const numMap = new Map();
  out = out.replace(declRe, (line, oldNum, rawName) => {
    const name = String(rawName).replace(/\.$/, '').trim();
    const hit = known(faceNames, name) || known(bgNames, name);
    if (!hit) return '';                       // nama tidak dipilih -> tidak ada gambarnya
    numMap.set(String(oldNum), numOf(hit));
    return bgNames.includes(hit)
      ? bgRefText(numOf(hit), hit, style)
      : faceRefText(numOf(hit), hit, style);
  });

  // Semua token "Ref <lama>" di body ikut nomor baru (hindari tabrakan 1->2 & 2->1).
  if (numMap.size) {
    out = out.replace(/\b(?:Ref|image)\s+(\d+)\b/gi, (m, n) => (numMap.has(n) ? `\u0000${numMap.get(n)}\u0000` : m));
    out = out.replace(/\u0000(\d+)\u0000/g, (m, n) => refToken(n, style));
  }

  // Baris Ref wajib lengkap, urut nomor, dedupe per NOMOR (bukan per teks).
  const refByNum = new Map();
  for (const line of out.split('\n')) {
    const t = line.trim();
    if (!/^(?:Ref\s*\d+\s*:|image\s*\d+\s+(?:is|=))/i.test(t)) continue;
    const n = (t.match(/\d+/) || [])[0];
    if (n && !refByNum.has(n)) refByNum.set(n, t);
  }
  for (let i = 0; i < order.length; i++) {
    const name = order[i];
    const num = String(i + 1);
    if (!refByNum.get(num)) refByNum.set(num, bgNames.includes(name) ? bgRefText(i + 1, name, style) : faceRefText(i + 1, name, style));
  }
  const refs = [...refByNum.keys()].sort((a, b) => Number(a) - Number(b)).map(n => refByNum.get(n));
  const body = out.split('\n')
    .filter(l => !/^(?:Ref\s*\d+\s*:|image\s*\d+\s+(?:is|=))/i.test(l.trim()))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return `${refs.join('\n')}\n\n${body}`.trim();
}

async function generateDramaVideo(sceneIndex){
  const ev = (typeof window !== 'undefined' && window.event) || null;
  let btn = (ev && ev.currentTarget && ev.currentTarget.tagName === 'BUTTON') ? ev.currentTarget : null;
  if (!btn) btn = document.querySelector('#tab-drama button[onclick="generateDramaVideo(' + sceneIndex + ')"]');
  if (!btn) return alert('Tombol Generate tidak ketemu');
  const st = vidgenState(btn);

  const apiKey = vidgenApiKey || localStorage.getItem('vidgenApiKey') || document.getElementById('vidgenKey')?.value;
  if (!apiKey) return alert('Isi Video API Key dulu');

  const promptVal = promptText(sceneIndex === 0 ? 'dramaClip1' : 'dramaClip2');
  if (!promptVal || !promptVal.trim()) return alert('Prompt Clip masih kosong — Generate atau isi prompt dulu');

  if (!dramaSelectedChars.length) return alert('Pilih karakter dari Library dulu.');

  const box = vidgenResultBox(btn, sceneIndex);
  if (st.timer) { clearInterval(st.timer); st.timer = null; }
  st.jobId = null;
  box.innerHTML = '';
  btn.disabled = true; btn.textContent = 'Menyiapkan referensi...';

  try {
    const references = [];
    const refMap = []; // { kind:'face'|'background', name }
    for (const ch of dramaSelectedChars.slice(0, 3)) {
      // Provider tanpa /upload (mis. nexabot): kirim id+name, base64 dilengkapi server dari SQLite.
      if (ch.assetId || !videoCapabilities.upload) {
        references.push({ id: ch.id, name: ch.name, assetId: ch.assetId || '', url: ch.assetUrl || '', kind: 'face' });
        refMap.push({ kind: 'face', name: ch.name });
        continue;
      }
      const det = await (await fetch(`/api/characters/${encodeURIComponent(ch.id)}`)).json();
      const b64 = det?.character?.base64;
      if (!b64) throw new Error(`Karakter ${ch.name} belum punya character sheet / assetId.`);
      btn.textContent = videoCapabilities.upload ? `Uploading ${ch.name}...` : 'Menyiapkan referensi...';
      const upRes = await fetch('/api/vidgen/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vidgenApiKey: apiKey, file: { base64: b64 } })
      });
      const upData = await upRes.json();
      if (!upData.asset && !upData.id) throw new Error('Upload gagal untuk ' + ch.name);
      const assetId = (upData.asset && upData.asset.id) || upData.id;
      const assetUrl = (upData.asset && (upData.asset.file_url || upData.asset.url)) || upData.file_url || upData.url;
      ch.assetId = assetId; ch.assetUrl = assetUrl;
      await fetch('/api/characters', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: ch.name, assetId, assetUrl })
      });
      references.push({ id: ch.id, name: ch.name, assetId, url: assetUrl, kind: 'face' });
      refMap.push({ kind: 'face', name: ch.name });
    }

    for (const bg of dramaSelectedBackgrounds) {
      // Provider tanpa /upload: kirim id+name, base64 dilengkapi server (inlineRefData).
      if (bg.assetId || !videoCapabilities.upload) {
        references.push({ id: bg.id, name: bg.name, assetId: bg.assetId || '', url: bg.assetUrl || '', kind: 'background' });
        refMap.push({ kind: 'background', name: bg.name });
        continue;
      }
      const det = await (await fetch(`/api/backgrounds/${encodeURIComponent(bg.id)}`)).json();
      const b64 = det?.background?.base64;
      if (!b64) throw new Error(`Background ${bg.name} belum punya gambar.`);
      btn.textContent = videoCapabilities.upload ? `Uploading bg ${bg.name}...` : 'Menyiapkan referensi...';
      const upRes = await fetch('/api/vidgen/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vidgenApiKey: apiKey, file: { base64: b64 } })
      });
      const upData = await upRes.json();
      if (!upData.asset && !upData.id) throw new Error('Upload background gagal untuk ' + bg.name);
      const assetId = (upData.asset && upData.asset.id) || upData.id;
      const assetUrl = (upData.asset && (upData.asset.file_url || upData.asset.url)) || upData.file_url || upData.url;
      bg.assetId = assetId; bg.assetUrl = assetUrl;
      await fetch('/api/backgrounds', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: bg.name, assetId, assetUrl })
      });
      references.push({ id: bg.id, name: bg.name, assetId, url: assetUrl, kind: 'background' });
      refMap.push({ kind: 'background', name: bg.name });
    }

    // SATU template final: prompt = isi text box (hasil Generate Drama), hanya nomor Ref/@image
    // dirapikan sesuai urutan referensi nyata. JANGAN tempel template/teks lain di sini.
    const finalDramaPrompt = sanitizeDramaPrompt(promptVal, refMap);

    btn.textContent = 'Mengirim ke Vidgen...';
    const durTotal = parseInt(document.getElementById('dramaDuration')?.value || '30', 10);
    const clipDur = durTotal <= 15 ? '15' : String(Math.min(15, Math.ceil(durTotal / 2)));
    const ratioVal = (document.getElementById('dramaAspect')?.value || '9:16').trim() || '9:16';
    const genRes = await fetch('/api/vidgen/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vidgenApiKey: apiKey,
        prompt: finalDramaPrompt,
        references,
        duration: clipDur,
        ratio: ratioVal
      })
    });
    const genData = await genRes.json();
    if (!genData.jobId) throw new Error(genData.error || 'Generate gagal');
    st.jobId = genData.jobId;
    box.textContent = 'Queued...';
    const myJob = st.jobId;
    st.timer = setInterval(async () => {
      if (st.jobId !== myJob) { clearInterval(st.timer); st.timer = null; return; }
      try {
        const jobRes = await fetch(`/api/vidgen/jobs/${myJob}?vidgenApiKey=${apiKey}`);
        const jobData = await jobRes.json();
        if (st.jobId !== myJob) return;
        const status = jobData.status || 'Processing...';
        if (status === 'Succeeded' || status === 'succeeded') {
          clearInterval(st.timer); st.timer = null; st.jobId = null;
          btn.disabled = false; btn.textContent = st.label;
          vidgenShowResult(box, jobData.resultUrl);
        } else if (status === 'Failed' || status === 'failed') {
          clearInterval(st.timer); st.timer = null; st.jobId = null;
          btn.disabled = false; btn.textContent = st.label;
          box.textContent = 'Error: ' + (jobData.errorMessage || 'Gagal generate');
        } else {
          box.textContent = status;
        }
      } catch(e){
        clearInterval(st.timer); st.timer = null; st.jobId = null;
        btn.disabled = false; btn.textContent = st.label;
        box.textContent = 'Poll error: ' + e.message;
      }
    }, 5000);
  } catch(err){
    if (st.timer) { clearInterval(st.timer); st.timer = null; }
    st.jobId = null;
    btn.disabled = false; btn.textContent = st.label;
    box.textContent = 'Error: ' + err.message;
  }
}

document.addEventListener('DOMContentLoaded',()=>{
  const g=document.getElementById('geminiKey'); if(g) g.value=geminiKeys.join('\n');
  const v=document.getElementById('vidgenKey'); if(v) v.value=vidgenApiKey;
  addCharacterSlot(); addCharacterSlot();
  loadCharacterLibrary();
  loadDramas();
  loadBackgroundLibrary();
  loadVideoProviderInfo();
});

// Info provider video aktif (dari .env di server). Tidak wajib ada.
async function loadVideoProviderInfo(){
  try{
    const d = await (await fetch('/api/video/provider')).json();
    if (d && d.capabilities) videoCapabilities = { ...videoCapabilities, ...d.capabilities };
    if (d && d.refStyle) videoCapabilities.refStyle = d.refStyle === 'image' ? 'image' : 'ref';
    const el = document.getElementById('videoProviderInfo');
    if (el) el.textContent = d.provider
      ? `Provider aktif: ${d.provider}${d.model ? ' / ' + d.model : ''}.${d.capabilities && d.capabilities.upload === false ? ' Aset dikirim langsung (base64), tanpa upload.' : ''}`
      : '';
  }catch(e){ console.log('Provider info gagal:', e.message); }
}