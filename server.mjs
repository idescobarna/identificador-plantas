// Servidor mínimo (sin dependencias) para el identificador de plantas.
// - Sirve la web de /public
// - Reenvía las fotos a la API de Pl@ntNet guardando la clave en el servidor
// Requiere Node 18 o superior.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');

// --- Configuración (.env) ---------------------------------------------------
loadEnv(path.join(ROOT, '.env'));
const API_KEY = process.env.PLANTNET_API_KEY || '';
// Dos zonas de búsqueda: la flora regional (más precisa para plantas silvestres)
// y todo el mundo (plantas de jardín, de interior o de otros países).
const PROJECT = process.env.PLANTNET_PROJECT || 'all';
const REGION_PROJECT = process.env.PLANTNET_REGION_PROJECT || 'k-southwestern-europe';
const LANG = process.env.PLANTNET_LANG || 'es';
const PORT = Number(process.env.PORT) || 3000;
const MOCK = process.env.PLANTNET_MOCK === '1';
// Si se define, el navegador pide esta contraseña (cualquier usuario) antes de abrir la app.
const APP_PASSWORD = process.env.APP_PASSWORD || '';

const ORGANS = new Set(['auto', 'leaf', 'flower', 'fruit', 'bark', 'habit', 'other']);
const MAX_IMAGES = 5;
const MAX_BODY = 25 * 1024 * 1024; // 25 MB

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    if (APP_PASSWORD && !isAuthorized(req)) {
      res.writeHead(401, {
        'www-authenticate': 'Basic realm="Identificador de plantas", charset="UTF-8"',
        'content-type': 'text/plain; charset=utf-8',
      });
      return res.end('Hace falta la contraseña para usar la app.');
    }
    if (req.method === 'POST' && url.pathname === '/api/identify') {
      return await handleIdentify(req, res);
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      return sendJson(res, 200, { configured: Boolean(API_KEY) || MOCK, mock: MOCK });
    }
    if (req.method === 'GET') return await serveStatic(url.pathname, res);
    sendJson(res, 405, { error: 'Método no permitido' });
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: 'Error interno del servidor' });
  }
});

server.listen(PORT, () => {
  console.log(`Identificador de plantas en http://localhost:${PORT}`);
  if (MOCK) console.log('Modo demostración: respuestas de ejemplo, sin llamar a Pl@ntNet.');
  else if (!API_KEY) console.warn('Falta PLANTNET_API_KEY en el archivo .env');
});

// --- Identificación ---------------------------------------------------------
async function handleIdentify(req, res) {
  if (!API_KEY && !MOCK) {
    return sendJson(res, 500, { error: 'El servidor no tiene configurada la clave de Pl@ntNet (PLANTNET_API_KEY).' });
  }

  const body = await readBody(req, MAX_BODY);
  if (!body) return sendJson(res, 413, { error: 'Las fotos pesan demasiado (máximo 25 MB en total).' });

  let incoming;
  try {
    incoming = await new Response(body, { headers: { 'content-type': req.headers['content-type'] || '' } }).formData();
  } catch {
    return sendJson(res, 400, { error: 'No se pudieron leer las fotos enviadas.' });
  }

  const images = incoming.getAll('images').filter((f) => typeof f === 'object');
  const organs = incoming.getAll('organs').map(String);
  const project = incoming.get('zone') === 'world' ? PROJECT : REGION_PROJECT;
  if (images.length === 0) return sendJson(res, 400, { error: 'Añade al menos una foto.' });
  if (images.length > MAX_IMAGES) return sendJson(res, 400, { error: `Máximo ${MAX_IMAGES} fotos por consulta.` });

  if (MOCK) return sendJson(res, 200, mockResponse());

  const form = new FormData();
  images.forEach((img, i) => {
    const organ = ORGANS.has(organs[i]) ? organs[i] : 'auto';
    form.append('organs', organ);
    form.append('images', img, img.name || `foto-${i + 1}.jpg`);
  });

  const apiUrl = new URL(`https://my-api.plantnet.org/v2/identify/${encodeURIComponent(project)}`);
  apiUrl.searchParams.set('api-key', API_KEY);
  apiUrl.searchParams.set('lang', LANG);
  apiUrl.searchParams.set('include-related-images', 'true');
  apiUrl.searchParams.set('nb-results', '5');

  let apiRes;
  try {
    apiRes = await fetch(apiUrl, { method: 'POST', body: form });
  } catch (err) {
    console.error('Error de red con Pl@ntNet:', err.message);
    return sendJson(res, 502, { error: 'No se pudo contactar con Pl@ntNet. Revisa la conexión a internet.' });
  }

  const data = await apiRes.json().catch(() => null);
  if (apiRes.ok && data) return sendJson(res, 200, simplify(data));

  const messages = {
    400: 'Pl@ntNet no aceptó las fotos. Prueba con otras imágenes (JPG o PNG).',
    401: 'La clave de Pl@ntNet no es válida.',
    403: 'La clave de Pl@ntNet no tiene permiso para esta consulta.',
    404: 'No se ha reconocido ninguna planta.',
    413: 'Las fotos pesan demasiado para Pl@ntNet.',
    414: 'Las fotos pesan demasiado para Pl@ntNet.',
    415: 'Formato de imagen no admitido. Usa JPG o PNG.',
    429: 'Se ha agotado el cupo de consultas de Pl@ntNet por hoy.',
  };
  console.error('Pl@ntNet respondió', apiRes.status, data?.message || '');
  sendJson(res, apiRes.status === 404 ? 404 : 502, {
    error: messages[apiRes.status] || `Pl@ntNet devolvió un error (${apiRes.status}).`,
    notFound: apiRes.status === 404,
  });
}

// Deja solo los datos que usa la interfaz.
function simplify(data) {
  return {
    remaining: data.remainingIdentificationRequests ?? null,
    results: (data.results || []).map((r) => ({
      score: r.score,
      scientificName: r.species?.scientificNameWithoutAuthor || '',
      author: r.species?.scientificNameAuthorship || '',
      genus: r.species?.genus?.scientificNameWithoutAuthor || '',
      family: r.species?.family?.scientificNameWithoutAuthor || '',
      commonNames: r.species?.commonNames || [],
      gbifId: r.gbif?.id || null,
      powoId: r.powo?.id || null,
      images: (r.images || []).slice(0, 4).map((img) => ({
        url: img.url?.m || img.url?.s || img.url?.o,
        organ: img.organ,
        citation: img.citation || '',
      })),
    })),
  };
}

function mockResponse() {
  return {
    remaining: 499,
    results: [
      { score: 0.87, scientificName: 'Lavandula angustifolia', author: 'Mill.', genus: 'Lavandula', family: 'Lamiaceae', commonNames: ['Lavanda', 'Espliego'], gbifId: 2927303, powoId: null, images: [] },
      { score: 0.06, scientificName: 'Lavandula latifolia', author: 'Medik.', genus: 'Lavandula', family: 'Lamiaceae', commonNames: ['Alhucema'], gbifId: 2927305, powoId: null, images: [] },
      { score: 0.02, scientificName: 'Rosmarinus officinalis', author: 'L.', genus: 'Rosmarinus', family: 'Lamiaceae', commonNames: ['Romero'], gbifId: null, powoId: null, images: [] },
    ],
  };
}

// --- Utilidades -------------------------------------------------------------
async function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !existsSync(file)) {
    return sendJson(res, 404, { error: 'No encontrado' });
  }
  const content = await readFile(file);
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(content);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => resolve(size > limit ? null : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function isAuthorized(req) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const given = Buffer.from(decoded.slice(decoded.indexOf(':') + 1));
  const expected = Buffer.from(APP_PASSWORD);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
