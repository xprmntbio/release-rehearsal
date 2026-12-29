// Offline only. AWS and PostgREST are test doubles here. SQL, site builds, routing
// state transitions, browser requests, DOM reads and outcome checks run for real.
import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync, rmSync, mkdtempSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PGlite } from '@electric-sql/pglite';
import { rehearse, freshRun, exitCode } from './runner.mjs';
import { compare } from './tickets.mjs';

const entry = fileURLToPath(new URL('./run.mjs', import.meta.url));
const region = 'us-east-2',
  account = '111122223333';
const url = 'https://preview-fixture.amplify.app',
  backend = 'https://demo.backend.amplify.app';
const key = 'test-only';
let browser, db;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  db = new PGlite();
  await db.exec('CREATE ROLE anon;');
});
after(async () => {
  await browser?.close();
  await db?.close();
});

test('CLI stays offline without explicit execution and refuses target overrides', () => {
  for (const [args, status] of [
    [[], 0],
    [['--execute'], 2],
    [['--app', 'test'], 2],
    [['--env', 'production'], 2],
    [['--prior', 'wrong'], 2],
  ]) {
    const p = spawnSync(process.execPath, [entry, ...args], {
      encoding: 'utf8',
      env: { PATH: '' },
    });
    assert.equal(p.status, status);
    if (!status) assert.match(p.stdout, /offline plan/);
  }
});

test('exact seat sets catch cancellation leakage and duplicate entries', () => {
  const rows = [
    { seat: 'A01', status: 'confirmed' },
    { seat: 'B12', status: 'confirmed' },
    { seat: 'D04', status: 'cancelled' },
  ];
  assert.equal(compare('before', rows, ['B12', 'A01']).pass, true);
  assert.equal(compare('before', rows, ['A01', 'D04']).pass, false);
  assert.equal(compare('before', rows, ['A01', 'B12', 'B12']).pass, false);
  assert.throws(() => compare('before', rows.slice(0, 2), ['A01', 'B12']));
});

async function simulate(prior, fault = '') {
  const run = freshRun(prior);
  const arn = 'arn:aws:amplifygen3:' + region + ':' + account + ':app/' + run.app;
  const App = { AppArn: arn, AppName: run.app, CreatedAt: '2026-01-01T00:00:00Z' };
  const pages = {},
    commands = [];
  let active,
    manual = false,
    calls = 0;
  await db.exec('DROP TABLE IF EXISTS public.tickets;');
  const fake = async (cwd, args) => {
    const get = (flag) => args[args.indexOf(flag) + 1];
    assert(!args.includes('production'));
    const command = args.slice(1, args[2]?.startsWith('--') ? 2 : 3).join(' ');
    commands.push(command);
    if (command === 'app list') return { apps: fault === 'collision' ? [App] : [] };
    if (command === 'get-caller-identity')
      return { Account: fault === 'account' ? '999999999999' : account };
    if (command === 'create') {
      assert.equal(get('--name'), run.app);
      assert.equal(get('--role-permissions-mode'), 'scoped');
      return { ...App, Environments: ['preview', 'production'] };
    }
    assert.equal(get('--app'), run.app);
    if (command === 'app get') return { App, Backend: { Status: 'READY' } };
    assert.equal(get('--env'), 'preview');
    const info = (id) => ({
      DeploymentId: id,
      Status: 'SUCCEEDED',
      EnvironmentName: 'preview',
      DomainName: 'https://' + id + '.amplify.app',
      EnvironmentVariables: [
        { Key: 'AMPLIFY_BACKEND_URL', Value: backend },
        {
          Key: 'AMPLIFY_BACKEND_BRANCH_ARN',
          Value:
            arn + '/environment/preview/branch/' + (fault === 'branch' ? 'other' : 'source-upload'),
        },
      ],
    });
    if (command === 'deploy') {
      assert.deepEqual(readdirSync(cwd).sort(), [
        'amplify.jsonc',
        'build.mjs',
        'door.html',
        'migrations',
        'revision.json',
      ]);
      const cfg = JSON.parse(readFileSync(join(cwd, 'amplify.jsonc')));
      assert.equal(cfg.name, run.app);
      const sql = readdirSync(join(cwd, 'migrations')).sort();
      assert.equal(sql.length, Object.keys(pages).length + 1);
      assert.equal(!!active, manual);
      await db.exec(readFileSync(join(cwd, 'migrations', sql.at(-1)), 'utf8'));
      execFileSync(process.execPath, ['build.mjs'], {
        cwd,
        env: {
          AMPLIFY_BACKEND_URL: backend,
          AMPLIFY_BACKEND_PUBLISHABLE_KEY: key,
          AWS_SECRET_ACCESS_KEY: 'never-ship',
        },
      });
      const id = active ? 'newsiterev' : 'oldsiterev';
      pages[id] = readFileSync(join(cwd, 'dist/index.html'), 'utf8');
      assert(!pages[id].includes('never-ship'));
      // The cloud build is remote. Remove only the test build from the temporary upload.
      rmSync(join(cwd, 'dist'), { recursive: true });
      if (!manual) active = id;
      return info(id);
    }
    if (command === 'deployment get') return info(get('--id'));
    if (command === 'env get')
      return {
        AppName: run.app,
        EnvironmentName: 'preview',
        Type: 'PREVIEW',
        Url: url,
        Web: {
          EnvironmentAliasConfig: { RoutingMode: manual ? 'MANUAL' : 'AUTO_ROUTE_TO_LATEST' },
        },
        ActiveDeployment: info(active),
      };
    if (command === 'env edit') {
      assert.equal(get('--auto-promote'), 'disable');
      manual = fault !== 'routing';
      return {};
    }
    if (command === 'db query') {
      assert.equal(get('--deployment-id'), active);
      return (await db.query(args[5])).rows;
    }
    if (command === 'deployment promote') {
      assert.equal(get('--id'), 'newsiterev');
      active = get('--id');
      return {};
    }
    if (command === 'rollback') {
      assert.equal(get('--id'), active);
      if (fault !== 'noop') active = 'oldsiterev';
      return {};
    }
    throw Error('Unexpected AWS command in test');
  };
  const localBrowser = {
    newContext: async (options) => {
      const ctx = await browser.newContext(options);
      // Deny all traffic except the two in-memory test hosts.
      await ctx.route('**/*', async (route) => {
        const req = route.request(),
          endpoint = new URL(req.url());
        if (endpoint.origin === url) {
          if (endpoint.pathname !== '/') return route.abort();
          const stale = fault === 'stale' && active === 'newsiterev';
          return route.fulfill({
            contentType: 'text/html',
            body: pages[stale ? 'oldsiterev' : active],
          });
        }
        if (endpoint.origin !== backend || endpoint.pathname !== '/rest/tickets')
          return route.abort();
        const headers = {
          'access-control-allow-origin': url,
          'access-control-allow-credentials': 'true',
          'access-control-allow-headers': 'apikey',
          'access-control-allow-methods': 'GET, OPTIONS',
        };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        assert.equal(req.headers().apikey, key);
        calls++;
        if (fault === 'api') return route.fulfill({ status: 503, headers, json: [] });
        const filter = endpoint.searchParams.get('status');
        const matches = {
          'in.(confirmed,issued)': "status IN ('confirmed','issued')",
          'eq.confirmed': "status='confirmed'",
          'eq.issued': "status='issued'",
        };
        assert(Object.hasOwn(matches, filter));
        await db.exec('SET ROLE anon;');
        try {
          const result = await db.query(
            'SELECT seat FROM public.tickets WHERE ' + matches[filter] + ' ORDER BY seat',
          );
          return await route.fulfill({ headers, json: result.rows });
        } finally {
          await db.exec('RESET ROLE;');
        }
      });
      return ctx;
    },
  };
  await rehearse({
    run,
    account,
    region,
    aws: fake,
    browser: localBrowser,
    save: () => {},
    attempts: 2,
    wait: async () => {},
  });
  assert(!JSON.stringify(run).includes(key));
  return { run, commands, calls };
}

test('original reader blocks and bridge passes four rendered, database-backed stages', async () => {
  for (const variant of ['v1', 'bridge']) {
    const { run, calls, commands } = await simulate(variant);
    assert.equal(run.outcome, variant === 'v1' ? 'block' : 'pass', JSON.stringify(run));
    assert.equal(calls, 4);
    assert.equal(commands.filter((c) => c === 'deploy').length, 2);
    assert.equal(commands.filter((c) => c === 'rollback').length, 1);
    assert.deepEqual(
      run.stages.map((s) => s.id),
      ['before', 'migration', 'candidate', 'rollback'],
    );
    const a = ['A01', 'B12'],
      b = [...a, 'C15'];
    assert.deepEqual(
      run.stages.map((s) => s.actual),
      variant === 'v1' ? [a, [], b, []] : [a, a, b, b],
    );
    assert.deepEqual(run.stages[2].allRows, run.stages[3].allRows);
    assert.equal(exitCode([run]), variant === 'v1' ? 1 : 0);
    await assert.rejects(
      db.exec("SET ROLE anon; INSERT INTO public.tickets VALUES ('C15','issued');"),
      /permission denied/,
    );
    await db.exec('RESET ROLE;');
  }
});

test('wrong accounts and name collisions fail before creation', async () => {
  for (const reason of ['account', 'collision']) {
    const { run, commands } = await simulate('v1', reason);
    assert.equal(run.outcome, 'inconclusive');
    assert(!commands.includes('create'));
    assert.equal(exitCode([run]), 2);
  }
});

test('branch drift, missing manual promotion, 503, stale page and silent rollback no-op are inconclusive', async () => {
  for (const [fault, stages] of [
    ['branch', 0],
    ['routing', 1],
    ['api', 0],
    ['stale', 2],
    ['noop', 3],
  ]) {
    const { run } = await simulate('bridge', fault);
    assert.equal(run.outcome, 'inconclusive', fault);
    assert.equal(run.stages.length, stages, JSON.stringify(run));
    assert.equal(exitCode([run]), 2);
    assert(run.error);
  }
});

test(
  'subprocess adapter stops at wrong identity and protects partial reports',
  { skip: process.platform === 'win32' },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'rr-test-'));
    try {
      const psql = join(root, 'psql'),
        out = join(root, 'test.json');
      writeFileSync(psql, '#!/bin/sh\necho "psql (PostgreSQL) 17.1"\n', { mode: 0o700 });
      // PATH contains this directory alone, so a missing stub cannot invoke an installed AWS CLI.
      writeFileSync(
        join(root, 'aws'),
        `#!/bin/sh
[ "$AWS_EC2_METADATA_DISABLED" = true ] || exit 10
[ "$AWS_AMPLIFY_TELEMETRY" = 0 ] || exit 11
[ "$CI" = true ] || exit 12
case "$*" in
  "amplifygen3 app list --region us-east-2 --output json"*) echo '{"apps":[]}' ;;
  "sts get-caller-identity --region us-east-2 --output json"*) echo '{"Account":"999999999999"}' ;;
  *) exit 13 ;;
esac
`,
        { mode: 0o700 },
      );
      const args = [entry, '--execute', '--region', region, '--account', account, '--out', out];
      const execute = () =>
        spawnSync(process.execPath, args, {
          env: { ...process.env, PATH: root, AWS_AMPLIFY_PSQL_BIN: psql },
          encoding: 'utf8',
        });
      const result = execute();
      assert.equal(result.status, 2, result.stderr);
      const file = readFileSync(out, 'utf8');
      const report = JSON.parse(file);
      assert.equal(report.runs.length, 1);
      assert.equal(report.runs[0].error, 'Wrong AWS account');
      assert.equal(report.runs[0].outcome, 'inconclusive');
      assert(!file.includes(account));
      assert.equal(statSync(out).mode & 0o777, 0o600);
      assert.equal(execute().status, 2);
      assert.equal(readFileSync(out, 'utf8'), file);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
