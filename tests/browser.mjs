import assert from 'node:assert/strict';
import {
  setup,
  mount,
  db,
  browser,
  origin,
  email,
  failures,
  audit,
  auditCount,
  calls,
} from './harness.mjs';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const temp = mkdtempSync(join(tmpdir(), 'rr-web-'));
const captured = async (p, selector, path) => {
  const d = p.waitForEvent('download');
  await p.click(selector);
  await (await d).saveAs(path);
};
async function check(p, tag) {
  await audit(p, tag);
  for (const width of [320, 390, 768, 840, 1160]) {
    await p.setViewportSize({ width, height: 900 });
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      tag + ' overflow ' + width,
    );
  }
}
try {
  await setup();
  const p = await browser.newPage({ viewport: { width: 390, height: 840 } });
  p.setDefaultTimeout(12000);
  p.on('request', (r) => {
    if (!r.url().startsWith('file:') && !r.url().startsWith('blob:'))
      failures.push('Unexpected network request');
  });
  p.on('pageerror', (e) => failures.push(e.message));
  await p.goto(new URL('../artifacts/Release-Rehearsal.html', import.meta.url).href);
  await p.waitForSelector('#next');
  assert.match(await p.innerText('#count'), /3 of 3/);
  await check(p, 'local');
  await p.focus('#next');
  await p.keyboard.press('Enter');
  assert.match(await p.innerText('#count'), /0 of 3/);
  await check(p, 'failed');
  await p.click('#next');
  await p.waitForSelector('#next');
  assert.match(await p.innerText('#count'), /3 of 3/);
  await check(p, 'bridge');
  for (const key of ['catalog', 'split', 'fixed', 'control']) {
    await p.selectOption('#scenario', key);
    await p.waitForSelector('#next');
    await p.click('#next');
    const text = await p.innerText('.verdict');
    assert.ok(
      text.includes(
        { catalog: 'BK-02', split: '23502', fixed: 'interruption', control: 'index' }[key],
      ),
      key + ' ' + text,
    );
    await check(p, key);
    if (key === 'split') {
      await p.uncheck('#abort');
      await p.waitForSelector('#next');
      assert.equal(await p.locator('.step').count(), 5);
      await p.click('[data-step="1"]');
      assert.match(await p.innerText('.verdict'), /23502/);
      await check(p, 'split-all');
    }
  }
  const exportPath = join(temp, 'report.json');
  await captured(p, '#export', exportPath);
  await p.click('nav a[href="#reports"]');
  await p.setInputFiles('#import', exportPath);
  await p.waitForSelector('.item');
  await check(p, 'import');
  const malicious = {
    ...JSON.parse(readFileSync(exportPath)),
    title: '<img src=x onerror=alert(1)>',
  };
  await p.setInputFiles('#import', {
    name: 'test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(malicious)),
  });
  await p.waitForSelector('#data h2');
  assert.equal(await p.locator('#data img').count(), 0);
  await p.click('nav a[href="#custom"]');
  await p.fill('[name=old]', 'soft-open');
  await p.fill('[name=next]', 'live');
  await p.click('#compare');
  await p.waitForSelector('.compare');
  await check(p, 'custom');
  for (const i of [0, 1]) {
    const path = join(temp, 'recipe' + i + '.json');
    await captured(p, '[data-recipe="' + i + '"]', path);
    const cmd = spawnSync(process.execPath, ['engine/cli.mjs', path, '--json'], {
      encoding: 'utf8',
    });
    assert.equal(cmd.status, i ? 0 : 1, cmd.stderr);
    assert.equal(JSON.parse(cmd.stdout).ok, Boolean(i));
  }
  await p.fill('[name=old]', "can't");
  await p.click('#compare');
  assert.match(await p.innerText('#customResult'), /letters/);
  for (const route of ['guide', 'about']) {
    await p.click('a[href="#' + route + '"]');
    await p.waitForSelector('article');
    await check(p, route);
  }
  console.log(
    'Portable browser, all examples, local report import, generated recipes and CLI passed.',
  );
  await p.close();
  const c = await mount(true);
  await c.goto(origin);
  await c.waitForSelector('#save');
  await c.click('#next');
  await c.click('#save');
  await c.click('#swap');
  await check(c, 'register');
  await c.fill('[name=email]', email);
  await c.fill('[name=password]', 'mock-password');
  await c.click('#send');
  await c.waitForSelector('#address');
  const url = await c.inputValue('#address');
  await check(c, 'saved');
  const learner = await mount(true, 390);
  await learner.goto(url);
  await learner.waitForSelector('#retry');
  assert.match(await learner.innerText('main'), /Failed/);
  await check(learner, 'public');
  await c.click('#account');
  await c.waitForSelector('[data-revoke]');
  await check(c, 'library');
  await c.click('[data-revoke]');
  await c.click('[data-revoke]');
  await c.waitForSelector('text=Link revoked.');
  await learner.reload();
  await learner.waitForSelector('text=Report unavailable');
  await c.click('#logout');
  await c.waitForSelector('text=Sign in');
  await c.route('**/rest/rpc/rr_rehearse', (r) =>
    r.fulfill({ json: {}, headers: { 'access-control-allow-origin': origin } }),
  );
  await c.click('#repeat');
  await c.waitForSelector('#engine.badtext');
  assert.equal(await c.locator('#save').count(), 0);
  console.log('SDK and SQL interactions (simulated transport, synthetic authentication)', calls);
  assert.ok(calls.some(([fn, signed]) => fn === 'rr_save' && signed));
  assert.ok(calls.some(([fn, signed]) => fn === 'rr_read' && !signed));
  console.log('Axe audits', auditCount(), 'observations', JSON.stringify(failures));
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await db.close();
  rmSync(temp, { recursive: true, force: true });
}
