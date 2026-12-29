#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { isAbsolute, resolve } from 'node:path';
import { closeSync, fsyncSync, ftruncateSync, openSync, writeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { rehearse, freshRun, now, exitCode, DrillError } from './runner.mjs';

const plan = `Release Rehearsal • offline plan • no AWS calls
  1  Confirm account. Create a fresh scratch app, IAM roles and hosted backend.
  2  Deploy the prior site to preview. Expect A01 and B12. D04 is cancelled.
  3  Freeze automatic promotion. Deploy v2 and migrate confirmed to issued.
     Read the prior site again. A01 and B12 should still appear.
  4  Promote v2 in preview. Insert C15 and verify A01, B12 and C15.
  5  Roll back only the site. Verify the prior version and the same three seats.

Run only in a dedicated sandbox with room for a new backend per variant.
Public synthetic data. AWS resources persist. Usage can incur charges.
Review drill/README.md before running. No cleanup or production deployment.

node drill/run.mjs --execute --account <12 digits> --region <region>
                   [--prior v1|bridge|both] [--out report.json]
Default prior is v1. Set AWS_PROFILE, AWS_AMPLIFY_PSQL_BIN and optionally CHROMIUM_PATH.`;

function awsCommand(region) {
  return (cwd, args) => {
    const command =
      args[0] === 'sts'
        ? 'sts get-caller-identity'
        : args.slice(1, args[2]?.startsWith('--') ? 2 : 3).join(' ');
    const deploy = args[1] === 'deploy';
    const proc = spawnSync(
      'aws',
      [
        ...args,
        '--region',
        region,
        '--output',
        'json',
        '--no-cli-pager',
        '--no-cli-auto-prompt',
        '--color',
        'off',
      ],
      {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: deploy ? 35 * 60 * 1000 : 3 * 60 * 1000,
        env: {
          ...process.env,
          CI: 'true',
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_AMPLIFY_TELEMETRY: '0',
          AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
        },
      },
    );
    // Never copy raw service errors, environment variables or publishable keys to the report.
    if (proc.status !== 0)
      throw new DrillError(
        command + ' failed (' + (proc.status ?? proc.error?.code ?? 'interrupted') + ')',
      );
    if (deploy) {
      const monitor = proc.stderr.match(
        /Monitor:\s+(https:\/\/[a-z0-9.-]+\.console\.aws\.amazon\.com\/\S+)/i,
      );
      if (monitor) console.error('Monitor', monitor[1]);
      if (/Security lint NOT run|Warning:.*(policy|security)/i.test(proc.stderr))
        console.error(
          'Check preview database security with aws amplifygen3 db lint before further use.',
        );
    }
    try {
      return JSON.parse(proc.stdout);
    } catch {
      // Some CLI versions print promotion/rollback as text. Verify the active ID independently.
      if (command === 'deployment promote' || command === 'rollback') return {};
      throw new DrillError(command + ' did not return JSON');
    }
  };
}

async function main() {
  const {
    values: { execute, account, region, prior, out, help },
  } = parseArgs({
    options: {
      execute: { type: 'boolean' },
      help: { type: 'boolean' },
      account: { type: 'string' },
      region: { type: 'string' },
      prior: { type: 'string', default: 'v1' },
      out: { type: 'string', default: 'report.json' },
    },
  });
  if (!['v1', 'bridge', 'both'].includes(prior)) throw Error('Choose --prior v1, bridge or both.');
  if (!execute || help) {
    console.log(plan);
    return 0;
  }
  if (!/^\d{12}$/.test(account) || !/^[a-z]{2}-[a-z]+-\d+$/.test(region))
    throw Error('Supply the sandbox --account and --region. No defaults are used.');
  const bin = process.env.AWS_AMPLIFY_PSQL_BIN;
  if (
    !bin ||
    !isAbsolute(bin) ||
    !/PostgreSQL\) (1[6-9]|[2-9]\d)\./.test(
      spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000 }).stdout || '',
    )
  )
    throw Error('Set AWS_AMPLIFY_PSQL_BIN to an absolute path to psql 16 or later.');
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  let fd;
  try {
    if (!out.endsWith('.json')) throw Error('Use a new .json output path.');
    fd = openSync(resolve(out), 'wx', 0o600);
    const report = {
      schema: 'release-rehearsal/v1',
      source: 'aws-amplifygen3',
      region,
      environment: 'preview',
      startedAt: now(),
      runs: [],
    };
    const save = () => {
      const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
      let offset = 0;
      while (offset < bytes.length)
        offset += writeSync(fd, bytes, offset, bytes.length - offset, offset);
      ftruncateSync(fd, bytes.length);
      fsyncSync(fd);
    };
    const aws = awsCommand(region);
    for (const variant of prior === 'both' ? ['v1', 'bridge'] : [prior]) {
      const run = freshRun(variant);
      report.runs.push(run);
      save();
      console.error('Scratch app', run.app, '·', region, '· preview');
      let previous = '';
      await rehearse({
        run,
        account,
        region,
        aws,
        browser,
        save: () => {
          save();
          const op = run.events.at(-1)?.operation;
          if (op && previous !== op) console.error((previous = op));
        },
      });
      console.error(variant, run.outcome, run.error || '');
      if (run.url) console.error('Visit', run.url);
      for (const d of run.deployments || []) console.error(d.site, d.deploymentId, d.url);
      if (run.outcome === 'inconclusive') break;
    }
    report.finishedAt = now();
    save();
    console.error(
      'Report',
      resolve(out),
      '· No resources deleted. Check the scratch apps after the run.',
    );
    return exitCode(report.runs);
  } finally {
    if (fd !== undefined) closeSync(fd);
    await browser.close();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 2;
  });
