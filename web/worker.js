import { statusScenario } from '../engine/status.mjs';
import { PGlite } from '@electric-sql/pglite';
import { rehearse } from '../engine/rehearse.mjs';
import { examples } from '../engine/examples.mjs';
async function asset(name) {
  if (self.rrAssets) {
    const source = atob(self.rrAssets[name]);
    const buffer = new Uint8Array(source.length);
    for (let i = 0; i < source.length; i++) buffer[i] = source.charCodeAt(i);
    return buffer;
  }
  const response = await fetch('./' + name);
  if (!response.ok) throw Error('Missing PostgreSQL asset');
  return new Uint8Array(await response.arrayBuffer());
}
async function start() {
  const [wasm, data] = await Promise.all([asset('pglite.wasm'), asset('pglite.data')]);
  const wasmModule = await WebAssembly.compile(wasm);
  const db = new PGlite({ wasmModule, fsBundle: new Blob([data]) });
  await db.waitReady;
  return db;
}
const pg = start();
let chain = Promise.resolve();
self.onmessage = ({ data: { id, key, interrupt, recipe } }) => {
  chain = chain.then(async () => {
    try {
      if (!recipe && !Object.hasOwn(examples, key)) throw Error('Unknown example');
      const result = await rehearse(await pg, recipe ? statusScenario(recipe) : examples[key], {
        interruptAt: interrupt ? 2 : null,
      });
      self.postMessage({ id, result });
    } catch (e) {
      self.postMessage({ id, error: e.message });
    }
  });
};
