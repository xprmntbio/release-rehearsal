import test from 'node:test';
import assert from 'node:assert/strict';
import { statusScenario } from '../engine/status.mjs';
import { readReport } from '../web/reports.js';
const input = {
  schema: 'status-change/v1',
  code: 'ISSUE',
  old: 'active',
  next: 'ready',
  excluded: 'cancelled',
  compatible: false,
};
test('A status recipe accepts labels only and ignores user-supplied SQL fields', () => {
  assert.deepEqual(
    statusScenario(input),
    statusScenario({ ...input, seed: 'noop', readers: null }),
  );
  for (const bad of [
    { old: 'a b' },
    { next: 'x”' },
    { old: 'ready' },
    { compatible: 'false' },
    { schema: 'other' },
    { code: '9a' },
  ])
    assert.throws(() => statusScenario({ ...input, ...bad }));
});
test('Preview report import displays observed mismatches even with a contradictory stage flag', () => {
  const data = {
    source: 'aws-amplifygen3',
    schema: 'release-rehearsal/v1',
    environment: 'preview',
    runs: [
      {
        prior: 'v1',
        outcome: 'block',
        stages: [
          {
            id: 'rollback',
            site: 'v1',
            deploymentId: 'example',
            expected: ['A01', 'B12', 'C15'],
            actual: [],
            pass: true,
          },
        ],
      },
    ],
  };
  assert.match(readReport(data), /Failed/);
  assert.throws(() => readReport({ wrong: 'example' }));
});
