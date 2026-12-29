# Rehearse an Amplify Gen 3 preview

**Status** The tests here exercised real SQL, site builds and Chromium against local substitutes for AWS hosting and the Data API. No AWS account was used. Successful deployment and rollback on Amplify remain unverified.

This CLI tests a fixed door-list site in a new scratch app. It never accepts an existing app, repository URL, environment name, SQL string or user records. The report viewer and its own backend are separate.

## Start offline

Run from the repository root with Node 22.12 or later. The first command has no dependencies or network access. Installation needs npm and browser download access. Skip the browser installation if you already set `CHROMIUM_PATH` to a compatible executable.

```sh
node drill/run.mjs
npm ci
node node_modules/playwright-core/cli.js install chromium
node --test drill/test.mjs
```

The tests build each revision in a temporary folder. They execute both migration files in PGlite, read through the `anon` role under row-level security, and render the deployed page code in Chromium with intercepted HTTP requests. They cover the two readers, cancellation, duplicate seats, identity and branch mismatches, an HTTP 503, a stale build and an ineffective rollback. A separate subprocess test uses a private PATH with stub commands and stops at a wrong account. The tests never produce a live AWS report.

## Expected observations

| Checkpoint | Required seats | Original reader | Compatible reader |
| --- | --- | --- | --- |
| Before migration | A01, B12 | A01, B12 | A01, B12 |
| After migration while prior site serves | A01, B12 | Empty | A01, B12 |
| V2 serving after issuing C15 | A01, B12, C15 | A01, B12, C15 | A01, B12, C15 |
| After site rollback | A01, B12, C15 | Empty | A01, B12, C15 |

D04 must remain cancelled and absent in every rendered list. V1 reads only `confirmed`. The bridge accepts both `confirmed` and `issued`. V2 reads only `issued`. Both variants run the same migration and V2 build logic. The bridge is a proposed prior release that must have shipped **before** the status update.

## Before a real run

Use an isolated AWS sandbox, an approved identity and a trusted checkout with no concurrent deployer. Inspect `fixture/`, `tickets.mjs`, `runner.mjs` and `run.mjs` first. A build can have substantial AWS permissions. Never run the cloud command from an untrusted fork or upload credentials to the viewer.

Each variant [creates a new Amplify app and IAM roles](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/create.html) including default preview and production environments. The CLI deploys only to **preview**. It creates a managed backend, applies two migrations, inserts synthetic data and publishes the test page on public HTTPS URLs. The fixture disables email/password auth and grants anonymous SELECT only on the four synthetic seats. The browser receives the public client key. Ticket writes use the local AWS identity.

Allow one unused backend per variant. [AWS Basic includes up to two backends](https://aws.amazon.com/amplify/pricing/) across the account at the time of writing. The viewer may already occupy one slot. Check [quotas](https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html), build capacity and spending limits first. Resources persist and usage can incur charges. The CLI never upgrades plans, creates a Git integration, deploys to production or deletes AWS resources.

Prerequisites for live execution include the current AWS CLI v2 with `amplifygen3`, a region supporting Gen 3, Chromium, and a local psql 16+ at an absolute path. This runner requires the named psql client even when Docker is available. The operator needs permission to list and create apps, provision the default roles, deploy, adjust preview routing, promote, roll back and [access the database relay](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/db/query.html). The named account must match STS. Use an already authenticated profile.

## Run only after authorizing sandbox changes

Replace the profile, account number and region with the intended sandbox values. Run one experiment first. The original reader should return exit code **1** because the expected tickets disappear.

```sh
export AWS_PROFILE=my-sandbox
export AWS_AMPLIFY_PSQL_BIN="$(command -v psql)"
node drill/run.mjs --execute --account 111122223333 --region us-east-2 \
  --prior v1 --out rr-report-v1.json
```

If capacity is available, run the bridge separately with `--prior bridge --out rr-report-bridge.json`. With **two free backend slots**, a single invocation with `--prior both --out rr-report-both.json` creates two independent apps. The second starts after a completed first experiment, including a business failure. An inconclusive first experiment stops further creation. Every invocation requires a fresh output path. The default is `report.json`.

## What the live runner measures

1. Verify account, unused random name and successful app creation. Keep the returned app ARN and creation time checks in place for later steps. Upload only an isolated fixture directory. No installation scripts or external packages run in the scratch build.
2. [Deploy](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/deploy.html) the chosen prior site with a migration that inserts A01, B12 and cancelled D04. Check the active deployment and the browser list. The browser reads the same preview URL throughout.
3. [Disable automatic promotion](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/env/edit.html) and verify manual routing. Deploy V2 with the additional status update on the same preview `source-upload` branch. Observe the prior site again before routing changes. This deliberately extends the interval after the migration. It does not measure the natural duration of a build or cause a build failure.
4. [Promote V2](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-your-app-promote.html), verify its active ID, insert C15 through the administrative SQL connection and make a fresh browser observation. This tests visibility. The issuance itself is a controlled fixture write.
5. [Roll back](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/rollback.html) using the V2 ID as a guard. Verify that the active ID is the original deployment and that the browser displays that exact build. Recheck the full stored ticket set. [Site rollback leaves committed migrations in place](https://docs.aws.amazon.com/amplify/latest/userguide/instant-rollback.html).

Each stage records the active deployment, visible seats and independent database rows. A fresh browser context avoids session pinning. Each build has its own random marker. The runner retries stale builds and transport failures, with at most 20 attempts per check. A completed, valid but incorrect seat list is recorded immediately. One browser location and four page reads cannot establish global CDN convergence, mixed-version write compatibility or production readiness.

## Read the report and retire the app

| Exit | Meaning |
| --- | --- |
| 0 | Every completed run passed all four seat checks. |
| 1 | At least one verified page returned an incorrect seat set. |
| 2 | Invalid invocation, failed setup, incomplete observations or unverified routing. Treat the result as inconclusive. |

The JSON report uses `release-rehearsal/v1`. It records app names, preview and deployment URLs, deployment IDs, stage observations, timestamps and step status. Treat this unsigned file as operator-supplied evidence. It omits the AWS account, publishable key and raw command output. Keep reports outside public source and builds. Interrupted runs may leave a partial report. Inspect the recorded app and AWS deployment history before retrying, since a timed-out deployment can continue.

Once evidence is saved, review the precise scratch name, account, region and creation time in the console. Only the owner should approve retiring that scratch app. [Deleting an app](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/app/delete.html) removes deployments and backend data, including backups. Verify any remaining roles and logs separately. Do not delete the viewer or any existing app to make room.

## Adapting the example

The reviewed fixture boundary is `tickets.mjs`. It stages a fixed revision, supplies the synthetic write and inspection queries, reads the visible DOM, and compares independent expected sets. To adapt this to your own code, create a trusted local adapter with equivalent operations and fixture-specific checks. Explicitly allowlist build inputs, preserve applied migration files and replace the ticket-specific assertions in `runner.mjs` and the tests. This version has no automatic repository importer or arbitrary remote execution interface.
