'use strict';

const MAX_PHOTOS = 5;
const MAX_SIDE = 1280; // px: se reducen las fotos antes de enviarlas
const LOW_CONFIDENCE = 0.3; // por debajo, se avisa de que el resultado es dudoso
const HISTORY_KEY = 'plantas.historial.v1';
const HISTORY_MAX = 60;
const PREFS_KEY = 'plantas.preferencias.v1';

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
  resultsTitle: $('#results-title'),
  lowConfidence: $('#low-confidence'),
  resultList: $('#result-list'),
  otherResults: $('#other-results'),
  otherList: $('#other-list'),
  remaining: $('#remaining'),
  tpl: $('#photo-tpl'),
  historyList: $('#history-list'),
  historyEmpty: $('#history-empty'),
  historyCount: $('#history-count'),
  historyClear: $('#history-clear'),
  history: $('#history'),
  lastPlant: $('#last-plant'),
  lastCard: $('#last-card'),
  olderTitle: $('#older-title'),
  saveLocation: $('#save-location'),
};

const ORGAN_ES = { leaf: 'hoja', flower: 'flor', fruit: 'fruto', bark: 'corteza', habit: 'planta entera', other: 'otro' };

// --- Preferencias (zona y ubicación) -----------------------------------------
const prefs = readJson(PREFS_KEY, { zone: 'region', saveLocation: false });
const zoneInputs = [...document.querySelectorAll('input[name="zone"]')];
for (const input of zoneInputs) {
  input.checked = input.value === prefs.zone;
  input.addEventListener('change', () => { prefs.zone = currentZone(); writeJson(PREFS_KEY, prefs); });
}
els.saveLocation.checked = prefs.saveLocation;
els.saveLocation.addEventListener('change', () => {
  prefs.saveLocation = els.saveLocation.checked;
  writeJson(PREFS_KEY, prefs);
});

function currentZone() {
  return zoneInputs.find((i) => i.checked)?.value || 'region';
}
function setZone(zone) {
  for (const i of zoneInputs) i.checked = i.value === zone;
  prefs.zone = zone;
  writeJson(PREFS_KEY, prefs);
}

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
        const blob = await shrink(file, MAX_SIDE);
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

// Reduce la foto a maxSide px y la convierte a JPEG (más rápido de enviar).
async function shrink(file, maxSide, quality = 0.86) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', quality),
  );
}

// Miniatura cuadrada para el historial, como texto (data URL) para guardarla en el móvil.
async function thumbnail(blob, side = 160) {
  const bitmap = await createImageBitmap(blob);
  const s = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - s) / 2, (bitmap.height - s) / 2, s, s, 0, 0, side, side);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.7);
}

// Pide la ubicación sin bloquear: si tarda o se deniega, se sigue sin ella.
function getLocation() {
  if (!prefs.saveLocation || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: +p.coords.latitude.toFixed(5), lon: +p.coords.longitude.toFixed(5) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  });
}

// --- Identificar ------------------------------------------------------------
els.identify.addEventListener('click', () => identify(currentZone()));

async function identify(zone) {
  if (photos.length === 0) return;
  const form = new FormData();
  form.append('zone', zone);
  photos.forEach((p, i) => {
    form.append('organs', p.organ);
    form.append('images', p.blob, `foto-${i + 1}.jpg`);
  });

  els.identify.disabled = true;
  els.results.hidden = true;
  showStatus('Identificando la planta…', 'loading');
  const locationPromise = getLocation();

  try {
    const res = await fetch('/api/identify', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.notFound) return showNotFound(zone);
      throw new Error(data.error || `Error ${res.status}`);
    }
    hideStatus();
    const results = (data.results || []).filter((r) => r.score >= 0.01);
    if (results.length === 0) return showNotFound(zone);
    data.results = results;
    showResults(data, { zone });
    await saveToHistory(data, zone, await locationPromise);
  } catch (err) {
    showStatus(err.message === 'Failed to fetch' ? 'No hay conexión con el servidor.' : err.message, 'error');
  } finally {
    els.identify.disabled = photos.length === 0;
  }
}

function showNotFound(zone) {
  const msg =
    zone === 'region'
      ? 'No se ha encontrado entre las plantas silvestres de España y Portugal. Si es de jardín o de interior, búscala en todo el mundo.'
      : 'No se ha reconocido ninguna planta. Prueba con una foto más cercana de una hoja o una flor.';
  showStatus(msg, 'error');
  if (zone === 'region') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = 'Buscar en todo el mundo';
    btn.addEventListener('click', () => { setZone('world'); identify('world'); });
    els.status.append(btn);
  }
}

// --- Resultados ---------------------------------------------------------------
function showResults(data, { zone, fromHistory = false, date = null } = {}) {
  const results = data.results;
  els.resultsTitle.textContent = fromHistory ? `Identificada el ${formatDate(date)}` : 'Resultados';

  const top = results[0].score;
  els.lowConfidence.hidden = top >= LOW_CONFIDENCE;
  if (top < LOW_CONFIDENCE) {
    els.lowConfidence.replaceChildren(
      bold('No está muy segura. '),
      document.createTextNode(
        'Para acertar más: haz la foto de cerca a una sola hoja o a una flor, con buena luz y fondo despejado, o añade otra foto de otra parte de la planta.',
      ),
    );
    if (!fromHistory && zone === 'region') {
      els.lowConfidence.append(
        document.createTextNode(' Si es una planta de jardín o de interior, '),
        actionLink('búscala en todo el mundo', () => { setZone('world'); identify('world'); }),
        document.createTextNode('.'),
      );
    }
  }

  els.resultList.replaceChildren(resultItem(results[0], true));
  const others = results.slice(1);
  els.otherList.replaceChildren(...others.map((r) => resultItem(r, false)));
  els.otherResults.hidden = others.length === 0;
  els.otherResults.open = false;
  els.otherResults.querySelector('summary').textContent =
    others.length === 1 ? 'Otra posibilidad (1)' : `Otras posibilidades (${others.length})`;
  els.remaining.textContent =
    !fromHistory && data.remaining != null ? `Consultas restantes hoy en tu cuenta de Pl@ntNet: ${data.remaining}` : '';
  els.results.hidden = false;
  els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resultItem(r, isTop) {
  const li = document.createElement('li');
  li.className = 'result';
  const pct = Math.round(r.score * 100);
  const common = r.commonNames[0] || r.scientificName;
  const others = r.commonNames.slice(1, 4);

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
    <details class="ficha">
      <summary>Ficha de la planta</summary>
      <div class="ficha-body"></div>
    </details>
    <p class="links"></p>`;

  li.querySelector('.common').textContent = common;
  li.querySelector('.name').textContent = r.scientificName;
  li.querySelector('.auth').textContent = r.author;
  li.querySelector('.meta').textContent = [
    r.family && `Familia: ${r.family}`,
    others.length && `También llamada: ${others.join(', ')}`,
  ].filter(Boolean).join(' · ');

  const links = li.querySelector('.links');
  if (r.gbifId) links.append(link('GBIF', `https://www.gbif.org/species/${r.gbifId}`));
  if (r.powoId) links.append(link('POWO (Kew)', `https://powo.science.kew.org/taxon/urn:lsid:ipni.org:names:${r.powoId}`));
  if (!links.children.length) links.remove();

  const refs = li.querySelector('.refs');
  for (const img of r.images || []) {
    if (!img.url) continue;
    const el = document.createElement('img');
    el.src = img.url;
    el.loading = 'lazy';
    el.alt = `${r.scientificName}${img.organ ? ` (${ORGAN_ES[img.organ] || img.organ})` : ''}`;
    el.title = img.citation;
    refs.append(el);
  }
  if (!refs.children.length) refs.remove();

  const details = li.querySelector('.ficha');
  const body = li.querySelector('.ficha-body');
  details.addEventListener('toggle', () => {
    if (details.open && !body.dataset.loaded) {
      body.dataset.loaded = '1';
      fillFicha(body, r);
    }
  });
  if (isTop) details.open = true;
  return li;
}

// --- Ficha de Wikipedia ---------------------------------------------------------
const wikiCache = new Map();

function wikiSummary(title) {
  if (!wikiCache.has(title)) {
    wikiCache.set(title, (async () => {
      try {
        const res = await fetch(
          `https://es.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`,
        );
        if (!res.ok) return null;
        const d = await res.json();
        if (d.type !== 'standard' || !d.extract) return null;
        return { title: d.title, extract: d.extract, url: d.content_urls?.mobile?.page || d.content_urls?.desktop?.page };
      } catch {
        return null;
      }
    })());
  }
  return wikiCache.get(title);
}

async function fillFicha(body, r) {
  body.replaceChildren(spinnerText('Buscando información…'));
  let info = await wikiSummary(r.scientificName);
  let aboutGenus = false;
  if (!info && r.genus && r.genus !== r.scientificName) {
    info = await wikiSummary(r.genus);
    aboutGenus = Boolean(info);
  }

  if (!info) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.append(
      'No hay ficha en Wikipedia en español para esta planta. ',
      link('Buscar en Wikipedia', `https://es.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(r.scientificName)}`),
    );
    body.replaceChildren(p);
    return;
  }

  const nodes = [];
  if (aboutGenus) {
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = `No hay ficha de esta especie; esto es sobre su género, ${r.genus}:`;
    nodes.push(note);
  }
  const text = document.createElement('p');
  text.className = 'extract';
  text.textContent = info.extract;
  const more = document.createElement('p');
  more.className = 'small muted';
  more.append(link('Seguir leyendo en Wikipedia', info.url), document.createTextNode(' · Texto de Wikipedia (CC BY-SA)'));
  nodes.push(text, more);
  body.replaceChildren(...nodes);
}

// --- Historial ----------------------------------------------------------------
let history = readJson(HISTORY_KEY, []);
renderHistory();

async function saveToHistory(data, zone, location) {
  let thumb = '';
  try { thumb = await thumbnail(photos[0].blob); } catch { /* sin miniatura */ }
  const entry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    date: new Date().toISOString(),
    zone,
    thumb,
    location,
    // Se guardan los 3 primeros resultados con 2 fotos de referencia, para ocupar poco.
    results: data.results.slice(0, 3).map((r) => ({ ...r, images: (r.images || []).slice(0, 2) })),
  };
  history.unshift(entry);
  history = history.slice(0, HISTORY_MAX);
  // Si no cabe en el móvil, se van quitando las más antiguas.
  while (!writeJson(HISTORY_KEY, history) && history.length > 1) history.pop();
  renderHistory();
}

function renderHistory() {
  const [last, ...older] = history;
  els.lastPlant.hidden = !last;
  els.lastCard.replaceChildren(...(last ? [historyItem(last, true)] : []));
  els.olderTitle.hidden = older.length === 0;
  els.historyList.replaceChildren(...older.map((e) => historyItem(e)));
  els.historyEmpty.hidden = history.length > 0;
  els.historyClear.hidden = history.length === 0;
  els.historyCount.textContent = history.length ? `(${history.length})` : '';
}

function historyItem(entry, big = false) {
  const top = entry.results[0];
  const li = document.createElement(big ? 'div' : 'li');
  li.className = big ? 'history-item big' : 'history-item';

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'history-open';
  if (entry.thumb) {
    const img = document.createElement('img');
    img.src = entry.thumb;
    img.alt = '';
    open.append(img);
  }
  const text = document.createElement('span');
  text.className = 'history-text';
  const name = document.createElement('strong');
  name.textContent = top.commonNames[0] || top.scientificName;
  const sci = document.createElement('em');
  sci.textContent = top.scientificName;
  const meta = document.createElement('span');
  meta.className = 'muted small';
  meta.textContent = `${formatDate(entry.date)} · ${Math.round(top.score * 100)}%`;
  text.append(name, sci, meta);
  open.append(text);
  open.addEventListener('click', () => showResults({ results: entry.results }, { fromHistory: true, date: entry.date }));

  const actions = document.createElement('span');
  actions.className = 'history-actions';
  if (entry.location) {
    const { lat, lon } = entry.location;
    const map = link('Mapa', `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`);
    map.className = 'small';
    actions.append(map);
  }
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'link-btn small';
  del.textContent = 'Borrar';
  del.setAttribute('aria-label', `Borrar ${name.textContent} del historial`);
  del.addEventListener('click', () => {
    history = history.filter((e) => e.id !== entry.id);
    writeJson(HISTORY_KEY, history);
    renderHistory();
  });
  actions.append(del);

  li.append(open, actions);
  return li;
}

// --- Limpiar pantalla -----------------------------------------------------------
// Quita las fotos y los resultados y deja a la vista el resumen de "Mis plantas",
// con la última planta escaneada destacada arriba.
for (const btn of document.querySelectorAll('.clear-btn')) btn.addEventListener('click', clearScreen);

function clearScreen() {
  for (const p of photos) URL.revokeObjectURL(p.url);
  photos.length = 0;
  render();
  hideStatus();
  els.results.hidden = true;
  els.resultList.replaceChildren();
  els.otherList.replaceChildren();
  const target = history.length ? els.history : document.body;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (history.length) {
    els.lastCard.classList.remove('flash');
    void els.lastCard.offsetWidth; // reinicia la animación
    els.lastCard.classList.add('flash');
  }
}

els.historyClear.addEventListener('click', () => {
  if (!confirm('¿Borrar todas las plantas guardadas en este móvil? No se puede deshacer.')) return;
  history = [];
  writeJson(HISTORY_KEY, history);
  renderHistory();
});

// --- Utilidades -----------------------------------------------------------------
function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function formatDate(iso) {
  return new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

function link(text, href) {
  const a = document.createElement('a');
  a.textContent = text;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function actionLink(text, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'link-btn';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function bold(text) {
  const b = document.createElement('strong');
  b.textContent = text;
  return b;
}

function spinnerText(text) {
  const p = document.createElement('p');
  p.className = 'loading-line muted';
  const s = document.createElement('span');
  s.className = 'spinner';
  p.append(s, document.createTextNode(text));
  return p;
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
  const t = document.createElement('span');
  t.textContent = msg;
  els.status.append(t);
}

function hideStatus() {
  els.status.hidden = true;
}
