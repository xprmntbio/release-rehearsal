import { esc, eq } from './views.js';
export function reportPage(connected, account) {
  return `<article><div class="eyebrow">Evidence</div><h1>Check a run</h1><p class="lead">Read a browser export, local CLI result or Amplify preview report. Imported files stay in this tab.</p>
 <div class="card"><label>Report file · JSON up to 2 MB<input id="import" type="file" accept=".json,application/json"></label><div id="data" aria-live="polite"></div></div>
 <h2>Shared ticket reports</h2>${connected ? `<p>Only the built-in ticket example and its repair can be shared. Amplify recomputes each saved result with synthetic data.</p><button class="primary" id="owned">${account ? 'My reports' : 'Sign in'}</button>` : '<p>Sharing needs an Amplify backend. You can still export every local run as JSON.</p>'}
 <p><a href="#lab">Run a rehearsal</a> · <a href="#guide">Test your own example</a></p></article>`;
}
const ids = (a) => {
  if (!Array.isArray(a) || a.length > 1000 || a.some((x) => typeof x !== 'string')) throw Error();
  return esc(a.join(', ') || 'None');
};
function section(title, stages) {
  if (typeof title !== 'string' || !Array.isArray(stages) || stages.length > 100) throw Error();
  return `<h2>${esc(title)}</h2>${stages
    .map((s) => {
      const name = s.phase ?? s.id;
      if (typeof name !== 'string' || typeof (s.ok ?? s.pass) !== 'boolean') throw Error();
      const a = ids(s.actual),
        e = ids(s.expected);
      const pass =
        (s.ok ?? s.pass) &&
        eq([...s.actual].sort(), [...s.expected].sort()) &&
        s.stateOk !== false &&
        s.probeOk !== false;
      return `<div class="item"><div class="row"><b>${esc(name)} ${esc(s.file ?? s.site)}</b><b class="${pass ? 'goodtext' : 'badtext'}">${pass ? 'Passed' : 'Failed'}</b></div><div>Expected ${e}</div><div>Returned ${a}</div>${s.deploymentId ? '<small>Deployment ' + esc(s.deploymentId) + '</small>' : ''}${s.error ? '<code>' + esc(s.error) + '</code>' : ''}${s.stateOk === false ? '<p>Stored rows differ.</p>' : ''}</div>`;
    })
    .join('')}`;
}
export function readReport(result) {
  let body = '';
  if (
    result.schema === 'release-rehearsal/v1' &&
    result.source === 'aws-amplifygen3' &&
    result.environment === 'preview' &&
    Array.isArray(result.runs) &&
    result.runs.length &&
    result.runs.length <= 2
  ) {
    body = result.runs
      .map(
        (r) =>
          section('Amplify preview · ' + r.prior + ' · ' + r.outcome, r.stages) +
          (r.error ? '<p>' + esc(r.error) + '</p>' : ''),
      )
      .join('');
  } else if (result.postgres && result.stages?.length) body = section(result.title, result.stages);
  else throw Error();
  return (
    '<p class="note">Local file. Source and deployment identities have not been authenticated.</p>' +
    body
  );
}
export function shared(saved) {
  const data = saved.result;
  const stages = ['before', 'migrated', 'deployed', 'rolledback'].map((phase, i) => {
    const expected = i < 2 ? ['A01', 'B12'] : ['A01', 'B12', 'C15'];
    return {
      phase,
      actual: data[phase],
      expected,
      ok: eq(data[phase], expected) && eq(data.cancelled, ['D04']),
    };
  });
  return `<article><div class="eyebrow">Saved on Amplify</div><h1>${saved.compatible ? 'Compatible' : 'Original'} ticket reader</h1><p>Server-computed synthetic result · ${esc(new Date(saved.created_at).toLocaleString())}</p><p>A SQL model of the reader switch. This snapshot is independent of any real deployment.</p><div class="card">${section('Ticket IDs', stages)}<p>Cancelled seat D04 must stay excluded.</p></div><button id="retry" class="primary">Rehearse this release</button></article>`;
}
export function how() {
  return `<article><div class="eyebrow">Developer guide</div><h1>Test one customer action</h1><p class="lead">Pick something that must still work after rollback. For example, the guest list must contain every active ticket and exclude every cancellation.</p>
 <div class="card"><h2>1. Run the local example</h2><p>From the project source with Node 24, run the original reader and then the compatibility release. The first command after setup should exit with 1 because the old site misses valid seats.</p>
 <pre>npm ci
node engine/cli.mjs engine/fixtures/ticket.json
node engine/cli.mjs engine/fixtures/bridge.json</pre>
 <h2>2. Write your own expectation</h2><p>Copy a fixture folder. Change the synthetic seed data, migration files, previous and next SELECT statements, next write and expected rows. Each reader must return one column of record IDs. Only run trusted SQL on your own machine. Use test data.</p>
 <pre>node engine/cli.mjs engine/fixtures/catalog.json --json &gt; run.json</pre>
 <p>Open the JSON in <a href="#reports">Reports</a>. Exit codes are 0 for pass, 1 for a failed check and 2 for setup errors. For an interrupted migration, add <code>--interrupt-at 2</code> to the split example.</p>
 <h2>3. Verify a live Amplify preview</h2><pre>node drill/run.mjs</pre>
 <p>This prints the offline plan. The separate cloud command in <code>drill/README.md</code> creates a new sandbox app, serves the included ticket site, holds promotion while its database changes, promotes the next site and rolls back the preview. A browser checks the door list against the stored rows. Review capacity, permissions and retained resources first.</p><p>The preview runner is specific to tickets. Your own migrations can run through the local engine. You can adapt the preview fixture to test another workflow.</p></div><a href="#lab">Back to the lab</a></article>`;
}
export function methods() {
  return `<article><div class="eyebrow">Methods &amp; limits</div><h1>What counts as a pass?</h1><p class="lead">A successful query can still return the wrong people. Check exact IDs, duplicates, stored values and selected writes at the points a release may stop.</p>
 <h2>Three ways to check</h2><p>The browser runs migrations in a temporary PostgreSQL database using PGlite. It models a rollback by switching which query reads the rows. The local command uses the same engine.</p>
 <p>In the connected edition, an independent PostgreSQL function on Amplify calculates the four ticket lists. Only matching results can be shared from the lab. The separate preview runner is what actually deploys and rolls back a site.</p>
 <h2>What other tools catch</h2><p>Squawk 2.77.0 warned about the required booking field in a local test. It gave no warning for the ticket label update. <a href="https://pypi.org/project/migcheck/">migcheck</a> documents that different returned rows can pass its error checks. Existing end-to-end tests can catch the same failures if you run them on the previous site after migration.</p>
 <p>These checks cover only the actions and synthetic rows specified. They cannot establish production readiness, performance, concurrency or general compatibility. See <a href="https://docs.aws.amazon.com/amplify/latest/userguide/instant-rollback.html">Amplify rollback behavior</a>.</p>
 <h2>Data and privacy</h2><p>The demo uses fictional records. Imported reports stay local. In the connected edition, signing up sends account details to Amplify Auth. Signing in is optional. Saved ticket reports include a time, a test variant and synthetic IDs. Anyone with the link can read one until it is revoked. Revocation cannot remove copies already downloaded. Hosting may generate access logs.</p><a href="#lab">Back to the lab</a></article>`;
}
