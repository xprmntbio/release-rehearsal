# Local release rehearsal

Check whether the **right IDs** survive a rollout and an application rollback. The CLI runs SQL on a fresh in-memory PostgreSQL database using PGlite. V1 and V2 are the queries you supply. Switching readers models a changed application version. The CLI never deploys a site, contacts AWS or connects to an existing database.

## Try it

Run from the repository root with Node.js 22.12 or later. Install the locked dependencies once with `npm ci`. The exercises then run offline.

```sh
node engine/cli.mjs engine/fixtures/bridge.json
node engine/cli.mjs engine/fixtures/ticket.json
```

The first command exits **0**. The second intentionally exits **1**. Both apply the same update, then V2 issues ticket C15. When the original V1 reader returns, its filter for `confirmed` finds no tickets. The database still holds A01, B12 and C15 as `issued`, plus a cancelled D04. The bridge reader accepts either active label and excludes D04. This fix assumes the bridge version is already the rollback target when the data changes.

For a report with every query outcome and expected and observed state, append `--json`. Use exit codes in CI. Code **0** means every assertion on the selected path passed. Code **1** means a business, state or application SQL check failed. Code **2** means the run could not be completed, for example due to a bad input file, a malformed migration or an invalid state query. JSON reports go to standard output. Setup errors go to standard error.

| File under `engine/fixtures/` | Extra arguments | Exit | Decisive observation |
| --- | --- | --- | --- |
| `ticket.json` | | 1 | Rollback misses all three eligible seats. |
| `bridge.json` | | 0 | The compatible V1 sees all three seats. |
| `catalog.json` | | 1 | Rollback shows drafts BK-02 and BK-04 in place of BK-01 and BK-03. Counts alone would pass. |
| `control.json` | | 0 | A lookup index appears. Ticket visibility stays correct. |
| `split.json` | | 1 | File one breaks V1 inserts even though file two later repairs them. |
| `split.json` | `--interrupt-at 2` | 1 | File two aborts. The earlier commit still requires a value V1 omits. |
| `fixed.json` | `--interrupt-at 2` | 0 | File one supplied the default, so V1 still writes after the abort. |
| `fixed.json` | | 0 | Both files commit. V2 and the rollback target also work. |

## Use a different app

Copy [ticket.json](fixtures/ticket.json) and its referenced SQL file into your own test directory. Change the following fields. Keep expectations independent of the queries under test, including examples that should stay hidden. A query that defines its own expected output cannot detect a wrong result.

| Field | What to provide |
| --- | --- |
| `id`, `title` | A short identifier and a human-readable name. |
| `seed` | SQL creating the original schema and synthetic records. Use unqualified table names. |
| `readers.v1`, `readers.v2` | One read-only SELECT each. Return one column of unique, nonempty text IDs. Cast numeric IDs to text. Order is ignored. Extra, missing and repeated IDs fail separately. |
| `state` | One SELECT that projects the facts to verify at every stage. Include hidden rows and a deterministic `ORDER BY`. Use JSON-compatible fields. Cast large integers to text. |
| `before` | An object with `ids` for the V1 result and `rows` for the exact ordered state query output after seeding. |
| `migrations` | Ordered array of objects. Each `file` is a path relative to this JSON file. Each `expect` has the eligible V1 `ids` and the database `rows` expected immediately after this file commits. |
| `write` | V2 SQL that commits a realistic customer action. |
| `after` | Expected `ids` and `rows` after the V2 write. These same assertions also apply after switching back to V1. |
| `probe` | Optional object with one V1 write in `sql` and its expected `rows`, usually from `RETURNING`. It runs in a transaction that is rolled back at each V1 checkpoint. |

Run `node engine/cli.mjs path/to/scenario.json --json`. The engine checks V1 before changing the database and after **each file commits**. It executes the V2 write and tests V2, then runs V1 on the same retained state. It records all checks even if an earlier business assertion failed. A later pass cannot erase an earlier failure.

Test interruption separately for each significant boundary.

```sh
node engine/cli.mjs engine/fixtures/split.json --interrupt-at 2 --json
node engine/cli.mjs engine/fixtures/fixed.json --interrupt-at 2 --json
```

The file number starts at 1. The runner executes that file and captures the state **inside** its transaction, then raises a deliberate PostgreSQL exception (`fault.sqlstate` = `P0001`). After PostgreSQL rolls back that file it verifies both the last expected state and equality with the prior observed rows. It checks V1 again and stops. No later migration or V2 write runs. In the split example, `sqlstate` = `23502` is a separate failure of the old writer against the retained schema. The fixed example repeats the second file to hold the fault location constant.

## Scope and trust

Use only trusted, local SQL and synthetic records. The runner controls transaction boundaries. Leave out explicit transaction commands, cross-schema references, session changes and nontransactional operations. A rolled-back probe can still advance a sequence. Use explicit IDs where that matters. Keep migrations immutable once released. The alternatives here compare prospective plans.

The state check covers the selected projection. It cannot show whether unqueried tables or columns changed. This single-session simulation omits concurrent traffic, production permissions, hosted extensions, network behavior, application code beyond the supplied SQL and actual deployment orchestration. These are synthetic examples, with no blind validation or measured outage rates.

## Integration and tests

```js
import { PGlite } from '@electric-sql/pglite';
import { examples } from './engine/examples.mjs';
import { rehearse } from './engine/rehearse.mjs';

const db = new PGlite();
try {
  const report = await rehearse(db, examples.ticket, {
    onStage: stage => console.log(stage.phase, stage.ok),
  });
  console.log(report.ok);
} finally {
  await db.close();
}
```

The caller owns the disposable instance. Each run creates a separate schema and drops it on completion. The browser runs six embedded scenarios and also compiles data-only status recipes. Download either reader in Custom check and pass its JSON directly to the CLI. The same strict label validation applies to both environments. Keep local SQL loading in the CLI. To refresh those checked-in examples after changing a bundled fixture, run `node engine/embed.mjs`. The tests verify that embedded examples and disk inputs match.

```sh
node --test engine/*.test.mjs
```
