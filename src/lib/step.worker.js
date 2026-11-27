// Reads STEP files with OpenCascade (see step.js). The WebAssembly is fetched
// once, on the first file, and the instance reused for every later one.

import occtimportjs from 'occt-import-js';
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import { TESSELLATION, stepObjects } from './step.js';

let occt = null;

function load() {
  occt ??= fetch(wasmUrl)
    .then((r) => {
      if (!r.ok) throw new Error(`The STEP reader could not be loaded (HTTP ${r.status}).`);
      return r.arrayBuffer();
    })
    // Handing over the binary keeps the loader from looking for it on its own,
    // which it cannot do from inside a module worker.
    .then((wasmBinary) => occtimportjs({ wasmBinary }))
    .catch((err) => { occt = null; throw err; });
  return occt;
}

self.onmessage = async (e) => {
  const { id, buffer, fileName } = e.data;
  try {
    const lib = await load();
    const result = lib.ReadStepFile(new Uint8Array(buffer), TESSELLATION);
    const objects = stepObjects(result, fileName);
    self.postMessage({ id, objects }, objects.map((o) => o.positions.buffer));
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
