import { PGlite } from '@electric-sql/pglite';
import { rehearse } from '../engine/rehearse.mjs';
import { examples } from '../engine/examples.mjs';
import assert from 'node:assert/strict';
const db = new PGlite();
const grade = (x) => (x == null ? '—' : x ? 'Pass' : 'Fail');
try {
  console.log(
    '| Case | V2 only | Rollback query runs | Rollback count | Rollback IDs | Every checkpoint incl. writes |',
  );
  console.log('|---|---|---|---|---|---|');
  for (const key of ['ticket', 'bridge', 'catalog', 'control', 'split', 'fixed']) {
    const run = await rehearse(db, examples[key]);
    const v2 = run.stages.find((s) => s.phase === 'v2'),
      rollback = run.stages.at(-1);
    assert.equal(rollback.phase, 'rollback');
    assert.equal(v2.ok, true);
    const executes = !rollback.error,
      count = executes && rollback.actual.length === rollback.expected.length;
    const exact = count && rollback.actual.every((v, i) => v === [...rollback.expected].sort()[i]);
    assert.equal(run.ok, ['bridge', 'control', 'fixed'].includes(key));
    console.log(
      '| ' + [key, ...[v2.ok, executes, count, exact, run.ok].map(grade)].join(' | ') + ' |',
    );
  }
} finally {
  await db.close();
}
