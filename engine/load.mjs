import {statusScenario} from './status.mjs';
// Node only. Read trusted, local SQL in the order specified by the scenario.
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export async function loadScenario(path) {
  const spec = JSON.parse(await readFile(path, 'utf8'));
  if (spec?.schema === 'status-change/v1') return statusScenario(spec);
  if (!Array.isArray(spec?.migrations)) throw new Error('Expected a migrations array');
  for (const step of spec.migrations) {
    if (typeof step?.file !== 'string' || !step.file.trim()) {
      throw new Error('Each migration needs a SQL file path');
    }
    if ('sql' in step) throw new Error('Use migrations[].file, not inline migration SQL');
    step.sql = (await readFile(resolve(dirname(path), step.file), 'utf8')).trim();
  }
  return spec;
}
