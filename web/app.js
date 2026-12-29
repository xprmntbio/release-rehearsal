import { customPage } from './custom.js';
import { esc, eq, shell, stageHtml, presets } from './views.js';
import { configured, rpc, getUser, signIn, signUp, signOut } from './cloud.js';
import { how, methods, reportPage, readReport, shared } from './reports.js';
const $ = (id) => document.getElementById(id),
  main = $('main'),
  dialog = $('dialog');
let generation = 0,
  serial = 0,
  worker,
  user = null;
const pending = new Map();
function abortJobs() {
  worker?.terminate();
  worker = null;
  for (const { reject } of pending.values()) reject(new Error('Worker failed'));
  pending.clear();
}
function compute(key, interrupt, recipe) {
  if (!worker) {
    const src = window.rrWorker
      ? URL.createObjectURL(new Blob([window.rrWorker], { type: 'text/javascript' }))
      : './pg-worker.js';
    worker = new Worker(src);
    worker.addEventListener('error', abortJobs);
    worker.onmessage = ({ data: { id, result, error } }) => {
      const job = pending.get(id);
      pending.delete(id);
      if (error) job?.reject(new Error(error));
      else job?.resolve(result);
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, key, interrupt, recipe });
    setTimeout(() => {
      if (pending.has(id)) abortJobs();
    }, 45000);
  });
}
function authLabel() {
  $('account').hidden = !configured;
  $('account').textContent = user ? 'My reports' : 'Sign in';
  $('mode').hidden = configured;
}
const ticket = (k) => ['ticket', 'bridge'].includes(k);
function verifies(run, data) {
  return (
    eq(data?.cancelled, ['D04']) &&
    run.stages.length === 4 &&
    ['before', 'migrated', 'deployed', 'rolledback'].every((k, i) =>
      eq(data?.[k], run.stages[i].actual),
    )
  );
}
function download(data, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  a.download = name || 'rr-report-' + data.id + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function stage(run, index, focus = false) {
  const i = index < 0 ? run.stages.length - 1 : index;
  const key = run.id;
  $('result').innerHTML = stageHtml(run, i);
  for (const el of main.querySelectorAll('[data-step]'))
    el.onclick = () => stage(run, Number(el.dataset.step), el.dataset.step);
  $('reset').onclick = () => lab('ticket');
  $('next').onclick = () => {
    if (i < run.stages.length - 1) stage(run, i + 1, true);
    else if (key === 'ticket') lab('bridge', -1);
    else if (key === 'bridge') lab('ticket', -1);
    else if (key === 'catalog') stage(run, i - 1, true);
    else if (key === 'split') lab('fixed', -1, run.interrupted);
    else lab('ticket');
  };
  if (focus) {
    const target = focus === true ? $('next') : main.querySelector('[data-step="' + focus + '"]');
    target.focus({ preventScroll: true });
    if (innerWidth < 760) $('result').scrollIntoView();
  }
}
async function lab(key = 'ticket', point = null, interrupt = ['split', 'fixed'].includes(key)) {
  const id = ++generation;
  main.innerHTML = shell(key, interrupt);
  document.title = presets[key][0] + ' · Release Rehearsal';
  $('scenario').onchange = (e) => lab(e.target.value);
  if ($('abort')) $('abort').onchange = (e) => lab(key, null, e.target.checked);
  const cloud = configured && ticket(key);
  const verify = cloud
    ? rpc('rr_rehearse', { p_compatible: key === 'bridge' }).catch(() => null)
    : null;
  try {
    const run = await compute(key, interrupt);
    if (id !== generation) return;
    stage(run, point ?? (interrupt ? 1 : run.stages.length - 2), point === -1);
    const engine = $('engine');
    engine.textContent =
      'PostgreSQL ' +
      run.postgres +
      ' in this tab · ' +
      (cloud ? 'Checking Amplify…' : 'Simulated site switch');
    $('utilities').innerHTML =
      '<button id="repeat">Run again</button><button id="export">Export JSON</button>';
    $('repeat').onclick = () => lab(key, null, interrupt);
    $('export').onclick = () => download(run);
    if (cloud) {
      const data = await verify;
      if (id !== generation) return;
      if (!verifies(run, data)) {
        engine.textContent = data
          ? 'Database results disagree. Sharing blocked.'
          : 'Amplify unavailable. Only local results shown.';
        engine.classList.add('badtext');
        return;
      }
      $('context').textContent = '· Simulation verified by Amplify';
      engine.textContent = 'PostgreSQL ' + run.postgres + ' · Amplify agrees on all four stages';
      const save = document.createElement('button');
      save.id = 'save';
      save.textContent = 'Share report';
      save.className = 'primary';
      $('utilities').append(save);
      save.onclick = () => (user ? saveRun(run) : openAuth(false, run));
    }
  } catch (err) {
    if (id !== generation) return;
    console.error(err.message);
    $('result').innerHTML =
      '<div class="card"><h2>Unable to run PostgreSQL</h2><p>Try a browser with WebAssembly and workers enabled. On a hosted page, check your connection and reload.</p><button id="again">Retry</button></div>';
    $('again').onclick = () => {
      abortJobs();
      lab(key, point, interrupt);
    };
  }
}
async function saveRun(run) {
  const slot = $('response'),
    btn = $('save');
  if (!btn || !slot) return;
  btn.disabled = true;
  slot.textContent = 'Confirming the ticket report on Amplify…';
  try {
    const saved = await rpc('rr_save', { p_compatible: run.id === 'bridge' });
    if (!validId(saved?.id) || !verifies(run, saved.result)) throw Error();
    if (!slot.isConnected) return;
    const href = location.origin + location.pathname + '#share/' + saved.id;
    slot.innerHTML =
      '<div class="card"><label>Anyone with this link can read this synthetic report<input id="address" readonly></label><div class="buttons"><button id="copy">Copy link</button><a id="open">Open report</a></div></div>';
    $('address').value = href;
    $('open').href = href;
    $('copy').onclick = async (e) => {
      try {
        await navigator.clipboard.writeText(href);
        e.target.textContent = 'Copied';
      } catch {
        $('address')?.select();
        e.target.textContent = 'Link selected';
      }
    };
  } catch {
    slot.textContent = 'Could not confirm the saved report. Check My reports and your connection.';
  } finally {
    btn.disabled = false;
  }
}
const validId = (id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

function openAuth(create = false, run = null) {
  if (!dialog.open) dialog.showModal();
  if (user) return library();
  $('dialogTitle').textContent = create ? 'Create account' : 'Sign in';
  $('body').innerHTML =
    `<p>${run ? 'Sign in to save a public link to this synthetic report.' : 'Your account holds links to synthetic ticket reports.'} Local imports stay on this device.</p>
 <form id="form"><label>Email<input required name="email" type="email" autocomplete="email"></label><label>Password (8–128 characters)<input type="password" name="password" required minlength="8" maxlength="128" autocomplete="${create ? 'new-password' : 'current-password'}"></label>
 <p id="error" class="badtext" role="alert"></p><div class="buttons"><button class="primary" id="send">${create ? 'Register' : 'Sign in'}</button><button id="swap" type="button">${create ? 'Use an account' : 'Create account'}</button></div></form>`;
  $('form').elements.email.focus();
  $('swap').onclick = () => openAuth(!create, run);
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target),
      root = e.target,
      submit = $('send'),
      swap = $('swap');
    submit.disabled = swap.disabled = true;
    try {
      user = await (create ? signUp : signIn)(f.get('email'), f.get('password'));
      authLabel();
      if (!root.isConnected || !dialog.open) return;
      dialog.close();
      if (run) await saveRun(run);
      else if (location.hash === '#reports') renderReports();
    } catch {
      if (root.isConnected)
        $('error').textContent =
          'Could not ' +
          (create
            ? 'register. Try signing in or choosing a stronger password.'
            : 'sign in. Check your details and connection.');
    } finally {
      submit.disabled = swap.disabled = false;
    }
  };
}
async function library() {
  $('dialogTitle').textContent = 'My reports';
  $('body').innerHTML =
    '<p>Most recent 50 snapshots. Anyone with a link can open it until you revoke it.</p><div id="recent" role="status">Loading…</div><button id="logout">Sign out</button>';
  const recent = $('recent');
  $('logout').onclick = async () => {
    try {
      await signOut();
      user = null;
      dialog.close();
      authLabel();
      if (location.hash === '#reports') renderReports();
      if ($('response')) $('response').replaceChildren();
    } catch {
      recent.textContent = 'Could not sign out. Retry when connected.';
    }
  };
  try {
    const list = await rpc('rr_mine', {});
    recent.innerHTML = list.length
      ? list
          .filter((x) => validId(x.id))
          .map(
            (x) =>
              `<div class="row item"><a href="#share/${x.id}">${x.compatible ? 'Compatible' : 'Original'} · ${esc(new Date(x.created_at).toLocaleString())}</a><button data-revoke="${x.id}">Revoke</button></div>`,
          )
          .join('')
      : '<p>No saved reports yet.</p>';
    for (const a of recent.querySelectorAll('a')) a.onclick = () => dialog.close();
    for (const btn of recent.querySelectorAll('button'))
      btn.onclick = async () => {
        if (btn.textContent === 'Revoke') {
          btn.textContent = 'Confirm revoke';
          return;
        }
        btn.disabled = true;
        try {
          await rpc('rr_revoke', { p_id: btn.dataset.revoke });
          btn.parentElement.textContent = 'Link revoked.';
          if (location.hash === '#share/' + btn.dataset.revoke)
            main.innerHTML = '<h1>Report revoked</h1><a href="#lab">Rehearse again</a>';
        } catch {
          btn.disabled = false;
          btn.textContent = 'Retry revoke';
        }
      };
  } catch {
    recent.textContent = 'Unable to load saved reports.';
  }
}
function renderReports() {
  main.innerHTML = reportPage(configured, !!user);
  if ($('owned')) $('owned').onclick = () => openAuth();
  $('import').onchange = async (e) => {
    const out = $('data'),
      file = e.target.files[0];
    if (!file) return;
    try {
      if (file.size > 2e6) throw Error();
      out.innerHTML = readReport(JSON.parse(await file.text()));
    } catch {
      out.innerHTML =
        '<p class="badtext">Use an unmodified Release Rehearsal JSON file under 2 MB. No file has been uploaded.</p>';
    }
  };
}
async function route() {
  const id = ++generation,
    hash = location.hash || '#lab';
  if (dialog.open) dialog.close();
  for (const a of document.querySelectorAll('nav a'))
    a.hash === hash ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  if (hash === '#custom') customPage(main, compute, download);
  else if (hash === '#reports') renderReports();
  else if (hash === '#guide') main.innerHTML = how();
  else if (hash === '#about') main.innerHTML = methods();
  else if (hash.startsWith('#share/')) {
    main.innerHTML = '<h1>Opening report…</h1>';
    try {
      const sid = hash.slice(7);
      if (!configured || !validId(sid)) throw Error();
      const saved = await rpc('rr_read', { p_id: sid });
      if (id !== generation) return;
      if (saved?.id !== sid) throw Error();
      main.innerHTML = shared(saved);
      $('retry').onclick = () => {
        location.hash = saved.compatible ? '#bridge' : '#ticket';
      };
    } catch {
      if (id === generation)
        main.innerHTML =
          '<h1>Report unavailable</h1><p>Check the complete link on the connected site. A revoked report cannot be opened.</p><a href="#lab">Run a new rehearsal</a>';
    }
  } else
    lab(
      Object.hasOwn(presets, hash.slice(1)) ? hash.slice(1) : 'ticket',
      hash === '#bridge' || hash === '#ticket' ? -1 : null,
    );
  if (!main.querySelector('#scenario'))
    document.title = (main.querySelector('h1')?.textContent || 'Reports') + ' · Release Rehearsal';
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
$('account').onclick = () => openAuth();
$('close').onclick = () => dialog.close();
dialog.onclose = () => {
  if (!dialog.open) $('body').replaceChildren();
};
document.querySelector('.skip').onclick = (e) => {
  e.preventDefault();
  main.focus();
};
window.addEventListener('hashchange', route);
authLabel();
route();
if (configured)
  getUser()
    .then((value) => {
      if (value) {
        user = value;
        authLabel();
        if (location.hash === '#reports' && !$('import')?.files.length) renderReports();
      }
    })
    .catch(() => {});
