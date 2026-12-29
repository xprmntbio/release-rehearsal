import { examples } from '../engine/examples.mjs';
export const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const presets = {
  ticket: [
    'Concert tickets',
    'Will the tickets still scan?',
    'Three tickets are valid. One was cancelled. Roll back the site and check who can still get in.',
  ],
  bridge: [
    'Concert tickets · repaired',
    'Can the old site read both labels?',
    'Try a release that understands both ticket labels before the migration runs.',
  ],
  catalog: [
    'Storefront',
    'Are the right books on sale?',
    'Two books should be listed. A count alone can miss a swap between published and draft books.',
  ],
  split: [
    'Interrupted booking',
    'Can the box office still book a seat?',
    'A release adds a required delivery method in one file and sets its default in a second. Stop between them.',
  ],
  fixed: [
    'Interrupted booking · repaired',
    'What if the default ships first?',
    'Set the delivery default in the first migration. Then interrupt the second and retry the older checkout.',
  ],
  control: [
    'Index only · control',
    'Does a harmless change pass?',
    'This release adds a ticket lookup index. Results should stay identical across versions.',
  ],
};
const label = {
  before: 'Original site',
  migration: 'Data changes',
  v2: 'New site',
  rollback: 'Rollback',
  interrupted: 'File aborted',
};
export function shell(key, interrupt) {
  const [name, heading, intro] = presets[key];
  return `<div class="intro"><div class="eyebrow"><span class="pip"></span>Amplify rollback lab <span id="context">· Simulation</span></div><div class="row"><h1>${heading}</h1><label class="select"><span class="sr">Scenario</span><select id="scenario">${Object.entries(
    presets,
  )
    .map(([id, p]) => `<option value="${id}" ${key === id ? 'selected' : ''}>${p[0]}</option>`)
    .join('')}</select></label></div><p class="lead">${intro}</p></div>
 ${examples[key].probe ? `<label class="interrupt"><input type="checkbox" id="abort" ${interrupt ? 'checked' : ''}> Force file 2 to fail before it commits</label>` : ''}
 <div id="result"><section class="loading" role="status"><div class="loader"></div><h2>Running the release in PostgreSQL…</h2><p>Creating a private database in this tab. The first run loads about 14 MB.</p></section></div>
 <div class="row under"><span class="muted" id="engine"></span><div class="buttons" id="utilities"></div></div><div id="response" role="status"></div>
 <details class="explain"><summary>What does this check?</summary><p>The rehearsal creates a temporary database, runs each migration in a transaction and checks the exact record IDs visible to each site version. It also checks the stored rows. Switching queries models a website rollback. These controls do not change a live site.</p><p>AWS Amplify applies migrations before building the site. If the build fails, old code can keep running with the new data. <a href="#guide">See how to test an actual preview.</a></p></details>`;
}
function tile(id, passed, catalog) {
  return `<div class="ticket ${passed ? '' : 'lost'}"><div class="row"><span class="mono">${catalog ? 'Book' : 'Seat'}</span><span class="stamp" aria-hidden="true">${passed ? '✓' : '×'}</span></div><strong>${esc(id)}</strong><div class="bar" aria-hidden="true"></div><span class="tagline">${passed ? 'Visible' : 'Missing'}</span></div>`;
}
function table(s, key) {
  const split = !!examples[key].probe,
    catalog = key === 'catalog';
  return `<table><caption class="sr">Stored database rows</caption><thead><tr><th scope="col">${catalog ? 'Book' : 'Seat'}</th><th scope="col">${catalog ? 'Visibility' : split ? 'Delivery' : 'Status'}</th><th scope="col">On site</th></tr></thead><tbody>${s.rows
    .map((r) => {
      const id = r.seat ?? r.sku,
        visible = s.actual.includes(id),
        valid = s.expected.includes(id);
      return `<tr><th scope="row">${esc(id)}</th><td>${esc(catalog ? r.visibility : split ? (r.delivery_method ?? '—') : r.status)}</td><td class="${visible !== valid ? 'badtext' : visible ? 'goodtext' : ''}">${visible ? 'Yes' : 'No'}${visible !== valid ? ' !' : ''}</td></tr>`;
    })
    .join('')}</tbody></table>`;
}
function message(key, s) {
  if (s.probeOk === false)
    return [
      'The earlier checkout cannot book B12.',
      'It writes only a seat. The delivery field is required and has no default. PostgreSQL rejects that write with SQLSTATE 23502.',
    ];
  if (!s.ok && key === 'catalog')
    return [
      'The correct books disappeared.',
      `Expected ${s.expected.join(', ')}. The previous query returned ${s.actual.join(', ')}. Visibility 1 now means draft.${s.actual.length === s.expected.length ? ' A count check would pass.' : ''}`,
    ];
  if (!s.ok)
    return [
      'The tickets are still in the database.',
      'The previous site looks for “confirmed”. The migration changed those tickets to “issued”. The query succeeds and returns no valid seats.',
    ];
  if (s.phase === 'before')
    return [
      'Start with the previous release.',
      'Check the expected IDs before touching any data. This establishes the baseline.',
    ];
  if (s.phase === 'interrupted')
    return [
      'The old checkout still works after the interruption.',
      'File 2 was aborted. The default from file 1 still applies. The trial booking of B12 succeeded and the check removed it.',
    ];
  if (key === 'bridge' && s.phase !== 'v2')
    return [
      'Both ticket labels work.',
      'Ship a version that reads both labels first. Keep that release as the rollback target. D04 stays cancelled.',
    ];
  if (key === 'control')
    return [
      'The visible seats match.',
      'The index changes how the database looks up tickets. The ticket labels stay the same.',
    ];
  if (s.phase === 'v2')
    return [
      'The new site passes.',
      key === 'catalog'
        ? 'Two books are listed. Compare the IDs after rollback.'
        : key === 'split'
          ? 'The finished release works. Check file 1 in the timeline for the earlier failure.'
          : 'Seat C15 was booked on the new site. Roll back to check the previous version against the same rows.',
    ];
  if (s.probeOk)
    return [
      'The old checkout can write.',
      'A trial booking worked. Each probe is rolled back so it will not affect later checks.',
    ];
  return ['The expected IDs match.', 'The stored records remain available to this site version.'];
}
export function stageHtml(run, index) {
  const key = run.id,
    x = examples[key],
    stages = run.stages,
    s = stages[index],
    catalog = key === 'catalog',
    split = !!x.probe,
    failed = !s.ok,
    last = index === stages.length - 1,
    here = stages.filter((t, i) => t.phase === 'migration' && i <= index).length;
  const msg = message(key, s);
  const button = last
    ? key === 'ticket'
      ? 'Try the compatible release'
      : key === 'split'
        ? 'Move the default to file 1'
        : key === 'catalog'
          ? 'Compare with new site'
          : key === 'bridge'
            ? 'Compare with original'
            : 'Reset example'
    : stages[index + 1].phase === 'rollback'
      ? 'Roll back the site'
      : stages[index + 1].phase === 'interrupted'
        ? 'Interrupt file 2'
        : 'Next step';
  const query = split && s.active === 'v1' ? x.probe.sql : x.readers[s.active];
  const count = s.expected.filter((id) => s.actual.includes(id)).length;
  const title =
    split && s.active === 'v1'
      ? s.probeOk
        ? 'Booking accepted'
        : 'Booking rejected'
      : count + ' of ' + s.expected.length + ' ' + (catalog ? 'listed' : 'visible');
  return `<div class="steps" aria-label="Release stages" style="--steps:${stages.length}">${stages.map((a, i) => `<button class="step" data-step="${i}" aria-pressed="${i === index}"><span>0${i + 1}</span>${split && a.phase === 'migration' ? 'File ' + i : label[a.phase]}</button>`).join('')}</div>
 <div class="grid"><section class="dark ${failed ? 'failed' : ''}"><div class="row"><span class="mono">${catalog ? 'Storefront' : split ? 'Box office' : 'Gate 04 · Entry list'}</span><span class="darktag">${s.active === 'v2' ? 'New site' : key === 'bridge' ? 'Compatible site' : 'Previous site'}</span></div>
 <div class="row outcome"><h2 id="count">${title}</h2><span class="signal">${failed ? '× Check failed' : '✓ Check passed'}</span></div>
 <div class="tiles">${split && s.active === 'v1' ? tile('B12', !!s.probeOk, false) : s.expected.map((id) => tile(id, s.actual.includes(id), catalog)).join('')}</div>
 <div class="row action"><button id="next">${button}<span aria-hidden="true"> ${!last && stages[index + 1].phase === 'rollback' ? '↶' : '→'}</span></button><button class="ghost" id="reset">Start over</button></div></section>
 <section class="paper"><div class="row"><h2>Database</h2><span class="label">${s.rows.length} rows</span></div>${table(s, key)}
 <div class="sql"><div class="row"><span class="mono">${split && s.active === 'v1' ? 'Trial write' : 'Site query'}</span><span class="${s.sqlstate ? 'badtext' : 'goodtext'}">${s.sqlstate ? 'Error ' + esc(s.sqlstate) : '✓ SQL ran'}</span></div><code>${esc(query)}</code></div></section></div>
 <div role="status" class="verdict ${failed ? 'bad' : ''}"><div aria-hidden="true" class="sign">${failed ? '!' : '✓'}</div><div><h2>${esc(msg[0])}</h2><div>${esc(msg[1])}</div></div></div>
 <details class="trace"><summary>Inspect SQL and assertions</summary>
 <h3>Expected IDs</h3><code>${esc(JSON.stringify(s.expected))}</code><h3>Returned IDs</h3><code>${esc(JSON.stringify(s.actual))}</code><p>Stored rows ${s.stateOk ? 'match' : 'differ from'} the expected values. ${s.retained === true ? 'The previous rows were retained.' : ''}</p>
 ${s.error ? `<pre>${esc(s.error)}</pre>` : ''}
 <h3>Original setup</h3><pre>${esc(x.seed)}</pre>${x.migrations.map((m, i) => `<h3>${esc(m.file)} · ${i < here ? 'committed' : s.phase === 'interrupted' && i === here ? 'aborted' : 'pending'}</h3><pre>${esc(m.sql)}</pre>`).join('')}<h3>New site write</h3><pre>${esc(x.write)}</pre><h3>Previous site</h3><pre>${esc(x.readers.v1)}</pre><h3>New site</h3><pre>${esc(x.readers.v2)}</pre></details>`;
}
