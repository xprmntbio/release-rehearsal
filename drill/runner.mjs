import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { stageRevision, inspect, issue, compare, readDoor } from './tickets.mjs';

export const now = () => new Date().toISOString();
export const freshRun = (prior) => ({
  prior,
  app: 'rr-' + prior + '-' + randomBytes(10).toString('hex'),
  outcome: 'inconclusive',
  stages: [],
  events: [],
});
export const exitCode = (runs) =>
  runs.length === 0 || runs.some((r) => r.outcome === 'inconclusive')
    ? 2
    : runs.some((r) => r.outcome === 'block')
      ? 1
      : 0;

export class DrillError extends Error {}
function check(condition, message) {
  if (!condition) throw new DrillError(message);
}

function trustedOrigin(raw, suffix) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new DrillError('Missing AWS URL');
  }
  check(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      url.hostname.endsWith(suffix),
    'Unexpected AWS URL',
  );
  return url.origin;
}

export async function rehearse({
  run,
  region,
  account,
  aws,
  browser,
  save,
  wait = sleep,
  attempts = 20,
}) {
  const { app, prior } = run;
  check(
    ['v1', 'bridge'].includes(prior) && /^rr-(v1|bridge)-[a-f0-9]{20}$/.test(app),
    'Invalid scratch name',
  );
  const cwd = mkdtempSync(join(tmpdir(), 'rehearsal-'));
  const expectedArn = 'arn:aws:amplifygen3:' + region + ':' + account + ':app/' + app;
  let createdAt, backendUrl;
  const target = ['--app', app, '--env', 'preview'];

  async function step(operation, fn) {
    const event = { operation, startedAt: now(), status: 'running' };
    run.events.push(event);
    save();
    try {
      const response = await fn();
      event.status = 'ok';
      return response;
    } catch (e) {
      event.status = 'error';
      if (e instanceof DrillError) throw e;
      throw new DrillError(operation + ' failed');
    } finally {
      event.finishedAt = now();
      save();
    }
  }
  const call = (...args) => aws(cwd, ['amplifygen3', ...args]);
  const preview = (...args) => call(...args, ...target);

  async function verifyApp() {
    const found = await call('app', 'get', '--app', app);
    check(
      found.App?.AppName === app &&
        found.App.AppArn === expectedArn &&
        found.App.CreatedAt &&
        (!createdAt || found.App.CreatedAt === createdAt) &&
        found.Backend,
      'Scratch app identity or backend changed',
    );
    createdAt = found.App.CreatedAt;
  }
  async function leader(id, manual = false) {
    await verifyApp();
    for (let n = 0; n < attempts; n++) {
      const env = await preview('env', 'get');
      check(
        env.AppName === app &&
          env.EnvironmentName === 'preview' &&
          env.Type === 'PREVIEW' &&
          !env.SourceConfig?.GitSource,
        'Unexpected preview or Git source',
      );
      const routing = env.Web?.EnvironmentAliasConfig?.RoutingMode;
      if (
        env.ActiveDeployment?.DeploymentId === id &&
        env.ActiveDeployment?.Status === 'SUCCEEDED' &&
        (!manual || routing === 'MANUAL')
      ) {
        const url = trustedOrigin(env.Url, '.amplify.app');
        check(!run.url || run.url === url, 'Preview URL changed');
        run.url = url;
        return;
      }
      await wait(3000);
    }
    throw new DrillError('Preview did not reach the required deployment or promotion mode');
  }

  async function deploy(revision) {
    await verifyApp();
    const result = await preview('deploy');
    const id = result.DeploymentId;
    check(
      result.EnvironmentName === 'preview' &&
        result.Status === 'SUCCEEDED' &&
        /^[a-z0-9]{10}$/.test(id),
      'Missing successful preview deployment',
    );
    const detail = await preview('deployment', 'get', '--id', id);
    check(
      detail.DeploymentId === id &&
        detail.EnvironmentName === 'preview' &&
        detail.Status === 'SUCCEEDED',
      'Deployment lookup mismatch',
    );
    const variable = (key) => detail.EnvironmentVariables?.find((e) => e.Key === key)?.Value;
    const address = trustedOrigin(variable('AMPLIFY_BACKEND_URL'), '.backend.amplify.app');
    const branches = [detail.Branch?.BranchArn, variable('AMPLIFY_BACKEND_BRANCH_ARN')].filter(
      Boolean,
    );
    check(
      branches.length &&
        branches.every(
          (value) => value === expectedArn + '/environment/preview/branch/source-upload',
        ),
      'Deployment did not use the scratch preview database branch',
    );
    check(!backendUrl || address === backendUrl, 'Backend changed');
    backendUrl = address;
    run.deployments ??= [];
    const domain = detail.DomainName;
    check(typeof domain === 'string' && domain, 'Missing deployment URL');
    const url = trustedOrigin(
      domain.includes('://') ? domain : 'https://' + domain,
      '.amplify.app',
    );
    run.deployments.push({ site: revision.site, deploymentId: id, url });
    return { ...revision, id };
  }

  async function sample(id, revision) {
    await step('Observe ' + id, async () => {
      await leader(revision.id, id !== 'before');
      const rows = await preview('db', 'query', '--deployment-id', revision.id, inspect);
      for (let n = 0; n < attempts; n++) {
        // Retry transport and stale build markers, never a completed business mismatch.
        const visible = await readDoor(browser, run.url, revision, backendUrl).catch(() => null);
        if (visible !== null) {
          await leader(revision.id, id !== 'before');
          let observation;
          try {
            observation = compare(id, rows, visible);
          } catch {
            throw new DrillError('Synthetic fixture or page data invalid at ' + id);
          }
          run.stages.push({
            id,
            site: revision.site,
            deploymentId: revision.id,
            observedAt: now(),
            ...observation,
          });
          return;
        }
        await wait(3000);
      }
      throw new DrillError('No verified build and successful ticket response at ' + id);
    });
  }

  try {
    const first = stageRevision(cwd, app, prior);
    await step('Verify account and unused app name', async () => {
      const list = await call('app', 'list');
      const identity = await aws(cwd, ['sts', 'get-caller-identity']);
      check(identity.Account === account, 'Wrong AWS account');
      check(
        Array.isArray(list.apps) && !list.apps.some((a) => a.AppName === app),
        'App name unavailable',
      );
    });
    await step('Create isolated app', async () => {
      // create refuses an existing app. Never adopt another project on failure.
      const made = await call('create', '--name', app, '--role-permissions-mode', 'scoped');
      check(
        made.AppName === app &&
          made.AppArn === expectedArn &&
          made.Environments?.includes('preview'),
        'Creation did not confirm the expected scratch app',
      );
      run.created = true;
      await verifyApp();
    });
    const old = await step('Deploy ' + prior, () => deploy(first));
    await sample('before', old);
    await step('Hold preview on ' + prior, async () => {
      await leader(old.id);
      await preview('env', 'edit', '--auto-promote', 'disable');
      await leader(old.id, true);
    });
    const next = await step('Deploy v2 and apply migration', async () => {
      const fresh = await deploy(stageRevision(cwd, app, 'v2'));
      check(fresh.id !== old.id, 'Deployment ID reused');
      return fresh;
    });
    await sample('migration', old);
    await step('Promote v2 in preview', async () => {
      await leader(old.id, true);
      await preview('deployment', 'promote', '--id', next.id);
      await leader(next.id, true);
    });
    await step('Issue synthetic ticket C15', async () => {
      await leader(next.id, true);
      const added = await preview('db', 'query', '--deployment-id', next.id, issue);
      check(
        added.length === 1 && added[0].seat === 'C15' && added[0].status === 'issued',
        'Could not verify C15',
      );
    });
    await sample('candidate', next);
    await step('Roll back preview site', async () => {
      await leader(next.id, true);
      const result = await preview('rollback', '--id', next.id);
      check(result?.RolledBack !== false, 'Guarded rollback did not switch deployments');
      await leader(old.id, true);
    });
    await sample('rollback', old);
    run.outcome = run.stages.every((stage) => stage.pass) ? 'pass' : 'block';
  } catch (e) {
    run.error = e instanceof DrillError ? e.message : 'Local staging or observation failed';
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    save();
  }
}
