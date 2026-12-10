#!/usr/bin/env node
// Lee tu Notion con la API oficial y genera el Mapa de ideas cifrado.
// Necesita Node 20 o más nuevo y dos variables de entorno:
//   NOTION_TOKEN  la llave de la integración «Mapa de ideas» (solo lectura)
//   GRAPH_KEY     la llave que cifra el mapa (32 bytes en base64url); la misma va al final del enlace: #k=...
// Escribe en dist/: index.html, graph.enc.json, robots.txt y .nojekyll.
// Los registros nunca muestran títulos de tus páginas, porque los registros de GitHub de un repositorio público se ven.
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { webcrypto, createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = (process.env.NOTION_API_BASE || 'https://api.notion.com/v1').replace(/\/$/, '');
const VERSION = '2022-06-28';
const TOKEN = (process.env.NOTION_TOKEN || '').trim();
const KEY = (process.env.GRAPH_KEY || '').trim();
const OUT = process.env.OUT_DIR || join(root, 'dist');
const CACHE_FILE = process.env.CACHE_FILE || join(root, '.cache', 'contenido.json');
const MIN_GAP = Number(process.env.NOTION_MIN_GAP_MS ?? 350);
const MAX_DEPTH = 6, MAX_BLOCKS = 1500, MAX_CHECKS = 400;

const started = Date.now();
const fail = msg => { console.error('ERROR: ' + msg); process.exit(1); };
// Sin secretos todavía no hay nada que leer: se avisa y se termina sin error, para que GitHub no mande correos de fallo.
const missing = [!TOKEN && 'NOTION_TOKEN', !KEY && 'GRAPH_KEY'].filter(Boolean);
if (missing.length) {
  console.log(`::notice title=Mapa de ideas en pausa::Faltan los secretos ${missing.join(' y ')}. Agrégalos en Settings → Secrets and variables → Actions (ver mapa-de-ideas/README.md).`);
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, 'built=false\n', {flag: 'a'});
  process.exit(0);
}
const keyBytes = Buffer.from(KEY.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
if (keyBytes.length !== 32) fail('GRAPH_KEY debe tener 32 bytes en base64url (43 caracteres).');

const config = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
const normName = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const excludeDb = (config.excluirBases || []).map(normName).filter(Boolean);
const excludePage = new Set((config.excluirPaginas || []).map(normName).filter(Boolean));
const tagProps = new Set((config.propiedadesEtiqueta || []).map(normName));
const nid = id => String(id || '').replace(/-/g, '').toLowerCase();
const plain = arr => (arr || []).map(t => t.plain_text || '').join('').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- API de Notion con límite de 3 solicitudes por segundo y reintentos ---------- */
let nextSlot = 0, calls = 0;
async function slot(){
  const now = Date.now(), at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP;
  if (at > now) await sleep(at - now);
}
async function api(path, {method = 'GET', body} = {}){
  for (let attempt = 1; ; attempt++) {
    await slot(); calls++;
    let res;
    try {
      res = await fetch(API + path, {method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
        headers: {Authorization: `Bearer ${TOKEN}`, 'Notion-Version': VERSION, 'Content-Type': 'application/json'}});
    } catch (e) {
      if (attempt >= 6) throw new Error('Sin conexión con Notion: ' + e.message);
      await sleep(1000 * 2 ** attempt); continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 6) throw new Error(`Notion respondió ${res.status} varias veces seguidas`);
      const ra = Number(res.headers.get('retry-after'));
      await sleep(ra > 0 ? ra * 1000 : 1000 * 2 ** attempt); continue;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`Notion ${res.status} ${json.code || ''}`.trim());
      err.status = res.status; err.code = json.code; throw err;
    }
    return json;
  }
}
async function* paginate(path, {method = 'GET', body = {}} = {}){
  let cursor = null;
  do {
    const r = method === 'POST'
      ? await api(path, {method, body: {...body, page_size: 100, ...(cursor ? {start_cursor: cursor} : {})}})
      : await api(path + (path.includes('?') ? '&' : '?') + 'page_size=100' + (cursor ? '&start_cursor=' + encodeURIComponent(cursor) : ''));
    for (const x of r.results || []) yield x;
    cursor = r.has_more && r.next_cursor ? r.next_cursor : null;
  } while (cursor);
}
async function pool(items, n, fn){
  let i = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => { while (i < items.length) await fn(items[i++]); }));
}

/* ---------- 1. bases de datos ---------- */
const dbs = new Map();
const dbExcluded = title => { const t = normName(title); return excludeDb.some(x => t.includes(x)); };
for await (const d of paginate('/search', {method: 'POST', body: {filter: {property: 'object', value: 'database'}}})) {
  if (d.archived || d.in_trash) continue;
  const title = plain(d.title) || 'Sin título';
  dbs.set(nid(d.id), {title, excluded: dbExcluded(title)});
}
async function dbInfo(id){
  if (dbs.has(id)) return dbs.get(id);
  let info = {title: '', excluded: false};
  try { const d = await api(`/databases/${id}`); info = {title: plain(d.title) || 'Sin título', excluded: dbExcluded(plain(d.title))}; } catch (_) {}
  dbs.set(id, info); return info;
}

/* ---------- 2. páginas ---------- */
const pages = new Map(), excludedIds = new Set();
async function addPage(p){
  if (!p || p.object !== 'page' || p.archived || p.in_trash) return false;
  const id = nid(p.id);
  if (pages.has(id) || excludedIds.has(id)) return true;
  const parentDb = p.parent && p.parent.type === 'database_id' ? nid(p.parent.database_id) : null;
  const db = parentDb ? await dbInfo(parentDb) : null;
  let title = '';
  for (const v of Object.values(p.properties || {})) if (v.type === 'title') title = plain(v.title);
  if ((db && db.excluded) || excludePage.has(normName(title))) { excludedIds.add(id); return true; }
  pages.set(id, {id, title, db: db ? db.title : '', created: p.created_time, edited: p.last_edited_time, props: p.properties || {},
    parentPage: p.parent && p.parent.type === 'page_id' ? nid(p.parent.page_id) : null});
  return true;
}
let unreadableDbs = 0;
for (const [id, db] of [...dbs]) {
  if (db.excluded) continue;
  try { for await (const p of paginate(`/databases/${id}/query`, {method: 'POST'})) await addPage(p); }
  catch (_) { unreadableDbs++; }
}
for await (const p of paginate('/search', {method: 'POST', body: {filter: {property: 'object', value: 'page'}}})) await addPage(p);
if (!pages.size) fail('La integración no ve ninguna página. En Notion abre «Randy - Segundo Cerebro 2», menú ••• > Conexiones, y agrega la integración «Mapa de ideas».');

/* ---------- 3. relaciones, etiquetas y archivos de las propiedades ---------- */
const edges = new Map(), tags = new Map(), files = [];
const candidates = new Set();
function addEdge(a, b){
  if (!a || !b || a === b) return;
  const key = a < b ? a + '|' + b : b + '|' + a;
  const e = edges.get(key) || {a: a < b ? a : b, b: a < b ? b : a, dirs: 0};
  e.dirs |= a < b ? 1 : 2;
  edges.set(key, e);
  for (const x of [a, b]) if (!pages.has(x) && !excludedIds.has(x)) candidates.add(x);
}
async function relationAll(pageId, propId){
  const ids = [];
  const pid = encodeURIComponent(decodeURIComponent(propId));
  for await (const it of paginate(`/pages/${pageId}/properties/${pid}`)) if (it.type === 'relation' && it.relation) ids.push(nid(it.relation.id));
  return ids;
}
const fileName = f => f.name || decodeURIComponent(String((f.file || f.external || {}).url || 'archivo').split('?')[0].split('/').pop() || 'archivo');
await pool([...pages.values()], 3, async pg => {
  for (const [name, v] of Object.entries(pg.props)) {
    if (v.type === 'relation') {
      let ids = (v.relation || []).map(r => nid(r.id));
      if (v.has_more) { try { ids = await relationAll(pg.id, v.id); } catch (_) {} }
      for (const t of ids) addEdge(pg.id, t);
    } else if ((v.type === 'select' || v.type === 'multi_select') && tagProps.has(normName(name))) {
      const vals = v.type === 'select' ? (v.select ? [v.select.name] : []) : (v.multi_select || []).map(o => o.name);
      for (const val of vals) if (val && val.trim()) {
        const key = 't:' + normName(val);
        if (!tags.has(key)) tags.set(key, {name: val.trim(), pages: new Set()});
        tags.get(key).pages.add(pg.id);
      }
    } else if (v.type === 'files') {
      for (const f of v.files || []) files.push({page: pg.id, name: fileName(f)});
    }
  }
  if (pg.parentPage && pages.has(pg.parentPage)) addEdge(pg.parentPage, pg.id);
});

/* ---------- 4. contenido: menciones, enlaces a páginas, subpáginas y adjuntos (con caché) ---------- */
let cache = {v: 1, pages: {}};
try { const c = JSON.parse(await readFile(CACHE_FILE, 'utf8')); if (c && c.v === 1 && c.pages) cache = c; } catch (_) {}
const FILE_TYPES = new Set(['image', 'file', 'pdf', 'video', 'audio']);
const ID_RE = /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
function idFromUrl(u){
  const s = String(u || '');
  if (!/^\/|notion\.(so|site|com)\//i.test(s)) return null;
  const path = s.split('#')[0].split('?')[0];
  const m = ID_RE.exec(path.slice(path.lastIndexOf('/') + 1)) || ID_RE.exec(path);
  return m ? nid(m[1]) : null;
}
async function scan(pageId){
  const links = new Set(), kids = new Set(), att = [];
  let count = 0, partial = false;
  const rich = arr => { for (const r of arr || []) {
    if (r.type === 'mention' && r.mention && r.mention.type === 'page' && r.mention.page) links.add(nid(r.mention.page.id));
    const href = r.href || (r.text && r.text.link && r.text.link.url);
    const id = href && idFromUrl(href); if (id) links.add(id);
  } };
  async function walk(blockId, depth){
    for await (const b of paginate(`/blocks/${blockId}/children`)) {
      if (++count > MAX_BLOCKS) { partial = true; return; }
      const t = b.type, d = b[t] || {};
      if (t === 'child_page') { kids.add(nid(b.id)); continue; }
      if (t === 'child_database' || t === 'unsupported') continue;
      if (t === 'link_to_page' && d.type === 'page_id') links.add(nid(d.page_id));
      rich(d.rich_text); rich(d.caption);
      if (t === 'table_row') for (const cell of d.cells || []) rich(cell);
      if ((t === 'bookmark' || t === 'embed' || t === 'link_preview') && d.url) { const id = idFromUrl(d.url); if (id) links.add(id); }
      if (FILE_TYPES.has(t)) att.push(d.name || plain(d.caption) || fileName(d));
      if (b.has_children && depth < MAX_DEPTH) await walk(b.id, depth + 1);
    }
  }
  try { await walk(pageId, 0); } catch (e) { partial = true; }
  return {links: [...links], kids: [...kids], files: att, partial};
}
const todo = [...pages.values()].filter(p => { const c = cache.pages[p.id]; return !c || c.e !== p.edited || c.partial; });
let scanned = 0;
await pool(todo, 3, async p => { const r = await scan(p.id); cache.pages[p.id] = {e: p.edited, ...r}; scanned++; });
for (const id of Object.keys(cache.pages)) if (!pages.has(id)) delete cache.pages[id];
for (const p of pages.values()) {
  const c = cache.pages[p.id]; if (!c) continue;
  for (const t of c.links) addEdge(p.id, t);
  for (const k of c.kids) if (pages.has(k)) addEdge(p.id, k);
  for (const f of c.files) files.push({page: p.id, name: f});
}

/* ---------- 5. destinos que no están en el mapa: ¿borrados, en la papelera o sin acceso? ---------- */
const unresolved = new Set(), dropped = new Set();
let checks = 0;
for (const id of candidates) {
  if (pages.has(id) || excludedIds.has(id)) continue;
  if (checks++ >= MAX_CHECKS) { unresolved.add(id); continue; }
  try {
    const p = await api(`/pages/${id}`);
    if (p.archived || p.in_trash) dropped.add(id);
    else if (!(await addPage(p))) dropped.add(id);
  } catch (e) {
    if (e.status === 404 || e.status === 403 || e.status === 400) unresolved.add(id); else dropped.add(id);
  }
}

/* ---------- 6. armar el mapa ---------- */
const epoch = s => s ? Math.round(Date.parse(s) / 1000) : undefined;
const nodes = [];
for (const p of pages.values()) nodes.push({i: p.id, t: p.title, k: 'p', d: p.db, c: epoch(p.created)});
for (const id of unresolved) nodes.push({i: id, t: '', k: 'u'});
const links = [];
for (const e of edges.values()) {
  if (dropped.has(e.a) || dropped.has(e.b) || excludedIds.has(e.a) || excludedIds.has(e.b)) continue;
  if (!(pages.has(e.a) || unresolved.has(e.a)) || !(pages.has(e.b) || unresolved.has(e.b))) continue;
  links.push(e.dirs === 2 ? [e.b, e.a, 0] : [e.a, e.b, e.dirs === 3 ? 1 : 0]);
}
for (const [key, t] of tags) {
  nodes.push({i: key, t: t.name, k: 't'});
  for (const pid of t.pages) links.push([pid, key, 0]);
}
const seenFile = new Set();
files.forEach((f, n) => {
  if (!pages.has(f.page)) return;
  const id = 'f:' + f.page + ':' + normName(f.name);
  if (seenFile.has(id)) return; seenFile.add(id);
  nodes.push({i: id, t: f.name, k: 'f', p: f.page});
  links.push([f.page, id, 0]);
});
const graph = {v: 1, generated: new Date().toISOString(), nodes, links};

/* ---------- 7. cifrar y escribir ---------- */
const b64 = buf => Buffer.from(buf).toString('base64');
const h = createHash('sha256').update(JSON.stringify({nodes, links})).digest('hex').slice(0, 16);
const iv = webcrypto.getRandomValues(new Uint8Array(12));
const key = await webcrypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
const ct = await webcrypto.subtle.encrypt({name: 'AES-GCM', iv}, key, Buffer.from(JSON.stringify(graph)));
await mkdir(OUT, {recursive: true});
await writeFile(join(OUT, 'graph.enc.json'), JSON.stringify({v: 1, at: graph.generated, h, iv: b64(iv), ct: b64(ct)}));
await copyFile(join(root, 'web', 'index.html'), join(OUT, 'index.html'));
await writeFile(join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
await writeFile(join(OUT, '.nojekyll'), '');
await mkdir(dirname(CACHE_FILE), {recursive: true});
await writeFile(CACHE_FILE, JSON.stringify(cache));
if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, 'built=true\n', {flag: 'a'});

const count = k => nodes.filter(n => n.k === k).length;
console.log([
  `Mapa listo en ${((Date.now() - started) / 1000).toFixed(1)} s`,
  `páginas: ${count('p')} · líneas: ${links.length} · etiquetas: ${count('t')} · adjuntos: ${count('f')} · sin acceso: ${count('u')}`,
  `páginas leídas por dentro: ${scanned} (las demás no cambiaron) · solicitudes a Notion: ${calls}`,
  unreadableDbs ? `aviso: ${unreadableDbs} base(s) de datos no se pudieron leer` : '',
].filter(Boolean).join('\n'));
