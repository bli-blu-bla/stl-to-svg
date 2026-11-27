// STEP (ISO 10303-21) support. A STEP file describes exact surfaces, not
// triangles: OpenCascade, compiled to WebAssembly (occt-import-js), reads it
// and tessellates it, and the result is turned into the same flat
// Float32Array of triangle vertices the STL and 3MF readers return.
//
// The library is 7 MB of WebAssembly, so it is loaded only when a STEP file
// is opened, and it runs in a worker of its own: tessellating a large
// assembly takes long enough to freeze the page otherwise.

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

// occt-import-js's result as the objects a person would pick between. A
// single part is one object. An assembly lists every group (sub-assembly) as a
// whole and, below it, every body it is made of, so a bracket can be cut with
// its bolts or on its own. `depth` is how deep in the assembly an entry sits,
// `group` the name of the group it belongs to.
//
// Copies are listed once, `copies` counting them: the same body or group
// placed again elsewhere in the assembly, moved and turned (not mirrored).
// Positions are in millimetres and stay where the CAD model put them.
export function stepObjects(result, fileName) {
  if (!result?.success) throw new STEPError('This STEP file could not be read.');

  // Skip the wrappers around the content: nodes with no geometry of their own
  // and a single child.
  let top = result.root;
  while (top && !top.meshes.length && top.children.length === 1) top = top.children[0];
  if (!top) throw new STEPError('This STEP file holds no parts.');

  const triangles = new Map();
  const bodyOf = (i) => {
    if (!triangles.has(i)) triangles.set(i, toTriangles([result.meshes[i]]));
    return triangles.get(i);
  };
  const bodiesUnder = (n) => [...n.meshes, ...n.children.flatMap(bodiesUnder)].filter((i) => bodyOf(i).length);

  const entries = [];
  const add = (name, meshes, depth, group, kind) => {
    const positions = meshes.length === 1 ? bodyOf(meshes[0]) : join(meshes.map(bodyOf));
    entries.push({ name, positions, depth, group, kind });
  };
  // A node holding one body is that body; one holding several is a group,
  // listed whole and then body by body.
  const visit = (node, depth, group, label) => {
    const bodies = bodiesUnder(node);
    if (!bodies.length) return;
    if (bodies.length === 1) {
      const own = node.meshes.includes(bodies[0]);
      add(own && node.name ? node.name : bodyName(result.meshes[bodies[0]], label), bodies, depth, group, 'body');
      return;
    }
    add(label, bodies, depth, group, 'group');
    expand(node, depth + 1, label);
  };
  const expand = (node, depth, group) => {
    const own = node.meshes.filter((i) => bodyOf(i).length);
    own.forEach((i, k) => add(bodyName(result.meshes[i], own.length > 1 ? `Body ${k + 1}` : node.name || 'Body'), [i], depth, group || null, 'body'));
    node.children.forEach((c, k) => visit(c, depth, group || null, c.name || `Part ${k + 1}`));
  };

  if (bodiesUnder(top).length === 1) {
    return [{ name: fileName, positions: bodyOf(bodiesUnder(top)[0]), copies: 1, depth: 0, group: null, kind: 'body' }];
  }
  expand(top, 0, null);
  if (!entries.length) {
    throw new STEPError('This STEP file holds no solids or surfaces — only wireframes or points, which have no outline to cut.');
  }

  // Copies: list the first, count the rest. A group's bodies are the same as
  // its copy's, so they fold into the bodies listed under the first.
  const objects = [];
  for (const e of entries) {
    const same = objects.find((o) => o.kind === e.kind && sameBody(o.positions, e.positions));
    if (same) same.copies++;
    else objects.push({ ...e, copies: 1 });
  }

  // Names need only be told apart within their group, which each row shows.
  const used = new Map();
  return objects.map((o) => {
    const key = `${o.group}\u0000${o.name}`;
    const n = (used.get(key) || 0) + 1;
    used.set(key, n);
    return { ...o, name: n > 1 ? `${o.name} (${n})` : o.name };
  });
}

// A body's own name, unless the exporter wrote a placeholder like "SOLID".
function bodyName(mesh, fallback) {
  const name = (mesh?.name || '').trim();
  return name && !/^(solid|body|shell|open_shell|closed_shell|brep|part)[\s_-]*\d*$/i.test(name) ? name : fallback;
}

function join(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// The same triangles, vertex for vertex, after some rotation and shift — how
// one shape placed twice in an assembly comes out of the tessellation.
// Three vertices spanning the shape fix the rotation; every vertex must agree.
export function sameBody(a, b) {
  if (a.length !== b.length || a.length < 9) return false;
  const n = a.length / 3;
  const at = (p, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = (u) => Math.sqrt(dot(u, u));

  // Reference vertices in `a`: the first, the farthest from it, and the one
  // farthest from the line through those two.
  const p0 = at(a, 0);
  let i1 = 0; let best = 0;
  for (let i = 1; i < n; i++) { const d = len(sub(at(a, i), p0)); if (d > best) { best = d; i1 = i; } }
  const extent = best;
  if (extent < 1e-9) return false;
  const e1 = sub(at(a, i1), p0);
  let i2 = 0; best = 0;
  for (let i = 1; i < n; i++) { const d = len(cross(e1, sub(at(a, i), p0))); if (d > best) { best = d; i2 = i; } }
  if (best < 1e-9 * extent * extent) return false; // All on one line.

  const frame = (p) => {
    const o = at(p, 0);
    const x = sub(at(p, i1), o);
    const z = cross(x, sub(at(p, i2), o));
    const y = cross(z, x);
    const unit = (u) => { const l = len(u); return [u[0] / l, u[1] / l, u[2] / l]; };
    return { o, x: unit(x), y: unit(y), z: unit(z) };
  };
  const fa = frame(a); const fb = frame(b);
  const tol = Math.max(1e-6, extent * 1e-5); // Float32 rounding.
  for (let i = 0; i < n; i++) {
    const d = sub(at(a, i), fa.o);
    const lx = dot(d, fa.x); const ly = dot(d, fa.y); const lz = dot(d, fa.z);
    const q = at(b, i);
    for (let c = 0; c < 3; c++) {
      if (Math.abs(fb.o[c] + lx * fb.x[c] + ly * fb.y[c] + lz * fb.z[c] - q[c]) > tol) return false;
    }
  }
  return true;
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
