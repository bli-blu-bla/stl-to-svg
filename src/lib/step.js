// STEP (ISO 10303-21) support. A STEP file describes exact surfaces, not
// triangles: OpenCascade, compiled to WebAssembly (occt-import-js), reads it
// and tessellates it, and the result is turned into the same flat
// Float32Array of triangle vertices the STL and 3MF readers return.
//
// The library is 7 MB of WebAssembly, so it is loaded only when a STEP file
// is opened, and it runs in a worker of its own: tessellating a large
// assembly takes long enough to freeze the page otherwise.

import { sameShape } from './threemf.js';

export class STEPError extends Error {
  constructor(message) {
    super(message);
    this.name = 'STEPError';
  }
}

// Fine enough that a hole comes out as a polygon of many short chords — the
// arc recognition then writes it as a true circle — without turning a large
// assembly into millions of triangles. The angle is the most a chord may turn
// (about 6°); the linear limit is a share of the model's size.
export const TESSELLATION = {
  linearUnit: 'millimeter',
  linearDeflectionType: 'bounding_box_ratio',
  linearDeflection: 0.0002,
  angularDeflection: 0.1,
};

// Every STEP file starts with this keyword (after an optional byte-order mark).
export function isStep(buffer) {
  if (!buffer || buffer.byteLength < 12) return false;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(new Uint8Array(buffer, 0, Math.min(64, buffer.byteLength)));
  return /^﻿?\s*ISO-10303-21\s*;/.test(head);
}

// occt-import-js's result as the objects a person would pick between: one
// for a single part, one per part (or sub-assembly) of an assembly. Parts
// that are the same shape, only moved, are listed once with a copy count.
// Positions are in millimetres and stay where the CAD model put them.
export function stepObjects(result, fileName) {
  if (!result?.success) throw new STEPError('This STEP file could not be read.');

  // Skip the wrappers around the content: nodes with no geometry of their own
  // and a single child.
  let node = result.root;
  while (node && !node.meshes.length && node.children.length === 1) node = node.children[0];
  if (!node) throw new STEPError('This STEP file holds no parts.');

  const groups = [];
  if (node.meshes.length) groups.push({ name: node.name, meshes: node.meshes });
  for (const child of node.children) {
    const meshes = [];
    const collect = (n) => { meshes.push(...n.meshes); n.children.forEach(collect); };
    collect(child);
    if (meshes.length) groups.push({ name: child.name, meshes });
  }

  const objects = [];
  for (const g of groups) {
    const positions = toTriangles(g.meshes.map((i) => result.meshes[i]));
    if (!positions.length) continue;
    const same = objects.find((o) => sameShape(o.positions, positions));
    if (same) same.copies++;
    else objects.push({ name: g.name, positions, copies: 1 });
  }
  if (!objects.length) {
    throw new STEPError('This STEP file holds no solids or surfaces — only wireframes or points, which have no outline to cut.');
  }
  if (objects.length === 1) return [{ ...objects[0], name: fileName }];

  const used = new Map();
  return objects.map((o, i) => {
    const base = o.name || `Part ${i + 1}`;
    const n = (used.get(base) || 0) + 1;
    used.set(base, n);
    return { ...o, name: n > 1 ? `${base} (${n})` : base };
  });
}

// Indexed meshes flattened into one triangle soup, dropping any triangle with
// a coordinate that is not a finite number.
function toTriangles(meshes) {
  let count = 0;
  for (const m of meshes) count += Math.floor((m?.index?.array?.length || 0) / 3);
  const out = new Float32Array(count * 9);
  let o = 0;
  for (const m of meshes) {
    const pos = m?.attributes?.position?.array;
    const idx = m?.index?.array;
    if (!pos || !idx) continue;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const start = o;
      let ok = true;
      for (let k = 0; k < 3; k++) {
        const v = idx[t + k] * 3;
        for (let c = 0; c < 3; c++) {
          const x = pos[v + c];
          if (!Number.isFinite(x)) ok = false;
          out[o++] = x;
        }
      }
      if (!ok) o = start;
    }
  }
  return o === out.length ? out : out.slice(0, o);
}

// Reading in the browser: one worker for the session, started on first use.
let worker = null;
let seq = 0;
const pending = new Map();

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./step.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, objects, error } = e.data;
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    if (error) job.reject(new STEPError(error));
    else job.resolve(objects);
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    const message = e.message || 'The STEP reader failed to start.';
    for (const job of pending.values()) job.reject(new STEPError(message));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export function parseSTEPObjects(buffer, fileName) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ensureWorker().postMessage({ id, buffer, fileName }, [buffer]);
  });
}
