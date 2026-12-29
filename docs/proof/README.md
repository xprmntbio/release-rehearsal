# AWS build and verification evidence

[Installation](installation.txt) records AWS CLI 2.44.9 installing and listing the AWS Amplify v3 skill through AWS Agent Toolkit in this build session. [Full-stack initialization](init.txt) records the CLI creating Release Rehearsal. The home and local project paths are abbreviated.

The guidance informed the production and preview environments in [amplify.jsonc](../../amplify.jsonc), the [public build variables](../../tools/build.mjs), [client and sign-in adapter](../../web/cloud.js), [database grants and policies](../backend.md) and the [isolated rehearsal runner](../../drill/README.md). The main build requires a configured backend on Amplify. No administrator connection string is sent to the browser.

[Local terminal output](verification.txt) covers a clean install, npm audit, the six examples, the SDK and browser flow, PostgreSQL policy and visibility checks, and a runner plan. Routine npm configuration warnings have been removed. The preview tests substitute the AWS control plane and HTTP transport. There is no claim of a hosted deployment in this transcript.

The [comparison](comparison.md) was computed independently for six built-in cases using `node tools/compare.mjs`. It contrasts different assertions on the same runs. See [evaluation details](../evaluation.md).
