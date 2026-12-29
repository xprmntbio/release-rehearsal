// Read a published URL and check public features only. Never signs in or creates a deployment.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const site = new URL(process.argv[2]);
assert.ok(
  site.protocol === 'https:' && !site.search && !site.username && !site.password,
  'Supply the public HTTPS URL printed by Amplify.',
);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [],
    calls = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (
      new URL(r.url()).pathname.endsWith('/rest/rpc/rr_rehearse') &&
      r.request().method() === 'POST' &&
      r.ok()
    )
      calls.push(r.status());
  });
  const response = await page.goto(new URL('#lab', site).href);
  assert.ok(response.ok());
  await page.waitForSelector('#save');
  assert.match(await page.innerText('#count'), /3 of 3/);
  await page.click('#next');
  assert.match(await page.innerText('#count'), /0 of 3/);
  await page.click('#next');
  await page.waitForSelector('#save');
  assert.match(await page.innerText('#count'), /3 of 3/);
  assert.match(await page.locator('tbody tr:last-child').innerText(), /cancelled\s+No/);
  assert.ok(calls.length >= 2);
  assert.deepEqual(errors, []);
  console.log('Anonymous ticket test passed', site.origin, new Date().toISOString(), calls);
} finally {
  await browser.close();
}
