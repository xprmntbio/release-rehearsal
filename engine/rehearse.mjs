// Shared by the Node CLI and the browser. Only use a disposable, local PGlite
// instance and trusted SQL. A schema is a convenience, not a security boundary.
let nextSchema = 0;

function requireText(value, key) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Expected nonempty ${key}`);
}

function requireRows(rows, key) {
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new Error(`Expected ${key} to be an array of row objects`);
  }
}

function requireExpectation(expect, key) {
  if (!Array.isArray(expect?.ids)) throw new Error(`Expected ${key}.ids to be an array`);
  for (const id of expect.ids) requireText(id, `${key}.ids entry`);
  if (new Set(expect.ids).size !== expect.ids.length) throw new Error(`Duplicate ID in ${key}.ids`);
  requireRows(expect.rows, `${key}.rows`);
}

export function validateScenario(spec, interruptAt = null) {
  for (const key of ['id', 'title', 'seed', 'write', 'state']) requireText(spec?.[key], key);
  for (const key of ['v1', 'v2']) requireText(spec.readers?.[key], `readers.${key}`);
  if (spec.probe !== undefined) {
    requireText(spec.probe?.sql, 'probe.sql');
    requireRows(spec.probe.rows, 'probe.rows');
  }
  requireExpectation(spec.before, 'before');
  requireExpectation(spec.after, 'after');
  if (!Array.isArray(spec.migrations) || !spec.migrations.length) {
    throw new Error('At least one migration is required');
  }
  spec.migrations.forEach((step, i) => {
    const key = `migrations[${i}]`;
    requireText(step?.file, `${key}.file`);
    requireText(step.sql, `${key}.sql`);
    requireExpectation(step.expect, `${key}.expect`);
  });
  if (interruptAt !== null && (!Number.isInteger(interruptAt) ||
      interruptAt < 1 || interruptAt > spec.migrations.length)) {
    throw new Error(`--interrupt-at must be an integer from 1 to ${spec.migrations.length}`);
  }
}

// Row order is part of the state assertion. JSON object key order is immaterial.
function canonical(_key, value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  }
  return value;
}

function equalRows(actual, expected) {
  return JSON.stringify(actual, canonical) === JSON.stringify(expected, canonical);
}

function compareIds(expected, actual) {
  const wanted = new Set(expected);
  const seen = new Set();
  const duplicates = new Set();
  for (const id of actual) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return {
    missing: expected.filter(id => !seen.has(id)),
    unexpected: [...seen].filter(id => !wanted.has(id)),
    duplicates: [...duplicates],
  };
}

async function readIds(tx, sql) {
  const { rows, fields } = await tx.query(sql, [], { rowMode: 'array' });
  if (fields.length !== 1) throw new Error('Each reader must return exactly one column');
  return rows.map(([id]) => {
    requireText(id, 'reader ID (cast numeric IDs to text)');
    return id;
  });
}

function diagnostic(operation, error) {
  return { operation, message: error.message, sqlstate: error.code ?? null };
}

// A transaction-control statement in a migration would invalidate the claimed
// commit boundary. Detect it even when PostgreSQL merely issues a warning.
async function applyFile(tx, step) {
  try {
    await tx.exec('SAVEPOINT rr_file_boundary');
    await tx.exec(step.sql);
    await tx.exec('RELEASE SAVEPOINT rr_file_boundary');
  } catch (cause) {
    const error = new Error(`${step.file}: ${cause.message}`, { cause });
    error.code = cause.code;
    throw error;
  }
}

// Fail within the real transaction, after the file's statements ran. A broken
// migration must not be mistaken for the failure we injected.
async function interrupt(transaction, spec, step) {
  let stagedRows;
  const message = 'Rehearsal interrupted before commit';
  try {
    await transaction(async tx => {
      await applyFile(tx, step);
      stagedRows = (await tx.query(spec.state)).rows;
      await tx.exec(`DO $$ BEGIN RAISE EXCEPTION '${message}'; END $$;`);
    });
  } catch (error) {
    if (!stagedRows || error.code !== 'P0001' || error.message !== message) throw error;
    return {
      sqlstate: error.code,
      stagedRows,
      expectedRows: step.expect.rows,
      stateOk: equalRows(stagedRows, step.expect.rows),
    };
  }
  throw new Error('The requested interruption did not occur');
}

/**
 * Run the old reader before the release and after each file commit. Then write
 * with V2 and switch back to V1 without changing the committed database.
 * interruptAt is a one-based file number. The caller owns and closes db.
 */
export async function rehearse(db, spec, { interruptAt = null, onStage } = {}) {
  validateScenario(spec, interruptAt);
  const schema = `rr_scenario_${++nextSchema}`;
  const postgres = (await db.query('SHOW server_version')).rows[0].server_version;
  const stages = [];

  function transaction(run, readOnly = false) {
    return db.transaction(async tx => {
      if (readOnly) await tx.exec('SET TRANSACTION READ ONLY');
      await tx.exec(`SET LOCAL search_path = ${schema}`);
      return run(tx);
    });
  }

  async function observe(phase, expect, { file = null, fault = null, errors = [] } = {}) {
    const active = phase === 'v2' ? 'v2' : 'v1';
    let actual = [];
    try {
      actual = await transaction(tx => readIds(tx, spec.readers[active]), true);
    } catch (error) {
      errors.push(diagnostic(`${active} read`, error));
    }

    let probeRows = null;
    let probeOk = null;
    if (active === 'v1' && spec.probe) {
      try {
        await transaction(async tx => {
          probeRows = (await tx.query(spec.probe.sql)).rows;
          await tx.rollback(); // Probe writes must never become part of the next state.
        });
        probeOk = equalRows(probeRows, spec.probe.rows);
      } catch (error) {
        probeOk = false;
        errors.push(diagnostic('v1 write probe', error));
      }
    }

    const rows = await transaction(async tx => (await tx.query(spec.state)).rows, true);
    const retained = phase === 'rollback' || phase === 'interrupted'
      ? equalRows(rows, stages.at(-1).rows)
      : null;
    const stateOk = equalRows(rows, expect.rows) && retained !== false && fault?.stateOk !== false;
    const { missing, unexpected, duplicates } = compareIds(expect.ids, actual);
    const ok = stateOk && probeOk !== false && !errors.length &&
      !missing.length && !unexpected.length && !duplicates.length;
    const stage = {
      phase, file, active, ok, expected: expect.ids, actual, missing, unexpected, duplicates,
      rows, expectedRows: expect.rows, stateOk, retained,
      probeOk, probeRows, expectedProbeRows: probeOk === null ? null : spec.probe.rows,
      fault, error: errors[0]?.message ?? null, sqlstate: errors[0]?.sqlstate ?? null, errors,
    };
    stages.push(stage);
    if (onStage) await onStage(stage);
  }

  await db.exec(`CREATE SCHEMA ${schema}`);
  try {
    await transaction(tx => tx.exec(spec.seed));
    let expected = spec.before;
    await observe('before', expected);
    for (const [index, step] of spec.migrations.entries()) {
      if (interruptAt === index + 1) {
        const fault = await interrupt(transaction, spec, step);
        await observe('interrupted', expected, { file: step.file, fault });
        break;
      }
      await transaction(tx => applyFile(tx, step));
      expected = step.expect;
      await observe('migration', expected, { file: step.file });
    }
    if (interruptAt === null) {
      const errors = [];
      try {
        await transaction(tx => tx.exec(spec.write));
      } catch (error) {
        errors.push(diagnostic('v2 write', error));
      }
      await observe('v2', spec.after, { errors });
      await observe('rollback', spec.after);
    }
    return {
      id: spec.id, title: spec.title, postgres, ok: stages.every(stage => stage.ok),
      interrupted: interruptAt !== null, stages,
    };
  } finally {
    await db.exec(`DROP SCHEMA ${schema} CASCADE`);
  }
}
