// A portable, data-only recipe. No SQL from the form or downloaded JSON is accepted.
export function statusScenario(data) {
  if (data?.schema !== 'status-change/v1' || typeof data.compatible !== 'boolean')
    throw Error('Unsupported status recipe');
  const values = [data.old, data.next, data.excluded, data.code];
  if (values.some((x) => typeof x !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,22}$/.test(x)))
    throw Error('Use 1–23 letters, numbers, hyphens or underscores. Begin with a letter.');
  if (new Set(values.slice(0, 3)).size !== 3)
    throw Error('The old, new and excluded statuses must be different.');
  const { old, next, excluded, code, compatible } = data;
  const ids = [1, 2, 3, 4].map((n) => code + '-0' + n);
  const expected = (status, n) => ({
    ids: ids.slice(0, n),
    rows: ids
      .slice(0, n)
      .map((id) => ({ id, status }))
      .concat({ id: ids[3], status: excluded }),
  });
  const v1 = compatible ? `status IN ('${old}', '${next}')` : `status = '${old}'`;
  return {
    id: 'custom',
    title: old + ' → ' + next + (compatible ? ' · compatible reader' : ' · original reader'),
    seed: `CREATE TABLE records (id text PRIMARY KEY, status text NOT NULL);
INSERT INTO records VALUES ('${ids[0]}','${old}'),('${ids[1]}','${old}'),('${ids[3]}','${excluded}');`,
    readers: {
      v1: `SELECT id FROM records WHERE ${v1} ORDER BY id`,
      v2: `SELECT id FROM records WHERE status = '${next}' ORDER BY id`,
    },
    migrations: [
      {
        file: '001_status_change.sql',
        sql: `UPDATE records SET status = '${next}' WHERE status = '${old}';`,
        expect: expected(next, 2),
      },
    ],
    before: expected(old, 2),
    after: expected(next, 3),
    write: `INSERT INTO records VALUES ('${ids[2]}','${next}');`,
    state: 'SELECT id,status FROM records ORDER BY id',
  };
}
