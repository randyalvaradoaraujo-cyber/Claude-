// Arma web/index.html a partir de src/app.html, con d3-force incluido dentro del archivo.
// Uso: node tools/bundle.mjs [--data ruta/graph.json --out ruta/vista-previa.html]
// Necesita las librerías en node_modules (npm install d3-dispatch@3 d3-quadtree@3 d3-timer@3 d3-force@3).
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const require = createRequire(join(process.cwd(), 'package.json'));

const libs = [];
for (const name of ['d3-dispatch', 'd3-quadtree', 'd3-timer', 'd3-force']) {
  const pkg = join(dirname(require.resolve(name)), '..');
  libs.push((await readFile(join(pkg, 'dist', `${name}.min.js`), 'utf8')).trim());
}
const d3 = libs.join('\n').replace(/<\/script/gi, '<\\/script');
let html = await readFile(join(root, 'src/app.html'), 'utf8');
if (!html.includes('/*__D3__*/') || !html.includes('/*__DATA__*/')) throw new Error('Faltan los marcadores en src/app.html');
html = html.replace('/*__D3__*/', () => d3);

const dataPath = opt('--data');
const out = opt('--out') || join(root, 'web/index.html');
let data = '';
if (dataPath) {
  const json = JSON.stringify(JSON.parse(await readFile(dataPath, 'utf8'))).replace(/</g, '\\u003c');
  data = `window.MAPA_DATA=${json};`;
}
html = html.replace('/*__DATA__*/', () => data);
await writeFile(out, html);
console.log(`Listo: ${out} (${(html.length / 1024).toFixed(1)} KB)`);
