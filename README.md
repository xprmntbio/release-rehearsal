# Release Rehearsal

**Your rollback succeeds. Can customers still use the app?**

A concert has three valid tickets and one cancellation. The new site shows the right three. Roll back the website and the door list goes blank. PostgreSQL returns no errors. The old reader still expects `confirmed` and the new site now stores `issued`.

Release Rehearsal checks which records a customer can see and which writes still work before, during and after a release. It includes a browser lab, a local CLI for developer-defined cases, and a live preview runner for a separate, disposable AWS Amplify Gen 3 ticket site.

## Try it in 60 seconds

Install Node.js 24 and npm. No AWS account is needed for the lab.

```sh
npm ci
npm run dev
```

Visit the printed address, normally `http://127.0.0.1:3000`. Restart the server after editing a source file.

1. Choose **Roll back the site**. The list falls from three seats to zero. The cancelled seat remains hidden.
2. Select **Try the compatible release**. An earlier reader that knows both labels retains every valid ticket. It must ship before the data change.
3. Choose **Storefront** and roll back. Two products still appear, but both are wrong. Inspect the expected and actual IDs.
4. Choose **Interrupted booking**. A required field without a default breaks the previous writer. Move the default into the first migration and compare.
5. Use **Custom check** to enter your own status change. Export both recipes for the CLI or open any JSON report in **Reports**. Custom cases and imported files stay local.

`npm run portable` builds `artifacts/Release-Rehearsal.html`. The single HTML file embeds the PostgreSQL runtime and needs a current browser with workers and WebAssembly. Allow about 19 MB for the file. It has no sign-in, hosting or cloud sharing.

## Run it on a change of your own

```sh
node engine/cli.mjs engine/fixtures/bridge.json
node engine/cli.mjs engine/fixtures/ticket.json --json > run.json
```

The second command should exit with 1. Open `run.json` in Reports. A zero exit means the chosen checks passed, 1 means an assertion failed, and 2 means the check could not finish. For the custom recipes, run `node engine/cli.mjs original.json` and `node engine/cli.mjs compatible.json`.

For a different schema, see [the fixture guide](engine/README.md). Provide trusted setup SQL, a sequence of migration files, two readers, a next-version write, a state query and independent expected IDs and rows. Test only synthetic data. The local engine uses PGlite in a fresh database. Do not run arbitrary third-party recipes or migration files. No visitor SQL can be submitted to the Amplify backend.

## How Amplify is involved

The [Amplify deployment order](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-your-app-deployments.html) creates the problem. Migration files commit separately before the build. The [website rollback](https://docs.aws.amazon.com/amplify/latest/userguide/instant-rollback.html) leaves previously committed data changes in place.

| Path | What really happens | Limits |
|---|---|---|
| Browser and local CLI | PostgreSQL executes the migrations, commits the new write, then uses the previous reader against the retained rows. | Reader switching models routing. It cannot prove a real deployment works. |
| Connected lab | Amplify Gen 3 hosts the app. A separate PostgreSQL function computes the ticket sets for four stages. The UI compares them with the local engine. Authenticated users can save server-computed snapshots and revoke public links. | The SQL function models ticket states. A shared snapshot is a synthetic exercise. |
| Isolated preview | The [drill runner](drill/README.md) creates a new Amplify sandbox app, deploys two builds, holds routing while the migration lands, promotes the new version and rolls back preview. It checks deployment IDs, rendered seats and database rows independently. | Requires AWS access, available capacity and an authorized sandbox. The live adapter currently implements the ticket workflow only. |

```sh
node drill/run.mjs
```

The command prints an offline plan. The explicit cloud mode creates persistent resources. It refuses an existing app as a target. The [deployment guide](docs/deploy.md) covers hosting the main app, which remains separate from the drill. A live run needs an authenticated AWS environment. Local results here do not establish a cloud deployment.

## How well does it work?

[Six controlled cases](docs/proof/comparison.md) passed the candidate version alone. A rollback count test caught the missing tickets. An exact ID test also caught the swapped products. Only testing between migration files with a previous-version write exposed the transient checkout failure. The repaired versions and a harmless index change passed. These are deliberately constructed cases. They do not measure how common failures are.

[Comparison and limits](docs/evaluation.md) covers existing approaches, the cheapest baseline, and a proposed evaluation with developers. [Backend notes](docs/backend.md) describe row-level security, data collection, API access and retention. [Build evidence](docs/proof/README.md) records the Amplify setup and local checks.

## Verify the code

```sh
npm ci
node node_modules/playwright-core/cli.js install chromium
npm run verify
node tools/compare.mjs
```

Alternatively set `CHROMIUM_PATH` to a compatible Chromium executable. On Linux the Playwright installation may need `--with-deps`. Tests use local fixtures for AWS account responses, routes, identity and Data API transport. The actual SQL, browser, client SDK, CLI and release assertions run. No cloud resources are required for these checks. See [.github/workflows/verify.yml](.github/workflows/verify.yml).

## Source map

- [web](web) contains the web app and database worker.
- [engine](engine) contains the CLI, trusted fixture format, bounded status inputs and assertions.
- [migrations](migrations) contains the Amplify PostgreSQL schema and functions.
- [drill](drill) contains the isolated Amplify preview runner and sample site.
- [tests](tests) and [tools](tools) contain the integration checks, comparison and builds.

The [MIT license](LICENSE) covers the original project source. Dependencies keep their own licenses. The build includes notices for PGlite, PostgreSQL and the connected client.
