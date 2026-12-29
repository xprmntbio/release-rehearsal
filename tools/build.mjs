import { build } from 'esbuild';
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  rmSync,
  copyFileSync as cp,
  existsSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const dist = resolve('dist');
const portable = process.argv.includes('--portable'),
  hosted = process.argv.includes('--require-backend');
if (portable && (process.argv.includes('--serve') || hosted))
  throw Error('The portable runner has no network backend.');
const url = portable ? '' : (process.env.AMPLIFY_BACKEND_URL || '').trim(),
  key = portable ? '' : (process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY || '').trim();
if ((hosted && !key) || !!key !== !!url) throw Error('Both public Amplify settings are required.');
if (url) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (
    (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) ||
    u.search ||
    u.hash ||
    u.username ||
    u.password ||
    (hosted && local)
  )
    throw Error('Invalid endpoint.');
}
const conf = { AMPLIFY_BACKEND_URL: url, AMPLIFY_BACKEND_PUBLISHABLE_KEY: key };
const options = {
  bundle: true,
  platform: 'browser',
  format: 'iife',
  write: false,
  minify: true,
  target: 'es2022',
  legalComments: 'inline',
};
const bundle = async (entry, define) =>
  (await build({ ...options, entryPoints: [entry], define })).outputFiles[0].text;
const worker = await bundle('web/worker.js', { 'import.meta.url': '"https://worker.invalid/"' });
const app = await bundle('web/app.js', { 'import.meta.env': JSON.stringify(conf) });
let html = read('web/index.html', 'utf8'),
  css = read('web/style.css', 'utf8');
const pg = 'node_modules/@electric-sql/pglite/';
const assets = ['pglite.wasm', 'pglite.data'];
const note =
  'Release Rehearsal uses PGlite 0.3.15 by ElectricSQL (Apache 2.0) and its PostgreSQL runtime.\nhttps://github.com/electric-sql/pglite\n\n' +
  read(pg + 'LICENSE', 'utf8') +
  '\n' +
  read('docs/postgresql-license.txt', 'utf8');
if (portable) {
  const files = Object.fromEntries(
    assets.map((name) => [name, read(pg + 'dist/' + name).toString('base64')]),
  );
  const source = 'self.rrAssets=' + JSON.stringify(files) + ';' + worker;
  html = html
    .replace('<link rel="stylesheet" href="./style.css">', () => '<style>' + css + '</style>')
    .replace('<script defer src="./app.js"></script>', '')
    .replace(
      '</body>',
      () =>
        '<script>' +
        ('window.rrWorker=' + JSON.stringify(source) + ';\n' + app).replaceAll(
          '</script',
          '<\\/script',
        ) +
        '</script><script type="text/plain" id="licenses">' +
        note +
        '</script></body>',
    );
  mkdirSync('artifacts', { recursive: true });
  write('artifacts/Release-Rehearsal.html', html);
  console.log('Built portable file with embedded PostgreSQL.');
} else {
  rmSync('dist', { recursive: true, force: true });
  mkdirSync('dist');
  for (const name of assets) cp(pg + 'dist/' + name, 'dist/' + name);
  const notices = [note];
  if (url)
    for (const dep of ['auth-js', 'backend-client-js', 'postgrest-js']) {
      const root = 'node_modules/@aws-amplifygen3/' + dep + '/';
      for (const name of ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'NOTICE'])
        if (existsSync(root + name)) notices.push(dep + '\n' + read(root + name, 'utf8'));
    }
  write('dist/licenses.txt', notices.join('\n'));
  write('dist/pg-worker.js', worker);
  write('dist/app.js', app);
  write('dist/style.css', css);
  write('dist/index.html', html);
  console.log('Built ' + (url ? 'connected' : 'local') + ' site.');
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.txt': 'text/plain',
};

if (process.argv.includes('--serve')) {
  const port = Number(process.env.PORT || 3000);
  createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = resolve(dist, path === '/' ? 'index.html' : '.' + path);
      if (!file.startsWith(dist + sep)) throw new Error('Invalid path');
      const bytes = await readFile(file);
      res
        .writeHead(200, {
          'Content-Type': types[extname(file)] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        })
        .end(bytes);
    } catch {
      res.writeHead(404).end('Not found');
    }
  }).listen(port, '127.0.0.1', () => console.log('Local: http://localhost:' + port));
}
