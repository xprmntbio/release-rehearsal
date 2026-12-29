# What the evidence supports

## Existing approaches

A developer [described an outage on Reddit](https://www.reddit.com/r/django/comments/yal5cx/) where reverting code did not restore access. [AWS guidance](https://docs.aws.amazon.com/wellarchitected/latest/devops-guidance/dl.ads.5-ensure-backwards-compatibility-for-data-store-and-schema-changes.html) already recommends checking backward compatibility. Neither source establishes demand for this tool from Amplify developers.

| Baseline | What it covers | Comparison method |
|---|---|---|
| [Squawk](https://squawkhq.com/) 2.77.0 | Static migration checks. It warned about the new required booking field. The ticket status update produced no findings. | Ran the linter locally on both SQL cases with default rules. |
| [migcheck](https://pypi.org/project/migcheck/) | Replays prior queries. Its limitations explicitly state that changed result rows may pass. | Documentation review only. |
| [sqlc verify](https://docs.sqlc.dev/en/latest/howto/verify.html) | Checks prior queries against proposed schema changes. | Documentation review only. |
| [DbProof](https://github.com/marketplace/actions/dbproof-check) | Applies migrations one at a time against schema and statistics. | Documentation review only. |
| A team’s own integration test | Can detect these same issues if it runs the previous site at each checkpoint and asserts the correct result. | Strongest practical alternative. No measured setup-time advantage yet. |

To repeat the static comparison in a disposable checkout with npm registry access, run these separately. The second is expected to print warnings and may exit nonzero.

```sh
npx --yes squawk-cli@2.77.0 --reporter json engine/fixtures/migrations/001_issue.sql
npx --yes squawk-cli@2.77.0 --reporter json engine/fixtures/migrations/001_required.sql
```

## Controlled comparison

[Measured outcomes](proof/comparison.md) compare assertions on the same migrations, rows and writes. The first column measures candidate functionality after all files committed. The next three check the old site after switching back, first for read execution, then row count, then exact IDs. The last column includes checks between migration files, state checks and the optional write probe. The split case recovers by the end of the deployment but blocks the old writer after the first file. The separate interrupted experiment aborts file two and verifies the same failure remains.

These examples are deliberately varied and synthetic. The three failing cases do not estimate outage frequency. SQL execution is real, while routing in the local experiment is represented by which query runs. PostgreSQL 17.10 was used for the original stand-alone ticket and booking experiments. The shared engine uses PGlite with PostgreSQL 17.5. No claim is made that an embedded database reproduces cloud concurrency or load.

The browser suite at the time of release exercised custom recipe downloads, CLI replay, local import, all six examples, a second session opening a shared link, revocation and backend disagreement. Chromium checked five widths from 320 to 1160 CSS pixels. Automated accessibility scans checked 16 states with selected WCAG A and AA tags. They cannot establish WCAG conformance or a good screen-reader experience.

## Proposed field test

Invite three developers who own a recent migration. Each developer should supply one non-sensitive change and one harmless control using fictional rows. Ask a colleague to withhold the expected outcomes. Compare against their current CI check or a short previous-version smoke test. Alternate which approach is tried first.

Record setup minutes, wrong outcomes caught, false warnings, unresolved setup, and whether the participant reruns a second change unaided. A useful early target is a first correct result within ten minutes and a voluntary second run by at least two participants. Stop expanding the product if the team's ordinary checks are just as usable or if it requires production credentials in the public app. No developer sessions or production traffic contributed to the current results.
