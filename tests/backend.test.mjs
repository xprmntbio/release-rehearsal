import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { loadScenario } from '../engine/load.mjs';
import { rehearse } from '../engine/rehearse.mjs';

// The platform normally provides these roles and verifies the session.
// Only this disposable, local test database has an adjustable identity.
const platform = `
  create role anon;
  create role authenticated;
  create role unrelated;
  create schema auth;
  create table auth."user"(id text primary key);
  insert into auth."user" values ('ada'), ('bea'), ('cam');
  grant usage on schema auth to anon, authenticated;
  create function auth.uid() returns text language sql stable as $$
    select nullif(current_setting('test.uid', true), '')
  $$;
`;

const original = {
  before: ['A01', 'B12'],
  migrated: [],
  deployed: ['A01', 'B12', 'C15'],
  rolledback: [],
  cancelled: ['D04'],
};
const bridge = {
  ...original,
  migrated: original.before,
  rolledback: original.deployed,
};

test('Amplify migration and RPCs in an isolated PostgreSQL database', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(platform);
  const folder = new URL('../migrations/', import.meta.url);
  const names = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(names.length > 0);
  for (const name of names) {
    assert.match(name, /^\d{14}_[a-z0-9_]+\.sql$/);
    const sql = await readFile(new URL(name, folder), 'utf8');
    await db.transaction((tx) => tx.exec(sql));
  }

  async function signIn(id) {
    await db.exec(id ? 'set role authenticated' : 'set role anon');
    await db.query("select set_config('test.uid', $1, false)", [id ?? '']);
  }
  async function scalar(sql, args = [], connection = db) {
    const { rows } = await connection.query(sql, args);
    assert.equal(rows.length, 1);
    return Object.values(rows[0])[0];
  }
  const denied = (sql, args = []) => assert.rejects(db.query(sql, args), { code: '42501' });
  const mine = () => scalar('select public.rr_mine()');
  const save = (mode) => scalar('select public.rr_save($1)', [mode]);
  const read = (id, conn) => scalar('select public.rr_read($1)', [id], conn);
  const revoke = (id) => scalar('select public.rr_revoke($1)', [id]);

  await t.test('RPC results match the committed migrations in both ticket fixtures', async () => {
    for (const name of ['ticket', 'bridge']) {
      const path = new URL(`../engine/fixtures/${name}.json`, import.meta.url);
      const spec = await loadScenario(fileURLToPath(path));
      const { stages } = await rehearse(db, spec);
      assert.deepEqual(stages.map((s) => s.phase), ['before', 'migration', 'v2', 'rollback']);
      assert.ok(stages.every((s) => s.stateOk && !s.errors.length));
      const [before, migration, v2, rollback] = stages;
      assert.equal(rollback.retained, true);
      await signIn();
      const result = await scalar('select public.rr_rehearse($1)', [name === 'bridge']);
      assert.deepEqual(result, {
        before: before.actual,
        migrated: migration.actual,
        deployed: v2.actual,
        rolledback: rollback.actual,
        cancelled: rollback.rows.filter((r) => r.status === 'cancelled').map((r) => r.seat),
      });
      await db.exec('reset role');
    }
  });

  await t.test('two previous readers see different seats in the same statement', async () => {
    await signIn();
    const { rows } = await db.query(`
      select public.rr_rehearse(i % 2 = 0) as result
      from generate_series(1, 12) as i order by i
    `);
    rows.forEach(({ result }, i) => assert.deepEqual(result, i % 2 ? bridge : original));
    await assert.rejects(db.query('select public.rr_rehearse($1::text::boolean)', ['select 1']), {
      code: '22P02',
    });
    await db.exec('set role unrelated');
    await denied('select public.rr_rehearse(true)');
    await db.exec('reset role');
    assert.equal(await scalar('select count(*)::int from public.rr_reports'), 0);
  });

  await t.test('an authenticated save fixes all values except the mode', async () => {
    await signIn('ada');
    const saved = await save(false);
    assert.deepEqual(Object.keys(saved).sort(), ['compatible', 'created_at', 'id', 'result']);
    assert.match(saved.id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    assert.ok(Number.isFinite(Date.parse(saved.created_at)));
    assert.equal(saved.compatible, false);
    assert.deepEqual(saved.result, original);
    assert.deepEqual(await mine(), [saved]);
    await denied('select owner_id from public.rr_reports');
    await denied("insert into public.rr_reports (compatible, owner_id) values (true, 'bea')");
    await denied('insert into public.rr_reports (compatible, id) values (true, gen_random_uuid())');
    await denied("insert into public.rr_reports (compatible, created_at) values (true, '2000-01-01')");
    await denied('update public.rr_reports set compatible = true');
    await assert.rejects(db.query(`
      insert into public.rr_reports (compatible, result) values (true, '{}')
    `), (error) => ['42501', '428C9'].includes(error.code));
    await assert.rejects(save(null), { code: '23502' });
    assert.deepEqual(await mine(), [saved]);
    assert.equal(await revoke(saved.id), true);
  });

  await t.test('the link reveals exactly one report and leaves no access behind', async () => {
    await signIn('ada');
    const first = await save(false);
    const second = await save(true);
    assert.deepEqual(second.result, bridge);
    assert.notEqual(second.id, first.id);
    await signIn();
    await db.transaction(async (tx) => {
      assert.deepEqual(await read(first.id, tx), first);
      assert.deepEqual((await tx.query('select id from public.rr_reports')).rows, []);
      assert.deepEqual(await read(second.id, tx), second);
      assert.deepEqual((await tx.query('select id from public.rr_reports')).rows, []);
    });
    await denied('select owner_id from public.rr_reports');
    await denied('select public.rr_save(false)');
    await denied('select public.rr_mine()');
    await denied('select public.rr_revoke($1)', [first.id]);
    await denied('insert into public.rr_reports (compatible) values (true)');
    await denied('delete from public.rr_reports where id = $1', [first.id]);

    await signIn('bea');
    const own = await save(true);
    assert.deepEqual(await read(first.id), first);
    assert.deepEqual(await mine(), [own]);
    assert.deepEqual((await db.query('select id from public.rr_reports')).rows, [{ id: own.id }]);
    assert.equal(await revoke(first.id), false);
    assert.equal(await revoke(own.id), true);
    await signIn('ada');
    assert.equal(await revoke(first.id), true);
    assert.equal(await revoke(first.id), false);
    assert.deepEqual(await mine(), [second]);
    await signIn();
    assert.equal(await read(first.id), null);
    assert.deepEqual(await read(second.id), second);
    await signIn('ada');
    assert.equal(await revoke(second.id), true);
  });

  await t.test('history is bounded and deleting a user removes their links', async () => {
    await signIn('cam');
    await db.exec(`
      insert into public.rr_reports (compatible)
      select i % 2 = 0 from generate_series(1, 51) as i
    `);
    const recent = await mine();
    assert.equal(recent.length, 50);
    const ids = (await db.query(`
      select id from public.rr_reports order by created_at desc, id desc
    `)).rows.map(({ id }) => id);
    assert.equal(ids.length, 51);
    assert.deepEqual(recent.map(({ id }) => id), ids.slice(0, 50));
    await db.exec(`reset role; delete from auth."user" where id = 'cam'`);
    await signIn();
    assert.equal(await read(ids[0]), null);
    assert.equal(await read(ids[50]), null);
  });
});
