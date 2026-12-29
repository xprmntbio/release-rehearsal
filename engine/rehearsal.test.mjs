import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { loadScenario } from './load.mjs';
import { examples } from './examples.mjs';
import { rehearse, validateScenario } from './rehearse.mjs';

let db;
before(async () => {
  db = new PGlite();
  await db.waitReady;
});
after(async () => { await db.close(); });

const fixture = id => fileURLToPath(new URL(`fixtures/${id}.json`, import.meta.url));
const run = (id, options) => rehearse(db, examples[id], options);

test('embedded examples match the CLI fixtures and SQL files', async () => {
  assert.deepEqual(Object.keys(examples), ['ticket', 'bridge', 'catalog', 'control', 'split', 'fixed']);
  for (const [id, spec] of Object.entries(examples)) {
    assert.equal(spec.id, id);
    assert.deepEqual(spec, await loadScenario(fixture(id)));
  }
});

test('the real SQL succeeds while old ticket IDs vanish, including the V2 write', async () => {
  const events = [];
  const result = await run('ticket', { onStage: async stage => events.push(stage.phase) });
  assert.match(result.postgres, /^17\./);
  assert.equal(result.ok, false);
  assert.deepEqual(events, ['before', 'migration', 'v2', 'rollback']);
  const [before, migration, v2, rollback] = result.stages;
  assert.deepEqual(before.actual, ['A01', 'B12']);
  assert.deepEqual(migration.missing, ['A01', 'B12']);
  assert.deepEqual(v2.actual, ['A01', 'B12', 'C15']);
  assert.deepEqual(rollback.missing, v2.actual);
  assert.deepEqual(rollback.actual, []);
  assert.deepEqual(rollback.rows, v2.rows);
  assert.equal(rollback.retained, true);
  assert.deepEqual(rollback.rows.at(-1), { seat: 'D04', status: 'cancelled' });
  assert.ok(result.stages.every(stage => stage.error === null && stage.stateOk));
});

test('only the earlier reader changes in the compatibility release', async () => {
  const unsafe = await run('ticket');
  const compatible = await run('bridge');
  assert.equal(compatible.ok, true);
  assert.deepEqual(examples.ticket.migrations, examples.bridge.migrations);
  assert.equal(examples.ticket.write, examples.bridge.write);
  assert.deepEqual(compatible.stages.map(s => s.rows), unsafe.stages.map(s => s.rows));
  assert.deepEqual(compatible.stages.at(-1).actual, ['A01', 'B12', 'C15']);
  assert.ok(compatible.stages.every(s => !s.actual.includes('D04')));
});

test('a second schema exposes drafts in place of listed products at equal counts', async () => {
  const result = await run('catalog');
  const rollback = result.stages.at(-1);
  assert.equal(result.ok, false);
  assert.equal(rollback.actual.length, rollback.expected.length);
  assert.deepEqual(rollback.missing, ['BK-01', 'BK-03']);
  assert.deepEqual(rollback.unexpected, ['BK-02', 'BK-04']);
  assert.equal(rollback.stateOk, true);
});

test('a harmless migration passes and its index exists', async () => {
  const result = await run('control');
  assert.equal(result.ok, true);
  assert.equal(result.stages[0].rows[0].indexed, false);
  assert.equal(result.stages[1].rows[0].indexed, true);
});

test('V1 insert fails between commits even on a successful deployment path', async () => {
  const split = await run('split');
  const fixed = await run('fixed');
  assert.deepEqual(split.stages.map(s => s.ok), [true, false, true, true, true]);
  assert.equal(split.ok, false);
  assert.equal(split.stages[1].sqlstate, '23502');
  assert.equal(fixed.ok, true);
  assert.deepEqual(split.stages.at(-1).rows, fixed.stages.at(-1).rows);
  assert.deepEqual(split.stages.at(-1).actual, ['A01', 'C15']);
});

test('a deliberate second-file failure rolls back the new default and preserves file one', async () => {
  for (const id of ['split', 'fixed']) {
    const result = await run(id, { interruptAt: 2 });
    const last = result.stages.at(-1);
    assert.deepEqual(result.stages.map(s => s.phase), ['before', 'migration', 'interrupted']);
    assert.equal(result.interrupted, true);
    assert.equal(last.fault.sqlstate, 'P0001');
    assert.equal(last.fault.stagedRows[0].default_sql, "'pickup'::text");
    assert.equal(last.fault.stateOk, true);
    assert.equal(last.retained, true);
    assert.equal(last.rows[0].nullable, 'NO');
    assert.equal(last.rows[0].default_sql, id === 'split' ? null : "'pickup'::text");
    assert.equal(last.sqlstate, id === 'split' ? '23502' : null);
    assert.equal(last.probeOk, id === 'fixed');
    assert.equal(result.ok, id === 'fixed');
    assert.deepEqual(last.rows.map(r => r.seat), ['A01']); // no probe or V2 write persisted
  }
});

test('interrupting file one restores the seed and skips V2 entirely', async () => {
  const result = await run('ticket', { interruptAt: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.stages.length, 2);
  const last = result.stages.at(-1);
  assert.equal(last.fault.stagedRows[0].status, 'issued');
  assert.equal(last.rows[0].status, 'confirmed');
  assert.equal(last.retained, true);
});

test('wrong database state fails even when every visible ID is correct', async () => {
  const spec = structuredClone(examples.bridge);
  spec.write += " DELETE FROM tickets WHERE seat = 'D04';";
  const result = await rehearse(db, spec);
  const last = result.stages.at(-1);
  assert.equal(result.ok, false);
  assert.deepEqual(last.expected, last.actual);
  assert.equal(last.stateOk, false);
  assert.equal(last.retained, true);
});

test('reader must produce a set, independent of order, with no duplicates or nulls', async () => {
  const spec = structuredClone(examples.bridge);
  spec.readers.v1 += ' DESC';
  assert.equal((await rehearse(db, spec)).ok, true);
  spec.readers.v1 = `(${spec.readers.v1}) UNION ALL SELECT 'A01'`;
  const duplicate = await rehearse(db, spec);
  assert.equal(duplicate.ok, false);
  assert.deepEqual(duplicate.stages[0].duplicates, ['A01']);
  spec.readers.v1 = 'SELECT NULL::text';
  assert.match((await rehearse(db, spec)).stages[0].error, /reader ID/);
  spec.readers.v1 = 'SELECT seat, status FROM tickets';
  assert.match((await rehearse(db, spec)).stages[0].error, /one column/);
});

test('readers run read-only and failed V2 writes never yield a pass', async () => {
  const spec = structuredClone(examples.bridge);
  spec.readers.v1 = 'DELETE FROM tickets RETURNING seat';
  const blocked = await rehearse(db, spec);
  assert.equal(blocked.stages[0].sqlstate, '25006');
  assert.equal(blocked.stages[0].stateOk, true);
  spec.readers.v1 = examples.bridge.readers.v1;
  spec.write = "INSERT INTO tickets VALUES ('A01','issued');";
  const failed = await rehearse(db, spec);
  assert.equal(failed.ok, false);
  assert.equal(failed.stages[2].sqlstate, '23505');
  assert.deepEqual(failed.stages.at(-1).missing, ['C15']);
});

test('invalid inputs cannot silently pass', () => {
  for (const bad of [0, 2, 1.5, NaN]) {
    assert.throws(() => validateScenario(examples.ticket, bad), /interrupt-at/);
  }
  const spec = structuredClone(examples.ticket);
  spec.before.ids.push('A01');
  assert.throws(() => validateScenario(spec), /Duplicate ID/);
  delete spec.before;
  assert.throws(() => validateScenario(spec), /before.ids/);
});

test('migration errors cannot masquerade as injected faults or pollute the next run', async () => {
  const spec = structuredClone(examples.ticket);
  spec.migrations[0].sql = "DO $$ BEGIN RAISE EXCEPTION 'Rehearsal interrupted before commit'; END $$;";
  await assert.rejects(rehearse(db, spec, { interruptAt: 1 }), /001_issue.sql/);
  spec.migrations[0].sql = 'COMMIT;';
  await assert.rejects(rehearse(db, spec), /001_issue.sql/);
  assert.deepEqual((await db.query("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'rr_scenario_%'")).rows, []);
  assert.equal((await run('bridge')).ok, true);
});

test('CLI exit codes distinguish a pass, a mismatch and invalid input', () => {
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  function invoke(id, ...flags) {
    return spawnSync(process.execPath, [cli, fixture(id), '--json', ...flags], {
      encoding: 'utf8', timeout: 45000,
    });
  }
  const pass = invoke('fixed', '--interrupt-at', '2');
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(JSON.parse(pass.stdout).interrupted, true);
  const fail = invoke('ticket');
  assert.equal(fail.status, 1, fail.stderr);
  assert.deepEqual(JSON.parse(fail.stdout).stages.at(-1).missing, ['A01', 'B12', 'C15']);
  const invalid = invoke('ticket', '--interrupt-at', '0');
  assert.equal(invalid.status, 2);
  assert.match(JSON.parse(invalid.stderr).error, /interrupt-at/);
});
