#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { loadScenario } from './load.mjs';
import { rehearse, validateScenario } from './rehearse.mjs';

const usage = `Usage: node engine/cli.mjs SCENARIO.json [--interrupt-at N] [--json]

Run trusted SQL against an in-memory PostgreSQL instance. Use synthetic data.
--interrupt-at N   Execute file N, then abort it before commit and retest V1.
                   Count from 1. No later files or V2 writes run in this mode.
--json             Write the full assertion report to stdout.
--help             Show this help.

Exit codes: 0 all checked assertions passed, 1 failed assertion, 2 invalid input or setup error.`;

function describe(stage) {
  const point = {
    before: 'before migrations',
    migration: `after committing ${stage.file}`,
    interrupted: `after aborting ${stage.file}`,
    v2: 'after V2 write',
    rollback: 'after app rollback',
  }[stage.phase];
  const fields = [
    `${stage.ok ? 'PASS' : 'FAIL'}  ${stage.active.toUpperCase()} ${point}`,
    `      expected ${JSON.stringify(stage.expected)}  returned ${JSON.stringify(stage.actual)}`,
    `      database state ${stage.stateOk ? 'matches' : 'DIFFERS'}`,
  ];
  if (!stage.stateOk) {
    fields.push(`      expected rows ${JSON.stringify(stage.expectedRows)}`,
      `      observed rows ${JSON.stringify(stage.rows)}`);
  }
  if (stage.retained !== null) fields.push(`      prior state retained ${stage.retained}`);
  for (const key of ['missing', 'unexpected', 'duplicates']) {
    if (stage[key].length) fields.push(`      ${key} ${JSON.stringify(stage[key])}`);
  }
  if (stage.probeOk !== null) {
    fields.push(`      V1 write probe ${stage.probeOk ? 'passed' : 'FAILED'} (rolled back)`);
  }
  if (stage.fault) {
    fields.push(`      injected SQLSTATE ${stage.fault.sqlstate}, staged state ${stage.fault.stateOk ? 'matches' : 'DIFFERS'}`);
  }
  for (const { operation, message, sqlstate } of stage.errors) {
    fields.push(`      ${operation}${sqlstate ? ' SQLSTATE ' + sqlstate : ''} — ${message}`);
  }
  return fields.join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'interrupt-at': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  if (positionals.length !== 1) throw new Error(usage);
  const spec = await loadScenario(positionals[0]);
  const interruptAt = values['interrupt-at'] === undefined ? null : Number(values['interrupt-at']);
  validateScenario(spec, interruptAt);
  const db = new PGlite();
  try {
    const result = await rehearse(db, spec, { interruptAt });
    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`${result.title} · PostgreSQL ${result.postgres} in PGlite · local`);
      for (const stage of result.stages) console.log(describe(stage));
      const verdict = result.ok ? 'PASS' : 'FAIL';
      console.log(`${verdict}  ${result.interrupted ? 'Interrupted path only' : 'Full path'}`);
    }
    return result.ok ? 0 : 1;
  } finally {
    await db.close();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  const sqlstate = /^[0-9A-Z]{5}$/.test(error.code ?? '') ? error.code : null;
  const detail = { error: error.message, sqlstate };
  if (process.argv.includes('--json')) console.error(JSON.stringify(detail));
  else console.error(`Rehearsal error${error.code ? ' [' + error.code + ']' : ''}: ${error.message}`);
  process.exitCode = 2;
}
