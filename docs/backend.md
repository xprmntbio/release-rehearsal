# Ticket rehearsal on Amplify Gen 3

The hosted ticket demo submits one boolean to PostgreSQL. It chooses which
site version would serve traffic while the migration lands and after a web
rollback. The new version and the data change stay fixed.

| Previous version reads | Before | After migration | New version after sale | Previous version after rollback |
| --- | --- | --- | --- | --- |
| Only `confirmed` | A01, B12 | Empty | A01, B12, C15 | Empty |
| Both `confirmed` and `issued` | A01, B12 | A01, B12 | A01, B12, C15 | A01, B12, C15 |

Cancelled ticket D04 must stay out of every check-in result. The empty
results in the first row are successful SQL reads. They miss tickets that
still exist, including a sale made by the new version.

## What runs

The [migration](../migrations/20261229030224_release_rehearsal.sql) defines
`rr_rehearse` as a single SQL statement. It builds synthetic rows with
`VALUES`, changes the status with `CASE`, and adds C15 with `UNION ALL`.
Each reader runs against the relevant row set. Both final reads use the
same rows. No shared ticket table, temporary objects or user-supplied SQL
are involved. Concurrent calls can choose different versions independently.

This models the effect of switching readers. It does not deploy a site,
change a real ticket database, or measure live traffic. The
[local engine](../engine/rehearse.mjs) executes the corresponding fixture
files with real commits and a separate write. The backend test checks both
paths for the same IDs at every stage.

## RPC contract

Call `client.rpc(name, args)` through the Amplify backend SDK. The
[web client](../web/cloud.js) uses the backend URL and publishable key
provided at build time. The session determines the signed-in identity.

| Function | JSON arguments | Access | Result |
| --- | --- | --- | --- |
| `rr_rehearse` | `{"p_compatible":false}` | Anyone | Seat arrays for the original reader. Use `true` for the bridge. |
| `rr_save` | `{"p_compatible":true}` | Signed in | Newly computed and stored report |
| `rr_read` | `{"p_id":"<uuid>"}` | Anyone with the link | Report or `null` for an unknown or revoked UUID |
| `rr_mine` | `{}` | Signed in | Latest 50 reports belonging to the caller, newest first |
| `rr_revoke` | `{"p_id":"<uuid>"}` | Signed in | `true` when the caller's report was deleted, otherwise `false` |

A saved report contains only the following public fields.

```json
{
  "id": "7bfad18b-a815-4e48-92cf-d51a5985dfff",
  "created_at": "2026-01-01T12:00:00+00:00",
  "compatible": false,
  "result": {
    "before": ["A01", "B12"],
    "migrated": [],
    "deployed": ["A01", "B12", "C15"],
    "rolledback": [],
    "cancelled": ["D04"]
  }
}
```

## Sharing and retention

Treat a report link as public. Anyone who receives or forwards the UUID
can read the synthetic result and save time. Revocation prevents future
reads. It cannot retract copies already made. Reports persist until
revoked or the account is deleted. The 50-item history limit affects
display only.

All functions run with the caller's privileges. Row-level security
checks ownership with `auth.uid()`. During `rr_read`, a function-scoped
setting permits a lookup of the one supplied UUID. PostgreSQL restores
the previous setting on return, including within the same transaction.
Direct reads expose no rows to anonymous callers and only the caller's
rows to signed-in users. Both roles lack permission to select `owner_id`.

Only the `compatible` column is writable at insert. The database generates
the UUID and timestamp, assigns the owner, and computes a stored result.
Neither client role can update an existing snapshot. The save endpoint
accepts no custom scenario, production data or client-provided verdict.

## Verification

From the project root after `npm ci`, run `node --test tests/backend.test.mjs`.
This applies every migration in a disposable PGlite database, supplies
test identities, and switches PostgreSQL roles. It checks the two
fixture runs, direct table permissions, forged writes, link isolation,
revocation, history order and account deletion.

For an Amplify integration check, use a test environment with two test
accounts and an independent signed-out window. The local SQL tests have
no HTTP layer or live session cookies.

1. Run both modes signed out and compare all four stages with the table above.
2. Save one report as account A. Open its link signed out and as account B.
3. Check that B's history omits A's report and that B's `rr_revoke` returns `false`.
4. Revoke the report as A. Reload the signed-out link and verify that
   `rr_read` returns `null`.
