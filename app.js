// app.js - Video to Prompt + SQLite Library + Remark + Thumbnail Kompress - FIXED
let mvCharacters = []; window.mvCharacters = mvCharacters;
let lockedPalette = [];
let vidgenApiKey = localStorage.getItem('vidgenApiKey') || '';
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
    const countEl = document.getElementById('libCount');
    if (countEl) countEl.textContent = `Library: ${list.length} karakter di DB`;
    document.querySelectorAll('.char-library').forEach(sel => {
      const cur = sel.value;
      sel.innerHTML = '<option value="">-- Pilih dari Library (SQLite) --</option>';
      list.forEach(c => {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = `${c.name} - ${c.remark||'tanpa remark'}`;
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
        list.forEach(c => {
          const item = document.createElement('div');
          const isSelected = selChar && selChar.name === c.name && selChar.remark === c.remark;
          item.style.cssText = `cursor:pointer;border:2px solid ${isSelected ? '#22c55e' : '#ddd'};border-radius:8px;padding:4px;text-align:center;width:84px`;
          const thumb = (c.thumbnail && c.thumbnail.length < 30000) ? c.thumbnail : '';
          item.innerHTML = `${thumb ? `<img src="data:image/jpeg;base64,${thumb}" style="width:72px;height:72px;object-fit:cover;border-radius:6px">` : `<div style="width:72px;height:72px;background:#eee;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:10px">No thumb</div>`}<div style="font-size:11px;font-weight:bold">${c.name}</div><div style="font-size:10px;color:#666">${c.remark||''}</div><div style="font-size:10px;color:${isSelected ? '#16a34a' : '#999'}">${isSelected ? 'Terpilih' : 'Klik untuk pilih'}</div>`;
          item.onclick = (e) => { pickFromLibrary(e.currentTarget, c.id); };
          box.appendChild(item);
        });
      });
    } catch(e){ console.log('Thumbnail list error:', e.message); }
  } catch(e){ console.log('Load Library gagal:', e.message); }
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
  mvCharacters[idx].name = c.name; mvCharacters[idx].gender = c.gender || ''; mvCharacters[idx].remark = c.remark || ''; mvCharacters[idx].assetId = c.assetId; mvCharacters[idx].assetUrl = c.assetUrl; mvCharacters[idx].base64 = c.base64; mvCharacters[idx].thumbnail = c.thumbnail;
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
  if(!apiKey) return alert('Isi Vidgen API Key dulu');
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
      if (ch.assetId) { references.push({assetId: ch.assetId, url: ch.assetUrl}); continue; }
      // Cuma karakter baru (belum ada assetId) yang diupload sekali.
      const uploadRes=await fetch('/api/vidgen/upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({vidgenApiKey:apiKey,file:{base64:ch.base64}})});
      const uploadData=await uploadRes.json();
      if(!uploadData.asset && !uploadData.id) throw new Error('Upload failed untuk '+ch.name+': '+(uploadData.error||JSON.stringify(uploadData).slice(0,200)));
      const assetId=(uploadData.asset&&uploadData.asset.id)||uploadData.id;
      const assetUrl=(uploadData.asset&& (uploadData.asset.file_url || uploadData.asset.url)) || uploadData.file_url || uploadData.url;
      ch.assetId = assetId; ch.assetUrl = assetUrl;
      try { await fetch('/api/characters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: ch.name, gender: ch.gender||'', remark: ch.remark||'', assetId, assetUrl, base64: ch.base64, thumbnail: ch.thumbnail||'' }) }); loadCharacterLibrary(); } catch(e){ console.log('Gagal simpan ke library:', e.message); }
      references.push({assetId, url: assetUrl});
    }
    const generateRes=await fetch('/api/vidgen/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({vidgenApiKey:apiKey,prompt:promptChunks[sceneIndex],references,characterNames:charNames,duration:'15',ratio:'16:9',palette:lockedPalette})});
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
document.addEventListener('DOMContentLoaded',()=>{
  const g=document.getElementById('geminiKey'); if(g) g.value=geminiKeys.join('\n');
  const v=document.getElementById('vidgenKey'); if(v) v.value=vidgenApiKey;
  addCharacterSlot(); addCharacterSlot();
  loadCharacterLibrary();
});