# Hosting the main application

Use the current AWS CLI v2 with `amplifygen3` and Node 24 in this repository. The root app is the public lab. The separate [drill runner](../drill/README.md) targets a fresh, disposable preview only. Never point a rollback exercise at the public lab or an existing production app.

## Local checks

```sh
npm ci
node node_modules/playwright-core/cli.js install chromium
npm run verify
aws amplifygen3 local run
```

The last command needs Docker or Finch. It runs the actual local Amplify stack with the configuration already present here. A container runtime was unavailable in the source build environment. Only the direct PostgreSQL and browser harness checks ran there. Do not reinitialize the project. The two build settings are supplied by Amplify. Keep credentials, `.secrets/`, `.env*`, `amplify.local.json` and private reports out of source control. Only `AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` go into the browser. A hosted build fails if either is missing.

## Preview

Confirm the intended identity, supported region, capacity and free Basic plan in the Amplify console. If the AWS CLI needs authentication, use `aws login` or the account's SSO workflow. Avoid sending temporary credentials or sign-in codes to another person.

```sh
aws sts get-caller-identity
aws amplifygen3 app list
aws amplifygen3 app get --app release-rehearsal
```

A missing app is expected for a new deployment. Resolve any ownership or identity ambiguity before deploying. If the name belongs to a different project, select an unused name in `amplify.jsonc`. A first deployment creates AWS resources and roles. Check the plan before creating resources. The CLI deploys source and builds the configured output directory.

```sh
aws amplifygen3 deploy --env preview
aws amplifygen3 migration list --env preview
aws amplifygen3 db lint --env preview --fail-on error
node tools/guest.mjs 'https://REPLACE-WITH-THE-RETURNED-PREVIEW-URL/'
```

Preserve the actual CLI URLs and deployment ID. Wait for a successful build and confirm the migration was applied. For database commands without Docker or Finch, point `AWS_AMPLIFY_PSQL_BIN` to an installed PostgreSQL 16+ client. Confirm anonymous access from a second device and follow the [two-account test](backend.md). Check that the previous and compatible readers both have independent database verification. A local result alone must not enable link sharing.

## Public release

After preview verification and authorization for a public deployment, run the following from the same checked-out revision.

```sh
aws amplifygen3 deploy --env production
aws amplifygen3 migration list --env production
node tools/guest.mjs 'https://REPLACE-WITH-THE-RETURNED-PRODUCTION-URL/'
```

Use a fresh logged-out session and check routing, keyboard access and mobile layout. Public visitors must be able to run the experiment without an AWS or app account. Only the optional shared-link feature requires sign-in. Preview and production identities and links are separate. The account flow here uses email/password with immediate sign-in. Before larger-scale use, review email verification, usage limits, identity deletion and retention. The app is limited to synthetic data.

On [Amplify Basic](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html), the monthly plan price is $0 with limits. The plan includes 100 BCU-hours per backend and limits the number of backends. Basic backends pause after seven days of inactivity. Check the console for current quotas and usage, and verify readiness during judging. If a backend pauses, resume it and run the guest check again. Do not upgrade plans automatically.

## References

- [First full-stack app](https://docs.aws.amazon.com/amplify/latest/userguide/getting-started-tutorial-fullstack.html)
- [Backend branches](https://docs.aws.amazon.com/amplify/latest/userguide/backend-how-it-works.html)
- [Migrations](https://docs.aws.amazon.com/amplify/latest/userguide/backend-data.html)
- [AWS CLI deployments](https://docs.aws.amazon.com/cli/latest/reference/amplifygen3/deploy.html)
