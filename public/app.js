'use strict';

const MAX_PHOTOS = 5;
const MAX_SIDE = 1280; // px: se reducen las fotos antes de enviarlas

const $ = (sel) => document.querySelector(sel);
const photos = []; // { blob, url, organ }

const els = {
  camera: $('#camera'),
  gallery: $('#gallery'),
  list: $('#photos'),
  count: $('#count'),
  identify: $('#identify'),
  status: $('#status'),
  results: $('#results'),
  resultList: $('#result-list'),
  remaining: $('#remaining'),
  tpl: $('#photo-tpl'),
};

const ORGAN_ES = { leaf: 'hoja', flower: 'flor', fruit: 'fruto', bark: 'corteza', habit: 'planta entera', other: 'otro' };

// --- Estado del servidor ---------------------------------------------------
fetch('/api/status')
  .then((r) => r.json())
  .then((s) => {
    $('#config-warning').hidden = s.configured;
    $('#mock-notice').hidden = !s.mock;
  })
  .catch(() => {});

// --- Añadir y quitar fotos -------------------------------------------------
for (const input of [els.camera, els.gallery]) {
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    for (const file of files) {
      if (photos.length >= MAX_PHOTOS) {
        showStatus(`Máximo ${MAX_PHOTOS} fotos por consulta.`, 'error');
        break;
      }
      try {
        const blob = await shrink(file);
        photos.push({ blob, url: URL.createObjectURL(blob), organ: 'auto' });
      } catch {
        showStatus(`No se pudo abrir «${file.name}». Prueba con una foto JPG o PNG.`, 'error');
      }
    }
    render();
  });
}

function render() {
  els.list.replaceChildren(
    ...photos.map((p, i) => {
      const li = els.tpl.content.firstElementChild.cloneNode(true);
      li.querySelector('img').src = p.url;
      li.querySelector('img').alt = `Foto ${i + 1}`;
      const sel = li.querySelector('select');
      sel.value = p.organ;
      sel.addEventListener('change', () => { p.organ = sel.value; });
      li.querySelector('.remove').addEventListener('click', () => {
        URL.revokeObjectURL(p.url);
        photos.splice(i, 1);
        render();
      });
      return li;
    }),
  );
  els.count.textContent = `(${photos.length}/${MAX_PHOTOS})`;
  els.identify.disabled = photos.length === 0;
}

// Reduce la foto a MAX_SIDE px y la convierte a JPEG (más rápido de enviar).
async function shrink(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', 0.86),
  );
}

// --- Identificar ------------------------------------------------------------
els.identify.addEventListener('click', async () => {
  const form = new FormData();
  photos.forEach((p, i) => {
    form.append('organs', p.organ);
    form.append('images', p.blob, `foto-${i + 1}.jpg`);
  });

  els.identify.disabled = true;
  els.results.hidden = true;
  showStatus('Identificando la planta…', 'loading');

  try {
    const res = await fetch('/api/identify', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    hideStatus();
    showResults(data);
  } catch (err) {
    showStatus(err.message === 'Failed to fetch' ? 'No hay conexión con el servidor.' : err.message, 'error');
  } finally {
    els.identify.disabled = photos.length === 0;
  }
});

function showResults(data) {
  const results = (data.results || []).filter((r) => r.score >= 0.01);
  if (results.length === 0) {
    showStatus('No se ha reconocido ninguna planta. Prueba con una foto más cercana de la hoja o la flor.', 'error');
    return;
  }

  els.resultList.replaceChildren(...results.map(resultItem));
  els.remaining.textContent =
    data.remaining != null ? `Consultas restantes hoy en tu cuenta de Pl@ntNet: ${data.remaining}` : '';
  els.results.hidden = false;
  els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resultItem(r) {
  const li = document.createElement('li');
  li.className = 'result';
  const pct = Math.round(r.score * 100);
  const common = r.commonNames[0] || r.scientificName;
  const others = r.commonNames.slice(1, 4);
  const wiki = `https://es.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(r.scientificName)}`;

  li.innerHTML = `
    <div class="result-head">
      <div>
        <p class="common"></p>
        <p class="sci"><span class="name"></span> <span class="auth"></span></p>
      </div>
      <span class="pct">${pct}%</span>
    </div>
    <div class="bar" role="img" aria-label="Confianza ${pct}%"><span style="width:${Math.max(pct, 2)}%"></span></div>
    <p class="meta"></p>
    <div class="refs"></div>
    <p class="links"><a target="_blank" rel="noopener" class="wiki">Wikipedia</a></p>`;

  li.querySelector('.common').textContent = common;
  li.querySelector('.name').textContent = r.scientificName;
  li.querySelector('.auth').textContent = r.author;
  li.querySelector('.meta').textContent = [
    r.family && `Familia: ${r.family}`,
    others.length && `También llamada: ${others.join(', ')}`,
  ].filter(Boolean).join(' · ');
  li.querySelector('.wiki').href = wiki;

  const links = li.querySelector('.links');
  if (r.gbifId) links.append(link('GBIF', `https://www.gbif.org/species/${r.gbifId}`));
  if (r.powoId) links.append(link('POWO (Kew)', `https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:${r.powoId}`));

  const refs = li.querySelector('.refs');
  for (const img of r.images) {
    if (!img.url) continue;
    const el = document.createElement('img');
    el.src = img.url;
    el.loading = 'lazy';
    el.alt = `${r.scientificName}${img.organ ? ` (${ORGAN_ES[img.organ] || img.organ})` : ''}`;
    el.title = img.citation;
    refs.append(el);
  }
  if (!refs.children.length) refs.remove();
  return li;
}

function link(text, href) {
  const a = document.createElement('a');
  a.textContent = text;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function showStatus(msg, kind) {
  els.status.hidden = false;
  els.status.className = `status ${kind === 'error' ? 'error' : ''}`;
  els.status.replaceChildren();
  if (kind === 'loading') {
    const s = document.createElement('span');
    s.className = 'spinner';
    els.status.append(s);
  }
  els.status.append(document.createTextNode(msg));
}

function hideStatus() {
  els.status.hidden = true;
}
