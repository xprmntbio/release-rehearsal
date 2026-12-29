// Exercise the site without external requests. Browser and SDK are real.
// Auth replies and the Data API transport are test doubles. RPCs execute the SQL migration.
import assert from 'node:assert/strict';
import { readFileSync as read, readdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url),
  axe = read(require.resolve('axe-core/axe.min.js'), 'utf8');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const origin = 'https://app.example.invalid',
  endpoint = 'https://backend.example.invalid';
const cloud = (
  await build({
    entryPoints: ['web/app.js'],
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: {
      'import.meta.env': JSON.stringify({
        AMPLIFY_BACKEND_URL: endpoint,
        AMPLIFY_BACKEND_PUBLISHABLE_KEY: 'hpk_v1.local',
      }),
    },
  })
).outputFiles[0].text;
let failures = [],
  audits = 0;
const db = new PGlite();
async function audit(page, tag) {
  await page.evaluate(axe);
  const violations = await page.evaluate(async () =>
    (
      await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      })
    ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
  );
  if (violations.length) failures.push({ tag, violations });
  audits++;
  return violations;
}
const id = 'author-a',
  email = 'author@example.test';
const token = ['{}', JSON.stringify({ sub: id, exp: Math.floor(Date.now() / 1000) + 900 }), 'test']
  .map((s) => Buffer.from(s).toString('base64url'))
  .join('.');
const calls = [];
async function mount(connected, width = 1280) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(12500);
  page.on('pageerror', (e) => failures.push(e.message));
  await page.route('**/*', async (r) => {
    const req = r.request(),
      u = new URL(req.url()),
      path = u.pathname;
    if (u.origin === origin) {
      if (connected && path === '/app.js')
        return r.fulfill({ body: cloud, contentType: 'application/javascript' });
      return r.fulfill({ path: 'dist/' + (path.slice(1) || 'index.html') });
    }
    assert.equal(u.origin, endpoint);
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET,POST',
      'access-control-allow-headers': '*',
      'access-control-expose-headers': 'X-AmplifyGen3-Set-Session',
    };
    if (req.method() === 'OPTIONS') return r.fulfill({ headers, status: 204 });
    const signed = (req.headers()['x-amplifygen3-session'] || '').includes('session_token=test');
    const author = req.headers().authorization === 'Bearer ' + token;
    const user = { id, email, createdAt: '2026-12-29T00:00:00Z' };
    let data = null;
    if (path === '/auth/sign-up/email' || path === '/auth/sign-in/email') {
      headers['x-amplifygen3-set-session'] = JSON.stringify([
        '__Host-amplifygen3.session_token=test; Path=/; Max-Age=10000; Secure',
      ]);
      data = { user, token: 'test' };
    } else if (path === '/auth/get-session')
      data = signed ? { session: { id: 'q', userId: id }, user } : null;
    else if (path === '/auth/token' && signed) data = { token };
    else if (path === '/auth/sign-out') data = { success: true };
    else if (path.startsWith('/rest/rpc/')) {
      const fn = path.split('/').pop(),
        args = req.postDataJSON();
      const mapping = {
        rr_rehearse: ['p_compatible'],
        rr_read: ['p_id'],
        rr_mine: [],
        rr_save: ['p_compatible'],
        rr_revoke: ['p_id'],
      };
      assert.ok(Object.hasOwn(mapping, fn));
      calls.push([fn, author]);
      const fields = mapping[fn];
      await db.exec(
        'set local role ' +
          (author ? 'authenticated' : 'anon') +
          "; set local test.uid='" +
          (author ? id : '') +
          "'",
      );
      const q =
        'select public.' + fn + '(' + fields.map((_, i) => '$' + (i + 1)).join(',') + ') as item';
      data = (
        await db.query(
          q,
          fields.map((k) => args[k]),
        )
      ).rows[0].item;
    } else throw Error(path);
    await r.fulfill({ headers, contentType: 'application/json', body: JSON.stringify(data) });
  });
  return page;
}
async function setup() {
  await db.exec(`begin; create role anon;create role authenticated;create schema auth;
 create table auth."user" (id text primary key);insert into auth."user" values ('author-a');
 grant usage on schema auth to anon, authenticated;
 create function auth.uid() returns text language sql stable as $$ select nullif(current_setting('test.uid',true),'') $$;`);
  for (const file of readdirSync('migrations').sort())
    await db.exec(read('migrations/' + file, 'utf8'));
  await db.exec('reset role');
}
export { setup, mount, db, browser, origin, email, failures, audit, calls };
export const auditCount = () => audits;
