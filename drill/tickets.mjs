// Fixture adapter. Only these four reviewed sources can enter the scratch upload.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const initial = '20261229030224_ticket_fixture.sql';
const change = '20261229030241_rename_status.sql';
const source = (name) => readFileSync(new URL('./fixture/' + name, import.meta.url), 'utf8');
export const issue =
  "INSERT INTO public.tickets(seat,status) VALUES ('C15','issued') RETURNING seat,status";
export const inspect = 'SELECT seat,status FROM public.tickets ORDER BY seat';

export function stageRevision(cwd, app, site) {
  const marker = randomBytes(16).toString('hex');
  mkdirSync(join(cwd, 'migrations'), { recursive: true });
  if (site !== 'v2') {
    const config = {
      name: app,
      deploy: { install: 'true', build: 'node build.mjs', output_directory: 'dist' },
      backend: { auth: { appName: 'Synthetic door list', emailAndPassword: { enabled: false } } },
    };
    writeFileSync(join(cwd, 'amplify.jsonc'), JSON.stringify(config, null, 2));
    for (const name of ['build.mjs', 'door.html']) writeFileSync(join(cwd, name), source(name));
    writeFileSync(join(cwd, 'migrations', initial), source(initial));
  } else {
    if (readFileSync(join(cwd, 'migrations', initial), 'utf8') !== source(initial))
      throw Error('First migration changed');
    writeFileSync(join(cwd, 'migrations', change), source(change), { flag: 'wx' });
  }
  writeFileSync(join(cwd, 'revision.json'), JSON.stringify({ site, marker }));
  return { site, marker };
}

// Expectations come from the business rule, never the response we are testing.
export function compare(id, rows, visible) {
  const late = id === 'candidate' || id === 'rollback';
  const expected = late ? ['A01', 'B12', 'C15'] : ['A01', 'B12'];
  const status = id === 'before' ? 'confirmed' : 'issued';
  const stored = [
    ...expected.map((seat) => ({ seat, status })),
    { seat: 'D04', status: 'cancelled' },
  ];
  if (!isDeepStrictEqual(rows, stored))
    throw Error('Stored rows differ from the synthetic fixture');
  if (!Array.isArray(visible) || visible.some((s) => !stored.some((r) => r.seat === s)))
    throw Error('Invalid seats in rendered output');
  const actual = [...visible].sort();
  return { expected, actual, allRows: rows, pass: isDeepStrictEqual(expected, actual) };
}

// Each observation uses a new context, so cookies never pin a previous deployment.
export async function readDoor(browser, url, revision, backendUrl) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage();
    let read = false;
    page.on('response', (response) => {
      const addr = new URL(response.url());
      if (
        addr.origin === backendUrl &&
        addr.pathname === '/rest/tickets' &&
        response.request().method() === 'GET' &&
        response.ok()
      )
        read = true;
    });
    const result = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 });
    if (!result?.ok() || new URL(page.url()).origin !== new URL(url).origin) return null;
    const root = page.locator('main');
    if (
      (await root.count()) !== 1 ||
      (await root.getAttribute('data-build')) !== revision.marker ||
      (await root.getAttribute('data-site')) !== revision.site
    )
      return null;
    await page.locator('main:not([data-state="loading"])').waitFor({ timeout: 12000 });
    if ((await root.getAttribute('data-state')) !== 'ready' || !read) return null;
    const seats = await root.locator('li:visible').allInnerTexts();
    const summary = await root.locator('[role=status]').innerText();
    if (summary !== (seats.length ? seats.length + ' eligible tickets' : 'No eligible tickets'))
      return null;
    return seats;
  } finally {
    await ctx.close();
  }
}
