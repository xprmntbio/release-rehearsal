import { statusScenario } from '../engine/status.mjs';
import { esc } from './views.js';
export function customPage(main, compute, download) {
  main.innerHTML = `<article><div class="eyebrow">Status change · Local check</div><h1>Try your own rename</h1>
 <p class="lead">Use your app’s labels to test a common release mistake. Two records start visible, one stays hidden, and the new site adds a third visible record. Only synthetic rows are created.</p>
 <form id="recipe" class="card">
 <div class="fields">${[
   ['code', 'ID prefix', 'CASE'],
   ['excluded', 'Keep hidden', 'closed'],
   ['old', 'Visible status today', 'open'],
   ['next', 'Visible status after release', 'active'],
 ]
   .map(
     ([id, label, value]) =>
       `<label>${label}<input type="text" required name="${id}" value="${value}" maxlength="23" autocapitalize="off"></label>`,
   )
   .join(
     '',
   )}</div><p class="muted">Start with a letter. Use up to 23 letters, digits, hyphens or underscores. Use sample labels only.</p>
 <button id="compare" class="primary">Test both rollback targets</button></form>
 <div id="customResult" aria-live="polite"></div>
 <p class="muted">Runs in this tab. For a real schema, <a href="#guide">use your own trusted migration files</a> with the CLI.</p></article>`;
  const form = document.getElementById('recipe'),
    out = document.getElementById('customResult');
  let serial = 0;
  form.oninput = () => {
    serial++;
    out.replaceChildren();
    form.querySelector('button').disabled = false;
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const job = ++serial;
    const base = { schema: 'status-change/v1', ...Object.fromEntries(new FormData(form)) };
    const variants = [false, true].map((compatible) => ({ ...base, compatible }));
    try {
      statusScenario(variants[0]);
    } catch (e) {
      out.textContent = e.message;
      return;
    }
    const btn = form.querySelector('button');
    btn.disabled = true;
    out.textContent = 'Running two migrations in PostgreSQL…';
    try {
      const runs = await Promise.all(variants.map((x) => compute('custom', false, x)));
      if (job !== serial || !form.isConnected) return;
      const phases = ['Original site', 'Migration', 'New site', 'Rollback'];
      out.innerHTML = `<div class="card"><h2>Visible records at each step</h2><table class="compare"><caption class="sr">Actual records out of expected records</caption><thead><tr><th>Stage</th><th>Original</th><th>Both labels</th></tr></thead><tbody>${phases
        .map(
          (name, i) =>
            `<tr><th>${name}</th>${runs
              .map((r) => {
                const s = r.stages[i];
                return `<td class="${s.ok ? 'goodtext' : 'badtext'}">${s.actual.length} of ${s.expected.length} ${s.ok ? '✓' : '×'}</td>`;
              })
              .join('')}</tr>`,
        )
        .join('')}</tbody></table>
   <p>Missing on the original site after rollback <strong>${esc(runs[0].stages.at(-1).missing.join(', ') || 'None')}</strong>.</p><p>Ship this reader before changing the stored label. Keep it as the rollback target.</p><pre>${esc(statusScenario(variants[1]).readers.v1)}</pre>
   <h3>Repeat in your project</h3><p>Download a data-only recipe to run with the command-line tool. Exported reports open in the Reports tab.</p>
   ${runs.map((_, i) => `<div class="buttons item"><button data-recipe="${i}">Download ${i ? 'compatible' : 'original'} recipe</button><button data-report="${i}">Export ${i ? 'compatible' : 'original'} report</button></div>`).join('')}<pre>node engine/cli.mjs original.json
node engine/cli.mjs compatible.json</pre></div>`;
      for (const el of out.querySelectorAll('[data-recipe]'))
        el.onclick = () =>
          download(
            variants[el.dataset.recipe],
            el.dataset.recipe === '0' ? 'original.json' : 'compatible.json',
          );
      for (const el of out.querySelectorAll('[data-report]'))
        el.onclick = () =>
          download(
            runs[el.dataset.report],
            el.dataset.report === '0' ? 'rr-report-original.json' : 'rr-report-compatible.json',
          );
      out.scrollIntoView({ block: 'nearest' });
    } catch {
      if (job === serial)
        out.textContent = 'Could not run PostgreSQL. Reload the page and try again.';
    } finally {
      if (job === serial) btn.disabled = false;
    }
  };
}
